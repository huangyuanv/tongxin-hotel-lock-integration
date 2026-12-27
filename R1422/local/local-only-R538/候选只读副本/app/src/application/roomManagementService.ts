import {evaluatePermission} from '../domain/permission.ts';
import {resolveEffectiveRoomScope} from '../domain/roomScope.ts';
import type {SessionContext} from '../repositories/sessionRepository.ts';
import type {RoomCardAccessSources} from './authorizeRoomCard.ts';
import type {QueryExecutor} from '../db/executor.ts';

export class RoomManagementError extends Error {
 readonly reason:string;readonly status:number;
 constructor(reason:string,status=400){super(reason);this.reason=reason;this.status=status;}
}
/** 编辑只接受这五个字段。与 create 同口径：未知字段一律按输入非法拒绝，
    不做「忽略多余字段」的宽松兜底——否则 roomStatus / hotelId 这类字段会被误以为生效（实际被静默丢弃）。 */
const EDIT_ALLOWED_KEYS:ReadonlySet<string>=new Set(['roomNo','floorId','originalRoomNo','originalFloorId','confirmed']);
export function parseNewRoom(input:Record<string,unknown>){
 if(Object.keys(input).some(k=>!['floorId','roomNo','confirmed'].includes(k))||input.confirmed!==true||!Number.isSafeInteger(input.floorId)||Number(input.floorId)<=0||typeof input.roomNo!=='string')throw new RoomManagementError('invalid_fields');
 const roomNo=input.roomNo.trim();
 if(!/^[1-9][0-9]{0,7}$/.test(roomNo)||roomNo.includes('4'))throw new RoomManagementError('invalid_room_number');
 return {floorId:Number(input.floorId),roomNo};
}
/** 房间建档只写本系统；不绑定门锁、不授予开门权限、不预设清洁可售。 */
export class RoomManagementService {
 private db:QueryExecutor;private templates:RoomCardAccessSources['templates'];private clock:()=>Date;
 constructor(db:QueryExecutor,templates:RoomCardAccessSources['templates'],clock:()=>Date=()=>new Date()){this.db=db;this.templates=templates;this.clock=clock;}
 async create(session:SessionContext,input:Record<string,unknown>){
  const room=parseNewRoom(input),now=this.clock();
  if(session.mustChangePassword||session.expiresAt.getTime()<=now.getTime())throw new RoomManagementError('session_not_ready',403);
  const viewer=await this.templates.getCredentialWithTemplate(session.hotelId,session.credentialId);
  if(!viewer||viewer.credential.hotelId!==session.hotelId||viewer.template.hotelId!==session.hotelId||viewer.credential.credentialId!==session.credentialId||viewer.credential.roleTemplateId!==viewer.template.roleTemplateId)throw new RoomManagementError('identity_mismatch',403);
  const decision=evaluatePermission({...viewer,op:'batch_set_room',roomNo:room.roomNo,at:now,utcOffsetMinutes:480});
  if(!decision.allowed)throw new RoomManagementError(decision.reason,403);
  if(decision.needsApproval)throw new RoomManagementError('approval_required',403);
  const credId=viewer.credential.credentialId,staffNo=viewer.credential.staffNo;
  const result=await this.db.query<{outcome:string;room_id?:number}>(`
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 -- 同酒店范围锁避免并发在不同楼层插入同名房间；同楼层另有数据库唯一键兜底。
 IF EXISTS(SELECT 1 FROM dbo.room WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_no=@roomNo)
  SELECT N'duplicate' AS outcome;
 ELSE IF NOT EXISTS(SELECT 1 FROM dbo.floor WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND floor_id=@floorId)
  SELECT N'floor_not_found' AS outcome;
 ELSE BEGIN
  -- 建档同样写业务审计（与 edit 同构：同事务、成功才写、detail 带新房号与楼层）。
  -- 报表口径：统计「建档次数」只数带 detail 的成功行；请求级条仅用于请求排障。
  DECLARE @newRoom BIGINT;
  DECLARE @created TABLE(room_id BIGINT);
  INSERT dbo.room(hotel_id,floor_id,room_no,room_status)
   OUTPUT INSERTED.room_id INTO @created(room_id)
   VALUES(@hotelId,@floorId,@roomNo,N'normal');
  SELECT @newRoom=room_id FROM @created;
  INSERT dbo.audit_log(hotel_id,actor_credential_id,actor_staff_no,action,target_type,target_id,request_id,result,error_reason,detail_json)
   VALUES(@hotelId,@credId,@staffNo,N'room.create',N'room',CONVERT(NVARCHAR,@newRoom),CONVERT(NVARCHAR(36),NEWID()),N'success',NULL,
    (SELECT @roomNo AS newRoomNo,@floorId AS newFloorId FOR JSON PATH));
  SELECT N'created' AS outcome,@newRoom AS room_id;
 END;
 COMMIT;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK;
 THROW;
END CATCH;`,{hotelId:session.hotelId,...room,credId,staffNo});
  if(result.length!==1)throw Error('invalid_room_create_result');
  if(result[0]!.outcome==='duplicate')throw new RoomManagementError('room_already_exists',409);
  if(result[0]!.outcome==='floor_not_found')throw new RoomManagementError('floor_not_found',404);
  const id=Number(result[0]!.room_id);
  if(result[0]!.outcome!=='created'||!Number.isSafeInteger(id)||id<=0)throw Error('invalid_room_create_result');
  return {roomId:id,roomNo:room.roomNo,floorId:room.floorId};
 }
 private async authorizeRoomType(session:SessionContext,roomId:number){
  if(!Number.isSafeInteger(roomId)||roomId<=0)throw new RoomManagementError('invalid_room_id');
  const now=this.clock();
  if(session.mustChangePassword||!Number.isFinite(session.expiresAt.getTime())||session.expiresAt.getTime()<=now.getTime())throw new RoomManagementError('session_not_ready',403);
  const viewer=await this.templates.getCredentialWithTemplate(session.hotelId,session.credentialId);
  if(!viewer||viewer.credential.hotelId!==session.hotelId||viewer.template.hotelId!==session.hotelId||viewer.credential.credentialId!==session.credentialId||viewer.credential.roleTemplateId!==viewer.template.roleTemplateId)throw new RoomManagementError('identity_mismatch',403);
  const room=await this.db.query<{roomId:number;roomNo:string}>(`SELECT room_id AS roomId,room_no AS roomNo FROM dbo.room WHERE hotel_id=@hotelId AND room_id=@roomId`,{hotelId:session.hotelId,roomId});
  if(room.length!==1||Number(room[0]!.roomId)!==roomId||typeof room[0]!.roomNo!=='string'||!room[0]!.roomNo.trim())throw new RoomManagementError('room_not_found',404);
  const decision=evaluatePermission({...viewer,op:'batch_set_room',roomNo:room[0]!.roomNo,at:this.clock(),utcOffsetMinutes:480});
  if(!decision.allowed)throw new RoomManagementError(decision.reason,403);
  if(decision.needsApproval)throw new RoomManagementError('approval_required',403);
  return {roomNo:room[0]!.roomNo,credentialId:viewer.credential.credentialId,staffNo:viewer.credential.staffNo};
 }
 /** Existing categories only. This is local room classification, never device or guest authorization. */
 async listRoomTypes(session:SessionContext,roomId:number){
  const authorized=await this.authorizeRoomType(session,roomId);
  const current=await this.db.query<{roomId:number;roomNo:string;roomStatus:string;revision:number;roomTypeId:number|null;hasActiveStay:number}>(`
   SELECT r.room_id AS roomId,r.room_no AS roomNo,r.room_status AS roomStatus,COALESCE(d.revision,0) AS revision,d.room_type_id AS roomTypeId,
    (SELECT COUNT(*) FROM dbo.room_stay s WHERE s.hotel_id=r.hotel_id AND s.room_id=r.room_id AND s.checked_out_at IS NULL) AS hasActiveStay
   FROM dbo.room r LEFT JOIN dbo.room_frontdesk d ON d.hotel_id=r.hotel_id AND d.room_id=r.room_id
   WHERE r.hotel_id=@hotelId AND r.room_id=@roomId`,{hotelId:session.hotelId,roomId});
  if(current.length!==1||Number(current[0]!.roomId)!==roomId||current[0]!.roomNo!==authorized.roomNo)throw new RoomManagementError('room_type_conflict',409);
  const row=current[0]!,revision=Number(row.revision),typeId=row.roomTypeId==null?null:Number(row.roomTypeId);
  if(!Number.isSafeInteger(revision)||revision<0||(typeId!==null&&(!Number.isSafeInteger(typeId)||typeId<=0))||!['normal','out_of_service','disabled'].includes(row.roomStatus)||!Number.isSafeInteger(Number(row.hasActiveStay))||Number(row.hasActiveStay)<0)throw Error('invalid_room_type_readback');
  const types=await this.db.query<{roomTypeId:number;name:string}>(`SELECT room_type_id AS roomTypeId,type_name AS name FROM dbo.room_type WHERE hotel_id=@hotelId ORDER BY type_name,room_type_id`,{hotelId:session.hotelId});
  const items=types.map(item=>({roomTypeId:Number(item.roomTypeId),name:item.name}));
  if(items.some(item=>!Number.isSafeInteger(item.roomTypeId)||item.roomTypeId<=0||typeof item.name!=='string'||!item.name.trim())||new Set(items.map(item=>item.roomTypeId)).size!==items.length||(typeId!==null&&!items.some(item=>item.roomTypeId===typeId)))throw Error('invalid_room_type_catalog');
  const writerAvailable=typeof (this.db as QueryExecutor & {executeRoomTypeBatch?:unknown}).executeRoomTypeBatch==='function';
  const assignable=writerAvailable&&row.roomStatus==='normal'&&Number(row.hasActiveStay)===0;
  return {roomId,roomNo:row.roomNo,revision,roomTypeId:typeId,roomTypeName:items.find(item=>item.roomTypeId===typeId)?.name??null,writerAvailable,assignable,blockReason:assignable?null:!writerAvailable?'房型可信写入能力尚未接入；当前仅可查看已有房型和当前分配，不能保存。':'本轮仅允许正常、无在住记录的房间分配房型；不改变入住或设备关系。',items};
 }
 async assignRoomType(session:SessionContext,roomId:number,input:Record<string,unknown>){
  if(Object.keys(input).some(key=>!['roomTypeId','revision','confirmed'].includes(key))||input.confirmed!==true||!Number.isSafeInteger(input.roomTypeId)||Number(input.roomTypeId)<=0||!Number.isSafeInteger(input.revision)||Number(input.revision)<0||Number(input.revision)>=2147483647)throw new RoomManagementError('invalid_fields');
  const port=this.db as QueryExecutor & {executeRoomTypeBatch?:(sql:string,params:Record<string,unknown>)=>Promise<{recordsets:unknown[][]}>};
  if(typeof port.executeRoomTypeBatch!=='function')throw new RoomManagementError('room_type_writer_not_configured',503);
  const roomTypeId=Number(input.roomTypeId),revision=Number(input.revision),authorized=await this.authorizeRoomType(session,roomId);
  const batch=await port.executeRoomTypeBatch(`
IF @@TRANCOUNT<>0 THROW 51000,'room-type-outer-transaction-rejected',1;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 DECLARE @outcome nvarchar(32)=N'updated',@actualNo nvarchar(32),@status nvarchar(16),@version int,@oldType bigint,@typeName nvarchar(64),@auditId bigint;
 SELECT @actualNo=room_no,@status=room_status FROM dbo.room WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId;
 IF @actualNo IS NULL SET @outcome=N'room_not_found';
 ELSE IF DATALENGTH(@actualNo)<>DATALENGTH(@authorizedRoomNo) OR CONVERT(varbinary(max),@actualNo)<>CONVERT(varbinary(max),@authorizedRoomNo) SET @outcome=N'room_type_conflict';
 ELSE IF @status<>N'normal' SET @outcome=N'room_unavailable';
 ELSE IF EXISTS(SELECT 1 FROM dbo.room_stay WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId AND checked_out_at IS NULL) SET @outcome=N'has_active_stay';
 IF @outcome=N'updated'
 BEGIN
  SELECT @typeName=type_name FROM dbo.room_type WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_type_id=@roomTypeId;
  IF @typeName IS NULL OR LEN(LTRIM(RTRIM(@typeName)))=0 SET @outcome=N'room_type_not_found';
 END;
 IF @outcome=N'updated'
 BEGIN
  IF NOT EXISTS(SELECT 1 FROM dbo.room_frontdesk WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId)
  BEGIN
   IF @revision<>0 SET @outcome=N'room_type_conflict';
   ELSE INSERT dbo.room_frontdesk(hotel_id,room_id) VALUES(@hotelId,@roomId);
  END;
  SELECT @version=revision,@oldType=room_type_id FROM dbo.room_frontdesk WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId;
  IF @version IS NULL OR @version<>@revision SET @outcome=N'room_type_conflict';
  ELSE IF @oldType=@roomTypeId SET @outcome=N'room_type_unchanged';
 END;
 IF @outcome=N'updated'
 BEGIN
  UPDATE dbo.room_frontdesk SET room_type_id=@roomTypeId,revision=revision+1,updated_at=SYSUTCDATETIME() WHERE hotel_id=@hotelId AND room_id=@roomId AND revision=@revision;
  IF @@ROWCOUNT<>1 THROW 51000,'room-type-update-unconfirmed',1;
  DECLARE @detail nvarchar(max)=(SELECT @oldType AS oldRoomTypeId,@roomTypeId AS newRoomTypeId,@revision AS oldRevision,@revision+1 AS newRevision FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
  DECLARE @written TABLE(audit_id bigint NOT NULL);
  INSERT dbo.audit_log(hotel_id,actor_credential_id,actor_staff_no,action,target_type,target_id,request_id,result,error_reason,detail_json)
   OUTPUT INSERTED.audit_id INTO @written(audit_id)
   VALUES(@hotelId,@actorId,@staffNo,N'room.type.assign',N'room',CONVERT(nvarchar(64),@roomId),CONVERT(nvarchar(36),NEWID()),N'success',NULL,@detail);
  IF (SELECT COUNT(*) FROM @written)<>1 THROW 51000,'room-type-audit-unconfirmed',1;
  SELECT @auditId=audit_id FROM @written;
  IF NOT EXISTS(SELECT 1 FROM dbo.audit_log WITH(UPDLOCK,HOLDLOCK) WHERE audit_id=@auditId AND hotel_id=@hotelId AND actor_credential_id=@actorId AND action=N'room.type.assign' AND target_type=N'room' AND target_id=CONVERT(nvarchar(64),@roomId) AND result=N'success' AND DATALENGTH(detail_json)=DATALENGTH(@detail) AND CONVERT(varbinary(max),detail_json)=CONVERT(varbinary(max),@detail)) THROW 51000,'room-type-audit-readback-unconfirmed',1;
  IF NOT EXISTS(SELECT 1 FROM dbo.room_frontdesk WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId AND room_type_id=@roomTypeId AND revision=@revision+1) THROW 51000,'room-type-readback-unconfirmed',1;
 END;
 COMMIT TRANSACTION;
 SELECT N'room-type-assignment-v1' AS receipt,@outcome AS outcome,@roomId AS roomId,@roomTypeId AS roomTypeId,@revision+1 AS revision,@typeName AS roomTypeName;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;`,{hotelId:session.hotelId,roomId,roomTypeId,revision,authorizedRoomNo:authorized.roomNo,actorId:authorized.credentialId,staffNo:authorized.staffNo});
  if(!batch||!Array.isArray(batch.recordsets)||batch.recordsets.length===0||batch.recordsets.some(set=>!Array.isArray(set)))throw Error('room_type_complete_recordsets_required');
  const result=batch.recordsets[batch.recordsets.length-1] as {receipt:string;outcome:string;roomId:number;roomTypeId:number;revision:number;roomTypeName:string}[];
  if(!result||result.length!==1||result[0]!.receipt!=='room-type-assignment-v1')throw Error('room_type_result_uncertain');
  const row=result[0]!;
  if(row.outcome!=='updated')throw new RoomManagementError(['room_not_found','room_type_not_found'].includes(row.outcome)?row.outcome:'room_type_conflict',['room_not_found','room_type_not_found'].includes(row.outcome)?404:409);
  if(Number(row.roomId)!==roomId||Number(row.roomTypeId)!==roomTypeId||Number(row.revision)!==revision+1||typeof row.roomTypeName!=='string'||!row.roomTypeName.trim())throw Error('room_type_result_uncertain');
  return {roomId,roomTypeId,revision:revision+1,roomTypeName:row.roomTypeName};
 }

 /** 楼层选项只读接口：复用建档的会话 / 身份 / 权限闸门，不绕过权限，也不把前端 approved 当审批。
     仅返回同酒店楼栋 / 楼层，列表本身不写库；权限缺失或房号越界均按拒绝处理。
     `roomNo` 可为空（批量建档要先列楼层才能生成房号），此时只对「范围不限」的账号放行 —— 见下方注释。 */
 async listFloors(session:SessionContext,roomNo:string){
  const now=this.clock();
  if(session.mustChangePassword||session.expiresAt.getTime()<=now.getTime())throw new RoomManagementError('session_not_ready',403);
  const viewer=await this.templates.getCredentialWithTemplate(session.hotelId,session.credentialId);
  if(!viewer||viewer.credential.hotelId!==session.hotelId||viewer.template.hotelId!==session.hotelId||viewer.credential.credentialId!==session.credentialId||viewer.credential.roleTemplateId!==viewer.template.roleTemplateId)throw new RoomManagementError('identity_mismatch',403);
  const decision=evaluatePermission({...viewer,op:'batch_set_room',roomNo:roomNo||null,at:now,utcOffsetMinutes:480});
  /* 不指明房号时（批量建档要先列楼层才能生成房号）会得到 `room_not_specified`：
     `batch_set_room` 是房间级操作，`evaluatePermission` 不允许空房号。
     这里**只对一种情况放行**：该账号的生效房间范围是「不限」。
     理由：楼层清单只有楼栋名与楼层号，不含房间、住客或占用信息，拿它生成房号是必须的输入；
     而范围受限的账号若也放行，等于把范围外楼层的楼层名一并给出去，且真正写入时又必然 403 ——
     那种「先让你填完再告诉你没权限」的体验比直接拒绝更糟。 */
  /* 审批要求先于「空房号特例」判：`evaluatePermission` 在 room_not_specified 那一路**不会**计算
     needsApproval（它第 465 行才拼返回值），所以 `decision.needsApproval` 在空房号时为 false，
     不能拿它当「不需要审批」的证据。这里单独按模板的 needApproval 原文再判一次，
     免得「需要审批」的账号靠空房号这条特例绕开审批。 */
  const 需审批 = viewer.template.needApproval.includes('batch_set_room');
  if(!decision.allowed&&!roomNo&&decision.reason==='room_not_specified'){
   if(需审批)throw new RoomManagementError('approval_required',403);
   const 范围=resolveEffectiveRoomScope(viewer.template.roomScope,viewer.credential.roomScope);
   if(范围!==null)throw new RoomManagementError(decision.reason,403);
  }else{
   if(!decision.allowed)throw new RoomManagementError(decision.reason,403);
   if(decision.needsApproval)throw new RoomManagementError('approval_required',403);
  }
  /* 指明房号时只回**该房号所属楼层**：楼层清单本身不含房间/住客信息，但一个只被授权 101 的账号
     没有理由看到整店（含范围外楼栋）的楼层名。空房号那条路已经按「范围不限」卡死，不会走到这里。
     面子上同时只回本房所在的那一层 —— 批量建档要从它拿 levelNo，多给的一层反而是干扰。 */
  if(roomNo){
   const 本房=await this.db.query<{floorId:number}>(`
    SELECT r.floor_id AS floorId FROM dbo.room r
    WHERE r.hotel_id=@hotelId AND r.room_no=@roomNo`,{hotelId:session.hotelId,roomNo});
   const 指定层=本房.length===1?Number(本房[0]!.floorId):null;
   const rows=await this.db.query<{floorId:number;levelNo:number;buildingName:string|null;floorName:string|null}>(`
    SELECT f.floor_id AS floorId,f.level_no AS levelNo,b.building_name AS buildingName,f.floor_name AS floorName
    FROM dbo.floor f INNER JOIN dbo.building b ON b.hotel_id=f.hotel_id AND b.building_id=f.building_id
    WHERE f.hotel_id=@hotelId AND f.floor_id=@floorId ORDER BY b.building_name,f.level_no`,
    {hotelId:session.hotelId,floorId:指定层});
   return rows.map(r=>({floorId:Number(r.floorId),levelNo:Number(r.levelNo),buildingName:r.buildingName==null?null:String(r.buildingName),floorName:r.floorName==null?null:String(r.floorName)}));
  }
  const rows=await this.db.query<{floorId:number;levelNo:number;buildingName:string|null;floorName:string|null}>(`
   SELECT f.floor_id AS floorId,f.level_no AS levelNo,b.building_name AS buildingName,f.floor_name AS floorName
   FROM dbo.floor f INNER JOIN dbo.building b ON b.hotel_id=f.hotel_id AND b.building_id=f.building_id
   WHERE f.hotel_id=@hotelId ORDER BY b.building_name,f.level_no`,{hotelId:session.hotelId});
  /* levelNo 是「按楼层生成房号」的唯一可信来源（房号前缀 = 楼层号）。让界面去猜
     `floorName` 里的数字，遇到「3层」「三层」「B1」就会静默生成错房号。 */
  return rows.map(r=>({floorId:Number(r.floorId),levelNo:Number(r.levelNo),buildingName:r.buildingName==null?null:String(r.buildingName),floorName:r.floorName==null?null:String(r.floorName)}));
 }
 /** 编辑前读取单房详情：校验租户归属，并判定是否因入住 / 设备绑定 / 厂商映射而不安全可改。
     不写库；不改状态。仅返回原值与可编辑标志，便于前端预填与就地说明原因。 */
 async getRoomForEdit(session:SessionContext,roomId:number){
  if(!Number.isSafeInteger(roomId)||roomId<=0)throw new RoomManagementError('invalid_room_id');
  const now=this.clock();
  if(session.mustChangePassword||session.expiresAt.getTime()<=now.getTime())throw new RoomManagementError('session_not_ready',403);
  const viewer=await this.templates.getCredentialWithTemplate(session.hotelId,session.credentialId);
  if(!viewer||viewer.credential.hotelId!==session.hotelId||viewer.template.hotelId!==session.hotelId||viewer.credential.credentialId!==session.credentialId||viewer.credential.roleTemplateId!==viewer.template.roleTemplateId)throw new RoomManagementError('identity_mismatch',403);
  const rows=await this.db.query<{roomId:number;roomNo:string;floorId:number;buildingName:string|null;floorName:string|null}>(`
   SELECT r.room_id AS roomId,r.room_no AS roomNo,r.floor_id AS floorId,b.building_name AS buildingName,f.floor_name AS floorName
   FROM dbo.room r INNER JOIN dbo.floor f ON f.hotel_id=r.hotel_id AND f.floor_id=r.floor_id
   INNER JOIN dbo.building b ON b.hotel_id=f.hotel_id AND b.building_id=f.building_id
   WHERE r.hotel_id=@hotelId AND r.room_id=@roomId`,{hotelId:session.hotelId,roomId});
  if(rows.length!==1)throw new RoomManagementError('room_not_found',404);
  const r=rows[0]!;
  if(Number(r.roomId)!==roomId)throw new RoomManagementError('room_not_found',404);
  const decision=evaluatePermission({...viewer,op:'batch_set_room',roomNo:String(r.roomNo),at:now,utcOffsetMinutes:480});
  if(!decision.allowed)throw new RoomManagementError(decision.reason,403);
  if(decision.needsApproval)throw new RoomManagementError('approval_required',403);
  const checks=await this.db.query<{hasActiveStay:number;hasDeviceBinding:number;hasVendorMapping:number}>(`
   SELECT
    (SELECT COUNT(*) FROM dbo.room_stay WHERE hotel_id=@hotelId AND room_id=@roomId AND checked_out_at IS NULL) AS hasActiveStay,
    (SELECT COUNT(*) FROM dbo.device WHERE hotel_id=@hotelId AND room_id=@roomId) AS hasDeviceBinding,
    (SELECT COUNT(*) FROM dbo.tthotel_room_mapping WHERE hotel_id=@hotelId AND room_id=@roomId) AS hasVendorMapping`,
   {hotelId:session.hotelId,roomId});
  const c=checks[0]!;
  const blocks:string[]=[];
  if(Number(c.hasActiveStay)>0)blocks.push('该房间有在住记录，编辑可能篡改入住与门锁关联，已拒绝。');
  if(Number(c.hasDeviceBinding)>0)blocks.push('该房间已绑定设备，编辑房号/楼层会破坏设备关联，已拒绝。');
  if(Number(c.hasVendorMapping)>0)blocks.push('该房间已有厂商门锁映射，编辑会破坏映射一致性，已拒绝。');
  return {roomId:Number(r.roomId),roomNo:String(r.roomNo),floorId:Number(r.floorId),
   buildingName:r.buildingName==null?null:String(r.buildingName),floorName:r.floorName==null?null:String(r.floorName),
   editable:blocks.length===0,blockReason:blocks.length?blocks.join(' '):null};
 }
 /** 单房房号 / 所属楼层编辑。复用建档的会话 / 身份 / 权限闸门与房号规则；保留房间 ID，不改 room_status / 清洁 / 入住 / 卡 / 锁。
     事务内 UPDLOCK 校验租户与并发原值（防止覆盖别人修改），再拒绝入住 / 设备绑定 / 厂商映射关联，最后 UPDLOCK 校验目标楼层与同酒店跨楼层重复，更新并写审计。 */
 async edit(session:SessionContext,roomId:number,input:Record<string,unknown>){
  if(!Number.isSafeInteger(roomId)||roomId<=0)throw new RoomManagementError('invalid_room_id');
  /* 白名单先于其余字段校验：只要带了未知字段就直接 invalid_fields，
     不让「房号格式错」之类更细的原因把契约问题盖掉。此处尚未碰库，因此不可能已执行 UPDATE。 */
  if(Object.keys(input).some(k=>!EDIT_ALLOWED_KEYS.has(k)))throw new RoomManagementError('invalid_fields');
  const roomNo=typeof input['roomNo']==='string'?input['roomNo'].trim():'';
  if(!/^[1-9][0-9]{0,7}$/.test(roomNo)||roomNo.includes('4'))throw new RoomManagementError('invalid_room_number');
  if(!Number.isSafeInteger(input['floorId'])||Number(input['floorId'])<=0)throw new RoomManagementError('invalid_fields');
  const floorId=Number(input['floorId']);
  const originalRoomNo=typeof input['originalRoomNo']==='string'?input['originalRoomNo'].trim():'';
  if(!/^[1-9][0-9]{0,7}$/.test(originalRoomNo)||originalRoomNo.includes('4'))throw new RoomManagementError('invalid_fields');
  if(!Number.isSafeInteger(input['originalFloorId'])||Number(input['originalFloorId'])<=0)throw new RoomManagementError('invalid_fields');
  const originalFloorId=Number(input['originalFloorId']);
  if(input['confirmed']!==true)throw new RoomManagementError('confirmation_required');
  const now=this.clock();
  if(session.mustChangePassword||session.expiresAt.getTime()<=now.getTime())throw new RoomManagementError('session_not_ready',403);
  const viewer=await this.templates.getCredentialWithTemplate(session.hotelId,session.credentialId);
  if(!viewer||viewer.credential.hotelId!==session.hotelId||viewer.template.hotelId!==session.hotelId||viewer.credential.credentialId!==session.credentialId||viewer.credential.roleTemplateId!==viewer.template.roleTemplateId)throw new RoomManagementError('identity_mismatch',403);
  // 授权作用的是「被编辑房间当前的房号」，而非提交的新房号；GET 与 PUT 必须对同一实际房间鉴权，不能只信客户端提交的新房号。
  // 该授权房号会再次传入事务，在「锁住房间后」复核：任何在鉴权读取与加锁之间发生的房号变更都会触发 edit_conflict，关闭 TOCTOU 竞态窗口。
  const cur=await this.db.query<{roomNo:string}>(`SELECT r.room_no AS roomNo FROM dbo.room r WHERE r.hotel_id=@hotelId AND r.room_id=@roomId`,{hotelId:session.hotelId,roomId});
  if(cur.length!==1)throw new RoomManagementError('room_not_found',404);
  const authorizedRoomNo=String(cur[0]!.roomNo);
  const decision=evaluatePermission({...viewer,op:'batch_set_room',roomNo:authorizedRoomNo,at:now,utcOffsetMinutes:480});
  if(!decision.allowed)throw new RoomManagementError(decision.reason,403);
  if(decision.needsApproval)throw new RoomManagementError('approval_required',403);
  const credId=viewer.credential.credentialId,staffNo=viewer.credential.staffNo;
  const result=await this.db.query<{outcome:string;room_id?:number}>(`
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 DECLARE @hid BIGINT,@curRoom NVARCHAR(32),@curFloor BIGINT;
 SELECT @hid=r.hotel_id,@curRoom=r.room_no,@curFloor=r.floor_id
  FROM dbo.room r WITH(UPDLOCK,HOLDLOCK) WHERE room_id=@roomId;
 IF @hid IS NULL OR @hid<>@hotelId SELECT N'room_not_found' AS outcome;
 ELSE IF @curRoom<>@authorizedRoomNo SELECT N'edit_conflict' AS outcome;
 ELSE IF @curRoom<>@originalRoomNo OR @curFloor<>@originalFloorId SELECT N'edit_conflict' AS outcome;
 ELSE IF EXISTS(SELECT 1 FROM dbo.room_stay WITH(HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId AND checked_out_at IS NULL) SELECT N'has_active_stay' AS outcome;
 ELSE IF EXISTS(SELECT 1 FROM dbo.device WITH(HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId) SELECT N'device_bound' AS outcome;
 ELSE IF EXISTS(SELECT 1 FROM dbo.tthotel_room_mapping WITH(HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId) SELECT N'vendor_mapped' AS outcome;
 ELSE IF NOT EXISTS(SELECT 1 FROM dbo.floor WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND floor_id=@floorId) SELECT N'floor_not_found' AS outcome;
 ELSE IF EXISTS(SELECT 1 FROM dbo.room WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND floor_id=@floorId AND room_no=@roomNo AND room_id<>@roomId) SELECT N'duplicate' AS outcome;
 ELSE BEGIN
  UPDATE dbo.room SET room_no=@roomNo,floor_id=@floorId WHERE room_id=@roomId AND hotel_id=@hotelId;
  INSERT dbo.audit_log(hotel_id,actor_credential_id,actor_staff_no,action,target_type,target_id,request_id,result,error_reason,detail_json)
   VALUES(@hotelId,@credId,@staffNo,N'room.edit',N'room',CONVERT(NVARCHAR,@roomId),CONVERT(NVARCHAR(36),NEWID()),N'success',NULL,
    (SELECT @curRoom AS oldRoomNo,@roomNo AS newRoomNo,@curFloor AS oldFloorId,@floorId AS newFloorId FOR JSON PATH));
  SELECT N'updated' AS outcome,@roomId AS room_id;
 END;
 COMMIT;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK;
 THROW;
END CATCH;`,{hotelId:session.hotelId,roomId,floorId,roomNo,originalRoomNo,originalFloorId,authorizedRoomNo,credId,staffNo});
  if(result.length!==1)throw Error('invalid_room_edit_result');
  const o=result[0]!.outcome;
  if(o==='room_not_found')throw new RoomManagementError('room_not_found',404);
  if(o==='edit_conflict')throw new RoomManagementError('edit_conflict',409);
  if(o==='has_active_stay')throw new RoomManagementError('room_in_use',409);
  if(o==='device_bound')throw new RoomManagementError('device_bound',409);
  if(o==='vendor_mapped')throw new RoomManagementError('vendor_mapped',409);
  if(o==='floor_not_found')throw new RoomManagementError('floor_not_found',404);
  if(o==='duplicate')throw new RoomManagementError('room_already_exists',409);
  const id=Number(result[0]!.room_id);
  if(o!=='updated'||!Number.isSafeInteger(id)||id<=0)throw Error('invalid_room_edit_result');
  return {roomId:id,roomNo,floorId};
 }
 /** 批量建房的硬上限。200 间一次提交在事务里锁太多行，也会让「一条不合法就整体回滚」
     这件事的代价变得不可控；超过就分批做，不偷偷截断。 */
 static readonly 批量上限=200;
 /** 批量输入的解析。与单房建档同一套房号规则（正整数、8 位内、不含 4），
     但**房号由调用方给出** —— 生成规则留在界面，服务端只做校验与原子写入，
     这样「按楼层+两位尾号生成」这类业务口径只有一处，不会和服务端各写一份走偏。 */
 private parseBatch(input:Record<string,unknown>){
  if(Object.keys(input).some(k=>!['items','confirmed'].includes(k)))throw new RoomManagementError('invalid_fields');
  if(input.confirmed!==true)throw new RoomManagementError('confirmation_required');
  const 原=input.items;
  if(!Array.isArray(原)||原.length===0)throw new RoomManagementError('invalid_fields');
  if(原.length>RoomManagementService.批量上限)throw new RoomManagementError('batch_too_large');
  const 见=new Set<string>(),项:{floorId:number;roomNo:string}[]=[];
  for(const raw of 原){
   if(raw===null||typeof raw!=='object'||Array.isArray(raw))throw new RoomManagementError('invalid_fields');
   const o=raw as Record<string,unknown>;
   if(Object.keys(o).some(k=>!['floorId','roomNo'].includes(k)))throw new RoomManagementError('invalid_fields');
   if(!Number.isSafeInteger(o.floorId)||Number(o.floorId)<=0)throw new RoomManagementError('invalid_fields');
   if(typeof o.roomNo!=='string')throw new RoomManagementError('invalid_fields');
   const roomNo=o.roomNo.trim();
   if(!/^[1-9][0-9]{0,7}$/.test(roomNo)||roomNo.includes('4'))throw new RoomManagementError('invalid_room_number');
   const floorId=Number(o.floorId);
   const 键=`${floorId}:${roomNo}`;
   /* 同批重复必须拒，不能「去重后继续」：调用方会以为两行都写了。 */
   if(见.has(键))throw new RoomManagementError('duplicate_in_batch');
   见.add(键);
   项.push({floorId,roomNo});
  }
  return 项;
 }
 /** 批量预演：只算「会新建 / 已存在 / 楼层不存在」，**不写库**。
     界面必须先跑这一步再让用户确认，否则「一次建 80 间」点下去才发现重号。 */
 async bulkPreview(session:SessionContext,items:unknown){
  if(!Array.isArray(items))throw new RoomManagementError('invalid_fields');
  const 项=this.parseBatch({items,confirmed:true});
  await this.闸门(session,项.map(x=>x.roomNo));
  const rows=await this.db.query<{roomNo:string;floorId:number;outcome:string}>(`
DECLARE @want TABLE(room_no NVARCHAR(32) NOT NULL,floor_id BIGINT NOT NULL);
INSERT @want(room_no,floor_id)
 SELECT j.roomNo,j.floorId FROM OPENJSON(@items) WITH(roomNo NVARCHAR(32) '$.roomNo',floorId BIGINT '$.floorId') AS j;
SELECT w.room_no AS roomNo,w.floor_id AS floorId,
  CASE WHEN NOT EXISTS(SELECT 1 FROM dbo.floor f WHERE f.hotel_id=@hotelId AND f.floor_id=w.floor_id) THEN N'floor_not_found'
       WHEN EXISTS(SELECT 1 FROM dbo.room r WHERE r.hotel_id=@hotelId AND r.floor_id=w.floor_id AND r.room_no=w.room_no) THEN N'exists'
       ELSE N'create' END AS outcome
FROM @want w ORDER BY w.floor_id,w.room_no;`,
   {hotelId:session.hotelId,items:JSON.stringify(项)});
  const 计={create:0,exists:0,floorNotFound:0};
  const out=rows.map(r=>{
   const o=String(r.outcome);
   if(o==='create')计.create++;else if(o==='exists')计.exists++;else 计.floorNotFound++;
   return {roomNo:String(r.roomNo),floorId:Number(r.floorId),outcome:o};
  });
  return {items:out,counts:计,total:out.length};
 }
 /** 批量写入：**要么全建、要么一间都不建**。
     有一条重号或楼层不存在就整批回滚 —— 半批建成是最难善后的状态：
     操作员看到失败会重试，而重试会把已经建好的那部分报成「已存在」。 */
 async bulkCreate(session:SessionContext,input:Record<string,unknown>){
  const 项=this.parseBatch(input);
  await this.闸门(session,项.map(x=>x.roomNo));
  const rows=await this.db.query<{roomNo:string;floorId:number;outcome:string;roomId?:number}>(`
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 DECLARE @want TABLE(room_no NVARCHAR(32) NOT NULL,floor_id BIGINT NOT NULL);
 INSERT @want(room_no,floor_id)
  SELECT j.roomNo,j.floorId FROM OPENJSON(@items) WITH(roomNo NVARCHAR(32) '$.roomNo',floorId BIGINT '$.floorId') AS j;
 DECLARE @bad TABLE(room_no NVARCHAR(32),floor_id BIGINT,outcome NVARCHAR(32));
 INSERT @bad(room_no,floor_id,outcome)
  SELECT w.room_no,w.floor_id,
    CASE WHEN NOT EXISTS(SELECT 1 FROM dbo.floor f WHERE f.hotel_id=@hotelId AND f.floor_id=w.floor_id) THEN N'floor_not_found'
         WHEN EXISTS(SELECT 1 FROM dbo.room r WHERE r.hotel_id=@hotelId AND r.floor_id=w.floor_id AND r.room_no=w.room_no) THEN N'exists'
         ELSE NULL END
  FROM @want w;
 IF EXISTS(SELECT 1 FROM @bad WHERE outcome IS NOT NULL)
 BEGIN
  SELECT room_no AS roomNo,floor_id AS floorId,outcome,NULL AS roomId FROM @bad WHERE outcome IS NOT NULL
   ORDER BY floor_id,room_no;
  ROLLBACK;
 END
 ELSE BEGIN
  DECLARE @new TABLE(room_id BIGINT,room_no NVARCHAR(32),floor_id BIGINT);
  INSERT dbo.room(hotel_id,floor_id,room_no,room_status)
   OUTPUT INSERTED.room_id,INSERTED.room_no,INSERTED.floor_id INTO @new
   SELECT @hotelId,w.floor_id,w.room_no,N'normal' FROM @want w;
  DECLARE @batch NVARCHAR(36)=CONVERT(NVARCHAR(36),NEWID());
  INSERT dbo.audit_log(hotel_id,actor_credential_id,actor_staff_no,action,target_type,target_id,
    request_id,result,error_reason,detail_json)
   SELECT @hotelId,@credId,@staffNo,N'room.create',N'room',CONVERT(NVARCHAR,n.room_id),@batch,N'success',NULL,
     (SELECT n.room_no AS newRoomNo,n.floor_id AS newFloorId FOR JSON PATH)
   FROM @new n;
  SELECT n.room_no AS roomNo,n.floor_id AS floorId,N'created' AS outcome,n.room_id AS roomId
   FROM @new n ORDER BY n.floor_id,n.room_no;
  COMMIT;
 END
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK;
 THROW;
END CATCH;`,
   {hotelId:session.hotelId,items:JSON.stringify(项),credId:session.credentialId,staffNo:session.staffNo});
  if(rows.length===0)throw new RoomManagementError('bulk_create_result_requires_review',503);
  if(rows.some(r=>String(r.outcome)!=='created')){
   const 冲突=rows.map(r=>({roomNo:String(r.roomNo),floorId:Number(r.floorId),outcome:String(r.outcome)}));
   const 码=String(冲突[0]!.outcome);
   /* 冲突明细随错误一起带出去：只说「失败」，操作员就得逐条比对哪一间重了。 */
   const err=new RoomManagementError(码==='exists'?'room_already_exists':码==='floor_not_found'?'floor_not_found':'bulk_conflict',码==='floor_not_found'?404:409);
   (err as unknown as {conflicts:unknown}).conflicts=冲突;
   throw err;
  }
  return {created:rows.map(r=>({roomId:Number(r.roomId),roomNo:String(r.roomNo),floorId:Number(r.floorId)})),count:rows.length};
 }
 /** 批量与单房共用同一套会话 / 身份 / 权限闸门。
     逐个房号判权，是因为岗位模板的房间范围可能只覆盖部分楼层：
     只判「批量操作码」而不判房号，等于让「只管 3 楼」的人建出 8 楼的房间。 */
 private async 闸门(session:SessionContext,roomNos:readonly string[]){
  const now=this.clock();
  if(session.mustChangePassword||session.expiresAt.getTime()<=now.getTime())throw new RoomManagementError('session_not_ready',403);
  const viewer=await this.templates.getCredentialWithTemplate(session.hotelId,session.credentialId);
  if(!viewer||viewer.credential.hotelId!==session.hotelId||viewer.template.hotelId!==session.hotelId||viewer.credential.credentialId!==session.credentialId||viewer.credential.roleTemplateId!==viewer.template.roleTemplateId)throw new RoomManagementError('identity_mismatch',403);
  for(const roomNo of roomNos){
   const decision=evaluatePermission({...viewer,op:'batch_set_room',roomNo,at:now,utcOffsetMinutes:480});
   if(!decision.allowed)throw new RoomManagementError(decision.reason,403);
   if(decision.needsApproval)throw new RoomManagementError('approval_required',403);
  }
 }
}
