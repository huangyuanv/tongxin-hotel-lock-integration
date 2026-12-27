import {alignedMapping} from '../R629/aligned.mjs'
import {inspectObservedRooms} from '../R625/rooms.mjs'
import {isDeepStrictEqual} from 'node:util'
// Only internal snapshot results are extended. Never export authority or transaction handles.
export function projectPrivateSnapshot(src){
 const marker='return Object.freeze({operation,signature,authorityBinding:'
 if(src.split(marker).length!==2)throw Error('snapshot-source-drift')
 return "import {alignedMapping} from '../R629/aligned.mjs';\n"+src.replace(marker,
 'return Object.freeze({mappingAligned:alignedMapping(operation,authority,db.transactionRef),operation,signature,authorityBinding:')
}
export function stageRead(raw,before){
 const summary=inspectObservedRooms(raw,before.vendorRoomId)
 raw=null
 const held=Object.freeze({...before})
 let consumed=false
 return async function finish(readSnapshot,guard,now){
  if(consumed)throw Error('consumed')
  consumed=true
  const snapshot=await readSnapshot()
  if(guard()!==undefined||snapshot?.mappingAligned!==true||!isDeepStrictEqual(held,snapshot.operation))throw Error('unverified')
  const t=now()
  if(!Number.isSafeInteger(t)||!Number.isSafeInteger(held.expiresAt)||!Number.isSafeInteger(held.endTime)||t>=held.expiresAt||t>=held.endTime*1000)throw Error('expired')
  return summary
 }
}
