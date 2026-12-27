import {sender64} from '../../R52-BC/bind51/sender64.mjs';
import {readBoundedVendorJson} from '../../R52-BC/bind51/bounded-vendor-json.mjs';
import {currentIssuerBindingRequest} from '../../R52-BC/bind51/current-issuer-binding-contract.mjs';
// Additional local rule: reject explicit numeric echo mismatch. Missing echo is unknown.
const pending=new WeakMap();
export function takeReport(body){
 const report=pending.get(body);
 pending.delete(body);
 return report;
}
export function observedRead(options,ports,record){
 return async(c,s,x,req,signal)=>{
  let expected;
  const send=sender64(options,{...ports,msgIdProvider:()=>expected=ports.msgIdProvider()});
  const response=await send(c,s,x,req,signal);
  let body;try{body=await readBoundedVendorJson(response,{signal,maxBytes:65536})}catch(e){if(e.message!=='vendor-response-invalid')throw e;body=null}
  signal.throwIfAborted();
  if(body===null||typeof body!=='object'||Array.isArray(body)){
   const invalid={}
   pending.set(invalid,{event:Object.freeze({method:'unknown',code:null,idOK:null,httpStatus:response.status,issue:response.ok?'invalid-payload':'http-error'}),record})
   return invalid
  }
  const method=body.method===currentIssuerBindingRequest().method?'query':body.method==='apartmentBindingCredit'?'binding-example':'unknown';
  const idOK=Object.hasOwn(body,'msgId') ? Number.isSafeInteger(body.msgId) && body.msgId===expected : null;
  const code=Number.isSafeInteger(body.resultCode)?body.resultCode:null;
  pending.set(body,{event:Object.freeze({method,code,idOK}),record});
  signal.throwIfAborted();
  if(idOK===false){
   const invalid={};
   pending.set(invalid,takeReport(body));
   return invalid;
  }
  return body;
 };
}




