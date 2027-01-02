#!/usr/bin/env node
// BUB-554: heavy routes (PDFs, large files, paper opens) must not stall the API
// server's main thread. 2026-12-21 07:09:43 PT the answer sheet stalled it 3045 ms:
// the paper's canonical publication was validated synchronously (canonical_miss).
//
// Boots a real API on a seeded bank, twice:
//   1. setup: an owner adds one paper's groups to the current draft;
//   2. cold: a fresh process with an empty validated-consumption disk cache, so
//      every probe below opens a paper nobody opened before (each probe a
//      different paper, so one probe never warms the next).
// After the startup warmups settle, the probes run one at a time. The server's
// stdout event lines are read:
//   - `loop-stall` over 200 ms while a probe runs: a warning; FAIL when that
//     stall's main-thread CPU is also >= 150 ms (a computation on the main
//     thread, not a disk wait or the machine being busy);
//   - `canonical-sync-cold`: FAIL (a route opened a cold paper synchronously:
//     declare its papers with defineRoute canonicalTargets, see
//     server/paper-canonical/routeCanonicalTargets.mjs);
//   - `library-scan-sync`: FAIL (a request read every paper in one go: await the
//     sliced build, see server/search/libraryScan.mjs, BUB-559).
// A probe that does not answer 2xx also fails.
// The two review probes (BUB-681) each open a revision with 7 MB of stored evidence (5 MB is the largest in
// production, 8 MB the limit). Checking it on the main thread stalls 100 ms and more here, so they fail from there on.
// review-pagination passes the gates a PDF build starts with.
// draft-answer-pdf prints the 答案 booklet of a paper with 14 MB of stored source (production: 1 to 29 MB).
// Checking those bytes on the main thread stalls it about 700 ms here.
//
// Usage: node scripts/verify-heavy-routes-main-thread.mjs [--only answer-sheet,consumption] [--json OUT]
//   --save DIR keeps each probe's response body as DIR/<probe>.<pdf|json|bin>.
//   EQB_HEAVY_ROUTES_NODE_ARGS='--cpu-prof --cpu-prof-dir=DIR' profiles the API server.
//   EQB_HEAVY_ROUTES_ALLOW_RENDER_STALLS=1 reports render-pipeline stalls (no
//   canonical phase, inside a PDF render) as warnings only, until BUB-554 B moves
//   rendering into its own process.
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createImportReviewStore } from '../server/import-review/importReviewStore.mjs'
import { publishAnswerBookletPapers } from './lib/answerBookletFixture.mjs'
import { seedConfirmedCanonicalDraftFixture } from './lib/canonicalDraftE2eFixture.mjs'
import { checkDataRoots } from './lib/checkDataRoots.mjs'
import { enlargeReviewEvidence, reviewEvidenceFixture } from './lib/reviewEvidenceFixture.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const option = name => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : null
}
const ONLY = option('only')?.split(',') ?? null
const PAPER_OVERRIDES = new Map(args.flatMap((value, index) => args[index - 1] === '--paper' ? [value.split('=')] : []))
const JSON_OUT = option('json')
const SAVE_DIR = option('save') // keep each probe's response body (byte comparisons across revisions)
const STALL_WARN_MS = 200
const STALL_FAIL_CPU_MS = 150
const SETTLE_MS = Number(process.env.EQB_HEAVY_ROUTES_SETTLE_MS || 26_000)
const API_PORT = Number(process.env.EQB_HEAVY_ROUTES_API_PORT || 9963)
const BASE = `http://127.0.0.1:${API_PORT}`
const OWNER = { username: 'heavy-owner', password: 'heavy-owner-password-1' }

// One paper per probe: a probe must find its paper cold. paper-2026-i (7 MB,
// with audio) is the largest fixture; the others are about 1.3 MB, small enough
// that a cold synchronous validation may stay under the CPU bar, which is why a
// `canonical-sync-cold` line fails on its own. Measure one probe on the large
// paper with --only <probe> --paper <probe>=paper-2026-i.
const PAPERS = {
  answerSheet: 'paper-2026-i',
  consumption: 'paper-2021-i',
  draft: 'paper-2024-i',
  open: 'paper-2023-i',
}
const WARMUP_PAPER = 'paper-2020-bing'
const PROBE_KEYS = { 'answer-sheet': 'answerSheet', consumption: 'consumption', 'draft-pagination': 'draft', 'draft-print-pdf': 'draft', 'paper-browse-open': 'open' }
for (const [probe, paperId] of PAPER_OVERRIDES) {
  if (!PROBE_KEYS[probe] || !/^paper-[a-z0-9-]+$/.test(paperId || '')) throw new Error(`--paper expects <probe>=<paperId>, got ${probe}=${paperId}`)
  PAPERS[PROBE_KEYS[probe]] = paperId
}

const work = mkdtempSync(path.join(tmpdir(), 'eqb-heavy-routes-'))
const children = new Set()
const cleanup = () => {
  for (const child of children) try { process.kill(-child.pid, 'SIGKILL') } catch {}
  rmSync(work, { recursive: true, force: true })
}
process.on('exit', cleanup)
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130))

const db = path.join(work, 'qb.sqlite')
const udb = path.join(work, 'ud.sqlite')
const assets = path.join(work, 'assets')
if (Object.values(PAPERS).includes(WARMUP_PAPER)) throw new Error(`${WARMUP_PAPER} is the warm-up paper; probe another one`)
for (const paperId of new Set([...Object.values(PAPERS), WARMUP_PAPER])) {
  seedConfirmedCanonicalDraftFixture({ repositoryRoot: ROOT, bankDbPath: db, paperAssetsDir: assets, paperId })
}
const answerPapers = !ONLY || ONLY.some(id => id.startsWith('draft-answer-pdf'))
  ? await publishAnswerBookletPapers({ directory: work, bankDbPath: db, paperAssetsDir: assets, paperIds: ['paper-heavy-answers'], sourceMegabytes: 14 }) : []
const created = spawnSync(process.execPath, ['scripts/create-user.mjs', '--username', OWNER.username, '--password', OWNER.password, '--role', 'owner'],
  { cwd: ROOT, env: { ...process.env, USER_DATA_DB: udb }, encoding: 'utf8' })
if (created.status !== 0) throw new Error(`create-user failed: ${created.stderr}`)

// ---- review revisions with the largest stored evidence, one per review probe ----
const reviewDb = checkDataRoots(work).QUESTION_BANK_IMPORT_OPS_DB
const reviewFiles = checkDataRoots(work).QUESTION_BANK_IMPORT_OPS_ROOT
const REVIEW_PROBES = ['review-consumption', 'review-pagination'].filter(id => !ONLY || ONLY.includes(id))
const reviewRevisions = {}
for (const probe of REVIEW_PROBES) {
  const store = createImportReviewStore({ dbPath: reviewDb, filesRoot: reviewFiles, rendererBuildId: 'heavy-routes' })
  await store.ready()
  const { revision } = await reviewEvidenceFixture({ directory: path.join(work, 'review-source'), output: path.join(work, 'review-output'),
    paperId: `paper-heavy-${probe}`, store })
  enlargeReviewEvidence(reviewDb, revision.id, 7)
  reviewRevisions[probe] = revision.id
}

async function assertPortFree() {
  try {
    await fetch(`${BASE}/api/health`)
  } catch {
    return
  }
  throw new Error(`port ${API_PORT} already answers: set EQB_HEAVY_ROUTES_API_PORT to a free port`)
}

function startApi(label) {
  const events = []
  const cacheDir = mkdtempSync(path.join(work, `validated-${label}-`))
  const nodeArgs = process.env.EQB_HEAVY_ROUTES_NODE_ARGS?.split(' ').filter(Boolean) ?? []
  const child = spawn(process.execPath, [...nodeArgs, 'server/api.mjs'], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, ...checkDataRoots(work),
      QUESTION_BANK_DB: db,
      USER_DATA_DB: udb,
      QUESTION_BANK_PAPER_ASSET_ROOT: assets,
      QUESTION_BANK_API_PORT: String(API_PORT),
      // Production hashes the renderer files once, off the main thread; development does it on every review read.
      QUESTION_BANK_BUILD_ID: 'heavy-routes',
      QUESTION_BANK_CANONICAL_VALIDATED_CACHE: cacheDir,
    },
  })
  children.add(child)
  let pending = ''
  child.stdout.on('data', chunk => {
    pending += chunk
    let newline
    while ((newline = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, newline)
      pending = pending.slice(newline + 1)
      try {
        const event = JSON.parse(line)
        if (event?.ev) events.push({ ...event, at: performance.now() })
      } catch {}
    }
  })
  child.stderr.on('data', chunk => { if (process.env.EQB_HEAVY_ROUTES_VERBOSE) process.stderr.write(`[api ${label}] ${chunk}`) })
  // SIGTERM first: the server drains, closes Chromium and exits (a --cpu-prof run writes its profile).
  const stop = async () => {
    const exited = new Promise(resolve => child.once('exit', resolve))
    try { process.kill(child.pid, 'SIGTERM') } catch {}
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 10_000))])
    try { process.kill(-child.pid, 'SIGKILL') } catch {}
    children.delete(child)
  }
  return { child, events, stop }
}

async function waitHealthy(api) {
  for (let i = 0; i < 240; i++) {
    if (api.child.exitCode != null) throw new Error(`API exited (${api.child.exitCode})`)
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) return
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error('API did not become healthy')
}

let cookie = ''
async function call(method, pathname, body) {
  const headers = { origin: BASE }
  if (cookie) headers.cookie = cookie
  if (body !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(`${BASE}${pathname}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const setCookie = response.headers.getSetCookie?.() ?? []
  if (setCookie.length) cookie = setCookie.map(value => value.split(';')[0]).join('; ')
  const bytes = Buffer.from(await response.arrayBuffer())
  let json = null
  if ((response.headers.get('content-type') || '').includes('json')) try { json = JSON.parse(bytes.toString('utf8')) } catch {}
  return { status: response.status, bytes: bytes.length, body: bytes, json, type: response.headers.get('content-type') }
}

async function login() {
  const result = await call('POST', '/api/auth/login', OWNER)
  if (result.status !== 200) throw new Error(`login failed: ${result.status} ${JSON.stringify(result.json)}`)
}

// ---- 1. setup: the owner's current draft holds one paper's groups ----
await assertPortFree()
const setup = startApi('setup')
await waitHealthy(setup)
await login()
const { groupIds } = seedConfirmedCanonicalDraftFixture({
  repositoryRoot: ROOT, bankDbPath: path.join(work, 'probe-only.sqlite'), paperId: PAPERS.draft, copyPaperAssets: false,
})
for (const groupId of groupIds.slice(0, 4)) {
  const added = await call('POST', '/api/draft-papers/current/items', { groupId })
  if (added.status !== 201) throw new Error(`adding ${groupId} to the draft failed: ${added.status} ${JSON.stringify(added.json)}`)
}
const draftId = (await call('GET', '/api/draft-papers/current')).json?.draftPaper?.id
if (!draftId) throw new Error('no current draft after adding groups')
// A second draft, now the current one, holds the paper with reviewed answers.
let answerDraftId = null
if (answerPapers.length) {
  const draft = await call('POST', '/api/draft-papers', { title: '答案' })
  answerDraftId = draft.json?.draftPaper?.id
  for (const groupId of answerPapers[0].groupIds) {
    const added = await call('POST', '/api/draft-papers/current/items', { groupId })
    if (added.status !== 201 || added.json?.draftPaper?.id !== answerDraftId) throw new Error(`adding ${groupId} to the answer draft failed: ${added.status}`)
  }
}
await setup.stop()

// ---- 2. cold: a fresh process and an empty validated cache ----
const PROBES = [
  { id: 'answer-sheet', method: 'GET', path: `/api/paper-browse/answer-sheet?paperId=${PAPERS.answerSheet}`, render: true },
  { id: 'consumption', method: 'GET', path: `/api/paper-canonical/consumption?paperId=${PAPERS.consumption}` },
  { id: 'draft-pagination', method: 'GET', path: `/api/draft-papers/${draftId}/pagination?product=student`, render: true },
  { id: 'draft-print-pdf', method: 'POST', path: `/api/draft-papers/${draftId}/print-pdf`, body: { product: 'student' }, render: true },
  { id: 'draft-answer-pdf', method: 'POST', path: `/api/draft-papers/${answerDraftId}/print-pdf`, body: { product: 'answerOnly' }, render: true, twice: true },
  // The same booklet again: the cached render, without reading the sealed answers a second time.
  { id: 'draft-answer-pdf-again', method: 'POST', path: `/api/draft-papers/${answerDraftId}/print-pdf`, body: { product: 'answerOnly' }, cached: true },
  { id: 'paper-browse-open', method: 'GET', path: `/api/paper-browse/open?paperId=${PAPERS.open}` },
  // Nothing warms the grammar bank while it is off (the default): its QC queue is always the first reader.
  { id: 'grammar-qc-queue', method: 'GET', path: '/api/grammar-single-blank/qc-queue?limit=2000&all=1' },
  { id: 'review-consumption', method: 'GET', path: `/api/import-review-preview/revisions/${reviewRevisions['review-consumption']}/consumption`, stallMs: 100, cpuMs: 60 },
  { id: 'review-pagination', method: 'GET', path: `/api/import-review-preview/revisions/${reviewRevisions['review-pagination']}/pagination`, stallMs: 100, cpuMs: 60 },
].filter(probe => !ONLY || ONLY.includes(probe.id))

await assertPortFree()
const cold = startApi('cold')
await waitHealthy(cold)
await login()
console.log(`[heavy-routes] waiting ${Math.round(SETTLE_MS / 1000)} s for startup warmups to settle`)
await new Promise(resolve => setTimeout(resolve, SETTLE_MS))
// The process's first PDF loads playwright-core (~400 ms main-thread compile) and
// launches Chromium: a one-time cost per process that BUB-554 B removes (rendering
// moves to its own process). One untimed answer sheet on its own paper pays it here.
{
  const warm = await call('GET', `/api/paper-browse/answer-sheet?paperId=${WARMUP_PAPER}`)
  if (warm.status !== 200) throw new Error(`warm-up answer sheet failed: ${warm.status}`)
  await new Promise(resolve => setTimeout(resolve, 600))
}

const allowRenderStalls = process.env.EQB_HEAVY_ROUTES_ALLOW_RENDER_STALLS === '1'
const results = []
let failures = 0
for (const probe of PROBES) {
  const from = cold.events.length
  const started = performance.now()
  // `twice`: two requests at once must share one render.
  const [response, second] = await Promise.all(Array.from({ length: probe.twice ? 2 : 1 }, () => call(probe.method, probe.path, probe.body)))
  const wallMs = Math.round(performance.now() - started)
  // Stall lines are written on the next turn after the stall: give them a moment.
  await new Promise(resolve => setTimeout(resolve, 600))
  const events = cold.events.slice(from)
  const request = events.filter(event => event.ev === 'req' && event.route !== '/api/health').at(-1)
  const stalls = events.filter(event => event.ev === 'loop-stall' && event.ms > (probe.stallMs ?? STALL_WARN_MS))
    .map(event => ({ ms: event.ms, cpuMs: event.thread?.cpuMs ?? null, readKb: event.thread?.readKb ?? null }))
  const syncCold = events.filter(event => event.ev === 'canonical-sync-cold')
  const maxStall = Math.max(0, ...events.filter(event => event.ev === 'loop-stall').map(event => event.ms))
  const canonicalOnMain = Boolean(request?.phases && Object.hasOwn(request.phases, 'canonical_miss'))
  const problems = []
  const renders = events.filter(event => event.ev === 'chromium-task').length
  if (second && (second.status !== response.status || !second.body.equals(response.body) || renders !== 1)) problems.push(`two requests at once: status ${second.status}, ${renders} renders`)
  const sourceReads = events.filter(event => event.ev === 'req' && event.phases?.['answer-source'] !== undefined).length
  if (probe.twice && sourceReads !== 1) problems.push(`the sealed answers were read by ${sourceReads} requests, not 1`)
  if (probe.cached && (renders || sourceReads)) problems.push(`not served from the cached render (${renders} renders, phases ${JSON.stringify(request?.phases)})`)
  if (response.status < 200 || response.status >= 300) problems.push(`status ${response.status} ${JSON.stringify(response.json)?.slice(0, 200)}`)
  for (const entry of syncCold) problems.push(`canonical-sync-cold ${entry.paperId}/${entry.consumerId} ${entry.ms} ms on the main thread`)
  for (const entry of events.filter(event => event.ev === 'library-scan-sync')) problems.push(`library-scan-sync ${entry.index} ${entry.ms} ms on the main thread`)
  for (const stall of stalls) {
    const cpuBound = stall.cpuMs != null && stall.cpuMs >= (probe.cpuMs ?? STALL_FAIL_CPU_MS)
    const label = `loop-stall ${stall.ms} ms (main-thread cpu ${stall.cpuMs ?? '?'} ms, read ${stall.readKb ?? '?'} KB)`
    if (cpuBound && !(allowRenderStalls && probe.render && !canonicalOnMain)) problems.push(label)
    else console.warn(`WARN ${probe.id}: ${label}`)
  }
  if (SAVE_DIR) {
    const extension = (response.type || '').includes('pdf') ? 'pdf' : (response.type || '').includes('json') ? 'json' : 'bin'
    writeFileSync(path.join(SAVE_DIR, `${probe.id}.${extension}`), response.body)
  }
  const result = { id: probe.id, status: response.status, bytes: response.bytes, wallMs, maxStallMs: maxStall, stalls,
    syncCold: syncCold.length, phases: request?.phases ?? null, problems }
  results.push(result)
  if (problems.length) {
    failures += 1
    console.error(`FAIL ${probe.id}: ${problems.join('; ')}`)
  } else {
    console.log(`PASS ${probe.id}: ${response.status}, ${wallMs} ms, max main-thread stall ${maxStall} ms`)
  }
}
// BUB-326: preparing a paper ahead of an add never queues: while one runs, the next ask is told busy.
// The fakes in draftCanonicalPrepare.test.mjs cannot see whether the server wires the real worker state.
let prepareFailed = false
if (!ONLY || ONLY.includes('prepare-paper')) {
  const ask = () => call('POST', '/api/draft-papers/prepare-paper', { paperId: PAPERS.open })
  const answers = (await Promise.all([ask(), ask()])).map(answer => answer.json?.status).sort().join()
  prepareFailed = answers !== 'busy,started'
  if (prepareFailed) console.error(`FAIL prepare-paper: two asks at once answered ${answers}, not busy,started`)
  else console.log('PASS prepare-paper: one ask starts, the one beside it is told busy')
}
await cold.stop()
if (JSON_OUT) writeFileSync(JSON_OUT, `${JSON.stringify(results, null, 2)}\n`)
console.log(`[heavy-routes] ${PROBES.length - failures}/${PROBES.length} probes kept the main thread free (fail: stall > ${STALL_WARN_MS} ms with cpu >= ${STALL_FAIL_CPU_MS} ms, or a cold synchronous canonical load)`)
process.exit(failures || prepareFailed ? 1 : 0)
