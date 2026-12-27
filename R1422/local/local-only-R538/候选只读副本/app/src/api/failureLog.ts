/**
 * 请求失败的服务端诊断记录。
 *
 * 为什么单独一个模块、单独一条输出通道：
 * 1. **不能依赖 audit_log**。审计写入失败本身就是本次要诊断的故障之一，
 *    拿被诊断的系统去记录诊断结果，等于故障时什么也没留下。
 * 2. **不能把细节回传给客户端**。对外只给固定文案 + requestId，
 *    细节留在服务端，靠 requestId 关联。
 *
 * 一条请求最多一条记录：状态挂在 res 上（WeakMap），
 * 多层 catch（路由 → 审计 → 传输层兜底 → 入口外层）都只是「登记」，
 * 真正写出由最后一处 flush 完成，避免同一故障被记成三四条。
 */
import type {ServerResponse} from 'node:http';
import {createHash, randomUUID} from 'node:crypto';
/* 仅类型：不让日志模块在运行期依赖 repository（避免将来反向 import 形成环）。 */
import type {CardReviewStoreErrorSink} from '../repositories/cardReviewRepository.ts';

export type FailureStage = 'route' | 'audit' | 'transport';

export type FailureErrorInfo = {
  name: string;
  /** 驱动/运行时给的错误码或错误号；没有就是 null */
  code: string | null;
  /** 已脱敏、已压成单行、已截断 */
  message: string;
};

export type FailureRecord = {
  event: 'http_request_failed';
  at: string;
  /** 哪个入口：api = 正式 API；software_test = 19768 联调入口 */
  entry: string;
  requestId: string;
  method: string;
  path: string;
  action: string | null;
  stage: FailureStage;
  status: number | null;
  reason: string | null;
  /** 本机写卡调用关联标识（卡数据无关的 UUID）；由 nativeReader 生成、经服务层/路由透传上来。
   *  凭它把这条失败记录与 nativeReader 写的那行 `{op_id, manage_card_diag}` 脱敏诊断对上。
   *  只有管理卡读/写失败会带这个值；其它请求恒为 null。绝不承载 UID/MAC/hotelInfo。 */
  nativeOpId: string | null;
  /** 本次请求的审计写入有没有跟着失败 —— 决定要不要人工补审计 */
  auditWrite: 'ok' | 'failed' | 'unknown';
  error: FailureErrorInfo | null;
};

export type FailureSink = (record: FailureRecord) => void;

/**
 * 日志里绝不能出现的字段名。
 * 这里只做「正向过滤 + 文本脱敏」两层：记录本身不带请求体/请求头，
 * 错误文本再过一遍 redactSensitiveText。
 */
const SENSITIVE_NAME = /^(authorization|cookie|set-cookie|x-api-key|password|newpassword|oldpassword|token|accesstoken|refreshtoken|secret|clientsecret|connectionstring)$/i;

/**
 * 连接串 / 凭据片段脱敏。
 *
 * 三个必须覆盖的形态（Codex 第 005 轮指出原正则不够）：
 * 1. `Password="secret with spaces"` —— 引号包住的值里有空格，只按 `[^;\s]*` 会断在第一个空格，
 *    后半段就漏了。所以值要按「双引号串 / 单引号串 / 到分号或行尾」三种形态整体吃掉。
 * 2. 完整连接串 `Server=..;Database=..;User Id=..;Password=..` —— 逐个键屏蔽，屏蔽后不留值。
 * 3. `Bearer xxx` / JWT 形态 —— 直接抹掉。
 */
const KEY_ALTERNATION =
  'password|pwd|passwd|user\\s*id|uid|user|username|secret|client\\s*secret|api[\\s_-]*key|access[\\s_-]*token|account[\\s_-]*key|server|data\\s*source|initial\\s*catalog|database|integrated\\s*security';

const KV_REDACTION = new RegExp(
  // 值：双引号串 / 单引号串 / 不含分号的串
  `\\b(${KEY_ALTERNATION})\\s*=\\s*(?:"[^"]*"|'[^']*'|[^;\\r\\n]*)`,
  'gi',
);

const SENSITIVE_PATTERNS: ReadonlyArray<{re: RegExp; to: string}> = [
  { re: KV_REDACTION, to: '$1=[redacted]' },
  { re: /\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, to: '$1 [redacted]' },
  { re: /\beyJ[A-Za-z0-9._-]{8,}/g, to: '[redacted-jwt]' },
];

/** 屏蔽后仍然可疑 → 整段省略，只留类型/错误码/摘要，不赌「看起来没问题」。 */
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const RESIDUAL_PATTERNS: ReadonlyArray<RegExp> = [
  // 键名在但值不是 [redacted]：说明有没被吃干净的秘密
  new RegExp(`\\b(${KEY_ALTERNATION})\\s*[=:]\\s*(?!\\[redacted\\])`, 'i'),
  /authorization\s*[:=]\s*(?!\[redacted\])/i,
  // 高熵长串（去掉 UUID 再判，否则正常 requestId 也会被误伤）
  // 注意字符类**不含 `/`**：路径本身就能满足「长且全在字符类里」，含斜杠会误判成可疑
  /[A-Za-z0-9+_=-]{32,}/,
];

const MAX_MESSAGE = 400;

function digest(text: string): string {
  const hash = createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
  return `[omitted:message-not-safe-to-log sha256:${hash}]`;
}

function looksUnsafe(text: string): boolean {
  const stripped = text.replace(UUID_RE, ' ');
  return RESIDUAL_PATTERNS.some((re) => re.test(stripped));
}

/**
 * 错误文本脱敏并压成单行；日志是单行 JSON，多行会把记录切碎。
 * 顺序：先屏蔽已知形态 → 压行 → 残余可疑则整段替换成摘要。
 */
export function redactSensitiveText(raw: string): string {
  let text = raw;
  for (const { re, to } of SENSITIVE_PATTERNS) text = text.replace(re, to);
  text = text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (looksUnsafe(text)) return digest(raw);
  return text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}…` : text;
}

/**
 * 路径脱敏：记录里的 path 同样可能夹带秘密（有人把凭据拼进 URL 段、或带 % 编码）。
 * 只保留「像路由结构」的段，其余整段替换；查询串一律不记。
 */
export function safePath(rawPath: string): string {
  const withoutQuery = (rawPath.split('?')[0] ?? '/').split('#')[0] ?? '/';
  const segments = withoutQuery.split('/').map((seg) => {
    if (seg === '') return '';
    if (seg.length >= 24) return '[redacted]';          // 长段：令牌 / 哈希 / 编码后的内容
    if (!/^[A-Za-z0-9._~-]+$/.test(seg)) return '[redacted]'; // 含 % 编码、引号、冒号等
    return seg;
  });
  const safe = segments.join('/') || '/';
  const capped = safe.length > 200 ? `${safe.slice(0, 200)}…` : safe;
  // 兜底：万一屏蔽后仍有敏感键名形态，再走一遍文本脱敏
  return looksUnsafe(capped) ? '[redacted-path]' : capped;
}

function pickCode(err: object): string | null {
  const bag = err as { code?: unknown; number?: unknown; errno?: unknown };
  for (const candidate of [bag.code, bag.number, bag.errno]) {
    if (typeof candidate === 'string' && candidate !== '') return candidate;
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return String(candidate);
  }
  return null;
}

/** 把任意抛出物变成可记录的错误信息；字符串/对象也兜住，不丢信息。 */
export function describeError(err: unknown): FailureErrorInfo | null {
  if (err === null || err === undefined) return null;
  if (err instanceof Error) {
    return {
      name: err.name === '' ? 'Error' : err.name,
      code: pickCode(err),
      message: redactSensitiveText(err.message === '' ? '(no message)' : err.message),
    };
  }
  if (typeof err === 'string') {
    return { name: 'NonErrorThrown', code: null, message: redactSensitiveText(err) };
  }
  if (typeof err === 'object') {
    return { name: 'NonErrorThrown', code: pickCode(err as object), message: redactSensitiveText(safeStringify(err)) };
  }
  return { name: 'NonErrorThrown', code: null, message: redactSensitiveText(String(err)) };
}

function safeStringify(value: object): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

type ResponseLike = {
  getHeader(name: string): string | number | string[] | undefined;
  setHeader(name: string, value: string): unknown;
};

type RequestState = {
  entry: string;
  requestId: string;
  method: string;
  path: string;
  action: string | null;
  failure: { stage: FailureStage; status: number | null; reason: string | null; error: unknown } | null;
  auditWrite: 'ok' | 'failed' | 'unknown';
  nativeOpId: string | null;
  emitted: boolean;
};

const states = new WeakMap<object, RequestState>();

/** 读响应上已有的 requestId；没有就生成并写回头部，保证客户端拿得到同一个号。 */
export function ensureRequestId(res: ResponseLike): string {
  let existing: string | number | string[] | undefined;
  try {
    existing = res.getHeader('x-request-id');
  } catch {
    existing = undefined;
  }
  if (typeof existing === 'string' && existing !== '') return existing;
  const generated = randomId();
  try {
    res.setHeader('x-request-id', generated);
  } catch {
    // 响应头已经发出去了，回写会抛 ERR_HTTP_HEADERS_SENT；这时只在日志里用它
  }
  return generated;
}

function randomId(): string {
  return randomUUID();
}

export function beginRequest(
  res: ResponseLike,
  input: { entry: string; requestId: string; method: string; path: string },
): void {
  states.set(res as object, {
    entry: input.entry,
    requestId: input.requestId,
    method: input.method,
    // 只留 pathname 且逐段过一遍：查询串可能带工号/房号，路径段也可能夹带拼进去的秘密
    path: safePath(input.path),
    action: null,
    failure: null,
    auditWrite: 'unknown',
    nativeOpId: null,
    emitted: false,
  });
}

export function noteAction(res: object, action: string | null): void {
  const state = states.get(res);
  if (state !== undefined) state.action = action;
}

/**
 * 登记失败。**只记第一次**：最深处的那个才是根因，
 * 外层再登记只说明它被包了几层，不是新信息。
 */
export function noteFailure(
  res: object,
  input: { stage: FailureStage; status: number | null; reason: string | null; error?: unknown },
): void {
  const state = states.get(res);
  if (state === undefined) return;
  if (state.failure === null) {
    state.failure = { stage: input.stage, status: input.status, reason: input.reason, error: input.error };
  } else if (input.stage === 'route' && state.failure.stage === 'transport') {
    // 传输层兜底先登记了、后来才明确是路由失败：以更具体的信息为准
    state.failure = { stage: input.stage, status: input.status, reason: input.reason, error: input.error };
  }
}

export function noteAuditWrite(res: object, outcome: 'ok' | 'failed'): void {
  const state = states.get(res);
  if (state !== undefined) state.auditWrite = outcome;
}

/**
 * 记录本机写卡调用关联标识（op_id）。只在值是合法 UUID 时落库 —— 它是 nativeReader 生成的，
 * 形态固定为 UUID；非 UUID（例如 undefined/null/畸形）一律当 null，绝不放任意串进日志。
 * 与 nativeReader 写的那行 `{op_id, manage_card_diag}` 脱敏诊断互为关联键，便于现场用 op_id
 * 在请求日志里捞出这一笔的 reason/requestId，再回到诊断行看各阶段厂商返回码。
 */
export function noteNativeOpId(res: object, opId: string | null | undefined): void {
  const state = states.get(res);
  if (state === undefined) return;
  state.nativeOpId = typeof opId === 'string' && UUID_RE.test(opId) ? opId : null;
}

export function hasFailure(res: object): boolean {
  const state = states.get(res);
  return state !== undefined && state.failure !== null;
}

/** 写出本次请求的失败记录；没有失败、或已经写过，就什么都不做。 */
export function flushFailure(res: object, sink: FailureSink, now: () => Date = () => new Date()): boolean {
  const state = states.get(res);
  if (state === undefined || state.failure === null || state.emitted) return false;
  state.emitted = true;
  const { stage, status, reason, error } = state.failure;
  const record: FailureRecord = {
    event: 'http_request_failed',
    at: now().toISOString(),
    entry: state.entry,
    requestId: state.requestId,
    method: state.method,
    path: state.path,
    action: state.action,
    stage,
    status,
    reason,
    nativeOpId: state.nativeOpId,
    auditWrite: state.auditWrite,
    error: describeError(error),
  };
  try {
    sink(record);
  } catch {
    // 日志通道坏了（例如 stderr 已关闭）不能把响应也拖死
  }
  return true;
}

/**
 * 入口层的兜底上报：两个入口（正式 API / 19768 联调）的 catch 都调它。
 *
 * - 若 createApp 已经登记过这次失败，这里只补写（可能已被写过，去重后为 0 条）；
 * - 若请求在进入 createApp 之前就炸了（例如会话查询失败），这里当场新建上下文并写一条，
 *   保证「失败一定有记录」不依赖失败发生在哪一层。
 */
export function reportEntryFailure(
  res: ResponseLike,
  sink: FailureSink,
  input: { entry: string; method: string; path: string; reason: string; status: number | null; error: unknown },
  now: () => Date = () => new Date(),
): void {
  const requestId = ensureRequestId(res);
  if (!states.has(res as object)) {
    beginRequest(res, { entry: input.entry, requestId, method: input.method, path: input.path });
  }
  noteFailure(res as object, { stage: 'transport', status: input.status, reason: input.reason, error: input.error });
  flushFailure(res as object, sink, now);
}

/**
 * 把「失败响应」写出去。**两个入口共用同一份判断**，避免一处改了另一处漏。
 *
 * 关键：响应头已经发出去了（`headersSent`）就不能再追加 JSON —
 * 那会把半截业务响应拼上一段错误报文，客户端拿到的既不是成功也不是失败。
 * 这种情况只能断开连接，让客户端按「连接中断」处理，同时诊断日志已经写过了。
 */
export function safeRespondFailure(
  res: ResponseLike & {
    headersSent: boolean;
    writeHead(status: number, headers?: Record<string, string>): unknown;
    end(chunk?: string): unknown;
    destroy(): void;
  },
  status: number,
  body: unknown,
): 'sent' | 'destroyed' {
  if (res.headersSent) {
    res.destroy();
    return 'destroyed';
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
  return 'sent';
}

/**
 * 默认出口：stderr 上的一行 JSON。
 * 用 stderr 而不是 stdout，是为了不和启动横幅（stdout console.log）混在一条流里，
 * 也便于运维直接 `2>>` 单独留存。
 */
export const defaultFailureSink: FailureSink = (record) => {
  process.stderr.write(`${JSON.stringify(record)}\n`);
};

/** 测试用：判断记录里是否出现了不该出现的字段名（深层也查）。 */export function collectSensitiveKeys(record: unknown): string[] {
  const hits: string[] = [];
  const walk = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_NAME.test(key)) hits.push(key);
      walk(child);
    }
  };
  walk(record);
  return hits;
}

/**
 * 待核实台账的存储异常出口（`CardReviewRepository` 的 storeErrorSink）。
 *
 * 为什么单独一条通道：repository 的写入口是 fail-closed 的 —— 失败只回
 * `store_unavailable`，不把异常抛给上层。这个设计不能改（上层必须能分辨「没被认领」），
 * 但代价是**真实原因全被吞掉**。
 * 2026-11-07 现场就是这么丢的：管理卡「确认写卡」恒 503 `card_review_store_unavailable`，
 * 失败日志里 `error: null`，实际原因是 `param_digest` 超列宽导致的 SQL 截断错误。
 *
 * 对外结论一个字都不变，只是把底层原因按与失败日志**同一套脱敏规则**写一行 stderr。
 * 用 stderr 的理由同上：不与启动横幅混在一条流里，便于 `2>>` 单独留存。
 */
export const cardReviewStoreErrorSink: CardReviewStoreErrorSink = (info) => {
  try {
    process.stderr.write(`${JSON.stringify({
      event: 'card_review_store_error',
      at: new Date().toISOString(),
      where: info.where,
      name: info.name,
      code: info.code,
      message: redactSensitiveText(info.message),
    })}\n`);
  } catch {
    // 日志通道坏了不能把业务结论也改掉
  }
};
