import {summarize} from '../R583/summary.mjs'
import {types} from 'node:util'
// Internal diagnostic only. Never infer complete authorization coverage.
export function inspectObservedRooms(raw,target){
 const summary=summarize(raw)
 let observation='room-scope-unavailable'
 if(summary.count>0&&typeof target==='string'&&target.trim()===target&&target.length){
  let other=false,invalid=false
  for(let i=0;i<summary.count;i++){
   const entry=raw.data.list[i]
   if(!entry||types.isProxy(entry)||![null,Object.prototype].includes(Object.getPrototypeOf(entry))){invalid=true;continue}
   const room=Object.getOwnPropertyDescriptor(entry,'roomId')?.value
   if(typeof room!=='string'||!room.length||room.trim()!==room)invalid=true
   else if(room!==target)other=true
  }
  observation=other?'different-room-observed':invalid?'room-scope-unavailable':'target-in-observed-entries-only'
 }
 return Object.freeze({...summary,observation,completeAuthorizationScopeVerified:false})
}
