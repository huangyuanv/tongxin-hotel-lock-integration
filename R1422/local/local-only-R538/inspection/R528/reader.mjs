import {currentIssuerBindingRequest,currentIssuerBindingResponse} from '../../候选只读副本/current-issuer-binding-contract.mjs'
import {readBoundedVendorJson} from '../../候选只读副本/bounded-vendor-json.mjs'
// Called inside existing station queue. No nested queue or transport of its own.
export function inspectionReader({readConfirmedMapping,assertAuthorized,sendReadOnly}){
 return async (owner,signal)=>{
  const guard=async()=>{
   signal.throwIfAborted()
   if(await assertAuthorized(owner)!==true)throw Error('read-not-authorized')
   const m=await readConfirmedMapping(owner)
   signal.throwIfAborted()
   if(!m||m.hotelId!==owner.hotelId||m.roomNo!=='101'||!Number.isSafeInteger(m.revision)||m.revision<1||
    !['deviceSeq','vendorIssuerId'].every(k=>typeof m[k]==='string'&&m[k].trim()))throw Error('read-not-authorized')
   return JSON.stringify([m.hotelId,m.roomId,m.localIssuerId,m.revision,m.vendorIssuerId,m.deviceSeq])
  }
  const before=await guard()
  const binding=await sendReadOnly(owner,currentIssuerBindingRequest(),signal)
  const b=currentIssuerBindingResponse(await readBoundedVendorJson(binding,{signal,maxBytes:65536}))
  const [,,,,issuer,seq]=JSON.parse(before)
  if(!b.bound||b.cloudState!=='cloud-online'||b.vendorIssuerId!==issuer||b.deviceSeq!==seq||before!==await guard())throw Error('read-not-authorized')
  signal.throwIfAborted()
  const response=await sendReadOnly(owner,Object.freeze({family:'apartment',method:'apartmentReadCardNo',contentVersion:'1.2',readOnly:true,data:Object.freeze({})}),signal)
  if(before!==await guard())throw Error('read-not-authorized')
  return response
 }
}
