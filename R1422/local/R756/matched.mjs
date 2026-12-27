import {auditContext} from '../R754/context.mjs'
import {types} from 'node:util'
import {createHash} from 'node:crypto'
// Check consistency with the already committed private receipt. Never issue permission.
export function matchedAudit(scope,prepared,receipt){
 const meta=auditContext(scope,prepared,receipt)
 const snap=Object.getOwnPropertyDescriptor(prepared,'operationSnapshot').value
 const digest=Object.getOwnPropertyDescriptor(receipt,'snapshotDigest')?.value
 if(types.isProxy(snap)||!Object.isFrozen(snap)||typeof digest!=='string')throw Error('audit-snapshot-required')
 const schema=['hotelId','roomId','actorId','sessionId','operationId','vendorRoomId','roomMappingRevision','issuerRef','issuerRevision','beginTime','endTime','keyName','expiresAt','authorized','roomLockBound','issuerRegistered','newEncryptedCardAuthorized','cardPolicyEvidenceRef']
 const keys=Reflect.ownKeys(snap)
 if(keys.length!==schema.length||schema.some((k,i)=>keys[i]!==k))throw Error('audit-snapshot-schema')
 const data=Object.create(null)
 for(const k of Reflect.ownKeys(snap)){
  const d=Object.getOwnPropertyDescriptor(snap,k)
  if(typeof k!=='string'||!d.enumerable||!Object.hasOwn(d,'value')||!(['boolean','string'].includes(typeof d.value)||Number.isSafeInteger(d.value)))throw Error('audit-snapshot-invalid')
  data[k]=d.value
 }
 if(createHash('sha256').update(JSON.stringify(data)).digest('hex')!==digest)throw Error('audit-snapshot-mismatch')
 return meta
}

