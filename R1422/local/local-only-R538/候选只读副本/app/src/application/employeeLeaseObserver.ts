import type {IncomingMessage,ServerResponse} from 'node:http';
/** Synchronous invalidation for mutations entering this original-product process.
 * Not a SQL change feed: out-of-process writes require a coordinated invalidation source.
 * Leases only restrict sending; they never authorize an employee or replace the final SQL lookup. */
export function createEmployeeLeaseObserver(hotelId:number){
 if(!Number.isSafeInteger(hotelId)||hotelId<=0)throw Error('fixed-lease-hotel-required');
 let epoch=0,inFlight=0,closed=false;
 const advance=()=>{if(epoch===Number.MAX_SAFE_INTEGER){closed=true;return;}epoch++;};
 const current=(input:{hotelId:number;actorId:number;sessionId:number})=>Object.freeze({
  active:!closed&&inFlight===0&&input?.hotelId===hotelId&&[input?.actorId,input?.sessionId].every(n=>Number.isSafeInteger(n)&&n>0),epoch,
 });
 const invalidate=()=>{advance();};
 const wrap=(handler:(req:IncomingMessage,res:ServerResponse)=>Promise<void>)=>async(req:IncomingMessage,res:ServerResponse)=>{
  const path=new URL(req.url||'/','http://local.invalid').pathname;
  const mutation=['POST','PUT','PATCH','DELETE'].includes(req.method||'')&&path.startsWith('/api/')&&
   path!=='/api/auth/login'&&!/^\/api\/hotels\/[1-9][0-9]*\/room-card(?:\/|$)/.test(path)&&
   !(req.method==='POST'&&/^\/api\/hotels\/[1-9][0-9]*\/issuer-diagnostic$/.test(path))&&
   // This one guarded workflow changes only its own human attestation/local registry.
   // Its stages independently recheck original SQL authority; other mutations still invalidate it.
   !/^\/api\/hotels\/[1-9][0-9]*\/existing-issuer-confirmation\/(scope|login|observe|confirm|register|status)$/.test(path);
  if(!mutation)return handler(req,res);
  // Conservative invalidation begins before SQL or authentication awaits, including rejected changes.
  inFlight++;advance();let done=false,handlerDone=false,responseDone=false;
  const settle=()=>{if(done||!handlerDone||!responseDone)return;done=true;inFlight--;advance();};
  const responseEnded=()=>{responseDone=true;settle();};
  res.once('finish',responseEnded);res.once('close',responseEnded);
  try{return await handler(req,res);}
  finally{handlerDone=true;settle();}
 };
 return Object.freeze({current,invalidate,wrap,close:()=>{closed=true;advance();}});
}
