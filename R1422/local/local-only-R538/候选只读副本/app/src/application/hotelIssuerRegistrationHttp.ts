import type {SessionContext} from '../repositories/sessionRepository.ts';
export type HotelIssuerRegistrationPort={
 /** Trusted source must verify hotel-level registration permission/approval and manual evidence review, not room bind_device. No manufacturer calls here. */
 preview:(identity:{hotelId:number;actorId:number;sessionId:number},input:{deviceSeq:string})=>Promise<unknown>;
 /** Bind directly to the independently reviewed createHotelIssuerRegistration(...).register. */
 register:(identity:{hotelId:number;actorId:number;sessionId:number},input:{deviceSeq:string;vendorIssuerId:string;evidenceRef:string;confirmation:string})=>Promise<unknown>;
};
const text=(x:unknown,max=256):x is string=>typeof x==='string'&&x.trim().length>0&&x.length<=max&&!/[\u0000-\u001f\u007f-\u009f]/u.test(x);
export async function hotelIssuerRegistrationHttp(session:SessionContext,body:Record<string,unknown>,step:'preview'|'register',port?:HotelIssuerRegistrationPort){
 const invalid=()=>({status:400,body:{error:'invalid_issuer_registration_input'},result:'denied' as const,errorReason:'invalid_issuer_registration_input'});
 const keys=step==='preview'?['deviceSeq']:['deviceSeq','vendorIssuerId','evidenceRef','confirmation'];
 if(!body||Object.getPrototypeOf(body)!==Object.prototype||Reflect.ownKeys(body).length!==keys.length||keys.some(k=>!Object.hasOwn(body,k))||Object.values(Object.getOwnPropertyDescriptors(body)).some(d=>!Object.hasOwn(d,'value'))||!text(body.deviceSeq,64))return invalid();
 if(step==='register'&&(!text(body.vendorIssuerId)||!text(body.evidenceRef)||body.confirmation!=='REGISTER_ISSUER'))return invalid();
 if(!port||typeof port.preview!=='function'||typeof port.register!=='function')return {status:503,body:{error:'issuer_registration_not_configured'},result:'failed' as const,errorReason:'issuer_registration_not_configured'};
 const identity=Object.freeze({hotelId:session.hotelId,actorId:session.credentialId,sessionId:session.sessionId});
 try{
  if(step==='preview'){
   const raw=await port.preview(identity,{deviceSeq:body.deviceSeq});
   const d=raw as Record<string,unknown>;
   if(!d||d.authorized!==true||d.hotelId!==session.hotelId||d.actorId!==session.credentialId||d.sessionId!==session.sessionId||d.deviceSeq!==body.deviceSeq||!text(d.vendorIssuerId)||!text(d.evidenceRef)||d.manualEvidenceConfirmed!==true||d.executionEnabled!==false)throw Error();
   return {status:200,body:{deviceSeq:d.deviceSeq,vendorIssuerId:d.vendorIssuerId,evidenceRef:d.evidenceRef,manualEvidenceConfirmed:true,executionEnabled:false}};
  }
  const r=await port.register(identity,{deviceSeq:body.deviceSeq,vendorIssuerId:body.vendorIssuerId as string,evidenceRef:body.evidenceRef as string,confirmation:'REGISTER_ISSUER'}) as Record<string,unknown>;
  if(r?.registered!==true||r.hotelId!==session.hotelId||!Number.isSafeInteger(r.localIssuerId)||Number(r.localIssuerId)<1||r.revision!==1||r.executionEnabled!==false||r.physicalConnectionVerified!==false||r.automaticRetry!==false)throw Error();
  return {status:200,body:{registered:true,localIssuerId:r.localIssuerId,revision:1,executionEnabled:false,physicalConnectionVerified:false,automaticRetry:false}};
 }catch(e){const unknown=e instanceof Error&&e.message==='issuer-registration-commit-unknown-no-retry';return {status:503,body:{error:unknown?'issuer_registration_commit_unknown_no_retry':'issuer_registration_unavailable_no_retry'},result:'failed' as const,errorReason:unknown?'issuer_registration_commit_unknown_no_retry':'issuer_registration_unavailable_no_retry'};}
}
