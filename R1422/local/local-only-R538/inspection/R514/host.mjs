import {createReadRegistry} from '../R513/registry.mjs'
export function createHost({currentEmployee,currentLease,canRead,issuerMatches,readOnly,now=()=>performance.now()}){
 const registry=createReadRegistry(now)
 return Object.freeze({
  prepare(owner,signal){
   const epoch=currentLease(owner)?.epoch
   if(!Number.isSafeInteger(epoch))throw Error('missing-lease')
   const until=now()+30000
   const live=()=>{const l=currentLease(owner);return now()<until&&l?.active===true&&l.epoch===epoch}
   return registry.prepare(owner,{
    signal,
    assertCurrentEmployee:async()=>live()&&(await currentEmployee(owner))?.authenticated===true&&await canRead(owner)===true&&live(),
    assertIssuerScope:async()=>live()&&await issuerMatches(owner)===true&&live(),
    readOnly:s=>{s?.throwIfAborted();if(!live())throw Error('read-not-authorized');return readOnly(owner,s)}
   })
  },dispatch:registry.dispatch
 })
}
