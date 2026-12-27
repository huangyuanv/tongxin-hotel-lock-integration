// Synthetic SQL, login, policy, device and host. Original application routes,
// employee lease observer, preparation lease guard, and read-only wrappers.
// No startup, production database, real account, vendor request or physical I/O.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { createScopedReadiness } from './scoped-readiness.ts'
import { createTongxinProductApp } from '../local/local-only-R538/候选只读副本/app/src/application/createTongxinProduct.ts'
import { pinPreparationLease } from '../local/local-only-R538/原软件实际发卡运行组合_待审核_20261218.mjs'
import { makeInspection } from '../local/local-only-R538/inspection/R537/compose.mjs'
import { previewOnly } from '../local/local-only-R538/preview-only.mjs'
import { queryOnly } from '../local/local-only-R538/query-only.mjs'

const now = 1800000000000
const arrival = new Date(now - 3600000).toISOString()
const departure = new Date(now + 3600000).toISOString()
const employee = Object.freeze({ hotelId: 53, actorId: 2, sessionId: 3 })
const board = '/api/hotels/53/frontdesk/'
const card = '/api/hotels/53/room-card/'
const checkin = { roomId: 176, revision: 3, action: 'checkin', confirmed: true,
  stay: { guestLabel: '合成', arrival, departure } }
const evidenceConfirm = p => ({ operationId: p.operationId, previewRef: p.previewRef,
  requestRef: p.requestRef, confirmation: 'CONFIRM_ROOM_LOCK_AND_SINGLE_GUEST_POLICY' })

function syntheticDb(entry, state) {
  let occupied = entry === 'room'
  const stay = { frontdesk_revision: 4, stay_id: 'test-stay', arrival_at: arrival, departure_at: departure }
  const person = { hotel_id: 53, credential_id: 2, session_id: 3, staff_no: 'fixture',
    expires_at: departure, cred_status: 'active', must_change: false }
  return {
    async query(sql, params) {
      if (params?.tokenHash) return [person]
      if (sql.includes('FROM dbo.credential AS c')) {
        const ops = ['view_frontdesk', 'checkin_guest']
        if (!state.revoked) ops.push('issue_card')
        return [{ ...person, status: 'active', cred_hotel_id: 53, card_type: 'guest',
          role_template_id: 4, allowed_ops: JSON.stringify(ops), need_approval: '[]' }]
      }
      if (sql.includes('FROM dbo.room AS r')) {
        return [{ room_id: 176, room_no: '101', room_status: 'normal' }]
      }
      if (sql.includes('INSERT dbo.room_stay(')) {
        assert.equal(occupied, false)
        assert.deepEqual([params.hotelId, params.roomId, params.actorId, params.revision, params.action],
          [53, 176, 2, 3, 'checkin'])
        assert.deepEqual([params.guestLabel, params.arrival, params.departure], ['合成', arrival, departure])
        occupied = true
        stay.stay_id = params.stayId
        state.saves++
        return [{ event_id: params.eventId }]
      }
      if (sql.includes('FROM dbo.room r JOIN dbo.floor')) {
        return [{ room_id: 176, room_no: '101', room_status: 'normal', housekeeping: 'clean',
          revision: occupied ? 4 : 3, building_name: 'A', floor_name: '1', type_name: 'fixture',
          ...(occupied ? { ...stay, guest_label: '合成' } : {}) }]
      }
      if (sql.includes('FROM dbo.room_stay')) return occupied ? [stay] : []
      throw Error('unexpected query in synthetic store')
    },
    async run(_sql, params) {
      if (String(params?.action).startsWith('card.issue_')) {
        state.audit.push(params.action)
        if (params.action === 'card.issue_started') replaceSource(state, 'audit')
        if (state.mode === 'audit withdrawal' && params.action === 'card.issue_started') {
          state.evidence = undefined
        }
      }
      return 1
    }
  }
}

function syntheticLogin(epoch) {
  return { identity: employee, scopeDeclared: true, authenticated: true,
    loginGeneration: Symbol(), authenticationLeaseEpoch: epoch, authenticationExpiresAt: now + 60000 }
}

// One change per case. All of these are test doubles. Never import into the product.
const beforeOffer = {
  'login source absent': s => { s.missingLogin = true },
  'employee mismatch': s => { s.reportedLogin = { ...s.login, identity: { ...employee, actorId: 4 } } },
  'session mismatch': s => { s.reportedLogin = { ...s.login, identity: { ...employee, sessionId: 18 } } },
  'hardware unknown': s => { delete s.evidence.hardwareConnectionVerified },
  'issuer mismatch': s => { s.evidence.localIssuerId++ },
  'operation mismatch': s => { s.evidence.identity = { ...s.evidence.identity, operationId: randomUUID() } },
  'scope unknown': s => { s.evidence.writeScopeGate = 'unknown' },
  'reservation denied': s => { s.evidence.reservationGate = 'fixed-denial' },
  'prewrite blocked': s => { s.evidence.prewriteBlock = 'closed' },
  'aggregate only': s => { s.evidence = { manufacturerAuthenticated: true } },
  'source exception': s => { s.throwPrivate = true },
  'snapshot absent': s => { s.evidence = undefined },
  'login expired': s => { s.reportedLogin = { ...s.login, authenticationExpiresAt: now } },
  'hardware expired': s => { s.evidence.expiresAt = now },
  'no upgrade': s => { s.evidence.reservationGate = false }
}

// Simulate an entire provider reporting a coherent new context for an OLD
// operation, not just disagreement between two current fields.
const replacements = ['login', 'issuer', 'lock', 'withdrawn']
const checkpoints = ['confirmation', 'read', 'submit', 'audit']
function replaceSource(state, stage) {
  const [kind, action] = state.mode.split('@')
  if (action !== stage) return false
  assert.ok(replacements.includes(kind))
  if (kind === 'withdrawn') {
    // A stale positive snapshot must not override the original live guard.
    state.reportedLogin = { ...state.login }
    state.login.authenticated = false
    return true
  }
  const next = { ...state.binding }
  if (kind === 'login') {
    state.login = syntheticLogin(next.leaseEpoch)
    next.loginGeneration = state.login.loginGeneration
  }
  if (kind === 'issuer') next.localIssuerId++
  if (kind === 'lock') next.localDeviceId++
  state.binding = Object.freeze(next)
  state.evidence = { ...state.evidence, ...next }
  return true
}

function createFixture(entry, mode, enableAdapter) {
  const count = { prepare: 0, consume: 0, policy: 0, host: 0, read: 0, submit: 0, readback: 0 }
  const state = { mode, count, audit: [], saves: 0 }
  const currentLease = i => product.employeeLeaseObserver.current(i)
  const readiness = createScopedReadiness({
    clock: Date.now, currentEmployeeLease: currentLease,
    loginFor: () => state.missingLogin ? undefined : state.reportedLogin ?? state.login,
    preparedBindingFor: () => state.binding,
    executionEvidenceFor: () => {
      if (state.throwPrivate) throw Error('synthetic-private-error')
      return state.evidence
    }
  })
  const handle = Object.freeze({})
  let record, stage
  const product = createTongxinProductApp(syntheticDb(entry, state), {
    hotelId: 53, hotelCode: 'fixture',
    makeInspection: access => makeInspection({ access, hotelId: 53, roomId: 176, localIssuerId: 29, live: () => false }),
    issueReadinessFor: enableAdapter ? readiness : undefined,
    previewBlock: phase => mode === 'default hold' || (mode === 'original hold' && phase !== 'prepare')
      ? 'tongxin_preview_disabled' : undefined,
    issuerSelectionRead: { selectedFor: async () => 29, grantSelectedFor: async () => 29 },
    evidencePreparation: {
      async prepare(input) {
        count.prepare++
        const { mode: stageName, ...identity } = input
        assert.equal(stageName, 'PREPARE_ONLY')
        let assertCurrent
        try {
          assertCurrent = pinPreparationLease(state.login, identity, currentLease, Date.now, () => true)
        } catch (error) {
          state.stopped = error.message
          throw error
        }
        state.binding = Object.freeze({ identity, localIssuerId: 29, localDeviceId: 7,
          loginGeneration: state.login.loginGeneration, leaseEpoch: state.login.authenticationLeaseEpoch,
          expiresAt: now + 60000 })
        if (enableAdapter) {
          state.evidence = { ...state.binding, observedAt: now - 1, bindingOnly: false,
            hostConfigured: true, physicalExecutionConfigured: true, hardwareConnectionVerified: true,
            cardExecutionEnabled: true, automaticCardActions: false,
            reservationGate: true, writeScopeGate: true, prewriteBlock: null }
          beforeOffer[mode]?.(state)
        }
        return { mode: 'PREPARE_ONLY', assertCurrent, handle, localDeviceId: 7, localIssuerId: 29, expiresAt: now + 60000 }
      },
      async confirm(inner, confirmation) {
        assert.equal(inner, handle)
        assert.equal(confirmation, 'CONFIRM_ROOM_LOCK_AND_SINGLE_GUEST_POLICY')
        count.policy++
        if (mode === 'policy withdrawal') state.evidence = undefined
      }
    },
    physicalEvidence: { async confirmCurrent({ identity, handle: inner }) {
      assert.equal(inner, handle)
      assert.equal(identity.operationId, state.binding.identity.operationId)
      return { operationId: identity.operationId, localIssuerId: 29, localDeviceId: 7,
        sourceRef: 'synthetic-source', nonceRef: 'synthetic-nonce' }
    } },
    previewLedger: {
      async registerIssued(row) { record = row; stage = 'pending'; return true },
      async markReviewed(row) {
        assert.equal(stage, 'pending')
        assert.deepEqual(row, record)
        stage = 'reviewed'
        return true
      },
      async consumeOnce(row) {
        assert.equal(stage, 'reviewed')
        assert.deepEqual(row, record)
        count.consume++
        stage = 'used'
        return true
      }
    },
    issueHost: { async prepare(input) {
      count.host++
      assert.equal(input.operationId, record.operationId)
      assert.equal(input.stay.stayId, record.stayId)
      if (mode === 'host withdrawal') state.evidence = undefined
      return {
        hotelId: 53, roomId: 176, roomIds: [176], newEncryptedCard: false,
        cardEvidenceState: 'read-required', validUntil: now + 45000,
        async readGuestCard(confirmation, recheck) {
          count.read++
          assert.equal(confirmation, 'READ_CURRENT_GUEST_CARD')
          await recheck()
          return Object.freeze({ state: 'guest-card-read-current', validUntil: now + 30000,
            cardNumberOmitted: true, automaticRetry: false })
        },
        async execute(confirmation, recheck) {
          count.submit++
          assert.equal(confirmation, 'WRITE_CARD')
          await recheck()
          return { state: 'issue-business-accepted', businessAccepted: true, automaticRetry: false,
            physicalCardWrittenVerified: false, physicalDoorOpenedVerified: false }
        }
      }
    } },
    issueReconciliation: { async readback() {
      count.readback++
      throw Error('readback not requested by this test')
    } }
  })
  return { product, state }
}

// Per scenario use a fresh process-local product state and a loopback server.
// The mock host has no transport. Always report the same seven counts in order.
async function scenario(entry, mode, useAdapter) {
  const { product, state } = createFixture(entry, mode, useAdapter)
  const observer = product.employeeLeaseObserver
  const app = product.inspectionWrap(product.handler)
  const handler = mode === 'query only' ? queryOnly(53, app)
    : mode === 'preview only' || mode === 'default hold' ? previewOnly(53, app) : app
  const server = createServer(handler)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const call = async (path, body) => {
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST', body: JSON.stringify(body),
      headers: { origin, authorization: 'Bearer synthetic_only_fixture', 'content-type': 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(3500)
    })
    const data = await response.json()
    assert.doesNotMatch(JSON.stringify(data), /"(?:originalBinding|loginGeneration|leaseEpoch|assertCurrent)"\s*:/)
    return { status: response.status, body: data }
  }
  const epoch = () => observer.current(employee).epoch
  const first = epoch()
  const report = (stop, counts) => {
    assert.equal(Object.values(state.count).join(''), counts)
    assert.equal(state.saves, Number(entry === 'checkin' && stop !== 'save-403'))
    assert.equal(observer.current(employee).active, true)
    assert.equal(epoch() - first, state.saves * 2 + Number(mode === 'invalidated' || mode === 'lease lost'))
    console.log('PASS', entry, mode, 'leaseDelta=' + (epoch() - first), stop, Object.values(state.count).join('/'))
  }
  try {
    state.login = syntheticLogin(first)
    const prior = pinPreparationLease(state.login, employee, observer.current, Date.now, () => true)
    if (entry === 'checkin') {
      const saved = await call(board + 'transition', checkin)
      if (mode === 'query only' || mode === 'preview only') {
        assert.deepEqual(saved, { status: 403, body: { error: 'query_only_route_disabled' } })
        prior()
        return report('save-403', '0000000')
      }
      assert.equal(saved.status, 200)
      assert.ok(saved.body.eventId)
      assert.throws(prior, /local-manufacturer-login-required/)
    }
    const rooms = await call(board + 'rooms')
    assert.equal(rooms.status, 200)
    const r = rooms.body.items[0]
    assert.deepEqual([r.roomId, r.roomNo, r.state, r.arrival, r.departure, r.revision],
      [176, '101', 'occupied', arrival, departure, 4])
    if (mode === 'invalidated') observer.invalidate()
    // Change only the test fixture. Never update a real old login to a new epoch.
    if (entry === 'checkin' && mode !== 'before save') state.login = syntheticLogin(epoch())
    const p = await call(card + 'evidence-preview', { roomId: r.roomId, expectedRevision: r.revision,
      expectedStayId: r.stayId, requestRef: randomUUID() })
    if (mode === 'query only' || mode === 'default hold') {
      assert.equal(p.status, 403)
      if (mode === 'query only') assert.equal(p.body.error, 'query_only_route_disabled')
      return report('preview-403', '0000000')
    }
    if (mode === 'before save' || mode === 'invalidated') {
      assert.equal(state.stopped, 'local-manufacturer-login-required')
      assert.equal(p.status, 403)
      assert.equal(p.body.executionEnabled, undefined)
      return report('lease-403', '1000000')
    }
    assert.equal(p.status, 200)
    assert.ok(!JSON.stringify(p.body).includes('synthetic-private-error'))
    if (!useAdapter || Object.hasOwn(beforeOffer, mode) || mode === 'original hold') {
      assert.equal(p.body.executionEnabled, false)
      if (mode === 'preview only' || mode === 'no upgrade') {
        if (mode === 'no upgrade') state.evidence.reservationGate = true
        const denied = await call(card + 'evidence-confirm', evidenceConfirm(p.body))
        assert.equal(denied.status, 403)
        if (mode === 'preview only') assert.equal(denied.body.error, 'query_only_route_disabled')
        return report('confirm-403', '1000000')
      }
      return report('preview-only-200', '1000000')
    }
    assert.equal(p.body.executionEnabled, true)
    if (mode === 'lease lost') observer.invalidate()
    if (mode === 'login replaced') state.login = syntheticLogin(epoch())
    if (mode === 'permission withdrawn') state.revoked = true
    const beforeConfirm = replaceSource(state, 'confirmation')
    const confirm = await call(card + 'evidence-confirm', evidenceConfirm(p.body))
    if (beforeConfirm) {
      assert.equal(confirm.status, 403)
      return report('confirm-403', '1000000')
    }
    const stops = { 'lease lost': '1000000', 'login replaced': '1000000',
      'permission withdrawn': '1100000', 'policy withdrawal': '1110000', 'host withdrawal': '1111000' }
    if (Object.hasOwn(stops, mode)) {
      assert.equal(confirm.status, 403)
      return report('confirm-403', stops[mode])
    }
    assert.equal(confirm.status, 200)
    const operationId = p.body.operationId
    if (mode === 'before read') state.evidence.hardwareConnectionVerified = false
    const beforeRead = replaceSource(state, 'read')
    const read = await call(card + 'read-guest-card', { operationId, confirmation: 'READ_CURRENT_GUEST_CARD' })
    if (beforeRead || mode === 'before read') {
      assert.equal(read.status, 403)
      return report('read-403', '1111000')
    }
    assert.equal(read.status, 200)
    if (mode === 'before submit') state.evidence.writeScopeGate = false
    const beforeSubmit = replaceSource(state, 'submit')
    const inAudit = mode.endsWith('@audit')
    const result = await call(card + 'confirm', { operationId, confirmReplace: true })
    if (beforeSubmit || inAudit || mode === 'before submit' || mode === 'audit withdrawal') {
      assert.equal(result.status, 403)
      if (inAudit || mode === 'audit withdrawal') assert.deepEqual(state.audit, ['card.issue_started', 'card.issue_failed'])
      return report('submit-403', '1111100')
    }
    assert.equal(mode, 'synthetic control')
    assert.equal(result.body.state, 'needs_review')
    assert.equal(result.body.physicalCardWrittenVerified, false)
    assert.equal(result.body.retryAllowed, false)
    assert.deepEqual(state.audit, ['card.issue_started', 'card.issue_needs_review'])
    return report('accepted-pending', '1111110')
  } finally {
    observer.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}

const originalClock = Date.now
const failures = []
let passed = 0
async function run(entry, mode, adapter) {
  try {
    await scenario(entry, mode, adapter)
    passed++
  } catch (error) {
    const status = Number.isInteger(error.actual) && Number.isInteger(error.expected)
      ? 'actual=' + error.actual + ' expected=' + error.expected : 'check assertion'
    console.error('FAIL', entry, mode, status)
    failures.push(entry + '/' + mode)
  }
}
try {
  Date.now = () => now
  for (const [entry, mode] of [
    ['checkin', 'query only'], ['room', 'query only'],
    ['checkin', 'preview only'], ['room', 'preview only'], ['room', 'default hold'],
    ['checkin', 'before save'], ['checkin', 'after save'],
    ['room', 'existing stay'], ['room', 'invalidated']
  ]) await run(entry, mode, false)
  for (const entry of ['checkin', 'room']) {
    for (const mode of [...Object.keys(beforeOffer), 'original hold', 'lease lost', 'login replaced',
      'permission withdrawn', 'policy withdrawal', 'host withdrawal', 'before read',
      'before submit', 'audit withdrawal', 'synthetic control']) await run(entry, mode, true)
    for (const stage of checkpoints) {
      for (const kind of replacements) await run(entry, kind + '@' + stage, true)
    }
  }
  assert.deepEqual(failures, [])
  assert.equal(passed, 91)
  console.log(passed, 'passed. Only loopback HTTP. Real login, vendor, database, device and card write calls: 0.')
} finally {
  Date.now = originalClock
}
