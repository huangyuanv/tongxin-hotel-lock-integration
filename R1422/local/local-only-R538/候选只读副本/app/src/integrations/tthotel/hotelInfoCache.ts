import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, rename, unlink, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 房间卡离线缓存的用途标记（`prepare-tthotel-offline.ts` 落盘时自报）。
 *  管理卡参数模块只引用这个字符串来**识别并拒绝**缓存形状，不引入缓存读取能力。 */
export const ROOM_CARD_CACHE_USAGE = 'room_card_only';

export type HotelInfo = { value: string; obtainedAtMs: number; initializationDeadlineMs: number };
export interface SecretProtector {
  protect(data: Buffer, scope: string): Promise<Buffer>;
  unprotect(data: Buffer, scope: string): Promise<Buffer>;
}
export class TTHotelCacheError extends Error {
  constructor(kind: string) { super(`TTHotel local cache ${kind}`); this.name = 'TTHotelCacheError'; }
}
export function hotelCacheScope(clientId: string, username: string): string {
  if (!clientId.trim() || !username.trim()) throw new TTHotelCacheError('configuration');
  return createHash('sha256').update(JSON.stringify([clientId, username])).digest('hex');
}

/** 当前Windows用户保护，不使用机器范围密钥、不存明文hotelInfo。 */
export class WindowsUserProtector implements SecretProtector {
  #python: string;
  constructor(python: string) {
    if (!isAbsolute(python)) throw new TTHotelCacheError('configuration');
    this.#python = python;
  }
  async protect(data: Buffer, scope: string): Promise<Buffer> { return this.#run('protect', data, scope); }
  async unprotect(data: Buffer, scope: string): Promise<Buffer> { return this.#run('unprotect', data, scope); }
  async #run(operation: string, data: Buffer, scope: string): Promise<Buffer> {
    if (process.platform !== 'win32' || !/^[a-f0-9]{64}$/.test(scope)) throw new TTHotelCacheError('configuration');
    const worker = fileURLToPath(new URL('../../../scripts/tthotel-protect-cache.py', import.meta.url));
    return new Promise((accept, reject) => {
      const child = execFile(this.#python, ['-I', worker], { windowsHide: true, timeout: 15_000, maxBuffer: 2_097_152, encoding: 'utf8' }, (error, stdout) => {
        if (error) { reject(new TTHotelCacheError('protection')); return; }
        try {
          const result = JSON.parse(stdout) as { ok?: unknown; data?: unknown };
          if (result.ok !== true || typeof result.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(result.data)) throw new Error();
          accept(Buffer.from(result.data, 'base64'));
        } catch { reject(new TTHotelCacheError('protection')); }
      });
      child.stdin?.on('error', () => reject(new TTHotelCacheError('protection')));
      child.stdin?.end(JSON.stringify({ operation, data: data.toString('base64'), entropy: scope }));
    });
  }
}

export class HotelInfoCache {
  #path: string;
  #protector: SecretProtector;
  constructor(path: string, protector: SecretProtector) {
    if (!isAbsolute(path)) throw new TTHotelCacheError('configuration');
    this.#path = path; this.#protector = protector;
  }
  async save(scope: string, info: HotelInfo): Promise<void> {
    validateInfo(info);
    const raw = Buffer.from(JSON.stringify({ version: 1, scope, ...info }), 'utf8');
    let protectedBytes: Buffer;
    try { protectedBytes = await this.#protector.protect(raw, scope); }
    catch { throw new TTHotelCacheError('protection'); }
    finally { raw.fill(0); }
    // 新缓存完整落盘后才替换原缓存；保护失败不破坏已有离线参数。
    const temporary = `${this.#path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, protectedBytes, { flag: 'wx', mode: 0o600 });
      await rename(temporary, this.#path);
    } catch { throw new TTHotelCacheError('write'); }
    finally { await unlink(temporary).catch(() => {}); }
  }
  /** 只给**房间卡离线操作**用。返回值不带管理卡来源标记，`manageCardParams.ts` 会把它判成
   *  `source_mismatch`；启动脚本不得把这份值注入管理卡 writer（返回 13 的根因）。 */
  async loadForRoomCard(scope: string): Promise<HotelInfo> {
    let bytes: Buffer;
    try {
      if ((await stat(this.#path)).size > 1_048_576) throw new Error();
      bytes = await readFile(this.#path);
    } catch { throw new TTHotelCacheError('unavailable'); }
    let plaintext: Buffer;
    try { plaintext = await this.#protector.unprotect(bytes, scope); }
    catch { throw new TTHotelCacheError('protection'); }
    try {
      const raw = JSON.parse(plaintext.toString('utf8')) as Record<string, unknown>;
      if (raw['version'] !== 1 || raw['scope'] !== scope) throw new TTHotelCacheError('scope');
      const info = { value: raw['value'], obtainedAtMs: raw['obtainedAtMs'], initializationDeadlineMs: raw['initializationDeadlineMs'] } as HotelInfo;
      validateInfo(info);
      return info;
    } catch (error) {
      if (error instanceof TTHotelCacheError) throw error;
      throw new TTHotelCacheError('invalid');
    } finally { plaintext.fill(0); }
  }
}

/** 离线分支不调用fetchLive。房间卡允许使用缓存，但不能用于十分钟要求的初始化/管理卡。 */
export async function roomCardHotelInfo(options: {
  mode: 'online' | 'offline'; scope: string; cache?: HotelInfoCache;
  fetchLive: () => Promise<HotelInfo>;
}): Promise<HotelInfo> {
  if (options.mode === 'offline') {
    if (!options.cache) throw new TTHotelCacheError('unavailable');
    return options.cache.loadForRoomCard(options.scope);
  }
  if (options.mode !== 'online') throw new TTHotelCacheError('configuration');
  const info = await options.fetchLive();
  if (options.cache) await options.cache.save(options.scope, info);
  return info;
}
function validateInfo(info: HotelInfo): void {
  if (typeof info.value !== 'string' || !info.value.trim() || info.value.length > 500_000
    || !Number.isSafeInteger(info.obtainedAtMs) || info.obtainedAtMs <= 0
    || info.initializationDeadlineMs !== info.obtainedAtMs + 600_000)
    throw new TTHotelCacheError('invalid');
}
