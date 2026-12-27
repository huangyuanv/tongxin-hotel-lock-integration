import { evaluatePermission } from '../domain/permission.ts';
import type { Credential, RoleTemplate } from '../domain/permission.ts';
import type { SessionContext } from '../repositories/sessionRepository.ts';
import type { RoomRef } from '../repositories/roomRepository.ts';

export class RoomCardAccessError extends Error {
  readonly reason: string;
  constructor(reason: string) { super('Room-card request denied'); this.reason = reason; }
}

export type RoomCardAccessSources = {
  rooms: { listRoomsByHotel(hotelId: number): Promise<RoomRef[]> };
  templates: { getCredentialWithTemplate(hotelId: number, credentialId: number): Promise<{ credential: Credential; template: RoleTemplate } | null> };
};

/** 当前会话由HTTP会话闸门提供；每次确认时再次调用，不缓存岗位或房间授权。 */
export async function authorizeRoomCard(
  sources: RoomCardAccessSources,
  session: SessionContext,
  roomId: number,
  at: Date,
  utcOffsetMinutes = 480,
  op:'issue_card'|'extend_stay'|'checkout'|'report_lost'='issue_card',
): Promise<RoomRef> {
  if (!Number.isSafeInteger(roomId) || roomId <= 0) throw new RoomCardAccessError('invalid_room_id');
  if (session.mustChangePassword || session.expiresAt.getTime() <= at.getTime())
    throw new RoomCardAccessError('session_not_ready');
  const viewer = await sources.templates.getCredentialWithTemplate(session.hotelId, session.credentialId);
  const rooms = await sources.rooms.listRoomsByHotel(session.hotelId);
  return authorizeRoomCardSnapshot(viewer,rooms,session,roomId,at,utcOffsetMinutes,op);
}

/** 仅供同一次请求内逐房间计算；不得跨请求缓存身份、岗位或房态。 */
export function authorizeRoomCardSnapshot(
  viewer: {credential:Credential;template:RoleTemplate}|null,
  rooms: readonly RoomRef[], session:SessionContext,roomId:number,at:Date,utcOffsetMinutes=480,op:'issue_card'|'extend_stay'|'checkout'|'report_lost'='issue_card',
):RoomRef{
  if (!Number.isSafeInteger(roomId) || roomId <= 0) throw new RoomCardAccessError('invalid_room_id');
  if (session.mustChangePassword || session.expiresAt.getTime() <= at.getTime()) throw new RoomCardAccessError('session_not_ready');
  if (!viewer || viewer.credential.hotelId !== session.hotelId || viewer.template.hotelId !== session.hotelId
      || viewer.credential.credentialId !== session.credentialId
      || viewer.credential.roleTemplateId !== viewer.template.roleTemplateId)
    throw new RoomCardAccessError('identity_mismatch');
  const room = rooms.find(r => r.roomId === roomId);
  if (!room) throw new RoomCardAccessError('room_not_found');
  if (room.roomStatus !== 'normal') throw new RoomCardAccessError('room_unavailable');
  const decision = evaluatePermission({ credential: viewer.credential, template: viewer.template,
    op, roomNo: room.roomNo, at, utcOffsetMinutes });
  if (!decision.allowed) throw new RoomCardAccessError(decision.reason);
  // 逐次审批尚无可信审批凭据，不能用网页的approved=true绕过。
  if (decision.needsApproval) throw new RoomCardAccessError('approval_required');
  return { ...room };
}
