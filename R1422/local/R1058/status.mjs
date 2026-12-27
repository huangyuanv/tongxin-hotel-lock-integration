import {reviewSnapshot} from '../R1056/snapshot.mjs'
// Keep acceptance separate from verification. Never advance state on a duplicate callback.
export function reviewArchive(load){
 return async (query,item)=>{
 const view=(accepted,verification,message)=>Object.freeze({accepted,verification,message,automaticRetry:false,releaseAuthorized:false})
 const unknown=()=>view(false,'unresolved','受理记录待核，请保留原操作，不要重发。')
 try{
 const key=Object.freeze({hotelId:query.hotelId,operationId:query.operationId})
 const data=structuredClone(await load(key))
 const status=await reviewSnapshot(async()=>data)(key,item)
 const e=data.expectations[0],r=data.events[0]
 if(!status.expected||!r||data.events.length!==1||!['hotelId','operationId','attemptId','revision','runId'].every(k=>e[k]===r[k])||
 r.status!=='issue-business-accepted'||e.state!=='accepted'||typeof r.digest!=='string'||!/^[a-f0-9]{64}$/.test(r.digest)||e.digest!==r.digest||
 ['unresolved','conflict','link-unconfirmed','invalid-context'].includes(status.status))return unknown()
 if(e.verification==='conflict')return view(true,'conflict','受理已记录，核验冲突待处理，请勿重发。')
 if(e.verification!=='pending')return view(true,'unresolved','受理已记录，原核验状态待核，请勿重发。')
 return view(true,status.status,'受理已记录，尚未确认本次实体写卡，请勿重发。')
 }catch{return unknown()}
 }
}
