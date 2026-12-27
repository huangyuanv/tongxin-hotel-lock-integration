import {validateCardClear,type CardClearPlan} from './cardClear.ts';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateRoomCardWrite, type RoomCardWrite } from './roomCardWrite.ts';

export type NativeInspection = {
  ok: true; operation: 'inspect'; processBits: 64; dllVersion: string; exports: Record<string, boolean>;
};
export type NativeCardRead = {
  ok: true; operation: 'read-card'; identity: Record<string, unknown>; card: Record<string, unknown>;
};
export type NativeCardWrite = { ok: true; operation: 'replace-room-card'; verified: true };
/** 作废名单卡写入计划：把**丢失卡号**（十进制）写进当前空白卡，使该卡成为「作废名单卡」。
 *  timestamp = 作废名单的失效时刻（秒，UTC）。卡不在手边也能做，只要台账里有卡号。 */
export type CancelCardPlan = {
  port: string;
  hotelInfo: string;
  expectedCardId?: string;
  expectCardState?: string;
  confirmDedicatedTestCard?: boolean;
  /** 丢失卡的卡号（十进制），不是实体卡 —— 这是 CE_CancelCard 的入参。 */
  lostCardNumber: string;
  /** 作废名单卡的失效时刻（秒，UTC）。 */
  expiresAtSeconds: number;
};
export type NativeCancelResult = { ok: true; operation: 'cancel-card'; verified: true; info: Record<string, unknown>; /** 作废名单卡自身的卡号（CE_GetCardID 回读）。 */
  cancelCardNumber: string | null };
/** 只读卡身份 + 尽力读卡内酒店数据。
 *
 *  `card === null` **不表示空白卡**，只表示「卡内酒店数据读不出」，此时 `cardReadCode` 是厂商
 *  返回的那个错误码（当前只会是 106）。中文手册 1300–1308 行给了 106 的四种成因
 *  （空白卡 / 已初始化为其它酒店 / 已在酒店卡上发工程卡 / 扇区不匹配），本批尚未确认软件侧区分方法，
 *  所以这里**不替厂商断言**这是哪种情况 —— 交给上层按「状态未明」拒绝并让人去确认。 */
export type NativeCardIdentity = {
  ok: true; operation: 'read-identity'; identity: Record<string, unknown>;
  card: Record<string, unknown> | null;
  /** 读卡内酒店数据的厂商错误码：0 = 读到了；106 = 读不出（状态未明）。 */
  cardReadCode: number;
};
/** 管理卡写入计划。参数形态逐项对齐英文手册 400–430 行：
 *  总卡 0/0/全零、楼栋卡 buildNo/0/全零、楼层卡 buildNo/floorNo/全零。 */
export type ManageCardWritePlan = {
  port: string;
  hotelInfo: string;
  cardKind: 'master' | 'building' | 'floor';
  buildNo: number;
  floorNo: number;
  /** 必须是全零 "000000000000"：指定门锁的写入不是管理卡。 */
  mac: string;
  expiresAtSeconds: number;
  allowLockOut: false;
  /** 写前读到的卡身份；写卡时再读一次必须仍是它（防中途换卡）。 */
  expectedCardId: string;
  /** 脱敏的参数元数据（来源 / 年龄 / 是否通过新鲜度判定）。只进诊断白名单，
   *  绝不参与 DLL 调用、绝不含 hotelInfo 值。仅用于现场区分「本机参数已过期」与厂商其它 13 成因。 */
  paramMeta?: { source: 'manage_card_prepared'; ageMs: number; remainingMs: number; freshForInit: boolean };
  /** 可信的参数截止时刻（Unix 毫秒，来自 `initializationDeadlineMs`）。
   *  必须原样透传到 worker，由执行端在 `CE_ClearCard` **之前**用本机时钟复核剩余时间；
   *  TS 侧最后一次复核到 worker 真正改卡之间隔着进程启动与数次 DLL 调用，只靠 TS 侧检查不够。 */
  paramDeadlineMs: number;
};
/** 构造发给 worker 的管理卡写入请求。
 *  **必须展开整个 plan**：`paramMeta`（脱敏来源/年龄/剩余）与 `paramDeadlineMs`（可信截止时刻）
 *  都要原样送到执行端 —— 少一个字段，清卡前时效闸门或返回 13 的诊断就会失效。
 *  抽成纯函数是为了让「桥接有没有透传」可被单测直接断言，而不是只能靠读代码推断。 */
export function 构造管理卡写入请求(plan: ManageCardWritePlan): Record<string, unknown> {
  return { ...plan, operation: 'write-manage-card' };
}

/** 管理卡回收计划：把一张已发行的管理卡（总卡/楼栋卡/楼层卡）反初始化为空白卡。
 *  只携带「期望管理卡形态」+ 卡身份，用于 worker 的只读复核确认要回收的正是这张管理卡；
 *  不写权限、不带有效期、不传 mac（mac 由读卡确认须为全零）。 */
export type RecycleManageCardPlan = {
  port: string;
  hotelInfo: string;
  cardKind: 'master' | 'building' | 'floor';
  buildNo: number;
  floorNo: number;
  /** 写前读到的卡身份；反初始化前再读一次必须仍是它（防中途换卡）。 */
  expectedCardId: string;
  /** 可信的参数截止时刻（Unix 毫秒，来自 `initializationDeadlineMs`）。
   *  必须原样透传到 worker，由执行端在 `CE_DeInitCard` **之前**用本机时钟复核剩余时间；
   *  TS 侧最后一次复核到 worker 真正改卡之间隔着进程启动与数次 DLL 调用，只靠 TS 侧检查不够。 */
  paramDeadlineMs: number;
};
/** 构造发给 worker 的管理卡回收请求。同样必须展开整个 plan。 */
export function 构造管理卡回收请求(plan: RecycleManageCardPlan): Record<string, unknown> {
  return { ...plan, operation: 'recycle-manage-card' };
}

/** 保留的**协议形状**（2026-11-10 第二批起，worker 不再产出此结果）。
 *  `verified: true` 只在「拿到可独立验证的回收成功证据」时才允许出现；当前执行端拿不到这类证据：
 *  读回 106 是状态未明，读回「成功且零条权限记录」只是结构形态，同样不构成「已反初始化 / 空白」的证据。
 *  因此 worker 的回收分支一律走 `ok:false` + 受控阶段名，本类型仅用于描述协议，不代表存在成功终态。 */
export type NativeRecycleResult = { ok: true; operation: 'recycle-manage-card'; verified: true; /** 脱敏诊断。 */
  diag?: Record<string, unknown> | null };

/** `verified: true` = worker 已把卡读回来、四个参数逐字段相等。除此之外没有别的成功口径。 */
export type NativeManageCardWrite = { ok: true; operation: 'write-manage-card'; verified: true; /** 脱敏诊断：各阶段厂商返回码/读回计数/是否可能改卡；无则为 undefined。 */
  diag?: Record<string, unknown> | null };
export class TTHotelNativeError extends Error {
  readonly kind: string;
  readonly code: number | null;
  readonly cardMayBeModified: boolean;
  /** 脱敏诊断：worker 记录的管理卡写卡各阶段厂商返回码 / 读回计数 / 是否可能改卡。无则为 null。绝不含 UID、MAC、hotelInfo。 */
  readonly diag: Record<string, unknown> | null;
  constructor(kind: string, code: number | null = null, cardMayBeModified = false, diag: Record<string, unknown> | null = null) {
    super(`TTHotel native ${kind}${code === null ? '' : ` (${code})`}`);
    this.name = 'TTHotelNativeError'; this.kind = kind; this.code = code; this.cardMayBeModified = cardMayBeModified; this.diag = diag;
  }
}

const worker = fileURLToPath(new URL('../../../scripts/tthotel-native-worker.py', import.meta.url));
/** 这三个操作会改动卡内容。**进程层**失败（20s 超时、被信号杀掉、stdout 超 maxBuffer、
 *  输出无法解析）都发生在 DLL 调用之后且拿不到 worker 的自述，无法证明卡没动 ——
 *  一律按「可能已写」上报，由上层转成「结果不明、必须人工确认才能重做」。
 *  漏一个操作就等于给「同一笔写两次」开了口子，故用集合而不是散落的字符串比较。 */
const 改卡操作 = new Set(['replace-room-card', 'clear-room-card', 'cancel-card', 'write-manage-card', 'recycle-manage-card']);
const errorKinds = new Set(['architecture','operation','configuration','exports','busy','response','worker','load','connect','card','read','disconnect','card_changed','identity_unreadable','clear','write','verify','cancel','cancel-verify','card_holds_permission','card_state_unresolved','params_expired','recycle','recycle_card_unexpected','deinit','deinit_success_readback_106','deinit_success_readback_zero_records']);

/** 本机工具进程，不是可直接开放到HTTP的接口。仅支持Windows x64。 */
export class TTHotelNativeBridge {
  static readonly explicitPythonConfigurationVersion=1;
  #dllPath: string;
  #phaseTiming: boolean;
  #pythonPath: string | undefined;
  constructor(dllPath: string, options: {phaseTiming?: boolean; pythonPath?: string} = {}) {
    if (!isAbsolute(dllPath) || !/\.dll$/i.test(dllPath)) throw new TTHotelNativeError('configuration');
    if(options.pythonPath!==undefined&&(!isAbsolute(options.pythonPath)||!options.pythonPath.trim()))throw new TTHotelNativeError('configuration');
    this.#pythonPath=options.pythonPath;
    this.#dllPath = dllPath;
    this.#phaseTiming = options.phaseTiming === true;
  }
  async inspect(): Promise<NativeInspection> {
    const result = await this.#run({ operation: 'inspect' });
    if (result['operation'] !== 'inspect' || result['processBits'] !== 64 || typeof result['dllVersion'] !== 'string'
      || !isObject(result['exports']) || !Object.values(result['exports']).every(v => typeof v === 'boolean'))
      throw new TTHotelNativeError('response');
    return result as NativeInspection;
  }
  async readCard(input: { port: string; hotelInfo: string }): Promise<NativeCardRead> {
    const number = Number(input.port.replace(/^COM/, ''));
    if (!/^COM[1-9][0-9]{0,2}$/.test(input.port) || number > 256 || !input.hotelInfo.trim())
      throw new TTHotelNativeError('configuration');
    const result = await this.#run({ operation: 'read-card', ...input });
    if (result['operation'] !== 'read-card' || !isObject(result['identity']) || !isObject(result['card']))
      throw new TTHotelNativeError('response');
    return result as NativeCardRead;
  }
  async replaceRoomCard(input: RoomCardWrite): Promise<NativeCardWrite> {
    try { validateRoomCardWrite(input); } catch { throw new TTHotelNativeError('configuration'); }
    const result = await this.#run({ ...input, operation: 'replace-room-card' });
    if (result['operation'] !== 'replace-room-card' || result['verified'] !== true)
      throw new TTHotelNativeError('response', null, true);
    return result as NativeCardWrite;
  }
  async clearRoomCard(input:CardClearPlan):Promise<{ok:true;operation:'clear-room-card';verified:true}>{
    try{validateCardClear(input);}catch{throw new TTHotelNativeError('configuration');}
    const result=await this.#run({...input,operation:'clear-room-card'});
    if(result['operation']!=='clear-room-card'||result['verified']!==true)throw new TTHotelNativeError('response',null,true);
    return result as {ok:true;operation:'clear-room-card';verified:true};
  }
  /** 把丢失卡号写入当前空白卡（CE_CancelCard），再回读作废名单（CE_ReadCancellationInfo）核验。
   *  仅验证计划与返回值结构；不推测锁是否刷过——现场刷锁与核验是独立步骤。 */
  async cancelCard(input: CancelCardPlan): Promise<NativeCancelResult> {
    if (!/^COM[1-9][0-9]{0,2}$/.test(input.port) || Number(input.port.slice(3)) > 256 || !input.hotelInfo.trim())
      throw new TTHotelNativeError('configuration');
    if (typeof input.lostCardNumber !== 'string' || !/^\d{6,20}$/.test(input.lostCardNumber))
      throw new TTHotelNativeError('configuration');
    if (!Number.isSafeInteger(input.expiresAtSeconds) || input.expiresAtSeconds <= Math.floor(Date.now() / 1000)
      || input.expiresAtSeconds > 0xffffffff)
      throw new TTHotelNativeError('configuration');
    const result = await this.#run({ ...input, operation: 'cancel-card' });
    if (result['operation'] !== 'cancel-card' || result['verified'] !== true || !isObject(result['info']))
      throw new TTHotelNativeError('response', null, true);
    const 卡号 = result['cancelCardNumber'];
    return {
      ...(result as Record<string, unknown>),
      ok: true, operation: 'cancel-card', verified: true, info: result['info'] as Record<string, unknown>,
      cancelCardNumber: typeof 卡号 === 'string' && 卡号.trim() ? 卡号 : null,
    } as NativeCancelResult;
  }
  /** 只读卡身份（0 扇区 UID）+ 卡内酒店数据。本操作不动卡，任何失败都按 cardMayBeModified=false 上报。
   *
   *  `card === null` 只表示「卡内酒店数据读不出」，不是空白卡的同义词，理由见 `NativeCardIdentity`。 */
  async readIdentity(input: { port: string; hotelInfo: string }): Promise<NativeCardIdentity> {
    const number = Number(input.port.replace(/^COM/, ''));
    if (!/^COM[1-9][0-9]{0,2}$/.test(input.port) || number > 256 || !input.hotelInfo.trim())
      throw new TTHotelNativeError('configuration');
    const result = await this.#run({ operation: 'read-identity', ...input });
    if (result['operation'] !== 'read-identity' || !isObject(result['identity']))
      throw new TTHotelNativeError('response');
    /* 缺 `card` 键按畸形响应处理：把「字段没给」当成「读不出」等于凭空放过一张不知内容的卡。 */
    if (!('card' in result) || (result['card'] !== null && !isObject(result['card'])))
      throw new TTHotelNativeError('response');
    const 码 = result['cardReadCode'];
    if (typeof 码 !== 'number' || !Number.isSafeInteger(码) || 码 < 0)
      throw new TTHotelNativeError('response');
    /* `card === null` 必须有非 0 错误码解释；有数据却报错误码 = 自相矛盾，两者都不接。 */
    if ((result['card'] === null) !== (码 !== 0)) throw new TTHotelNativeError('response');
    return result as NativeCardIdentity;
  }
  /** 写总卡 / 楼栋卡 / 楼层卡：清旧权限 → CE_WriteCard → 读回逐字段核对（全在 worker 内完成）。
   *  `verified: true` 就是「读回已核对」的证据，不是「函数返回 0」。 */
  async writeManageCard(plan: ManageCardWritePlan): Promise<NativeManageCardWrite> {
    if (!/^COM[1-9][0-9]{0,2}$/.test(plan.port) || Number(plan.port.slice(3)) > 256 || !plan.hotelInfo.trim())
      throw new TTHotelNativeError('configuration');
    /* 三类管理卡的 mac 都必须是全零（英文手册 400–430 行参数表）。 */
    if (plan.mac !== '000000000000') throw new TTHotelNativeError('configuration');
    if (!Number.isSafeInteger(plan.buildNo) || !Number.isSafeInteger(plan.floorNo))
      throw new TTHotelNativeError('configuration');
    const 合法 = plan.cardKind === 'master'
      ? plan.buildNo === 0 && plan.floorNo === 0
      : plan.cardKind === 'building'
        ? plan.buildNo >= 1 && plan.buildNo <= 254 && plan.floorNo === 0
        : plan.cardKind === 'floor'
          ? plan.buildNo >= 1 && plan.buildNo <= 254 && plan.floorNo >= 1 && plan.floorNo <= 255
          : false;
    if (!合法) throw new TTHotelNativeError('configuration');
    if (!Number.isSafeInteger(plan.expiresAtSeconds) || plan.expiresAtSeconds <= Math.floor(Date.now() / 1000)
      || plan.expiresAtSeconds > 0xffffffff)
      throw new TTHotelNativeError('configuration');
    /* 可信截止时刻必须存在且是安全整数：否则执行端拿不到「清卡前还剩多久」的判据，
       闸门会被整体绕过。这里只校验形状，不在这里判新鲜度（真正判定在 worker 清卡前）。 */
    if (!Number.isSafeInteger(plan.paramDeadlineMs) || plan.paramDeadlineMs <= 0)
      throw new TTHotelNativeError('configuration');
    if (plan.allowLockOut !== false) throw new TTHotelNativeError('configuration');
    if (typeof plan.expectedCardId !== 'string' || !/^[a-zA-Z0-9]{1,64}$/.test(plan.expectedCardId))
      throw new TTHotelNativeError('configuration');
    const result = await this.#run(构造管理卡写入请求(plan));
    if (result['operation'] !== 'write-manage-card' || result['verified'] !== true)
      throw new TTHotelNativeError('response', null, true);
    const diag = isObject(result['diag']) ? result['diag'] : null;
    return { ok: true, operation: 'write-manage-card', verified: true, diag };
  }
  /** 回收管理卡：把一张已发行的管理卡反初始化为空白卡（worker 内 CE_DeInitCard + 读回分档）。
   *  worker 已判：卡身份匹配、卡可读且为单条全零 MAC 的本酒店管理卡、不带头锁权限、反初始化返回 0。
   *  ★ 但 worker 当前**不产 verified 成功结论**：de-init 之后的读回（106 / 零记录 / 仍带权限）都缺少
   *  可独立验证「已反初始化 / 空白」的证据，一律 `ok:false` + 受控阶段名，由本方法抛 TTHotelNativeError，
   *  上层转 503 card_result_uncertain。这里保留 verified 形状校验，只是不把缺失证据伪装成成功。 */
  async recycleManageCard(plan: RecycleManageCardPlan): Promise<NativeRecycleResult> {
    if (!/^COM[1-9][0-9]{0,2}$/.test(plan.port) || Number(plan.port.slice(3)) > 256 || !plan.hotelInfo.trim())
      throw new TTHotelNativeError('configuration');
    if (!Number.isSafeInteger(plan.buildNo) || !Number.isSafeInteger(plan.floorNo))
      throw new TTHotelNativeError('configuration');
    const 合法 = plan.cardKind === 'master'
      ? plan.buildNo === 0 && plan.floorNo === 0
      : plan.cardKind === 'building'
      ? plan.buildNo >= 1 && plan.buildNo <= 254 && plan.floorNo === 0
      : plan.cardKind === 'floor'
        ? plan.buildNo >= 1 && plan.buildNo <= 254 && plan.floorNo >= 1 && plan.floorNo <= 255
        : false;
    if (!合法) throw new TTHotelNativeError('configuration');
    /* 可信截止时刻必须存在且是安全整数：否则执行端拿不到「反初始化前还剩多久」的判据，
       闸门会被整体绕过。这里只校验形状，不在这里判新鲜度（真正判定在 worker 反初始化前）。 */
    if (!Number.isSafeInteger(plan.paramDeadlineMs) || plan.paramDeadlineMs <= 0)
      throw new TTHotelNativeError('configuration');
    if (typeof plan.expectedCardId !== 'string' || !/^[a-zA-Z0-9]{1,64}$/.test(plan.expectedCardId))
      throw new TTHotelNativeError('configuration');
    const result = await this.#run(构造管理卡回收请求(plan));
    if (result['operation'] !== 'recycle-manage-card' || result['verified'] !== true)
      throw new TTHotelNativeError('response', null, true);
    const diag = isObject(result['diag']) ? result['diag'] : null;
    return { ok: true, operation: 'recycle-manage-card', verified: true, diag };
  }
  /**
   * 受控脱敏诊断：把白名单诊断连同卡数据无关的 `op_id` 写一行 stderr。
   *
   * 成功**与**失败路径都走这里 —— 失败（写卡核对不通过、读卡返回 106、发卡器忙等）
   * 同样需要这条记录，否则现场只剩最终 503，无法回溯清卡/写卡/读回各阶段返回码。
   * 绝不打印 UID、MAC、hotelInfo；日志通道坏了也不许把业务结论改掉。
   * `op_id` 是卡数据无关的一次写卡调用关联标识，供下游（请求日志）把它与具体请求对上。
   */
  #emitDiag(diag: Record<string, unknown>, opId: string): void {
    diag['op_id'] = opId;
    try {
      process.stderr.write(JSON.stringify({ op_id: opId, manage_card_diag: diag }) + '\n');
    } catch {
      // 日志通道坏了不能把业务结论也改掉
    }
  }

  async #run(values: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (process.platform !== 'win32' || process.arch !== 'x64') throw new TTHotelNativeError('architecture');
    const 可能已写 = 改卡操作.has(String(values['operation']));
    // 卡数据无关的关联标识：每次本机写卡调用生成一个，用于把脱敏诊断日志与本次操作（及请求日志）关联。
    const opId = randomUUID();
    const cwd = await mkdtemp(join(tmpdir(), 'tthotel-probe-'));
    try {
      const exe = this.#pythonPath ?? process.env['TTHOTEL_PYTHON'];
      if (!exe || !isAbsolute(exe)) throw new TTHotelNativeError('configuration');
      const text = await new Promise<string>((accept, reject) => {
        // Python隔离模式：不加载当前目录/用户站点包，不修改Windows执行策略。
        const child = execFile(exe, ['-I',worker], {
          cwd, windowsHide: true, timeout: 20_000, maxBuffer: 1_048_576, encoding: 'utf8',
        }, (error, stdout) => {
          if (error) reject(new TTHotelNativeError('worker', null, 可能已写));
          else accept(stdout);
        });
        child.stdin?.on('error', () => reject(new TTHotelNativeError('worker', null, 可能已写)));
        child.stdin?.end(JSON.stringify({ ...values, dllPath: this.#dllPath, ...(this.#phaseTiming ? {phaseTiming: true} : {}) }));
      });
      let result: unknown;
      try { result = JSON.parse(text.replace(/^\uFEFF/, '').trim()); } catch { throw new TTHotelNativeError('response', null, 可能已写); }
      if (!isObject(result)) throw new TTHotelNativeError('response', null, 可能已写);
      if (result['ok'] !== true) {
        const kind = typeof result['kind'] === 'string' && errorKinds.has(result['kind']) ? result['kind'] : 'worker';
        const code = typeof result['code'] === 'number' && Number.isSafeInteger(result['code']) ? result['code'] : null;
        const mayBeModified = result['cardMayBeModified'] === true
          || (可能已写 && typeof result['cardMayBeModified'] !== 'boolean');
        const diag = isObject(result['diag']) ? result['diag'] : null;
        /* 失败同样要留痕：清卡/写卡/读回各阶段返回码对排障是必需的，否则只剩最终 503 反推。
           op_id 一并写入，供下游请求日志把它与具体请求对上。 */
        if (diag) this.#emitDiag(diag, opId);
        throw new TTHotelNativeError(kind, code, mayBeModified, diag);
      }
      // 受控脱敏诊断落 stderr：仅当本次操作带白名单诊断时，写一行 {op_id, manage_card_diag}——
      // 只含各阶段厂商返回码/读回计数/是否可能改卡 + 卡数据无关的 op_id，绝不打印 UID、MAC、hotelInfo。
      // 由启动脚本的 2> 重定向落盘（部署必备），用于现场排查 7540 类写回问题。
      if (isObject(result['diag'])) this.#emitDiag(result['diag'] as Record<string, unknown>, opId);
      return result;
    } finally {
      // 只清除此调用通过mkdtemp创建的目录，不接受用户提供的删除路径。
      if (resolve(dirname(cwd)) === resolve(tmpdir()) && basename(cwd).startsWith('tthotel-probe-'))
        await rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
  }
}
// 保留只读阶段调用方的旧名称。
export { TTHotelNativeBridge as TTHotelNativeReader };
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

