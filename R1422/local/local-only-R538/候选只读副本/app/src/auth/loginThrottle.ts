/**
 * 登录失败限速（C3 补强，补 `failed_attempts` 只计数不处置的缺口）。
 *
 * 依据与新边界：
 *   §10.4.3「不处置：不自动冻结权限、不改卡、**不停用账号**」—— 本模块**绝不**修改
 *           credential.status，也不写任何平台状态；限速纯粹是「这一小段时间内不再理会」，
 *           窗口一过自动恢复，没有任何持久化痕迹需要人工解除。
 *   §265「可设计超时、限流、模型不可用提示和传统流程兜底」—— 限流是被明确允许的手段。
 *   §8.1 身份与审计 API。
 *
 * 设计上刻意分两个桶，**两者的拒绝时机不同**，这是本模块最关键的一点：
 *
 *   ① IP 桶 —— 请求前硬拦。
 *      同一来源失败过多，后续请求连密码都不核验，直接 429。
 *      这条挡住「单机跑字典」的主力流量，成本几乎为零（不进 scrypt）。
 *
 *   ② 账号桶 —— 只在核验失败之后才生效。
 *      同一工号失败过多时，**不是**拒绝这个账号的登录，而是把「又一次失败」的响应
 *      从 401 改成 429。正确密码走的是成功分支，压根不经过这里，因此**本人永远能登录**。
 *
 * 为什么不直接把账号桶也做成硬拦：
 *   硬拦等于「临时锁号」。攻击者用别人的工号猛刷，就能把当事人挡在门外 ——
 *   那正是 §10.4.3 想避免的事，只是换成了限速的外壳。② 的做法对攻击者的效果一样
 *   （他拿不到更多可试次数），对当事人的影响为零。
 *
 * 另一个后果：如果任何人**只要成功登录就清空 IP 桶**，攻击者就可用「一个已知有效账号
 * 每刷 N 次成功一次」把 IP 桶清零，等于绕过。所以：
 *   - 成功只清 **本账号** 的桶；
 *   - **IP 桶只能靠窗口自然过期**，成功不解锁。
 *   代价是同一出口 IP（例如酒店前台共用一条宽带）累计失败达到上限会被短暂拒绝，
 *   阈值按实际填写（默认 20 次/15 分钟），正常用户 15 分钟内错 20 次本身已属异常。
 *
 * 已知限制（照实写，不假装完善）：
 *   - 计数在**进程内存**里，多实例部署时各进程独立计数，等于把阈值放大 N 倍；
 *     真正多实例部署前需换成共享存储（Redis/DB）。单店单实例部署不受影响。
 *   - 固定窗口（fixed window），窗口交界处最多允许 2 倍突发。
 *   - 不做 IP 归属地/代理识别；X-Forwarded-For 仍不采信（见 server.ts clientIpOf）。
 */

/** 限速参数。全部为**临时默认值**，正式阈值待酒店/安全评审确认（Q13）。 */
export type LoginThrottleConfig = {
  /** 统计窗口长度（分钟） */
  windowMinutes: number;
  /** 同一 IP 在窗口内允许的失败次数，达到即硬拦 */
  maxFailuresPerIp: number;
  /** 同一工号在窗口内允许的失败次数，达到即把「失败响应」改为 429 */
  maxFailuresPerAccount: number;
  /** 内存里最多跟踪多少个键，防止被随机工号撑爆内存 */
  maxTrackedKeys: number;
  /** 关闭限速（仅用于排障；生产禁用会立刻打开暴力破解口子） */
  disabled: boolean;
};

export const DEFAULT_LOGIN_THROTTLE: LoginThrottleConfig = {
  windowMinutes: 15,
  maxFailuresPerIp: 20,
  maxFailuresPerAccount: 10,
  maxTrackedKeys: 10_000,
  disabled: false,
};

/** 触发限速的维度。写进审计，排障时能区分「是这台机器太吵」还是「这个工号被打」 */
export type ThrottleScope = 'ip' | 'account';

export type ThrottleDecision =
  | { kind: 'allow' }
  | {
      kind: 'block';
      scope: ThrottleScope;
      /** 建议的等待秒数，直接进 Retry-After 头 */
      retryAfterSeconds: number;
    };

type Bucket = {
  /** 本窗口已计失败次数 */
  count: number;
  /** 本窗口起点（毫秒） */
  windowStartMs: number;
};

/**
 * 账号键：酒店编码 + 工号。
 *
 * 必须做小写归一 —— SQL Server 默认排序规则不区分大小写，
 * 若键区分大小写，攻击者把 `e1001`、`E1001` 轮着用就能拿多份配额。
 */
export function accountThrottleKey(hotelCode: string, staffNo: string): string {
  return `acct\u0000${hotelCode.trim().toLowerCase()}\u0000${staffNo.trim().toLowerCase()}`;
}

export class LoginThrottle {
  private readonly buckets = new Map<string, Bucket>();
  private readonly cfg: LoginThrottleConfig;
  private readonly clock: () => Date;

  constructor(cfg: Partial<LoginThrottleConfig> = {}, clock: () => Date = () => new Date()) {
    this.cfg = { ...DEFAULT_LOGIN_THROTTLE, ...cfg };
    this.clock = clock;
    if (this.cfg.windowMinutes <= 0) throw new Error('限速窗口必须为正数（分钟）');
    if (this.cfg.maxFailuresPerIp <= 0) throw new Error('IP 失败上限必须为正整数');
    if (this.cfg.maxFailuresPerAccount <= 0) throw new Error('账号失败上限必须为正整数');
  }

  /**
   * 核验前的检查：只看 IP 桶。
   *
   * 账号桶故意不在这里生效 —— 见文件头 ②，否则会变成「临时锁号」。
   */
  preCheck(ip: string | null): ThrottleDecision {
    if (this.cfg.disabled) return { kind: 'allow' };
    // 取不到来源地址时不硬拦：宁可少挡一层，也不能把所有人都当成可疑来源
    if (ip === null || ip === '') return { kind: 'allow' };
    const ipKey = ipKeyOf(ip);
    const over = this.overLimit(ipKey, this.cfg.maxFailuresPerIp);
    if (over === null) return { kind: 'allow' };
    return { kind: 'block', scope: 'ip', retryAfterSeconds: over };
  }

  /**
   * 核验失败后记账，并给出这次响应用什么。
   *
   * 调用点只有在 `identity.verify()` 返回失败时才允许调用本方法 ——
   * 成功路径必须走 recordSuccess，绝不能让成功也计数。
   */
  recordFailure(ip: string | null, accountKey: string): ThrottleDecision {
    if (this.cfg.disabled) return { kind: 'allow' };
    const now = this.clock().getTime();

    const ipRetry = ip === null || ip === ''
      ? null
      : this.increment(ipKeyOf(ip), now, this.cfg.maxFailuresPerIp);
    const acctRetry = this.increment(accountKey, now, this.cfg.maxFailuresPerAccount);

    // IP 更严重：整个来源都先停一停
    if (ipRetry !== null) return { kind: 'block', scope: 'ip', retryAfterSeconds: ipRetry };
    if (acctRetry !== null) return { kind: 'block', scope: 'account', retryAfterSeconds: acctRetry };
    return { kind: 'allow' };
  }

  /**
   * 登录成功：只清本账号的桶。
   *
   * **不清 IP 桶** —— 否则「一个有效账号 + 若干次尝试」就能把 IP 配额清零，绕过限速。
   */
  recordSuccess(accountKey: string): void {
    this.buckets.delete(accountKey);
  }

  /** 运维/测试观察用：当前跟踪的键数与是否处于限速状态 */
  inspect(): { trackedKeys: number; blockedIpKeys: number; blockedAccountKeys: number } {
    const now = this.clock().getTime();
    let blockedIp = 0;
    let blockedAcct = 0;
    for (const [key, bucket] of this.buckets) {
      if (!this.isActive(bucket, now)) continue;
      const limit = key.startsWith('ip\u0000') ? this.cfg.maxFailuresPerIp : this.cfg.maxFailuresPerAccount;
      if (bucket.count >= limit) {
        if (key.startsWith('ip\u0000')) blockedIp += 1;
        else blockedAcct += 1;
      }
    }
    return { trackedKeys: this.buckets.size, blockedIpKeys: blockedIp, blockedAccountKeys: blockedAcct };
  }

  /** 超过上限时返回建议等待秒数，否则 null */
  private overLimit(key: string, limit: number): number | null {
    const bucket = this.buckets.get(key);
    if (bucket === undefined) return null;
    const now = this.clock().getTime();
    if (!this.isActive(bucket, now)) return null;
    if (bucket.count < limit) return null;
    return this.retryAfterSeconds(bucket, now);
  }

  /** 计数 +1，返回「已超限时的等待秒数」，未超限返回 null */
  private increment(key: string, now: number, limit: number): number | null {
    this.evictIfNeeded(now);
    const bucket = this.buckets.get(key);
    if (bucket === undefined || !this.isActive(bucket, now)) {
      const fresh: Bucket = { count: 1, windowStartMs: now };
      this.buckets.set(key, fresh);
      // 上限为 1 时，「第一次失败」本身就已达上限，不能因为是新建桶就放过
      return fresh.count >= limit ? this.retryAfterSeconds(fresh, now) : null;
    }
    bucket.count += 1;
    return bucket.count >= limit ? this.retryAfterSeconds(bucket, now) : null;
  }

  private isActive(bucket: Bucket, now: number): boolean {
    return now - bucket.windowStartMs < this.cfg.windowMinutes * 60_000;
  }

  private retryAfterSeconds(bucket: Bucket, now: number): number {
    const remainMs = bucket.windowStartMs + this.cfg.windowMinutes * 60_000 - now;
    return Math.max(1, Math.ceil(remainMs / 1000));
  }

  /**
   * 先删过期项；仍超上限时按窗口起点清掉最老的一半。
   * 不清会让长期运行的进程内存被大量一次性工号占满。
   */
  private evictIfNeeded(now: number): void {
    // 用 < 而不是 <=：调用点紧接着就要插入一个新键，等于号会多留一个
    if (this.buckets.size < this.cfg.maxTrackedKeys) return;
    for (const [key, bucket] of this.buckets) {
      if (!this.isActive(bucket, now)) this.buckets.delete(key);
    }
    if (this.buckets.size < this.cfg.maxTrackedKeys) return;
    const sorted = [...this.buckets.entries()].sort((a, b) => a[1].windowStartMs - b[1].windowStartMs);
    const dropCount = Math.ceil(sorted.length / 2);
    for (let i = 0; i < dropCount; i += 1) {
      const entry = sorted[i];
      if (entry !== undefined) this.buckets.delete(entry[0]);
    }
  }
}

function ipKeyOf(ip: string): string {
  return `ip\u0000${ip}`;
}
