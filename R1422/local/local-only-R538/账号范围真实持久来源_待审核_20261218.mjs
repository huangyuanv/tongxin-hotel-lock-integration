import {randomUUID,createHash} from 'node:crypto';
import {AuditRepository} from './候选只读副本/app/src/repositories/auditRepository.ts';
import {authorizeRoomPolicyEvidence} from './候选只读副本/room-policy-evidence-authorizer.mjs';
const one=r=>{if(!Array.isArray(r)||r.length!==1)throw Error('account-scope-row-unconfirmed');return r[0]};
const keys=['hotelId','roomId','actorId','sessionId','operationId','localIssuerId'];
const capture=raw=>{const ds=raw&&Object.getOwnPropertyDescriptors(raw);if(!ds||Object.getPrototypeOf(raw)!==Object.prototype||Reflect.ownKeys(ds).length!==keys.length||keys.some(k=>!ds[k]||!Object.hasOwn(ds[k],'value')))throw Error('scope-invalid');const i=Object.freeze(Object.fromEntries(keys.map(k=>[k,ds[k].value])));if(keys.filter(k=>k!=='operationId').some(k=>!Number.isSafeInteger(i[k])||i[k]<1)||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(i.operationId))throw Error('scope-invalid');return i};
// Persists actual private account+issuer+single-room observations, not tenant IDs.
export function createAccountScopePersistence({runTransaction,hostFor,assertScope,clock=Date.now,authorize=authorizeRoomPolicyEvidence}={}){
 if([runTransaction,hostFor,assertScope,clock,authorize].some(f=>typeof f!=='function'))throw Error('account-scope-private-ports-required');
 const entries=new Map(),attempted=new Set();
 const verify=(i,e)=>{if(!keys.every(k=>i[k]===e.i[k]))throw Error('account-scope-owner-mismatch');e.host.assertScopeCurrent(i,e.scope);if(assertScope(i,e.scope)!==true)throw Error("issuer-scope-drift");const t=clock();if(!Number.isSafeInteger(t)||t<=0||t>=e.expiresAt)throw Error('account-scope-expired')};
 const ensure=async raw=>{
  const i=capture(raw),key=JSON.stringify([i.hotelId,i.operationId]);
  if(entries.has(key)){const e=entries.get(key);verify(i,e);return e}
  if(attempted.has(key))throw Error('account-scope-attempted-no-retry');attempted.add(key);
  const host=await hostFor(i);await host.getTrustedResponseSession(i);
  const scope=await host.withScopeEvidence(i,s=>s);host.assertScopeCurrent(i,scope);
  if(scope.manufacturerTenantIdVerified!==false||scope.scopeKind!=='authenticated-account-bound-issuer-single-room'||typeof scope.detailDigest!=='string'||!/^[0-9a-f]{64}$/i.test(scope.detailDigest))throw Error('private-account-scope-required');
  const bindingRef=randomUUID(),identityRef='local-account-issuer-sha256:'+createHash('sha256').update(JSON.stringify([scope.accountRef,scope.vendorIssuerId,scope.deviceSeq])).digest('hex');
  let authGuard=()=>{},deadline=0;const checkExpiry=()=>{if(assertScope(i,scope)!==true)throw Error("issuer-scope-drift");const at=clock();if(!Number.isSafeInteger(at)||at<=0||!Number.isSafeInteger(deadline)||at>=deadline)throw Error("account-scope-expired")};
  const saved=await runTransaction(async db=>{
   const auth=await authorize(db,i,clock);authGuard=auth.assertCurrent;
   const registered=one(await db.query(`SELECT r.vendor_tenant_ref,r.vendor_issuer_id,r.device_seq,r.revision FROM dbo.tongxin_hotel_issuer_registry r WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.device d WITH(UPDLOCK,HOLDLOCK) ON d.hotel_id=r.hotel_id AND d.device_id=r.local_issuer_id AND d.room_id IS NULL
    WHERE r.hotel_id=@hotelId AND r.local_issuer_id=@localIssuerId;`,i));
   if(!Number.isSafeInteger(scope.issuerRevision)||scope.issuerRevision<1||Number(registered.revision)!==scope.issuerRevision||registered.vendor_tenant_ref!==scope.accountRef||registered.vendor_issuer_id!==scope.vendorIssuerId||registered.device_seq!==scope.deviceSeq)throw Error('registered-account-issuer-mismatch');
   const target=one(await db.query('SELECT device_id FROM dbo.device WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId AND device_id=@localDeviceId;',{...i,localDeviceId:scope.localDeviceId}));
   if(Number(target.device_id)!==scope.localDeviceId)throw Error('mapped-room-device-mismatch');
   await new AuditRepository(db).write({hotelId:i.hotelId,actorCredentialId:i.actorId,actorStaffNo:auth.staffNo,actorProviderId:auth.providerId,action:'manufacturer.account_issuer_scope_confirm',targetType:'issuer',targetId:String(i.localIssuerId),requestId:bindingRef,result:'success',errorReason:null,clientIp:null,detail:{scopeKind:scope.scopeKind,manufacturerTenantIdVerified:false,operationId:i.operationId,roomId:i.roomId,detailSourceRef:scope.detailSourceRef,detailDigest:scope.detailDigest}});
   const audit=one(await db.query("SELECT audit_id FROM dbo.audit_log WITH(HOLDLOCK) WHERE hotel_id=@hotelId AND actor_credential_id=@actorId AND request_id=@bindingRef AND action=N'manufacturer.account_issuer_scope_confirm' AND target_type=N'issuer' AND target_id=@issuerTarget AND result=N'success';",{...i,bindingRef,issuerTarget:String(i.localIssuerId)}));
   const expiresAt=Math.min(scope.expiresAt,auth.expiresAt);deadline=expiresAt;checkExpiry();
   const bindingRevision=Number(one(await db.query('SELECT ISNULL(MAX(revision),0)+1 revision FROM dbo.tongxin_hotel_tenant_binding WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId;',i)).revision);if(!Number.isSafeInteger(bindingRevision)||bindingRevision<1)throw Error('account-binding-revision-invalid');
   const p={...i,bindingRef,accountRef:scope.accountRef,identityRef,sourceRef:scope.detailSourceRef,revision:bindingRevision,auditId:Number(audit.audit_id),observed:new Date(scope.observedAt),expires:new Date(expiresAt),vendorRoomId:scope.vendorRoomId,detailDigest:Buffer.from(scope.detailDigest,'hex')};
   checkExpiry();authGuard();await db.run(`INSERT dbo.tongxin_hotel_tenant_binding(binding_ref,hotel_id,vendor_tenant_ref,vendor_identity_ref,source_ref,revision,actor_id,session_id,audit_id,verified_at,expires_at)
    VALUES(@bindingRef,@hotelId,@accountRef,@identityRef,@sourceRef,@revision,@actorId,@sessionId,@auditId,@observed,@expires);
    INSERT dbo.tongxin_account_issuer_scope(binding_ref,hotel_id,room_id,operation_id,actor_id,session_id,local_issuer_id,scope_kind,manufacturer_tenant_id_verified,vendor_room_id,detail_source_ref,detail_digest,observed_at,expires_at)
    VALUES(@bindingRef,@hotelId,@roomId,@operationId,@actorId,@sessionId,@localIssuerId,N'authenticated-account-bound-issuer-single-room',0,@vendorRoomId,@sourceRef,@detailDigest,@observed,@expires);`,p);
   return Object.freeze({bindingRef,identityRef,expiresAt,bindingRevision});
  },()=>{host.assertScopeCurrent(i,scope);authGuard();checkExpiry()});
  const e=Object.freeze({i,host,scope,...saved});verify(i,e);entries.set(key,e);return e;
 };
 return Object.freeze({
  ensureForOperation:ensure,
  currentCommittedBinding(raw){const i=capture(raw),e=entries.get(JSON.stringify([i.hotelId,i.operationId]));if(!e)throw Error('committed-account-scope-required');verify(i,e);return Object.freeze({current:true,hotelId:i.hotelId,actorId:i.actorId,sessionId:i.sessionId,vendorIssuerId:e.scope.vendorIssuerId,deviceSeq:e.scope.deviceSeq,vendorTenantRef:e.scope.accountRef,expiresAt:e.expiresAt,revision:e.scope.epoch+1})},
  async readTrustedRoomEvidence(raw){const e=await ensure(raw),{i,scope}=e;e.host.assertScopeCurrent(i,scope);return Object.freeze({hotelId:i.hotelId,roomId:i.roomId,localDeviceId:scope.localDeviceId,vendorRoomId:scope.vendorRoomId,vendorTenantRef:scope.accountRef,sourceRef:scope.detailSourceRef,revision:scope.epoch+1,expiresAt:e.expiresAt})},
  async resolveTrustedDetailInTransaction(db,raw,snapshot){const i=capture(raw),e=entries.get(JSON.stringify([i.hotelId,i.operationId]));if(!e)throw Error('committed-account-scope-required');verify(i,e);
   const row=one(await db.query(`SELECT a.detail_digest,a.detail_source_ref,a.observed_at,a.expires_at,t.vendor_tenant_ref,t.vendor_identity_ref FROM dbo.tongxin_account_issuer_scope a WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.tongxin_hotel_tenant_binding t WITH(UPDLOCK,HOLDLOCK) ON t.binding_ref=a.binding_ref AND t.hotel_id=a.hotel_id AND t.actor_id=a.actor_id AND t.session_id=a.session_id
    WHERE a.binding_ref=@bindingRef AND a.hotel_id=@hotelId AND a.room_id=@roomId AND a.operation_id=@operationId AND a.actor_id=@actorId AND a.session_id=@sessionId AND a.local_issuer_id=@localIssuerId
    AND a.scope_kind=N'authenticated-account-bound-issuer-single-room' AND a.manufacturer_tenant_id_verified=0 AND t.revoked_at IS NULL;`,{...i,bindingRef:e.bindingRef}));
   if(!Buffer.isBuffer(row.detail_digest)||row.detail_digest.toString('hex')!==e.scope.detailDigest||row.detail_source_ref!==e.scope.detailSourceRef||row.vendor_tenant_ref!==e.scope.accountRef||row.vendor_identity_ref!==e.identityRef)throw Error('committed-account-evidence-mismatch');
   const expiresAt=Math.min(e.expiresAt,snapshot.operation.expiresAt,new Date(row.expires_at).getTime());deadline=expiresAt;checkExpiry();
   return Object.freeze({transactionRef:db.transactionRef,verified:true,hotelId:i.hotelId,roomId:i.roomId,localDeviceId:e.scope.localDeviceId,vendorRoomId:e.scope.vendorRoomId,vendorTenantRef:e.scope.accountRef,vendorIdentityRef:e.identityRef,sourceRef:row.detail_source_ref,digest:Buffer.from(row.detail_digest),observedAt:new Date(row.observed_at).getTime(),expiresAt});
  }
 });
}



