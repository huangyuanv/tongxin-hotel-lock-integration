/**
 * 会话令牌生成与摘要。
 *
 * 令牌本身是 32 字节随机数（base64url，256 bit），数据库只存 SHA-256 摘要。
 * 为什么不存明文：库被读走（备份泄露、SQL 注入、运维误导出）时，
 * 明文令牌可直接用来冒用身份；摘要则不能反推。
 *
 * 为什么用 SHA-256 而不是 scrypt 摘要令牌：
 *   令牌本身就是 256 bit 高熵随机串，不存在字典攻击空间，
 *   用慢哈希只会让每个请求都多花 100ms，没有安全收益。密码不同（低熵、可比对），必须用 scrypt。
 */

import { createHash, randomBytes } from 'node:crypto';

const TOKEN_BYTES = 32;

export function generateSessionToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * 从 Authorization 头取 Bearer 令牌。
 * 严格只认 `Bearer <token>`；多个空格、其他方案一律视为未提供。
 */
export function readBearerToken(header: string | undefined): string | null {
  if (header === undefined) return null;
  const m = /^Bearer ([A-Za-z0-9_-]{16,512})$/.exec(header.trim());
  return m === null ? null : (m[1] as string);
}
