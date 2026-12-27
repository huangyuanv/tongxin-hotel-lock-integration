export async function pinMapping(input,read,employee){
 const id=Object.freeze({...input})
 const fields=['hotelId','roomId','localIssuerId','localDeviceId','revision','vendorRoomId','vendorIssuerId','deviceSeq','lockMac']
 async function current(){
  await employee(id)
  const row=await read(id)
  await employee(id)
  if(!Object.isFrozen(row)||fields.slice(0,3).some(k=>row[k]!==id[k])||
   fields.slice(0,5).some(k=>!Number.isSafeInteger(row[k])||row[k]<1)||
   fields.slice(5).some(k=>typeof row[k]!=='string'||!row[k].trim()))throw Error('mapping-unverified')
  return fields.map(k=>row[k])
 }
 const original=await current()
 return async candidate=>{
  if(['hotelId','roomId','localIssuerId','operationId','actorId','sessionId'].some(k=>!id[k]||candidate[k]!==id[k]))throw Error('operation-changed')
  if((await current()).some((v,n)=>v!==original[n]))throw Error('mapping-changed')
  return id.localIssuerId
 }
}
