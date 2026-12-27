import type {SessionContext} from '../repositories/sessionRepository.ts';
export type PowerHistoryPort={query:(session:{hotelId:number;actorId:number;sessionId:number},input:{roomId:number;startTime:number;endTime:number;startNum:number;getNum:number})=>Promise<unknown>};
/** Invoked only after the original HTTP authentication and tenant gates. */
export async function powerHistoryHttp(session:SessionContext,url:URL,port?:PowerHistoryPort){
 const keys=['roomId','startTime','endTime','startNum','getNum'];
 if([...url.searchParams.keys()].some(k=>!keys.includes(k))||keys.some(k=>url.searchParams.getAll(k).length!==1||! /^(0|[1-9][0-9]*)$/.test(url.searchParams.get(k)??'')))
  return {status:400,body:{error:'invalid_power_history_query'},result:'denied' as const,errorReason:'invalid_power_history_query'};
 const values=keys.map(k=>Number(url.searchParams.get(k)));
 if(values.some(v=>!Number.isSafeInteger(v))||values[0]!<=0||values[4]!<1||values[4]!>100)
  return {status:400,body:{error:'invalid_power_history_query'},result:'denied' as const,errorReason:'invalid_power_history_query'};
 if(!port)return {status:503,body:{error:'power_history_not_configured'},result:'failed' as const,errorReason:'power_history_not_configured'};
 try{
  const body=await port.query({hotelId:session.hotelId,actorId:session.credentialId,sessionId:session.sessionId},{roomId:values[0]!,startTime:values[1]!,endTime:values[2]!,startNum:values[3]!,getNum:values[4]!});
  if(body&&typeof body==='object'&&'ok' in body&&body.ok===false)return {status:503,body:{error:'power_history_vendor_rejected'},result:'failed' as const,errorReason:'power_history_vendor_rejected',targetId:String(values[0])};
  return {status:200,body,targetId:String(values[0])};
 }catch(error){
  const reason=error instanceof Error?error.message:'';
  const status=reason==='invalid-power-query'?400:reason==='power-query-not-authorized'?403:503;
  // Never echo a vendor exception, credential, room mapping or raw transport error.
  const code=status===400?'invalid_power_history_query':status===403?'power_history_not_authorized':'power_history_unavailable';
  return {status,body:{error:code},result:status===503?'failed' as const:'denied' as const,errorReason:code};
 }
}
