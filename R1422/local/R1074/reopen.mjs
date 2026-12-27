import {reopen} from '../R1067/reopen.mjs'
export function reopenLinked(authorize,load){
 return async (op,item)=>{
 let reason='unverified'
 const resolve=reopen(authorize,async key=>{
 const d=structuredClone(await load(key))
 function stop(code){reason=code;throw Error(code)}
 for(const field of ['events','links','expectations']){
 if(!Array.isArray(d[field]))stop('invalid-snapshot')
 if(!d[field].length)stop('missing-'+field)
 if(d[field].length!==1)stop('ambiguous-'+field)
 if(d[field][0].hotelId!==key.hotelId||d[field][0].operationId!==key.operationId)stop('scope')
 }
 const [e]=d.events,[l]=d.links,[p]=d.expectations
 if(typeof e.evidenceRef!=='string'||!e.evidenceRef.trim()||e.evidenceRef!==l.evidenceRef||l.evidenceRef===p.attemptId)stop('reference-conflict')
 if(e.digest!==l.digest||l.digest!==p.digest)stop('digest-conflict')
 if(['attemptId','runId','revision'].some(k=>p[k]!==l[k]))stop('attempt-conflict')
 return d
 })
 const view=await resolve(op,item)
 return {view,internalReason:view.accepted?'linked':reason}
 }
}
