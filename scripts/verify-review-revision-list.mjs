#!/usr/bin/env node
// BUB-554: the Review status of a paper is read without the full text of its OCR confirmations.
// What this stops:
//  - a list of revisions that carries the confirmed lines and the correction report again (up to 3.5 MB a paper,
//    2.8 s on the main thread), or that lost any other field old local scripts read;
//  - the query and the index drifting apart, so SQLite reads every receipt again without anyone noticing;
//  - the index being built at startup or in a request (it holds the write lock for seconds).
// Usage: node scripts/verify-review-revision-list.mjs
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { createImportReviewStore } from '../server/import-review/importReviewStore.mjs'
import { revisionListRows } from '../server/import-review/revisionListRows.mjs'
import { planReviewListIndex, REVISION_LIST_INDEX, reviewListQueryPlan } from './build-review-list-index.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// A statement that takes the receipt of revisions chosen by their paper alone.
const READS = /SELECT\b[^`;]*?\bFROM\s+import_review_revisions\b[^`;']*/gu
const wholePaper = query => /(?:^SELECT\s+|[\s,.])\*|approval_receipt_json/u.test(query.slice(0, query.search(/\bFROM\b/u)))
  && /\bpaper_id\s*=\s*\?/u.test(query) && !/(?<!\w)id\s*=\s*\?|bundle_digest\s*=\s*\?/u.test(query)
for (const [query, expected] of [
  ['SELECT * FROM import_review_revisions WHERE paper_id = ?', true],
  ['SELECT r.* FROM import_review_revisions r JOIN import_review_papers p ON 1 WHERE r.state = 1 AND r.paper_id = ?', true],
  ['SELECT id, approval_receipt_json FROM import_review_revisions WHERE state = 1 AND paper_id=?', true],
  ['SELECT id, state FROM import_review_revisions WHERE paper_id = ?', false],
  ['SELECT * FROM import_review_revisions WHERE id=? AND paper_id=?', false],
]) assert.equal([...query.matchAll(READS)].some(([text]) => wholePaper(text)), expected, query)
const temp = mkdtempSync(path.join(tmpdir(), 'eqb-review-list-'))
try {
  const file = path.join(temp, 'ops.sqlite')
  mkdirSync(path.join(temp, 'files'))
  const store = createImportReviewStore({ dbPath: file, filesRoot: path.join(temp, 'files'), rendererBuildId: 'renderer-list-check' })
  store.listPapers() // makes the schema
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL') // as in production
  const LINE = '学生确认过的一行 "quoted" \\ confirmed line'
  const receipts = {
    ocr: { schemaVersion: 'web-import-ocr-review-confirmation-v1', confirmationId: 'c-1', revisionId: 'x', reviewerKind: 'import_agent', approvedAt: 1.5,
      candidateReportRequired: true, sourceSetDigest: 'sha256:s', confirmation: { confirmed: true, paperId: 'p', documents: [{ documentId: 'q', pages: Array.from({ length: 400 }, (_, page) => ({ page, text: LINE.repeat(40) })) }] },
      correctionReport: { schemaVersion: 'r-v2', sourceSetDigest: 'sha256:s', entries: Array.from({ length: 2000 }, (_, i) => ({ itemId: `i${i}`, before: LINE, after: LINE })) } },
    ownerOcr: { schemaVersion: 'web-import-ocr-review-confirmation-v1', confirmationId: 'c-2', confirmation: { confirmed: true, documents: [] } },
    candidate: { schemaVersion: 'web-import-review-approval-v1', approvalId: 'approval-1', bundleDigest: 'sha256:b', 中文: ['é', null, 1e21, true] },
    none: null,
  }
  const kinds = ['ocr', 'ownerOcr', 'candidate', 'none', 'ocr', 'none']
  db.prepare('INSERT INTO import_review_papers VALUES (?, ?, ?, ?, ?, NULL)').run('paper-list-a', 'A', 'rev-5', 't0', 't1')
  db.prepare('INSERT INTO import_review_papers VALUES (?, ?, ?, ?, ?, NULL)').run('paper-list-b', 'B', null, 't0', 't1')
  const insert = db.prepare(`INSERT INTO import_review_revisions (id, paper_id, revision_number, state, source_digest, candidate_digest, visible_structure_digest,
    bundle_digest, producer_build_id, renderer_build_id, manifest_json, approval_receipt_json, created_at, finalized_at, updated_at, void_receipt_json)
    VALUES (?, ?, ?, ?, 's', 'c', 'v', ?, 'p', ?, ?, ?, 't0', ?, ?, ?)`)
  kinds.forEach((kind, at) => insert.run(`rev-${at}`, 'paper-list-a', at + 1, at === 5 ? 'approved' : 'superseded', `b${at}`, at % 2 ? 'r' : null,
    JSON.stringify({ schemaVersion: /ocr/iu.test(kind) ? 'web-import-ocr-review-bundle-v1' : 'web-import-review-bundle-v3', paperId: 'paper-list-a', files: [] }),
    receipts[kind] && JSON.stringify(receipts[kind]), at === 3 ? null : 't2', `u${at}`, at === 3 ? JSON.stringify({ reason: 'gave up' }) : null))

  // The same rows as SELECT *, minus exactly the two lists.
  const expected = () => db.prepare('SELECT * FROM import_review_revisions WHERE paper_id = ? ORDER BY revision_number DESC').all('paper-list-a').map(row => {
    const receipt = JSON.parse(row.approval_receipt_json)
    delete receipt?.confirmation?.documents
    delete receipt?.correctionReport?.entries
    return { ...row, approval_receipt_json: receipt }
  })
  const listed = () => revisionListRows(db, 'paper-list-a').map(row => ({ ...row, approval_receipt_json: JSON.parse(row.approval_receipt_json) }))
  assert.deepEqual(listed(), expected(), 'without the index')
  assert.deepEqual(revisionListRows(db, 'paper-list-b'), [])
  assert.doesNotMatch(reviewListQueryPlan(db), /COVERING/u)
  assert.equal(planReviewListIndex(db).exists, false, 'a new database does not build it at startup')

  const run = (...args) => spawnSync(process.execPath,
    [path.join(root, 'scripts/build-review-list-index.mjs'), ...args.filter(arg => typeof arg === 'string')],
    { encoding: 'utf8', env: { ...process.env, QUESTION_BANK_IMPORT_OPS_DB: file, NODE_NO_WARNINGS: '1', ...args.at(-1)?.env } })
  assert.equal(JSON.parse(run().stdout).after, false, 'no option: reads only')
  assert.equal(JSON.parse(run().stdout).before.invalidReceipts, 0)
  const rollback = path.join(temp, 'rollback.sqlite')
  db.prepare('VACUUM INTO ?').run(rollback) // a copy that is not in WAL mode
  const elsewhere = { env: { QUESTION_BANK_IMPORT_OPS_DB: rollback } }
  assert.match(run('--apply', elsewhere).stderr, /not in WAL mode; receipts were not scanned/u)
  assert.equal(JSON.parse(run(elsewhere).stdout).before.invalidReceipts, null, 'no scan where it would block writers')
  db.prepare("UPDATE import_review_revisions SET approval_receipt_json = '{oops' WHERE id = 'rev-3'").run()
  const refused = run('--apply')
  assert.equal(refused.status, 3)
  assert.match(refused.stderr, /not valid JSON/u)
  db.prepare("UPDATE import_review_revisions SET approval_receipt_json = NULL WHERE id = 'rev-3'").run()
  db.prepare("UPDATE import_review_revisions SET state = 'uploading', finalized_at = NULL, updated_at = ? WHERE id = 'rev-1'").run(new Date().toISOString())
  assert.match(run('--apply').stderr, /uploads started within the hour/u)
  db.prepare("UPDATE import_review_revisions SET state = 'superseded', finalized_at = 't2', updated_at = 'u1' WHERE id = 'rev-1'").run()
  const built = JSON.parse(run('--apply').stdout)
  assert.equal(built.after, true)
  assert.match(built.queryPlan, new RegExp(`USING COVERING INDEX ${REVISION_LIST_INDEX} \\(paper_id=\\?\\)`, 'u'), 'the query is answered from the index alone')
  assert.doesNotMatch(built.queryPlan, /TEMP B-TREE/u)
  assert.deepEqual(listed(), expected(), 'with the index')
  db.prepare("UPDATE import_review_revisions SET approval_receipt_json = ?, updated_at = 'u9' WHERE id = 'rev-3'").run(JSON.stringify(receipts.ocr))
  assert.deepEqual(listed(), expected(), 'follows a new confirmation')

  // What the Agent and the Review page get.
  const status = store.agentPaperStatus('paper-list-a')
  const text = JSON.stringify(status)
  assert.ok(!text.includes('confirmed line') && text.length < 20_000, `the status carries ${text.length} characters`)
  const confirmed = status.revisions.find(revision => revision.id === 'rev-0').approval
  assert.equal(confirmed.confirmationId, 'c-1')
  assert.equal(confirmed.confirmation.documentsOmitted, true)
  assert.equal(confirmed.correctionReport.entriesOmitted, true)
  assert.deepEqual(status.revisions.find(revision => revision.id === 'rev-2').approval, receipts.candidate, 'a Candidate approval is whole')
  assert.equal(status.revisions.find(revision => revision.id === 'rev-3').voidedUpload.reason, 'gave up')
  assert.deepEqual(store.getRevision('rev-0').approval, receipts.ocr, 'one revision still reads its full receipt')

  assert.equal(JSON.parse(run('--drop').stdout).after, false)
  assert.deepEqual(listed(), expected(), 'after taking the index back')
  db.close()

  // Nobody reads all receipts of a paper another way, and nothing in the server builds the index.
  const files = execFileSync('git', ['ls-files', 'server'], { cwd: root, encoding: 'utf8' }).split('\n').filter(name => name.endsWith('.mjs') && !name.endsWith('.test.mjs'))
  for (const name of files) {
    const source = readFileSync(path.join(root, name), 'utf8')
    assert.ok(!source.includes(REVISION_LIST_INDEX) && !source.includes('build-review-list-index.mjs\''), `${name} must not build the index`)
    if (name === 'server/import-review/revisionListRows.mjs') continue
    for (const [query] of source.matchAll(READS)) if (wholePaper(query)) assert.fail(`${name} reads every receipt of a paper: use revisionListRows()\n${query}`)
  }
  console.log('PASS Review status without OCR confirmations: same rows otherwise, answered from the index, index built only by its script')
} finally { rmSync(temp, { recursive: true, force: true }) }
