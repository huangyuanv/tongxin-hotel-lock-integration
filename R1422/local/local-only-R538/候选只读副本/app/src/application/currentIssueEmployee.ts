import type {QueryExecutor} from '../db/executor.ts';
import type {SessionContext} from '../repositories/sessionRepository.ts';
import {RoomRepository} from '../repositories/roomRepository.ts';
import {RoleTemplateRepository} from '../repositories/roleTemplateRepository.ts';
import {authorizeRoomCardSnapshot} from './authorizeRoomCard.ts';
/** Trusted host-only lookup by already authenticated server session IDs.
 * This is not a login route or a bearer-token replacement; it never reads a token/hash/password.
 * A real synchronous revocation observer is still required separately for final dispatch. */
export function createCurrentIssueEmployee(db:QueryExecutor,clock:()=>number=Date.now,operation:'issue_card'|'extend_stay'='issue_card'){
 if(operation!=='issue_card'&&operation!=='extend_stay')throw Error('current-card-operation-invalid');
 const access={rooms:new RoomRepository(db),templates:new RoleTemplateRepository(db)};
 return async(input:{hotelId:number;actorId:number;sessionId:number;roomId:number})=>{
  const denied={authenticated:false as const};
  if(!input||![input.hotelId,input.actorId,input.sessionId,input.roomId].every(v=>Number.isSafeInteger(v)&&v>0))return denied;
  try{
   const rows=await db.query<Record<string,unknown>>(`SELECT s.session_id,s.hotel_id,s.credential_id,s.provider_id,s.expires_at,
    c.staff_no,c.staff_name,sec.must_change
    FROM dbo.staff_session s JOIN dbo.credential c ON c.hotel_id=s.hotel_id AND c.credential_id=s.credential_id
    JOIN dbo.hotel h ON h.hotel_id=s.hotel_id
    LEFT JOIN dbo.local_credential_secret sec ON sec.hotel_id=c.hotel_id AND sec.credential_id=c.credential_id
    WHERE s.session_id=@sessionId AND s.hotel_id=@hotelId AND s.credential_id=@actorId
    AND s.revoked_at IS NULL AND c.status=N'active' AND h.status=N'active';`,{sessionId:input.sessionId,hotelId:input.hotelId,actorId:input.actorId});
   if(rows.length!==1)return denied;
   const r=rows[0]!,rawExpiry=r['expires_at'],expiresAt=new Date(rawExpiry instanceof Date?rawExpiry.getTime():String(rawExpiry));
   if(!Number.isFinite(expiresAt.getTime())||expiresAt.getTime()<=clock())return denied;
   const mustChange=r['must_change'];
   if(mustChange!==false)return denied;
   const session:SessionContext={sessionId:input.sessionId,hotelId:input.hotelId,credentialId:input.actorId,
    staffNo:String(r['staff_no']),staffName:r['staff_name']==null?null:String(r['staff_name']),providerId:String(r['provider_id']),expiresAt,mustChangePassword:false};
   const [viewer,rooms]=await Promise.all([access.templates.getCredentialWithTemplate(input.hotelId,input.actorId),access.rooms.listRoomsByHotel(input.hotelId)]);
   const finalNow=clock();if(!Number.isSafeInteger(finalNow))return denied;

   if(!viewer)return denied;
   // validTo is inclusive in original permission; returned host expiresAt is exclusive.
   // A missing bound is allowed; a malformed supplied bound must never become infinity.
   const instant=(raw:string|null)=>{if(raw===null)return null;if(/^\d{4}-\d{2}-\d{2}/.test(raw)){const day=raw.slice(0,10),d=new Date(day+'T00:00:00Z');if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==day)throw Error('employee-validity-invalid');}const n=Date.parse(raw);if(!Number.isSafeInteger(n))throw Error('employee-validity-invalid');return n};
   for(const value of [viewer.credential,viewer.template]){const from=instant(value.validFrom),to=instant(value.validTo);if(from!==null&&to!==null&&from>to)return denied;if(from!==null&&finalNow<from||to!==null&&finalNow>to)return denied;}
   authorizeRoomCardSnapshot(viewer,rooms,session,input.roomId,new Date(finalNow),480,operation);
   const inclusiveEnd=(raw:string|null)=>{const n=instant(raw);if(n===null)return Infinity;if(!Number.isSafeInteger(n+1))throw Error('employee-validity-overflow');return n+1};
   const effectiveExpiresAt=Math.min(expiresAt.getTime(),inclusiveEnd(viewer.credential.validTo),inclusiveEnd(viewer.template.validTo));
   if(!Number.isSafeInteger(effectiveExpiresAt)||effectiveExpiresAt<=finalNow)return denied;
   return {authenticated:true as const,hotelId:input.hotelId,actorId:input.actorId,sessionId:input.sessionId,expiresAt:effectiveExpiresAt};
  }catch{return denied;}
 };
}

