#!/usr/bin/env node
// 体检 B2/S7/D7 (2026-12-09): the in-process alert watcher.
//
// Fake clock, fake statfs and a fake fetch; real observeRequest and a real
// HTTP server feed the request counters. Checks: disabled without targets,
// green heartbeat while quiet, each rule fires once and re-notifies only after
// 2 h, recovery note + green ping, what leaves the host is aggregate only, and
// a failed delivery logs no secret.
//
// Run: node scripts/verify-alert-watcher.mjs

import { createServer, request as httpRequest } from 'node:http'
import { captureLogLines, observeRequest, setRequestRoute } from '../server/observability.mjs'
import {
  alertTargetsFromEnv, diskStatus, diskTargets, evaluateRules, DEFAULT_THRESHOLDS, startAlertWatcher,
} from '../server/monitoring/alertWatcher.mjs'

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

const HEARTBEAT = 'https://uptime.example.test/api/v1/heartbeat/SECRET-TOKEN'
const TOPIC = 'eqb-secret-topic'
const env = { EQB_ALERT_HEARTBEAT_URL: HEARTBEAT, EQB_ALERT_NTFY_TOPIC: TOPIC }
const MIN = 60_000
const GB = 1e9

function fakeFetch() {
  const calls = []
  let failWith = null
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: String(init.body || ''), contentType: init.headers['content-type'] })
    if (failWith) throw failWith
    return { ok: true, status: 200 }
  }
  return { calls, fetchImpl, fail: error => { failWith = error } }
}

function fakeDisk({ totalGb = 100, usedGb = 40 } = {}) {
  const state = { totalGb, usedGb }
  const statfsImpl = () => ({
    bsize: 1, blocks: state.totalGb * GB, bfree: (state.totalGb - state.usedGb) * GB, bavail: (state.totalGb - state.usedGb) * GB,
  })
  return { state, statfsImpl }
}

const devices = { '/sys': 1, '/sys/db': 1, '/paper': 2 }
const statImpl = dir => {
  if (!(dir in devices)) throw new Error('ENOENT')
  return { dev: devices[dir] }
}

// --- A. configuration ----------------------------------------------------------
assert('A. no targets -> disabled', alertTargetsFromEnv({}) === null)
assert('A. a non-https heartbeat and a bad topic are ignored',
  alertTargetsFromEnv({ EQB_ALERT_HEARTBEAT_URL: 'http://x', EQB_ALERT_NTFY_TOPIC: 'a b' }) === null)
assert('A. https heartbeat + topic accepted', JSON.stringify(alertTargetsFromEnv(env))
  === JSON.stringify({ heartbeatUrl: HEARTBEAT, ntfyServer: 'https://ntfy.sh', ntfyTopic: TOPIC }))
{
  const lines = []
  const restore = captureLogLines(line => lines.push(line))
  const watcher = startAlertWatcher({ env: {}, dirs: [], autoStart: false })
  restore()
  assert('A. disabled watcher says so once and has no snapshot', watcher.snapshot() === null
    && lines.length === 1 && lines[0].includes('"state":"disabled"'), lines.join('\n'))
}
const labels = diskTargets([{ label: '系统盘', dir: '/sys' }, { label: '同一块盘', dir: '/sys/db' },
  { label: '试卷盘', dir: '/paper' }, { label: '不存在', dir: '/missing' }], statImpl).map(disk => disk.label)
assert('A. disks de-duplicated by device, missing dirs skipped', JSON.stringify(labels) === JSON.stringify(['系统盘', '试卷盘']), labels.join(','))

// --- B. pure rules -------------------------------------------------------------
const bucket = fields => ({ conflicts: 0, serverErrors: 0, loginFailures: 0, authDenied: 0, rateLimited: 0, stallMs: 0, stallMaxMs: 0, ...fields })
const quiet = evaluateRules({ buckets: [bucket({ conflicts: 4, serverErrors: 9, stallMs: 59_000, stallMaxMs: 999 })], disks: [], thresholds: DEFAULT_THRESHOLDS })
assert('B. just below every line -> no breach', quiet.length === 0, JSON.stringify(quiet))
const loud = evaluateRules({
  buckets: [bucket({ conflicts: 5, serverErrors: 10, loginFailures: 30, authDenied: 200, rateLimited: 50, stallMs: 60_000, stallMaxMs: 30_000 })],
  disks: [{ label: '系统盘', usedPct: 91, freeGb: 6 }, { label: '试卷盘', usedPct: 80, freeGb: 20, daysToFull: 1.5, growthGbPerDay: 13, growthSpanH: 4 }],
  thresholds: DEFAULT_THRESHOLDS,
})
assert('B. every rule fires at its line', JSON.stringify(loud.map(breach => breach.key)) === JSON.stringify([
  'auth-denied', 'conflicts', 'disk-growth:试卷盘', 'disk:系统盘', 'disk:试卷盘', 'login-failures', 'rate-limited', 'server-errors', 'stalls']),
loud.map(breach => breach.key).join(','))
assert('B. urgency: disk >= 90%, full within 2 days, stall >= 30 s', ['disk:系统盘', 'disk-growth:试卷盘', 'stalls']
  .every(key => loud.find(breach => breach.key === key)?.urgent) && !loud.find(breach => breach.key === 'disk:试卷盘').urgent)
{
  const long = evaluateRules({ buckets: [bucket({ stallMs: 1_200, stallMaxMs: 1_200 })], disks: [], thresholds: DEFAULT_THRESHOLDS,
    conditions: [{ key: 'otter-wal', text: '词典库 WAL 312 MB', urgent: false }] })
  assert('B. one stall over 1 s and a component condition each fire (not urgent)', JSON.stringify(long.map(breach => [breach.key, breach.urgent]))
    === JSON.stringify([['component:otter-wal', false], ['stall-long', false]]), JSON.stringify(long))
  assert('B. stall-long is a notice, component conditions are incidents', long.find(breach => breach.key === 'stall-long').notice === true
    && !long.find(breach => breach.key === 'component:otter-wal').notice)
}
assert('B. 15-minute windows ignore older buckets', evaluateRules({
  buckets: [bucket({ conflicts: 5 }), ...Array.from({ length: 15 }, () => bucket({}))], disks: [], thresholds: DEFAULT_THRESHOLDS,
}).length === 0)
{
  const history = [
    { at: 0, totalBytes: 100 * GB, usedBytes: 80 * GB, freeBytes: 20 * GB },
    { at: 4 * 60 * MIN, totalBytes: 100 * GB, usedBytes: 82 * GB, freeBytes: 18 * GB },
  ]
  const status = diskStatus('试卷盘', history)
  assert('B. growth: +2 GB in 4 h -> 12 GB/day, 18 GB free -> 1.5 days', status.daysToFull === 1.5 && status.growthGbPerDay === 12 && status.usedPct === 82,
    JSON.stringify(status))
  assert('B. growth needs at least 3 h of samples', diskStatus('x', [history[0], { ...history[1], at: 2 * 60 * MIN }]).daysToFull === undefined)
}

// --- C. watcher end to end -------------------------------------------------------
const fetch = fakeFetch()
const disk = fakeDisk()
let clock = 1_000_000
const lines = []
const restoreLogs = captureLogLines(line => lines.push(line))
const watcher = startAlertWatcher({
  env, dirs: [{ label: '系统盘', dir: '/sys' }], fetchImpl: fetch.fetchImpl, statfsImpl: disk.statfsImpl, statImpl,
  now: () => clock, autoStart: false,
})

const server = createServer((request, response) => observeRequest(request, response, () => {
  const url = new URL(request.url, 'http://x')
  setRequestRoute(url.pathname === '/api/auth/login' ? '/api/auth/login' : '/api/thing/:p')
  response.statusCode = Number(url.searchParams.get('status'))
  response.end('x')
}))
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const hit = (status, pathname = '/api/thing/paper-123') => new Promise((resolve, reject) => {
  const request = httpRequest({ port, path: `${pathname}?status=${status}&token=abc`, headers: { cookie: 'eqb_session=SESSIONCOOKIE' } }, response => {
    response.resume()
    response.on('end', resolve)
  })
  request.on('error', reject)
  request.end()
})
const tick = async () => { await watcher.tick(); clock += MIN }

await tick()
assert('C. quiet tick pings the heartbeat green (empty POST to the bare URL)', fetch.calls.length === 1
  && fetch.calls[0].url === HEARTBEAT && fetch.calls[0].body === '', JSON.stringify(fetch.calls))

for (let index = 0; index < 5; index += 1) await hit(409)
await hit(401, '/api/auth/login')
await hit(403)
fetch.calls.length = 0
await tick()
const snapshotAfterConflicts = watcher.snapshot()
const failCall = fetch.calls.find(call => call.url === `${HEARTBEAT}/fail`)
const ntfyCall = fetch.calls.find(call => call.url === 'https://ntfy.sh')
assert('C. five 409s -> /fail to the heartbeat and one ntfy push, no green ping', fetch.calls.length === 2 && failCall && ntfyCall,
  JSON.stringify(fetch.calls))
const ntfyBody = JSON.parse(ntfyCall?.body || '{}')
assert('C. ntfy JSON carries topic, Chinese title, priority 4 and the count', ntfyBody.topic === TOPIC && ntfyBody.priority === 4
  && /EQB 告警/.test(ntfyBody.title) && /5 次 409/.test(ntfyBody.message), ntfyCall?.body)
assert('C. login 401 counts as a login failure, other 403 as auth denied', snapshotAfterConflicts.buckets.some(entry => entry.loginFailures === 1 && entry.authDenied === 1),
  JSON.stringify(snapshotAfterConflicts.buckets))
const outbound = fetch.calls.map(call => call.body).join('\n')
assert('C. what leaves the host has no path, paper id, token, cookie or route', !/paper-123|token|abc|SESSIONCOOKIE|\/api\//.test(outbound), outbound)

fetch.calls.length = 0
for (let index = 0; index < 100; index += 1) await tick()
assert('C. a breach still inside its 15-min window does not re-notify; after it clears: recovery + green ping',
  fetch.calls.filter(call => call.url.endsWith('/fail')).length === 0
  && fetch.calls.some(call => call.url === 'https://ntfy.sh' && /已恢复/.test(JSON.parse(call.body).title))
  && fetch.calls.filter(call => call.url === HEARTBEAT).length >= 80, `${fetch.calls.length} calls`)

disk.state.usedGb = 85
clock += 5 * MIN
fetch.calls.length = 0
await tick()
assert('C. disk at 85% -> one alert', fetch.calls.some(call => call.url.endsWith('/fail') && /系统盘已用 85%/.test(call.body)), JSON.stringify(fetch.calls))
fetch.calls.length = 0
for (let index = 0; index < 60; index += 1) await tick()
assert('C. persisting breach is not repeated within 2 h and sends no green ping', fetch.calls.length === 0, `${fetch.calls.length} calls`)
for (let index = 0; index < 61; index += 1) await tick()
// (The 40 -> 85 GB jump also trips the growth rule, a new breach of its own.)
assert('C. persisting breach re-notifies after 2 h', fetch.calls.some(call => call.url.endsWith('/fail') && /系统盘已用 85%/.test(call.body)),
  JSON.stringify(fetch.calls))
disk.state.usedGb = 92
clock += 5 * MIN
fetch.calls.length = 0
await tick()
assert('C. escalation to urgent notifies at once with priority 5', fetch.calls.some(call => call.url === 'https://ntfy.sh' && JSON.parse(call.body).priority === 5),
  JSON.stringify(fetch.calls))

disk.state.usedGb = 40
clock += 5 * MIN
fetch.calls.length = 0
lines.length = 0
fetch.fail(Object.assign(new Error(`connect ECONNREFUSED ${HEARTBEAT}`), { code: 'ECONNREFUSED' }))
await tick()
const deliveryErrors = lines.filter(line => line.includes('alert-delivery-failed'))
assert('C. failed delivery is logged by target and code, never with the URL or topic', deliveryErrors.length >= 1
  && deliveryErrors.every(line => !line.includes('SECRET-TOKEN') && !line.includes(TOPIC) && line.includes('ECONNREFUSED')), deliveryErrors.join('\n'))
assert('C. alert lines in the server log name rules only', lines.some(line => line.includes('"ev":"alert"') && line.includes('"state":"resolved"')), lines.join('\n'))

disk.state.usedGb = 86
clock += 5 * MIN
await tick()
fetch.fail(null)
fetch.calls.length = 0
await tick()
assert('C. a breach whose delivery failed everywhere is sent again the next minute', fetch.calls.some(call => call.url.endsWith('/fail') && /系统盘已用 86%/.test(call.body)),
  JSON.stringify(fetch.calls))

{
  // One stall over 1 s: an ntfy notice (no incident), at most once per 2 h. A component condition opens an incident.
  const { startEventLoopMonitor, setHealthCondition } = await import('../server/observability.mjs')
  disk.state.usedGb = 40
  for (let index = 0; index < 20; index += 1) await tick()
  const stopMonitor = startEventLoopMonitor({ thresholdMs: 200, intervalMs: 20 })
  await new Promise(resolve => setTimeout(resolve, 60))
  const until = performance.now() + 1_100
  while (performance.now() < until) { /* hold the event loop */ }
  await new Promise(resolve => setTimeout(resolve, 60))
  stopMonitor()
  fetch.calls.length = 0
  await tick()
  const notices = fetch.calls.filter(call => call.url === 'https://ntfy.sh' && JSON.parse(call.body).title === 'EQB 提醒')
  assert('C. a 1 s stall sends one ntfy notice and no /fail', notices.length === 1 && /卡了 1\.\d 秒/.test(JSON.parse(notices[0].body).message)
    && !fetch.calls.some(call => call.url.endsWith('/fail')), JSON.stringify(fetch.calls))
  fetch.calls.length = 0
  for (let index = 0; index < 10; index += 1) await tick()
  assert('C. the notice is not repeated and the heartbeat stays green', !fetch.calls.some(call => call.url === 'https://ntfy.sh')
    && fetch.calls.some(call => call.url === HEARTBEAT), JSON.stringify(fetch.calls))
  setHealthCondition('otter-wal', { text: '词典库 WAL：300 MB（线 256 MB）' })
  fetch.calls.length = 0
  await tick()
  assert('C. a component condition opens an incident with its text', fetch.calls.some(call => call.url.endsWith('/fail') && /词典库 WAL/.test(call.body)),
    JSON.stringify(fetch.calls))
  setHealthCondition('otter-wal', null)
  fetch.calls.length = 0
  await tick()
  assert('C. clearing it recovers', fetch.calls.some(call => call.url === 'https://ntfy.sh' && /component:otter-wal/.test(JSON.parse(call.body).message)),
    JSON.stringify(fetch.calls))
}

const unsubscribe = (await import('../server/observability.mjs')).onRequestFinished(() => { throw new Error('listener boom') })
lines.length = 0
await hit(200)
unsubscribe()
assert('C. a throwing listener does not stop the request log line', lines.some(line => line.includes('"ev":"req"') && line.includes('"status":200')), lines.join('\n'))

watcher.stop()
restoreLogs()
server.close()

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
