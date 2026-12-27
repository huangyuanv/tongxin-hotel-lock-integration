// Offline reproduction for #3. This file sits BESIDE R1422. Refuse a
// mismatched version before importing any modules from the supplied copy.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

assert.equal(process.version, 'v24.24.0', 'Node.js 24.24.0 required for the pinned comparison')
const flags = process.argv.slice(2)
if (flags.length) assert.deepEqual(flags, ['--ui'])
const base = fileURLToPath(new URL('../R1422/', import.meta.url))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const manifest = readFileSync(join(base, 'SHA256SUMS'))
assert.equal(sha(manifest), '325c9d8e8139e6ed3dfffdb60d2470fab107883d9e3131a37b9803cafe613b1d')
// SHA256SUMS describes the unmodified original. Use it for its list of paths,
// then compare the bytes of all 212 tracked files to the reviewed a742e74 tree.
const files = manifest.toString('utf8').trimEnd().split(/\r?\n/).map(line => line.slice(66))
files.push('.gitattributes', 'FRONTDESK-3.md', 'SHA256SUMS', 'frontdesk-flow.test.mjs',
  'frontdesk-ui.test.html', 'review-3/README.md', 'review-3/scoped-readiness.test.mjs',
  'review-3/scoped-readiness.ts', 'review-3/session-flow.test.mjs')
assert.equal(new Set(files).size, 212)
function checkVersion() {
  const material = files.sort().map(path => path + '\0' + sha(readFileSync(join(base, path))) + '\n')
  if (sha(material.join('')) !== '18a23276b1a80c176adaaf4f2775369a82f9517124d80d06481ac96cb3ebc891') {
    throw Error('a742e74 required. Use a fresh git archive. Do not mix copies or change the baseline.')
  }
}
checkVersion()
const folder = '../R1422/local/local-only-R538/'
const { createScopedReadiness } = await import('../R1422/review-3/scoped-readiness.ts')
const { createTongxinProductApp } = await import(folder + '候选只读副本/app/src/application/createTongxinProduct.ts')
const { createOriginalSoftwareCardComposition: compose, pinPreparationLease } =
  await import(folder + '原软件实际发卡运行组合_待审核_20261218.mjs')
const { makeInspection } = await import(folder + 'inspection/R537/compose.mjs')
const { queryOnly } = await import(folder + 'query-only.mjs')
const { previewOnly } = await import(folder + 'preview-only.mjs')
const { scopedHandler } = await import(folder + 'R52-BC/context13/context.mjs')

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
      if (params?.tokenHash) {
        state.observe?.()
        return [person]
      }
      if (sql.includes('FROM dbo.credential AS c')) {
        const ops = state.denyCheckin ? ['view_frontdesk'] : ['view_frontdesk', 'checkin_guest']
        ops.push('issue_card')
        return [{ ...person, status: 'active', cred_hotel_id: 53, card_type: 'guest',
          role_template_id: 4, allowed_ops: JSON.stringify(ops), need_approval: '[]' }]
      }
      if (sql.includes('FROM dbo.room AS r')) {
        return [{ room_id: 176, room_no: '101', room_status: 'normal' }]
      }
      if (sql.includes('INSERT dbo.room_stay(')) {
        if (state.failure) throw Error('synthetic-storage-uncertain')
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
      if (String(params?.action).startsWith('card.issue_')) state.audit.push(params.action)
      return 1
    }
  }
}

function syntheticLogin(epoch) {
  return { identity: employee, scopeDeclared: true, authenticated: true,
    loginGeneration: Symbol(), authenticationLeaseEpoch: epoch, authenticationExpiresAt: now + 60000 }
}

// All privileged or side-effecting ports are tripwires. No reader or writer
// is constructed. Cases end at display, or an explicit application refusal.
function makeCase(entry, mode, enableAdapter) {
  const count = { prepare: 0, consume: 0, policy: 0, host: 0, read: 0, submit: 0, readback: 0 }
  const state = { count, audit: [], saves: 0, blocked: 0 }
  const forbidden = () => { state.blocked++; throw Error('unexpected access') }
  const stop = key => async () => { count[key]++; forbidden() }
  const shared = {
    hotelId: 53, hotelCode: 'fixture',
    makeInspection: access => makeInspection({ access, hotelId: 53, roomId: 176,
      localIssuerId: 29, live: () => false })
  }

  if (mode === 'queryOnly' || mode === 'previewOnly') {
    const names = 'acquire sendIntent result capture cancel recordReadback closeVerified persistRead'
    const original = compose({
      procedureHashes: Object.fromEntries(names.split(' ').map(k => [k, 'a'.repeat(64)])),
      hotelId: 53, roomId: 176, localIssuerId: 29, enableBindingRead: true, bindingOnly: true,
      allowPhysicalExecution: false, linkReceiptInTransaction: forbidden, pool: {},
      sql: { Transaction: forbidden, Request: forbidden, ISOLATION_LEVEL: { SERIALIZABLE: 1 } },
      makeReadDevice: forbidden, readConfirmedMapping: forbidden, loginWithLocalMaskedInput: forbidden,
      request: forbidden, writeRequest: forbidden, onBindingObservation: forbidden
    })
    const runtime = original.runtimeReadiness()
    assert.equal(runtime.reservationGate, 'fixed-denial')
    assert.equal(runtime.writeScopeGate, 'fixed-denial')
    assert.equal(runtime.hardwareConnectionVerified, false)
    assert.equal(runtime.physicalExecutionConfigured, false)
    assert.equal(runtime.cardExecutionEnabled, false)
    const product = createTongxinProductApp(syntheticDb(entry, state), {
      ...original, ...shared,
      issueHostFactory(ports) {
        const host = original.issueHostFactory(ports)
        return { ...host, prepare: stop('host') }
      },
      evidencePreparation: { ...original.evidencePreparation, prepare: stop('prepare'), confirm: stop('policy') },
      previewLedger: { registerIssued: forbidden, markReviewed: forbidden, consumeOnce: stop('consume') }
    })
    return { product, state, original }
  }

  const currentLease = i => product.employeeLeaseObserver.current(i)
  const readiness = createScopedReadiness({
    clock: Date.now, currentEmployeeLease: currentLease, loginFor: () => state.login,
    preparedBindingFor: () => state.binding, executionEvidenceFor: () => state.evidence
  })
  let registered
  const product = createTongxinProductApp(syntheticDb(entry, state), {
    ...shared,
    issueReadinessFor: enableAdapter ? readiness : undefined,
    previewBlock: () => undefined,
    issuerSelectionRead: { selectedFor: async () => 29, grantSelectedFor: async () => 29 },
    evidencePreparation: {
      async prepare({ mode: phase, ...identity }) {
        count.prepare++
        assert.equal(phase, 'PREPARE_ONLY')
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
          if (mode === 'hardware expired') state.evidence.expiresAt = now
        }
        return { mode: 'PREPARE_ONLY', assertCurrent, handle: Object.freeze({}),
          localDeviceId: 7, localIssuerId: 29, expiresAt: now + 60000 }
      },
      confirm: stop('policy')
    },
    physicalEvidence: { confirmCurrent: forbidden },
    previewLedger: {
      async registerIssued(row) { assert.equal(registered, undefined); registered = row; return true },
      async markReviewed(row) { assert.deepEqual(row, registered); return true },
      consumeOnce: stop('consume')
    },
    issueHost: { prepare: stop('host') },
    issueReconciliation: { readback: stop('readback') }
  })
  return { product, state }
}

async function scenario(entry, mode, enableAdapter, inspect) {
  const { product, state, original } = makeCase(entry, mode, enableAdapter)
  const observer = product.employeeLeaseObserver
  const epoch = () => observer.current(employee).epoch
  const baseline = epoch()
  state.login = syntheticLogin(baseline)
  const pin = login => pinPreparationLease(login, employee, observer.current, Date.now, () => true)
  const prior = pin(state.login)
  const inner = scopedHandler(product.inspectionWrap(product.handler))
  let innerCalls = 0
  const measured = (req, res) => { innerCalls++; return inner(req, res) }
  const handler = mode === 'queryOnly' ? queryOnly(53, measured)
    : mode === 'previewOnly' ? previewOnly(53, measured) : measured
  const server = createServer(handler)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const trace = []
  const call = async (path, body) => {
    assert.ok([board + 'rooms', board + 'transition', card + 'evidence-preview', card + 'evidence-confirm'].includes(path))
    const r = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST', body: JSON.stringify(body),
      headers: { origin, authorization: 'Bearer synthetic_only_fixture', 'content-type': 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(3500)
    })
    const result = await r.json()
    trace.push(path.split('/').at(-1) + '=' + r.status + (result.error ? '/' + result.error : ''))
    return { status: r.status, body: result }
  }
  try {
    await inspect({ state, observer, call, epoch, prior, pin, trace, baseline, reached: () => innerCalls })
    assert.equal(state.blocked, 0)
    assert.deepEqual(state.audit, [])
  } finally {
    observer.close()
    original?.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}

async function checkEntry(entry, mode) {
  const outer = mode === 'queryOnly' || mode === 'previewOnly'
  const offered = mode === 'denied-while-preview' || mode === 'rejected-relogin'
  await scenario(entry, mode, offered, async ({ state, observer, call, epoch, prior, pin, trace, baseline, reached }) => {
    async function save() {
      const seen = []
      state.observe = () => seen.push(observer.current(employee))
      const r = await call(board + 'transition', mode === 'invalid' ? { ...checkin, confirmed: false } : checkin)
      state.observe = undefined
      if (outer) {
        assert.equal(r.status, 403)
        assert.equal(r.body.error, 'query_only_route_disabled')
        assert.equal(epoch(), baseline)
        assert.deepEqual(seen, [])
        assert.equal(reached(), 0)
        prior()
        return
      }
      assert.equal(epoch(), baseline + 2)
      assert.equal(observer.current(employee).active, true)
      assert.ok(seen.length >= 1 && seen.every(v => v.active === false && v.epoch === baseline + 1))
      assert.throws(prior, /local-manufacturer-login-required/)
      if (state.denyCheckin) {
        assert.equal(r.status, 403)
        assert.equal(r.body.error, 'op_not_permitted')
      } else if (mode === 'invalid') {
        assert.equal(r.status, 403)
        assert.equal(r.body.error, 'invalid_fields')
      } else if (mode === 'unknown') {
        assert.equal(r.status, 503)
        assert.equal(r.body.error, 'frontdesk_result_requires_review')
      } else assert.equal(r.status, 200)
    }
    state.denyCheckin = mode === 'denied'
    state.failure = mode === 'unknown'
    if (entry === 'checkin') await save()
    const usesRooms = entry === 'room' || mode.startsWith('saved-')
    if (usesRooms) {
      const rooms = await call(board + 'rooms')
      assert.equal(rooms.status, 200)
      const room = rooms.body.items[0]
      assert.equal(room.state, 'occupied')
      assert.equal(room.roomNo, '101')
      if (mode === 'saved-fresh') state.login = syntheticLogin(epoch())
      if (mode === 'invalidated') observer.invalidate()
      const p = await call(card + 'evidence-preview', { roomId: room.roomId, expectedStayId: room.stayId,
        expectedRevision: room.revision, requestRef: randomUUID() })
      if (outer) {
        assert.equal(p.status, 403)
        assert.equal(reached(), mode === 'queryOnly' ? 1 : 2)
        assert.equal(p.body.error, mode === 'queryOnly' ? 'query_only_route_disabled' : 'tongxin_preview_disabled')
        // Independent outer route check only, not a click following a failed preview.
        const probe = { operationId: randomUUID(), requestRef: randomUUID(), previewRef: randomUUID() }
        const c = await call(card + 'evidence-confirm', evidenceConfirm(probe))
        assert.equal(c.status, 403)
        assert.equal(c.body.error, 'query_only_route_disabled')
        assert.equal(reached(), mode === 'queryOnly' ? 1 : 2)
        prior()
      } else if (mode === 'saved-old' || mode === 'invalidated') {
        assert.equal(p.status, 403)
        assert.equal(p.body.error, 'evidence_preparation_unavailable')
        assert.equal(state.stopped, 'local-manufacturer-login-required')
      } else {
        assert.equal(p.status, 200)
        assert.equal(p.body.executionEnabled, offered)
        if (offered) {
          state.denyCheckin = true
          await save()
          state.denyCheckin = false
          if (mode === 'rejected-relogin') {
            state.login = syntheticLogin(epoch())
            pin(state.login)()
            state.binding = Object.freeze({ ...state.binding, leaseEpoch: epoch(),
              loginGeneration: state.login.loginGeneration })
            state.evidence = { ...state.evidence, ...state.binding }
            assert.throws(prior, /local-manufacturer-login-required/)
          }
        }
        if (offered || mode === 'no-readiness') {
          const old = await call(card + 'evidence-confirm', evidenceConfirm(p.body))
          assert.equal(old.status, 403)
          assert.equal(old.body.error, offered ? 'tongxin_preview_scope_hold' : 'tongxin_preview_disabled')
        }
      }
    }
    assert.equal(state.saves, Number(mode.startsWith('saved-')))
    const counts = Object.values(state.count)
    assert.deepEqual(counts, [Number(!outer && usesRooms), 0, 0, 0, 0, 0, 0])
    const stale = epoch() !== baseline
    if (stale) assert.throws(prior, /local-manufacturer-login-required/)
    else prior()
    console.log('PASS', entry, mode, trace.join(' '), 'observerDelta=' + (epoch() - baseline),
      'oldLogin=' + (stale ? 'invalid' : 'unchanged'),
      'saveAck=' + (mode === 'unknown' ? 'unknown' : state.saves), counts.join('/'))
  })
}

const originalClock = Date.now
try {
  Date.now = () => now
  console.log('a742e74 | Node', process.version, '| offline | prepare/consume/policy/host/read/submit/readback')
  if (flags.includes('--ui')) {
    const { checkDisplay } = await import('./display.mjs')
    await checkDisplay({ now, employee, board, card, evidenceConfirm,
      pinPreparationLease, syntheticLogin, scenario })
  } else {
    let passed = 0
    for (const [entry, mode] of [
      ['checkin', 'queryOnly'], ['checkin', 'previewOnly'], ['room', 'queryOnly'], ['room', 'previewOnly'],
      ['checkin', 'denied'], ['checkin', 'invalid'], ['checkin', 'unknown'], ['checkin', 'saved-old'],
      ['checkin', 'saved-fresh'], ['room', 'current'], ['room', 'invalidated'], ['room', 'no-readiness'],
      ['room', 'denied-while-preview'], ['room', 'rejected-relogin']
    ]) {
      await checkEntry(entry, mode)
      passed++
    }
    assert.equal(passed, 14)
    console.log('14 route and lease checks passed. All isolated fixtures. No actual login, database, device or vendor writes.')
  }
  checkVersion()
  console.log('R1422: 212 tracked files matched a742e74 before and after.')
} finally {
  Date.now = originalClock
}
