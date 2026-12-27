/**
 * 岗位模板与凭证查询仓储（C2）。
 *
 * 依据：基线 §2.3、§6.6、§10.4.1。
 *
 * 三条实现约束：
 *   1) 所有查询都带 hotel_id 条件，跨酒店取不到数据（不是靠上层过滤）。
 *   2) 库内 JSON 一律视为不可信：操作码越界、范围结构损坏都抛错，
 *      不允许"带病"数据进入权限判定。
 *   3) need_approval 越出 allowed_ops 时抛错。这类数据只可能来自手工改库，
 *      静默容忍等于让一个自相矛盾的模板继续生效。
 */

import type { QueryExecutor } from '../db/executor.ts';
import type { CardType, Credential, OpCode, RoleTemplate, TimeWindow } from '../domain/permission.ts';
import { CARD_TYPES, OP_CODES, normalizeTemplateInput } from '../domain/permission.ts';
import type { RoomScopeSpec } from '../domain/roomScope.ts';
import { deserializeRoomScope, serializeRoomScope } from '../domain/roomScope.ts';

const TEMPLATE_COLUMNS = `
    t.role_template_id AS role_template_id,
    t.hotel_id         AS hotel_id,
    t.template_code    AS template_code,
    t.template_name    AS template_name,
    t.card_type        AS card_type,
    t.room_scope_text  AS room_scope_text,
    t.room_scope_json  AS room_scope_json,
    t.time_start       AS time_start,
    t.time_end         AS time_end,
    t.weekday_mask     AS weekday_mask,
    t.valid_from       AS valid_from,
    t.valid_to         AS valid_to,
    t.allowed_ops      AS allowed_ops,
    t.need_approval    AS need_approval,
    t.is_builtin       AS is_builtin,
    t.status           AS status
`;

const LIST_TEMPLATES_SQL = `
SELECT ${TEMPLATE_COLUMNS}
FROM dbo.role_template AS t
WHERE t.hotel_id = @hotelId
ORDER BY t.card_type ASC, t.template_code ASC;
`;

const GET_TEMPLATE_SQL = `
SELECT ${TEMPLATE_COLUMNS}
FROM dbo.role_template AS t
WHERE t.hotel_id = @hotelId AND t.role_template_id = @roleTemplateId;
`;

/**
 * 凭证与其模板一次取出。
 * 联合条件带 hotel_id，模板不属于同一酒店时取不到行 —— 与应用层隔离互为双保险。
 *
 * 注意：凭证与模板各有一个 hotel_id，**必须分别起别名**。
 * 两个都叫 hotel_id 会让 SQL Server 直接报「列名重复」，整条查询失效。
 * 同理，凭证侧不再重复取 role_template_id —— JOIN 条件已保证与模板那列相等，
 * 重复取会制造第二个同名别名。凭证的 roleTemplateId 直接取自模板列。
 */
const GET_CREDENTIAL_WITH_TEMPLATE_SQL = `
SELECT
    c.credential_id    AS credential_id,
    c.hotel_id         AS cred_hotel_id,
    c.staff_no         AS staff_no,
    c.staff_name       AS staff_name,
    c.room_scope_text  AS cred_scope_text,
    c.room_scope_json  AS cred_scope_json,
    c.valid_from       AS cred_valid_from,
    c.valid_to         AS cred_valid_to,
    c.status           AS cred_status,
${TEMPLATE_COLUMNS}
FROM dbo.credential AS c
INNER JOIN dbo.role_template AS t
    ON t.role_template_id = c.role_template_id
   AND t.hotel_id         = c.hotel_id
WHERE c.hotel_id = @hotelId AND c.credential_id = @credentialId;
`;

function toStringOrNull(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw);
  return s.trim() === '' ? null : s;
}

function toIsoOrNull(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) return raw.toISOString();
  const s = String(raw);
  return s.trim() === '' ? null : s;
}

function toDateOnlyOrNull(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) return raw.toISOString().slice(0, 10);
  const s = String(raw).trim();
  return s === '' ? null : s.slice(0, 10);
}

function assertCardType(raw: unknown, where: string): CardType {
  const s = String(raw ?? '');
  for (const t of CARD_TYPES) {
    if (t === s) return t;
  }
  throw new Error(`${where}: 未知卡类型 ${s}`);
}

/** TIME(0) 在不同驱动下可能是 string / Date / 数字，统一转成自 00:00 起的分钟数 */
function toMinutesOrNull(raw: unknown, where: string): number | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) return raw.getUTCHours() * 60 + raw.getUTCMinutes();
  const s = String(raw).trim();
  if (s === '') return null;
  const matched = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (matched === null) {
    throw new Error(`${where}: 无法解析时间值 ${s}（期望 HH:MM 或 HH:MM:SS）`);
  }
  const hours = Number(matched[1]);
  const minutes = Number(matched[2]);
  if (hours > 23 || minutes > 59) {
    throw new Error(`${where}: 时间值越界 ${s}`);
  }
  return hours * 60 + minutes;
}

function parseOpArray(raw: unknown, where: string): OpCode[] {
  const text = String(raw ?? '[]').trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text === '' ? '[]' : text);
  } catch {
    throw new Error(`${where}: 操作列表不是合法 JSON`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`${where}: 操作列表必须是数组`);
  }
  const out: OpCode[] = [];
  for (const item of parsed) {
    const code = String(item);
    const found = OP_CODES.find((op) => op === code);
    if (found === undefined) {
      throw new Error(`${where}: 未知操作码 ${code}`);
    }
    if (!out.includes(found)) out.push(found);
  }
  return out.sort((a, b) => OP_CODES.indexOf(a) - OP_CODES.indexOf(b));
}

function parseScope(row: Record<string, unknown>, jsonKey: string): RoomScopeSpec | null {
  const json = toStringOrNull(row[jsonKey]);
  if (json === null) return null;
  return deserializeRoomScope(json);
}

function buildTimeWindow(row: Record<string, unknown>, where: string): TimeWindow {
  const startMinutes = toMinutesOrNull(row['time_start'], `${where}.time_start`);
  const endMinutes = toMinutesOrNull(row['time_end'], `${where}.time_end`);
  if ((startMinutes === null) !== (endMinutes === null)) {
    // DDL 有 CK_rt_time_pair 守着，走到这里说明数据被绕过约束改过
    throw new Error(`${where}: 时段只有一端，无法判定（应同时为空或同时有值）`);
  }
  const maskRaw = row['weekday_mask'];
  const weekdayMask = maskRaw === null || maskRaw === undefined ? null : Number(maskRaw);
  if (weekdayMask !== null && (!Number.isInteger(weekdayMask) || weekdayMask < 0 || weekdayMask > 127)) {
    throw new Error(`${where}: 星期掩码非法 ${String(maskRaw)}`);
  }
  return { startMinutes, endMinutes, weekdayMask };
}

function mapTemplateRow(row: Record<string, unknown>, where: string): RoleTemplate {
  const normalized = normalizeTemplateInput({
    cardType: String(row['card_type'] ?? ''),
    allowedOps: parseOpArray(row['allowed_ops'], `${where}.allowed_ops`).map(String),
    needApproval: parseOpArray(row['need_approval'], `${where}.need_approval`).map(String),
  });

  const statusRaw = String(row['status'] ?? '');
  if (statusRaw !== 'active' && statusRaw !== 'inactive') {
    throw new Error(`${where}: 未知模板状态 ${statusRaw}`);
  }

  return {
    roleTemplateId: Number(row['role_template_id']),
    hotelId: Number(row['hotel_id']),
    templateCode: String(row['template_code'] ?? ''),
    templateName: String(row['template_name'] ?? ''),
    cardType: normalized.cardType,
    roomScopeText: toStringOrNull(row['room_scope_text']),
    roomScope: parseScope(row, 'room_scope_json'),
    timeWindow: buildTimeWindow(row, where),
    validFrom: toDateOnlyOrNull(row['valid_from']),
    validTo: toDateOnlyOrNull(row['valid_to']),
    allowedOps: normalized.allowedOps,
    needApproval: normalized.needApproval,
    isBuiltin: Number(row['is_builtin'] ?? 0) === 1,
    status: statusRaw,
  };
}

export type CredentialWithTemplate = {
  credential: Credential;
  template: RoleTemplate;
};

export class RoleTemplateRepository {
  private readonly db: QueryExecutor;

  constructor(db: QueryExecutor) {
    this.db = db;
  }

  async listTemplatesByHotel(hotelId: number): Promise<RoleTemplate[]> {
    if (!Number.isInteger(hotelId) || hotelId <= 0) {
      throw new Error(`hotelId 非法: ${String(hotelId)}`);
    }
    const rows = await this.db.query<Record<string, unknown>>(LIST_TEMPLATES_SQL, { hotelId });
    return rows.map((row, index) => mapTemplateRow(row, `role_template[${index}]`));
  }

  async getTemplate(hotelId: number, roleTemplateId: number): Promise<RoleTemplate | null> {
    if (!Number.isInteger(hotelId) || hotelId <= 0) {
      throw new Error(`hotelId 非法: ${String(hotelId)}`);
    }
    if (!Number.isInteger(roleTemplateId) || roleTemplateId <= 0) {
      throw new Error(`roleTemplateId 非法: ${String(roleTemplateId)}`);
    }
    const rows = await this.db.query<Record<string, unknown>>(GET_TEMPLATE_SQL, {
      hotelId,
      roleTemplateId,
    });
    const row = rows[0];
    return row === undefined ? null : mapTemplateRow(row, 'role_template');
  }

  /**
   * 取凭证 + 其模板，供权限判定使用。
   * 跨酒店查不到即返回 null，由上层当作「不存在」而非「无权限」处理（C3 用 404 语义）。
   */
  async getCredentialWithTemplate(
    hotelId: number,
    credentialId: number,
  ): Promise<CredentialWithTemplate | null> {
    if (!Number.isInteger(hotelId) || hotelId <= 0) {
      throw new Error(`hotelId 非法: ${String(hotelId)}`);
    }
    if (!Number.isInteger(credentialId) || credentialId <= 0) {
      throw new Error(`credentialId 非法: ${String(credentialId)}`);
    }
    const rows = await this.db.query<Record<string, unknown>>(GET_CREDENTIAL_WITH_TEMPLATE_SQL, {
      hotelId,
      credentialId,
    });
    const row = rows[0];
    if (row === undefined) return null;

    const template = mapTemplateRow(row, 'credential.template');
    const statusRaw = String(row['cred_status'] ?? '');
    if (statusRaw !== 'active' && statusRaw !== 'disabled') {
      throw new Error(`credential: 未知凭证状态 ${statusRaw}`);
    }

    const credential: Credential = {
      credentialId: Number(row['credential_id']),
      hotelId: Number(row['cred_hotel_id']),
      staffNo: String(row['staff_no'] ?? ''),
      staffName: toStringOrNull(row['staff_name']),
      roleTemplateId: Number(row['role_template_id']),
      roomScope: parseScope(row, 'cred_scope_json'),
      validFrom: toIsoOrNull(row['cred_valid_from']),
      validTo: toIsoOrNull(row['cred_valid_to']),
      status: statusRaw,
    };

    // 凭证所属酒店必须与模板一致：DDL 复合外键已保证，此处再核对一次，
    // 防止将来有人把外键换成单列而悄悄丢掉隔离
    if (credential.hotelId !== template.hotelId) {
      throw new Error(
        `credential: 凭证与模板酒店不一致（credential.hotel_id=${credential.hotelId}, template.hotel_id=${template.hotelId}）`,
      );
    }

    return { credential, template };
  }

  /**
   * 保存模板的范围与操作配置（C2 只提供能力，写入口在 C3 有鉴权后再开放）。
   * 入库前重新规范化，保证落库的数据一定满足 need_approval ⊆ allowed_ops。
   */
  async updateTemplatePolicy(
    hotelId: number,
    roleTemplateId: number,
    input: {
      roomScope: RoomScopeSpec | null;
      allowedOps: readonly string[];
      needApproval: readonly string[];
    },
  ): Promise<void> {
    const normalized = normalizeTemplateInput({
      // cardType 不在此处改动，但规范化函数需要它；先取出当前值校验存在性
      cardType: (await this.requireTemplate(hotelId, roleTemplateId)).cardType,
      allowedOps: input.allowedOps,
      needApproval: input.needApproval,
    });

    const scopeText = input.roomScope === null ? null : input.roomScope.raw;
    const scopeJson = input.roomScope === null ? null : serializeRoomScope(input.roomScope);

    await this.db.query(
      `UPDATE dbo.role_template
          SET room_scope_text = @scopeText,
              room_scope_json = @scopeJson,
              allowed_ops     = @allowedOps,
              need_approval   = @needApproval,
              updated_at      = SYSUTCDATETIME()
        WHERE hotel_id = @hotelId AND role_template_id = @roleTemplateId;`,
      {
        hotelId,
        roleTemplateId,
        scopeText,
        scopeJson,
        allowedOps: JSON.stringify(normalized.allowedOps),
        needApproval: JSON.stringify(normalized.needApproval),
      },
    );
  }

  private async requireTemplate(hotelId: number, roleTemplateId: number): Promise<RoleTemplate> {
    const found = await this.getTemplate(hotelId, roleTemplateId);
    if (found === null) {
      throw new Error(`模板不存在: hotel=${hotelId} template=${roleTemplateId}`);
    }
    return found;
  }
}
