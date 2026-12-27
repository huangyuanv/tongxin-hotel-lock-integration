import {currentIssuerBindingRequest} from './current-issuer-binding-contract.mjs';
// Server-only exact read sender. Caller must supply independently confirmed apartment endpoint and normal private session.
// No default network, login, endpoint guessing, retry, redirect, secret logging or device action.
export function createPrivateApartmentBindingSender({endpointContract,tokenProvider,request,msgIdProvider,clock=Date.now}={}){
 const e=endpointContract;
 if(e?.family!=='apartment'||e.confirmed!==true||typeof e.confirmationRef!=='string'||!e.confirmationRef.trim()||typeof e.url!=='string'||!['text/json;charset=utf-8','application/json'].includes(e.contentType)||[tokenProvider,request,msgIdProvider,clock].some(f=>typeof f!=='function'))throw Error('confirmed-apartment-sender-ports-required');
 let url;try{url=new URL(e.url);}catch{throw Error('confirmed-apartment-endpoint-required');}
 // HTTP is an explicit saved official test-root contract, never an automatic HTTPS fallback.
 const documentedHttp=url.protocol==='http:'&&e.transport==='documented-http'&&e.transportConfidentiality===false&&e.environment==='documented-test'&&url.hostname==='t.fixture.invalid'&&url.port===''&&url.pathname==='/';
 if((url.protocol!=='https:'&&!documentedHttp)||url.username||url.password||url.search||url.hash)throw Error('confirmed-apartment-endpoint-required');
 const target=url.href,contentType=e.contentType;
 return async(canonical,options={})=>{
  try{
  const {signal}=options;
  const expected=currentIssuerBindingRequest();
  if(!canonical||JSON.stringify(Object.keys(canonical).sort())!==JSON.stringify(Object.keys(expected).sort())||Object.keys(expected).some(k=>k==='data'?JSON.stringify(canonical.data)!=='{}':canonical[k]!==expected[k]))throw Error('apartment-read-contract-denied');
  if(signal?.aborted)throw Error('apartment-read-aborted');
  let material;try{material=await tokenProvider();}catch{throw Error('apartment-session-unavailable');}
  const at=clock();
  if(material?.family!=='apartment'||typeof material.tokenId!=='string'||!material.tokenId.length||material.tokenId.length>4096||/[\u0000-\u001f\u007f]/u.test(material.tokenId)||!Number.isSafeInteger(material.expiresAt)||!Number.isSafeInteger(at)||material.expiresAt<=at)throw Error('apartment-session-unconfirmed');
  const msgId=msgIdProvider();
  if(!Number.isSafeInteger(msgId)||msgId<1||msgId>2147483647)throw Error('apartment-message-id-unconfirmed');
  let body=JSON.stringify({msgId,method:expected.method,tokenId:material.tokenId,data:{}});
  const expiresAt=material.expiresAt;material=null;
  if(signal?.aborted){body=null;throw Error('apartment-read-aborted');}
  const finalAt=clock();if(!Number.isSafeInteger(finalAt)||finalAt>=expiresAt){body=null;throw Error('apartment-session-unconfirmed');}
  try{return await request(target,{method:'POST',headers:{'Content-Type':contentType,'Content-Version':expected.contentVersion},body,signal,redirect:'error',credentials:'omit',cache:'no-store'});}
  catch{throw Error('apartment-read-transport-unavailable');}
  finally{body=null;}
  }catch{throw Error('apartment-binding-read-unavailable');}
 };
}
