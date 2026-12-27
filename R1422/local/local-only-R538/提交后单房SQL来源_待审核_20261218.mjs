const checkVersion=(()=>{const keys=['hotelId','roomId','actorId','sessionId','operationId','cardPolicyEvidenceRef','cardPolicyRevision'];function versionSnapshot(op){
 if(!Number.isSafeInteger(op?.cardPolicyRevision)||op.cardPolicyRevision<1)throw Error('version-unverified')
 for(const k of keys.slice(0,4))if(!Number.isSafeInteger(op[k])||op[k]<1)throw Error('identity-unverified')
 for(const k of keys.slice(4,6))if(typeof op[k]!=='string'||!op[k].trim())throw Error('reference-unverified')
 return Object.freeze(Object.fromEntries(keys.map(k=>[k,op[k]])))
}
return function checkVersion(saved,current){
 const a=versionSnapshot(saved),b=versionSnapshot(current)
 if(keys.slice(0,-1).some(k=>a[k]!==b[k]))throw Error('reference-changed')
 if(a.cardPolicyRevision!==b.cardPolicyRevision)throw Error('version-changed')
}})();
import {alignedMapping} from '../R629/aligned.mjs';
import {createC02TransactionRunner} from './本机C02提交确认事务_待审核_20261218.mjs';
import {effectiveAuthorizationExpiry} from './员工SQL有效期限边界_待审核_20261218.mjs';
import {createReservationPort} from './同op预约创建端口_待审核_20261218.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {types} from 'node:util';
import {createCurrentIssueEmployee} from './候选只读副本/app/src/application/currentIssueEmployee.ts';
const positive=n=>Number.isSafeInteger(n)&&n>0;
const text=v=>typeof v==='string'&&v.trim().length>0&&v.length<=256&&!/[\u0000-\u001f\u007f-\u009f]/u.test(v);
const exact=(o,keys)=>{if(!o||types.isProxy(o)||Object.getPrototypeOf(o)!==Object.prototype)throw Error('invalid-data');const ds=Object.getOwnPropertyDescriptors(o);if(Reflect.ownKeys(ds).length!==keys.length||keys.some(k=>!ds[k]||!Object.hasOwn(ds[k],'value')))throw Error('invalid-data');return Object.freeze(Object.fromEntries(keys.map(k=>[k,ds[k].value])))};
const one=rows=>{if(!Array.isArray(rows)||rows.length!==1)throw Error('one-row-required');return rows[0]};
const sha=v=>createHash('sha256').update(v,'utf8').digest('hex');
// Real SQL storage path. No transport. No substitute authority/policy ports.
export function createCommittedSingleRoomSource({linkReceiptInTransaction,readConfirmedStayInTransaction,enabled=false,sql,pool,resolveRoomAuthorityInTransaction,resolveCardPolicyInTransaction,currentPrivateBinding,currentHostLease,lifecycleHashes,resolveTrustedDetailInTransaction,reservationBinding,finalizePrerequisitesInTransaction,assertPrerequisitesCurrent,persistSendExpectationInTransaction,transactionAudit,outcomeDigest,clock=Date.now}={}){
 if(enabled!==true||!sql?.Transaction||!sql?.Request||!sql.ISOLATION_LEVEL?.SERIALIZABLE||!pool||[resolveRoomAuthorityInTransaction,resolveCardPolicyInTransaction,currentPrivateBinding,currentHostLease,reservationBinding,finalizePrerequisitesInTransaction,assertPrerequisitesCurrent,persistSendExpectationInTransaction,clock].some(f=>typeof f!=='function'))throw Error('reviewed-private-source-required');
 const resultTransaction=createC02TransactionRunner({sql,pool,clock});
 const hashes=exact(lifecycleHashes,['acquire','sendIntent','result']);if(Object.values(hashes).some(v=>typeof v!=='string'||!/^[a-f0-9]{64}$/i.test(v)))throw Error('reviewed-procedure-hashes-required');
 let closed=false,last=0;const consumed=new Set(),claims=new Map(),reservations=new Set(),actions=new Set(),requests=new Set();if(typeof outcomeDigest!=='function')throw Error('digest-required');const resultAudit=transactionAudit(claims),receiptAnchors=resultAudit.receiptAnchors;
 const now=()=>{const n=clock();if(!Number.isSafeInteger(n)||n<last)throw Error('clock-invalid');last=n;return n};
 const capture=raw=>{const i=exact(raw,['hotelId','roomId','actorId','sessionId','operationId','localIssuerId']);if(!['hotelId','roomId','actorId','sessionId','localIssuerId'].every(k=>positive(i[k]))||typeof i.operationId!=='string'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(i.operationId))throw Error('scope-invalid');return i};
 const lease=i=>{const l=currentHostLease(i);if(l?.active!==true||!Number.isSafeInteger(l.epoch)||l.epoch<0)throw Error('lease-ended');return l.epoch};
 const scopeGate=async db=>{const g=one(await db.query("SELECT DB_NAME() db,CONVERT(varchar(36),database_guid) guid,(SELECT COUNT(*) FROM sys.database_files WHERE UPPER(physical_name) NOT LIKE 'C:%') bad,OBJECT_DEFINITION(OBJECT_ID(N'dbo.tongxin_acquire_card_v5',N'P')) acquire,OBJECT_DEFINITION(OBJECT_ID(N'dbo.tongxin_send_intent_v5',N'P')) sendIntent,OBJECT_DEFINITION(OBJECT_ID(N'dbo.tongxin_record_dispatch_result_v6',N'P')) result FROM sys.database_recovery_status WHERE database_id=DB_ID()"));if(g.db!=='FixtureLab'||g.guid?.toUpperCase()!=='11111111-1111-4111-8111-111111111111'||Number(g.bad)!==0||Object.keys(hashes).some(k=>typeof g[k]!=='string'||sha(g[k])!==hashes[k].toLowerCase()))throw Error('installed-source-contract-mismatch')};
 const action=(i,expiresAt,signal)=>{const controller=new AbortController(),until=Math.min(now()+12000,expiresAt);actions.add(controller);const timer=setTimeout(()=>controller.abort(),Math.max(1,until-now()));const joined=signal?AbortSignal.any([controller.signal,signal]):controller.signal;const guard=()=>{if(closed||joined.aborted||now()>=until)throw Error('operation-cancelled-or-expired-no-send')};guard.signal=joined;return {guard,finish(){clearTimeout(timer);actions.delete(controller)}}};
 const transaction=async(i,work,commit=false,epoch=lease(i),guard=()=>{})=>{
  if(lease(i)!==epoch)throw Error('lease-changed');const tx=new sql.Transaction(pool);let begun=false,rolled=false,commitStarted=false,commitDone=false;
  tx.on('rollback',()=>{rolled=true});
  const healthy=()=>{guard();if(closed||rolled||lease(i)!==epoch)throw Error('source-ended');now()};
  const execute=async(statement,params={})=>{healthy();const r=new sql.Request(tx);r.timeout=3000;for(const[k,v]of Object.entries(params)){if(v instanceof Date){if(!Number.isFinite(v.getTime())||typeof sql.DateTime2!=='function')throw Error('invalid-date-type');r.input(k,sql.DateTime2(7),v)}else if(typeof v==='number'){if(!Number.isSafeInteger(v))throw Error('invalid-number');r.input(k,sql.BigInt,v)}else r.input(k,v)}const cancel=()=>{try{r.cancel()}catch{}};guard.signal?.addEventListener('abort',cancel,{once:true});requests.add(r);try{healthy();const out=await r.query(statement);healthy();return out}finally{guard.signal?.removeEventListener('abort',cancel);requests.delete(r)}};
  const query=async(statement,params)=>(await execute(statement,params)).recordset??[];
  const run=async(statement,params)=>{const result=await execute(statement,params);if(!Array.isArray(result.rowsAffected)||result.rowsAffected.some(n=>!Number.isSafeInteger(n)||n<0))throw Error('sql-row-count-unavailable');return result.rowsAffected.reduce((total,n)=>total+n,0)};
  const db=Object.freeze({query,run,transactionRef:Symbol('committed-card-source')});
  try{
   healthy();await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);begun=true;
   await query('SET LOCK_TIMEOUT 1000; SET XACT_ABORT ON; SELECT 1 settings;');await scopeGate(db);
   const result=await work(db,healthy);healthy();
   if(commit){commitStarted=true;await tx.commit();commitDone=true;healthy()}else{begun=false;try{await tx.rollback()}catch{throw Error('source-rollback-unknown-no-retry')}}
   return result;
  }catch(error){
   if(begun&&!rolled&&!commitStarted){try{await tx.rollback()}catch{throw Error('source-rollback-unknown-no-retry')}}
   if(error?.message==='source-rollback-unknown-no-retry')throw error;throw Error(commitDone?'source-committed-context-ended-no-retry':commitStarted?'source-commit-unknown-no-retry':'source-transaction-denied-no-retry',{cause:error});
  }
 };
 const snapshot=async(db,i,healthy)=>{
  const h=one(await db.query("SELECT hotel_id,status FROM dbo.hotel WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId;",i));if(Number(h.hotel_id)!==i.hotelId||h.status!=='active')throw Error();
  one(await db.query('SELECT session_id FROM dbo.staff_session WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND session_id=@sessionId AND credential_id=@actorId;',i));
  const credential=one(await db.query('SELECT credential_id,role_template_id,valid_to FROM dbo.credential WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND credential_id=@actorId;',i));if(!positive(Number(credential.role_template_id)))throw Error();
  const template=one(await db.query('SELECT role_template_id,valid_to FROM dbo.role_template WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND role_template_id=@roleTemplateId;',{...i,roleTemplateId:Number(credential.role_template_id)}));
  await db.query('SELECT credential_id,must_change FROM dbo.local_credential_secret WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND credential_id=@actorId;',i);
  const room=one(await db.query('SELECT r.room_id,r.room_no,r.room_status,r.floor_id,f.floor_name,f.building_id,b.building_name FROM dbo.room r WITH(UPDLOCK,HOLDLOCK) JOIN dbo.floor f WITH(UPDLOCK,HOLDLOCK) ON f.hotel_id=r.hotel_id AND f.floor_id=r.floor_id JOIN dbo.building b WITH(UPDLOCK,HOLDLOCK) ON b.hotel_id=f.hotel_id AND b.building_id=f.building_id WHERE r.hotel_id=@hotelId AND r.room_id=@roomId;',i));if(Number(room.room_id)!==i.roomId||room.room_status!=='normal'||![room.room_no,room.floor_name,room.building_name].every(text))throw Error();
  const frontdesk=one(await db.query('SELECT revision FROM dbo.room_frontdesk WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId;',i));if(!(function validRevision(v){
 return (typeof v==='number'||(typeof v==='string'&&/^(0|[1-9][0-9]*)$/.test(v)))&&Number.isSafeInteger(Number(v))&&Number(v)>=0
})(frontdesk.revision))throw Error('invalid-frontdesk-revision');
  const stay=one(await db.query('SELECT stay_id,arrival_at,departure_at FROM dbo.room_stay WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId AND checked_out_at IS NULL;',i));
  const arrival=new Date(stay.arrival_at).getTime(),departure=new Date(stay.departure_at).getTime();if(!text(stay.stay_id)||!Number.isSafeInteger(arrival)||!Number.isSafeInteger(departure)||departure<=Math.max(arrival,now()))throw Error();
  const employee=await createCurrentIssueEmployee(db,now,'issue_card')(i);if(employee.authenticated!==true)throw Error();
  const authority=exact(await resolveRoomAuthorityInTransaction(db,i,Object.freeze({...room})),['transactionRef','verified','roomId','localDeviceId','vendorRoomId','vendorTenantRef','revision','evidenceRef','sourceRef']);
  if(authority.transactionRef!==db.transactionRef||authority.verified!==true||authority.roomId!==i.roomId||!positive(authority.localDeviceId)||!positive(authority.revision)||![authority.vendorRoomId,authority.vendorTenantRef,authority.evidenceRef,authority.sourceRef].every(text))throw Error();
  one(await db.query('SELECT device_id FROM dbo.device WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId AND device_id=@localDeviceId;',{...i,localDeviceId:authority.localDeviceId}));
  const issuer=one(await db.query('SELECT r.local_issuer_id,r.vendor_issuer_id,r.vendor_tenant_ref,r.device_seq,r.evidence_ref,r.source_ref,r.revision,a.revision authority_revision,a.confirmed_by_actor_id,a.vendor_issuer_id manual_vendor_issuer_id,a.vendor_tenant_ref manual_vendor_tenant_ref,a.device_seq manual_device_seq,a.evidence_ref manual_evidence_ref,a.source_ref manual_source_ref,d.device_id,d.device_no,d.room_id FROM dbo.tongxin_hotel_issuer_registry r WITH(UPDLOCK,HOLDLOCK) JOIN dbo.device d WITH(UPDLOCK,HOLDLOCK) ON d.hotel_id=r.hotel_id AND d.device_id=r.local_issuer_id JOIN dbo.tongxin_manual_issuer_authority a WITH(UPDLOCK,HOLDLOCK) ON a.hotel_id=r.hotel_id AND a.evidence_ref=r.evidence_ref AND a.vendor_issuer_id=r.vendor_issuer_id AND a.vendor_tenant_ref=r.vendor_tenant_ref AND a.device_seq=r.device_seq AND a.source_ref=r.source_ref AND DATALENGTH(a.vendor_issuer_id)=DATALENGTH(r.vendor_issuer_id) AND CONVERT(varbinary(max),a.vendor_issuer_id)=CONVERT(varbinary(max),r.vendor_issuer_id) AND DATALENGTH(a.vendor_tenant_ref)=DATALENGTH(r.vendor_tenant_ref) AND CONVERT(varbinary(max),a.vendor_tenant_ref)=CONVERT(varbinary(max),r.vendor_tenant_ref) AND DATALENGTH(a.device_seq)=DATALENGTH(r.device_seq) AND CONVERT(varbinary(max),a.device_seq)=CONVERT(varbinary(max),r.device_seq) AND DATALENGTH(a.evidence_ref)=DATALENGTH(r.evidence_ref) AND CONVERT(varbinary(max),a.evidence_ref)=CONVERT(varbinary(max),r.evidence_ref) AND DATALENGTH(a.source_ref)=DATALENGTH(r.source_ref) AND CONVERT(varbinary(max),a.source_ref)=CONVERT(varbinary(max),r.source_ref) AND a.revoked_at IS NULL WHERE r.hotel_id=@hotelId AND r.local_issuer_id=@localIssuerId;',i));
  if(['vendor_issuer_id','vendor_tenant_ref','device_seq','evidence_ref','source_ref'].some(k=>typeof issuer['manual_'+k]!=='string'||issuer['manual_'+k]!==issuer[k]))throw Error();
  if(Number(issuer.local_issuer_id)!==i.localIssuerId||Number(issuer.device_id)!==i.localIssuerId||issuer.device_no!==issuer.device_seq||issuer.room_id!==null||issuer.vendor_tenant_ref!==authority.vendorTenantRef||Number(issuer.confirmed_by_actor_id)!==i.actorId||!positive(Number(issuer.revision))||!positive(Number(issuer.authority_revision))||![issuer.vendor_issuer_id,issuer.device_seq,issuer.evidence_ref,issuer.source_ref].every(text))throw Error();
  const binding=exact(await currentPrivateBinding(i),['current','hotelId','actorId','sessionId','vendorIssuerId','deviceSeq','vendorTenantRef','expiresAt','revision']);if(binding.current!==true||['hotelId','actorId','sessionId'].some(k=>binding[k]!==i[k])||binding.vendorIssuerId!==issuer.vendor_issuer_id||binding.deviceSeq!==issuer.device_seq||binding.vendorTenantRef!==issuer.vendor_tenant_ref||!positive(binding.revision)||!Number.isSafeInteger(binding.expiresAt)||binding.expiresAt<=now())throw Error();
  const policy=exact(await resolveCardPolicyInTransaction(db,i,Object.freeze({stayId:stay.stay_id,localIssuerId:i.localIssuerId})),['transactionRef','authorized','kind','evidenceRef','revision','expiresAt','keyName']);if(policy.transactionRef!==db.transactionRef||policy.authorized!==true||policy.kind!=='new-guest-offline-issue'||!text(policy.evidenceRef)||!text(policy.keyName)||!positive(policy.revision)||!Number.isSafeInteger(policy.expiresAt)||policy.expiresAt<=now())throw Error();
  healthy();const operation=Object.freeze({hotelId:i.hotelId,roomId:i.roomId,actorId:i.actorId,sessionId:i.sessionId,operationId:i.operationId,vendorRoomId:authority.vendorRoomId,roomMappingRevision:authority.revision,issuerRef:issuer.vendor_issuer_id,issuerRevision:Number(issuer.revision),beginTime:Math.floor(arrival/1000),endTime:Math.floor(departure/1000),keyName:policy.keyName,expiresAt:Math.min(effectiveAuthorizationExpiry({sessionExpiresAt:employee.expiresAt,credentialValidTo:credential.valid_to,templateValidTo:template.valid_to,now:now()}),policy.expiresAt,binding.expiresAt,departure),authorized:true,roomLockBound:true,issuerRegistered:true,newEncryptedCardAuthorized:true,cardPolicyEvidenceRef:policy.evidenceRef,cardPolicyRevision:policy.revision});
  const signature=JSON.stringify({operation,room,stay,frontdesk,authority:{...authority,transactionRef:null},issuer,policy:{...policy,transactionRef:null},binding});return Object.freeze({mappingAligned:alignedMapping(operation,authority,db.transactionRef),operation,signature,authorityBinding:Object.freeze({localDeviceId:authority.localDeviceId,roomEvidenceRef:authority.evidenceRef,sourceRef:authority.sourceRef,stayId:stay.stay_id}),coverage:'same-connection-serializable-local-rows-and-host-lifetime',externalManufacturerAtomic:false});
 };
 return Object.freeze({
  close(){closed=true;for(const a of actions)a.abort();for(const r of requests){try{r.cancel()}catch{}}},
  async reserveOperation(input,{signal}={}){
   const i=capture(input),key=JSON.stringify([i.hotelId,i.operationId.toLowerCase()]);if(reservations.has(key)||typeof resolveTrustedDetailInTransaction!=='function')throw Error('reservation-source-required-no-retry');reservations.add(key);
   const epoch=lease(i),pending=action(i,now()+12000,signal);
   const prerequisiteGuard=()=>{pending.guard();if(assertPrerequisitesCurrent(i)!==true)throw Error("prerequisite-not-current")};prerequisiteGuard.signal=pending.guard.signal;
   const port=createReservationPort({enabled:true,readConfirmedStayInTransaction,clock:now,resolveTrustedDetailInTransaction,reservationBinding,finalizePrerequisitesInTransaction,assertPrerequisitesCurrent,runCommittedTransaction:(scope,work)=>transaction(scope,work,true,epoch,prerequisiteGuard),snapshotInTransaction:snapshot});
   try{return await port(i)}finally{pending.finish()}
  },
  async readSnapshot(input,{signal}={}){const i=capture(input),pending=action(i,now()+12000,signal);try{return await transaction(i,(db,healthy)=>snapshot(db,i,healthy),false,lease(i),pending.guard)}finally{pending.finish()}},
  async commitBoundDispatch(input,expectedOperation,expectedDigest,{signal}={}){
   const i=capture(input),key=JSON.stringify([i.hotelId,i.operationId]),capturedEpoch=lease(i);
   let pendingAction;const sameEpoch=()=>{pendingAction?.guard();if(closed||lease(i)!==capturedEpoch)throw Error('lease-changed-no-send')};
   if(consumed.has(key)||closed)throw Error('dispatch-already-consumed');consumed.add(key);
   const expected=exact(expectedOperation,['hotelId','roomId','actorId','sessionId','operationId','vendorRoomId','roomMappingRevision','issuerRef','issuerRevision','beginTime','endTime','keyName','expiresAt','authorized','roomLockBound','issuerRegistered','newEncryptedCardAuthorized','cardPolicyEvidenceRef','cardPolicyRevision']);
   if(!Number.isSafeInteger(expected.cardPolicyRevision)||expected.cardPolicyRevision<1)throw Error('policy-version-unverified');if(typeof expectedDigest!=='string'||sha(JSON.stringify(expected))!==expectedDigest)throw Error('operation-digest-mismatch');
   if(!Number.isSafeInteger(expected.expiresAt)||expected.expiresAt<=now())throw Error('operation-expired');pendingAction=action(i,expected.expiresAt,signal);sameEpoch.signal=pendingAction.guard.signal;try{
   if(typeof linkReceiptInTransaction!=="function")throw Error("missing-link-no-send");let originalRef,originalReadRef;const claimToken=randomUUID();
   const held=await transaction(i,async(db,healthy)=>{await linkReceiptInTransaction.checkStorage(db);healthy();
    const current=await snapshot(db,i,healthy);
    if(JSON.stringify(current.operation)!==JSON.stringify(expected))throw Error('authorization-changed');
    if(typeof readConfirmedStayInTransaction!=='function')throw Error('confirmation-source-missing-no-send');
    const confirmedStay=exact(await readConfirmedStayInTransaction(db,i),['transactionRef','confirmed','hotelId','roomId','actorId','sessionId','operationId','localIssuerId','stayId','revision','policySnapshot']);
    checkVersion(confirmedStay.policySnapshot,current.operation);
    healthy();
    (function checkBaseline(row,tx,i,stayId,revision,valid){
 if(!tx||row?.transactionRef!==tx||row.confirmed!==true||
 !['hotelId','roomId','actorId','sessionId','operationId','localIssuerId'].every(k=>i[k]!=null&&row[k]===i[k])||
 !stayId||row.stayId!==stayId||!valid(row.revision)||!valid(revision)||Number(row.revision)!==Number(revision))
 throw Error('confirmed-stay-revision-required-no-send')
})(confirmedStay,db.transactionRef,i,current.authorityBinding.stayId,JSON.parse(current.signature).frontdesk.revision,(function validRevision(v){
 return (typeof v==='number'||(typeof v==='string'&&/^(0|[1-9][0-9]*)$/.test(v)))&&Number.isSafeInteger(Number(v))&&Number(v)>=0
}));
 
    const rows=await db.query(`SELECT c.read_ref,c.card_no,c.expires_at read_expires_at,r.detail_expires_at,t.expires_at tenant_expires_at,r.nonce_ref,r.source_ref
     FROM dbo.tongxin_card_read_binding c WITH(UPDLOCK,HOLDLOCK)
     JOIN dbo.tongxin_card_dispatch_reservation r WITH(UPDLOCK,HOLDLOCK) ON r.hotel_id=c.hotel_id AND r.operation_id=c.operation_id AND r.room_id=c.room_id AND r.actor_id=c.actor_id AND r.session_id=c.session_id
     AND r.source_ref=c.source_ref AND r.nonce_ref=c.nonce_ref AND r.local_issuer_id=c.local_issuer_id AND r.local_device_id=c.local_device_id AND r.detail_source_ref=c.detail_source_ref AND r.detail_digest=c.detail_digest AND r.tenant_binding_ref=c.tenant_binding_ref
     JOIN dbo.tongxin_hotel_tenant_binding t WITH(UPDLOCK,HOLDLOCK) ON t.binding_ref=r.tenant_binding_ref AND t.hotel_id=r.hotel_id AND t.actor_id=r.actor_id AND t.session_id=r.session_id
     JOIN dbo.tongxin_account_issuer_scope scope WITH(UPDLOCK,HOLDLOCK) ON scope.binding_ref=t.binding_ref AND scope.hotel_id=r.hotel_id AND scope.room_id=r.room_id AND scope.operation_id=r.operation_id AND scope.actor_id=r.actor_id AND scope.session_id=r.session_id AND scope.local_issuer_id=r.local_issuer_id
     AND scope.detail_source_ref=r.detail_source_ref AND scope.detail_digest=r.detail_digest AND scope.scope_kind=N'authenticated-account-bound-issuer-single-room' AND scope.manufacturer_tenant_id_verified=0
     WHERE r.hotel_id=@hotelId AND r.operation_id=@operationId AND r.room_id=@roomId AND r.actor_id=@actorId AND r.session_id=@sessionId AND r.local_issuer_id=@localIssuerId AND r.local_device_id=@localDeviceId
     AND r.room_evidence_ref=@roomEvidenceRef AND r.policy_evidence_ref=@policyEvidenceRef AND r.stay_id=@stayId AND r.source_ref=@sourceRef
     AND r.active=1 AND r.state=N'reserved' AND r.send_claim_token IS NULL AND r.send_claimed_at IS NULL AND r.finished_at IS NULL AND t.revoked_at IS NULL;`,{...i,...current.authorityBinding,policyEvidenceRef:current.operation.cardPolicyEvidenceRef});
    const r=one(rows);
    if(typeof r.card_no!=='string'||!/^[0-9a-f]{1,64}$/i.test(r.card_no))throw Error('trusted-card-invalid');
    const validUntil=Math.min(current.operation.expiresAt,...['read_expires_at','detail_expires_at','tenant_expires_at'].map(k=>r[k] instanceof Date?r[k].getTime():NaN));
    if(!Number.isSafeInteger(validUntil)||validUntil<=now())throw Error('trusted-read-expired');
    const authorizationDigest=Buffer.from(sha(JSON.stringify({signature:current.signature,readRef:r.read_ref,cardNo:r.card_no,sourceRef:r.source_ref,nonceRef:r.nonce_ref,validUntil})),'hex');
    await db.query(`EXEC dbo.tongxin_acquire_card_v5 @HotelId=@hotelId,@OperationId=@operationId,@CardNo=@canonicalCard,@ClaimToken=@claimToken,@ActorId=@actorId,@AuthorizationDigest=@authorizationDigest;
     UPDATE dbo.tongxin_card_dispatch_reservation SET state=N'sending',send_claim_token=@claimToken,send_claimed_at=SYSUTCDATETIME()
     WHERE hotel_id=@hotelId AND operation_id=@operationId AND state=N'reserved' AND send_claim_token IS NULL AND active=1 AND send_claimed_at IS NULL AND finished_at IS NULL;
     IF @@ROWCOUNT<>1 THROW 55301,'reservation changed',1;
     SELECT 1 acquired;`,{...i,canonicalCard:r.card_no.toUpperCase(),claimToken,authorizationDigest});
    healthy();
    const expectation=await persistSendExpectationInTransaction(db,i,Object.freeze({operation:current.operation,snapshotDigest:expectedDigest,claimToken,readRef:r.read_ref,nonceRef:r.nonce_ref,sourceRef:r.source_ref,validUntil}));
    if(expectation?.transactionRef!==db.transactionRef||expectation.stored!==true||expectation.operationId!==i.operationId||expectation.claimToken!==claimToken||expectation.readRef!==r.read_ref||expectation.snapshotDigest!==expectedDigest)throw Error('same-transaction-send-expectation-required');originalRef=expectation.expectationRef;originalReadRef=expectation.readRef;if(!originalRef)throw Error('missing-original-ref');
    healthy();return Object.freeze({validUntil,snapshotDigest:expectedDigest});
   },true,capturedEpoch,sameEpoch); // COMMIT must resolve before the next transaction or sending permit.
   sameEpoch();const after=await transaction(i,(db,healthy)=>snapshot(db,i,healthy),false,capturedEpoch,sameEpoch);sameEpoch();
   if(JSON.stringify(after.operation)!==JSON.stringify(expected)||held.validUntil<=now())throw Error('committed-authorization-changed-no-send');
   const request=pool.request();request.timeout=3000;
   request.input('HotelId',sql.BigInt,i.hotelId).input('OperationId',sql.UniqueIdentifier,i.operationId).input('ClaimToken',sql.UniqueIdentifier,claimToken).input('ActorId',sql.BigInt,i.actorId);
   // This installed procedure owns and confirms its independent COMMIT.
   sameEpoch();const cancelIntent=()=>{try{request.cancel()}catch{}};sameEpoch.signal.addEventListener('abort',cancelIntent,{once:true});let sent;try{requests.add(request);sent=await request.execute('dbo.tongxin_send_intent_v5')}catch(error){throw Error('send-intent-unknown-no-retry',{cause:error})}finally{sameEpoch.signal.removeEventListener('abort',cancelIntent);requests.delete(request)}sameEpoch();
   if(sent.recordset?.length!==1||sent.recordset[0].state!=='sending'||String(sent.recordset[0].claim_token).toLowerCase()!==claimToken.toLowerCase())throw Error('send-intent-unknown-no-retry');
   sameEpoch();if(held.validUntil<=now())throw Error('committed-intent-expired-no-send');
   const committedClaim=Object.freeze({i,claimToken,epoch:capturedEpoch,originalRef,originalReadRef});claims.set(key,committedClaim);
   const {localIssuerId,...identity}=i;
   return resultAudit.attach(Object.freeze({...identity,...held,committed:true,automaticRetry:false}),committedClaim);
   }finally{pendingAction.finish()}
  },
  bindResult:resultAudit.bind,async recordOutcome(scope,event){
   const key=JSON.stringify([scope.hotelId,scope.operationId]),claim=claims.get(key);
   if(!claim||['hotelId','roomId','actorId','sessionId','operationId'].some(k=>scope[k]!==claim.i[k]))return false;
   const kinds={'issue-business-accepted':'succeeded','issue-vendor-rejected-no-retry':'failed','issue-result-unknown-no-retry':'unknown'};
   const descriptor=event&&Object.getOwnPropertyDescriptor(event,'event');
   if(!descriptor||!Object.hasOwn(descriptor,'value')||!Object.hasOwn(kinds,descriptor.value))return false;
   claims.delete(key); // Unknown commit cannot be retried through this capability.
   try{
    await resultTransaction(async db=>{
     await scopeGate(db);
     const checkOriginal=async()=>{
 const rows=await db.query('SELECT expectation_ref,read_ref FROM dbo.tongxin_expected101_v1 WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND operation_id=@operationId AND claim_token=@claimToken',{hotelId:claim.i.hotelId,operationId:claim.i.operationId,claimToken:claim.claimToken});
 if(rows.length!==1||!claim.originalRef||!claim.originalReadRef||rows[0].expectation_ref?.toLowerCase()!==claim.originalRef.toLowerCase()||rows[0].read_ref?.toLowerCase()!==claim.originalReadRef.toLowerCase())throw Error('original-attempt-unconfirmed')
 };
 await checkOriginal();
 const evidenceRef=randomUUID(),digest=outcomeDigest(claim.i.operationId,descriptor.value,receiptAnchors.get(claim)); const rows=await db.query('EXEC dbo.tongxin_record_dispatch_result_v6 @HotelId=@hotelId,@OperationId=@operationId,@ClaimToken=@claimToken,@ActorId=@actorId,@Result=@result,@EvidenceRef=@evidenceRef,@EvidenceDigest=@evidenceDigest;',
      {hotelId:claim.i.hotelId,operationId:claim.i.operationId,claimToken:claim.claimToken,actorId:claim.i.actorId,result:kinds[descriptor.value],evidenceRef,evidenceDigest:Buffer.from(digest,'hex')});
     const r=one(rows),expectedReservation=kinds[descriptor.value]==='unknown'?'unknown':'completed';
     if(typeof r.operation_id!=='string'||r.operation_id.toLowerCase()!==claim.i.operationId.toLowerCase()||typeof r.claim_token!=='string'||r.claim_token.toLowerCase()!==claim.claimToken.toLowerCase()||r.card_state!==kinds[descriptor.value]||r.reservation_state!==expectedReservation||![true,1].includes(r.active))throw Error('atomic-result-receipt-mismatch');
     if(descriptor.value==='issue-business-accepted'){if(typeof linkReceiptInTransaction!=='function')throw Error('receipt-link-unavailable');
      const runId=Object.getOwnPropertyDescriptor(event,'runId')?.value, revision=Object.getOwnPropertyDescriptor(event,'revision')?.value;
      if(!receiptAnchors.has(claim)||!runId||!Number.isSafeInteger(revision)||await linkReceiptInTransaction(db,Object.freeze({hotelId:claim.i.hotelId,operationId:claim.i.operationId,evidenceRef,digest,runId,revision,attemptId:claim.originalRef}))!==true){throw Error('pending-review')}
      await checkOriginal()
     }
     return true;
    },()=>{}); // Persist late results via held claim; does not grant expired employees a send.
    return true;
   }catch{return false}
  }
 });
}
