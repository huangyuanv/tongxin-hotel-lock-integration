import type {QueryExecutor} from '../db/executor.ts';
import type {SessionContext} from '../repositories/sessionRepository.ts';
import {DeviceRepository} from '../repositories/deviceRepository.ts';
import {RoomRepository} from '../repositories/roomRepository.ts';
import {createPowerHistoryAuthorization} from './powerHistoryAuthorization.ts';
/** Local association read only, never vendor/issuer authority. No category column exists in the current schema. */
export function createRoomLocalDeviceRead(db:QueryExecutor,clock:()=>Date){
 const permitted=createPowerHistoryAuthorization(db,{clock:()=>clock().getTime(),operation:'read_device',utcOffsetMinutes:480});
 const devices=new DeviceRepository(db),rooms=new RoomRepository(db);
 return async(session:SessionContext,roomId:number)=>{
  const denied=()=>({status:403,body:{error:'room_local_devices_not_authorized'},result:'denied' as const,errorReason:'room_local_devices_not_authorized'});
  const id={hotelId:session.hotelId,actorId:session.credentialId,sessionId:session.sessionId};
  if(!Number.isSafeInteger(roomId)||roomId<1||session.mustChangePassword||session.expiresAt.getTime()<=clock().getTime()||!await permitted(id,roomId))return denied();
  try{
   const matches=(await rooms.listRoomsByHotel(session.hotelId)).filter(x=>x.roomId===roomId);
   if(matches.length!==1||typeof matches[0]!.roomNo!=='string')return denied();
   const rows=(await devices.listDevicesByHotel(session.hotelId)).filter(x=>x.roomId===roomId);
   const seen=new Set<number>();const items=rows.map(x=>{
    if(!Number.isSafeInteger(x.deviceId)||x.deviceId<1||seen.has(x.deviceId))throw Error('invalid');seen.add(x.deviceId);
    if(typeof x.deviceNo!=='string'||!x.deviceNo.trim()||x.deviceNo.length>256||x.firmwareVersion!==null&&(typeof x.firmwareVersion!=='string'||x.firmwareVersion.length>256))throw Error('invalid');
    return {localDeviceId:x.deviceId,localRoomId:roomId,deviceNo:x.deviceNo,firmwareVersion:x.firmwareVersion,deviceCategory:'unknown',physicalConnectionVerified:false};
   });
   if(!await permitted(id,roomId)||session.expiresAt.getTime()<=clock().getTime())return denied();
   return {status:200,body:{localRoomId:roomId,roomNo:matches[0]!.roomNo,items,coverage:'authorized-local-room-associations-only',vendorIdentityVerified:false,executionEnabled:false}};
  }catch{return {status:503,body:{error:'room_local_devices_unavailable'},result:'failed' as const,errorReason:'room_local_devices_unavailable'};}
 };
}
