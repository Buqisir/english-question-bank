import assert from 'node:assert/strict'
import './lib/reviewTestLockRoot.mjs'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'
import { createImportReviewStore } from '../server/import-review/importReviewStore.mjs'
import { createImportReviewRoutes } from '../server/import-review/importReviewRoutes.mjs'
import { readJsonRouteBody, runRoutes } from '../server/router/index.mjs'
import { NCK1_OCR_CONFIRMATION_SCHEMA_VERSION } from '../server/paper-import/nck1OcrSourceEvidence.mjs'
import { runFinalizeWorker } from '../server/import-review/runFinalizeWorker.mjs'
import { acquireRevisionUpload } from '../server/import-review/reviewUploadLocks.mjs'
import {
  buildNck1OcrReviewProjection, validateNck1OcrReviewConfirmation, buildAgentOcrCorrectionReport,
} from '../server/import-review/revisionProjection.mjs'

const previous = process.env.EQB_OCR_REVIEW_FIXTURE_ONLY
let fixtureFunctions
try {
  process.env.EQB_OCR_REVIEW_FIXTURE_ONLY = '1'
  fixtureFunctions = await import('./verify-import-review-ocr-confirmation.mjs')
} finally {
  if (previous === undefined) delete process.env.EQB_OCR_REVIEW_FIXTURE_ONLY
  else process.env.EQB_OCR_REVIEW_FIXTURE_ONLY = previous
}
const { writeSyntheticSource, reviewManifest, uploadRevision } = fixtureFunctions
const root = mkdtempSync(path.join(tmpdir(), 'eqb-ocr-worker-'))
let server
try {
  const staging = path.join(root, 'staging')
  mkdirSync(staging)
  const { evidence } = writeSyntheticSource(staging, { imageSize: '1200x1680' })
  const configPath = path.join(staging, 'config.json')
  writeFileSync(configPath, JSON.stringify({
    ...JSON.parse(readFileSync(configPath)), importProfile: 'public-paper-v1',
  }))
  const manifest = reviewManifest(staging)
  const confirmation = {
    schemaVersion: NCK1_OCR_CONFIRMATION_SCHEMA_VERSION,
    paperId: manifest.paperId, sourceSetDigest: evidence.sourceSetDigest,
    evidenceDigest: evidence.evidenceDigest, confirmed: true,
    documents: evidence.documents.map(document => ({
      documentId: document.documentId,
      pages: document.pages.map(page => ({
        page: page.page,
        orderedItems: page.observations.map(observation => ({
          itemId: `item:${observation.observationId}`,
          observationIds: [observation.observationId], text: observation.text,
        })),
        furnitureObservationIds: [],
        visualClassifications: page.regions.filter(region => region.kind === 'visual')
          .map(region => ({ regionId: region.regionId, classification: 'furniture' })),
      })),
    })),
  }
  const input = { bundleDigest: manifest.bundleDigest, confirmation, correctionNotes: [] }
  async function uploaded(name) {
    const options = {
      dbPath: path.join(root, name, 'review.sqlite'), filesRoot: path.join(root, name, 'files'),
      rendererBuildId: 'ocr-worker-test',
      // Match the website API's non-blocking behavior when another writer owns SQLite.
      busyTimeoutMs: 0,
    }
    const store = createImportReviewStore(options)
    const created = store.createRevision(manifest)
    uploadRevision(store, created, staging, manifest.files)
    const revision = await store.finalizeUploadedRevision(created.revision.id)
    // Cold process: confirmation must not depend on the finalizer's memory cache.
    return { store: createImportReviewStore(options), revision, options }
  }
  const stages = {}
  let before = performance.now()
  const projection = buildNck1OcrReviewProjection(staging)
  stages.projectionMs = performance.now() - before
  before = performance.now()
  validateNck1OcrReviewConfirmation(projection, confirmation)
  stages.confirmationMs = performance.now() - before
  before = performance.now()
  buildAgentOcrCorrectionReport(projection, confirmation, [])
  stages.reportIncludingSecondConfirmationMs = performance.now() - before
  const sync = await uploaded('sync')
  // Stores in this process share the build-identity provider. Let its startup
  // worker finish before measuring the OCR request path.
  await sync.store.ready()
  const startedSync = performance.now()
  const syncReceipt = sync.store.confirmOcrRevision(manifest.paperId, sync.revision.id, input, 'agent',
    { reviewerKind: 'import_agent' })
  const synchronousMs = performance.now() - startedSync
  const asyncCase = await uploaded('worker')
  await asyncCase.store.ready()
  await assert.rejects(runFinalizeWorker(staging, asyncCase.revision, {
    operation: 'ocr-confirmation', input, reviewerKind: 'import_agent', timeoutMs: 1,
  }), { code: 'IMPORT_REVIEW_FINALIZE_TIMEOUT' })
  const syncBaseline = process.argv.includes('--sync-baseline')
  const store = syncBaseline ? {
    ...asyncCase.store,
    confirmUploadedOcrRevision: (...args) => asyncCase.store.confirmOcrRevision(...args),
  } : asyncCase.store
  const routes = createImportReviewRoutes({ getStore: () => store, agentToken: 'synthetic-token' })
  server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (url.pathname === '/api/health') { response.end('ok'); return }
    const handled = await runRoutes(routes, {
      request, response, url, context: {
        session: { role: 'member', accountKind: 'import_agent', username: 'agent' },
        readJsonBody: readJsonRouteBody,
        sendJson(target, status, body) {
          target.writeHead(status, { 'content-type': 'application/json' })
          target.end(JSON.stringify(body))
        },
      },
    })
    if (!handled) { response.writeHead(404); response.end() }
  })
  server.keepAliveTimeout = 60_000
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  await fetch(`${origin}/api/health`)
  function confirm() {
    return fetch(`${origin}/api/import-agent-reviews/papers/${manifest.paperId}`
      + `/revisions/${asyncCase.revision.id}/proofread-ocr`, {
      method: 'POST', headers: {
        authorization: 'Bearer synthetic-token', 'content-type': 'application/json',
      }, body: JSON.stringify(input),
    }).then(async result => ({ status: result.status, body: await result.json() }))
  }
  async function measureConfirmation(check, { probeHealth = false, ...diagnostics } = {}) {
    const health = []
    const startedAt = new Date().toISOString()
    const started = performance.now()
    let lastTick = started
    let lastCpu = process.threadCpuUsage()
    let peakEventLoopGap = { durationMs: 0 }
    function sampleGap(phase) {
      const now = performance.now()
      const cpu = process.threadCpuUsage()
      const durationMs = now - lastTick
      if (durationMs > peakEventLoopGap.durationMs) {
        peakEventLoopGap = {
          durationMs,
          phase,
          startedAfterMs: lastTick - started,
          mainThreadCpuMs: (cpu.user + cpu.system - lastCpu.user - lastCpu.system) / 1000,
        }
      }
      lastTick = now
      lastCpu = cpu
    }
    const interval = setInterval(sampleGap, 10, 'interval')
    let done = false
    let during = 0
    let response
    try {
      const pending = confirm().finally(() => { done = true })
      while (probeHealth && !done) {
        const before = performance.now()
        assert.equal(await (await fetch(`${origin}/api/health`)).text(), 'ok')
        health.push(performance.now() - before)
        if (!done) during++
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      response = await pending
    } finally {
      // The final response can settle before the overdue interval callback runs.
      sampleGap('end')
      clearInterval(interval)
    }
    const metrics = {
      check, ...diagnostics, startedAt, workerMs: lastTick - started,
      ...(probeHealth && { healthSamples: health.length, healthDuringConfirmation: during,
        maxHealthMs: Math.max(...health) }),
      maxEventLoopDelayMs: peakEventLoopGap.durationMs,
      peakEventLoopGap,
    }
    console.log(JSON.stringify(metrics))
    return { ...response, metrics }
  }
  if (!syncBaseline) {
    const lockedDb = new DatabaseSync(asyncCase.options.dbPath)
    try {
      lockedDb.exec('BEGIN IMMEDIATE')
      const busy = await measureConfirmation('ocr-confirmation-db-busy')
      assert.equal(busy.status, 409, JSON.stringify(busy.body))
      assert.equal(busy.body.code, 'IMPORT_REVIEW_PROMOTION_BUSY')
      assert.equal(busy.body.retryable, true)
      // OCR computation may take several seconds. Bound the synchronous gap
      // separately to catch a regression to SQLite's 5000 ms wait.
      assert(busy.metrics.maxEventLoopDelayMs < 2500, 'OCR confirmation must return the retryable conflict without waiting for the SQLite busy timeout')
    } finally { lockedDb.close() }
    assert.equal(asyncCase.store.getRevision(asyncCase.revision.id).state, 'awaiting_review')
  }
  const { status, body: response, metrics } = await measureConfirmation('ocr-confirmation-worker', {
    probeHealth: true, stages, synchronousMs,
  })
  assert(metrics.healthDuringConfirmation > 0, 'health must respond while OCR confirmation is computing')
  assert(metrics.maxEventLoopDelayMs < 1000, 'OCR confirmation event-loop delay must stay below 1 second')
  assert(metrics.maxHealthMs < 1000, 'OCR confirmation health requests must stay below 1 second')
  assert.equal(status, 200, JSON.stringify(response))
  const normalize = receipt => ({
    ...receipt, revisionId: 'normalized', confirmationId: 'normalized', confirmedAt: 'normalized',
  })
  assert.deepEqual(normalize(response.receipt), normalize(syncReceipt))
  assert.deepEqual(asyncCase.store.getRevision(asyncCase.revision.id).approval, response.receipt)
  const submit = body => asyncCase.store.confirmUploadedOcrRevision(
    manifest.paperId, asyncCase.revision.id, body, 'agent', { reviewerKind: 'import_agent' },
  )
  const replay = await confirm()
  assert.equal(replay.status, 200, JSON.stringify(replay.body))
  assert.deepEqual(replay.body.receipt, response.receipt, 'confirmation replay is idempotent')
  for (const body of [
    { ...input, bundleDigest: `sha256:${'0'.repeat(64)}`, confirmation: null },
    { ...input, correctionNotes: null },
  ]) {
    let expected
    try { sync.store.confirmOcrRevision(manifest.paperId, sync.revision.id, body, 'agent',
      { reviewerKind: 'import_agent' }) } catch (error) { expected = error }
    assert(expected, 'synchronous control must reject invalid input')
    await assert.rejects(submit(body), error => error.code === expected.code
      && error.message === expected.message && error.status === expected.status)
  }
  // Hold the real FIFO slot so concurrent DB changes happen while confirmation
  // is awaiting computation. The transaction must read the live state.
  async function concurrentChange(change, code) {
    const release = await acquireRevisionUpload('import-review-finalize-worker')
    const pending = assert.rejects(submit(input), { code })
    try {
      await new Promise(resolve => setImmediate(resolve))
      const db = new DatabaseSync(asyncCase.options.dbPath)
      try { change(db) } finally { db.close() }
    } finally { release() }
    await pending
  }
  await concurrentChange(db => db.prepare(`INSERT INTO import_review_shipping_guards
    (id, paper_id, revision_id, approval_id, acquired_by, acquired_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run('test-guard', manifest.paperId, asyncCase.revision.id, 'test-approval', 'test', 'test'),
  'IMPORT_REVIEW_SHIPPING_IN_PROGRESS')
  const db = new DatabaseSync(asyncCase.options.dbPath)
  try { db.exec('DELETE FROM import_review_shipping_guards') } finally { db.close() }
  await concurrentChange(db => db.prepare(
    'UPDATE import_review_papers SET latest_revision_id = NULL WHERE paper_id = ?',
  ).run(manifest.paperId), 'IMPORT_REVIEW_STALE_REVISION')
  const filePath = path.join(asyncCase.options.filesRoot, asyncCase.revision.id, 'config.json')
  const original = readFileSync(filePath)
  const changed = Buffer.from(original)
  changed[0] ^= 1
  writeFileSync(filePath, changed)
  await assert.rejects(submit(input), { code: 'IMPORT_REVIEW_FILE_DIGEST_MISMATCH' })
  assert.deepEqual(asyncCase.store.getRevision(asyncCase.revision.id).approval, response.receipt,
    'rejections must never rewrite the existing receipt')
  console.log('verify-import-review-ocr-worker: PASS (receipt deep-strict-equal)')
} finally {
  await new Promise(resolve => server ? server.close(resolve) : resolve())
  rmSync(root, { recursive: true, force: true })
}
await import('./import-pipeline/ocr-raster-finalize.test.mjs')
