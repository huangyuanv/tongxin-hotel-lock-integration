import {registry69} from './registry69.mjs'
import {dispatch61} from './dispatch61.mjs'
export function sources69(opts){
 const {contexts,currentLease,isClosed,clock,roomId,localIssuerId}=opts
 const read=registry69(opts),rows=new WeakMap()
 function state(c,s){
  const lease=currentLease({...s,roomId,localIssuerId})
  if(isClosed()||contexts.get(JSON.stringify([s.hotelId,s.actorId,s.sessionId]))!==c||
   !['hotelId','actorId','sessionId'].every(k=>s[k]===c.identity?.[k])||
   c.authenticated!==true||lease?.active!==true||lease.epoch!==c.authenticationLeaseEpoch||
   !Number.isSafeInteger(c.authenticationExpiresAt)||c.authenticationExpiresAt<=clock())throw Error('current-binding-not-authorized')
  return {...c.host.bindingState(),epoch:lease.epoch,active:true,authenticated:true,expiresAt:c.authenticationExpiresAt}
 }
 function peek(c,s){
  try{
  const row=rows.get(s),live=state(c,s)
  if(!row||row.vendorTenantRef!==live.vendorTenantRef)throw Error('binding-account-mismatch')
  return Object.freeze({...row,...live})
  }catch(e){rows.delete(s);throw e}
 }
 async function refresh(c,s,signal){
  rows.delete(s)
  let row
  try{row=await read(s,()=>{state(c,s)},signal)}
  catch(e){
   try{
    const inner=e?.message==='transaction-rejected'?e.cause:e; const stage=inner?.message==='registration-not-unique'?inner.registrationStage:
     inner?.message==='invalid-revision'?'invalid-revision':
     inner?.message==='registration-invalid'?'invalid-fields':undefined
    if(['missing','multiple','invalid-result','invalid-revision','invalid-fields'].includes(stage))
     Promise.resolve(opts.recordBinding?.({registrationStage:stage})).catch(()=>{})
   }catch{}
   throw e
  }
  signal?.throwIfAborted()
  rows.set(s,row)
  return peek(c,s)
 }
 const sources={peek,snapshot:(c,s,signal)=>{signal?.throwIfAborted();return rows.has(s)?peek(c,s):refresh(c,s,signal)},
  async sendReadOnly(c,s,x,req,signal){
   await refresh(c,s,signal).catch(e=>{
 try{Promise.resolve(opts.recordBinding?.({snapshotPhase:'transport-refresh'})).catch(()=>{})}catch{}
 throw e
})
   try{
    return await dispatch61({...opts,sources:{...sources,sendReadOnly:()=>c.host.readCurrentBinding({...opts,sources},c,s,x,req,signal)}})(c,s,x,req,signal)
   }finally{rows.delete(s)}
  }}
 return Object.freeze(sources)
}

