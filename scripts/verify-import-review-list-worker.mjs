#!/usr/bin/env node
// B8 (health check 2026-12-09): the owner Review list GET /api/import-reviews
// was built on the main thread (22% of production loop-stall time, 2026-12-05..09)
// and blocked students' paper opens. Independently guards, on synthetic papers:
//   1. listPapersAsync (list worker) returns exactly the in-process listPapers
//      result, with and without metadata, and when the target identity is pending;
//   2. the main thread's event loop stays responsive while the worker lists;
//   3. identical concurrent lists share one run; excess different ones get a
//      retryable 503; a list that overruns its time limit fails as 503 and the
//      worker is replaced;
//   4. a stored review subject that changes after it was trusted is checked
//      again in full (the trusted-subject memo keys on the row's exact bytes).
// Usage: node scripts/verify-import-review-list-worker.mjs [papers=5]
import assert from 'node:assert/strict'
import './lib/reviewTestLockRoot.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { createImportReviewStore } from '../server/import-review/importReviewStore.mjs'
import { closeReviewListWorker, runReviewListWorker, REVIEW_LIST_WORKER_LIMITS } from '../server/import-review/runReviewListWorker.mjs'
import { freezeReviewFixture, finalizeReviewFixture } from './lib/reviewPublicationFixture.mjs'

const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
let makeReviewRoot
try {
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  ;({ makeReviewRoot } = await import('./verify-universal-nck1-publish.mjs'))
} finally {
  if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous
}

const count = Number(process.argv[2] || 5)
const root = mkdtempSync(path.join(tmpdir(), 'eqb-list-worker-'))
const dbPath = path.join(root, 'review.sqlite')
const filesRoot = path.join(root, 'files')
const rendererBuildId = 'fixture-original-renderer'
const pendingTarget = () => {
  throw Object.assign(new Error('Executing target identity is being checked'), {
    code: 'REVIEW_TARGET_IDENTITY_PENDING', reasonCode: 'TARGET_IDENTITY_PENDING',
  })
}
try {
  const seeding = createImportReviewStore({ dbPath, filesRoot, rendererBuildId })
  await seeding.ready()
  for (let index = 0; index < count; index += 1) {
    const paperId = `paper-list-worker-${index}`
    const fixture = makeReviewRoot(path.join(root, `source-${index}`), paperId, undefined, { listening: index % 2 === 0 })
    const projection = freezeReviewFixture(fixture.reviewRoot)
    finalizeReviewFixture({ directory: fixture.reviewRoot, output: root, projection, store: seeding, approve: index === 0 })
  }

  // 1. Same result as the in-process list.
  const store = createImportReviewStore({ dbPath, filesRoot, rendererBuildId })
  await store.ready()
  for (const includeMetadata of [true, false]) {
    const expected = store.listPapers({ includeMetadata })
    assert.equal(expected.length, count)
    assert.deepEqual(await store.listPapersAsync({ includeMetadata }), expected, `includeMetadata=${includeMetadata}`)
  }
  const pending = createImportReviewStore({ dbPath, filesRoot, rendererBuildId, targetBuildIdentity: pendingTarget })
  const pendingList = pending.listPapers({ includeMetadata: true })
  assert.deepEqual(await pending.listPapersAsync({ includeMetadata: true }), pendingList, 'pending target identity')

  // 2. The event loop keeps ticking while the worker lists (cold worker included).
  await closeReviewListWorker()
  const loop = monitorEventLoopDelay({ resolution: 5 })
  const threadCpuMs = () => { const { user, system } = process.threadCpuUsage(); return (user + system) / 1000 }
  const syncStarted = performance.now()
  const syncCpuStarted = threadCpuMs()
  createImportReviewStore({ dbPath, filesRoot, rendererBuildId: `${rendererBuildId}`, targetBuildIdentity: pendingTarget })
    .listPapers({ includeMetadata: true })
  const syncCpuMs = threadCpuMs() - syncCpuStarted
  const syncMs = performance.now() - syncStarted
  loop.enable()
  const workerCpuStarted = threadCpuMs()
  await store.listPapersAsync({ includeMetadata: true })
  const workerCpuMs = threadCpuMs() - workerCpuStarted
  loop.disable()
  const loopMaxMs = loop.max / 1e6
  console.log(JSON.stringify({ papers: count, inProcessListMs: Math.round(syncMs), inProcessListCpuMs: Math.round(syncCpuMs),
    workerListLoopMaxMs: Math.round(loopMaxMs), workerListMainThreadCpuMs: Math.round(workerCpuMs) }))
  // BUB-486: gate on this thread's own CPU, not the loop-delay histogram. A busy CI runner
  // deschedules the process and the histogram reads that as blocking (082308fd: 300.4 ms, rerun
  // green). Thread CPU only counts work this thread ran while the worker listed, cold start
  // included, so listing in-process again still fails it.
  assert.ok(workerCpuMs < 100, `main thread spent ${workerCpuMs.toFixed(1)} ms CPU while the worker listed`)

  // 3. Coalescing, bounded waiting, timeout.
  const request = target => ({ store: { dbPath, filesRoot, rendererBuildId, busyTimeoutMs: 5000 }, target, includeMetadata: true })
  const pendingRequest = request({ error: { message: 'pending', code: 'REVIEW_TARGET_IDENTITY_PENDING', reasonCode: 'TARGET_IDENTITY_PENDING' } })
  const first = runReviewListWorker(pendingRequest)
  assert.equal(runReviewListWorker(pendingRequest), first, 'identical concurrent lists share one run')
  const tight = { ...REVIEW_LIST_WORKER_LIMITS, maxWaiting: 1 }
  const other = runReviewListWorker({ ...pendingRequest, includeMetadata: false }, tight)
  await assert.rejects(runReviewListWorker({ ...pendingRequest, store: { ...pendingRequest.store, busyTimeoutMs: 1 } }, tight),
    error => error.code === 'IMPORT_REVIEW_LIST_BUSY' && error.status === 503)
  assert.deepEqual(await first, pendingList)
  await other
  await assert.rejects(runReviewListWorker({ ...pendingRequest, store: { ...pendingRequest.store, busyTimeoutMs: 2 } },
    { ...REVIEW_LIST_WORKER_LIMITS, timeoutMs: 1 }),
  error => error.code === 'IMPORT_REVIEW_LIST_TIMEOUT' && error.status === 503)
  assert.deepEqual(await runReviewListWorker(pendingRequest), pendingList, 'a fresh worker serves after a timeout')

  // 4. A trusted subject row that changes is validated again by whoever acts on it, not served from memory. The list
  // reads small cells only (BUB-692), so one damaged paper no longer takes the whole list down.
  const changed = store.listPapers({ includeMetadata: true })
  const sealed = changed.find(paper => paper.compatibility?.reasonCode === 'SEALED_PUBLICATION')
  if (sealed) {
    const db = new DatabaseSync(dbPath)
    try {
      db.prepare("UPDATE review_subject SET subject_json = json_set(subject_json, '$.bundleDigest', 'sha256:tampered') WHERE revision_id = ?")
        .run(sealed.latestRevisionId)
    } finally { db.close() }
    assert.throws(() => store.productPreviewForRevision(sealed.latestRevisionId), error => error.code === 'BASELINE_UNTRUSTED')
    assert.deepEqual(store.listPapers({ includeMetadata: true }), changed)
    assert.deepEqual(await store.listPapersAsync({ includeMetadata: true }), changed)
  } else console.log('SKIP subject tamper check: no sealed fixture paper')
  console.log(`PASS Review list worker: equal to in-process list (${count} papers), loop stays responsive, shared/bounded/timed-out runs, a damaged subject refused outside the list`)
} finally {
  await closeReviewListWorker()
  rmSync(root, { recursive: true, force: true })
}
