import {publish,missingBeforeDispatch} from '../../R70/port.mjs';
const FIELDS = ['hotelId', 'actorId', 'sessionId'];
const REQUEST = Object.freeze({
  method: 'apartmentHasBindCredit', contentVersion: '1.2', readOnly: true, data: Object.freeze({}),
});
const result = (status, cloud = 'unknown', match = 'unknown') => Object.freeze({
  status, cloud, match, connectionVerified: false,
});
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isId = value => typeof value === 'string' && /[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(value);

function captureContext(ctx) {
  try {
    if (ctx === null || typeof ctx !== 'object' || Array.isArray(ctx)) return null;
    const keys = Reflect.ownKeys(ctx);
    if (keys.length !== FIELDS.length || !FIELDS.every(key => keys.includes(key))) return null;
    const copy = {};
    for (const key of FIELDS) {
      const descriptor = Object.getOwnPropertyDescriptor(ctx, key);
      if (!descriptor || !Object.hasOwn(descriptor, 'value')) return null;
      const value = descriptor.value;
      if (!Number.isSafeInteger(value) || value <= 0) return null;
      copy[key] = value;
    }
    return Object.freeze(copy);
  } catch { return null; }
}

async function authorize(deps, ctx, expectedRevision) {
  try {
    const reply = await deps.authorize(ctx);
    if (!isRecord(reply)) return null;
    const allowed = reply.allowed, revision = reply.revision;
    if (allowed !== true || !Number.isSafeInteger(revision) || revision < 0) return null;
    if (expectedRevision !== undefined && revision !== expectedRevision) return null;
    return revision;
  } catch { return null; }
}

function parseBinding(raw) {
  try {
    if (!isRecord(raw)) return { status: 'binding-unknown' };
    const method = raw.method, code = raw.resultCode;
    if (method !== 'apartmentHasBindCredit' || !Number.isSafeInteger(code)) return { status: 'binding-unknown' };
    if (code !== 0) return { status: 'binding-rejected' };
    const data = raw.data;
    if (!isRecord(data)) return { status: 'binding-unknown' };
    const vendorIssuerId = data.cardDispenserId, deviceSeq = data.deviceSeq, state = data.state;
    if (!isId(vendorIssuerId) || !isId(deviceSeq)) return { status: 'binding-unknown' };
    const cloud = state === 3 ? 'cloud-online' : state === 4 ? 'cloud-offline' : 'unknown';
    return { status: 'ok', cloud, vendorIssuerId, deviceSeq };
  } catch { return { status: 'binding-unknown' }; }
}

function compareLocal(local, observed) {
  try {
    if (local === null) return 'unregistered';
    if (!isRecord(local)) return null;
    const vendorIssuerId = local.vendorIssuerId, deviceSeq = local.deviceSeq;
    if (!isId(vendorIssuerId) || !isId(deviceSeq)) return null;
    return vendorIssuerId === observed.vendorIssuerId && deviceSeq === observed.deviceSeq ? 'matched' : 'mismatch';
  } catch { return null; }
}

export function createDiagnostic(deps) {
  const inFlight = new Set();
  async function run(ctx) {
    const safeCtx = captureContext(ctx);
    if (safeCtx === null) return result('invalid');
    const key = JSON.stringify(FIELDS.map(field => safeCtx[field]));
    if (inFlight.has(key)) return result('busy');
    inFlight.add(key);
    try {
      const revision = await authorize(deps, safeCtx);
      if (revision === null) return result('denied');
      let authState;
      try {
        const auth = await deps.authenticate(safeCtx);
        authState = isRecord(auth) ? auth.state : undefined;
      } catch { return result('auth-unknown'); }
      if (authState !== 'ok') {
        if (authState === 'rejected') return result('auth-rejected');
        if (authState === 'not-sent') return result('auth-not-sent');
        return result('auth-unknown');
      }
      if (await authorize(deps, safeCtx, revision) !== revision) return result('denied');
      let binding;
      try { binding = parseBinding(await deps.readBinding(safeCtx, REQUEST)); }
      catch (e) { return result(missingBeforeDispatch(e)??'binding-unknown'); }
      if (await authorize(deps, safeCtx, revision) !== revision) return result('denied');
      if (binding.status !== 'ok') {
        try {publish(safeCtx)} catch {return result('denied')}
        return result(binding.status==='binding-rejected'?'binding-rejected':'binding-unknown');
      }
      let local;
      try { local = await deps.readLocal(safeCtx); } catch { return result('local-unknown'); }
      const match = compareLocal(local, binding);
      if (match === null) return result('local-unknown');
      if (await authorize(deps, safeCtx, revision) !== revision) return result('denied');
      try {publish(safeCtx)} catch {return result('denied')}
      return result('observed', binding.cloud, match);
    } catch { return result('auth-unknown'); }
    finally { inFlight.delete(key); }
  }
  return { run };
}

export { captureContext, result };
