import '../../scripts/lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { searchMetadataMessage } from '../../scripts/import-pipeline/review.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { CARRIED_FILE_ROLES, carriedFilesIssue } from './carriedFiles.mjs'
import { createImportReviewStore, ocrReviewBundleDigest, reviewBundleDigest, validateReviewBundleManifest } from './importReviewStore.mjs'
import { reviewSubjectBundleDigest } from './reviewSubject.mjs'

const digest = value => sha256(String(value))
const entry = (file, role) => ({ path: file, role, sha256: digest(file), byteLength: Buffer.byteLength(file), mediaType: 'application/json' })
const config = entry('config.json', 'config')
const metadata = entry('public-search-metadata-v1.json', 'public_search_metadata')
const grammar = entry('analysis-grammar.json', 'analysis_grammar_fill')
const pdf = { ...entry('products/analysis.pdf', 'pdf_product'), mediaType: 'application/pdf' }
function manifest(id, files, extra = {}) {
  const input = { schemaVersion: 'web-import-review-bundle-v1', paperId: 'paper-synthetic-carried', paperName: 'Synthetic carried files',
    sourceDigest: digest('source'), candidateDigest: digest(id), visibleStructureDigest: digest('structure'), analysisDigest: digest('analysis'),
    producerBuildId: 'synthetic', files, resolvesIssueIds: [], ...extra }
  return { ...input, bundleDigest: reviewBundleDigest(input) }
}

test('every listed kind of file is caught when it goes missing; figures and PDFs are not', () => {
  for (const role of CARRIED_FILE_ROLES) {
    assert.match(carriedFilesIssue([config, entry(`${role}.json`, role)], { files: [config] }), new RegExp(`${role}\\.json`, 'u'))
  }
  assert.equal(carriedFilesIssue([config, pdf, entry('source-reference-figures/a.png', 'source_reference_figure')], { files: [config] }), null)
  assert.equal(carriedFilesIssue([config], { files: [config, metadata] }), null)
})

test('removedFiles: absent keeps the old digest, present is bound to it, and every entry needs a path and a reason', () => {
  assert.equal(manifest('a', [config]).bundleDigest, manifest('a', [config], { removedFiles: [] }).bundleDigest)
  const declared = manifest('a', [config], { removedFiles: [{ path: metadata.path, reason: '整份重做' }] })
  assert.deepEqual(validateReviewBundleManifest(declared).removedFiles, declared.removedFiles)
  // finalize, repair and listening review recompute the digest with this second function.
  for (const item of [manifest('a', [config]), declared]) assert.equal(reviewSubjectBundleDigest(item), item.bundleDigest)
  assert.throws(() => validateReviewBundleManifest({ ...declared, removedFiles: [{ path: metadata.path, reason: '别的理由' }] }),
    { code: 'IMPORT_REVIEW_BUNDLE_DIGEST_MISMATCH' })
  for (const removedFiles of [{}, [null], [{ path: metadata.path }], [{ path: metadata.path, reason: ' ' }],
    [{ path: 'a', reason: 'x' }, { path: 'a', reason: 'y' }]]) {
    assert.throws(() => validateReviewBundleManifest({ ...declared, removedFiles }), { code: 'IMPORT_REVIEW_FILES_INVALID' })
  }
})

const PAPER = 'paper-synthetic-carried'
function withStore(run) {
  const scratch = path.resolve(import.meta.dirname, '../../.scratch')
  mkdirSync(scratch, { recursive: true })
  const root = mkdtempSync(path.join(scratch, 'carried-files-'))
  const dbPath = path.join(root, 'review.sqlite')
  const sql = (text, ...values) => {
    const db = new DatabaseSync(dbPath)
    try { return db.prepare(text).run(...values) } finally { db.close() }
  }
  try {
    const store = createImportReviewStore({ dbPath, filesRoot: path.join(root, 'files'), rendererBuildId: 'synthetic',
      targetBuildIdentity: () => ({ targetBuildId: digest('build') }),
      projectRevision: (_directory, { expectedCandidateDigest }) => ({ paperId: PAPER, sourceDigest: digest('source'),
        candidateDigest: expectedCandidateDigest, visibleStructureDigest: digest('structure'), analysisDigest: digest('analysis') }) })
    const finish = id => {
      sql("UPDATE import_review_revisions SET state = 'superseded' WHERE paper_id = ? AND finalized_at IS NOT NULL", PAPER)
      sql("UPDATE import_review_revisions SET state = 'approved', finalized_at = updated_at WHERE id = ?", id)
      sql('UPDATE import_review_papers SET latest_revision_id = ? WHERE paper_id = ?', id, PAPER)
    }
    run({ store, finish, sql })
  } finally { rmSync(root, { recursive: true, force: true }) }
}
const refused = error => error.code === 'IMPORT_REVIEW_CARRIED_FILE_MISSING' && error.status === 409
  && /public-search-metadata-v1\.json/u.test(error.message)

test('the server refuses a Candidate that silently drops a file of the last finished one, whatever base the tool names', () => withStore(({ store, finish }) => {
  const base = store.createRevision(manifest('base', [config, metadata, grammar])).revision.id
  finish(base)
  for (const extra of [{}, { expectedBaseRevisionId: base }]) {
    assert.throws(() => store.createRevision(manifest('dropped', [config, grammar], extra)), refused)
  }
  assert.throws(() => store.createRevision(manifest('idle', [config, metadata, grammar],
    { removedFiles: [{ path: grammar.path, reason: '没有真的去掉' }] })), { code: 'IMPORT_REVIEW_CARRIED_FILE_MISSING' })
  assert.equal(store.createRevision(manifest('kept', [config, metadata, grammar])).created, true)
  const declared = store.createRevision(manifest('declared', [config, grammar], { removedFiles: [{ path: metadata.path, reason: '整份重做' }] }))
  assert.equal(declared.created, true)
  assert.deepEqual(store.getRevision(declared.revision.id).manifest.removedFiles, [{ path: metadata.path, reason: '整份重做' }])
}))

test('a finished OCR revision in between does not hide the last Candidate', () => withStore(({ store, finish }) => {
  finish(store.createRevision(manifest('base', [config, metadata])).revision.id)
  const input = { schemaVersion: 'web-import-ocr-review-bundle-v1', paperId: PAPER, paperName: 'Synthetic carried files',
    producerBuildId: 'synthetic', files: [config], sourceSetDigest: digest('set'), evidenceDigest: digest('evidence'), reviewStructureDigest: digest('ocr') }
  finish(store.createRevision({ ...input, bundleDigest: ocrReviewBundleDigest(input) }).revision.id)
  assert.throws(() => store.createRevision(manifest('dropped', [config])), refused)
}))

test('a draft registered before the file existed is refused when it is finalized', () => withStore(({ store, finish }) => {
  const other = store.createRevision(manifest('other', [config, metadata])).revision.id
  const draft = manifest('draft', [config])
  const { id } = store.createRevision(draft).revision
  finish(other)
  assert.equal(store.createRevision(draft).revision.id, id, 'the draft itself is reused')
  mkdirSync(store.revisionDirectory(id), { recursive: true })
  writeFileSync(path.join(store.revisionDirectory(id), config.path), config.path)
  store.completeFileUpload(id, config.path, config)
  assert.throws(() => store.finalizeRevision(id), refused)
  assert.equal(store.getRevision(id).state, 'uploading')
}))

test('an invalid search metadata file is reported with its group, question and field', () => {
  const sidecar = { groups: [{ groupId: 'group:a' }, { groupId: 'group:b', metadata: { questions: [{ questionId: 'question:56' }] } }] }
  assert.match(searchMetadataMessage(sidecar, { path: '$.groups[1].metadata.questions[0].facetKey', message: 'bad', code: 'X' }),
    /题组 group:b，question:56，字段 metadata\.questions\[0\]\.facetKey：bad（X）/u)
  assert.match(searchMetadataMessage(sidecar, { path: '$.groups[0].gist', message: 'bad', code: 'X' }), /题组 group:a，字段 gist/u)
  assert.match(searchMetadataMessage(sidecar, { path: '$.candidateDigest', message: 'bad', code: 'X' }), /字段 \$\.candidateDigest/u)
})
