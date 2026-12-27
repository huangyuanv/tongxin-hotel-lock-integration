/** 套房配置（公共大门 + 子房）。
 *
 * 这个服务只做三件事：读套房、组建套房、算某间房该能开哪几扇门。
 * 它**不写卡、不读卡、不碰门锁** —— 套房卡的写卡能力未证实，见 `SUITE_CARD_SUPPORT`。
 *
 * 组建时必须在一个事务里同时判四件事，缺一条就会留下脏结构：
 *   1) 公共门与全部子房都属于本酒店（不是靠路径猜）；
 *   2) 这些房间当前都不属于任何套房（子房靠主键、公共门靠唯一键，跨角色的情形靠这里查）；
 *   3) 公共门不在子房列表里；
 *   4) 这些房间没有在住记录 —— 有人的时候改授权集合，等于悄悄改了在住客人的开门范围。
 */
import {evaluatePermission} from '../domain/permission.ts';
import {
  SUITE_CARD_SUPPORT,
  SuiteError,
  authorizedDoorRooms,
  parseSuiteComposition,
} from '../domain/suite.ts';
import type {DoorAuthorization, SuiteRoomRef, SuiteView} from '../domain/suite.ts';
import type {SessionContext} from '../repositories/sessionRepository.ts';
import type {QueryExecutor} from '../db/executor.ts';
import type {RoleTemplateRepository} from '../repositories/roleTemplateRepository.ts';

export class SuiteService {
  private db: QueryExecutor;
  private templates: RoleTemplateRepository;
  private clock: () => Date;

  constructor(db: QueryExecutor, templates: RoleTemplateRepository, clock: () => Date = () => new Date()) {
    this.db = db;
    this.templates = templates;
    this.clock = clock;
  }

  /** 酒店级授权：套房结构影响的是「谁能开哪扇门」，不按单个房号限定。 */
  private async authorize(session: SessionContext): Promise<void> {
    const now = this.clock();
    if (session.mustChangePassword || session.expiresAt.getTime() <= now.getTime())
      throw new SuiteError('session_not_ready');
    const viewer = await this.templates.getCredentialWithTemplate(session.hotelId, session.credentialId);
    if (
      !viewer ||
      viewer.credential.hotelId !== session.hotelId ||
      viewer.template.hotelId !== session.hotelId ||
      viewer.credential.credentialId !== session.credentialId ||
      viewer.credential.roleTemplateId !== viewer.template.roleTemplateId
    )
      throw new SuiteError('identity_mismatch');
    const decision = evaluatePermission({
      ...viewer,
      op: 'manage_suite',
      roomNo: null,
      at: now,
      utcOffsetMinutes: 480,
    });
    if (!decision.allowed) throw new SuiteError(decision.reason as SuiteError['reason']);
    if (decision.needsApproval) throw new SuiteError('approval_required');
  }

  /** 本酒店全部房间（只取算授权集合需要的两列，不带住客与卡号） */
  async #rooms(hotelId: number): Promise<SuiteRoomRef[]> {
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT room_id,room_no FROM dbo.room WHERE hotel_id=@hotelId ORDER BY room_id`,
      { hotelId },
    );
    return rows.map((r) => ({ roomId: Number(r['room_id']), roomNo: String(r['room_no']) }));
  }

  async #suites(hotelId: number): Promise<SuiteView[]> {
    const 头 = await this.db.query<Record<string, unknown>>(`
      SELECT s.suite_id,s.suite_code,s.suite_name,s.status,s.public_room_id,
             p.room_no AS public_room_no
      FROM dbo.room_suite s
      LEFT JOIN dbo.room p ON p.hotel_id=s.hotel_id AND p.room_id=s.public_room_id
      WHERE s.hotel_id=@hotelId ORDER BY s.suite_code`, { hotelId });
    const 子 = await this.db.query<Record<string, unknown>>(`
      SELECT m.suite_id,m.room_id,r.room_no
      FROM dbo.room_suite_member m
      JOIN dbo.room r ON r.hotel_id=m.hotel_id AND r.room_id=m.room_id
      WHERE m.hotel_id=@hotelId ORDER BY m.room_id`, { hotelId });
    return 头.map((s) => {
      const suiteId = Number(s['suite_id']);
      return {
        suiteId,
        suiteCode: String(s['suite_code']),
        suiteName: String(s['suite_name']),
        publicRoom:
          s['public_room_no'] === null || s['public_room_no'] === undefined
            ? null
            : { roomId: Number(s['public_room_id']), roomNo: String(s['public_room_no']) },
        members: 子
          .filter((m) => Number(m['suite_id']) === suiteId)
          .map((m) => ({ roomId: Number(m['room_id']), roomNo: String(m['room_no']) })),
        status: String(s['status']) === 'active' ? ('active' as const) : ('disabled' as const),
      };
    });
  }

  /** 只读：套房清单 + 本批的卡支撑口径（界面据此决定要不要画「发套房卡」按钮）。 */
  async list(session: SessionContext) {
    await this.authorize(session);
    const [rooms, suites] = await Promise.all([this.#rooms(session.hotelId), this.#suites(session.hotelId)]);
    return { suites, roomCount: rooms.length, cardSupport: { ...SUITE_CARD_SUPPORT } };
  }

  /**
   * 某间房该能开哪几扇门。
   *
   * 这一步是**只读**的授权集合预览，不写卡。返回里的 `cardIssuance.supported=false`
   * 就是在说「门集合算得出来，但一卡多门写不出去」，别把它读成「已经能发套房卡」。
   */
  async authorization(session: SessionContext, roomId: number): Promise<DoorAuthorization> {
    await this.authorize(session);
    if (!Number.isSafeInteger(roomId) || roomId <= 0) throw new SuiteError('invalid_fields');
    const [rooms, suites] = await Promise.all([this.#rooms(session.hotelId), this.#suites(session.hotelId)]);
    const 计 = authorizedDoorRooms(roomId, rooms, suites);
    if (计 === null) throw new SuiteError('room_not_found', 404);
    return 计;
  }

  /** 组建套房。成功后返回套房 id 与成员，供界面直接回读。 */
  async compose(session: SessionContext, input: Record<string, unknown>) {
    await this.authorize(session);
    const 参 = parseSuiteComposition(input);
    const 全部 = 参.memberRoomIds.length + 1;

    /* 一次查清本酒店全部房间的三个状态位，再在内存里取本次要用到的那些。
       刻意不用 `IN (@m1..@m9)` 那种固定个数的参数写法：子房上限是 50，固定 9 个占位
       会让「10 个子房的套房」静默少检几间房，报出来的却是 room_not_found —— 最难查的那类错。 */
    const 全 = await this.db.query<Record<string, unknown>>(`
      SELECT r.room_id,
        CASE WHEN EXISTS(SELECT 1 FROM dbo.room_suite s WHERE s.hotel_id=r.hotel_id AND s.public_room_id=r.room_id) THEN 1 ELSE 0 END AS is_public,
        CASE WHEN EXISTS(SELECT 1 FROM dbo.room_suite_member m WHERE m.hotel_id=r.hotel_id AND m.room_id=r.room_id) THEN 1 ELSE 0 END AS is_member,
        CASE WHEN EXISTS(SELECT 1 FROM dbo.room_stay st WHERE st.hotel_id=r.hotel_id AND st.room_id=r.room_id AND st.checked_out_at IS NULL) THEN 1 ELSE 0 END AS in_use
      FROM dbo.room r WHERE r.hotel_id=@hotelId`,
      { hotelId: session.hotelId });
    const 要检 = new Set([参.publicRoomId, ...参.memberRoomIds]);
    const 检 = 全.filter((r) => 要检.has(Number(r['room_id'])));
    /* 数量对不上就是有房间不存在（这里的「不存在」包含「属于别家酒店」）。 */
    if (检.length !== 全部) throw new SuiteError('room_not_found', 404);
    if (检.some((r) => Number(r['in_use']) === 1)) throw new SuiteError('room_in_use', 409);
    if (检.some((r) => Number(r['is_public']) === 1 || Number(r['is_member']) === 1))
      throw new SuiteError('room_already_in_suite', 409);

    const 码 = await this.db.query<Record<string, unknown>>(
      `SELECT COUNT(*) c FROM dbo.room_suite WHERE hotel_id=@hotelId AND suite_code=@code`,
      { hotelId: session.hotelId, code: 参.suiteCode },
    );
    if (Number(码[0]?.['c']) !== 0) throw new SuiteError('suite_code_taken', 409);

    const 成员VALUES = 参.memberRoomIds.map((_, i) => `(@hotelId,@suiteId,@m${i + 1})`).join(',');
    const 成员参数: Record<string, unknown> = { hotelId: session.hotelId };
    参.memberRoomIds.forEach((id, i) => { 成员参数[`m${i + 1}`] = id; });
    const 结果 = await this.db.query<Record<string, unknown>>(`
      SET XACT_ABORT ON;
      BEGIN TRY
       BEGIN TRANSACTION;
       INSERT dbo.room_suite(hotel_id,suite_code,suite_name,public_room_id,status)
        VALUES(@hotelId,@code,@name,@publicId,N'active');
       DECLARE @suiteId BIGINT=SCOPE_IDENTITY();
       INSERT dbo.room_suite_member(hotel_id,suite_id,room_id) VALUES ${成员VALUES};
       COMMIT;
       SELECT @suiteId AS suite_id;
      END TRY
      BEGIN CATCH
       IF @@TRANCOUNT>0 ROLLBACK;
       THROW;
      END CATCH;`,
      { ...成员参数, code: 参.suiteCode, name: 参.suiteName, publicId: 参.publicRoomId },
    );

    const suiteId = Number(结果[0]?.['suite_id']);
    if (!Number.isSafeInteger(suiteId) || suiteId <= 0) throw new SuiteError('suite_write_uncertain', 503);
    return {
      suiteId,
      suiteCode: 参.suiteCode,
      suiteName: 参.suiteName,
      publicRoomId: 参.publicRoomId,
      memberRoomIds: 参.memberRoomIds,
    };
  }

  /**
   * 停用 / 重新启用套房。
   *
   * 停用**不删结构、不动房间、不碰在住、不写卡**，只把这条套房的 `status` 改成 `disabled`。
   * 效果是立刻退出授权计算：`authorizedDoorRooms()` 的两个分支都只认 `status==='active'`，
   * 所以停用后公共门那间房退回 `standalone`（只能开自己那扇门），子房也不再自动带上公共门。
   *
   * 为什么要有这个接口而不是「只能改库」：改库既不写审计，也绕过了操作码判定 ——
   * 那等于把「谁能改变开门范围」这件事交给会写 SQL 的人。
   */
  async setStatus(session: SessionContext, suiteId: number, input: Record<string, unknown>) {
    await this.authorize(session);
    if (!Number.isSafeInteger(suiteId) || suiteId <= 0)
      throw new SuiteError('invalid_fields', 400, 'suiteId');
    /* 白名单先于取值：带了未知键直接拒，别让「status 写错」把契约问题盖掉。 */
    const 多余 = Object.keys(input).find((k) => !['status', 'confirmed'].includes(k));
    if (多余 !== undefined) throw new SuiteError('invalid_fields', 400, 多余);
    if (input['confirmed'] !== true) throw new SuiteError('confirmation_required', 400, 'confirmed');
    const 目标 = input['status'];
    if (目标 !== 'active' && 目标 !== 'disabled') throw new SuiteError('invalid_fields', 400, 'status');

    const 结果 = await this.db.query<Record<string, unknown>>(`
      SET XACT_ABORT ON;
      BEGIN TRY
       BEGIN TRANSACTION;
       DECLARE @old NVARCHAR(16);
       SELECT @old=s.status FROM dbo.room_suite s WITH(UPDLOCK,HOLDLOCK)
        WHERE s.hotel_id=@hotelId AND s.suite_id=@suiteId;
       IF @old IS NULL
        SELECT N'suite_not_found' AS outcome,NULL AS old_status;
       ELSE IF @old=@status
        /* 已经是目标状态：不写库、不记审计，明确回报「没变」，
           免得界面把一次空操作显示成「已停用」。 */
        SELECT N'unchanged' AS outcome,@old AS old_status;
       ELSE BEGIN
        UPDATE dbo.room_suite SET status=@status WHERE hotel_id=@hotelId AND suite_id=@suiteId;
        INSERT dbo.audit_log(hotel_id,actor_credential_id,actor_staff_no,action,target_type,target_id,
          request_id,result,error_reason,detail_json)
         VALUES(@hotelId,@credId,@staffNo,N'suite.set_status',N'suite',CONVERT(NVARCHAR,@suiteId),
          CONVERT(NVARCHAR(36),NEWID()),N'success',NULL,
          (SELECT @old AS oldStatus,@status AS newStatus FOR JSON PATH));
        SELECT N'updated' AS outcome,@old AS old_status;
       END;
       COMMIT;
      END TRY
      BEGIN CATCH
       IF @@TRANCOUNT>0 ROLLBACK;
       THROW;
      END CATCH;`,
      { hotelId: session.hotelId, suiteId, status: 目标,
        credId: session.credentialId, staffNo: session.staffNo });

    if (结果.length !== 1) throw new SuiteError('suite_write_uncertain', 503);
    const 结果码 = String(结果[0]?.['outcome'] ?? '');
    if (结果码 === 'suite_not_found') throw new SuiteError('suite_not_found', 404);
    if (结果码 !== 'updated' && 结果码 !== 'unchanged') throw new SuiteError('suite_write_uncertain', 503);
    return {
      suiteId,
      status: 目标,
      previousStatus: String(结果[0]?.['old_status'] ?? '') as 'active' | 'disabled',
      changed: 结果码 === 'updated',
    };
  }
}
