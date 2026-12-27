import {prepareHandler} from '../R512/handler.mjs'
import {randomUUID} from 'node:crypto'
// One registry per issuer host. Owner is a stable server-side context object.
export function createReadRegistry(now=()=>performance.now()){
 let slot
 const deny=()=>({status:409,body:{reason:'read-not-current',automaticRetry:false}})
 return Object.freeze({
  prepare(owner,ports){
   if(!owner||typeof owner!=='object')throw Error('invalid-owner')
   if(slot&&(slot.busy||now()<slot.until))throw Error('already-prepared')
   const id=randomUUID()
   slot={id,owner,handle:prepareHandler(ports),until:now()+30000,busy:false}
   return id
  },
  async dispatch(owner,id,request){
   const item=slot
   if(!item||item.owner!==owner||item.id!==id||item.busy||now()>=item.until)return deny()
   item.busy=true
   try{return await item.handle(request)}finally{slot=undefined}
  }
 })
}
