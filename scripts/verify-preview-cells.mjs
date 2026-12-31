#!/usr/bin/env node
// BUB-692: Review status, the paper list and the publication gates read small cells only, on a database with
// production's column order. What this stops:
//  - a query that reaches a column behind the 5 MB payload again (read bytes are counted, not milliseconds: they do not
//    depend on the disk). A new database has another column order, so other checks cannot see it;
//  - the whole-database backfill count back on the main thread, or counted again for every status;
//  - a request that fails because the index is not there, or was dropped a moment ago;
//  - the index built at startup, or a building that holds the write lock past its limit.
// Usage: node scripts/verify-preview-cells.mjs [--measure]
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createImportReviewStore } from '../server/import-review/importReviewStore.mjs'
import { PREVIEW_CELLS_INDEX, readPreviewCells } from '../server/import-review/previewCells.mjs'
import { PREVIEW_CELLS_INDEX_SQL } from '../server/import-review/reviewCompatibilitySchema.mjs'
import { createReviewEvidenceService } from '../server/import-review/reviewEvidenceService.mjs'
import { createReviewSubjectBackfillStatusReader, readReviewSubjectBackfillStatus } from '../server/import-review/reviewSubjectBackfillStatus.mjs'
import { reviewBuildIdentityProvider } from '../server/import-review/reviewBuildIdentity.mjs'
import { enlargeReviewEvidence, reviewEvidenceFixture } from './lib/reviewEvidenceFixture.mjs'

const repository = path.resolve(import.meta.dirname, '..')
const MEGABYTES = 5 // the largest payload in production
// One payload is 5 MB; everything these calls need is far below. Between the two, nearer to what they need.
const LIMIT_KB = 1500
const root = mkdtempSync(path.join(tmpdir(), 'eqb-preview-cells-'))
const services = []
const pass = label => console.log(`PASS ${label}`)
const run = (file, use) => {
  const db = new DatabaseSync(file)
  try { return use(db) } finally { db.close() }
}
/** KB the main thread asked the system for: the thread's own counter, without the evidence thread's reads. */
const mainReadKb = () => Number(/rchar: (\d+)/u.exec(readFileSync(`/proc/self/task/${process.pid}/io`, 'utf8'))[1]) / 1024
const hasIndex = file => run(file, db => Boolean(db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(PREVIEW_CELLS_INDEX)))

/** Production's table: the sealed digest was added after the payload, and nothing built the index. */
function productionOrder(file) {
  run(file, db => {
    db.exec(`PRAGMA foreign_keys = OFF; PRAGMA journal_mode = WAL; BEGIN;
      ALTER TABLE import_review_product_previews RENAME TO previews_before;
      CREATE TABLE import_review_product_previews (
        revision_id TEXT PRIMARY KEY REFERENCES import_review_revisions(id) ON DELETE CASCADE,
        bundle_digest TEXT NOT NULL, renderer_build_id TEXT NOT NULL, payload_digest TEXT NOT NULL, payload_json TEXT NOT NULL);
      ALTER TABLE import_review_product_previews ADD COLUMN sealed_publication_manifest_digest TEXT;
      INSERT INTO import_review_product_previews (revision_id, bundle_digest, renderer_build_id, payload_digest, payload_json, sealed_publication_manifest_digest)
        SELECT revision_id, bundle_digest, renderer_build_id, payload_digest, payload_json, sealed_publication_manifest_digest FROM previews_before;
      DROP TABLE previews_before; COMMIT; PRAGMA wal_checkpoint(TRUNCATE)`)
  })
  assert.equal(hasIndex(file), false)
}

try {
  // ---- static: who names the column, who builds the index ----
  for (const file of readdirSync(path.join(repository, 'server'), { recursive: true })) {
    if (!file.endsWith('.mjs') || file.endsWith('.test.mjs') || path.basename(file) === 'previewCells.mjs') continue
    const text = readFileSync(path.join(repository, 'server', file), 'utf8')
    for (const [query] of text.matchAll(/`[^`]*`|'[^'\n]*'|"[^"\n]*"/gu)) {
      if (!/\bSELECT\b[^]*\bimport_review_product_previews\b/u.test(query)) continue
      if (path.basename(file) === 'importOpsPrune.mjs') continue // reads every payload whole, in its own process
      assert.doesNotMatch(query, /sealed_publication_manifest_digest/u, `${file} reads the sealed digest from the table: use previewCells.mjs\n${query}`)
    }
    if (!['importReviewStore.mjs', 'reviewCompatibilitySchema.mjs'].includes(path.basename(file))) assert.ok(!text.includes('PREVIEW_CELLS_INDEX_SQL'), `${file} must not build the index`)
  }

  await reviewBuildIdentityProvider().ready()
  const base = path.join(root, 'base'), paperId = 'paper-preview-cells'
  const rendererBuildId = 'fixture-original-renderer'
  const { revision, approval, manifest, store: first } = await reviewEvidenceFixture({ directory: path.join(root, 'input'), output: base, paperId, currentRendererBuildId: rendererBuildId })
  const id = revision.id
  const requestId = 'publication-request-00000000-0000-4000-8000-000000000692'
  first.registerPublicationRequest(paperId, { revisionId: id, requestId, secretHash: `sha256:${'a'.repeat(64)}` }, 'agent')
  assert.equal(hasIndex(path.join(base, 'review.sqlite')), true, 'a new database gets the index with its table')
  enlargeReviewEvidence(path.join(base, 'review.sqlite'), id, MEGABYTES)
  productionOrder(path.join(base, 'review.sqlite'))

  let copies = 0
  const copy = ({ indexed = false, awaiting = false } = {}) => {
    const output = path.join(root, `copy-${++copies}`)
    cpSync(base, output, { recursive: true })
    const dbPath = path.join(output, 'review.sqlite')
    if (indexed) run(dbPath, db => db.exec(PREVIEW_CELLS_INDEX_SQL))
    if (awaiting) run(dbPath, db => db.exec("UPDATE import_review_revisions SET state = 'awaiting_review', approval_receipt_json = NULL; DELETE FROM import_review_publication_requests"))
    const service = createReviewEvidenceService({ dbPath, restartDelaysMs: [10, 10, 10, 10], logger: { warn() {} } })
    services.push(service)
    return { dbPath, service, store: createImportReviewStore({ dbPath, filesRoot: path.join(output, 'files'), rendererBuildId, reviewEvidence: service }) }
  }
  const stable = value => JSON.parse(JSON.stringify(value))

  // ---- bytes, with and without the index ----
  const { dbPath, store, service } = copy()
  store.listPapers()
  assert.equal(hasIndex(dbPath), false, 'opening an existing database does not build it')
  run(dbPath, db => assert.equal(db.prepare('SELECT sealed_publication_manifest_digest IS NOT NULL AS sealed FROM import_review_product_previews').get().sealed, 1))
  const READS = {
    status: () => store.agentPaperStatusAsync(paperId),
    'paper list': () => store.listPapers(),
    summary: () => store.compatibilityForRevision(id),
    'sealed commitment': () => store.sealedPublicationCommitmentForRevision(id),
  }
  const measured = async () => {
    const result = {}
    for (const [name, read] of Object.entries(READS)) {
      await read()
      const before = mainReadKb(), value = await read()
      result[name] = { kb: Math.round(mainReadKb() - before), value: stable(value) }
    }
    return result
  }
  const without = await measured()
  assert.ok(without['paper list'].kb > MEGABYTES * 1000, `the fixture must show the problem without the index: ${without['paper list'].kb} KB`)
  run(dbPath, db => db.exec(PREVIEW_CELLS_INDEX_SQL))
  const withIndex = await measured()
  for (const [name, { kb, value }] of Object.entries(withIndex)) {
    assert.deepEqual(value, without[name].value, `${name}: same answer with the index`)
    assert.ok(kb < LIMIT_KB, `${name} reads ${kb} KB on the main thread (limit ${LIMIT_KB}): a column behind a payload?`)
  }
  assert.equal(withIndex.status.value.compatibility.reasonCode, 'SEALED_PUBLICATION')
  pass(`main-thread KB read, without → with the index: ${Object.keys(READS).map(name => `${name} ${without[name].kb} → ${withIndex[name].kb}`).join(', ')}`)

  // The gates write, so each has a copy of its own. Both 5 MB cells, the preview and the review subject, stay unread.
  const input = { bundleDigest: revision.bundleDigest, ...(manifest.importProfile ? {
    approvalScope: manifest.analysisDigest ? 'layout_and_analysis' : 'layout_only' } : {}) }
  const GATES = {
    approve: [{ awaiting: true }, gate => gate.approveRevisionAsync(paperId, id, input, 'owner')],
    'shipping guard': [{}, gate => gate.acquireShippingGuardAsync(paperId, approval, 'ship')],
    grant: [{}, gate => gate.grantPublicationRequestAsync(requestId, 'owner')],
    register: [{}, gate => gate.registerPublicationRequestAsync(paperId, { revisionId: id,
      requestId: requestId.replace(/692$/u, '693'), secretHash: `sha256:${'b'.repeat(64)}` }, 'agent')],
  }
  const gateKb = {}
  for (const [name, [options, act]] of Object.entries(GATES)) {
    for (const indexed of [false, true]) {
      const gate = copy({ ...options, indexed }).store
      gate.compatibilityForRevision(id)
      const before = mainReadKb()
      await act(gate)
      gateKb[name] = [...gateKb[name] ?? [], Math.round(mainReadKb() - before)]
    }
    assert.ok(gateKb[name][1] < LIMIT_KB, `${name} reads ${gateKb[name][1]} KB on the main thread (limit ${LIMIT_KB}): a column behind a big cell?`)
  }
  pass(`gates, main-thread KB read, without → with the index: ${Object.entries(gateKb).map(([name, kb]) => `${name} ${kb.join(' → ')}`).join(', ')}`)

  run(dbPath, db => db.exec(`DROP INDEX ${PREVIEW_CELLS_INDEX}`))
  for (const [name, read] of Object.entries(READS)) assert.deepEqual(stable(await read()), without[name].value, `${name}: the index dropped while running`)
  assert.throws(() => run(dbPath, db => readPreviewCells(source => db.prepare(`SELECT v.missing FROM ${source}`).get())), /no such column/u)
  pass('the index dropped while running: every answer stays')

  // ---- the whole-database count ----
  const inPlace = run(dbPath, db => readReviewSubjectBackfillStatus(db, id))
  assert.deepEqual(stable(await service.subjectBackfillStatus(id)), stable(inPlace))
  assert.deepEqual(stable((await store.agentPaperStatusAsync(paperId)).subjectBackfill), stable(inPlace))
  {
    const reading = new DatabaseSync(dbPath, { readOnly: true })
    let counts = 0, clock = 0
    const counted = new Proxy(reading, { get(target, name) {
      if (name === 'prepare') return sql => { if (sql.includes('AS MATERIALIZED')) counts++; return target.prepare(sql) }
      const value = Reflect.get(target, name)
      return typeof value === 'function' ? value.bind(target) : value
    } })
    const read = createReviewSubjectBackfillStatusReader(counted, { maxAgeMs: 30_000, now: () => clock })
    const commit = () => run(dbPath, db => db.exec('UPDATE import_review_papers SET discussion_thread_id = hex(randomblob(8))'))
    read(id); clock = 1e6; read(id)
    assert.equal(counts, 1, 'nothing committed: not counted again')
    commit(); read(id)
    assert.equal(counts, 2, 'committed since: counted again')
    clock += 29_000; commit(); read(id)
    assert.equal(counts, 2, 'at most every 30 s while uploads keep committing')
    run(dbPath, db => db.prepare(`INSERT INTO review_subject_backfill (revision_id, input_token, outcome, reason_code, checked_at)
      VALUES (?, 'token', 'skipped', 'SEALED_FILE_CHANGED', '2026-12-24T00:00:00.000Z')`).run(id))
    assert.equal(read(id).revision.reasonCode, 'SEALED_FILE_CHANGED', "the revision's own outcome is always fresh")
    assert.equal(counts, 2)
    clock += 2000
    assert.deepEqual(stable(read(id)), stable(run(dbPath, db => readReviewSubjectBackfillStatus(db, id))))
    assert.equal(counts, 3)
    reading.close()
  }
  const down = createImportReviewStore({ dbPath, filesRoot: path.join(path.dirname(dbPath), 'files'), rendererBuildId, reviewEvidence: { subjectBackfillStatus: () =>
    Promise.reject(Object.assign(new Error('down'), { code: 'IMPORT_REVIEW_EVIDENCE_DOWN', status: 503 })) } })
  const downStatus = await down.agentPaperStatusAsync(paperId)
  assert.equal(downStatus.subjectBackfill, null)
  assert.equal(downStatus.latestRevisionId, id, 'the thread down takes the diagnostics away, not the status')
  const slow = createImportReviewStore({ dbPath, filesRoot: path.join(path.dirname(dbPath), 'files'), rendererBuildId,
    reviewEvidence: { subjectBackfillStatus: () => new Promise(() => {}) } })
  assert.equal((await slow.agentPaperStatusAsync(paperId)).subjectBackfill, null, 'a thread that does not answer holds the status 3 s at most')
  pass('the whole-database count runs in the thread, once per change and 30 s; the thread down leaves the status')

  // ---- the building ----
  {
    const script = (option, env = {}) => spawnSync(process.execPath, [path.join(repository, 'scripts/build-preview-cells-index.mjs'), ...option ? [option] : []],
      { encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1', QUESTION_BANK_IMPORT_OPS_DB: dbPath, ...env } })
    assert.equal(JSON.parse(script().stdout).exists, false, 'no option: reads only')
    run(dbPath, db => db.prepare("UPDATE import_review_revisions SET state = 'uploading', finalized_at = NULL, updated_at = ?").run(new Date().toISOString()))
    const refused = script('--apply')
    assert.equal(refused.status, 3)
    assert.match(refused.stderr, /uploads started within the hour/u)
    run(dbPath, db => db.prepare("UPDATE import_review_revisions SET state = ?, finalized_at = ?, updated_at = ?").run(revision.state, revision.finalizedAt, revision.updatedAt))
    const killed = script('--apply', { EQB_INDEX_HOLD_MS_FOR_TEST: '20000', EQB_INDEX_LOCK_LIMIT_MS_FOR_TEST: '300' })
    assert.equal(killed.status, 4, killed.stderr)
    assert.equal(hasIndex(dbPath), false, 'killed at the limit: nothing is left')
    run(dbPath, db => {
      db.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE; UPDATE import_review_papers SET discussion_thread_id = 'after'; COMMIT")
      assert.equal(Object.values(db.prepare('PRAGMA integrity_check').get())[0], 'ok')
    })
    {
      // The script itself killed (a tool's timeout, out of memory): the building still ends at its limit.
      const parent = spawn(process.execPath, [path.join(repository, 'scripts/build-preview-cells-index.mjs'), '--apply'], { stdio: 'ignore',
        env: { ...process.env, QUESTION_BANK_IMPORT_OPS_DB: dbPath, EQB_INDEX_HOLD_MS_FOR_TEST: '20000', EQB_INDEX_LOCK_LIMIT_MS_FOR_TEST: '1500' } })
      const locked = () => run(dbPath, db => { try { db.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE; ROLLBACK'); return false } catch { return true } })
      const until = async (wanted, limitMs) => {
        for (const end = Date.now() + limitMs; Date.now() < end;) { if (locked() === wanted) return true; await new Promise(resolve => setTimeout(resolve, 20)) }
        return false
      }
      assert.ok(await until(true, 10_000), 'the building took the lock')
      parent.kill('SIGKILL')
      await once(parent, 'exit')
      assert.ok(await until(false, 4000), 'the lock is free at the limit without the parent')
      assert.equal(hasIndex(dbPath), false)
    }
    const built = JSON.parse(script('--apply').stdout)
    assert.equal(built.exists, true)
    assert.equal(built.sameAsTable, true)
    assert.equal(built.compared, 1)
    assert.ok(Number.isInteger(built.lockedMs) && built.indexKb > 0)
    assert.equal(JSON.parse(script('--drop').stdout).exists, false)
    pass('the building: refuses while work is under way, is killed at its lock limit without a trace, checks its values, can be taken back')
  }

  if (process.argv.includes('--measure')) {
    const { store: measuredStore, dbPath: file } = copy()
    const grown = 1200
    run(file, db => db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${grown})
      INSERT INTO import_review_papers (paper_id, paper_name, latest_revision_id, created_at, updated_at) SELECT 'more-' || i, 'x', NULL, '', '' FROM n`))
    const timed = async action => { const started = performance.now(); await action(); return Math.round(performance.now() - started) }
    const view = () => measuredStore.productPreviewForRevisionAsync(id, { view: 'none' })
    await view()
    const alone = [], together = []
    for (let i = 0; i < 9; i++) {
      alone.push(await timed(view))
      run(file, db => db.exec('UPDATE import_review_papers SET discussion_thread_id = hex(randomblob(8))'))
      const status = measuredStore.agentPaperStatusAsync(paperId)
      together.push(await timed(view))
      await status
    }
    const middle = values => values.sort((a, b) => a - b)[4]
    console.log(`MEASURED evidence check alone ${middle(alone)} ms, right behind a status ${middle(together)} ms`)
  }
} finally {
  await Promise.all(services.map(service => service.stop()))
  rmSync(root, { recursive: true, force: true })
}
