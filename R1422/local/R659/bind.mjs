// Isolated SQL adapter transform. An absent receipt must never erase the actual business outcome.
import {createHash} from 'node:crypto'
export function outcomeDigest(operationId,result,anchor){
 const record={operationId,result}
 if(result==='issue-business-accepted'&&typeof anchor==='string'&&/^[a-f0-9]{64}$/.test(anchor)){
  record.schema='receipt-v1'
  record.anchor=anchor
 }
 return createHash('sha256').update(JSON.stringify(record)).digest('hex')
}
export function bindDigest(source){
 const target='sha(JSON.stringify({operationId:claim.i.operationId,result:descriptor.value}))'
 if(source.split(target).length!==2)throw Error('unexpected-record-layout')
 return source.replace(target,'outcomeDigest(claim.i.operationId,descriptor.value,receiptAnchors.get(claim))')
}
