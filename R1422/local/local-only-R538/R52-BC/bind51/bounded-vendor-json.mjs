// Response reader only: no URL, HTTP client, credentials, login or retry.
// Limits are local policy, never manufacturer capability claims.
export async function readBoundedVendorJson(response,{maxBytes=262144,signal}={}){
 if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>1048576)throw Error('vendor-response-limit-invalid');
 let reader,body;const decoder=new TextDecoder('utf-8',{fatal:true});
 const cancel=()=>{try{const result=reader?reader.cancel():body?.cancel?.();Promise.resolve(result).catch(()=>{});}catch{}};
 let total=0,text='',complete=false;
 let abortReject;const aborted=new Promise((_,reject)=>{abortReject=reject;});
 const onAbort=()=>{abortReject(Error('vendor-response-aborted'));cancel();};
 try{
  body=response?.body;
  if(!response?.ok||typeof body?.getReader!=='function')throw Error('vendor-response-invalid');
  reader=body.getReader();
  if(signal?.aborted)throw Error('vendor-response-aborted');
  signal?.addEventListener('abort',onAbort,{once:true});
  while(true){
   const {done,value}=await Promise.race([reader.read(),aborted]);
   if(signal?.aborted)throw Error('vendor-response-aborted');
   if(done)break;
   if(!(value instanceof Uint8Array))throw Error('vendor-response-invalid');
   total+=value.byteLength;if(total>maxBytes)throw Error('vendor-response-too-large');
   text+=decoder.decode(value,{stream:true});
  }
  text+=decoder.decode();const parsed=JSON.parse(text);
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('vendor-response-invalid');
  complete=true;return parsed;
 }catch(e){if(e instanceof Error&&['vendor-response-aborted','vendor-response-too-large'].includes(e.message))throw e;throw Error('vendor-response-invalid');}
 finally{try{signal?.removeEventListener('abort',onAbort);}catch{}if(!complete)cancel();try{reader?.releaseLock();}catch{}}
}
