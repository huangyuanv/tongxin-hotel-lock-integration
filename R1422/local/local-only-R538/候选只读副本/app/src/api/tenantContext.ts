/**
 * 租户上下文闸门（C3）。
 *
 * 三条要求，逐条对应基线：
 *
 * 1) **租户只能来自已验证身份**（§263「云端应用负责登录、租户隔离」）
 *    请求路径里的 :hotelId 只是「我想访问哪个租户」，**不是**「我属于哪个租户」。
 *    身份里的 hotelId 与路径不一致时直接拒绝，绝不能用路径值去查库。
 *
 * 2) **跨租户返回 404，不是 403**（用户明确要求 + 防枚举）
 *    403 等于告诉对方「这家酒店存在，但你无权」，可用来探测租户清单。
 *    404 且响应体与普通「资源不存在」完全一致，才不泄露租户存在性。
 *
 * 3) **撤权即时生效**（§359）
 *    鉴权在看守处，每次请求都回查（见 SessionRepository.lookup 的注释）。
 */

import type { SessionContext, SessionLookup } from '../repositories/sessionRepository.ts';

export type TenantGate =
  | { kind: 'pass'; session: SessionContext }
  | {
      kind: 'reject';
      /** 401 = 身份问题；404 = 租户边界问题（含跨租户） */
      status: 401 | 404;
      code: string;
      /** 与「资源不存在」保持一致的响应体，见本文件第 2 条 */
      body: Record<string, unknown>;
      auditAction: string;
      auditReason: string | null;
      /** 跨租户时用于审计的被访问租户（不存在的租户这里仍是路径值） */
      attemptedHotelId: number | null;
    };

export type SessionResolution =
  | { kind: 'active'; session: SessionContext }
  | { kind: 'absent' }
  | { kind: 'rejected'; lookup: Exclude<SessionLookup, { kind: 'active' }> };

type TenantRejection = Extract<TenantGate, { kind: 'reject' }>;

/** lookup 失败 → 审计动作与 HTTP 状态 */
function rejectionFor(lookup: Exclude<SessionLookup, { kind: 'active' }>): TenantRejection {
  switch (lookup.kind) {
    case 'not_found':
    case 'revoked':
      return {
        kind: 'reject',
        status: 401,
        code: 'unauthenticated',
        body: { error: 'unauthenticated', message: '登录已失效，请重新登录' },
        auditAction: 'auth.session_invalid',
        auditReason: lookup.kind,
        attemptedHotelId: null,
      };
    case 'expired':
      return {
        kind: 'reject',
        status: 401,
        code: 'session_expired',
        body: { error: 'session_expired', message: '登录已过期，请重新登录' },
        auditAction: 'auth.session_expired',
        auditReason: 'expired',
        attemptedHotelId: null,
      };
    case 'credential_disabled':
      return {
        kind: 'reject',
        status: 401,
        code: 'credential_disabled',
        body: { error: 'unauthenticated', message: '登录已失效，请重新登录' },
        auditAction: 'auth.credential_disabled',
        auditReason: 'credential_disabled',
        attemptedHotelId: null,
      };
    case 'credential_out_of_validity':
      return {
        kind: 'reject',
        status: 401,
        code: 'credential_out_of_validity',
        body: { error: 'unauthenticated', message: '登录已失效，请重新登录' },
        auditAction: 'auth.session_invalid',
        auditReason: 'credential_out_of_validity',
        attemptedHotelId: null,
      };
  }
}

/**
 * 判定本次请求能否进入业务逻辑。
 *
 * @param resolution  会话解析结果（见 resolveSession）
 * @param pathHotelId 路径中的 :hotelId，没有则为 null
 */
export function evaluateTenantGate(
  resolution: SessionResolution,
  pathHotelId: number | null,
): TenantGate {
  if (resolution.kind === 'absent') {
    return {
      kind: 'reject',
      status: 401,
      code: 'unauthenticated',
      body: { error: 'unauthenticated', message: '请先登录' },
      auditAction: 'auth.session_missing',
      auditReason: null,
      attemptedHotelId: pathHotelId,
    };
  }

  if (resolution.kind === 'rejected') {
    return rejectionFor(resolution.lookup);
  }

  const session = resolution.session;

  if (pathHotelId !== null && pathHotelId !== session.hotelId) {
    return {
      kind: 'reject',
      status: 404,
      // 关键：body 必须与普通 404 一模一样，否则响应体本身泄露了「这个租户存在」
      code: 'not_found',
      body: { error: 'not_found' },
      auditAction: 'tenant.cross_access_denied',
      auditReason: `identity_hotel=${session.hotelId};requested_hotel=${pathHotelId}`,
      attemptedHotelId: pathHotelId,
    };
  }

  return { kind: 'pass', session };
}
