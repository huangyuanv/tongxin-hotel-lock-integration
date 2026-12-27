// Host-only proposal. No writer, default DB, network, approval or authority is created.
const fail=()=>Error('single-room-source-unavailable');
const pos=x=>Number.isSafeInteger(x)&&x>0;
const text=x=>typeof x==='string'&&x.length>0&&x.length<=256&&!/[\u0000-\u001f\u007f-\u009f]/u.test(x);
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(x);
function exact(o,keys){if(!o||Object.getPrototypeOf(o)!==Object.prototype)throw fail();const ds=Object.getOwnPropertyDescriptors(o);if(Reflect.ownKeys(ds).length!==keys.length||keys.some(k=>!Object.hasOwn(ds,k))||Reflect.ownKeys(ds).some(k=>!Object.hasOwn(ds[k],'value')))throw fail();return Object.freeze(Object.fromEntries(keys.map(k=>[k,ds[k].value])));}
const identity=i=>{const s=exact(i,['hotelId','roomId','actorId','sessionId','operationId','localIssuerId']);if(!['hotelId','roomId','actorId','sessionId','localIssuerId'].every(k=>pos(s[k]))||!uuid(s.operationId))throw fail();return s;};
const numeric=x=>{if(typeof x!=='number'&&!(typeof x==='string'&&/^[1-9][0-9]*$/.test(x)))throw fail();const n=Number(x);if(!pos(n))throw fail();return n;};
export function createSqlSingleRoomSources({enabled=false,assertTransaction,resolveTrustedEvidence,clock=Date.now}={}){
 const handles=new WeakMap();
 let lastClock=0;
 const now=()=>{const t=clock();if(typeof t!=='number'||!Number.isSafeInteger(t)||t<=0||t<lastClock)throw fail();lastClock=t;return t;};
 const tx=db=>{if(!enabled||typeof db?.query!=='function'||typeof db.transactionRef!=='symbol'||typeof assertTransaction!=='function'||assertTransaction(db)!==true)throw fail();};
 const capture=async i=>{if(typeof resolveTrustedEvidence!=='function')throw fail();const s=exact(await resolveTrustedEvidence(i),['hotelId','roomId','actorId','sessionId','operationId','localIssuerId','roomEvidenceRef','policyEvidenceRef','sourceRef','revision','expiresAt','confirmed']);if(['hotelId','roomId','actorId','sessionId','operationId','localIssuerId'].some(k=>s[k]!==i[k])||!uuid(s.roomEvidenceRef)||!uuid(s.policyEvidenceRef)||!uuid(s.sourceRef)||!pos(s.revision)||s.confirmed!==true||!Number.isSafeInteger(s.expiresAt)||s.expiresAt<=now())throw fail();return s;};
 const live=async(handle,db,input)=>{tx(db);const i=identity(input),held=handles.get(handle);if(!held||held.transactionRef!==db.transactionRef||JSON.stringify(i)!==held.identity)throw fail();const current=await capture(i);tx(db);if(JSON.stringify(current)!==held.signature)throw fail();return {i,e:current};};
 const rows=async(db,sql,params)=>{tx(db);const rs=await db.query(sql,params);tx(db);if(!Array.isArray(rs)||rs.length!==1||Number(rs[0].transaction_count)<1||Number(rs[0].transaction_state)!==1)throw fail();const snapshot={};for(const [key,d] of Object.entries(Object.getOwnPropertyDescriptors(rs[0]))){if(!Object.hasOwn(d,'value'))throw fail();const v=d.value;if(v!==null&&v!==undefined&&!['string','number','boolean'].includes(typeof v)&&!(v instanceof Date))throw fail();snapshot[key]=v instanceof Date?new Date(v.getTime()):v;}return Object.freeze(snapshot);};
 return Object.freeze({
  async captureSelection(db,input){try{tx(db);const i=identity(input),e=await capture(i);tx(db);const handle=Object.freeze({});handles.set(handle,{transactionRef:db.transactionRef,identity:JSON.stringify(i),signature:JSON.stringify(e)});return handle;}catch{throw fail();}},
  forSelection(handle){return Object.freeze({
   async resolveRoomAuthorityInTransaction(db,input,room){try{const {i,e}=await live(handle,db,input);const local=exact(room,['room_id','room_no','room_status','floor_id','floor_name','building_id','building_name']);if(numeric(local.room_id)!==i.roomId||local.room_status!=='normal'||!text(local.room_no))throw fail();
    const r=await rows(db,`SELECT @@TRANCOUNT transaction_count,XACT_STATE() transaction_state,a.*,d.room_id owned_room_id,r.room_no,f.floor_id,f.floor_name,b.building_id,b.building_name,l.hotel_id audit_hotel_id,l.actor_credential_id audit_actor_id,l.action audit_action,l.target_type audit_target_type,l.target_id audit_target_id,l.request_id audit_request_id,l.result audit_result
 FROM dbo.tongxin_room_authority a WITH(UPDLOCK,HOLDLOCK)
 JOIN dbo.device d WITH(UPDLOCK,HOLDLOCK) ON d.hotel_id=a.hotel_id AND d.device_id=a.local_device_id
 JOIN dbo.room r WITH(UPDLOCK,HOLDLOCK) ON r.hotel_id=a.hotel_id AND r.room_id=a.room_id AND r.room_status=N'normal'
 JOIN dbo.floor f WITH(HOLDLOCK) ON f.hotel_id=r.hotel_id AND f.floor_id=r.floor_id
 JOIN dbo.building b WITH(HOLDLOCK) ON b.hotel_id=f.hotel_id AND b.building_id=f.building_id
 JOIN dbo.audit_log l WITH(HOLDLOCK) ON l.audit_id=a.evidence_audit_id
 WHERE a.hotel_id=@hotelId AND a.room_id=@roomId AND a.evidence_ref=@roomEvidenceRef AND a.revoked_at IS NULL;`,{hotelId:i.hotelId,roomId:i.roomId,roomEvidenceRef:e.roomEvidenceRef});
    if(r.revoked_at!==null||!(r.expires_at instanceof Date)||!Number.isSafeInteger(r.expires_at.getTime())||r.expires_at.getTime()<e.expiresAt||numeric(r.hotel_id)!==i.hotelId||numeric(r.room_id)!==i.roomId||numeric(r.owned_room_id)!==i.roomId||!pos(numeric(r.local_device_id))||r.evidence_ref!==e.roomEvidenceRef||r.source_ref!==e.sourceRef||numeric(r.confirmed_by_actor_id)!==i.actorId||numeric(r.revision)!==e.revision||!text(r.vendor_room_id)||!text(r.vendor_tenant_ref)||r.confirmation_kind!=='authorized-room-list-and-lock-evidence'||['room_no','floor_name','building_name'].some(k=>r[k]!==local[k])||['floor_id','building_id'].some(k=>numeric(r[k])!==numeric(local[k])))throw fail();
    if(numeric(r.audit_hotel_id)!==i.hotelId||numeric(r.audit_actor_id)!==i.actorId||r.audit_action!=='room.authority_confirm'||r.audit_target_type!=='room'||r.audit_target_id!==String(i.roomId)||r.audit_request_id!==e.roomEvidenceRef||r.audit_result!=='success')throw fail();const fin=await live(handle,db,input);if(fin.e.expiresAt<=now())throw fail();
    return Object.freeze({transactionRef:db.transactionRef,verified:true,roomId:i.roomId,localDeviceId:numeric(r.local_device_id),vendorRoomId:r.vendor_room_id,vendorTenantRef:r.vendor_tenant_ref,revision:numeric(r.revision),evidenceRef:r.evidence_ref,sourceRef:r.source_ref});
   }catch{throw fail();}},
   async resolveCardPolicyInTransaction(db,input,selection){try{const {i,e}=await live(handle,db,input);const s=exact(selection,['stayId','localIssuerId']);if(!uuid(s.stayId)||s.localIssuerId!==i.localIssuerId)throw fail();
    const r=await rows(db,`SELECT @@TRANCOUNT transaction_count,XACT_STATE() transaction_state,p.*,l.hotel_id audit_hotel_id,l.actor_credential_id audit_actor_id,l.action audit_action,l.target_type audit_target_type,l.target_id audit_target_id,l.request_id audit_request_id,l.result audit_result
 FROM dbo.tongxin_guest_card_policy p WITH(UPDLOCK,HOLDLOCK)
 JOIN dbo.audit_log l WITH(HOLDLOCK) ON l.audit_id=p.evidence_audit_id
 WHERE p.hotel_id=@hotelId AND p.room_id=@roomId AND p.operation_id=@operationId AND p.evidence_ref=@policyEvidenceRef AND p.revoked_at IS NULL;`,{hotelId:i.hotelId,roomId:i.roomId,operationId:i.operationId,policyEvidenceRef:e.policyEvidenceRef});
    const expiry=new Date(r.expires_at).getTime();if(r.revoked_at!==null||r.room_evidence_ref!==e.roomEvidenceRef||numeric(r.hotel_id)!==i.hotelId||numeric(r.room_id)!==i.roomId||numeric(r.actor_id)!==i.actorId||numeric(r.session_id)!==i.sessionId||r.operation_id!==i.operationId||numeric(r.local_issuer_id)!==i.localIssuerId||r.stay_id!==s.stayId||r.evidence_ref!==e.policyEvidenceRef||r.source_ref!==e.sourceRef||r.policy_kind!=='new-guest-offline-issue'||r.authorized!==true&&r.authorized!==1||!pos(numeric(r.revision))||!Number.isSafeInteger(expiry)||expiry<=now()||expiry>e.expiresAt||!text(r.key_name)||numeric(r.audit_hotel_id)!==i.hotelId||numeric(r.audit_actor_id)!==i.actorId||r.audit_action!=='card.policy_confirm'||r.audit_target_type!=='card-operation'||r.audit_target_id!==i.operationId||r.audit_request_id!==e.policyEvidenceRef||r.audit_result!=='success')throw fail();const fin=await live(handle,db,input);if(expiry<=now()||fin.e.expiresAt<=now())throw fail();
    return Object.freeze({transactionRef:db.transactionRef,authorized:true,kind:'new-guest-offline-issue',evidenceRef:r.evidence_ref,revision:numeric(r.revision),expiresAt:expiry,keyName:r.key_name});
   }catch{throw fail();}}
  });}
 });
}

