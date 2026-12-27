import type {ExistingIssuerConfirmationPort} from '../application/existingIssuerConfirmationRoute.ts';
import {hotelIssuerRegistrationHttp,type HotelIssuerRegistrationPort} from '../application/hotelIssuerRegistrationHttp.ts';
import type {ElevatorBuildingListPort} from '../application/elevatorBuildingListHttp.ts';
import type {ChannelLockListPort} from '../application/channelLockListHttp.ts';
import type {CurrentIssuerBindingPort} from '../application/currentIssuerBindingHttp.ts';
import type {GatewayListPort} from '../application/gatewayListHttp.ts';
import type {RoomGatewayPort} from '../application/roomGatewayHttp.ts';
import type {PowerHistoryPort} from '../application/powerHistoryHttp.ts';
/** 单酒店范围的准入壳：限定「只能登录哪一个酒店、只能访问哪几条路由」。
 *
 *  两个使用者共用这一层，避免各写一套：
 *  - 软件联调入口（`softwareTestApp`，酒店编码固定 `SOFTWARE-QA`）；
 *  - 本地测试版（`launcher`，酒店编码来自 `配置.json`）。
 *
 *  这一层不扩大正式 API 的权限：它只会**缩小**可达范围 —— 路由白名单 + 酒店号写死在路径 + 会话酒店拦截。
 *  卡务只在**构造时显式注入** cardDesk 才放行（且仍由岗位权限判定）；不注入就保持不可用，
 *  也不存在任何可由网页打开的开关。
 */
import type {QueryExecutor} from '../db/executor.ts';
import type {IdentityProvider,PasswordSelfService} from '../domain/identity.ts';
import {LocalIdentityProvider} from '../auth/localIdentityProvider.ts';
import {SessionRepository} from '../repositories/sessionRepository.ts';
import {hashSessionToken,readBearerToken} from '../auth/token.ts';
import {createApp} from './server.ts';
import {FrontDeskService} from '../application/frontDeskService.ts';
import {FrontDeskRepository} from '../repositories/frontDeskRepository.ts';
import {RoomManagementService} from '../application/roomManagementService.ts';
import {StaffService} from '../application/staffService.ts';
import {ManageCardService} from '../application/manageCardService.ts';
import type {ManageCardParamsPort} from '../integrations/tthotel/manageCardParams.ts';
import type {ManageCardWriter} from '../application/manageCardService.ts';
import type {StationQueue} from '../integrations/tthotel/stationQueue.ts';
import {SuiteService} from '../application/suiteService.ts';
import {RoomRepository} from '../repositories/roomRepository.ts';
import {RoleTemplateRepository} from '../repositories/roleTemplateRepository.ts';
import {CardReviewRepository} from '../repositories/cardReviewRepository.ts';
import {AuditRepository} from '../repositories/auditRepository.ts';
import {randomUUID} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {FailureSink} from './failureLog.ts';
import {cardReviewStoreErrorSink} from './failureLog.ts';
/* 仅类型：不把卡链实现拖进只有业务登记的构建（产物里没有 cardOperation 等模块）。 */
import type {CardDeskPort} from '../application/cardDeskPort.ts';
import type {LostCardDesk} from '../application/lostCardDesk.ts';

export type HotelScopedOptions={
  hotelIssuerRegistration?:HotelIssuerRegistrationPort;
  existingIssuerConfirmation?:ExistingIssuerConfirmationPort;
  powerHistory?:PowerHistoryPort;
  roomGateway?:RoomGatewayPort;
  gatewayList?:GatewayListPort;currentIssuerBinding?:CurrentIssuerBindingPort;issuerDiagnostic?:(session:{hotelId:number;credentialId:number;sessionId:number},url:URL)=>Promise<{status:number;body:Record<string,unknown>}>;channelLockList?:ChannelLockListPort;elevatorBuildingList?:ElevatorBuildingListPort;
  hotelId:number;
  /** 只允许该酒店编码登录；其它编码一律 invalid_credentials，不泄露「有这家酒店」。 */
  hotelCode:string;
  failureLog?:FailureSink;
  /** 审计里区分来源：联调入口用默认值，测试版传自己的标识。 */
  scopeDeniedAction?:string;
  /** 本机读卡/写卡服务。仅由可信服务端在构造时注入；不注入则所有 /room-card/* 路由不存在。 */
  cardDesk?:CardDeskPort;
  /** 挂失（作废名单卡）工作台。不注入则所有 /lost-card/* 路由不存在（与发卡同口径）。 */
  lostCardDesk?:LostCardDesk;
  /** 管理卡写卡运行时：writer + 串行槽位 + **与发卡台共用的站址键**。
   *  不注入时能力表与预览照常可用，但「确认写卡」返回 503 且一次都不写（失败关闭）。 */
  manageCardRuntime?:{
    writer:ManageCardWriter;
    station:StationQueue;
    stationKey?:(hotelId:number)=>Promise<string>;
    /** 管理卡新鲜参数容器：与 writer 用同一实例，服务层据此在队列内复核新鲜度。 */
    freshParams?:ManageCardParamsPort;
    /** 管理卡回收入口开关。**默认关闭**：不传 = 不开放，`/manage-cards/recycle*` 两条路由
     *  连作用域白名单都进不来（本文件的白名单与 server 的路由注册读同一个值）。 */
    recycle?:{enabled:boolean};
  };
};

/** 待核实台账的存储异常出口见 `failureLog.cardReviewStoreErrorSink`：
 *  对外结论仍是 503 `card_review_store_unavailable`，但底层原因（列宽超限 / 断连 / 约束冲突）
 *  必须留下一行可查记录 —— 2026-11-07 现场就是因为这个原因被完全吞掉，只能靠「读回 0 项权限」反推。 */

export function createHotelScopedApp(db:QueryExecutor,options:HotelScopedOptions){
 const {hotelId,hotelCode,cardDesk,lostCardDesk,manageCardRuntime}=options;
 if(!Number.isSafeInteger(hotelId)||hotelId<=0)throw Error('invalid_scoped_hotel');
 if(typeof hotelCode!=='string'||hotelCode.trim()==='')throw Error('invalid_scoped_hotel_code');
 const local=new LocalIdentityProvider(db);
 const identity:IdentityProvider & PasswordSelfService={id:local.id,transitional:true,changePassword:async input=>{
  if(input.hotelId!==hotelId)return {kind:'failure',reason:'not_found'};
  return local.changePassword(input);
 },verify:async input=>{
  if(input.hotelCode!==hotelCode)return {kind:'failure',reason:'invalid_credentials'};
  const result=await local.verify(input);
  return result.kind==='success'&&result.identity.hotelId!==hotelId?{kind:'failure',reason:'invalid_credentials'}:result;
 }};
 const app=createApp(db,{inspectionEntry:options.inspectionEntry,identity,hotelIssuerRegistration:options.hotelIssuerRegistration,existingIssuerConfirmation:options.existingIssuerConfirmation,powerHistory:options.powerHistory,roomGateway:options.roomGateway,gatewayList:options.gatewayList,currentIssuerBinding:options.currentIssuerBinding,issuerDiagnostic:options.issuerDiagnostic,channelLockList:options.channelLockList,elevatorBuildingList:options.elevatorBuildingList,frontDesk:new FrontDeskService({rooms:new RoomRepository(db),templates:new RoleTemplateRepository(db)},new FrontDeskRepository(db)),
  /* 客房建档 / 编辑 / 楼层查询：复用正式服务与权限，不另写一套逻辑。 */
  roomManagement:new RoomManagementService(db,new RoleTemplateRepository(db)),
  /* 员工与岗位配置：同样复用正式服务。路径可达不等于放行 —— 权限由 manage_staff 判，
     没有这个操作的账号（例如联调入口现有 QAFRONT）会拿到 403 op_not_permitted 而不是 404，
     这样「权限不够」和「没这个功能」能分清。 */
  staff:new StaffService(db,new RoleTemplateRepository(db)),
  /* 管理卡/功能卡：写卡通道由 `manageCardRuntime` 显式注入（启动脚本构造，与发卡台共用
     同一个 DLL 桥和同一条站址队列）。不注入就是「没有卡链」——issue 一律 503 且一次都不写，
     能力表与参数预览照常可用（这两条不碰硬件）。注入 reviews 让幂等 / 持久意图 / 防重放就位。 */
  manageCard:new ManageCardService(new RoleTemplateRepository(db), {
    reviews: new CardReviewRepository(db, {storeErrorSink:cardReviewStoreErrorSink}),
    ...(manageCardRuntime===undefined?{}:manageCardRuntime),
  }),  /* 套房：只读授权集合 + 组建结构。不写卡，也不因为组建了套房就声称能发套房卡。 */
  suite:new SuiteService(db,new RoleTemplateRepository(db)),
  ...(cardDesk===undefined?{}:{cardDesk}),
  ...(lostCardDesk===undefined?{}:{lostCardDesk}),
  failureLog:options.failureLog});
 const sessions=new SessionRepository(db),audit=new AuditRepository(db);
 const 拒绝动作=options.scopeDeniedAction??'software_test.scope_denied';
 return async(req:IncomingMessage,res:ServerResponse)=>{
  const path=new URL(req.url??'/','http://localhost').pathname;
  const method=req.method??'GET';
  const settingsBase='/api/hotels/'+hotelId+'/room-settings/';
  /* 续住是本批新增的唯一写路由：只放行本酒店路径，权限仍由 extend_stay 判定，
     不因为进了白名单就免检岗位/范围。 */
  const allowed=new Set(['/healthz','/api/auth/login','/api/auth/logout','/api/auth/me','/api/auth/change-password','/api/hotels/'+hotelId+'/frontdesk/rooms','/api/hotels/'+hotelId+'/frontdesk/events','/api/hotels/'+hotelId+'/frontdesk/transition','/api/hotels/'+hotelId+'/frontdesk/renew','/api/hotels/'+hotelId+'/frontdesk/change-room','/api/hotels/'+hotelId+'/frontdesk/change-room-preview',settingsBase+'rooms',settingsBase+'floors']);
  /* 卡务路由只在显式注入 cardDesk 时进入白名单，且只列本酒店路径、只列「房态右侧查卡 / 快捷退卡 /
     续住内逐张续卡 / 房态内客人发卡」用到的那几个。进白名单不等于放行操作：权限仍由
     issue_card/extend_stay/checkout 判。
     `return-preview`（按房号退卡）刻意不列：本模式不允许回房态选房退卡。
     `preview` 列在这里**不是为了放行**：它已固定返回 403 legacy_issue_preview_removed，
     留着是为了让仍在打旧契约的客户端拿到「请从房态房间办理」的明确原因，而不是 404 那样像路径写错。 */
  if(cardDesk!==undefined){
   const 卡路径='/api/hotels/'+hotelId+'/room-card/';
   for(const 名 of ['inspect','issue-preview','preview','renew-preview','confirm','return-current-preview','return-current-confirm'])allowed.add(卡路径+名);
   if(cardDesk.issueEvidencePreview&&cardDesk.issueEvidenceConfirm){allowed.add(卡路径+'evidence-preview');allowed.add(卡路径+'evidence-confirm');}
   if(cardDesk.readback)allowed.add(卡路径+'readback-issued-authorization');
   if(cardDesk.close)allowed.add(卡路径+'confirm-operation-ended');
   if(cardDesk.cancelUnsent)allowed.add(卡路径+'cancel-explicit-unsent');
   if(cardDesk.readGuestCard)allowed.add(卡路径+'read-guest-card');
   for(const 名 of ['rooms','history','reviews','operation'])allowed.add(卡路径+名);
  }
  /* 挂失（作废名单卡）：只在显式注入 lostCardDesk 时进入白名单，且只列本酒店路径。
     进白名单不等于放行 —— 权限仍由 report_lost 判，同房间未闭环的记录仍会 fail-closed 拒绝新预览。
     这里**没有**撤销路径：厂商 SDK 无该能力，白名单里也就不会有对应名字。 */
  if(lostCardDesk!==undefined){
   const 挂失路径='/api/hotels/'+hotelId+'/lost-card/';
   allowed.add(挂失路径+'rooms');
   allowed.add(挂失路径+'cards');
   allowed.add(挂失路径+'status');
   for(const 名 of ['preview','confirm','verify'])allowed.add(挂失路径+名);
  }
  /* 待核实台账的人工核实：只放行**本酒店**路径 + 严格 UUID 段，方法只有 POST。
     不写成前缀放行，避免顺手把 /reviews/xxx 的其它动词也带进来。 */  const 核实路由=new RegExp('^/api/hotels/'+hotelId+'/room-card/reviews/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/resolve$');
  /* 编辑详情 / 提交带动态 roomId：用严格正则，且酒店号写死在本租户，不接受其他租户路径；方法逐一列明。 */
  const roomDetail=new RegExp('^/api/hotels/'+hotelId+'/room-settings/rooms/[1-9][0-9]*$');
  /* 员工与岗位配置：三条动态路径各自定方法，不做前缀放行。
     `/staff/<id>/reset-password` 必须排在 `/staff/<id>` 之前判断（正则都以 $ 结尾，本身不冲突，
     但顺序写清楚，免得后来人以为可以合并成一条宽松规则）。 */
  const staffBase='/api/hotels/'+hotelId+'/staff';
  const staffReset=new RegExp('^'+staffBase+'/[1-9][0-9]*/reset-password$');
  const staffOne=new RegExp('^'+staffBase+'/[1-9][0-9]*$');
  /* 管理卡/功能卡：三条固定路径，方法逐一列明。没有动态 id 段，所以不做正则放行。
     `issue` 进白名单不等于能写卡：写卡通道没注入，它会返回 503 且一次都不写。 */
  const 卡片基='/api/hotels/'+hotelId+'/manage-cards';
  /* 回收（反初始化）开关：与服务层 `recycleEntryEnabled` 同一个来源（`manageCardRuntime.recycle`），
     不是这里另设一个开关。两处读同一个值，才不会出现「白名单放了、服务层没开」这种半开状态。 */
  const 回收开放=manageCardRuntime?.recycle?.enabled===true;
  /* 管理卡待核实记录的读回核实：只认 strict UUID 段 + 只认 POST，不做前缀放行。 */
  const 核实管理卡=new RegExp('^'+卡片基+'/reviews/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/verify$');
  const 套房基='/api/hotels/'+hotelId+'/suites';
  /* 套房单条（停用/启用）：id 段只认正整数，且酒店号写死本租户。 */
  const 套房一条=new RegExp('^'+套房基+'/[1-9][0-9]*$');
  /* 岗位模板：列表与新建同一个路径（方法不同），单条只认 PATCH。 */
  const 模板基='/api/hotels/'+hotelId+'/role-templates';
  const 模板一条=new RegExp('^'+模板基+'/[1-9][0-9]*$');
  const 设备基='/api/hotels/'+hotelId+'/devices';
  /* 设备历史是全系统唯一**不在本酒店前缀下**的读路径（`/api/devices/<id>/history`）。
     放行它靠「整数 id + 只有 GET」，租户隔离仍由服务端用 session.hotelId 做：
     别家设备返回 404 device_not_found_in_tenant，与「不存在」同一副面孔。
     不用前缀通配，避免把 `/api/devices/<id>/其他动词` 一起带进来。 */
  const 设备历史=/^\/api\/devices\/[1-9][0-9]*\/history$/;
  /* 就地 AI 知识条目：只读、固定路径、无 id 段。放行它不等于放宽任何业务权限 ——
     返回的是已整理的规则文本，不含住客、卡片或门锁数据，也不执行任何操作。
     进去以后仍走通用租户闸门（路径酒店号与会话酒店号不一致就 404）。 */
  const 指南基='/api/hotels/'+hotelId+'/guide';
  const settingsRules:Array<{method:string;test:(p:string)=>boolean}>=[
   {method:'GET',test:p=>p===指南基},
   {method:'POST',test:p=>p===settingsBase+'rooms'},
   {method:'GET',test:p=>p===settingsBase+'floors'},
   {method:'GET',test:p=>roomDetail.test(p)},
   {method:'PUT',test:p=>roomDetail.test(p)},
   {method:'GET',test:p=>p===staffBase},
   {method:'POST',test:p=>p===staffBase},
   {method:'POST',test:p=>staffReset.test(p)},
   {method:'PATCH',test:p=>staffOne.test(p)},
   {method:'GET',test:p=>p===卡片基},
   /* 设备台账与设备历史：只读。没有独立操作码（沿用既有契约），
     但**不因此放宽**租户：两条读路的 hotel_id 都取会话，不取路径。 */
   {method:'GET',test:p=>p===设备基},
   {method:'GET',test:p=>p==='/api/hotels/'+hotelId+'/power-history'},
   {method:'GET',test:p=>p==='/api/hotels/'+hotelId+'/room-gateway-evidence'},
   {method:'GET',test:p=>p==='/api/hotels/'+hotelId+'/channel-lock-list'},
   {method:'GET',test:p=>p==='/api/hotels/'+hotelId+'/elevator-building-list'},
   {method:'GET',test:p=>p==='/api/hotels/'+hotelId+'/current-issuer-binding'},
   {method:'POST',test:p=>p==='/api/hotels/'+hotelId+'/issuer-diagnostic'},
   {method:'POST',test:p=>['scope','login','observe','confirm','register','status'].some(step=>p==='/api/hotels/'+hotelId+'/existing-issuer-confirmation/'+step)},
   {method:'POST',test:p=>p==='/api/hotels/'+hotelId+'/issuer-registration/preview'||p==='/api/hotels/'+hotelId+'/issuer-registration/register'},
   {method:'GET',test:p=>new RegExp('^/api/hotels/'+hotelId+'/rooms/[1-9][0-9]*/local-devices$').test(p)},
   {method:'GET',test:p=>p==='/api/hotels/'+hotelId+'/gateway-list'},
   {method:'GET',test:p=>设备历史.test(p)},
   {method:'POST',test:p=>p===卡片基+'/preview'},
   {method:'POST',test:p=>p===卡片基+'/issue'},
   /* 「联网准备管理卡参数」此前**漏在本白名单之外**（19792 上会 404，页面误报「服务端还是旧构建」）。
     这条只联网取一次参数放进内存，不写卡、不清卡，进白名单不等于放行 —— 仍要 manage_card 权限，
     且 `confirm:true` 缺一不可。补进来是因为不补的话，管理卡在本模式下永远缺参数、issue 必然 403。 */
   {method:'POST',test:p=>p===卡片基+'/prepare-params'},
   /* 回收（反初始化）：**只在开关打开时**才进白名单。
     开关默认关闭 → 这两条在本模式里连路径都不认（404），与服务层首道门禁互为冗余。
     注意 `recycle-inspect` 是只读核对，但它一样受开关管：入口没开放时不该让人先「核对」一遍
     再被拒，那只会让人以为下一步就能执行。 */
   ...(回收开放?[
     {method:'POST' as const,test:(p:string)=>p===卡片基+'/recycle-inspect'},
     {method:'POST' as const,test:(p:string)=>p===卡片基+'/recycle'},
   ]:[]),
   /* 待核实台账：读列表 + 拿读回收口。收口要读卡，所以它同样只在本机卡链注入后才有意义,
      但没有写卡副作用；权限仍由 manage_card 判。 */
   {method:'GET',test:p=>p===卡片基+'/reviews'},
   {method:'GET',test:(p:string)=>/^\/api\/hotels\/[1-9][0-9]*\/manage-cards\/reviews\/by-operation\/[0-9a-fA-F-]{36}$/.test(p)},
   {method:'POST',test:p=>核实管理卡.test(p)},
   /* 套房：两条固定路径 + 一条只读授权预览。没有 id 段，所以不做正则放行。 */
   {method:'GET',test:p=>p===套房基},
   {method:'POST',test:p=>p===套房基},
   {method:'GET',test:p=>p===套房基+'/authorization'},
   /* 套房停用/启用：动态 id 段用严格整数正则，方法只有 PATCH。
      不写前缀通配，避免把 /suites/<id> 的其它动词一起带进来。 */
   {method:'PATCH',test:p=>套房一条.test(p)},
   /* 批量建房：预演与写入分成两条固定路径，方法只有 POST。
      进白名单不等于放行：权限仍逐个房号按 batch_set_room 判，范围外照样 403。 */
   {method:'POST',test:p=>p===settingsBase+'rooms/bulk-preview'},
   {method:'POST',test:p=>p===settingsBase+'rooms/bulk'},
   /* 岗位模板自身的增改：列表与新建同路径不同方法；单条只开放 PATCH（不提供硬删除）。 */
   {method:'GET',test:p=>p===模板基},
   {method:'POST',test:p=>p===模板基},
   {method:'PATCH',test:p=>模板一条.test(p)},
  ];
  const pathAllowed=(options.inspectionEntry&&method==='POST'&&path==='/api/hotels/'+hotelId+'/room-card/inspect-once')||allowed.has(path)||settingsRules.some(r=>r.method===method&&r.test(path))
   ||(cardDesk!==undefined&&method==='POST'&&核实路由.test(path))
   ||(lostCardDesk!==undefined&&method==='GET'&&path==='/api/hotels/'+hotelId+'/lost-card/open');
  const notFound=()=>{res.writeHead(404,{'content-type':'application/json; charset=utf-8'});res.end(JSON.stringify({error:'not_found'}));};
  if(!pathAllowed){notFound();return;}
  if(path!=='/api/auth/login'&&path!=='/healthz'){
   const token=readBearerToken(req.headers.authorization);
   const lookup=token?await sessions.lookup(hashSessionToken(token)):null;
   if(lookup?.kind==='active'&&lookup.session.hotelId!==hotelId){
    const s=lookup.session;
    await audit.write({hotelId:s.hotelId,actorCredentialId:s.credentialId,actorStaffNo:s.staffNo,actorProviderId:s.providerId,action:拒绝动作,targetType:null,targetId:null,requestId:randomUUID(),clientIp:req.socket.remoteAddress??null,result:'denied',errorReason:'test_hotel_only',detail:null});
    notFound();return;
   }
  }
  await app(req,res);
 };
}


