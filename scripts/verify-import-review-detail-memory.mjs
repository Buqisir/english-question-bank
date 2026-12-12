#!/usr/bin/env node
// Regression for the 2026-12-07 incident: a serial walk of
// GET /api/import-reviews/papers/:p blocked the event loop for seconds per
// paper and kept every full projection resident until the host OOMed.
// Checks, on synthetic papers only:
//   1. the route body equals the old in-process detail, byte for byte;
//   2. a cold detail no longer blocks the event loop for the projection build;
//   3. full projections and detail views stay within their cache limits;
//   4. excess concurrent cold details get a retryable 503, not a queue.
//   5. the other Review preview routes (teaching, pagination, print, source
//      references, source visuals) return the in-process bytes without a full
//      projection in the main process.
// Usage: node --expose-gc scripts/verify-import-review-detail-memory.mjs [papers=6]
import assert from 'node:assert/strict'
import './lib/reviewTestLockRoot.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import {
  createImportReviewStore, DETAIL_VIEW_CACHE_LIMIT, PARTS_CACHE_LIMIT, PROJECTION_CACHE_LIMIT,
} from '../server/import-review/importReviewStore.mjs'
import { createImportReviewRoutes, publicPaperReviewDetail } from '../server/import-review/importReviewRoutes.mjs'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { REVIEW_DETAIL_WORKER_LIMITS, runReviewDetailWorker } from '../server/import-review/runReviewDetailWorker.mjs'
import { runRoutes } from '../server/router/index.mjs'
import { buildPrintHtml } from '../server/print-renderer.mjs'
import { buildCompanionAnalysisHtml } from '../server/exports/companionAnalysisRenderer.mjs'
import { reviewPaginationMetadata, reviewPrintHtml } from '../server/import-review/reviewPagination.mjs'
import { runRevisionTask } from '../server/import-review/reviewRevisionTasks.mjs'
import { freezeReviewFixture, finalizeReviewFixture } from './lib/reviewPublicationFixture.mjs'

const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
let makeReviewRoot, usePublicPaperFixtureProfile
try {
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  ;({ makeReviewRoot, usePublicPaperFixtureProfile } = await import('./verify-universal-nck1-publish.mjs'))
} finally {
  if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous
}

const count = Math.max(PROJECTION_CACHE_LIMIT + 1, Number(process.argv[2] || 6))
const root = mkdtempSync(path.join(tmpdir(), 'eqb-detail-memory-'))
const dbPath = path.join(root, 'review.sqlite')
const filesRoot = path.join(root, 'files')
const rendererBuildId = 'fixture-original-renderer'
const mb = value => (value / 1048576).toFixed(1)
// CPU milliseconds used by this (main) thread only; worker threads are not counted.
const mainThreadCpu = () => {
  const { user, system } = process.threadCpuUsage()
  return (user + system) / 1000
}
const retained = () => {
  globalThis.gc?.(); globalThis.gc?.()
  const { heapUsed, external } = process.memoryUsage()
  return heapUsed + external
}
let server
try {
  const seeding = createImportReviewStore({ dbPath, filesRoot, rendererBuildId })
  await seeding.ready()
  const ids = []
  for (let index = 0; index < count; index += 1) {
    const paperId = `paper-detail-memory-${index}`
    const fixture = makeReviewRoot(path.join(root, `source-${index}`), paperId, undefined, { listening: true })
    // One public-paper-v1 paper covers the paragraph summaries branch.
    if (index === count - 1) usePublicPaperFixtureProfile(fixture)
    const projection = freezeReviewFixture(fixture.reviewRoot)
    finalizeReviewFixture({ directory: fixture.reviewRoot, output: root, projection, store: seeding, approve: false })
    ids.push(paperId)
  }

  // Old path: in-process projection per paper. Fresh store = cold cache, as after a restart.
  const oldStore = createImportReviewStore({ dbPath, filesRoot, rendererBuildId })
  await oldStore.ready()
  const expected = new Map()
  const oldLoop = monitorEventLoopDelay({ resolution: 5 })
  oldLoop.enable()
  const oldBase = retained()
  const oldCpu = new Map()
  for (const paperId of ids) {
    // Yield so the histogram samples between papers, like separate requests.
    await new Promise(resolve => setImmediate(resolve))
    const cpu = mainThreadCpu()
    const detail = publicPaperReviewDetail(oldStore, paperId)
    oldCpu.set(paperId, mainThreadCpu() - cpu)
    expected.set(paperId, JSON.stringify(detail))
  }
  await new Promise(resolve => setTimeout(resolve, 20))
  oldLoop.disable()
  const oldGrowth = retained() - oldBase
  assert.ok(oldStore.cacheStats().projections <= PROJECTION_CACHE_LIMIT, 'full projections stay bounded')
  assert.match(expected.get(ids.at(-1)), /"importProfile":"public-paper-v1"/)
  assert.match(expected.get(ids.at(-1)), /"sourceText":"[^"]/)

  // New path: the real route through runRoutes.
  const store = createImportReviewStore({ dbPath, filesRoot, rendererBuildId })
  await store.ready()
  // Production renderer, so print HTML is built in the worker.
  let routeStore = null
  const routes = createImportReviewRoutes({ getStore: () => routeStore ?? store, buildPrintHtml })
  server = createServer(async (request, response) => {
    const context = {
      session: { role: 'owner', accountKind: 'human', username: 'synthetic-owner' },
      async readJsonBody(source) {
        const chunks = []
        for await (const chunk of source) chunks.push(chunk)
        return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      },
      sendJson(target, status, body) {
        target.writeHead(status, { 'content-type': 'application/json' })
        target.end(JSON.stringify(body))
      },
    }
    if (!await runRoutes(routes, { request, response, context, url: new URL(request.url, 'http://fixture') })) {
      response.writeHead(404).end()
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  // Warm the client and server stacks first: the first fetch() in a process loads and compiles
  // undici on this thread (~100 ms CPU), which would be charged to the first paper (BUB-486).
  await (await fetch(`${base}/warm-up`)).arrayBuffer()
  const newLoop = monitorEventLoopDelay({ resolution: 5 })
  newLoop.enable()
  const newBase = retained()
  const newCpu = new Map()
  for (const paperId of ids) {
    const started = performance.now()
    const cpu = mainThreadCpu()
    const response = await fetch(`${base}/api/import-reviews/papers/${paperId}`)
    const body = await response.text()
    newCpu.set(paperId, mainThreadCpu() - cpu)
    assert.equal(response.status, 200, body.slice(0, 300))
    const parsed = JSON.parse(body)
    assert.equal(parsed.currentPublication, null)
    delete parsed.currentPublication
    assert.equal(JSON.stringify(parsed), expected.get(paperId), `${paperId}: route body equals the old detail`)
    console.log(`${paperId}: ${(performance.now() - started).toFixed(0)} ms, ${(body.length / 1024).toFixed(0)} KB`)
  }
  newLoop.disable()
  const newGrowth = retained() - newBase
  const stats = store.cacheStats()
  assert.equal(stats.projections, 0, 'the detail route keeps no full projection')
  assert.ok(stats.detailViews <= DETAIL_VIEW_CACHE_LIMIT)
  const ms = value => (value / 1e6).toFixed(0)
  console.log(`old in-process: event loop max ${ms(oldLoop.max)} ms, retained +${mb(oldGrowth)} MB for ${count} papers`)
  console.log(`new worker:     event loop max ${ms(newLoop.max)} ms, retained +${mb(newGrowth)} MB for ${count} papers`)
  const cpuMs = values => [...values].map(value => value.toFixed(0)).join('/')
  console.log(`main-thread CPU per paper: in-process build ${cpuMs(oldCpu.values())} ms, worker route ${cpuMs(newCpu.values())} ms`)
  // BUB-486: compare the main thread's own CPU time, not event-loop wall-clock gaps. On a busy CI
  // runner the OS deschedules the whole process for hundreds of ms, which a loop-delay histogram
  // reads as "blocked" (12-08 1702 vs 337 ms; 12-11 206b52a2 539 vs 263 ms, 30ea58c48, 2a057c06
  // 378 vs 196 ms; every rerun green). Thread CPU time only counts work this thread actually ran.
  // Gates skip the first paper: its route request also pays one-time main-thread set-up (route
  // and worker plumbing, lazy modules, JIT). CI 8686060f read it at 406 and 394 ms against an
  // in-process 121/133 ms while every later paper stayed near 0.3x. The remaining papers, the
  // public-paper-v1 profile included, are still cold details through the worker.
  // Gate on the sum over them, < 0.5x (CI 0f40e7dd ~0.33x). Single papers are too noisy to gate
  // one by one (CI 8686060f third run: paper 4 at 84 vs 98 ms = 0.86x; 995e9c16: 73 vs 110 ms).
  // A projection built in this thread again is still caught: by `projections === 0` above and by
  // the sum, which then measures >= 1.15x.
  const measured = ids.slice(1)
  const sum = values => values.reduce((total, value) => total + value, 0)
  const newTotal = sum(measured.map(paperId => newCpu.get(paperId)))
  const oldTotal = sum(measured.map(paperId => oldCpu.get(paperId)))
  assert.ok(newTotal < oldTotal * 0.5,
    `worker-backed detail spends under half the main-thread CPU of the in-process build (${newTotal.toFixed(0)} vs ${oldTotal.toFixed(0)} ms)`)

  // Warm repeat uses the detail view cache and still re-checks stored files.
  const warm = await fetch(`${base}/api/import-reviews/papers/${ids[0]}`)
  assert.equal(warm.status, 200)
  await warm.arrayBuffer()

  // The other Review preview routes: same bytes as the in-process projection
  // (old path), without a full projection in the main process.
  const revisionId = store.paperDetail(ids[0], { includeProjection: false }).latestRevisionId
  const full = oldStore.projectionForRevision(revisionId).projection
  const bytes = async url => {
    const response = await fetch(`${base}${url}`)
    return { status: response.status, body: Buffer.from(await response.arrayBuffer()) }
  }
  const same = async (url, expectedBody) => {
    const { status, body } = await bytes(url)
    assert.equal(status, 200, `${url}: ${body.toString().slice(0, 300)}`)
    assert.ok(body.equals(Buffer.from(expectedBody)), `${url}: body equals the in-process result`)
  }
  await same(`/api/import-reviews/papers/${ids[0]}/revisions/${revisionId}/teaching`, buildCompanionAnalysisHtml({ projection: full }))
  await same(`/api/import-review-preview/revisions/${revisionId}/pagination`, JSON.stringify(reviewPaginationMetadata(full)))
  await same(`/api/import-review-preview/revisions/${revisionId}/print?version=student`, reviewPrintHtml(full, 'student', buildPrintHtml))
  await same(`/api/import-review-preview/revisions/${revisionId}/asset/source-references-v1.json`, JSON.stringify(full.sourceReferences))
  const visualId = full.sourceVisuals.find(visual => visual.state === 'paired').visualId
  await same(`/api/import-review-preview/revisions/${revisionId}/source-visuals/${encodeURIComponent(visualId)}`,
    runRevisionTask(full, { kind: 'sourceVisual', visualId }, store.revisionDirectory(revisionId)).result.sourceVisualImage.bytes)
  const badVersion = await bytes(`/api/import-review-preview/revisions/${revisionId}/print?version=bogus`)
  assert.equal(badVersion.status, 400)
  assert.equal(JSON.parse(badVersion.body).code, 'IMPORT_REVIEW_VERSION_INVALID')
  const missingVisual = await bytes(`/api/import-review-preview/revisions/${revisionId}/source-visuals/nope`)
  assert.equal(missingVisual.status, 404)
  assert.equal(store.cacheStats().projections, 0, 'preview routes keep no full projection in the main process')
  assert.ok(store.cacheStats().parts <= PARTS_CACHE_LIMIT)

  // Sync detail callers (issue create/update/message responses) reuse the view
  // under the same gates instead of building a full projection in-process.
  assert.equal(JSON.stringify(store.paperDetail(ids[0])), JSON.stringify(oldStore.paperDetail(ids[0])))
  assert.equal(store.cacheStats().projections, 0, 'sync detail after the route reuses the detail view')

  // Back-pressure: one running, none waiting -> the second caller gets 503.
  const revision = store.getRevision(store.paperDetail(ids[0], { includeProjection: false }).latestRevisionId)
  const limits = { ...REVIEW_DETAIL_WORKER_LIMITS, maxWaiting: 0 }
  const [first, second] = await Promise.allSettled([
    runReviewDetailWorker(store.revisionDirectory(revision.id), revision, { kind: 'detail' }, limits),
    runReviewDetailWorker(store.revisionDirectory(revision.id), revision, { kind: 'detail' }, limits),
  ])
  assert.equal(first.status, 'fulfilled')
  assert.equal(second.status, 'rejected')
  assert.equal(second.reason.code, 'IMPORT_REVIEW_DETAIL_BUSY')
  assert.equal(second.reason.status, 503)
  // Waiting is bounded: a queued caller gets 503 after timeoutMs, and the slot is not leaked.
  // jobsPerWorker 1: a fresh worker, so the job is a cold build far longer than 1 ms.
  const short = { ...REVIEW_DETAIL_WORKER_LIMITS, maxWaiting: 1, timeoutMs: 1, jobsPerWorker: 1 }
  const raced = await Promise.allSettled([
    runReviewDetailWorker(store.revisionDirectory(revision.id), revision, { kind: 'detail' }, short),
    runReviewDetailWorker(store.revisionDirectory(revision.id), revision, { kind: 'detail' }, short),
  ])
  assert.ok(raced.every(outcome => outcome.status === 'fulfilled' || outcome.reason.status === 503))
  assert.ok(raced.some(outcome => outcome.status === 'rejected'), 'a 1 ms budget times out a queued or running job')
  assert.equal((await runReviewDetailWorker(store.revisionDirectory(revision.id), revision, { kind: 'detail' }, limits)).result.paperId, ids[0])

  // The stored-file hash gate still applies on the new path (streamed hash).
  const tampered = store.paperDetail(ids[1], { includeProjection: false }).latestRevisionId
  const directory = store.revisionDirectory(tampered)
  const victim = readdirSync(directory, { recursive: true })
    .map(name => path.join(directory, name)).find(file => statSync(file).isFile() && file.endsWith('.json'))
  const original = readFileSync(victim)
  writeFileSync(victim, Buffer.from(original).fill(0x20, 0, 1))
  try {
    const rejected = await fetch(`${base}/api/import-reviews/papers/${ids[1]}`)
    const rejectedBody = await rejected.json()
    assert.equal(rejected.status, 409)
    assert.equal(rejectedBody.code, 'IMPORT_REVIEW_FILE_DIGEST_MISMATCH')
    // The sync view-reuse path keeps the same gate.
    assert.throws(() => store.paperDetail(ids[1]), { code: 'IMPORT_REVIEW_FILE_DIGEST_MISMATCH' })
  } finally { writeFileSync(victim, original) }

  // BUB-492: issue create/update/message answers. On a cold store (as after a restart) the sync detail
  // rebuilt the whole projection on the main thread (5.6 s on prod for one PATCH); the routes now answer
  // with the worker-built detail, which still carries every change just written.
  routeStore = createImportReviewStore({ dbPath, filesRoot, rendererBuildId })
  await routeStore.ready()
  const issuePaper = ids[2]
  const issueRevision = routeStore.paperDetail(issuePaper, { includeProjection: false }).latestRevisionId
  const send = async (method, url, body) => {
    const response = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body) })
    const text = await response.text()
    return { status: response.status, body: JSON.parse(text) }
  }
  const issueCpu = mainThreadCpu()
  const created = []
  for (const message of ['First synthetic problem.', 'Second synthetic problem.']) {
    const answer = await send('POST', `/api/import-reviews/papers/${issuePaper}/issues`,
      { revisionId: issueRevision, surface: 'screen', pageNumber: 1, message })
    assert.equal(answer.status, 201, JSON.stringify(answer.body).slice(0, 300))
    created.push(answer.body.issues.find(issue => issue.message === message || issue.messages?.[0]?.message === message
      || !created.some(known => known.id === issue.id)))
  }
  assert.equal(new Set(created.map(issue => issue.id)).size, 2)
  const firstPatch = await send('PATCH', `/api/import-reviews/papers/${issuePaper}/issues/${created[0].id}`, { action: 'dismiss' })
  assert.equal(firstPatch.status, 200)
  const secondPatch = await send('PATCH', `/api/import-reviews/papers/${issuePaper}/issues/${created[1].id}`, { action: 'dismiss' })
  assert.equal(secondPatch.status, 200)
  const stateOf = (detail, id) => detail.issues.find(issue => issue.id === id)?.state
  assert.equal(stateOf(secondPatch.body, created[0].id), 'dismissed', 'the second answer keeps the first change')
  assert.equal(stateOf(secondPatch.body, created[1].id), 'dismissed', 'the second answer carries its own change')
  const message = await send('POST', `/api/import-reviews/papers/${issuePaper}/issues/${created[0].id}/messages`,
    { message: 'Synthetic follow-up.' })
  assert.equal(message.status, 200)
  assert.ok(message.body.issueMessages.some(entry => entry.message === 'Synthetic follow-up.'))
  assert.equal(routeStore.cacheStats().projections, 0, 'issue answers build no full projection in the main process')
  assert.equal(JSON.stringify(secondPatch.body.visibleStructure), JSON.stringify(oldStore.paperDetail(issuePaper).visibleStructure),
    'the worker-built answer has the same projection fields as the sync detail')
  // A committed write never turns into an error the client would retry: when the detail worker is slower than
  // the wait (here 0 ms), the answer comes from the database rows (plus any view already built), flagged.
  routeStore = createImportReviewStore({ dbPath, filesRoot, rendererBuildId, detailAfterWriteWaitMs: 0 })
  await routeStore.ready()
  const before = routeStore.paperDetail(ids[3], { includeProjection: false }).issues.length
  const quick = await send('POST', `/api/import-reviews/papers/${ids[3]}/issues`,
    { revisionId: routeStore.paperDetail(ids[3], { includeProjection: false }).latestRevisionId, surface: 'screen',
      pageNumber: 1, message: 'Answered before the worker.' })
  assert.equal(quick.status, 201)
  assert.equal(quick.body.detailPending, true)
  assert.equal(quick.body.issues.length, before + 1, 'the answer carries the new issue')
  assert.equal(routeStore.paperDetail(ids[3], { includeProjection: false }).issues.length, before + 1, 'written once')
  assert.equal(routeStore.cacheStats().projections, 0, 'the fallback builds no projection either')
  const missing = await send('PATCH', `/api/import-reviews/papers/${ids[3]}/issues/issue-missing`, { action: 'dismiss' })
  assert.equal(missing.status, 404, 'a failed write still answers its own error')
  console.log(`issue answers on a cold store: ${(mainThreadCpu() - issueCpu).toFixed(0)} ms main-thread CPU for 5 requests`)
  console.log('PASS import review detail: same body, bounded caches, off-loop projection, 503 back-pressure')
} finally {
  server?.close()
  rmSync(root, { recursive: true, force: true })
}
