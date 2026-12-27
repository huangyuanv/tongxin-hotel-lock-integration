import {selectRead} from "./diag/select82.mjs";
import {read65} from './R52-BC/bind51/read65.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {createPrivateApartmentAuthProvider} from './候选只读副本/private-apartment-auth-provider.mjs';
import {createPrivateApartmentBindingSender} from './候选只读副本/private-apartment-binding-sender.mjs';
import {currentIssuerBindingRequest,currentIssuerBindingResponse} from './候选只读副本/current-issuer-binding-contract.mjs';
import {readBoundedVendorJson} from './候选只读副本/bounded-vendor-json.mjs';
import {captureRoomIdentityPage,projectRoomIdentityPage} from './候选只读副本/room-identity-projection.mjs';
import {createControlledSingleRoomCardSession} from './空白卡兼容会话_隔离草案_20261217.mjs';
import {runInTongxinStationQueue} from './候选只读副本/tongxin-issue-host.mjs';
const endpoint=Object.freeze({family:'apartment',confirmed:true,confirmationRef:'saved-official-contract-and-live-read-20261216',url:'https://fixture.invalid/',contentType:'text/json;charset=utf-8'});
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const who=i=>JSON.stringify([i.hotelId,i.roomId,i.actorId,i.sessionId,i.operationId,i.localIssuerId]);
// Server-owned mapping source MUST recheck employee permission, existing issuer registry
// and the already human-confirmed 101 lock mapping. No frontend boolean can mint a cap.
export function createAccountBoundIssuerCapabilityService({request,readConfirmedMapping,assertCurrentEmployee,controlledCardSources,onSafeAuthenticationStatus=()=>{},clock=Date.now}={}){
 if([request,readConfirmedMapping,assertCurrentEmployee,onSafeAuthenticationStatus,clock].some(f=>typeof f!=='function'))throw Error('private-account-ports-required');
 let epoch=0,closed=false,busy=false,msgId=0,accountRef=null,last=0;const caps=new WeakMap(),hostEntries=new Map(),scopeBrands=new WeakMap(),freshReadbackBrands=new WeakMap(),readbackInFlight=new Set();
 if(controlledCardSources!==undefined&&['currentOperation','currentCardLease','writeRequest','preflightTrustedRead','persistTrustedRead'].some(k=>typeof controlledCardSources[k]!=='function'))throw Error('controlled-card-sources-required');
 const clearEntries=()=>{for(const e of hostEntries.values())e.session?.close();hostEntries.clear()};
 const at=()=>{const n=clock();if(closed||!Number.isSafeInteger(n)||n<last)throw Error('account-capability-ended');last=n;return n};
 const transport=async(url,options)=>{at();if(url!==endpoint.url||options?.method!=='POST')throw Error('fixed-endpoint-required');return request(url,{...options,signal:AbortSignal.any([AbortSignal.timeout(10000),...(options.signal?[options.signal]:[])]),redirect:'error',credentials:'omit',cache:'no-store'})};
 const safeAuthenticationStatuses=new Set(['input_invalid','login_request_started','login_transport_failed','login_known_rejection_500001','login_known_rejection_500002','login_known_rejection_500003','login_known_rejection_500004','login_response_rejected','login_authenticated']);
 const auth=createPrivateApartmentAuthProvider({endpointContract:endpoint,request:transport,clock:at,onSafeStatus:status=>{if(safeAuthenticationStatuses.has(status))try{onSafeAuthenticationStatus(status)}catch{}}});
 const sender=createPrivateApartmentBindingSender({endpointContract:endpoint,tokenProvider:()=>auth.tokenProvider(),request:transport,msgIdProvider:()=>++msgId,clock:at});
 const exclusive=async fn=>{at();if(busy)throw Error('account-service-busy');busy=true;try{return await fn()}finally{busy=false}};
 const mapping=async i=>{await assertCurrentEmployee(i);const m=await readConfirmedMapping(i);if(m?.roomNo!=='101'||m.hotelId!==i.hotelId||m.roomId!==i.roomId||m.localIssuerId!==i.localIssuerId||!Number.isSafeInteger(m.revision)||m.revision<1||!Number.isSafeInteger(m.localDeviceId)||m.localDeviceId<1||!['vendorRoomId','vendorIssuerId','deviceSeq'].every(k=>typeof m[k]==='string'&&m[k].length>0)||typeof m.lockMac!=='string'||!/^[0-9a-f]{12}$/i.test(m.lockMac))throw Error('confirmed-101-mapping-required');return Object.freeze({...m})};
 const query=async(method,version,data,{signal}={})=>{signal?.throwIfAborted();let token=auth.tokenProvider();const expiry=token.expiresAt;let body=JSON.stringify({msgId:++msgId,method,tokenId:token.tokenId,data});token=null;try{const reply=await readBoundedVendorJson(await transport(endpoint.url,{method:'POST',headers:{'Content-Type':endpoint.contentType,'Content-Version':version},body,signal}),{maxBytes:262144,signal});if(at()>=expiry)throw Error();return reply}finally{body=null}};
 const bound=async m=>{const b=currentIssuerBindingResponse(await readBoundedVendorJson(await sender(currentIssuerBindingRequest()),{maxBytes:65536}));if(b.bound!==true||b.vendorIssuerId!==m.vendorIssuerId||b.deviceSeq!==m.deviceSeq)throw Error('existing-issuer-mismatch');return b};
 const resolve=async(cap,i,action,callback)=>{
  if(!['read','dispatch'].includes(action)||typeof callback!=='function')throw Error('private-action-required');
  const c=caps.get(cap);if(!c||c.epoch!==epoch||c.identity!==who(i)||c.expiresAt<=at()||c.accountRef!==accountRef)throw Error('private-capability-required');
  const m=await mapping(i);if(digest(m)!==c.mappingDigest)throw Error('confirmed-mapping-changed');await bound(m);
  if(c.epoch!==epoch||c.expiresAt<=at())throw Error('private-capability-ended');
  // Token remains in the original private provider. Callers receive scope evidence only.
  const value=await callback(Object.freeze({accountRef,manufacturerTenantIdVerified:false,scopeKind:'authenticated-account-bound-issuer-single-room',issuerRevision:m.revision,vendorIssuerId:m.vendorIssuerId,deviceSeq:m.deviceSeq,vendorRoomId:m.vendorRoomId,localDeviceId:m.localDeviceId,roomDetailLockMac:c.roomDetailLockMac,detailSourceRef:c.detailSourceRef,detailDigest:c.detailDigest,observedAt:c.observedAt,expiresAt:c.expiresAt,epoch}));
  if(c.epoch!==epoch||c.expiresAt<=at())throw Error('private-capability-ended-no-retry');return value;
 };

 const instanceRef=randomUUID()
 const bindingState=()=>{
  at()
  if(!accountRef)throw Error('binding-login-required')
  return Object.freeze({trustedRevision:epoch,sessionRef:instanceRef,vendorTenantRef:accountRef})
 }
 const service=Object.freeze({
   async inspectOnly(i,signal,run){
    signal.throwIfAborted()
    const cap=await service.mint(i)
    signal.throwIfAborted()
    return service.withRead(cap,i,async scope=>{
     signal.throwIfAborted()
     return run(scope,sender,query)
    })
   },
  bindingState,
  readCurrentBinding:(options,c,s,x,req,signal)=>exclusive(async()=>{
   signal.throwIfAborted()
   const validate=()=>{
    const state=bindingState()
    if(c.host!==service||x.trustedRevision!==state.trustedRevision||x.sessionRef!==state.sessionRef||x.vendorTenantRef!==state.vendorTenantRef)throw Error('binding-host-changed')
   }
   validate()
   const send=selectRead(options,{endpointContract:endpoint,tokenProvider:()=>auth.tokenProvider(),msgIdProvider:()=>++msgId,
    transport:(url,init)=>{validate();signal.throwIfAborted();return transport(url,init)}},read65)
   const result=await send(c,s,x,req,signal)
   validate()
   return result
  }),
  authenticate:async(input,options={})=>{
   const signal=options?.signal;if(signal?.aborted)throw Error('account-authentication-aborted');
   return exclusive(async()=>{
    if(signal?.aborted)throw Error('account-authentication-aborted');
    clearEntries();epoch++;const authenticationEpoch=epoch;accountRef=null;auth.clear();
    try{const result=await auth.authenticate(input,{signal});if(signal?.aborted||closed||epoch!==authenticationEpoch)throw Error('account-authentication-aborted');accountRef='local-manufacturer-account-sha256:'+createHash('sha256').update(input.accountName,'utf8').digest('hex');return Object.freeze({...result,manufacturerTenantIdVerified:false})}
    catch(error){accountRef=null;auth.clear();throw error}
   });
  },
  mint:i=>exclusive(async()=>{
   const mine=epoch,m=await mapping(i);if(!accountRef)throw Error('login-required');await bound(m);
   // Saved RoomList V1.2 request fields and projection; exhaust bounded pages, no guessing.
   let found=null,total=0;
   for(let startNum=0;startNum<=5000;startNum+=50){const page=captureRoomIdentityPage({startNum,getNum:50}),p=projectRoomIdentityPage(await query('apartmentRoomList','1.2',page),page);if(++total>101)throw Error('room-list-bound-exceeded');for(const r of p.items)if(r.roomId===m.vendorRoomId){if(found)throw Error('duplicate-room');found=r}if(!p.hasMore)break;if(startNum===5000)throw Error('room-list-bound-exceeded')}
   if(!found||found.roomName!=='101')throw Error('authorized-101-missing');
   // Saved room-gateway-contract V1.3 uses data.roomIds, not caller-selected scope.
   const raw=await query('apartmentRoomDetail','1.3',{roomIds:[m.vendorRoomId]});
   if(raw?.method!=='apartmentRoomDetail'||raw.resultCode!==0||!Array.isArray(raw.data?.list)||raw.data.list.length!==1)throw Error('single-room-detail-required');
   const d=raw.data.list[0];if(d.roomId!==m.vendorRoomId||typeof d.lockMac!=='string'||d.lockMac.toLowerCase()!==m.lockMac.toLowerCase())throw Error('confirmed-lock-mismatch');
   const observedAt=at(),expiresAt=Math.min(auth.tokenProvider().expiresAt,observedAt+60000);if(epoch!==mine||digest(await mapping(i))!==digest(m))throw Error('scope-changed');
   const cap=Object.freeze({});caps.set(cap,Object.freeze({epoch:mine,identity:who(i),accountRef,mappingDigest:digest(m),observedAt,expiresAt,roomDetailLockMac:d.lockMac.toLowerCase(),detailSourceRef:randomUUID(),detailDigest:digest({roomId:d.roomId,lockMac:d.lockMac.toLowerCase(),accountRef,issuerId:m.vendorIssuerId,deviceSeq:m.deviceSeq})}));return cap;
  }),
  withRead:(cap,i,fn)=>exclusive(()=>resolve(cap,i,'read',fn)),
  withDispatch:(cap,i,fn)=>exclusive(()=>resolve(cap,i,'dispatch',fn)),
  async getTrustedResponseSession(i){
   const k=who(i);if(!hostEntries.has(k)){const cap=await service.mint(i),c=caps.get(cap);hostEntries.set(k,{cap,context:Object.freeze({runId:randomUUID(),revision:epoch,expiresAt:c.expiresAt})})}
   const e=hostEntries.get(k);return service.withRead(e.cap,i,async scope=>Object.freeze({hotelId:i.hotelId,actorId:i.actorId,sessionId:i.sessionId,family:'apartment',vendorTenantRef:scope.accountRef,sessionRef:e.context.runId,revision:e.context.revision,expiresAt:e.context.expiresAt,manufacturerTenantIdVerified:false,send:(canonical,options)=>service.withRead(e.cap,i,()=>sender(canonical,options))}));
  },
  async getControlledSingleRoomCardSession(i){
   if(!controlledCardSources)throw Error('controlled-card-sources-required');
   const e=hostEntries.get(who(i));if(!e)throw Error('trusted-response-session-first');
   await service.withRead(e.cap,i,async()=>{});
   if(!e.session){
    const c=caps.get(e.cap),identity={hotelId:i.hotelId,actorId:i.actorId,sessionId:i.sessionId};
    const live=()=>{if(c.epoch!==epoch||c.expiresAt<=at()||hostEntries.get(who(i))!==e)throw Error('private-card-context-ended');return {...e.context,active:true}};
    e.session=createControlledSingleRoomCardSession({enabled:true,identity,context:e.context,currentContext:live,currentCardLease:controlledCardSources.currentCardLease,
     currentOperation:async input=>{
      // Release the service mutex before SQL snapshot ports: those ports call
      // currentPrivateBinding on this same service. Recheck after that await.
      const before=await service.withRead(e.cap,i,async scope=>scope);
      const o=await controlledCardSources.currentOperation(input);
      return service.withRead(e.cap,i,async after=>{if(JSON.stringify(before)!==JSON.stringify(after)||o.vendorRoomId!==after.vendorRoomId||o.issuerRef!==after.vendorIssuerId||o.roomId!==i.roomId)throw Error('single-room-operation-mismatch');return o});
     },
     tokenProvider:()=>{live();return auth.tokenProvider().tokenId},readRequest:transport,writeRequest:controlledCardSources.writeRequest,preflightTrustedRead:controlledCardSources.preflightTrustedRead,persistTrustedRead:controlledCardSources.persistTrustedRead,endpoint,guard:()=>service.withRead(e.cap,i,async()=>{}),now:at});
   }return e.session;
  },
  async currentPrivateBinding(i){const e=hostEntries.get(who(i));if(!e)throw Error('account-binding-unavailable');return service.withRead(e.cap,i,async scope=>Object.freeze({current:true,hotelId:i.hotelId,actorId:i.actorId,sessionId:i.sessionId,vendorIssuerId:scope.vendorIssuerId,deviceSeq:scope.deviceSeq,vendorTenantRef:scope.accountRef,expiresAt:scope.expiresAt,revision:caps.get(e.cap).epoch+1}))},
  async withScopeEvidence(i,callback){
   if(typeof callback!=='function')throw Error('private-scope-callback-required');
   const key=who(i),entry=hostEntries.get(key);if(!entry)throw Error('account-scope-unavailable');
   const scope=await service.withRead(entry.cap,i,async value=>{scopeBrands.set(value,{key,entry,epoch,value});return value});
   // Release the mutex before any SQL callback, which can re-enter this service.
   service.assertScopeCurrent(i,scope);const result=await callback(scope);service.assertScopeCurrent(i,scope);return result;
  },
  async withFreshCardAuthorizationReadback(i,confirmation,assertAction,consume){
   if(confirmation!=='READ_BACK_ISSUED_CARD_AUTHORIZATION'||typeof assertAction!=='function'||typeof consume!=='function')throw Error('explicit-private-readback-required');
   const identity=who(i);if(readbackInFlight.has(identity))throw Error('authorization-readback-in-flight');readbackInFlight.add(identity);
   try{
   // Mint independently of hostEntries. The original op cap/nonce/source stay intact.
   const cap=await service.mint(i),c=caps.get(cap);
   const scope=await service.withRead(cap,i,async value=>value);
   await assertAction();
   const observed=await runInTongxinStationQueue('tongxin-current-issuer',async()=>{
    await assertAction(); // Outside the service mutex; may re-enter SQL scope ports.
    return service.withRead(cap,i,async()=>{
     const readStartedAt=at(),raw=await query('apartmentReadCardNo','1.2',{}),observedAt=at();
     // Freeze JSON data without recursive calls; bounded input cannot smuggle accessors.
     const pending=[{value:raw,depth:0}];let count=0;
     while(pending.length){const {value,depth}=pending.pop();if(value&&typeof value==='object'){if(depth>16||++count>4096)throw Error('readback-shape-bound-exceeded');for(const v of Object.values(value))pending.push({value:v,depth:depth+1});Object.freeze(value)}}
     return {raw,readStartedAt,observedAt};
    });
   });
   const evidence=Object.freeze({...observed,scope,readbackRef:randomUUID(),expiresAt:Math.min(c.expiresAt,observed.readStartedAt+120000)});
   freshReadbackBrands.set(evidence,{identity,cap,epoch:c.epoch,scope});
   service.assertFreshReadbackCurrent(i,evidence);await assertAction();
   // Consume runs after releasing the service mutex and station queue. It is a
   // server-only callback; raw payload/UID must never be returned through HTTP.
   const result=await consume(evidence);service.assertFreshReadbackCurrent(i,evidence);return result;
   }finally{readbackInFlight.delete(identity)} // Later user confirmation may start a new read; no internal retry.
  },
  assertFreshReadbackCurrent(i,evidence){
   const brand=evidence&&freshReadbackBrands.get(evidence),c=brand&&caps.get(brand.cap);
   if(!brand||brand.identity!==who(i)||brand.epoch!==epoch||c?.epoch!==epoch||brand.scope!==evidence.scope||evidence.scope.accountRef!==accountRef||evidence.expiresAt<=at())throw Error('private-readback-evidence-ended');
   return true;
  },
  assertScopeCurrent(i,scope){
   const brand=scope&&scopeBrands.get(scope),key=who(i);
   if(!brand||brand.value!==scope||brand.key!==key||hostEntries.get(key)!==brand.entry||caps.get(brand.entry.cap)?.epoch!==epoch||brand.epoch!==epoch||scope.epoch!==epoch||scope.accountRef!==accountRef||scope.expiresAt<=at())throw Error('private-scope-ended');
   return true;
  },
  invalidate(){clearEntries();epoch++;accountRef=null;auth.clear()},
  close(){clearEntries();epoch++;accountRef=null;closed=true;auth.clear()},
  manufacturerTenantIdVerified:false
 });
 return service;
}
