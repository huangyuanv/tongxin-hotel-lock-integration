import {createHost} from '../R514/host.mjs'
import {roomReadPermission} from '../R517/permission.mjs'
import {RoomCardAccessError} from '../../候选只读副本/app/src/application/authorizeRoomCard.ts'
export function createInspectionHost({access,hotelId,roomId,clock,...ports}){
 const check=roomReadPermission({access,hotelId,roomId,clock})
 return createHost({...ports,async canRead(owner){
  try{return await check(owner)}catch(e){if(e instanceof RoomCardAccessError)return false;throw e}
 }})
}
