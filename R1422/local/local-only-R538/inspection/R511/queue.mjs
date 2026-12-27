import {runInTongxinStationQueue} from '../../候选只读副本/tongxin-issue-host.mjs'
import {prepareRead} from '../R509/read-once.mjs'
export function queueRead({assertCurrentEmployee,assertIssuerScope,readOnly,signal}){
 const authorize=async()=>{if(await assertCurrentEmployee()!==true)return false;return await assertIssuerScope()===true}
 const once=prepareRead({authorize,readOnly,signal})
 let claimed=false
 return async()=>{
  if(claimed)throw Error('duplicate-read')
  claimed=true
  return runInTongxinStationQueue('tongxin-current-issuer',once)
 }
}

