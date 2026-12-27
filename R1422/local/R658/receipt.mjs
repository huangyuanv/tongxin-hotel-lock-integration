import {createHash} from 'node:crypto'
import {compareForReview} from '../R617/compare.mjs'
// Internal only. Anchor must come from an independently trusted committed record.
export function receiptDigest(operationId,runId,revision,keyId){
 if(![operationId,runId,keyId].every(x=>typeof x==='string'&&x.trim()===x&&x.length>0)||!Number.isSafeInteger(revision)||revision<0)throw Error('incomplete-receipt')
 return createHash('sha256').update(JSON.stringify(['accepted-reference-v1',operationId,runId,revision,keyId])).digest('hex')
}
export function reconcile(anchor,run,raw,expected){
 const held={...expected}
 if(anchor!==receiptDigest(held.operationId,run.runId,run.revision,held.acceptedKeyId))throw Error('unconfirmed-receipt')
 return compareForReview(raw,held)
}
