import type {SessionContext} from '../repositories/sessionRepository.ts';
export type GatewayListPort={query:(session:{hotelId:number;actorId:number;sessionId:number},input:{startNum:number;pageSize:number})=>Promise<unknown>};
export async function gatewayListHttp(session:SessionContext,url:URL,port?:GatewayListPort){
 const start=url.searchParams.get('startNum'),size=url.searchParams.get('pageSize'),startNum=Number(start),pageSize=Number(size);
 if([...url.searchParams.keys()].some(k=>!['startNum','pageSize'].includes(k))||url.searchParams.getAll('startNum').length!==1||url.searchParams.getAll('pageSize').length!==1||!/^(0|[1-9][0-9]*)$/.test(start??'')||!/^[1-9][0-9]*$/.test(size??'')||!Number.isSafeInteger(startNum)||startNum>2147483647||!Number.isSafeInteger(pageSize)||pageSize>50)return {status:400,body:{error:'invalid_gateway_list_query'},result:'denied' as const,errorReason:'invalid_gateway_list_query'};
 if(!port)return {status:503,body:{error:'gateway_list_not_configured'},result:'failed' as const,errorReason:'gateway_list_not_configured'};
 try{const body=await port.query({hotelId:session.hotelId,actorId:session.credentialId,sessionId:session.sessionId},{startNum,pageSize});
  if(body&&typeof body==='object'&&'ok' in body&&body.ok===false)return {status:503,body:{error:'gateway_list_vendor_rejected'},result:'failed' as const,errorReason:'gateway_list_vendor_rejected'};
  return {status:200,body};
 }catch(e){const denied=e instanceof Error&&e.message==='gateway-list-not-authorized',code=denied?'gateway_list_not_authorized':'gateway_list_unavailable';return {status:denied?403:503,body:{error:code},result:denied?'denied' as const:'failed' as const,errorReason:code};}
}
