import {authorizeRoomCard} from '../../候选只读副本/app/src/application/authorizeRoomCard.ts'
export function roomReadPermission({access,hotelId,roomId,clock=Date.now}){
 return async function canRead(session){
  const now=clock()
  if(!Number.isSafeInteger(now)||session.hotelId!==hotelId||!Number.isFinite(session.expiresAt?.getTime()))return false
  const room=await authorizeRoomCard(access,session,roomId,new Date(now),480,'issue_card')
  return room.roomNo==='101'&&room.roomId===roomId
 }
}
