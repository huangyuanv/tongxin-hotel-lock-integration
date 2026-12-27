import {evaluatePermission,type OpCode} from '../domain/permission.ts';
import {RoomCardAccessError,type RoomCardAccessSources} from './authorizeRoomCard.ts';
import type {SessionContext} from '../repositories/sessionRepository.ts';
import {roomSaleState,normalizeDeparture} from '../domain/frontDesk.ts';
import type {FrontDeskRepository} from '../repositories/frontDeskRepository.ts';
const actions={checkin:'checkin_guest',checkout:'checkout_guest',clean:'confirm_room_clean'} as const;
export class FrontDeskService{
 private access:RoomCardAccessSources;private repo:FrontDeskRepository;private clock:()=>Date;
 constructor(access:RoomCardAccessSources,repo:FrontDeskRepository,clock:()=>Date=()=>new Date()){this.access=access;this.repo=repo;this.clock=clock;}
 private async authorize(session:SessionContext,roomId:number,op:OpCode){
  const now=this.clock();
  if(session.mustChangePassword||session.expiresAt.getTime()<=now.getTime())throw new RoomCardAccessError('session_not_ready');
  const viewer=await this.access.templates.getCredentialWithTemplate(session.hotelId,session.credentialId);
  if(!viewer||viewer.credential.hotelId!==session.hotelId||viewer.template.hotelId!==session.hotelId||viewer.credential.credentialId!==session.credentialId||viewer.credential.roleTemplateId!==viewer.template.roleTemplateId)throw new RoomCardAccessError('identity_mismatch');
  const room=(await this.access.rooms.listRoomsByHotel(session.hotelId)).find(r=>r.roomId===roomId);
  if(!room)throw new RoomCardAccessError('room_not_found');
  const decision=evaluatePermission({...viewer,op,roomNo:room.roomNo,at:now,utcOffsetMinutes:480});
  if(!decision.allowed)throw new RoomCardAccessError(decision.reason);
  if(decision.needsApproval)throw new RoomCardAccessError('approval_required');
 }
 async list(session:SessionContext){
  const rooms=await this.access.rooms.listRoomsByHotel(session.hotelId),allowed=new Set<number>();
  for(const room of rooms){try{await this.authorize(session,room.roomId,'view_frontdesk');allowed.add(room.roomId);}catch(e){if(!(e instanceof RoomCardAccessError))throw e;}}
  if(!allowed.size)throw new RoomCardAccessError('op_not_permitted');
  const rows=await this.repo.list(session.hotelId);
  return {items:rows.filter(r=>allowed.has(Number(r['room_id']))).map(r=>{
   const status=r['room_status'],clean=r['housekeeping'];
   if(!['normal','out_of_service','disabled'].includes(String(status))||!['unknown','clean','dirty'].includes(String(clean)))throw Error('invalid_frontdesk_state');
   return {roomId:Number(r['room_id']),roomNo:String(r['room_no']),buildingName:r['building_name'],floorName:r['floor_name'],roomType:r['type_name']??null,
    state:roomSaleState({roomStatus:status as 'normal'|'out_of_service'|'disabled',occupied:!!r['stay_id'],housekeeping:clean as 'unknown'|'clean'|'dirty'}),
    stayId:r['stay_id']??null,revision:Number(r['revision']),guestLabel:r['guest_label']??null,arrival:r['arrival_at']??null,departure:r['departure_at']??null};
  })};
 }
 async events(session:SessionContext){
  const view=await this.list(session);
  const rows=await this.repo.events(session.hotelId,view.items.map(room=>room.roomId));
  return {items:rows.map(row=>{
   if(!['checkin','checkout','clean','renew','change_room'].includes(String(row['action'])))throw Error('invalid_frontdesk_event');
   const roomId=Number(row['room_id']);
   if(!Number.isSafeInteger(roomId)||roomId<=0||!view.items.some(room=>room.roomId===roomId))throw Error('invalid_frontdesk_event_room');
   return {eventId:String(row['event_id']),roomId,roomNo:String(row['room_no']),action:String(row['action']),occurredAt:row['created_at']};
  })};
 }
 async transition(session:SessionContext,input:{roomId:number;revision:number;action:'checkin'|'checkout'|'clean';stay?:{guestLabel:string;arrival:string;departure:string}}){
  if(!Object.hasOwn(actions,input.action))throw new RoomCardAccessError('invalid_action');
  await this.authorize(session,input.roomId,actions[input.action]);
  return this.repo.transition({...input,hotelId:session.hotelId,actorId:session.credentialId});
 }
 /**
  * 续住业务登记。单独一个方法而不是 transition 的第四个 action：
  *  - 它需要的是 extend_stay 岗位权限，不是 checkin/checkout 那一组；
  *  - 它只接受 departure 一个业务字段，字段集合与 transition 不同，混在一起校验会更难讲清。
  * 时间形状在这里就归一为 ISO（非法直接按 invalid_fields 拒绝，不落到「结果待核对」）；
  * 新旧先后的数值比较必须留给同事务 SQL，见 repository.renew 的注释。
  */
 async renew(session:SessionContext,input:{roomId:number;revision:number;departure:string}){
  if(!Number.isSafeInteger(input.roomId)||input.roomId<=0||!Number.isSafeInteger(input.revision)||input.revision<0)throw new RoomCardAccessError('invalid_fields');
  if(typeof input.departure!=='string')throw new RoomCardAccessError('invalid_fields');
  let departure:string;
  try{departure=normalizeDeparture(input.departure);}catch{throw new RoomCardAccessError('invalid_fields');}
  await this.authorize(session,input.roomId,'extend_stay');
  return this.repo.renew({hotelId:session.hotelId,roomId:input.roomId,actorId:session.credentialId,revision:input.revision,departure});
 }
 /**
  * 换房：两边都要有 `change_room` 权限。
  *
  * 只校验原房是不够的 —— 那等于允许把客人「推进」一间自己无权操作的房间，
  * 之后的续住、退房、发卡都会卡在权限上，现场只会投诉「换完就动不了了」。
  * 这里只改业务状态；原卡与新卡是另外两步，失败不回滚换房（见前端提示）。
  */
 /** Read-only defaults for one-window change-room handling; never accepts replacement guest data. */
 async previewChangeRoom(session:SessionContext,input:{roomId:number;targetRoomId:number;revision:number;targetRevision:number}){
  const plan=await this.changeRoomPlan(session,input);
  const departure=plan.source['departure_at'];
  const expires=departure instanceof Date?departure.toISOString():String(departure??'');
  if(!Number.isFinite(Date.parse(expires)))throw new RoomCardAccessError('not_checked_in');
  return {sourceRoomId:input.roomId,targetRoomId:input.targetRoomId,revision:input.revision,targetRevision:input.targetRevision,
   guestLabel:String(plan.source['guest_label']??''),arrival:plan.source['arrival_at'],departure:expires,
   requiresGuestReentry:false,cardExecutionReady:false,physicalCardWrittenVerified:false};
 }
 async changeRoom(session:SessionContext,input:{roomId:number;targetRoomId:number;revision:number;targetRevision:number}){
  await this.changeRoomPlan(session,input);
  return this.repo.changeRoom({...input,hotelId:session.hotelId,actorId:session.credentialId});
 }
 private async changeRoomPlan(session:SessionContext,input:{roomId:number;targetRoomId:number;revision:number;targetRevision:number}){
  if(!Number.isSafeInteger(input.roomId)||input.roomId<=0)throw new RoomCardAccessError('invalid_fields');
  if(!Number.isSafeInteger(input.targetRoomId)||input.targetRoomId<=0)throw new RoomCardAccessError('invalid_fields');
  if(input.roomId===input.targetRoomId)throw new RoomCardAccessError('invalid_fields');
  if(!Number.isSafeInteger(input.revision)||input.revision<0)throw new RoomCardAccessError('invalid_fields');
  if(!Number.isSafeInteger(input.targetRevision)||input.targetRevision<0)throw new RoomCardAccessError('invalid_fields');
  await this.authorize(session,input.roomId,'change_room');
  await this.authorize(session,input.targetRoomId,'change_room');
  /* 到这一步两间房都在授权范围内了，可以做一次**友好前置判断**：
     「目标房有人」「目标房是脏房」「原房其实没人」都是柜台常见情况，
     值得一个能读的原因，而不是让事务里的 THROW 变成「结果待核对」。
     注意这只是提前说清楚，**不替代事务里的条件**：并发下真正生效的仍是 SQL 里的锁与判断，
     竞态输了会走 503，那是诚实的「请刷新核对」，不是这里能消灭的。 */
  const 现有=await this.repo.list(session.hotelId);
  const 找=(id:number)=>现有.find(r=>Number(r['room_id'])===id);
  const 原房=找(input.roomId),目标房=找(input.targetRoomId);
  if(!原房||!目标房)throw new RoomCardAccessError('room_not_found');
  if(String(原房['room_status'])!=='normal'||String(目标房['room_status'])!=='normal')throw new RoomCardAccessError('room_unavailable');
  if(!原房['stay_id'])throw new RoomCardAccessError('room_not_occupied');
  if(目标房['stay_id'])throw new RoomCardAccessError('target_room_occupied');
  if(String(目标房['housekeeping'])!=='clean')throw new RoomCardAccessError('target_room_not_clean');
  if(Number(原房['revision'])!==input.revision||Number(目标房['revision'])!==input.targetRevision)throw new RoomCardAccessError('room_changed');
  return {source:原房,target:目标房};
 }
}
