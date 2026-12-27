import {stageRead} from '../R633/private.mjs';
import {consumeMapping} from '../R634/channel.mjs';
import {readBoundedVendorJson} from './候选只读副本/bounded-vendor-json.mjs';
const value=(o,k)=>{const d=o&&Object.getOwnPropertyDescriptor(o,k);if(!d||!Object.hasOwn(d,'value'))throw Error('controlled-card-source-invalid');return d.value;};
const positive=n=>Number.isSafeInteger(n)&&n>0;
const text=v=>typeof v==='string'&&v.trim().length>0&&v.length<=256&&!/[\u0000-\u001f\u007f-\u009f]/u.test(v);
const keys=['hotelId','roomId','actorId','sessionId','operationId','vendorRoomId','roomMappingRevision','issuerRef','issuerRevision','beginTime','endTime','keyName','expiresAt','authorized','roomLockBound','issuerRegistered','newEncryptedCardAuthorized','cardPolicyEvidenceRef','cardPolicyRevision'];
function capture(raw,input,at){
 if(!raw||Object.getPrototypeOf(raw)!==Object.prototype||Reflect.ownKeys(raw).length!==keys.length)throw Error('controlled-card-source-invalid');
 const s=Object.fromEntries(keys.map(k=>[k,value(raw,k)]));
 if(!['hotelId','roomId','actorId','sessionId','roomMappingRevision','issuerRevision'].every(k=>positive(s[k]))||['hotelId','roomId','actorId','sessionId','operationId'].some(k=>s[k]!==input[k])||!text(s.vendorRoomId)||!text(s.issuerRef)||!text(s.keyName)||! /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s.operationId)||s.newEncryptedCardAuthorized!==true||!Number.isSafeInteger(s.cardPolicyRevision)||s.cardPolicyRevision<1||!text(s.cardPolicyEvidenceRef)||s.authorized!==true||s.roomLockBound!==true||s.issuerRegistered!==true||!Number.isSafeInteger(s.beginTime)||s.beginTime<0||!Number.isSafeInteger(s.endTime)||s.endTime<=s.beginTime||s.endTime>Math.floor(Number.MAX_SAFE_INTEGER/1000)||s.endTime*1000<=at||!Number.isSafeInteger(s.expiresAt)||s.expiresAt<=at)throw Error('controlled-card-source-invalid');
 return Object.freeze(s);
}
// Host-private adapter. No default source, token value export, network client, HTTP route or enablement.
export function createControlledSingleRoomCardSession({enabled=false,identity,context,currentContext,currentOperation,currentCardLease,tokenProvider,readRequest,writeRequest,endpoint,guard,preflightTrustedRead,persistTrustedRead,now=Date.now}={}){
 if(enabled!==true)throw Error('controlled-card-disabled');
 if(!identity||![identity.hotelId,identity.actorId,identity.sessionId].every(positive)||[currentContext,currentOperation,currentCardLease,tokenProvider,readRequest,writeRequest,guard,preflightTrustedRead,persistTrustedRead,now].some(f=>typeof f!=='function')||endpoint?.url!=='https://fixture.invalid/'||endpoint.contentType!=='text/json;charset=utf-8')throw Error('controlled-card-private-ports-required');
 let latest=null;let closed=false,busy=false,lastTime=0;const clock=now,pending=new Set(),cards=new Map(),attempted=new Set();
 const at=()=>{try{const n=clock();if(!Number.isSafeInteger(n)||n<lastTime)throw Error();lastTime=n;return n;}catch{throw Error('controlled-card-unavailable');}};
 const bounded=async work=>{if(closed)throw Error('controlled-card-unavailable');const controller=new AbortController();pending.add(controller);let timer,abort;const cancelled=new Promise((_,reject)=>{abort=()=>reject(Error('controlled-card-unavailable'));controller.signal.addEventListener('abort',abort,{once:true});timer=setTimeout(()=>controller.abort(),8000);});try{return await Promise.race([Promise.resolve().then(()=>work(controller.signal)),cancelled]);}catch{throw Error('controlled-card-unavailable');}finally{clearTimeout(timer);controller.signal.removeEventListener('abort',abort);pending.delete(controller);}};
 const alive=signal=>{if(closed||signal?.aborted)throw Error('controlled-card-unavailable');};
 const deny=()=>Error('controlled-card-unavailable');
 const base=input=>{if(closed||!input||['hotelId','actorId','sessionId'].some(k=>input[k]!==identity[k])||!positive(input.roomId)||input.roomIds!==undefined&&(!Array.isArray(input.roomIds)||input.roomIds.length!==1||input.roomIds[0]!==input.roomId))throw deny();return Object.freeze({hotelId:input.hotelId,roomId:input.roomId,actorId:input.actorId,sessionId:input.sessionId,operationId:input.operationId});};
 const lease=input=>{const x=currentCardLease(input);if(x?.active!==true||!Number.isSafeInteger(x.epoch)||x.epoch<0)throw deny();return x.epoch;};
 const live=(input,epoch)=>{if(closed||input.operationId!==latest||lease(input)!==epoch)throw deny();const c=currentContext();if(c?.active!==true||c.runId!==context.runId||c.revision!==context.revision||c.expiresAt!==context.expiresAt||at()>=context.expiresAt)throw deny();};
 const snap=async(input,signal)=>{alive(signal);const epoch=lease(input);await guard();alive(signal);const raw=await currentOperation(input);alive(signal);const s=capture(raw,input,at());live(input,epoch);return {s,epoch,mappingAligned:consumeMapping(raw)};};
 return Object.freeze({
  close(){closed=true;cards.clear();for(const controller of pending)controller.abort();},
  async readGuestCard(input,confirmation,assertAction){
   if(confirmation!=='READ_CURRENT_GUEST_CARD'||busy||(assertAction!==undefined&&typeof assertAction!=='function'))throw deny();const id=base(input);if(attempted.has(id.operationId))throw deny();attempted.add(id.operationId);latest=id.operationId;cards.clear();busy=true;let body;
   try{return await bounded(async signal=>{const initial=await snap(id,signal);
    if(!initial.mappingAligned||await preflightTrustedRead(signal)!==true)throw deny();
    alive(signal);live(id,initial.epoch);
    const checked=await snap(id,signal);
    if(!checked.mappingAligned||checked.epoch!==initial.epoch||JSON.stringify(checked.s)!==JSON.stringify(initial.s))throw deny();
    live(id,initial.epoch);let token=tokenProvider();try{if(typeof token!=='string'||!token)throw deny();body=JSON.stringify({method:'apartmentReadCardNo',tokenId:token,data:{}});}finally{token=null;}
    alive(signal);live(id,initial.epoch);const requestStartedAt=at();await assertAction?.();alive(signal);live(id,initial.epoch);let response=await readRequest(endpoint.url,{method:'POST',headers:{'Content-Type':endpoint.contentType,'Content-Version':'1.2'},body,signal,redirect:'error',credentials:'omit',cache:'no-store'});body=null;
    alive(signal);let raw=await readBoundedVendorJson(response,{maxBytes:65536,signal});response=null;let cardNo,finishReview;
    try{if(value(raw,'method')!=='apartmentReadCardNo'||value(raw,'resultCode')!==0)throw deny();const data=value(raw,'data');const cardType=Object.getOwnPropertyDescriptor(data,'cardType');if(cardType&&(!Object.hasOwn(cardType,'value')||cardType.value!==3))throw deny();cardNo=value(data,'cardNo');if(typeof cardNo!=='string'||! /^[0-9a-fA-F]{1,64}$/.test(cardNo))throw deny();finishReview=stageRead(raw,initial.s);}finally{raw=null;}
    const after=await snap(id,signal);if(after.epoch!==initial.epoch||JSON.stringify(after.s)!==JSON.stringify(initial.s))throw deny();
    const validUntil=Math.min(requestStartedAt+120000,after.s.expiresAt,context.expiresAt);if(validUntil<=at())throw deny();
    if(!initial.mappingAligned)throw deny();const scopeSummary=await finishReview(async()=>({mappingAligned:after.mappingAligned,operation:after.s}),()=>{alive(signal);live(id,after.epoch)},at);const persisted=await persistTrustedRead(Object.freeze({...id,cardNo,readStartedAt:requestStartedAt,validUntil}),signal);
    alive(signal);live(id,after.epoch);if(validUntil<=at()||value(persisted,'committed')!==true||value(persisted,'sameOperationVerified')!==true)throw deny();
    const persistedCurrent=await snap(id,signal);if(persistedCurrent.epoch!==after.epoch||JSON.stringify(persistedCurrent.s)!==JSON.stringify(after.s)||validUntil<=at())throw deny();
    if(!persistedCurrent.mappingAligned)throw deny();alive(signal);live(id,after.epoch);cards.set(id.operationId,{s:after.s,epoch:after.epoch,cardNo,validUntil,scopeSummary});cardNo=null;
    alive(signal);return Object.freeze({state:'guest-card-read-current',validUntil,cardNumberOmitted:true,automaticRetry:false});
   });}catch{throw deny();}finally{body=null;busy=false;}
  },
  async resolvePrepared(input){
   try{const id=base(input),card=cards.get(id.operationId);if(!card||latest!==id.operationId)throw deny();cards.delete(id.operationId); // One preparation per observed card, including any failed preparation.
   const recheck=async()=>bounded(async signal=>{const current=await snap(id,signal);if(current.mappingAligned!==true||current.epoch!==card.epoch||JSON.stringify(current.s)!==JSON.stringify(card.s)||card.validUntil<=at())throw deny();live(id,card.epoch);});
   await recheck();const validUntil=card.validUntil;
   const preparePlan=async()=>{await recheck();return Object.freeze({state:'private-request-data-ready-not-executable',method:'apartmentAddOffLineCardKey',contentVersion:'1.3',data:Object.freeze({roomIds:Object.freeze([card.s.vendorRoomId]),beginTime:card.s.beginTime,endTime:card.s.endTime,keyName:card.s.keyName,cardNo:card.cardNo,isLock:0}),evidence:Object.freeze({runId:context.runId,revision:context.revision,validUntil,authorizedVendorRoomIds:Object.freeze([card.s.vendorRoomId])})});};
   return Object.freeze({...id,roomIds:Object.freeze([id.roomId]),newEncryptedCard:true,validUntil,scopeSummary:card.scopeSummary,operationSnapshot:card.s,dependencies:Object.freeze({assertDispatch:()=>{live(id,card.epoch);if(validUntil<=at())throw deny();},context,currentContext,now:at,preparePlan,tokenProvider:()=>{live(id,card.epoch);if(validUntil<=at())throw deny();try{return tokenProvider();}catch{throw deny();}},request:(options,callback)=>{live(id,card.epoch);if(validUntil<=at())throw deny();try{return writeRequest(options,callback);}catch{throw deny();}}})});
   }catch{throw deny();}
  }
 });
}



