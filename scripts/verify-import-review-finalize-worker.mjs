import assert from 'node:assert/strict'
import './lib/reviewTestLockRoot.mjs'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'
import { createImportReviewStore, reviewBundleDigest } from '../server/import-review/importReviewStore.mjs'
import { buildImportReviewProjection, buildNck1SealedReviewProjection, reviewBundleFilePaths,
  reviewBundleFilePathsForProjection, loadNck1ReviewSource } from '../server/import-review/revisionProjection.mjs'
import { finalizeContentSubject, finalizeInventory, finalizeProjection } from '../server/import-review/finalizeComputation.mjs'
import { projectionDetailView } from '../server/import-review/reviewDetailView.mjs'
import { reviewBuildIdentityProvider } from '../server/import-review/reviewBuildIdentity.mjs'
import { preparedWriteMatches } from '../server/import-review/reviewCompatibilityWrite.mjs'
import { runFinalizeWorker } from '../server/import-review/runFinalizeWorker.mjs'
import { digestJson, sha256 } from '../shared/paper-canonical/stable.mjs'
import { importCanonicalCandidate } from '../shared/paper-canonical/compiler.mjs'
import { freezeReviewFixture, reviewFixtureManifest } from './lib/reviewPublicationFixture.mjs'
import { buildProductPreviewPayload } from '../server/import-review/reviewSubject.mjs'
import { saveProductPreview as legacySaveProductPreview } from '../test-fixtures/review-compatibility/legacy-preview-6dc7530b.mjs'
import { prebindReviewFixtureReferences, removeOwnedReviewReferences } from './lib/syntheticReviewAnswerFixture.mjs'
import { listeningReviewSubject, RETAINED_LISTENING_NAVIGATION } from '../server/paper-import/listeningReview.mjs'
import { prepareSpellingReview, SPELLING_REVIEW_FILE } from '../server/paper-import/spellingReview.mjs'
import { LISTENING_AUDIO_PATHS } from '../server/paper-import/listeningAudioEvidence.mjs'
import { configuredBlobStore } from '../server/paper-import/blobStore.mjs'
import { productInputDigest, PRODUCT_MANIFEST } from '../server/paper-import/frozenProducts.mjs'
import { alignReviewedListeningSentences } from './import-pipeline/listening-sentence-align.mjs'
import { LISTENING_RECORDING_CHECK_FILE } from '../server/paper-import/listeningRecordingCheckFile.mjs'
import { LISTENING_BASE_FILE, listeningBase } from './import-pipeline/lib-listening-recording-check.mjs'
import { recordingCheckFixture } from './lib/listeningRecordingCheckFixture.mjs'
import { mergeListeningSentenceAnalysis } from '../server/paper-import-ai/analyzeListening.mjs'

const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
let makeReviewRoot, writeStagedAnalyses
try {
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  ;({ makeReviewRoot, writeStagedAnalyses } = await import('./verify-universal-nck1-publish.mjs'))
} finally {
  if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous
}

const root = mkdtempSync(path.join(tmpdir(), 'eqb-finalize-worker-'))
let server
try {
  const fixture = makeReviewRoot(path.join(root, 'fixture'), 'paper-finalize-worker', undefined, { listening: true })
  const directory = fixture.reviewRoot
  const options = { reviewKind: 'candidate', requireAnalyses: true }
  const synchronous = buildImportReviewProjection(directory, options)
  function assertByteTypes(value) {
    if (value instanceof Uint8Array) assert.equal(value.constructor, Uint8Array,
      'native Review source bytes retain their public Uint8Array type')
    else if (value && typeof value === 'object') Object.values(value).forEach(assertByteTypes)
  }
  assertByteTypes(synchronous.sourceInput)
  assert.equal(sha256(Buffer.from(legacySaveProductPreview.toString())),
    'sha256:95f750c91a3d18504a1f7eb41746fc5cc8f3af1415803d425b96059f19f97660')
  let legacyJson
  const previewRevision = { id: 'rev-preview-byte-parity', bundleDigest: synchronous.candidateDigest }
  legacySaveProductPreview({ prepare: () => ({ run: (...values) => { legacyJson = values[4] } }) },
    previewRevision, 'legacy-renderer', synchronous)
  const currentJson = JSON.stringify(buildProductPreviewPayload(previewRevision, synchronous))
  assert.deepEqual(Buffer.from(currentJson), Buffer.from(legacyJson),
    'preview JSON bytes must match the actual 6dc7530b constructor on the same listening fixture')
  console.log('PASS preview payload JSON bytes match original 6dc7530b constructor')
  const revision = { reviewKind: 'candidate', candidateDigest: synchronous.candidateDigest }
  const worker = await runFinalizeWorker(directory, revision)
  // BUB-662: only what the store reads comes back; the original paper and the frozen PDFs stay in the child.
  assert.deepEqual(worker.detailView, projectionDetailView(synchronous), 'the detail view must match the synchronous projection')
  const workerJson = JSON.stringify(buildProductPreviewPayload(revision, synchronous))
  assert(worker.preview.json === workerJson, 'the preview bytes must match the synchronous payload')
  assert.equal(worker.preview.payloadDigest, digestJson(JSON.parse(workerJson)))
  assert.deepEqual(worker.sourceDocuments, synchronous.manifest?.documents)
  assert.equal(worker.materializationBytes, undefined, 'only a v3 bundle needs the source materialization')
  assert.deepEqual((await runFinalizeWorker(directory, { ...revision, manifest: { schemaVersion: 'web-import-review-bundle-v3' } }))
    .materializationBytes, synchronous.sourceInput.materializationBytes)
  for (const buffer of Object.values(worker.detailView).filter(Buffer.isBuffer)) {
    assert(buffer.buffer.byteLength <= worker.detailPacketBytes, 'a cached Buffer keeps only the detail packet alive')
  }
  assert.deepEqual(worker.expectedFiles, finalizeInventory(directory, revision))
  assert.equal(worker.inventoryError, undefined)

  // The real entry works each recording and scan out once; EQB_CONTENT_REUSE=off never opens that, and changes nothing (BUB-767).
  {
    const probe = path.join(root, 'reuse.json')
    const probed = async more => {
      const added = { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import ${path.resolve('test-fixtures/change-sheet/reuse-probe.mjs')}`, EQB_REUSE_PROBE: probe, ...more }
      const saved = Object.fromEntries(Object.keys(added).map(name => [name, process.env[name]]))
      rmSync(probe, { force: true })
      try { Object.assign(process.env, added); return await runFinalizeWorker(directory, revision) } finally {
        for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
      }
    }
    // Only the length of a v8 packet may differ: equal strings are written once when they are the same object.
    const content = ({ detailPacketBytes: _length, ...result }) => result
    assert.deepEqual(content(await probed({})), content(worker))
    const stats = JSON.parse(readFileSync(probe, 'utf8'))
    assert(stats.sha256.reused > 0 && stats.candidate.reused > 0, JSON.stringify(stats))
    assert.deepEqual(content(await probed({ EQB_CONTENT_REUSE: 'off' })), content(worker))
    assert.equal(existsSync(probe), false, 'EQB_CONTENT_REUSE=off must not open the reuse')
  }

  await assert.rejects(runFinalizeWorker(path.join(root, 'missing'), revision), error =>
    error.code && error.message.includes('config'))
  await assert.rejects(runFinalizeWorker(directory, revision, { timeoutMs: 1 }),
    { code: 'IMPORT_REVIEW_FINALIZE_TIMEOUT' })
  const usage = {}
  await assert.rejects(runFinalizeWorker(directory, revision, { usage, limits: { heapMb: 1024, treeRssMb: 1, sampleMs: 5 } }),
    { code: 'IMPORT_REVIEW_FINALIZE_MEMORY_LIMIT' })
  assert(usage.peakTreeRssBytes > 1024 ** 2, 'the peak is reported for the log')
  await assert.rejects(runFinalizeWorker(directory, revision, { limits: { heapMb: 8, treeRssMb: 1024, sampleMs: 250 } }),
    { code: 'IMPORT_REVIEW_FINALIZE_WORKER_EXIT' }, 'a child out of heap fails this finalize, not the server')
  assert.equal(spawnSync('pgrep', ['-P', String(process.pid), '-f', 'finalizeWorker'], { encoding: 'utf8' }).stdout, '',
    'no finalize process is left behind')
  // Failure/termination must release the shared slot, including queued work.
  const concurrent = await Promise.all([
    runFinalizeWorker(directory, revision, { timeoutMs: 1 }).catch(error => error.code),
    runFinalizeWorker(directory, revision),
  ])
  assert.equal(concurrent[0], 'IMPORT_REVIEW_FINALIZE_TIMEOUT')
  assert.deepEqual(concurrent[1].detailView, worker.detailView)

  const files = reviewBundleFilePaths(directory).map(file => {
    const bytes = readFileSync(path.join(directory, file.path))
    return { ...file, sha256: sha256(bytes), byteLength: bytes.length }
  })
  const manifest = {
    schemaVersion: 'web-import-review-bundle-v1',
    paperId: synchronous.paperId, paperName: synchronous.paperName,
    sourceDigest: synchronous.sourceDigest, candidateDigest: synchronous.candidateDigest,
    visibleStructureDigest: synchronous.visibleStructureDigest, analysisDigest: synchronous.analysisDigest,
    producerBuildId: 'finalize-worker-test', files,
  }
  manifest.bundleDigest = reviewBundleDigest(manifest)
  function upload(name, input = manifest, from = directory) {
    const dbPath = path.join(root, name, 'review.sqlite')
    const store = createImportReviewStore({
      dbPath, filesRoot: path.join(root, name, 'revisions'), rendererBuildId: 'finalize-worker-test',
    })
    const { revision } = store.createRevision(input)
    for (const file of input.files) {
      const target = store.fileForUpload(revision.id, file.path)
      mkdirSync(path.dirname(target.destination), { recursive: true })
      writeFileSync(target.destination, readFileSync(path.join(from, file.path)))
      store.completeFileUpload(revision.id, file.path, file)
    }
    return { store, revision, dbPath }
  }

  const sync = upload('sync')
  await sync.store.ready()
  const startedSync = performance.now()
  const syncResult = sync.store.finalizeRevision(sync.revision.id)
  const synchronousMs = performance.now() - startedSync
  const asyncCase = upload('async')
  server = createServer((request, response) => {
    assert.equal(request.url, '/api/health')
    response.end('ok')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}/api/health`
  await fetch(url)
  const delays = []
  const health = []
  let lastTick = performance.now()
  const interval = setInterval(() => {
    const now = performance.now()
    delays.push(now - lastTick)
    lastTick = now
  }, 10)
  let done = false
  let healthDuringFinalize = 0
  const startedWorker = performance.now()
  // Diagnostic control: this must fail the responsiveness assertion.
  const pending = (process.argv.includes('--sync-baseline')
    ? Promise.resolve().then(() => asyncCase.store.finalizeRevision(asyncCase.revision.id))
    : asyncCase.store.finalizeUploadedRevision(asyncCase.revision.id))
    .finally(() => { done = true })
  while (!done) {
    const before = performance.now()
    assert.equal(await (await fetch(url)).text(), 'ok')
    health.push(performance.now() - before)
    if (!done) healthDuringFinalize++
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const asyncResult = await pending
  clearInterval(interval)
  const workerMs = performance.now() - startedWorker
  assert(healthDuringFinalize > 0, 'health must respond while finalize is still computing')
  assert(delays.length > 0, 'finalize must yield to the main event loop before completing')
  assert(Math.max(...delays) < 1000, 'finalize event-loop delay must stay below 1 second')
  assert(Math.max(...health) < 1000, 'concurrent health requests must stay below 1 second')
  for (const field of ['state', 'sourceDigest', 'candidateDigest', 'visibleStructureDigest', 'analysisDigest', 'rendererBuildId']) {
    assert.deepEqual(asyncResult[field], syncResult[field], field)
  }
  assert.deepEqual(asyncCase.store.productPreviewForRevision(asyncResult.id).preview,
    buildProductPreviewPayload(asyncResult, synchronous))
  assert.equal(asyncCase.store.compatibilityForRevision(asyncResult.id).reasonCode, 'MISSING_FROZEN_PRODUCTS')
  assert.equal(asyncCase.store.listPapers()[0].compatibility.reasonCode, 'MISSING_FROZEN_PRODUCTS')
  assert.throws(() => asyncCase.store.projectionForRevision(asyncResult.id),
    { code: 'IMPORT_REVIEW_RENDERER_STALE', reasonCode: 'MISSING_FROZEN_PRODUCTS' },
    'a legacy fixture without frozen products retains its original preview but cannot derive live content')
  assert.equal(asyncCase.store.compatibilityForRevision(asyncResult.id).eligible, false)
  assert.equal(asyncCase.store.listPapers()[0].compatibility.eligible, false)
  const frozenApproval = asyncCase.store.approveRevision(asyncResult.paperId, asyncResult.id,
    { bundleDigest: asyncResult.bundleDigest }, 'owner')
  assert.equal(frozenApproval.revisionId, asyncResult.id)
  const frozenRequest = asyncCase.store.registerPublicationRequest(asyncResult.paperId, {
    revisionId: asyncResult.id, requestId: 'publication-request-00000000-0000-4000-8000-000000000001',
    secretHash: sha256('missing-products'),
  }, 'agent')
  assert.equal(asyncCase.store.grantPublicationRequest(frozenRequest.requestId, 'owner').state, 'granted')
  assert.equal(asyncCase.store.getRevision(asyncResult.id).approval.approvalId, frozenApproval.approvalId,
    'unknown compatibility allows frozen review approval while publication remains guarded')
  const evidenceDb = new DatabaseSync(asyncCase.dbPath)
  try {
    const evidence = evidenceDb.prepare('SELECT evidence_json FROM review_compatibility WHERE revision_id=?')
      .get(asyncResult.id).evidence_json
    evidenceDb.prepare('UPDATE review_compatibility SET evidence_json=? WHERE revision_id=?')
      .run('{}', asyncResult.id)
    assert.equal(asyncCase.store.compatibilityForRevision(asyncResult.id).reasonCode, 'BASELINE_UNTRUSTED',
      'unknown diagnostics without a subject still require intact evidence')
    evidenceDb.prepare('UPDATE review_compatibility SET evidence_json=? WHERE revision_id=?')
      .run(evidence, asyncResult.id)
    // Historical production manifests may omit `files`; the fallback guard must
    // treat that as missing frozen products instead of failing the whole list.
    const manifestJson = evidenceDb.prepare('SELECT manifest_json FROM import_review_revisions WHERE id=?')
      .get(asyncResult.id).manifest_json
    const { files: _files, ...withoutFiles } = JSON.parse(manifestJson)
    for (const [label, files] of [['missing'], ['null', null], ['object', {}], ['string', 'files'], ['number', 1]]) {
      const malformed = label === 'missing' ? withoutFiles : { ...withoutFiles, files }
      evidenceDb.prepare('UPDATE import_review_revisions SET manifest_json=? WHERE id=?')
        .run(JSON.stringify(malformed), asyncResult.id)
      const listed = asyncCase.store.listPapers()[0]
      assert.equal(listed.compatibility.eligible, false,
        `a candidate manifest with ${label} files lists as ineligible instead of throwing`)
      assert.equal(listed.hasMediaCandidates, false, label)
      assert.equal(asyncCase.store.compatibilityForRevision(asyncResult.id).eligible, false, label)
      assert.equal(asyncCase.store.agentPaperStatus(asyncResult.paperId).compatibility.eligible, false, label)
      assert.deepEqual(finalizeContentSubject(root, asyncCase.store.getRevision(asyncResult.id), synchronous),
        { ok: false, reasonCode: 'MISSING_FROZEN_PRODUCTS' }, label)
      assert.throws(() => asyncCase.store.verifiedFileForRead(asyncResult.id, 'products/manifest-v1.json'),
        { code: 'IMPORT_REVIEW_NOT_FOUND', status: 404 }, label)
    }
    evidenceDb.prepare('UPDATE import_review_revisions SET manifest_json=? WHERE id=?')
      .run(manifestJson, asyncResult.id)
  } finally { evidenceDb.close() }
  function preview(dbPath) {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const row = db.prepare('SELECT * FROM import_review_product_previews').get()
      return JSON.parse(row.payload_json)
    } finally { db.close() }
  }
  // The playback URL embeds the independently allocated revision ID.
  const syncPreview = preview(sync.dbPath)
  const asyncPreview = preview(asyncCase.dbPath)
  syncPreview.consumption.listeningAudio.url = syncPreview.consumption.listeningAudio.url
    .replace(syncResult.id, asyncResult.id)
  assert.deepEqual(asyncPreview, syncPreview)
  const opening = 'Yes. Where will you meet your sister tomorrow morning? I will meet her beside the central library before lunch. Yes.'
  const sealedSource = makeReviewRoot(path.join(root, 'sealed-source'), 'paper-finalize-sealed', undefined,
    { listening: true, openingListeningText: opening })
  const initial = freezeReviewFixture(sealedSource.reviewRoot)
  const spokenSentences = opening.split(/(?<=[.?]) /u)
  const readJson = (directory, file) => JSON.parse(readFileSync(path.join(directory, file)))
  const writeJson = (directory, file, value) => writeFileSync(path.join(directory, file), JSON.stringify(value))
  const listeningPath = 'listening-review-v1.json'
  const windowPath = 'listening-review-evidence/window.json'
  const asr = { startSeconds: 0, endSeconds: 8, segments: spokenSentences.map((text, index) =>
    ({ start: 1.1 + index * 0.45, end: 1.5 + index * 0.45, text })) }
  const windowBytes = Buffer.from(JSON.stringify(asr))
  mkdirSync(path.join(sealedSource.reviewRoot, path.dirname(windowPath)))
  writeFileSync(path.join(sealedSource.reviewRoot, windowPath), windowBytes)
  const originalListening = {
    schemaVersion: 'listening-review-v1', subject: listeningReviewSubject(initial, initial.candidate),
    method: 'asr_source_comparison', reviewedBy: 'import_agent', reviewedAt: '2026-09-02T00:00:00Z',
    untrustedContentHandledAsData: true,
    scope: { purpose: 'teacher_navigation', verbatim: 'not_certified', wholeRecordingContent: 'not_certified' },
    evidence: [{ path: windowPath, sha256: sha256(windowBytes), byteLength: windowBytes.length,
      kind: 'asr_window', window: { startSeconds: 0, endSeconds: 8 },
      settings: { engine: 'apple', model: 'fixture', language: 'en', vad: false, computeType: 'fixture' } }],
    groups: initial.materialization.listening.transcript.map(({ segmentId, questionNumbers }, index) => ({
      segmentId, questionNumbers, decision: index < 2 ? 'usable' : 'review_required',
      reason: index === 0 ? 'listening-segment-rule-v8：原文为准，观察遍数 1，synthetic check' : 'Synthetic navigation check', limits: [],
      playback: index < 2 ? { startSeconds: 1 + index * 3, endSeconds: 3 + index * 3 } : null,
      occurrences: index < 2 ? [{ startSeconds: 1 + index * 3, endSeconds: 3 + index * 3,
        evidencePaths: [windowPath] }] : [],
    })),
  }
  writeJson(sealedSource.reviewRoot, listeningPath, originalListening)
  const sealedProjection = buildImportReviewProjection(sealedSource.reviewRoot, options)
  const sealedManifest = reviewFixtureManifest(sealedSource.reviewRoot, sealedProjection)
  const sealedDb = path.join(root, 'sealed.sqlite')
  const sealedStore = createImportReviewStore({ dbPath: sealedDb, filesRoot: path.join(root, 'sealed-files'),
    rendererBuildId: 'finalize-worker-test', deduplicateSealedFiles: true })
  const sealedDraft = sealedStore.createRevision(sealedManifest).revision
  for (const file of sealedManifest.files) {
    const { destination } = sealedStore.fileForUpload(sealedDraft.id, file.path)
    mkdirSync(path.dirname(destination), { recursive: true })
    writeFileSync(destination, readFileSync(path.join(sealedSource.reviewRoot, file.path)))
    sealedStore.completeFileUpload(sealedDraft.id, file.path, file)
  }
  // BUB-662: the finalize worker prepares the compatibility rows. Whether the store takes them or computes them
  // itself (build unknown beforehand, or another build by the time the worker ends), the rows are the same.
  const provider = reviewBuildIdentityProvider()
  const identity = ready => Object.assign((...args) => provider(...args), { ...provider, ready })
  const rowsFor = async (name, targetBuildIdentity, workerRows) => {
    const dbPath = path.join(root, `${name}.sqlite`), filesRoot = path.join(root, name)
    const source = new DatabaseSync(sealedDb)
    try { source.exec(`VACUUM INTO '${dbPath}'`) } finally { source.close() }
    cpSync(path.join(root, 'sealed-files'), filesRoot, { recursive: true })
    const metrics = {}
    await createImportReviewStore({ dbPath, filesRoot, rendererBuildId: 'finalize-worker-test', targetBuildIdentity })
      .finalizeUploadedRevision(sealedDraft.id, { metrics })
    assert.equal(metrics.workerRows, workerRows, `${name}: rows from the worker`)
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const { created_at: _created, ...subject } = db.prepare('SELECT * FROM review_subject').get()
      const { checked_at: _checked, ...compatibility } = db.prepare('SELECT * FROM review_compatibility').get()
      return { subject, compatibility, preview: { ...db.prepare('SELECT * FROM import_review_product_previews').get() } }
    } finally { db.close() }
  }
  const preparedRows = await rowsFor('rows-prepared', identity(provider.ready), true)
  assert.equal(preparedRows.compatibility.reason_code, 'CONTENT_EQUAL')
  assert(preparedRows.preview.sealed_publication_manifest_digest, 'a frozen paper is still sealed')
  assert.deepEqual(await rowsFor('rows-unknown', identity(async () => { throw new Error('not ready') }), false), preparedRows)
  assert.deepEqual(await rowsFor('rows-changed', identity(async () => ({ targetBuildId: `sha256:${'0'.repeat(64)}` })), false), preparedRows)
  {
    const row = { subject: Object.values(preparedRows.subject), verdict: preparedRows.compatibility }
    const plan = () => ({ subjectValues: [...row.subject, 'now'], compatibilityValues: [row.verdict.revision_id, row.verdict.target_build_id,
      row.verdict.comparator_version, 1, row.verdict.subject_digest, row.verdict.bundle_digest, 'equal', 'CONTENT_EQUAL', '', '', 'now'] })
    const expected = { revisionId: row.verdict.revision_id, bundleDigest: row.verdict.bundle_digest,
      rendererBuildId: preparedRows.subject.source_renderer_build_id, targetBuildId: row.verdict.target_build_id }
    assert.equal(preparedWriteMatches(plan(), expected), true)
    for (const key of Object.keys(expected)) {
      assert.equal(preparedWriteMatches(plan(), { ...expected, [key]: 'other' }), false, `rows for another ${key} are refused`)
    }
    for (const [list, index] of [['subjectValues', 0], ['subjectValues', 3], ['subjectValues', 4], ['subjectValues', 11],
      ['compatibilityValues', 0], ['compatibilityValues', 1], ['compatibilityValues', 2], ['compatibilityValues', 4], ['compatibilityValues', 5]]) {
      const changed = plan(); changed[list][index] = 'other'
      assert.equal(preparedWriteMatches(changed, expected), false, `${list}[${index}] is checked`)
    }
    assert.equal(preparedWriteMatches({ ...plan(), subjectValues: null }, expected), false, 'a verdict on a subject needs that subject')
    assert.equal(preparedWriteMatches(undefined, expected), false)
  }
  console.log('PASS compatibility rows are the same from the worker and from the store')
  const blobRoot = path.join(root, 'sealed-blobs')
  const blobPath = digest => path.join(blobRoot, 'eqb-blobs/v1/sha256', digest.slice(7))
  const localStorage = { QUESTION_BANK_BLOB_ROOT: blobRoot, QUESTION_BANK_FILE_STORE: 'local' }
  const previousStorage = Object.fromEntries(Object.keys(localStorage).map(key => [key, process.env[key]]))
  const playbackPath = 'listening/playback.mp3'
  const playback = await configuredBlobStore(localStorage).put(
    readFileSync(path.join(sealedSource.reviewRoot, LISTENING_AUDIO_PATHS.playback)),
  )
  const playbackInode = statSync(blobPath(playback.sha256)).ino
  try {
    Object.assign(process.env, localStorage)
    await sealedStore.finalizeUploadedRevision(sealedDraft.id)
  } finally {
    for (const [key, value] of Object.entries(previousStorage)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  const sealedCommitment = sealedStore.sealedPublicationCommitmentForRevision(sealedDraft.id)
  const sealedDirectory = path.join(sealedStore.revisionDirectory(sealedDraft.id), 'sealed-publication')
  const sealedBytes = readFileSync(path.join(sealedDirectory, 'manifest.json'))
  const sealed = JSON.parse(sealedBytes)
  assert.equal(sha256(sealedBytes), sealedCommitment.commitment)
  assert.equal(sealed.payloadDigest, digestJson(sealedStore.productPreviewForRevision(sealedDraft.id).preview))
  assert.equal(sealedStore.getRevision(sealedDraft.id).state, 'awaiting_review')
  // BUB-662: right after finalize, opening the paper and answering issues read the cached detail view. A cold
  // build on the main thread would leave a full projection in the cache.
  const noFullProjection = label => assert.equal(sealedStore.cacheStats().projections, 0, label)
  noFullProjection('finalize keeps no full projection')
  assert.equal(sealedStore.cacheStats().detailViews, 1)
  const warmDetail = sealedStore.paperDetail(sealedManifest.paperId)
  noFullProjection('opening the paper builds none')
  const coldStore = createImportReviewStore({ dbPath: sealedDb, filesRoot: path.join(root, 'sealed-files'), rendererBuildId: 'finalize-worker-test' })
  await coldStore.ready()
  assert.deepEqual(warmDetail, coldStore.paperDetail(sealedManifest.paperId), 'the same detail as a full rebuild')
  assert.equal(coldStore.cacheStats().projections, 1)
  assert(warmDetail.visibleStructure.length > 0)
  const withIssue = sealedStore.createIssue(sealedManifest.paperId, {
    revisionId: sealedDraft.id, surface: 'screen', pageNumber: 1, message: 'Synthetic problem.' }, 'owner')
  assert.deepEqual(withIssue.visibleStructure, warmDetail.visibleStructure)
  noFullProjection('adding an issue builds none')
  for (const file of sealed.files.filter(file => file.origin === 'sealed')) {
    const bytes = readFileSync(path.join(sealedDirectory, file.path))
    assert.equal(sha256(bytes), file.sha256)
    assert.equal(bytes.length, file.byteLength)
  }
  assert(sealed.files.some(file => file.origin === 'revision' && file.path === 'products/manifest-v1.json'))
  assert(sealed.files.some(file => file.path === 'canonical/source-asset.bin'))
  assert(sealed.files.some(file => file.path === 'listening/playback.mp3'))
  assert.equal(statSync(path.join(sealedDirectory, playbackPath)).ino, playbackInode)
  const sourceAsset = sealed.files.find(file => file.path === 'canonical/source-asset.bin')
  const sourceInode = statSync(path.join(sealedDirectory, sourceAsset.path)).ino
  assert.notEqual(sourceInode, playbackInode)
  assert.equal(statSync(blobPath(sourceAsset.sha256)).ino, sourceInode, 'previously unseen bytes are adopted')
  console.log('PASS worker finalize atomically commits complete sealed bytes, preview digest and awaiting_review without duplicating PDFs')

  const repair = path.join(root, 'local-repair')
  cpSync(sealedSource.reviewRoot, repair, { recursive: true })
  const originalRevision = sealedStore.getRevision(sealedDraft.id)
  const originalDirectory = sealedStore.revisionDirectory(originalRevision.id)
  const evidenceBase = { revision: originalRevision, directory: originalDirectory }
  const sourceManifest = readJson(repair, 'universal-source-manifest.json')
  const raw = readJson(repair, sourceManifest.materializationPath)
  const targetQuestion = raw.groups.find(group => group.slotId === 'reading.a').questions[0]
  const answer = raw.answers.find(entry => entry.questionId === targetQuestion.questionId)
  answer.value = targetQuestion.options.find(option => option.label !== answer.value).label
  writeJson(repair, sourceManifest.materializationPath, raw)
  writeStagedAnalyses(repair, raw)
  // Rebind the derived references; the source answer PDF is unchanged.
  assert(removeOwnedReviewReferences(repair))
  rmSync(path.join(repair, listeningPath))
  prebindReviewFixtureReferences(repair)
  writeJson(repair, listeningPath, originalListening)
  const products = readJson(repair, PRODUCT_MANIFEST)
  rmSync(path.join(repair, PRODUCT_MANIFEST))

  const bin = path.join(root, 'no-raster')
  mkdirSync(bin)
  writeFileSync(path.join(bin, 'pdftoppm'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  const originalPath = process.env.PATH
  process.env.PATH = `${bin}${path.delimiter}${originalPath}`
  try {
    const edited = buildImportReviewProjection(repair, options, evidenceBase)
    assert.notEqual(edited.candidateDigest, sealedProjection.candidateDigest)
    assert.deepEqual(edited.materialization.answers, sealedProjection.materialization.answers
      .map(entry => entry.questionId === targetQuestion.questionId ? { ...entry, value: answer.value } : entry))
    assert.deepEqual(edited.materialization.groups, sealedProjection.materialization.groups)
    assert.deepEqual(edited.reviewedListening.review.groups, originalListening.groups)
    assert.equal(edited.reviewedListening.review.subject.candidateDigest, edited.candidateDigest)
    assert.throws(() => buildImportReviewProjection(repair, options), /raster|page pixels/i)

    const ocrPath = 'materialization/nck1-ocr-source-evidence-v1.json'
    for (const [directory, missing] of [[repair, false], [repair, true], [originalDirectory, true]]) {
      const absolute = path.join(directory, ocrPath)
      const bytes = readFileSync(absolute)
      try {
        if (missing) rmSync(absolute)
        else writeFileSync(absolute, Buffer.concat([bytes, Buffer.from('\n')]))
        assert.throws(() => buildImportReviewProjection(repair, options, evidenceBase))
      } finally { writeFileSync(absolute, bytes) }
    }
    const pdf = sourceManifest.documents.find(file => file.role === 'question_source')
    const originalPdf = readFileSync(path.join(repair, pdf.path))
    const changedPdf = Buffer.concat([originalPdf, Buffer.from('\n% replacement source\n')])
    const pdfIdentity = { sha256: sha256(changedPdf), byteLength: changedPdf.length }
    const sourceFile = 'universal-source-manifest.json'
    try {
      writeFileSync(path.join(repair, pdf.path), changedPdf)
      writeJson(repair, sourceFile, { ...sourceManifest, documents: sourceManifest.documents.map(file =>
        file === pdf ? { ...file, ...pdfIdentity } : file) })
      writeJson(repair, sourceManifest.materializationPath, { ...raw, documents: raw.documents.map(file =>
        file.documentId === pdf.documentId ? { ...file, ...pdfIdentity } : file) })
      assert.throws(() => buildImportReviewProjection(repair, options, evidenceBase),
        /OCR evidence is not bound to the current immutable source/)
    } finally {
      writeFileSync(path.join(repair, pdf.path), originalPdf)
      writeJson(repair, sourceFile, sourceManifest)
      writeJson(repair, sourceManifest.materializationPath, raw)
    }
    for (const missing of [false, true]) {
      const absolute = path.join(repair, windowPath)
      try {
        if (missing) rmSync(absolute)
        else writeFileSync(absolute, Buffer.from('{}'))
        assert.throws(() => buildImportReviewProjection(repair, options, evidenceBase), /Listening review/)
      } finally { writeFileSync(absolute, windowBytes) }
    }

    const changed = structuredClone(originalListening)
    changed.groups[0].playback.endSeconds -= 0.2
    changed.groups[0].occurrences[0].endSeconds -= 0.2
    writeJson(repair, listeningPath, changed)
    assert.throws(() => buildImportReviewProjection(repair, { ...options,
      expectedCandidateDigest: edited.candidateDigest }, evidenceBase), /invalid subject/)
    changed.subject = edited.reviewedListening.review.subject
    writeJson(repair, listeningPath, changed)
    const rebound = buildImportReviewProjection(repair, options, evidenceBase)
    assert.deepEqual(rebound.reviewedListening.review, changed)
    assert.deepEqual(rebound.reviewedListening.review.groups.slice(1), originalListening.groups.slice(1))
    assert.deepEqual(rebound.reviewedListening.review.evidence, originalListening.evidence)

    // Seal the answer-only repair with the untouched listening review. The
    // Worker can only borrow the earlier revision from the store.
    writeJson(repair, listeningPath, originalListening)
    products.inputDigest = productInputDigest(repair, reviewBundleFilePathsForProjection(repair, edited),
      edited.reviewedListening)
    writeJson(repair, PRODUCT_MANIFEST, products)
    const projection = buildImportReviewProjection(repair, options, evidenceBase)
    const repairedManifest = { ...sealedManifest, expectedBaseRevisionId: originalRevision.id,
      sourceDigest: projection.sourceDigest, candidateDigest: projection.candidateDigest,
      visibleStructureDigest: projection.visibleStructureDigest, analysisDigest: projection.analysisDigest,
      files: reviewBundleFilePathsForProjection(repair, projection).map(file => {
        const bytes = readFileSync(path.join(repair, file.path))
        return { ...file, sha256: sha256(bytes), byteLength: bytes.length }
      }),
    }
    repairedManifest.bundleDigest = reviewBundleDigest(repairedManifest)
    const repairDraft = sealedStore.createRevision(repairedManifest).revision
    for (const file of repairedManifest.files) {
      const { destination } = sealedStore.fileForUpload(repairDraft.id, file.path)
      mkdirSync(path.dirname(destination), { recursive: true })
      writeFileSync(destination, readFileSync(path.join(repair, file.path)))
      sealedStore.completeFileUpload(repairDraft.id, file.path, file)
    }
    const completed = await sealedStore.finalizeUploadedRevision(repairDraft.id)
    assert.equal(completed.state, 'awaiting_review')
    assert(sealedStore.sealedPublicationCommitmentForRevision(completed.id).commitment)
    const sealedReplay = buildNck1SealedReviewProjection(sealedStore.revisionDirectory(completed.id), completed)
    assert.deepEqual(sealedReplay.reviewedListening.review.groups, originalListening.groups)
    assert.deepEqual(sealedReplay.materialization.answers, edited.materialization.answers)
  } finally { process.env.PATH = originalPath }
  console.log('PASS sealed answer repair, raster fallback on changed evidence and source, and selective listening changes')

  const speakerBase = path.join(root, 'speaker-base')
  cpSync(sealedSource.reviewRoot, speakerBase, { recursive: true })
  const spelling = prepareSpellingReview(readFileSync(path.join(speakerBase, sourceManifest.materializationPath)))
  spelling.reviewedBy = 'import_agent'
  spelling.reviewedAt = '2026-09-02T00:00:00Z'
  for (const target of spelling.targets) target.decision = 'unchanged'
  writeJson(speakerBase, SPELLING_REVIEW_FILE, spelling)
  const listeningAnalysisPath = 'analysis-listening.json'
  const baseAnalysis = readJson(speakerBase, listeningAnalysisPath)
  const openingId = originalListening.groups[0].segmentId
  const openingAlignment = alignReviewedListeningSentences(initial.materialization, originalListening, () => asr)
  assert.equal(openingAlignment[0].degraded, false, openingAlignment[0].reasons.join(', '))
  baseAnalysis.materials[openingId].sentences = openingAlignment[0].sentences.map(({ id }) => ({ id, zh: '逐句译文' }))
  writeJson(speakerBase, listeningAnalysisPath, mergeListeningSentenceAnalysis(baseAnalysis, openingAlignment))
  const speakerBaseLoaded = loadNck1ReviewSource(speakerBase)
  const baseCandidate = importCanonicalCandidate(speakerBaseLoaded.sourceInput).candidate
  writeJson(speakerBase, listeningPath, { ...originalListening, subject: listeningReviewSubject(speakerBaseLoaded, baseCandidate) })
  // The repair rebinds this sealed plan and renders every product from it.
  // Keep the synthetic paper's layout fixed so the transcript test needs only
  // one render per student edition, including the strict eight-page edition.
  const speakerPlanEdition = { omitCover: false, coverGapsPt: null, allowSplitOptionBank: false,
    layout: { profile: 'student-friendly-v1', fontSizePt: 12, figureLayout: 'natural',
      answerBoxHeightsMm: { application: 65, continuation: 57 } } }
  writeJson(speakerBase, 'pagination-plan.json', {
    schemaVersion: 'paper-pagination-plan-v4', paperId: initial.paperId,
    sourceDigest: baseCandidate.source.sha256, candidateDigest: baseCandidate.candidateDigest,
    editions: {
      largeComplete: { ...speakerPlanEdition, targetPages: 12, includeListening: true, breakSlotIds: [] },
      largeNoListening: { ...speakerPlanEdition, targetPages: 10, includeListening: false,
        breakSlotIds: ['language.cloze'] },
      economy8: { ...speakerPlanEdition, targetPages: 8, includeListening: false,
        layout: { ...speakerPlanEdition.layout, profile: 'student-friendly-economy-v2' },
        breakSlotIds: ['reading.b', 'reading.c', 'reading.d', 'reading.seven-choices',
          'language.cloze', 'language.grammar-fill', 'writing.continuation'] },
    },
  })
  const speakerBaseProjection = freezeReviewFixture(speakerBase)
  const speakerBaseManifest = reviewFixtureManifest(speakerBase, speakerBaseProjection)
  const speakerBaseRevision = { ...originalRevision, ...speakerBaseManifest, manifest: speakerBaseManifest }
  const speakerEvidence = { revision: speakerBaseRevision, directory: speakerBase }
  const occurrence = originalListening.groups[0].playback
  const edit = { scope: 'speaker', segmentId: openingId, start: 0, before: opening,
    after: `W: ${spokenSentences[0]}\nM: ${spokenSentences[1]}\nW: ${spokenSentences.slice(2).join(' ')}`, ...occurrence, occurrence,
    audioSha256: originalListening.subject.playbackAudioSha256,
    evidence: { path: windowPath, sha256: sha256(windowBytes) }, reason: 'Synthetic speaker check' }
  const speakerDir = path.join(root, 'speaker-candidate')
  cpSync(speakerBase, speakerDir, { recursive: true })
  writeJson(speakerDir, SPELLING_REVIEW_FILE, { ...spelling, listeningEdits: [edit] })
  const speakerLoaded = loadNck1ReviewSource(speakerDir)
  const { candidate: speakerCandidate } = importCanonicalCandidate(speakerLoaded.sourceInput)
  const speakerPlan = readJson(speakerDir, 'pagination-plan.json')
  writeJson(speakerDir, 'pagination-plan.json', { ...speakerPlan,
    sourceDigest: speakerCandidate.source.sha256, candidateDigest: speakerCandidate.candidateDigest })
  writeStagedAnalyses(speakerDir, speakerLoaded.materialization)
  const speakerReview = { ...originalListening, subject: listeningReviewSubject(speakerLoaded, speakerCandidate) }
  writeJson(speakerDir, listeningPath, speakerReview)
  freezeReviewFixture(speakerDir)
  const speakerProducts = readJson(speakerDir, PRODUCT_MANIFEST)
  const finalizeSpeaker = review => {
    writeJson(speakerDir, listeningPath, review)
    rmSync(path.join(speakerDir, PRODUCT_MANIFEST), { force: true })
    const projection = buildImportReviewProjection(speakerDir, options, speakerEvidence)
    speakerProducts.inputDigest = productInputDigest(speakerDir, reviewBundleFilePathsForProjection(speakerDir, projection),
      projection.reviewedListening)
    writeJson(speakerDir, PRODUCT_MANIFEST, speakerProducts)
    const manifest = { ...reviewFixtureManifest(speakerDir, projection), expectedBaseRevisionId: speakerBaseRevision.id }
    manifest.bundleDigest = reviewBundleDigest(manifest)
    return finalizeProjection(speakerDir, { ...manifest, manifest, reviewKind: 'candidate', evidenceBase: speakerEvidence })
  }
  assert.equal(finalizeSpeaker(speakerReview).materialization.listening.transcript[0].text, edit.after)
  const unusable = structuredClone(speakerReview)
  Object.assign(unusable.groups[0], { decision: 'review_required', playback: null, occurrences: [] })
  const moved = structuredClone(speakerReview)
  moved.groups[0].playback.endSeconds -= 0.2
  moved.groups[0].occurrences[0].endSeconds -= 0.2
  assert.throws(() => finalizeSpeaker(unusable), /listening edit must match a reviewed occurrence/)
  assert.throws(() => finalizeSpeaker(moved), /listening edit must match a reviewed occurrence/)
  assert.throws(() => finalizeSpeaker({ ...moved, method: RETAINED_LISTENING_NAVIGATION }),
    /retained navigation must match the finalized base exactly/)
  writeFileSync(path.join(speakerDir, windowPath), Buffer.from('{}'))
  assert.throws(() => finalizeSpeaker(speakerReview), /Listening review/)
  console.log('PASS speaker finalize rejects a revoked or moved current occurrence, altered retained navigation and changed evidence bytes')

  const origin = 'http://127.0.0.1:8787'
  mkdirSync(path.join(speakerBase, 'signals'), { recursive: true })
  writeJson(speakerBase, 'signals/review-restore.json', {
    schemaVersion: 'review-restore-v1', origin, paperId: speakerBaseRevision.paperId,
    revisionId: speakerBaseRevision.id, bundleDigest: speakerBaseRevision.bundleDigest, sealedRevision: speakerBaseRevision,
  })
  // What the listening said when it was sealed: only the edited material has to be checked again.
  writeJson(speakerBase, LISTENING_BASE_FILE, listeningBase(speakerBaseProjection.materialization, originalListening, speakerBaseRevision.id))
  const { startSeconds, endSeconds } = occurrence
  const checkedText = text => {
    writeJson(root, 'recording-check.json', recordingCheckFixture({ paperId: speakerBaseRevision.paperId, audioSha256: edit.audioSha256,
      segments: [{ segmentId: openingId, questionNumbers: originalListening.groups[0].questionNumbers, text, cut: { startSeconds, endSeconds } }] }))
    return ['--recording-check', path.join(root, 'recording-check.json')]
  }
  const editsFile = path.join(root, 'speaker-edits.json')
  writeJson(root, 'speaker-edits.json', { listeningEdits: [edit] })
  const runRepair = (name, args, { timeout = 90_000 } = {}) => {
    const work = path.join(root, `repair-${name}`)
    const result = spawnSync(process.execPath, [path.join(import.meta.dirname, 'import-pipeline/repair-listening-transcript.mjs'),
      '--dry-run', '--paper', speakerBaseRevision.paperId, '--revision', speakerBaseRevision.id,
      '--edits', editsFile, '--sealed-dir', speakerBase, '--work-dir', work, ...args],
    { encoding: 'utf8', env: { ...process.env, QUESTION_BANK_IMPORT_OPS_ORIGIN: origin }, timeout })
    return { work, result }
  }
  const rejectRepair = (name, args, error) => {
    const { result } = runRepair(name, args)
    assert.equal(result.status, 1, `${name}: ${result.error ?? result.stderr}`)
    assert.match(result.stderr, error, name)
  }
  const shard = 'analysis-reading-a.json'
  const omitted = 'analysis-reading-b.json'
  const replacements = (name, file) => {
    const directory = path.join(root, name)
    mkdirSync(directory)
    if (file) writeJson(directory, file, {})
    return directory
  }
  for (const [name, file] of [['listening', listeningAnalysisPath], ['config', 'config.json'], ['spelling', SPELLING_REVIEW_FILE]]) {
    rejectRepair(name, ['--analysis-dir', replacements(`analysis-${name}`, file)], /只接受封存基线已有的非听力讲评/)
  }
  const omittedReceipt = readJson(speakerBase, 'signals/review-restore.json')
  const manifestWithoutShard = { ...speakerBaseManifest, files: speakerBaseManifest.files.filter(file => file.path !== omitted) }
  assert.notEqual(manifestWithoutShard.files.length, speakerBaseManifest.files.length)
  manifestWithoutShard.bundleDigest = reviewBundleDigest(manifestWithoutShard)
  writeJson(speakerBase, 'signals/review-restore.json', { ...omittedReceipt, bundleDigest: manifestWithoutShard.bundleDigest,
    sealedRevision: { ...speakerBaseRevision, bundleDigest: manifestWithoutShard.bundleDigest, manifest: manifestWithoutShard } })
  rejectRepair('not-in-manifest', ['--analysis-dir', replacements('analysis-omitted', omitted)], /只接受封存基线已有的非听力讲评/)
  writeJson(speakerBase, 'signals/review-restore.json', omittedReceipt)
  rejectRepair('empty', ['--analysis-dir', replacements('analysis-empty')], /不能为空目录/)
  const shardPath = path.join(speakerBase, shard)
  const originalShard = path.join(root, 'original-shard.json')
  writeFileSync(originalShard, readFileSync(shardPath))
  const originalDigest = sha256(readFileSync(originalShard))
  const invalidAnalysis = replacements('analysis-invalid', shard)
  rmSync(shardPath)
  symlinkSync(originalShard, shardPath)
  rejectRepair('linked-target', ['--analysis-dir', invalidAnalysis], /待覆盖讲评必须是副本目录内的普通文件/)
  assert.equal(sha256(readFileSync(originalShard)), originalDigest)
  rmSync(shardPath)
  writeFileSync(shardPath, readFileSync(originalShard))
  const linkedInput = replacements('analysis-linked-input')
  symlinkSync(originalShard, path.join(linkedInput, shard))
  rejectRepair('linked-input', ['--analysis-dir', linkedInput], /只接受封存基线已有的非听力讲评/)
  rejectRepair('invalid-analysis', ['--analysis-dir', invalidAnalysis], /Reading analysis schema invalid/)
  rejectRepair('missing-analysis', [], /更正说话人时请用 --analysis/)
  const draft = readJson(speakerDir, listeningAnalysisPath)
  const correctedAlignment = alignReviewedListeningSentences(speakerLoaded.materialization, speakerReview, () => asr)
  assert.equal(correctedAlignment[0].degraded, false, correctedAlignment[0].reasons.join(', '))
  const expectedZh = ['是的，我会去。', '你明早在哪里见你姐姐？', '午饭前我会在中央图书馆附近见她。', '对，就在那里。']
  const translated = correctedAlignment[0].sentences.map((sentence, index) => ({ ...sentence, zh: expectedZh[index] }))
  assert.equal(translated.length, expectedZh.length)
  assert.deepEqual(translated.filter(({ en, speaker }) => en === 'Yes.' && speaker === 'W').map(({ zh }) => zh),
    [expectedZh[0], expectedZh[3]])
  const draftPath = (name, entries, transcript = edit.after) => {
    draft.materials[openingId] = { ...draft.materials[openingId], transcript, sentences: entries }
    writeJson(root, `${name}.json`, draft)
    return path.join(root, `${name}.json`)
  }
  const [first, { utf16Start, utf16End, ...legacyUnique }, third, last] = translated
  // The successful repair renders and validates the full PDF product set.
  const { work, result } = runRepair('repeated-utterance', ['--analysis',
    draftPath('speaker-analysis-positioned', [last, legacyUnique, first, third]), ...checkedText(edit.after)], { timeout: 180_000 })
  assert.equal(result.status, 0, result.error ?? result.stderr)
  assert.match(result.stdout, /"status": "local_finalized"/)
  assert.deepEqual(readJson(path.join(work, 'bundle'), listeningAnalysisPath).materials[openingId].sentences.map(({ zh }) => zh),
    expectedZh)
  assert(readJson(work, 'manifest.json').files.some(({ path: file, role }) => file === LISTENING_RECORDING_CHECK_FILE && role === 'listening_recording_check'))
  rejectRepair('not-what-the-recording-says', ['--analysis', draftPath('speaker-analysis-unheard', translated),
    ...checkedText(edit.after.replace('library', 'factory'))], /听力原文和录音有 1 处对不上[\s\S]*library[\s\S]*factory/u)
  console.log('PASS repair CLI seals the check against the recording and stops at a word the recording does not have')
  for (const [name, entries, transcript] of [
    ['missing-sentence-zh', [first, legacyUnique, third, { ...last, zh: '' }]],
    ['wrong-span', [first, legacyUnique, third, { ...last, utf16Start: first.utf16Start, utf16End: first.utf16End }]],
    ['wrong-id', [first, legacyUnique, third, { ...last, id: first.id }]],
    ['wrong-speaker', [first, legacyUnique, third, { ...last, speaker: 'M' }]],
    ['wrong-english', [first, legacyUnique, third, { ...last, en: 'No.' }]],
    ['duplicate-anchor', [...translated, { ...last, zh: first.zh }]],
    ['stale-transcript', translated, opening],
  ]) rejectRepair(name, ['--analysis', draftPath(`speaker-analysis-${name}`, entries, transcript)], /修订讲评缺少逐句译文/)
  console.log('PASS repair CLI rejects disallowed, unlisted, linked, empty or invalid analysis inputs and preserves the linked original')
  console.log('PASS repair CLI requires replacement listening analysis and retains sentence translations for speaker edits')
  console.log('PASS repair CLI binds repeated translations to their new sentence spans and rejects missing or ambiguous anchors')

  // A paper whose file list cannot be worked out: the child sends back why, and the server says so instead of trying again on its own thread.
  {
    const broken = path.join(root, 'broken-inventory')
    cpSync(directory, broken, { recursive: true })
    const source = path.join(broken, 'universal-source-manifest.json')
    const written = JSON.parse(readFileSync(source, 'utf8'))
    written.documents[0].pages = [{ page: 1, path: '../outside.png', mediaType: 'image/png' }]
    writeFileSync(source, JSON.stringify(written))
    const reason = { code: 'IMPORT_REVIEW_PATH_INVALID', message: /document paper page 1/u }
    assert.throws(() => finalizeInventory(broken, revision), reason)
    const { inventoryError, expectedFiles } = await runFinalizeWorker(broken, revision)
    assert.deepEqual([inventoryError?.code, expectedFiles], [reason.code, undefined])
    const changed = readFileSync(source)
    const input = { ...manifest, files: manifest.files.map(file => file.path === 'universal-source-manifest.json'
      ? { ...file, sha256: sha256(changed), byteLength: changed.length } : file) }
    input.bundleDigest = reviewBundleDigest(input)
    const { store, revision: uploaded } = upload('broken-inventory-store', input, broken)
    await assert.rejects(store.finalizeUploadedRevision(uploaded.id), reason)
    assert.equal(store.getRevision(uploaded.id).state, 'uploading')
  }

  // A valid hash with an invalid inventory must never partially finalize.
  writeFileSync(path.join(directory, 'extra.json'), '{}')
  const bad = { ...manifest, files: [...files, {
    path: 'extra.json', mediaType: 'application/json', role: 'source', sha256: sha256(Buffer.from('{}')), byteLength: 2,
  }] }
  bad.bundleDigest = reviewBundleDigest(bad)
  const rejected = upload('rejected', bad)
  await assert.rejects(rejected.store.finalizeUploadedRevision(rejected.revision.id),
    { code: 'IMPORT_REVIEW_FILES_INVALID' })
  assert.equal(rejected.store.getRevision(rejected.revision.id).state, 'uploading')
  const rejectedDb = new DatabaseSync(rejected.dbPath, { readOnly: true })
  try {
    assert.equal(rejectedDb.prepare('SELECT COUNT(*) AS n FROM import_review_product_previews').get().n, 0)
  } finally { rejectedDb.close() }
  const configPath = path.join(directory, 'config.json')
  writeFileSync(configPath, '{invalid JSON')
  const invalidSource = { ...manifest, files: files.map(file => file.path !== 'config.json' ? file : {
    ...file, sha256: sha256(readFileSync(configPath)), byteLength: readFileSync(configPath).length,
  }) }
  invalidSource.bundleDigest = reviewBundleDigest(invalidSource)
  const broken = upload('broken-projection', invalidSource)
  await assert.rejects(broken.store.finalizeUploadedRevision(broken.revision.id), error =>
    error.metrics.failedStage === 'projection')
  assert.equal(broken.store.getRevision(broken.revision.id).state, 'uploading')
  console.log(JSON.stringify({
    check: 'finalize-worker', synchronousMs, workerMs,
    healthSamples: health.length, healthDuringFinalize, maxHealthMs: Math.max(...health),
    eventLoopSamples: delays.length, maxEventLoopDelayMs: Math.max(...delays),
    projectionAndInventory: 'deep-strict-equal', persistedPreview: 'deep-strict-equal',
  }))
} finally {
  await new Promise(resolve => server ? server.close(resolve) : resolve())
  rmSync(root, { recursive: true, force: true })
}
