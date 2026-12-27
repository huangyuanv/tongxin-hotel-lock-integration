import {randomUUID} from 'node:crypto';
import {AuditRepository} from './候选只读副本/app/src/repositories/auditRepository.ts';
import {authorizeRoomPolicyEvidence} from './候选只读副本/room-policy-evidence-authorizer.mjs';
const one=r=>{if(!Array.isArray(r)||r.length!==1)throw Error('one-prerequisite-row-required');return r[0]};
const key=i=>JSON.stringify([i.hotelId,i.roomId,i.actorId,i.sessionId,i.operationId,i.localIssuerId]);
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(x);
// Reuses the previously human-confirmed physical 101 mapping; does not claim a new
// door-opening test. Fresh RoomDetail MAC must equal that existing trusted mapping.
// Finalize MUST run in the reservation's own SERIALIZABLE transaction, before INSERT.
export function createOperationPrerequisitePersistence({hostFor,readConfirmedMapping,authorize=authorizeRoomPolicyEvidence,clock=Date.now}={}){
 if([hostFor,readConfirmedMapping,authorize,clock].some(f=>typeof f!=='function'))throw Error('private-prerequisite-ports-required');
 const deadlines=new WeakMap(),finalizing=new WeakSet(),pending=new Map(),owners=new WeakMap(),attempts=new Set();
 const current=p=>{p.host.assertScopeCurrent(p.i,p.scope);const t=clock();if(!Number.isSafeInteger(t)||t<=0||t>=(deadlines.get(p)??p.expiresAt))throw Error('prerequisite-expired');return p};
 const get=i=>{const p=pending.get(key(i));if(!p)throw Error('physical-confirmation-required');return current(p)};
 const audit=async(db,i,a,action,target,ref)=>{
  await new AuditRepository(db).write({hotelId:i.hotelId,actorCredentialId:i.actorId,actorStaffNo:a.staffNo,actorProviderId:a.providerId,action,targetType:'card-operation',targetId:i.operationId,requestId:ref,result:'success',errorReason:null,clientIp:null,detail:{operationId:i.operationId,roomId:i.roomId,sourceRef:target.sourceRef,nonceRef:target.nonceRef,semantics:'reuse-confirmed-physical-mapping-with-fresh-room-detail'}});
  return Number(one(await db.query("SELECT audit_id FROM dbo.audit_log WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND actor_credential_id=@actorId AND action=@action AND target_type=N'card-operation' AND target_id=@operationId AND request_id=@ref AND result=N'success';",{...i,action,ref})).audit_id);
 };
 return Object.freeze({
  async confirmCurrent({identity:i,handle,selectedLocalIssuerId}){
   if(!handle||typeof handle!=='object'||owners.has(handle)||pending.has(key(i))||selectedLocalIssuerId!==i.localIssuerId||!uuid(i.operationId))throw Error('same-operation-physical-handle-required');
   i=Object.freeze({...i});const operationKey=key(i);if(attempts.has(operationKey))throw Error('mapping-already-attempted');attempts.add(operationKey);owners.set(handle,null);const host=await hostFor(i),scope=await host.withScopeEvidence(i,s=>s);if(!Number.isSafeInteger(scope.expiresAt)||scope.expiresAt<=clock())throw Error('prerequisite-expired');const m=await readConfirmedMapping(i);host.assertScopeCurrent(i,scope);
   if(!Number.isSafeInteger(m?.revision)||m.revision<1||scope.issuerRevision!==m.revision||scope.vendorIssuerId!==m.vendorIssuerId||scope.deviceSeq!==m.deviceSeq)throw Error('registry-changed');if(m?.roomNo!=='101'||m.hotelId!==i.hotelId||m.roomId!==i.roomId||m.localIssuerId!==i.localIssuerId||m.localDeviceId!==scope.localDeviceId||m.vendorRoomId!==scope.vendorRoomId||typeof m.lockMac!=='string'||!/^[0-9a-f]{12}$/i.test(m.lockMac)||m.lockMac.toLowerCase()!==scope.roomDetailLockMac)throw Error('confirmed-physical-101-mapping-mismatch');
   const nonceRef=randomUUID(),p=Object.freeze({i:Object.freeze({...i}),handle,host,scope,physicalMac:m.lockMac.toLowerCase(),nonceRef,sourceRef:scope.detailSourceRef,expiresAt:scope.expiresAt});
   if(!Number.isSafeInteger(p.expiresAt)||p.expiresAt<=clock())throw Error('prerequisite-expired');owners.set(handle,p);pending.set(operationKey,p);
   return Object.freeze({operationId:i.operationId,localIssuerId:i.localIssuerId,localDeviceId:scope.localDeviceId,sourceRef:p.sourceRef,nonceRef});
  },
  reservationBinding(i){const p=get(i);return Object.freeze({sourceRef:p.sourceRef,nonceRef:p.nonceRef})},
  assertCurrent(i){current(get(i));return true},
  async finalizeInTransaction(db,i,snapshot,nonceRef){
   const p=get(i);if(p.nonceRef!==nonceRef||typeof db?.transactionRef!=='symbol')throw Error('same-operation-nonce-required');
   if(finalizing.has(p))throw Error('prerequisite-already-attempted-no-retry');finalizing.add(p);try{const tx=one(await db.query('SELECT @@TRANCOUNT n,XACT_STATE() s;'));if(tx.n!==1||tx.s!==1)throw Error('reservation-transaction-required');
   const auth=await authorize(db,i,clock);auth.assertCurrent();
   const a=snapshot.authorityBinding,o=snapshot.operation;
   if(o?.issuerRevision!==p.scope.issuerRevision)throw Error('registry-changed');if(a?.sourceRef!==p.sourceRef||a.localDeviceId!==p.scope.localDeviceId||o?.vendorRoomId!==p.scope.vendorRoomId||o.issuerRef!==p.scope.vendorIssuerId||['hotelId','roomId','actorId','sessionId','operationId'].some(k=>o[k]!==i[k])||!uuid(a.roomEvidenceRef)||!uuid(o.cardPolicyEvidenceRef))throw Error('same-operation-snapshot-required');
   one(await db.query(`SELECT p.evidence_ref FROM dbo.tongxin_guest_card_policy p WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.tongxin_room_authority r WITH(UPDLOCK,HOLDLOCK) ON r.evidence_ref=p.room_evidence_ref AND r.hotel_id=p.hotel_id AND r.room_id=p.room_id
    WHERE p.hotel_id=@hotelId AND p.room_id=@roomId AND p.actor_id=@actorId AND p.session_id=@sessionId AND p.operation_id=@operationId AND p.local_issuer_id=@localIssuerId
    AND p.source_ref=@sourceRef AND r.source_ref=@sourceRef AND p.evidence_ref=@policyRef AND r.evidence_ref=@roomRef AND p.revoked_at IS NULL AND r.revoked_at IS NULL;`,{...i,sourceRef:p.sourceRef,policyRef:o.cardPolicyEvidenceRef,roomRef:a.roomEvidenceRef}));
   const confirmedAt=clock(),observedAt=p.scope.observedAt,limits=[p.expiresAt,o.expiresAt,auth.expiresAt];if(![confirmedAt,observedAt,...limits].every(t=>Number.isSafeInteger(t)&&t>0&&t<=8640000000000000))throw Error("prerequisite-time-invalid");const expiry=Math.min(...limits);if(expiry<=confirmedAt||observedAt>confirmedAt)throw Error('prerequisite-expired');
   deadlines.set(p,expiry);current(p);const roomAudit=await audit(db,i,auth,'room.lock_confirmed_mapping_reuse',p,randomUUID()),selectionAudit=await audit(db,i,auth,'issuer.operation_selection_finalize',p,randomUUID());
   if(!Number.isSafeInteger(roomAudit)||roomAudit<1||!Number.isSafeInteger(selectionAudit)||selectionAudit<1||roomAudit===selectionAudit)throw Error('distinct-prerequisite-audits-required');
   const params={...i,confirmationRef:randomUUID(),sourceRef:p.sourceRef,nonceRef:p.nonceRef,localDeviceId:p.scope.localDeviceId,accountRef:p.scope.accountRef,vendorRoomId:p.scope.vendorRoomId,physicalMac:p.physicalMac,detailMac:p.scope.roomDetailLockMac,roomRef:a.roomEvidenceRef,roomAudit,selectionAudit,revision:p.scope.epoch+1,observed:new Date(observedAt),confirmed:new Date(confirmedAt),expiry:new Date(expiry)};
   await db.query(`INSERT dbo.tongxin_room_lock_confirmation(confirmation_ref,hotel_id,room_id,local_device_id,vendor_tenant_ref,vendor_room_id,physical_lock_mac,room_detail_lock_mac,actor_id,session_id,operation_id,nonce_ref,source_ref,room_evidence_ref,state,audit_id,revision,room_detail_observed_at,confirmed_at,expires_at)
    VALUES(@confirmationRef,@hotelId,@roomId,@localDeviceId,@accountRef,@vendorRoomId,@physicalMac,@detailMac,@actorId,@sessionId,@operationId,@nonceRef,@sourceRef,@roomRef,N'confirmed',@roomAudit,@revision,@observed,@confirmed,@expiry);
    INSERT dbo.tongxin_operation_issuer_selection(hotel_id,operation_id,room_id,actor_id,session_id,selected_local_issuer_id,audit_id,source_ref,nonce_ref,state,selected_at,finalized_at,expires_at)
    VALUES(@hotelId,@operationId,@roomId,@actorId,@sessionId,@localIssuerId,@selectionAudit,@sourceRef,@nonceRef,N'finalized',@confirmed,@confirmed,@expiry);`,params);
   const pair=one(await db.query("SELECT c.audit_id AS room_audit,s.audit_id AS selection_audit\nFROM dbo.tongxin_room_lock_confirmation c WITH(UPDLOCK,HOLDLOCK)\nJOIN dbo.tongxin_operation_issuer_selection s WITH(UPDLOCK,HOLDLOCK)\nON s.hotel_id=c.hotel_id AND s.operation_id=c.operation_id AND s.room_id=c.room_id\nAND s.actor_id=c.actor_id AND s.session_id=c.session_id AND s.source_ref=c.source_ref AND s.nonce_ref=c.nonce_ref\nJOIN dbo.audit_log r WITH(HOLDLOCK) ON r.audit_id=c.audit_id AND r.hotel_id=c.hotel_id AND r.actor_credential_id=c.actor_id\nJOIN dbo.audit_log a WITH(HOLDLOCK) ON a.audit_id=s.audit_id AND a.hotel_id=s.hotel_id AND a.actor_credential_id=s.actor_id\nWHERE c.hotel_id=@hotelId AND c.room_id=@roomId AND c.operation_id=@operationId AND c.actor_id=@actorId\nAND c.session_id=@sessionId AND c.confirmation_ref=@confirmationRef AND c.source_ref=@sourceRef AND c.nonce_ref=@nonceRef\nAND c.local_device_id=@localDeviceId AND c.room_evidence_ref=@roomRef AND s.selected_local_issuer_id=@localIssuerId\nAND c.vendor_tenant_ref=@accountRef AND c.vendor_room_id=@vendorRoomId AND c.physical_lock_mac=@physicalMac\nAND c.room_detail_lock_mac=@detailMac AND c.state=N'confirmed' AND s.state=N'finalized'\nAND c.expires_at>SYSUTCDATETIME() AND s.expires_at>SYSUTCDATETIME()\nAND r.target_id=@operationId AND a.target_id=@operationId AND r.target_type=N'card-operation' AND a.target_type=N'card-operation'\nAND r.action=N'room.lock_confirmed_mapping_reuse' AND a.action=N'issuer.operation_selection_finalize'\nAND r.result=N'success' AND a.result=N'success' AND r.audit_id=@roomAudit AND a.audit_id=@selectionAudit\r\n",params));
if(Number(pair.room_audit)!==roomAudit||Number(pair.selection_audit)!==selectionAudit)throw Error('pair-not-confirmed');
auth.assertCurrent();current(p);
   return Object.freeze({nonceRef:p.nonceRef,sourceRef:p.sourceRef,expiresAt:expiry});}catch(error){pending.delete(key(p.i));throw error}
  }
 });
}

