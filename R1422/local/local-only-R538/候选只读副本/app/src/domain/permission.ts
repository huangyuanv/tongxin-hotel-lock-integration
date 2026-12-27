/**
 * 权限模型：岗位模板 + 凭证 + 判定（C2）。
 *
 * 依据：2026-10-25 基线
 *   §2.3  用岗位模板简化管理卡、总控卡、服务员卡、工程卡和住客卡的设置；
 *         模板可配置**房间范围、时间范围、允许操作和审批要求**（四要素）。
 *   §6.6  所有高风险授权操作都有员工身份、权限和确认记录。
 *   §10.4.1 一级视图前台可见，二级视图须酒店书面授权，且酒店可随时撤权、撤回即时生效。
 *   §10.4.3 三条行为边界：不定性、不处置、不代劳 ——
 *         「不自动冻结权限、不改卡、不停用账号」，因此本模块**只判定，不修改任何状态**。
 *   §1    本系统不含任何远程开门能力 —— 因此操作码里不存在 unlock 类。
 *
 * 两个刻意的设计约束：
 *   1) allowedOps 与 needApproval 是**两个独立字段**，不互相推导。
 *      「能做」不等于「不用审批」，「要审批」也不等于「能做」。needApproval 必须是
 *      allowedOps 的子集（否则会出现"要求审批一个本来就禁止的操作"这种自相矛盾的模板），
 *      这条子集关系在 normalizeTemplateInput 里强校验。
 *   2) 判定函数是纯函数：不改凭证、不改模板、不写库。撤权靠外部把 status 置 disabled，
 *      系统自己绝不因为任何判断去禁用或冻结谁的权限（§10.4.3）。
 */

import type { RoomScopeSpec } from './roomScope.ts';
import { isRoomNoInScope, resolveEffectiveRoomScope } from './roomScope.ts';

/** 五类卡（基线 §2.3），顺序固定 */
export const CARD_TYPES = ['management', 'master', 'housekeeping', 'engineering', 'guest'] as const;
export type CardType = (typeof CARD_TYPES)[number];

export const CARD_TYPE_LABELS: Readonly<Record<CardType, string>> = {
  management: '管理卡',
  master: '总控卡',
  housekeeping: '服务员卡',
  engineering: '工程卡',
  guest: '住客卡',
};

/**
 * 操作码。
 *
 * 注意：这里**没有** remote_unlock / unlock 一类的条目，且不得添加。
 * 基线 §1 边界声明：本系统不含任何远程开门能力，此类操作不在权限体系内（§12.2）。
 */
export const OP_CODES = [
  'view_frontdesk',
  'checkin_guest',
  'checkout_guest',
  'confirm_room_clean',
  'read_device',
  'read_log',
  'bind_device',
  'calibrate_device',
  'issue_card',
  'reissue_card',
  'report_lost',
  'change_room',
  'extend_stay',
  'checkout',
  'issue_staff_card',
  'batch_set_room',
  'view_diff_level1',
  'view_diff_level2',
  /* 员工与岗位配置：酒店级操作，不按房号限定。
     注意它管的是**软件里能做什么**，不等于员工卡能开哪些门。 */
  'manage_staff',
  /* 管理卡/功能卡发行：酒店级操作，不按房号限定。
     与 issue_card（发住客卡）分开：管理卡没有房号维度，范围是楼栋/楼层/全酒店。 */
  'manage_card',
  /* 套房配置（公共大门 + 子房）：改的是房间结构与授权集合，不按单个房号限定。
     与 batch_set_room 分开：批量的语义是「一次改很多房」，套房是「改房间之间的关系」，
     两件事的风险不同（套房会改变谁能开哪扇门），不该共用一个操作码。 */
  'manage_suite',
  /* 酒店级发卡器登记，仅允许经酒店显式配置，不自动授予默认岗位。 */
  'register_hotel_issuer',
] as const;
export type OpCode = (typeof OP_CODES)[number];

export const OP_LABELS: Readonly<Record<OpCode, string>> = {
  view_frontdesk: '查看前台房态',
  checkin_guest: '办理业务入住',
  checkout_guest: '办理业务退房',
  confirm_room_clean: '确认空房清洁',
  read_device: '查看设备台账',
  read_log: '读取门锁日志',
  bind_device: '绑定房间与设备',
  calibrate_device: '时间校准与锁体测试',
  issue_card: '发住客卡',
  reissue_card: '补卡',
  report_lost: '挂失',
  change_room: '换房',
  extend_stay: '续住',
  checkout: '退房',
  issue_staff_card: '办理员工卡',
  batch_set_room: '批量设置房间或分组',
  view_diff_level1: '查看一级差异提示',
  view_diff_level2: '查看二级差异详情',
  manage_staff: '员工与岗位配置',
  manage_card: '管理卡与功能卡发行',
  manage_suite: '套房配置',
  register_hotel_issuer: '登记本酒店发卡器',
};

/**
 * 必须指明具体房间才能判定的操作。
 *
 * 这条清单存在的意义是堵一个漏洞：如果"没传房间号"就跳过范围校验，
 * 那么任何调用方只要不传 roomNo 就绕过了房间范围限制。因此这里列出的操作
 * 在 roomNo 为 null 时直接判拒绝（reason=room_not_specified），而不是放行。
 *
 * read_device / read_log 按设备维度查询，其范围过滤依赖 C3 的会话租户上下文，
 * 不在本清单内 —— 这是已知的待收口点，不是遗漏。
 */
const ROOM_SCOPED_OPS: readonly OpCode[] = [
  'view_frontdesk',
  'checkin_guest',
  'checkout_guest',
  'confirm_room_clean',
  'issue_card',
  'reissue_card',
  'report_lost',
  'change_room',
  'extend_stay',
  'checkout',
  'bind_device',
  'batch_set_room',
];

export function isRoomScopedOp(op: OpCode): boolean {
  return ROOM_SCOPED_OPS.includes(op);
}

export type TimeWindow = {
  /** 每日起始，自 00:00 起的分钟数；null 表示不限 */
  startMinutes: number | null;
  /** 每日结束分钟数；start>end 表示跨天（如 22:00-06:00） */
  endMinutes: number | null;
  /** 星期掩码，周一=bit0 … 周日=bit6；null 表示每天 */
  weekdayMask: number | null;
};

export type RoleTemplate = {
  roleTemplateId: number;
  hotelId: number;
  templateCode: string;
  templateName: string;
  cardType: CardType;
  /** 房间范围原文（员工输入原话，复核用）；null 表示不限房间 */
  roomScopeText: string | null;
  /** 结构化房间范围；null 表示不限房间 */
  roomScope: RoomScopeSpec | null;
  timeWindow: TimeWindow;
  validFrom: string | null;
  validTo: string | null;
  allowedOps: OpCode[];
  needApproval: OpCode[];
  isBuiltin: boolean;
  status: 'active' | 'inactive';
};

export type Credential = {
  credentialId: number;
  hotelId: number;
  /** 工号。一级视图不得出现此字段（§10.4.1），此处仅用于二级与审计 */
  staffNo: string;
  staffName: string | null;
  roleTemplateId: number;
  /** 覆盖模板的房间范围；null 表示沿用模板 */
  roomScope: RoomScopeSpec | null;
  validFrom: string | null;
  validTo: string | null;
  status: 'active' | 'disabled';
};

export class PermissionConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermissionConfigError';
  }
}

function assertCardType(raw: string): CardType {
  for (const t of CARD_TYPES) {
    if (t === raw) return t;
  }
  throw new PermissionConfigError(`未知卡类型: ${raw}（允许值：${CARD_TYPES.join('/')}）`);
}

function assertOpCode(raw: string, where: string): OpCode {
  for (const op of OP_CODES) {
    if (op === raw) return op;
  }
  throw new PermissionConfigError(
    `${where} 中出现未知操作码: ${raw}（允许值：${OP_CODES.join('/')}）`,
  );
}

export type TemplateInput = {
  cardType: string;
  allowedOps: readonly string[];
  needApproval: readonly string[];
};

export type NormalizedTemplateOps = {
  cardType: CardType;
  allowedOps: OpCode[];
  needApproval: OpCode[];
};

/**
 * 规范化并校验模板的操作配置。
 *
 * 强校验点：needApproval ⊆ allowedOps。越界即报错，并指出具体是哪个操作，
 * 因为这属于配置错误（自相矛盾的模板），不是运行时数据问题，不能悄悄修正。
 */
export function normalizeTemplateInput(input: TemplateInput): NormalizedTemplateOps {
  const cardType = assertCardType(input.cardType);

  const allowedSet = new Set<OpCode>();
  for (const raw of input.allowedOps) {
    allowedSet.add(assertOpCode(raw, 'allowedOps'));
  }

  const approvalSet = new Set<OpCode>();
  for (const raw of input.needApproval) {
    approvalSet.add(assertOpCode(raw, 'needApproval'));
  }

  const orphans = [...approvalSet].filter((op) => !allowedSet.has(op));
  if (orphans.length > 0) {
    throw new PermissionConfigError(
      `审批要求包含模板未允许的操作: ${orphans.join(', ')}。` +
        '「要审批」的前提是「能做」，否则模板自相矛盾',
    );
  }

  const sortByOpOrder = (a: OpCode, b: OpCode): number => OP_CODES.indexOf(a) - OP_CODES.indexOf(b);
  return {
    cardType,
    allowedOps: [...allowedSet].sort(sortByOpOrder),
    needApproval: [...approvalSet].sort(sortByOpOrder),
  };
}

/* ---------------------------------------------------------------------------
 * 默认岗位模板（种子值，**不是**已确认的业务策略）
 *
 * 只填基线明确点过的三项审批要求：
 *   batch_set_room    §8.1.1「员工确认/必要时主管审批」
 *   issue_staff_card  §6.6 授权类操作须有身份、权限与确认记录
 *   view_diff_level2  §10.4.1「经酒店书面授权」
 * 其余操作是否也要审批，基线未定义 —— 留空并标待确认，不凭感觉编。
 * ------------------------------------------------------------------------- */

export type SeedTemplate = {
  templateCode: string;
  templateName: string;
  cardType: CardType;
  allowedOps: OpCode[];
  needApproval: OpCode[];
  /** 默认房间范围表达式；null 表示该卡类型不按房号限定 */
  roomScopeText: string | null;
  /** 该行是否为基线未定、需酒店确认的初值 */
  note: string;
};

export const SEED_TEMPLATES: readonly SeedTemplate[] = [
  {
    templateCode: 'MGMT',
    templateName: '管理卡默认模板',
    cardType: 'management',
    allowedOps: [
      'view_frontdesk', 'checkin_guest', 'checkout_guest', 'confirm_room_clean',
      'read_device', 'read_log', 'issue_card', 'reissue_card', 'report_lost',
      'change_room', 'extend_stay', 'checkout', 'issue_staff_card',
      'batch_set_room', 'view_diff_level1', 'manage_staff', 'manage_card', 'manage_suite',
    ],
    needApproval: ['issue_staff_card', 'batch_set_room'],
    roomScopeText: null,
    note: '审批项仅含基线点过的两项；其余操作是否需审批待酒店确认',
  },
  {
    templateCode: 'MASTER',
    templateName: '总控卡默认模板',
    cardType: 'master',
    allowedOps: ['read_device', 'read_log', 'view_diff_level1'],
    needApproval: [],
    roomScopeText: null,
    note: '总控卡的全楼栋开锁能力在门锁固件层，软件侧不额外放权（§1 无远程开门）',
  },
  {
    templateCode: 'HK',
    templateName: '服务员卡默认模板',
    cardType: 'housekeeping',
    allowedOps: [
      'read_device', 'read_log', 'issue_card', 'reissue_card',
      'change_room', 'extend_stay', 'checkout', 'view_diff_level1',
    ],
    needApproval: [],
    roomScopeText: null,
    note: '楼层范围按酒店实际填写；发住客卡是否需主管审批基线未定，默认不要求，待确认',
  },
  {
    templateCode: 'ENG',
    templateName: '工程卡默认模板',
    cardType: 'engineering',
    allowedOps: ['read_device', 'read_log', 'bind_device', 'calibrate_device', 'view_diff_level1'],
    needApproval: [],
    roomScopeText: null,
    note: '绑定设备是否需审批基线未定，默认不要求，待确认',
  },
  {
    templateCode: 'GUEST',
    templateName: '住客卡默认模板',
    cardType: 'guest',
    allowedOps: [],
    needApproval: [],
    roomScopeText: null,
    note: '住客卡开锁权限由门锁固件按卡内时间窗执行，软件侧不授予任何管理操作（§1）',
  },
];

/* ---------------------------------------------------------------------------
 * 时间窗判定
 * ------------------------------------------------------------------------- */

/** 校验 month/day 组合的边界合法性由调用方保证；此处只做口径统一的位运算 */
function weekdayBit(weekdayZeroSunday: number): number {
  // 0=周日 → bit6；1=周一 → bit0 … 6=周六 → bit5
  return 1 << ((weekdayZeroSunday + 6) % 7);
}

export type TimeWindowCheck = {
  inWindow: boolean;
  /** 命中的归属日（跨天窗口下，凌晨时段归属前一天） */
  attributedWeekday: number;
};

/**
 * 每日时间窗判定。
 *
 * 跨天窗口（22:00-06:00）的星期归属口径：**按起始日归属**。
 * 即"仅周三 + 22:00-06:00"= 周三 22:00 到周四 06:00。
 * 这个口径基线未明确（§2.3 只说"时间范围"），属待确认项，此处取更符合排班直觉的一种。
 *
 * 边界取闭区间：08:00-18:00 含 18:00 整点。
 */
export function checkTimeWindow(
  window: TimeWindow,
  at: Date,
  utcOffsetMinutes: number,
): TimeWindowCheck {
  const shifted = new Date(at.getTime() + utcOffsetMinutes * 60_000);
  const minutes = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
  const weekday = shifted.getUTCDay();

  if (window.startMinutes === null || window.endMinutes === null) {
    const ok = window.weekdayMask === null || (window.weekdayMask & weekdayBit(weekday)) !== 0;
    return { inWindow: ok, attributedWeekday: weekday };
  }

  if (window.startMinutes <= window.endMinutes) {
    const inWindow = minutes >= window.startMinutes && minutes <= window.endMinutes;
    const ok = inWindow && (window.weekdayMask === null || (window.weekdayMask & weekdayBit(weekday)) !== 0);
    return { inWindow: ok, attributedWeekday: weekday };
  }

  // 跨天：22:00 之后属当天，06:00 之前属前一天
  let inWindow = false;
  let attributed = weekday;
  if (minutes >= window.startMinutes) {
    inWindow = true;
    attributed = weekday;
  } else if (minutes <= window.endMinutes) {
    inWindow = true;
    attributed = (weekday + 6) % 7;
  }
  const ok = inWindow && (window.weekdayMask === null || (window.weekdayMask & weekdayBit(attributed)) !== 0);
  return { inWindow: ok, attributedWeekday: attributed };
}

/* ---------------------------------------------------------------------------
 * 判定
 * ------------------------------------------------------------------------- */

export type PermissionDenyReason =
  | 'credential_disabled'
  | 'template_inactive'
  | 'credential_expired'
  | 'template_expired'
  | 'op_not_permitted'
  | 'room_not_specified'
  | 'room_out_of_scope'
  | 'outside_time_window';

export type PermissionDecision =
  | { allowed: true; needsApproval: boolean }
  | { allowed: false; reason: PermissionDenyReason; detail: string };

export type PermissionQuery = {
  credential: Credential;
  template: RoleTemplate;
  op: OpCode;
  /** 目标房号；房间相关操作必须给出，否则判拒绝 */
  roomNo: string | null;
  at: Date;
  /** 酒店本地时区偏移（分钟）。默认值见 config.ts，多时区支持待确认 */
  utcOffsetMinutes: number;
};

function parseInstant(raw: string | null): number | null {
  if (raw === null) return null;
  const t = Date.parse(raw);
  return Number.isNaN(t) ? null : t;
}

function deny(reason: PermissionDenyReason, detail: string): PermissionDecision {
  return { allowed: false, reason, detail };
}

/**
 * 判定某员工在某房间上能否执行某操作。
 *
 * 纯函数：不修改 credential / template，不产生任何副作用。
 * 判定顺序也经过刻意安排 —— 先说"你根本没有这个权限"，再说"这个房间不在你的范围"，
 * 避免把权限缺失误报成范围问题，误导员工去申请扩大范围。
 */
export function evaluatePermission(q: PermissionQuery): PermissionDecision {
  const { credential, template, op, roomNo, at, utcOffsetMinutes } = q;

  if (credential.status !== 'active') {
    return deny('credential_disabled', '该凭证已停用');
  }
  if (template.status !== 'active') {
    return deny('template_inactive', '所属岗位模板已停用');
  }

  const now = at.getTime();
  const credFrom = parseInstant(credential.validFrom);
  const credTo = parseInstant(credential.validTo);
  if ((credFrom !== null && now < credFrom) || (credTo !== null && now > credTo)) {
    return deny('credential_expired', '不在凭证有效期内');
  }
  const tplFrom = parseInstant(template.validFrom);
  const tplTo = parseInstant(template.validTo);
  if ((tplFrom !== null && now < tplFrom) || (tplTo !== null && now > tplTo)) {
    return deny('template_expired', '不在岗位模板有效期内');
  }

  if (!template.allowedOps.includes(op)) {
    return deny('op_not_permitted', `岗位模板不允许「${OP_LABELS[op]}」`);
  }

  if (isRoomScopedOp(op)) {
    if (roomNo === null || roomNo.trim() === '') {
      return deny('room_not_specified', `「${OP_LABELS[op]}」必须指明房间，未指明不予放行`);
    }
    // 生效范围 = 模板范围 ∩ 凭证范围。凭证只能收窄，不得放宽 —— 见 roomScope.ts
    // 中「范围组合」一段的裁定说明。
    const scope = resolveEffectiveRoomScope(template.roomScope, credential.roomScope);
    if (scope !== null && !isRoomNoInScope(scope, roomNo)) {
      return deny('room_out_of_scope', `房间 ${roomNo} 不在授权范围内`);
    }
  }

  const timeCheck = checkTimeWindow(template.timeWindow, at, utcOffsetMinutes);
  if (!timeCheck.inWindow) {
    return deny('outside_time_window', '不在允许的时间范围内');
  }

  return { allowed: true, needsApproval: template.needApproval.includes(op) };
}
