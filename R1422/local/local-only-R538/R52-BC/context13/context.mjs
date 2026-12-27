import { AsyncLocalStorage } from 'node:async_hooks';
const scope=new AsyncLocalStorage();
// Decorate businessHandler, preserve normal response completion.
export function scopedHandler(handler){
 return async function(req,res,...args){
  if(req.method!=='POST'||!/^\/api\/hotels\/[1-9]\d*\/existing-issuer-confirmation\/login(?:\?|$)/.test(req.url))
   return scope.run(undefined,()=>handler.call(this,req,res,...args));
  const ctrl=new AbortController();
  const stop=reason=>{if(!ctrl.signal.aborted)ctrl.abort(new Error(reason))};
  const end=()=>stop('response-already-ended');
  const close=()=>res.writableFinished?end():stop('client-disconnected');
  const aborted=()=>stop('request-aborted');
  const check=()=>{
   if(req.aborted)aborted();
   if(res.writableEnded)end();
   if(res.destroyed)close();
   if(ctrl.signal.aborted)throw ctrl.signal.reason;
  };
  req.once('aborted',aborted);res.once('finish',end);res.once('close',close);
  try{
   return await scope.run({check,signal:ctrl.signal},()=>handler.call(this,req,res,...args));
  }finally{
   req.off('aborted',aborted);res.off('finish',end);res.off('close',close);
   stop('handler-returned');
  }
 };
}
// Only around the login operation in the three-argument port, before HTTP response.
export async function duringLogin(perform){
 const ctx=scope.getStore();
 if(!ctx)throw Error('missing-request-context');
 ctx.check();
 const result=await perform(ctx.signal,ctx.check);
 ctx.check();
 return result;
}
