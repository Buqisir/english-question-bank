#!/usr/bin/env node
// Health check S2 / S7 / B7 (2026-12-09): login budgets, the hash-slot cap,
// the security event counter and expired-session purge, as pure units.
// The HTTP side (429 on the real route, S11 timing) is in verify-auth-gate.mjs.
import { DatabaseSync } from 'node:sqlite'

import { createLoginThrottle, loginSourceAddress } from '../server/auth/loginThrottle.mjs'
import { createSecurityEventCounter } from '../server/securityEvents.mjs'
import { createSession, ensureAuthDatabaseShape, purgeExpiredSessions } from '../server/auth/auth.mjs'

let passed = 0
let failed = 0
function assert(name, condition, details = '') {
  if (condition) {
    passed += 1
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`)
  }
}

// --- source address
const viaCaddy = { socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.9' } }
assert('source: right-most X-Forwarded-For hop behind loopback', loginSourceAddress(viaCaddy) === '203.0.113.9')
assert('source: loopback without the header has no source budget', loginSourceAddress({ socket: { remoteAddress: '::1' }, headers: {} }) === null)
assert(
  'source: a non-loopback peer cannot choose its address with the header',
  loginSourceAddress({ socket: { remoteAddress: '198.51.100.2' }, headers: { 'x-forwarded-for': '1.1.1.1' } }) === '198.51.100.2',
)

// --- budgets
let clock = 0
const now = () => clock
{
  const throttle = createLoginThrottle({ now, perSourceAttempts: 3, perAccountFailures: 2, globalFailures: 100 })
  for (let i = 0; i < 3; i += 1) throttle.admit({ source: 'a', username: `u${i}` })
  const blocked = throttle.admit({ source: 'a', username: 'fresh' })
  assert('per-source: the fourth attempt in the window is refused', blocked?.reason === 'source', JSON.stringify(blocked))
  assert('per-source: another source is unaffected', throttle.admit({ source: 'b', username: 'fresh' }) === null)
  clock += 15 * 60_000
  assert('per-source: the window expires', throttle.admit({ source: 'a', username: 'fresh' }) === null)
}
{
  clock = 0
  const throttle = createLoginThrottle({ now, perSourceAttempts: 100, perAccountFailures: 2, globalFailures: 100 })
  throttle.recordFailure({ username: 'Teacher' })
  throttle.recordFailure({ username: 'teacher' })
  const blocked = throttle.admit({ source: 'c', username: 'TEACHER' })
  assert('per-account: failures count case-insensitively from any source', blocked?.reason === 'account', JSON.stringify(blocked))
  assert('per-account: retry-after is within the window', blocked && blocked.retryAfterMs > 0 && blocked.retryAfterMs <= 15 * 60_000)
  const other = createLoginThrottle({ now, perAccountFailures: 2 })
  other.recordFailure({ username: 'x' })
  other.recordSuccess({ username: 'x' })
  other.recordFailure({ username: 'x' })
  assert('per-account: a success clears the failure count', other.admit({ source: null, username: 'x' }) === null)
}
{
  clock = 0
  const throttle = createLoginThrottle({ now, perSourceAttempts: 100, perAccountFailures: 100, globalFailures: 3 })
  for (const name of ['a', 'b', 'c']) throttle.recordFailure({ username: name })
  assert('global: failures across accounts trip the site budget', throttle.admit({ source: null, username: 'd' })?.reason === 'global')
}

// --- hash slots
{
  const throttle = createLoginThrottle({ maxConcurrentHashes: 1, maxQueuedHashes: 1 })
  let release
  const first = throttle.withHashSlot(() => new Promise(resolve => { release = resolve }))
  let secondRan = false
  const second = throttle.withHashSlot(async () => { secondRan = true; return 'second' })
  let busyCode = null
  await throttle.withHashSlot(async () => 'third').catch(error => { busyCode = error.code })
  assert('hash slots: a full wait line answers LOGIN_BUSY at once', busyCode === 'LOGIN_BUSY')
  assert('hash slots: the queued hash waits for a free slot', secondRan === false)
  release('first')
  assert('hash slots: queued work runs after the slot frees', (await first) === 'first' && (await second) === 'second' && secondRan)
}

// --- security counter (S7)
{
  const lines = []
  const counter = createSecurityEventCounter({ log: (ev, fields) => lines.push({ ev, fields }) })
  assert('security counter: nothing to flush writes nothing', counter.flush() === null && lines.length === 0)
  counter.noteResponseStatus(401)
  counter.noteResponseStatus(401)
  counter.noteResponseStatus(403)
  counter.noteResponseStatus(200)
  counter.note('login-failed')
  counter.note('username=alice')
  const fields = counter.flush()
  assert(
    'security counter: aggregates counts only',
    lines.length === 1 && lines[0].ev === 'security-counts'
      && fields.unauthenticated === 2 && fields.forbidden === 1 && fields['login-failed'] === 1
      && Object.keys(fields).sort().join() === ['forbidden', 'login-failed', 'unauthenticated', 'windowMs'].join(),
    JSON.stringify(fields),
  )
  assert('security counter: resets after a flush', counter.flush() === null)
}

// --- expired session purge (B7)
{
  const db = new DatabaseSync(':memory:')
  ensureAuthDatabaseShape(db)
  db.prepare("INSERT INTO users (id, username, password_hash, created_at, updated_at) VALUES ('u', 'u', 'x', 'now', 'now')").run()
  const live = createSession(db, 'u')
  const insert = db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, 'u', '2020-01-01T00:00:00.000Z', ?)")
  for (let i = 0; i < 5; i += 1) insert.run(`expired-${i}`, '2020-01-02T00:00:00.000Z')
  const firstBatch = purgeExpiredSessions(db, { limit: 3 })
  const secondBatch = purgeExpiredSessions(db, { limit: 3 })
  const remaining = db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n
  assert('session purge: works in bounded batches', firstBatch === 3 && secondBatch === 2, `${firstBatch}/${secondBatch}`)
  assert('session purge: keeps the live session', remaining === 1 && typeof live === 'string')
  db.close()
}

console.log(`\nLogin throttle verify ${failed ? 'FAILED' : 'passed'}: ${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
