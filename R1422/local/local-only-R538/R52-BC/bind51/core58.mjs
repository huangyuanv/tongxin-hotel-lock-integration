import {createCurrentIssuerBindingQuery} from './current-issuer-binding-query.mjs'
// snapshot must only read existing server state. readBinding must enforce the same generation at dispatch.
export function core58({snapshot,readBinding,now=Date.now}){
 return {async query(session){
  let baseline,used=false,missing=false
  async function local(s){
   const x=await snapshot(s)
   if(x?.authorized!==true||x.active!==true||x.authenticated!==true)throw Error('current-binding-not-authorized')
   const ints=[x.hotelId,x.actorId,x.sessionId,x.localIssuerId,x.roomId,x.scopeRevision,x.expiresAt]
   if(!Number.isSafeInteger(x.trustedRevision)||x.trustedRevision<0||!Number.isSafeInteger(x.epoch)||x.epoch<0||!ints.every(v=>Number.isSafeInteger(v)&&v>0)||x.hotelId!==s.hotelId||x.actorId!==s.actorId||x.sessionId!==s.sessionId||x.expiresAt<=now()||
    ![x.vendorTenantRef,x.vendorIssuerId,x.deviceSeq,x.sessionRef].every(v=>typeof v==='string'&&v.trim()))throw Error('context-invalid')
   const sig=JSON.stringify([...ints,x.trustedRevision,x.epoch,x.vendorTenantRef,x.vendorIssuerId,x.deviceSeq,x.sessionRef])
   baseline??=sig
   if(sig!==baseline)throw Error('context-changed')
   return x
  }
  const result=await createCurrentIssuerBindingQuery({now,authorize:async s=>{await local(s);return true},
   resolveScope:async s=>{const x=await local(s);return {...x,revision:x.scopeRevision,roomIds:[x.roomId]}},
   getTrustedSession:async s=>{
    const x=await local(s)
    return {...s,family:'apartment',vendorTenantRef:x.vendorTenantRef,revision:x.trustedRevision,sessionRef:x.sessionRef,expiresAt:x.expiresAt,
     query:async(req,{signal})=>{
      const expected=await local(s)
      if(used||signal.aborted||req.method!=='apartmentHasBindCredit'||req.readOnly!==true)throw Error('read-invalid')
      used=true
      const reply=await readBinding(s,expected,req,signal)
      if(reply?.data?.cardDispenserId && reply.data.deviceSeq!==x.deviceSeq)throw Error('sequence-unconfirmed')
      if(reply?.data?.cardDispenserId && reply.data.fingerPrint==null)missing=true
      return reply
     }}
   }}).query(session)
  return result.bound&&missing?{...result,fingerprintSupport:"unknown"}:result
 }}
}



