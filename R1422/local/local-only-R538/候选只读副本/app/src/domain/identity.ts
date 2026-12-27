/**
 * 身份核验抽象（C3）。
 *
 * 依据：基线 §8.1「身份与审计 API：员工登录、岗位、审批、操作日志和单点登录」，
 *       §8.1.1「查询员工、岗位、角色、管理范围和权限模板」，
 *       §263「云端应用负责登录、租户隔离、岗位权限…和操作审计」，
 *       §8.4「第一阶段接入门锁系统 API 和员工身份接口」。
 *
 * 为什么先抽接口再接实现：
 *   酒店身份接口（W-12）未到位。基线 §8.1 把它列为「建议首版接入」而非「必需」，
 *   所以先用本地工号+密码过渡；接口定下来后只替换 IdentityProvider 实现，
 *   会话、审计、租户隔离、权限判定一行都不用改。
 *
 * 三条硬边界（改实现时不得违反）：
 *
 * 1) **身份只证明「你是谁」，不决定「你能做什么」。**
 *    verify() 只返回 hotelId + credentialId + 工号。
 *    允许操作、房间范围、审批要求一律从本地 role_template / credential 读。
 *    外部身份接口若直接下发权限，一旦对方配置出错就是越权，且无法在本地审计到原因。
 *
 * 2) **失败原因对外统一，对内分开记。**
 *    对外只返回 invalid_credentials（见 toPublicAuthError），避免用工号枚举探测账号是否存在；
 *    审计里记真实原因（credential_disabled / hotel_not_found），否则排障无从下手。
 *
 * 3) **不得因认证失败自动锁定或停用账号。**
 *    基线 §10.4.3「不处置：不自动冻结权限、不改卡、不停用账号」。
 *    失败次数只记录（local_credential_secret.failed_attempts），是否处置由酒店人工决定。
 *    因此本模块刻意**不提供** lockAccount() 之类的方法。
 */

/** 登录输入。酒店编码必填：工号只在店内唯一（DDL UQ_cred_staff (hotel_id, staff_no)）。 */
export type AuthenticateInput = {
  hotelCode: string;
  staffNo: string;
  password: string;
};

/** 核验通过后的身份。**不含任何权限信息**，见文件头边界 1。 */
export type VerifiedIdentity = {
  /** 哪个提供方核验的，写进会话与审计，便于区分过渡方案与正式身份源 */
  providerId: string;
  hotelId: number;
  credentialId: number;
  staffNo: string;
  staffName: string | null;
  /**
   * 该账号是否处于「必须先改密码」状态（首次登录 / 管理员刚重置）。
   *
   * 这是**账号状态**，不是权限，所以允许出现在这里：
   * 它不决定「能做什么」，只决定「先去改密码」。酒店 SSO 接管后恒为 false。
   -*-
   * 注意：这里只用于登录时告知前端；每次请求的真正判定仍以
   * SessionRepository.lookup 回查到的 must_change 为准（管理员中途重置也能立刻生效）。
   */
  mustChangePassword?: boolean;
};

/** 内部失败原因（只进审计，不进响应体） */
export type AuthFailureReason =
  | 'invalid_credentials'
  | 'credential_disabled'
  | 'credential_out_of_validity'
  | 'hotel_not_found'
  | 'provider_unavailable';

export type VerifyOutcome =
  | { kind: 'success'; identity: VerifiedIdentity }
  | { kind: 'failure'; reason: AuthFailureReason };

/**
 * 身份提供方。替换实现即可接入酒店 SSO / OAuth / 短信验证码，调用方无需改动。
 */
export interface IdentityProvider {
  /** 写进 staff_session.provider_id 与 audit_log.actor_provider_id */
  readonly id: string;
  /**
   * 是否为过渡方案。true 时启动日志会打印醒目提示，
   * 且生产环境下强制要求显式确认（见 src/config.ts assertAuthModeAllowed）。
   */
  readonly transitional: boolean;
  verify(input: AuthenticateInput): Promise<VerifyOutcome>;
}

/* ------------------------------- 自助改密 -------------------------------- */

/**
 * 自助改密能力。
 *
 * **刻意不放进 IdentityProvider**：酒店 SSO 接入后，密码由对方系统管，
 * 本系统不该也不能替它改密码。把改密做成可选能力，路由在提供方不支持时
 * 直接 404 —— 比留一个「点了就报 500」的按钮诚实。
 */
export type ChangePasswordInput = {
  hotelId: number;
  credentialId: number;
  /** 用于「不得把工号当密码」的校验；来自已验证会话，不是请求体 */
  staffNo: string;
  currentPassword: string;
  newPassword: string;
};

export type ChangePasswordFailureReason =
  /** 当前实现不支持自助改密（例如已换成酒店 SSO） */
  | 'unsupported'
  /** 当前密码不对。对外与「账号不存在」同样处理，不给出额外信息 */
  | 'current_password_incorrect'
  /** 不满足密码策略，具体原因在 policy 里 */
  | 'policy_violation'
  /** 该凭证没有本地密码记录 */
  | 'not_found';

export type ChangePasswordOutcome =
  | { kind: 'changed' }
  | {
      kind: 'failure';
      reason: ChangePasswordFailureReason;
      /** reason 为 policy_violation 时给出具体违规，便于前端提示 */
      policy?: { violation: string; message: string };
    };

export interface PasswordSelfService {
  changePassword(input: ChangePasswordInput): Promise<ChangePasswordOutcome>;
}

/** 类型守卫：提供方是否支持自助改密 */
export function supportsPasswordChange(
  provider: IdentityProvider,
): provider is IdentityProvider & PasswordSelfService {
  return typeof (provider as Partial<PasswordSelfService>).changePassword === 'function';
}

/**
 * 对外统一的登录失败响应。
 *
 * 无论真实原因是工号不存在、密码错、账号停用还是酒店编码错，对外只给这一种。
 * 若把 credential_disabled 直接告诉前端，就等于提供了一个「查这个工号是否存在」的接口。
 */
export const PUBLIC_AUTH_ERROR = {
  error: 'invalid_credentials',
  message: '工号、密码或酒店编码不正确',
} as const;

/** 内部原因 → 是否属于「这次请求本身不合法」（用于选 HTTP 状态码） */
export function isAuthenticationFailure(reason: AuthFailureReason): boolean {
  return reason !== 'provider_unavailable';
}
