import {sender64} from './sender64.mjs'
import {readBoundedVendorJson} from './bounded-vendor-json.mjs'
export function read65(options,privatePorts){
 const send=sender64(options,privatePorts)
 return async(c,s,x,req,signal)=>{
  return observeQueryResponse(()=>send(c,s,x,req,signal),readBoundedVendorJson,signal,options.recordBinding)
 }
}
async function observeQueryResponse(send,parse,signal,record){
 function note(queryPhase){
  try{Promise.resolve(record?.({queryPhase})).catch(()=>{})}catch{}
 }
 note('adapter-entered')
 const response=await send()
 note('response-received')
 const result=await parse(response,{signal,maxBytes:65536})
 signal.throwIfAborted()
 note('response-parsed')
 return result
}
