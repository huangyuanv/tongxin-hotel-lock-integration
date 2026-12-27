import {createHash} from 'node:crypto';
import {readBoundedVendorJson} from './bounded-vendor-json.mjs';
// Server-private capability. No default endpoint/request, credential storage, logging or automatic login.
export function createPrivateApartmentAuthProvider({endpointContract,request,clock=Date.now,onSafeStatus}={}){
 const e=endpointContract;
 if(e?.family!=='apartment'||e.confirmed!==true||typeof e.confirmationRef!=='string'||!e.confirmationRef.trim()||typeof e.url!=='string'||e.contentType!=='text/json;charset=utf-8'||typeof request!=='function'||typeof clock!=='function')throw Error('confirmed-apartment-auth-dependencies-required');
 let url;try{url=new URL(e.url);}catch{throw Error('confirmed-apartment-auth-endpoint-required');}
 // HTTP is an explicit saved official test-root contract, never an automatic HTTPS fallback.
 const documentedHttp=url.protocol==='http:'&&e.transport==='documented-http'&&e.transportConfidentiality===false&&e.environment==='documented-test'&&url.hostname==='t.fixture.invalid'&&url.port===''&&url.pathname==='/';
 if((url.protocol!=='https:'&&!documentedHttp)||url.username||url.password||url.search||url.hash)throw Error('confirmed-apartment-auth-endpoint-required');
 const target=url.href,contentType=e.contentType;let material=null,generation=0,loading=false;
 const allowed=new Set(['input_invalid','login_request_started','login_transport_failed','login_known_rejection_500001','login_known_rejection_500002','login_known_rejection_500003','login_known_rejection_500004','login_response_rejected','login_authenticated']);
 const notify=status=>{try{if(allowed.has(status)&&typeof onSafeStatus==='function')onSafeStatus(status);}catch{}};
 const unavailable=()=>Error('apartment-authentication-unavailable');
 return Object.freeze({
  clear(){generation++;material=null;},
  async authenticate(input,options={}){
   if(loading)throw unavailable();
   const mine=++generation;material=null;loading=true;let body=null,stage='input';
   try{
    const {signal}=options;
    if(!input||Object.getPrototypeOf(input)!==Object.prototype||Reflect.ownKeys(input).length!==2||!Object.hasOwn(input,'accountName')||!Object.hasOwn(input,'password'))throw unavailable();
    const descriptors=Object.getOwnPropertyDescriptors(input);if(Object.values(descriptors).some(d=>!Object.hasOwn(d,'value')))throw unavailable();
    const {accountName,password}=input;
    if(typeof accountName!=='string'||!accountName.trim()||accountName.length>256||typeof password!=='string'||!password.length||password.length>4096||/[\u0000-\u001f\u007f]/u.test(accountName)||signal?.aborted)throw unavailable();
    // Official apartmentLogin accepts MD5 login password. Input here is explicitly plaintext and hashed once.
    body=JSON.stringify({method:'apartmentLogin',data:{accountName,password:createHash('md5').update(password,'utf8').digest('hex')}});
    const started=clock();if(!Number.isSafeInteger(started)||started<0)throw unavailable();
    stage='request';notify('login_request_started');
    const response=await request(target,{method:'POST',headers:{'Content-Type':contentType,'Content-Version':'1.0'},body,signal,redirect:'error',credentials:'omit',cache:'no-store'});body=null;stage='response';
    const reply=await readBoundedVendorJson(response,{maxBytes:65536,signal});
    if(reply?.method==='apartmentLogin'&&[500001,500002,500003,500004].includes(reply.resultCode)){stage='known';notify('login_known_rejection_'+reply.resultCode);throw unavailable();}
    if(mine!==generation||signal?.aborted||reply?.method!=='apartmentLogin'||reply.resultCode!==0||!reply.data||typeof reply.data.tokenId!=='string'||!reply.data.tokenId.length||reply.data.tokenId.length>4096||/[\u0000-\u001f\u007f]/u.test(reply.data.tokenId)||!Number.isSafeInteger(reply.data.expireTime)||reply.data.expireTime<1||reply.data.expireTime>604800)throw unavailable();
    const expiresAt=started+reply.data.expireTime*1000,finished=clock();
    if(!Number.isSafeInteger(expiresAt)||!Number.isSafeInteger(finished)||finished<started||finished>=expiresAt)throw unavailable();
    material=Object.freeze({family:'apartment',tokenId:reply.data.tokenId,expiresAt});
    notify('login_authenticated');return Object.freeze({authenticated:true,expiresAt});
   }catch{if(stage!=='known')notify(stage==='input'?'input_invalid':stage==='request'?'login_transport_failed':'login_response_rejected');if(mine===generation)material=null;throw unavailable();}
   finally{body=null;loading=false;}
  },
  tokenProvider(){try{const at=clock();if(!material||!Number.isSafeInteger(at)||at<0||at>=material.expiresAt)throw unavailable();return Object.freeze({...material});}catch{material=null;throw unavailable();}}
 });
}
