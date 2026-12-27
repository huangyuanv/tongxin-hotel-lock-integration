/**
 * Review draft only. No routes, network clients, or default providers.
 * The trusted service must acquire evidence outside this synchronous adapter.
 * Results may restrict confirmation, never authorize a reservation or write.
 */
type Employee = Readonly<{ hotelId: number; actorId: number; sessionId: number }>
type Subject = Readonly<Employee & { roomId: number; operationId: string }>
type Lease = Readonly<{ active: boolean; epoch: number }>
type Login = Readonly<{
  identity: Employee
  scopeDeclared: boolean
  authenticated: boolean
  loginGeneration: symbol
  authenticationLeaseEpoch: number
  authenticationExpiresAt: number
}>

type Gates = Readonly<{
  bindingOnly: boolean
  hostConfigured: boolean
  physicalExecutionConfigured: boolean
  hardwareConnectionVerified: boolean
  cardExecutionEnabled: boolean
  automaticCardActions: boolean
  reservationGate: boolean
  writeScopeGate: boolean
  prewriteBlock: string | null
}>

type Binding = Readonly<{
  identity: Subject
  localIssuerId: number
  localDeviceId: number
  loginGeneration: symbol
  leaseEpoch: number
  expiresAt: number
}>

// writeScopeGate indicates capability to check scope. The actual card must
// still pass the approved check after the employee's explicit read.
type Evidence = Readonly<Binding & Gates & { observedAt: number }>
type OriginalBinding = Readonly<{ localIssuerId: number; localDeviceId: number }>
type Pinned = Readonly<{
  identity: Subject
  loginGeneration: symbol
  epoch: number
  authenticationExpiresAt: number
  bindingEnd: number
}>
type Status = Readonly<Gates & {
  identity: Subject; manufacturerAuthenticated: boolean; originalBinding: OriginalBinding
}>

export type ReadinessSources = Readonly<{
  clock: () => number
  currentEmployeeLease: (subject: Subject) => Lease
  loginFor: (subject: Subject) => Login | undefined
  preparedBindingFor: (subject: Subject) => Binding | undefined
  executionEvidenceFor: (subject: Subject) => Evidence | undefined
}>

function requireCurrent(condition: unknown): asserts condition {
  if (condition !== true) throw Error('operation-readiness-unconfirmed')
}

const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const sameEmployee = (a: Employee, b: Employee) =>
  a.hotelId === b.hotelId && a.actorId === b.actorId && a.sessionId === b.sessionId
const sameOperation = (a: Subject, b: Subject) =>
  sameEmployee(a, b) && a.roomId === b.roomId && a.operationId === b.operationId

export function createScopedReadiness(sources: ReadinessSources):
  (subject: Subject, original: OriginalBinding) => Status {
  // One immutable object owned by the original server-side preparation. The
  // application retains it for this operation only. Never cache a grant.
  const pinned = new WeakMap<OriginalBinding, Pinned | null>()
  const { clock, currentEmployeeLease, loginFor, preparedBindingFor, executionEvidenceFor } = sources

  // TongxinCardDesk treats an exception as not ready. Do not propagate
  // private error details, device metadata, or references to the provider.
  return function issueReadinessFor(subject, original) {
    try {
      return checked(subject, original)
    } catch {
      // Withdrawal is final for this preview, including a provider error.
      if (original && typeof original === 'object') pinned.set(original, null)
      throw Error('operation-readiness-unconfirmed')
    }
  }

  function checked(subject: Subject, original: OriginalBinding): Status {
    requireCurrent(original && Object.isFrozen(original))
    const first = pinned.get(original)
    requireCurrent(first !== null)
    const { hotelId, actorId, sessionId, roomId, operationId } = subject
    requireCurrent([hotelId, actorId, sessionId, roomId].every(positive))
    requireCurrent(typeof operationId === 'string' &&
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(operationId))
    const identity = Object.freeze({ hotelId, actorId, sessionId, roomId, operationId })
    const started = clock()
    const { active, epoch } = currentEmployeeLease(identity)
    requireCurrent(positive(started) && active === true && Number.isSafeInteger(epoch) && epoch >= 0)

    const login = loginFor(identity)
    requireCurrent(login && sameEmployee(identity, login.identity) &&
      login.scopeDeclared === true && login.authenticated === true)
    const { loginGeneration, authenticationExpiresAt } = login
    requireCurrent(typeof loginGeneration === 'symbol' && login.authenticationLeaseEpoch === epoch &&
      positive(authenticationExpiresAt) && authenticationExpiresAt > started)

    // Bind hardware and readiness evidence to the ORIGINAL preparation,
    // including the generation before any subsequent login or re-selection.
    const bound = preparedBindingFor(identity)
    const matches = (value: Binding | undefined) =>
      value !== undefined && sameOperation(identity, value.identity) &&
      value.loginGeneration === loginGeneration && value.leaseEpoch === epoch
    requireCurrent(bound && matches(bound))
    const { localIssuerId, localDeviceId, expiresAt: bindingEnd } = bound
    requireCurrent(positive(localIssuerId) && positive(localDeviceId) &&
      positive(bindingEnd) && bindingEnd > started)

    requireCurrent(localIssuerId === original.localIssuerId && localDeviceId === original.localDeviceId)
    if (first) {
      requireCurrent(sameOperation(identity, first.identity) && epoch === first.epoch &&
        loginGeneration === first.loginGeneration && authenticationExpiresAt === first.authenticationExpiresAt &&
        bindingEnd === first.bindingEnd)
    }

    const state = executionEvidenceFor(identity)
    requireCurrent(state && matches(state) && state.localIssuerId === localIssuerId &&
      state.localDeviceId === localDeviceId)
    const { bindingOnly, hostConfigured, physicalExecutionConfigured, hardwareConnectionVerified,
      cardExecutionEnabled, automaticCardActions, reservationGate, writeScopeGate,
      prewriteBlock, observedAt, expiresAt } = state
    requireCurrent(bindingOnly === false && hostConfigured === true && physicalExecutionConfigured === true &&
      hardwareConnectionVerified === true && cardExecutionEnabled === true && automaticCardActions === false &&
      reservationGate === true && writeScopeGate === true && prewriteBlock === null)
    requireCurrent(positive(observedAt) && observedAt <= started && positive(expiresAt))

    // Check again before returning. Do not cache a positive result between actions.
    const live = loginFor(identity)
    const current = preparedBindingFor(identity)
    const last = currentEmployeeLease(identity)
    const end = clock()
    requireCurrent(live && sameEmployee(identity, live.identity) && live.authenticated === true &&
      live.scopeDeclared === true && live.loginGeneration === loginGeneration &&
      live.authenticationLeaseEpoch === epoch && live.authenticationExpiresAt === authenticationExpiresAt)
    requireCurrent(current && matches(current) && current.localDeviceId === localDeviceId &&
      current.localIssuerId === localIssuerId && current.expiresAt === bindingEnd)
    requireCurrent(last.active === true && last.epoch === epoch && positive(end) && end >= started &&
      end < Math.min(expiresAt, bindingEnd, authenticationExpiresAt))

    // A nested check may have invalidated the operation while reading the providers.
    requireCurrent(pinned.get(original) === first)
    if (!first) pinned.set(original, { identity, loginGeneration, epoch, authenticationExpiresAt, bindingEnd })
    return Object.freeze({ identity, originalBinding: original, bindingOnly, hostConfigured, physicalExecutionConfigured,
      manufacturerAuthenticated: live.authenticated, hardwareConnectionVerified, cardExecutionEnabled,
      automaticCardActions, reservationGate, writeScopeGate, prewriteBlock })
  }
}
