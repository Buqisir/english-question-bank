#!/usr/bin/env node
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { migrateGroupOwnershipFixture, rebuildGroupOwnershipFixture } from './lib/groupOwnershipFixture.mjs'
import { ownershipReady, ownershipState } from '../server/paper-canonical/groupOwnership.mjs'
import { copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statfsSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createImportReviewStore } from '../server/import-review/importReviewStore.mjs'
import { createPromotionWorkerService } from '../server/import-review/runPromotionWorker.mjs'
import { createPromotionOperationStore, ensurePromotionOperationShape } from '../server/import-review/promotionOperationStore.mjs'
import { acquireReviewCompatibilityLeader, beginReviewCompatibilityWork, closedPromotionSlot, inspectPromotionReservation } from '../server/import-review/reviewCompatibilityScheduling.mjs'
import { reviewProcessIdentity, matchingReviewProcess, reviewProcessGroupMembers, recordedProcessGroupMembers } from '../server/import-review/reviewProcessTree.mjs'
import { freezeReviewFixture, finalizeReviewFixture } from './lib/reviewPublicationFixture.mjs'
import { sha256 } from '../shared/paper-canonical/stable.mjs'
import { until, verifyPromotionWorkerMatrix } from '../test-fixtures/promotion-worker/verify.mjs'
import { verifyProcessExitSampling } from '../test-fixtures/promotion-worker/process-exit-sampling.mjs'
import { reviewDiskThresholds } from '../server/import-review/reviewDiskGuard.mjs'
import { createPaperSurfaceAnalysisAvailability } from '../server/search/paperSurfaceAvailability.mjs'
import { createTeachingFacetIndex } from '../server/search/teachingFacets.mjs'

const onDemandOnly = process.argv.includes('--on-demand-only')
// CI registers the pre-matrix checks and each slice of the isolated fault
// matrix as separate entries (scripts/verify-promotion-worker-*.mjs) so they
// run on different runners. Unset runs everything, as before.
const part = process.env.EQB_PROMOTION_WORKER_PART ?? 'all'
const faultSlice = part.match(/^faults-([1-9]\d*)-of-([1-9]\d*)$/u)
if (!['all', 'pre'].includes(part) && !(faultSlice && Number(faultSlice[1]) <= Number(faultSlice[2]))) {
  throw new Error(`Invalid EQB_PROMOTION_WORKER_PART: ${part}`)
}
const runPre = part !== 'all' ? part === 'pre' : true
const slice = faultSlice ? { index: Number(faultSlice[1]), count: Number(faultSlice[2]) } : null
if (!onDemandOnly && runPre) await verifyProcessExitSampling()
const disk = statfsSync(tmpdir())
assert.ok(disk.bavail * disk.bsize >= reviewDiskThresholds().wait, 'DISK_STOP_BELOW_10_GB')
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-promotion-worker-')))
if (runPre) {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE idx_review_promotion_unresolved(id)')
  assert.throws(() => ensurePromotionOperationShape(db))
  assert.equal(db.isTransaction, false)
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='import_review_promotion_operations'").get().n, 0)
  db.exec('DROP TABLE idx_review_promotion_unresolved')
  ensurePromotionOperationShape(db); ensurePromotionOperationShape(db)
  db.close()
  const self = await reviewProcessIdentity()
  assert.equal(await matchingReviewProcess({ ...self, startId: 'reused-pid-fixture' }), 'different')
  console.log('PASS interrupted additive migration rolls back atomically and reopens idempotently; reused PID is ambiguous')
  // Health check D6: slot process evidence persists across reboots, so a record
  // from another boot is dead even when its PID now names a live process.
  assert.equal(await matchingReviewProcess({ ...self, bootId: 'previous-boot' }), 'dead')
  assert.deepEqual(await recordedProcessGroupMembers({ ...self, bootId: 'previous-boot' }), [])
  console.log('PASS a previous-boot process record is dead and owns no process group, even with a reused live PID')
  verifyReviewStateRoot()
}
// Health check D6: EQB_REVIEW_STATE_ROOT keeps the promotion slot and its closed
// tombstones out of the boot-cleared runtime root. Run in a child so the module's
// roots come from that child's environment.
function verifyReviewStateRoot() {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-review-state-root-')))
  const runtime = path.join(base, 'runtime')
  const state = path.join(base, 'state')
  const closedId = randomUUID()
  mkdirSync(path.join(runtime, `.promotion-closed-${closedId}`), { recursive: true, mode: 0o700 })
  writeFileSync(path.join(runtime, `.promotion-closed-${closedId}`, 'reservation.json'),
    JSON.stringify({ version: 1, token: closedId, operationId: closedId }), { mode: 0o600 })
  writeFileSync(path.join(runtime, `.promotion-closed-${closedId}`, 'rollback-result.json'), JSON.stringify({ status: 'rolled-back' }), { mode: 0o600 })
  const probe = `
    const m = await import(process.argv[1])
    const out = {}
    out.missing = m.inspectPromotionReservation().state
    out.closed = m.rollbackSlotRecord(process.argv[2])?.outcome?.status
    const leader = m.acquireReviewCompatibilityLeader()
    const slot = m.reservePromotionSlot(leader.lease, { operationId: '${randomUUID()}', dbIdentity: process.argv[3], releaseIdentity: 'r' })
    out.reserved = m.inspectPromotionReservation().state
    out.released = m.releasePromotionSlot(slot.token)
    leader.release()
    out.diagnostics = m.reviewCompatibilityLockDiagnostics().stateRoot
    console.log(JSON.stringify(out))`
  const run = env => spawnSync(process.execPath, ['--input-type=module', '-e', probe,
    path.resolve('server/import-review/reviewCompatibilityScheduling.mjs'), closedId, base], {
    encoding: 'utf8', env: { ...process.env, EQB_REVIEW_COMPATIBILITY_TEST_LOCK_ROOT: runtime, ...env } })
  try {
    const result = run({ EQB_REVIEW_COMPATIBILITY_TEST_STATE_ROOT: state })
    const out = JSON.parse(result.stdout.trim().split('\n').pop() || '{}')
    assert.deepEqual(out, { missing: 'missing', closed: 'rolled-back', reserved: 'reserved', released: true, diagnostics: state }, result.stderr)
    assert.ok(existsSync(path.join(state, `.promotion-closed-${closedId}`, 'rollback-result.json')), 'closed tombstone migrated')
    const names = readdirSync(state).filter(name => name.startsWith('.promotion-closed-'))
    assert.equal(names.length, 2, 'the new slot closed into the state root')
    assert.ok(!readdirSync(runtime).some(name => name === 'promotion' || (name.startsWith('.promotion-closed-') && !name.endsWith(closedId))),
      'no slot entries were written to the runtime root')
    assert.ok(existsSync(path.join(runtime, 'leader')) === false && readdirSync(runtime).length >= 1)
    // A live slot left in the runtime root is never moved implicitly: it fences.
    const fenced = path.join(base, 'state-2')
    mkdirSync(path.join(runtime, 'promotion'), { mode: 0o700 })
    const blocked = run({ EQB_REVIEW_COMPATIBILITY_TEST_STATE_ROOT: fenced })
    assert.notEqual(blocked.status, 0)
    assert.match(blocked.stderr, /runtime root while the state root is in use/)
    // Also when the state root has its own slot (an older release ran in between).
    mkdirSync(path.join(state, 'promotion'), { mode: 0o700 })
    const both = run({ EQB_REVIEW_COMPATIBILITY_TEST_STATE_ROOT: state })
    assert.notEqual(both.status, 0)
    assert.match(both.stderr, /runtime root while the state root is in use/)
    console.log('PASS the promotion slot and closed rollback tombstones live in the persistent state root; a runtime-root slot fences instead of moving')
  } finally { rmSync(base, { recursive: true, force: true }) }
}
const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
const { makeReviewRoot, startPromotionServer, usePublicPaperFixtureProfile } = await import('./verify-universal-nck1-publish.mjs')
if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous
process.env.QUESTION_BANK_DB = path.join(root, 'bank.sqlite')
process.env.QUESTION_BANK_IMPORT_OPS_DB = path.join(root, 'review.sqlite')
process.env.QUESTION_BANK_IMPORT_OPS_ROOT = path.join(root, 'files')
process.env.QUESTION_BANK_PAPER_ASSET_ROOT = path.join(root, 'assets')
process.env.QUESTION_BANK_BLOB_ROOT = path.join(root, 'blobs')
process.env.QUESTION_BANK_FILE_STORE = 'local'
process.env.QUESTION_BANK_BUILD_ID = 'fixture-original-renderer'
process.env.EQB_REVIEW_COMPATIBILITY_AUTORUN = '0'
// BUB-532: a CI host's own cgroup memory.high must not make these publications wait.
process.env.EQB_PROMOTION_MEMORY_GATE = 'off'
let service, passed = false
// A fault-slice run leaves this block once the seed is prepared; finally still cleans up.
promotion: try {
  const store = createImportReviewStore({ dbPath: process.env.QUESTION_BANK_IMPORT_OPS_DB,
    filesRoot: process.env.QUESTION_BANK_IMPORT_OPS_ROOT, rendererBuildId: 'fixture-original-renderer', busyTimeoutMs: 0 })
  await store.ready()
  const fixture = makeReviewRoot(path.join(root, 'source'), 'paper-promotion-worker-a')
  const projection = freezeReviewFixture(fixture.reviewRoot)
  const reviewed = finalizeReviewFixture({ directory: fixture.reviewRoot, output: root, projection, store })
  const secondFixture = makeReviewRoot(path.join(root, 'source-b'), 'paper-promotion-worker-b')
  const secondProjection = freezeReviewFixture(secondFixture.reviewRoot)
  const second = finalizeReviewFixture({ directory: secondFixture.reviewRoot, output: root, projection: secondProjection, store })
  const thirdFixture = makeReviewRoot(path.join(root, 'source-c'), 'paper-promotion-worker-c')
  const thirdProjection = freezeReviewFixture(thirdFixture.reviewRoot)
  const third = finalizeReviewFixture({ directory: thirdFixture.reviewRoot, output: root, projection: thirdProjection, store, approve: false })
  // Preserve #668 different/unknown and interrupted historical-retry coverage.
  {
    const db = new DatabaseSync(process.env.QUESTION_BANK_IMPORT_OPS_DB)
    db.prepare(`UPDATE import_review_product_previews SET sealed_publication_manifest_digest=NULL
      WHERE revision_id IN (?, ?)`).run(second.revision.id, third.revision.id)
    db.close()
  }
  const requestId = `publication-request-${randomUUID()}`
  const secretHash = sha256('synthetic-scoped-capability')
  store.registerPublicationRequest(second.manifest.paperId, { requestId, secretHash,
    revisionId: second.revision.id, ttlSeconds: 3600 }, 'synthetic-agent')
  store.grantPublicationRequest(requestId, 'synthetic-owner')
  const seedDb = path.join(root, 'seed.sqlite')
  copyFileSync(process.env.QUESTION_BANK_IMPORT_OPS_DB, seedDb)
  {
    const db = new DatabaseSync(seedDb)
    // The existing fault matrix asserts historical compare-after-rollback.
    db.exec('UPDATE import_review_product_previews SET sealed_publication_manifest_digest=NULL')
    db.close()
  }
  // Fault trials start from the seed DB and the review files as they were when
  // it was copied, not from files later pre-matrix publications added.
  const seedFiles = path.join(root, 'seed-files')
  cpSync(path.join(root, 'files'), seedFiles, { recursive: true })
  const matrixInput = { root, seedDb, seedFiles, slice, ship: reviewed.approval,
    scoped: { paperId: second.manifest.paperId, requestId, secretHash },
    owner: { paperId: third.manifest.paperId, revisionId: third.revision.id, intent: 'publish',
      bundleDigest: third.revision.bundleDigest, rendererBuildId: third.revision.rendererBuildId } }
  if (!runPre) {
    if (!onDemandOnly) await verifyPromotionWorkerMatrix(matrixInput)
    passed = true
    break promotion
  }
  const db = new DatabaseSync(process.env.QUESTION_BANK_DB)
  db.exec(readFileSync(new URL('../data/sql/schema.sql', import.meta.url), 'utf8'))
  mkdirSync(process.env.QUESTION_BANK_PAPER_ASSET_ROOT)
  const paperAssetsDir = process.env.QUESTION_BANK_PAPER_ASSET_ROOT
  migrateGroupOwnershipFixture(db, paperAssetsDir)
  db.close()
  const availability = createPaperSurfaceAnalysisAvailability({ paperAssetsDir })
  const facets = createTeachingFacetIndex({ paperAssetsDir })
  const hook = await import('../test-fixtures/promotion-worker/hook.mjs')
  const { createSimilarQuestionsStore } = await import('../server/search/similarQuestions.mjs')
  const similar = createSimilarQuestionsStore({ paperAssetsDir, getTeachingFacetIndex: () => facets.getIndex() })
  hook.promotionFixtureHooks.deregister()
  let invalidations = 0
  service = createPromotionWorkerService({ getStore: () => store, afterPublish() {
    invalidations++
    similar.invalidate()
    availability.invalidate()
    facets.invalidate()
  } })
  {
    const { paperId, id: revisionId, bundleDigest, rendererBuildId } = reviewed.revision
    const input = { intent: 'publish', bundleDigest, rendererBuildId, targetVisibility: 'public' }
    const expected = store.preparePromotionOperation(paperId, 'owner_publish', { ...input, revisionId }, 'synthetic-owner')
    const operations = createPromotionOperationStore({ dbPath: process.env.QUESTION_BANK_IMPORT_OPS_DB })
    const { server, origin } = await startPromotionServer({ reviewStore: store }, service)
    try {
      const leader = acquireReviewCompatibilityLeader()
      assert(leader)
      const compatibility = beginReviewCompatibilityWork(leader.lease)
      try {
        assert(compatibility)
        const response = await fetch(`${origin}/api/import-reviews/papers/${paperId}/revisions/${revisionId}/publish`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-synthetic-owner': '1',
            'x-eqb-csrf': 'owner-review', origin }, body: JSON.stringify(input),
        })
        assert.equal(response.status, 409)
        const result = await response.json()
        assert.equal(result.code, 'IMPORT_REVIEW_PROMOTION_BUSY')
        assert.equal(result.operationId, undefined)
        assert.equal(operations.find('owner_publish', 'synthetic-owner', expected), null)
        assert.equal(store.latestPromotion(paperId), null)
        assert.equal(inspectPromotionReservation().state, 'missing')
        assert.equal(result.error, '发布服务正忙，请稍后刷新状态。')
      } finally {
        if (compatibility) assert(await compatibility.finish({ notStarted: true }))
        leader.release()
      }
    } finally {
      await new Promise(resolve => server.close(resolve))
    }
    console.log('PASS Owner publication busy during compatibility occupancy leaves no operation or reservation')
  }
  {
    // BUB-532: the memory gate runs before the leader and the slot; its refusal is a retryable 503.
    const { paperId, id: revisionId, bundleDigest, rendererBuildId } = reviewed.revision
    const input = { intent: 'publish', bundleDigest, rendererBuildId, targetVisibility: 'public' }
    const expected = store.preparePromotionOperation(paperId, 'owner_publish', { ...input, revisionId }, 'synthetic-owner')
    const operations = createPromotionOperationStore({ dbPath: process.env.QUESTION_BANK_IMPORT_OPS_DB })
    let gateCalls = 0
    const gated = createPromotionWorkerService({ getStore: () => store, afterPublish() {}, async waitForMemory() {
      gateCalls++
      assert.equal(inspectPromotionReservation().state, 'missing')
      const leader = acquireReviewCompatibilityLeader()
      assert(leader, 'the memory gate must not hold the admission leader')
      leader.release()
      throw Object.assign(new Error('服务器内存紧张，这次没有发布。请过几分钟再试。'), {
        code: 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY', reasonCode: 'MEMORY_BUSY', status: 503, retryable: true })
    } })
    const { server, origin } = await startPromotionServer({ reviewStore: store }, gated)
    try {
      const response = await fetch(`${origin}/api/import-reviews/papers/${paperId}/revisions/${revisionId}/publish`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-synthetic-owner': '1',
          'x-eqb-csrf': 'owner-review', origin }, body: JSON.stringify(input),
      })
      assert.equal(response.status, 503)
      const result = await response.json()
      assert.equal(gateCalls, 1)
      assert.equal(result.code, 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY')
      assert.equal(result.retryable, true)
      assert.equal(result.error, '服务器内存紧张，这次没有发布。请过几分钟再试。')
      assert.equal(operations.find('owner_publish', 'synthetic-owner', expected), null)
      assert.equal(store.latestPromotion(paperId), null)
      assert.equal(inspectPromotionReservation().state, 'missing')
    } finally {
      await new Promise(resolve => server.close(resolve))
    }
    console.log('PASS memory gate refuses before leader and slot with a retryable 503 and leaves no operation')
  }
  {
    const invalidFixture = makeReviewRoot(path.join(root, 'source-invalid'), 'paper-promotion-worker-invalid-seal')
    const invalidProjection = freezeReviewFixture(invalidFixture.reviewRoot)
    const invalid = finalizeReviewFixture({ directory: invalidFixture.reviewRoot, output: root,
      projection: invalidProjection, store })
    rmSync(path.join(store.revisionDirectory(invalid.revision.id), 'sealed-publication/canonical/source-asset.bin'))
    const rejected = await service.promote(invalid.manifest.paperId,
      { ...invalid.approval, intent: 'ship' }, 'synthetic-ship')
    assert.equal(rejected.status, 'failed')
    assert.equal(rejected.failure.failureCode, 'IMPORT_REVIEW_SEALED_PUBLICATION_INVALID')
    assert.equal(createPromotionOperationStore({ dbPath: process.env.QUESTION_BANK_IMPORT_OPS_DB })
      .get(rejected.operationId).state, 'rejected')
    assert.equal(existsSync(path.join(process.env.QUESTION_BANK_PAPER_ASSET_ROOT, invalid.manifest.paperId)), false)
    const bank = new DatabaseSync(process.env.QUESTION_BANK_DB, { readOnly: true })
    assert.equal(bank.prepare('SELECT count(*) n FROM sources').get().n, 0)
    bank.close()
    assert.equal(invalidations, 0)
    console.log('PASS corrupt committed seal returns a durable rejection with its diagnostic and no publication')
  }
  {
    const reviewDb = new DatabaseSync(process.env.QUESTION_BANK_IMPORT_OPS_DB)
    reviewDb.prepare('DELETE FROM review_compatibility WHERE revision_id IN (?, ?, ?)')
      .run(reviewed.revision.id, second.revision.id, third.revision.id)
    reviewDb.close()
    assert.equal(store.compatibilityForRevision(third.revision.id).pending, true)
    const approval = store.approveRevision(third.manifest.paperId, third.revision.id,
      { bundleDigest: third.revision.bundleDigest }, 'synthetic-owner')
    assert.equal(approval.revisionId, third.revision.id)
    assert.equal(store.compatibilityForRevision(third.revision.id).pending, true)
    console.log('PASS pending compatibility allows exact-revision approval without computing a target result')
    assert.deepEqual(store.agentPaperStatus(third.manifest.paperId).approval, approval)
    const pendingRequest = { requestId: `publication-request-${randomUUID()}`,
      revisionId: third.revision.id, secretHash: sha256('pending-capability'), ttlSeconds: 3600 }
    store.registerPublicationRequest(third.manifest.paperId, pendingRequest, 'synthetic-agent')
    assert.equal(store.registerPublicationRequest(third.manifest.paperId, pendingRequest, 'synthetic-agent').state, 'pending')
    assert.equal(store.grantPublicationRequest(pendingRequest.requestId, 'synthetic-owner').state, 'granted')
    assert.equal(store.compatibilityForRevision(third.revision.id).pending, true)
    console.log('PASS pending preserves exact Agent approval and permits exact delegation registration/replay/grant')
    const missingDb = new DatabaseSync(process.env.QUESTION_BANK_IMPORT_OPS_DB)
    missingDb.prepare('DELETE FROM review_subject WHERE revision_id=?').run(third.revision.id)
    missingDb.close()
    await assert.rejects(service.promote(third.manifest.paperId,
      { ...approval, intent: 'ship' }, 'synthetic-ship'), error => {
      assert.equal(error.compatibility.result, 'unknown')
      assert.equal(error.compatibility.reasonCode, 'MISSING_BASELINE')
      assert.equal(error.retryable, true)
      assert.equal(error.status, 503)
      return true
    })
    assert.equal(store.latestPromotion(third.manifest.paperId), null)
    console.log('PASS unknown rejects publication with an explicit retryable result')
    const changedFile = path.join(store.revisionDirectory(second.revision.id), 'config.json')
    const originalFile = readFileSync(changedFile)
    writeFileSync(changedFile, `${originalFile.toString('utf8')}\n`)
    await assert.rejects(service.promote(second.manifest.paperId,
      { ...second.approval, intent: 'ship' }, 'synthetic-ship'), error => {
      assert.equal(error.code, 'IMPORT_REVIEW_PUBLICATION_COMPATIBILITY_REJECTED')
      assert.equal(error.compatibility.result, 'different')
      assert.ok(error.compatibility.differences.some(pointer => pointer.includes('config.json')),
        JSON.stringify(error.compatibility))
      assert.equal(error.retryable, false)
      return true
    })
    assert.equal(store.latestPromotion(second.manifest.paperId), null)
    const bank = new DatabaseSync(process.env.QUESTION_BANK_DB, { readOnly: true })
    try {
      const table = bank.prepare("SELECT 1 FROM sqlite_master WHERE name='paper_asset_versions'").get()
      assert.equal(table ? bank.prepare('SELECT count(*) n FROM paper_asset_versions WHERE paper_id=?')
        .get(second.manifest.paperId).n : 0, 0)
    } finally { bank.close() }
    writeFileSync(changedFile, originalFile)
    console.log('PASS on-demand different returns structured locations without a promotion or published version')
  }
  const result = await service.promote(reviewed.manifest.paperId, { ...reviewed.approval, intent: 'ship' }, 'synthetic-ship')
  assert.equal(result.status, 'published')
  assert.equal(invalidations, 1)
  assert.equal(store.compatibilityForRevision(reviewed.revision.id).result, 'equal')
  assert.equal(store.compatibilityForRevision(reviewed.revision.id).reasonCode, 'SEALED_PUBLICATION')
  console.log('PASS sealed commitment bypasses missing compatibility and continues through the atomic publisher')
  const operations = createPromotionOperationStore({ dbPath: process.env.QUESTION_BANK_IMPORT_OPS_DB })
  const operation = operations.get(result.operationId)
  assert.equal(operation.state, 'completed')
  assert.equal(operation.promotion_id, result.promotion.promotionId)
  assert.notEqual(operation.worker_pid, process.pid)
  assert.notEqual(operation.supervisor_pid, process.pid)
  assert.equal(await matchingReviewProcess({ bootId: operation.owner_boot_id,
    pid: operation.worker_pid, startId: operation.worker_start_id }), 'dead')
  assert.deepEqual(await reviewProcessGroupMembers(operation.process_group_id), [])
  const replay = await service.promote(reviewed.manifest.paperId, { ...reviewed.approval, intent: 'ship' }, 'synthetic-ship')
  assert.equal(replay.operationId, result.operationId)
  assert.equal(invalidations, 1)
  console.log('PASS promotion executes through independent supervisor/executor, durable receipt, cache invalidation and exact replay')
  {
    const bank = new DatabaseSync(process.env.QUESTION_BANK_DB)
    const paperId = reviewed.manifest.paperId
    // Model a rollback selecting a different immutable publication while Review retains the successful receipt.
    bank.prepare('UPDATE canonical_paper_publications SET is_current=0 WHERE paper_id=?').run(paperId)
    bank.prepare(`INSERT INTO canonical_paper_publications
      (paper_id, version_name, source_asset_version, publication_digest, is_current) VALUES (?, 'v2', 2, ?, 1)`)
      .run(paperId, sha256('other reviewed version'))
    try {
      await assert.rejects(service.promote(paperId, { ...reviewed.approval, intent: 'ship' }, 'synthetic-ship'), /当前生效版本为 v2/)
      await assert.rejects(service.promoteOwner(paperId, reviewed.revision.id,
        { ...reviewed.approval, intent: 'publish' }, 'synthetic-owner'), /当前生效版本为 v2/)
    } finally {
      bank.prepare("DELETE FROM canonical_paper_publications WHERE paper_id=? AND version_name='v2'").run(paperId)
      bank.prepare("UPDATE canonical_paper_publications SET is_current=1 WHERE paper_id=? AND version_name='v1'").run(paperId)
      rebuildGroupOwnershipFixture(bank, paperAssetsDir)
      bank.close()
    }
  }
  {
    // Recreate the durable state of a legacy writer lost after bank commit but
    // before marking Review published, with no operation association.
    const reviewDb = new DatabaseSync(process.env.QUESTION_BANK_IMPORT_OPS_DB)
    try {
      reviewDb.prepare('DELETE FROM import_review_promotion_operations WHERE promotion_id=?').run(result.promotion.promotionId)
      reviewDb.prepare("UPDATE import_review_promotions SET state='publishing', published_at=NULL WHERE id=?")
        .run(result.promotion.promotionId)
      reviewDb.prepare(`INSERT INTO import_review_shipping_guards
        (id,paper_id,revision_id,approval_id,acquired_by,acquired_at) VALUES (?,?,?,?,?,?)`)
        .run(result.promotion.guardId, reviewed.manifest.paperId, reviewed.revision.id,
          reviewed.approval.approvalId, 'legacy-ship', new Date().toISOString())
      reviewDb.prepare('DELETE FROM review_compatibility WHERE revision_id=?').run(reviewed.revision.id)
    } finally { reviewDb.close() }
    const recovered = await service.promote(reviewed.manifest.paperId,
      { ...store.agentPaperStatus(reviewed.manifest.paperId).approval, intent: 'retry_ship' }, 'synthetic-ship')
    assert.equal(recovered.status, 'idempotent')
    assert.equal(recovered.promotion.promotionId, result.promotion.promotionId)
    assert.equal(recovered.promotion.assetVersion, result.promotion.assetVersion)
    assert.equal(operations.get(recovered.operationId).state, 'completed')
    assert.equal(store.compatibilityForRevision(reviewed.revision.id).reasonCode, 'SEALED_PUBLICATION')
    const bank = new DatabaseSync(process.env.QUESTION_BANK_DB, { readOnly: true })
    try { assert.equal(bank.prepare('SELECT count(*) n FROM paper_asset_versions').get().n, 1) }
    finally { bank.close() }
    console.log('PASS legacy unlinked publishing reconciles exact committed target before pending compatibility without a new version')
  }
  {
    // Keep the original frozen baseline and simulate a deployed target whose
    // compatibility has not been checked, with an interrupted pre-write legacy attempt.
    const seed = new DatabaseSync(seedDb, { readOnly: true })
    const subject = seed.prepare('SELECT * FROM review_subject WHERE revision_id=?').get(third.revision.id)
    seed.close()
    assert.ok(subject, 'the legacy retry fixture must retain its original frozen baseline')
    const reviewDb = new DatabaseSync(process.env.QUESTION_BANK_IMPORT_OPS_DB)
    try {
      reviewDb.prepare(`INSERT INTO review_subject (${Object.keys(subject).join(',')})
        VALUES (${Object.keys(subject).map(() => '?').join(',')})`).run(...Object.values(subject))
      reviewDb.prepare('DELETE FROM review_compatibility WHERE revision_id=?').run(third.revision.id)
      assert.deepEqual(reviewDb.prepare('SELECT * FROM review_subject WHERE revision_id=?').get(third.revision.id), subject)
    } finally { reviewDb.close() }
    assert.equal(store.compatibilityForRevision(third.revision.id).pending, true)
    const approval = store.agentPaperStatus(third.manifest.paperId).approval
    const legacy = store.beginPromotion(third.manifest.paperId, { ...approval, intent: 'ship' }, 'legacy-ship')
    const journal = path.join(process.env.QUESTION_BANK_PAPER_ASSET_ROOT, third.manifest.paperId, '.latest-swap.json')
    mkdirSync(path.dirname(journal), { recursive: true })
    writeFileSync(journal, '{}')
    // UNKNOWN may reach the API before its supervisor disconnects. Force that
    // legitimate interval instead of depending on the host's exit timing.
    const faultEnv = {
      NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --import=${new URL('../test-fixtures/promotion-worker/hook.mjs', import.meta.url).pathname}`,
      EQB_PROMOTION_FAULT_STAGE: 'supervisor-unknown-before-disconnect',
      EQB_PROMOTION_FAULT_ACTION: 'pause',
      EQB_PROMOTION_FAULT_MARKER: path.join(root, 'legacy-unknown-exit.json'),
    }
    const savedEnv = Object.fromEntries(Object.keys(faultEnv).map(key => [key, process.env[key]]))
    Object.assign(process.env, faultEnv)
    try {
      await assert.rejects(service.promote(third.manifest.paperId, { ...approval, intent: 'retry_ship' }, 'synthetic-ship'),
        { code: 'IMPORT_REVIEW_PROMOTION_UNKNOWN' })
    } finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
    assert.equal(readFileSync(journal, 'utf8'), '{}')
    assert.equal(store.latestPromotion(third.manifest.paperId).state, 'publishing')
    assert.equal(operations.unresolved().length, 1)
    assert.equal(operations.unresolved()[0].state, 'unknown')
    console.log('PASS ambiguous legacy journal retains publishing, evidence and the unresolved operation')
    const interrupted = operations.unresolved()[0]
    // UNKNOWN intentionally retains the reservation. Reconcile must prove the
    // exact old process trees are dead before this fixture attempts a handoff.
    await until(async () => (await service.reconcile()).recoverable === interrupted.id,
      'ambiguous legacy supervisor exit and explicit recovery readiness')
    assert.equal(inspectPromotionReservation().state, 'reserved')
    assert.equal(inspectPromotionReservation().operationId, interrupted.id)
    assert.equal(readFileSync(journal, 'utf8'), '{}')
    {
      // Health check D6: with a persistent state root the slot survives the reboot,
      // keeping previous-boot process evidence and no restoration record. A crash
      // after the supervisor record and before the executor record must still be
      // recoverable after the reboot, not fenced as a live executor start window.
      const slotDir = path.join(process.env.EQB_REVIEW_COMPATIBILITY_TEST_LOCK_ROOT, 'promotion')
      const saved = path.join(root, 'persisted-slot-evidence')
      cpSync(slotDir, saved, { recursive: true })
      const reviewDb = new DatabaseSync(process.env.QUESTION_BANK_IMPORT_OPS_DB)
      const originalBoot = operations.get(interrupted.id).owner_boot_id
      try {
        for (const name of readdirSync(slotDir).filter(entry => entry.startsWith(`${interrupted.id}-`))) {
          const file = path.join(slotDir, name)
          if (name.endsWith('-executor.json')) { rmSync(file); continue }
          const record = JSON.parse(readFileSync(file, 'utf8'))
          rmSync(file)
          writeFileSync(file, JSON.stringify({ ...record, bootId: 'previous-boot' }), { mode: 0o600 })
        }
        reviewDb.prepare('UPDATE import_review_promotion_operations SET owner_boot_id=? WHERE id=?').run('previous-boot', interrupted.id)
        assert.ok(readdirSync(slotDir).some(entry => entry.endsWith('-supervisor.json')), 'fixture keeps a supervisor record')
        assert.equal((await service.reconcile()).recoverable, interrupted.id)
        // Recovery may leave this boot's inspection records; a second pass (the
        // explicit retry reconciles again) must still see the previous-boot slot.
        writeFileSync(path.join(slotDir, `${interrupted.id}-supervisor-inspect-${randomUUID()}.json`),
          JSON.stringify({ ...(await reviewProcessIdentity()), pid: 2 ** 31 - 2 }), { mode: 0o600 })
        assert.equal((await service.reconcile()).recoverable, interrupted.id)
        console.log('PASS a persisted previous-boot slot with a supervisor and no executor record is recoverable after reboot')
      } finally {
        reviewDb.prepare('UPDATE import_review_promotion_operations SET owner_boot_id=? WHERE id=?').run(originalBoot, interrupted.id)
        reviewDb.close()
        rmSync(slotDir, { recursive: true, force: true })
        cpSync(saved, slotDir, { recursive: true })
      }
    }
    {
      // 2026-12-08 incident: a host reboot cleared /tmp, so the UNKNOWN operation
      // lost its slot and process evidence and fenced every publication as BUSY.
      // Model it: the operation's processes belonged to a previous boot, and the
      // slot directory is gone. Same-boot loss must stay fenced.
      const slotDir = path.join(process.env.EQB_REVIEW_COMPATIBILITY_TEST_LOCK_ROOT, 'promotion')
      const token = inspectPromotionReservation().token
      const evidence = path.join(root, 'cleared-slot-evidence')
      cpSync(slotDir, evidence, { recursive: true })
      rmSync(slotDir, { recursive: true })
      assert.equal(inspectPromotionReservation().state, 'missing')
      assert.equal((await service.reconcile()).recoverable, undefined, 'a same-boot slot loss is not a reboot')
      assert.equal(inspectPromotionReservation().state, 'missing')
      const reviewDb = new DatabaseSync(process.env.QUESTION_BANK_IMPORT_OPS_DB)
      try { reviewDb.prepare('UPDATE import_review_promotion_operations SET owner_boot_id=? WHERE id=?').run('previous-boot', interrupted.id) }
      finally { reviewDb.close() }
      assert.equal((await service.reconcile()).recoverable, interrupted.id)
      const restored = inspectPromotionReservation()
      assert.equal(restored.state, 'reserved')
      assert.equal(restored.token, token)
      assert.equal(restored.operationId, interrupted.id)
      const restoration = JSON.parse(readFileSync(path.join(slotDir, 'reboot-restoration.json'), 'utf8'))
      assert.equal(restoration.ownerBootId, 'previous-boot')
      assert.equal(restoration.currentBootId, (await reviewProcessIdentity()).bootId)
      assert.equal(operations.get(interrupted.id).state, 'unknown')
      assert.equal(readFileSync(journal, 'utf8'), '{}')
      console.log('PASS host reboot that cleared the slot restores the exact UNKNOWN slot for explicit retry only after the boot changed')
    }
    // Remove only the synthetic ambiguous evidence to exercise proven no-write recovery.
    rmSync(journal)
    const stopped = await service.promote(third.manifest.paperId, { ...approval, intent: 'retry_ship' }, 'synthetic-ship')
    assert.equal(stopped.status, 'failed')
    assert.equal(operations.get(stopped.operationId).state, 'rejected')
    assert.deepEqual(operations.unresolved(), [])
    assert.equal(store.latestPromotion(third.manifest.paperId).promotionId, legacy.promotion.promotionId)
    assert.equal(store.latestPromotion(third.manifest.paperId).state, 'failed')
    const bank = new DatabaseSync(process.env.QUESTION_BANK_DB, { readOnly: true })
    try { assert.equal(bank.prepare('SELECT count(*) n FROM paper_asset_versions').get().n, 1) }
    finally { bank.close() }
    console.log('PASS proven uncommitted legacy recovery terminates without a write and releases its guard and operation slot')
    const retried = await service.promote(third.manifest.paperId, { ...approval, intent: 'retry_ship' }, 'synthetic-ship')
    assert.equal(retried.status, 'published')
    assert.equal(retried.promotion.promotionId, legacy.promotion.promotionId)
    assert.equal(retried.promotion.assetVersion, 1)
    assert.equal(store.compatibilityForRevision(third.revision.id).result, 'equal')
    assert.equal(operations.get(retried.operationId).state, 'completed')
    assert.deepEqual(operations.unresolved(), [])
    console.log('PASS subsequent explicit retry compares equal and publishes the same promotion as v1')
  }
  {
    // The Owner operation has a different request identity from CLI ship.
    const paperId = reviewed.manifest.paperId
    const fixture = makeReviewRoot(path.join(root, 'owner-then-cli'), paperId, 'revised question source for Owner v2')
    const owner = finalizeReviewFixture({ directory: fixture.reviewRoot, output: root, projection: freezeReviewFixture(fixture.reviewRoot), store })
    const latest = path.join(process.env.QUESTION_BANK_PAPER_ASSET_ROOT, paperId, 'latest/canonical-paper-publication-ref-v1.json')
    const oldRef = readFileSync(latest)
    await assert.rejects(service.promoteOwner(paperId, owner.revision.id,
      { ...owner.approval, intent: 'publish', targetVisibility: 'staff' }, 'synthetic-owner'), { status: 409 })
    assert.deepEqual(readFileSync(latest), oldRef)
    assert.equal(store.promotionForApproval(paperId, owner.approval.approvalId), null)
    const ownerResult = await service.promoteOwner(paperId, owner.revision.id,
      { ...owner.approval, intent: 'publish' }, 'synthetic-owner')
    assert.equal(ownerResult.status, 'published')
    assert.equal(ownerResult.promotion.versionName, 'v2')
    assert.equal(service.rollback(paperId, randomUUID(), { expectedVersion: 'v2', targetVersion: 'v1', confirm: true }).status, 'committed')
    const ship = { ...owner.approval, intent: 'ship' }
    await assert.rejects(service.promote(paperId, ship, 'cli-after-owner'), { status: 409, code: 'IMPORT_REVIEW_PROMOTION_STALE' })
    assert.equal(operations.find('ship', 'cli-after-owner', store.preparePromotionOperation(paperId, 'ship', ship, 'cli-after-owner')), null)
    assert.deepEqual(operations.unresolved(), [])
    assert.equal(inspectPromotionReservation().state, 'missing')
  }
  {
    const paperId = 'paper-promotion-worker-staff'
    const paperRoot = path.join(process.env.QUESTION_BANK_PAPER_ASSET_ROOT, paperId)
    const latest = path.join(paperRoot, 'latest')
    const journal = path.join(paperRoot, '.latest-swap.json')
    const start = await startPromotionServer({ reviewStore: store }, service)
    const bank = new DatabaseSync(process.env.QUESTION_BANK_DB, { readOnly: true })
    try {
      async function request(revision, input) {
        const route = `/api/import-reviews/papers/${paperId}/revisions/${revision.id}/publish`
        const response = await fetch(start.origin + route, { method: 'POST', headers: {
          'content-type': 'application/json', connection: 'close', origin: start.origin,
          'x-synthetic-owner': 'yes', 'x-eqb-csrf': 'owner-review',
        }, body: JSON.stringify({ bundleDigest: revision.bundleDigest, rendererBuildId: revision.rendererBuildId,
          intent: 'publish', targetVisibility: 'staff', ...input }) })
        return { httpStatus: response.status, ...await response.json() }
      }
      for (const [version, fault] of [[1, 'after-version-rename'], [2, 'after-bank-commit-before-reload']]) {
        const fixture = makeReviewRoot(path.join(root, `staff-${version}`), paperId, `staff source revision ${version}`)
        usePublicPaperFixtureProfile(fixture)
        const { revision, approval } = finalizeReviewFixture({ directory: fixture.reviewRoot, output: root,
          projection: freezeReviewFixture(fixture.reviewRoot), store })
        assert.equal(approval.approvalScope, 'layout_only')
        assert.equal(approval.analysisDigest, undefined)
        await assert.rejects(service.promote(paperId, { ...approval, intent: 'ship', targetVisibility: 'staff' },
          'synthetic-ship'), { status: 403 })
        const env = { NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --import=${new URL('../test-fixtures/promotion-worker/hook.mjs', import.meta.url).pathname}`,
          EQB_PROMOTION_FAULT_STAGE: fault, EQB_PROMOTION_FAULT_ACTION: 'exit',
          EQB_PROMOTION_FAULT_MARKER: path.join(root, `staff-fault-${version}.json`) }
        const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
        let interrupted
        try {
          Object.assign(process.env, env)
          interrupted = await request(revision)
        } finally {
          for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
          }
        }
        assert.equal(interrupted.code, 'IMPORT_REVIEW_PROMOTION_UNKNOWN', JSON.stringify(interrupted))
        await until(async () => (await service.reconcile()).recoverable === interrupted.operationId, fault)
        const bound = store.latestPromotion(paperId)
        assert.equal(bound.targetVisibility, 'staff')
        assert.equal(bound.versionName, `v${version}`)
        assert.equal(operations.get(interrupted.operationId).expected.targetVisibility, 'staff')
        const evidence = JSON.parse(readFileSync(journal))
        assert.equal(evidence.operation, 'version_only')
        assert.equal(evidence.publicationDigest, bound.canonicalPublicationDigest)
        assert.equal((await request(revision)).operationId, interrupted.operationId)
        assert.equal((await request(revision, { intent: 'retry_ship', targetVisibility: 'public' })).httpStatus, 409)
        const retry = await request(revision, { intent: 'retry_ship' })
        assert.equal(retry.httpStatus, 200, JSON.stringify(retry))
        assert.equal(retry.status, version === 1 ? 'published' : 'idempotent')
        assert.equal(retry.promotion.promotionId, bound.promotionId)
        assert.equal(retry.promotion.canonicalPublicationDigest, bound.canonicalPublicationDigest)
        const duplicate = await request(revision)
        assert.equal(duplicate.httpStatus, 200)
        assert.equal(duplicate.promotion.promotionId, bound.promotionId)
        assert.equal(duplicate.promotion.attemptCount, retry.promotion.attemptCount)
        assert.equal(existsSync(journal), false)
        const ref = bank.prepare('SELECT * FROM canonical_paper_publications WHERE paper_id=? AND is_current=1').get(paperId)
        assert.equal(ref.visibility, 'staff')
        assert.equal(ownershipReady(ownershipState(bank)), true)
        assert.equal(bank.prepare('SELECT count(*) AS n FROM paper_group_ownership_coverage WHERE paper_id = ?').get(paperId).n, version * 2)
        assert.equal(ref.version_name, `v${version}`)
        assert.equal(bank.prepare('SELECT count(*) n FROM paper_asset_versions WHERE paper_id=?').get(paperId).n, version)
        const sources = bank.prepare('SELECT DISTINCT file_ref FROM sources WHERE file_ref LIKE ?').all(`paper-assets/${paperId}/%`)
        assert.deepEqual(sources.map(row => row.file_ref), [`paper-assets/${paperId}/versions/v${version}/paper-asset.json`])
        if (version === 1) {
          assert.equal(existsSync(latest), false)
          mkdirSync(latest)
          writeFileSync(path.join(latest, 'sentinel'), 'untouched')
        } else {
          assert.equal(readFileSync(path.join(latest, 'sentinel'), 'utf8'), 'untouched')
          assert.equal(existsSync(path.join(latest, 'paper-asset.json')), false)
          assert.throws(() => service.rollback(paperId, randomUUID(),
            { expectedVersion: 'v2', targetVersion: 'v1', confirm: true }), { status: 409 })
          assert.equal(readFileSync(path.join(latest, 'sentinel'), 'utf8'), 'untouched')
        }
      }
      console.log('PASS Owner staff publication and retry after rename and commit preserve the exact target and latest')
    } finally { bank.close(); start.server.close() }
  }
  {
    // Spec docs/cuts/agent-soft-publish S1: the worker runs an import account's soft
    // publication as a durable staff operation; the Owner then promotes it in place.
    const paperId = 'paper-promotion-worker-agent-soft'
    const openDatabase = options => new DatabaseSync(process.env.QUESTION_BANK_DB, options)
    const start = await startPromotionServer({ reviewStore: store, openDatabase }, service)
    const bank = openDatabase({ readOnly: true })
    try {
      const fixture = makeReviewRoot(path.join(root, 'agent-soft'), paperId)
      usePublicPaperFixtureProfile(fixture)
      const { revision } = finalizeReviewFixture({ directory: fixture.reviewRoot, output: root,
        projection: freezeReviewFixture(fixture.reviewRoot), store, approve: false })
      const binding = { bundleDigest: revision.bundleDigest, rendererBuildId: revision.rendererBuildId }
      const agent = { connection: 'close', 'content-type': 'application/json', 'x-synthetic-owner': 'yes',
        'x-synthetic-role': 'member', 'x-synthetic-kind': 'import_agent', 'x-synthetic-user': 'agent-cloud-import' }
      const soft = (rev = revision) => fetch(`${start.origin}/api/import-agent-reviews/papers/${paperId}/revisions/${rev.id}/soft-publish`, {
        method: 'POST', headers: agent, body: JSON.stringify({ intent: 'publish', ...binding }) })
        .then(async response => ({ httpStatus: response.status, ...await response.json() }))
      const softened = await soft()
      assert.equal(softened.httpStatus, 200, JSON.stringify(softened))
      assert.equal(softened.promotion.targetVisibility, 'staff')
      assert.equal(softened.promotion.requestedBy, 'agent-cloud-import')
      assert.equal(operations.get(softened.operationId).mode, 'owner_publish')
      assert.equal(operations.get(softened.operationId).actor, 'agent-cloud-import')
      assert.equal(bank.prepare('SELECT visibility FROM canonical_paper_publications WHERE paper_id=? AND is_current=1').get(paperId).visibility, 'staff')
      assert.equal(existsSync(path.join(paperAssetsDir, paperId, 'latest')), false)
      assert.equal((await soft()).promotion.promotionId, softened.promotion.promotionId)
      const { promotionId, versionName, canonicalPublicationDigest } = softened.promotion
      const promoted = await fetch(`${start.origin}/api/import-reviews/papers/${paperId}/revisions/${revision.id}/publish`, {
        method: 'POST', headers: { connection: 'close', 'content-type': 'application/json', 'x-synthetic-owner': 'yes',
          origin: start.origin, 'x-eqb-csrf': 'owner-review' },
        body: JSON.stringify({ ...binding, intent: 'promote_public', sourcePromotionId: promotionId, versionName, canonicalPublicationDigest }),
      }).then(async response => ({ httpStatus: response.status, ...await response.json() }))
      assert.equal(promoted.httpStatus, 200, JSON.stringify(promoted))
      assert.equal(bank.prepare('SELECT visibility FROM canonical_paper_publications WHERE paper_id=? AND is_current=1').get(paperId).visibility, 'public')
      assert.equal(existsSync(path.join(paperAssetsDir, paperId, 'latest')), true)
      // Until spec S2 lands, a public paper keeps rejecting a staff revision.
      const next = makeReviewRoot(path.join(root, 'agent-soft-v2'), paperId, 'agent soft revision 2')
      usePublicPaperFixtureProfile(next)
      const second = finalizeReviewFixture({ directory: next.reviewRoot, output: root,
        projection: freezeReviewFixture(next.reviewRoot), store, approve: false }).revision
      const blocked = await fetch(`${start.origin}/api/import-agent-reviews/papers/${paperId}/revisions/${second.id}/soft-publish`, {
        method: 'POST', headers: agent, body: JSON.stringify({ intent: 'publish',
          bundleDigest: second.bundleDigest, rendererBuildId: second.rendererBuildId }) })
      assert.equal(blocked.status, 409)
      assert.equal(bank.prepare('SELECT version_name FROM canonical_paper_publications WHERE paper_id=? AND is_current=1').get(paperId).version_name, versionName)
      assert.deepEqual(operations.unresolved(), [])
      console.log('PASS import account soft publication runs as a durable staff operation and the Owner promotes it in place')

      // Spec S7 (Owner 2026-12-10): the Owner withdraws this first public version to staff-only.
      const owner = { connection: 'close', 'content-type': 'application/json', 'x-synthetic-owner': 'yes',
        origin: start.origin, 'x-eqb-csrf': 'owner-review' }
      const current = () => ({ ...bank.prepare(`SELECT version_name AS versionName, visibility
        FROM canonical_paper_publications WHERE paper_id=? AND is_current=1`).get(paperId) })
      const invalidationsBefore = invalidations
      const withdraw = body => fetch(`${start.origin}/api/import-reviews/papers/${paperId}/withdraw`, {
        method: 'POST', headers: owner, body: JSON.stringify(body) })
        .then(async response => ({ httpStatus: response.status, ...await response.json() }))
      const withdrawn = await withdraw({ expectedVersion: versionName, confirm: true })
      assert.equal(withdrawn.httpStatus, 200, JSON.stringify(withdrawn))
      assert.equal(withdrawn.status, 'withdrawn')
      assert.deepEqual(current(), { versionName, visibility: 'staff' })
      assert.ok(invalidations > invalidationsBefore, 'reader caches are invalidated')
      assert.deepEqual(operations.unresolved(), [], 'a withdrawal never leaves an operation behind')
      assert.equal(inspectPromotionReservation().state, 'missing', 'and never holds the slot')
      // A crash between the bank COMMIT and the audit row: the unchanged retry writes it.
      const auditDb = new DatabaseSync(process.env.QUESTION_BANK_IMPORT_OPS_DB)
      try { auditDb.prepare('DELETE FROM import_review_paper_withdrawals WHERE paper_id=?').run(paperId) } finally { auditDb.close() }
      assert.equal((await withdraw({ expectedVersion: versionName, confirm: true })).status, 'unchanged')
      assert.ok(store.paperWithdrawal(paperId, versionName, canonicalPublicationDigest), 'the retry restores the audit row')
      // Re-promoting the withdrawn version itself must not report success while it stays staff.
      const again = await fetch(`${start.origin}/api/import-reviews/papers/${paperId}/revisions/${revision.id}/publish`, {
        method: 'POST', headers: owner,
        body: JSON.stringify({ ...binding, intent: 'promote_public', sourcePromotionId: promotionId, versionName, canonicalPublicationDigest }),
      }).then(async response => ({ httpStatus: response.status, ...await response.json() }))
      assert.equal(again.httpStatus, 409, JSON.stringify(again))
      assert.equal(again.code, 'IMPORT_REVIEW_PROMOTION_WITHDRAWN')
      assert.deepEqual(current(), { versionName, visibility: 'staff' })
      assert.deepEqual(operations.unresolved(), [])
      // The repair is soft-published and promoted as usual, over the stale latest.
      const repaired = await fetch(`${start.origin}/api/import-agent-reviews/papers/${paperId}/revisions/${second.id}/soft-publish`, {
        method: 'POST', headers: agent, body: JSON.stringify({ intent: 'publish',
          bundleDigest: second.bundleDigest, rendererBuildId: second.rendererBuildId }) })
        .then(async response => ({ httpStatus: response.status, ...await response.json() }))
      assert.equal(repaired.httpStatus, 200, JSON.stringify(repaired))
      assert.equal(current().visibility, 'staff')
      const repairedPublic = await fetch(`${start.origin}/api/import-reviews/papers/${paperId}/revisions/${second.id}/publish`, {
        method: 'POST', headers: owner, body: JSON.stringify({ bundleDigest: second.bundleDigest, rendererBuildId: second.rendererBuildId,
          intent: 'promote_public', sourcePromotionId: repaired.promotion.promotionId,
          versionName: repaired.promotion.versionName, canonicalPublicationDigest: repaired.promotion.canonicalPublicationDigest }),
      }).then(async response => ({ httpStatus: response.status, ...await response.json() }))
      assert.equal(repairedPublic.httpStatus, 200, JSON.stringify(repairedPublic))
      assert.deepEqual(current(), { versionName: repaired.promotion.versionName, visibility: 'public' })
      const latestRef = JSON.parse(readFileSync(path.join(paperAssetsDir, paperId, 'latest', 'canonical-paper-publication-ref-v1.json'), 'utf8'))
      assert.equal(latestRef.versionName, repaired.promotion.versionName)
      assert.equal(bank.prepare('SELECT visibility FROM canonical_paper_publications WHERE paper_id=? AND version_name=?')
        .get(paperId, versionName).visibility, 'staff', 'the withdrawn version stays staff-only')
      assert.deepEqual(operations.unresolved(), [])
      console.log('PASS Owner withdraws a first public version to staff-only without a slot; the repair is promoted over the stale latest')
    } finally { bank.close(); start.server.close() }
  }
  {
    const openDatabase = options => new DatabaseSync(process.env.QUESTION_BANK_DB, options)
    const start = await startPromotionServer({ reviewStore: store, openDatabase }, service)
    const bank = openDatabase({ readOnly: true })
    const review = new DatabaseSync(process.env.QUESTION_BANK_IMPORT_OPS_DB, { readOnly: true })
    const receiptRow = review.prepare('SELECT * FROM import_review_promotions WHERE id=?')
    const guardRow = review.prepare('SELECT * FROM import_review_shipping_guards WHERE paper_id=?')
    const current = bank.prepare('SELECT * FROM canonical_paper_publications WHERE paper_id=? AND is_current=1')
    const headers = { connection: 'close', 'x-synthetic-owner': 'yes' }
    const reviewDbIdentity = realpathSync(process.env.QUESTION_BANK_IMPORT_OPS_DB)
    async function waitForSupervisorExit(operationId) {
      const row = operations.get(operationId)
      const identity = { bootId: row.owner_boot_id, pid: row.supervisor_pid, startId: row.supervisor_start_id }
      // UNKNOWN can reach HTTP before the original supervisor exits.
      await until(async () => await matchingReviewProcess(identity) === 'dead',
        `supervisor exit for public promotion ${operationId}`)
    }
    try {
      for (const [label, stage] of [
        ['normal', null], ['linked', 'public-after-link'], ['swap', 'public-after-latest-swap'],
        ['committed', 'public-before-outcome'], ['outcome', 'public-after-outcome'],
        ['ack', 'supervisor-ack-before-recheck'], ['closed', 'after-slot-release'],
        ['conflict', 'public-after-latest-swap'],
      ]) {
        const paperId = `paper-promotion-public-${label}`
        const fixture = makeReviewRoot(path.join(root, `public-${label}`), paperId)
        usePublicPaperFixtureProfile(fixture)
        const { revision, approval } = finalizeReviewFixture({ directory: fixture.reviewRoot, output: root,
          projection: freezeReviewFixture(fixture.reviewRoot), store })
        const binding = { bundleDigest: revision.bundleDigest, rendererBuildId: revision.rendererBuildId }
        const detailPath = `/api/import-reviews/papers/${paperId}`
        async function request(input, fault) {
          const env = fault ? {
            NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --import=${new URL('../test-fixtures/promotion-worker/hook.mjs', import.meta.url).pathname}`,
            EQB_PROMOTION_FAULT_STAGE: fault, EQB_PROMOTION_FAULT_ACTION: 'exit',
            EQB_PROMOTION_FAULT_MARKER: path.join(root, `public-${label}-${fault}.json`),
          } : {}
          const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
          try {
            Object.assign(process.env, env)
            const response = await fetch(`${start.origin}${detailPath}/revisions/${revision.id}/publish`, {
              method: 'POST', headers: { ...headers, origin: start.origin, 'content-type': 'application/json',
                'x-eqb-csrf': 'owner-review' }, body: JSON.stringify({ ...binding, ...input }),
            })
            if (fault) assert.ok(existsSync(env.EQB_PROMOTION_FAULT_MARKER), `${fault} was not reached`)
            return { httpStatus: response.status, ...await response.json() }
          } finally {
            for (const [key, value] of Object.entries(previous)) {
              if (value === undefined) delete process.env[key]
              else process.env[key] = value
            }
          }
        }
        const staff = await request({ intent: 'publish', targetVisibility: 'staff' })
        assert.equal(staff.httpStatus, 200, JSON.stringify(staff))
        const { promotionId, versionName, assetVersion, canonicalPublicationDigest } = staff.promotion
        const originalReceipt = receiptRow.get(promotionId)
        const paperDir = path.join(paperAssetsDir, paperId)
        const latest = path.join(paperDir, 'latest')
        const version = path.join(paperDir, 'versions', versionName)
        const journal = path.join(paperDir, '.latest-swap.json')
        const asset = readFileSync(path.join(version, 'paper-asset.json'))
        const input = { intent: 'promote_public', sourcePromotionId: promotionId, versionName, canonicalPublicationDigest }
        const publication = visibility => ({ visibility, versionName, assetVersion, canonicalPublicationDigest,
          revisionId: revision.id, promotionId })
        async function assertOwnerReads(visibility) {
          const [detail, list] = await Promise.all([detailPath, '/api/import-reviews']
            .map(route => fetch(start.origin + route, { headers }).then(response => response.json())))
          assert.deepEqual(detail.currentPublication, publication(visibility))
          assert.deepEqual(list.papers.find(paper => paper.paperId === paperId).currentPublication, publication(visibility))
        }
        assert.equal(existsSync(latest), false)
        if (label === 'normal') await assertOwnerReads('staff')
        const before = invalidations
        const primed = [availability.getByGroupId(), facets.getIndex(), similar.__promotionFixtureRawIndex()]
        const initial = await request(input, stage)
        let result = initial
        if (stage && label !== 'closed') {
          assert.equal(initial.code, 'IMPORT_REVIEW_PROMOTION_UNKNOWN', JSON.stringify(initial))
          await waitForSupervisorExit(initial.operationId)
          if (['linked', 'swap', 'conflict'].includes(label)) {
            assert.equal(current.get(paperId).visibility, 'staff')
            assert.equal((await request(input)).operationId, initial.operationId)
            const guard = guardRow.get(paperId)
            assert.equal(guard.id, `promote-guard-${initial.operationId}`)
            assert.throws(() => store.releaseShippingGuard(paperId, guard.id, guard.acquired_by), { status: 403 })
            await assert.rejects(service.promote(paperId, { ...approval, intent: 'retry_ship' }, 'synthetic-ship'), { status: 409 })
            assert.equal(existsSync(latest), label !== 'linked')
            if (label === 'conflict') {
              const badJournal = JSON.stringify({ ...JSON.parse(readFileSync(journal)), operationId: randomUUID() })
              writeFileSync(journal, badJournal)
              const recovery = await request({ ...input, operationId: initial.operationId })
              assert.equal(recovery.code, 'IMPORT_REVIEW_PROMOTION_UNKNOWN')
              assert.equal(operations.get(initial.operationId).state, 'unknown')
              assert.equal(inspectPromotionReservation().operationId, initial.operationId)
              assert.deepEqual(guardRow.get(paperId), guard)
              assert.equal(readFileSync(journal, 'utf8'), badJournal)
              assert.equal(existsSync(latest), true)
              assert.deepEqual(readFileSync(path.join(version, 'paper-asset.json')), asset)
              assert.deepEqual(receiptRow.get(promotionId), originalReceipt)
              console.log('PASS public promotion journal conflict retains UNKNOWN, guard, slot and latest evidence')
              continue
            }
            if (label === 'swap') {
              const restored = await request({ ...input, operationId: initial.operationId }, 'public-after-restore')
              assert.equal(restored.code, 'IMPORT_REVIEW_PROMOTION_UNKNOWN', JSON.stringify(restored))
              assert.notEqual(restored.operationId, initial.operationId)
              assert.equal(existsSync(latest), false)
              assert.deepEqual(readFileSync(path.join(version, 'paper-asset.json')), asset)
              assert.equal(current.get(paperId).visibility, 'staff')
              assert.equal((await request(input)).operationId, restored.operationId)
              await waitForSupervisorExit(restored.operationId)
            }
          } else {
            assert.equal(current.get(paperId).visibility, 'public')
            if (label === 'ack') assert.equal(invalidations, before + 1)
          }
          assert.equal(existsSync(journal), label !== 'linked')
          result = await request({ ...input, operationId: initial.operationId })
        }
        assert.equal(result.httpStatus, 200, JSON.stringify(result))
        assert.equal(result.status, 'published')
        assert.equal(result.promotion.sourcePromotionId, promotionId)
        assert.equal(result.promotion.promotionId, result.operationId)
        assert.equal(result.promotion.targetVisibility, 'public')
        assert.equal(result.promotion.versionName, versionName)
        assert.equal(result.promotion.assetVersion, assetVersion)
        assert.equal(result.promotion.canonicalPublicationDigest, canonicalPublicationDigest)
        if (['linked', 'swap'].includes(label)) assert.notEqual(result.operationId, initial.operationId)
        const operation = operations.get(result.operationId)
        assert.ok(closedPromotionSlot(operation.host_slot_token, operation.id, reviewDbIdentity))
        assert.equal(existsSync(journal), false)
        assert.equal(guardRow.get(paperId), undefined)
        assert.equal(current.get(paperId).visibility, 'public')
        assert.deepEqual(readdirSync(path.dirname(version)), [versionName])
        assert.deepEqual(readFileSync(path.join(latest, 'paper-asset.json')), asset)
        assert.deepEqual(receiptRow.get(promotionId), originalReceipt)
        assert.equal(invalidations, before + 1)
        assert.notEqual(availability.getByGroupId(), primed[0])
        assert.notEqual(facets.getIndex(), primed[1])
        assert.notEqual(similar.__promotionFixtureRawIndex(), primed[2])
        const duplicate = await service.promoteOwner(paperId, revision.id,
          { ...binding, ...input, ...(initial.operationId ? { operationId: initial.operationId } : {}) }, 'second-owner')
        assert.equal(duplicate.operationId, result.operationId)
        assert.equal((await service.promoteOwner(paperId, revision.id, { ...binding, ...input }, 'second-owner'))
          .operationId, result.operationId)
        assert.equal(invalidations, before + 1)
        if (label === 'normal') {
          const next = makeReviewRoot(path.join(root, 'public-next-candidate'), paperId, 'later draft revision')
          usePublicPaperFixtureProfile(next)
          finalizeReviewFixture({ directory: next.reviewRoot, output: root, projection: freezeReviewFixture(next.reviewRoot),
            store, approve: false })
          await assertOwnerReads('public')
        }
        console.log(`PASS same-version public promotion ${label}: exact version/digest, immutable staff receipt, closed slot, refreshed caches`)
      }
    } finally { bank.close(); review.close(); start.server.close() }
  }
  if (!onDemandOnly && part === 'all') await verifyPromotionWorkerMatrix(matrixInput)
  passed = true
} catch (error) {
  console.error({ root, error: String(error) })
  const db = new DatabaseSync(process.env.QUESTION_BANK_IMPORT_OPS_DB, { readOnly: true })
  try { console.error(JSON.stringify({ operations: db.prepare('SELECT id,state,outcome_json FROM import_review_promotion_operations').all() })) }
  catch (readError) { console.error(String(readError)) }
  finally { db.close() }
  throw error
} finally {
  service?.stop()
  if (passed) rmSync(root, { recursive: true, force: true })
}
