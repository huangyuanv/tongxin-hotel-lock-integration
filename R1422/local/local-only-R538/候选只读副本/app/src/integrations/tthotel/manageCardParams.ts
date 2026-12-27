/**
 * 管理卡专用「新鲜参数」容器 —— 修复总卡写入返回 13（Bad hotelInfo）的软件侧根因。
 *
 * 根因（见 `WorkBuddy工作组/文档/AI酒店锁_总卡写入返回13_根因与最小修复_20261108.md`）：
 *   `start-card-connected.ts` 启动时一次性从「房间卡离线参数」DPAPI 缓存读 hotelInfo，
 *   并把**同一个函数**注入管理卡 writer；而官方 `/v3/hotel/getInfo` 的 hotelInfo 只有
 *   **10 分钟有效**，`CE_WriteCard` 对总卡「禁止离线操作」。现场 13:22 的诊断是
 *   `clearCode:0 / writeCode:13 / readbackCode:null`，即厂商在写卡这一步拒绝了该参数。
 *
 * 两条结构边界（本文件刻意做到，不靠注释约定）：
 *  1) **不持有、不读取、不解密 `HotelInfoCache`**。这里只引用 `ROOM_CARD_CACHE_USAGE`
 *     这个字符串常量来识别并拒绝房间卡缓存形状；管理卡 hotelInfo 的唯一生产者是
 *     `prepare()` 里注入的实时 `fetchLive`（生产为 `TTHotelCloudClient.getHotelInfo()`）。
 *     任何带缓存标记、来源标记不符、或结构不合法的对象一律判 `source_mismatch` / `invalid`。
 *  2) `prepare()` 只把参数放进本进程内存：**不写卡、不清卡、不重试、不自动发起 issue**。
 *     是否发行由人重新走完整闸门决定；准备完成后的写卡请求照常经过队列与新鲜度复核。
 *
 * 诚实边界：这里的「新鲜度」只核对**本机元数据**（来源标记、obtainedAtMs、10 分钟期限）。
 * 官方 FAQ 还给过 13 的其它成因（参数被截断/修改、dll 无法解析），所以「本机看着新鲜」
 * **不等于**厂商一定接受；返回 13 仍按结果不明留痕，不得据此判 not_written 或放宽判据。
 */
import { ROOM_CARD_CACHE_USAGE } from './hotelInfoCache.ts';

export const MANAGE_CARD_PARAM_SOURCE = 'manage_card_prepared' as const;
/** 官方 `/v3/hotel/getInfo` 返回值有效期：10 分钟。 */
export const HOTEL_INFO_FRESH_MS = 600_000;
/** 清卡前必须保留的最小剩余毫秒（工程策略值，非厂商要求）。
 *  worker 子进程超时 20 秒，从 TS 侧最后一次复核到 worker 真正执行 `CE_ClearCard` 之间还有
 *  进程启动、DLL 加载、连接、读卡等耗时；剩余不足这个量就不发起改卡，避免「刚清完卡参数就过期」。
 *  必须与 `scripts/tthotel-native-worker.py` 的 `MANAGE_CARD_MIN_REMAINING_MS` 保持一致。
 *  这不消除清卡期间跨期竞态 —— 清卡后失效仍按结果不明处理。 */
export const MANAGE_CARD_MIN_REMAINING_MS = 30_000;

export type ManageCardFreshParams = {
  readonly source: typeof MANAGE_CARD_PARAM_SOURCE;
  /** 厂商返回值。**绝不打印、绝不落盘、绝不出现在任何诊断对象里。 */
  readonly hotelInfo: string;
  readonly obtainedAtMs: number;
  readonly initializationDeadlineMs: number;
};

export type FreshnessStatus = 'ok' | 'missing' | 'expired' | 'source_mismatch' | 'invalid';
export type ManageCardParamsFailure = Exclude<FreshnessStatus, 'ok'> | 'fetch_failed' | 'not_configured';

/** 与 `domain/manageCard.ts` 的 `ManageCardReason` 同名同值的子集，便于服务层直接构造结论。 */
export type ManageCardParamsReasonCode =
  | 'manage_card_params_missing'
  | 'manage_card_params_expired'
  | 'manage_card_params_source_mismatch'
  | 'manage_card_params_invalid'
  | 'manage_card_params_not_configured'
  | 'manage_card_params_fetch_failed';

export function 新鲜参数原因码(status: ManageCardParamsFailure): ManageCardParamsReasonCode {
  switch (status) {
    case 'missing': return 'manage_card_params_missing';
    case 'expired': return 'manage_card_params_expired';
    case 'source_mismatch': return 'manage_card_params_source_mismatch';
    case 'invalid': return 'manage_card_params_invalid';
    case 'not_configured': return 'manage_card_params_not_configured';
    case 'fetch_failed': return 'manage_card_params_fetch_failed';
  }
}

export type FreshnessVerdict =
  | {
      readonly ok: true;
      readonly status: 'ok';
      readonly params: ManageCardFreshParams;
      readonly ageMs: number;
      readonly remainingMs: number;
      readonly source: typeof MANAGE_CARD_PARAM_SOURCE;
    }
  | {
      readonly ok: false;
      readonly status: Exclude<FreshnessStatus, 'ok'>;
      readonly ageMs: number | null;
      readonly remainingMs: number | null;
      /** 只回受控枚举值；绝不回显原始对象内容或 hotelInfo。 */
      readonly source: string | null;
    };

/** 只读路径 / 准备动作失败的已分类异常。不携带任何参数值。 */
export class ManageCardFreshParamsError extends Error {
  readonly status: ManageCardParamsFailure;
  constructor(status: ManageCardParamsFailure) {
    super(`Manage card params ${status}`);
    this.name = 'ManageCardFreshParamsError';
    this.status = status;
  }
}

export type ManageCardParamsFetch = () => Promise<{
  value: string; obtainedAtMs: number; initializationDeadlineMs: number;
}>;

/** 脱敏状态：给能力表 / 准备动作返回，只含元数据。 */
export type ManageCardParamsStatus = {
  readonly prepared: boolean;
  readonly source: string | null;
  readonly ageMs: number | null;
  readonly remainingMs: number | null;
  readonly freshForInit: boolean;
};

/** 服务层只依赖这个窄接口，便于测试注入，也避免服务层拿到 hotelInfo 值。 */
export interface ManageCardParamsPort {
  check(): FreshnessVerdict;
  status(): ManageCardParamsStatus;
  prepare(): Promise<ManageCardParamsStatus>;
}

function 是对象(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** 来源枚举：诊断里只允许出现这三个字符串，其它一律 null，防止任意串被回显。 */
const 已知来源 = new Set<string>([MANAGE_CARD_PARAM_SOURCE, ROOM_CARD_CACHE_USAGE, 'unknown']);
function 受控来源(v: unknown): string | null {
  return typeof v === 'string' && 已知来源.has(v) ? v : null;
}

/** 房间卡离线缓存形状识别。
 *  `prepare-tthotel-offline.ts` 落盘时自报 `usage:'room_card_only'`；`HotelInfoCache.save`
 *  写的密文里带 `version` / `scope`。看到任一种标记就判来源不符，绝不「结构刚好合法就放行」。 */
export function 是房间卡缓存形状(v: unknown): boolean {
  if (!是对象(v)) return false;
  if (v['usage'] === ROOM_CARD_CACHE_USAGE) return true;
  return 'usage' in v || 'scope' in v || 'version' in v;
}

/** 实时获取结果的严格校验：只接受三个字段、且不带任何缓存/来源标记。 */
function 是实时获取结果(raw: unknown): raw is { value: string; obtainedAtMs: number; initializationDeadlineMs: number } {
  if (!是对象(raw)) return false;
  /* 已经打过来源标记或带缓存标记的，不是实时获取结果 —— 杜绝把房间卡缓存改头换面塞进来。 */
  if (是房间卡缓存形状(raw) || 'source' in raw) return false;
  const value = raw['value'], obtained = raw['obtainedAtMs'], deadline = raw['initializationDeadlineMs'];
  return typeof value === 'string' && value.trim() !== '' && value.length <= 500_000
    && typeof obtained === 'number' && Number.isSafeInteger(obtained) && obtained > 0
    && typeof deadline === 'number' && Number.isSafeInteger(deadline)
    && deadline === obtained + HOTEL_INFO_FRESH_MS;
}

/**
 * 纯函数：在给定时刻复核一份管理卡参数是否可用。
 *  不比较业务层注入的 clock，只认调用方给出的真实毫秒 —— 避免可注入的业务时钟把过期参数「调回新鲜」。
 */
export function 校验新鲜参数(raw: unknown, nowMs: number): FreshnessVerdict {
  const 失 = (
    status: Exclude<FreshnessStatus, 'ok'>,
    source: string | null = null,
    ageMs: number | null = null,
    remainingMs: number | null = null,
  ): FreshnessVerdict => ({ ok: false, status, ageMs, remainingMs, source });

  if (raw === null || raw === undefined) return 失('missing');
  if (!是对象(raw)) return 失('invalid');
  if (是房间卡缓存形状(raw)) return 失('source_mismatch', ROOM_CARD_CACHE_USAGE);
  if (raw['source'] !== MANAGE_CARD_PARAM_SOURCE)
    return 失('source_mismatch', 受控来源(raw['source']) ?? 'unknown');

  const value = raw['hotelInfo'];
  const obtained = raw['obtainedAtMs'];
  const deadline = raw['initializationDeadlineMs'];
  if (typeof value !== 'string' || value.trim() === '' || value.length > 500_000
    || typeof obtained !== 'number' || !Number.isSafeInteger(obtained) || obtained <= 0
    || typeof deadline !== 'number' || !Number.isSafeInteger(deadline) || deadline <= 0
    || deadline !== obtained + HOTEL_INFO_FRESH_MS
    || !Number.isSafeInteger(nowMs))
    return 失('invalid');

  /* 来自未来的 obtainedAtMs 不接受：它可能是伪造的，也可能只是本机时钟回跳。 */
  const ageMs = nowMs - obtained;
  if (ageMs < 0) return 失('invalid');
  const remainingMs = deadline - nowMs;
  if (remainingMs <= 0) return 失('expired', MANAGE_CARD_PARAM_SOURCE, ageMs, remainingMs);

  return {
    ok: true, status: 'ok',
    params: {
      source: MANAGE_CARD_PARAM_SOURCE,
      hotelInfo: value,
      obtainedAtMs: obtained,
      initializationDeadlineMs: deadline,
    },
    ageMs, remainingMs, source: MANAGE_CARD_PARAM_SOURCE,
  };
}

/** 脱敏诊断对象：只含受控枚举 / 非负整数 / 布尔，绝不含 hotelInfo、UID、MAC。 */
export function 参数诊断(v: FreshnessVerdict, operation: string): Record<string, unknown> {
  return {
    operation,
    status: v.status,
    hotelInfoSource: v.ok ? MANAGE_CARD_PARAM_SOURCE : (v.source ?? 'unknown'),
    hotelInfoAgeMs: v.ok ? v.ageMs : null,
    hotelInfoRemainingMs: v.ok ? v.remainingMs : null,
    freshForInit: v.ok,
  };
}

/** 零写拒绝时留一行受控 stderr（现场由启动脚本 `2>` 重定向落盘）。
 *  日志通道坏了不能改业务结论。与 worker 的诊断行是两条独立通道，字段名保持一致。 */
export function 记录参数诊断(v: FreshnessVerdict, operation: string): void {
  try {
    process.stderr.write(JSON.stringify({ manage_card_params_diag: 参数诊断(v, operation) }) + '\n');
  } catch {
    // 日志通道坏了不改业务结论
  }
}

/**
 * 本进程内存中的管理卡新鲜参数。启动即为空 —— **不会**从房间卡离线缓存预热。
 *
 * `prepare()` 是唯一写入口，必须由人显式触发（HTTP 动作 / 脚本）；
 * 并发重复点击合并成一次获取，失败不自动重试，且失败时保留原有参数不动。
 */
export class ManageCardFreshParamsStore implements ManageCardParamsPort {
  #value: ManageCardFreshParams | null = null;
  readonly #fetch: ManageCardParamsFetch | null;
  readonly #now: () => number;
  #flight: Promise<ManageCardParamsStatus> | null = null;

  constructor(options: { fetchLive?: ManageCardParamsFetch; now?: () => number } = {}) {
    this.#fetch = options.fetchLive ?? null;
    this.#now = options.now ?? (() => Date.now());
  }

  /** 复核入口。调用点必须在同一设备队列内、清卡之前。 */
  check(nowMs?: number): FreshnessVerdict {
    return 校验新鲜参数(this.#value, nowMs ?? this.#now());
  }

  status(): ManageCardParamsStatus {
    const v = this.check();
    return {
      prepared: v.ok,
      source: v.ok ? MANAGE_CARD_PARAM_SOURCE : (v.source ?? null),
      ageMs: v.ok ? v.ageMs : null,
      remainingMs: v.ok ? v.remainingMs : null,
      freshForInit: v.ok,
    };
  }

  /** 人工动作：一次实时获取 → 校验 → 存进本进程内存。不写卡、不清卡、不重试、不自动发行。 */
  async prepare(): Promise<ManageCardParamsStatus> {
    /* 同一时刻的重复点击合并为一次获取，避免并发刷新把参数写花，也天然不构成「自动重试」。 */
    if (this.#flight !== null) return this.#flight;
    const fetchLive = this.#fetch;
    if (fetchLive === null) throw new ManageCardFreshParamsError('not_configured');

    const flight = (async (): Promise<ManageCardParamsStatus> => {
      let raw: unknown;
      try { raw = await fetchLive(); }
      catch { throw new ManageCardFreshParamsError('fetch_failed'); }
      if (!是实时获取结果(raw)) throw new ManageCardFreshParamsError('source_mismatch');
      const candidate: ManageCardFreshParams = {
        source: MANAGE_CARD_PARAM_SOURCE,
        hotelInfo: raw.value,
        obtainedAtMs: raw.obtainedAtMs,
        initializationDeadlineMs: raw.initializationDeadlineMs,
      };
      const verdict = 校验新鲜参数(candidate, this.#now());
      /* 获取回来的参数本身已经过期 / 结构不合法：不存入，原有参数也**不清空**
         （清空会把「本来还能用的一次写卡」变成缺参数，属于额外的破坏性动作）。 */
      if (!verdict.ok) throw new ManageCardFreshParamsError(verdict.status);
      this.#value = candidate;
      return this.status();
    })();
    this.#flight = flight;
    try { return await flight; }
    finally { if (this.#flight === flight) this.#flight = null; }
  }

  /** 显式作废（人工动作）。不会自动调用；测试与现场「撤销本次准备」用。 */
  clear(): void { this.#value = null; }
}
