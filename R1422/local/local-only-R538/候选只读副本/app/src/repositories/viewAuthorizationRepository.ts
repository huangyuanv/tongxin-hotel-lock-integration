import type { QueryExecutor } from '../db/executor.ts';

export type ActiveViewAuthorization = {
  authorizationId: number;
  hotelId: number;
  authorizedCredentialId: number | null;
  authorizedRoleTemplateId: number | null;
  method: 'paper' | 'electronic_signature';
  evidenceReference: string;
  effectiveAt: Date;
};

/** C5：书面授权记录。每次读取都查库，撤权下次请求立即生效。 */
export class ViewAuthorizationRepository {
  private readonly db: QueryExecutor;

  constructor(db: QueryExecutor) {
    this.db = db;
  }

  async findActiveForViewer(input: {
    hotelId: number;
    credentialId: number;
    roleTemplateId: number;
    now: Date;
  }): Promise<ActiveViewAuthorization | null> {
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT TOP (1) authorization_id, hotel_id, authorized_credential_id,
              authorized_role_template_id, authorization_method, evidence_reference, effective_at
         FROM dbo.view_authorization
        WHERE hotel_id = @hotelId
          AND revoked_at IS NULL
          AND effective_at <= @now
          AND (expires_at IS NULL OR expires_at > @now)
          AND (authorized_credential_id = @credentialId OR authorized_role_template_id = @roleTemplateId)
        ORDER BY effective_at DESC, authorization_id DESC;`,
      input,
    );
    const row = rows[0];
    if (row === undefined) return null;
    const method = String(row['authorization_method']);
    if (method !== 'paper' && method !== 'electronic_signature') {
      throw new Error(`view_authorization: 未知授权方式 ${method}`);
    }
    return {
      authorizationId: Number(row['authorization_id']),
      hotelId: Number(row['hotel_id']),
      authorizedCredentialId: nullableNumber(row['authorized_credential_id']),
      authorizedRoleTemplateId: nullableNumber(row['authorized_role_template_id']),
      method,
      evidenceReference: String(row['evidence_reference']),
      effectiveAt: new Date(String(row['effective_at'])),
    };
  }
}

function nullableNumber(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

