import {inspectionReader} from '../R528/reader.mjs'
// Private callbacks remain inside the existing service. No general-purpose transport.
export function scopedReader({hotelId,roomId,localIssuerId,withAuthorizedRead}){
 if(![hotelId,roomId,localIssuerId].every(n=>Number.isSafeInteger(n)&&n>0))throw Error('invalid-target')
 return async (owner,signal)=>{
  signal.throwIfAborted()
  if(owner?.hotelId!==hotelId)throw Error('read-not-authorized')
  let used=false
  return withAuthorizedRead(owner,signal,async ports=>{
   if(used)throw Error('duplicate-read')
   used=true
   let step=0
   const read=inspectionReader({
    assertAuthorized:ports.assertAuthorized,
    readConfirmedMapping:async who=>{
     const m=await ports.readConfirmedMapping(who)
     if(m?.roomId!==roomId||m.localIssuerId!==localIssuerId)throw Error('read-not-authorized')
     return m
    },
    sendReadOnly:async(who,r,s)=>{
     s.throwIfAborted()
     if(who!==owner||s!==signal||r.contentVersion!=='1.2'||r.family!=='apartment'||r.readOnly!==true||Object.keys(r.data).length)throw Error('read-not-authorized')
     if(step===0&&r.method==='apartmentHasBindCredit'){step++;return ports.bindingSender(r,{signal:s})}
     if(step===1&&r.method==='apartmentReadCardNo'){step++;return ports.readCardOnce({signal:s})}
     throw Error('read-not-authorized')
    }})
   return read(owner,signal)
  })
 }
}
