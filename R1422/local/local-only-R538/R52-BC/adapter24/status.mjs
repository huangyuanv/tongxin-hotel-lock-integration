import {bindStatus} from '../read23/status.mjs';
// Supply a read-only executor and read_device authorization bound to the same transaction.
export function statusAdapter({hotelId,roomId,localIssuerId,contexts,guard,readDevice,run,lease,clock}){
 if(!(contexts instanceof Map)||![hotelId,roomId,localIssuerId].every(n=>Number.isSafeInteger(n)&&n>0)||
 ![guard,readDevice,run,lease,clock].every(f=>typeof f==='function'))throw Error('invalid-status-dependencies');
 const lookup=k=>contexts.get(JSON.stringify([k.hotelId,k.actorId,k.sessionId]));
 const authorize=async k=>await readDevice(Object.freeze({hotelId,actorId:k.actorId,sessionId:k.sessionId}),roomId)===true;
 const query=async(statement,p)=>{
  if(p.hotelId!==hotelId||p.roomId!==roomId||p.localIssuerId!==localIssuerId)throw Error('scope-changed');
  const result=await run(statement,p);
  if(!Array.isArray(result?.recordset))throw Error('invalid-status-result');
  return result.recordset;
 };
 return bindStatus({hotelId,roomId,localIssuerId,guard,lookup,authorize,query,lease,clock});
}
