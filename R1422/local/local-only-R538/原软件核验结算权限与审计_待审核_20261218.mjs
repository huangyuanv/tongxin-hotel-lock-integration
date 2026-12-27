import {randomUUID,createHash} from 'node:crypto';
import {createCurrentIssueEmployee} from './候选只读副本/app/src/application/currentIssueEmployee.ts';
import {AuditRepository} from './候选只读副本/app/src/repositories/auditRepository.ts';
import {effectiveAuthorizationExpiry} from './员工SQL有效期限边界_待审核_20261218.mjs';
const one=rows=>{if(!Array.isArray(rows)||rows.length!==1)throw Error('exact-original-record-required');return rows[0]};
const hash=s=>createHash('sha256').update(s,'utf8').digest('hex');
// Server-owned adapters; no administrator override and no browser-provided authority.
export function createOriginalReconciliationAuthorization({transaction,assertCurrent,cancelDefinitionHash,clock=Date.now}={}){
 if(typeof transaction!=='function'||typeof assertCurrent!=='function'||!/^[a-f0-9]{64}$/i.test(cancelDefinitionHash??''))throw Error('reviewed-reconciliation-authorization-required');
 const expiries=new Map(),cancelAttempts=new Set(),key=i=>`${i.hotelId}:${i.actorId}:${i.sessionId}`;
 const guard=i=>{if(assertCurrent(i)!==undefined)throw Error('synchronous-current-guard-required');const expiry=expiries.get(key(i));if(expiry!==undefined&&clock()>=expiry)throw Error('original-authorization-expired-before-commit')};
 const assertPermission=async(db,i,phase)=>{
  if(!['readback','readback-persist','confirm-ended','cancel-unsent'].includes(phase))throw Error('unknown-reconciliation-phase');
  // Hold original identity/template authorization rows until this transaction ends.
  const row=one(await db.query(`SELECT c.credential_id,c.valid_to credential_valid_to,t.valid_to template_valid_to,s.expires_at FROM dbo.staff_session s WITH(UPDLOCK,HOLDLOCK) JOIN dbo.credential c WITH(UPDLOCK,HOLDLOCK) ON c.hotel_id=s.hotel_id AND c.credential_id=s.credential_id JOIN dbo.role_template t WITH(UPDLOCK,HOLDLOCK) ON t.hotel_id=c.hotel_id AND t.role_template_id=c.role_template_id WHERE s.hotel_id=@hotelId AND s.session_id=@sessionId AND s.credential_id=@actorId AND s.revoked_at IS NULL AND s.issued_at<=SYSUTCDATETIME() AND s.expires_at>SYSUTCDATETIME()`,i));
  expiries.set(key(i),effectiveAuthorizationExpiry({sessionExpiresAt:new Date(row.expires_at).getTime(),credentialValidTo:row.credential_valid_to,templateValidTo:row.template_valid_to,now:clock()}));
  if(Number(row.credential_id)!==i.actorId||(await createCurrentIssueEmployee(db,clock)(i)).authenticated!==true)throw Error('current-original-room-permission-required');guard(i);
 };
 const writeAudit=async(db,i,action,detail,requestId=randomUUID(),target={type:'tongxin-card-operation',id:i.operationId})=>{
  const r=one(await db.query(`SELECT c.staff_no,s.provider_id FROM dbo.staff_session s JOIN dbo.credential c ON c.hotel_id=s.hotel_id AND c.credential_id=s.credential_id WHERE s.hotel_id=@hotelId AND s.session_id=@sessionId AND s.credential_id=@actorId`,i));
  const repo=new AuditRepository(db);
  await repo.write({hotelId:i.hotelId,actorCredentialId:i.actorId,actorStaffNo:r.staff_no,actorProviderId:r.provider_id,action,targetType:target.type,targetId:target.id,requestId,result:'success',errorReason:null,clientIp:null,detail});
  const a=one((await repo.findByRequestId(requestId)).filter(a=>a.action===action&&a.targetType===target.type&&a.targetId===target.id&&(detail.readbackRef===undefined||a.detail?.readbackRef===detail.readbackRef)));
  if(!Number.isSafeInteger(a.auditId)||a.auditId<1)throw Error('audit-id-unverified');if(a.hotelId!==i.hotelId||a.actorCredentialId!==i.actorId||a.result!=='success')throw Error('same-transaction-audit-mismatch');
  return Object.freeze({transactionRef:db.transactionRef,auditId:a.auditId});
 };
 return Object.freeze({assertPermission,assertCurrent:guard,auditEnd:(db,i,e)=>writeAudit(db,i,'tongxin-readback-end-confirmed',{confirmationRef:e.confirmationRef,readbackRef:e.readbackRef},e.confirmationRef),
  auditReadback:(db,i,e)=>writeAudit(db,i,'card.issue_verified',{vendor:'tongxin',readbackRef:e.readbackRef,authorizationReadbackVerified:true,physicalDoorOpenedVerified:false,source:'private-manufacturer-v12-persisted-proof'},i.operationId,{type:'room',id:String(i.roomId)}),
  async cancelUnsent(identity,operationId,confirmation){
   if(confirmation!=='CANCEL_EXPLICITLY_UNSENT_OPERATION')throw Error('explicit-unsent-confirmation-required');
   const i=Object.freeze({...identity,operationId});
   const attempt=`${i.hotelId}:${operationId.toLowerCase()}`;
   if(cancelAttempts.has(attempt))throw Error('cancellation-outcome-requires-manual-reconciliation');
   cancelAttempts.add(attempt); // synchronous occupation before any transaction/network await
   try{return await transaction(async db=>{
    const def=one(await db.query(`SELECT OBJECT_DEFINITION(OBJECT_ID('dbo.tongxin_cancel_explicit_unsent_v1')) definition`));if(typeof def.definition!=='string'||hash(def.definition)!==cancelDefinitionHash.toLowerCase())throw Error('installed-cancellation-definition-mismatch');
    const r=one(await db.query(`SELECT room_id,actor_id FROM dbo.tongxin_card_dispatch_reservation WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND operation_id=@operationId AND active=1 AND state=N'reserved' AND send_claim_token IS NULL AND send_claimed_at IS NULL AND finished_at IS NULL`,i));
    if(Number(r.actor_id)!==i.actorId)throw Error('only-original-actor-may-cancel');
    const full=Object.freeze({...i,roomId:Number(r.room_id)});await assertPermission(db,full,'cancel-unsent');
    const audit=await writeAudit(db,full,'tongxin-cancel-unsent-authorized',{confirmation:'user-confirmed-cancel'}),cancelRef=randomUUID();
    const receipt=one(await db.query(`EXEC dbo.tongxin_cancel_explicit_unsent_v1 @HotelId=@hotelId,@OperationId=@operationId,@ActorId=@actorId,@SessionId=@sessionId,@CancelRef=@cancelRef,@AuthorizationAuditId=@auditId,@Reason=N'user-confirmed-cancel'`,{...i,cancelRef,auditId:audit.auditId}));
    if(receipt.cancel_ref?.toLowerCase()!==cancelRef.toLowerCase()||receipt.state!=='explicit-unsent-cancel-recorded-in-transaction')throw Error('cancellation-receipt-mismatch');
    const after=one(await db.query("SELECT active,send_claim_token,send_claimed_at FROM dbo.tongxin_card_dispatch_reservation WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND operation_id=@operationId AND actor_id=@actorId AND room_id=@roomId AND state=N'not_sent_revoked' AND close_verification_ref=@cancelRef AND closed_actor_id=@actorId AND finished_at IS NOT NULL",{...full,cancelRef}));
    if(![false,0].includes(after.active)||after.send_claim_token!==null||after.send_claimed_at!==null)throw Error('cancellation-release-unverified');
    guard(i);
    return Object.freeze({vendor:'tongxin',operationId,roomId:full.roomId,state:'explicitly-unsent-cancelled',cancelled:true,requestNotSent:true,cardMayBeModified:false,roomReleased:true,historyPreserved:true,automaticRetry:false});
   },()=>guard(i));}catch(error){if(error?.message==='transaction-rejected')cancelAttempts.delete(attempt);throw error;}
  }
 });
}
