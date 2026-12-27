/** 回收管理卡的**请求层**校验（HTTP 边界）。
 *
 * 为什么单独一层，而不是让服务层顺手判：
 *  服务层的 `expectedUid: string` 只是**编译期**类型。HTTP 进来的是 `unknown`，
 *  调用方漏传、传 `null`、传空串、传 `1234****5678` 这种掩码值，在服务层眼里都是「一个字符串」——
 *  它无法区分「没传」与「传了空串」，更无法知道这串东西是从页面上抄来的展示值还是读卡器读到的身份。
 *  这一层就是唯一的**运行时**保障：任一条不满足直接 403 `invalid_fields`，
 *  **不进服务层、不读卡、不落台账、不碰硬件**。
 *
 * 校验项（顺序即报错顺序，`field` 指回具体字段，页面据此高亮）：
 *  ① 只接受四个字段，多一个都拒绝 —— 有效期 / 服务器地址 / MAC 一律不收，避免「多传一个字段绕过模型」；
 *  ② `cardKind` 必须是三种管理卡之一；
 *  ③ `buildNo` / `floorNo` 必须是安全整数，且**与卡型组合自洽**（与执行端 worker 的 validate_recycle 同口径）；
 *  ④ `expectedUid` 非空、1–32 位、仅 `[0-9A-Za-z]`。
 *
 * 关于 ④ 的字符集：这里**刻意不接受**空白、连字符与 `*`。三者在现实里都出现过：
 *  - 带空格/连字符的抄写习惯；
 *  - `1234****5678` 这类页面展示用的掩码值。
 * 把掩码值当卡号传下去，等于让服务端拿一个永远不可能相等的「卡身份」去比对，
 * 最后报出来的是 `card_uid_mismatch`（「卡被换过」），而真正的原因是「你传了个假卡号」——
 * 结论会把操作员引向完全错误的方向。所以宁可在这里就说「参数不合法」。
 */

import { ManageCardError } from '../domain/manageCard.ts';

/** 卡号长度上限。列宽是 64，这里取 32 留余量：现有厂商 UID 为 10 位纯数字。 */
export const RECYCLE_UID_MAX_LENGTH = 32;

const 卡型集合 = new Set(['master', 'building', 'floor']);
/** `confirm` 由路由层单独判（必须显式为 `true`），这里只允许它存在，不在这里决定它的语义。 */
const 允许字段 = ['cardKind', 'buildNo', 'floorNo', 'expectedUid', 'confirm'];
/** 只认字母数字：排除空白、连字符、掩码星号、全角字符与任何不可见字符。 */
const 卡号字符 = /^[0-9A-Za-z]+$/;

export type RecycleRequest = {
  cardKind: 'master' | 'building' | 'floor';
  buildNo: number;
  floorNo: number;
  /** 已统一大写；与 writer / worker / 台账三处同一口径。
   *  **只读核对**允许为 null（`expectedUid: 'optional'`）：操作员第一次读卡时本来就不该
   *  手抄卡号，读到的身份由页面带回来。**执行回收**必须提供（`required`），这是防换卡的主闸。 */
  expectedUid: string | null;
};

function 拒(field: string): never {
  throw new ManageCardError('invalid_fields', field, 403);
}

export function 解析回收请求(
  body: Record<string, unknown>,
  /** `required`（默认）：执行回收，必须声明要收哪张卡；
   *  `optional`：只读核对，允许先读卡再拿读到的身份回来。 */
  取卡号: 'required' | 'optional' = 'required',
): RecycleRequest {
  for (const k of Object.keys(body)) if (!允许字段.includes(k)) 拒(k);

  const kind = body['cardKind'];
  if (typeof kind !== 'string' || !卡型集合.has(kind)) 拒('cardKind');

  const buildNo = body['buildNo'];
  const floorNo = body['floorNo'];
  if (typeof buildNo !== 'number' || !Number.isSafeInteger(buildNo)) 拒('buildNo');
  if (typeof floorNo !== 'number' || !Number.isSafeInteger(floorNo)) 拒('floorNo');

  /* 组合自洽：总卡 0/0；楼栋卡 楼栋 1–254 + 楼层 0；楼层卡 楼栋 1–254 + 楼层 1–255。
     这里与执行端 `validate_recycle` 是同一套取值域 —— 边界层先说清楚，比让 worker
     抛 `configuration` 再被压成 503 `card_write_failed`（「操作未完成，请核查记录」）要好得多：
     后者会让操作员去翻卡片记录，而真正的问题只是编号填错。执行端仍是最终裁判。 */
  if (kind === 'master') {
    if (buildNo !== 0) 拒('buildNo');
    if (floorNo !== 0) 拒('floorNo');
  } else if (kind === 'building') {
    if (buildNo < 1 || buildNo > 254) 拒('buildNo');
    if (floorNo !== 0) 拒('floorNo');
  } else {
    if (buildNo < 1 || buildNo > 254) 拒('buildNo');
    if (floorNo < 1 || floorNo > 255) 拒('floorNo');
  }

  const uid = body['expectedUid'];
  if (uid === undefined || uid === null) {
    /* 只有只读核对可以不声明卡号：它不改卡，读到什么就报什么，读到的身份由页面带回来。
       执行回收缺这个字段等于「我不知道要收哪张卡」，必须拒。 */
    if (取卡号 === 'required') 拒('expectedUid');
    return {cardKind: kind as RecycleRequest['cardKind'], buildNo, floorNo, expectedUid: null};
  }
  if (typeof uid !== 'string') 拒('expectedUid');
  /* 不做 trim 兜底：前后带空白就是「不是干净卡号」，静默 trim 会把「抄错了」变成「看起来对」。
     长度按原串判，字符集也不允许空白，所以 `' ab '` 会在这里被拒。 */
  if (uid.length === 0 || uid.length > RECYCLE_UID_MAX_LENGTH) 拒('expectedUid');
  if (!卡号字符.test(uid)) 拒('expectedUid');

  return {
    cardKind: kind as RecycleRequest['cardKind'],
    buildNo,
    floorNo,
    expectedUid: uid.toUpperCase(),
  };
}
