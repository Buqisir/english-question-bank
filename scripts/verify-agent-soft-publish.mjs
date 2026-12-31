// Spec docs/cuts/agent-soft-publish/spec.md S1: an import account soft-publishes
// the latest Candidate to staff only, through the real route and promotion service.
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createImportReviewStore } from '../server/import-review/importReviewStore.mjs'
import { createSinglePaperPromotionService } from '../server/import-review/singlePaperPromotion.mjs'
import { agentSoftPublishInput } from '../server/import-review/agentSoftPublish.mjs'
import { digestJson } from '../shared/paper-canonical/stable.mjs'
import { WALK_PARTS } from '../shared/paper-qa/walkFindings.mjs'
import { createBlobStore } from '../server/paper-import/blobStore.mjs'
import { createPublicationReader, publishedAssetPaths } from '../server/paper-canonical/visibility.mjs'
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
  // The rollback service itself is exercised in verify-promotion-worker; here only the
  // Owner route's identity, origin and exact arguments are checked.
  const rollbackCalls = []
  promotion.rollback = (...args) => { rollbackCalls.push(['rollback', ...args]); return { status: 'committed', operationId: args[1] } }
  promotion.rollbackStatus = (...args) => { rollbackCalls.push(['status', ...args]); return { status: 'committed', operationId: args[1] } }
  const started = await startPromotionServer({ reviewStore: store, openDatabase: () => new DatabaseSync(bankPath) }, promotion)
  server = started.server
  const url = `${started.origin}/api/import-agent-reviews/papers/${paperId}/revisions/${revision.id}/soft-publish`
  const valid = { intent: 'publish', bundleDigest: revision.bundleDigest, rendererBuildId: revision.rendererBuildId }
  const agentHeaders = { connection: 'close', 'x-synthetic-owner': '1', 'x-synthetic-role': 'member', 'x-synthetic-kind': 'import_agent',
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
  assert.equal(store.getRevision(revision.id).approval.approvalTarget, 'staff', 'soft publication marks its approval staff-only')
  // The shipping token cannot reuse the soft publication's approval to go public.
  const reship = await fetch(`${started.origin}/api/import-agent-reviews/papers/${paperId}/promotions`, {
    method: 'POST', headers: { connection: 'close', authorization: 'Bearer synthetic-ship-token', 'content-type': 'application/json' },
    body: JSON.stringify({ ...store.getRevision(revision.id).approval, intent: 'ship' }) })
  assert.equal(reship.status, 403, await reship.clone().text())
  assert.equal((await reship.json()).code, 'IMPORT_REVIEW_PROMOTION_APPROVAL_STAFF_ONLY')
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

  // Spec S2: a public paper keeps its public version; a newer Candidate is pending for the Owner.
  const publicId = 'paper-agent-soft-public-probe'
  const ownerHeaders = { connection: 'close', 'x-synthetic-owner': '1', 'content-type': 'application/json',
    origin: started.origin, 'x-eqb-csrf': 'owner-review' }
  const pendingUrl = `${started.origin}/api/import-reviews/papers/${publicId}/pending-publication`
  const first = makeReviewRoot(path.join(directory, 'public-1'), publicId)
  const firstRevision = finalizeReviewFixture({ directory: first.reviewRoot, output, store, approve: false,
    projection: freezeReviewFixture(first.reviewRoot) }).revision
  const ownerPublic = await fetch(`${started.origin}/api/import-reviews/papers/${publicId}/revisions/${firstRevision.id}/publish`, {
    method: 'POST', headers: ownerHeaders, body: JSON.stringify({ intent: 'publish',
      bundleDigest: firstRevision.bundleDigest, rendererBuildId: firstRevision.rendererBuildId }) })
  assert.equal(ownerPublic.status, 200, await ownerPublic.clone().text())
  const settled = await (await fetch(pendingUrl, { headers: ownerHeaders })).json()
  assert.equal(settled.currentPublication.visibility, 'public')
  assert.equal(settled.currentPublication.revisionId, firstRevision.id)
  assert.equal(settled.pending, false)
  assert.equal(settled.candidate, null)
  const second = makeReviewRoot(path.join(directory, 'public-2'), publicId, 'agent repaired source 2')
  const secondRevision = finalizeReviewFixture({ directory: second.reviewRoot, output, store, approve: false,
    projection: freezeReviewFixture(second.reviewRoot) }).revision
  const waiting = await (await fetch(pendingUrl, { headers: ownerHeaders })).json()
  assert.equal(waiting.pending, true)
  assert.equal(waiting.publishable, true)
  assert.equal(waiting.candidate.revisionId, secondRevision.id)
  assert.equal(waiting.currentPublication.revisionId, firstRevision.id, 'teachers keep the public version')
  // Soft publication of a public paper stays refused; the Owner promotes the Candidate.
  const refused = await post({ intent: 'publish', bundleDigest: secondRevision.bundleDigest,
    rendererBuildId: secondRevision.rendererBuildId }, agentHeaders,
  `${started.origin}/api/import-agent-reviews/papers/${publicId}/revisions/${secondRevision.id}/soft-publish`)
  assert.equal(refused.status, 409)
  for (const headers of [{}, { ...ownerHeaders, 'x-synthetic-role': 'member' }, agentHeaders]) {
    assert.equal((await fetch(pendingUrl, { headers })).status, 403, JSON.stringify(headers))
  }
  const promoted = await fetch(`${started.origin}/api/import-reviews/papers/${publicId}/revisions/${secondRevision.id}/publish`, {
    method: 'POST', headers: ownerHeaders, body: JSON.stringify({ intent: 'publish',
      bundleDigest: waiting.candidate.bundleDigest, rendererBuildId: waiting.candidate.rendererBuildId }) })
  assert.equal(promoted.status, 200, await promoted.clone().text())
  const done = await (await fetch(pendingUrl, { headers: ownerHeaders })).json()
  assert.equal(done.pending, false)
  assert.equal(done.currentPublication.revisionId, secondRevision.id)
  console.log('ok pending publication: public version stays, newer Candidate pending, Owner promotes it')

  // Spec S7: the Owner rolls a public paper back to its previous public version.
  assert.equal(settled.rollbackTarget, null, 'a first public version has nothing to roll back to')
  assert.equal(done.currentPublication.versionName, 'v2')
  assert.equal(done.rollbackTarget?.versionName, 'v1')
  const operationId = randomUUID()
  const rollbackUrl = `${started.origin}/api/import-reviews/papers/${publicId}/rollbacks/${operationId}`
  const rollbackBody = JSON.stringify({ expectedVersion: 'v2', targetVersion: 'v1', confirm: true })
  const { 'x-eqb-csrf': _csrf, ...crossSite } = ownerHeaders
  for (const headers of [{ ...ownerHeaders, 'x-synthetic-role': 'member' }, agentHeaders, crossSite,
    { ...ownerHeaders, origin: 'https://elsewhere.example' },
    { connection: 'close', authorization: 'Bearer synthetic-ship-token', 'content-type': 'application/json' }]) {
    const denied = await fetch(rollbackUrl, { method: 'POST', headers, body: rollbackBody })
    assert.ok([401, 403].includes(denied.status), JSON.stringify(headers))
  }
  assert.equal((await fetch(rollbackUrl, { headers: agentHeaders })).status, 403)
  assert.deepEqual(rollbackCalls, [])
  const rolled = await fetch(rollbackUrl, { method: 'POST', headers: ownerHeaders, body: rollbackBody })
  assert.equal(rolled.status, 200, await rolled.clone().text())
  assert.equal((await rolled.json()).status, 'committed')
  assert.equal((await fetch(rollbackUrl, { headers: ownerHeaders })).status, 200)
  assert.deepEqual(rollbackCalls, [
    ['rollback', publicId, operationId, { expectedVersion: 'v2', targetVersion: 'v1', confirm: true }],
    ['status', publicId, operationId]])
  console.log('ok Owner rollback: previous public version offered, Owner session and same origin only')

  // Spec S8 / D8: the walkthrough agent hard-publishes a repair of a public paper only
  // when the server finds no locked change, with a clean walk report bound to it.
  // Changed raw source documents always go to the Owner.
  const newSource = makeReviewRoot(path.join(directory, 'public-3-source'), publicId, 'agent replaced source 3')
  const newSourceRevision = finalizeReviewFixture({ directory: newSource.reviewRoot, output, store, approve: false,
    projection: freezeReviewFixture(newSource.reviewRoot) }).revision
  const newSourceReport = { paperId: publicId, revisionId: newSourceRevision.id, blockers: 0, layoutFailures: 0,
    parts: WALK_PARTS.map(([part]) => ({ part, status: 'ran' })) }
  const sourceRefused = await post({ bundleDigest: newSourceRevision.bundleDigest, rendererBuildId: newSourceRevision.rendererBuildId,
    walkReport: newSourceReport, walkReportSha256: digestJson(newSourceReport) }, agentHeaders,
  `${started.origin}/api/import-agent-reviews/papers/${publicId}/revisions/${newSourceRevision.id}/agent-hard-publish`)
  assert.equal(sourceRefused.status, 409)
  assert.equal((await sourceRefused.json()).code, 'AGENT_HARD_PUBLISH_OWNER_REQUIRED')
  // The same sources, re-rendered: nothing locked changed.
  const third = makeReviewRoot(path.join(directory, 'public-3'), publicId, 'agent repaired source 2')
  const thirdRevision = finalizeReviewFixture({ directory: third.reviewRoot, output, store, approve: false,
    projection: freezeReviewFixture(third.reviewRoot) }).revision
  const hardUrl = `${started.origin}/api/import-agent-reviews/papers/${publicId}/revisions/${thirdRevision.id}/agent-hard-publish`
  const walkReport = { paperId: publicId, revisionId: thirdRevision.id, blockers: 0, layoutFailures: 0, checkedAt: '2026-12-09T08:00:00Z',
    parts: WALK_PARTS.map(([part]) => ({ part, status: 'ran' })) }
  const hardBody = (report = walkReport, digest = digestJson(report)) => ({ bundleDigest: thirdRevision.bundleDigest,
    rendererBuildId: thirdRevision.rendererBuildId, walkReport: report, walkReportSha256: digest })
  for (const headers of [ownerHeaders, { 'content-type': 'application/json' },
    { authorization: 'Bearer synthetic-ship-token', 'content-type': 'application/json' }]) {
    assert.equal((await post(hardBody(), headers, hardUrl)).status, 401, JSON.stringify(headers))
  }
  const forged = await post(hardBody(walkReport, digestJson({ ...walkReport, blockers: 1 })), agentHeaders, hardUrl)
  assert.equal(forged.status, 400)
  const dirty = await post(hardBody({ ...walkReport, layoutFailures: 2 }), agentHeaders, hardUrl)
  assert.equal(dirty.status, 409)
  assert.equal((await dirty.json()).code, 'AGENT_HARD_PUBLISH_WALK_NOT_CLEAN')
  const otherRevision = await post(hardBody({ ...walkReport, revisionId: secondRevision.id }), agentHeaders, hardUrl)
  assert.equal((await otherRevision.json()).code, 'AGENT_HARD_PUBLISH_WALK_MISMATCH')
  const firstPaper = await post(hardBody({ ...walkReport, paperId, revisionId: revision.id }), agentHeaders,
    `${started.origin}/api/import-agent-reviews/papers/${paperId}/revisions/${revision.id}/agent-hard-publish`)
  assert.equal(firstPaper.status, 409, 'a staff-only paper is the Owner\'s first publication')
  assert.equal((await firstPaper.json()).code, 'AGENT_HARD_PUBLISH_NOT_PUBLIC')
  const hard = await post(hardBody(), agentHeaders, hardUrl)
  const hardResult = await hard.json()
  assert.equal(hard.status, 200, JSON.stringify(hardResult))
  assert.equal(hardResult.status, 'published')
  assert.equal(hardResult.classification.allowed, true)
  assert.equal(hardResult.classification.fromVersion, 'v2')
  const afterHard = await (await fetch(pendingUrl, { headers: ownerHeaders })).json()
  assert.equal(afterHard.currentPublication.revisionId, thirdRevision.id)
  assert.equal(afterHard.currentPublication.visibility, 'public')
  assert.equal(afterHard.rollbackTarget?.versionName, 'v2', 'the Owner can roll the agent publication back')
  const retried = await post(hardBody(), agentHeaders, hardUrl)
  assert.equal(retried.status, 409, 'a retry after publication does not reclassify the revision against itself')
  assert.equal((await retried.json()).code, 'AGENT_HARD_PUBLISH_ALREADY_PUBLIC')
  store.recordAgentHardPublication({ paperId: publicId, revisionId: thirdRevision.id, actor: 'agent-cloud-import',
    status: 'AGENT_HARD_PUBLISH_CURRENT_CHANGED', classification: { allowed: false }, walkReportSha256: 'x', walkReport: {} })
  const listUrl = `${started.origin}/api/import-reviews/agent-hard-publications`
  assert.equal((await fetch(listUrl, { headers: agentHeaders })).status, 403)
  const listed = (await (await fetch(listUrl, { headers: ownerHeaders })).json()).publications
  assert.deepEqual(listed.map(entry => [entry.paperId, entry.revisionId, entry.status, entry.actor, entry.walkReportSha256]),
    [[publicId, thirdRevision.id, 'published', 'agent-cloud-import', digestJson(walkReport)]])
  console.log('ok agent hard publish: import account, public repair only, clean bound walk report, Owner daily list')

  // Spec S7 (Owner 2026-12-10): a first public version is withdrawn to staff-only.
  const withdrawId = 'paper-agent-withdraw-probe'
  const withdrawPending = `${started.origin}/api/import-reviews/papers/${withdrawId}/pending-publication`
  const withdrawUrl = `${started.origin}/api/import-reviews/papers/${withdrawId}/withdraw`
  const w1 = makeReviewRoot(path.join(directory, 'withdraw-1'), withdrawId)
  const w1Revision = finalizeReviewFixture({ directory: w1.reviewRoot, output, store, approve: false,
    projection: freezeReviewFixture(w1.reviewRoot) }).revision
  const ownerPublish = target => fetch(`${started.origin}/api/import-reviews/papers/${withdrawId}/revisions/${target.id}/publish`, {
    method: 'POST', headers: ownerHeaders, body: JSON.stringify({ intent: 'publish',
      bundleDigest: target.bundleDigest, rendererBuildId: target.rendererBuildId }) })
  const firstPublic = await ownerPublish(w1Revision)
  assert.equal(firstPublic.status, 200, await firstPublic.clone().text())
  const beforeWithdraw = await (await fetch(withdrawPending, { headers: ownerHeaders })).json()
  assert.equal(beforeWithdraw.currentPublication.visibility, 'public')
  assert.equal(beforeWithdraw.rollbackTarget, null)
  assert.equal(beforeWithdraw.withdrawn, null)
  const withdrawBody = { expectedVersion: 'v1', confirm: true }
  const withdrawPost = (body, headers = ownerHeaders) => fetch(withdrawUrl, { method: 'POST', headers, body: JSON.stringify(body) })
  for (const headers of [{ 'content-type': 'application/json' }, agentHeaders,
    { ...ownerHeaders, 'x-synthetic-role': 'member' }, { ...ownerHeaders, origin: 'https://evil.example' }]) {
    assert.ok([401, 403].includes((await withdrawPost(withdrawBody, headers)).status), JSON.stringify(headers))
  }
  assert.equal((await withdrawPost({ expectedVersion: 'v1' })).status, 400, 'unconfirmed')
  // A paper with an earlier public version rolls back instead; teacher bindings to it stay readable.
  const publicCurrent = (await (await fetch(pendingUrl, { headers: ownerHeaders })).json()).currentPublication
  const multi = await fetch(`${started.origin}/api/import-reviews/papers/${publicId}/withdraw`, { method: 'POST',
    headers: ownerHeaders, body: JSON.stringify({ expectedVersion: publicCurrent.versionName, confirm: true }) })
  assert.equal(multi.status, 409)
  assert.equal((await multi.json()).code, 'IMPORT_REVIEW_WITHDRAW_HAS_EARLIER_PUBLIC')
  const stale = await withdrawPost({ expectedVersion: 'v2', confirm: true })
  assert.equal(stale.status, 409)
  assert.equal((await stale.json()).code, 'IMPORT_REVIEW_WITHDRAW_STALE')
  const readable = () => {
    const bankRead = new DatabaseSync(bankPath, { readOnly: true })
    try {
      return ['member', 'owner'].map(role => Boolean(createPublicationReader(bankRead,
        { session: { role, accountKind: 'human' } }).resolveReadablePublication(withdrawId)))
    } finally { bankRead.close() }
  }
  assert.deepEqual(readable(), [true, true], 'teachers read the public version')
  const withdrawn = await withdrawPost(withdrawBody)
  const withdrawnBody = await withdrawn.json()
  assert.equal(withdrawn.status, 200, JSON.stringify(withdrawnBody))
  assert.equal(withdrawnBody.status, 'withdrawn')
  assert.deepEqual(readable(), [false, true], 'teachers lose the paper; the Owner still reads it')
  const again = await (await withdrawPost(withdrawBody)).json()
  assert.equal(again.status, 'unchanged', 'a retry after the withdrawal changes nothing')
  const afterWithdraw = await (await fetch(withdrawPending, { headers: ownerHeaders })).json()
  assert.equal(afterWithdraw.currentPublication.visibility, 'staff')
  assert.equal(afterWithdraw.withdrawn?.versionName, 'v1')
  assert.equal(afterWithdraw.pending, false)
  // The repair goes the usual way: the agent soft-publishes, the Owner promotes.
  const w2 = makeReviewRoot(path.join(directory, 'withdraw-2'), withdrawId, 'agent repaired source 2')
  const w2Revision = finalizeReviewFixture({ directory: w2.reviewRoot, output, store, approve: false,
    projection: freezeReviewFixture(w2.reviewRoot) }).revision
  const repaired = await post({ intent: 'publish', bundleDigest: w2Revision.bundleDigest,
    rendererBuildId: w2Revision.rendererBuildId }, agentHeaders,
  `${started.origin}/api/import-agent-reviews/papers/${withdrawId}/revisions/${w2Revision.id}/soft-publish`)
  assert.equal(repaired.status, 200, await repaired.clone().text())
  assert.deepEqual(readable(), [false, true], 'the soft-published repair stays staff-only')
  // Promoting the repair (promote_public) runs in the worker service: verify-promotion-worker.
  console.log('ok Owner withdraw: first public version to staff-only, teachers lose it, repair soft-publishes')

  // Owner 2026-12-10: a never-public soft publication (one paper imported twice) is taken offline.
  const offlineId = 'paper-agent-offline-probe'
  const offlineUrl = `${started.origin}/api/import-reviews/papers/${offlineId}/take-offline`
  const o1 = makeReviewRoot(path.join(directory, 'offline-1'), offlineId)
  const o1Revision = finalizeReviewFixture({ directory: o1.reviewRoot, output, store, approve: false,
    projection: freezeReviewFixture(o1.reviewRoot) }).revision
  const softOffline = await post({ intent: 'publish', bundleDigest: o1Revision.bundleDigest,
    rendererBuildId: o1Revision.rendererBuildId }, agentHeaders,
  `${started.origin}/api/import-agent-reviews/papers/${offlineId}/revisions/${o1Revision.id}/soft-publish`)
  assert.equal(softOffline.status, 200, await softOffline.clone().text())
  const offlineReadable = () => {
    const bankRead = new DatabaseSync(bankPath, { readOnly: true })
    try {
      return ['member', 'owner'].map(role => Boolean(createPublicationReader(bankRead,
        { session: { role, accountKind: 'human' } }).resolveReadablePublication(offlineId)))
    } finally { bankRead.close() }
  }
  assert.deepEqual(offlineReadable(), [false, true], 'a soft publication is the Owner\'s only')
  const offlineBody = { expectedVersion: 'v1', confirm: true }
  const offlinePost = (body, headers = ownerHeaders, url = offlineUrl) => fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
  for (const headers of [{ 'content-type': 'application/json' }, agentHeaders,
    { ...ownerHeaders, 'x-synthetic-role': 'member' }, { ...ownerHeaders, origin: 'https://evil.example' }]) {
    assert.ok([401, 403].includes((await offlinePost(offlineBody, headers)).status), JSON.stringify(headers))
  }
  assert.equal((await offlinePost({ expectedVersion: 'v1' })).status, 400, 'unconfirmed')
  const offlineStale = await offlinePost({ expectedVersion: 'v2', confirm: true })
  assert.equal(offlineStale.status, 409)
  assert.equal((await offlineStale.json()).code, 'IMPORT_REVIEW_OFFLINE_STALE')
  // A paper that was ever public rolls back or withdraws: teachers may hold it.
  const withdrawnCurrent = (await (await fetch(withdrawPending, { headers: ownerHeaders })).json()).currentPublication
  assert.equal(withdrawnCurrent.visibility, 'staff')
  const wasPublic = await offlinePost({ expectedVersion: withdrawnCurrent.versionName, confirm: true }, ownerHeaders,
    `${started.origin}/api/import-reviews/papers/${withdrawId}/take-offline`)
  assert.equal(wasPublic.status, 409)
  assert.equal((await wasPublic.json()).code, 'IMPORT_REVIEW_OFFLINE_WAS_PUBLIC')
  const offline = await offlinePost(offlineBody)
  const offlineResult = await offline.json()
  assert.equal(offline.status, 200, JSON.stringify(offlineResult))
  assert.equal(offlineResult.status, 'offline')
  assert.deepEqual(offlineReadable(), [false, false], 'nobody reads the paper any more')
  assert.equal((await (await offlinePost(offlineBody)).json()).status, 'unchanged', 'a retry changes nothing')
  const afterOffline = await (await fetch(`${started.origin}/api/import-reviews/papers/${offlineId}/pending-publication`,
    { headers: ownerHeaders })).json()
  assert.equal(afterOffline.currentPublication, null)
  // A later soft publication brings the paper back, staff-only.
  const o2 = makeReviewRoot(path.join(directory, 'offline-2'), offlineId, 'agent repaired source 2')
  const o2Revision = finalizeReviewFixture({ directory: o2.reviewRoot, output, store, approve: false,
    projection: freezeReviewFixture(o2.reviewRoot) }).revision
  const back = await post({ intent: 'publish', bundleDigest: o2Revision.bundleDigest,
    rendererBuildId: o2Revision.rendererBuildId }, agentHeaders,
  `${started.origin}/api/import-agent-reviews/papers/${offlineId}/revisions/${o2Revision.id}/soft-publish`)
  assert.equal(back.status, 200, await back.clone().text())
  assert.deepEqual(offlineReadable(), [false, true], 'soft-published again: the Owner reads it, teachers do not')
  console.log('ok Owner take-offline: never-public soft publication leaves every reader, public papers refused')

  // Review Must Fix: a staff-target approval left without a promotion (soft
  // publication killed after approval) cannot be shipped public with the token.
  const orphanId = 'paper-agent-soft-orphan-probe'
  const orphan = makeReviewRoot(path.join(directory, 'orphan'), orphanId)
  const orphanRevision = finalizeReviewFixture({ directory: orphan.reviewRoot, output, store, approve: false,
    projection: freezeReviewFixture(orphan.reviewRoot) }).revision
  // Only 'staff' is a valid marker; checked while the revision is still reviewable.
  assert.throws(() => store.approveRevision(orphanId, orphanRevision.id, { bundleDigest: orphanRevision.bundleDigest,
    approvalTarget: 'public' }, 'x'), error => error.status === 400 && error.code === 'IMPORT_REVIEW_APPROVAL_TARGET_INVALID')
  const orphanApproval = store.approveRevision(orphanId, orphanRevision.id, {
    bundleDigest: orphanRevision.bundleDigest, approvalTarget: 'staff',
    ...(orphanRevision.manifest.importProfile ? {
      approvalScope: orphanRevision.manifest.analysisDigest ? 'layout_and_analysis' : 'layout_only' } : {}),
  }, 'agent-cloud-import')
  assert.equal(orphanApproval.approvalTarget, 'staff')
  const shipped = await fetch(`${started.origin}/api/import-agent-reviews/papers/${orphanId}/promotions`, {
    method: 'POST', headers: { connection: 'close', authorization: 'Bearer synthetic-ship-token', 'content-type': 'application/json' },
    body: JSON.stringify({ ...orphanApproval, intent: 'ship' }) })
  assert.equal(shipped.status, 403, await shipped.clone().text())
  assert.equal((await shipped.json()).code, 'IMPORT_REVIEW_PROMOTION_APPROVAL_STAFF_ONLY')
  assert.equal(store.latestPromotion(orphanId), null)
  const bankAfter = new DatabaseSync(bankPath, { readOnly: true })
  try {
    assert.equal(bankAfter.prepare('SELECT count(*) n FROM canonical_paper_publications WHERE paper_id = ?').get(orphanId).n, 0)
  } finally { bankAfter.close() }
  console.log('ok shipping token refuses a staff-target approval')
} finally {
  server?.close()
  rmSync(directory, { recursive: true, force: true })
}
