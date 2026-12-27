import {receiptDigest} from '../R658/receipt.mjs'
import {outcomeDigest} from '../R659/bind.mjs'
// Internal comparison only. Original run and committed digest must come from trusted storage.
export function compareReference(original,readbackId){
 const result=referenceStatus=>Object.freeze({referenceStatus,writeAuthorized:false,releaseAuthorized:false,automaticRetry:false})
 if(!original||typeof original.digest!=='string'||!/^[a-f0-9]{64}$/.test(original.digest))return result('missing-original')
 if(readbackId===undefined)return result('missing-readback')
 try{
 const {operationId,runId,revision,digest}=original
 if(typeof readbackId!=='string'||readbackId.length>256||!readbackId.isWellFormed()||/[\x00-\x1f\x7f-\x9f]/u.test(readbackId))return result('invalid')
 const status='issue-business-accepted'
 if(digest===outcomeDigest(operationId,status))return result('unanchored')
 const candidate=receiptDigest(operationId,runId,revision,readbackId)
 return result(digest===outcomeDigest(operationId,status,candidate)?'reference-consistent':'unconfirmed')
 }catch{return result('invalid')}
}
