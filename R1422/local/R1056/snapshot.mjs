import {createReview} from '../R1052/review.mjs'
const ok=s=>typeof s==='string'&&s.length>0&&s.trim()===s
const same=(r,q)=>r.hotelId===q.hotelId&&r.operationId===q.operationId
const context=r=>ok(r.attemptId)&&ok(r.runId)&&Number.isSafeInteger(r.revision)&&r.revision>=0
// Snapshot provider must return all candidate events, never only the latest one.
export function reviewSnapshot(readSnapshot){
 return async ({hotelId,operationId},item)=>{
 let expected=false
 const result=status=>Object.freeze({expected,status,releaseAuthorized:false,automaticRetry:false})
 try{
 if(!Number.isSafeInteger(hotelId)||hotelId<=0||!ok(operationId))return result('invalid-context')
 const q=Object.freeze({hotelId,operationId})
 const {expectations,events}=await readSnapshot(q)
 if(!Array.isArray(expectations)||expectations.length!==1||!same(expectations[0],q))return result('expectation-unconfirmed')
 expected=true
 const e=expectations[0]
 if(!Array.isArray(events)||!context(e)||!events.length)return result('link-unconfirmed')
 if(events.length!==1)return result('conflict')
 const r=events[0]
 if(!same(r,q))return result('conflict')
 if(!context(r))return result('link-unconfirmed')
 if(['attemptId','runId','revision'].some(k=>r[k]!==e[k]))return result('conflict')
 return result((await createReview(async()=>[r])(e,item)).status)
 }catch{return result('unresolved')}
 }
}
