import type {SessionContext} from '../repositories/sessionRepository.ts';
export type CurrentIssuerBindingPort={query:(session:{hotelId:number;actorId:number;sessionId:number})=>Promise<unknown>};
export async function currentIssuerBindingHttp(session:SessionContext,url:URL,port?:CurrentIssuerBindingPort){
 if(url.search)return {status:400,body:{error:'invalid_current_issuer_query'},result:'denied' as const,errorReason:'invalid_current_issuer_query'};
 if(!port)return {status:503,body:{error:'current_issuer_not_configured'},result:'failed' as const,errorReason:'current_issuer_not_configured'};
 try{const raw=await port.query({hotelId:session.hotelId,actorId:session.credentialId,sessionId:session.sessionId});
  if(!raw||typeof raw!=='object')throw Error('invalid-binding-result');
  const r=raw as Record<string,unknown>;
  if(typeof r['bound']!=='boolean'||r['connectionVerified']!==false)throw Error('invalid-binding-result');
  if(!r['bound'])return {status:200,body:{bound:false,connectionVerified:false}};
  if(!Number.isSafeInteger(r['localIssuerId'])||Number(r['localIssuerId'])<1)throw Error('invalid-binding-result');
  const version=(key:string)=>{const v=r[key];if(v===null||v===undefined)return null;if(typeof v!=='string'||v.length>256)throw Error('invalid-binding-result');return v;};
  if(!['cloud-online','cloud-offline','unknown'].includes(String(r['cloudState']))||!['supported','unsupported','unknown'].includes(String(r['fingerprintSupport'])))throw Error('invalid-binding-result');
  return {status:200,body:{bound:true,localIssuerId:r['localIssuerId'],hardwareVersion:version('hardwareVersion'),softwareVersion:version('softwareVersion'),cloudState:r['cloudState'],fingerprintSupport:r['fingerprintSupport'],connectionVerified:false}};
 }
 catch(e){if(e instanceof Error&&e.message==='manufacturer-auth-unconfirmed')return {status:403,body:{error:'current_issuer_manufacturer_auth_unconfirmed'},result:'denied' as const,errorReason:'current_issuer_manufacturer_auth_unconfirmed'};
 if(e instanceof Error&&['sequence-unconfirmed','issuer-binding-identity-unconfirmed','current-binding-device-mismatch'].includes(e.message))return {status:503,body:{error:'current_issuer_identity_unconfirmed'},result:'failed' as const,errorReason:e.message==='sequence-unconfirmed'?'issuer_sequence_unconfirmed':'issuer_identity_unconfirmed'};const denied=e instanceof Error&&e.message==='current-binding-not-authorized',code=denied?'current_issuer_not_authorized':'current_issuer_unavailable';return {status:denied?403:503,body:{error:code},result:denied?'denied' as const:'failed' as const,errorReason:e instanceof Error&&e.message==='context-required'?'current_issuer_context_missing':code};}
}
