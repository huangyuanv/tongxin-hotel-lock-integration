/**
 * 房卡「写入结果待核实」台账（服务端持久化，第九批）。
 *
 * 为什么不能只在浏览器内存里记：
 * 发卡 / 续卡 / 退卡最危险的状态不是「失败」，而是**不知道有没有写进去**。
 * 如果这张「不知道」只活在当前标签页里，员工刷新一下、重登一次、换个人接班，
 * 同一张卡就变成了一张全新的卡，可以再写一次——上一笔真实写入被覆盖，
 * 卡里最终是什么内容、写过几次，事后没有任何可查依据。
 *
 * 这里只存核实需要的最小事实，且**不接受客户端自述结论**：
 * 解除待核实必须由服务端把同一张卡读回来、与台账里的目标/旧值比对之后才落状态。
 * 刻意不存：口令、会话令牌、酒店密钥、厂商参数、门锁 MAC、卡内密钥数据。
 */

import {randomUUID} from 'node:crypto';
import type {QueryExecutor} from '../db/executor.ts';
import {MANAGE_CARD_DIGEST_MAX_LENGTH} from '../domain/manageCard.ts';

/** 存储异常的诊断出口。
 *
 *  为什么需要它：本 repository 的写入口一律 **fail-closed**（失败就返回 null / store_unavailable，
 *  不把异常抛给调用方），这是对的 —— 上层必须能分辨「写入没被认领」。
 *  但代价是**真实原因被吞掉**：2026-11-07 现场管理卡「确认写卡」恒返回 503
 *  `card_review_store_unavailable`，服务端日志里只有 `error: null`，
 *  实际原因是 `param_digest` 超列宽触发 SQL 截断错误。没有这条通道，现场只能靠猜。
 *
 *  所以：对外结论不变（仍是 store_unavailable），但把底层异常交给本 sink 记一行。
 *  sink 收到的是**原始异常描述（未脱敏）**；脱敏由生产侧 sink 负责 ——
 *  `failureLog.cardReviewStoreErrorSink` 会对 message 调用 `redactSensitiveText` 再写 stderr。
 *  这样脱敏规则只有一份，repository 不需要知道哪些字样算敏感。
 *
 *  ★ 为什么是**必填**而不是可选（Codex 第 6 轮指出）：做成可选时，「新增一个构造点忘了接」
 *  就是又一条静默丢失原因的路径 —— 事实上本轮就发现 `createCardDesk.ts` 这个第三处构造点
 *  仍在用无 sink 的写法。现在类型系统强制每个构造点显式表态：
 *  生产入口传 `cardReviewStoreErrorSink`，测试传一个显式空实现。
 *  不给默认值 = 不给「忘了」留后门。 */
export type CardReviewStoreErrorSink = (info: {
  where: 'open' | 'claim' | 'occupancy';
  name: string;
  code: string | null;
  message: string;
}) => void;

/** 把任意抛出物压成可记录的形状；不做脱敏（脱敏由注入方负责，保证与失败日志同一套规则）。 */
function 描述异常(e: unknown): {name: string; code: string | null; message: string} {
  if (e instanceof Error) {
    const 袋 = e as {code?: unknown; number?: unknown};
    const 码 = typeof 袋.code === 'string' ? 袋.code : (typeof 袋.number === 'number' ? String(袋.number) : null);
    return {name: e.name === '' ? 'Error' : e.name, code: 码, message: e.message === '' ? '(no message)' : e.message};
  }
  return {name: 'NonErrorThrown', code: null, message: String(e)};
}

export type CardReviewOperation = 'issue' | 'renew' | 'return' | 'manage';
export type CardReviewState = 'open' | 'resolved';
/** written = 读回证明这次写入已经生效；not_written = 读回证明卡内仍是旧内容。 */
export type CardReviewOutcome = 'written' | 'not_written';

/** 管理卡原子认领结果：调用方**仅当 created 才写卡**——这是堵住跨进程双写的关键判别。 */
export type ClaimManageCardResult =
  | { status: 'created'; reviewId: string }
  /* `reason` 一并带出：`outcome = not_written` 的重放要按当时存下的原因回答（见 service 的 零写重放）。 */
  | { status: 'existing'; reviewId: string; outcome: CardReviewOutcome | null; state: CardReviewState; paramDigest: string | null; reason: string | null }
  | { status: 'card_pending'; reviewId: string }
  | { status: 'store_unavailable' };

export type CardReviewRecord = {
  reviewId: string;
  operationId: string;
  operationType: CardReviewOperation;
  roomId: number | null;
  cardNumber: string;
  /** 参数绑定摘要（仅管理卡写入；住客卡/退卡为 null）。用于同 operationId 重放时比对参数是否一致。 */
  paramDigest: string | null;
  expectedExpiresSeconds: number | null;
  previousExpiresSeconds: number | null;
  /** 写卡前那次读到的**卡内完整内容指纹**（`卡内容指纹()` 的输出）。
   *
   *  为什么必须存它：光有「目标有效期」和「旧有效期」证明不了「这次没写进去」。
   *  典型半写状态 —— 清空成功、写新房失败 —— 卡内本房权限为 0，
   *  如果按「本房没权限 ⇒ 没写」判，就会把一张**已经被改坏**的卡当成「原样未动」放行，
   *  员工拿着它去开门，门开不了，台账却已经关了。指纹相等才能证明「卡内一个字节都没变」。 */
  previousFingerprint: string | null;
  state: CardReviewState;
  outcome: CardReviewOutcome | null;
  reason: string | null;
  actorCredentialId: number;
  createdAt: string;
  resolvedAt: string | null;
  resolvedByCredentialId: number | null;
};

/** 卡务层只需要这七个动作；正式实现是 CardReviewRepository，单测可注入内存实现。 */
export type CardReviewPort = {
  open(input: OpenReviewInput): Promise<string | null>;
  /** 管理卡专用原子认领：一次性判定 created/existing/card_pending/store_unavailable；仅 created 允许写卡。 */
  claimManageCard(input: OpenReviewInput): Promise<ClaimManageCardResult>;
  listOpen(hotelId: number): Promise<CardReviewRecord[]>;
  /** 按操作类型列未核实记录。管理卡有独立的人工核实入口，必须能把发卡/退卡记录挡在外面。 */
  listOpenByType(hotelId: number, operationType: CardReviewOperation): Promise<CardReviewRecord[]>;
  findOpenByCard(hotelId: number, cardNumber: string, 排除操作号?: string): Promise<CardReviewRecord | null>;
  findById(hotelId: number, reviewId: string): Promise<CardReviewRecord | null>;
  /** 按**已持久化的操作号**查这一笔的真实去向。
   *  用于「服务端已经写完，但响应在网络上丢了」：客户端只知道操作号，
   *  必须能问出「这笔到底写没写」，而不是靠再发一张卡来消除不确定。 */
  findByOperation(hotelId: number, operationId: string): Promise<CardReviewRecord | null>;
  resolve(hotelId: number, reviewId: string, outcome: CardReviewOutcome, resolvedBy: number, reason?: string): Promise<boolean>;
  noteUnclear(hotelId: number, reviewId: string, reason: string): Promise<void>;
  /** writer 已报告写入完成、但尚未经「读回核对」的过渡子态：state 仍 open、只更新 reason，不落 outcome。
   *  返回是否真的改到了这一行（行不存在或已 resolved 则 false）。 */
  markWriterReported(hotelId: number, reviewId: string): Promise<boolean>;
};

export type OpenReviewInput = {
  hotelId: number;
  operationId: string;
  operationType: CardReviewOperation;
  /** 管理卡（总卡/应急卡等）未必绑房号 → 允许 null；住客卡/退卡仍传真实房号（正数）。 */
  roomId: number | null;
  cardNumber: string;
  /** 参数绑定摘要：同 operationId 重放时比对参数是否一致；住客卡/退卡不传（置 null）。 */
  paramDigest: string | null;
  expectedExpiresSeconds: number | null;
  previousExpiresSeconds: number | null;
  /** 写卡前的卡内容指纹：证明「没写」的唯一硬证据。读不出就存 null，
   *  此后该记录**只可能**判 written 或保持 open，永远不会被判 not_written。 */
  previousFingerprint: string | null;
  reason: string | null;
  actorCredentialId: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 时间列一律以 UTC 字面 + `Z` 读出：驱动可能给 Date、也可能给不带时区的字符串，
 *  不带时区按本机时区解释会整体差 8 小时，宁可显式转换。 */
const SELECT_COLUMNS = `
  review_id, operation_id, operation_type, room_id, card_number, param_digest,
  expected_expires_seconds, previous_expires_seconds, previous_fingerprint, state, outcome, reason,
  actor_credential_id,
  CONVERT(VARCHAR(23), created_at, 126) + 'Z' AS created_at_utc,
  CASE WHEN resolved_at IS NULL THEN NULL ELSE CONVERT(VARCHAR(23), resolved_at, 126) + 'Z' END AS resolved_at_utc,
  resolved_by_credential_id`;

function 转号码(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

function 转记录(row: Record<string, unknown>): CardReviewRecord {
  const 类型 = String(row['operation_type'] ?? '');
  const 状态 = String(row['state'] ?? '');
  const 结论 = row['outcome'] === null || row['outcome'] === undefined ? null : String(row['outcome']);
  return {
    reviewId: String(row['review_id'] ?? ''),
    operationId: String(row['operation_id'] ?? ''),
    operationType: (类型 === 'issue' || 类型 === 'renew' || 类型 === 'return' || 类型 === 'manage' ? 类型 : 'issue'),
    roomId: 转号码(row['room_id']),
    paramDigest: row['param_digest'] === null || row['param_digest'] === undefined ? null : String(row['param_digest']),
    cardNumber: String(row['card_number'] ?? ''),
    expectedExpiresSeconds: 转号码(row['expected_expires_seconds']),
    previousExpiresSeconds: 转号码(row['previous_expires_seconds']),
    previousFingerprint: row['previous_fingerprint'] === null || row['previous_fingerprint'] === undefined
      ? null : String(row['previous_fingerprint']),
    state: (状态 === 'resolved' ? 'resolved' : 'open'),
    outcome: (结论 === 'written' || 结论 === 'not_written' ? 结论 : null),
    reason: row['reason'] === null || row['reason'] === undefined ? null : String(row['reason']),
    actorCredentialId: 转号码(row['actor_credential_id']) ?? 0,
    createdAt: String(row['created_at_utc'] ?? ''),
    resolvedAt: row['resolved_at_utc'] === null || row['resolved_at_utc'] === undefined ? null : String(row['resolved_at_utc']),
    resolvedByCredentialId: 转号码(row['resolved_by_credential_id']),
  };
}

export class CardReviewRepository implements CardReviewPort {
  private readonly db: QueryExecutor;
  private readonly 存储异常: CardReviewStoreErrorSink;
  constructor(db: QueryExecutor, options: {storeErrorSink: CardReviewStoreErrorSink}) {
    this.db = db;
    this.存储异常 = options.storeErrorSink;
  }

  /** 记一行底层存储异常；sink 自己炸了也不能把业务结论改掉。 */
  private 记异常(where: 'open' | 'claim' | 'occupancy', e: unknown): void {
    try { this.存储异常({where, ...描述异常(e)}); } catch { /* sink 故障不影响业务结论 */ }
  }

  /** 写卡前先落持久意图；若结果不明，保持 open 等待读回核实。
   *  重复操作号由唯一约束挡住，返回 null 而不是抛出，避免把已完成的写卡结果又抹成失败。 */
  async open(input: OpenReviewInput): Promise<string | null> {
    this.校验Open输入(input);
    const reviewId = randomUUID();
    const 已存在 = await this.db.query<Record<string, unknown>>(
      `SELECT TOP (1) review_id FROM dbo.card_review WHERE hotel_id=@hotelId AND operation_id=@operationId;`,
      {hotelId: input.hotelId, operationId: input.operationId});
    if (已存在.length === 1) return String(已存在[0]!['review_id'] ?? '') || null;
    try {
      const 影响 = await this.db.run(`
        INSERT INTO dbo.card_review (
          review_id, hotel_id, operation_id, operation_type, room_id, card_number, param_digest,
          expected_expires_seconds, previous_expires_seconds, previous_fingerprint,
          state, outcome, reason, actor_credential_id, created_at
        ) VALUES (
          @reviewId, @hotelId, @operationId, @operationType, @roomId, @cardNumber, @paramDigest,
          @expectedSeconds, @previousSeconds, @previousFingerprint,
          N'open', NULL, @reason, @actorCredentialId, SYSUTCDATETIME()
        );`,
        {reviewId, hotelId: input.hotelId, operationId: input.operationId, operationType: input.operationType,
          roomId: input.roomId, cardNumber: input.cardNumber, paramDigest: input.paramDigest,
          expectedSeconds: input.expectedExpiresSeconds, previousSeconds: input.previousExpiresSeconds,
          previousFingerprint: input.previousFingerprint === null ? null : String(input.previousFingerprint).slice(0, 1000),
          reason: input.reason, actorCredentialId: input.actorCredentialId});
      return 影响 === 1 ? reviewId : null;
    } catch (e) {
      /* 唯一约束冲突（被并发抢走同一 open）或存储故障：返回 null，绝不把约束冲突当「已认领」。
         调用方凭 null 回查 findByOperation 区分 card_review_pending 与 card_review_store_unavailable。
         底层原因交给诊断 sink：对外结论不变，但不能再让「列宽超限」和「断连」长得一模一样。 */
      this.记异常('open', e);
      return null;
    }
  }

  /** 管理卡专用**原子认领**：一次性决定本请求是「我创建了这条意图」还是「别人已认领 / 同卡被占用 / 存储不可用」。
   *  返回判别结果，调用方**仅当 created 才写卡**——这是堵住跨进程双写的关键：
   *  单进程靠 StationQueue 串行已够；但两个进程各自持 StationQueue、共享同一数据库时，
   *  只有「数据库层原子认领」才能保证同 operationId 只有一个请求拿到 created。
   *
   *  SQL 用 `INSERT…SELECT…WHERE NOT EXISTS(SELECT 1 FROM card_review WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id AND operation_id)`
   *  —— HOLDLOCK 把「是否存在该操作号」的判定提升到串行化，两个并发事务只有一个能插入，
   *  另一个读到已存在的行返回 existing（绝不会拿到 created 然后重复写）。 */
  async claimManageCard(input: OpenReviewInput): Promise<ClaimManageCardResult> {
    this.校验Open输入(input);
    /* 管理卡专用认领：只接受 manage 操作；住客卡/退卡走 open。 */
    if (input.operationType !== 'manage') throw new Error('claimManageCard only supports manage operation');
    const reviewId = randomUUID();
    const 参数 = {reviewId, hotelId: input.hotelId, operationId: input.operationId, operationType: input.operationType,
      roomId: input.roomId, cardNumber: input.cardNumber, paramDigest: input.paramDigest,
      expectedSeconds: input.expectedExpiresSeconds, previousSeconds: input.previousExpiresSeconds,
      previousFingerprint: input.previousFingerprint === null ? null : String(input.previousFingerprint).slice(0, 1000),
      reason: input.reason, actorCredentialId: input.actorCredentialId};
    try {
      const 影响 = await this.db.run(`
        INSERT INTO dbo.card_review (
          review_id, hotel_id, operation_id, operation_type, room_id, card_number, param_digest,
          expected_expires_seconds, previous_expires_seconds, previous_fingerprint,
          state, outcome, reason, actor_credential_id, created_at
        )
        SELECT @reviewId, @hotelId, @operationId, @operationType, @roomId, @cardNumber, @paramDigest,
          @expectedSeconds, @previousSeconds, @previousFingerprint,
          N'open', NULL, @reason, @actorCredentialId, SYSUTCDATETIME()
        WHERE NOT EXISTS (
          SELECT 1 FROM dbo.card_review WITH (UPDLOCK, HOLDLOCK)
          WHERE hotel_id=@hotelId AND operation_id=@operationId
        );`, 参数);
      if (影响 === 1) return { status: 'created', reviewId };
      /* 0 行：操作号已存在（任何状态）。回查既有记录，让调用方依其真实持久状态重放。 */
      const 现有 = await this.db.query<Record<string, unknown>>(
        `SELECT TOP (1) ${SELECT_COLUMNS} FROM dbo.card_review WHERE hotel_id=@hotelId AND operation_id=@operationId;`,
        {hotelId: input.hotelId, operationId: input.operationId});
      if (现有.length === 1) {
        const r = 转记录(现有[0]!);
        return { status: 'existing', reviewId: r.reviewId, outcome: r.outcome, state: r.state,
          paramDigest: r.paramDigest, reason: r.reason };
      }
      /* 操作号记录既不存在也没插进去，且同卡无占用 → 存储不可用；**绝不虚构 card_pending**。 */
      const 占用 = await this.安全查占用(input.hotelId, input.cardNumber);
      if (占用) return { status: 'card_pending', reviewId: 占用.reviewId };
      return { status: 'store_unavailable' };
    } catch (e) {
      /* INSERT 被「同卡(open,manage)过滤唯一索引」挡下 → 同卡被占用；否则存储故障。
         回查（含占用查询）一律做容错包装，绝不逸出未分类错误。
         底层异常先记一行：`store_unavailable` 对操作员是一句话，对排障必须是可查的原因。 */
      this.记异常('claim', e);
      const 占用 = await this.安全查占用(input.hotelId, input.cardNumber);
      if (占用) return { status: 'card_pending', reviewId: 占用.reviewId };
      return { status: 'store_unavailable' };
    }
  }

  /** 同卡占用查询的容错包装：任何异常都返回 null（交调用方按 store_unavailable 处理），不逸出未分类错误。 */
  private async 安全查占用(hotelId: number, cardNumber: string): Promise<CardReviewRecord | null> {
    try { return await this.findOpenByCard(hotelId, cardNumber); }
    catch (e) { this.记异常('occupancy', e); return null; }
  }

  private 校验Open输入(input: OpenReviewInput): void {
    if (!UUID.test(input.operationId)) throw new Error('Invalid review operation id');
    if (!Number.isSafeInteger(input.hotelId) || input.hotelId <= 0) throw new Error('Invalid review hotel');
    /* 住客卡/退卡/续卡（非 manage）必须有有效房号；管理卡可绑房可为 null（总卡/应急卡未必绑房）。
       这条与「建库 CHECK 约束」互为双保险——代码先拦，库约束兜底（见迁移）。 */
    if (input.operationType !== 'manage') {
      if (input.roomId === null || !Number.isSafeInteger(input.roomId) || input.roomId <= 0)
        throw new Error('Invalid review room');
    } else if (input.roomId !== null && (!Number.isSafeInteger(input.roomId) || input.roomId <= 0)) {
      throw new Error('Invalid review room');
    }
    if (typeof input.cardNumber !== 'string' || !input.cardNumber.trim()) throw new Error('Invalid review card');
    /* 同一类问题的第二处：card_number 是 NVARCHAR(64)。这里提前拒绝的目的**不是**阻挡「截断后两卡碰撞」——
       实测量到的行为是 SQL Server 直接报错终止语句，不会静默截断落库。
       提前拒是为了两件事：① 不让一个输入问题伪装成「存储不可用」，把排障引到错误的层；
       ② 由代码而不是驱动来定义「什么样的卡身份可以进台账」。 */
    if (input.cardNumber.length > 64) throw new Error('Invalid review card: too long for column');
    if (!Number.isSafeInteger(input.actorCredentialId) || input.actorCredentialId <= 0) throw new Error('Invalid review actor');
    /* paramDigest 是 NVARCHAR(64)。超长时**必须在这里炸**：
       交给数据库就是「String or binary data would be truncated」，被下层 catch 吞成
       store_unavailable —— 2026-11-07 现场 503 就是这么来的（摘要是 67 字符）。
       这类是编程错误，不该伪装成「存储不可用」，也不该被截断后当成另一笔参数。 */
    if (input.paramDigest !== null) {
      if (typeof input.paramDigest !== 'string' || input.paramDigest === '')
        throw new Error('Invalid review param digest');
      if (input.paramDigest.length > MANAGE_CARD_DIGEST_MAX_LENGTH)
        throw new Error('Invalid review param digest: too long for column');
    }
  }

  /** 本酒店所有尚未核实的记录（不按房间过滤：调用方负责按岗位可见范围裁剪）。 */
  async listOpen(hotelId: number): Promise<CardReviewRecord[]> {
    if (!Number.isSafeInteger(hotelId) || hotelId <= 0) return [];
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT TOP (200) ${SELECT_COLUMNS} FROM dbo.card_review
       WHERE hotel_id=@hotelId AND state=N'open' ORDER BY created_at DESC;`, {hotelId});
    return rows.map(转记录);
  }

  /** 按操作类型列未核实记录。管理卡的人工核实只认 manage 行，不能把发卡/退卡记录捞进来。 */
  async listOpenByType(hotelId: number, operationType: CardReviewOperation): Promise<CardReviewRecord[]> {
    if (!Number.isSafeInteger(hotelId) || hotelId <= 0) return [];
    if (operationType !== 'issue' && operationType !== 'renew' && operationType !== 'return' && operationType !== 'manage') return [];
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT TOP (200) ${SELECT_COLUMNS} FROM dbo.card_review
       WHERE hotel_id=@hotelId AND state=N'open' AND operation_type=@operationType
       ORDER BY created_at DESC;`, {hotelId, operationType});
    return rows.map(转记录);
  }

  /** 这张卡（本酒店）还有没有未核实记录（**所有操作类型**）；回收入口在读卡之后用它做拦截——
   *  同卡任何未决操作（含 issue/renew/return/manage 结果不明）的卡内证据都可能在反初始化时被毁，故一律拦下。
   *  `排除操作号` 用于写入槽位里的最后一道闸：这一次请求自己刚落的那条意图不算「别人的」。
   *  **必须在 SQL 里排除**，不能在返回结果里挑：自己那条一定是最新的，
   *  先取 TOP 1 再排除，会把别人更早那条 open 记录整个挡在视野外。
   *  注意：查询覆盖所有操作类型（读侧阻断），但库上「同卡(open,manage)过滤唯一索引」只覆盖 manage 写入——
   *  它仅用于 manage 认领的写侧原子保障；跨类型（如 room 与 manage 同 UID）并发若尚无统一原子保护，则保留为未闭合项，
   *  本系统不宣称该场景安全支持。 */
  async findOpenByCard(hotelId: number, cardNumber: string, 排除操作号?: string): Promise<CardReviewRecord | null> {
    if (!Number.isSafeInteger(hotelId) || hotelId <= 0) return null;
    if (typeof cardNumber !== 'string' || !cardNumber.trim()) return null;
    const 排除 = typeof 排除操作号 === 'string' && UUID.test(排除操作号) ? 排除操作号 : null;
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT TOP (1) ${SELECT_COLUMNS} FROM dbo.card_review
       WHERE hotel_id=@hotelId AND card_number=@cardNumber AND state=N'open'
         AND (@exclude IS NULL OR operation_id<>@exclude)
       ORDER BY created_at DESC;`,
      {hotelId, cardNumber, exclude: 排除});
    return rows.length === 1 ? 转记录(rows[0]!) : null;
  }

  /** 按操作号找（同一操作号在 confirm 里回填与后续核实都用得上）。 */
  async findByOperation(hotelId: number, operationId: string): Promise<CardReviewRecord | null> {
    if (!Number.isSafeInteger(hotelId) || hotelId <= 0 || !UUID.test(operationId)) return null;
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT TOP (1) ${SELECT_COLUMNS} FROM dbo.card_review WHERE hotel_id=@hotelId AND operation_id=@operationId;`,
      {hotelId, operationId});
    return rows.length === 1 ? 转记录(rows[0]!) : null;
  }

  async findById(hotelId: number, reviewId: string): Promise<CardReviewRecord | null> {
    if (!Number.isSafeInteger(hotelId) || hotelId <= 0 || !UUID.test(reviewId)) return null;
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT TOP (1) ${SELECT_COLUMNS} FROM dbo.card_review WHERE hotel_id=@hotelId AND review_id=@reviewId;`,
      {hotelId, reviewId});
    return rows.length === 1 ? 转记录(rows[0]!) : null;
  }

  /** 只在「仍为 open」时落结论；返回是否真的改到了这一行。
   *  两个窗口同时核实同一张卡时，只有一个能改到 1 行，另一个必须知道没生效。 */
  /** 落定结论。`reason` 可选：`not_written` 时把**首次失败原因**一起存下来，
   *  否则同一个操作号重放只能回一句笼统的 `card_write_failed` ——
   *  首次说「这张卡上有客人权限」（可换卡重来），重放却说「写卡失败」（让人去核实），
   *  同一个事实两种说法，会把操作员带到错误的下一步。只在 outcome != written 时才写。
   */
  async resolve(
    hotelId: number, reviewId: string, outcome: CardReviewOutcome, resolvedBy: number, reason?: string,
  ): Promise<boolean> {
    if (!UUID.test(reviewId) || !Number.isSafeInteger(hotelId) || !Number.isSafeInteger(resolvedBy)) return false;
    /* reason 只允许受限字符集：它会原样回给前端当错误码，不能变成自由文本注入点。 */
    const 原因 = typeof reason === 'string' && /^[a-z_]{1,64}$/.test(reason) && outcome !== 'written' ? reason : null;
    const 影响 = await this.db.run(
      `UPDATE dbo.card_review SET state=N'resolved', outcome=@outcome, resolved_at=SYSUTCDATETIME(),
         resolved_by_credential_id=@resolvedBy,
         reason=CASE WHEN @reason IS NULL THEN reason ELSE @reason END
       WHERE hotel_id=@hotelId AND review_id=@reviewId AND state=N'open';`,
      {hotelId, reviewId, outcome, resolvedBy, reason: 原因});
    return 影响 === 1;
  }

  /** 记录「这次读回不足以判断」的事实（仍保持 open，只更新原因）。
   *  不落结论：宁可让员工再读一次，也不要把「不确定」写成「没写」。 */
  async noteUnclear(hotelId: number, reviewId: string, reason: string): Promise<void> {
    if (!UUID.test(reviewId) || !Number.isSafeInteger(hotelId)) return;
    await this.db.run(
      `UPDATE dbo.card_review SET reason=@reason WHERE hotel_id=@hotelId AND review_id=@reviewId AND state=N'open';`,
      {hotelId, reviewId, reason: String(reason).slice(0, 64)});
  }

  async markWriterReported(hotelId: number, reviewId: string): Promise<boolean> {
    if (!UUID.test(reviewId) || !Number.isSafeInteger(hotelId) || hotelId <= 0) return false;
    const 影响 = await this.db.run(
      `UPDATE dbo.card_review SET reason=N'writer_reported' WHERE hotel_id=@hotelId AND review_id=@reviewId AND state=N'open';`,
      {hotelId, reviewId});
    return 影响 === 1;
  }
}
