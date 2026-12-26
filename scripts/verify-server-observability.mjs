#!/usr/bin/env node
// BUB-323: server logs, deep health check and restart behavior.
//
// Part 1 (in-process): route templates, the request log line (and that it
// never carries cookies, tokens, query strings or bodies), event loop stall
// attribution, the shared transient-error classification, and the deep
// health check's Chromium states with a real Chromium killed mid-life
// (skipped, and reported as SKIP, when no Chromium can be launched).
// Part 2 (spawned server/api.mjs on temp databases): request id header and
// log line, 500 with the original error in the server log, keep-alive
// timeouts, and SIGTERM letting an in-flight request finish before a clean
// exit that the log attributes to the signal.
//
// Run: node scripts/verify-server-observability.mjs

import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { checkDataRoots } from './lib/checkDataRoots.mjs'
import {
  captureLogLines, enterBackgroundStage, observeRequest, onLoopStall, runNamed, routeTemplate, setRequestRoute, startEventLoopMonitor,
} from '../server/observability.mjs'
import { transientErrorResponse } from '../server/renderErrors.mjs'
import { createHealthRoutes } from '../server/healthRoutes.mjs'
import { chromiumPoolStatus, closeChromiumPool, withChromiumPage } from '../server/draft-paper/chromiumPool.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
let failed = 0
let skipped = 0
function assert(name, condition, details = '') {
  if (condition) {
    passed += 1
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`)
  }
}
function skip(name, reason) {
  skipped += 1
  console.log(`SKIP ${name}: ${reason}`)
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const parse = line => { try { return JSON.parse(line) } catch { return null } }

// --- A. route templates ------------------------------------------------------
for (const [pattern, expected] of [
  [/^\/api\/health$/, '/api/health'],
  [/^\/api\/draft-papers\/([^/]+)\/items$/, '/api/draft-papers/:p/items'],
  [/^\/api\/exports\/print-(html|pdf)$/, '/api/exports/print-:p'],
  [/^\/api\/(?:import-agent-reviews|import-review-preview)\/revisions\/([^/]+)\/pdf$/, '/api/:p/revisions/:p/pdf'],
  [/^\/api\/x\/[^/]+$/, '/api/x/:p'],
]) {
  assert(`A. routeTemplate ${pattern.source} -> ${expected}`, routeTemplate(pattern) === expected, routeTemplate(pattern))
}

// --- B0. library code stays off stdout unless the API server turned logs on ---
{
  const written = []
  const realWrite = process.stdout.write
  process.stdout.write = (chunk, ...rest) => { written.push(String(chunk)); return true }
  try {
    const { logEvent } = await import('../server/observability.mjs')
    logEvent('chromium-task', { probe: true })
  } finally {
    process.stdout.write = realWrite
  }
  assert('B0. event lines are not printed to stdout outside the API server (CLI tools parse it)',
    !written.some(chunk => chunk.includes('"probe":true')), written.join(''))
}

// --- B. request log line -------------------------------------------------------
const lines = []
const restore = captureLogLines(line => lines.push(line))
const secrets = ['SECRET_COOKIE_VALUE', 'SECRET_BEARER_TOKEN', 'SECRET_QUERY_TOKEN', 'SECRET_BODY_PASSWORD']
let stallRelease = null
const server = createServer((request, response) => {
  observeRequest(request, response, async () => {
    if (request.url.startsWith('/block')) {
      setRequestRoute('/block')
      const until = Date.now() + 1000
      while (Date.now() < until) { /* hold the event loop for one second */ }
      response.end('blocked')
      return
    }
    if (request.url.startsWith('/slow')) {
      setRequestRoute('/slow')
      response.write('part')
      await new Promise(resolve => { stallRelease = resolve })
      response.end('rest')
      return
    }
    setRequestRoute('/api/things/:p')
    let body = ''
    for await (const chunk of request) body += chunk
    response.writeHead(201, { 'content-type': 'text/plain' })
    response.end(`got ${body.length}`)
  })
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const stopMonitor = startEventLoopMonitor({ thresholdMs: 200, intervalMs: 50 })

{
  // The route is looked up only for a request that no route handled.
  let looked = 0
  const gate = createServer((request, response) => observeRequest(request, response, async () => {
    if (request.url === '/routed') setRequestRoute('/routed')
    response.statusCode = 503
    response.end()
  }, { findRoute: () => { looked += 1; if (request.url === '/boom') throw new Error('no'); return request.url === '/none' ? null : '/gated/:p' } }))
  await new Promise(resolve => gate.listen(0, '127.0.0.1', resolve))
  const seen = {}
  for (const url of ['/gated/raw-id', '/routed', '/none', '/boom']) {
    const reply = await fetch(`http://127.0.0.1:${gate.address().port}${url}`)
    await sleep(20)
    seen[url] = lines.map(parse).find(entry => entry?.reqId === reply.headers.get('x-request-id'))?.route
  }
  gate.closeAllConnections(); gate.close()
  assert('B. a request answered before the router is logged under its route template', seen['/gated/raw-id'] === '/gated/:p', JSON.stringify(seen))
  assert('B. a routed request keeps its route and costs no lookup; an unknown or failing one stays unmatched',
    seen['/routed'] === '/routed' && seen['/none'] === 'unmatched' && seen['/boom'] === 'unmatched' && looked === 3, JSON.stringify({ seen, looked }))
}

const posted = await fetch(`http://127.0.0.1:${port}/api/things/abc?token=SECRET_QUERY_TOKEN`, {
  method: 'POST',
  headers: { cookie: 'eqb_session=SECRET_COOKIE_VALUE', authorization: 'Bearer SECRET_BEARER_TOKEN' },
  body: 'password=SECRET_BODY_PASSWORD',
})
const postedText = await posted.text()
await sleep(50)
const reqLine = lines.map(parse).find(entry => entry?.ev === 'req' && entry.route === '/api/things/:p')
assert('B. one req line per request with method, route template, status, ms, bytes, reqId',
  reqLine && reqLine.method === 'POST' && reqLine.status === 201 && typeof reqLine.ms === 'number'
    && reqLine.bytes === Buffer.byteLength(postedText) && /^[0-9a-f]{12}$/.test(reqLine.reqId), JSON.stringify(reqLine))
assert('B. x-request-id header matches the logged reqId', posted.headers.get('x-request-id') === reqLine?.reqId)
assert('B. log carries no cookie, token, query string or body', !secrets.some(secret => lines.join('\n').includes(secret)))

// Aborted response: client goes away mid-body.
await new Promise((resolve) => {
  const clientRequest = httpRequest({ host: '127.0.0.1', port, path: '/slow' }, (response) => {
    response.once('data', () => { clientRequest.destroy(); setTimeout(resolve, 100) })
  })
  clientRequest.on('error', () => {})
  clientRequest.end()
})
stallRelease?.()
await sleep(50)
const abortedLine = lines.map(parse).find(entry => entry?.ev === 'req' && entry.route === '/slow')
assert('B. a response cut off by the client is logged with aborted:true', abortedLine?.aborted === true, JSON.stringify(abortedLine))

// --- C. event loop stall -------------------------------------------------------
await fetch(`http://127.0.0.1:${port}/block`).then(response => response.text())
await sleep(200)
// On a busy machine an earlier hiccup can log its own line first: take the one that names /block.
// The CPU floors below are low for the same reason: checks running beside this one take part of the loop's CPU.
const routesOf = entry => [...entry.inflight, ...entry.finishedDuringStall].map(item => item.route)
const blockStalls = lines.map(parse).filter(entry => entry?.ev === 'loop-stall')
const stall = blockStalls.find(entry => routesOf(entry).includes('/block')) ?? blockStalls[0]
const stallRoutes = stall ? routesOf(stall) : []
assert('C. a 1 s block logs one loop-stall line of ~1 s naming the blocking route',
  stall && stall.ms >= 800 && stallRoutes.includes('/block'), JSON.stringify(stall))
assert('C. the stall line says what kind of stall it was: a busy loop is CPU on the main thread, GC pauses listed',
  Array.isArray(stall?.gc) && (process.platform !== 'linux' || (stall.thread?.cpuMs >= 100 && stall.thread.majorFaults >= 0)),
  JSON.stringify({ thread: stall?.thread, gc: stall?.gc }))
stopMonitor()

// Background work (the otter reconcile) named by stage: one still running and one that blocked, then ended.
const stalledBefore = lines.length
const stalls = []
const unsubscribeStall = onLoopStall(entry => stalls.push(entry.ms))
const stopQuiet = startEventLoopMonitor({ thresholdMs: 200, logThresholdMs: 100, intervalMs: 20 })
await sleep(60)
const leaveRunning = enterBackgroundStage('otter:recompute')
const leaveBlocking = enterBackgroundStage('otter:index-paper')
const blockedUntil = performance.now() + 150
while (performance.now() < blockedUntil) { /* hold the event loop */ }
leaveBlocking()
await sleep(80)
leaveRunning()
stopQuiet()
unsubscribeStall()
const stageStall = lines.slice(stalledBefore).map(parse).find(entry => entry?.ev === 'loop-stall')
assert('C. a 150 ms stall is logged from logThresholdMs with the background stages that ran',
  stageStall && stageStall.background?.some(entry => entry.stage === 'otter:recompute')
    && stageStall.backgroundEndedDuringStall?.includes('otter:index-paper'), JSON.stringify(stageStall))
assert('C. a stage that is only open is not counted as having run', Array.isArray(stageStall?.ran) && stageStall.ran.length === 0, JSON.stringify(stageStall))
{
  // BUB-650: paper-facets held the turn (its stage was open) while the passage index blocked the loop, and was blamed.
  const { createBackgroundTurns } = await import('../server/search/backgroundTurns.mjs')
  const { runSliced } = await import('../server/search/libraryScan.mjs')
  const hold = ms => { const until = performance.now() + ms; while (performance.now() < until) { /* hold the event loop */ } }
  const from = lines.length
  const stop = startEventLoopMonitor({ thresholdMs: 200, logThresholdMs: 100, intervalMs: 20, summaryMs: 60_000 })
  await sleep(60)
  const turns = createBackgroundTurns()
  const ticket = turns.enter('paper-facets')
  await ticket.turn()
  ticket.rest()
  await ticket.turn()
  hold(15)
  const unnamed = new Promise(resolve => setImmediate(() => {
    runNamed('passage-locate-write', () => { for (let i = 0; i < 64; i += 1) readFileSync(fileURLToPath(import.meta.url)); hold(160) })
    resolve()
  }))
  await ticket.turn()
  await unnamed
  ticket.leave()
  await sleep(100)
  await runSliced((function* () { hold(150); yield 'paper' })(), { task: 'listening-rec', turns: createBackgroundTurns() })
  await sleep(100)
  stop()
  const stalled = lines.slice(from).map(parse).filter(entry => entry?.ev === 'loop-stall')
  const [first, second] = [stalled.find(entry => entry.ran?.[0]?.stage === 'passage-locate-write'), stalled.find(entry => entry.ran?.[0]?.stage === 'listening-rec')]
  assert('C. a stall names who really ran, longest first', first?.ran[0].ms >= 120 && (first.ran[1]?.ms ?? 0) < 60, JSON.stringify(stalled))
  // BUB-653: the stretch carries its own counters; `fileKb` (read calls) tells a file read from page or swap faults.
  assert('C. a named stretch has its own CPU time, faults and file reads', process.platform !== 'linux'
    || (first?.ran[0].thread?.cpuMs >= 10 && first.ran[0].thread.majorFaults >= 0 && first.ran[0].thread.fileKb >= 64 && 'swapKb' in first.thread), JSON.stringify(first))
  assert('C. a sliced build is counted by its slices', second?.ran[0].ms >= 120, JSON.stringify(stalled))
}
{
  // Every server file with a timer runs work under a name or is listed here with why it needs none. Per file: a second,
  // nameless timer in a file that already names one is not caught.
  const NO_NAME = {
    deadline: ['server/ai-providers/completionRunner.mjs', 'server/draft-paper/chromiumPool.mjs', 'server/grammar-single-blank/store.mjs', 'server/healthRoutes.mjs',
      'server/import-review/importReviewStore.mjs', 'server/import-review/reviewBuildIdentity.mjs',
      'server/import-review/runFinalizeWorker.mjs', 'server/import-review/runReviewDetailWorker.mjs', 'server/import-review/runReviewListWorker.mjs',
      'server/listening-dictation/audio.mjs', 'server/listening-notebook/shareAudio.mjs', 'server/paper-browse/paperBrowseOpen.mjs',
      'server/paper-canonical/runCanonicalValidationWorker.mjs', 'server/paper-fonts.mjs', 'server/paper-import/blobStore.mjs', 'server/paper-import/pdfUpgradePackChild.mjs',
      'server/paper-translation/scheduler.mjs', 'server/search/libraryScan.mjs', 'server/workshop/copybookPdf.mjs',
      'server/paper-dictionary/otterInsightsClient.mjs'],
    'its own thread or process': ['server/import-review/promotionSupervisor.mjs', 'server/paper-dictionary/otterWriter.mjs', 'server/search/passageLocateWriter.mjs'],
    'starts a build that takes turns, which names it': ['server/paper-dictionary/runtime.mjs', 'server/search/groupSearchIndex.mjs', 'server/search/paperFacetIndexes.mjs',
      'server/search/similarVectors.mjs', 'server/search/backgroundTurns.mjs',
      'server/question-bank/questionGroupList.mjs'],
    'reads one small file, then waits for named builds': ['server/monitoring/vectorHealth.mjs'],
    'waits, or restarts a worker thread': ['server/import-review/promotionMemoryGate.mjs', 'server/workers/supervisedWorker.mjs'],
    'writes one log line': ['server/securityEvents.mjs', 'server/observability.mjs'],
    'deletes old day files, off the thread': ['server/search/dailyJsonLog.mjs'],
    'off: api.mjs starts it without `enabled`': ['server/import-review/runReviewCompatibilityWorker.mjs'],
  }
  const listed = new Set(Object.values(NO_NAME).flat())
  const files = execFileSync('git', ['ls-files', 'server/*.mjs'], { cwd: rootDir, encoding: 'utf8' }).split('\n').filter(file => file && !file.endsWith('.test.mjs'))
  const timed = files.filter(file => /\bset(?:Interval|Timeout)\(/u.test(readFileSync(path.join(rootDir, file), 'utf8')))
  const nameless = timed.filter(file => !listed.has(file) && !/\brunNamed\(/u.test(readFileSync(path.join(rootDir, file), 'utf8')))
  assert('C. every server file with a timer names its work (runNamed) or is listed with a reason', nameless.length === 0, nameless.join(', '))
  const gone = [...listed].filter(file => !timed.includes(file))
  assert('C. the list of nameless timers has no stale entry', gone.length === 0, gone.join(', '))
}
assert('C. stall listeners (alerts) still start at thresholdMs', stalls.length === 0, JSON.stringify(stalls))
await new Promise(resolve => server.close(resolve))

// --- D. shared transient classification ---------------------------------------
const cases = [
  [Object.assign(new Error('Paper fonts did not finish loading within 30000ms'), { code: 'RENDER_TIMEOUT', renderStep: 'fonts' }), 'RENDER_TIMEOUT', 'fonts'],
  [Object.assign(new Error('renderPaginatedPaper: paged.js pagination did not complete'), { code: 'RENDER_TIMEOUT', renderStep: 'pagedjs' }), 'RENDER_TIMEOUT', 'pagedjs'],
  [Object.assign(new Error('page.setContent: Timeout 30000ms exceeded.'), { name: 'TimeoutError' }), 'RENDER_TIMEOUT', 'playwright:page.setContent'],
  [new Error('page.pdf: Target page, context or browser has been closed'), 'RENDERER_DISCONNECTED', undefined],
  [new Error('questionGroupId not found: g1'), null, undefined],
]
lines.length = 0
for (const [error, code, step] of cases) {
  const result = transientErrorResponse(error, { lane: 'verify' })
  if (!code) {
    assert(`D. ${error.message} is not transient`, result === null)
    continue
  }
  assert(`D. ${code} -> 503 + Chinese + retryable`, result?.status === 503 && result.body.code === code
    && result.body.retryable === true && /[一-鿿]/.test(result.body.error) && !result.body.error.includes(error.message))
  const logged = lines.map(parse).find(entry => entry?.ev === 'transient-error' && entry.error === error.message)
  assert(`D. ${code} keeps the original message${step ? ` and step ${step}` : ''} in the server log`,
    logged && logged.transient === code && logged.renderStep === step, JSON.stringify(logged))
}

// --- E. Chromium lifecycle and deep health ------------------------------------
function chromiumChildPids() {
  try {
    return execFileSync('ps', ['-o', 'pid=,comm=', '--ppid', String(process.pid)], { encoding: 'utf8' })
      .split('\n').map(row => row.trim().split(/\s+/)).filter(([, comm]) => /chrom/i.test(comm || '')).map(([pid]) => Number(pid))
  } catch {
    return []
  }
}
async function deepHealth() {
  const [route] = createHealthRoutes({
    openDatabase: () => ({ prepare: () => ({ get: () => ({ ok: 1 }) }), close() {} }),
    openUserDatabase: () => ({ prepare: () => ({ get: () => ({ ok: 1 }) }), close() {} }),
  })
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value } }
  let result
  await route.handle({ response, context: { sendJson(_res, status, body) { result = { status, body } } } })
  return result
}
let launched = false
lines.length = 0
try {
  await withChromiumPage(page => page.setContent('<p>ok</p>'))
  launched = true
} catch (error) {
  skip('E. Chromium lifecycle', `Chromium did not launch here (${error.code || error.message})`)
}
if (launched) {
  assert('E. launch is logged with its duration', lines.map(parse).some(entry => entry?.ev === 'chromium-launch' && entry.ms >= 0))
  const task = lines.map(parse).find(entry => entry?.ev === 'chromium-task')
  assert('E. each task logs queue wait and phases', task && task.ok === true && typeof task.queueWaitMs === 'number'
    && typeof task.renderMs === 'number', JSON.stringify(task))
  assert('E. deep health is 200 while Chromium is connected', (await deepHealth()).status === 200)
  const pids = chromiumChildPids()
  if (!pids.length) {
    skip('E. kill Chromium', 'could not find the Chromium process')
  } else {
    for (const pid of pids) process.kill(pid, 'SIGKILL')
    const deadline = Date.now() + 5000
    while (chromiumPoolStatus().state !== 'disconnected' && Date.now() < deadline) await sleep(50)
    const disconnected = lines.map(parse).find(entry => entry?.ev === 'chromium-disconnected')
    assert('E. killing Chromium logs an unexpected disconnect', disconnected?.expected === false, JSON.stringify(disconnected))
    const unhealthy = await deepHealth()
    assert('E. deep health is 503 with chromium state "disconnected" until relaunch',
      unhealthy.status === 503 && unhealthy.body.checks.chromium.state === 'disconnected', JSON.stringify(unhealthy))
    lines.length = 0
    await withChromiumPage(page => page.setContent('<p>again</p>'))
    assert('E. the next render relaunches Chromium and logs it', lines.map(parse).some(entry => entry?.ev === 'chromium-launch'))
    assert('E. deep health is 200 again after relaunch', (await deepHealth()).status === 200)
  }
  lines.length = 0
  await closeChromiumPool()
  await sleep(100)
  const closed = lines.map(parse).find(entry => entry?.ev === 'chromium-disconnected')
  assert('E. an intentional close is logged as expected', closed?.expected === true, JSON.stringify(closed))
  assert('E. deep health stays 200 after an intentional close (lazy relaunch)', (await deepHealth()).status === 200)
}
restore()

// --- G. Playwright does not close Chromium when the Node process gets SIGTERM --
// Playwright closes its browsers on SIGTERM unless told not to; the pool turns
// that off so api.mjs can let in-flight renders finish. A child process holds a
// render for 1.5 s, gets SIGTERM 0.5 s in, and must still finish it.
// Only the Node process gets the signal here. Under systemd's default
// KillMode=control-group Chromium gets its own SIGTERM too; that half needs
// KillMode=mixed in the unit and is not covered by this check.
if (launched) {
  const poolUrl = new URL('../server/draft-paper/chromiumPool.mjs', import.meta.url).href
  const childDir = mkdtempSync(path.join(tmpdir(), 'eqb-verify-sigterm-render-'))
  const childScript = path.join(childDir, 'render-child.mjs')
  writeFileSync(childScript, [
    `import { withChromiumPage, closeChromiumPool } from ${JSON.stringify(poolUrl)}`,
    "process.once('SIGTERM', () => { console.log('GOT_SIGTERM') })",
    "await withChromiumPage(page => page.setContent('<p>warm</p>'))",
    "console.log('READY')",
    'try {',
    '  const text = await withChromiumPage(async page => {',
    "    await page.setContent('<p>held</p>')",
    '    await new Promise(resolve => setTimeout(resolve, 1500))',
    '    return page.evaluate(() => document.body.textContent)',
    '  })',
    "  console.log('RENDER_OK ' + text)",
    '} catch (error) {',
    "  console.log('RENDER_FAILED ' + String(error.message).split(String.fromCharCode(10))[0])",
    '}',
    'await closeChromiumPool()',
  ].join('\n'))
  const renderChild = spawn(process.execPath, [childScript], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env })
  let renderOut = ''
  renderChild.stdout.on('data', chunk => { renderOut += chunk })
  const renderExit = new Promise(resolve => renderChild.once('exit', resolve))
  const readyBy = Date.now() + 20_000
  while (!renderOut.includes('READY') && Date.now() < readyBy) await sleep(50)
  await sleep(500)
  renderChild.kill('SIGTERM')
  await Promise.race([renderExit, sleep(15_000)])
  rmSync(childDir, { recursive: true, force: true })
  assert('G. a render in flight when only the Node process gets SIGTERM still completes',
    renderOut.includes('GOT_SIGTERM') && renderOut.includes('RENDER_OK held'),
    renderOut.split('\n').filter(line => !line.startsWith('{')).join(' | '))
}

// --- H. readiness (health check O2/B2) -----------------------------------------
{
  const root = mkdtempSync(path.join(tmpdir(), 'eqb-ready-'))
  try {
    const bankPath = path.join(root, 'bank.sqlite')
    const userPath = path.join(root, 'user.sqlite')
    const opsPath = path.join(root, 'ops.sqlite')
    const bank = new DatabaseSync(bankPath)
    bank.exec(`CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, source_asset_version INTEGER,
        visibility TEXT, is_current INTEGER, created_at TEXT);
      CREATE TABLE paper_import_runs (paper_id TEXT, asset_version INTEGER, status TEXT, publish_report_json TEXT)`)
    bank.close()
    const users = new DatabaseSync(userPath)
    users.exec('CREATE TABLE users (id TEXT)')
    users.close()
    new DatabaseSync(opsPath).close()
    const open = file => ({ readOnly = true } = {}) => new DatabaseSync(file, { readOnly })
    const manifest = { sha256: `sha256:${'a'.repeat(64)}`, byteLength: 10, mediaType: 'application/json' }
    const audio = { sha256: `sha256:${'b'.repeat(64)}`, byteLength: 20, mediaType: 'audio/mpeg' }
    const present = new Set()
    let opens = 0
    let clock = 0
    const routes = createHealthRoutes({
      openDatabase: options => { opens += 1; return open(bankPath)(options) },
      openUserDatabase: open(userPath),
      importOpsDbPath: opsPath,
      paperAssetsDir: path.join(root, 'assets'),
      blobStore: () => ({ identity: 'local', async has(file) { return present.has(file.sha256) } }),
      now: () => clock,
    })
    const route = routes.find(candidate => candidate.pattern.test('/api/health/ready'))
    const ready = async () => {
      clock += 60_000 // past the cache window unless a test says otherwise
      const response = { headers: {}, setHeader(name, value) { this.headers[name] = value } }
      let result
      await route.handle({ response, context: { sendJson(_res, status, body) { result = { status, body } } } })
      return { ...result, headers: response.headers }
    }
    let result = await ready()
    assert('H. ready is 503 while the user database has no users (bootstrap-open login)',
      result.status === 503 && result.body.ok === false && result.body.checks.authEnforced === false, JSON.stringify(result.body))
    const usersWrite = new DatabaseSync(userPath)
    usersWrite.exec("INSERT INTO users VALUES ('u1')")
    usersWrite.close()
    result = await ready()
    assert('H. ready is 503 without any current publication', result.status === 503 && result.body.checks.authEnforced === true
      && result.body.checks.publishedPaper === false && result.body.checks.publicPaper === false, JSON.stringify(result.body))
    const staffOnly = new DatabaseSync(bankPath)
    staffOnly.exec("INSERT INTO canonical_paper_publications VALUES ('s1', 'v1', 1, 'staff', 1, '2026-12-08 00:00:00')")
    staffOnly.close()
    result = await ready()
    assert('H. ready is 200 when only staff (soft-published) papers are current; publicPaper is informational',
      result.status === 200 && result.body.ok === true && result.body.checks.publishedPaper === true
      && result.body.checks.publicPaper === false, JSON.stringify(result.body))
    const bankWrite = new DatabaseSync(bankPath)
    bankWrite.exec(`INSERT INTO canonical_paper_publications VALUES ('p1', 'v1', 3, 'public', 1, '2026-12-09 00:00:00');
      INSERT INTO canonical_paper_publications VALUES ('p0', 'v1', 1, 'staff', 1, '2026-12-10 00:00:00')`)
    bankWrite.prepare("INSERT INTO paper_import_runs VALUES ('p1', 3, 'published', ?)").run(JSON.stringify({
      fileStorage: { store: 'local', files: { 'products/manifest-v1.json': manifest, 'audio/listening.mp3': audio } },
    }))
    bankWrite.close()
    result = await ready()
    assert('H. ready is 503 when the newest public paper files are missing from storage',
      result.status === 503 && result.body.checks.paperFiles === false && result.body.checks.paperAudio === false, JSON.stringify(result.body))
    present.add(manifest.sha256)
    present.add(audio.sha256)
    result = await ready()
    assert('H. ready is 200 with users, three databases, and the public paper manifest and audio present',
      result.status === 200 && result.body.ok === true && result.headers['cache-control'] === 'no-store', JSON.stringify(result.body))
    assert('H. ready names checks only (no paths, paper ids or accounts)',
      !/p1|sqlite|\/|u1/u.test(JSON.stringify(result.body)), JSON.stringify(result.body))
    const before = opens
    const cachedResponse = { headers: {}, setHeader() {} }
    let cachedResult
    await route.handle({ response: cachedResponse, context: { sendJson(_res, status, body) { cachedResult = { status, body } } } })
    assert('H. a probe inside the cache window reuses the result without reopening databases',
      opens === before && cachedResult.status === 200)
    present.delete(audio.sha256)
    result = await ready()
    assert('H. missing listening audio makes ready 503', result.status === 503 && result.body.checks.paperAudio === false)
    present.add(audio.sha256)
    // Frozen PDF products are optional: a publication without a committed manifest
    // (no pdfProducts, no fileStorage) is ready; one that commits it needs the file.
    const legacy = new DatabaseSync(bankPath)
    legacy.exec(`INSERT INTO canonical_paper_publications VALUES ('p2', 'v2', 5, 'public', 1, '2026-12-11 00:00:00')`)
    legacy.close()
    result = await ready()
    assert('H. the newest public paper without committed PDF products is ready (no paperFiles check)',
      result.status === 200 && !('paperFiles' in result.body.checks), JSON.stringify(result.body))
    const committed = new DatabaseSync(bankPath)
    committed.prepare("INSERT INTO paper_import_runs VALUES ('p2', 5, 'published', ?)").run(JSON.stringify({ pdfProducts: { manifestDigest: 'x' } }))
    committed.close()
    result = await ready()
    assert('H. a pre-storage publication that commits PDF products needs its manifest beside the asset version',
      result.status === 503 && result.body.checks.paperFiles === false, JSON.stringify(result.body))
    mkdirSync(path.join(root, 'assets', 'p2', 'versions', 'v2', 'products'), { recursive: true })
    writeFileSync(path.join(root, 'assets', 'p2', 'versions', 'v2', 'products', 'manifest-v1.json'), '{}')
    result = await ready()
    assert('H. ... and is ready once that manifest exists', result.status === 200 && result.body.checks.paperFiles === true,
      JSON.stringify(result.body))
    rmSync(opsPath)
    result = await ready()
    assert('H. an unreadable import-ops database makes ready 503', result.status === 503 && result.body.checks.importOpsDb === false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

// --- F. the real server --------------------------------------------------------
const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-verify-observability-'))
const apiPort = await new Promise((resolve) => {
  const probe = createServer()
  probe.listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => resolve(free)) })
})
const child = spawn(process.execPath, ['server/api.mjs'], {
  cwd: rootDir,
  env: {
    ...process.env, ...checkDataRoots(tempRoot),
    QUESTION_BANK_DB: path.join(tempRoot, 'question-bank.sqlite'),
    USER_DATA_DB: path.join(tempRoot, 'user-data.sqlite'),
    QUESTION_BANK_API_PORT: String(apiPort),
    QUESTION_BANK_IMPORT_OPS_DB: path.join(tempRoot, 'import-ops.sqlite'),
    QUESTION_BANK_IMPORT_OPS_ROOT: path.join(tempRoot, 'import-ops-files'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let out = ''
let err = ''
child.stdout.on('data', chunk => { out += chunk })
child.stderr.on('data', chunk => { err += chunk })
const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })))
try {
  const base = `http://127.0.0.1:${apiPort}`
  const startedAt = Date.now()
  let health
  while (!health && Date.now() - startedAt < 20_000) {
    health = await fetch(`${base}/api/health`).catch(() => null)
    if (!health) await sleep(200)
  }
  assert('F. server starts', health?.status === 200)
  await sleep(100)
  const allOut = () => out.split('\n').map(parse).filter(Boolean)
  const healthId = health.headers.get('x-request-id')
  assert('F. process-start is logged', allOut().some(entry => entry.ev === 'process-start' && entry.pid === child.pid))
  assert('F. the request id from the response finds its route, status and duration in the log',
    allOut().some(entry => entry.ev === 'req' && entry.reqId === healthId && entry.route === '/api/health' && entry.status === 200 && entry.ms >= 0))
  assert('F. keep-alive outlasts Caddy\'s 2 min upstream idle timeout', health.headers.get('keep-alive') === 'timeout=130')

  // No question-bank database exists here, so this read throws inside the route: a real 500.
  const broken = await fetch(`${base}/api/draft-papers/current`)
  const brokenBody = await broken.json()
  await sleep(100)
  const errorLine = err.split('\n').map(parse).find(entry => entry?.ev === 'request-error' && entry.reqId === brokenBody.requestId)
  assert('F. a 500 carries the request id and the server log has the original error and stack',
    broken.status === 500 && errorLine && /Database not found/.test(errorLine.error) && /at /.test(errorLine.stack || ''),
    JSON.stringify(errorLine))

  // Right after a start the dictionary may still be loading (the gate answers 503 after 2 s) or be ready (the route
  // answers). Either way the line names the route, never the word asked for or the raw path.
  const early = await fetch(`${base}/api/paper-dictionary/lookup?w=SECRETWORD`, { method: 'POST', body: '{}' })
  await early.arrayBuffer()
  await sleep(100)
  const earlyLine = allOut().find(entry => entry.reqId === early.headers.get('x-request-id'))
  assert(`F. a dictionary request right after the start is logged under its route (${early.status})`,
    earlyLine?.route === '/api/paper-dictionary/lookup' && earlyLine.status === early.status && earlyLine.ms >= 0, JSON.stringify(earlyLine))

  // SIGTERM with a request in flight: it finishes, then the process exits 0.
  const socket = connect(apiPort, '127.0.0.1')
  await new Promise(resolve => socket.once('connect', resolve))
  const body = '{"username":"nobody","password":"x"}'
  let reply = ''
  socket.on('data', chunk => { reply += chunk })
  socket.write(`POST /api/auth/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body.slice(0, 5)}`)
  await sleep(200)
  child.kill('SIGTERM')
  await sleep(700)
  assert('F. after SIGTERM the process waits for the in-flight request', child.exitCode === null && child.signalCode === null)
  // A second request on the same connection, while the server is on its way out: 503 before the router.
  socket.write(`${body.slice(5)}POST /api/paper-dictionary/sense-annotations?q=SECRETWORD HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n`)
  const result = await Promise.race([exited, sleep(10_000).then(() => null)])
  assert('F. the in-flight request still got its answer', /^HTTP\/1\.1 \d{3}/.test(reply), reply.slice(0, 80))
  assert('F. then the process exits 0', result?.code === 0, JSON.stringify(result))
  const refused = allOut().find(entry => entry.ev === 'req' && entry.status === 503 && entry.route !== '/api/paper-dictionary/lookup')
  assert('F. a 503 sent before the router is logged with its method, route template and time',
    refused?.method === 'POST' && refused.route === '/api/paper-dictionary/sense-annotations' && refused.ms >= 0, JSON.stringify(refused))
  assert('F. the log never holds the raw address', !out.includes('SECRETWORD') && !err.includes('SECRETWORD'))
  const signalLine = allOut().find(entry => entry.ev === 'process-signal')
  const exitLine = allOut().find(entry => entry.ev === 'process-exit')
  assert('F. the log shows the restart came from SIGTERM (signal before exit, no crash line)',
    signalLine?.signal === 'SIGTERM' && signalLine.inflight === 1 && exitLine?.signal === 'SIGTERM'
      && !err.includes('"ev":"process-crash"'), JSON.stringify({ signalLine, exitLine }))
} finally {
  if (child.exitCode === null) child.kill('SIGKILL')
  rmSync(tempRoot, { recursive: true, force: true })
}

if (failed) {
  console.error(`\nserver observability verify FAILED: ${passed} passed, ${failed} failed, ${skipped} skipped`)
  process.exit(1)
}
console.log(`\nserver observability verify passed: ${passed} passed, 0 failed, ${skipped} skipped`)
