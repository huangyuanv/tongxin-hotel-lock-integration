import {currentIssuerBindingRequest,currentIssuerBindingResponse} from './current-issuer-binding-contract.mjs';
// Explicit apartment account scope. No login, binding write or default network client.
export function createCurrentIssuerBindingQuery({authorize,resolveScope,getTrustedSession,now=Date.now,timeoutMs=8000}){
 if([authorize,resolveScope,getTrustedSession].some(f=>typeof f!=='function')||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>8000)throw Error('trusted-current-binding-ports-required');
 return Object.freeze({async query(session){
  if(!session||![session.hotelId,session.actorId,session.sessionId].every(v=>Number.isSafeInteger(v)&&v>0))throw Error('current-binding-session-invalid');
  session=Object.freeze({hotelId:session.hotelId,actorId:session.actorId,sessionId:session.sessionId});
  const read=async()=>{if(await authorize(session)!==true)throw Error('current-binding-not-authorized');const rawScope=await resolveScope(session),scope={...rawScope,...(Array.isArray(rawScope?.roomIds)?{roomIds:[...rawScope.roomIds].sort((a,b)=>a-b)}:{})},trusted=await getTrustedSession(session);
   if(scope?.hotelId!==session.hotelId||!Number.isSafeInteger(scope.localIssuerId)||scope.localIssuerId<1||typeof scope.vendorIssuerId!=='string'||!scope.vendorIssuerId||typeof scope.vendorTenantRef!=='string'||!scope.vendorTenantRef||!Number.isSafeInteger(scope.revision)||scope.revision<0||trusted?.family!=='apartment'||trusted.hotelId!==session.hotelId||trusted.actorId!==session.actorId||trusted.sessionId!==session.sessionId||trusted.vendorTenantRef!==scope.vendorTenantRef||!Number.isSafeInteger(trusted.revision)||trusted.revision<0||typeof trusted.sessionRef!=='string'||!trusted.sessionRef||!Number.isSafeInteger(trusted.expiresAt)||trusted.expiresAt<=now()||typeof trusted.query!=='function')throw Error('current-binding-sources-unconfirmed');
   return {scope,trusted,signature:JSON.stringify([scope.hotelId,scope.localIssuerId,scope.vendorIssuerId,scope.vendorTenantRef,scope.revision,scope.roomIds??null,trusted.sessionRef,trusted.revision,trusted.expiresAt])};};
  const initial=await read();const beforeSend=await read();
  if(beforeSend.signature!==initial.signature)throw Error('current-binding-context-changed');
  if(await authorize(session)!==true)throw Error('current-binding-not-authorized');
  let timer,reply;const abort=new AbortController();
  try{reply=await Promise.race([initial.trusted.query(currentIssuerBindingRequest(),{signal:abort.signal}),new Promise((_,reject)=>{timer=setTimeout(()=>{abort.abort();reject(Error('current-binding-timeout'));},timeoutMs);})]);}finally{clearTimeout(timer);}
  const after=await read();if(after.signature!==initial.signature)throw Error('current-binding-context-changed');
  const mapped=currentIssuerBindingResponse(reply);if(!mapped.bound)return {bound:false,connectionVerified:false};
  if(mapped.vendorIssuerId!==initial.scope.vendorIssuerId)throw Error('current-binding-device-mismatch');
  return {bound:true,localIssuerId:initial.scope.localIssuerId,hardwareVersion:mapped.hardwareVersion,softwareVersion:mapped.softwareVersion,cloudState:mapped.cloudState,fingerprintSupport:mapped.fingerprintSupport,connectionVerified:false};
 }});
}



