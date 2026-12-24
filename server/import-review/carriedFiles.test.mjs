import '../../scripts/lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { searchMetadataMessage } from '../../scripts/import-pipeline/review.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { CARRIED_FILE_ROLES, carriedFilesIssue } from './carriedFiles.mjs'
import { createImportReviewStore, reviewBundleDigest, validateReviewBundleManifest } from './importReviewStore.mjs'

const digest = value => sha256(String(value))
const entry = (file, role) => ({ path: file, role, sha256: digest(file), byteLength: 1, mediaType: 'application/json' })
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
  assert.throws(() => validateReviewBundleManifest({ ...declared, removedFiles: [{ path: metadata.path, reason: '别的理由' }] }),
    { code: 'IMPORT_REVIEW_BUNDLE_DIGEST_MISMATCH' })
  for (const removedFiles of [{}, [null], [{ path: metadata.path }], [{ path: metadata.path, reason: ' ' }],
    [{ path: 'a', reason: 'x' }, { path: 'a', reason: 'y' }]]) {
    assert.throws(() => validateReviewBundleManifest({ ...declared, removedFiles }), { code: 'IMPORT_REVIEW_FILES_INVALID' })
  }
})

test('the server refuses a Candidate that silently drops a file of the latest one, whatever base the tool names', () => {
  const scratch = path.resolve(import.meta.dirname, '../../.scratch')
  mkdirSync(scratch, { recursive: true })
  const root = mkdtempSync(path.join(scratch, 'carried-files-'))
  const dbPath = path.join(root, 'review.sqlite')
  try {
    const store = createImportReviewStore({ dbPath, filesRoot: path.join(root, 'files'), rendererBuildId: 'synthetic' })
    const base = store.createRevision(manifest('base', [config, metadata, grammar])).revision.id
    const db = new DatabaseSync(dbPath)
    db.prepare("UPDATE import_review_revisions SET state = 'approved' WHERE id = ?").run(base)
    db.prepare('UPDATE import_review_papers SET latest_revision_id = ? WHERE paper_id = ?').run(base, 'paper-synthetic-carried')
    db.close()
    const count = store.listRevisions?.('paper-synthetic-carried')?.length
    for (const extra of [{}, { expectedBaseRevisionId: base }]) {
      assert.throws(() => store.createRevision(manifest('dropped', [config, grammar], extra)),
        error => error.code === 'IMPORT_REVIEW_CARRIED_FILE_MISSING' && error.status === 409 && /public-search-metadata-v1\.json/u.test(error.message))
    }
    assert.throws(() => store.createRevision(manifest('idle', [config, metadata, grammar],
      { removedFiles: [{ path: grammar.path, reason: '没有真的去掉' }] })), { code: 'IMPORT_REVIEW_CARRIED_FILE_MISSING' })
    assert.equal(store.listRevisions?.('paper-synthetic-carried')?.length, count)
    assert.equal(store.createRevision(manifest('kept', [config, metadata, grammar])).created, true)
    const declared = store.createRevision(manifest('declared', [config, grammar], { removedFiles: [{ path: metadata.path, reason: '整份重做' }] }))
    assert.equal(declared.created, true)
    assert.deepEqual(store.getRevision(declared.revision.id).manifest.removedFiles, [{ path: metadata.path, reason: '整份重做' }])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('an invalid search metadata file is reported with its group, question and field', () => {
  const sidecar = { groups: [{ groupId: 'group:a' }, { groupId: 'group:b', metadata: { questions: [{ questionId: 'question:56' }] } }] }
  assert.match(searchMetadataMessage(sidecar, { path: '$.groups[1].metadata.questions[0].facetKey', message: 'bad', code: 'X' }),
    /题组 group:b，question:56，字段 metadata\.questions\[0\]\.facetKey：bad（X）/u)
  assert.match(searchMetadataMessage(sidecar, { path: '$.groups[0].gist', message: 'bad', code: 'X' }), /题组 group:a，字段 gist/u)
  assert.match(searchMetadataMessage(sidecar, { path: '$.candidateDigest', message: 'bad', code: 'X' }), /字段 \$\.candidateDigest/u)
})
