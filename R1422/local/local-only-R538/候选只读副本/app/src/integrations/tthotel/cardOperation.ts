import { open, mkdir, readFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { validateRoomCardWrite, type RoomCardWrite } from './roomCardWrite.ts';
import { TTHotelNativeError, type NativeCardWrite } from './nativeReader.ts';
import {cardPublicError,PUBLIC_CARD_ERRORS} from './publicError.ts';

export type CardOperationContext = { operationId: string; hotelId: number; actorId: number; roomId: number };
export type CardOperationResult = {
  error?:string;
  state: 'verified' | 'failed' | 'needs_review';
  cardMayBeModified: boolean;
};

/** 独立本机日志，尚未替代业务数据库审计。操作号由服务端生成，不接受网页传入文件路径。 */
export class LocalCardOperationJournal {
  private readonly directory: string;
  constructor(directory: string) {
    if (!isAbsolute(directory)) throw new Error('Invalid operation directory');
    this.directory = directory;
  }
  private path(context: CardOperationContext, suffix: string): string {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(context.operationId)
        || ![context.hotelId, context.actorId, context.roomId].every(n => Number.isSafeInteger(n) && n > 0))
      throw new Error('Invalid operation context');
    return join(this.directory, `${context.hotelId}-${context.operationId}.${suffix}.json`);
  }
  async claim(context: CardOperationContext, expiresAtSeconds: number): Promise<void> {
    const path = this.path(context, 'started');
    await mkdir(this.directory, { recursive: true });
    await this.writeOnce(path, { ...context, expiresAtSeconds, startedAt: new Date().toISOString() });
  }
  async finish(context: CardOperationContext, result: CardOperationResult): Promise<void> {
    await this.writeOnce(this.path(context, 'result'), { ...result, finishedAt: new Date().toISOString() });
  }
  async status(context: CardOperationContext): Promise<CardOperationResult | { state: 'pending_review' } | null> {
    try { await readFile(this.path(context, 'started'), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    try {
      const result = JSON.parse(await readFile(this.path(context, 'result'), 'utf8')) as CardOperationResult;
      if (!['verified', 'failed', 'needs_review'].includes(result.state) || typeof result.cardMayBeModified !== 'boolean')
        return { state: 'pending_review' };
      return { state: result.state, cardMayBeModified: result.cardMayBeModified,
        ...(typeof result.error==='string'&&PUBLIC_CARD_ERRORS.has(result.error)?{error:result.error}:{}) };
    } catch { return { state: 'pending_review' }; }
  }
  private async writeOnce(path: string, value: unknown): Promise<void> {
    const file = await open(path, 'wx', 0o600);
    try { await file.writeFile(JSON.stringify(value)); await file.sync(); }
    finally { await file.close(); }
  }
}

/** 「还没碰到卡就被业务规则拦下」的专用信号。
 *
 *  为什么需要它：`beforeWrite` 在串行槽位内执行，而槽位外面套着「写卡异常一律转成
 *  needs_review」的兜底。如果闸门的拒绝也走那条兜底，一次**根本没写**的请求就会被报成
 *  「结果不明、请核实卡」——既吓人又逼员工做无意义的只读核对。
 *  所以闸门拒绝用这个类型穿透，由调用方还原成原来的业务错误码。 */
export class CardWriteBlockedError extends Error {
  readonly reason: string;
  /** 是否保证发生在「写入之前」：true = 确定零写（可 resolve not_written）；
   *  false = 写中/无权限等无法推断零写的情形（保持 open，报结果不明）。
   *  默认 true，保持住客卡/退卡单参调用（`new CardWriteBlockedError(reason)`）的旧语义。 */
  readonly preWrite: boolean;
  constructor(reason: string, preWrite = true) { super('Card write blocked'); this.reason = reason; this.preWrite = preWrite; }
}

/** 内部编排层。授权必须来自服务端当前身份/房间映射，不能直接信任浏览器提交的上下文。 */
export async function executeCardOperation(input: {
  context: CardOperationContext;
  plan: RoomCardWrite;
  authorize: (context: CardOperationContext, plan: RoomCardWrite) => Promise<void>;
  journal: LocalCardOperationJournal;
  /** 在**串行写卡槽位内**、紧贴写卡之前执行的一次检查（未核实闸门的最后一道）。
   *  放进槽位才算真的关掉了「A 写完变待核实、B 的旧预览照样确认」这条缝。 */
  beforeWrite?: () => Promise<void>;
  bridge: { replaceRoomCard(plan: RoomCardWrite, hooks?: { beforeWrite?: () => Promise<void> }): Promise<NativeCardWrite> };
}): Promise<CardOperationResult> {
  // 创建本次快照，防止等待授权期间调用方修改待写入的房间、卡号或截止时间。
  const context = { ...input.context };
  const plan: RoomCardWrite = { ...input.plan, room: { ...input.plan.room },
    ...(input.plan.expectedCurrentRoom?{expectedCurrentRoom:{...input.plan.expectedCurrentRoom}}:{}) };
  validateRoomCardWrite(plan);
  await input.authorize({ ...context }, { ...plan, room: { ...plan.room } });
  validateRoomCardWrite(plan);
  // claim 使用排他创建并落盘。失败/重复操作在任何硬件修改前中止；不自动重试。
  await input.journal.claim(context, plan.room.expiresAtSeconds);
  let result: CardOperationResult;
  try {
    const written = await input.bridge.replaceRoomCard(plan, { beforeWrite: input.beforeWrite });
    result = written.verified === true
      ? { state: 'verified', cardMayBeModified: true }
      : { state: 'needs_review', cardMayBeModified: true };
  } catch (error) {
    /* 闸门/落库失败：一个字节都没写，不能报成「结果不明」。原样往上传。 */
    if (error instanceof CardWriteBlockedError) throw error;
    const modified = error instanceof TTHotelNativeError ? error.cardMayBeModified : true;
    result = { state: modified ? 'needs_review' : 'failed', cardMayBeModified: modified,error:cardPublicError(error) };
  }
  try { await input.journal.finish(context, result); }
  catch { return { state: 'needs_review', cardMayBeModified: result.cardMayBeModified }; }
  return result;
}
