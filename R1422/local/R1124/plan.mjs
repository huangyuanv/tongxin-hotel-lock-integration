import {transactionSelection} from '../R1120/tx.mjs'
export function attach(source,read,employee,clock){
 const {selection,assertSnapshot,assertScope}=transactionSelection(source,read,employee,clock)
 return {selection,assertScope,wrap:original=>async(db,i,snap,nonce)=>{
  assertSnapshot(i,snap)
  const tx=db.transactionRef;if(typeof tx!=="symbol")throw Error("transaction-required");const result=await original.finalizeInTransaction(db,i,snap,nonce)
  assertSnapshot(i,snap)
  const rows=await db.query("SELECT revision,device_seq,vendor_issuer_id FROM dbo.tongxin_hotel_issuer_registry WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND local_issuer_id=@localIssuerId",{hotelId:i.hotelId,localIssuerId:i.localIssuerId})
  if(db.transactionRef!==tx||rows.length!==1||String(rows[0].revision)!==String(snap.operation.issuerRevision)||rows[0].device_seq!==JSON.parse(snap.signature).issuer.device_seq||rows[0].vendor_issuer_id!==snap.operation.issuerRef)throw Error('issuer-recheck-failed')
  assertSnapshot(i,snap)
  return result
 }}
}
export function patch(s){
 const port=s.match(/issuerSelectionRead:(\{selectedFor:.*?\}),\r?$/m)?.[1]
 const anchor='const context=async raw=>{',key='finalizePrerequisitesInTransaction:c.prerequisites.finalizeInTransaction'
 if(!port||[anchor,key].some(a=>s.split(a).length!==2))throw Error('composition drift')
 return "import {attach as attachSelection} from '../R1124/plan.mjs';\n"+s.replace('issuerSelectionRead:'+port,'issuerSelectionRead:checked.selection').replace(anchor,'const checked=attachSelection('+port+',readConfirmedMapping,employee,clock);\n '+anchor).replace(key,'finalizePrerequisitesInTransaction:checked.wrap(c.prerequisites)')
}


