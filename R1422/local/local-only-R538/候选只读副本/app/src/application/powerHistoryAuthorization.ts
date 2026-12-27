import type {QueryExecutor} from '../db/executor.ts';
import {RoomRepository} from '../repositories/roomRepository.ts';
import {RoleTemplateRepository} from '../repositories/roleTemplateRepository.ts';
import {evaluatePermission} from '../domain/permission.ts';
import {resolveEffectiveRoomScope,isRoomNoInScope} from '../domain/roomScope.ts';
/** Internal already-authenticated session IDs only. Re-read SQL on every check.
 * read_log retains its original role/time/approval rules; this room query additionally
 * intersects credential and template room scope (legacy read_log is tenant-only).
 * Business permission timezone is independent of the vendor month-boundary contract. */
export function createPowerHistoryAuthorization(db:QueryExecutor,{clock=Date.now,utcOffsetMinutes=480,operation='read_log'}:{clock?:()=>number;utcOffsetMinutes?:number;operation?:'read_log'|'read_device'}={}){
 if(operation!=='read_log'&&operation!=='read_device')throw Error('read-only-operation-required');
 const rooms=new RoomRepository(db),templates=new RoleTemplateRepository(db);
 return async(session:{hotelId:number;actorId:number;sessionId:number},roomId:number)=>{
  if(!session||![session.hotelId,session.actorId,session.sessionId,roomId].every(v=>Number.isSafeInteger(v)&&v>0))return false;
  try{
   const rows=await db.query<Record<string,unknown>>(`SELECT s.expires_at,sec.must_change
    FROM dbo.staff_session s JOIN dbo.credential c ON c.hotel_id=s.hotel_id AND c.credential_id=s.credential_id
    JOIN dbo.hotel h ON h.hotel_id=s.hotel_id
    LEFT JOIN dbo.local_credential_secret sec ON sec.hotel_id=c.hotel_id AND sec.credential_id=c.credential_id
    WHERE s.session_id=@sessionId AND s.hotel_id=@hotelId AND s.credential_id=@actorId
    AND s.revoked_at IS NULL AND c.status=N'active' AND h.status=N'active';`,session);
   if(rows.length!==1)return false;
   const row=rows[0]!,rawExpiry=row['expires_at'],expiresAt=new Date(rawExpiry instanceof Date?rawExpiry.getTime():String(rawExpiry)).getTime(),must=row['must_change'];
   if(!Number.isFinite(expiresAt)||expiresAt<=clock()||(must!=null&&must!==false&&must!==0&&must!=='0'))return false;
   const viewer=await templates.getCredentialWithTemplate(session.hotelId,session.actorId);
   const room=(await rooms.listRoomsByHotel(session.hotelId)).find(r=>r.roomId===roomId);
   if(!viewer||!room||viewer.credential.hotelId!==session.hotelId||viewer.template.hotelId!==session.hotelId||viewer.credential.credentialId!==session.actorId||viewer.credential.roleTemplateId!==viewer.template.roleTemplateId)return false;
   const at=new Date(clock()),decision=evaluatePermission({credential:viewer.credential,template:viewer.template,op:operation,roomNo:room.roomNo,at,utcOffsetMinutes});
   const scope=resolveEffectiveRoomScope(viewer.template.roomScope,viewer.credential.roomScope);
   return decision.allowed&&!decision.needsApproval&&(scope===null||isRoomNoInScope(scope,room.roomNo))&&expiresAt>clock();
  }catch{return false;}
 };
}
