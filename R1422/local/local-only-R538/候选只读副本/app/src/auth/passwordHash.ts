/**
 * 密码强哈希（scrypt）。
 *
 * 为什么用 Node 内置 scrypt 而不是 bcrypt/argon2：
 *   - 不引入原生编译依赖（本机装 mssql 都还没装，再多一个原生模块会拖慢落地）；
 *   - Node 16+ 内置，生产部署少一个攻击面；
 *   - 内存硬（memory-hard），抗 GPU 暴力破解能力优于 PBKDF2。
 * 若后续安全评审要求 Argon2id，只需换本文件的两个函数，调用方不变。
 *
 * 存储格式：`scrypt$N=32768,r=8,p=1$<saltB64>$<hashB64>`
 *   - 参数随哈希一起存，将来调参不会让旧密码失效（旧哈希用旧参数验，验过则可顺手重算）；
 *   - salt 每个密码独立随机 16 字节；
 *   - **绝不存明文，也绝不存可逆加密**。
 */

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const N = 32768; // 2^15
const R = 8;
const P = 1;
const KEY_LEN = 64;
const SALT_BYTES = 16;
/** 128 * N * r = 33.5 MB，超过 Node 默认 32 MB，必须显式放宽 */
const MAX_MEM = 96 * 1024 * 1024;

/** 解析时允许的上限：防止被改坏的哈希串把进程拖进超长计算（DoS） */
const MAX_ALLOWED_N = 1 << 20;

export class PasswordHashError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PasswordHashError';
  }
}

function derive(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LEN, { N: n, r, p, maxmem: MAX_MEM }, (err, key) => {
      if (err !== null) reject(err);
      else resolve(key);
    });
  });
}

export async function hashPassword(plain: string): Promise<string> {
  if (plain.length === 0) throw new PasswordHashError('密码不得为空');
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(plain, salt, N, R, P);
  return `scrypt$N=${N},r=${R},p=${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

type ParsedHash = { n: number; r: number; p: number; salt: Buffer; hash: Buffer };

function parse(stored: string): ParsedHash {
  const parts = stored.split('$');
  if (parts.length !== 4) throw new PasswordHashError('哈希格式不可识别');
  const [algo, paramPart, saltB64, hashB64] = parts as [string, string, string, string];
  if (algo !== 'scrypt') throw new PasswordHashError(`不支持的哈希算法: ${algo}`);

  const params: Record<string, number> = {};
  for (const kv of paramPart.split(',')) {
    const [k, v] = kv.split('=');
    if (k === undefined || v === undefined) throw new PasswordHashError('哈希参数不可识别');
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new PasswordHashError(`哈希参数非法: ${kv}`);
    params[k] = n;
  }

  const n = params['N'];
  const r = params['r'];
  const p = params['p'];
  if (n === undefined || r === undefined || p === undefined) {
    throw new PasswordHashError('哈希参数缺失');
  }
  if (n > MAX_ALLOWED_N) throw new PasswordHashError(`哈希参数 N 过大，拒绝计算: ${n}`);

  const salt = Buffer.from(saltB64, 'base64');
  const hash = Buffer.from(hashB64, 'base64');
  if (salt.length === 0 || hash.length === 0) throw new PasswordHashError('哈希内容为空');

  return { n, r, p, salt, hash };
}

/**
 * 校验密码。
 *
 * 任何异常都返回 false，**不区分「哈希串坏了」与「密码不对」**：
 * 对外表现必须一致，否则可被用来探测哪条记录损坏。
 */
export async function verifyPassword(plain: string, stored: string): Promise<boolean> {
  let parsed: ParsedHash;
  try {
    parsed = parse(stored);
  } catch {
    return false;
  }
  let key: Buffer;
  try {
    key = await derive(plain, parsed.salt, parsed.n, parsed.r, parsed.p);
  } catch {
    return false;
  }
  if (key.length !== parsed.hash.length) return false;
  return timingSafeEqual(key, parsed.hash);
}

/** 现有哈希是否用了过时参数（需要重算），用于登录成功后顺手升级 */
export function needsRehash(stored: string): boolean {
  try {
    const parsed = parse(stored);
    return parsed.n !== N || parsed.r !== R || parsed.p !== P;
  } catch {
    return true;
  }
}

/**
 * 时序补偿用的固定哈希。
 *
 * 工号不存在时也必须跑一次等价的 scrypt 计算，
 * 否则「立刻返回失败」与「算完才失败」的耗时差会暴露工号是否存在。
 */
let dummyHashPromise: Promise<string> | null = null;
export function getDummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword('dummy-password-for-timing-equalisation');
  return dummyHashPromise;
}
