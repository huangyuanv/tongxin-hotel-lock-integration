import {revision69} from './revision69.mjs'
const sql='SELECT TOP (2) r.room_no,ir.revision,ir.vendor_tenant_ref,ir.vendor_issuer_id,ir.device_seq,issuer.device_no FROM dbo.room r JOIN dbo.tongxin_hotel_issuer_registry ir ON ir.hotel_id=r.hotel_id AND ir.local_issuer_id=@localIssuerId JOIN dbo.device issuer ON issuer.hotel_id=ir.hotel_id AND issuer.device_id=ir.local_issuer_id AND issuer.room_id IS NULL WHERE r.hotel_id=@hotelId AND r.room_id=@roomId AND r.room_status=N\'normal\''
export function registry69({runTransaction,makeReadDevice,hotelId,roomId,localIssuerId}){
 return async(s,check,signal)=>{
  const assertCurrent=()=>{signal?.throwIfAborted();return check()}
  const {actorId,sessionId}=s
  if(s.hotelId!==hotelId||![hotelId,roomId,localIssuerId,actorId,sessionId].every(n=>Number.isSafeInteger(n)&&n>0))throw Error('scope-invalid')
  const identity=Object.freeze({hotelId,actorId,sessionId})
  assertCurrent()
  const result=await runTransaction(async db=>{
   const query=(q,p)=>db.query(q,p)
   const allowed=makeReadDevice(Object.freeze({query}))
   const verify=async()=>{assertCurrent();if(await allowed(identity,roomId)!==true)throw Error('current-binding-not-authorized');assertCurrent()}
   await verify()
   const rows=await query(sql,{hotelId,roomId,localIssuerId})
   await verify()
   if(!Array.isArray(rows)||rows.length!==1){
    const error=Error('registration-not-unique')
    Object.defineProperty(error,'registrationStage',{value:!Array.isArray(rows)?'invalid-result':rows.length===0?'missing':'multiple'})
    throw error
   }
   const r={...rows[0],revision:revision69(rows[0].revision)}
   if(r.room_no!=='101'||r.device_no!==r.device_seq||![r.vendor_tenant_ref,r.vendor_issuer_id,r.device_seq].every(v=>typeof v==='string'&&v.trim())||!Number.isSafeInteger(r.revision)||r.revision<1)throw Error('registration-invalid')
   return Object.freeze({...identity,roomId,localIssuerId,scopeRevision:r.revision,vendorTenantRef:r.vendor_tenant_ref,vendorIssuerId:r.vendor_issuer_id,deviceSeq:r.device_seq,authorized:true})
  },assertCurrent,signal)
  assertCurrent()
  return result
 }
}

