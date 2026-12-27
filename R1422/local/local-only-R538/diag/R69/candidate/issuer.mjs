import {createDiagnostic as core, captureContext, result} from './core.mjs';
export function createDiagnostic(deps, timeoutMs=8000){
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>8000) throw RangeError('deadline');
  const active=new Map();
  async function run(input){
    const ctx=captureContext(input);
    if(!ctx) return result('invalid');
    const key=JSON.stringify(ctx);
    if(active.has(key)) return result('busy');
    const job=new AbortController();
    active.set(key,job);
    const end=performance.now()+timeoutMs;
    let stage='denied';
    const timeout=Promise.withResolvers();
    function expire(){
      if(job.signal.aborted) return;
      timeout.resolve(result(stage));
      job.abort();
    }
    const timer=setTimeout(expire,timeoutMs);
    function check(){
      if(performance.now()>=end) expire();
      job.signal.throwIfAborted();
      if(active.get(key)!==job) throw Error('superseded');
    }
    const wrap=(name,status)=>async(...args)=>{
      check();
      stage=status;
      const value=await deps[name](...args,{signal:job.signal});
      check();
      return value;
    };
    const task=core({
      authorize:wrap('authorize','denied'),
      authenticate:wrap('authenticate','auth-unknown'),
      readBinding:wrap('readBinding','binding-unknown'),
      readLocal:wrap('readLocal','local-unknown')
    }).run(ctx).then(value=>{
      check();
      return value;
    }).catch(()=>result(stage)).finally(()=>{
      clearTimeout(timer);
      if(active.get(key)===job) active.delete(key);
    });
    return Promise.race([timeout.promise,task]);
  }
  return Object.freeze({run});
}

// Mount separately behind the host's authenticated session middleware.
export function diagnosticHandler(deps,timeoutMs){
  const port=createDiagnostic(deps,timeoutMs);
  return async function handle(session,url){
    if(url.search) return {status:400,body:{error:'unexpected_query'}};
    const body=await port.run({hotelId:session?.hotelId,actorId:session?.credentialId,sessionId:session?.sessionId});
    const status=({invalid:401,denied:403,busy:409,observed:200})[body.status]??503;
    return {status,body};
  };
}
