/**
 * 全局配置。
 *
 * 保留期限（Q2）说明 —— 重要：
 * 基线（2026-10-25）§14.7 只要求「按岗位授权、最小化展示和留存期限管理」，未给天数。
 * 任务卡里的「审计 180 天」只是临时默认，**不得写成正式策略**。
 * 因此本文件 **不给任何默认天数**：未配置即 null，且清理任务不启用。
 * 到期策略须由用户/业务确认后通过环境变量注入。
 */

import { DEFAULT_LOGIN_THROTTLE } from './auth/loginThrottle.ts';
import type { LoginThrottleConfig } from './auth/loginThrottle.ts';
import { DEFAULT_PASSWORD_POLICY } from './domain/passwordPolicy.ts';
import type { PasswordPolicyConfig } from './domain/passwordPolicy.ts';

export type RetentionConfig = {
  /** 审计日志留存天数；null = 未配置（不启用清理，不得假定 180 天） */
  auditLogDays: number | null;
  /** 业务记录留存天数；null = 未配置 */
  businessRecordDays: number | null;
  /** 现场上传片段留存天数；null = 未配置（基线 §2.5 要求按工单周期，具体天数待法务/商务定） */
  uploadClipDays: number | null;
};

export type DbConfig = {
  server: string;
  database: string;
  user: string;
  password: string;
  encrypt: boolean;
  trustServerCertificate: boolean;
};

export type AppConfig = {
  db: DbConfig;
  retention: RetentionConfig;
  permission: PermissionConfig;
  auth: AuthConfig;
};

/**
 * 认证配置。
 *
 * **当前实现是过渡方案，不是最终上线策略。**
 * 基线 §8.1 把「员工登录、岗位、审批、操作日志和单点登录」列为「建议首版接入」，
 * §8.4 把「员工身份接口」放在第一阶段；接口（W-12）未到位前用本地工号+密码过渡。
 *
 * 因此这里做了一道硬闸：生产环境（NODE_ENV=production）下必须显式设置
 * ALLOW_TRANSITIONAL_AUTH=1 才能启动，否则直接抛错。
 * 目的是让「过渡方案被当成正式方案上线」这件事无法悄悄发生 —— 必须有人主动确认。
 */
export type AuthConfig = {
  /** 身份提供方标识。接入酒店身份接口后改为 'hotel_sso' 并替换 IdentityProvider 实现 */
  provider: 'local_transitional';
  /** 会话有效期（分钟）。临时值，可由 SESSION_TTL_MINUTES 覆盖 */
  sessionTtlMinutes: number;
  /** 是否为过渡方案（恒 true，除非换成正式实现） */
  transitional: boolean;
  /** 登录失败限速（防止暴力尝试）。阈值全为临时值 */
  loginThrottle: LoginThrottleConfig;
  /** 新密码策略（临时下限，基线未规定） */
  passwordPolicy: PasswordPolicyConfig;
};

export type PermissionConfig = {
  /**
   * 酒店本地时区偏移（分钟，东八区 = 480）。
   * 时间窗判定（岗位模板的每日时段、星期掩码）依赖本地时间，不能用服务器时区。
   *
   * 现状：固定单一偏移，够用是因为目标客户都在东八区。
   * 待确认：若同一部署要服务跨时区酒店，须改为「按酒店配置」而不是全局一项。
   */
  utcOffsetMinutes: number;
};

const DEFAULT_UTC_OFFSET_MINUTES = 480;

/**
 * 会话有效期默认 8 小时。
 * 这是**临时值**，基线没有规定；酒店实际排班可能跨越更长时间，需现场确认。
 * 与 Q2 留存期限的区别：留存期限未配置时是 null（不启用清理），
 * 会话必须有值才能工作，所以这里给默认值，但标为待确认并允许覆盖。
 */
const DEFAULT_SESSION_TTL_MINUTES = 480;

function parseOffsetMinutes(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_UTC_OFFSET_MINUTES;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < -720 || n > 840) {
    throw new Error(`时区偏移必须是 -720…840 的整数分钟，当前值非法: ${raw}`);
  }
  return n;
}


function parseDays(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`留存天数必须为正整数，当前值非法: ${raw}`);
  }
  return n;
}

function parsePositiveInt(raw: string | undefined, fallback: number, label: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${label}必须为正整数，当前值非法: ${raw}`);
  }
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    db: {
      server: env.DB_SERVER ?? 'localhost',
      database: env.DB_NAME ?? 'AiHotelLock',
      user: env.DB_USER ?? '',
      password: env.DB_PASSWORD ?? '',
      encrypt: (env.DB_ENCRYPT ?? 'true').toLowerCase() !== 'false',
      trustServerCertificate: (env.DB_TRUST_CERT ?? 'true').toLowerCase() !== 'false',
    },
    retention: {
      auditLogDays: parseDays(env.RETENTION_AUDIT_LOG_DAYS),
      businessRecordDays: parseDays(env.RETENTION_BUSINESS_RECORD_DAYS),
      uploadClipDays: parseDays(env.RETENTION_UPLOAD_CLIP_DAYS),
    },
    permission: {
      utcOffsetMinutes: parseOffsetMinutes(env.HOTEL_UTC_OFFSET_MINUTES),
    },
    auth: {
      provider: 'local_transitional',
      sessionTtlMinutes: parsePositiveInt(
        env.SESSION_TTL_MINUTES,
        DEFAULT_SESSION_TTL_MINUTES,
        '会话有效期（分钟）',
      ),
      transitional: true,
      loginThrottle: {
        windowMinutes: parsePositiveInt(
          env.LOGIN_THROTTLE_WINDOW_MINUTES,
          DEFAULT_LOGIN_THROTTLE.windowMinutes,
          '登录限速窗口（分钟）',
        ),
        maxFailuresPerIp: parsePositiveInt(
          env.LOGIN_MAX_FAILURES_PER_IP,
          DEFAULT_LOGIN_THROTTLE.maxFailuresPerIp,
          '单 IP 登录失败上限',
        ),
        maxFailuresPerAccount: parsePositiveInt(
          env.LOGIN_MAX_FAILURES_PER_ACCOUNT,
          DEFAULT_LOGIN_THROTTLE.maxFailuresPerAccount,
          '单账号登录失败上限',
        ),
        maxTrackedKeys: DEFAULT_LOGIN_THROTTLE.maxTrackedKeys,
        // 只有显式设为 1 才关闭。默认开启 —— 安全措施不能靠「想起了才开」
        disabled: (env.LOGIN_THROTTLE_DISABLED ?? '') === '1',
      },
      passwordPolicy: {
        minLength: parsePositiveInt(
          env.PASSWORD_MIN_LENGTH,
          DEFAULT_PASSWORD_POLICY.minLength,
          '密码最小长度',
        ),
        maxLength: parsePositiveInt(
          env.PASSWORD_MAX_LENGTH,
          DEFAULT_PASSWORD_POLICY.maxLength,
          '密码最大长度',
        ),
      },
    },
  };
}

/**
 * 留存策略状态：未配置时必须显式告警，避免临时默认被当成正式策略。
 */
export function describeRetention(retention: RetentionConfig): string[] {
  const lines: string[] = [];
  const fields: Array<[keyof RetentionConfig, string]> = [
    ['auditLogDays', '审计日志'],
    ['businessRecordDays', '业务记录'],
    ['uploadClipDays', '上传片段'],
  ];
  for (const [key, label] of fields) {
    const v = retention[key];
    if (v === null) {
      lines.push(`[未配置] ${label}留存期限未设定，清理任务不启用（不得沿用任何临时默认值）`);
    } else {
      lines.push(`[已配置] ${label}留存 ${v} 天`);
    }
  }
  return lines;
}

/**
 * 认证状态说明。过渡方案必须在启动日志里显眼，避免被当成正式方案。
 */
export function describeAuth(auth: AuthConfig): string[] {
  const lines: string[] = [];
  if (auth.transitional) {
    lines.push('[过渡方案] 本地工号+密码认证已启用 —— 不是最终上线策略，酒店身份接口到位后须替换');
    lines.push(`[过渡方案] 会话有效期 ${auth.sessionTtlMinutes} 分钟（临时值，基线未规定）`);
    lines.push('[过渡方案] 生产环境启动需显式设置 ALLOW_TRANSITIONAL_AUTH=1');
  } else {
    lines.push(`[正式方案] 身份提供方：${auth.provider}`);
  }

  // 限速状态必须显式可见：关掉限速等于把过渡版登录口敞开，不能被静默带走
  const t = auth.loginThrottle;
  if (t.disabled) {
    lines.push('[警告] 登录失败限速已关闭（LOGIN_THROTTLE_DISABLED=1）—— 仅限排障，生产环境必须开启');
  } else {
    lines.push(
      `[安全] 登录失败限速：窗口 ${t.windowMinutes} 分钟，单 IP ${t.maxFailuresPerIp} 次、` +
        `单账号 ${t.maxFailuresPerAccount} 次（临时阈值，待酒店确认）`,
    );
  }
  lines.push(
    `[安全] 密码策略：长度 ${auth.passwordPolicy.minLength}–${auth.passwordPolicy.maxLength} 位` +
      '（临时下限，基线未规定）',
  );
  return lines;
}

/** 配置自检：明显互相矛盾的组合直接拒绝启动，不留到运行期才发现 */
export function assertAuthConfigSane(auth: AuthConfig): void {
  const p = auth.passwordPolicy;
  if (p.minLength < 6) {
    throw new Error(`密码最小长度 ${p.minLength} 位过低，至少 6 位`);
  }
  if (p.maxLength <= p.minLength) {
    throw new Error(`密码最大长度 ${p.maxLength} 必须大于最小长度 ${p.minLength}`);
  }
}

/**
 * 生产环境禁止「悄悄用过渡方案上线」。
 *
 * 不加这道闸的话，过渡代码会随着时间变成事实上的正式方案，
 * 而它缺少 SSO、密码策略、离职联动等正式身份源该有的能力。
 */
export function assertAuthModeAllowed(
  auth: AuthConfig,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!auth.transitional) return;
  const isProduction = (env.NODE_ENV ?? '').toLowerCase() === 'production';
  const acknowledged = (env.ALLOW_TRANSITIONAL_AUTH ?? '') === '1';
  if (isProduction && !acknowledged) {
    throw new Error(
      '生产环境下拒绝以「本地工号+密码」过渡方案启动。' +
        '请接入酒店身份接口后替换 IdentityProvider，' +
        '或显式设置 ALLOW_TRANSITIONAL_AUTH=1 表示已知晓这是过渡方案。',
    );
  }
}
