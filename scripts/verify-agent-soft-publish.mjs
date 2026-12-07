// Spec docs/cuts/agent-soft-publish/spec.md S1: an import account soft-publishes
// the latest Candidate to staff only, through the real route and promotion service.
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createImportReviewStore } from '../server/import-review/importReviewStore.mjs'
import { createSinglePaperPromotionService } from '../server/import-review/singlePaperPromotion.mjs'
import { agentSoftPublishInput } from '../server/import-review/agentSoftPublish.mjs'
import { createBlobStore } from '../server/paper-import/blobStore.mjs'
import { publishedAssetPaths } from '../server/paper-canonical/visibility.mjs'
import { seedConfirmedCanonicalDraftFixture } from './lib/canonicalDraftE2eFixture.mjs'
import { finalizeReviewFixture, freezeReviewFixture } from './lib/reviewPublicationFixture.mjs'

process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
const { makeReviewRoot, startPromotionServer } = await import('./verify-universal-nck1-publish.mjs')
const root = path.resolve(import.meta.dirname, '..')
const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-agent-soft-')))
const assets = path.join(directory, 'assets')
const bankPath = path.join(directory, 'bank.sqlite')
const paperId = 'paper-agent-soft-probe'
let server

// Pure input contract: staff is forced, public and extra fields are refused.
assert.deepEqual(agentSoftPublishInput({ intent: 'publish', bundleDigest: 'b', rendererBuildId: 'r' }),
  { intent: 'publish', bundleDigest: 'b', rendererBuildId: 'r', targetVisibility: 'staff' })
assert.equal(agentSoftPublishInput({ intent: 'publish', bundleDigest: 'b', rendererBuildId: 'r', targetVisibility: 'staff' })
  .targetVisibility, 'staff')
for (const [input, status] of [
  [{ intent: 'publish', bundleDigest: 'b', rendererBuildId: 'r', targetVisibility: 'public' }, 403],
  [{ intent: 'publish', bundleDigest: 'b', rendererBuildId: 'r', approvalId: 'x' }, 400],
  [{ intent: 'promote_public', bundleDigest: 'b', rendererBuildId: 'r' }, 400],
  [{ bundleDigest: 'b', rendererBuildId: 'r' }, 400],
  [{ intent: 'publish', rendererBuildId: 'r' }, 400],
  [null, 400],
  [[], 400],
]) assert.throws(() => agentSoftPublishInput(input), error => error.status === status, JSON.stringify(input))

try {
  seedConfirmedCanonicalDraftFixture({ repositoryRoot: root, bankDbPath: bankPath, paperAssetsDir: assets })
  const fixture = makeReviewRoot(directory, paperId)
  const projection = freezeReviewFixture(fixture.reviewRoot)
  const output = path.join(directory, 'ops')
  const store = createImportReviewStore({ dbPath: path.join(output, 'review.sqlite'), filesRoot: path.join(output, 'files'), rendererBuildId: 'fixture' })
  await store.ready()
  const reviewed = finalizeReviewFixture({ directory: fixture.reviewRoot, output, projection, store, approve: false })
  const revision = reviewed.revision
  const promotion = createSinglePaperPromotionService({
    getStore: () => store, openDatabase: () => new DatabaseSync(bankPath),
    paperAssetsDir: assets, blobStore: createBlobStore({ rootDir: path.join(output, 'blobs') }),
  })
  const started = await startPromotionServer({ reviewStore: store, openDatabase: () => new DatabaseSync(bankPath) }, promotion)
  server = started.server
  const url = `${started.origin}/api/import-agent-reviews/papers/${paperId}/revisions/${revision.id}/soft-publish`
  const valid = { intent: 'publish', bundleDigest: revision.bundleDigest, rendererBuildId: revision.rendererBuildId }
  const agentHeaders = { 'x-synthetic-owner': '1', 'x-synthetic-role': 'member', 'x-synthetic-kind': 'import_agent',
    'x-synthetic-user': 'agent-cloud-import', 'content-type': 'application/json' }
  const post = (body = valid, headers = agentHeaders, target = url) =>
    fetch(target, { method: 'POST', headers, body: JSON.stringify(body) })

  // Every identity other than a signed-in import account is refused before any work.
  for (const headers of [
    { 'content-type': 'application/json' },
    { authorization: 'Bearer synthetic-agent-token', 'content-type': 'application/json' },
    { authorization: 'Bearer synthetic-ship-token', 'content-type': 'application/json' },
    { 'x-synthetic-owner': '1', 'content-type': 'application/json' },
    { 'x-synthetic-owner': '1', 'x-synthetic-role': 'member', 'content-type': 'application/json' },
  ]) {
    const denied = await post(valid, headers)
    assert.equal(denied.status, 401, JSON.stringify(headers))
    assert.equal((await denied.json()).error, 'import_agent_session_required')
  }
  assert.equal(store.latestPromotion(paperId), null)

  // An import account cannot widen the target or smuggle approval fields.
  const publicAttempt = await post({ ...valid, targetVisibility: 'public' })
  assert.equal(publicAttempt.status, 403)
  assert.equal((await publicAttempt.json()).code, 'IMPORT_REVIEW_PROMOTION_VISIBILITY_FORBIDDEN')
  assert.equal((await post({ ...valid, approvalId: 'forged' })).status, 400)
  assert.equal((await post({ ...valid, intent: undefined })).status, 400)
  // Only the exact latest Candidate is publishable.
  assert.equal((await post({ ...valid, bundleDigest: `sha256:${'0'.repeat(64)}` })).status, 409)
  assert.equal((await post({ ...valid, rendererBuildId: 'old-renderer' })).status, 409)
  assert.equal((await post(valid, agentHeaders, url.replace(revision.id, 'old-revision'))).status, 409)
  assert.equal(store.latestPromotion(paperId), null)

  const published = await post()
  const body = await published.json()
  assert.equal(published.status, 200, JSON.stringify(body))
  assert.equal(body.status, 'published')
  assert.equal(body.promotion.targetVisibility, 'staff')
  assert.equal(body.promotion.requestedBy, 'agent-cloud-import')
  assert.equal(store.getRevision(revision.id).approval.approvedBy, 'agent-cloud-import')
  // Staff publication installs a version only; the public latest is untouched.
  assert.equal(existsSync(path.join(assets, paperId, 'latest')), false)
  assert.equal(existsSync(publishedAssetPaths(assets, paperId).assetPath), false)
  const bank = new DatabaseSync(bankPath, { readOnly: true })
  try {
    const rows = bank.prepare('SELECT visibility, is_current FROM canonical_paper_publications WHERE paper_id = ?').all(paperId)
    assert.deepEqual(rows.map(row => ({ ...row })), [{ visibility: 'staff', is_current: 1 }])
  } finally { bank.close() }

  const duplicate = await post()
  assert.equal(duplicate.status, 200)
  assert.equal((await duplicate.json()).promotion.promotionId, body.promotion.promotionId)
  console.log('ok agent soft publish: import account only, staff only, latest Candidate only, idempotent')
} finally {
  server?.close()
  rmSync(directory, { recursive: true, force: true })
}
