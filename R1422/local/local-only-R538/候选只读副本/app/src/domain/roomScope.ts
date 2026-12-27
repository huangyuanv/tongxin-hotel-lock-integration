/**
 * 房间范围表达式：解析 → 展开 → 与库内实际房号求交（C2）。
 *
 * 依据：2026-10-25 基线 §2.3「模板可配置房间范围」、§8.1.1
 *   「执行例如"设置 601–630，排除 624"的批量变更」、
 *   「语音有歧义时必须要求澄清，不能猜测并直接执行」。
 *
 * 边界（有意收窄，避免猜测）：
 *   1) 本解析器只接受**房号表达式**，不接受整句自然语言。
 *      "给 6 楼那几间房发卡"这类句子的抽取属于 C4，不在这里做。
 *   2) 只支持数字房号与数字区间。字母房号（A601）、跨楼栋前缀一律抛
 *      RoomScopeError（needsClarification=true），交人工指定，不猜。
 *   3) 解析失败一律抛错，绝不返回"尽力而为"的近似结果。
 *
 * 两个必须区分的概念（容易混淆，故各自独立）：
 *   - 展开（expand）：纯算术，30 个编号减去排除项 = 29 个编号，不查库。
 *   - 求交（preview）：把展开结果与库内实际房号比对，报出 missing。
 *   只做展开不查库，会把不存在的房间算进"要改的范围"；只查库不展开，
 *   则无法表达"601–630"这种尚未落到对象的意图。两者都要。
 */

/** 单次展开的房间数上限：防护性阈值，防止误输入（如 1000-9999）把库拖垮 */
const MAX_EXPANDED_ROOMS = 5000;

/** 各种破折号 / 波浪号 / 全角减号，统一归一为半角 '-' */
const DASH_PATTERN = /[\u2010-\u2015\u2212\uFF0D\u007E\uFF5E\u301C]/g;

/** 排除段引入词 */
const EXCLUDE_KEYWORD = /(排除|不含|去掉|除去|剔除)/;

/** "除 624 外" 结构 */
const CHU_WAI_PATTERN = /除\s*([0-9,\- ]+?)\s*外/;

export class RoomScopeError extends Error {
  /** 恒为 true：调用方据此把结果转成「需澄清」，而不是当成技术故障 */
  readonly needsClarification = true;
  readonly raw: string;

  constructor(message: string, raw: string) {
    super(`${message}（原表达式：${raw.trim() === '' ? '空' : raw}）`);
    this.name = 'RoomScopeError';
    this.raw = raw;
  }
}

export type RoomRange = {
  /** 区间起点数值（单间时等于 endValue） */
  startValue: number;
  /** 区间终点数值 */
  endValue: number;
  /** 房号宽度，决定补零：'0601' → 4；'601' → 3 */
  width: number;
  /** 原始片段，审计与复核时展示给员工看 */
  raw: string;
};

export type RoomScopeSpec = {
  /** 员工输入的原文，必须原样保留（复核与争议追溯用） */
  raw: string;
  includes: RoomRange[];
  excludes: RoomRange[];
};

export type RoomScopeExpansion = {
  /** 展开后的房号，按数值升序、已去重、已剔除排除项 */
  roomNos: string[];
  /** 被排除项实际剔除掉的房号（审计用：员工能看到自己排掉了什么） */
  excludedNos: string[];
};

export type RoomScopePreview = {
  /** 表达式展开出的房号（算术结果） */
  requested: string[];
  /** 库内确实存在的房号 */
  matched: string[];
  /** 表达式里有、但库内不存在的房号 —— 必须报出，不得静默丢弃 */
  missing: string[];
  /** 被排除掉的房号 */
  excluded: string[];
};

function toHalfWidthDigits(input: string): string {
  return input.replace(/[\uFF10-\uFF19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

/**
 * 文本归一化：全角数字、全角标点、各类破折号、中文「至/到」统一处理。
 * 目标是把"看起来不同、意思相同"的写法收敛成一种，而不是猜测含义。
 */
function normalize(input: string): string {
  return toHalfWidthDigits(input)
    .replace(/[\uFF0C\u3001]/g, ',') // ，、 → ,
    .replace(/[\uFF1A\uFF1B;]/g, ' ') // ：；; → 空格（分句符，不是列表符）
    .replace(DASH_PATTERN, '-')
    .replace(/至|到/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

function parseRangeToken(token: string, raw: string, kind: 'include' | 'exclude'): RoomRange {
  const label = kind === 'include' ? '房号片段' : '排除片段';
  const matched = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(token);
  if (matched === null) {
    throw new RoomScopeError(
      `无法识别的${label}「${token}」。本系统只支持数字房号（601）与数字区间（601-630）；字母房号或带楼栋前缀的写法请人工指定`,
      raw,
    );
  }

  const startText = matched[1] ?? '';
  const endText = matched[2] ?? startText;
  const startValue = Number(startText);
  const endValue = Number(endText);

  if (startValue > endValue) {
    throw new RoomScopeError(`区间「${token}」起点大于终点，疑似写反，请确认`, raw);
  }
  if (startText.length !== endText.length) {
    throw new RoomScopeError(`区间「${token}」两端位数不一致，无法判断房号格式，请确认`, raw);
  }

  return { startValue, endValue, width: startText.length, raw: token };
}

function parseSegment(text: string, raw: string, kind: 'include' | 'exclude'): RoomRange[] {
  const ranges: RoomRange[] = [];
  for (const piece of text.split(',')) {
    const token = piece.trim();
    if (token === '') continue;
    ranges.push(parseRangeToken(token, raw, kind));
  }
  return ranges;
}

/**
 * 解析房号表达式。
 *
 * 支持形如：
 *   "601-630 排除 624"
 *   "601–630，排除 624"（全角逗号 + 长破折号）
 *   "601至630 不含624"
 *   "601-630 除 624 外"
 *   "601-605,610,615-618"
 *
 * 解析不出即抛 RoomScopeError，不做任何猜测性补救。
 */
export function parseRoomScope(input: string): RoomScopeSpec {
  const raw = input;
  if (input.trim() === '') {
    throw new RoomScopeError('房间范围为空', raw);
  }

  let text = normalize(input);

  // 先处理「除 X 外」，把它并入排除段，并从文本中移除，避免与后续关键词混淆
  const excludeTexts: string[] = [];
  const chuWai = CHU_WAI_PATTERN.exec(text);
  if (chuWai !== null) {
    excludeTexts.push(chuWai[1] ?? '');
    text = text.replace(chuWai[0], ' ');
  }

  // 按排除关键词切分：切分后 parts[0] 是包含段，其后每两个元素是（关键词, 排除段）
  const parts = text.split(EXCLUDE_KEYWORD);
  const includeText = parts[0] ?? '';
  for (let i = 2; i < parts.length; i += 2) {
    excludeTexts.push(parts[i] ?? '');
  }

  // 出现了「除」却没有任何可识别的排除结构：宁可要求澄清，也不当成包含段
  const strayChu = /除/.test(includeText);
  if (strayChu) {
    throw new RoomScopeError('表达式中有「除」但无法判断要排除哪些房号，请说明排除范围', raw);
  }

  const includes = parseSegment(includeText, raw, 'include');
  if (includes.length === 0) {
    throw new RoomScopeError('未给出房间范围，只识别到排除项', raw);
  }

  const excludes: RoomRange[] = [];
  for (const segment of excludeTexts) {
    excludes.push(...parseSegment(segment, raw, 'exclude'));
  }

  return { raw, includes, excludes };
}

/** 纯算术展开：不查库，只把表达式变成房号清单 */
export function expandRoomScope(spec: RoomScopeSpec): RoomScopeExpansion {
  // 注意：includes 为空在这里是**合法输入**。交集运算可能产生空范围（凭证与模板
  // 无交集），其含义是「当前不负责任何房间」，应返回空清单而不是报错。
  // 用户表达式缺包含段（如"排除 624"）的拦截在 parseRoomScope 里完成，两者不共用同一检查。
  let counter = 0;
  const included = new Map<number, string>();
  for (const range of spec.includes) {
    for (let value = range.startValue; value <= range.endValue; value += 1) {
      counter += 1;
      if (counter > MAX_EXPANDED_ROOMS) {
        throw new RoomScopeError(
          `单次展开房间数超过上限 ${MAX_EXPANDED_ROOMS}，疑似输入有误`,
          spec.raw,
        );
      }
      included.set(value, pad(value, range.width));
    }
  }

  const excludedValues = new Set<number>();
  for (const range of spec.excludes) {
    for (let value = range.startValue; value <= range.endValue; value += 1) {
      excludedValues.add(value);
    }
  }

  const roomNos: string[] = [];
  const excludedNos: string[] = [];
  for (const [value, label] of [...included.entries()].sort((a, b) => a[0] - b[0])) {
    if (excludedValues.has(value)) {
      excludedNos.push(label);
    } else {
      roomNos.push(label);
    }
  }

  return { roomNos, excludedNos };
}

/** 把展开结果与库内实际房号求交，明确报出差集 */
export function previewRoomScope(spec: RoomScopeSpec, existingRoomNos: readonly string[]): RoomScopePreview {
  const expansion = expandRoomScope(spec);
  const existing = new Set(existingRoomNos.map((n) => n.trim()));
  const matched: string[] = [];
  const missing: string[] = [];
  for (const roomNo of expansion.roomNos) {
    if (existing.has(roomNo)) matched.push(roomNo);
    else missing.push(roomNo);
  }
  return {
    requested: expansion.roomNos,
    matched,
    missing,
    excluded: expansion.excludedNos,
  };
}

/** 判定某房号是否落在表达式范围内（判定权限用，不做库查询） */
export function isRoomNoInScope(spec: RoomScopeSpec, roomNo: string): boolean {
  const trimmed = roomNo.trim();
  if (!/^\d+$/.test(trimmed)) return false;
  const value = Number(trimmed);
  const width = trimmed.length;
  const inInclude = spec.includes.some(
    (r) => r.startValue <= value && value <= r.endValue && r.width === width,
  );
  if (!inInclude) return false;
  const excluded = spec.excludes.some(
    (r) => r.startValue <= value && value <= r.endValue,
  );
  return !excluded;
}

/** 序列化为可入库的 JSON（原文与结构一并保存，便于复核） */
export function serializeRoomScope(spec: RoomScopeSpec): string {
  return JSON.stringify({
    raw: spec.raw,
    includes: spec.includes.map((r) => ({
      startValue: r.startValue,
      endValue: r.endValue,
      width: r.width,
      raw: r.raw,
    })),
    excludes: spec.excludes.map((r) => ({
      startValue: r.startValue,
      endValue: r.endValue,
      width: r.width,
      raw: r.raw,
    })),
  });
}

function readRange(raw: unknown, specRaw: string): RoomRange {
  if (typeof raw !== 'object' || raw === null) {
    throw new RoomScopeError('库内范围结构损坏（片段不是对象）', specRaw);
  }
  const rec = raw as Record<string, unknown>;
  const startValue = Number(rec['startValue']);
  const endValue = Number(rec['endValue']);
  const width = Number(rec['width']);
  const token = typeof rec['raw'] === 'string' ? rec['raw'] : `${startValue}-${endValue}`;
  if (!Number.isInteger(startValue) || !Number.isInteger(endValue) || !Number.isInteger(width)) {
    throw new RoomScopeError('库内范围结构损坏（数值缺失）', specRaw);
  }
  if (width < 1 || width > 12) {
    throw new RoomScopeError('库内范围结构损坏（房号宽度非法）', specRaw);
  }
  if (startValue > endValue) {
    throw new RoomScopeError('库内范围结构损坏（起点大于终点）', specRaw);
  }
  return { startValue, endValue, width, raw: token };
}

/**
 * 反序列化。**不信任库内 JSON**：结构被手工改坏时同样抛 RoomScopeError，
 * 不允许"带病"范围进入权限判定。
 */
export function deserializeRoomScope(json: string): RoomScopeSpec {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new RoomScopeError('库内范围不是合法 JSON', json);
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new RoomScopeError('库内范围结构损坏', json);
  }
  const rec = parsed as Record<string, unknown>;
  const raw = typeof rec['raw'] === 'string' ? rec['raw'] : '';
  const includesRaw = rec['includes'];
  const excludesRaw = rec['excludes'];
  if (!Array.isArray(includesRaw) || includesRaw.length === 0) {
    throw new RoomScopeError('库内范围缺少包含段', raw === '' ? json : raw);
  }
  const includes = includesRaw.map((r) => readRange(r, raw));
  const excludes = Array.isArray(excludesRaw) ? excludesRaw.map((r) => readRange(r, raw)) : [];
  return { raw, includes, excludes };
}

/* ---------------------------------------------------------------------------
 * 范围组合：凭证范围不得宽于岗位模板范围（2026-10-28 裁定）
 *
 * 背景：基线 §2.3 只规定「模板可配置房间范围」，未定义员工凭证自带范围时如何组合。
 * 原实现用 `credential.roomScope ?? template.roomScope`（**替代**语义），存在后门：
 * 给凭证填一个比模板更宽的范围，就绕过了模板设定的岗位边界，模板失去约束意义。
 *
 * 裁定：取**交集**，凭证范围只能收窄、不能放宽。
 * 依据：§14.7「按岗位授权、最小化展示」、§8.1.1「防止普通员工越权批量改配置」。
 * 现实需求（"这个服务员只管 6 楼"）全是收窄，交集语义足够；
 * 不存在需要"凭证比模板更宽"的正当场景 —— 若确有，应改模板而不是改凭证。
 *
 * 待确认：基线在此处确为空白，若酒店有反例须重新裁定。
 * ------------------------------------------------------------------------- */

/**
 * 合并重叠或相邻的同宽度区间。
 * 不同宽度的区间视为不同房号格式（'601' 与 '0601' 不是同一间房），不合并。
 */
function mergeRanges(ranges: readonly RoomRange[]): RoomRange[] {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((x, y) => x.width - y.width || x.startValue - y.startValue);
  const merged: RoomRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && last.width === range.width && range.startValue <= last.endValue + 1) {
      last.endValue = Math.max(last.endValue, range.endValue);
      last.raw = `${last.startValue}-${last.endValue}`;
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

/**
 * 两个范围的交集。
 *
 * includes 取区间两两相交；excludes 取并集 —— 任一侧排除即排除，
 * 不能被另一侧的包含段"救回来"。这条不对称是有意的：
 * 排除项代表明确的禁止，禁止优先于允许。
 */
export function intersectRoomScopes(a: RoomScopeSpec, b: RoomScopeSpec): RoomScopeSpec {
  const includes: RoomRange[] = [];
  for (const ra of a.includes) {
    for (const rb of b.includes) {
      if (ra.width !== rb.width) continue; // 位数不同即不同房号格式，不可能相交
      const startValue = Math.max(ra.startValue, rb.startValue);
      const endValue = Math.min(ra.endValue, rb.endValue);
      if (startValue > endValue) continue;
      includes.push({
        startValue,
        endValue,
        width: ra.width,
        raw: `${startValue}-${endValue}`,
      });
    }
  }

  return {
    raw: `(${a.raw}) ∩ (${b.raw})`,
    includes: mergeRanges(includes),
    excludes: mergeRanges([...a.excludes, ...b.excludes]),
  };
}

/**
 * 计算生效范围。
 *
 * - 模板不限范围（null）→ 凭证范围（凭证在此只能收窄，安全）
 * - 凭证不限范围（null）→ 模板范围
 * - 两者都有 → 交集
 * - 两者都 null → 不限
 *
 * 注意：交集为空的合法含义是「此人当前不负责任何房间」，
 * 此时任何房号判定都会落到 room_out_of_scope，不需要额外的错误类型。
 */
export function resolveEffectiveRoomScope(
  templateScope: RoomScopeSpec | null,
  credentialScope: RoomScopeSpec | null,
): RoomScopeSpec | null {
  if (templateScope === null) return credentialScope;
  if (credentialScope === null) return templateScope;
  return intersectRoomScopes(templateScope, credentialScope);
}

/** 诊断用：两侧都有范围但无交集时返回 true，供运维提示"凭证范围配错了" */
export function isScopeWidening(templateScope: RoomScopeSpec | null, credentialScope: RoomScopeSpec | null): boolean {
  if (templateScope === null || credentialScope === null) return false;
  // 凭证若无交集之外的房间，说明它在试图放宽
  const effective = intersectRoomScopes(templateScope, credentialScope);
  if (effective.includes.length === 0) return true;
  // 凭证有、但交集里没有的房号，即被交集挡掉的放宽部分
  for (const range of credentialScope.includes) {
    const covered = effective.includes.some(
      (r) =>
        r.width === range.width &&
        r.startValue <= range.startValue &&
        range.endValue <= r.endValue,
    );
    if (!covered) return true;
  }
  return false;
}
