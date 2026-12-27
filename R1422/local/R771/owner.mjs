import {privateSink} from '../R760/sink.mjs'
// Only the transaction source holds attach. Pass the original receipt, never its public copy.
export function transactionAudit(claims){
 const owners=new WeakMap(),sink=privateSink(claims)
 function attach(receipt,claim){
  const key=JSON.stringify([receipt.hotelId,receipt.operationId])
  if(!claim||!Object.isFrozen(claim)||!Object.isFrozen(receipt)||receipt.committed!==true||receipt.automaticRetry!==false||owners.has(receipt)||claims.get(key)!==claim)throw Error('unverified-audit-owner')
  if(['hotelId','operationId','roomId','actorId','sessionId'].some(k=>receipt[k]==null||receipt[k]!==claim.i?.[k]))throw Error('claim-mismatch');owners.set(receipt,claim)
  return receipt
 }
 function bind(scope,prepared,receipt,record){
  const claim=owners.get(receipt)
  if(!claim||claims.get(JSON.stringify([receipt.hotelId,receipt.operationId]))!==claim)throw Error('audit-owner-changed')
  
  owners.delete(receipt)
  return sink.bind(scope,prepared,receipt,record)
 }
 return Object.freeze({attach,bind,receiptAnchors:sink.receiptAnchors})
}

