import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {assertFirstIssueAvailable as check} from './local/local-only-R538/同op预约创建端口_待审核_20261218.mjs'
const id={hotelId:53,stayId:randomUUID()}
const history=[]
const db={query:async(sql,p)=>{
 assert.match(sql,/UPDLOCK,HOLDLOCK/)
 assert.doesNotMatch(sql,/active|state|operation_id/i)
 return history.filter(h=>h.hotelId===p.hotelId&&h.stayId===p.stayId)
}}
await check(db,id)
for(const state of ['reserved','frozen','expired','unknown']){
 history.splice(0,history.length,{...id,state,active:false,operationId:randomUUID()})
 await assert.rejects(check(db,{...id,operationId:randomUUID()}),/prior-reservation/)
}
await check(db,{...id,hotelId:54})
await check(db,{...id,stayId:randomUUID()})
await assert.rejects(check({query:async()=>undefined},id),/unverified/)
await assert.rejects(check({query:async()=>{throw Error('timeout')}},id),/timeout/)
console.log('9 assertions passed')
