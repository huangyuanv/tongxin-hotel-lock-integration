// Synthetic values only. Never import this fixture into the product.
import assert from 'node:assert/strict'
import { createScopedReadiness } from './scoped-readiness.ts'

const now = 1900000000000
const employee = { hotelId: 1, actorId: 2, sessionId: 3 }
const identity = { ...employee, roomId: 4, operationId: '00000000-0000-4000-8000-000000000001' }
const gates = {
  bindingOnly: false, hostConfigured: true, physicalExecutionConfigured: true,
  hardwareConnectionVerified: true, cardExecutionEnabled: true, automaticCardActions: false,
  reservationGate: true, writeScopeGate: true, prewriteBlock: null
}
const deniedError = { message: 'operation-readiness-unconfirmed' }

function fresh() {
  const loginGeneration = Symbol()
  const expiresAt = now + 60000
  const device = { localIssuerId: 5, localDeviceId: 6, leaseEpoch: 0, loginGeneration, expiresAt }
  return {
    employee: { active: true, epoch: 0 },
    login: { identity: { ...employee }, scopeDeclared: true, authenticated: true,
      authenticationLeaseEpoch: 0, authenticationExpiresAt: expiresAt, loginGeneration },
    binding: { ...device, identity: { ...identity } },
    evidence: { ...device, identity: { ...identity }, observedAt: now - 1, ...gates }
  }
}

const original = () => Object.freeze({ localIssuerId: 5, localDeviceId: 6 })
function adapter(state, options = {}) {
  let ticks = 0
  const read = createScopedReadiness({
    clock: () => ticks++ === 0 ? now : options.end ?? now,
    currentEmployeeLease: () => state.employee,
    loginFor: () => state.login,
    preparedBindingFor: () => state.binding,
    executionEvidenceFor: () => {
      options.during?.(state)
      return state.evidence
    }
  })
  const origin = Object.hasOwn(options, 'origin') ? options.origin : original()
  return subject => read(subject, origin)
}

let passed = 0
function test(label, work) {
  try {
    work()
    passed++
    console.log('PASS', label)
  } catch (error) {
    console.error('FAIL', label)
    throw error
  }
}

function denied(label, change, options = {}) {
  test(label, () => {
    const fixture = fresh()
    change(fixture)
    assert.throws(() => adapter(fixture, options)(identity), deniedError)
  })
}

test('synthetic control echoes the private origin without exposing provider state', () => {
  const origin = original()
  const result = adapter(fresh(), { origin })(identity)
  assert.deepEqual(result, { ...gates, identity, originalBinding: origin, manufacturerAuthenticated: true })
  assert.equal(result.originalBinding, origin)
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.identity))
  assert.notEqual(result.identity, identity)
})
test('each call obtains current evidence', () => {
  const s = fresh()
  const read = adapter(s)
  assert.equal(read(identity).reservationGate, true)
  s.evidence.writeScopeGate = false
  assert.throws(() => read(identity), deniedError)
})
for (const name of ['login', 'binding', 'evidence', 'employee']) {
  denied('no ' + name, s => { s[name] = undefined })
}
for (const source of ['login', 'binding', 'evidence']) {
  const fields = source === 'login' ? Object.keys(employee) : Object.keys(identity)
  for (const key of fields) {
    denied(source + ' mismatch ' + key, s => {
      s[source].identity[key] = key === 'operationId' ? identity.operationId.slice(0, -1) + '2' : 99
    })
  }
}
for (const field of Object.keys(gates)) {
  for (const value of [undefined, 'unknown', !gates[field]]) {
    denied('invalid ' + field + ' ' + value, s => { s.evidence[field] = value })
  }
}

const changes = {
  'inactive lease': s => { s.employee.active = false },
  'invalid epoch': s => { s.employee.epoch = -1 },
  'wrong lease': s => { s.login.authenticationLeaseEpoch = 1 },
  'wrong binding epoch': s => { s.binding.leaseEpoch = 1 },
  'wrong proof epoch': s => { s.evidence.leaseEpoch = 1 },
  'login expired': s => { s.login.authenticationExpiresAt = now },
  'binding expired': s => { s.binding.expiresAt = now },
  'evidence expired': s => { s.evidence.expiresAt = now },
  'not observed': s => { s.evidence.observedAt = undefined },
  'future record': s => { s.evidence.observedAt = now + 1 },
  'unknown issuer': s => { s.binding.localIssuerId = s.evidence.localIssuerId = 0 },
  'issuer changed': s => { s.evidence.localIssuerId = 9 },
  'device changed': s => { s.evidence.localDeviceId = 9 },
  'authentication missing': s => { s.login.authenticated = false },
  'scope not declared': s => { s.login.scopeDeclared = false },
  'wrong login generation': s => { s.login.loginGeneration = Symbol() },
  'previous binding': s => { s.binding.loginGeneration = Symbol() },
  'previous proof': s => { s.evidence.loginGeneration = Symbol() },
  'unverified hardware': s => { s.evidence.hardwareConnectionVerified = 'not-probed' },
  'old reservation hold': s => { s.evidence.reservationGate = 'fixed-denial' },
  'old scope hold': s => { s.evidence.writeScopeGate = 'fixed-denial' },
  'aggregate only': s => { s.evidence = { ...gates, manufacturerAuthenticated: true } },
  'async value': s => { s.evidence = Promise.resolve(s.evidence) }
}
for (const [name, change] of Object.entries(changes)) denied(name, change)

const duringLookup = {
  'login replaced': s => { s.login.loginGeneration = Symbol() },
  'employee changed': s => { s.login.identity.actorId++ },
  'binding withdrawn': s => { s.binding = undefined },
  'login withdrawn': s => { s.login = undefined },
  'lease retired': s => { s.employee.active = false },
  'lease advanced': s => { s.employee.epoch++ },
  'issuer changed': s => { s.binding.localIssuerId++ },
  'device changed': s => { s.binding.localDeviceId++ },
  'binding lifetime changed': s => { s.binding.expiresAt++ },
  'login lifetime changed': s => { s.login.authenticationExpiresAt++ }
}
for (const [name, during] of Object.entries(duringLookup)) {
  denied(name + ' during query', () => {}, { during })
}
for (const end of [now - 1, Number.NaN, now + 60000]) {
  denied('clock ' + end, () => {}, { end })
}
for (const key of Object.keys(identity)) {
  test('missing subject ' + key, () => {
    const partial = { ...identity }
    delete partial[key]
    assert.throws(() => adapter(fresh())(partial), deniedError)
  })
}
test('provider exception is not exposed', () => {
  const read = adapter(fresh(), { during() { throw Error('private fixture error') } })
  assert.throws(() => read(identity), deniedError)
})
for (const [name, origin] of [
  ['missing', undefined], ['mutable', { ...original() }],
  ['changed device', Object.freeze({ ...original(), localDeviceId: 8 })],
  ['changed issuer', Object.freeze({ ...original(), localIssuerId: 8 })]
]) denied(name + ' origin', () => {}, { origin })
for (const field of ['loginGeneration', 'localIssuerId', 'localDeviceId', 'leaseEpoch', 'expiresAt']) {
  test('coherent replacement of ' + field + ' is refused', () => {
    const s = fresh()
    const read = adapter(s)
    read(identity)
    const value = field === 'loginGeneration' ? Symbol() : s.binding[field] + 1
    if (field === 'loginGeneration') s.login.loginGeneration = value
    if (field === 'leaseEpoch') s.login.authenticationLeaseEpoch = s.employee.epoch = value
    s.binding[field] = s.evidence[field] = value
    assert.throws(() => read(identity), deniedError)
  })
}
test('changes to login lifetime are refused', () => {
  const s = fresh()
  const read = adapter(s)
  read(identity)
  s.login.authenticationExpiresAt++
  assert.throws(() => read(identity), deniedError)
})
test('withdrawal cannot be reversed for an already offered preview', () => {
  const s = fresh()
  const read = adapter(s)
  read(identity)
  s.evidence.hardwareConnectionVerified = false
  assert.throws(() => read(identity), deniedError)
  s.evidence.hardwareConnectionVerified = true
  assert.throws(() => read(identity), deniedError)
})
test('a fresh observation cannot extend the original preparation lifetime', () => {
  const s = fresh()
  const read = adapter(s)
  read(identity)
  s.evidence.observedAt = now
  s.evidence.expiresAt++
  assert.equal(read(identity).writeScopeGate, true)
  s.binding.expiresAt++
  assert.throws(() => read(identity), deniedError)
})
assert.equal(passed, 100)
console.log(passed, 'passed. Synthetic readiness only. No actual employee, manufacturer, device or database.')
