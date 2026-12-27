import type {SessionContext} from '../repositories/sessionRepository.ts';
export type ChannelLockListPort={query:(identity:{hotelId:number;actorId:number;sessionId:number},pagination:{startNum:number;getNum:number})=>Promise<unknown>};
export async function channelLockListHttp(session:SessionContext,url:URL,port?:ChannelLockListPort){
 if(url.search)return {status:400,body:{error:'invalid_channel_lock_query'},errorReason:'invalid_channel_lock_query',result:'denied' as const};
 if(!port)return {status:503,body:{error:'channel_lock_not_configured'},errorReason:'channel_lock_not_configured',result:'failed' as const};
 try{
  const raw=await port.query({hotelId:session.hotelId,actorId:session.credentialId,sessionId:session.sessionId},{startNum:0,getNum:20});
  const r=raw as {items?:Record<string,unknown>[];coverage?:string};
  if(!r||r.coverage!=='authorized-mapped-page-only'||!Array.isArray(r.items)||r.items.length>20)throw Error('invalid-channel-result');
  const items=r.items.map(d=>{
   if(!d||!Number.isSafeInteger(d['localDeviceId'])||Number(d['localDeviceId'])<1||d['label']!=='通道锁'||d['cloudState']!=='unverified'||d['physicalConnectionVerified']!==false)throw Error('invalid-channel-result');
   const version=(key:string)=>{const v=d[key];if(v===null||v===undefined)return null;if(typeof v!=='string'||v.length>256)throw Error('invalid-channel-result');return v;};
   return {localDeviceId:d['localDeviceId'],label:'通道锁',hardwareVersion:version('hardwareVersion'),softwareVersion:version('softwareVersion'),cloudState:'unverified',physicalConnectionVerified:false};
  });
  if(new Set(items.map(d=>d.localDeviceId)).size!==items.length)throw Error('invalid-channel-result');
  return {status:200,body:{items,coverage:'authorized-mapped-page-only'}};
 }catch(e){const denied=e instanceof Error&&e.message==='channel-lock-not-authorized';return {status:denied?403:503,body:{error:denied?'channel_lock_not_authorized':'channel_lock_unavailable'},errorReason:denied?'channel_lock_not_authorized':'channel_lock_unavailable',result:denied?'denied' as const:'failed' as const};}
}
