/**
 * 管理卡 / 功能卡：卡型能力表 + 参数校验（第十三批）。
 *
 * 唯一依据（两处，都在本机可核）：
 *   1) `docs/通通官方资料/发卡器DLL官方英文手册_文本.txt`（厂商英文手册，v1.6.1 文本）
 *   2) 本机 `CardEncoder.dll` 1.7.4.72（470016 字节）实测导出 53 个函数
 *      —— 见 `.local/executor/probe_cardencoder_exports.py` 的输出
 *
 * **不采信任何第三方卡型对照表。** 验收要求原文：「不得凭普兰德参考表假定通通支持
 * 同名卡或相同参数」。同名卡不等于同协议、更不等于同参数，凭名字对齐等于编造。
 *
 * 这个模块只做两件事：说清「哪种卡能发行、依据是什么」，以及「参数对不对」。
 * 它不连接发卡器、不写卡、不读卡 —— 所以这里所有函数都是纯函数，可单测。
 *
 * 一条贯穿全表的硬事实：`CE_WriteCard(hotelInfo, buildNo, floorNo, mac, timestamp, allowLockOut)`
 * **一次只写一条「楼栋 + 楼层 + 锁 MAC」记录**，且只有到期时间、没有生效时间。
 * 因此「一卡开多门」在本协议里不是一次调用能表达的，本批不做。
 */

/** 手册里 `CE_WriteCard` 支持的四种记录形态，加上本批明确不发行的其余卡型 */
import {createHash} from 'node:crypto';

export const MANAGE_CARD_KINDS = [
  'master',
  'building',
  'floor',
  'multi_door',
  'elevator',
  'power_switch',
  'time_setting',
  'cancel',
  'construction',
  'guest_room',
] as const;
export type ManageCardKind = (typeof MANAGE_CARD_KINDS)[number];

/** 不能在卡片管理里发行的原因。每一条都要能在报告里指出依据。 */
export type CardBlockedReason =
  /** 手册与导出都有函数，但「一卡多门」需要多条记录/多扇区，语义未实测 */
  | 'multi_record_unverified'
  /** 手册与导出里根本找不到对应函数（梯控/取电/时钟设置） */
  | 'no_vendor_method'
  /** 有厂商函数，但它的作用是把一张实体卡变成另一种用途，且必须持卡到锁上刷写，业务路径未定 */
  | 'needs_physical_card_route'
  /** 客人住宿卡：由房态入住流程办理，刻意不放进卡片管理 */
  | 'out_of_scope';

/**
 * 「已验证层级」—— 这张表最容易吹牛的一列，所以口径写死：
 *   software_validation_only：参数校验与预览已实现并有测试；**没有真实写卡**
 *   not_implemented：连参数校验都没做（本批刻意不做）
 *   out_of_scope：不在卡片管理范围
 * 没有 `real_card_verified` 这一档，因为现在没有任何一张卡被真实写过 —— 不留空位给人填。
 */
export type CardVerifiedLevel = 'software_validation_only' | 'not_implemented' | 'out_of_scope';

export type CardVendorEvidence = 'manual_and_export' | 'manual_only' | 'none';

/** 表单要用户填的参数名。前端按这个渲染，不自己硬编码卡型知识。 */
export type CardParamName = 'buildNo' | 'floorNo' | 'mac' | 'endDate';

export type CardKindSpec = {
  kind: ManageCardKind;
  label: string;
  /** 能否在卡片管理里发行（= 有厂商方法 + 参数可校验 + 语义明确） */
  issuable: boolean;
  blockedReason: CardBlockedReason | null;
  /** 需用户填写的参数（按顺序渲染） */
  fields: readonly CardParamName[];
  /** 服务端强制写死的取值；null 表示该维度由用户填 */
  fixed: { buildNo: number | null; floorNo: number | null; mac: string | null };
  supportsValidity: boolean;
  /** 反锁权限是否支持写。当前全部 false —— 见 MANAGE_CARD_POLICY.allowLockOutSupported */
  supportsLockOut: boolean;
  vendorMethod: string | null;
  vendorEvidence: CardVendorEvidence;
  verifiedLevel: CardVerifiedLevel;
  /** 范围口径，直接给人看的一句话 */
  scopeText: string;
  /** 依据与限制，逐条列，不用形容词 */
  note: string;
};

/** 全零 MAC：手册里总卡 / 楼栋卡 / 楼层卡都是这个值 */
export const ZERO_MAC = '000000000000';

export const MANAGE_CARD_POLICY = {
  /**
   * 有效期上限：本系统策略，**不是**厂商限制。
   * 手册只要求 timestamp 是到期秒，没给上限。给一个上限是为了拦住
   * 「到期时间填 9999 年」这种把管理卡变成永久万能卡的输入。
   */
  maxValidityDays: 3650,
  /**
   * 反锁（`allowLockOut`）：手册里参数存在，但本系统一律写 `false`。
   * 依据：`validateRoomCardWrite` 与 worker 的 `validate_room` 都拒绝 `allowLockOut !== false`，
   * 且没有任何真实门验证过「允许开反锁」的效果。开放它等于凭空承诺一个没验过的能力。
   */
  allowLockOutSupported: false,
  /** 手册明确：这三类卡「离线操作不允许」，写卡时发卡器需连发卡服务器 */
  offlineIssuanceAllowed: false,
} as const;

const 规格表: readonly CardKindSpec[] = [
  {
    kind: 'master',
    label: '总卡',
    issuable: true,
    blockedReason: null,
    fields: [],
    fixed: { buildNo: 0, floorNo: 0, mac: ZERO_MAC },
    supportsValidity: true,
    supportsLockOut: false,
    vendorMethod: 'CE_WriteCard',
    vendorEvidence: 'manual_and_export',
    verifiedLevel: 'software_validation_only',
    scopeText: '全酒店（不限楼栋楼层，不指定锁）',
    note:
      '手册参数表原文：master card → buildNo=0、floorNo=0、mac="000000000000"，' +
      '并注明「Offline operations are not allowed」。本系统只做参数校验与预览，未真实写卡。',
  },
  {
    kind: 'building',
    label: '楼栋卡',
    issuable: true,
    blockedReason: null,
    fields: ['buildNo'],
    fixed: { buildNo: null, floorNo: 0, mac: ZERO_MAC },
    supportsValidity: true,
    supportsLockOut: false,
    vendorMethod: 'CE_WriteCard',
    vendorEvidence: 'manual_and_export',
    verifiedLevel: 'software_validation_only',
    scopeText: '整栋（楼栋号必填，楼层固定 0，不指定锁）',
    note:
      '手册参数表原文：building card → buildNo 由调用方给（范围 0~254，本系统只接受 1~254）、' +
      'floorNo=0、mac 全零。buildNo=0 是总卡专用，故不开放。',
  },
  {
    kind: 'floor',
    label: '楼层卡',
    issuable: true,
    blockedReason: null,
    fields: ['buildNo', 'floorNo'],
    fixed: { buildNo: null, floorNo: null, mac: ZERO_MAC },
    supportsValidity: true,
    supportsLockOut: false,
    vendorMethod: 'CE_WriteCard',
    vendorEvidence: 'manual_and_export',
    verifiedLevel: 'software_validation_only',
    scopeText: '整层（楼栋号 + 楼层号必填，不指定锁）',
    note:
      '手册参数表原文：floor card → buildNo 与 floorNo 都由调用方给、mac 全零。' +
      '手册给的 floorNo 范围是 0~255，0 与楼栋卡语义重叠，本系统只接受 1~255。',
  },
  {
    kind: 'multi_door',
    label: '多门卡',
    issuable: false,
    blockedReason: 'multi_record_unverified',
    fields: [],
    fixed: { buildNo: null, floorNo: null, mac: null },
    supportsValidity: true,
    supportsLockOut: false,
    vendorMethod: 'CE_GenerateSectorData_V2',
    vendorEvidence: 'manual_and_export',
    verifiedLevel: 'not_implemented',
    scopeText: '一卡开多扇门',
    note:
      '`CE_WriteCard` 一次只写一条「楼栋+楼层+MAC」记录，表达不了多门；' +
      '`CE_GenerateSectorData_V2`（导出存在、手册有原文）支持一次生成多扇区，' +
      '但 sectorCount [4,15]、cycleDays、startTime/endTime 的语义没有任何实测，' +
      '按它写多门等于拿现场门锁做实验。列为阻塞，不发行。',
  },
  {
    kind: 'elevator',
    label: '乘梯卡',
    issuable: false,
    blockedReason: 'no_vendor_method',
    fields: [],
    fixed: { buildNo: null, floorNo: null, mac: null },
    supportsValidity: false,
    supportsLockOut: false,
    vendorMethod: null,
    vendorEvidence: 'none',
    verifiedLevel: 'not_implemented',
    scopeText: '梯控（本机未接入）',
    note:
      '手册全文无电梯/梯控相关函数，本机 53 个导出里也没有。' +
      '验收口径：「当前未接梯控不得称乘梯能力已验收」。',
  },
  {
    kind: 'power_switch',
    label: '取电开关设置卡',
    issuable: false,
    blockedReason: 'no_vendor_method',
    fields: [],
    fixed: { buildNo: null, floorNo: null, mac: null },
    supportsValidity: false,
    supportsLockOut: false,
    vendorMethod: null,
    vendorEvidence: 'none',
    verifiedLevel: 'not_implemented',
    scopeText: '取电开关（本机未接入）',
    note: '手册与导出均无取电开关相关函数，无参数可校验，不发行。',
  },
  {
    kind: 'time_setting',
    label: '时钟设置卡',
    issuable: false,
    blockedReason: 'no_vendor_method',
    fields: [],
    fixed: { buildNo: null, floorNo: null, mac: null },
    supportsValidity: false,
    supportsLockOut: false,
    vendorMethod: null,
    vendorEvidence: 'manual_only',
    verifiedLevel: 'not_implemented',
    scopeText: '门锁时钟',
    note:
      '手册里没有「把时间写进卡去校锁时钟」的函数；`CE_ConfigServer` 只是指定发卡器取时服务器，' +
      '`CE_WriteCard` 的 timestamp 是「到期时间」不是「当前时间」。不发行，也不声称能远程校时。',
  },
  {
    kind: 'cancel',
    label: '挂失功能卡（作废名单卡）',
    issuable: false,
    blockedReason: 'needs_physical_card_route',
    fields: [],
    fixed: { buildNo: null, floorNo: null, mac: null },
    supportsValidity: true,
    supportsLockOut: false,
    vendorMethod: 'CE_CancelCard',
    vendorEvidence: 'manual_and_export',
    verifiedLevel: 'not_implemented',
    scopeText: '作废名单（需持卡逐锁刷写）',
    note:
      '手册原文：`CE_CancelCard(hotelInfo, cardNumber, timestamp)` 的作用是' +
      '「Write the number of card which need to be cancelled」—— 把「待作废的卡号」写进这张卡，' +
      '再由人拿着这张卡到每把锁上刷，锁才会把该卡号加入名单。' +
      '它不是远程让丢掉的卡失效，也不清除卡内数据。业务路径（谁刷、刷哪几把、刷没刷到）未定，本批不发行。',
  },
  {
    kind: 'construction',
    label: '工程卡',
    issuable: false,
    blockedReason: 'needs_physical_card_route',
    fields: [],
    fixed: { buildNo: null, floorNo: null, mac: null },
    supportsValidity: false,
    supportsLockOut: false,
    vendorMethod: 'CE_InitConstructionCard',
    vendorEvidence: 'manual_and_export',
    verifiedLevel: 'not_implemented',
    scopeText: '未初始化门锁（施工期）',
    note:
      '手册原文：`CE_InitConstructionCard()` 无参数，初始化的工程卡可开「所有尚未初始化的锁」。' +
      '它属于安装施工阶段的卡，会把锁留在未初始化状态；酒店日常运营不该有这张卡的发行入口，本批不发行。',
  },
  {
    kind: 'guest_room',
    label: '客人住宿卡',
    issuable: false,
    blockedReason: 'out_of_scope',
    fields: [],
    fixed: { buildNo: null, floorNo: null, mac: null },
    supportsValidity: true,
    supportsLockOut: false,
    vendorMethod: 'CE_WriteCard',
    vendorEvidence: 'manual_and_export',
    verifiedLevel: 'out_of_scope',
    scopeText: '单个房间（按入住记录决定）',
    note:
      '刻意不放进卡片管理：客人卡的房号、有效期、逐张续卡都由「入住记录」决定，' +
      '在卡片管理里独立发一张卡会绕开登记与续住绑定。请从房态房间办理。',
  },
];

export function listCardKinds(): readonly CardKindSpec[] {
  return 规格表;
}

export function findCardKind(kind: string): CardKindSpec | null {
  for (const s of 规格表) if (s.kind === kind) return s;
  return null;
}

/* ---------------------------------------------------------------------------
 * 拒绝原因：每个原因都能在界面上说成一句人话，所以宁可分层也不要笼统一个 invalid_fields
 * ------------------------------------------------------------------------- */

export type ManageCardReason =
  /* 卡型与参数 */
  | 'unknown_card_kind'
  | 'card_kind_not_issuable'
  | 'invalid_fields'
  | 'build_no_out_of_range'
  | 'floor_no_out_of_range'
  | 'mac_not_allowed'
  | 'validity_missing'
  | 'validity_invalid'
  | 'validity_past'
  | 'validity_beyond_policy'
  | 'lockout_not_supported'
  /* 确认与通道 */
  | 'confirmation_required'
  | 'card_runtime_unavailable'
  | 'card_write_failed'
  | 'invalid_operation_id'
  /* 卡本身的状态（写之前判定，全部零写） */
  | 'card_holds_permission'
  | 'card_state_unreadable'
  | 'card_state_unresolved'
  | 'card_uid_mismatch'
  /* 回收管理卡：只读复核发现这张卡不是「单条全零 MAC、buildNo/floorNo 与期望管理卡种类吻合」的本酒店管理卡 */
  | 'recycle_card_unexpected'
  /* 回收入口未开放：服务未显式打开 `recycle.enabled` 时的首道门禁。
     这是**部署态**的拒绝，不是权限拒绝 —— 回收会把管理卡反初始化成空白卡，
     代码就位与入口开放必须是两件事，中间隔着真机验证与现场授权。
     与「没注入 manageCard 服务时整组路由不存在」同一思路的第二层：即使路由被误加进
     作用域白名单，服务层仍会在这里挡住，且零写、零台账、零读卡。 */
  | 'recycle_entry_disabled'
  /* 写前只读阶段的原生通道故障（同样零写）：沿用发卡台已在用的人话错误码，
     不新造同义词 —— 同一个「发卡器忙」在两个页面不该有两套说法。 */
  | 'encoder_busy'
  | 'encoder_connect_failed'
  | 'encoder_disconnect_failed'
  | 'card_unreadable'
  /* 管理卡新鲜参数（返回 13 / Bad hotelInfo 修复）：全部为确定零写，403。
     分成四个码而不是压成一句「参数不可用」，是为了让重放（零写重放）也能回当时的具体原因。 */
  | 'manage_card_params_missing'
  | 'manage_card_params_expired'
  | 'manage_card_params_source_mismatch'
  | 'manage_card_params_invalid'
  /* 独立的「联网准备管理卡参数」动作自身的失败（未接线 / 获取失败），503 但不碰卡。 */
  | 'manage_card_params_not_configured'
  | 'manage_card_params_fetch_failed'
  /* 待核实台账 */
  | 'review_not_found'
  /* 待核实台账 / 幂等（U1 修复） */
  | 'card_review_store_unavailable'
  | 'card_review_pending'
  | 'operation_param_conflict'
  | 'card_result_uncertain'
  /* 会话与授权：直接沿用权限判定的原因码，不另造一套同义词 */
  | 'session_not_ready'
  | 'identity_mismatch'
  | 'credential_disabled'
  | 'template_inactive'
  | 'credential_expired'
  | 'template_expired'
  | 'op_not_permitted'
  | 'outside_time_window';

/**
 * 状态码分档（与员工批同口径）：
 *   403 denied  —— 能看懂为什么被拒，且**什么都没写**；
 *   503 failed  —— 写卡通道不可用或写入结果不明，要人去核对，不能记成「无权」。
 */
export class ManageCardError extends Error {
  readonly reason: ManageCardReason;
  /** 哪个字段出的问题；卡型级/通道级错误为 null */
  readonly field: string | null;
  readonly status: number;
  /**
   * 本结论对应的本机写卡调用关联标识（卡数据无关的 UUID）。
   * 由 `TTHotelNativeError.diag.op_id` 透传上来，仅用于服务端把这条结论与 `failureLog`
   * 里的具体请求记录对上 —— 方便现场用 `op_id` 在请求日志里捞出那一笔的 reason/requestId。
   * 没有（纯参数校验、或来源不是原生调用）时为 null。绝不携带 UID/MAC/hotelInfo。
   */
  readonly nativeOpId: string | null;
  /**
   * 本结论对应的**业务操作号**（card_review.operation_id，UUID）。
   * 仅当本次请求已经「落意图」（reviews.open 成功、记录已持久化）后才非空——
   * 此时前端可凭它走「按操作号只读对账」追问库里真实收口状态。
   * 落意图之前被拦下（防换卡/106/同卡占用/台账缺失）时恒为 null：那种情况库里根本没有可查的记录，
   * 前端不得暗示「一定能按号查询」，应改为引导只读核对或人工核查。
   * 绝不携带 UID/MAC/hotelInfo。
   */
  readonly operationId: string | null;
  /**
   * **诊断分档**：同一对外原因码（如 `card_result_uncertain`）下，把「到底卡在哪一步」单独标出来。
   *
   * 存在的理由（2026-11-10 现场）：回收管理卡时 `CE_DeInitCard` 已返回 0、卡身份未变，随后读回 **106**——
   * 与「读回仍是一条权限数据」「读回形状不对」在旧实现里完全同形，操作员只看到一句「结果不明」。这两件事
   * 的后续处置不同（前者必须人工核实卡内实际内容、**不得再次反初始化**；后者要查写入是否生效），所以必须能分开。
   * 第二批又补一档「读回成功但零条权限记录」：它同样不是空白 / 已反初始化的证据，单独标出可避免
   * 把「读卡成功且没读到权限」误当成回收完成。
   *
   * 三条纪律：
   *  1) 只是**诊断标签**，不改变 `reason` / `status` / 台账状态 —— 对外仍是 503、记录仍 open、
   *     `blankConfirmed` 绝不置 true；
   *  2) 只允许放**阶段名**这类卡数据无关的固定串，绝不携带 UID / MAC / hotelInfo / 完整卡号；
   *  3) 没有分档需要时为 null（绝大多数错误都是 null），序列化时按需附加，不污染既有响应契约。
   */
  readonly diagnostic: string | null;
  constructor(reason: ManageCardReason, field: string | null = null, status = 403, nativeOpId: string | null = null, operationId: string | null = null, diagnostic: string | null = null) {
    super('Manage card request rejected');
    this.name = 'ManageCardError';
    this.reason = reason;
    this.field = field;
    this.status = status;
    this.nativeOpId = nativeOpId;
    this.operationId = operationId;
    this.diagnostic = diagnostic;
  }
}

/**
 * 参数绑定摘要（U1 修复，防重放 / 串用）。
 *
 * 用途：同一 `operationId` 重复提交时，靠它判断「参数是否和第一次一致」。
 *   - 一致且已写出 → 返回首次结果，不重写；
 *   - 一致且仍 open → 阻断（待核实）；
 *   - **不一致 → `operation_param_conflict`**，拒绝把同一个操作号拿去发不同的卡。
 *
 * 覆盖一切「会影响写入结果」的规范字段：卡型、楼栋、楼层、MAC、到期（epoch 秒）、反锁；
 * 外加操作类型、酒店号、操作者——后三者保证「同号不同店 / 不同人」也不会撞成同一笔。
 * `label` / `vendorMethod` 由 cardKind 派生或固定，不独立参与；固定位（总卡 0/0/全零）
 * 已在 normalize 阶段锁定，这里只取归一后的值。
 *
 * 确定性：逐字段带标签 + JSON 序列化（定界，避免裸拼接碰撞）；`v1.` 前缀标识本版口径。
 *
 * ★ 长度约束（2026-11-07 现场阻塞根因）：`dbo.card_review.param_digest` 是 NVARCHAR(64)，
 *   而本函数此前返回 `v1:` + 64 位十六进制 = **67 字符**，落库时 SQL Server 报
 *   「String or binary data would be truncated」，被 repository 的 catch 吞成
 *   `card_review_store_unavailable` → 管理卡「确认写卡」恒 503，且日志里看不到真实原因。
 *   现在改成 `v1.` + base64url(SHA-256) = 3 + 43 = **46 字符**：
 *   仍是完整 256 位摘要（不截断、不降强度），只是换了一种更短的编码。
 *   `MANAGE_CARD_DIGEST_MAX_LENGTH` 是对列宽的硬约束，repository 会据此拒收超长值 ——
 *   宁可编程错误当场炸，也不要让数据库悄悄截断或让上层把截断说成「存储不可用」。
 */
export const MANAGE_CARD_DIGEST_MAX_LENGTH = 64;

export function manageCardParamDigest(
  card: NormalizedManageCard,
  operationType: string,
  hotelId: number,
  actorCredentialId: number,
): string {
  const 字段 = {
    cardKind: card.cardKind,
    buildNo: card.buildNo,
    floorNo: card.floorNo,
    mac: card.mac,
    endDateEpoch: card.endDateEpoch,
    allowLockOut: card.allowLockOut,
  };
  const 负载 = JSON.stringify([operationType, hotelId, actorCredentialId, 字段]);
  /* base64url 而不是 hex：完整 256 位摘要只需要 43 个 ASCII 字符（hex 要 64 个，加前缀就超列宽）。
     字符集是 A-Z a-z 0-9 - _，不含 `+` `/` `=`，落进 NVARCHAR 不会因排序规则或转义产生歧义。 */
  return 'v1.' + createHash('sha256').update(负载, 'utf8').digest('base64url');
}

/* ---------------------------------------------------------------------------
 * 参数校验
 * ------------------------------------------------------------------------- */

export type NormalizedManageCard = {
  cardKind: ManageCardKind;
  label: string;
  buildNo: number;
  floorNo: number;
  mac: string;
  /** 归一后的到期时间（UTC ISO，毫秒精度） */
  endDate: string;
  /** 到期时间（epoch 秒）—— 就是 `CE_WriteCard` 的 timestamp 参数口径 */
  endDateEpoch: number;
  allowLockOut: false;
  vendorMethod: 'CE_WriteCard';
};

const 允许键 = new Set(['cardKind', 'buildNo', 'floorNo', 'mac', 'endDate', 'allowLockOut']);

function 取整数(v: unknown, field: string): number {
  /* 不做字符串转数字：HTTP 里 "12" 与 12 混用会让范围校验的结果取决于调用方写法，
     出错时更难查。要整数就明说是整数。 */
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new ManageCardError('invalid_fields', field);
  return v;
}

/** MAC 归一：去掉冒号/横线、转小写。手册要求「不带冒号」，但手抄常带分隔符。 */
function 归一MAC(raw: string): string {
  return raw.replace(/[:-]/g, '').trim().toLowerCase();
}

/**
 * 解析到期时间。
 *
 * 只接受两种写法，其余一律 `validity_invalid`：
 *   1) epoch 秒整数（`CE_WriteCard` 的原始口径）；
 *   2) 带**显式时区**的 ISO 串（`Z` 或 `±HH:MM`）。
 * 刻意不接受「不带时区的本地时间」：本机时区、酒店时区、门锁时区三者不一定相同，
 * 猜一个默认偏移会让有效期整体偏几个小时，而卡片有效期错几个小时在现场就是打不开门。
 */
function 解析到期秒(v: unknown): number {
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v) || v <= 0) throw new ManageCardError('validity_invalid', 'endDate');
    return v;
  }
  if (typeof v !== 'string') throw new ManageCardError('validity_invalid', 'endDate');
  const 串 = v.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.test(串))
    throw new ManageCardError('validity_invalid', 'endDate');
  const 毫秒 = Date.parse(串);
  if (Number.isNaN(毫秒)) throw new ManageCardError('validity_invalid', 'endDate');
  const 秒 = Math.floor(毫秒 / 1000);
  if (秒 <= 0) throw new ManageCardError('validity_invalid', 'endDate');
  return 秒;
}

/**
 * 校验并归一一条管理卡参数。
 *
 * 纯函数，`now` 由调用方给（服务用自己的时钟，测试注入固定时钟）。
 * 顺序刻意安排：先卡型、再范围、再 MAC、最后有效期 ——
 * 卡型不对时不该先抱怨「楼栋号越界」，那会让人以为是填错了楼栋。
 */
export function normalizeManageCard(input: Record<string, unknown>, now: Date): NormalizedManageCard {
  for (const k of Object.keys(input)) {
    if (!允许键.has(k)) throw new ManageCardError('invalid_fields', k);
  }

  const 卡型原 = input['cardKind'];
  if (typeof 卡型原 !== 'string' || 卡型原.trim() === '') throw new ManageCardError('invalid_fields', 'cardKind');
  const 规格 = findCardKind(卡型原);
  if (规格 === null) throw new ManageCardError('unknown_card_kind', 'cardKind');
  if (!规格.issuable) throw new ManageCardError('card_kind_not_issuable', 'cardKind');

  /* buildNo：固定值（总卡 0）只允许不传或等于固定值；其余卡型必须显式给 1~254 */
  let buildNo: number;
  if (规格.fixed.buildNo !== null) {
    const 给 = input['buildNo'];
    if (给 !== undefined) {
      const n = 取整数(给, 'buildNo');
      if (n !== 规格.fixed.buildNo) throw new ManageCardError('build_no_out_of_range', 'buildNo');
    }
    buildNo = 规格.fixed.buildNo;
  } else {
    const n = 取整数(input['buildNo'], 'buildNo');
    if (n < 1 || n > 254) throw new ManageCardError('build_no_out_of_range', 'buildNo');
    buildNo = n;
  }

  /* floorNo：同上。手册给 0~255，0 与楼栋卡语义重叠，所以 0 只在固定值为 0 的卡型里出现 */
  let floorNo: number;
  if (规格.fixed.floorNo !== null) {
    const 给 = input['floorNo'];
    if (给 !== undefined) {
      const n = 取整数(给, 'floorNo');
      if (n !== 规格.fixed.floorNo) throw new ManageCardError('floor_no_out_of_range', 'floorNo');
    }
    floorNo = 规格.fixed.floorNo;
  } else {
    const n = 取整数(input['floorNo'], 'floorNo');
    if (n < 1 || n > 255) throw new ManageCardError('floor_no_out_of_range', 'floorNo');
    floorNo = n;
  }

  /* mac：本批可发行的三类卡 mac 都必须是全零，用户填了别的值就是误解了卡型 */
  if (规格.fixed.mac === null) throw new ManageCardError('card_kind_not_issuable', 'cardKind');
  const mac给 = input['mac'];
  if (mac给 !== undefined) {
    if (typeof mac给 !== 'string' || 归一MAC(mac给) !== 规格.fixed.mac)
      throw new ManageCardError('mac_not_allowed', 'mac');
  }
  const mac = 规格.fixed.mac;

  /* 有效期 */
  const 给期 = input['endDate'];
  if (给期 === undefined || 给期 === null || 给期 === '') throw new ManageCardError('validity_missing', 'endDate');
  const 秒 = 解析到期秒(给期);
  const 现在秒 = Math.floor(now.getTime() / 1000);
  if (秒 <= 现在秒) throw new ManageCardError('validity_past', 'endDate');
  if (秒 > 现在秒 + MANAGE_CARD_POLICY.maxValidityDays * 86400)
    throw new ManageCardError('validity_beyond_policy', 'endDate');

  /* 反锁：true 一律拒绝。false 与不传等价，都是 false。 */
  const 反锁 = input['allowLockOut'];
  if (反锁 !== undefined && 反锁 !== false) throw new ManageCardError('lockout_not_supported', 'allowLockOut');

  return {
    cardKind: 规格.kind,
    label: 规格.label,
    buildNo,
    floorNo,
    mac,
    endDate: new Date(秒 * 1000).toISOString(),
    endDateEpoch: 秒,
    allowLockOut: false,
    vendorMethod: 'CE_WriteCard',
  };
}

/* ---------------------------------------------------------------------------
 * 预览：确认之前给人看到「到底会写什么」
 * ------------------------------------------------------------------------- */

export type ManageCardPreview = {
  cardKind: ManageCardKind;
  label: string;
  scope: { hotelId: number; buildNo: number; floorNo: number; mac: string };
  validity: { endDate: string; endDateEpoch: number; days: number };
  allowLockOut: false;
  vendor: {
    method: 'CE_WriteCard';
    /** 会传给厂商函数的那几个参数（hotelInfo 不在其中：它由服务端配置读取，不经网页传入） */
    record: { buildNo: number; floorNo: number; mac: string; timestamp: number; allowLockOut: boolean };
    hotelInfoSource: 'server_config';
  };
  /** 这一次预览**没有**写卡。字段放在正文里，免得被当成「已经写好了」 */
  willWriteCard: false;
  caveats: string[];
};

export function buildManageCardPreview(
  card: NormalizedManageCard,
  hotelId: number,
  now: Date,
): ManageCardPreview {
  const 剩余天 = Math.round(((card.endDateEpoch - Math.floor(now.getTime() / 1000)) / 86400) * 10) / 10;
  const caveats = [
    'CE_WriteCard 只有到期时间、没有生效时间：这张卡一写下去就立即生效。',
    '有效期由门锁按卡内时间与自己时钟比对；门锁时钟偏差会让卡早关或晚关，发卡前应确认锁时间。',
    '反锁权限本系统一律写「不允许」，且该参数未经真实门验证 —— 不是「已支持反锁」。',
    '手册注明总卡/楼栋卡/楼层卡「离线操作不允许」：写卡时发卡器必须能连到发卡服务器。',
    '确认写卡会先清掉这张卡上原有的全部开门权限（CE_ClearCard），再写入这一条管理卡记录；带客人权限的卡会被拒绝。',
    /* 这一条必须说清「不支持」而不是「需要勾选」：中文手册 1300–1308 行给了 106 的四种成因，
       手册没有给出区分方法，因此本系统不对 106 做任何写入，也不调用 CE_InitCard。
       把「空白卡初始化」留成界面上一个勾选框，会让人以为勾了就能用 —— 那是在掩盖不确定性。 */
    '卡内酒店数据读不出（厂商返回 106）时本系统不会初始化、也不会写：该返回码按中文手册 1300–1308 行有四种成因（空白卡 / 已初始化为其它酒店 / 已在酒店卡上发工程卡 / 扇区不匹配），本批尚未确认软件侧区分方法。请先用伴云或厂商工具把卡准备好。',
  ];
  return {
    cardKind: card.cardKind,
    label: card.label,
    scope: { hotelId, buildNo: card.buildNo, floorNo: card.floorNo, mac: card.mac },
    validity: { endDate: card.endDate, endDateEpoch: card.endDateEpoch, days: 剩余天 },
    allowLockOut: false,
    vendor: {
      method: 'CE_WriteCard',
      record: {
        buildNo: card.buildNo,
        floorNo: card.floorNo,
        mac: card.mac,
        timestamp: card.endDateEpoch,
        allowLockOut: false,
      },
      hotelInfoSource: 'server_config',
    },
    willWriteCard: false,
    caveats,
  };
}

/* ---------------------------------------------------------------------------
 * 回收管理卡：只读前置判定（唯一的判定实现）
 *
 * 为什么把它抽出来：回收前的「这张卡能不能反初始化」是五组判断（内含 8 个条件），过去只写在
 * `manageCardWriter.recycle()` 里。入口一开，页面还需要一次**纯只读核对**
 * （让操作员在动手之前看到「放的是不是那张卡、形态对不对」）。如果两处各写一遍，
 * 迟早出现「核对说能收、真回收说不能收」这种自相矛盾——而这类矛盾在破坏性操作上
 * 代价最高。所以判定只有一份：writer 用它决定要不要调 CE_DeInitCard，
 * 只读核对用它生成结论，两边拿到的原因码逐字相同。
 *
 * 判定顺序与原因码是**既有契约**（writer 侧早已按这个顺序抛 CardWriteBlockedError，
 * 有测试钉着），抽出来时一个字都没改顺序：
 *   1) 卡身份 ≠ 调用方声明的 expectedUid → card_uid_mismatch
 *   2) 结构读不清                        → card_state_unreadable
 *   3) 卡内酒店数据读不出（厂商 106）    → card_state_unresolved
 *   4) 卡上是房间权限（有非全零 MAC）    → card_holds_permission
 *   5) 不是「恰好一条、MAC 全零、明确不允许开反锁、buildNo/floorNo 与所选种类吻合」
 *                                        → recycle_card_unexpected
 *
 * 第 5 组里的「反锁」这一条是硬闸门（Codex 第 23 轮必补 5）：即便卡形态吻合、MAC 全零，
 * 只要卡内标记「允许开反锁」不是明确的 false / 0，就不反初始化 —— 否则会把一张带反锁权限的
 * 管理卡当成空白卡回收，那条权限直接消失。
 * 全部通过才 `ok`。五种拒绝都是**确定零写**：此时一次改卡函数都还没调。
 * ------------------------------------------------------------------------- */

/** 判定所需的最小卡况（`ManageCardCardState` 的结构子集，避免域层反向依赖应用层类型）。 */
export type RecycleCandidate = {
  uid: string;
  cardStateUnresolved: boolean;
  hasRoomPermission: boolean;
  unreadable: boolean;
  record: { buildNo: number; floorNo: number; mac: string; allowLockOut: false | null } | null;
};

export type RecycleTarget = { cardKind: ManageCardKind; buildNo: number; floorNo: number };

export type RecycleRejection =
  | 'card_uid_mismatch'
  | 'card_state_unreadable'
  | 'card_state_unresolved'
  | 'card_holds_permission'
  | 'recycle_card_unexpected';

export type RecycleVerdict = { ok: true } | { ok: false; reason: RecycleRejection };

/** 只读判定：这张卡现在能不能被反初始化成空白卡。不读硬件、不写任何东西。 */
export function evaluateRecyclePreconditions(
  card: RecycleCandidate,
  target: RecycleTarget,
  expectedUid: string,
): RecycleVerdict {
  if (card.uid.trim().toUpperCase() !== expectedUid.trim().toUpperCase())
    return { ok: false, reason: 'card_uid_mismatch' };
  if (card.unreadable) return { ok: false, reason: 'card_state_unreadable' };
  if (card.cardStateUnresolved) return { ok: false, reason: 'card_state_unresolved' };
  if (card.hasRoomPermission) return { ok: false, reason: 'card_holds_permission' };
  const r = card.record;
  /* 五条合一仍报同一个原因码（recycle_card_unexpected）：对操作员来说都是「放的不是它」，
     细分反而会让人以为是五种不同的补救方式。细分信息在只读核对里以字段形式给出，不进原因码。 */
  if (
    r === null ||
    r.mac !== ZERO_MAC ||
    r.allowLockOut !== false ||
    r.buildNo !== target.buildNo ||
    r.floorNo !== target.floorNo
  )
    return { ok: false, reason: 'recycle_card_unexpected' };
  return { ok: true };
}
