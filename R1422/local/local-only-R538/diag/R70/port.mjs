import {currentIssuerBindingRequest} from '../../R52-BC/bind51/current-issuer-binding-contract.mjs';
import {dispatch61} from '../../R52-BC/bind51/dispatch61.mjs';
import {takeReport} from '../R73/observed-read.mjs';
const ready=new WeakMap();
const absentBeforeDispatch=new WeakMap();
export const missingBeforeDispatch=e=>absentBeforeDispatch.get(e);
export function publish(ctx){
 const entry=ready.get(ctx);
 ready.delete(ctx);
 if(!entry)return;
 const {check,event,record}=entry;
 check();
 if(typeof record!=='function')return;
 try{Promise.resolve(record(event)).catch(()=>{})}catch{}
}
// Only for existing trusted mappings. No fallback to an unscoped manufacturer request.
export function registeredRead(opts){
 if(typeof opts.exclusiveLogin!=='function')throw Error('shared-login-guard-required');
 const dispatch=dispatch61(opts);
 return async (s,r,{signal})=>{
  signal.throwIfAborted();
  const req=currentIssuerBindingRequest();
  if(r.method!==req.method||r.contentVersion!==req.contentVersion||r.readOnly!==true||
     !r.data||Array.isArray(r.data)||typeof r.data!=='object'||Reflect.ownKeys(r.data).length)throw Error('invalid-read');
  const c=opts.contexts.get(JSON.stringify([s.hotelId,s.actorId,s.sessionId]));
  if(!c)throw Error('context-required');
  return opts.exclusiveLogin(c,async()=>{
  signal.throwIfAborted();
  const instance=c.host;
  const x=await Promise.resolve().then(()=>opts.sources.snapshot(c,s,signal)).catch(error=>{
   try{Promise.resolve(opts.recordBinding?.({snapshotPhase:'before-dispatch'})).catch(()=>{})}catch{}
   const cause=error?.message==='transaction-rejected'?error.cause:error
   if(cause?.message==='registration-not-unique'&&['missing','multiple'].includes(cause.registrationStage)){
     const local=new Error('local-registration-'+cause.registrationStage)
     absentBeforeDispatch.set(local,local.message)
     throw local
   }
   throw error
  });
  if(c.host!==instance||!Number.isSafeInteger(x.trustedRevision)||x.trustedRevision<0||
    typeof x.sessionRef!=='string'||!x.sessionRef.trim())throw Error('host-generation-required');
  signal.throwIfAborted();
  const body=await dispatch(c,s,x,req,signal);
  signal.throwIfAborted();
  // Fresh key forces a new registry read after transport.
  const fresh=Object.freeze({...s});
  const after=await Promise.resolve().then(()=>opts.sources.snapshot(c,fresh,signal)).catch(error=>{
   try{Promise.resolve(opts.recordBinding?.({snapshotPhase:'after-response'})).catch(()=>{})}catch{}
   throw error
  });
  signal.throwIfAborted();
  if(c.host!==instance||opts.contexts.get(JSON.stringify([s.hotelId,s.actorId,s.sessionId]))!==c||
     !after.authorized||!after.authenticated||!after.active||after.expiresAt<=opts.clock()||
     Object.keys(x).some(k=>after[k]!==x[k]))throw Error('scope-changed');
  const report=takeReport(body);
  ready.set(s,{...report,check(){
   signal.throwIfAborted();
   const live=opts.sources.peek(c,fresh);
   if(c.host!==instance||opts.contexts.get(JSON.stringify([s.hotelId,s.actorId,s.sessionId]))!==c||
      Object.keys(x).some(k=>live[k]!==x[k]))throw Error('scope-changed');
  }});
  return body;
  });
 };
}

