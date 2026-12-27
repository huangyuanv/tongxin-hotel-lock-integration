import {types} from 'node:util'
const field=(obj,key)=>{
 if(!obj||types.isProxy(obj)||Object.getPrototypeOf(obj)!==Object.prototype)return
 return Object.getOwnPropertyDescriptor(obj,key)?.value
}
const text=s=>typeof s==='string'&&s.length>0&&s.length<=256&&s.trim()===s&&!/[\u0000-\u001f\u007f-\u009f]/u.test(s)
// Internal diagnostics only. Caller retains control over session lifetime.
export function alignedMapping(operation,authority,transactionRef){
 const id=field(authority,'vendorRoomId')
 const aligned=typeof transactionRef==='symbol'&&field(authority,'transactionRef')===transactionRef&&
  field(authority,'verified')===true&&field(operation,'hotelId')===53&&field(operation,'roomId')===176&&
  field(authority,'roomId')===176&&text(id)&&id===field(operation,'vendorRoomId')&&
  Number.isSafeInteger(field(authority,'revision'))&&field(authority,'revision')>0&&
  field(authority,'revision')===field(operation,'roomMappingRevision')
 return aligned
}
