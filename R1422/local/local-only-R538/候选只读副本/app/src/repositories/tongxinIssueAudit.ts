import {AuditRepository} from './auditRepository.ts';
import type {QueryExecutor} from '../db/executor.ts';
import type {SessionContext} from './sessionRepository.ts';
export type TongxinIssueAuditEvent={session:SessionContext;operationId:string;roomId:number;roomIds?:readonly number[];phase:'started'|'needs_review'|'failed';reason:string};
export type TongxinIssueAuditStatus={roomId:number;createdAt:string;state:'pending';source:'local-tongxin-issue-audit';verdict:'pending';reason:string;businessOutcome:'not-sent'|'vendor-rejected'|'business-accepted'|'unknown';businessAccepted:boolean;requestNotSent:boolean;cardMayBeModified:boolean;retryAllowed:false;physicalCardWrittenVerified:false;physicalDoorOpenedVerified:false};
/** No vendor/CardReview match is invented; audit alone never proves physical card contents. */
export async function readTongxinIssueAuditStatus(db:QueryExecutor,hotelId:number,actorId:number,operationId:string):Promise<TongxinIssueAuditStatus|null>{
 const rows=await db.query<{target_id:string;occurred_at:Date|string;action:string;reason:string|null}>(`SELECT TOP (3) a.target_id,a.occurred_at,a.action,JSON_VALUE(CASE WHEN ISJSON(a.detail_json)=1 THEN a.detail_json ELSE N'{}' END,'$.reason') reason
 FROM dbo.audit_log a WITH (HOLDLOCK) INNER JOIN dbo.room r ON r.hotel_id=a.hotel_id AND CONVERT(nvarchar(64),r.room_id)=a.target_id
 WHERE a.hotel_id=@hotelId AND a.actor_credential_id=@actorId AND a.request_id=@operationId
 AND a.target_type=N'room' AND a.action IN (N'card.issue_started',N'card.issue_failed',N'card.issue_needs_review')
 AND JSON_VALUE(CASE WHEN ISJSON(a.detail_json)=1 THEN a.detail_json ELSE N'{}' END,'$.vendor')=N'tongxin'
 ORDER BY a.audit_id DESC;`,{hotelId,actorId,operationId});
 const row=rows[0];if(!row)return null;
 if(rows.length>2||rows.at(-1)?.action!=='card.issue_started'||(rows.length===2&&(row.action==='card.issue_started'||row.target_id!==rows[1]?.target_id)))throw Error('issue-audit-ambiguous');
 const roomId=Number(row.target_id),at=new Date(row.occurred_at);
 if(!Number.isSafeInteger(roomId)||roomId<=0||Number.isNaN(at.getTime()))throw Error('invalid-product-issue-audit-row');
 const notSent=new Set(['product-issue-audit-unavailable-not-sent','context-changed-not-sent','issue-audit-unavailable-not-sent','issue-context-ended-not-sent','issue-plan-unavailable-not-sent','issue-plan-blocked-not-sent','issue-card-evidence-expired-not-sent','issue-private-data-unavailable-not-sent','issue-prewrite-scope-unverified-not-sent']);
 let reason='physical-result-unverified',businessOutcome:TongxinIssueAuditStatus['businessOutcome']='unknown';
 if(row.action==='card.issue_failed'&&typeof row.reason==='string'&&notSent.has(row.reason)){reason=row.reason;businessOutcome='not-sent'}
 else if(row.action==='card.issue_needs_review'&&row.reason==='issue-vendor-rejected-no-retry'){reason=row.reason;businessOutcome='vendor-rejected'}
 else if(row.action==='card.issue_needs_review'&&row.reason==='issue-business-accepted'){reason=row.reason;businessOutcome='business-accepted'}
 else if(row.action==='card.issue_needs_review'&&row.reason==='tongxin_result_unconfirmed_no_retry')reason=row.reason;
 return {roomId,createdAt:at.toISOString(),state:'pending',source:'local-tongxin-issue-audit',verdict:'pending',reason,businessOutcome,businessAccepted:businessOutcome==='business-accepted',requestNotSent:businessOutcome==='not-sent',cardMayBeModified:businessOutcome!=='not-sent',retryAllowed:false,physicalCardWrittenVerified:false,physicalDoorOpenedVerified:false};
}
/** Original-product audit bridge only; independent vendor intent audit remains mandatory in the host. */
export function createTongxinIssueAudit(db:QueryExecutor){
 const audit=new AuditRepository(db);
 return async(event:TongxinIssueAuditEvent)=>{
  if(!['started','needs_review','failed'].includes(event.phase)||!Number.isSafeInteger(event.roomId)||event.roomId<=0||
   !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(event.operationId))throw Error('invalid-tongxin-audit-context');
  const roomIds=event.roomIds??[event.roomId];
  if(!Array.isArray(roomIds)||roomIds.length<1||roomIds.length>4||roomIds.some(id=>!Number.isSafeInteger(id)||id<1)||new Set(roomIds).size!==roomIds.length||!roomIds.includes(event.roomId))throw Error('invalid-tongxin-audit-room-scope');
  await audit.write({hotelId:event.session.hotelId,actorCredentialId:event.session.credentialId,actorStaffNo:event.session.staffNo,
   actorProviderId:event.session.providerId,action:'card.issue_'+event.phase,targetType:'room',targetId:String(event.roomId),requestId:event.operationId,
   result:event.phase==='failed'?'failed':'success',errorReason:null,clientIp:null,
   detail:{vendor:'tongxin',localRoomIds:[...roomIds],phase:event.phase,reason:event.reason,physicalCardWrittenVerified:false,physicalDoorOpenedVerified:false}});
 };
}

