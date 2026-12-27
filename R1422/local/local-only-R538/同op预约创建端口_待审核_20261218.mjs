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
import {types} from 'node:util';
const one=rows=>{if(!Array.isArray(rows)||rows.length!==1)throw Error('single-trusted-row-required');return rows[0]};
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);
const capture=raw=>{const keys=['hotelId','roomId','actorId','sessionId','operationId','localIssuerId'];if(!raw||types.isProxy(raw)||Object.getPrototypeOf(raw)!==Object.prototype)throw Error('scope-invalid');const ds=Object.getOwnPropertyDescriptors(raw);if(Reflect.ownKeys(ds).length!==keys.length||keys.some(k=>!ds[k]||!Object.hasOwn(ds[k],'value')))throw Error('scope-invalid');const i=Object.freeze(Object.fromEntries(keys.map(k=>[k,ds[k].value])));if(!uuid(i.operationId)||keys.filter(k=>k!=='operationId').some(k=>!Number.isSafeInteger(i[k])||i[k]<=0))throw Error('scope-invalid');return i};
// Candidate-external server composition. No default success, evidence, tenant or DB connection.
// runCommittedTransaction must use SERIALIZABLE on the isolated C02 database and must
// propagate unknown commit without retry. snapshotInTransaction is the full employee,
// lease, stay, issuer, room authority and policy check of createCommittedSingleRoomSource.
// resolveTrustedDetailInTransaction must consume an authenticated live RoomDetail
// capability, never a JSON file or frontend fields, and return the same transactionRef.
export function createReservationPort({readConfirmedStayInTransaction,enabled=false,runCommittedTransaction,snapshotInTransaction,resolveTrustedDetailInTransaction,reservationBinding,finalizePrerequisitesInTransaction,assertPrerequisitesCurrent,clock=Date.now}={}){
 if(enabled!==true||[runCommittedTransaction,snapshotInTransaction,resolveTrustedDetailInTransaction,reservationBinding,finalizePrerequisitesInTransaction,assertPrerequisitesCurrent,clock].some(f=>typeof f!=='function'))throw Error('trusted-reservation-ports-required');
 const attempted=new Set();
 return async raw=>{
  const i=capture(raw),key=JSON.stringify([i.hotelId,i.operationId.toLowerCase()]);if(attempted.has(key))throw Error('reservation-attempted-no-retry');attempted.add(key);
  return runCommittedTransaction(i,async(db,healthy)=>{
   if(typeof db?.transactionRef!=='symbol'||typeof db.query!=='function'||typeof healthy!=='function')throw Error('transaction-required');
   const tx=one(await db.query('SELECT @@TRANCOUNT n,XACT_STATE() s;'));if(tx.n!==1||tx.s!==1)throw Error('transaction-required');
   healthy();if((function inspect(rows){
 if(!Array.isArray(rows))return 'unknown'
 if(!rows.length)return 'missing-or-invisible'
 const first=rows[0]
 if(!first||![first.object_id,first.index_id].every(n=>Number.isSafeInteger(n)&&n>0))return 'identity'
 const keys=[]
 for(const r of rows){
  if(!r||r.object_id!==first.object_id||r.index_id!==first.index_id)return 'mixed'
  if(r.is_unique!==true||r.is_disabled!==false||r.is_hypothetical!==false)return 'flags'
  if(r.has_filter!==true||r.filter_definition!=='([active]=(1))')return 'filter'
  if(r.is_included_column===true&&r.key_ordinal===0)continue
  if(r.is_included_column!==false||r.key_ordinal!==keys.length+1)return 'ordinal'
  keys.push(r.column_name)
 }
 return keys.length===2&&keys[0]==='hotel_id'&&keys[1]==='room_id'?'metadata-match':'keys'
})(await db.query("SELECT i.object_id,i.index_id,i.is_unique,i.is_disabled,i.is_hypothetical,i.has_filter,i.filter_definition,\nic.key_ordinal,ic.is_included_column,c.name AS column_name\nFROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id\nJOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id\nWHERE i.object_id=OBJECT_ID(N'dbo.tongxin_card_dispatch_reservation',N'U')\nAND i.name=N'UX_tongxin_reservation_active_room' ORDER BY ic.key_ordinal"))!=='metadata-match')throw Error('reservation-index-unverified');healthy();
   const snap=await snapshotInTransaction(db,i,healthy),a=snap.authorityBinding,o=snap.operation;
   if(!a||!o||['hotelId','roomId','actorId','sessionId','operationId'].some(k=>o[k]!==i[k])||o.authorized!==true)throw Error('snapshot-required');
   if(typeof readConfirmedStayInTransaction!=='function')throw Error('confirmation-source-missing-no-send');
   const original=await readConfirmedStayInTransaction(db,i);healthy();checkVersion(original?.policySnapshot,o);
   healthy();
   (function checkBaseline(row,tx,i,stayId,revision,valid){
 if(!tx||row?.transactionRef!==tx||row.confirmed!==true||
 !['hotelId','roomId','actorId','sessionId','operationId','localIssuerId'].every(k=>i[k]!=null&&row[k]===i[k])||
 !stayId||row.stayId!==stayId||!valid(row.revision)||!valid(revision)||Number(row.revision)!==Number(revision))
 throw Error('confirmed-stay-revision-required-no-send')
})(original,db.transactionRef,i,a.stayId,JSON.parse(snap.signature).frontdesk.revision,(function validRevision(v){
 return (typeof v==='number'||(typeof v==='string'&&/^(0|[1-9][0-9]*)$/.test(v)))&&Number.isSafeInteger(Number(v))&&Number(v)>=0
}));
 
   const d=await resolveTrustedDetailInTransaction(db,i,snap);
   if(d?.transactionRef!==db.transactionRef||d.verified!==true||d.hotelId!==i.hotelId||d.roomId!==i.roomId||d.localDeviceId!==a.localDeviceId||d.vendorRoomId!==o.vendorRoomId||!uuid(d.sourceRef)||!Buffer.isBuffer(d.digest)||d.digest.length!==32||!Number.isSafeInteger(d.observedAt)||!Number.isSafeInteger(d.expiresAt)||d.observedAt>clock()||d.expiresAt<=clock()||d.expiresAt>o.expiresAt)throw Error('fresh-authenticated-detail-required');
   const t=one(await db.query(`SELECT t.binding_ref,t.vendor_tenant_ref,t.vendor_identity_ref,t.source_ref,t.revision,t.audit_id,t.verified_at,t.expires_at
    FROM dbo.tongxin_hotel_tenant_binding t WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.tongxin_account_issuer_scope scope WITH(UPDLOCK,HOLDLOCK) ON scope.binding_ref=t.binding_ref AND scope.hotel_id=t.hotel_id AND scope.actor_id=t.actor_id AND scope.session_id=t.session_id
    AND scope.room_id=@roomId AND scope.operation_id=@operationId AND scope.local_issuer_id=@localIssuerId AND scope.scope_kind=N'authenticated-account-bound-issuer-single-room' AND scope.manufacturer_tenant_id_verified=0
    JOIN dbo.audit_log a WITH(HOLDLOCK) ON a.audit_id=t.audit_id AND a.hotel_id=t.hotel_id AND a.actor_credential_id=t.actor_id AND a.result=N'success'
    JOIN dbo.tongxin_hotel_issuer_registry r WITH(UPDLOCK,HOLDLOCK) ON r.hotel_id=t.hotel_id AND r.local_issuer_id=@localIssuerId
     AND CONVERT(varbinary(max),r.vendor_tenant_ref)=CONVERT(varbinary(max),t.vendor_tenant_ref)
    WHERE t.hotel_id=@hotelId AND t.actor_id=@actorId AND t.session_id=@sessionId AND t.revoked_at IS NULL AND t.expires_at>SYSUTCDATETIME();`,i));
   if(!uuid(a.sourceRef)||!uuid(t.source_ref)||a.sourceRef.toLowerCase()!==d.sourceRef.toLowerCase()||a.sourceRef.toLowerCase()!==t.source_ref.toLowerCase())throw Error('reservation-source-mismatch');if(!uuid(t.binding_ref)||!uuid(t.source_ref)||!Number.isSafeInteger(Number(t.revision))||Number(t.revision)<1||t.vendor_tenant_ref!==d.vendorTenantRef||t.vendor_identity_ref!==d.vendorIdentityRef||!(t.verified_at instanceof Date)||!(t.expires_at instanceof Date)||t.verified_at.getTime()>clock()||t.expires_at.getTime()<d.expiresAt)throw Error('current-tenant-required');
   const opKind=one(await db.query("SELECT TYPE_NAME(system_type_id) AS kind FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.tongxin_card_dispatch_reservation',N'U') AND name=N'operation_id';")).kind;
   if(!['uniqueidentifier','varchar','nvarchar','char','nchar'].includes(opKind))throw Error('reservation-type-unverified');
   healthy();
   const occupiedRows=await db.query(opKind==='uniqueidentifier'?"SELECT TOP (1) 1 AS occupied FROM dbo.tongxin_card_dispatch_reservation WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND ((room_id=@roomId AND active=1) OR operation_id=CONVERT(uniqueidentifier,@operationId));":"SELECT TOP (1) 1 AS occupied FROM dbo.tongxin_card_dispatch_reservation WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND ((room_id=@roomId AND active=1) OR LOWER(CONVERT(nvarchar(128),operation_id))=LOWER(@operationId));",i);if(!Array.isArray(occupiedRows))throw Error('reservation-occupancy-unverified');if(occupiedRows.length!==0)throw Error('reservation-exists-no-retry');
   const binding=reservationBinding(i);if(!uuid(binding?.nonceRef)||binding.sourceRef!==a.sourceRef)throw Error('same-operation-physical-binding-required');
   const nonceRef=binding.nonceRef;
   const p={...i,nonceRef,sourceRef:a.sourceRef,roomEvidenceRef:a.roomEvidenceRef,policyEvidenceRef:o.cardPolicyEvidenceRef,tenantBindingRef:t.binding_ref,localDeviceId:a.localDeviceId,stayId:a.stayId,detailDigest:Buffer.from(d.digest),detailObservedAt:new Date(d.observedAt),detailExpiresAt:new Date(d.expiresAt),detailSourceRef:d.sourceRef};
   for(const k of ['sourceRef','roomEvidenceRef','policyEvidenceRef','stayId'])if(!uuid(p[k]))throw Error('snapshot-reference-invalid');
   await assertFirstIssueAvailable(db,p);healthy();
   const prerequisites=await finalizePrerequisitesInTransaction(db,i,snap,nonceRef);
   if(prerequisites?.nonceRef!==nonceRef||prerequisites.sourceRef!==a.sourceRef)throw Error('same-operation-prerequisites-required');
   healthy();
   const saved=one(await db.query(`INSERT dbo.tongxin_card_dispatch_reservation(hotel_id,operation_id,nonce_ref,source_ref,room_id,actor_id,session_id,room_evidence_ref,policy_evidence_ref,state,reserved_at,tenant_binding_ref,local_issuer_id,local_device_id,stay_id,detail_digest,detail_observed_at,detail_expires_at,detail_source_ref)
    VALUES(@hotelId,@operationId,@nonceRef,@sourceRef,@roomId,@actorId,@sessionId,@roomEvidenceRef,@policyEvidenceRef,N'reserved',SYSUTCDATETIME(),@tenantBindingRef,@localIssuerId,@localDeviceId,@stayId,@detailDigest,@detailObservedAt,@detailExpiresAt,@detailSourceRef);
    SELECT operation_id,nonce_ref,source_ref,
 DATEDIFF_BIG(millisecond,CONVERT(datetime2(7),'19700101',112),reserved_at)+CASE WHEN DATEPART(nanosecond,reserved_at)%1000000=0 THEN 0 ELSE 1 END AS reserved_ms
 FROM dbo.tongxin_card_dispatch_reservation WITH(UPDLOCK,HOLDLOCK)
 WHERE hotel_id=@hotelId AND operation_id=@operationId AND nonce_ref=@nonceRef AND source_ref=@sourceRef AND room_id=@roomId AND actor_id=@actorId AND session_id=@sessionId AND local_issuer_id=@localIssuerId AND local_device_id=@localDeviceId AND active=1 AND state=N'reserved' AND send_claim_token IS NULL;`,p));
   const reservedAt=reservationMillis(saved,p,d.expiresAt);
   healthy();assertPrerequisitesCurrent(i);if(d.expiresAt<=clock())throw Error('detail-expired');
   return Object.freeze({...i,nonceRef,sourceRef:a.sourceRef,localDeviceId:a.localDeviceId,expiresAt:d.expiresAt,reservedAt,reserved:true,automaticRetry:false});
  });
 };
}

function reservationMillis(row,p,limit){
 for(const [a,b] of [['operation_id','operationId'],['nonce_ref','nonceRef'],['source_ref','sourceRef']]){
  if(typeof row[a]!=='string'||!row[a]||row[a].toLowerCase()!==p[b].toLowerCase())throw Error('reservation-reference-mismatch')
 }
 const ms=row.reserved_ms
 if(!['string','number'].includes(typeof ms)||!/^[1-9]\d*$/.test(String(ms))||!Number.isSafeInteger(Number(ms))||!Number.isSafeInteger(limit)||Number(ms)>=limit)throw Error('reservation-time-invalid')
 return Number(ms)
}
export async function assertFirstIssueAvailable(db, {hotelId, stayId}) {
 if (!Number.isSafeInteger(hotelId) || hotelId < 1 || !uuid(stayId)) throw Error('stay-history-unverified');
 // The active-room index excludes closed records. Check all reservations under the same transaction.
 const rows = await db.query(
  'SELECT TOP (1) 1 AS prior_issue FROM dbo.tongxin_card_dispatch_reservation WITH (UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND stay_id=@stayId;',
  {hotelId, stayId}
 );
 if (!Array.isArray(rows)) throw Error('stay-history-unverified');
 if (rows.length) throw Error('stay-prior-reservation-review-required');
}