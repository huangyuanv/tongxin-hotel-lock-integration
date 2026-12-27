import type {SessionContext} from '../repositories/sessionRepository.ts';
export type ExistingIssuerConfirmationPort={http:(session:SessionContext,body:Record<string,unknown>,step:'scope'|'login'|'observe'|'confirm'|'register'|'status')=>Promise<{status:number;body:unknown}>};
export async function existingIssuerConfirmationRoute(session:SessionContext,body:Record<string,unknown>,step:'scope'|'login'|'observe'|'confirm'|'register'|'status',port?:ExistingIssuerConfirmationPort){
 const detail={step};
 if(!port||typeof port.http!=='function')return {status:503,body:{error:'existing_issuer_confirmation_not_configured'},result:'failed' as const,errorReason:'existing_issuer_confirmation_not_configured',detail};
 try{
  const reply=await port.http(session,body,step);
  if(!(reply.status>=200&&reply.status<300))return {status:reply.status,body:reply.body,result:'failed' as const,errorReason:'existing_issuer_confirmation_http_failed',detail};
  return {status:reply.status,body:reply.body,result:'success' as const,errorReason:null,detail};
 }catch{return {status:503,body:{error:'existing_issuer_confirmation_unavailable_no_retry'},result:'failed' as const,errorReason:'existing_issuer_confirmation_unavailable_no_retry',detail};}
}
