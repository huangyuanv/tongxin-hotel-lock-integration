import {extractSafeResponseDiagnostic} from './safe-response-diagnostic.mjs';
// Explicit host-only write transport. No browser route and no default network client.
// The host supplies its HTTPS request function; tests supply a synthetic replacement.
const field=(o,k)=>{const d=o&&Object.getOwnPropertyDescriptor(o,k);return d&&Object.hasOwn(d,'value')?d.value:undefined;};
const same=(a,b)=>field(a,'active')===true&&field(a,'runId')===field(b,'runId')&&field(a,'revision')===field(b,'revision')&&field(a,'expiresAt')===field(b,'expiresAt');
const publicResult=state=>({state,automaticRetry:false,physicalCardWrittenVerified:false,physicalDoorOpenedVerified:false});

// Exact saved V1.3 fields. Length/time bounds are local conservative policy, not vendor maxima.
function snapshotOfflineData(input){
 if(!input||Object.getPrototypeOf(input)!==Object.prototype)throw Error('private-data-invalid');
 const ds=Object.getOwnPropertyDescriptors(input),keys=Reflect.ownKeys(ds),allowed=['roomIds','beginTime','endTime','keyName','cardNo','isLock'];
 if(keys.some(k=>typeof k!=='string'||!allowed.includes(k)||!Object.hasOwn(ds[k],'value')))throw Error('private-data-invalid');
 const v=k=>ds[k]?.value,raw=v('roomIds');
 if(!Array.isArray(raw)||Object.getPrototypeOf(raw)!==Array.prototype||raw.length<1||raw.length>4)throw Error('private-data-invalid');
 const rd=Object.getOwnPropertyDescriptors(raw);
 if(Reflect.ownKeys(rd).some(k=>typeof k!=='string'||(k!=='length'&&!/^[0-3]$/.test(k))||!Object.hasOwn(rd[k],'value')))throw Error('private-data-invalid');
 const str=(x,max)=>typeof x==='string'&&x.trim().length>0&&x.length<=max&&!/[\u0000-\u001f\u007f]/.test(x);
 const roomIds=[];for(let i=0;i<raw.length;i++){const x=rd[String(i)]?.value;if(!str(x,256))throw Error('private-data-invalid');roomIds.push(x);}
 if(new Set(roomIds).size!==roomIds.length)throw Error('private-data-invalid');
 const beginTime=v('beginTime'),endTime=v('endTime');
 if(!Number.isSafeInteger(beginTime)||beginTime<0||!Number.isSafeInteger(endTime)||endTime<=beginTime||!str(v('keyName'),256))throw Error('private-data-invalid');
 const data={roomIds:Object.freeze(roomIds),beginTime,endTime,keyName:v('keyName')};
 if(Object.hasOwn(ds,'cardNo')){if(!str(v('cardNo'),256))throw Error('private-data-invalid');data.cardNo=v('cardNo');}
 if(Object.hasOwn(ds,'isLock')){if(v('isLock')!==0&&v('isLock')!==1)throw Error('private-data-invalid');data.isLock=v('isLock');}
 return Object.freeze(data);
}

export function createOfflineCardExecutor({context,currentContext,preparePlan,tokenProvider,request,audit,privateResultAudit,diagnostic=()=>{},now=Date.now}){
 if(!context||typeof currentContext!=='function'||typeof preparePlan!=='function'||typeof tokenProvider!=='function'||typeof request!=='function'||typeof audit!=='function'||typeof privateResultAudit!=='function')throw Error('explicit-host-dependencies-required');
 const captured=Object.freeze({runId:field(context,'runId'),revision:field(context,'revision'),expiresAt:field(context,'expiresAt')});
 if(typeof captured.runId!=='string'||!captured.runId||!Number.isSafeInteger(captured.revision)||!Number.isSafeInteger(captured.expiresAt))throw Error('context-invalid');
 let attempted=false,savedKey=null,closed=false;
 const active=()=>{try{return !closed&&now()<captured.expiresAt&&same(currentContext(),captured);}catch{return false;}};
 const record=async event=>{try{return await audit(Object.freeze({event,method:'apartmentAddOffLineCardKey',runId:captured.runId,revision:captured.revision}))===true;}catch{return false;}};
 return Object.freeze({
  async execute(confirmation){
   if(confirmation!=='WRITE_CARD')return publicResult('explicit-write-confirmation-required');
   if(attempted)return publicResult('issue-already-attempted-no-retry');
   if(!active())return publicResult('issue-context-ended');
   attempted=true; // Lock before any await: concurrent clicks cannot dispatch twice.
   if(!await record('issue-intent'))return Object.freeze({...publicResult('issue-audit-unavailable-not-sent'),requestNotSent:true,cardMayBeModified:false,businessAccepted:false,retryAllowed:false});
   if(!active())return Object.freeze({...publicResult('issue-context-ended-not-sent'),requestNotSent:true,cardMayBeModified:false,businessAccepted:false,retryAllowed:false});
   let plan;
   try{plan=await preparePlan(now());}catch{return Object.freeze({...publicResult('issue-plan-unavailable-not-sent'),requestNotSent:true,cardMayBeModified:false,businessAccepted:false,retryAllowed:false});}
   let data;try{data=snapshotOfflineData(field(plan,'data'));}catch{return Object.freeze({...publicResult('issue-plan-blocked-not-sent'),requestNotSent:true,cardMayBeModified:false,businessAccepted:false,retryAllowed:false});}
   if(field(plan,'state')!=='private-request-data-ready-not-executable'||field(plan,'method')!=='apartmentAddOffLineCardKey'||field(plan,'contentVersion')!=='1.3'||!data)return Object.freeze({...publicResult('issue-plan-blocked-not-sent'),requestNotSent:true,cardMayBeModified:false,businessAccepted:false,retryAllowed:false});
   const proof=field(plan,'evidence');
   if(field(proof,'runId')!==captured.runId||field(proof,'revision')!==captured.revision||!Number.isSafeInteger(field(proof,'validUntil'))||proof.validUntil<=now()||proof.validUntil>captured.expiresAt)return Object.freeze({...publicResult('issue-card-evidence-expired-not-sent'),requestNotSent:true,cardMayBeModified:false,businessAccepted:false,retryAllowed:false});
   if(field(proof,'authorizedVendorRoomIds')!==undefined&&JSON.stringify(field(proof,'authorizedVendorRoomIds'))!==JSON.stringify(field(data,'roomIds')))return Object.freeze({...publicResult('issue-plan-blocked-not-sent'),requestNotSent:true,cardMayBeModified:false,businessAccepted:false,retryAllowed:false});
   if(!active())return Object.freeze({...publicResult('issue-context-ended-not-sent'),requestNotSent:true,cardMayBeModified:false,businessAccepted:false,retryAllowed:false});
   let token,body;
   try{token=tokenProvider();if(typeof token!=='string'||!token||token.length>16384)throw Error();body=JSON.stringify({method:'apartmentAddOffLineCardKey',tokenId:token,data});}catch{return Object.freeze({...publicResult('issue-private-data-unavailable-not-sent'),requestNotSent:true,cardMayBeModified:false,businessAccepted:false,retryAllowed:false});}finally{token=null;}
   if(!active()||proof.validUntil<=now()){body=null;return Object.freeze({...publicResult('issue-context-ended-not-sent'),requestNotSent:true,cardMayBeModified:false,businessAccepted:false,retryAllowed:false});}
   let outcome;
   try{
    outcome=await new Promise(resolve=>{
     let finished=false,req,deadline;
     const done=value=>{if(finished)return;finished=true;clearTimeout(deadline);resolve(value);};
     deadline=setTimeout(()=>{done({state:'issue-result-unknown-no-retry'});req?.destroy();},8000);
     try{
      req=request({protocol:'https:',hostname:'fixture.invalid',port:443,path:'/',method:'POST',rejectUnauthorized:true,headers:{'Content-Type':'text/json;charset=utf-8','Content-Version':'1.3','Content-Length':Buffer.byteLength(body)}},res=>{
       let raw='',bytes=0;
       res.on('data',chunk=>{if(finished)return;bytes+=Buffer.byteLength(chunk);if(bytes>65536){done({state:'issue-result-unknown-no-retry'});req?.destroy();}else raw+=chunk;});
       res.on('error',()=>done({state:'issue-result-unknown-no-retry'}));
       res.on('aborted',()=>done({state:'issue-result-unknown-no-retry'}));
       res.on('close',()=>done({state:'issue-result-unknown-no-retry'}));
       res.on('end',()=>{if(finished)return;try{let parsed;try{parsed=JSON.parse(raw);}catch{}raw='';try{diagnostic(extractSafeResponseDiagnostic({httpStatus:res.statusCode,response:parsed}));}catch{}if(res.statusCode!==200)throw Error();if(field(parsed,'method')!=='apartmentAddOffLineCardKey'||!Number.isSafeInteger(field(parsed,'resultCode')))throw Error();if(parsed.resultCode!==0){done({state:'issue-vendor-rejected-no-retry'});return;}const keyId=field(field(parsed,'data'),'keyId');if(typeof keyId!=='string'||!keyId.trim()||keyId.length>256||/[\x00-\x1f\x7f]/.test(keyId)){done({state:'issue-result-unknown-no-retry',incomplete:true});return;}done({state:'issue-business-accepted',keyId});}catch{done({state:'issue-result-unknown-no-retry'});}});
      });
      req.on('error',()=>done({state:'issue-result-unknown-no-retry'}));
      req.setTimeout(8000,()=>{done({state:'issue-result-unknown-no-retry'});req.destroy();});
      req.end(body);
     }catch{done({state:'issue-result-unknown-no-retry'});}
    });
   }finally{body=null;plan=null;}
   const logged=await (async()=>{
    try{return await privateResultAudit(Object.freeze(outcome.state==='issue-business-accepted'
      ?{state:outcome.state,keyId:outcome.keyId}:{state:outcome.state}))===true}
    catch{return false}
   })();
   if(!logged||outcome.incomplete===true){
 const result=publicResult(!logged?'issue-result-audit-unconfirmed-no-retry':outcome.state);
 if(active())result.responseEvidence=outcome.incomplete===true?'incomplete':outcome.state==='issue-business-accepted'?'accepted-archive-unconfirmed':'unconfirmed';
 return result;
 }
   if(outcome.state==='issue-business-accepted'&&active())savedKey=outcome.keyId;
   return {...publicResult(outcome.state),businessAccepted:outcome.state==='issue-business-accepted'};
  },
  consumeAcceptedKeyForHost(consumer){if(!active()||!savedKey||typeof consumer!=='function')return publicResult('accepted-key-unavailable');const value=savedKey;savedKey=null;return consumer(Object.freeze({keyId:value,runId:captured.runId,revision:captured.revision}));},
  close(){closed=true;savedKey=null;},
 });
}

