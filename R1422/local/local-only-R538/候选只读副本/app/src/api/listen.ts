/**
 * 监听地址解析与日志格式化。
 *
 * 背景（2026-10-28 修复）：原实现 `server.listen(port)` 未指定地址，
 * 实际可能绑定所有网卡，但日志硬编码打印 127.0.0.1，会让人误以为只对本机开放。
 * 当前 API 尚无鉴权，因此：
 *   1) 默认必须显式绑定回环地址 127.0.0.1；
 *   2) 日志必须打印 server.address() 的真实结果，不得写死；
 *   3) 绑定非回环地址时必须有明确告警（因为还没有鉴权）。
 */

import type { AddressInfo } from 'node:net';

export type ListenPlan = {
  host: string;
  /** 是否为回环地址（只对本机开放） */
  isLoopback: boolean;
  /** 非回环且当前无鉴权 → 启动时必须告警 */
  warnUnauthenticatedExposure: boolean;
};

const LOOPBACK_HOSTS: readonly string[] = ['127.0.0.1', '::1', 'localhost'];

export function resolveListenHost(
  env: NodeJS.ProcessEnv = process.env,
  hostOverride?: string,
): ListenPlan {
  const raw = (hostOverride ?? env.HOST)?.trim();
  const host = raw === undefined || raw === '' ? '127.0.0.1' : raw;
  const isLoopback = LOOPBACK_HOSTS.includes(host);
  return {
    host,
    isLoopback,
    warnUnauthenticatedExposure: !isLoopback,
  };
}

/** 把 server.address() 的真实结果格式化成可点击的 URL */
export function formatListenUrl(address: AddressInfo | string | null, fallbackHost: string, fallbackPort: number): string {
  if (address === null) return `http://${fallbackHost}:${fallbackPort}`;
  if (typeof address === 'string') return `http://${fallbackHost}:${fallbackPort}`;
  const family = String(address.family);
  const host = family === 'IPv6' ? `[${address.address}]` : address.address;
  return `http://${host}:${address.port}`;
}

export function describeListen(plan: ListenPlan, url: string): string[] {
  const lines = [`API listening on ${url}${plan.isLoopback ? ' (仅本机回环，外部不可访问)' : ''}`];
  if (plan.warnUnauthenticatedExposure) {
    lines.push(`[警告] 已绑定非回环地址 ${plan.host}，当前 API 尚无鉴权，请勿在未受控网络暴露`);
  }
  return lines;
}
