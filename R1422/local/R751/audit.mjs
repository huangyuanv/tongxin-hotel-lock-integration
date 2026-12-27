import {receiptDigest} from '../R658/receipt.mjs'
// Bind once inside the private host. Only a digest reaches the audit sink.
export function bindResultAudit(operationId,{runId,revision},persist){
 let consumed=false
 return async outcome=>{
  if(consumed)return false
  consumed=true
  try{
   const state=outcome.state
   if(!['issue-business-accepted','issue-vendor-rejected-no-retry','issue-result-unknown-no-retry'].includes(state))return false
   const event={event:state,method:'apartmentAddOffLineCardKey',runId,revision}
   if(state==='issue-business-accepted'){
    const ref=Object.getOwnPropertyDescriptor(outcome,'keyId')?.value
    if(typeof ref!=='string'||ref.length>256||/[\x00-\x1f\x7f-\x9f]/u.test(ref)||!ref.isWellFormed())return false
    event.acceptanceDigest=receiptDigest(operationId,runId,revision,ref)
   }
   return await persist(Object.freeze(event))===true
  }catch{return false}
 }
}
