import {randomUUID} from 'node:crypto';
import type {QueryExecutor} from '../db/executor.ts';
import {validateStay} from '../domain/frontDesk.ts';

/** 内部持久化层；HTTP调用前必须检查员工/酒店/房间范围授权。事件与状态同事务。 */
export class FrontDeskRepository{
 private db:QueryExecutor;
 constructor(db:QueryExecutor){this.db=db;}
 async list(hotelId:number){
  return this.db.query(`SELECT r.room_id,r.room_no,r.room_status,f.floor_name,b.building_name,
    t.type_name,COALESCE(d.housekeeping,N'unknown') housekeeping,COALESCE(d.revision,0) revision,
    s.stay_id,s.guest_label,s.arrival_at,s.departure_at
   FROM dbo.room r JOIN dbo.floor f ON f.hotel_id=r.hotel_id AND f.floor_id=r.floor_id
   JOIN dbo.building b ON b.hotel_id=f.hotel_id AND b.building_id=f.building_id
   LEFT JOIN dbo.room_frontdesk d ON d.hotel_id=r.hotel_id AND d.room_id=r.room_id
   LEFT JOIN dbo.room_type t ON t.hotel_id=d.hotel_id AND t.room_type_id=d.room_type_id
   LEFT JOIN dbo.room_stay s ON s.hotel_id=r.hotel_id AND s.room_id=r.room_id AND s.checked_out_at IS NULL
   WHERE r.hotel_id=@hotelId ORDER BY b.building_name,f.level_no,r.room_no`,{hotelId});
 }
 /** 先按获准房间过滤再截取近期事件，不返回员工凭据或住客个人资料。 */
 async events(hotelId:number,roomIds:number[]){
  if(!Number.isSafeInteger(hotelId)||hotelId<=0||!roomIds.length||roomIds.some(id=>!Number.isSafeInteger(id)||id<=0))throw Error('invalid_event_scope');
  return this.db.query(`SELECT TOP (200) e.event_id,e.room_id,r.room_no,e.action,e.created_at
   FROM dbo.frontdesk_event e JOIN dbo.room r ON r.hotel_id=e.hotel_id AND r.room_id=e.room_id
   WHERE e.hotel_id=@hotelId AND e.room_id IN(SELECT TRY_CONVERT(BIGINT,[value]) FROM OPENJSON(@roomIds))
   ORDER BY e.created_at DESC,e.event_id DESC`,{hotelId,roomIds:JSON.stringify(roomIds)});
 }
 async transition(input:{hotelId:number;roomId:number;actorId:number;revision:number;action:'checkin'|'checkout'|'clean';stay?:{guestLabel:string;arrival:string;departure:string}}){
  for(const n of [input.hotelId,input.roomId,input.actorId])if(!Number.isSafeInteger(n)||n<=0)throw Error('invalid_identity');
  if(!Number.isSafeInteger(input.revision)||input.revision<0)throw Error('invalid_revision');
  if(!['checkin','checkout','clean'].includes(input.action))throw Error('invalid_action');
  const stay=input.action==='checkin'?validateStay(input.stay??{guestLabel:'',arrival:'',departure:''}):null;
  const eventId=randomUUID(),stayId=randomUUID();
  const rows=await this.db.query<{event_id:string}>(`
   SET XACT_ABORT ON;
   BEGIN TRY
    BEGIN TRANSACTION;
    DECLARE @status NVARCHAR(16),@clean NVARCHAR(16),@version INT,@active UNIQUEIDENTIFIER;
    SELECT @status=room_status FROM dbo.room WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId;
    IF @status IS NULL THROW 51000,'room_not_found',1;
    IF @status<>N'normal' THROW 51000,'room_unavailable',1;
    IF NOT EXISTS(SELECT 1 FROM dbo.room_frontdesk WHERE hotel_id=@hotelId AND room_id=@roomId)
      INSERT dbo.room_frontdesk(hotel_id,room_id) VALUES(@hotelId,@roomId);
    SELECT @clean=housekeeping,@version=revision FROM dbo.room_frontdesk WHERE hotel_id=@hotelId AND room_id=@roomId;
    IF @version<>@revision THROW 51000,'room_changed',1;
    SELECT @active=stay_id FROM dbo.room_stay WHERE hotel_id=@hotelId AND room_id=@roomId AND checked_out_at IS NULL;
    IF @action=N'checkin'
    BEGIN
     IF @active IS NOT NULL OR @clean<>N'clean' THROW 51000,'room_not_available',1;
     INSERT dbo.room_stay(stay_id,hotel_id,room_id,guest_label,arrival_at,departure_at)
      VALUES(@stayId,@hotelId,@roomId,@guestLabel,CONVERT(DATETIME2(3),@arrival,127),CONVERT(DATETIME2(3),@departure,127));
     SET @active=@stayId;
    END
    ELSE IF @action=N'checkout'
    BEGIN
     IF @active IS NULL THROW 51000,'room_not_occupied',1;
     UPDATE dbo.room_stay SET checked_out_at=SYSUTCDATETIME() WHERE stay_id=@active AND hotel_id=@hotelId AND room_id=@roomId;
     SET @clean=N'dirty';
    END
    ELSE IF @action=N'clean'
    BEGIN
     IF @active IS NOT NULL THROW 51000,'room_occupied',1;
     SET @clean=N'clean';
    END
    UPDATE dbo.room_frontdesk SET housekeeping=@clean,revision=revision+1,updated_at=SYSUTCDATETIME()
     WHERE hotel_id=@hotelId AND room_id=@roomId;
    INSERT dbo.frontdesk_event(event_id,hotel_id,room_id,actor_id,action,stay_id)
     VALUES(@eventId,@hotelId,@roomId,@actorId,@action,@active);
    COMMIT;
    SELECT @eventId event_id;
   END TRY
   BEGIN CATCH
    IF @@TRANCOUNT>0 ROLLBACK;
    THROW;
   END CATCH;`,{hotelId:input.hotelId,roomId:input.roomId,actorId:input.actorId,revision:input.revision,action:input.action,eventId,stayId,guestLabel:stay?.guestLabel??null,arrival:stay?.arrival??null,departure:stay?.departure??null});
  if(rows.length!==1)throw Error('frontdesk_result_uncertain');
  return {eventId:rows[0]!.event_id};
 }
 /**
  * 续住业务登记：只延长当前活跃入住的离店时刻。
  *
  * 与 transition 分开写而**不是**塞进 transition 的 action：续住没有「房间状态流转」，
  * 它改的是住客记录的离店时刻；混在一起会让 checkout/clean 的分支条件继续膨胀，
  * 也容易让人以为续住会改房态或清洁状态。
  *
  * 四条不可越过的边界（全部在同一条事务里用锁+条件保证，不靠调用方自觉）：
  *   1) 房间必须是 normal（维修/停用不许续）；
  *   2) 必须存在活跃入住（已退房不许续）；
  *   3) revision 必须与调用方看到的一致（防止基于过期房态覆盖别人刚做的改动）；
  *   4) 新离店必须**严格晚于**库里的旧离店（相等/缩短一律拒绝）。
  * 另外不动 guest_label、不动 arrival_at、不动 room_id —— 续住不是换人也不是换房。
  */
 async renew(input:{hotelId:number;roomId:number;actorId:number;revision:number;departure:string}){
  for(const n of [input.hotelId,input.roomId,input.actorId])if(!Number.isSafeInteger(n)||n<=0)throw Error('invalid_identity');
  if(!Number.isSafeInteger(input.revision)||input.revision<0)throw Error('invalid_revision');
  if(typeof input.departure!=='string'||!input.departure.trim())throw Error('invalid_renew_departure');
  const eventId=randomUUID();
  const rows=await this.db.query<{event_id:string}>(`
   SET XACT_ABORT ON;
   BEGIN TRY
    BEGIN TRANSACTION;
    DECLARE @status NVARCHAR(16),@version INT,@active UNIQUEIDENTIFIER,@old DATETIME2(3),@new DATETIME2(3);
    SELECT @status=room_status FROM dbo.room WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId;
    IF @status IS NULL THROW 51000,'room_not_found',1;
    IF @status<>N'normal' THROW 51000,'room_unavailable',1;
    SELECT @version=revision FROM dbo.room_frontdesk WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId;
    IF @version IS NULL THROW 51000,'frontdesk_not_initialized',1;
    IF @version<>@revision THROW 51000,'room_changed',1;
    SELECT @active=stay_id,@old=departure_at FROM dbo.room_stay WITH(UPDLOCK,HOLDLOCK)
     WHERE hotel_id=@hotelId AND room_id=@roomId AND checked_out_at IS NULL;
    IF @active IS NULL THROW 51000,'room_not_occupied',1;
    SET @new=CONVERT(DATETIME2(3),@departure,127);
    IF @new IS NULL THROW 51000,'invalid_renew_departure',1;
    IF @new<=@old THROW 51000,'renew_not_later',1;
    UPDATE dbo.room_stay SET departure_at=@new
     WHERE stay_id=@active AND hotel_id=@hotelId AND room_id=@roomId AND checked_out_at IS NULL;
    /* 房态只涨版本号：续住不改清洁状态，也不代表卡片权限有任何变化。 */
    UPDATE dbo.room_frontdesk SET revision=revision+1,updated_at=SYSUTCDATETIME()
     WHERE hotel_id=@hotelId AND room_id=@roomId;
    INSERT dbo.frontdesk_event(event_id,hotel_id,room_id,actor_id,action,stay_id)
     VALUES(@eventId,@hotelId,@roomId,@actorId,N'renew',@active);
    COMMIT;
    SELECT @eventId event_id;
   END TRY
   BEGIN CATCH
    IF @@TRANCOUNT>0 ROLLBACK;
    THROW;
   END CATCH;`,{hotelId:input.hotelId,roomId:input.roomId,actorId:input.actorId,revision:input.revision,departure:input.departure,eventId});
   if(rows.length!==1)throw Error('frontdesk_result_uncertain');
  return {eventId:rows[0]!.event_id};
 }
 /**
  * 换房：把**同一条**在住记录从原房移到目标房，原房转待清洁。
  *
  * 为什么不是一个 `transition(action='change_room')`：它的前置条件是「原房有在住 + 目标房空净」，
  * 同时改两间房的状态，塞进 transition 会让每个 action 的分支继续互相牵连。
  *
  * 边界（全部在同一条事务里用锁+条件保证）：
  *   1) 原房与目标房都必须 normal；
  *   2) 两边的 revision 都要与调用方看到的一致 —— 只校验原房会让「目标房刚被别人入住」漏过去；
  *   3) 原房必须有活跃入住，目标房必须没有；
  *   4) 目标房必须是 clean（脏房不能直接住人，清洁是独立动作）；
  *   5) 只改 `room_stay.room_id`：住客、到达时间、离店时刻一概不动 —— 换房不是换人或改期。
  * 两间房的锁按 room_id 升序拿，避免两个方向相反的换房互相死锁。
  */
 async changeRoom(input:{hotelId:number;roomId:number;targetRoomId:number;actorId:number;revision:number;targetRevision:number}){
  for(const n of [input.hotelId,input.roomId,input.targetRoomId,input.actorId])if(!Number.isSafeInteger(n)||n<=0)throw Error('invalid_identity');
  if(input.roomId===input.targetRoomId)throw Error('invalid_target_room');
  if(!Number.isSafeInteger(input.revision)||input.revision<0)throw Error('invalid_revision');
  if(!Number.isSafeInteger(input.targetRevision)||input.targetRevision<0)throw Error('invalid_revision');
  const eventId=randomUUID();
  const rows=await this.db.query<{event_id:string;stay_id:string}>(`
   SET XACT_ABORT ON;
   BEGIN TRY
    BEGIN TRANSACTION;
    DECLARE @first BIGINT,@second BIGINT,@s1 NVARCHAR(16),@s2 NVARCHAR(16);
    SELECT @first=CASE WHEN @roomId<@targetRoomId THEN @roomId ELSE @targetRoomId END,
           @second=CASE WHEN @roomId<@targetRoomId THEN @targetRoomId ELSE @roomId END;
    /* 固定顺序加锁：反方向的两次换房不会互相等成死锁。 */
    SELECT @s1=room_status FROM dbo.room WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@first;
    IF @s1 IS NULL THROW 51000,'room_not_found',1;
    SELECT @s2=room_status FROM dbo.room WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@second;
    IF @s2 IS NULL THROW 51000,'room_not_found',1;
    IF @s1<>N'normal' OR @s2<>N'normal' THROW 51000,'room_unavailable',1;
    IF NOT EXISTS(SELECT 1 FROM dbo.room_frontdesk WHERE hotel_id=@hotelId AND room_id=@roomId)
      INSERT dbo.room_frontdesk(hotel_id,room_id) VALUES(@hotelId,@roomId);
    IF NOT EXISTS(SELECT 1 FROM dbo.room_frontdesk WHERE hotel_id=@hotelId AND room_id=@targetRoomId)
      INSERT dbo.room_frontdesk(hotel_id,room_id) VALUES(@hotelId,@targetRoomId);
    DECLARE @srcVersion INT,@tgtVersion INT,@tgtClean NVARCHAR(16);
    SELECT @srcVersion=revision FROM dbo.room_frontdesk WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId;
    SELECT @tgtVersion=revision,@tgtClean=housekeeping FROM dbo.room_frontdesk WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@targetRoomId;
    IF @srcVersion<>@revision THROW 51000,'room_changed',1;
    IF @tgtVersion<>@targetRevision THROW 51000,'target_room_changed',1;
    DECLARE @active UNIQUEIDENTIFIER;
    SELECT @active=stay_id FROM dbo.room_stay WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId AND checked_out_at IS NULL;
    IF @active IS NULL THROW 51000,'room_not_occupied',1;
    IF EXISTS(SELECT 1 FROM dbo.room_stay WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@targetRoomId AND checked_out_at IS NULL)
      THROW 51000,'target_room_occupied',1;
    IF @tgtClean<>N'clean' THROW 51000,'target_room_not_clean',1;
    UPDATE dbo.room_stay SET room_id=@targetRoomId
     WHERE stay_id=@active AND hotel_id=@hotelId AND room_id=@roomId AND checked_out_at IS NULL;
    /* 原房转待清洁（住过人）；目标房只在住的记录变了，清洁状态保持 clean。 */
    UPDATE dbo.room_frontdesk SET housekeeping=N'dirty',revision=revision+1,updated_at=SYSUTCDATETIME()
     WHERE hotel_id=@hotelId AND room_id=@roomId;
    UPDATE dbo.room_frontdesk SET revision=revision+1,updated_at=SYSUTCDATETIME()
     WHERE hotel_id=@hotelId AND room_id=@targetRoomId;
    INSERT dbo.frontdesk_event(event_id,hotel_id,room_id,actor_id,action,stay_id)
     VALUES(@eventId,@hotelId,@roomId,@actorId,N'change_room',@active);
    COMMIT;
    SELECT @eventId event_id,@active stay_id;
   END TRY
   BEGIN CATCH
    IF @@TRANCOUNT>0 ROLLBACK;
    THROW;
   END CATCH;`,{hotelId:input.hotelId,roomId:input.roomId,targetRoomId:input.targetRoomId,actorId:input.actorId,revision:input.revision,targetRevision:input.targetRevision,eventId});
  if(rows.length!==1)throw Error('frontdesk_result_uncertain');
  return {eventId:rows[0]!.event_id};
 }
}
