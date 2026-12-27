/** 员工与岗位配置（真实 CRUD）。
 *
 * 一条硬边界先说清楚：**软件操作权限 ≠ 实体门锁权限**。
 * 岗位模板决定这个账号在软件里能做什么（改房态、发卡、退卡…）；
 * 员工卡能开哪些门由门锁固件按卡内权限执行，两者不是同一件事，
 * 界面和审计里都不许把「岗位改小了」说成「门打不开了」。
 *
 * 为什么收敛在一个 service：
 *  - 员工资料是**一个表单**（姓名 / 工号 / 岗位 / 启停），不拆成多个 AI 流程；
 *  - 岗位只存引用（role_template_id），权限本身仍由模板决定，避免两处各存一份。
 *
 * 三条防自锁的保护（都是现场真会踩的）：
 *  1) 不能把**自己**停用 —— 下一次请求就会被 session 层拒绝，等于把自己锁在门外；
 *  2) 不能把**最后一个**能管员工的有效账号停用 —— 那之后没人能再改任何人的岗位；
 *  3) 不能改别家酒店的员工（按 hotel_id 过滤，不是靠路径猜）。
 */
import {hashPassword} from '../auth/passwordHash.ts';
import {checkNewPassword} from '../domain/passwordPolicy.ts';
import {evaluatePermission} from '../domain/permission.ts';
import type {SessionContext} from '../repositories/sessionRepository.ts';
import type {QueryExecutor} from '../db/executor.ts';
import type {RoleTemplateRepository} from '../repositories/roleTemplateRepository.ts';

/**
 * 员工配置的拒绝/失败要分开两档：
 *  - 403（denied）：输入不合规、越权、找不到模板/员工、防自锁 —— 都是「能看懂为什么」的拒绝；
 *  - 503（failed）：库写进去了但读不回来 —— 结果不确定，要让操作员去核对，而不是当成无权。
 * 混成一个状态会把「可能已经建了账号」记成「权限拒绝」，事后排查会跑偏。
 */
export class StaffError extends Error {
  readonly reason: string;
  readonly status: number;
  constructor(reason: string, status = 403) { super('Staff request rejected'); this.reason = reason; this.status = status; }
}

export type StaffRow = {
  credentialId: number; staffNo: string; staffName: string | null;
  roleTemplateId: number; roleTemplateName: string; cardType: string;
  status: 'active' | 'disabled'; createdAt: unknown;
};

const 工号形状 = /^[A-Za-z0-9_-]{2,32}$/;
const 姓名上限 = 64;

export class StaffService {
  private db: QueryExecutor;
  private templates: RoleTemplateRepository;
  private clock: () => Date;
  constructor(db: QueryExecutor, templates: RoleTemplateRepository, clock: () => Date = () => new Date()) {
    this.db = db; this.templates = templates; this.clock = clock;
  }

  /** 酒店级授权：不需要房号。停用/有效期/模板停用都在 evaluatePermission 里判。 */
  private async authorize(session: SessionContext) {
    const now = this.clock();
    if (session.mustChangePassword || session.expiresAt.getTime() <= now.getTime())
      throw new StaffError('session_not_ready');
    const viewer = await this.templates.getCredentialWithTemplate(session.hotelId, session.credentialId);
    if (!viewer || viewer.credential.hotelId !== session.hotelId || viewer.template.hotelId !== session.hotelId
      || viewer.credential.credentialId !== session.credentialId
      || viewer.credential.roleTemplateId !== viewer.template.roleTemplateId)
      throw new StaffError('identity_mismatch');
    const decision = evaluatePermission({...viewer, op: 'manage_staff', roomNo: null, at: now, utcOffsetMinutes: 480});
    if (!decision.allowed) throw new StaffError(decision.reason);
    if (decision.needsApproval) throw new StaffError('approval_required');
  }

  async list(session: SessionContext) {
    await this.authorize(session);
    const rows = await this.db.query<Record<string, unknown>>(`
      SELECT c.credential_id,c.staff_no,c.staff_name,c.role_template_id,t.template_name,t.card_type,c.status,c.created_at
      FROM dbo.credential c
      JOIN dbo.role_template t ON t.hotel_id=c.hotel_id AND t.role_template_id=c.role_template_id
      WHERE c.hotel_id=@hotelId ORDER BY c.staff_no`, {hotelId: session.hotelId});
    const items: StaffRow[] = rows.map(r => ({
      credentialId: Number(r['credential_id']), staffNo: String(r['staff_no']),
      staffName: r['staff_name'] === null ? null : String(r['staff_name']),
      roleTemplateId: Number(r['role_template_id']), roleTemplateName: String(r['template_name']),
      cardType: String(r['card_type']),
      status: String(r['status']) === 'active' ? 'active' : 'disabled', createdAt: r['created_at'],
    }));
    /* 岗位下拉要用：只给本酒店、启用中的模板，不含 allowed_ops 明细之外的东西。 */
    const tpl = await this.db.query<Record<string, unknown>>(`
      SELECT role_template_id,template_code,template_name,card_type,allowed_ops,status
      FROM dbo.role_template WHERE hotel_id=@hotelId AND status=N'active' ORDER BY template_code`, {hotelId: session.hotelId});
    return {items, templates: tpl.map(t => ({
      roleTemplateId: Number(t['role_template_id']), templateCode: String(t['template_code']),
      templateName: String(t['template_name']), cardType: String(t['card_type']),
      allowedOps: (() => { try { const v = JSON.parse(String(t['allowed_ops'])); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } })(),
    }))};
  }

  async create(session: SessionContext, input: {staffNo: string; staffName: string; roleTemplateId: number; password: string}) {
    await this.authorize(session);
    if (!工号形状.test(input.staffNo)) throw new StaffError('invalid_fields');
    if (typeof input.staffName !== 'string' || input.staffName.trim() === '' || input.staffName.length > 姓名上限)
      throw new StaffError('invalid_fields');
    const 模板 = await this.templates.getTemplate(session.hotelId, input.roleTemplateId);
    /* 模板必须是本酒店的（getTemplate 已按 hotel_id 过滤）：跨店模板在这里就是 null。 */
    if (!模板) throw new StaffError('template_not_found');
    if (模板.status !== 'active') throw new StaffError('template_inactive');
    const 判 = checkNewPassword({newPassword: input.password, staffNo: input.staffNo});
    if (!判.ok) throw new StaffError('weak_password');
    const 重 = await this.db.query<Record<string, unknown>>(
      `SELECT COUNT(*) c FROM dbo.credential WHERE hotel_id=@hotelId AND staff_no=@staffNo`,
      {hotelId: session.hotelId, staffNo: input.staffNo});
    if (Number(重[0]?.['c']) !== 0) throw new StaffError('staff_no_taken');
    const 哈希 = await hashPassword(input.password);
    const rows = await this.db.query<Record<string, unknown>>(`
      SET XACT_ABORT ON;
      BEGIN TRY
       BEGIN TRANSACTION;
       INSERT dbo.credential(hotel_id,staff_no,staff_name,role_template_id,status)
        VALUES(@hotelId,@staffNo,@staffName,@templateId,N'active');
       DECLARE @id BIGINT=SCOPE_IDENTITY();
       /* 新账号一律要求首次登录改密：初始密码是管理员定的，不该长期有效。 */
       INSERT dbo.local_credential_secret(hotel_id,credential_id,password_hash,must_change)
        VALUES(@hotelId,@id,@hash,1);
       COMMIT;
       SELECT @id credential_id;
      END TRY
      BEGIN CATCH
       IF @@TRANCOUNT>0 ROLLBACK;
       THROW;
      END CATCH;`,
      {hotelId: session.hotelId, staffNo: input.staffNo, staffName: input.staffName.trim(), templateId: input.roleTemplateId, hash: 哈希});
    const credentialId = Number(rows[0]?.['credential_id']);
    if (!Number.isSafeInteger(credentialId) || credentialId <= 0) throw new StaffError('staff_write_uncertain',503);
    return {credentialId, staffNo: input.staffNo, mustChangePassword: true};
  }

  /**
   * 本酒店还有几个「能管员工」的有效账号（排除指定 id）。
   *
   * 判据必须是**模板里真有 manage_staff**，不是卡类型、也不是名字里带「管理」——
   * 岗位名称是员工自己填的，凭名字推断权限等于给了个改文案就能提权的口子。
   */
  async #其他管理员数(hotelId: number, 排除id: number): Promise<number> {
    const 行 = await this.db.query<Record<string, unknown>>(`
      SELECT COUNT(*) c FROM dbo.credential c
      JOIN dbo.role_template t ON t.hotel_id=c.hotel_id AND t.role_template_id=c.role_template_id
      WHERE c.hotel_id=@hotelId AND c.status=N'active' AND c.credential_id<>@id
        AND t.status=N'active'
        AND EXISTS(SELECT 1 FROM OPENJSON(t.allowed_ops) WHERE [value]=N'manage_staff')`,
      {hotelId, id: 排除id});
    return Number(行[0]?.['c'] ?? 0);
  }

  async update(session: SessionContext, credentialId: number, input: {staffName?: string; roleTemplateId?: number; status?: 'active' | 'disabled'}) {
    await this.authorize(session);
    if (!Number.isSafeInteger(credentialId) || credentialId <= 0) throw new StaffError('invalid_fields');
    /* 三个字段都给不出来等于「什么都没改」。服务层也要拦：接口层拦过一次，
       但以后有脚本或批量入口直接调服务时，静默成功会让人以为改过了。 */
    if (input.staffName === undefined && input.roleTemplateId === undefined && input.status === undefined)
      throw new StaffError('invalid_fields');
    const 自己 = credentialId === session.credentialId;
    const 要停用 = input.status === 'disabled';
    if (自己 && 要停用) throw new StaffError('self_lockout');
    if (input.staffName !== undefined && (typeof input.staffName !== 'string' || input.staffName.trim() === '' || input.staffName.length > 姓名上限))
      throw new StaffError('invalid_fields');
    let 新模板: Awaited<ReturnType<RoleTemplateRepository['getTemplate']>> | null = null;
    if (input.roleTemplateId !== undefined) {
      新模板 = await this.templates.getTemplate(session.hotelId, input.roleTemplateId);
      if (!新模板) throw new StaffError('template_not_found');
      if (新模板.status !== 'active') throw new StaffError('template_inactive');
    }
    const 目标 = await this.db.query<Record<string, unknown>>(
      `SELECT credential_id,status FROM dbo.credential WHERE hotel_id=@hotelId AND credential_id=@id`,
      {hotelId: session.hotelId, id: credentialId});
    if (目标.length !== 1) throw new StaffError('staff_not_found',404);
    /* 把自己的岗位改成一个**不含 manage_staff** 的模板，效果和停用自己一样：
       下一次连员工页都进不去。如果同时又是本店最后一个能管员工的人，
       全店就再也没人能改任何人的岗位 —— 这个洞比停用自己更隐蔽，必须一起堵。 */
    if (自己 && 新模板 !== null && !新模板.allowedOps.includes('manage_staff')) {
      if (await this.#其他管理员数(session.hotelId, credentialId) === 0) throw new StaffError('last_manager');
    }
    /* 停用**别人**时的兜底：正常路径下自己就是管理员，所以剩余数恒 >= 1，这里不会触发；
       它是并发场景（自己被同时停用/降级）的护栏，不是主要防线。主要防线是 self_lockout。 */
    if (要停用) {
      if (await this.#其他管理员数(session.hotelId, credentialId) === 0) throw new StaffError('last_manager');
    }
    await this.db.query(`
      UPDATE dbo.credential SET
        staff_name=COALESCE(@staffName,staff_name),
        role_template_id=COALESCE(@templateId,role_template_id),
        status=COALESCE(@status,status),
        updated_at=SYSUTCDATETIME()
      WHERE hotel_id=@hotelId AND credential_id=@id;`,
      {hotelId: session.hotelId, id: credentialId, staffName: input.staffName ?? null,
        templateId: input.roleTemplateId ?? null, status: input.status ?? null});
    const 后 = await this.db.query<Record<string, unknown>>(
      `SELECT staff_name,role_template_id,status FROM dbo.credential WHERE hotel_id=@hotelId AND credential_id=@id`,
      {hotelId: session.hotelId, id: credentialId});
    return {credentialId, staffName: 后[0]?.['staff_name'] ?? null,
      roleTemplateId: Number(后[0]?.['role_template_id']), status: String(后[0]?.['status'])};
  }

  /** 重置密码：不返回明文，也不接受网页指定哈希；重置后强制下次登录改密。 */
  async resetPassword(session: SessionContext, credentialId: number, input: {password: string}) {
    await this.authorize(session);
    if (!Number.isSafeInteger(credentialId) || credentialId <= 0) throw new StaffError('invalid_fields');
    const 目标 = await this.db.query<Record<string, unknown>>(
      `SELECT staff_no FROM dbo.credential WHERE hotel_id=@hotelId AND credential_id=@id`,
      {hotelId: session.hotelId, id: credentialId});
    if (目标.length !== 1) throw new StaffError('staff_not_found',404);
    const 判 = checkNewPassword({newPassword: input.password, staffNo: String(目标[0]!['staff_no'])});
    if (!判.ok) throw new StaffError('weak_password');
    const 哈希 = await hashPassword(input.password);
    const 改 = await this.db.query<Record<string, unknown>>(`
      UPDATE dbo.local_credential_secret SET password_hash=@hash,must_change=1
      WHERE hotel_id=@hotelId AND credential_id=@id;SELECT @@ROWCOUNT n;`,
      {hotelId: session.hotelId, id: credentialId, hash: 哈希});
    if (Number(改[0]?.['n']) !== 1) throw new StaffError('staff_not_found',404);
    /* 改密同时踢掉旧会话：不然「重置了密码」但旧令牌照样能用，等于没重置。 */
    await this.db.query(
      `UPDATE dbo.staff_session SET revoked_at=SYSUTCDATETIME()
       WHERE hotel_id=@hotelId AND credential_id=@id AND revoked_at IS NULL;`,
      {hotelId: session.hotelId, id: credentialId});
    return {credentialId, mustChangePassword: true};
  }
}
