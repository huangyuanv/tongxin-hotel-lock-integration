import {scopedSelection} from '../R1119/selection.mjs'
export function transactionSelection(source,read,employee,clock=Date.now){
 const pins=new Map(),seen=new Set()
 const selection=scopedSelection(source,async i=>{
  const r=await read(i)
  const now=clock()
  for(const [k,v] of pins)if(v.until<=now)pins.delete(k)
  if(!pins.has(i.operationId)){
   if(seen.has(i.operationId)||seen.size>=1000)throw Error('mapping-origin-unavailable');seen.add(i.operationId);if(pins.size>=100)throw Error('mapping-limit')
   pins.set(i.operationId,{until:now+120000,identity:i,original:r})
  }
  return r
 },employee,clock)
 function assertSnapshot(i,snap){
  const entry=pins.get(i.operationId)
  if(!entry||entry.until<=clock()||['hotelId','roomId','actorId','sessionId','localIssuerId'].some(k=>entry.identity[k]!==i[k]))throw Error('mapping-origin-unavailable')
  const r=entry.original,s=snap.operation,issuer=JSON.parse(snap.signature).issuer
  if(!Object.isFrozen(r)||snap.mappingAligned!==true||s.operationId!==i.operationId||s.issuerRevision!==r.revision||s.issuerRef!==r.vendorIssuerId||issuer.device_seq!==r.deviceSeq||s.vendorRoomId!==r.vendorRoomId||snap.authorityBinding.localDeviceId!==r.localDeviceId)throw Error('reservation-mapping-changed')
 }
  function assertScope(i,s){
  const e=pins.get(i.operationId),t=clock()
  if(!e||!Number.isSafeInteger(t)||t>=e.until||!['hotelId','roomId','localIssuerId','actorId','sessionId','operationId'].every(k=>i[k]===e.identity[k]))throw Error('mapping-origin-unavailable')
  const r=e.original
  if(!Object.isFrozen(r)||r.revision!==s.issuerRevision||r.vendorIssuerId!==s.vendorIssuerId||r.deviceSeq!==s.deviceSeq||r.localDeviceId!==s.localDeviceId||r.vendorRoomId!==s.vendorRoomId||r.lockMac!==s.roomDetailLockMac)throw Error('issuer-scope-drift')
  return true
 }
 return {selection,assertSnapshot,assertScope}
}


