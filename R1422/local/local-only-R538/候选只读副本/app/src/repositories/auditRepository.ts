/**
 * 审计落库。
 *
 * 写入失败**不吞异常**：调用方（server.ts）会让整个请求失败。
 * 理由：§8.3 第 5 条要求每次调用都留下时间/操作者/结果/错误原因。
 * 若审计可以静默失败，等于系统对外声称「已处理」但事后查不到任何证据，
 * 这比直接报错更难追责。宁可 fail-closed。
 */

import type { QueryExecutor } from '../db/executor.ts';
import type { AuditEntry } from '../domain/audit.ts';

const INSERT_AUDIT_SQL = `
INSERT INTO dbo.audit_log (
    hotel_id, actor_credential_id, actor_staff_no, actor_provider_id,
    action, target_type, target_id, request_id,
    result, error_reason, client_ip, detail_json
) VALUES (
    @hotelId, @actorCredentialId, @actorStaffNo, @actorProviderId,
    @action, @targetType, @targetId, @requestId,
    @result, @errorReason, @clientIp, @detailJson
);`;

/** 不允许出现在审计 detail 里的键名（小写比较） */
const FORBIDDEN_DETAIL_KEYS = ['password', 'passwd', 'pwd', 'token', 'tokenhash', 'secret', 'authorization'];

/**
 * 防止把密码/令牌写进审计。
 *
 * 为什么要在写库前拦：审计是 append-only 且长期保留的表，
 * 一旦把明文密码写进去，删不掉也说不清。宁可在开发期直接报错。
 */
export function assertNoSecrets(detail: Record<string, unknown> | null): void {
  if (detail === null) return;
  const walk = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, `${path}[${i}]`));
      return;
    }
    if (value === null || typeof value !== 'object') return;
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = key.toLowerCase();
      if (FORBIDDEN_DETAIL_KEYS.includes(lower)) {
        throw new Error(`审计 detail 不得包含敏感字段: ${path}${path === '' ? '' : '.'}${key}`);
      }
      walk(v, `${path}${path === '' ? '' : '.'}${key}`);
    }
  };
  walk(detail, '');
}

export type AuditRecord = AuditEntry & {
  auditId: number;
  occurredAt: Date;
};

export class AuditRepository {
  private readonly db: QueryExecutor;

  constructor(db: QueryExecutor) {
    this.db = db;
  }

  async write(entry: AuditEntry): Promise<void> {
    assertNoSecrets(entry.detail);
    await this.db.run(INSERT_AUDIT_SQL, {
      hotelId: entry.hotelId,
      actorCredentialId: entry.actorCredentialId,
      actorStaffNo: entry.actorStaffNo,
      actorProviderId: entry.actorProviderId,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      requestId: entry.requestId,
      result: entry.result,
      errorReason: entry.errorReason,
      clientIp: entry.clientIp,
      detailJson: entry.detail === null ? null : JSON.stringify(entry.detail),
    });
  }

  /** 按请求号回查（排障与「一条请求做了什么」举证用） */
  async findByRequestId(requestId: string): Promise<AuditRecord[]> {
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT audit_id, occurred_at, hotel_id, actor_credential_id, actor_staff_no, actor_provider_id,
              action, target_type, target_id, request_id, result, error_reason, client_ip, detail_json
         FROM dbo.audit_log
        WHERE request_id = @requestId
        ORDER BY audit_id ASC;`,
      { requestId },
    );
    return rows.map(toRecord);
  }

  /**
   * 酒店自查本店审计（§358「酒店可随时调阅本店查询记录」）。
   * hotelId 为必填且进 WHERE，调用方不得传 null —— 这是租户隔离的查询侧兜底。
   */
  async listByHotel(hotelId: number, limit = 200): Promise<AuditRecord[]> {
    if (!Number.isInteger(hotelId) || hotelId <= 0) {
      throw new Error('listByHotel 必须给出有效 hotelId');
    }
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT TOP (@limit) audit_id, occurred_at, hotel_id, actor_credential_id, actor_staff_no,
              actor_provider_id, action, target_type, target_id, request_id,
              result, error_reason, client_ip, detail_json
         FROM dbo.audit_log
        WHERE hotel_id = @hotelId
        ORDER BY audit_id DESC;`,
      { hotelId, limit },
    );
    return rows.map(toRecord);
  }
}

function toRecord(row: Record<string, unknown>): AuditRecord {
  const detailRaw = row['detail_json'];
  return {
    auditId: Number(row['audit_id']),
    occurredAt: new Date(String(row['occurred_at'])),
    hotelId: row['hotel_id'] === null || row['hotel_id'] === undefined ? null : Number(row['hotel_id']),
    actorCredentialId:
      row['actor_credential_id'] === null || row['actor_credential_id'] === undefined
        ? null
        : Number(row['actor_credential_id']),
    actorStaffNo: row['actor_staff_no'] === null || row['actor_staff_no'] === undefined
      ? null
      : String(row['actor_staff_no']),
    actorProviderId: row['actor_provider_id'] === null || row['actor_provider_id'] === undefined
      ? null
      : String(row['actor_provider_id']),
    action: String(row['action']),
    targetType: row['target_type'] === null || row['target_type'] === undefined
      ? null
      : String(row['target_type']),
    targetId: row['target_id'] === null || row['target_id'] === undefined
      ? null
      : String(row['target_id']),
    requestId: String(row['request_id']),
    result: String(row['result']) as AuditRecord['result'],
    errorReason: row['error_reason'] === null || row['error_reason'] === undefined
      ? null
      : String(row['error_reason']),
    clientIp: row['client_ip'] === null || row['client_ip'] === undefined
      ? null
      : String(row['client_ip']),
    detail: detailRaw === null || detailRaw === undefined ? null : (JSON.parse(String(detailRaw)) as Record<string, unknown>),
  };
}
