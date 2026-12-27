import type {SessionContext} from '../repositories/sessionRepository.ts';
export type ElevatorBuildingListPort={query:(identity:{hotelId:number;actorId:number;sessionId:number})=>Promise<unknown>};
export async function elevatorBuildingListHttp(session:SessionContext,url:URL,port?:ElevatorBuildingListPort){
 if(url.search)return {status:400,body:{error:'invalid_elevator_mapping_query'},errorReason:'invalid_elevator_mapping_query',result:'denied' as const};
 if(!port)return {status:503,body:{error:'elevator_mapping_not_configured'},errorReason:'elevator_mapping_not_configured',result:'failed' as const};
 try{
  const raw=await port.query({hotelId:session.hotelId,actorId:session.credentialId,sessionId:session.sessionId});
  const r=raw as {items?:Record<string,unknown>[];coverage?:string;executionEnabled?:boolean};
  if(!r||r.coverage!=='authorized-local-floor-mappings-only'||r.executionEnabled!==false||!Array.isArray(r.items)||r.items.length>200)throw Error('invalid-elevator-result');
  const items=r.items.map(x=>{
   if(!x||!Number.isSafeInteger(x['localFloorId'])||Number(x['localFloorId'])<1||x['mappingMatched']!==true||x['authorizationVerified']!==false||x['physicalConnectionVerified']!==false)throw Error('invalid-elevator-result');
   return {localFloorId:x['localFloorId'],mappingMatched:true,authorizationVerified:false,physicalConnectionVerified:false};
  });
  if(new Set(items.map(x=>x.localFloorId)).size!==items.length)throw Error('invalid-elevator-result');
  return {status:200,body:{items,coverage:'authorized-local-floor-mappings-only',executionEnabled:false}};
 }catch(e){const denied=e instanceof Error&&e.message==='elevator-not-authorized';const error=denied?'elevator_mapping_not_authorized':'elevator_mapping_unavailable';return {status:denied?403:503,body:{error},errorReason:error,result:denied?'denied' as const:'failed' as const};}
}
