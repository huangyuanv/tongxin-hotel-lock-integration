/**
 * 套房：公共大门 + 子房（总单第 14 项）。
 *
 * 一条规则决定这整个模块：**子房 A 的卡能开公共门和 A，不能开 B/C。**
 * 这句话在实现上就是 `authorizedDoorRooms()` —— 它返回「这张卡应该能开哪几扇门」，
 * 是纯函数，不碰库、不碰卡、不碰门锁，所以可以逐条单测。
 *
 * 三条刻意写死的口径：
 *  1) 公共大门本身必须是一条 `dbo.room`（有自己的门锁 MAC）。只在套房里存一个门名字符串，
 *     写卡时就没有可写的目标 —— 那叫模型上支持、实际上写不了。
 *  2) 子房**不继承**其他子房的权限。B 在住不影响 A 的卡，退掉 A 也不撤 B 的有效权限，
 *     因为授权是按「住哪间」算的，不是按「套房里有谁」算的。
 *  3) 面向**整套入住**（住公共门那间）时，授权是公共门 + 全部子房；面向子房入住时，
 *     只有公共门 + 本人子房。两张不同角色的卡不会得到同一组门。
 *
 * 与卡的关系（本批最容易被吹过头的部分）：
 * 上面算出来的是**软件侧的授权门集合**。真实写「一卡多门」需要一次写入多条门锁记录
 * （`CE_GenerateSectorData_V2` 多扇区），该函数语义未实测（见第十三批能力表），
 * 因此 `SUITE_CARD_SUPPORT.multiDoorSuiteCard = false`，套房卡与套房续卡**明确禁用**，
 * 套房内的单房入住/续住/退房业务登记照常。
 */

/** 套房里用到的最小房间信息：只有 id 与房号，不带住客/卡号 */
export type SuiteRoomRef = { roomId: number; roomNo: string };

export type SuiteView = {
  suiteId: number;
  suiteCode: string;
  suiteName: string;
  publicRoom: SuiteRoomRef | null;
  members: SuiteRoomRef[];
  status: 'active' | 'disabled';
};

export type SuiteReason =
  | 'invalid_fields'
  | 'invalid_suite_code'
  | 'invalid_suite_name'
  | 'confirmation_required'
  | 'session_not_ready'
  | 'identity_mismatch'
  | 'op_not_permitted'
  | 'approval_required'
  | 'credential_disabled'
  | 'template_inactive'
  | 'credential_expired'
  | 'template_expired'
  | 'outside_time_window'
  | 'room_not_found'
  | 'suite_not_found'
  | 'suite_code_taken'
  | 'room_already_in_suite'
  | 'public_room_cannot_be_member'
  | 'suite_needs_member'
  | 'room_in_use'
  | 'suite_write_uncertain'
  /** 套房卡/套房续卡：厂商多门写卡能力未证实，明确禁用（不是「暂不支持」） */
  | 'suite_multi_door_card_not_supported';

export class SuiteError extends Error {
  readonly reason: SuiteReason;
  readonly status: number;
  /** 出问题的字段名（只有参数类错误有，其余为 null）。
   *  只说 `invalid_fields` 而不说是哪一项，界面就只能显示「参数不对」，
   *  现场也没法自查 —— 这是第十三批已经吃过一次的亏，这里保持一致。 */
  readonly field: string | null;
  constructor(reason: SuiteReason, status = 403, field: string | null = null) {
    super('Suite request rejected');
    this.name = 'SuiteError';
    this.reason = reason;
    this.status = status;
    this.field = field;
  }
}

/**
 * 套房卡的支撑状态。写成常量而不是散在注释里，是因为界面和报告都要引用同一句话。
 * `multiDoorSuiteCard: false` 不是「还没做」，是「厂商能力未证实，做了就是编」。
 */
export const SUITE_CARD_SUPPORT = {
  /** 套房内某一间房的**单门**业务（入住登记/续住登记/退房登记）照常 */
  singleRoomBusiness: true,
  /** 一张卡写多扇门（公共门 + 子房）：未证实 */
  multiDoorSuiteCard: false,
  reason: 'suite_multi_door_card_not_supported' as SuiteReason,
  detail:
    '当前接入厂商的一卡多门发行协议、授权语义及实体读回证据尚未核实。' +
    '本页仅计算业务房间与公共门的授权集合，不发行或续写套房卡；套房内的单房入住、续住、退房业务登记不受影响。',
} as const;

/* ---------------------------------------------------------------------------
 * 组建套房的输入校验
 * ------------------------------------------------------------------------- */

const 套号形状 = /^[A-Za-z0-9_-]{1,32}$/;
const 名称上限 = 64;
const 子房上限 = 50;

export type NormalizedSuiteInput = {
  suiteCode: string;
  suiteName: string;
  publicRoomId: number;
  memberRoomIds: number[];
};

/**
 * 校验组建套房的参数。
 *
 * 注意 `memberRoomIds` 里**不允许**出现 `publicRoomId`：公共门与子房是两种角色，
 * 同一间房既当门又当房间，授权集合就会重复计算，将来写卡也会写出两条一样的记录。
 * 这里直接拒绝，而不是「去重后继续」—— 去重会让调用方以为他的输入被接受了。
 */
export function parseSuiteComposition(input: Record<string, unknown>): NormalizedSuiteInput {
  const 允许键 = new Set(['suiteCode', 'suiteName', 'publicRoomId', 'memberRoomIds', 'confirmed']);
  for (const k of Object.keys(input)) {
    if (!允许键.has(k)) throw new SuiteError('invalid_fields', 403, k);
  }
  if (input['confirmed'] !== true) throw new SuiteError('confirmation_required', 403, 'confirmed');

  const 套号 = typeof input['suiteCode'] === 'string' ? input['suiteCode'].trim() : '';
  if (!套号形状.test(套号)) throw new SuiteError('invalid_suite_code', 403, 'suiteCode');

  const 名称 = typeof input['suiteName'] === 'string' ? input['suiteName'].trim() : '';
  if (名称 === '' || 名称.length > 名称上限) throw new SuiteError('invalid_suite_name', 403, 'suiteName');

  const 公共门 = input['publicRoomId'];
  if (typeof 公共门 !== 'number' || !Number.isSafeInteger(公共门) || 公共门 <= 0)
    throw new SuiteError('invalid_fields', 403, 'publicRoomId');

  const 原文 = input['memberRoomIds'];
  if (!Array.isArray(原文) || 原文.length === 0) throw new SuiteError('suite_needs_member', 403, 'memberRoomIds');
  if (原文.length > 子房上限) throw new SuiteError('invalid_fields', 403, 'memberRoomIds');
  const 子房: number[] = [];
  for (let i = 0; i < 原文.length; i += 1) {
    const v = 原文[i];
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0)
      throw new SuiteError('invalid_fields', 403, `memberRoomIds[${i}]`);
    if (v === 公共门) throw new SuiteError('public_room_cannot_be_member', 403, `memberRoomIds[${i}]`);
    if (子房.includes(v)) throw new SuiteError('invalid_fields', 403, `memberRoomIds[${i}]`);
    子房.push(v);
  }
  return { suiteCode: 套号, suiteName: 名称, publicRoomId: 公共门, memberRoomIds: 子房 };
}

/* ---------------------------------------------------------------------------
 * 授权门集合：本模块的核心
 * ------------------------------------------------------------------------- */

export type DoorRole = 'public' | 'member' | 'standalone';
export type DoorReason = 'own_room' | 'suite_public_door' | 'own_sub_room';

export type DoorAuthorization = {
  roomId: number;
  roomNo: string;
  role: DoorRole;
  suiteId: number | null;
  suiteCode: string | null;
  /** 这张卡应当能开的门（按 roomId 升序） */
  doors: Array<{ roomId: number; roomNo: string; reason: DoorReason }>;
  /** 同套房内被**明确排除**的子房 —— 界面用它回答「为什么开不了 B/C」 */
  excluded: Array<{ roomId: number; roomNo: string }>;
  /** 卡的发放支撑情况：软件授权集合算得出来，但一卡多门写不出去 */
  cardIssuance: {
    supported: boolean;
    reason: string | null;
    detail: string | null;
  };
};

function 排序(rooms: SuiteRoomRef[]): SuiteRoomRef[] {
  return rooms.slice().sort((a, b) => a.roomId - b.roomId);
}

/**
 * 算出「住在 roomId 这间房的客人，卡应当能开哪几扇门」。
 *
 * 纯函数：给定房间与全部套房关系，不查库。这样单测可以直接摆出「三层楼 + 两个套房」的
 * 结构去验证排除项，不用为了一个授权集合去建库。
 *
 * 找不到该房间时返回 null（调用方负责报 room_not_found），不返回「空授权」——
 * 「这间房不存在」和「这间房谁都进不去」是两回事，混起来会掩盖数据问题。
 */
export function authorizedDoorRooms(
  roomId: number,
  rooms: readonly SuiteRoomRef[],
  suites: readonly SuiteView[],
): DoorAuthorization | null {
  const 本房 = rooms.find((r) => r.roomId === roomId);
  if (本房 === undefined) return null;

  const 作公共门 = suites.find((s) => s.publicRoom && s.publicRoom.roomId === roomId && s.status === 'active');
  if (作公共门 !== undefined) {
    const 子 = 排序(作公共门.members);
    const doors: Array<{ roomId: number; roomNo: string; reason: DoorReason }> = [
      { roomId, roomNo: 本房.roomNo, reason: 'suite_public_door' },
      ...子.map((m) => ({ roomId: m.roomId, roomNo: m.roomNo, reason: 'own_sub_room' as DoorReason })),
    ];
    return {
      roomId,
      roomNo: 本房.roomNo,
      role: 'public',
      suiteId: 作公共门.suiteId,
      suiteCode: 作公共门.suiteCode,
      doors: doors.sort((a, b) => a.roomId - b.roomId),
      excluded: [],
      cardIssuance: { supported: false, reason: SUITE_CARD_SUPPORT.reason, detail: SUITE_CARD_SUPPORT.detail },
    };
  }

  const 作子房 = suites.find((s) => s.status === 'active' && s.members.some((m) => m.roomId === roomId));
  if (作子房 !== undefined) {
    const 其他 = 排序(作子房.members.filter((m) => m.roomId !== roomId));
    const 公共 = 作子房.publicRoom;
    return {
      roomId,
      roomNo: 本房.roomNo,
      role: 'member',
      suiteId: 作子房.suiteId,
      suiteCode: 作子房.suiteCode,
      doors: [
        ...(公共 === null ? [] : [{ roomId: 公共.roomId, roomNo: 公共.roomNo, reason: 'suite_public_door' as const }]),
        { roomId, roomNo: 本房.roomNo, reason: 'own_sub_room' as const },
      ].sort((a, b) => a.roomId - b.roomId),
      /* B/C 明确列出来，是为了让界面能说「这间不能开，因为你不是这间的住客」，
         而不是让人对着一个没解释的短名单猜。 */
      excluded: 其他.map((m) => ({ roomId: m.roomId, roomNo: m.roomNo })),
      cardIssuance: { supported: false, reason: SUITE_CARD_SUPPORT.reason, detail: SUITE_CARD_SUPPORT.detail },
    };
  }

  return {
    roomId,
    roomNo: 本房.roomNo,
    role: 'standalone',
    suiteId: null,
    suiteCode: null,
    doors: [{ roomId, roomNo: 本房.roomNo, reason: 'own_room' }],
    excluded: [],
    /* 普通单房不是套房，不受多门限制；但真实写卡仍取决于卡链是否接入，
       这里只说「授权集合本身没有套房这一层障碍」，不等于写卡已可用。 */
    cardIssuance: { supported: true, reason: null, detail: null },
  };
}
