#!/usr/bin/env node
// BUB-681: the API server checks stored review evidence (review subject, product preview: up to 5 MB of JSON each) and
// a revision's files off the main thread, also for writes. This holds that way to the old, in-place one:
// 1. static: server code outside the promotion process does not call the in-place checks;
// 2. every operation gives the same result or the same error on good and on damaged rows and files;
// 3. the main thread never parses the stored cells (reading a whole preview excepted);
// 4. commits, swapped files, a dead thread and a concurrent finalize while a write is being checked.
// --measure makes the evidence 5 MB and the files 160 MB (the largest in production) and reports, per operation, the
// longest main-thread stall both ways and how long the write lock is held (numbers to read, not a pass criterion).
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { sha256 } from '../shared/paper-canonical/stable.mjs'
import { captureLogLines } from '../server/observability.mjs'
import { createImportReviewStore } from '../server/import-review/importReviewStore.mjs'
import { reviewBuildIdentityProvider } from '../server/import-review/reviewBuildIdentity.mjs'
import { createReviewEvidenceService } from '../server/import-review/reviewEvidenceService.mjs'
import { acquireRevisionUpload, tryRevisionFinalization } from '../server/import-review/reviewUploadLocks.mjs'
import { addReviewFile, enlargeReviewEvidence, reviewEvidenceFixture } from './lib/reviewEvidenceFixture.mjs'

const repository = path.resolve(import.meta.dirname, '..')
let checks = 0
const pass = label => { checks++; console.log(`PASS ${label}`) }

// ---- 1. static ----
{
  const IN_PLACE = /\bcheckedStoredReviewSubject\b|\bdirectEvidence\b|\bcheckedStoredPreview\b/
  // The checks themselves, the store that owns both ways, and the write of a new subject (already in memory).
  const OWNERS = new Set(['reviewCompatibilityWrite.mjs', 'reviewCompatibilityStore.mjs', 'reviewEvidence.mjs', 'importReviewStore.mjs'])
  const SYNC_CALL = /\.(approveRevision|acquireShippingGuard|grantPublicationRequest|registerPublicationRequest|createRevision|createIssue|updateIssue|addIssueMessage|confirmOcrRevision|finalizeRevision|productPreviewForRevision|prepareProductPreview|agentPaperStatus|originalReviewEvidenceForRevision|projectionForRevision)\(/g
  // Runs in the promotion process only.
  const PROMOTION = 'singlePaperPromotion.mjs'
  // Route-level test doubles without revisionTask, and the synchronous detail kept for comparison.
  const ALLOWED = { 'importReviewRoutes.mjs': { projectionForRevision: 2 } }
  const problems = []
  for (const file of readdirSync(path.join(repository, 'server'), { recursive: true })) {
    if (!file.endsWith('.mjs') || file.endsWith('.test.mjs')) continue
    const name = path.basename(file)
    const text = readFileSync(path.join(repository, 'server', file), 'utf8')
    if (IN_PLACE.test(text) && !OWNERS.has(name)) problems.push(`${file}: checks stored evidence in place; use the store's async functions`)
    if (name === PROMOTION || name === 'importReviewStore.mjs') continue
    for (const [call] of text.matchAll(/\bstore\.paperDetail\(.*/g)) {
      // With its projection it is built on the main thread. One: publicPaperReviewDetail, kept for comparison.
      if (!/includeProjection: false/.test(call) && !(name === 'importReviewRoutes.mjs' && call === 'store.paperDetail(paperId)')) {
        problems.push(`${file}: ${call} builds the projection on the main thread; use paperDetailAsync`)
      }
    }
    const seen = {}
    for (const [, call] of text.matchAll(SYNC_CALL)) seen[call] = (seen[call] || 0) + 1
    for (const [call, count] of Object.entries(seen)) {
      if (count > (ALLOWED[name]?.[call] ?? 0)) problems.push(`${file}: ${call}() holds the main thread; use its async twin`)
    }
  }
  const importers = readdirSync(path.join(repository, 'server'), { recursive: true }).filter(file => file.endsWith('.mjs')
    && !file.endsWith('.test.mjs') && /from '[^']*\/singlePaperPromotion\.mjs'/.test(readFileSync(path.join(repository, 'server', file), 'utf8')))
  assert.deepEqual(importers.map(file => path.basename(file)), ['promotionWorker.mjs'], 'singlePaperPromotion.mjs runs in the promotion process only')
  assert.deepEqual(problems, [])
  pass('no server code outside the promotion process checks stored evidence on the main thread')

  // BUB-758: these threads start with the first request that needs them, so what they import is part of that answer.
  // One import of the Canonical projection made it 27 -> 584 files and the first shipping guard 0.5 s slower.
  // authority.mjs brings nearly all of them.
  const HEAVY = ['shared/paper-canonical/consumerProjection.mjs', 'shared/paper-canonical/authority.mjs']
  const importPath = entry => {
    const from = new Map([[entry, null]])
    for (const file of from.keys()) {
      for (const [, specifier] of readFileSync(path.join(repository, file), 'utf8').matchAll(/^\s*(?:import|export)\b[^;'"]*?['"](\.[^'"]+\.mjs)['"]/gmu)) {
        const found = path.join(path.dirname(file), specifier)
        if (!from.has(found)) from.set(found, file)
      }
    }
    const chain = []
    for (let file = HEAVY.find(heavy => from.has(heavy)); file; file = from.get(file)) chain.unshift(file)
    return chain
  }
  for (const thread of ['server/import-review/reviewEvidenceWorker.mjs', 'server/paper-dictionary/otterWriterWorker.mjs', 'server/search/passageLocateWorker.mjs']) {
    assert.deepEqual(importPath(thread), [], `${thread} loads the whole Canonical projection when it starts; import the small module it needs (shared/analysis/passageParagraphs.mjs for paragraph joins)`)
  }
  assert.notDeepEqual(importPath('shared/analysis/joinedPassage.mjs'), [], 'the walk still finds the projection where it is imported')
  pass('the threads started on demand do not load the Canonical projection')
}

// ---- fixture: one finalized Candidate with frozen products ----
const root = mkdtempSync(path.join(tmpdir(), 'eqb-review-evidence-'))
const services = []
const run = (file, use) => {
  const db = new DatabaseSync(file)
  try { return use(db) } finally { db.close() }
}
const rendererBuildId = 'fixture-original-renderer'
try {
  await reviewBuildIdentityProvider().ready()
  const base = path.join(root, 'base')
  const fixture = await reviewEvidenceFixture({ directory: root, output: base, paperId: 'paper-review-evidence', rendererBuildId })
  const { revision, approval, manifest } = fixture
  const { paperId, id } = revision
  const requestId = 'publication-request-00000000-0000-4000-8000-000000000681'
  fixture.store.registerPublicationRequest(paperId, { revisionId: id, requestId, secretHash: `sha256:${'a'.repeat(64)}` }, 'agent')

  let copies = 0
  /** A store of its own on a copy of the fixture. `state`: 'approved' or 'awaiting'. */
  function copy({ state = 'approved', sealed = true, damage = () => {}, evidence = service => service } = {}) {
    const output = path.join(root, `copy-${++copies}`)
    cpSync(base, output, { recursive: true })
    const dbPath = path.join(output, 'review.sqlite')
    const directory = path.join(output, 'files', id)
    if (!sealed) run(dbPath, db => db.exec('UPDATE import_review_product_previews SET sealed_publication_manifest_digest = NULL'))
    if (state === 'awaiting') {
      run(dbPath, db => db.exec("UPDATE import_review_revisions SET state='awaiting_review', approval_receipt_json=NULL; DELETE FROM import_review_publication_requests"))
    }
    damage({ dbPath, directory })
    const service = createReviewEvidenceService({ dbPath, restartDelaysMs: [10, 10, 10, 10], logger: { warn() {} } })
    services.push(service)
    const store = createImportReviewStore({ dbPath, filesRoot: path.join(output, 'files'), rendererBuildId, reviewEvidence: evidence(service, { dbPath, directory }) })
    return { store, service, dbPath, directory, output }
  }
  const input = { bundleDigest: revision.bundleDigest, ...(manifest.importProfile ? {
    approvalScope: manifest.analysisDigest ? 'layout_and_analysis' : 'layout_only' } : {}) }

  // ---- 2. same verdicts ----
  const volatile = new Set(['approvalId', 'createdAt', 'expiresAt', 'approvedAt', 'id', 'acquiredAt', 'grantedAt', 'updatedAt', 'checkedAt', 'metrics', 'missingFiles', 'playbackReviewedAt'])
  const stable = value => JSON.parse(JSON.stringify(value ?? null, (key, item) => volatile.has(key) ? undefined : item))
  async function verdict(action) {
    try { return { value: stable(await action()) } } catch (error) {
      return { error: { message: error.message, code: error.code, status: error.status, reasonCode: error.reasonCode } }
    }
  }
  const newRequest = { revisionId: id, requestId: 'publication-request-00000000-0000-4000-8000-000000000682', secretHash: `sha256:${'b'.repeat(64)}` }
  const OPERATIONS = {
    approve: { state: 'awaiting', inPlace: store => store.approveRevision(paperId, id, input, 'owner'), offThread: store => store.approveRevisionAsync(paperId, id, input, 'owner') },
    guard: { inPlace: store => store.acquireShippingGuard(paperId, approval, 'ship'), offThread: store => store.acquireShippingGuardAsync(paperId, approval, 'ship') },
    grant: { inPlace: store => store.grantPublicationRequest(requestId, 'owner'), offThread: store => store.grantPublicationRequestAsync(requestId, 'owner') },
    request: { inPlace: store => store.registerPublicationRequest(paperId, newRequest, 'agent'), offThread: store => store.registerPublicationRequestAsync(paperId, newRequest, 'agent') },
    register: { inPlace: store => store.createRevision(manifest).created, offThread: async store => (await store.createRevisionUpload(manifest)).created },
    preview: { inPlace: store => store.productPreviewForRevision(id), offThread: store => store.productPreviewForRevisionAsync(id) },
    'finalize again': { inPlace: store => store.finalizeRevision(id), offThread: store => store.finalizeUploadedRevision(id) },
    'live projection': { inPlace: store => { store.projectionForRevision(id); return 'read' }, offThread: async store => { await store.revisionTaskSource(id); return 'read' } },
  }
  const sql = text => ({ dbPath }) => run(dbPath, db => db.exec(text))
  const firstFile = manifest.files.find(file => file.path.endsWith('.pdf'))?.path ?? manifest.files[0].path
  const flip = file => {
    const bytes = readFileSync(file)
    bytes[bytes.length - 1] ^= 1
    writeFileSync(file, bytes)
  }
  const DAMAGE = {
    none: () => {},
    'subject byte': sql("UPDATE review_subject SET subject_json = replace(subject_json, 'sha256:0', 'sha256:1') || ' '; UPDATE review_subject SET subject_json = json_set(subject_json, '$.subjectVersion', 'other')"),
    'subject digest column': sql(`UPDATE review_subject SET consumer_digest = 'sha256:${'0'.repeat(64)}'`),
    'subject bundle column': sql(`UPDATE review_subject SET bundle_digest = 'sha256:${'0'.repeat(64)}'`),
    'no subject row': sql('DELETE FROM review_subject'),
    'preview byte': sql("UPDATE import_review_product_previews SET payload_json = json_set(payload_json, '$.changed', 1)"),
    'preview digest column': sql(`UPDATE import_review_product_previews SET payload_digest = 'sha256:${'0'.repeat(64)}'`),
    'no preview row': sql('DELETE FROM import_review_product_previews'),
    'file byte': ({ directory }) => flip(path.join(directory, firstFile)),
    'no file': ({ directory }) => unlinkSync(path.join(directory, firstFile)),
    'superseded state': sql("UPDATE import_review_revisions SET state = 'superseded'"),
  }
  let compared = 0, refused = 0
  for (const sealed of [true, false]) {
    for (const [name, damage] of Object.entries(DAMAGE)) {
      for (const [operation, { state, inPlace, offThread }] of Object.entries(OPERATIONS)) {
        const left = copy({ sealed, state, damage }), right = copy({ sealed, state, damage })
        const expected = await verdict(() => inPlace(left.store))
        const actual = await verdict(() => offThread(right.store))
        const label = `${operation}, ${sealed ? 'sealed' : 'unsealed'}, ${name}`
        assert.deepEqual(actual, expected, label)
        if (name === 'none') assert.equal(expected.error, undefined, `${label}: ${JSON.stringify(expected.error)}`)
        // Both ways share their code, so what a damaged subject must refuse is also said outright.
        if (name === 'subject byte' && sealed) assert.equal(expected.error?.code, 'BASELINE_UNTRUSTED', label)
        compared++
        if (expected.error) refused++
        await Promise.all([left.service.stop(), right.service.stop()])
        rmSync(left.output, { recursive: true, force: true })
        rmSync(right.output, { recursive: true, force: true })
      }
    }
  }
  assert(refused > compared / 4, `the damage must be refused somewhere: ${refused} of ${compared}`)
  pass(`${compared} operations give the same result or error on and off the main thread (${refused} refused)`)

  // ---- 3. the main thread parses neither cell ----
  {
    const { store, dbPath } = copy()
    const awaiting = copy({ state: 'awaiting' })
    const big = run(dbPath, db => new Set([...db.prepare('SELECT subject_json v FROM review_subject').all(),
      ...db.prepare('SELECT payload_json v FROM import_review_product_previews').all()].map(row => row.v)))
    assert.equal(big.size, 2)
    const parse = JSON.parse
    let parsed = 0
    JSON.parse = (text, ...rest) => { if (big.has(text)) parsed++; return parse(text, ...rest) }
    try {
      await store.productPreviewForRevisionAsync(id, { view: 'none' })
      await store.revisionTaskSource(id)
      await store.createRevisionUpload(manifest)
      await store.finalizeUploadedRevision(id)
      await store.agentPaperAssetForRevision(id)
      await store.grantPublicationRequestAsync(requestId, 'owner')
      await store.acquireShippingGuardAsync(paperId, approval, 'ship')
      await awaiting.store.approveRevisionAsync(paperId, id, input, 'owner')
      store.paperDetail(paperId, { includeProjection: false })
      store.compatibilityForRevision(id)
      assert.equal(parsed, 0, 'a stored cell was parsed on the main thread')
      await store.productPreviewForRevisionAsync(id)
      assert.equal(parsed, 1, 'the whole preview is parsed once, for its reader')
    } finally { JSON.parse = parse }
    pass('the main thread parses no stored evidence for checks, status or writes')
  }

  // ---- 4. things that happen while a write is being checked ----
  const logs = []
  const stopCapture = captureLogLines(line => { if (String(line).includes('review-evidence-sync')) logs.push(line) })
  /** The evidence service with `meanwhile(context, n)` run during its nth check. */
  const during = meanwhile => {
    const calls = { n: 0 }
    return { calls, evidence: (service, context) => ({ ...service, async check(...args) {
      const answer = await service.check(...args)
      await meanwhile({ ...context, service }, ++calls.n)
      return answer
    } }) }
  }
  const touch = ({ dbPath }) => run(dbPath, db => db.exec('UPDATE import_review_papers SET discussion_thread_id = hex(randomblob(8))'))
  const approve = store => store.approveRevisionAsync(paperId, id, input, 'owner')
  const isApproved = store => store.getRevision(id).state === 'approved'
  {
    const { calls, evidence } = during((context, n) => { if (n === 1) touch(context) })
    const { store } = copy({ state: 'awaiting', evidence })
    await approve(store)
    assert(isApproved(store))
    assert.equal(calls.n, 2, 'another commit during the check: checked again')
    assert.equal(logs.length, 0)
  }
  {
    const { calls, evidence } = during(touch)
    const { store } = copy({ state: 'awaiting', evidence })
    await approve(store)
    assert(isApproved(store))
    assert.equal(calls.n, 3)
    assert.equal(logs.length, 1, 'the in-place fallback is logged')
  }
  {
    const { evidence } = during((context, n) => { if (n === 1) DAMAGE['subject byte'](context) })
    const { store } = copy({ state: 'awaiting', evidence })
    await assert.rejects(approve(store), { code: 'BASELINE_UNTRUSTED' })
    assert(!isApproved(store))
  }
  pass('commits by another connection during the check are seen: checked again, three times at most, then in place and logged')
  {
    const swap = ({ directory }) => {
      const file = path.join(directory, firstFile)
      const { atime, mtime } = statSync(file)
      flip(file)
      utimesSync(file, atime, mtime)
    }
    const { evidence } = during((context, n) => { if (n === 1) swap(context) })
    const { store } = copy({ state: 'awaiting', evidence })
    const damaged = copy({ state: 'awaiting', damage: DAMAGE['file byte'] })
    const expected = await verdict(() => damaged.store.approveRevision(paperId, id, input, 'owner'))
    assert(expected.error)
    assert.deepEqual(await verdict(() => approve(store)), expected, 'same size, same mtime, other bytes')
    assert(!isApproved(store))
  }
  {
    const { calls, evidence } = during(({ directory }) => {
      const file = path.join(directory, firstFile)
      writeFileSync(file, readFileSync(file))
    })
    const { store } = copy({ state: 'awaiting', evidence })
    await assert.rejects(approve(store), { code: 'IMPORT_REVIEW_FILES_CHANGING', status: 503 })
    assert.equal(calls.n, 3)
    assert(!isApproved(store))
    assert.equal(logs.length, 1, 'files are never hashed in the transaction')
  }
  pass('a file swapped after its digest, with size and mtime kept, is hashed again; one that keeps changing is a 503')
  {
    const { store, service } = copy({ state: 'awaiting' })
    const pending = approve(store)
    const failed = assert.rejects(pending, { status: 503 })
    // Killed as soon as the check is under way.
    while (service.state().pending === 0) await new Promise(resolve => setTimeout(resolve, 1))
    await service.terminateForTest()
    await failed
    assert(!isApproved(store))
    await new Promise(resolve => setTimeout(resolve, 100))
    await approve(store)
    assert(isApproved(store), 'the thread is back')
    const { store: agent, service: agentService } = copy()
    const read = assert.rejects(agent.productPreviewForRevisionAsync(id), { status: 503 })
    while (agentService.state().pending === 0) await new Promise(resolve => setTimeout(resolve, 1))
    await agentService.terminateForTest()
    await read
  }
  pass('a thread killed during the check is a 503, writes nothing, and the next try succeeds')
  {
    let leaseRefused = 0
    const { evidence } = during(({ directory }) => {
      try { tryRevisionFinalization(directory)() } catch { leaseRefused++ }
    })
    const { store, directory } = copy({ state: 'awaiting', evidence })
    const release = await acquireRevisionUpload(directory)
    let settled = false
    const pending = approve(store).finally(() => { settled = true })
    await new Promise(resolve => setTimeout(resolve, 300))
    assert.equal(settled, false, 'an approval waits for the upload lease')
    release()
    const [, again, registered] = await Promise.all([pending, store.finalizeUploadedRevision(id), store.createRevisionUpload(manifest)])
    assert(isApproved(store))
    assert.equal(again.id, id)
    assert.equal(registered.created, false)
    assert.equal(leaseRefused > 0, true, 'the lease is held from the digests to the commit')
  }
  {
    // Taking a permission back needs no evidence: a request whose sealed subject is damaged can still be revoked.
    const { store } = copy({ damage: DAMAGE['subject byte'] })
    assert.equal(store.revokePublicationRequest(requestId, 'owner').state, 'revoked')
  }
  stopCapture()
  pass('an approval, a finalize and a re-registration at once: each waits its turn and all agree')

  if (process.argv.includes('--measure')) {
    const extra = 'products/extra-large.bin'
    const bytes = Buffer.concat(Array.from({ length: 160 }, () => randomBytes(1024 ** 2)))
    const enlarge = ({ dbPath, directory }) => {
      writeFileSync(path.join(directory, extra), bytes)
      addReviewFile(dbPath, id, { path: extra, sha256: sha256(bytes), byteLength: bytes.length })
      enlargeReviewEvidence(dbPath, id)
    }
    const exec = DatabaseSync.prototype.exec
    let begun = 0, lockedMs = 0
    DatabaseSync.prototype.exec = function (text) {
      const result = exec.call(this, text)
      if (text === 'BEGIN IMMEDIATE') begun = performance.now()
      if (text === 'COMMIT' && begun) { lockedMs = performance.now() - begun; begun = 0 }
      return result
    }
    async function stall(action) {
      let longest = 0, last = performance.now()
      const tick = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now }
      const timer = setInterval(tick, 1)
      await new Promise(resolve => setTimeout(resolve, 20))
      longest = lockedMs = 0
      const started = performance.now()
      await action()
      const ms = performance.now() - started
      await new Promise(resolve => setTimeout(resolve, 5))
      tick()
      clearInterval(timer)
      return `stall ${longest.toFixed(0)} ms, total ${ms.toFixed(0)} ms${lockedMs ? `, write lock ${lockedMs.toFixed(1)} ms` : ''}`
    }
    const measured = { ...OPERATIONS,
      'agent paper': { offThread: store => store.agentPaperAssetForRevision(id) },
      'status page': { offThread: store => store.paperDetail(paperId, { includeProjection: false }) } }
    for (const [operation, { state, inPlace, offThread }] of Object.entries(measured)) {
      const made = copy({ state, damage: enlarge })
      console.log(`MEASURED ${operation}, off thread, first: ${await stall(() => offThread(made.store))}`)
      // A second approval, guard or grant would be another operation: repeat reads only.
      if (!['approve', 'guard', 'grant'].includes(operation)) console.log(`MEASURED ${operation}, off thread, again: ${await stall(() => offThread(made.store))}`)
      if (inPlace) {
        const old = copy({ state, damage: enlarge })
        console.log(`MEASURED ${operation}, in place: ${await stall(async () => inPlace(old.store))}`)
        rmSync(old.output, { recursive: true, force: true })
      }
      await made.service.stop()
      rmSync(made.output, { recursive: true, force: true })
    }
    DatabaseSync.prototype.exec = exec
  }
  console.log(`PASS review evidence off the main thread: ${checks} checks`)
} finally {
  await Promise.all(services.map(service => service.stop()))
  rmSync(root, { recursive: true, force: true })
}
