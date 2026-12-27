/**
 * 会话仓储（C3）。
 *
 * 核心设计：**每次请求都回查 credential 状态与有效期，不缓存授权结果。**
 *
 * 依据 §359「酒店可随时收回任一人员的查看权限，撤回即时生效，不需我方审批」。
 * 如果会话里缓存了「登录时此人有效」，酒店停用账号后旧会话仍能用，就违反了「即时生效」。
 * 代价是每请求一次 JOIN 查询 —— 在酒店这个量级（单店几十到几百员工）完全可接受，
 * 换授权正确性是值得的。
 *
 * 撤销走 revoked_at 软标记而非物理删除：审计要能回答「这个会话什么时候被谁停掉的」。
 */

import type { QueryExecutor } from '../db/executor.ts';

/** 已通过校验的会话上下文。**这是租户信息的唯一来源**，绝不从请求参数取。 */
export type SessionContext = {
  sessionId: number;
  hotelId: number;
  credentialId: number;
  staffNo: string;
  staffName: string | null;
  providerId: string;
  expiresAt: Date;
  /**
   * 是否必须先改密码才能用系统（首次登录 / 管理员重置后）。
   *
   * 放在会话上下文里而不是缓存到令牌里：管理员刚重置密码，
   * 下一个请求就应该被拦住，不能等会话过期（同 §359 撤权即时生效的口径）。
   * 未使用本地密码（如将来换成酒店 SSO）时恒为 false。
   */
  mustChangePassword: boolean;
};

export type SessionLookup =
  | { kind: 'active'; session: SessionContext }
  | { kind: 'not_found' }
  | { kind: 'revoked' }
  | { kind: 'expired'; expiresAt: Date }
  /** 身份仍有效，但账号被停用（撤权即时生效） */
  | { kind: 'credential_disabled' }
  /** 账号在有效期内之外（valid_from / valid_to） */
  | { kind: 'credential_out_of_validity' };

export type CreateSessionInput = {
  hotelId: number;
  credentialId: number;
  tokenHash: string;
  providerId: string;
  issuedAt: Date;
  expiresAt: Date;
};

/**
 * 会话查询。
 *
 * 同时取出 `local_credential_secret.must_change`：每次请求都回查，
 * 管理员刚重置密码时下一个请求立刻被拦，不必等会话过期。
 * 用 LEFT JOIN 而不是 INNER：将来换成酒店 SSO 后这张表会整表废弃，
 * 没有本地密码记录必须视为「不需要改密」，不能因此让所有人登录不了。
 */
const FIND_SESSION_SQL = `
SELECT s.session_id, s.hotel_id, s.credential_id, s.provider_id,
       s.issued_at, s.expires_at, s.revoked_at,
       c.staff_no, c.staff_name, c.status AS cred_status,
       c.valid_from, c.valid_to,
       sec.must_change AS must_change
  FROM dbo.staff_session AS s
 INNER JOIN dbo.credential AS c
    ON c.credential_id = s.credential_id
   AND c.hotel_id      = s.hotel_id
  LEFT JOIN dbo.local_credential_secret AS sec
    ON sec.credential_id = s.credential_id
   AND sec.hotel_id      = s.hotel_id
 WHERE s.token_hash = @tokenHash;`;

const INSERT_SESSION_SQL = `
INSERT INTO dbo.staff_session
    (hotel_id, credential_id, token_hash, provider_id, issued_at, expires_at)
OUTPUT INSERTED.session_id
VALUES (@hotelId, @credentialId, @tokenHash, @providerId, @issuedAt, @expiresAt);`;

const TOUCH_SESSION_SQL = `
UPDATE dbo.staff_session SET last_seen_at = @now
 WHERE session_id = @sessionId AND revoked_at IS NULL;`;

const REVOKE_ONE_SQL = `
UPDATE dbo.staff_session SET revoked_at = @now
 WHERE session_id = @sessionId AND revoked_at IS NULL;`;

const REVOKE_ALL_FOR_CREDENTIAL_SQL = `
UPDATE dbo.staff_session SET revoked_at = @now
 WHERE hotel_id = @hotelId AND credential_id = @credentialId AND revoked_at IS NULL;`;

/**
 * 改密后踢掉**其他**会话，保留当前这一个。
 *
 * 为什么必须踢：改密通常就是因为怀疑密码外泄。如果旧会话还能用，
 * 改密就没解决问题 —— 对方手上的令牌不需要知道新密码。
 * 保留当前会话是为了不让本人在自己的机器上被顺手踢出去。
 */
const REVOKE_OTHERS_SQL = `
UPDATE dbo.staff_session SET revoked_at = @now
 WHERE hotel_id = @hotelId AND credential_id = @credentialId
   AND revoked_at IS NULL AND session_id <> @keepSessionId;`;

export class SessionRepository {
  private readonly db: QueryExecutor;
  private readonly clock: () => Date;

  constructor(db: QueryExecutor, clock: () => Date = () => new Date()) {
    this.db = db;
    this.clock = clock;
  }

  async create(input: CreateSessionInput): Promise<number> {
    const rows = await this.db.query<Record<string, unknown>>(INSERT_SESSION_SQL, {
      hotelId: input.hotelId,
      credentialId: input.credentialId,
      tokenHash: input.tokenHash,
      providerId: input.providerId,
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
    });
    const raw = rows[0]?.['session_id'];
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error('会话创建失败：未能取得 session_id');
    }
    return id;
  }

  /**
   * 校验令牌并返回会话上下文。
   *
   * 判定顺序刻意如此：先认「会话存在与否」，再认「是否撤销」，再认「是否过期」，
   * 最后才看账号状态。这样审计能记到最具体的原因，而不是一律 not_found。
   */
  async lookup(tokenHash: string): Promise<SessionLookup> {
    const rows = await this.db.query<Record<string, unknown>>(FIND_SESSION_SQL, { tokenHash });
    const row = rows[0];
    if (row === undefined) return { kind: 'not_found' };

    if (row['revoked_at'] !== null && row['revoked_at'] !== undefined) {
      return { kind: 'revoked' };
    }

    const expiresAt = new Date(String(row['expires_at']));
    const now = this.clock();
    if (now.getTime() >= expiresAt.getTime()) {
      return { kind: 'expired', expiresAt };
    }

    if (String(row['cred_status']) !== 'active') {
      return { kind: 'credential_disabled' };
    }

    if (!withinValidity(row, now)) {
      return { kind: 'credential_out_of_validity' };
    }

    return {
      kind: 'active',
      session: {
        sessionId: Number(row['session_id']),
        hotelId: Number(row['hotel_id']),
        credentialId: Number(row['credential_id']),
        staffNo: String(row['staff_no']),
        staffName: row['staff_name'] === null || row['staff_name'] === undefined
          ? null
          : String(row['staff_name']),
        providerId: String(row['provider_id']),
        expiresAt,
        // 取不到（无本地密码记录）或值为 0/false 都视为「不需要改密」
        mustChangePassword: toBool(row['must_change']),
      },
    };
  }

  async touch(sessionId: number): Promise<void> {
    await this.db.run(TOUCH_SESSION_SQL, { sessionId, now: this.clock() });
  }

  /** 登出。返回是否真的撤销了（0 表示本来就不存在或已撤销） */
  async revoke(sessionId: number): Promise<boolean> {
    const affected = await this.db.run(REVOKE_ONE_SQL, { sessionId, now: this.clock() });
    return affected > 0;
  }

  /** 停用账号时批量撤销其全部会话（供人事流程调用，不是自动处置） */
  async revokeAllForCredential(hotelId: number, credentialId: number): Promise<number> {
    return this.db.run(REVOKE_ALL_FOR_CREDENTIAL_SQL, {
      hotelId,
      credentialId,
      now: this.clock(),
    });
  }

  /** 改密后撤销同一凭证的其他会话，保留 keepSessionId */
  async revokeOthersForCredential(
    hotelId: number,
    credentialId: number,
    keepSessionId: number,
  ): Promise<number> {
    return this.db.run(REVOKE_OTHERS_SQL, {
      hotelId,
      credentialId,
      keepSessionId,
      now: this.clock(),
    });
  }
}

/**
 * SQL Server BIT 经驱动返回 0/1 或 true/false，字符串化后再判断，
 * 避免 `"0"` 被当成真值（JS 里非空字符串恒真，这是很容易踩的坑）。
 */
function toBool(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim().toLowerCase();
  return s === '1' || s === 'true';
}

function withinValidity(row: Record<string, unknown>, now: Date): boolean {
  const from = row['valid_from'];
  if (from !== null && from !== undefined) {
    if (now.getTime() < new Date(String(from)).getTime()) return false;
  }
  const to = row['valid_to'];
  if (to !== null && to !== undefined) {
    if (now.getTime() > new Date(String(to)).getTime()) return false;
  }
  return true;
}
