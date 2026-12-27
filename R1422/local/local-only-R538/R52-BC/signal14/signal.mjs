export function attemptSignal(lifetime,request){
 if(!request)throw Error('missing-request-signal');
 const signal=lifetime?AbortSignal.any([lifetime,request]):AbortSignal.any([request]);
 signal.throwIfAborted();
 return signal;
}
