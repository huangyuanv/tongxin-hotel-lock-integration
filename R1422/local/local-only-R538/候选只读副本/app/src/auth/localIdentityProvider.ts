/**
 * 本地工号 + 密码身份提供方（**过渡方案，不是最终上线策略**）。
 *
 * 依据：基线 §8.1 把「身份与审计 API（员工登录、岗位、审批、操作日志和单点登录）」
 *       列为「建议首版接入」而非「必需」；§8.4 第一阶段才接入员工身份接口。
 *       在酒店身份接口（W-12）到位前，用本地账号过渡，接口到位后替换本实现即可。
 *
 * 替换方式：实现同一个 IdentityProvider 接口，改 src/config.ts 的 AUTH_PROVIDER 即可，
 *          会话、审计、租户隔离、权限判定都不需要改。
 *
 * 本文件必须遵守的四点：
 *   1) 密码只存 scrypt 强哈希（见 passwordHash.ts），任何路径都不落明文、不落日志；
 *   2) 工号不存在与密码错误对外不可区分，且耗时相近（防工号枚举 + 时序侧信道）；
 *   3) 连续失败**只记录不锁定** —— 基线 §10.4.3 禁止系统自动停用账号；
 *   4) 只返回身份（hotelId/credentialId/工号），不返回任何权限信息。
 */

import type { QueryExecutor } from '../db/executor.ts';
import type {
  AuthenticateInput,
  AuthFailureReason,
  ChangePasswordInput,
  ChangePasswordOutcome,
  IdentityProvider,
  PasswordSelfService,
  VerifiedIdentity,
  VerifyOutcome,
} from '../domain/identity.ts';
import { getDummyHash, needsRehash, verifyPassword, hashPassword } from './passwordHash.ts';
import type { PasswordPolicyConfig } from '../domain/passwordPolicy.ts';
import { DEFAULT_PASSWORD_POLICY, checkNewPassword } from '../domain/passwordPolicy.ts';

const PROVIDER_ID = 'local-transitional';

const FIND_ACCOUNT_SQL = `
SELECT h.hotel_id,
       h.status     AS hotel_status,
       c.credential_id,
       c.staff_name,
       c.status     AS cred_status,
       c.valid_from,
       c.valid_to,
       s.password_hash,
       s.must_change
  FROM dbo.hotel AS h
  LEFT JOIN dbo.credential AS c
         ON c.hotel_id = h.hotel_id
        AND c.staff_no = @staffNo
  LEFT JOIN dbo.local_credential_secret AS s
         ON s.credential_id = c.credential_id
        AND s.hotel_id      = c.hotel_id
 WHERE h.hotel_code = @hotelCode;`;

const RECORD_FAILURE_SQL = `
UPDATE dbo.local_credential_secret
   SET failed_attempts = failed_attempts + 1,
       last_failed_at  = @now
 WHERE credential_id = @credentialId AND hotel_id = @hotelId;`;

const CLEAR_FAILURE_SQL = `
UPDATE dbo.local_credential_secret
   SET failed_attempts = 0
 WHERE credential_id = @credentialId AND hotel_id = @hotelId;`;

const REPLACE_HASH_SQL = `
UPDATE dbo.local_credential_secret
   SET password_hash = @passwordHash, password_updated_at = @now
 WHERE credential_id = @credentialId AND hotel_id = @hotelId;`;

const FIND_SECRET_SQL = `
SELECT password_hash, must_change
  FROM dbo.local_credential_secret
 WHERE hotel_id = @hotelId AND credential_id = @credentialId;`;

/**
 * 自助改密落库。
 *
 * 同时做三件事，缺一件都会留下尾巴：
 *   1) 换哈希；
 *   2) `must_change = 0` —— 不清掉的话用户改完密码下次登录还会被拦；
 *   3) `failed_attempts = 0` —— 改密成功说明本人在场，旧失败计数已无意义。
 */
const SET_NEW_PASSWORD_SQL = `
UPDATE dbo.local_credential_secret
   SET password_hash = @passwordHash,
       password_updated_at = @now,
       must_change = 0,
       failed_attempts = 0
 WHERE hotel_id = @hotelId AND credential_id = @credentialId;`;

export class LocalIdentityProvider implements IdentityProvider, PasswordSelfService {
  readonly id = PROVIDER_ID;
  /** 供 config 判断是否需要打印「过渡方案」告警 */
  readonly transitional = true;

  private readonly db: QueryExecutor;
  private readonly clock: () => Date;
  private readonly policy: PasswordPolicyConfig;

  constructor(
    db: QueryExecutor,
    clock: () => Date = () => new Date(),
    policy: PasswordPolicyConfig = DEFAULT_PASSWORD_POLICY,
  ) {
    this.db = db;
    this.clock = clock;
    this.policy = policy;
  }

  async verify(input: AuthenticateInput): Promise<VerifyOutcome> {
    const staffNo = input.staffNo.trim();
    const hotelCode = input.hotelCode.trim();
    if (hotelCode === '' || staffNo === '') {
      // 空输入也要走一次等价计算，避免「空工号秒失败」成为探测信号
      await this.burnTime();
      return { kind: 'failure', reason: 'invalid_credentials' };
    }

    const rows = await this.db.query<Record<string, unknown>>(FIND_ACCOUNT_SQL, {
      hotelCode,
      staffNo,
    });
    const row = rows[0];

    // 酒店编码不存在：无法定位租户，审计里记 hotel_not_found 便于排查配置
    if (row === undefined) {
      await this.burnTime();
      return { kind: 'failure', reason: 'hotel_not_found' };
    }
    if (String(row['hotel_status']) !== 'active') {
      await this.burnTime();
      return { kind: 'failure', reason: 'hotel_not_found' };
    }

    const hotelId = Number(row['hotel_id']);
    const credentialRaw = row['credential_id'];
    const storedHash = row['password_hash'];

    // 工号不存在或该凭证没有本地密码：跑等量计算后统一失败
    if (credentialRaw === null || credentialRaw === undefined || storedHash === null || storedHash === undefined) {
      await this.burnTime();
      return { kind: 'failure', reason: 'invalid_credentials' };
    }

    const credentialId = Number(credentialRaw);
    const passwordOk = await verifyPassword(input.password, String(storedHash));

    if (!passwordOk) {
      await this.recordFailure(hotelId, credentialId);
      return { kind: 'failure', reason: 'invalid_credentials' };
    }

    // 密码对了才判账号状态：先判状态会变成「状态探测」接口
    const credStatus = String(row['cred_status']);
    if (credStatus !== 'active') {
      return { kind: 'failure', reason: 'credential_disabled' };
    }
    if (!withinValidity(row, this.clock())) {
      return { kind: 'failure', reason: 'credential_out_of_validity' };
    }

    await this.afterSuccess(hotelId, credentialId, input.password, String(storedHash));

    const identity: VerifiedIdentity = {
      providerId: PROVIDER_ID,
      hotelId,
      credentialId,
      staffNo,
      staffName: row['staff_name'] === null || row['staff_name'] === undefined
        ? null
        : String(row['staff_name']),
      // BIT 经驱动可能是 0/1 或 true/false，字符串化后判断（"0" 在 JS 里是真值，容易踩）
      mustChangePassword: toBool(row['must_change']),
    };
    return { kind: 'success', identity };
  }

  /**
   * 自助改密（首次强制改密也走这里）。
   *
   * 必须先验当前密码：改密接口带着一个有效会话，
   * 但会话可能是别人没退出的机器上残留的。不验旧密码 = 拿到别人的手机就能改密码。
   *
   * 判定顺序：先查有没有本地密码记录 → 再验当前密码 → 再查策略。
   * 策略放在验密之后，避免「不知道旧密码也能试探出密码策略」这种无意义泄露。
   */
  async changePassword(input: ChangePasswordInput): Promise<ChangePasswordOutcome> {
    const rows = await this.db.query<Record<string, unknown>>(FIND_SECRET_SQL, {
      hotelId: input.hotelId,
      credentialId: input.credentialId,
    });
    const row = rows[0];
    const storedHash = row?.['password_hash'];
    if (row === undefined || storedHash === null || storedHash === undefined) {
      return { kind: 'failure', reason: 'not_found' };
    }

    const currentOk = await verifyPassword(input.currentPassword, String(storedHash));
    if (!currentOk) {
      return { kind: 'failure', reason: 'current_password_incorrect' };
    }

    const check = checkNewPassword(
      {
        newPassword: input.newPassword,
        currentPassword: input.currentPassword,
        staffNo: input.staffNo,
      },
      this.policy,
    );
    if (!check.ok) {
      return {
        kind: 'failure',
        reason: 'policy_violation',
        policy: { violation: check.violation, message: check.message },
      };
    }

    const passwordHash = await hashPassword(input.newPassword);
    await this.db.run(SET_NEW_PASSWORD_SQL, {
      hotelId: input.hotelId,
      credentialId: input.credentialId,
      passwordHash,
      now: this.clock(),
    });
    return { kind: 'changed' };
  }

  /** 不存在账号时跑一次真实代价的 scrypt，抹平时序差 */
  private async burnTime(): Promise<void> {
    try {
      await verifyPassword('timing-equalisation-probe', await getDummyHash());
    } catch {
      // 计时补偿本身失败不得影响判定结果
    }
  }

  private async recordFailure(hotelId: number, credentialId: number): Promise<void> {
    // 只累计计数，绝不据此停用账号（§10.4.3）
    await this.db.run(RECORD_FAILURE_SQL, { hotelId, credentialId, now: this.clock() });
  }

  private async afterSuccess(
    hotelId: number,
    credentialId: number,
    plain: string,
    storedHash: string,
  ): Promise<void> {
    await this.db.run(CLEAR_FAILURE_SQL, { hotelId, credentialId });
    if (needsRehash(storedHash)) {
      // 参数升级：登录时顺手重算，用户无感
      const upgraded = await hashPassword(plain);
      await this.db.run(REPLACE_HASH_SQL, {
        hotelId,
        credentialId,
        passwordHash: upgraded,
        now: this.clock(),
      });
    }
  }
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

/** 失败原因 → 是否要在审计里额外标注「这是账号状态问题，不是密码问题」 */
export function isAccountStateReason(reason: AuthFailureReason): boolean {
  return reason === 'credential_disabled' || reason === 'credential_out_of_validity';
}

/** BIT 归一：无法识别的值一律按「不需要改密」处理，宁可少拦一次也不要把所有人挡在门外 */
function toBool(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim().toLowerCase();
  return s === '1' || s === 'true';
}
