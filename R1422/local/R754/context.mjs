import {types} from 'node:util'
const fail=()=>{throw Error('audit-context-unverified')}
function own(o,k){
 if(!o||typeof o!=='object'||types.isProxy(o))fail()
 const d=Object.getOwnPropertyDescriptor(o,k)
 if(!d||!Object.hasOwn(d,'value'))fail()
 return d.value
}
// Private audit metadata only. No authorization or dispatch capability.
export function auditContext(scope,prepared,receipt){
 const snapshot=own(prepared,'operationSnapshot')
 const ctx=own(own(prepared,'dependencies'),'context')
 if(own(receipt,'committed')!==true||own(receipt,'automaticRetry')!==false)fail()
 for(const k of ['hotelId','roomId','actorId','sessionId','operationId']){
  const v=own(scope,k)
  if(v!==own(snapshot,k)||v!==own(receipt,k))fail()
  if(k==='operationId'?typeof v!=='string'||!v.trim()||v.trim()!==v:!Number.isSafeInteger(v)||v<1)fail()
 }
 const runId=own(ctx,'runId'),revision=own(ctx,'revision')
 if(typeof runId!=='string'||!runId.trim()||runId.trim()!==runId||!Number.isSafeInteger(revision)||revision<0)fail()
 return Object.freeze({operationId:own(scope,'operationId'),runId,revision})
}
