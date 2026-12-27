import {matchedAudit} from '../R756/matched.mjs'
import {bindResultAudit} from '../R751/audit.mjs'
export function privateSink(claims){
 const anchors=new WeakMap(),used=new WeakSet()
 return Object.freeze({receiptAnchors:Object.freeze({get:c=>anchors.get(c)}),
 bind(scope,prepared,receipt,record){
 const run=matchedAudit(scope,prepared,receipt)
 const held=Object.freeze(Object.fromEntries(['hotelId','operationId','roomId','actorId','sessionId'].map(k=>[k,Object.getOwnPropertyDescriptor(scope,k).value]))),key=JSON.stringify([held.hotelId,held.operationId]),claim=claims.get(key)
 if(!run||run.operationId!==held.operationId||typeof record!=="function")return async()=>false
 return bindResultAudit(held.operationId,run,async event=>{
 if(!claim||claims.get(key)!==claim||used.has(claim)||['hotelId','operationId','roomId','actorId','sessionId'].some(k=>held[k]==null||held[k]!==claim.i[k]))return false
 used.add(claim)
 const {acceptanceDigest,...safe}=event
 if(acceptanceDigest)anchors.set(claim,acceptanceDigest)
 try{return await record(held,Object.freeze(safe))}finally{anchors.delete(claim)}
 })
 }})
}



