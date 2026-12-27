// Use only composition-owned employee leases and current authenticated contexts.
export function hostChecks(host){
 const {hotelId,roomId,localIssuerId,contexts,currentLease,clock,isClosed,makeReadDevice,runTransaction}=host;
 const lease=s=>{
  if(isClosed()||s.hotelId!==hotelId)throw Error('scope');
  const l=currentLease({...s,roomId,localIssuerId});
  if(l?.active!==true||!Number.isSafeInteger(l.epoch)||l.epoch<0)throw Error('inactive');
  return l.epoch;
 };
 return {...host,
  async authorize(s,{signal}){
   signal.throwIfAborted();
   const revision=lease(s);
   const verify=()=>{signal.throwIfAborted();if(lease(s)!==revision)throw Error('changed')};
   const allowed=await runTransaction(async db=>{
    verify();
    const reader=makeReadDevice(Object.freeze({query:(...a)=>db.query(...a)}));
    const result=await reader(s,roomId);
    verify();
    return result===true;
   },verify);
   verify();
   return {allowed:allowed===true,revision};
  },
  async inspect(s,{signal}){
   signal.throwIfAborted();
   const c=contexts.get(JSON.stringify([s.hotelId,s.actorId,s.sessionId]));
   const fail=authStage=>{
    try{Promise.resolve(host.recordBinding?.({authStage})).catch(()=>{})}catch{}
    return 'unknown'
   };
   if(!c)return fail('context');
   if(!['hotelId','actorId','sessionId'].every(k=>s[k]===c.identity?.[k]))return fail('identity');
   if(!c.scopeDeclared)return fail('scope');
   if(c.authenticated!==true)return fail('unconfirmed');
   if(c.authenticationLeaseEpoch!==lease(s))return fail('epoch');
   if(!Number.isSafeInteger(c.authenticationExpiresAt))return fail('invalid-expiry');
   if(c.authenticationExpiresAt<=clock())return fail('expired');
   if(typeof c.host?.bindingState!=='function'||typeof c.host?.readCurrentBinding!=='function')return fail('adapter');
   return 'valid';
  }
 };
}
