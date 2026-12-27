import {queueRead} from '../R511/queue.mjs'
// Scope and permissions supplied by the host, never by the request body.
export function prepareHandler({assertCurrentEmployee,assertIssuerScope,readOnly,signal}){
 const action=queueRead({assertCurrentEmployee,assertIssuerScope,readOnly,signal})
 const reject=(status,reason)=>({status,body:{reason,automaticRetry:false}})
 return async ({method,body})=>{
  if(method!=='POST')return reject(405,'method')
  if(!body||Object.getPrototypeOf(body)!==Object.prototype||Reflect.ownKeys(body).length!==1||
    Object.getOwnPropertyDescriptor(body,'confirmation')?.value!=='READ_CARD_ONCE')return reject(400,'confirmation')
  try{return {status:200,body:await action()}}
  catch(e){
   if(e?.message==='duplicate-read')return reject(409,'already-handled')
   if(signal?.aborted)return reject(408,'cancelled')
   if(e?.message==='read-not-authorized')return reject(403,'permission')
   return reject(503,e?.message==='inspection-limit'?'inspection-limit':'read-unconfirmed')
  }
 }
}
