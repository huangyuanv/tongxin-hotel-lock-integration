/** 管理卡 / 功能卡发行准备（第十三批）。
 *
 * 这个服务的边界，一句话：**它只准备和校验参数，不假装写卡成功。**
 *
 * 为什么不像住客卡那样直连发卡器：
 *  - 本批的验收口径是「已支持型做参数表单、服务端校验、预览确认与软件 fake 测试」，
 *    真实写卡要等卡链接入与现场门验证（阻塞项，见报告）；
 *  - 写卡通道由 `writer` 注入。没注入就返回 `card_runtime_unavailable`（503），
 *    **一次都不写**。这比「假装成功」省事，但更重要的是它不会让人以为手里那张卡已经能开门了。
 *
 * 两个刻意的选择：
 *  1) 预览不落服务端状态。确认时**从头重新校验**一遍 —— 预览到确认之间可能过了几分钟，
 *     有效期可能已经过了。把预览结果当令牌存起来反而绕过了这道时间校验。
 *  2) 参数校验全在领域层（`domain/manageCard.ts`），服务只负责授权、时钟和写卡通道。
 *     这样规则只有一份，接口轮与单测盯的是同一段代码。
 */
import {randomUUID} from 'node:crypto';
import {evaluatePermission} from '../domain/permission.ts';
import {ManageCardError, ZERO_MAC, buildManageCardPreview, evaluateRecyclePreconditions, listCardKinds, normalizeManageCard, manageCardParamDigest} from '../domain/manageCard.ts';
import type {ManageCardPreview, NormalizedManageCard, RecycleRejection} from '../domain/manageCard.ts';
import {MANAGE_CARD_POLICY} from '../domain/manageCard.ts';
import type {SessionContext} from '../repositories/sessionRepository.ts';
import type {RoleTemplateRepository} from '../repositories/roleTemplateRepository.ts';
import type {CardReviewPort, CardReviewRecord, ClaimManageCardResult} from '../repositories/cardReviewRepository.ts';
import {CardWriteBlockedError} from '../integrations/tthotel/cardOperation.ts';
import {TTHotelNativeError} from '../integrations/tthotel/nativeReader.ts';
import {cardPublicError} from '../integrations/tthotel/publicError.ts';
import {StationQueue} from '../integrations/tthotel/stationQueue.ts';
import {
  ManageCardFreshParamsError, 新鲜参数原因码,
  type ManageCardParamsPort, type ManageCardParamsStatus,
} from '../integrations/tthotel/manageCardParams.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 写前阻断 / 确定零写的原因 → 对外原因码。表里没有的一律归 `card_write_failed`。
 *
 * 这张表必须同时覆盖**两个来源**，否则同一个事实会因「在哪一步发现的」而给出两种说法：
 *  - `CardWriteBlockedError.reason`（TS 侧 writer 的写前阻断）；
 *  - `TTHotelNativeError.kind`（worker 在 `write-manage-card` 分支里、`modified=True` 之前抛的）。
 *    例：卡内数据读不出（106）在**认领前**的只读阶段归 403 `card_state_unresolved`，
 *    在**认领后**的 worker 重读里若不查这张表，就会掉成 503 `card_write_failed` ——
 *    同一张卡同一个原因，说法不该变。
 *
 * `card_changed` 是 worker 的卡身份复核失败，与 writer 的 `card_uid_mismatch` 对外合并。
 * 它覆盖两种成因：`CE_GetCardID` 结果与 `expectedCardId` 不等（换了卡），
 * 以及 `CE_GetCardID` 本身读失败 —— 所以准确说法是「**无法确认仍是目标卡**」，不是「确定换卡」。
 * 当前 worker 两种情况都抛同一个 `ProbeError("card_changed")`、未携带原始读取错误码，
 * 因此**现有信息不足以区分这两种成因**；进一步排障需要补充诊断记录（另记原始读取返回码）。
 */
const 零写映射: Record<string, ManageCardError['reason']> = {
  card_changed: 'card_uid_mismatch',
  card_uid_mismatch: 'card_uid_mismatch',
  card_state_unreadable: 'card_state_unreadable',
  card_state_unresolved: 'card_state_unresolved',
  card_holds_permission: 'card_holds_permission',
  card_kind_not_issuable: 'card_kind_not_issuable',
  invalid_fields: 'invalid_fields',
  /* 回收管理卡：TS 侧只读复核发现卡形态不符（非单条全零 MAC / buildNo·floorNo 与期望管理卡种类不合）。
     确定零写（尚未调用任何改卡函数），preWrite=true。 */
  recycle_card_unexpected: 'recycle_card_unexpected',
  /* 新鲜参数闸门（writer 在清卡前抛的 preWrite 阻断）：四种原因逐字回传，
     让「同号重放」也能回当时那句人话，而不是被压成笼统的 card_write_failed。 */
  manage_card_params_missing: 'manage_card_params_missing',
  manage_card_params_expired: 'manage_card_params_expired',
  manage_card_params_source_mismatch: 'manage_card_params_source_mismatch',
  manage_card_params_invalid: 'manage_card_params_invalid',
  /* 执行端（worker）在 CE_ClearCard 之前判定剩余时间不足：卡尚未改动，是确定零写。
     同一个原因码回给操作员，不因为「晚发现一步」改口成结果不明。 */
  params_expired: 'manage_card_params_expired',
  /* 执行端（worker）CE_DeInitCard 返回非 0：卡可能已被部分改写，不能推断零写 → 结果不明。 */
  recycle: 'card_result_uncertain',
};

/** 已判「确定零写」的记录被重放时，按**当时存下的原因**回同一个答案。
 *  没存原因（旧记录 / 原生异常路径）或原因不属于可解释的那几种 → 仍是 `card_write_failed`。 */
function 零写重放(reason: string | null): ManageCardError {
  const 码 = reason === null ? undefined : 零写映射[reason];
  return 码 === undefined
    ? new ManageCardError('card_write_failed', null, 503)
    : new ManageCardError(码, null, 403);
}

/** 从原生错误里取卡数据无关的写卡调用关联标识（op_id）；没有或形态不对就返回 null。
 *  仅用于把这条结论与 `failureLog` 里的具体请求记录对上，绝不携带 UID/MAC/hotelInfo。 */
function 原生OpId(e: TTHotelNativeError): string | null {
  const d = e.diag;
  return d !== null && typeof d['op_id'] === 'string' && UUID_RE.test(d['op_id']) ? d['op_id'] : null;
}

/** 写前只读阶段的原生故障 → 已分类的 503。
 *
 *  读卡不改卡，所以这里的失败一律是「确定零写」；但不能全压成 `card_runtime_unavailable`：
 *  「发卡器忙」要人等两秒重试，「连不上」要人去看线，两者不是同一句话。
 *  映射沿用发卡台已在用的 `cardPublicError`，同一个故障在两个页面说同一句话。
 *  未分类异常也必须在这里收口 —— 让它逸出到路由兜底，等于把一个能说清的原因扔成「组件不可用」。
 *  原生错误的 `op_id` 一并透传到结论上，供下游请求日志关联。 */
function 只读失败(e: unknown): ManageCardError {
  if (e instanceof ManageCardError) return e;
  /* 管理卡通道未准备 / 参数过期 / 来源不符：读卡没发出去，是确定零写。
     单独成一类，不压成 card_runtime_unavailable —— 操作员要的是「先点准备参数」，不是「设备坏了」。 */
  if (e instanceof ManageCardFreshParamsError)
    return new ManageCardError(新鲜参数原因码(e.status), null, 403);
  if (e instanceof TTHotelNativeError) {
    const opId = 原生OpId(e);
    const 码 = cardPublicError(e);
    /* `encoder_disconnect_failed` 也在内：worker 的 finally 里 `CE_DisconnectComm` 失败会抛
       `disconnect`，只读操作一样会走到 —— 之前以为「读卡阶段不会发生」是错的。 */
    if (码 === 'encoder_busy' || 码 === 'encoder_connect_failed'
      || 码 === 'encoder_disconnect_failed' || 码 === 'card_unreadable')
      return new ManageCardError(码, null, 503, opId);
    return new ManageCardError('card_runtime_unavailable', null, 503, opId);
  }
  return new ManageCardError('card_runtime_unavailable', null, 503);
}

/** 写前只读到的卡状态。字段全部来自卡本身，不来自网页。 */
export type ManageCardCardState = {
  /** 卡身份（`CE_GetCardID`，0 扇区 UID），已去空白并统一大写。 */
  uid: string;
  /** 卡内酒店数据读不出（厂商返回 106，`cardReadCode != 0`）。
   *  **这不是「空白卡」的同义词**：106 按中文手册 1300–1308 行有四种成因（空白卡 /
   *  已初始化为其它酒店 / 已在酒店卡上发工程卡 / 扇区不匹配），本批尚未确认软件侧区分方法。这里按「状态未明」拒绝写入，
   *  既不初始化也不清卡 —— 对四种不同状态做同一个破坏性动作，赌错一次就是毁卡。 */
  cardStateUnresolved: boolean;
  /** 卡内记录条数；结构读不清时为 null。 */
  permissionCount: number | null;
  /** 卡内是否已有「某把锁的开门权限」（mac 不是全零）。有就不许写管理卡——清卡会毁掉这张卡。 */
  hasRoomPermission: boolean;
  /** 结构读不清：既不是空白卡，也不是合法的 `count` + `hotelArray`。 */
  unreadable: boolean;
  /** 卡内唯一那条记录（恰好一条、字段可解析时才有）。管理卡收口要靠它重建参数摘要。 */
  record: {
    buildNo: number; floorNo: number; mac: string; expiresAtSeconds: number;
    /** 只有 `false`/`0` 才归一成 false；别的值（含缺失）一律 null —— 不猜。 */
    allowLockOut: false | null;
  } | null;
};

/** 写入成功的**证据**：只有 worker 把卡读回来、参数逐字段相等之后才有这个对象。
 *  类型里 `readbackMatched` 是字面量 `true` —— 实现方无法返回一个「应该是写成功了吧」。 */
export type ManageCardWriteEvidence = {
  readbackMatched: true;
};

/** 回收成功的**证据**：只有 worker 把卡反初始化、且读回确认为空白（`errorCode==0 && count==0 && hotelArray==[]`）之后才有。
 *  **106 不算空白**：106 有四种成因（手册 1300–1308 行），de-init 后仍是 106 一律判「回收未确认」（结果不明、保持 open）。
 *  `blankConfirmed` 是字面量 `true` —— 实现方无法返回一个「应该已清空了吧」。 */
export type ManageCardRecycleEvidence = {
  blankConfirmed: true;
};

/**
 * 真实写卡通道。
 *
 * 契约（两条，都在 `integrations/tthotel/manageCardWriter.ts` 里落地）：
 *  - 调用方必须已经在 `StationQueue.run(stationKey)` 槽位内，实现方**不自己排队**
 *    （嵌套排队会自己等自己）；`stationKey` 由同一个工厂给出，保证与发卡台共用一把锁。
 *  - `write()` 正常返回 = 读回已核对。核对不过必须抛错，由上层转成「结果不明」，
 *    **不许**返回一个没有证据的成功。
 */
export type ManageCardWriter = {
  /** 写前只读卡状态（不改卡）。失败抛 native 错误（零写）。 */
  readCardState(hotelId: number): Promise<ManageCardCardState>;
  /** 写管理卡。写前会再读一次卡身份与 expectedUid 比对（防中途换卡）。 */
  write(
    card: NormalizedManageCard,
    ctx: { hotelId: number; credentialId: number },
    expectedUid: string,
  ): Promise<ManageCardWriteEvidence>;
  /** 回收管理卡（反初始化为空白卡）。回收前会再读一次卡身份与 expectedUid 比对（防中途换卡），
   *  并只读复核卡是「单条全零 MAC、buildNo/floorNo 与期望管理卡种类吻合」的本酒店管理卡。 */
  recycle(
    input: { cardKind: 'master' | 'building' | 'floor'; buildNo: number; floorNo: number },
    ctx: { hotelId: number; credentialId: number },
    expectedUid: string,
  ): Promise<ManageCardRecycleEvidence>;
};

export type ManageCardServiceOptions = {
  writer?: ManageCardWriter;
  clock?: () => Date;
  /** 待核实台账（幂等 / 持久意图 / 防重放）。不注入时退化为「无台账直写」旧行为（仅测试/旧路径）。 */
  reviews?: CardReviewPort;
  /** 设备串行槽位（覆盖物理读卡器读写不被交错）。不注入时同进程直接执行，无跨请求串行。 */
  station?: StationQueue;
  /** 串行键。**必须**与发卡台用同一条键（`station:<COM 口>`），否则两把锁互不相识，
   *  两个窗口会同时抢同一个发卡器。不传则退化为按酒店号串行（仅测试路径）。 */
  stationKey?: (hotelId: number) => Promise<string>;
  /** 管理卡新鲜参数闸门（返回 13 修复）。注入后：
   *   - `issue` 在**同一设备队列槽位内**、任何硬件动作与台账认领之前复核新鲜度；
   *   - 缺失 / 过期 / 来源不符 / 结构不合法 → 403 确定零写，不新增 open 记录；
   *   - `prepareParams` 是唯一联网准备入口，须人工显式触发。
   *  **不注入视为未接线**：只要配了 writer 就失败关闭（503），绝不放行「无闸门写卡」。 */
  freshParams?: ManageCardParamsPort;
  /** 管理卡**回收**入口开关。默认关闭（不传 = 关闭）。
   *
   *  为什么单独一个开关，而不是「有 writer 就能回收」：
   *  回收是不可逆的反初始化（CE_DeInitCard），会把卡内权限与酒店绑定一起抹掉。代码就位与
   *  入口开放必须是两件事 —— 中间还差真机验证、现场授权与参数核验。开关关着时：
   *   - 服务层第一道门禁直接 403 `recycle_entry_disabled`（零写、零台账、零读卡）；
   *   - 路由层**不注册**这两条路由（404，与「没注入服务时整组路由不存在」同口径）。
   *  两层同时挡住，避免「路由被顺手加进作用域白名单」就变成对外开放。 */
  recycle?: { enabled: boolean };
};

export class ManageCardService {
  private templates: RoleTemplateRepository;
  private writer: ManageCardWriter | undefined;
  private clock: () => Date;
  private reviews: CardReviewPort | undefined;
  private station: StationQueue | undefined;
  private stationKey: ((hotelId: number) => Promise<string>) | undefined;
  private freshParams: ManageCardParamsPort | undefined;
  private recycle: { enabled: boolean } | undefined;

  constructor(templates: RoleTemplateRepository, options: ManageCardServiceOptions = {}) {
    this.templates = templates;
    this.writer = options.writer;
    this.clock = options.clock ?? (() => new Date());
    this.reviews = options.reviews;
    this.station = options.station;
    this.stationKey = options.stationKey;
    this.freshParams = options.freshParams;
    this.recycle = options.recycle;
  }

  /** 回收入口是否开放。路由层据此决定**是否注册**那两条路由 —— 路由注册与能力表
   *  用的是同一个判断，不存在「界面说有、路由却没有」的错位。 */
  get recycleEntryEnabled(): boolean {
    return this.recycle?.enabled === true;
  }

  /**
   * 酒店级授权，不按房号限定。
   * 注意它判的是 `manage_card`（能不能发行管理卡/功能卡），
   * 与 `issue_card`（发住客卡）、`manage_staff`（改员工岗位）是三件事，不互相推导。
   */
  private async authorize(session: SessionContext): Promise<void> {
    const now = this.clock();
    if (session.mustChangePassword || session.expiresAt.getTime() <= now.getTime())
      throw new ManageCardError('session_not_ready');
    const viewer = await this.templates.getCredentialWithTemplate(session.hotelId, session.credentialId);
    if (
      !viewer ||
      viewer.credential.hotelId !== session.hotelId ||
      viewer.template.hotelId !== session.hotelId ||
      viewer.credential.credentialId !== session.credentialId ||
      viewer.credential.roleTemplateId !== viewer.template.roleTemplateId
    )
      throw new ManageCardError('identity_mismatch');
    const decision = evaluatePermission({
      ...viewer,
      op: 'manage_card',
      roomNo: null,
      at: now,
      utcOffsetMinutes: 480,
    });
    if (!decision.allowed) throw new ManageCardError(decision.reason as ManageCardError['reason']);
    /* 管理卡是否需主管审批，基线未定（§6.6 只要求「有确认记录」）。
       本批用「显式 confirmed:true + 审计」当确认记录，不擅自加审批闸门；
       模板若真配了 need_approval，这里必须拦住而不是放行。 */
    if (decision.needsApproval) throw new ManageCardError('confirmation_required');
  }

  /**
   * 卡型能力表。由服务端给出，前端不许自己硬编码卡型知识 ——
   * 否则「能不能发行」会变成两份真相，界面上一改就和后端对不上。
   */
  async capabilities(session: SessionContext) {
    await this.authorize(session);
    return {
      kinds: listCardKinds().map((s) => ({
        kind: s.kind,
        label: s.label,
        issuable: s.issuable,
        blockedReason: s.blockedReason,
        fields: [...s.fields],
        fixed: { ...s.fixed },
        supportsValidity: s.supportsValidity,
        supportsLockOut: s.supportsLockOut,
        vendorMethod: s.vendorMethod,
        vendorEvidence: s.vendorEvidence,
        verifiedLevel: s.verifiedLevel,
        scopeText: s.scopeText,
        note: s.note,
      })),
      policy: { ...MANAGE_CARD_POLICY },
      /** 写卡通道是否注入。false 时确认接口只会返回 card_runtime_unavailable，一次都不写。 */
      runtimeAvailable: this.writer !== undefined,
      /** 管理卡新鲜参数状态：只含来源 / 年龄 / 剩余毫秒 / 是否通过本机新鲜度判定，不含参数值。
       *  未接线时为 null。前端据此提示「先点联网准备管理卡参数」，不自己判断 10 分钟口径。 */
      params: this.freshParams === undefined ? null : this.freshParams.status(),
      /** 回收（反初始化）入口状态。`enabled` 是部署态开关，`ready` 是本机链路是否齐备。
       *  两者都为 true 才可能真的回收；任一为 false 时前端不渲染回收面板。
       *  `blockers` 只给能力缺口的**代号**（不含任何设备名、串口、参数值）。 */
      recycle: this.回收状态(),
    };
  }

  /** 回收能力状态（脱敏）：开关 + 本机链路是否齐备 + 缺口代号。
   *  刻意不复用 issue 的 503 分支来判断 —— 那是「调用时会怎样」，
   *  这里要回答的是「界面该不该给出这个入口」。 */
  private 回收状态(): { enabled: boolean; ready: boolean; blockers: string[] } {
    const blockers: string[] = [];
    if (this.writer === undefined) blockers.push('writer_missing');
    if (this.station === undefined) blockers.push('station_missing');
    if (this.freshParams === undefined) blockers.push('fresh_params_missing');
    if (this.reviews === undefined) blockers.push('review_store_missing');
    return { enabled: this.recycleEntryEnabled, ready: blockers.length === 0, blockers };
  }

  /**
   * 独立的「联网准备管理卡参数」动作。
   *
   * 四条写死的边界：
   *  1) **须人工显式触发**：`confirm !== true` 一律拒绝，且不接受除 `confirm` 外的任何字段；
   *  2) 只调用 `freshParams.prepare()`（生产为 `/v3/hotel/getInfo` 一次实时获取），结果只进本进程内存；
   *  3) **完成即止**：不写卡、不清卡、不初始化、不改台账、不调用 `issue()`、不自动重试；
   *     之后是否发行由人重新点确认，照样经过队列、认领与清卡前复核整套闸门；
   *  4) 返回的是脱敏元数据，绝不含 hotelInfo 值。
   *
   * 获取失败时对外是 503（组件失败，不是权限拒绝），且内部不自动重试；失败不改动已有参数。
   */
  async prepareParams(session: SessionContext, input: Record<string, unknown>): Promise<ManageCardParamsStatus & {
    status: 'prepared'; note: string;
  }> {
    await this.authorize(session);
    if (Object.keys(input).some(k => k !== 'confirm')) throw new ManageCardError('invalid_fields', 'confirm', 400);
    if (input['confirm'] !== true) throw new ManageCardError('confirmation_required', 'confirm');
    if (this.freshParams === undefined)
      throw new ManageCardError('manage_card_params_not_configured', null, 503);
    const params = this.freshParams;
    let 状态: ManageCardParamsStatus;
    try { 状态 = await params.prepare(); }
    catch (e) {
      if (e instanceof ManageCardFreshParamsError)
        throw new ManageCardError(新鲜参数原因码(e.status), null, 503);
      /* 未分类异常也收口成同一句，不逸出到路由兜底变成「组件不可用」。 */
      throw new ManageCardError('manage_card_params_fetch_failed', null, 503);
    }
    return {
      ...状态,
      status: 'prepared',
      note: '仅完成参数准备，未写卡、未清卡、未重试；发行须人工重新确认并经过完整闸门。',
    };
  }

  /** 预览：只校验 + 描述，不写卡、不落状态。 */
  async preview(session: SessionContext, input: Record<string, unknown>): Promise<ManageCardPreview> {
    await this.authorize(session);
    const now = this.clock();
    const card = normalizeManageCard(input, now);
    return buildManageCardPreview(card, session.hotelId, now);
  }

  /**
   * 确认发行。
   *
   * `confirmed !== true` 一律拒绝：这条路径会真的动硬件，不接受「默认确认」。
   * 即使前端已经点过一次，服务端仍**重新校验全部参数**（不信任预览结果）。
   */
  async issue(session: SessionContext, input: Record<string, unknown>) {
    await this.authorize(session);
    const { confirmed, operationId, ...参数 } = input;
    if (confirmed !== true) throw new ManageCardError('confirmation_required', 'confirmed');
    const now = this.clock();
    const card = normalizeManageCard(参数, now);

    /* 操作号：客户端必须传一个合法 UUID 作为幂等键（重复提交同号→不重写）。
       缺失或非法一律拒写（400），绝不静默替换成服务端随机号——否则重试无法稳定绑定同一笔操作。 */
    if (typeof operationId !== 'string' || !UUID_RE.test(operationId))
      throw new ManageCardError('invalid_operation_id', 'operationId', 400);
    const opId = operationId;
    const digest = manageCardParamDigest(card, 'manage', session.hotelId, session.credentialId);

    /* 闸门（全部保持在落意图之前）：写卡通道缺席 → 503 且一次都不写。 */
    if (this.writer === undefined) throw new ManageCardError('card_runtime_unavailable', null, 503);
    /* 写卡须配齐「待核实台账 + 设备串行槽位」：缺任一即无法保证幂等/不双写/不交错，失败关闭（零写）。 */
    if (this.reviews === undefined) throw new ManageCardError('card_review_store_unavailable', null, 503);
    if (this.station === undefined) throw new ManageCardError('card_runtime_unavailable', null, 503);
    /* 新鲜参数闸门未接线 → 失败关闭。放在上述三个既有闸门**之后**，保持「缺台账 / 缺串行」
       的既有原因不变；这条只补「有 writer 却没有参数闸门」的新缺口，零写且一次都不读卡。 */
    if (this.freshParams === undefined) throw new ManageCardError('manage_card_params_missing', null, 503);
    /* 捕获写卡通道引用：下面的读/写都在 station 闭包里执行，TS 无法在闭包内维持
       `this.writer` / `this.station` 的非空收窄；二者在此实例生命周期内不会被替换，捕获引用更准确。 */
    const writer = this.writer;
    const station = this.station;
    const freshParams = this.freshParams;

    /* 同设备串行：保证「查既存 → 读卡 → 落意图 → 写卡」的读改写不被同设备其它请求交错。
       **键必须与发卡台一致**（`station:<COM 口>`）—— 一台发卡机只有一个串口，
       两边各用一把锁（一个按酒店号、一个按串口名）等于没有锁。
       未注入 stationKey 时退回按酒店号串行，仅测试/旧路径会走到。 */
    const 键 = this.stationKey === undefined ? String(session.hotelId) : await this.stationKey(session.hotelId);
    const 运行 = <T>(task: () => Promise<T>): Promise<T> =>
      station.run(键, task);

    return 运行(async () => {
      /* 落意图前的幂等 / 重放比对：先按操作号查既有结果（在读卡之前）。
         若已存在，直接依持久状态重放，不碰硬件——卡可能已被移走、读卡器可能离线；
         只有查无既有记录，才进入「读 UID → 原子认领 → 写卡」。
         原子认领负责兜住「查询后、认领前」的并发竞争（NOT EXISTS 串行化）。 */
      let 既: CardReviewRecord | null = null;
      if (this.reviews) {
        try {
          既 = await this.reviews.findByOperation(session.hotelId, opId);
        } catch {
          /* 查既有结果失败（断连等存储故障）：无法确定能否重放，fail-closed 归存储不可用；
             不进入读卡、不写卡，readUid / writer 调用均为 0（错误契约闭合，绝不逸出未分类异常）。 */
          throw new ManageCardError('card_review_store_unavailable', null, 503);
        }
      }
      if (既) {
        if (既.paramDigest === digest) {
          if (既.outcome === 'written') return this.写出结果(card);       // 已写出 → 返回首次结果，不重写
          if (既.outcome === 'not_written') throw 零写重放(既.reason);     // 已确认零写 → 回首次那个原因，别改成笼统失败
          throw new ManageCardError('card_review_pending', null, 409);     // 仍 open（含 writer_reported）→ 阻断待核实
        }
        throw new ManageCardError('operation_param_conflict', null, 409);   // 参数不一致 → 拒绝重放
      }

      /* ★ 新鲜参数复核（返回 13 修复的第一道闸门）。
         位置刻意选在「已取得同一设备队列的执行权之后、幂等重放处理之后、任何硬件动作与
         台账认领之前」：
           - 放在队列**内**：排队等待期间参数可能跨过 10 分钟期限，进队列时查一次不够；
           - 放在重放**之后**：已 written / not_written / open 的重复提交要按台账原样回放，
             不该因为现在参数过期就把「已写出」的事实改成 403；
           - 放在认领**之前**：拒绝时不落任何 open（结果不明）记录，也不需要再 resolve 一次。
         缺失 / 过期 / 来源不符 / 结构不合法 → 403 确定零写，**零硬件调用、零台账写入**。
         注意这只核对本机元数据；厂商仍可能因参数被截断/修改返回 13，那时按既有结果不明处理。 */
      const 参数判决 = freshParams.check();
      if (!参数判决.ok) throw new ManageCardError(新鲜参数原因码(参数判决.status), null, 403);

      /* 写前只读卡状态（不改动硬件）：卡身份用于幂等索引与防换卡；
         卡内是否已有「某把锁的开门权限」用于拒绝「拿客人卡来写管理卡」——
         管理卡写入必须先清卡，清掉一张客人卡等于直接毁卡，这类误操作界面上拦不住。
         读不出合法身份 → 零写，绝不把空串当卡号落库。
         读卡本身失败（发卡器忙 / 连不上 / 读不出来）也在这里收口成已分类的 503：
         此时尚未认领、台账无记录，是**确定零写**，但原因必须能让操作员看懂下一步做什么。 */
      let 卡况: ManageCardCardState;
      try { 卡况 = await writer.readCardState(session.hotelId); }
      catch (e) { throw 只读失败(e); }
      /* 卡身份再归一一次（去空白 + 大写）：writer 已归一，但服务不能依赖实现方的自觉 ——
         空串/全空白落进台账就等于「一张没有身份的卡」，之后的同卡占用判定全部失效。 */
      const uid = 卡况.uid.trim().toUpperCase();
      if (!uid) throw new ManageCardError('card_runtime_unavailable', null, 503);
      if (卡况.unreadable) throw new ManageCardError('card_state_unreadable', null, 403);
      if (卡况.hasRoomPermission) throw new ManageCardError('card_holds_permission', null, 403);
      /* 卡内酒店数据读不出（厂商 106）：**不初始化、不清卡、不写**。
         106 按中文手册 1300–1308 行有四种成因，本批尚未确认软件侧区分方法；
         把「空白卡」当成唯一解释再调 CE_InitCard，等于对四种互不相同的状态做同一个破坏性动作。
         这一条没有「勾选即可放行」的例外。
         返回口径限定：状态未明**正常传回**、且认领后的零写结论**成功落库**时，才是 403
         `card_state_unresolved`。断连及存储故障按各自错误分支处理，不保证返回 403 ——
         认领后的断连失败（worker finally 里 CE_DisconnectComm 抛 disconnect）且确定零写时，
         走的是 503 `card_write_failed`；零写结论落库失败则返回结果不明
         （403 `card_state_unresolved` 与 503 `card_write_failed` 的差异只在「原因能否传回并落定」）。 */
      if (卡况.cardStateUnresolved) throw new ManageCardError('card_state_unresolved', null, 403);

      /* 原子认领（落意图 + 去重 + 同卡占用判定，一次完成）。仅 created 进入写卡；
         跨进程双写靠这里——同 operationId 只有一个请求拿到 created，后来者拿 existing 被阻断，
         绝不会像旧 open 那样把「返回既有 id」误当「我认领成功」而再写一次。 */
      if (!this.reviews) throw new ManageCardError('card_review_store_unavailable', null, 503);
      const 认领 = await this.reviews.claimManageCard({
        hotelId: session.hotelId, operationId: opId, operationType: 'manage',
        roomId: null, cardNumber: uid, paramDigest: digest,
        expectedExpiresSeconds: card.endDateEpoch, previousExpiresSeconds: null,
        previousFingerprint: null, reason: null, actorCredentialId: session.credentialId,
      });
      if (认领.status === 'store_unavailable') throw new ManageCardError('card_review_store_unavailable', null, 503);
      if (认领.status === 'card_pending') throw new ManageCardError('card_review_pending', null, 409);
      if (认领.status === 'existing') {
        /* 并发窗口里别人抢先认领：依其真实持久状态重放，绝不重写。 */
        if (认领.paramDigest === digest) {
          if (认领.outcome === 'written') return this.写出结果(card);       // 已写出 → 返回首次结果
          if (认领.outcome === 'not_written') throw 零写重放(认领.reason);   // 已确认零写 → 回首次那个原因
          throw new ManageCardError('card_review_pending', null, 409);       // 仍 open（含 writer_reported）→ 阻断待核实
        }
        throw new ManageCardError('operation_param_conflict', null, 409);     // 参数不一致 → 拒绝重放
      }
      /* status === 'created'：本请求认领成功，继续写卡。 */
      const 记 = 认领.reviewId;
      /* 写卡（writer 内部写前重读 UID 与 expectedUid 比对，不一致抛 CardWriteBlockedError 防换卡）。 */
      try {
        /* `write()` 只有在 worker 把卡读回来、四个参数逐字段相等之后才正常返回。
           所以拿到返回值就等于拿到「这次写入已经生效」的证据 —— 不再需要一个「报告成功但未核实」的中间态。 */
        const 凭据 = await writer.write(card, { hotelId: session.hotelId, credentialId: session.credentialId }, uid);
        /* 类型上 `readbackMatched` 是字面量 true，但那只在编译期。注入的实现可能用 `as` 绕过去，
           所以这里再做一次运行期断言：拿不到明确的读回证据就按「结果不明」处理，不关账。 */
        if (凭据.readbackMatched !== true) throw new ManageCardError('card_result_uncertain', null, 503);
        if (this.reviews && 记 !== null) {
          /* 先落 writer_reported 再落 written：万一 resolve 那一步失败，
             记录上仍能看出「确已写入、只是没关账」，和「不知道写没写」区分开。 */
          const 标记 = await this.reviews.markWriterReported(session.hotelId, 记).catch(() => false);
          if (!标记) throw new ManageCardError('card_result_uncertain', null, 503);
          const 落定 = await this.reviews.resolve(session.hotelId, 记, 'written', session.credentialId).catch(() => false);
          if (!落定) throw new ManageCardError('card_result_uncertain', null, 503);
        }
        return this.写出结果(card);
      } catch (e) {
        /* 上面两处存储失败已经是分类好的结论，原样上抛，不要被下面的分支重判。 */
        if (e instanceof ManageCardError) throw e;
        if (e instanceof CardWriteBlockedError && e.preWrite) {
          /* 写前阻断（发卡器忙 / 换卡 / 卡上有开门权限 / 卡型越界）→ 确定零写：落 not_written；
             若存储回写也失败，则无法确认 → 保守归结果不明（保持 open）。
             原因能指向具体操作（例如「这张卡上有客人权限」）时按 403 回，别一律压成 card_write_failed。
             **失败原因一起落库**：否则同号重放会变成 card_write_failed，
             同一个事实（这张卡上有客人权限）在首次和重放给出两种说法，把人引到错误的下一步。 */
          const 原因 = 零写映射[e.reason];
          await this.安全解决零写(session.hotelId, 记, session.credentialId, 原因);
          if (原因 !== undefined) throw new ManageCardError(原因, null, 403);
          throw new ManageCardError('card_write_failed', null, 503);
        }
        if (e instanceof CardWriteBlockedError && !e.preWrite) {
          /* 写中抛出、不能推断零写 → 保持 open，结果不明。 */
          throw new ManageCardError('card_result_uncertain', null, 503);
        }
        if (e instanceof TTHotelNativeError) {
          const opId = 原生OpId(e);
          if (e.cardMayBeModified) throw new ManageCardError('card_result_uncertain', null, 503, opId); // 可能已改卡 → 保持 open
          /* 确定未改卡（worker 一步写调用都没发）：落 not_written。
             原因能对上具体操作时按 403 回 —— 106 在认领前是 403 card_state_unresolved，
             认领后 worker 再读到 106 也必须还是 403，不能因为「晚发现一步」就变成「结果不明」。 */
          const 原因 = 零写映射[e.kind];
          await this.安全解决零写(session.hotelId, 记, session.credentialId, 原因);
          if (原因 !== undefined) throw new ManageCardError(原因, null, 403, opId);
          throw new ManageCardError('card_write_failed', null, 503, opId);
        }
        /* 其它异常：fail-closed，保持 open，结果不明（绝不假装成功或再次写入）。 */
        throw new ManageCardError('card_result_uncertain', null, 503);
      }
    });
  }

  /** 写前阻断 / 确定未改卡后，尝试把记录核实为 not_written。
   *  注意：resolve 抛错或返回 false 只保证「本次不再写」，**不保证记录仍是 open**——
   *  并发或重试可能已在别处把它落定；本方法不假设终态。
   *  任何存储失败（异常或返回 false）都意味着「无法确认已落 not_written」
   *  → 抛 card_result_uncertain，交由后续依实际持久状态处理，
   *  绝不把「结果不明」伪装成「零写确认」，也不让存储异常逃逸成未分类错误。 */
  private async 安全解决零写(hotelId: number, 记: string | null, by: number, reason?: ManageCardError['reason']): Promise<void> {
    if (!this.reviews || 记 === null) return;
    let 落定 = false;
    try { 落定 = await this.reviews.resolve(hotelId, 记, 'not_written', by, reason); } catch { 落定 = false; }
    if (!落定) throw new ManageCardError('card_result_uncertain', null, 503);
  }

  /** 本酒店尚未核实的**管理卡**写入记录。发卡/退卡/续卡的记录不混进来。 */
  async listReviews(session: SessionContext) {
    await this.authorize(session);
    if (this.reviews === undefined) throw new ManageCardError('card_review_store_unavailable', null, 503);
    let rows;
    try { rows = await this.reviews.listOpenByType(session.hotelId, 'manage'); }
    catch { throw new ManageCardError('card_review_store_unavailable', null, 503); }
    return {
      items: rows.map((r) => ({
        reviewId: r.reviewId, operationId: r.operationId, cardNumber: r.cardNumber,
        createdAt: r.createdAt, reason: r.reason,
      })),
      note: '这些记录代表服务端记下了写卡意图，但还没有拿到与意图一致的读回。收口只能靠读卡核对，不能手工置成功。',
    };
  }

  /**
   * 只读对账：凭 operationId 取一笔管理卡待核实记录的**真实持久状态**。
   *
   * 用途（关闭 `closed_unresolved` 缺口）：`recycleManageCard` 在物理回收已确认、但收口返回
   * `ledgerReconcileFailed` 时，会把 `operationId` 交给调用方。此时**同步返回只能是「收口未确认」**——
   * 因为 `resolve` 可能在「库里已提交 `resolved` 之后、应答送达之前」抛错：记录其实已经 `resolved`，
   * 但同步响应看不到。本方法就是给调用方一条**只读**追问通道：凭 operationId 问「库里现在到底是什么」。
   *
   * 设计边界：
   *  - **只读**：不改任何数据、不落台账、不碰卡。
   *  - 需 `manage_card` 授权，但**不要求回收入口打开**——它正是为「回收失败后的对账」而存在；
   *    入口关着时这条只读通道仍可用（与 `/reviews` 列表同口径）。
   *  - 只认 `operationType='manage'`：非管理卡同号记录按不可见处理，避免跨类型泄露。
   */
  async reconcileManageReview(session: SessionContext, operationId: string) {
    await this.authorize(session);
    if (!UUID_RE.test(operationId)) throw new ManageCardError('invalid_operation_id', 'operationId', 400);
    if (this.reviews === undefined) throw new ManageCardError('card_review_store_unavailable', null, 503);
    const 记 = await this.reviews.findByOperation(session.hotelId, operationId);
    if (记 === null || 记.operationType !== 'manage')
      throw new ManageCardError('review_not_found', null, 404);
    return {
      reviewId: 记.reviewId,
      operationId: 记.operationId,
      state: 记.state,
      outcome: 记.outcome,
      reason: 记.reason,
      createdAt: 记.createdAt,
      resolvedAt: 记.resolvedAt,
    };
  }

  /**
   * 拿读回给一笔待核实的管理卡写入收口。
   *
   * 判据只有一条：**把卡读回来，用卡内内容重算参数摘要，与台账里当时那一笔的摘要逐字相等**。
   * 相等 → `written`；否则保持 open 并记下原因。
   *
   * 刻意**不会**判 `not_written`：管理卡的台账在落意图时没有写前指纹（`previousFingerprint = null`），
   * 没有它就无法区分「卡没动」与「清空成功、写管理卡失败」，判 `not_written` 等于把半写态当原样放行。
   */
  async verifyReview(session: SessionContext, reviewId: string) {
    await this.authorize(session);
    if (!UUID_RE.test(reviewId)) throw new ManageCardError('invalid_operation_id', 'reviewId', 400);
    if (this.reviews === undefined || this.writer === undefined || this.station === undefined)
      throw new ManageCardError('card_runtime_unavailable', null, 503);
    const reviews = this.reviews, writer = this.writer, station = this.station, freshParams = this.freshParams;
    const 键 = this.stationKey === undefined ? String(session.hotelId) : await this.stationKey(session.hotelId);

    return station.run(键, async () => {
      let 记;
      try { 记 = await reviews.findById(session.hotelId, reviewId); }
      catch { throw new ManageCardError('card_review_store_unavailable', null, 503); }
      if (记 === null || 记.operationType !== 'manage')
        throw new ManageCardError('review_not_found', null, 404);
      if (记.state !== 'open') {
        return {
          reviewId, state: 记.outcome === 'written' ? ('written' as const) : ('not_written' as const),
          message: 记.outcome === 'written' ? '这笔写入早已核实为已写入，不需要重复核对。' : '这笔写入早已核实为未写入。',
        };
      }

      /* 读回核实同样不复用房间卡离线缓存：管理卡通道的 hotelInfo 只来自新鲜参数容器。
         未准备时明确拒绝（403、零读卡、记录仍 open），由人先走独立的「联网准备管理卡参数」动作。
         这是本批有意引入的前置条件，不改变 open 的阻断语义，也不替这笔下任何写成功结论。 */
      if (freshParams !== undefined) {
        const 参数判决 = freshParams.check();
        if (!参数判决.ok) throw new ManageCardError(新鲜参数原因码(参数判决.status), null, 403);
      }

      /* 读卡失败不足以判「上次写入没生效」，也不足以判生效 —— 保持 open 让人重试，
         不在这里 noteUnclear（否则一次插拔松动就把这笔写成「读回不符」）。 */
      let 卡况: ManageCardCardState;
      try { 卡况 = await writer.readCardState(session.hotelId); }
      catch (e) { throw 只读失败(e); }
      const 收口 = async (原因: string, 说明: string) => {
        await reviews.noteUnclear(session.hotelId, reviewId, 原因).catch(() => undefined);
        return { reviewId, state: 'unclear' as const, message: 说明 };
      };
      if (卡况.uid !== 记.cardNumber.trim().toUpperCase())
        /* 不能说「没有改动任何记录」：`收口` 会调 `noteUnclear` 去改这条记录的 reason。
           也不能说「已标注放错卡」：`noteUnclear` 的失败被 `.catch(() => undefined)` 吞掉，
           标注可能没成功。所以只说两件确定的事：没改卡、没结清。 */
        return 收口('other_card', '现在放的不是这笔操作当时的卡（卡身份对不上）。本次没有改卡，也没有结清这笔待核实记录。请放回原卡再核对。');
      if (卡况.unreadable)
        return 收口('card_unreadable', '这张卡的内容读不清，无法判断上次写入是否生效。请保持卡片现状并联系管理员。');
      if (卡况.cardStateUnresolved)
        return 收口('readback_unresolved', '这张卡的卡内酒店数据读不出（厂商 106：可能是空白卡、别家酒店的卡或扇区不匹配），与「已写入管理卡」不符。请人工核对卡内实际内容。');
      const 记录 = 卡况.record;
      if (记录 === null)
        return 收口('readback_not_single', '这张卡内不是恰好一条可解析的权限记录，无法与本次意图逐项比对。请人工核对卡内实际内容。');
      if (记录.mac !== ZERO_MAC)
        return 收口('readback_room_card', '这张卡现在是房间权限卡（带着某把锁的 MAC），不是管理卡。请确认放的是写好那张卡。');
      if (记录.allowLockOut !== false)
        return 收口('readback_lockout_unknown', '卡内「允许开反锁」标记不是明确的「不允许」，无法确认写入内容。请人工核对。');

      /* 从卡内内容重建卡型与参数摘要。管理卡的卡型由 buildNo/floorNo 唯一决定（mac 恒为全零）。 */
      const 卡型 = 记录.buildNo === 0 && 记录.floorNo === 0
        ? 'master' as const
        : 记录.floorNo === 0 ? 'building' as const : 'floor' as const;
      const 摘要 = manageCardParamDigest({
        cardKind: 卡型, label: '', buildNo: 记录.buildNo, floorNo: 记录.floorNo, mac: 记录.mac,
        endDate: new Date(记录.expiresAtSeconds * 1000).toISOString(), endDateEpoch: 记录.expiresAtSeconds,
        allowLockOut: false, vendorMethod: 'CE_WriteCard',
      }, 'manage', session.hotelId, 记.actorCredentialId);
      if (摘要 !== 记.paramDigest)
        return 收口('readback_mismatch', '卡内内容与这笔操作当时要写的不一致，不能判为写入成功。请人工核对卡内实际内容。');

      const 落定 = await reviews.resolve(session.hotelId, reviewId, 'written', session.credentialId).catch(() => false);
      if (!落定) throw new ManageCardError('card_result_uncertain', null, 503);
      return { reviewId, state: 'written' as const, message: '读回与这笔操作当时的意图逐项一致，已核实为写入生效。' };
    });
  }

  /**
   * 回收前的**只读核对**：回答「现在这张卡是不是你要收的那张、形态对不对、能不能收」。
   *
   * 三条硬边界：
   *  1) **不改卡、不落台账、不反初始化**。整个方法只调用一次 `readCardState`（只读）与一次
   *     台账查询；一次写卡/清卡函数都不碰。所以它可以在「动手之前」反复调用。
   *  2) **不返回门锁 MAC 原值、不返回 hotelInfo**；卡号给两样：`uidTail` 供显示、`cardNumber`
   *     供回传（执行回收时原样交回 `expectedUid`，免得人手抄 10 位数字抄错）。展示层只许用末四位。
   *     这与现有 `GET /manage-cards/reviews` 返回完整卡号是同一口径，不是新开口子。
   *  3) **判定与真回收同一份实现**（`evaluateRecyclePreconditions`）：核对说「能收」而实际
   *     回收说「不能收」这种自相矛盾，在破坏性操作上是最不能出的错。
   *
   * 它仍受入口开关与本机链路闸门约束：开关关着时和 `recycleManageCard` 一样 403 零写，
   * 不会因为「只是读一下」就变成一个可以探测设备的开放口。
   */
  async inspectForRecycle(
    session: SessionContext,
    input: { cardKind: 'master' | 'building' | 'floor'; buildNo: number; floorNo: number },
    expectedUid: string | null,
  ) {
    await this.authorize(session);
    if (!this.recycleEntryEnabled) throw new ManageCardError('recycle_entry_disabled', null, 403);
    if (this.writer === undefined) throw new ManageCardError('card_runtime_unavailable', null, 503);
    if (this.station === undefined) throw new ManageCardError('card_runtime_unavailable', null, 503);
    if (this.reviews === undefined) throw new ManageCardError('card_review_store_unavailable', null, 503);
    const writer = this.writer;
    const station = this.station;
    const reviews = this.reviews;
    const 键 = this.stationKey === undefined ? String(session.hotelId) : await this.stationKey(session.hotelId);

    return station.run(键, async () => {
      let 卡况: ManageCardCardState;
      try { 卡况 = await writer.readCardState(session.hotelId); }
      catch (e) { throw 只读失败(e); }
      const uid = 卡况.uid.trim().toUpperCase();
      if (!uid) throw new ManageCardError('card_runtime_unavailable', null, 503);

      const 判 = evaluateRecyclePreconditions(
        卡况, { cardKind: input.cardKind, buildNo: input.buildNo, floorNo: input.floorNo },
        /* 没声明要收哪张卡（首次核对）时，把「读到的身份」当成期望值：身份这一项必然通过，
           同时用 `identityChecked:false` 明确告诉调用方「这次没做防换卡比对」。
           不允许悄悄跳过整段判定 —— 形态相关的四组条件照旧全跑。 */
        expectedUid ?? 卡况.uid,
      );
      /* 同卡未结清记录：真回收会被它 409 挡下（跨操作类型）。核对阶段就摆出来，
         免得操作员以为「能收」，点下去才被拦。查询失败按台账不可用 fail-closed，
         不做成「没有占用」——那会让页面显示一个乐观的假结论。 */
      let 待核实: boolean;
      try { 待核实 = (await reviews.findOpenByCard(session.hotelId, uid)) !== null; }
      catch { throw new ManageCardError('card_review_store_unavailable', null, 503); }

      const blockers: (RecycleRejection | 'card_review_pending')[] = 判.ok ? [] : [判.reason];
      if (待核实) blockers.push('card_review_pending');
      const 记录 = 卡况.record;
      return {
        ok: true as const,
        /** 卡号末四位；卡号过短（≤4）时整体打码，绝不用「末四位」把完整卡号漏出去。页面只用它显示。 */
        uidTail: uid.length <= 4 ? '****' : uid.slice(-4),
        /** 完整卡号：**只作回传凭据**，供页面在执行回收时原样交回 `expectedUid`，避免人手抄错。
         *  展示层只许显示 `uidTail`（与「待核实列表面板只显示末四位」同一口径）。
         *  这里返回它并不突破现有边界：同一权限下的 `GET /manage-cards/reviews` 本来就返回完整卡号。 */
        cardNumber: uid,
        /** 本次是否做了「读到的身份 vs 调用方声明的身份」比对。false = 首次核对，未声明卡号。 */
        identityChecked: expectedUid !== null,
        recyclable: blockers.length === 0,
        /** 不可回收的原因码（与真回收 403/409 的原因逐字相同），可回收时为空数组。 */
        blockers,
        pendingReview: 待核实,
        cardKindMatches: 记录 !== null && 记录.buildNo === input.buildNo && 记录.floorNo === input.floorNo,
        cardState: {
          unreadable: 卡况.unreadable,
          stateUnresolved: 卡况.cardStateUnresolved,
          hasRoomPermission: 卡况.hasRoomPermission,
          permissionCount: 卡况.permissionCount,
        },
        record: 记录 === null ? null : {
          buildNo: 记录.buildNo,
          floorNo: 记录.floorNo,
          /** 只给布尔，不给 MAC 原值。 */
          macIsZero: 记录.mac === ZERO_MAC,
          allowLockOut: 记录.allowLockOut,
          expiresAt: new Date(记录.expiresAtSeconds * 1000).toISOString(),
        },
        note: '只读核对：没有改卡、没有落台账、没有反初始化。真要回收必须由人再确认一次。',
      };
    });
  }

  /**
   * 回收管理卡（反初始化为空白卡）。
   *
   * 与 `issue` 共用同一套闸门：授权（manage_card）、写卡通道 / 设备串行槽位 / 新鲜参数必须齐备，
   * 否则失败关闭（零写、一次都不碰卡）。回收走 worker 的 `recycle-manage-card`：先只读复核卡是
   * 「本酒店、可读、单条全零 MAC、buildNo/floorNo 与期望管理卡种类吻合」的本酒店管理卡，
   * 再 `CE_DeInitCard` 反初始化并读回分档。★ 当前执行端拿不到可独立验证「已反初始化 / 空白」的
   * 证据（读回 106 是状态未明，读回「成功且零条权限记录」只是结构形态），故不产 `blankConfirmed`，
   * 一律走结果未确认：记录保持 open、不自动结清、禁止自动重试，交人工核实。
   *
   * 回收前落一条 open 意图（与 issue 共用 card_review 的「同卡 open 唯一索引」语义）：成功则
   * resolve('written') 关账；失败（改卡阶段结果不明）保持 open，由「同卡 open 阻断」拦下任何重试，
   * 重启后也仍拦得下。这一条是 Codex 第 23 轮必补 4（持久化结果不明保护）；与旧口径「不落台账」
   * 相反，此处务必如实表述——回收不是无状态的幂等动作，它需要先占住这张卡的「未核实」事实。
   */
  async recycleManageCard(
    session: SessionContext,
    input: { cardKind: 'master' | 'building' | 'floor'; buildNo: number; floorNo: number; expectedUid: string },
  ): Promise<{ recycled: true; blankConfirmed: true; ledgerReconcileFailed?: boolean; operationId: string }> {
    await this.authorize(session);
    /* ★ 第一道：入口开关。默认关闭。
       位置刻意在**所有其它闸门之前**：入口关着的时候，不该通过「先报缺哪个部件」的方式
       泄露本机的卡链接线状态，更不该因为 writer 恰好注入了就悄悄可用。
       这一条与路由层「开关关着就不注册路由」互为冗余，任一层失误都不会变成可写。 */
    if (!this.recycleEntryEnabled) throw new ManageCardError('recycle_entry_disabled', null, 403);
    if (this.writer === undefined) throw new ManageCardError('card_runtime_unavailable', null, 503);
    if (this.station === undefined) throw new ManageCardError('card_runtime_unavailable', null, 503);
    if (this.freshParams === undefined) throw new ManageCardError('manage_card_params_missing', null, 503);
    /* 回收的「持久化结果不明 / 同卡占用」保护同样依赖待核实台账：缺台账即无法判断「这张卡有没有未核实记录」
     * 也无法在改卡失败后留下阻断记录 → 失败关闭（503），绝不带着不确定去反初始化。与 issue 同构。 */
    if (this.reviews === undefined) throw new ManageCardError('card_review_store_unavailable', null, 503);
    const writer = this.writer;
    const station = this.station;
    const freshParams = this.freshParams;
    const reviews = this.reviews;

    const 键 = this.stationKey === undefined ? String(session.hotelId) : await this.stationKey(session.hotelId);
    const 运行 = <T>(task: () => Promise<T>): Promise<T> => station.run(键, task);

    return 运行(async () => {
      /* 新鲜参数闸门（与 issue 同一道）：缺失 / 过期 / 来源不符 / 结构不合法 → 403 确定零写，不碰卡。 */
      const 参数判决 = freshParams.check();
      if (!参数判决.ok) throw new ManageCardError(新鲜参数原因码(参数判决.status), null, 403);

      /* 回收前只读卡状态（不改动硬件）：卡身份用于防换卡；卡内是否带开门权限用于拒绝客人卡；
         106（状态未明）/ 读不清 → 拒绝回收，绝不把一张说不上是什么的卡反初始化。 */
      let 卡况: ManageCardCardState;
      try { 卡况 = await writer.readCardState(session.hotelId); }
      catch (e) { throw 只读失败(e); }
      const uid = 卡况.uid.trim().toUpperCase();
      if (!uid) throw new ManageCardError('card_runtime_unavailable', null, 503);
      /* ★ 防换卡（服务层主闸，第24轮三点之一）：API 调用方声明要回收的是 expectedUid，但物理读卡得到的
       * uid 必须与之相等，否则这张卡不是调用方要回收的那一张 —— 直接拒绝，绝不带着「读到的任意卡」去
       * 反初始化。这是改卡前第一道、也是最根本的闸门：发生在落意图 / 任何硬件改动之前，确定零写，台账里
       * 连一条记录都不落。下游 writer / worker 还有各自的复读 + CE_GetCardID 比对做 TOCTOU 兜底，但那两道
       * 比对的是「服务读到的 uid」与「随后复读到的 uid」，发现不了「调用方预期」与「现场实际」的错位——
       * 这道服务层比对补的就是这个洞。 */
      if (uid !== input.expectedUid.trim().toUpperCase()) throw new ManageCardError('card_uid_mismatch', null, 403);
      if (卡况.unreadable) throw new ManageCardError('card_state_unreadable', null, 403);
      if (卡况.hasRoomPermission) throw new ManageCardError('card_holds_permission', null, 403);
      if (卡况.cardStateUnresolved) throw new ManageCardError('card_state_unresolved', null, 403);

      /* ★ 同卡 open 阻断（第23轮必补2 + 第25轮三点之二/之三修订）：查本酒店同卡、state=open 的**任何操作类型**记录。
       * 同卡任何未决操作（issue/renew/return/manage 结果不明）的卡内证据都可能在反初始化时被毁，故一律拦下、零修改拒绝。
       * 注意诚实边界：本查询覆盖所有类型（读侧阻断），但库上「同卡(open,manage)过滤唯一索引」**只覆盖 manage 写入**——
       * 它仅用于 reviews.open 的 manage 认领写侧原子保障（若 TOCTOU 漏过读侧、open 被索引挡下返回 null，本方法也绝不调用
       * writer.recycle，见下）；**跨类型（如 room 与 manage 同 UID）并发若尚无统一原子保护，则保留为未闭合项，
       * 本系统不宣称该场景安全支持**。查询失败一律按「台账不可用」fail-closed 阻断，绝不把异常当「无占用」放行。 */
      let 既有占用: CardReviewRecord | null = null;
      try { 既有占用 = await reviews.findOpenByCard(session.hotelId, uid); }
      catch { throw new ManageCardError('card_review_store_unavailable', null, 503); }
      if (既有占用) throw new ManageCardError('card_review_pending', null, 409);

      /* ★ 落意图（Codex 第 23 轮必补 4）：进入改卡阶段前先持久化一条 open 记录。作用是「失败记录 /
       * 等效持久化阻断」—— 若后续改卡阶段失败（结果不明），记录保持 open，上面的同卡 open 阻断就会拦下
       * 任何重试，重启后也仍拦得下；成功则关账（resolved）。这与 issue 共用 card_review 的
       * 「同卡(open,manage)唯一索引」语义，跨进程也能挡。 */
      const 操作号 = randomUUID();
      /* 落意图前的分支一律不带 operationId；只有 open 成功后（见下）才置本变量，让后续重抛带上它。 */
      let 已落意图记录: string | null = null;
      const 记 = await reviews.open({
        hotelId: session.hotelId, operationId: 操作号, operationType: 'manage',
        roomId: null, cardNumber: uid, paramDigest: null,
        expectedExpiresSeconds: null, previousExpiresSeconds: null, previousFingerprint: null,
        reason: null, actorCredentialId: session.credentialId,
      }).catch(() => null);
      if (记 === null) {
        /* open 返回 null：要么同卡已被别的未完成操作占用（再查一次确认），要么存储不可用。
         * 无论哪种，都 fail-closed 阻断这次反初始化，绝不带着不确定去改卡。此分支在「落意图」之前，
         * 库里没有可查的记录，故 operationId 一律不回传（已落意图记录 保持 null）。 */
        const 二次占用 = await reviews.findOpenByCard(session.hotelId, uid).catch(() => null);
        if (二次占用) throw new ManageCardError('card_review_pending', null, 409);
        throw new ManageCardError('card_review_store_unavailable', null, 503);
      }
      /* 落意图成功：记录已持久化，operationId 才真实存在。此后任何不确定/零写路径都把它带出，
       * 让前端能凭号只读对账；落意图之前的分支（上面）则恒为 null，前端据此如实说「不能保证可按号查询」。 */
      已落意图记录 = 操作号;

      try {
        const 凭据 = await writer.recycle(
          { cardKind: input.cardKind, buildNo: input.buildNo, floorNo: input.floorNo },
          { hotelId: session.hotelId, credentialId: session.credentialId },
          uid,
        );
        if (凭据.blankConfirmed !== true) throw new ManageCardError('card_result_uncertain', null, 503);
        /* 成功：物理回收已确认（de-init 0 + 读回空白）。关账（resolve written）；若收口未成功（抛错或返回
         * false），卡确已清空、绝不提示再次反初始化，但**台账收口状态未确认**并回报 ledgerReconcileFailed 标志
         * （Codex 第24轮必补2）。
         * 措辞纪律（Codex 第26轮必补）：**不能说「记录保留 open」**——resolve 可能已在库里提交 resolved 之后才
         * 抛错（提交成功、应答丢失），此时记录其实是 resolved。所以正确表述是「台账收口未确认」：既不能当
         * 已收口，也不能断定仍 open。这里绝不抛错——抛错会让操作员误以为回收失败而去重做反初始化。
         * 运维口径：物理回收已确认、台账收口未确认；**不得再次反初始化**，须按返回的 `operationId` 查询本笔
         * 记录后由持有台账维护权限者在审计可追溯前提下处理。`operationId` 已随返回值带出，就是这条查询的
         * 取得渠道（不是靠人工猜/翻日志）。 */
        const 收口 = await reviews.resolve(session.hotelId, 记, 'written', session.credentialId).catch(() => false);
        if (收口) return { recycled: true as const, blankConfirmed: true as const, operationId: 操作号 };
        return { recycled: true as const, blankConfirmed: true as const, ledgerReconcileFailed: true, operationId: 操作号 };
      } catch (e) {
        /* 落意图之后才到达这里，一律把 已落意图记录（=本笔 operationId）带出，前端凭它只读对账；
         * 落意图之前被拦的情况根本到不了本 catch。 */
        if (e instanceof ManageCardError) throw new ManageCardError(e.reason, e.field, e.status, e.nativeOpId, 已落意图记录, e.diagnostic);
        if (e instanceof CardWriteBlockedError && e.preWrite) {
          /* 写前阻断（换卡 / 卡上有开门权限 / 形态不符 / 反锁权限 / 卡型越界 / 参数闸门）→ 确定零写。
           * 卡未被改，解除本笔记载（not_written）以免误拦后续重新回收。 */
          const 原因 = 零写映射[e.reason];
          await this.安全解决零写(session.hotelId, 记, session.credentialId, 原因);
          if (原因 !== undefined) throw new ManageCardError(原因, null, 403, null, 已落意图记录);
          throw new ManageCardError('card_write_failed', null, 503, null, 已落意图记录);
        }
        if (e instanceof CardWriteBlockedError && !e.preWrite) {
          /* 写中抛出、不能推断零写 → 保持 open（结果不明），上面的同卡阻断会拦下重试。 */
          throw new ManageCardError('card_result_uncertain', null, 503, null, 已落意图记录);
        }
        if (e instanceof TTHotelNativeError) {
          /* 结果不明里再分档（2026-11-10 第二批）：`CE_DeInitCard` 已返回 0、卡身份未变，随后读回
             「106 读不出」或「成功但零条权限记录」。两者都**不是**回收成功的证据：前者状态未明，
             后者只是结构形态（无法排除卡本就为零记录 / 换卡 / 读回缓存 / 其它扇区仍有数据 /
             de-init 未真正生效）。对外仍是 503 `card_result_uncertain`、记录仍 open、
             绝不置 blankConfirmed —— 只多带一个卡数据无关的阶段名。两档都**不得重试反初始化**：
             卡很可能已经被改过，再 DeInit 一次没有任何收益。只放行这两个白名单阶段名，
             其它 kind 一律不带 diagnostic，避免把任意字符串透出去。 */
          if (e.cardMayBeModified && (e.kind === 'deinit_success_readback_106' || e.kind === 'deinit_success_readback_zero_records'))
            throw new ManageCardError('card_result_uncertain', null, 503, null, 已落意图记录, e.kind);
          if (e.cardMayBeModified) throw new ManageCardError('card_result_uncertain', null, 503, null, 已落意图记录); // 可能已改卡 → 保持 open
          /* 确定未改卡（worker 在 CE_DeInitCard 之前抛的 read / exports / configuration 等）：卡未被动，
           * 解除本笔记载（not_written）以免误拦后续重新回收。这类错误发生在 modified=True 之前，卡一定没被改，
           * 所以 503 仍保证「不改卡」—— 与 issue 的 只读失败 同一口径。 */
          const 原因 = 零写映射[e.kind];
          await this.安全解决零写(session.hotelId, 记, session.credentialId, 原因);
          if (原因 !== undefined) throw new ManageCardError(原因, null, 403, null, 已落意图记录);
          throw new ManageCardError('card_write_failed', null, 503, null, 已落意图记录);
        }
        /* 其它异常：fail-closed，保持 open（结果不明），上面的同卡阻断会拦下重试。 */
        throw new ManageCardError('card_result_uncertain', null, 503, null, 已落意图记录);
      }
    });
  }

  /** 与 writer 成功写出相同的返回形状（幂等复用）。
   *  `verified: true` 只在「读回核对过」时出现 —— 首次写出一定有证据；按台账重放时
   *  台账里的 `written` 本身也是由读回证据落下的，故同样成立。 */
  private 写出结果(card: NormalizedManageCard) {
    return {
      written: true as const,
      verified: true as const,
      cardKind: card.cardKind,
      label: card.label,
      buildNo: card.buildNo,
      floorNo: card.floorNo,
      mac: card.mac,
      endDate: card.endDate,
      allowLockOut: false as const,
    };
  }
}
