/**
 * 审计事件定义（C3）。
 *
 * 依据：
 *   §8.3 第 5 条「所有接口调用保留时间、操作者、请求结果和错误原因，便于审计和排障」
 *   §251「操作人身份校验、授权范围、审批/二次确认、审计记录 —— 追踪谁在何时改了什么」
 *   §358「查询审计：谁在何时看了哪条差异全部留痕，酒店可随时调阅本店查询记录」
 *   §14.7「按岗位授权、最小化展示和留存期限管理」
 *
 * 三条取舍：
 *
 * 1) **读操作也记审计，不止写操作。**
 *    §358 要的是「谁看了什么」，而 C2 的二级视图本身就是敏感读。
 *    只记写操作等于放弃了这条要求的证据链。
 *
 * 2) **登录失败也记审计，且此时 hotel_id 允许为空。**
 *    酒店编码打错时根本解析不到租户，但这条记录恰恰最有价值（撞库、错配线索）。
 *    因此 audit_log.hotel_id 不加外键 —— 审计要能记录「非法输入」，不能被外键挡住。
 *
 * 3) **审计里记真实失败原因，对外响应才统一。**
 *    见 src/domain/identity.ts 边界 2。
 */

export const AUDIT_RESULTS = ['success', 'denied', 'failed'] as const;
export type AuditResult = (typeof AUDIT_RESULTS)[number];

/** 动作码。用点分层级，便于按前缀查（auth.* / tenant.* / device.*） */
export const AUDIT_ACTIONS = {
  /** 登录成功 */
  loginSucceeded: 'auth.login_succeeded',
  /** 登录失败（含工号不存在、密码错、账号停用、酒店编码错） */
  loginFailed: 'auth.login_failed',
  /**
   * 登录被限速拦下。
   *
   * 与 login_failed 分开记：login_failed 是「密码不对」，
   * login_throttled 是「这段时间内不再受理」。两者处置方式不同
   * （前者看是谁在试，后者看是不是被人打了），混在一起会掩盖攻击信号。
   */
  loginThrottled: 'auth.login_throttled',
  /** 自助改密成功（首次强制改密也走这条） */
  passwordChanged: 'auth.password_changed',
  /** 自助改密失败：当前密码不对或违反策略 */
  passwordChangeFailed: 'auth.password_change_failed',
  /** 需要先改密码才能使用其他功能时被拦下 */
  passwordChangeRequired: 'auth.password_change_required',
  /** 主动登出 */
  logout: 'auth.logout',
  /** 查询当前身份 */
  me: 'auth.me',
  /** 请求未带凭证 */
  sessionMissing: 'auth.session_missing',
  /** 凭证无效（不存在 / 已撤销） */
  sessionInvalid: 'auth.session_invalid',
  /** 凭证已过期 */
  sessionExpired: 'auth.session_expired',
  /** 身份仍有效但账号已停用：撤权即时生效（§359） */
  credentialDisabled: 'auth.credential_disabled',
  /** 用 A 店身份访问 B 店资源 */
  crossTenantDenied: 'tenant.cross_access_denied',
  /** 读设备列表 */
  deviceList: 'device.list',
  /** 读设备历史 */
  deviceHistoryRead: 'device.history_read',
  /** 读就地 AI 知识条目（帮助内容本身，不含住客或卡片数据） */
  guideRead: 'guide.read',
  /** 读岗位模板 */
  roleTemplateList: 'role_template.list',
  /** 房间范围解析预览 */
  roomScopePreview: 'room_scope.preview',
  /** 调阅本店审计（§358 酒店自查。看审计这件事本身也要留痕） */
  auditList: 'audit.list',
  /** 查看一级差异任务提示（§10.4.1） */
  diffLevel1List: 'diff.level1_list',
  /** 查看单条二级差异详情（§10.4.1 / §358，target_id 必须是差异 ID） */
  diffLevel2Read: 'diff.level2_read',
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

/** 一条待写入的审计记录 */
export type AuditEntry = {
  /** 解析不到租户时为 null（登录失败、未登录请求） */
  hotelId: number | null;
  actorCredentialId: number | null;
  /** 工号。一级视图对外不显示，但审计必须记（§10.4.1 只限制展示，不限制留痕） */
  actorStaffNo: string | null;
  actorProviderId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  requestId: string;
  result: AuditResult;
  /** 失败/拒绝的具体原因，如 credential_disabled、room_out_of_scope */
  errorReason: string | null;
  clientIp: string | null;
  /** 附加信息（不含密码、不含 token 明文） */
  detail: Record<string, unknown> | null;
};
