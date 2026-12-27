import {createOfflineCardExecutor} from './tongxin-host-runtime/issue-executor.mjs';
/** Trusted composition only. No default HTTPS transport, no credentials or automatic hardware calls. */
const stationQueues=new Map();
export async function runInTongxinStationQueue(stationKey,work){
 if(typeof stationKey!=='string'||!stationKey||stationKey.length>256||typeof work!=='function')throw Error('trusted-station-queue-required');
 const previous=stationQueues.get(stationKey)||Promise.resolve();let release;const slot=new Promise(resolve=>{release=resolve;});stationQueues.set(stationKey,slot);await previous;
 try{return await work();}finally{release();if(stationQueues.get(stationKey)===slot)stationQueues.delete(stationKey);}
}
export function createTongxinIssueHost({prepareExecution,stationKey='tongxin-current-issuer'}){
 if(typeof prepareExecution!=='function')throw Error('trusted-execution-provider-required');
 if(typeof stationKey!=='string'||!stationKey||stationKey.length>256)throw Error('trusted-station-key-required');
 return Object.freeze({async prepare(input){
    const selected=input.roomIds===undefined?[input.roomId]:input.roomIds;
  if(!Array.isArray(selected)||selected.length<1||selected.length>4||selected.some(id=>!Number.isSafeInteger(id)||id<1)||new Set(selected).size!==selected.length||!selected.includes(input.roomId))throw Error('issue-host-room-selection-invalid');
  const roomIds=Object.freeze([...selected]);
  const prepared=await prepareExecution({...input,roomIds});
  if((roomIds.length>1||prepared?.roomIds!==undefined)&&JSON.stringify(prepared?.roomIds)!==JSON.stringify(roomIds))throw Error('issue-host-room-scope-unconfirmed');
  if(prepared?.hotelId!==input.hotelId||prepared?.roomId!==input.roomId||prepared?.actorId!==input.actorId||prepared?.sessionId!==input.sessionId||prepared?.newEncryptedCard!==true||!Number.isSafeInteger(prepared?.validUntil))throw Error('issue-host-binding-unconfirmed');
  const dependencies=prepared.dependencies;
  if(!dependencies||typeof dependencies.preparePlan!=='function')throw Error('private-executor-dependencies-required');
  const now=dependencies.now?.()??Date.now();
  if(!Number.isSafeInteger(dependencies.context?.expiresAt)||prepared.validUntil>dependencies.context.expiresAt||prepared.validUntil<=now)throw Error('issue-host-expiry-unconfirmed');
  let attempted=false;
  return Object.freeze({hotelId:input.hotelId,roomId:input.roomId,roomIds,newEncryptedCard:true,validUntil:prepared.validUntil,
   async execute(confirmation,recheck){
    if(attempted||confirmation!=='WRITE_CARD'||typeof recheck!=='function')throw Error('explicit-once-confirmation-required');
    attempted=true;
    // Existing executor records durable intent before preparing and dispatching a single request.
    return runInTongxinStationQueue(stationKey,async()=>{
    let executor;
    try{try{await recheck();}catch{return {state:'issue-plan-unavailable-not-sent',physicalCardWrittenVerified:false,physicalDoorOpenedVerified:false};}executor=createOfflineCardExecutor({...dependencies,preparePlan:async at=>{await recheck();const plan=await dependencies.preparePlan(at);await recheck();return plan;}});return await executor.execute(confirmation);}
    finally{executor?.close();}
    });
   }});
 }});
}

