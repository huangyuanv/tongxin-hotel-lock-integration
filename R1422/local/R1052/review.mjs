import {compareReference} from '../R1050/compare.mjs'
// Internal status only. No side effects, no inference of successful issue.
export function createReview(loadByAttempt){
 return async function review({hotelId,operationId,attemptId},item){
 const result=status=>Object.freeze({status,automaticRetry:false,releaseAuthorized:false})
 if(!Number.isSafeInteger(hotelId)||hotelId<=0||![operationId,attemptId].every(x=>typeof x==='string'&&x.trim().length>0))return result('invalid-context')
 try{
 const rows=await loadByAttempt(Object.freeze({hotelId,operationId,attemptId}))
 if(!Array.isArray(rows)||rows.length!==1)return result('original-unavailable')
 const r=rows[0]
 if(r.hotelId!==hotelId||r.operationId!==operationId||r.attemptId!==attemptId)return result('wrong-attempt')
 if(r.status!=='issue-business-accepted')return result('unresolved')
 const v=compareReference(r,item?.keyId)
 return result(v.referenceStatus==='reference-consistent'?'consistent-attribution-unproven':v.referenceStatus)
 }catch{return result('unresolved')}
 }
}
