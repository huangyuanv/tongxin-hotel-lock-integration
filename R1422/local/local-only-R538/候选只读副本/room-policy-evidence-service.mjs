async function readConfirmedStayInTransaction(db,i){
 if(typeof db.transactionRef!=='symbol')throw Error('transaction-required')
 const rows=await db.query("SELECT l.detail_json,l.request_id FROM dbo.audit_log l WITH(HOLDLOCK) WHERE l.hotel_id=@hotelId AND l.actor_credential_id=@actorId AND l.action=N'card.policy_confirm' AND l.target_type=N'card-operation' AND l.target_id=@operationId AND l.result=N'success'",{hotelId:i.hotelId,actorId:i.actorId,operationId:i.operationId})
 if(!Array.isArray(rows)||rows.length!==1)throw Error('confirmation-ambiguous')
 const {detail_json,request_id}=rows[0],c=JSON.parse(detail_json)?.confirmation
 const keys=['hotelId','roomId','actorId','sessionId','operationId','localIssuerId']
 if(!c||c.schema!==1||c.policyRevision!==1||!request_id||typeof c.stayId!=='string'||!c.stayId||!Number.isSafeInteger(c.revision)||c.revision<1||keys.some(k=>i[k]==null||c[k]!==i[k])||JSON.stringify(confirmationDetail(i,c,request_id))!==detail_json)throw Error('confirmation-unverified')
 const id=Object.fromEntries(keys.map(k=>[k,i[k]]))
 return Object.freeze({...id,transactionRef:db.transactionRef,confirmed:true,stayId:c.stayId,revision:c.revision,policySnapshot:Object.freeze({...id,cardPolicyEvidenceRef:request_id,cardPolicyRevision:c.policyRevision})})
}
function confirmationDetail(i,stay,ref){
 return {evidenceRef:ref,confirmation:{schema:1,hotelId:i.hotelId,roomId:i.roomId,actorId:i.actorId,sessionId:i.sessionId,operationId:i.operationId,localIssuerId:i.localIssuerId,stayId:stay.stayId,revision:stay.revision,policyRevision:1}}
}
function baseline(row){
 const x=row?.frontdesk_revision,n=Number(x)
 if(!Number.isSafeInteger(n)||n<1||!(typeof x==='number'||typeof x==='string'&&String(n)===x)||!row.stay_id)throw Error('stay-unverified')
 return Object.freeze({stayId:row.stay_id,revision:n})
}
function sameStay(saved,row){
 const current=baseline(row)
 if(!saved)throw Error('stay-unverified')
 if(current.stayId!==saved.stayId||current.revision!==saved.revision)throw Error('stay-changed')
}
import {randomUUID} from 'node:crypto';
import {AuditRepository} from './app/src/repositories/auditRepository.ts';
import {authorizeRoomPolicyEvidence} from './room-policy-evidence-authorizer.mjs';
const pos=v=>Number.isSafeInteger(v)&&v>0,uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v),text=v=>typeof v==='string'&&v.trim()&&v.length<=256&&!/[\u0000-\u001f\u007f]/.test(v);
const exact=(o,ks)=>{if(!o||Object.getPrototypeOf(o)!==Object.prototype)throw Error();const ds=Object.getOwnPropertyDescriptors(o);if(Reflect.ownKeys(ds).length!==ks.length||ks.some(k=>!ds[k]||!Object.hasOwn(ds[k],'value')))throw Error();return Object.freeze(Object.fromEntries(ks.map(k=>[k,ds[k].value])));};
const identity=raw=>{const i=exact(raw,['hotelId','roomId','actorId','sessionId','operationId','localIssuerId']);if(!['hotelId','roomId','actorId','sessionId','localIssuerId'].every(k=>pos(i[k]))||!uuid(i.operationId))throw Error();return i;};
const one=r=>{if(!Array.isArray(r)||r.length!==1)throw Error();return r[0];};
const READ=`SELECT p.*,a.evidence_ref room_ref,a.local_device_id,a.vendor_room_id,a.vendor_tenant_ref,a.source_ref room_source,a.revision room_revision,a.confirmed_by_actor_id,a.revoked_at room_revoked,a.expires_at room_expiry,
 ra.action room_action,ra.target_type room_target_type,ra.target_id room_target,ra.request_id room_request,ra.result room_result,ra.hotel_id room_audit_hotel,ra.actor_credential_id room_audit_actor,
 pa.action policy_action,pa.target_type policy_target_type,pa.target_id policy_target,pa.request_id policy_request,pa.result policy_result,pa.hotel_id policy_audit_hotel,pa.actor_credential_id policy_audit_actor
 FROM dbo.tongxin_guest_card_policy p WITH(UPDLOCK,HOLDLOCK)
 JOIN dbo.tongxin_room_authority a WITH(UPDLOCK,HOLDLOCK) ON a.evidence_ref=p.room_evidence_ref AND a.hotel_id=p.hotel_id AND a.room_id=p.room_id
 JOIN dbo.audit_log ra WITH(HOLDLOCK) ON ra.audit_id=a.evidence_audit_id
 JOIN dbo.audit_log pa WITH(HOLDLOCK) ON pa.audit_id=p.evidence_audit_id
 WHERE p.hotel_id=@hotelId AND p.room_id=@roomId AND p.operation_id=@operationId;`;
// No default evidence source, transaction runner, frontend route or startup.
export function createRoomPolicyEvidenceService({enabled=false,runTransaction,readTrustedRoomEvidence,clock=Date.now,authorize=authorizeRoomPolicyEvidence}={}){
 if(enabled!==true||[runTransaction,readTrustedRoomEvidence,clock,authorize].some(f=>typeof f!=='function'))throw Error('room-policy-writer-disabled');
 let closed=false,last=0;const pending=new WeakMap(),seen=new Set(),committed=new Map();
 const now=()=>{const n=clock();if(closed||!pos(n)||n<last)throw Error();last=n;return n;};
 const observe=async i=>{const e=exact(await readTrustedRoomEvidence(i),['hotelId','roomId','localDeviceId','vendorRoomId','vendorTenantRef','sourceRef','revision','expiresAt']);if(e.hotelId!==i.hotelId||e.roomId!==i.roomId||!pos(e.localDeviceId)||!pos(e.revision)||!text(e.vendorRoomId)||!text(e.vendorTenantRef)||!uuid(e.sourceRef)||!Number.isSafeInteger(e.expiresAt)||e.expiresAt<=now())throw Error();return e;};
 const checkTx=async db=>{if(typeof db?.query!=='function'||typeof db.run!=='function'||typeof db.transactionRef!=='symbol')throw Error();const x=one(await db.query('SELECT @@TRANCOUNT transaction_count,XACT_STATE() transaction_state;'));if(x.transaction_count!==1||x.transaction_state!==1)throw Error();};
 const local=async(db,i,e)=>{
  const r=one(await db.query(`SELECT r.room_no,s.stay_id,s.departure_at,fd.revision frontdesk_revision FROM dbo.room r WITH(UPDLOCK,HOLDLOCK) JOIN dbo.room_frontdesk fd WITH(UPDLOCK,HOLDLOCK) ON fd.hotel_id=r.hotel_id AND fd.room_id=r.room_id
 JOIN dbo.device d WITH(UPDLOCK,HOLDLOCK) ON d.hotel_id=r.hotel_id AND d.room_id=r.room_id AND d.device_id=@localDeviceId
 JOIN dbo.room_stay s WITH(UPDLOCK,HOLDLOCK) ON s.hotel_id=r.hotel_id AND s.room_id=r.room_id AND s.checked_out_at IS NULL
 JOIN dbo.tongxin_hotel_issuer_registry ir WITH(UPDLOCK,HOLDLOCK) ON ir.hotel_id=r.hotel_id AND ir.local_issuer_id=@localIssuerId
 WHERE r.hotel_id=@hotelId AND r.room_id=@roomId AND r.room_status=N'normal' AND ir.vendor_tenant_ref=@vendorTenantRef;`,{...i,localDeviceId:e.localDeviceId,vendorTenantRef:e.vendorTenantRef}));
  if(!text(r.room_no)||!uuid(r.stay_id)||!Number.isFinite(new Date(r.departure_at).getTime())||new Date(r.departure_at).getTime()<=now())throw Error();return r;
 };
 const auth=async(db,i)=>{const a=await authorize(db,i,now);if(!a||!Number.isSafeInteger(a.expiresAt)||a.expiresAt<=now()||!text(a.staffNo)||!text(a.providerId)||typeof a.assertCurrent!=='function')throw Error();a.assertCurrent();return a;};
 const checkedId=v=>pos(v)?v:typeof v==="string"&&/^[1-9][0-9]*$/.test(v)&&pos(Number(v))?Number(v):null;const audit=async(db,i,a,ref,action,targetType,targetId,original)=>{
  await new AuditRepository(db).write({hotelId:i.hotelId,actorCredentialId:i.actorId,actorStaffNo:a.staffNo,actorProviderId:a.providerId,action,targetType,targetId,requestId:ref,result:'success',errorReason:null,clientIp:null,detail:original?confirmationDetail(i,original,ref):{evidenceRef:ref}});
  const r=one(await db.query('SELECT audit_id,action,target_type,target_id,result,hotel_id,actor_credential_id FROM dbo.audit_log WITH(UPDLOCK,HOLDLOCK) WHERE request_id=@ref;',{ref}));
  if(!checkedId(r.audit_id)||r.action!==action||r.target_type!==targetType||r.target_id!==targetId||r.result!=='success'||Number(r.hotel_id)!==i.hotelId||Number(r.actor_credential_id)!==i.actorId)throw Error();return checkedId(r.audit_id);
 };
 const persisted=async(db,i,e)=>{const r=one(await db.query(READ,i));
  if(Number(r.hotel_id)!==i.hotelId||Number(r.room_id)!==i.roomId||Number(r.actor_id)!==i.actorId||Number(r.session_id)!==i.sessionId||Number(r.local_issuer_id)!==i.localIssuerId||r.operation_id!==i.operationId||r.revoked_at!==null||r.room_revoked!==null||r.source_ref!==e.sourceRef||r.room_source!==e.sourceRef||Number(r.room_revision)!==e.revision||Number(r.confirmed_by_actor_id)!==i.actorId||Number(r.local_device_id)!==e.localDeviceId||r.vendor_room_id!==e.vendorRoomId||r.vendor_tenant_ref!==e.vendorTenantRef||!uuid(r.room_ref)||!uuid(r.evidence_ref)||!pos(Number(r.revision))||r.policy_kind!=='new-guest-offline-issue'||![true,1].includes(r.authorized)||!text(r.key_name))throw Error();
  const expiry=Math.min(new Date(r.expires_at).getTime(),new Date(r.room_expiry).getTime(),e.expiresAt);if(!Number.isSafeInteger(expiry)||expiry<=now())throw Error();
  for(const [prefix,action,type,target,ref]of [['room','room.authority_confirm','room',String(i.roomId),r.room_ref],['policy','card.policy_confirm','card-operation',i.operationId,r.evidence_ref]])if(r[prefix+'_action']!==action||r[prefix+'_target_type']!==type||r[prefix+'_target']!==target||r[prefix+'_request']!==ref||r[prefix+'_result']!=='success'||Number(r[prefix+'_audit_hotel'])!==i.hotelId||Number(r[prefix+'_audit_actor'])!==i.actorId)throw Error();
  return {r,evidence:Object.freeze({...i,roomEvidenceRef:r.room_ref,policyEvidenceRef:r.evidence_ref,sourceRef:e.sourceRef,revision:e.revision,expiresAt:expiry,confirmed:true})};
 };
 return Object.freeze({
  close(){closed=true;committed.clear();},
  async prepare(raw){const i=identity(raw);now();if(seen.has(i.operationId))throw Error('evidence-operation-already-attempted');seen.add(i.operationId);const e=await observe(i);const handle=Object.freeze({});const originalStay=await runTransaction(async db=>{await checkTx(db);const actor=await auth(db,i);const saved=baseline(await local(db,i,e));actor.assertCurrent();return saved},()=>{now()});pending.set(handle,{i,e,originalStay,expiresAt:Math.min(e.expiresAt,now()+120000)});return Object.freeze({handle,roomId:i.roomId,localDeviceId:e.localDeviceId,expiresAt:pending.get(handle).expiresAt,requiresConfirmation:'CONFIRM_ROOM_LOCK_AND_SINGLE_GUEST_POLICY',executionEnabled:false});},
  async confirm(handle,confirmation){const held=pending.get(handle);pending.delete(handle);if(!held||confirmation!=='CONFIRM_ROOM_LOCK_AND_SINGLE_GUEST_POLICY'||held.expiresAt<=now())throw Error('evidence-confirmation-required');const {i,e}=held;let commitExpiry=0,commitGuard;
   const result=await runTransaction(async db=>{await checkTx(db);const a=await auth(db,i),l=await local(db,i,e);sameStay(held.originalStay,l);if(JSON.stringify(await observe(i))!==JSON.stringify(e))throw Error();
    const expiresAt=Math.min(held.expiresAt,a.expiresAt,new Date(l.departure_at).getTime()),roomRef=randomUUID(),policyRef=randomUUID();if(expiresAt<=now())throw Error();
    const roomAudit=await audit(db,i,a,roomRef,'room.authority_confirm','room',String(i.roomId));
    const policyAudit=await audit(db,i,a,policyRef,'card.policy_confirm','card-operation',i.operationId,held.originalStay);
    const p={...i,...e,roomRef,policyRef,roomAudit,policyAudit,stayId:l.stay_id,keyName:l.room_no+'住客卡',expiry:new Date(expiresAt)};
    await db.run(`INSERT dbo.tongxin_room_authority(evidence_ref,hotel_id,room_id,local_device_id,vendor_room_id,vendor_tenant_ref,source_ref,revision,confirmed_by_actor_id,confirmation_kind,evidence_audit_id,expires_at)
 VALUES(@roomRef,@hotelId,@roomId,@localDeviceId,@vendorRoomId,@vendorTenantRef,@sourceRef,@revision,@actorId,N'authorized-room-list-and-lock-evidence',@roomAudit,@expiry);
 INSERT dbo.tongxin_guest_card_policy(evidence_ref,hotel_id,room_id,actor_id,session_id,operation_id,local_issuer_id,stay_id,room_evidence_ref,source_ref,revision,policy_kind,authorized,key_name,expires_at,evidence_audit_id)
 VALUES(@policyRef,@hotelId,@roomId,@actorId,@sessionId,@operationId,@localIssuerId,@stayId,@roomRef,@sourceRef,1,N'new-guest-offline-issue',1,@keyName,@expiry,@policyAudit);`,p);
    const stored=await persisted(db,i,e);if(stored.r.room_ref!==roomRef||stored.r.evidence_ref!==policyRef||stored.r.stay_id!==l.stay_id||stored.r.key_name!==p.keyName||stored.evidence.expiresAt!==expiresAt)throw Error();
    const finalAuth=await auth(db,i);commitExpiry=Math.min(expiresAt,finalAuth.expiresAt);commitGuard=finalAuth.assertCurrent;if(JSON.stringify(await observe(i))!==JSON.stringify(e)||held.expiresAt<=now())throw Error();await checkTx(db);
    return Object.freeze({evidence:stored.evidence,observation:e});
   },()=>{if(commitExpiry<=now())throw Error();return commitGuard();});
   now();committed.set(i.operationId,result);return Object.freeze({saved:true,roomEvidenceRef:result.evidence.roomEvidenceRef,policyEvidenceRef:result.evidence.policyEvidenceRef,executionEnabled:false,automaticRetry:false});
  },
  async loadConfirmed(raw){const i=identity(raw);committed.delete(i.operationId);let commitExpiry=0,commitGuard;const loaded=await runTransaction(async db=>{await checkTx(db);const a=await auth(db,i),e=await observe(i),l=await local(db,i,e),p=await persisted(db,i,e);const original=await readConfirmedStayInTransaction(db,i);sameStay(original,l);if(original.policySnapshot.cardPolicyEvidenceRef!==p.r.evidence_ref||original.policySnapshot.cardPolicyRevision!==Number(p.r.revision))throw Error('policy-changed');if(p.r.stay_id!==l.stay_id||p.evidence.expiresAt>a.expiresAt)throw Error();const finalAuth=await auth(db,i);commitExpiry=Math.min(p.evidence.expiresAt,a.expiresAt,finalAuth.expiresAt);commitGuard=finalAuth.assertCurrent;if(JSON.stringify(await observe(i))!==JSON.stringify(e))throw Error();await checkTx(db);return {evidence:p.evidence,observation:e};},()=>{if(commitExpiry<=now())throw Error();return commitGuard();});now();committed.set(i.operationId,loaded);return Object.freeze({loaded:true,executionEnabled:false});},
  async resolveTrustedEvidence(raw){const i=identity(raw),c=committed.get(i.operationId);now();if(!c||Object.keys(i).some(k=>c.evidence[k]!==i[k])||c.evidence.expiresAt<=now()||JSON.stringify(await observe(i))!==JSON.stringify(c.observation))throw Error('durable-evidence-unavailable');if(committed.get(i.operationId)!==c||c.evidence.expiresAt<=now())throw Error('durable-evidence-unavailable');return c.evidence;},
  async revoke(raw,confirmation){const i=identity(raw);if(confirmation!=='REVOKE_SINGLE_ROOM_POLICY')throw Error();committed.delete(i.operationId);let revocationGuard;return runTransaction(async db=>{await checkTx(db);const a=await auth(db,i);await audit(db,i,a,randomUUID(),'card.policy_revoke','card-operation',i.operationId);
   await db.run(`UPDATE a SET revoked_at=@at FROM dbo.tongxin_room_authority a JOIN dbo.tongxin_guest_card_policy p ON p.room_evidence_ref=a.evidence_ref AND p.hotel_id=a.hotel_id WHERE p.hotel_id=@hotelId AND p.room_id=@roomId AND p.operation_id=@operationId AND p.actor_id=@actorId AND p.session_id=@sessionId;
 UPDATE dbo.tongxin_guest_card_policy SET revoked_at=@at WHERE hotel_id=@hotelId AND room_id=@roomId AND operation_id=@operationId AND actor_id=@actorId AND session_id=@sessionId;`,{...i,at:new Date(now())});
   const r=one(await db.query(READ,i));if(r.revoked_at==null||r.room_revoked==null)throw Error();revocationGuard=(await auth(db,i)).assertCurrent;await checkTx(db);return Object.freeze({revoked:true,executionEnabled:false});},()=>{now();return revocationGuard();});}
 });
}
