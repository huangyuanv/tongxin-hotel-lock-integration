// Display-only controls and refusal checks on the synthetic application fixture.
// No host, device, real login or production read/write endpoint is opened.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'

const names = ['A', 'B', 'login', 'lease-login', 'B-relogin', 'late-expiry', 'preview-expired']
const modes = names.map(name => 'window-' + name)

// Serve two known test assets at a one-run loopback address. Never pass a
// browser-supplied URL or any of its headers on to the fixture.
async function openPage() {
  const prefix = '/' + randomUUID() + '/'
  const js = '../R1422/local/local-only-R538/候选只读副本/web/software-connection.js'
  const source = readFileSync(new URL(js, import.meta.url), 'utf8')
  const html = readFileSync(new URL('./display.html', import.meta.url), 'utf8')
    .replace('const linkedCases=null', 'const linkedCases=' + JSON.stringify(modes))
  assert.ok(html.includes('./client.js') && html.includes('window-B'))
  let origin, step, opened = false
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const send = (type, data) => {
      res.setHeader('Content-Type', type + '; charset=utf-8')
      res.end(data)
    }
    try {
      assert.equal(req.headers.host, new URL(origin).host)
      if (req.method === 'GET' && req.url === prefix && !opened) {
        opened = true
        return send('text/html', html)
      }
      assert.ok(opened)
      if (req.method === 'GET' && req.url === prefix + 'client.js') {
        return send('text/javascript', source)
      }
      assert.equal(req.method, 'POST')
      assert.equal(req.url, prefix + 'action')
      assert.equal(req.headers.origin, origin)
      assert.equal(req.headers['content-type'], 'application/json')
      let data = ''
      for await (const chunk of req) {
        data += chunk
        assert.ok(data.length <= 4096)
      }
      const msg = JSON.parse(data)
      assert.equal(msg.tag, step?.tag)
      assert.ok(step && !step.busy)
      const active = step
      active.busy = true
      try {
        if (msg.end) {
          assert.equal(msg.failed, false)
          step = undefined
          send('application/json', '{"done":true}')
          active.done.resolve()
        } else {
          const response = await active.post(msg.path, msg.body)
          send('application/json', JSON.stringify(response))
        }
      } catch (e) {
        active.done.reject(e)
        throw e
      } finally {
        active.busy = false
      }
    } catch {
      res.writeHead(400)
      res.end()
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  origin = 'http://127.0.0.1:' + server.address().port
  console.log('Open once within 120s: ' + origin + prefix)
  return {
    async drive(tag, post) {
      const done = Promise.withResolvers()
      const timer = setTimeout(() => done.reject(Error('display-test-timeout')), 120000)
      step = { tag, post, done, busy: false }
      try { await done.promise } finally { clearTimeout(timer) }
    },
    close() {
      server.close()
      server.closeAllConnections()
    }
  }
}

export async function checkDisplay({ now, employee, board, card, evidenceConfirm,
  pinPreparationLease, syntheticLogin, scenario }) {
  const originalClock = Date.now
  const page = await openPage()
  let passed = 0, time = now
  Date.now = () => time
  try {
    for (const entry of ['checkin', 'room']) {
      for (const name of names) {
        time = now
        const expired = name === 'B' || name === 'B-relogin'
        const mode = expired ? 'hardware expired' : 'synthetic control'
        const tag = entry + '/window-' + name
        await scenario(entry, mode, true, async ({ state, observer, call, epoch }) => {
          const renew = (invalidate, advance = false) => {
            const prior = state.login
            const pin = login => pinPreparationLease(login, employee, observer.current, Date.now, () => true)
            const old = pin(prior)
            old()
            if (advance) {
              time = now + 60001
              assert.ok(Date.parse(preview.confirmationDeadline) < time)
              assert.throws(old)
            }
            prior.authenticated = false
            if (invalidate) observer.invalidate()
            assert.throws(old)
            // A fresh synthetic context for this employee, never extend the old one.
            state.login = { ...syntheticLogin(epoch()), authenticationExpiresAt: time + 60000 }
            assert.notEqual(prior.loginGeneration, state.login.loginGeneration)
            pin(state.login)()
            state.binding = Object.freeze({ ...state.binding, leaseEpoch: epoch(),
              loginGeneration: state.login.loginGeneration, expiresAt: time + 60000 })
            state.evidence = { ...state.evidence, ...state.binding, observedAt: time - 1 }
            assert.throws(old)
          }

          let preview
          const paths = [board + 'rooms']
          if (entry === 'checkin') paths.push(board + 'transition', board + 'rooms')
          paths.push(card + 'evidence-preview')
          const checkOld = !expired && name !== 'A'
          if (checkOld) paths.push(card + 'evidence-confirm')
          await page.drive(tag, async (path, body) => {
            assert.ok(paths.length)
            const expected = paths.shift()
            assert.equal(path, expected)
            if (expected === card + 'evidence-confirm') {
              assert.deepEqual(body, evidenceConfirm(preview))
              if (name === 'login') renew(false)
              else if (name === 'lease-login') renew(true)
              else if (name === 'preview-expired') renew(true, true)
              else if (name === 'late-expiry') state.evidence.expiresAt = time
              else assert.fail('unexpected confirmation')
            }
            const response = await call(expected, body)
            if (expected === board + 'transition') state.login = syntheticLogin(epoch())
            if (expected === card + 'evidence-preview') {
              assert.equal(response.status, 200)
              preview = response.body
              assert.equal(preview.executionEnabled, !expired)
              assert.deepEqual(state.evidence, { ...state.binding, observedAt: now - 1,
                expiresAt: expired ? now : now + 60000, bindingOnly: false, hostConfigured: true,
                physicalExecutionConfigured: true, hardwareConnectionVerified: true,
                cardExecutionEnabled: true, automaticCardActions: false, reservationGate: true,
                writeScopeGate: true, prewriteBlock: null })
            }
            if (expected === card + 'evidence-confirm') assert.equal(response.status, 403)
            return response
          })
          assert.deepEqual(paths, [])

          // Isolated refusal check on a previously unavailable preview. No write route.
          const extra = name === 'B-relogin' || name === 'late-expiry'
          if (extra) {
            renew(true)
            assert.ok(state.evidence.expiresAt > time)
            const denied = await call(card + 'evidence-confirm', evidenceConfirm(preview))
            assert.equal(denied.status, 403)
          }
          assert.equal(state.saves, Number(entry === 'checkin'))
          assert.deepEqual(state.audit, [])
          assert.equal(Object.values(state.count).join(''), '1000000')
          console.log('PASS', tag, 'preview=200', 'offered=' + preview.executionEnabled,
            'UI-confirm=' + (checkOld ? '403' : 'none'), 'isolated-confirm=' + (extra ? '403' : 'none'),
            'saves=' + state.saves, Object.values(state.count).join('/'))
          passed++
        })
      }
    }
    assert.equal(passed, 14)
    console.log(passed, 'passed. Display and refusal only. No host, card, device, vendor or database calls.')
  } finally {
    Date.now = originalClock
    page.close()
  }
}
