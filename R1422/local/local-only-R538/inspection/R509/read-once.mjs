import {summarizeRead} from '../R507/read.mjs'
// One closure per approved action. Host owns authorization and exclusive device queue.
export function prepareRead({authorize,readOnly,signal}){
 if(typeof authorize!=='function'||typeof readOnly!=='function')throw Error('missing-read-adapter')
 let consumed=false
 return async function once(){
  if(consumed)throw Error('already-consumed')
  consumed=true
  const current=async()=>{
   signal?.throwIfAborted()
   if(await authorize()!==true)throw Error('read-not-authorized')
   signal?.throwIfAborted()
  }
  await current()
  const response=await readOnly(signal);let result;try{result=await summarizeRead(response,signal)}catch(e){await current();throw e}
  await current()
  return result
 }
}
