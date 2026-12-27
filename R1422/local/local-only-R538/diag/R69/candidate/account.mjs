import {diagnosticHandler} from './issuer.mjs';
import {captureContext,result} from './core.mjs';

// Construct once per dedicated manufacturer account in the trusted backend.
// All ports are bound to the same immutable hotel/account configuration.
// The host exclusively owns credentials and the authenticated transport.
export function accountDiagnostic(hotelId,ports,timeoutMs=8000){
  if(!Number.isSafeInteger(hotelId)||hotelId<1) throw TypeError('hotel');
  let occupied=false;
  let running;
  let returned=false;
  let uncertain=false;
  function monitor(fn){
    return async (...args)=>{
      const ticket={};
      running=ticket;
      try {return await fn(...args)}
      finally {
        if(running===ticket){
          running=undefined;
          if(returned) occupied=false;
        }
      }
    };
  }
  const handle=diagnosticHandler({
    authorize:monitor((...a)=>ports.authorize(...a)),
    authenticate:monitor(async (ctx,options)=>{
      const {signal}=options;
      const state=await ports.inspect(ctx,options);
      signal.throwIfAborted();
      if(state==='valid'){uncertain=false;return {state:'ok'}}
      if(uncertain||!['initial-approved','expired'].includes(state))return {state:'not-sent'};
      // Do not repeat an indeterminate login on the next poll.
      uncertain=true;
      const reply=await ports.login(ctx,options);
      signal.throwIfAborted();
      if(reply?.state!=='ok'){
        if(reply?.state==='not-sent')uncertain=false;
        return {state:reply?.state==='rejected'?'rejected':reply?.state==='not-sent'?'not-sent':'unknown'};
      }
      if(await ports.inspect(ctx,options)!=='valid')return {state:'unknown'};
      signal.throwIfAborted();
      uncertain=false;
      return {state:'ok'};
    }),
    readBinding:monitor((...a)=>ports.readBinding(...a)),
    readLocal:monitor((...a)=>ports.readLocal(...a))
  },timeoutMs);
  return async (session,url)=>{
    const ctx=captureContext({hotelId:session?.hotelId,actorId:session?.credentialId,sessionId:session?.sessionId});
    if(!ctx||ctx.hotelId!==hotelId)return {status:403,body:result('denied')};
    if(occupied)return {status:409,body:result('busy')};
    occupied=true;
    returned=false;
    try{return await handle({hotelId,credentialId:ctx.actorId,sessionId:ctx.sessionId},url)}
    finally{if(!running)occupied=false;else returned=true}
  };
}
