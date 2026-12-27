import {withQueryId} from '../../../../diag/link.mjs';
import {existingIssuerConfirmationRoute,type ExistingIssuerConfirmationPort} from '../application/existingIssuerConfirmationRoute.ts';
import {hotelIssuerRegistrationHttp,type HotelIssuerRegistrationPort} from '../application/hotelIssuerRegistrationHttp.ts';
import {createRoomLocalDeviceRead} from '../application/roomLocalDeviceRead.ts';
import {elevatorBuildingListHttp,type ElevatorBuildingListPort} from '../application/elevatorBuildingListHttp.ts';
import {channelLockListHttp,type ChannelLockListPort} from '../application/channelLockListHttp.ts';
import {currentIssuerBindingHttp,type CurrentIssuerBindingPort} from '../application/currentIssuerBindingHttp.ts';
import {gatewayListHttp,type GatewayListPort} from '../application/gatewayListHttp.ts';
import {roomGatewayHttp,type RoomGatewayPort} from '../application/roomGatewayHttp.ts';
import {powerHistoryHttp,type PowerHistoryPort} from '../application/powerHistoryHttp.ts';
/**
 * HTTP API（C1 设备台账 + C2 权限查询 + C3 身份与审计）。
 *
 * 路由一览：
 *   POST /api/auth/login                           登录（唯一无需会话的写入口）
 *   POST /api/auth/logout                          登出（撤销当前会话）
 *   GET  /api/auth/me                              当前身份
 *   POST /api/auth/change-password                 自助改密（首次强制改密也走这里）
 *   GET  /api/hotels/:hotelId/devices              设备列表（一屏五字段）
 *   GET  /api/devices/:deviceId/history            设备历史（四类事件，时间倒序）
 *   GET  /api/hotels/:hotelId/role-templates       岗位模板列表
 *   GET  /api/hotels/:hotelId/guide                就地 AI 知识条目（已整理规则，不调用模型、不诊断）
 *   GET  /api/hotels/:hotelId/staff                员工列表 + 可选岗位模板（注入 staff 才开放）
 *   POST /api/hotels/:hotelId/staff                新建员工
 *   PATCH /api/hotels/:hotelId/staff/:credentialId 改姓名/岗位/启停
 *   POST /api/hotels/:hotelId/staff/:credentialId/reset-password  重置密码
 *   GET  /api/hotels/:hotelId/manage-cards          管理卡/功能卡能力表（注入 manageCard 才开放）
 *   POST /api/hotels/:hotelId/manage-cards/preview  参数校验 + 写卡预览（不写卡）
 *   POST /api/hotels/:hotelId/manage-cards/issue    确认发行（无写卡通道时 503，一次都不写）
 *   GET  /api/hotels/:hotelId/room-scope/preview   房间范围解析预览
 *   GET  /api/hotels/:hotelId/diffs                一级差异任务提示（C5，显式白名单）
 *   GET  /api/hotels/:hotelId/diffs/:diffId        二级差异详情（C5，岗位 + 书面授权）
 *   GET  /api/hotels/:hotelId/audit                本店审计（§358 酒店可自查）
 *   GET  /healthz                                  存活检查
 *
 * 默认不开放制卡能力；显式注入cardDesk后才开放本机房间卡预览/确认工作台。
 * /api/cards/*、/api/unlock、/api/doors/* 继续404，不包含远程开门能力。
 *
 * 三条实现约束：
 *   1) 租户只来自会话（见 api/tenantContext.ts），路径里的 hotelId 只用于比对；不一致返回 404。
 *   2) 每个决定都写审计：成功、拒绝、失败三种结果都留痕（§8.3 第 5 条）。
 *   3) 审计写入失败会让请求失败，不静默吞掉（见 repositories/auditRepository.ts）。
 *
 * 2026-10-28 补强（登录限速 + 首次改密）：
 *   登录失败原本只累加 failed_attempts，等于没有任何暴力尝试防护。现加两层限速，
 *   并保持 §10.4.3「不停用账号」—— 详见 auth/loginThrottle.ts 的文件头。
 *   首次改密由 `session.mustChangePassword` 驱动，闸门在租户闸门之后、业务之前。
 */

import { createServer } from 'node:http';
import type {FrontDeskService} from '../application/frontDeskService.ts';
import {RoomManagementError,type RoomManagementService} from '../application/roomManagementService.ts';
import type { CardDeskPort } from '../application/cardDeskPort.ts';
import { RoomCardAccessError } from '../application/authorizeRoomCard.ts';
import { StaffError } from '../application/staffService.ts';
import type { StaffService } from '../application/staffService.ts';
import { RoleTemplateError, RoleTemplateService } from '../application/roleTemplateService.ts';
import { ManageCardError } from '../domain/manageCard.ts';
import type { ManageCardReason } from '../domain/manageCard.ts';
import type { ManageCardService } from '../application/manageCardService.ts';
import { 解析回收请求 } from './manageCardRecycleRequest.ts';
import { SuiteError } from '../domain/suite.ts';
import type { SuiteService } from '../application/suiteService.ts';
import type { LostCardDesk } from '../application/lostCardDesk.ts';
import { GUIDE_NOTICE, GUIDE_PAGES, GUIDE_LEVELS, guidesFor, isGuidePage, listGuides } from '../domain/localGuide.ts';
import {cardPublicError} from '../integrations/tthotel/publicError.ts';
import { CARD_DESK_HTML,CARD_DESK_VERSION } from './cardDeskPage.ts';
import {
  beginRequest,
  defaultFailureSink,
  ensureRequestId,
  flushFailure,
  noteAction,
  noteAuditWrite,
  noteFailure,
  noteNativeOpId,
  reportEntryFailure,
  safeRespondFailure,
  type FailureSink,
} from './failureLog.ts';
import { CARD_TYPE_LABELS, CARD_TYPES, OP_CODES, OP_LABELS } from '../domain/permission.ts';
import type { IncomingMessage, ServerResponse, Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { loadConfig, describeRetention, describeAuth, assertAuthModeAllowed, assertAuthConfigSane } from '../config.ts';
import { SqlServerExecutor } from '../db/sqlServerExecutor.ts';
import type { QueryExecutor } from '../db/executor.ts';
import { DeviceRepository } from '../repositories/deviceRepository.ts';
import { RoleTemplateRepository } from '../repositories/roleTemplateRepository.ts';
import { RoomRepository } from '../repositories/roomRepository.ts';
import { AuditRepository } from '../repositories/auditRepository.ts';
import { ViewAuthorizationRepository } from '../repositories/viewAuthorizationRepository.ts';
import { SessionRepository } from '../repositories/sessionRepository.ts';
import type { SessionContext } from '../repositories/sessionRepository.ts';
import { LocalIdentityProvider } from '../auth/localIdentityProvider.ts';
import { generateSessionToken, hashSessionToken, readBearerToken } from '../auth/token.ts';
import { LoginThrottle, accountThrottleKey } from '../auth/loginThrottle.ts';
import type { LoginThrottleConfig } from '../auth/loginThrottle.ts';
import type { IdentityProvider } from '../domain/identity.ts';
import { PUBLIC_AUTH_ERROR, supportsPasswordChange } from '../domain/identity.ts';
import type { PasswordPolicyConfig } from '../domain/passwordPolicy.ts';
import { AUDIT_ACTIONS } from '../domain/audit.ts';
import type { AuditResult } from '../domain/audit.ts';
import type { DiffDataProvider } from '../domain/diffView.ts';
import { toLevel1Tip, toLevel2Detail } from '../domain/diffView.ts';
import { RoomScopeError, isRoomNoInScope, parseRoomScope, previewRoomScope, resolveEffectiveRoomScope } from '../domain/roomScope.ts';
import { evaluatePermission } from '../domain/permission.ts';
import { evaluateTenantGate } from './tenantContext.ts';
import type { SessionResolution } from './tenantContext.ts';
import { resolveListenHost, formatListenUrl, describeListen } from './listen.ts';
import type { ListenPlan } from './listen.ts';

/** 请求体上限。登录只需三个短字段，超过这个量一律视为异常 */
const MAX_BODY_BYTES = 16 * 1024;
/** 未配置时会话有效期默认 8 小时（临时值，见 config.ts） */
const DEFAULT_SESSION_TTL_MINUTES = 480;
const DEFAULT_AUDIT_PAGE_SIZE = 200;
/**
 * 客房建档/编辑的「状态冲突」类失败：请求本身合规，只是房间当前状态或唯一性不允许。
 * 这类审计要记 failed 而不是 denied（denied 表示无权/输入被拒），
 * 否则报表会把「并发冲突、在住、设备绑定、房号重复」误读成权限拒绝。
 * 注意：`floor_not_found`（目标楼层/房间不存在）**不属于**此类，按既定目标校验拒绝记 denied。
 */
const ROOM_STATE_CONFLICT_REASONS: ReadonlySet<string> = new Set([
  'edit_conflict', 'room_in_use', 'device_bound', 'vendor_mapped', 'room_already_exists',
]);

/**
 * 「待改密」状态下仍然放行的动作。
 *
 * 只放三个：看自己是谁、登出、改密。
 * 少放一个会出现死锁（例如不放 me，前端拿不到身份就渲染不出改密页）；
 * 多放一个就等于改密闸门有洞。
 */
const PASSWORD_CHANGE_EXEMPT_ACTIONS: ReadonlySet<string> = new Set([
  AUDIT_ACTIONS.me,
  AUDIT_ACTIONS.logout,
  AUDIT_ACTIONS.passwordChanged,
]);

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(payload);
}

function parseId(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * 管理卡路由的统一错误出口。
 *
 * 分档口径与员工批一致，但这里多一层：4xx 是「参数/权限可以看懂」，
 * 503 是「写卡通道不可用或写入结果不明」—— 后者绝不能被记成 denied，
 * 否则「可能已经写进去一张卡」会被审计写成「权限拒绝」，事后查不出来。
 */
function 卡错误(e: unknown, 兜底原因: string): RouteResult {
  const known = e instanceof ManageCardError;
  const 拒 = known && e.status < 500;
  const reason: ManageCardReason | string = known ? e.reason : 兜底原因;
  /* `diagnostic` 只放阶段名这类卡数据无关的固定串（见 ManageCardError 注释），没有就完全不出现，
     不改变既有响应形状；同一份值同时进审计 detail，事后翻台账也看得出「卡在哪一步」。 */
  const 档 = known && e.diagnostic !== null ? e.diagnostic : null;
  return {
    status: known ? e.status : 503,
    body: { error: reason, ...(known && e.field !== null ? { field: e.field } : {}), ...(known && e.operationId !== null ? { operationId: e.operationId } : {}), ...(档 === null ? {} : { diagnostic: 档 }) },
    result: 拒 ? 'denied' : 'failed',
    errorReason: reason,
    ...(known ? {} : { failure: { error: e } }),
    ...(known && e.nativeOpId !== null ? { nativeOpId: e.nativeOpId } : {}),
    ...(档 === null ? {} : { detail: { diagnostic: 档 } }),
  };
}

/**
 * 套房路由的统一错误出口。
 *
 * 与员工/管理卡同口径，但这里多一类必须说清的：`suite_multi_door_card_not_supported`
 * 是 409（能力缺失，不是权限也不是参数），不能被当成 403 那样让人去申请权限，
 * 也不能当成 500 那样让人以为系统坏了。
 */
function 套房错误(e: unknown, 兜底原因: string): RouteResult {
  const known = e instanceof SuiteError;
  const 拒 = known && e.status < 500;
  const reason = known ? e.reason : 兜底原因;
  return {
    status: known ? e.status : 503,
    body: { error: reason, ...(known && e.field !== null ? { field: e.field } : {}) },
    result: 拒 ? 'denied' : 'failed',
    errorReason: reason,
    ...(known ? {} : { failure: { error: e } }),
  };
}

/** 岗位模板写入的响应口径，与套房/员工一致：
 *  4xx 是「能看懂为什么」的拒绝（denied），5xx 是「可能已写进去但读不回来」（failed）。
 *  两者混成一个状态会把「模板可能已改」记成「你没权限」，事后排查会跑偏。 */
function 模板错误(e: unknown, 兜底原因: string): RouteResult {
  const known = e instanceof RoleTemplateError;
  const 拒 = known && e.status < 500;
  const reason = known ? e.reason : 兜底原因;
  return {
    status: known ? e.status : 503,
    body: { error: reason, ...(known && e.field !== null ? { field: e.field } : {}) },
    result: 拒 ? 'denied' : 'failed',
    errorReason: reason,
    ...(known ? {} : { failure: { error: e } }),
  };
}

/** 只取 pathname 用于日志；查询串可能带工号/房号，不必要地进日志没有收益。 */
export function pathOf(req: IncomingMessage): string {
  try {
    return new URL(req.url ?? '/', 'http://localhost').pathname;
  } catch {
    return '/';
  }
}

/**
 * 客户端地址。
 *
 * **不读 X-Forwarded-For**：未部署可信代理前任何客户端都能伪造它，
 * 记进审计反而制造假证据。等酒店内网代理（W-10）落地后，
 * 按「可信代理白名单 → 才解析转发头」的方式改这里。
 */
function clientIpOf(req: IncomingMessage): string | null {
  return req.socket.remoteAddress ?? null;
}

class BodyTooLargeError extends Error {
  constructor() {
    super('请求体过大');
    this.name = 'BodyTooLargeError';
  }
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new BodyTooLargeError();
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (text === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('invalid_json');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('invalid_body');
  }
  return parsed as Record<string, unknown>;
}

function contentTypeIsJson(req: IncomingMessage): boolean {
  const raw = req.headers['content-type'];
  if (raw === undefined) return false;
  return raw.toLowerCase().includes('application/json');
}

export type AppOptions = {
  inspectionEntry?: {method:string;pattern:RegExp;route:Route};
  hotelIssuerRegistration?:HotelIssuerRegistrationPort;
  existingIssuerConfirmation?:ExistingIssuerConfirmationPort;
  powerHistory?:PowerHistoryPort;
  roomGateway?:RoomGatewayPort;
  gatewayList?:GatewayListPort;currentIssuerBinding?:CurrentIssuerBindingPort;issuerDiagnostic?:(session:{hotelId:number;credentialId:number;sessionId:number},url:URL)=>Promise<{status:number;body:Record<string,unknown>}>;channelLockList?:ChannelLockListPort;elevatorBuildingList?:ElevatorBuildingListPort;
  roomManagement?:RoomManagementService;
  frontDesk?:FrontDeskService;
  /** 显式注入本机发卡服务才开放新入口；原有cards/unlock路由继续不存在。 */
  cardDesk?: CardDeskPort & {requiresPreviewRef?:boolean; confirmPrepared?:(session:SessionContext,id:string,ref:string)=>Promise<Record<string,unknown>>; canPreviewLinked?:(session:SessionContext,room:number)=>Promise<boolean>; previewLinked?:(s:SessionContext,room:number,ref:string)=>Promise<Record<string,unknown>>};
  /** 员工与岗位配置。不注入则不开放 /staff 系列路由（默认关闭，与制卡同口径）。 */
  staff?: StaffService;
  /** 管理卡/功能卡。不注入则不开放 /manage-cards 系列路由（默认关闭）。
      注意：注入服务不等于有写卡通道 —— 通道由 ManageCardService 构造时是否传 writer 决定。 */
  manageCard?: ManageCardService;
  /** 套房配置（公共大门 + 子房）。不注入则不开放 /suites 系列路由。 */
  suite?: SuiteService;
  /** 挂失（作废名单卡）工作台。不注入则不开放 /lost-card 系列路由（与发卡同口径）。
      注意：注入服务只是「路由存在」；真正写卡还取决于它内部的 bridge 是否可写。 */
  lostCardDesk?: LostCardDesk;
  /** 身份提供方。默认本地工号+密码（过渡方案），接入酒店身份接口后替换 */
  identity?: IdentityProvider;
  /** 时钟注入，便于测试过期与有效期边界 */
  clock?: () => Date;
  /** 会话有效期（分钟） */
  sessionTtlMinutes?: number;
  /** 登录失败限速参数（不传用默认；测试里可调小以触发限速） */
  loginThrottle?: Partial<LoginThrottleConfig>;
  /** 新密码策略（不传用默认） */
  passwordPolicy?: PasswordPolicyConfig;
  /** 正式差异数据源。未接入时相关路由明确返回 503，不伪造记录。 */
  diffProvider?: DiffDataProvider;
  /** 酒店本地时区偏移（分钟），用于应用岗位时间窗。 */
  utcOffsetMinutes?: number;
  /**
   * 失败诊断记录的出口。默认写 stderr 一行 JSON。
   * 测试里替换成收集器，就可以断言「客户端看不到的东西、服务端确实留下来了」。
   */
  failureLog?: FailureSink;
};

type RouteResult = {
  status: number;
  body: unknown;
  /** 审计结果；默认 success，拒绝类给 denied，异常给 failed */
  result?: AuditResult;
  errorReason?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  detail?: Record<string, unknown> | null;
  /** 覆盖路由默认动作码（例如改密成功/失败要分开记） */
  auditAction?: string;
  /**
   * 失败时把原始错误带出来，**只给服务端诊断日志用**，绝不进响应体。
   * 库里可能是连接串碎片、SQL 语句之类只能留在服务端的东西。
   */
  failure?: { error: unknown };
  /** 本机写卡调用关联标识（卡数据无关的 UUID）；仅管理卡读/写失败可能带，供请求日志关联用，
   *  绝不进响应体、绝不携带 UID/MAC/hotelInfo。 */
  nativeOpId?: string | null;
};

type Route = {
  action: string;
  targetType: string | null;
  /** 从路径捕获组取出被访问的租户；不做租户校验的路由返回 null */
  pathHotelId: (m: RegExpExecArray) => number | null;
  /** 是否在进入 run 之前先解析 JSON 请求体（目前只有改密需要） */
  needsBody?: boolean;
  run: (ctx: {
    match: RegExpExecArray;
    session: SessionContext;
    url: URL;
    body?: Record<string, unknown>;
  }) => Promise<RouteResult>;
};

type MatchOutcome =
  | { kind: 'matched'; route: Route; match: RegExpExecArray }
  | { kind: 'method_not_allowed' }
  | { kind: 'not_found' };

/** 挂失路由的统一错误出口：业务拒绝 403（零写），其余（发卡器/台账/传输）一律 503。
 *  与发卡同口径：不按错误文案做分类，只按错误类型分流，避免把硬件失败说成「参数不对」。 */
function 挂失错误(error: unknown, operationId?: string): RouteResult {
  const denied = error instanceof RoomCardAccessError;
  const reason = denied ? error.reason : cardPublicError(error);
  return {
    status: denied ? 403 : 503, body: { error: reason },
    result: denied ? 'denied' : 'failed', errorReason: reason,
    ...(operationId === undefined ? {} : { targetId: operationId }),
  };
}

export function createApp(db: QueryExecutor, opts: AppOptions = {}) {
  const clock = opts.clock ?? (() => new Date());
  const failureSink = opts.failureLog ?? defaultFailureSink;
  const deviceRepo = new DeviceRepository(db);
  const roomLocalDeviceRead=createRoomLocalDeviceRead(db,clock);
  const templateRepo = new RoleTemplateRepository(db);
  const roleTemplateService = new RoleTemplateService(db, templateRepo, clock);
  const roomRepo = new RoomRepository(db);
  const auditRepo = new AuditRepository(db);
  const viewAuthorizationRepo = new ViewAuthorizationRepository(db);
  const sessionRepo = new SessionRepository(db, clock);
  const identity = opts.identity ?? new LocalIdentityProvider(db, clock, opts.passwordPolicy);
  const sessionTtlMinutes = opts.sessionTtlMinutes ?? DEFAULT_SESSION_TTL_MINUTES;
  // 限速状态挂在 app 实例上：一次部署一个实例一份计数（多实例需换共享存储，见 loginThrottle.ts）
  const loginThrottle = new LoginThrottle(opts.loginThrottle ?? {}, clock);

  const routes: Array<{ method: string; pattern: RegExp; route: Route }> = [
    ...(opts.inspectionEntry ? [opts.inspectionEntry] : []),
    {method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/existing-issuer-confirmation\/(scope|login|observe|confirm|register|status)$/,route:{action:'issuer.existing_confirmation',targetType:'issuer-authority',pathHotelId:m=>parseId(m[1]),needsBody:true,run:async({session,match,body,url})=>url.search?{status:400,body:{error:'invalid_existing_issuer_confirmation_query'},result:'denied',errorReason:'invalid_existing_issuer_confirmation_query'}:existingIssuerConfirmationRoute(session,body??{},match[2] as 'scope'|'login'|'observe'|'confirm'|'register'|'status',opts.existingIssuerConfirmation)}},
    {method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/rooms\/([1-9][0-9]*)\/local-devices$/,route:{action:'device.local_room_read',targetType:'room',pathHotelId:m=>parseId(m[1]),run:async({session,match,url})=>url.search?{status:400,body:{error:'invalid_room_local_devices_query'},result:'denied',errorReason:'invalid_room_local_devices_query'}:roomLocalDeviceRead(session,Number(match[2]))}},
    {method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/channel-lock-list$/ ,route:{action:'tongxin.channel_lock_read',targetType:'device',pathHotelId:m=>parseId(m[1]),run:async({session,url})=>channelLockListHttp(session,url,opts.channelLockList)}},
    {method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/elevator-building-list$/ ,route:{action:'tongxin.elevator_mapping_read',targetType:'device',pathHotelId:m=>parseId(m[1]),run:async({session,url})=>elevatorBuildingListHttp(session,url,opts.elevatorBuildingList)}},
    {method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/issuer-registration\/(preview|register)$/,route:{action:'issuer.hotel_registration',targetType:'issuer',pathHotelId:m=>parseId(m[1]),needsBody:true,run:async({session,match,body,url})=>url.search?{status:400,body:{error:'invalid_issuer_registration_query'},result:'denied',errorReason:'invalid_issuer_registration_query'}:hotelIssuerRegistrationHttp(session,body??{},match[2] as 'preview'|'register',opts.hotelIssuerRegistration)}},
    {method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/current-issuer-binding$/ ,route:{action:'tongxin.current_issuer_read',targetType:'issuer',pathHotelId:m=>parseId(m[1]),run:async({session,url})=>currentIssuerBindingHttp(session,url,opts.currentIssuerBinding)}},
    {method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/issuer-diagnostic$/,route:{
      action:'tongxin.issuer_diagnostic',targetType:'issuer',pathHotelId:m=>parseId(m[1]),
      run:async({session,url})=>{
        const fail={status:503,body:{error:'diagnostic_unavailable'},result:'failed' as const,errorReason:'diagnostic_unavailable'};
        if(!opts.issuerDiagnostic)return {...fail,errorReason:'diagnostic_port_missing'};
        try{
          const r=await opts.issuerDiagnostic({hotelId:session.hotelId,credentialId:session.credentialId,sessionId:session.sessionId},url);
          if(r.status===200)return r;
          return {...r,result:r.status===403?'denied' as const:'failed' as const,errorReason:'diagnostic_'+r.status};
        }catch{return {...fail,errorReason:'diagnostic_handler_exception'}}
      }}},
    {method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/gateway-list$/ ,route:{action:'tongxin.gateway_list_read',targetType:'gateway',pathHotelId:m=>parseId(m[1]),run:async({session,url})=>gatewayListHttp(session,url,opts.gatewayList)}},
    {method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/room-gateway-evidence$/,route:{action:'tongxin.room_gateway_evidence_read',targetType:'room',pathHotelId:m=>parseId(m[1]),run:async({session,url})=>roomGatewayHttp(session,url,opts.roomGateway)}},
    {method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/power-history$/,route:{action:'tongxin.power_history_read',targetType:'room',pathHotelId:m=>parseId(m[1]),run:async({session,url})=>powerHistoryHttp(session,url,opts.powerHistory)}},
    ...(opts.roomManagement===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/room-settings\/rooms$/,
      route:{action:'room.create',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
      run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
        try{const room=await opts.roomManagement!.create(session,body??{});return {status:201,body:room,targetId:String(room.roomId)};}
        catch(e){const known=e instanceof RoomManagementError;const reason=known?e.reason:'room_create_result_requires_review';
          // 与 edit 同口径：房号重复等「唯一性/状态冲突」记 failed；floor_not_found、权限、输入拒绝记 denied。
          const stateConflict=known&&ROOM_STATE_CONFLICT_REASONS.has(e.reason);
          return {status:known?e.status:503,body:{error:reason},result:known&&!stateConflict?'denied':'failed',errorReason:reason,...(known?{}:{failure:{error:e}})};}
      }}}]),
    ...(opts.roomManagement===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/room-settings\/floors$/,
      route:{action:'room.list_floors',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
      run:async({session,url}:{session:SessionContext;url:URL}):Promise<RouteResult>=>{
        try{const floors=await opts.roomManagement!.listFloors(session,url.searchParams.get('roomNo')||'');return {status:200,body:{items:floors}};}
        catch(e){const known=e instanceof RoomManagementError;return {status:known?e.status:503,body:{error:known?e.reason:'room_floors_unavailable'},result:known?'denied':'failed'};}
      }}}]),
    ...(opts.roomManagement===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/room-settings\/rooms\/([^/]+)\/room-type$/,
      route:{action:'room.type.read',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
      run:async({session,url}:{session:SessionContext;url:URL}):Promise<RouteResult>=>{
        const seg=url.pathname.split('/'),roomId=parseId(seg[seg.length-2]||'');
        if(roomId===null)return {status:404,body:{error:'room_not_found'},result:'denied',targetId:null};
        try{return {status:200,body:await opts.roomManagement!.listRoomTypes(session,roomId),targetId:String(roomId)};}
        catch(e){const known=e instanceof RoomManagementError,reason=known?e.reason:'room_type_read_unavailable';return {status:known?e.status:503,body:{error:reason},result:known?'denied':'failed',errorReason:reason,targetId:String(roomId),...(known?{}:{failure:{error:e}})};}
      }}}]),
    ...(opts.roomManagement===undefined?[]:[{method:'PUT',pattern:/^\/api\/hotels\/([^/]+)\/room-settings\/rooms\/([^/]+)\/room-type$/,
      route:{action:'room.type.assign',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
      run:async({session,body,url}:{session:SessionContext;body?:Record<string,unknown>;url:URL}):Promise<RouteResult>=>{
        const seg=url.pathname.split('/'),roomId=parseId(seg[seg.length-2]||'');
        if(roomId===null)return {status:404,body:{error:'room_not_found'},result:'denied',targetId:null};
        try{return {status:200,body:await opts.roomManagement!.assignRoomType(session,roomId,body??{}),targetId:String(roomId)};}
        catch(e){const known=e instanceof RoomManagementError,reason=known?e.reason:'room_type_result_requires_review';return {status:known?e.status:503,body:{error:reason},result:known?'denied':'failed',errorReason:reason,targetId:String(roomId),...(known?{}:{failure:{error:e}})};}
      }}}]),

    ...(opts.roomManagement===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/room-settings\/rooms\/([^/]+)$/,
      route:{action:'room.get_for_edit',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
      run:async({session,url}:{session:SessionContext;url:URL}):Promise<RouteResult>=>{
        /* 目标房间 id 先于业务解出来，成功与失败都能落到审计的 target_id 上（与 PUT room.edit 同口径）。
           非数字段解析不出 id 时目标必须是 null，而不是猜一个数——否则审计会把被拒的请求记到别的房间头上。 */
        const detailSeg=url.pathname.split('/');const detailRoomId=parseId(detailSeg[detailSeg.length-1]||'');
        if(detailRoomId===null)return {status:404,body:{error:'room_not_found'},result:'denied',errorReason:'room_not_found',targetId:null};
        try{const room=await opts.roomManagement!.getRoomForEdit(session,detailRoomId);return {status:200,body:room,targetId:String(detailRoomId)};}
        catch(e){
          /* 只把「可识别的失败原因」写进审计：业务拒绝用它自己的 reason 码；其余（executor 传输失败、
             仓储校验、SQL 异常）统一压成固定码，原文只交给服务端诊断出口。响应体里始终只有错误码。 */
          const known=e instanceof RoomManagementError;
          const reason=known?e.reason:'room_detail_unavailable';
          return {status:known?e.status:503,body:{error:reason},result:known?'denied':'failed',errorReason:reason,targetId:String(detailRoomId),...(known?{}:{failure:{error:e}})};
        }}
      }}]),
    ...(opts.roomManagement===undefined?[]:[{method:'PUT',pattern:/^\/api\/hotels\/([^/]+)\/room-settings\/rooms\/([^/]+)$/,
      route:{action:'room.edit',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
      run:async({session,body,url}:{session:SessionContext;body?:Record<string,unknown>;url:URL}):Promise<RouteResult>=>{
        const editSeg=url.pathname.split('/');const editRoomId=parseId(editSeg[editSeg.length-1]||'');
        try{if(editRoomId===null)return {status:404,body:{error:'room_not_found'},result:'denied'};const room=await opts.roomManagement!.edit(session,editRoomId,body??{});return {status:200,body:room,targetId:String(room.roomId)};}
        catch(e){const known=e instanceof RoomManagementError;const reason=known?e.reason:'room_edit_result_requires_review';
          const stateConflict=known&&ROOM_STATE_CONFLICT_REASONS.has(e.reason);
          /* 非业务错误（例如写库失败）把原始对象带出去给服务端日志；业务拒绝不留原始错误，避免把无关信息记进日志。 */
          return {status:known?e.status:503,body:{error:reason},result:known&&!stateConflict?'denied':'failed',errorReason:reason,targetId:editRoomId===null?null:String(editRoomId),...(known?{}:{failure:{error:e}})};}
      }}}]),
    ...(opts.roomManagement===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/room-settings\/rooms\/bulk-preview$/,
      route:{action:'room.bulk_preview',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
      run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
        try{const r=await opts.roomManagement!.bulkPreview(session,(body??{}).items);return {status:200,body:r};}
        catch(e){const known=e instanceof RoomManagementError;const reason=known?e.reason:'room_bulk_preview_unavailable';
          return {status:known?e.status:503,body:{error:reason},result:known?'denied':'failed',errorReason:reason,...(known?{}:{failure:{error:e}})};}
      }}}]),
    ...(opts.roomManagement===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/room-settings\/rooms\/bulk$/,
      route:{action:'room.bulk_create',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
      run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
        try{const r=await opts.roomManagement!.bulkCreate(session,body??{});return {status:201,body:r};}
        catch(e){
          const known=e instanceof RoomManagementError;
          const reason=known?e.reason:'bulk_create_result_requires_review';
          /* 冲突明细要跟着响应走：只说 room_already_exists，操作员得自己逐间比对哪一条重了。 */
          const 冲突=(e as {conflicts?:unknown}).conflicts;
          const stateConflict=known&&ROOM_STATE_CONFLICT_REASONS.has(e.reason);
          return {status:known?e.status:503,body:{error:reason,...(冲突===undefined?{}:{conflicts:冲突})},
            result:known&&!stateConflict?'denied':'failed',errorReason:reason,...(known?{}:{failure:{error:e}})};}
      }}}]),
    ...(opts.frontDesk===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/frontdesk\/events$/,
      route:{action:'frontdesk.events',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
      run:async({session}:{session:SessionContext}):Promise<RouteResult>=>{
        try{return {status:200,body:await opts.frontDesk!.events(session)};}
        catch(e){const denied=e instanceof RoomCardAccessError;return {status:denied?403:503,body:{error:denied?e.reason:'frontdesk_events_unavailable'},result:denied?'denied':'failed'};}
      }}}]),
    ...(opts.frontDesk===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/frontdesk\/rooms$/,
      route:{action:'frontdesk.view',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
      run:async({session}:{session:SessionContext}):Promise<RouteResult>=>{
        try{return {status:200,body:await opts.frontDesk!.list(session)};}
        catch(e){const denied=e instanceof RoomCardAccessError;return {status:denied?403:503,body:{error:denied?e.reason:'frontdesk_unavailable'},result:denied?'denied':'failed'};}
      }}}]),
    ...(opts.frontDesk===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/frontdesk\/transition$/,
      route:{action:'frontdesk.transition',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
      run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
        try{
          const b=body??{};
          if(Object.keys(b).some(k=>!['roomId','revision','action','stay','confirmed'].includes(k))||b['confirmed']!==true||!Number.isSafeInteger(b['roomId'])||!Number.isSafeInteger(b['revision'])||!['checkin','checkout','clean'].includes(String(b['action'])))throw new RoomCardAccessError('invalid_fields');
          const raw=b['stay'];let stay:{guestLabel:string;arrival:string;departure:string}|undefined;
          if(b['action']==='checkin'){
            if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new RoomCardAccessError('invalid_fields');
            const s=raw as Record<string,unknown>;
            if(Object.keys(s).some(k=>!['guestLabel','arrival','departure'].includes(k))||typeof s['guestLabel']!=='string'||typeof s['arrival']!=='string'||typeof s['departure']!=='string')throw new RoomCardAccessError('invalid_fields');
            stay={guestLabel:s['guestLabel'],arrival:s['arrival'],departure:s['departure']};
          }else if(raw!==undefined)throw new RoomCardAccessError('invalid_fields');
          return {status:200,body:await opts.frontDesk!.transition(session,{roomId:b['roomId'] as number,revision:b['revision'] as number,action:b['action'] as 'checkin'|'checkout'|'clean',...(stay?{stay}:{})})};
        }catch(e){
          /*
           * 两类失败必须分开记账，但**都不能把细节漏给客户端**：
           *  - RoomCardAccessError：业务拒绝，原因可识别（会话未就绪 / 越权 / 审批 / 无此房…），记 denied。
           *  - 其余（事务内 THROW 51000、仓储校验、executor 传输失败）：只能当「未知失败」，
           *    响应保持 503 + frontdesk_result_requires_review 不变，但**必须把原始异常带给诊断日志**。
           * 注意：这里刻意**不做按 message 的分类**——真实 executor 会把所有 SQL 失败压成同一句文案，
           * 靠文案猜原因等于把日志字符串当契约。留给日志的只有「原始异常对象」本身。
           */
          const denied=e instanceof RoomCardAccessError;
          const reason=denied?e.reason:'frontdesk_result_requires_review';
          return {status:denied?403:503,body:{error:reason},result:denied?'denied':'failed',errorReason:reason,
            ...(denied?{}:{failure:{error:e}})};
        }}}}]),
    /* 续住业务登记：入参只允许 roomId / revision / departure / confirmed 四个键。
       「拒绝多余字段」不是洁癖：多余键往往意味着调用方把换房、改住客之类的意图
       顺手塞进了续住请求，静默忽略就等于假装满足了一个没实现的请求。 */
    ...(opts.frontDesk===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/frontdesk\/renew$/,
      route:{action:'frontdesk.renew',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
      run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
        try{
          const b=body??{};
          if(Object.keys(b).some(k=>!['roomId','revision','departure','confirmed'].includes(k)))throw new RoomCardAccessError('invalid_fields');
          if(b['confirmed']!==true)throw new RoomCardAccessError('invalid_fields');
          if(!Number.isSafeInteger(b['roomId'])||(b['roomId'] as number)<=0)throw new RoomCardAccessError('invalid_fields');
          if(!Number.isSafeInteger(b['revision'])||(b['revision'] as number)<0)throw new RoomCardAccessError('invalid_fields');
          if(typeof b['departure']!=='string')throw new RoomCardAccessError('invalid_fields');
          return {status:200,body:await opts.frontDesk!.renew(session,{roomId:b['roomId'] as number,revision:b['revision'] as number,departure:b['departure']})};
        }catch(e){
          /* 与 transition 同口径：业务拒绝 403；其余（事务内 THROW、仓储校验、传输失败）
             一律 503 frontdesk_result_requires_review，且不做按 message 的分类。 */
          const denied=e instanceof RoomCardAccessError;
          const reason=denied?e.reason:'frontdesk_result_requires_review';
          return {status:denied?403:503,body:{error:reason},result:denied?'denied':'failed',errorReason:reason,
            ...(denied?{}:{failure:{error:e}})};
        }}}}]),
    /* 换房：入参只允许 roomId / revision / targetRoomId / targetRevision / confirmed。
       两间房各自的 revision 都要传 —— 只传原房的会让「目标房刚被别人入住」漏过去。 */
    ...(opts.frontDesk===undefined?[]:(['change-room','change-room-preview'] as const).map(step=>({method:'POST',pattern:new RegExp('^/api/hotels/([^/]+)/frontdesk/'+step+'$'),
      route:{action:step==='change-room'?'frontdesk.change_room':'frontdesk.change_room_preview',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
      run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
        try{
          const b=body??{};
          if(Object.keys(b).some(k=>!['roomId','revision','targetRoomId','targetRevision','confirmed'].includes(k)))throw new RoomCardAccessError('invalid_fields');
          if(step==='change-room'&&b['confirmed']!==true)throw new RoomCardAccessError('confirmation_required');
          for(const k of ['roomId','targetRoomId'])if(!Number.isSafeInteger(b[k])||(b[k] as number)<=0)throw new RoomCardAccessError('invalid_fields');
          for(const k of ['revision','targetRevision'])if(!Number.isSafeInteger(b[k])||(b[k] as number)<0)throw new RoomCardAccessError('invalid_fields');
          if(b['roomId']===b['targetRoomId'])throw new RoomCardAccessError('invalid_fields');
          const action=step==='change-room'?opts.frontDesk!.changeRoom.bind(opts.frontDesk):opts.frontDesk!.previewChangeRoom.bind(opts.frontDesk);
          return {status:200,body:await action(session,{
            roomId:b['roomId'] as number,revision:b['revision'] as number,
            targetRoomId:b['targetRoomId'] as number,targetRevision:b['targetRevision'] as number})};
        }catch(e){
          /* 与 transition / renew 同口径：业务拒绝 403；事务内 THROW 与传输失败一律
             503 frontdesk_result_requires_review，且不做按 message 的分类。 */
          const denied=e instanceof RoomCardAccessError;
          const reason=denied?e.reason:'frontdesk_result_requires_review';
          return {status:denied?403:503,body:{error:reason},result:denied?'denied':'failed',errorReason:reason,
            ...(denied?{}:{failure:{error:e}})};
        }}}}))),
    ...(opts.cardDesk===undefined?[]:(['return-preview','return-confirm'] as const).map(step=>({method:'POST',pattern:new RegExp('^/api/hotels/([^/]+)/room-card/'+step+'$'),
      route:{action:'card.'+step,targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          try{const b=body??{},preview=step==='return-preview',keys=preview?['roomId']:['operationId','confirmClear'];
            if(Object.keys(b).some(k=>!keys.includes(k)))throw new RoomCardAccessError('invalid_fields');
            if(preview&&typeof b['roomId']!=='number')throw new RoomCardAccessError('invalid_fields');
            if(!preview&&(typeof b['operationId']!=='string'||b['confirmClear']!==true))throw new RoomCardAccessError('confirmation_required');
            const result=preview?await opts.cardDesk!.returnPreview(session,b['roomId'] as number):await opts.cardDesk!.returnConfirm(session,b['operationId'] as string,true);
            return {status:200,body:result,result:'state' in result&&result.state!=='verified'?'failed':'success'};
          }catch(error){const denied=error instanceof RoomCardAccessError,reason=denied?error.reason:cardPublicError(error);return {status:denied?403:503,body:{error:reason},result:denied?'denied':'failed',errorReason:reason};}
        }}}))),
    /* 快捷退卡：房间由服务器读到的当前卡决定，请求体**不允许**带房号/串口/MAC。
       预读只接受空对象；确认沿用不透明 operationId + confirmClear。 */
    ...(opts.cardDesk===undefined?[]:(['return-current-preview','return-current-confirm'] as const).map(step=>({method:'POST',pattern:new RegExp('^/api/hotels/([^/]+)/room-card/'+step+'$'),
      route:{action:'card.'+step,targetType:'card',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          try{const b=body??{},preview=step==='return-current-preview',keys=preview?[]:['operationId','confirmClear'];
            if(Object.keys(b).some(k=>!keys.includes(k)))throw new RoomCardAccessError('invalid_fields');
            if(!preview&&(typeof b['operationId']!=='string'||b['confirmClear']!==true))throw new RoomCardAccessError('confirmation_required');
            const result=preview?await opts.cardDesk!.returnCurrentPreview(session):await opts.cardDesk!.returnCurrentConfirm(session,b['operationId'] as string,true);
            return {status:200,body:result,result:'state' in result&&result.state!=='verified'?'failed':'success'};
          }catch(error){const denied=error instanceof RoomCardAccessError,reason=denied?error.reason:cardPublicError(error);return {status:denied?403:503,body:{error:reason},result:denied?'denied':'failed',errorReason:reason};}
        }}}))),
    ...(opts.cardDesk===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/room-card\/inspect$/,
      route:{action:'card.inspect',targetType:'card',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          try{
            if(Object.keys(body??{}).length)throw new RoomCardAccessError('invalid_fields');
            return {status:200,body:await opts.cardDesk!.inspectCard(session)};
          }catch(error){const denied=error instanceof RoomCardAccessError;
            const reason=denied?error.reason:cardPublicError(error);
            return {status:denied?403:503,body:{error:reason},result:denied?'denied':'failed',errorReason:reason};}
        }}}]),
    ...(opts.cardDesk===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/room-card\/history$/,
      route:{action:'card.history',targetType:'hotel',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
      run:async({session}:{session:SessionContext}):Promise<RouteResult>=>{
        try{return {status:200,body:await opts.cardDesk!.history(session)};}
        catch{return {status:503,body:{error:'card_history_unavailable'},result:'failed',errorReason:'card_history_unavailable'};}
      }}}]),
    ...(opts.cardDesk===undefined?[]:[{
      method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/room-card\/rooms$/,
      route:{action:'card.rooms',targetType:'hotel',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
        run:async({session,url}:{session:SessionContext;url:URL}):Promise<RouteResult>=>{
          try{const mode=url.searchParams.get('mode');if(mode!==null&&mode!=='issue'&&mode!=='renew'&&mode!=='return')return {status:400,body:{error:'invalid_mode'},result:'denied'};return {status:200,body:await opts.cardDesk!.listRooms(session,mode==='return'?'checkout':mode==='renew'?'extend_stay':'issue_card')};}
          catch{return {status:503,body:{error:'room_list_unavailable'},result:'failed',errorReason:'room_list_unavailable'};}
        }}
    }]),
    /* 房态内客人发卡：只收 roomId。房号仍由服务端授权，卡内有效期只取库内在住记录的离店时刻，
       网页不能传有效期/串口/hotelInfo/MAC。确认沿用同一个 confirm。 */
    ...(opts.cardDesk===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/room-card\/issue-preview$/,
      route:{action:'card.issue-preview',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          try{const b=body??{};
            if(Object.keys(b).some(k=>k!=='roomId'&&k!=='roomIds'&&k!=='previewRef')||typeof b['roomId']!=='number'||!Number.isSafeInteger(b['roomId'])||Number(b['roomId'])<1)throw new RoomCardAccessError('invalid_fields');
            const requested=b['roomIds'];
            if(requested!==undefined){
              if(!Array.isArray(requested)||requested.length<1||requested.length>4||requested.some(id=>!Number.isSafeInteger(id)||id<1)||new Set(requested).size!==requested.length||!requested.includes(b['roomId']))throw new RoomCardAccessError('invalid_issue_rooms');
              if(opts.cardDesk!.acceptsRoomSelection!==true)throw new RoomCardAccessError('issue_room_selection_not_configured');
            }
            
 if(opts.cardDesk!.requiresPreviewRef===true||Object.hasOwn(b,'previewRef')){
  const denied={status:403,body:{error:'preview_unavailable'},result:'denied' as const,errorReason:'preview_unavailable'}
  if(typeof opts.cardDesk!.canPreviewLinked!=='function')return denied
  try{if(await opts.cardDesk!.canPreviewLinked(session,b['roomId'] as number)!==true)return denied}catch{return denied}
  const ref=b['previewRef']
  if(opts.cardDesk!.requiresPreviewRef!==true||typeof ref!=='string'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(ref)||!Array.isArray(requested)||requested.length!==1)return denied
  if(typeof opts.cardDesk!.previewLinked!=='function')throw Error('linked-preview-unavailable')
  const linked=await opts.cardDesk!.previewLinked(session,b['roomId'] as number,ref)
  if(linked.previewRef!==ref||typeof linked.operationId!=='string'||!linked.operationId.trim())throw Error('linked-preview-unconfirmed')
  return {status:200,body:linked}
 }
 return {status:200,body:await opts.cardDesk!.issuePreview(session,b['roomId'] as number,requested as readonly number[]|undefined)};
          }catch(error){const denied=error instanceof RoomCardAccessError;
            const reason=denied?error.reason:cardPublicError(error);
            return {status:denied?403:503,body:{error:reason},result:denied?'denied':'failed',errorReason:reason};}
        }}}]),
    ...(opts.cardDesk?.issueEvidencePreview===undefined||opts.cardDesk?.issueEvidenceConfirm===undefined?[]:[
      {method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/room-card\/evidence-preview$/,
       route:{action:'card.evidence-preview',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
         const b=body??{};if(Object.keys(b).length!==4||typeof b['expectedStayId']!=='string'||!Number.isSafeInteger(b['expectedRevision'])||Number(b['expectedRevision'])<1||typeof b['requestRef']!=='string'||!Number.isSafeInteger(b['roomId'])||Number(b['roomId'])<1)return {status:403,body:{error:'invalid_evidence_fields'},result:'denied'};
         try{return {status:200,body:await opts.cardDesk!.issueEvidencePreview!(session,b['roomId'] as number,b['requestRef'],Number(b['expectedRevision']),b['expectedStayId'])};}
         catch(e){const reason=e instanceof RoomCardAccessError&&["op_not_permitted","not_checked_in","tongxin_preview_disabled","tongxin_preview_scope_hold","preview_expired","evidence_context_changed","evidence_preparation_unavailable"].includes(e.reason)?e.reason:'trusted_room_policy_sources_unavailable';return {status:403,body:{error:reason},result:'denied'};}
        }}},
      {method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/room-card\/evidence-confirm$/,
       route:{action:'card.evidence-confirm',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
         const b=body??{};if(Object.keys(b).length!==4||typeof b['requestRef']!=='string'||Object.keys(b).some(k=>k!=='operationId'&&k!=='confirmation'&&k!=='previewRef'&&k!=='requestRef')||typeof b['previewRef']!=='string'||typeof b['operationId']!=='string'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(b['operationId'])||b['confirmation']!=='CONFIRM_ROOM_LOCK_AND_SINGLE_GUEST_POLICY')return {status:403,body:{error:'explicit_evidence_confirmation_required'},result:'denied'};
         if(typeof opts.cardDesk?.confirmPrepared!=='function')return {status:503,body:{error:'preview_component_unavailable',stage:'before_consume'},result:'denied'};try{return {status:200,body:await opts.cardDesk!.confirmPrepared!(session,b['operationId'],b['previewRef'],b['requestRef'])};}
         catch(e){
 if(e instanceof Error&&(e.message==='post-confirm-expired-no-retry'||e.message==='post-confirm-changed-no-retry'))return {status:503,body:{error:e.message==='post-confirm-expired-no-retry'?'confirmation_expired':'confirmation_stay_changed',automaticRetry:false},result:'denied'};if(e instanceof Error&&e.message==='post-confirm-recheck-failed-no-retry')return {status:503,body:{error:'confirmation_recheck_failed',automaticRetry:false},result:'denied'};if(e instanceof Error&&['commit-unknown-no-retry','rollback-unknown-no-retry','committed-context-ended-no-retry'].includes(e.message)){
 const error=e.message==='committed-context-ended-no-retry'?'confirmation_committed_context_ended':'confirmation_transaction_unknown'
 return {status:503,body:{error,automaticRetry:false},result:'denied'}
 }
 const reason=e instanceof RoomCardAccessError&&(["preview_expired","evidence_context_changed","evidence_preparation_unavailable"].includes(e.reason)||e.reason==='tongxin_preview_disabled'||e.reason==='tongxin_preview_scope_hold')?e.reason:'room_policy_confirmation_unavailable_no_retry';return {status:403,body:{error:reason},result:'denied'};}
        }}}
    ]),
    ...(opts.cardDesk?.readback===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/room-card\/readback-issued-authorization$/,
 route:{action:'card.readback',targetType:'card-operation',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
 run:async({session,body}):Promise<RouteResult>=>{const b=body??{};
 if(Object.keys(b).length!==2||Object.keys(b).some(k=>!['operationId','confirmation'].includes(k))||typeof b['operationId']!=='string'||!/^([0-9a-f]{8}-)([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(b['operationId'])||b['confirmation']!=='READ_BACK_ISSUED_CARD_AUTHORIZATION')return {status:403,body:{error:'invalid_reconciliation_request',automaticRetry:false,retryAllowed:false}};
 try{return {status:200,body:await opts.cardDesk!.readback!(session,b['operationId'],'READ_BACK_ISSUED_CARD_AUTHORIZATION')};}catch{return {status:503,body:{error:'reconciliation_unavailable_no_retry',automaticRetry:false,retryAllowed:false}};}
 }}}]),
    ...(opts.cardDesk?.close===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/room-card\/confirm-operation-ended$/,
 route:{action:'card.close',targetType:'card-operation',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
 run:async({session,body}):Promise<RouteResult>=>{const b=body??{};
 if(Object.keys(b).length!==2||Object.keys(b).some(k=>!['operationId','confirmation'].includes(k))||typeof b['operationId']!=='string'||!/^([0-9a-f]{8}-)([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(b['operationId'])||b['confirmation']!=='CONFIRM_ISSUE_OPERATION_ENDED')return {status:403,body:{error:'invalid_reconciliation_request',automaticRetry:false,retryAllowed:false}};
 try{return {status:200,body:await opts.cardDesk!.close!(session,b['operationId'],'CONFIRM_ISSUE_OPERATION_ENDED')};}catch{return {status:503,body:{error:'reconciliation_unavailable_no_retry',automaticRetry:false,retryAllowed:false}};}
 }}}]),
    ...(opts.cardDesk?.cancelUnsent===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/room-card\/cancel-explicit-unsent$/,
 route:{action:'card.cancelUnsent',targetType:'card-operation',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
 run:async({session,body}):Promise<RouteResult>=>{const b=body??{};
 if(Object.keys(b).length!==2||Object.keys(b).some(k=>!['operationId','confirmation'].includes(k))||typeof b['operationId']!=='string'||!/^([0-9a-f]{8}-)([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(b['operationId'])||b['confirmation']!=='CANCEL_EXPLICITLY_UNSENT_OPERATION')return {status:403,body:{error:'invalid_reconciliation_request',automaticRetry:false,retryAllowed:false}};
 try{return {status:200,body:await opts.cardDesk!.cancelUnsent!(session,b['operationId'],'CANCEL_EXPLICITLY_UNSENT_OPERATION')};}catch{return {status:503,body:{error:'reconciliation_unavailable_no_retry',automaticRetry:false,retryAllowed:false}};}
 }}}]),
    ...(opts.cardDesk?.readGuestCard===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/room-card\/read-guest-card$/,
      route:{action:'card.explicit-guest-read',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          const b=body??{};if(Object.keys(b).length!==2||Object.keys(b).some(k=>k!=='operationId'&&k!=='confirmation')||typeof b['operationId']!=='string'||b['confirmation']!=='READ_CURRENT_GUEST_CARD')return {status:403,body:{error:'explicit_card_read_required'},result:'denied'};
          try{return {status:200,body:await opts.cardDesk!.readGuestCard!(session,b['operationId'],'READ_CURRENT_GUEST_CARD')};}
          catch{return {status:403,body:{error:'controlled_card_read_unavailable'},result:'denied'};}
        }}}]),
    /* 旧通用两步发卡入口 `POST /room-card/preview`：**已关闭**，固定拒绝。
       它接受客户端自定的 expiresAt，能在「退房之后 / 换客之后」照原样确认写卡，
       是房态发卡那套「库内在住快照 + confirm 前重核」的绕行路径。
       这里在读卡、读映射、生成 pending 之前就返回，所以是零读零写零审计；
       返回稳定错误码（而不是 404）是为了让旧客户端拿到「该去哪儿办」的明确原因，
       而不是看起来像路径写错、让人换个 URL 继续试。 */
    ...(opts.cardDesk===undefined?[]:[{
      method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/room-card\/preview$/,
      route:{action:'card.preview',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async ():Promise<RouteResult>=>({status:403,body:{error:'legacy_issue_preview_removed'},
          result:'denied',errorReason:'legacy_issue_preview_removed'})}
    }]),
    /* 续卡预览与确认：续卡入口保留（它本来就需要「延长到什么时候」）。
       第八批起卡内目标有效期**只由服务端读库内当前在住记录决定**：
         - 请求体只认 `roomId`（新用法）或 `roomId + expiresAt`（现有房态客户端仍会带）；
         - 带了 `expiresAt` 也只是**一致性断言**，与库内离店必须秒级同刻，否则 403 零写；
         - 模式/串口/MAC/hotelInfo 等多余键一律 invalid_fields，网页无法自定写入来源。 */
    ...(opts.cardDesk === undefined ? [] : (['renew-preview', 'confirm'] as const).map(step => ({
      method: 'POST', pattern: new RegExp(`^/api/hotels/([^/]+)/room-card/${step}$`),
      route: {
        action: `card.${step}`, targetType: 'room', pathHotelId: (m: RegExpExecArray) => parseId(m[1]), needsBody: true,
        run: async ({ session, body }: { session: SessionContext; body?: Record<string, unknown> }): Promise<RouteResult> => {
          try {
            const b = body ?? {};
            const keys = step === 'renew-preview' ? ['roomId', 'expiresAt'] : ['operationId', 'confirmReplace'];
            if (Object.keys(b).some(k => !keys.includes(k))) throw new RoomCardAccessError('invalid_fields');
            let value: unknown;
            if (step === 'renew-preview') {
              if (typeof b['roomId'] !== 'number') throw new RoomCardAccessError('invalid_fields');
              if (b['expiresAt'] !== undefined && typeof b['expiresAt'] !== 'string') throw new RoomCardAccessError('invalid_fields');
              value = await opts.cardDesk!.renewPreview(session, b['roomId'], b['expiresAt'] as string | undefined);
            } else {
              if (typeof b['operationId'] !== 'string' || b['confirmReplace'] !== true) throw new RoomCardAccessError('confirmation_required');
              value = await opts.cardDesk!.confirm(session, b['operationId'], true);
            }
            const state = (value as { state?: string }).state;
            const reason = (value as { reason?: string }).reason;
            if (step === 'confirm' && state === 'failed' && (value as { requestNotSent?: boolean }).requestNotSent === true && (value as { cardMayBeModified?: boolean }).cardMayBeModified === false) {
              return { status: 403, body: value, result: 'denied', errorReason: reason ?? 'card_request_not_sent' };
            }
            return { status: 200, body: value, result: state === 'failed' || state === 'needs_review' ? 'failed' : 'success',
              errorReason: state === 'needs_review' ? 'manual_review_required' : null };
          } catch (error) {
            const denied = error instanceof RoomCardAccessError;
            const reason=denied?error.reason:cardPublicError(error);
            return { status: denied ? 403 : 503, body: { error: reason },
              result: denied ? 'denied' : 'failed', errorReason: reason };
          }
        },
      },
    }))),
    /* 待核实台账（服务端持久化）：只列本酒店、且本账号在这间房有卡务权限的记录。
       刷新、重登、换标签页之后，同酒店同卡仍然会被列出来——这正是它存在的意义。 */
    ...(opts.cardDesk===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/room-card\/reviews$/,
      route:{action:'card.reviews',targetType:'hotel',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
        run:async({session}:{session:SessionContext}):Promise<RouteResult>=>{
          try{return {status:200,body:await opts.cardDesk!.listReviews(session)};}
          catch(error){const denied=error instanceof RoomCardAccessError;
            const reason=denied?error.reason:'card_review_unavailable';
            return {status:denied?403:503,body:{error:reason},result:denied?'denied':'failed',errorReason:reason};}
        }}}]),
    /* 按**已持久化的操作号**查这一笔的真实去向：只读。
       存在的理由：服务端已经写完、响应在网络上丢了的时候，客户端只知道「超时」。
       旧实现在这种情形库中没有任何记录，前端只能靠「再发一张」消掉不确定 ——
       那等于把「不知道」写成「覆盖掉」。现在写前就落了意图，一定问得到：
       written 已生效 / not_written 确实没写 / pending 仍未确定（必须只读核对卡）。
       只认一个查询参数，多余参数 400 并指名是哪一项，避免调用方以为「参数被忽略了」。 */
    ...(opts.cardDesk===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/room-card\/operation$/,
      route:{action:'card.operation_status',targetType:'card',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
        run:async({session,url}:{session:SessionContext;url:URL}):Promise<RouteResult>=>{
          const 键=[...url.searchParams.keys()];
          const 多余=键.filter(k=>k!=='operationId');
          if(多余.length)return {status:400,body:{error:'invalid_fields',field:多余[0]!},result:'denied',errorReason:'invalid_fields'};
          const operationId=url.searchParams.get('operationId');
          if(operationId===null||!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(operationId))
            return {status:400,body:{error:'invalid_fields',field:'operationId'},result:'denied',errorReason:'invalid_fields'};
          try{return {status:200,body:await opts.cardDesk!.operationStatus(session,operationId)};}
          catch(error){const denied=error instanceof RoomCardAccessError;if(error instanceof RoomCardAccessError&&error.reason==='card_review_store_unavailable')return {status:503,body:{error:'card_review_unavailable'},result:'failed',errorReason:'card_review_unavailable'};
            const reason=denied?error.reason:'card_review_unavailable';
            return {status:denied?403:503,body:{error:reason},result:denied?'denied':'failed',errorReason:reason};}
        }}}]),
    /* 人工核实：请求体只认 `confirm:true`。
       **结论不由网页声明**——服务端把这张卡读回来、与台账里的目标/旧值比对，
       得出 written / not_written 才解除；比不出确定结论就保持待核实（403 card_review_evidence_unclear）。
       这样「点一下已核实」不能代替真正把卡放回读卡器。 */
    ...(opts.cardDesk===undefined?[]:[{
      method:'POST',
      pattern:/^\/api\/hotels\/([^/]+)\/room-card\/reviews\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\/resolve$/,
      route:{action:'card.review_resolve',targetType:'card',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body,url}:{session:SessionContext;body?:Record<string,unknown>;url:URL}):Promise<RouteResult>=>{
          const 段=url.pathname.split('/');
          const reviewId=String(段[段.length-2]??'');
          try{
            const b=body??{};
            /* 两种拒绝要分开说：多带了字段是「表单/调用方写错了」，不是「没确认」。
               混成 confirmation_required 会让员工以为再点一次确认就能过。 */
            if(Object.keys(b).some(k=>k!=='confirm'))throw new RoomCardAccessError('invalid_fields');
            if(b['confirm']!==true)throw new RoomCardAccessError('confirmation_required');
            const result=await opts.cardDesk!.resolveReview(session,reviewId);
            return {status:200,body:result,targetId:reviewId,result:'success'};
          }catch(error){const denied=error instanceof RoomCardAccessError;
            const reason=denied?error.reason:cardPublicError(error);
            return {status:denied?403:503,body:{error:reason},result:denied?'denied':'failed',errorReason:reason,targetId:reviewId};}
        }}}]),
    /* ── 挂失（作废名单卡）：**独立服务 + 独立台账**，与发卡/续卡/退卡分开。
       依据通通 CardEncoder.dll：`CE_CancelCard(hotelInfo, cardNumber, timestamp)` 把**丢失卡号**
       写入一张空白卡（该卡成为「作废名单卡」），再逐锁刷写使旧卡失效；
       `CE_ReadCancellationInfo` 用于写后回读核验。丢卡不必在手，只需台账里的十进制卡号。
       三态**不许合并**：
         pending_write           已预览，还没写卡；
         written_pending_brush   作废名单卡已写入并读回核验 —— 但旧卡此刻**仍能开门**，
                                 所以 `confirm` 返回成功**不等于**挂失完成；
         verified_invalid        只有 `verify`（操作员持卡逐锁刷写后现场确认打不开门）能到达。
       撤销：厂商 SDK 没有反向能力，本组路由里没有、也不留任何反向入口。 */
    ...(opts.lostCardDesk===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/lost-card\/rooms$/,
      route:{action:'card.report_lost_rooms',targetType:'hotel',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
        run:async({session}:{session:SessionContext}):Promise<RouteResult>=>{
          try{return {status:200,body:await opts.lostCardDesk!.listRooms(session)};}
          catch(error){return 挂失错误(error);}
        }}}]),
    /* 台账选卡：只回本账号可挂失房间的、近期写入已核实的住客卡（卡号只给末四位）。 */
    ...(opts.lostCardDesk===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/lost-card\/cards$/,
      route:{action:'card.report_lost_cards',targetType:'hotel',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
        run:async({session}:{session:SessionContext}):Promise<RouteResult>=>{
          try{return {status:200,body:await opts.lostCardDesk!.listIssuedCards(session)};}
          catch(error){return 挂失错误(error);}
        }}}]),
    /* Only queries existing business ledger; normal API audit still writes. */
    ...(opts.lostCardDesk===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/lost-card\/open$/,
      route:{action:'card.report_lost_open_lookup',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
        run:async({session,url}:{session:SessionContext;url:URL}):Promise<RouteResult>=>{
          if ([...url.searchParams.keys()].some(k=>k!=='roomId') || url.searchParams.getAll('roomId').length!==1)
            return {status:400,body:{error:'invalid_fields'},result:'denied',errorReason:'invalid_fields'};
          const raw=url.searchParams.get('roomId') ?? '';
          if(!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw)))
            return {status:400,body:{error:'invalid_fields'},result:'denied',errorReason:'invalid_fields'};
          try{return {status:200,body:await opts.lostCardDesk!.openForRoom(session,Number(raw)),targetId:raw};}
          catch(error){return 挂失错误(error,raw);}
        }}}]),
    /* 预览：只认 `roomId` + `lostCardNumber` + `expiresAt`（ISO）。
       网页不能指定串口 / hotelInfo / MAC；作废名单失效时刻由呼叫方给出但**不写卡**，
       真正的写入只发生在 confirm。 */
    ...(opts.lostCardDesk===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/lost-card\/preview$/,
      route:{action:'card.report_lost_preview',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          const b=body??{};
          try{
            if(Object.keys(b).some(k=>!['roomId','lostCardNumber','expiresAt','dedicatedTestCardConfirmed'].includes(k)))throw new RoomCardAccessError('invalid_fields');
            if(!Number.isSafeInteger(b['roomId'])||(b['roomId'] as number)<=0||typeof b['lostCardNumber']!=='string'||typeof b['expiresAt']!=='string')
              throw new RoomCardAccessError('invalid_fields');
            const 毫秒=Date.parse(b['expiresAt']);
            if(!Number.isFinite(毫秒))throw new RoomCardAccessError('invalid_loss_expiry');
            const 结果=await opts.lostCardDesk!.previewReportLost(session,b['roomId'] as number,b['lostCardNumber'],Math.floor(毫秒/1000),b['dedicatedTestCardConfirmed']===true);
            return {status:200,body:结果,targetId:结果.operationId};
          }catch(error){return 挂失错误(error);}
        }}}]),
    /* 确认写作废名单卡：成功只到 written_pending_brush。
       响应体里的 `message` 明说「旧卡仍能开门」，前端据此不得显示「挂失完成」。 */
    ...(opts.lostCardDesk===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/lost-card\/confirm$/,
      route:{action:'card.report_lost_confirm',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          const b=body??{};
          try{
            if(Object.keys(b).some(k=>!['operationId','confirm','acknowledgeResultUncertain'].includes(k)))throw new RoomCardAccessError('invalid_fields');
            if(typeof b['operationId']!=='string'||b['confirm']!==true)throw new RoomCardAccessError('confirmation_required');
            if(b['acknowledgeResultUncertain']!==undefined&&typeof b['acknowledgeResultUncertain']!=='boolean')
              throw new RoomCardAccessError('invalid_fields');
            /* 上一次结果不明时，必须带 acknowledgeResultUncertain:true 才允许重做（见 LostCardDesk 注释）。 */
            const 结果=await opts.lostCardDesk!.confirmReportLost(session,b['operationId'],true,b['acknowledgeResultUncertain']===true);
            /* result 记 success（卡确实写进去了），但状态是中间态，不是闭环。 */
            return {status:200,body:结果,targetId:结果.operationId};
          }catch(error){return 挂失错误(error,typeof b['operationId']==='string'?b['operationId']:undefined);}
        }}}]),
    /* 现场核验失效：唯一能把状态推进到 verified_invalid（挂失完成）的入口。
       它不碰发卡器，也不代表软件能替人验证门锁 —— 是操作员刷完锁后的确认。 */
    ...(opts.lostCardDesk===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/lost-card\/verify$/,
      route:{action:'card.report_lost_verify',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          const b=body??{};
          try{
            if(Object.keys(b).some(k=>!['operationId','confirm'].includes(k)))throw new RoomCardAccessError('invalid_fields');
            if(typeof b['operationId']!=='string'||b['confirm']!==true)throw new RoomCardAccessError('confirmation_required');
            const 结果=await opts.lostCardDesk!.markVerifiedOnSite(session,b['operationId']);
            return {status:200,body:结果,targetId:结果.operationId};
          }catch(error){return 挂失错误(error,typeof b['operationId']==='string'?b['operationId']:undefined);}
        }}}]),
    /* 按操作号查这一笔的当前状态：只读、只认 operationId，多余参数 400 并指名。 */
    ...(opts.lostCardDesk===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/lost-card\/status$/,
      route:{action:'card.report_lost_status',targetType:'card',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
        run:async({session,url}:{session:SessionContext;url:URL}):Promise<RouteResult>=>{
          const 多余=[...url.searchParams.keys()].filter(k=>k!=='operationId');
          if(多余.length)return {status:400,body:{error:'invalid_fields',field:多余[0]!},result:'denied',errorReason:'invalid_fields'};
          const operationId=url.searchParams.get('operationId');
          if(operationId===null||!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(operationId))
            return {status:400,body:{error:'invalid_fields',field:'operationId'},result:'denied',errorReason:'invalid_fields'};
          try{return {status:200,body:await opts.lostCardDesk!.status(session,operationId),targetId:operationId};}
          catch(error){return 挂失错误(error,operationId);}
        }}}]),
    /* 员工与岗位配置：一个表单（工号/姓名/岗位/启停），岗位只存模板引用。
       这条边界不许含糊：岗位决定的是**软件里能做什么**，不是员工卡能开哪些门 ——
       把岗位改小不等于门打不开，卡片范围另有其判定。
       与制卡同口径：不显式注入 staff 服务时，这四条路由根本不存在。 */
    ...(opts.staff===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/staff$/,
      route:{action:'staff.list',targetType:'hotel',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
        run:async({session}:{session:SessionContext}):Promise<RouteResult>=>{
          try{return {status:200,body:await opts.staff!.list(session)};}
          catch(e){const known=e instanceof StaffError;const 拒=e instanceof StaffError&&e.status<500;const reason=known?e.reason:'staff_list_unavailable';
            return {status:known?e.status:503,body:{error:reason},result:拒?'denied':'failed',errorReason:reason,...(known?{}:{failure:{error:e}})};}
        }}}]),
    ...(opts.staff===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/staff$/,
      route:{action:'staff.create',targetType:'credential',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          try{
            const b=body??{};
            /* 未知字段一律拒绝，不做「忽略多余字段」的宽松兜底：
               否则 hotelId / credentialId 这类字段会被当成生效了，实际被静默丢弃。 */
            if(Object.keys(b).some(k=>!['staffNo','staffName','roleTemplateId','password'].includes(k)))throw new StaffError('invalid_fields');
            if(typeof b['staffNo']!=='string'||typeof b['staffName']!=='string'
              ||!Number.isSafeInteger(b['roleTemplateId'])||typeof b['password']!=='string')throw new StaffError('invalid_fields');
            const r=await opts.staff!.create(session,{staffNo:b['staffNo'],staffName:b['staffName'],
              roleTemplateId:Number(b['roleTemplateId']),password:b['password']});
            return {status:201,body:r,targetId:String(r.credentialId)};
          }catch(e){const known=e instanceof StaffError;const 拒=e instanceof StaffError&&e.status<500;const reason=known?e.reason:'staff_create_unavailable';
            return {status:known?e.status:503,body:{error:reason},result:拒?'denied':'failed',errorReason:reason,...(known?{}:{failure:{error:e}})};}
        }}}]),
    ...(opts.staff===undefined?[]:[{method:'PATCH',pattern:/^\/api\/hotels\/([^/]+)\/staff\/([^/]+)$/,
      route:{action:'staff.update',targetType:'credential',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({match,session,body}:{match:RegExpExecArray;session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          const 目标=parseId(match[2]);
          if(目标===null)return {status:404,body:{error:'staff_not_found'},result:'denied',errorReason:'staff_not_found',targetId:null};
          try{
            const b=body??{};
            if(Object.keys(b).some(k=>!['staffName','roleTemplateId','status'].includes(k)))throw new StaffError('invalid_fields');
            /* 三个字段都给不出就等于空改动 —— 明确拒绝，别让它悄悄成功让人以为改了。 */
            if(b['staffName']===undefined&&b['roleTemplateId']===undefined&&b['status']===undefined)throw new StaffError('invalid_fields');
            if(b['staffName']!==undefined&&typeof b['staffName']!=='string')throw new StaffError('invalid_fields');
            if(b['roleTemplateId']!==undefined&&!Number.isSafeInteger(b['roleTemplateId']))throw new StaffError('invalid_fields');
            if(b['status']!==undefined&&b['status']!=='active'&&b['status']!=='disabled')throw new StaffError('invalid_fields');
            const r=await opts.staff!.update(session,目标,{
              ...(b['staffName']===undefined?{}:{staffName:String(b['staffName'])}),
              ...(b['roleTemplateId']===undefined?{}:{roleTemplateId:Number(b['roleTemplateId'])}),
              ...(b['status']===undefined?{}:{status:b['status'] as 'active'|'disabled'}),
            });
            return {status:200,body:r,targetId:String(目标)};
          }catch(e){const known=e instanceof StaffError;const 拒=e instanceof StaffError&&e.status<500;const reason=known?e.reason:'staff_update_unavailable';
            return {status:known?e.status:503,body:{error:reason},result:拒?'denied':'failed',errorReason:reason,targetId:String(目标),...(known?{}:{failure:{error:e}})};}
        }}}]),
    ...(opts.staff===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/staff\/([^/]+)\/reset-password$/,
      route:{action:'staff.reset_password',targetType:'credential',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({match,session,body}:{match:RegExpExecArray;session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          const 目标=parseId(match[2]);
          if(目标===null)return {status:404,body:{error:'staff_not_found'},result:'denied',errorReason:'staff_not_found',targetId:null};
          try{
            const b=body??{};
            if(Object.keys(b).some(k=>k!=='password'))throw new StaffError('invalid_fields');
            if(typeof b['password']!=='string')throw new StaffError('invalid_fields');
            const r=await opts.staff!.resetPassword(session,目标,{password:b['password']});
            return {status:200,body:r,targetId:String(目标)};
          }catch(e){const known=e instanceof StaffError;const 拒=e instanceof StaffError&&e.status<500;const reason=known?e.reason:'staff_password_unavailable';
            return {status:known?e.status:503,body:{error:reason},result:拒?'denied':'failed',errorReason:reason,targetId:String(目标),...(known?{}:{failure:{error:e}})};}
        }}}]),
    /* 管理卡 / 功能卡：卡片管理只管「没有房号维度」的管理卡，客人住宿卡在房态入住流程办理。
       三条路由都不碰门锁与卡片业务，`issue` 在没有写卡通道时返回 503 且一次都不写。
       与制卡、员工同口径：不显式注入 manageCard 服务时，这组路由根本不存在。 */
    ...(opts.manageCard===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/manage-cards$/,
      route:{action:'manage_card.capabilities',targetType:'hotel',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
        run:async({session}:{session:SessionContext}):Promise<RouteResult>=>{
          try{return {status:200,body:await opts.manageCard!.capabilities(session)};}
          catch(e){return 卡错误(e,'manage_card_capabilities_unavailable');}
        }}}]),
    /* 独立的「联网准备管理卡参数」动作：须人工点确认，只取一次实时参数放进内存。
       准备完成**不会**自动写卡/重试；发行必须另点确认，并重新过队列与清卡前复核。
       参数值只留在本机内存，响应里只有脱敏元数据。 */
    ...(opts.manageCard===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/manage-cards\/prepare-params$/,
      route:{action:'manage_card.prepare_params',targetType:'hotel',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          try{return {status:200,body:await opts.manageCard!.prepareParams(session,body??{})};}
          catch(e){return 卡错误(e,'manage_card_prepare_params_unavailable');}
        }}}]),
    ...(opts.manageCard===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/manage-cards\/preview$/,
      route:{action:'manage_card.preview',targetType:'hotel',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          try{return {status:200,body:await opts.manageCard!.preview(session,body??{})};}
          catch(e){return 卡错误(e,'manage_card_preview_unavailable');}
        }}}]),
    ...(opts.manageCard===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/manage-cards\/issue$/,
      route:{action:'manage_card.issue',targetType:'hotel',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          try{const r=await opts.manageCard!.issue(session,body??{});
            return {status:201,body:r,targetId:String(r.cardKind)};}
          catch(e){return 卡错误(e,'manage_card_issue_unavailable');}
        }}}]),
    /* 待核实台账：只列**管理卡**的未完成记录。发卡/退卡/续卡的记录不从这里出，
       因为它们的核实要用各自的读回口径，混在一起会让人拿错判据收口。 */
    ...(opts.manageCard===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/manage-cards\/reviews$/,
      route:{action:'manage_card.reviews',targetType:'hotel',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
        run:async({session}:{session:SessionContext}):Promise<RouteResult>=>{
          try{return {status:200,body:await opts.manageCard!.listReviews(session)};}
          catch(e){return 卡错误(e,'manage_card_reviews_unavailable');}
        }}}]),
    /* 只读对账：回收 `ledgerReconcileFailed` 后凭 operationId 追问库里真实状态（关闭 closed_unresolved 缺口）。
       只读、需 manage_card 授权、**不要求回收入口打开**——它正是为回收失败后的对账而存在。 */
    ...(opts.manageCard===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/manage-cards\/reviews\/by-operation\/([0-9a-fA-F-]{36})$/,
      route:{action:'manage_card.review_reconcile',targetType:'card_review',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
        run:async({match,session}:{match:RegExpExecArray;session:SessionContext}):Promise<RouteResult>=>{
          try{
            const r=await opts.manageCard!.reconcileManageReview(session,match[2]!);
            return {status:200,body:r,targetId:match[2]!};
          }catch(e){return 卡错误(e,'manage_card_review_reconcile_unavailable');}
        }}}]),
    /* 拿读回给一笔待核实的管理卡写入收口。判据只有一条：卡内内容重算的参数摘要与台账一致。
       这里**没有**「手工置成功」的口子 —— 没有读回证据就不许写结论。 */
    ...(opts.manageCard===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/manage-cards\/reviews\/([0-9a-fA-F-]{36})\/verify$/,
      route:{action:'manage_card.review_verify',targetType:'card_review',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({match,session,body}:{match:RegExpExecArray;session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          try{
            const b=body??{};
            /* 这条会读卡，所以要求同样的显式确认：不接受「默认确认」。 */
            if(Object.keys(b).some(k=>k!=='confirm'))throw new ManageCardError('invalid_fields','confirm',400);
            if(b['confirm']!==true)throw new ManageCardError('confirmation_required','confirm');
            const r=await opts.manageCard!.verifyReview(session,match[2]!);
            /* 审计 `result` 表达的是**核实结论**，不是「这次 HTTP 请求被处理了」。
               旧写法没有给 result，靠通用兜底 `outcome.result ?? 'success'` → 只要 200 就落 `success`，
               于是「读了卡、读回与意图不符、记录仍 open」也被记成 success，事后翻台账会把未收口当成已核实。
               现在按返回的 state 分派：**只有 written（读回逐项一致、已 resolve）记 success**；
               unclear / not_written（含「早已核实为未写入」的回放）一律记 failed，并把 state 留在 detail。
               判读口径不变：以 `card_review.state` 为准，审计只是第二证据。 */
            const 态 = typeof r === 'object' && r !== null && 'state' in r ? String((r as {state: unknown}).state) : 'unknown';
            return {status:200,body:r,targetId:match[2]!,
              result: 态 === 'written' ? 'success' : 'failed',
              errorReason: 态 === 'written' ? null : 'review_verify_' + 态,
              detail: {verificationState: 态}};
          }catch(e){return 卡错误(e,'manage_card_review_verify_unavailable');}
        }}}]),
    /* ── 回收管理卡：**隔离实现，默认不开放** ──
       开关（`manageCard.recycleEntryEnabled`）没打开时，这两条路由**根本不注册** —— 行为与
       「没注入 manageCard 时整组路由不存在」完全一致（404），不是「注册了再返回 403」。
       两道防线：路由不存在 + 服务层 `recycle_entry_disabled` 首道门禁。
       分工：
         · `recycle-inspect` 只是只读核对（读一次卡 + 查一次台账），不改卡、不落台账；
         · `recycle` 才真的 CE_DeInitCard 反初始化。
       两步必须由人**分别**触发：放在一个请求里「读了就写」，等于取消了防中途换卡的那次人工比对。 */
    ...(opts.manageCard===undefined||opts.manageCard.recycleEntryEnabled!==true?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/manage-cards\/recycle-inspect$/,
      route:{action:'manage_card.recycle_inspect',targetType:'hotel',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          try{
            const b=body??{};
            /* 只读核对允许不带卡号：操作员第一次读卡时本来就不该手抄卡号，
               读到的身份由页面带回来（服务层回 `cardNumber` 作回传凭据）。 */
            const 求=解析回收请求(b,'optional');
            if(b['confirm']!==true)throw new ManageCardError('confirmation_required','confirm',403);
            const r=await opts.manageCard!.inspectForRecycle(session,
              {cardKind:求.cardKind,buildNo:求.buildNo,floorNo:求.floorNo},求.expectedUid);
            return {status:200,body:r};
          }catch(e){return 卡错误(e,'manage_card_recycle_inspect_unavailable');}
        }}}]),
    ...(opts.manageCard===undefined||opts.manageCard.recycleEntryEnabled!==true?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/manage-cards\/recycle$/,
      route:{action:'manage_card.recycle',targetType:'hotel',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          try{
            const b=body??{};
            const 求=解析回收请求(b);
            if(b['confirm']!==true)throw new ManageCardError('confirmation_required','confirm',403);
            const r=await opts.manageCard!.recycleManageCard(session,{
              cardKind:求.cardKind,buildNo:求.buildNo,floorNo:求.floorNo,
              /* `required` 已保证非 null；这里再显式收窄一次，免得将来把默认值改了就悄悄少一道防换卡闸门。 */
              expectedUid:(()=>{if(求.expectedUid===null)throw new ManageCardError('invalid_fields','expectedUid',403);return 求.expectedUid;})()});
            return {status:200,body:{ok:true,...r},targetId:r.operationId};
          }catch(e){return 卡错误(e,'manage_card_recycle_unavailable');}
        }}}]),
    /* 套房：公共大门 + 子房。
       `authorization` 是**只读**的授权集合预览（这间房的卡该开哪几扇门），
       返回里的 cardIssuance.supported=false 就是「一卡多门写不出去」的明确交代。
       四条路由都不写卡、不读卡；不显式注入 suite 服务时这组路由根本不存在。
       `PATCH /suites/:id` 只改 status（停用/启用），不删结构 —— 停用后该套房立刻退出授权计算。 */
    ...(opts.suite===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/suites$/,
      route:{action:'suite.list',targetType:'hotel',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
        run:async({session}:{session:SessionContext}):Promise<RouteResult>=>{
          try{return {status:200,body:await opts.suite!.list(session)};}
          catch(e){return 套房错误(e,'suite_list_unavailable');}
        }}}]),
    ...(opts.suite===undefined?[]:[{method:'POST',pattern:/^\/api\/hotels\/([^/]+)\/suites$/,
      route:{action:'suite.compose',targetType:'hotel',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body}:{session:SessionContext;body?:Record<string,unknown>}):Promise<RouteResult>=>{
          try{const r=await opts.suite!.compose(session,body??{});
            return {status:201,body:r,targetId:String(r.suiteId)};}
          catch(e){return 套房错误(e,'suite_compose_unavailable');}
        }}}]),
    ...(opts.suite===undefined?[]:[{method:'GET',pattern:/^\/api\/hotels\/([^/]+)\/suites\/authorization$/,
      route:{action:'suite.authorization',targetType:'room',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),
        run:async({session,url}:{session:SessionContext;url:URL}):Promise<RouteResult>=>{
          try{
            const raw=url.searchParams.get('roomId')??'';
            /* 非数字直接当参数错误，不要 Number('') === 0 那种隐式转换把空值变成合法 id。 */
            if(!/^[1-9][0-9]*$/.test(raw))return {status:400,body:{error:'invalid_fields',field:'roomId'},result:'denied',errorReason:'invalid_fields'};
            const 计=await opts.suite!.authorization(session,Number(raw));
            return {status:200,body:计,targetId:raw};
          }catch(e){return 套房错误(e,'suite_authorization_unavailable');}
        }}}]),
    /* 停用 / 重新启用套房。
       路径段用 `[1-9][0-9]*` 而不是 `[^/]+`：后者会把 `/suites/authorization` 也吃进来，
       只能靠「解析成 null 再 404」兜底，等于把一个拼错的路径说成「套房不存在」。
       这里不删结构、不动房间与在住、不写卡，只让这条套房退出授权计算。 */
    ...(opts.suite===undefined?[]:[{method:'PATCH',pattern:/^\/api\/hotels\/([^/]+)\/suites\/([1-9][0-9]*)$/,
      route:{action:'suite.set_status',targetType:'suite',pathHotelId:(m:RegExpExecArray)=>parseId(m[1]),needsBody:true,
        run:async({session,body,match}:{session:SessionContext;body?:Record<string,unknown>;match:RegExpExecArray}):Promise<RouteResult>=>{
          const suiteId=Number(match[2]);
          try{const r=await opts.suite!.setStatus(session,suiteId,body??{});return {status:200,body:r,targetId:String(suiteId)};}
          catch(e){const 结果=套房错误(e,'suite_status_result_requires_review');return {...结果,targetId:String(suiteId)};}
        }}}]),
    {
      method: 'POST',
      pattern: /^\/api\/auth\/logout$/,
      route: {
        action: AUDIT_ACTIONS.logout,
        targetType: 'session',
        pathHotelId: () => null,
        run: async ({ session }) => {
          const revoked = await sessionRepo.revoke(session.sessionId);
          return {
            status: 200,
            body: { ok: true, revoked },
            targetId: String(session.sessionId),
          };
        },
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/auth\/me$/,
      route: {
        action: AUDIT_ACTIONS.me,
        targetType: 'credential',
        pathHotelId: () => null,
        run: async ({ session }) => ({
          status: 200,
          body: {
            hotelId: session.hotelId,
            credentialId: session.credentialId,
            staffNo: session.staffNo,
            staffName: session.staffName,
            providerId: session.providerId,
            expiresAt: session.expiresAt.toISOString(),
            /** 前端据此决定是否直接跳改密页（否则会被 403 砸一脸却不知为什么） */
            mustChangePassword: session.mustChangePassword,
          },
          targetId: String(session.credentialId),
        }),
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/auth\/change-password$/,
      route: {
        action: AUDIT_ACTIONS.passwordChanged,
        targetType: 'credential',
        pathHotelId: () => null,
        needsBody: true,
        run: async ({ session, body }) => {
          // 提供方不支持自助改密（例如已换成酒店 SSO）时直接 404，
          // 不留一个「点了就 500」的按钮在界面上。
          if (!supportsPasswordChange(identity)) {
            return {
              status: 404,
              body: { error: 'not_found' },
              result: 'denied',
              errorReason: 'password_change_unsupported',
              auditAction: AUDIT_ACTIONS.passwordChangeFailed,
            };
          }

          const currentPassword = typeof body?.['currentPassword'] === 'string' ? body['currentPassword'] : '';
          const newPassword = typeof body?.['newPassword'] === 'string' ? body['newPassword'] : '';
          if (currentPassword === '' || newPassword === '') {
            return {
              status: 400,
              body: {
                error: 'invalid_request',
                message: '需要 currentPassword 与 newPassword',
              },
              result: 'denied',
              errorReason: 'invalid_request',
              auditAction: AUDIT_ACTIONS.passwordChangeFailed,
            };
          }

          const change = await identity.changePassword({
            hotelId: session.hotelId,
            credentialId: session.credentialId,
            staffNo: session.staffNo,
            currentPassword,
            newPassword,
          });

          if (change.kind === 'failure') {
            // 对外不区分「账号没有本地密码」与「当前密码错」的细节，
            // 但审计里必须分开 —— 前者是配置问题，后者可能是别人在试。
            const statusOf: Record<string, number> = {
              current_password_incorrect: 401,
              policy_violation: 400,
              not_found: 404,
              unsupported: 404,
            };
            return {
              status: statusOf[change.reason] ?? 400,
              body: {
                error:
                  change.reason === 'policy_violation'
                    ? 'password_policy_violation'
                    : change.reason === 'current_password_incorrect'
                      ? 'current_password_incorrect'
                      : 'not_found',
                ...(change.policy === undefined
                  ? {}
                  : { violation: change.policy.violation, message: change.policy.message }),
              },
              result: 'denied',
              errorReason: change.policy === undefined
                ? change.reason
                : `${change.reason}:${change.policy.violation}`,
              targetId: String(session.credentialId),
              auditAction: AUDIT_ACTIONS.passwordChangeFailed,
            };
          }

          // 改密后踢掉其他会话：改密的典型动机就是「怀疑密码外泄」，
          // 留着旧会话等于没改。保留当前会话，免得把本人从自己机器上踢出去。
          const revokedOtherSessions = await sessionRepo.revokeOthersForCredential(
            session.hotelId,
            session.credentialId,
            session.sessionId,
          );

          return {
            status: 200,
            body: { ok: true, mustChangePassword: false, revokedOtherSessions },
            targetId: String(session.credentialId),
            detail: { revokedOtherSessions },
          };
        },
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/hotels\/([^/]+)\/devices$/,
      route: {
        action: AUDIT_ACTIONS.deviceList,
        targetType: 'hotel',
        pathHotelId: (m) => parseId(m[1]),
        run: async ({ match, session }) => {
          const hotelId = parseId(match[1]);
          if (hotelId === null) {
            return { status: 400, body: { error: 'invalid_hotel_id' }, result: 'denied', errorReason: 'invalid_hotel_id' };
          }
          const items = await deviceRepo.listDevicesByHotel(session.hotelId);
          return { status: 200, body: { items }, targetId: String(hotelId) };
        },
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/devices\/([^/]+)\/history$/,
      route: {
        action: AUDIT_ACTIONS.deviceHistoryRead,
        targetType: 'device',
        pathHotelId: () => null,
        run: async ({ match, session }) => {
          const deviceId = parseId(match[1]);
          if (deviceId === null) {
            return { status: 400, body: { error: 'invalid_device_id' }, result: 'denied', errorReason: 'invalid_device_id' };
          }
          // 仓储带 hotel_id 条件：设备不属于本店时返回 null，与「不存在」同样给 404
          const items = await deviceRepo.getDeviceHistory(deviceId, session.hotelId);
          if (items === null) {
            return {
              status: 404,
              body: { error: 'not_found' },
              result: 'denied',
              errorReason: 'device_not_found_in_tenant',
              targetId: String(deviceId),
            };
          }
          return { status: 200, body: { items }, targetId: String(deviceId) };
        },
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/hotels\/([^/]+)\/role-templates$/,
      route: {
        action: AUDIT_ACTIONS.roleTemplateList,
        targetType: 'hotel',
        pathHotelId: (m) => parseId(m[1]),
        run: async ({ match, session }) => {
          const hotelId = parseId(match[1]);
          if (hotelId === null) {
            return { status: 400, body: { error: 'invalid_hotel_id' }, result: 'denied', errorReason: 'invalid_hotel_id' };
          }
          const items = await templateRepo.listTemplatesByHotel(session.hotelId);
          /* 操作码与卡类型的中文名跟着列表一起下发，理由与「卡片能力表由服务端给」相同：
             前端另抄一份标签，改了 domain 就会静默对不上，而界面看起来还正常。
             这两组是纯静态枚举，不含任何本店数据，放在同一响应里省一次往返。 */
          return { status: 200, body: {
            items,
            opLabels: OP_CODES.map((code) => ({ code, label: OP_LABELS[code] })),
            cardTypes: CARD_TYPES.map((code) => ({ code, label: CARD_TYPE_LABELS[code] })),
          }, targetId: String(hotelId) };
        },
      },
    },
    /* 岗位模板自身的写入：建模板 / 改权限边界 / 启停。
       没有硬删除 —— 模板被 credential.role_template_id 引用，删掉会造孤儿或级联删员工，
       「不再使用」用 PATCH status=inactive 表达（效果一样、可回滚、留审计）。 */
    {
      method: 'POST',
      pattern: /^\/api\/hotels\/([^/]+)\/role-templates$/,
      route: {
        action: 'role_template.create',
        targetType: 'role_template',
        pathHotelId: (m) => parseId(m[1]),
        needsBody: true,
        run: async ({ session, body }) => {
          try {
            const r = await roleTemplateService.create(session, body ?? {});
            return { status: 201, body: r, targetId: String(r.roleTemplateId) };
          } catch (e) {
            return 模板错误(e, 'role_template_create_unavailable');
          }
        },
      },
    },
    {
      method: 'PATCH',
      pattern: /^\/api\/hotels\/([^/]+)\/role-templates\/([1-9][0-9]*)$/,
      route: {
        action: 'role_template.update',
        targetType: 'role_template',
        pathHotelId: (m) => parseId(m[1]),
        needsBody: true,
        run: async ({ session, body, match }) => {
          const id = Number(match[2]);
          try {
            const r = await roleTemplateService.update(session, id, body ?? {});
            return { status: 200, body: r, targetId: String(id) };
          } catch (e) {
            /* 目标 id 先解出来再落失败审计：被拒的请求也要能对上「改的是哪一条」。 */
            return { ...模板错误(e, 'role_template_update_unavailable'), targetId: String(id) };
          }
        },
      },
    },
    /**
     * 就地 AI 知识条目（总单第 16 项）。
     *
     * 这是**读帮助内容**，不是诊断：不查库、不读卡、不碰设备、不调用模型，
     * 返回的是 `src/domain/localGuide.ts` 里已整理的条目。放在本店路径下有两个原因：
     *  1) 与业务操作同一个登录会话，权限边界不因为「这是帮助」被放宽；
     *  2) 旧服务端没有这条路由时客户端拿到 404，可以明确说「服务端还是旧构建」，
     *     而不是把一段前端写死的文案当成服务端也认可的规则。
     *
     * `page` 参数只用来筛入口，非法值直接 400 并指明字段：
     * 静默返回空数组会让人以为「这一页没有指导内容」，其实只是参数写错了。
     */
    {
      method: 'GET',
      pattern: /^\/api\/hotels\/([^/]+)\/guide$/,
      route: {
        action: AUDIT_ACTIONS.guideRead,
        targetType: 'hotel',
        pathHotelId: (m) => parseId(m[1]),
        run: async ({ match, url }) => {
          const hotelId = parseId(match[1]);
          if (hotelId === null) {
            return { status: 400, body: { error: 'invalid_hotel_id' }, result: 'denied', errorReason: 'invalid_hotel_id' };
          }
          const page = url.searchParams.get('page');
          if (page !== null && !isGuidePage(page)) {
            return {
              status: 400,
              body: { error: 'invalid_fields', field: 'page' },
              result: 'denied',
              errorReason: 'invalid_fields',
              targetId: String(hotelId),
            };
          }
          const items = page === null ? listGuides() : guidesFor(page);
          return {
            status: 200,
            body: { notice: GUIDE_NOTICE, pages: GUIDE_PAGES, levels: GUIDE_LEVELS, items },
            targetId: String(hotelId),
          };
        },
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/hotels\/([^/]+)\/room-scope\/preview$/,
      route: {
        action: AUDIT_ACTIONS.roomScopePreview,
        targetType: 'hotel',
        pathHotelId: (m) => parseId(m[1]),
        run: async ({ match, session, url }) => {
          const hotelId = parseId(match[1]);
          if (hotelId === null) {
            return { status: 400, body: { error: 'invalid_hotel_id' }, result: 'denied', errorReason: 'invalid_hotel_id' };
          }
          const expr = url.searchParams.get('expr') ?? '';
          if (expr.trim() === '') {
            return {
              status: 400,
              body: { error: 'invalid_expr', message: '缺少 expr 查询参数' },
              result: 'denied',
              errorReason: 'invalid_expr',
            };
          }

          let spec;
          try {
            spec = parseRoomScope(expr);
          } catch (err) {
            if (err instanceof RoomScopeError) {
              // 表达式有歧义：必须是「需澄清」，不是 500，也不是静默按错的算
              return {
                status: 422,
                body: {
                  error: 'needs_clarification',
                  needsClarification: true,
                  raw: err.raw,
                  message: err.message,
                },
                result: 'denied',
                errorReason: 'needs_clarification',
                detail: { expr },
              };
            }
            throw err;
          }

          const rooms = await roomRepo.listRoomsByHotel(session.hotelId);
          const preview = previewRoomScope(spec, rooms.map((r) => r.roomNo));
          const matchedSet = new Set(preview.matched);
          return {
            status: 200,
            body: {
              expr: spec.raw,
              requestedCount: preview.requested.length,
              requested: preview.requested,
              matched: preview.matched,
              missing: preview.missing,
              excluded: preview.excluded,
              // 范围内存在、但当前不可用（维修/停用）的房间：算存在，只是不能用
              unavailable: rooms
                .filter((r) => r.roomStatus !== 'normal' && matchedSet.has(r.roomNo))
                .map((r) => ({ roomNo: r.roomNo, roomStatus: r.roomStatus })),
            },
            targetId: String(hotelId),
            detail: { expr: spec.raw, matchedCount: preview.matched.length },
          };
        },
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/hotels\/([^/]+)\/diffs$/,
      route: {
        action: AUDIT_ACTIONS.diffLevel1List,
        targetType: 'hotel',
        pathHotelId: (m) => parseId(m[1]),
        run: async ({ match, session }) => {
          const hotelId = parseId(match[1]);
          if (hotelId === null) {
            return { status: 400, body: { error: 'invalid_hotel_id' }, result: 'denied', errorReason: 'invalid_hotel_id' };
          }
          const viewer = await templateRepo.getCredentialWithTemplate(session.hotelId, session.credentialId);
          if (viewer === null || !viewer.template.allowedOps.includes('view_diff_level1')) {
            return { status: 403, body: { error: 'forbidden' }, result: 'denied', errorReason: 'diff_level1_not_permitted' };
          }
          const viewDecision = evaluatePermission({
            credential: viewer.credential,
            template: viewer.template,
            op: 'view_diff_level1',
            roomNo: null,
            at: clock(),
            utcOffsetMinutes: opts.utcOffsetMinutes ?? 480,
          });
          if (!viewDecision.allowed || viewDecision.needsApproval) {
            return { status: 403, body: { error: 'forbidden' }, result: 'denied', errorReason: viewDecision.allowed ? 'diff_level1_approval_required' : viewDecision.reason };
          }
          if (opts.diffProvider === undefined) {
            return { status: 503, body: { error: 'diff_source_unavailable' }, result: 'failed', errorReason: 'diff_source_unavailable' };
          }
          try {
            const effectiveScope = resolveEffectiveRoomScope(viewer.template.roomScope, viewer.credential.roomScope);
            const records = await opts.diffProvider.listByHotel(session.hotelId, effectiveScope);
            const visibleRecords = records
              .filter((record) => effectiveScope === null || isRoomNoInScope(effectiveScope, record.roomNo));
            return {
              status: 200,
              body: {
                items: visibleRecords.map(toLevel1Tip),
              },
              targetId: String(hotelId),
              // 一级响应不暴露差异 ID；审计仍记录本次实际呈现的差异，满足“谁看了哪条”。
              detail: { diffIds: visibleRecords.map((record) => record.diffId) },
            };
          } catch {
            return { status: 502, body: { error: 'diff_source_failed' }, result: 'failed', errorReason: 'diff_source_failed' };
          }
        },
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/hotels\/([^/]+)\/diffs\/([^/]+)$/,
      route: {
        action: AUDIT_ACTIONS.diffLevel2Read,
        targetType: 'diff',
        pathHotelId: (m) => parseId(m[1]),
        run: async ({ match, session }) => {
          const hotelId = parseId(match[1]);
          const diffId = match[2] ?? '';
          if (hotelId === null || !/^[A-Za-z0-9_-]{1,80}$/.test(diffId)) {
            return { status: 400, body: { error: 'invalid_diff_id' }, result: 'denied', errorReason: 'invalid_diff_id' };
          }
          const viewer = await templateRepo.getCredentialWithTemplate(session.hotelId, session.credentialId);
          if (viewer === null || !['management', 'master'].includes(viewer.template.cardType) || !viewer.template.allowedOps.includes('view_diff_level2')) {
            return {
              status: 403,
              body: { error: 'forbidden' },
              result: 'denied',
              errorReason: 'diff_level2_not_permitted',
              targetId: diffId,
            };
          }
          const viewDecision = evaluatePermission({
            credential: viewer.credential,
            template: viewer.template,
            op: 'view_diff_level2',
            roomNo: null,
            at: clock(),
            utcOffsetMinutes: opts.utcOffsetMinutes ?? 480,
          });
          // §10.4.1 的书面授权在下方单独核验；它就是此处的授权依据，不再要求
          // 一个未定义的逐次审批流程。其他时段/账号/模板限制仍由 evaluatePermission 检查。
          if (!viewDecision.allowed) {
            return {
              status: 403,
              body: { error: 'forbidden' },
              result: 'denied',
              errorReason: viewDecision.reason,
              targetId: diffId,
            };
          }
          const authorization = await viewAuthorizationRepo.findActiveForViewer({
            hotelId: session.hotelId,
            credentialId: session.credentialId,
            roleTemplateId: viewer.template.roleTemplateId,
            now: clock(),
          });
          if (authorization === null || authorization.hotelId !== session.hotelId ||
              (authorization.authorizedCredentialId !== session.credentialId &&
               authorization.authorizedRoleTemplateId !== viewer.template.roleTemplateId)) {
            return {
              status: 403,
              body: { error: 'forbidden', message: '缺少有效的酒店书面授权' },
              result: 'denied',
              errorReason: 'diff_level2_written_authorization_required',
              targetId: diffId,
            };
          }
          if (opts.diffProvider === undefined) {
            return {
              status: 503,
              body: { error: 'diff_source_unavailable' },
              result: 'failed',
              errorReason: 'diff_source_unavailable',
              targetId: diffId,
              detail: { authorizationId: authorization.authorizationId },
            };
          }
          try {
            const effectiveScope = resolveEffectiveRoomScope(viewer.template.roomScope, viewer.credential.roomScope);
            const record = await opts.diffProvider.findById(session.hotelId, diffId, effectiveScope);
            if (record === null) {
              return { status: 404, body: { error: 'not_found' }, result: 'denied', errorReason: 'diff_not_found_in_tenant', targetId: diffId };
            }
            if (effectiveScope !== null && !isRoomNoInScope(effectiveScope, record.roomNo)) {
              return { status: 404, body: { error: 'not_found' }, result: 'denied', errorReason: 'diff_not_found_in_tenant', targetId: diffId };
            }
            return {
              status: 200,
              body: { item: toLevel2Detail(record) },
              targetId: diffId,
              detail: { authorizationId: authorization.authorizationId },
            };
          } catch {
            return {
              status: 502,
              body: { error: 'diff_source_failed' },
              result: 'failed',
              errorReason: 'diff_source_failed',
              targetId: diffId,
              detail: { authorizationId: authorization.authorizationId },
            };
          }
        },
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/hotels\/([^/]+)\/audit$/,
      route: {
        action: AUDIT_ACTIONS.auditList,
        targetType: 'hotel',
        pathHotelId: (m) => parseId(m[1]),
        run: async ({ match, session, url }) => {
          const hotelId = parseId(match[1]);
          if (hotelId === null) {
            return { status: 400, body: { error: 'invalid_hotel_id' }, result: 'denied', errorReason: 'invalid_hotel_id' };
          }

          // 审计里有全店工号、谁看过哪条差异 —— 属 §10.4.1 的二级信息。
          // §14.7 要求最小化展示，不能让前台员工顺手翻同事的查阅记录。
          // 本端点只读本店审计并限制管理/总控岗位；C5 二级差异详情另有书面授权闸门。
          const own = await templateRepo.getCredentialWithTemplate(session.hotelId, session.credentialId);
          const cardType = own === null ? null : own.template.cardType;
          if (cardType !== 'management' && cardType !== 'master') {
            return {
              status: 403,
              body: { error: 'forbidden', message: '审计调阅仅限管理卡与总控卡' },
              result: 'denied',
              errorReason: 'audit_view_not_permitted',
              detail: { cardType },
            };
          }

          const limitRaw = url.searchParams.get('limit');
          const limit = limitRaw === null ? DEFAULT_AUDIT_PAGE_SIZE : Number(limitRaw);
          if (!Number.isInteger(limit) || limit <= 0 || limit > 1000) {
            return { status: 400, body: { error: 'invalid_limit' }, result: 'denied', errorReason: 'invalid_limit' };
          }
          // 用会话里的 hotelId，不用路径值 —— 路径值已在 gate 处比对过
          const items = await auditRepo.listByHotel(session.hotelId, limit);
          return { status: 200, body: { items }, targetId: String(hotelId) };
        },
      },
    },
  ];

  function matchRoute(path: string, method: string): MatchOutcome {
    let sawPath = false;
    for (const entry of routes) {
      const m = entry.pattern.exec(path);
      if (m === null) continue;
      sawPath = true;
      if (entry.method === method) return { kind: 'matched', route: entry.route, match: m };
    }
    // 路径存在但方法不符 → 405；路径压根不存在 → 404
    return sawPath ? { kind: 'method_not_allowed' } : { kind: 'not_found' };
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const requestId = randomUUID();
    res.setHeader('x-request-id', requestId);
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const method = req.method ?? 'GET';
    // Only these new stateful evidence actions require an explicit same-origin browser POST.
    // Do not trust forwarded host/proto headers or accept missing/null Origin.
    if(/^\/api\/hotels\/[^/]+\/room-card\/evidence-(preview|confirm)$/.test(path)){
      const origin=req.headers.origin,host=req.headers.host,site=req.headers['sec-fetch-site'];
      const scheme=(req.socket as typeof req.socket & {encrypted?:boolean}).encrypted===true?'https:':'http:';
      let sameOrigin=false;
      try{const parsed=new URL(typeof origin==='string'?origin:'');sameOrigin=typeof host==='string'&&origin===parsed.origin&&parsed.protocol===scheme&&parsed.host===host&&(site===undefined||site==='same-origin');}catch{}
      if(method!=='POST'||url.search||!sameOrigin){sendJson(res,403,{error:'evidence_same_origin_post_required'});return;}
    }
    // 登记本请求的诊断上下文：之后各层只「登记」失败，flush 时统一写出（一条请求最多一条记录）
    beginRequest(res, { entry: 'api', requestId, method, path });
    if(path==='/card-desk/version'&&method==='GET'&&opts.cardDesk!==undefined){
      sendJson(res,200,{version:CARD_DESK_VERSION},{'cache-control':'no-store'});return;
    }
    if (path === '/card-desk' && method === 'GET' && opts.cardDesk !== undefined) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
        'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
      res.end(CARD_DESK_HTML); return;
    }
    const ip = clientIpOf(req);

    const writeAudit = async (input: {
      session: SessionContext | null;
      action: string;
      targetType: string | null;
      targetId: string | null;
      result: AuditResult;
      errorReason: string | null;
      /** 仅在尚无会话但要记录尝试工号时使用（登录失败） */
      actorStaffNoOverride?: string | null;
      detail?: Record<string, unknown> | null;
    }): Promise<void> => {
      await auditRepo.write({
        // hotel_id 恒等于「操作者所属租户」，未登录为 null。
        // 被尝试访问的租户放进 detail.attemptedHotelId ——
        // 若把路径里的 hotelId 直接写进 hotel_id，未登录者就能往任意租户的
        // 自查视图里塞记录，污染对方审计。
        hotelId: input.session?.hotelId ?? null,
        actorCredentialId: input.session?.credentialId ?? null,
        actorStaffNo: input.session?.staffNo ?? input.actorStaffNoOverride ?? null,
        actorProviderId: input.session?.providerId ?? null,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        requestId,
        result: input.result,
        errorReason: input.errorReason,
        clientIp: ip,
        detail: input.detail ?? null,
      });
    };

    // ---- 存活检查：不鉴权、不审计（监控探测会把审计表刷满）----
    if (path === '/healthz') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    // ---- 登录：唯一的匿名写入口 ----
    if (path === '/api/auth/login') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' });
        return;
      }
      if (!contentTypeIsJson(req)) {
        await writeAudit({
          session: null,
          action: AUDIT_ACTIONS.loginFailed,
          targetType: 'credential',
          targetId: null,
          result: 'denied',
          errorReason: 'unsupported_media_type',
        });
        sendJson(res, 415, { error: 'unsupported_media_type', message: '需要 application/json' });
        return;
      }

      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        const tooLarge = err instanceof BodyTooLargeError;
        await writeAudit({
          session: null,
          action: AUDIT_ACTIONS.loginFailed,
          targetType: 'credential',
          targetId: null,
          result: 'denied',
          errorReason: tooLarge ? 'body_too_large' : 'invalid_json',
        });
        sendJson(res, tooLarge ? 413 : 400, {
          error: tooLarge ? 'body_too_large' : 'invalid_json',
        });
        return;
      }

      const hotelCode = typeof body['hotelCode'] === 'string' ? body['hotelCode'] : '';
      const staffNo = typeof body['staffNo'] === 'string' ? body['staffNo'] : '';
      const password = typeof body['password'] === 'string' ? body['password'] : '';

      /**
       * 限速第一层：核验前的 IP 预检。
       *
       * 命中就直接 429，**不进 scrypt** —— 这既省 CPU，
       * 也让「已被限速」和「密码错了」在耗时上也不同，不再提供猜解信号。
       */
      const accountKey = accountThrottleKey(hotelCode, staffNo);
      const preCheck = loginThrottle.preCheck(ip);
      if (preCheck.kind === 'block') {
        await writeAudit({
          session: null,
          action: AUDIT_ACTIONS.loginThrottled,
          targetType: 'credential',
          targetId: null,
          result: 'denied',
          errorReason: `rate_limited_${preCheck.scope}`,
          actorStaffNoOverride: staffNo.trim() === '' ? null : staffNo.trim(),
          detail: {
            hotelCode: hotelCode.trim(),
            provider: identity.id,
            scope: preCheck.scope,
            retryAfterSeconds: preCheck.retryAfterSeconds,
            phase: 'pre_check',
          },
        });
        sendJson(
          res,
          429,
          {
            error: 'too_many_attempts',
            message: `登录尝试过于频繁，请 ${preCheck.retryAfterSeconds} 秒后再试`,
            retryAfterSeconds: preCheck.retryAfterSeconds,
          },
          { 'retry-after': String(preCheck.retryAfterSeconds) },
        );
        return;
      }

      const outcome = await identity.verify({ hotelCode, staffNo, password });

      if (outcome.kind === 'failure') {
        /**
         * 限速第二层：失败后记账。
         *
         * `provider_unavailable` 不计入：那是对方身份服务挂了，不是有人在猜密码。
         * 把它计进去，一次对方故障就能把整店的人锁在门外。
         */
        const throttle = outcome.reason === 'provider_unavailable'
          ? ({ kind: 'allow' } as const)
          : loginThrottle.recordFailure(ip, accountKey);

        // 真实原因进审计，对外统一 invalid_credentials（防工号枚举）
        await writeAudit({
          session: null,
          action: AUDIT_ACTIONS.loginFailed,
          targetType: 'credential',
          targetId: null,
          result: 'denied',
          errorReason: outcome.reason,
          // 工号写进审计：同一工号反复失败是可查的攻击信号
          actorStaffNoOverride: staffNo.trim() === '' ? null : staffNo.trim(),
          detail: { hotelCode: hotelCode.trim(), provider: identity.id },
        });
        if (outcome.reason === 'provider_unavailable') {
          sendJson(res, 503, { error: 'provider_unavailable', message: '身份服务暂不可用' });
          return;
        }

        if (throttle.kind === 'block') {
          // 账号桶只在这里生效：**把「又一次失败」的响应换成 429**。
          // 正确密码走成功分支，不会经过这里 —— 所以本人永远不会被限速挡在门外。
          await writeAudit({
            session: null,
            action: AUDIT_ACTIONS.loginThrottled,
            targetType: 'credential',
            targetId: null,
            result: 'denied',
            errorReason: `rate_limited_${throttle.scope}`,
            actorStaffNoOverride: staffNo.trim() === '' ? null : staffNo.trim(),
            detail: {
              hotelCode: hotelCode.trim(),
              provider: identity.id,
              scope: throttle.scope,
              failureReason: outcome.reason,
              retryAfterSeconds: throttle.retryAfterSeconds,
              phase: 'after_failure',
            },
          });
          sendJson(
            res,
            429,
            {
              error: 'too_many_attempts',
              message: `登录尝试过于频繁，请 ${throttle.retryAfterSeconds} 秒后再试`,
              retryAfterSeconds: throttle.retryAfterSeconds,
            },
            { 'retry-after': String(throttle.retryAfterSeconds) },
          );
          return;
        }

        sendJson(res, 401, {
          ...PUBLIC_AUTH_ERROR,
          /** 身份还是密码问题不说；但「账号已停用」这类状态必须让人知道怎么办 */
          credentialState: outcome.reason === 'credential_disabled' || outcome.reason === 'credential_out_of_validity'
            ? outcome.reason
            : null,
        });
        return;
      }

      // 成功：只清本账号的桶。IP 桶不清 —— 否则「一个有效账号」就能把配额刷回来
      loginThrottle.recordSuccess(accountKey);

      const now = clock();
      const expiresAt = new Date(now.getTime() + sessionTtlMinutes * 60_000);
      const token = generateSessionToken();
      const tokenHash = hashSessionToken(token);
      const session = await sessionRepo.create({
        hotelId: outcome.identity.hotelId,
        credentialId: outcome.identity.credentialId,
        tokenHash,
        providerId: identity.id,
        issuedAt: now,
        expiresAt,
      });

      const mustChangePassword = outcome.identity.mustChangePassword === true;

      const ctx: SessionContext = {
        sessionId: session,
        hotelId: outcome.identity.hotelId,
        credentialId: outcome.identity.credentialId,
        staffNo: outcome.identity.staffNo,
        staffName: outcome.identity.staffName,
        providerId: identity.id,
        expiresAt,
        mustChangePassword,
      };

      await writeAudit({
        session: ctx,
        action: AUDIT_ACTIONS.loginSucceeded,
        targetType: 'credential',
        targetId: String(ctx.credentialId),
        result: 'success',
        errorReason: null,
        detail: { provider: identity.id, transitional: identity.transitional, mustChangePassword },
      });

      sendJson(res, 200, {
        token,
        tokenType: 'Bearer',
        expiresAt: expiresAt.toISOString(),
        hotelId: ctx.hotelId,
        credentialId: ctx.credentialId,
        staffNo: ctx.staffNo,
        staffName: ctx.staffName,
        providerId: identity.id,
        /** 让前端能显示「当前为过渡登录方式」 */
        transitional: identity.transitional,
        /** true 时必须先调 /api/auth/change-password，其他接口一律 403 */
        mustChangePassword,
      });
      return;
    }

    // 其余全部需要会话
    const resolution = await resolveSession(req);
    const matched = matchRoute(path, method);
    if (matched.kind === 'matched') noteAction(res, matched.route.action);
    /**
     * 审计用的操作者。
     * 会话已被验证时即使请求被拒也要记下「谁在做这件事」——
     * 跨租户尝试如果不落操作者，酒店就没法追查是哪个员工在试探别家数据。
     */
    const auditActor = resolution.kind === 'active' ? resolution.session : null;

    if (matched.kind === 'not_found' || matched.kind === 'method_not_allowed') {
      // 路由不存在也要先过鉴权：否则未登录的人可以扫出接口清单
      const gate = evaluateTenantGate(resolution, null);
      if (gate.kind === 'reject') {
        await writeAudit({
          session: auditActor,
          action: gate.auditAction,
          targetType: null,
          targetId: null,
          result: 'denied',
          errorReason: gate.auditReason,
          detail: {
            method,
            path,
            ...(gate.attemptedHotelId === null ? {} : { attemptedHotelId: gate.attemptedHotelId }),
          },
        });
        sendJson(res, gate.status, gate.body);
        return;
      }
      if (matched.kind === 'method_not_allowed') {
        sendJson(res, 405, { error: 'method_not_allowed' });
        return;
      }
      sendJson(res, 404, { error: 'not_found' });
      return;
    }

    const pathHotelId = matched.route.pathHotelId(matched.match);
    const gate = evaluateTenantGate(resolution, pathHotelId);

    if (gate.kind === 'reject') {
      await writeAudit({
        session: auditActor,
        action: gate.auditAction,
        targetType: matched.route.targetType,
        targetId: pathHotelId === null ? null : String(pathHotelId),
        result: 'denied',
        errorReason: gate.auditReason,
        detail: {
          method,
          path,
          routeAction: matched.route.action,
          ...(gate.attemptedHotelId === null ? {} : { attemptedHotelId: gate.attemptedHotelId }),
        },
      });
      sendJson(res, gate.status, gate.body);
      return;
    }

    const session = gate.session;
    // 最近活动时间只供运维看会话列表，写失败不应让业务请求失败。
    // 这与审计不同：审计是证据，失败必须暴露；last_seen_at 是可丢的遥测。
    await sessionRepo.touch(session.sessionId).catch(() => undefined);

    /**
     * 强制首次改密闸门。
     *
     * 放在租户闸门之后、业务之前：先确认「你是不是这家店的人」，再谈「你能不能干活」。
     * 这里用 403 而不是 404 —— 该用户已经是本店已验证身份，告诉他原因不泄露任何租户信息，
     * 硬塞 404 只会让当事人以为系统坏了。
     */
    if (session.mustChangePassword && !PASSWORD_CHANGE_EXEMPT_ACTIONS.has(matched.route.action)) {
      await writeAudit({
        session,
        action: AUDIT_ACTIONS.passwordChangeRequired,
        targetType: matched.route.targetType,
        targetId: null,
        result: 'denied',
        errorReason: 'password_change_required',
        detail: { method, path, routeAction: matched.route.action },
      });
      sendJson(res, 403, {
        error: 'password_change_required',
        message: '首次登录或密码已被重置，请先修改密码（POST /api/auth/change-password）',
      });
      return;
    }

    if (matched.route.action === 'tongxin.issuer_diagnostic' &&
        (req.headers['transfer-encoding'] !== undefined ||
         (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0'))) {
      await writeAudit({session,action:matched.route.action,targetType:matched.route.targetType,targetId:null,
        result:'denied',errorReason:'unexpected_body',detail:{method,path}});
      sendJson(res,400,{error:'unexpected_body'});
      return;
    }
    // 需要请求体的路由：先解析再进业务，解析失败也要留痕
    let body: Record<string, unknown> | undefined;
    if (matched.route.needsBody === true) {
      if (!contentTypeIsJson(req)) {
        await writeAudit({
          session,
          action: matched.route.action,
          targetType: matched.route.targetType,
          targetId: null,
          result: 'denied',
          errorReason: 'unsupported_media_type',
          detail: { method, path },
        });
        sendJson(res, 415, { error: 'unsupported_media_type', message: '需要 application/json' });
        return;
      }
      try {
        body = await readJsonBody(req);
      } catch (err) {
        const tooLarge = err instanceof BodyTooLargeError;
        await writeAudit({
          session,
          action: matched.route.action,
          targetType: matched.route.targetType,
          targetId: null,
          result: 'denied',
          errorReason: tooLarge ? 'body_too_large' : 'invalid_json',
          detail: { method, path },
        });
        sendJson(res, tooLarge ? 413 : 400, { error: tooLarge ? 'body_too_large' : 'invalid_json' });
        return;
      }
    }

    const runRoute = () => matched.route.run({ match: matched.match, session, url, body });
    const outcome = ['tongxin.current_issuer_read','tongxin.issuer_diagnostic'].includes(matched.route.action)
      ? await withQueryId(requestId,runRoute) : await runRoute();

    /* 业务/服务层失败：先登记根因，等审计结果出来再统一写出，保证一条请求只有一条记录。 */
    if ((outcome.result ?? 'success') === 'failed') {
      noteFailure(res, {
        stage: 'route',
        status: outcome.status,
        reason: outcome.errorReason ?? null,
        error: outcome.failure?.error,
      });
      /* 管理卡读/写失败会带上 nativeReader 生成的 op_id，把它记进请求日志，
         现场就能用 op_id 在请求日志里捞出这一笔的 reason/requestId，再回到 nativeReader 那行
         `{op_id, manage_card_diag}` 脱敏诊断看各阶段厂商返回码。 */
      noteNativeOpId(res, outcome.nativeOpId ?? null);
    }

    try {
      await writeAudit({
        session,
        // 同一路由可能有成功/失败两个动作码（如改密），由结果决定
        action: outcome.auditAction ?? matched.route.action,
        targetType: outcome.targetType === undefined ? matched.route.targetType : outcome.targetType,
        targetId: outcome.targetId === undefined ? null : outcome.targetId,
        result: outcome.result ?? 'success',
        errorReason: outcome.errorReason ?? null,
        detail: outcome.detail ?? null,
      });
      noteAuditWrite(res, 'ok');
    } catch (err) {
      /**
       * 审计写不进去时请求必须失败（既有口径），但诊断不能跟着一起死：
       * 登记「审计也失败了」并就地写出 —— 再往后没有别的机会了。
       */
      noteAuditWrite(res, 'failed');
      noteFailure(res, { stage: 'audit', status: null, reason: 'audit_write_failed', error: err });
      flushFailure(res, failureSink, clock);
      throw err;
    }

    flushFailure(res, failureSink, clock);
    sendJson(res, outcome.status, outcome.body);
  };

  async function resolveSession(req: IncomingMessage): Promise<SessionResolution> {
    const token = readBearerToken(req.headers.authorization);
    if (token === null) return { kind: 'absent' };
    const lookup = await sessionRepo.lookup(hashSessionToken(token));
    if (lookup.kind === 'active') return { kind: 'active', session: lookup.session };
    return { kind: 'rejected', lookup };
  }
}

export type StartedApi = {
  server: Server;
  url: string;
  plan: ListenPlan;
  close(): Promise<void>;
};

/**
 * 启动 API。
 * 必须显式绑定地址（默认 127.0.0.1），日志用 server.address() 的真实结果，
 * 不得写死回环地址 —— 否则会让人误以为服务只对本机开放。
 */
export async function startApi(
  db: QueryExecutor,
  opts: { host?: string; port?: number; env?: NodeJS.ProcessEnv; app?: AppOptions } = {},
): Promise<StartedApi> {
  const plan = resolveListenHost(opts.env ?? process.env, opts.host);
  const host = plan.host;
  const port = opts.port ?? Number((opts.env ?? process.env).PORT ?? 8080);
  const failureSink = opts.app?.failureLog ?? defaultFailureSink;
  const clock = opts.app?.clock ?? (() => new Date());
  const handle = createApp(db, opts.app ?? {});

  const server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      /**
       * 传输层兜底：走到这里说明失败还没被登记过（正常路径都由 handle 登记并写过日志）。
       * reportEntryFailure 自带「一请求一条」去重，不会和路由层重复记录。
       */
      const requestId = ensureRequestId(res);
      reportEntryFailure(
        res,
        failureSink,
        {
          entry: 'api',
          method: req.method ?? 'GET',
          path: pathOf(req),
          reason: 'unhandled_error',
          status: 500,
          error: err,
        },
        clock,
      );
      // 出错不得伪装成功（基线 §8.3 第 4 条）；但错误细节只进服务端日志，不喂给客户端
      safeRespondFailure(res, 500, { error: 'internal_error', requestId });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const url = formatListenUrl(server.address(), host, port);
  return {
    server,
    url,
    plan,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

/* c8 ignore start -- 进程入口，测试走 startApi */
const isMain = process.argv[1] !== undefined && process.argv[1].endsWith('server.ts');
if (isMain) {
  const cfg = loadConfig();
  assertAuthModeAllowed(cfg.auth);
  assertAuthConfigSane(cfg.auth);
  const db = new SqlServerExecutor(cfg.db);
  const started = await startApi(db, {
    app: {
      sessionTtlMinutes: cfg.auth.sessionTtlMinutes,
      loginThrottle: cfg.auth.loginThrottle,
      passwordPolicy: cfg.auth.passwordPolicy,
      utcOffsetMinutes: cfg.permission.utcOffsetMinutes,
    },
  });
  for (const line of describeListen(started.plan, started.url)) console.log(line);
  for (const line of describeAuth(cfg.auth)) console.log(line);
  for (const line of describeRetention(cfg.retention)) console.log(line);
}
/* c8 ignore stop */






