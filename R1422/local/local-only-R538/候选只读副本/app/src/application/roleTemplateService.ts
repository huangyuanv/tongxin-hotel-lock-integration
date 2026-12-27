/** 岗位模板（权限边界）自身的增改与启停。
 *
 * 第十二批只做了员工的增改与「岗位引用」，模板本身只能读 —— 于是改权限边界这件事
 * 只能改库，既不写审计，也绕过了 `manage_staff` 判定。这里补上写入口。
 *
 * 三条刻意的取舍：
 *  1) **不提供硬删除**。模板被 `dbo.credential.role_template_id` 引用，删掉要么级联删员工、
 *     要么让员工变成孤儿；「不再使用」的正确表达是 `status='inactive'`（已有停用态、
 *     已有 `CK_rt_status` 约束），停用后 `evaluatePermission` 会把用它的账号判成
 *     `template_inactive`，效果与删除一致但可回滚、可审计。
 *  2) **不能把自己锁在门外**：改自己所属模板时，若新的 `allowedOps` 里没有 `manage_staff`，
 *     或要把状态改成 `inactive`，直接拒绝 `would_lock_out_self`。这不是理论风险 ——
 *     改完这一下，下一个请求就会被 `manage_staff` 判定挡住，没人能改回来。
 *  3) **房号范围原文与结构化范围同时落库**（`room_scope_text` + `room_scope_json`），
 *     与仓储读侧一致；只写其中一列会让 `parseScope` 读到 null 而被当成「不限房间」。
 */
import {evaluatePermission, normalizeTemplateInput} from '../domain/permission.ts';
import {parseRoomScope, serializeRoomScope} from '../domain/roomScope.ts';
import type {RoomScopeSpec} from '../domain/roomScope.ts';
import type {SessionContext} from '../repositories/sessionRepository.ts';
import type {QueryExecutor} from '../db/executor.ts';
import type {RoleTemplateRepository} from '../repositories/roleTemplateRepository.ts';

/** 与 StaffError 同口径：403 = 能看懂为什么的拒绝；503 = 可能已写进去但读不回来。 */
export class RoleTemplateError extends Error {
  readonly reason: string;
  readonly status: number;
  readonly field: string | null;
  constructor(reason: string, status = 403, field: string | null = null) {
    super('Role template request rejected');
    this.reason = reason;
    this.status = status;
    this.field = field;
  }
}

const 模板码 = /^[A-Za-z0-9_-]{2,32}$/;
const 名称上限 = 128;
const 创建必填 = new Set(['templateCode', 'templateName', 'cardType', 'allowedOps', 'confirmed']);
const 创建可选 = new Set(['needApproval', 'roomScopeText']);
const 修改必填 = new Set(['confirmed']);
const 修改可选 = new Set(['allowedOps', 'needApproval', 'status', 'roomScopeText']);

/** 管理权限本身的码：改模板时用它判「会不会把自己锁死」。 */
const 管理码 = 'manage_staff';

function 取字符串数组(raw: unknown, field: string): string[] {
  if (!Array.isArray(raw)) throw new RoleTemplateError('invalid_fields', 400, field);
  return raw.map((x) => {
    if (typeof x !== 'string') throw new RoleTemplateError('invalid_fields', 400, field);
    return x;
  });
}

/** 把 domain 的规范化异常收敛成本层的 `invalid_ops`，并保留可核字段名。
 *  （`PermissionConfigError` 的原文含中文解释，适合日志，不适合当响应码。） */
function 规范化(cardType: string, allowedOps: string[], needApproval: string[]) {
  try {
    return normalizeTemplateInput({cardType, allowedOps, needApproval});
  } catch {
    throw new RoleTemplateError('invalid_ops', 400, 'allowedOps');
  }
}

export class RoleTemplateService {
  private db: QueryExecutor;
  private templates: RoleTemplateRepository;
  private clock: () => Date;
  constructor(db: QueryExecutor, templates: RoleTemplateRepository, clock: () => Date = () => new Date()) {
    this.db = db;
    this.templates = templates;
    this.clock = clock;
  }

  /** 与员工配置同一个操作码：岗位模板是「软件里能做什么」的边界，不是门锁权限。 */
  private async authorize(session: SessionContext): Promise<void> {
    const now = this.clock();
    if (session.mustChangePassword || session.expiresAt.getTime() <= now.getTime())
      throw new RoleTemplateError('session_not_ready');
    const viewer = await this.templates.getCredentialWithTemplate(session.hotelId, session.credentialId);
    if (
      !viewer ||
      viewer.credential.hotelId !== session.hotelId ||
      viewer.template.hotelId !== session.hotelId ||
      viewer.credential.credentialId !== session.credentialId ||
      viewer.credential.roleTemplateId !== viewer.template.roleTemplateId
    )
      throw new RoleTemplateError('identity_mismatch');
    const decision = evaluatePermission({...viewer, op: 'manage_staff', roomNo: null, at: now, utcOffsetMinutes: 480});
    if (!decision.allowed) throw new RoleTemplateError(decision.reason);
    if (decision.needsApproval) throw new RoleTemplateError('approval_required');
  }

  /** 自己所属的模板 id：改它的时候要额外判「会不会把自己锁死」。 */
  private async 自己的模板(session: SessionContext): Promise<number> {
    const rows = await this.db.query<{t: number}>(`
      SELECT c.role_template_id AS t FROM dbo.credential c
      WHERE c.hotel_id=@hotelId AND c.credential_id=@credentialId`,
      {hotelId: session.hotelId, credentialId: session.credentialId});
    const id = Number(rows[0]?.t);
    if (!Number.isSafeInteger(id) || id <= 0) throw new RoleTemplateError('identity_mismatch');
    return id;
  }

  async create(session: SessionContext, input: Record<string, unknown>) {
    await this.authorize(session);
    for (const k of Object.keys(input)) {
      if (!创建必填.has(k) && !创建可选.has(k)) throw new RoleTemplateError('invalid_fields', 400, k);
    }
    for (const k of 创建必填) {
      if (!(k in input)) throw new RoleTemplateError('invalid_fields', 400, k);
    }
    if (input['confirmed'] !== true) throw new RoleTemplateError('confirmation_required', 400, 'confirmed');

    const templateCode = typeof input['templateCode'] === 'string' ? input['templateCode'].trim() : '';
    if (!模板码.test(templateCode)) throw new RoleTemplateError('invalid_template_code', 400, 'templateCode');
    const templateName = typeof input['templateName'] === 'string' ? input['templateName'].trim() : '';
    if (templateName.length === 0 || templateName.length > 名称上限)
      throw new RoleTemplateError('invalid_template_name', 400, 'templateName');
    const cardType = typeof input['cardType'] === 'string' ? input['cardType'] : '';
    const allowedOps = 取字符串数组(input['allowedOps'], 'allowedOps');
    const needApproval = input['needApproval'] === undefined ? [] : 取字符串数组(input['needApproval'], 'needApproval');
    const normalized = 规范化(cardType, allowedOps, needApproval);

    /* 范围：null = 不限房间。原文与结构化两列同时落库，只写一列会被读侧当成「不限」。 */
    let scopeText: string | null = null;
    let scopeJson: string | null = null;
    if (input['roomScopeText'] !== undefined && input['roomScopeText'] !== null) {
      if (typeof input['roomScopeText'] !== 'string')
        throw new RoleTemplateError('invalid_fields', 400, 'roomScopeText');
      const 原文 = input['roomScopeText'].trim();
      if (原文.length === 0) throw new RoleTemplateError('invalid_room_scope', 400, 'roomScopeText');
      let scope: RoomScopeSpec;
      try {
        scope = parseRoomScope(原文);
      } catch {
        throw new RoleTemplateError('invalid_room_scope', 400, 'roomScopeText');
      }
      scopeText = 原文;
      scopeJson = serializeRoomScope(scope);
    }

    const 结果 = await this.db.query<Record<string, unknown>>(`
      SET XACT_ABORT ON;
      BEGIN TRY
       BEGIN TRANSACTION;
       IF EXISTS(SELECT 1 FROM dbo.role_template WITH(UPDLOCK,HOLDLOCK)
                 WHERE hotel_id=@hotelId AND template_code=@code)
        SELECT N'code_taken' AS outcome,NULL AS role_template_id;
       ELSE BEGIN
        DECLARE @newId BIGINT;
        INSERT dbo.role_template(hotel_id,template_code,template_name,card_type,
          room_scope_text,room_scope_json,allowed_ops,need_approval,is_builtin,status)
         VALUES(@hotelId,@code,@name,@cardType,@scopeText,@scopeJson,@allowedOps,@needApproval,0,N'active');
        SET @newId=SCOPE_IDENTITY();
        INSERT dbo.audit_log(hotel_id,actor_credential_id,actor_staff_no,action,target_type,target_id,
          request_id,result,error_reason,detail_json)
         VALUES(@hotelId,@credId,@staffNo,N'role_template.create',N'role_template',CONVERT(NVARCHAR,@newId),
          CONVERT(NVARCHAR(36),NEWID()),N'success',NULL,
          (SELECT @code AS templateCode,@name AS templateName,@cardType AS cardType,
                  @allowedOps AS allowedOps,@needApproval AS needApproval FOR JSON PATH));
        SELECT N'created' AS outcome,@newId AS role_template_id;
       END;
       COMMIT;
      END TRY
      BEGIN CATCH
       IF @@TRANCOUNT>0 ROLLBACK;
       THROW;
      END CATCH;`,
      {hotelId: session.hotelId, code: templateCode, name: templateName, cardType: normalized.cardType,
       scopeText, scopeJson,
       allowedOps: JSON.stringify(normalized.allowedOps), needApproval: JSON.stringify(normalized.needApproval),
       credId: session.credentialId, staffNo: session.staffNo});

    if (结果.length !== 1) throw new RoleTemplateError('role_template_write_uncertain', 503);
    const 码 = String(结果[0]?.['outcome'] ?? '');
    if (码 === 'code_taken') throw new RoleTemplateError('template_code_taken', 409, 'templateCode');
    const id = Number(结果[0]?.['role_template_id']);
    if (码 !== 'created' || !Number.isSafeInteger(id) || id <= 0)
      throw new RoleTemplateError('role_template_write_uncertain', 503);
    return {roleTemplateId: id, templateCode, templateName, cardType: normalized.cardType,
      allowedOps: normalized.allowedOps, needApproval: normalized.needApproval,
      roomScopeText: scopeText, isBuiltin: false, status: 'active' as const};
  }

  /** 改权限边界 / 启停。只允许这四类字段，房间范围与时段不在本批（需要单独的时段校验）。 */
  async update(session: SessionContext, roleTemplateId: number, input: Record<string, unknown>) {
    await this.authorize(session);
    if (!Number.isSafeInteger(roleTemplateId) || roleTemplateId <= 0)
      throw new RoleTemplateError('invalid_fields', 400, 'roleTemplateId');
    for (const k of Object.keys(input)) {
      if (!修改必填.has(k) && !修改可选.has(k)) throw new RoleTemplateError('invalid_fields', 400, k);
    }
    if (input['confirmed'] !== true) throw new RoleTemplateError('confirmation_required', 400, 'confirmed');
    const 无改动 = !('allowedOps' in input) && !('needApproval' in input) && !('status' in input) && !('roomScopeText' in input);
    if (无改动) throw new RoleTemplateError('no_change_requested', 400);

    if ('status' in input && input['status'] !== 'active' && input['status'] !== 'inactive')
      throw new RoleTemplateError('invalid_fields', 400, 'status');

    const 现 = await this.templates.getTemplate(session.hotelId, roleTemplateId);
    /* 跨酒店取不到 → 与「不存在」同样给 404，不暴露别家店有没有这个 id。 */
    if (现 === null) throw new RoleTemplateError('role_template_not_found', 404);

    const allowedOps = 'allowedOps' in input ? 取字符串数组(input['allowedOps'], 'allowedOps') : 现.allowedOps;
    const needApproval = 'needApproval' in input ? 取字符串数组(input['needApproval'], 'needApproval') : 现.needApproval;
    const normalized = 规范化(现.cardType, allowedOps.map(String), needApproval.map(String));
    const status = 'status' in input ? String(input['status']) : 现.status;

    /* 防自锁：只在自己所属模板上判，别家模板怎么改都不影响本次会话。 */
    if (roleTemplateId === (await this.自己的模板(session))) {
      if (!(normalized.allowedOps as readonly string[]).includes(管理码)) throw new RoleTemplateError('would_lock_out_self', 409);
      if (status !== 'active') throw new RoleTemplateError('would_lock_out_self', 409);
    }

    let scopeText = 现.roomScopeText;
    let scopeJson = 现.roomScope === null ? null : serializeRoomScope(现.roomScope);
    if ('roomScopeText' in input) {
      if (input['roomScopeText'] === null) {
        scopeText = null; scopeJson = null;
      } else {
        if (typeof input['roomScopeText'] !== 'string')
          throw new RoleTemplateError('invalid_fields', 400, 'roomScopeText');
        const 原文 = input['roomScopeText'].trim();
        if (原文.length === 0) throw new RoleTemplateError('invalid_room_scope', 400, 'roomScopeText');
        let scope: RoomScopeSpec;
        try {
          scope = parseRoomScope(原文);
        } catch {
          throw new RoleTemplateError('invalid_room_scope', 400, 'roomScopeText');
        }
        scopeText = 原文; scopeJson = serializeRoomScope(scope);
      }
    }

    const 结果 = await this.db.query<Record<string, unknown>>(`
      SET XACT_ABORT ON;
      BEGIN TRY
       BEGIN TRANSACTION;
       IF NOT EXISTS(SELECT 1 FROM dbo.role_template WITH(UPDLOCK,HOLDLOCK)
                     WHERE hotel_id=@hotelId AND role_template_id=@id)
        SELECT N'not_found' AS outcome;
       ELSE BEGIN
        UPDATE dbo.role_template
           SET allowed_ops=@allowedOps,need_approval=@needApproval,status=@status,
               room_scope_text=@scopeText,room_scope_json=@scopeJson,updated_at=SYSUTCDATETIME()
         WHERE hotel_id=@hotelId AND role_template_id=@id;
        INSERT dbo.audit_log(hotel_id,actor_credential_id,actor_staff_no,action,target_type,target_id,
          request_id,result,error_reason,detail_json)
         VALUES(@hotelId,@credId,@staffNo,N'role_template.update',N'role_template',CONVERT(NVARCHAR,@id),
          CONVERT(NVARCHAR(36),NEWID()),N'success',NULL,
          (SELECT @allowedOps AS allowedOps,@needApproval AS needApproval,@status AS status FOR JSON PATH));
        SELECT N'updated' AS outcome;
       END;
       COMMIT;
      END TRY
      BEGIN CATCH
       IF @@TRANCOUNT>0 ROLLBACK;
       THROW;
      END CATCH;`,
      {hotelId: session.hotelId, id: roleTemplateId, status, scopeText, scopeJson,
       allowedOps: JSON.stringify(normalized.allowedOps), needApproval: JSON.stringify(normalized.needApproval),
       credId: session.credentialId, staffNo: session.staffNo});

    if (结果.length !== 1) throw new RoleTemplateError('role_template_write_uncertain', 503);
    const 码 = String(结果[0]?.['outcome'] ?? '');
    if (码 === 'not_found') throw new RoleTemplateError('role_template_not_found', 404);
    if (码 !== 'updated') throw new RoleTemplateError('role_template_write_uncertain', 503);
    return {roleTemplateId, allowedOps: normalized.allowedOps, needApproval: normalized.needApproval,
      status, roomScopeText: scopeText};
  }
}
