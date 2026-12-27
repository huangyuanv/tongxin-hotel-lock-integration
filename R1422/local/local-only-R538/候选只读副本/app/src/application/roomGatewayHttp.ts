import type {SessionContext} from '../repositories/sessionRepository.ts';
export type RoomGatewayPort={query:(session:{hotelId:number;actorId:number;sessionId:number},input:{roomId:number})=>Promise<unknown>};
/** Runs inside original authenticated/tenant-scoped/audited route handling. */
export async function roomGatewayHttp(session:SessionContext,url:URL,port?:RoomGatewayPort){
 const raw=url.searchParams.get('roomId'),roomId=Number(raw);
 if([...url.searchParams.keys()].some(k=>k!=='roomId')||url.searchParams.getAll('roomId').length!==1||! /^[1-9][0-9]*$/.test(raw??'')||!Number.isSafeInteger(roomId))return {status:400,body:{error:'invalid_room_gateway_query'},result:'denied' as const,errorReason:'invalid_room_gateway_query'};
 if(!port)return {status:503,body:{error:'room_gateway_not_configured'},result:'failed' as const,errorReason:'room_gateway_not_configured'};
 try{const body=await port.query({hotelId:session.hotelId,actorId:session.credentialId,sessionId:session.sessionId},{roomId});
  if(body&&typeof body==='object'&&'ok' in body&&body.ok===false)return {status:503,body:{error:'room_gateway_vendor_rejected'},result:'failed' as const,errorReason:'room_gateway_vendor_rejected',targetId:String(roomId)};
  return {status:200,body,targetId:String(roomId)};}
 catch(error){const denied=error instanceof Error&&error.message==='room-gateway-not-authorized',code=denied?'room_gateway_not_authorized':'room_gateway_unavailable';return {status:denied?403:503,body:{error:code},result:denied?'denied' as const:'failed' as const,errorReason:code};}
}
