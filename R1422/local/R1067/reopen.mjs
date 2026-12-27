import {reviewArchive} from '../R1058/status.mjs'
// loadBoundSnapshot must read ALL matching attempts and events in one snapshot.
export function reopen(authorize,loadBoundSnapshot){
 const pending=Object.freeze({verification:'unresolved',message:'无法确认原尝试，勿重发',automaticRetry:false,releaseAuthorized:false})
 return async function resolve(operationId,item){
 try{
 if(typeof operationId!=='string'||!operationId.trim())return pending
 const scope=await authorize(operationId)
 if(!scope||!Number.isSafeInteger(scope.hotelId)||scope.hotelId<=0||typeof scope.isCurrent!=='function'||scope.isCurrent()!==true)return pending
 const key=Object.freeze({hotelId:scope.hotelId,operationId})
 const data=structuredClone(await loadBoundSnapshot(key))
 if(!Array.isArray(data.expectations)||data.expectations.length!==1||!Array.isArray(data.events)||data.events.length!==1)return pending
 const e=data.expectations[0]
 if(e.hotelId!==key.hotelId||e.operationId!==operationId||![e.attemptId,e.runId].every(v=>typeof v==='string'&&v.trim())||!Number.isSafeInteger(e.revision)||e.revision<0)return pending
 const result=await reviewArchive(async()=>data)(key,item)
 return scope.isCurrent()===true&&result.accepted===true?result:pending
 }catch{return pending}
 }
}
