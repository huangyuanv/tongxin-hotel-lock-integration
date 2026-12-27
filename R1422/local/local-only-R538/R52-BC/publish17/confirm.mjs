import {duringLogin} from '../context13/context.mjs';
// Called inside existing guarded branch after scopedRead is constructed.
export async function confirmLogin({login,check,currentLease,inScope,clock,c}){
 let published=false;
 try{return await duringLogin(async(signal,alive)=>{
  const recheck=async (...result)=>{
   alive();
   const verified=await check(...result);
   alive();
   return verified;
  };
  const result=await login(c.host,()=>recheck(),signal);
  const {end,epoch}=await recheck(result);
  const live=currentLease(),now=clock();
  if(!inScope()||live?.active!==true||live.epoch!==epoch||!Number.isSafeInteger(now)||!Number.isSafeInteger(end)||end<=now)
   throw Error('manufacturer-login-unconfirmed');
  alive();
  c.authenticationExpiresAt=end;c.authenticationLeaseEpoch=epoch;
  c.authenticated=true;published=true;
  return {status:200,body:{authenticated:true,credentialsOnlyInLocalTerminal:true,executionEnabled:false}};
 });}catch(error){
  if(!published)throw error;
  throw Object.assign(Error("published-response-unknown"),{localPublished:true,delivery:"unknown",automaticRetry:false});
 }
}


