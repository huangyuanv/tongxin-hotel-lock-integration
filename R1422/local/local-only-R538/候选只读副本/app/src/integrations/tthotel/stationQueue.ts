import {createHash} from 'node:crypto';

/** 同一台发卡机（一个串口 / 一个 DLL 句柄）上的读、写、清必须**排队**执行。
 *
 * 为什么必须有这一层：两个窗口、两位前台、同一人双击确认、读卡和写卡几乎同时发起，
 * 这些请求会同时打到同一个原生句柄上。真实的 DLL 是同步阻塞调用，但 Node 这边是
 * 异步的——两个 `await` 同时进去，就变成「A 读到卡 1 号 → B 读到卡 1 号 →
 * A 写入房间 101 → B 写入房间 102」，最后卡里只剩 102，而 A 的操作已经被记为成功。
 * 这不是并发写坏字节，而是**错配**：谁写进去的和谁报告的，对不上。
 *
 * 本类只保证**单进程内**按 station 键串行。跨进程（两个服务实例共用一个发卡器）
 * 没有实现，也不会假装实现——见 `同类队列能否跨进程` 的说明与第十批报告。
 */
export class StationQueue {
  /** 每个 station 一条「队尾」链。链上永远只有已 settle 的 promise，所以不会阻塞后续任务。 */
  private tails = new Map<string, Promise<void>>();
  private 在跑 = 0;

  /** 排队执行。前一个任务失败**不影响**后一个（失败的只是它自己）。 */
  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const 前 = this.tails.get(key) ?? Promise.resolve();
    const 本次 = 前.then(() => {
      this.在跑 += 1;
      return task().finally(() => { this.在跑 -= 1; });
    });
    /* 队尾用「永不 reject」的版本：否则一个失败任务会让整条链断掉，后续请求直接炸。 */
    const 尾 = 本次.then(() => {}, () => {});
    this.tails.set(key, 尾);
    /* 链空了自己清理，避免长期运行攒下一堆无人引用的 promise（串口名是可枚举的有限集合，
       但换酒店/换串口时旧键没必要一直留着）。 */
    尾.then(() => { if (this.tails.get(key) === 尾) this.tails.delete(key); });
    return 本次;
  }

  /** 诊断用：当前有几个 station 在排队、正在执行几个任务。不做业务判断。 */
  get 状况() { return {stations: this.tails.size, running: this.在跑}; }
}

/* ===================== 卡内容指纹（严格归一） =====================
 *
 * 用途：预览时把「当时这张卡里到底是什么」记下来，确认时在**同一个排队槽位里**
 * 重新读一次再比。不一致就说明别的窗口/别的人已经先写过这张卡，
 * 这时再写一次会把上一笔结果覆盖掉，必须拒绝（`card_changed`，零写）。
 * 核实「到底写没写」也只有它能分开「没写」与「清空成功、写新房失败」的半写态。
 *
 * ★ 这里的判据只有一条：**能算就一定能比，算不出就一律 null**。
 *   旧实现对 `allowLockOut` 只判 `===true`，于是 `1`（厂商文档里与 true 同义）
 *   会被算成 0（=非常开），与真正的 `false` 撞成同一个指纹；缺字段的
 *   `Number(undefined)` 变成 NaN 也照样拼进字符串，畸形卡同样「算出了一个指纹」。
 *   两种都会让「卡其实变过」被当成「卡没变」。所以现在逐字段校验：
 *   任何一处不是厂商已明确的规范形状（含未知的反锁标记、count 与数组长度不符、
 *   MAC 不是 12 位十六进制、数值缺失/负数/小数/越界），就返回 null —— 让调用方
 *   按「读不清」拒绝，而不是拿一个编出来的指纹去下结论。
 */

/** 把 `allowLockOut` 归一成布尔语义。厂商用 0/1 与 false/true 等价表达同一件事，
 *  其它任何值（字符串 `'1'`、`2`、`null`、缺失）都是**没见过的形状**，不猜。 */
export function 反锁位归一(v: unknown): boolean | null {
  if (v === true || v === 1) return true;
  if (v === false || v === 0) return false;
  return null;
}

/** 非负整数且不超过上限。缺失、`NaN`、小数、负数一律 null（不能拼进指纹）。 */
function 无符号整数(v: unknown, 上限: number): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 上限 ? v : null;
}

/** 规范化序列化：把一次 `read-card` 的结果压成一个**确定的**字符串。
 *
 *  返回 null = 这次读回的形状不可信（畸形 / 未知字段 / count 不符），
 *  调用方据此按「读不清」处理，绝不当作「内容相同」。
 *
 *  为什么逐条带字段标签：`[1,2]` 与 `[12]` 这类裸拼接会碰撞（`'1:2'` vs `'12:'`），
 *  一旦碰撞，「卡变了」会被读成「卡没变」。现在每条是 `b1,f1,maabb…,t4102444800,oL`，
 *  再用 JSON 序列化整表（转义 + 定界），不存在跨字段的歧义。
 */
export function 规范化卡内容(read: unknown): string | null {
  const r = read as {identity?: {data?: unknown}; card?: {data?: unknown}} | null | undefined;
  const id = r?.identity?.data;
  const 号合法 = (typeof id === 'string' && id.trim() !== '') || (typeof id === 'number' && Number.isSafeInteger(id));
  if (!号合法) return null;
  const data = r?.card?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const 卡 = data as {count?: unknown; hotelArray?: unknown};
  const 表 = 卡.hotelArray;
  /* 256 条上限与 `summarizeCurrentCard` 一致：超过就不像一张真卡，按读不清处理。 */
  if (!Array.isArray(表) || 表.length > 256) return null;
  /* count 必须与数组长度一致：不一致说明这次读回来的不是一张完整的卡，
     既不能用来比「内容没变」，也不能用来判「写进去了」。 */
  if (typeof 卡.count !== 'number' || !Number.isInteger(卡.count) || 卡.count !== 表.length) return null;
  const 行: string[] = [];
  for (const raw of 表) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const 条 = raw as Record<string, unknown>;
    const 楼 = 无符号整数(条['buildNo'], 255);
    const 层 = 无符号整数(条['floorNo'], 255);
    const 时刻 = 无符号整数(条['timestamp'], 0xffffffff);
    if (楼 === null || 层 === null || 时刻 === null) return null;
    const mac原文 = 条['mac'];
    if (typeof mac原文 !== 'string') return null;
    const mac = mac原文.replace(/[:-]/g, '').toLowerCase();
    /* 12 位十六进制；全 0 / 全 f 与房间映射里一样属于无效锁地址。 */
    if (!/^[a-f0-9]{12}$/.test(mac) || mac === '000000000000' || mac === 'ffffffffffff') return null;
    const 反锁 = 反锁位归一(条['allowLockOut']);
    if (反锁 === null) return null;
    行.push(`b${楼},f${层},m${mac},t${时刻},o${反锁 ? 'L' : 'N'}`);
  }
  行.sort();
  return JSON.stringify([String(id), 表.length, 行]);
}

/** 卡内内容指纹 = 规范化序列化的 SHA-256（`v2:` 前缀标识本版口径）。
 *
 *  为什么是哈希而不是把每条拼成超长字符串：
 *   1) 256 条权限拼起来远超 `card_review.previous_fingerprint` 的 NVARCHAR(1000)，
 *      落库会直接截断/报错 —— 而那条记录正是中断恢复唯一的线索；
 *   2) 定界字符出现在字段里时，裸拼接可能把两张不同的卡拼成同一个串。
 *  内容不可解释时返回 null（不是「空串」、不是「编一个」）。 */
export function 卡内容指纹(read: unknown): string | null {
  const 规范 = 规范化卡内容(read);
  if (规范 === null) return null;
  return 'v2:' + createHash('sha256').update(规范, 'utf8').digest('hex');
}
