import {pinMapping} from '../R1117/plan.mjs'
export function scopedSelection(source,read,employee,clock=Date.now){
 const pins=new Map(),seen=new Set()
 async function verify(session,i,first){
 const now=clock()
 for(const [k,v] of pins)if(v.until<=now)pins.delete(k)
 const selected=await (first?source.selectedFor:source.grantSelectedFor).call(source,session,i)
 const key=i.operationId
 const id=Object.freeze({...i,localIssuerId:selected})
 if(first&&!pins.has(key)){
  if(seen.has(key)||seen.size>=1000)throw Error('original-mapping-missing');seen.add(key);if(pins.size>=100)throw Error('mapping-limit')
  pins.set(key,{until:now+120000,check:pinMapping(id,read,employee)})
 }
 const entry=pins.get(key)
 if(!entry)throw Error('original-mapping-missing')
 const value=await (await entry.check)(id)
 if(entry!==pins.get(key)||clock()>=entry.until)throw Error('original-mapping-expired')
 return value
 }
 return Object.freeze({selectedFor:(s,i)=>verify(s,i,true),grantSelectedFor:(s,i)=>verify(s,i,false)})
}

