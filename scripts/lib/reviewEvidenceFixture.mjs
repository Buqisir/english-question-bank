import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { REVIEW_COMPONENTS, validateReviewSubject } from '../../server/import-review/reviewSubject.mjs'
import { finalizeReviewFixture, freezeReviewFixture } from './reviewPublicationFixture.mjs'

/** One finalized Candidate with frozen products and stored evidence, in `output` (review.sqlite, files). */
export async function reviewEvidenceFixture({ directory, output, paperId, ...options }) {
  const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  const { makeReviewRoot } = await import('../verify-universal-nck1-publish.mjs')
  if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous
  const { reviewRoot } = makeReviewRoot(path.join(directory, paperId), paperId, undefined, { listening: true })
  return finalizeReviewFixture({ directory: reviewRoot, output, projection: freezeReviewFixture(reviewRoot), ...options })
}

const insert = (db, table, row) => db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(',')})
  VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row))

/** Adds `megabytes` to a revision's stored preview and subject, digests intact. The largest in production are 5 MB each. */
export function enlargeReviewEvidence(dbPath, revisionId, megabytes = 5) {
  const db = new DatabaseSync(dbPath)
  try {
    const previewRow = { ...db.prepare('SELECT * FROM import_review_product_previews WHERE revision_id = ?').get(revisionId) }
    const subjectRow = { ...db.prepare('SELECT * FROM review_subject WHERE revision_id = ?').get(revisionId) }
    const preview = JSON.parse(previewRow.payload_json), subject = JSON.parse(subjectRow.subject_json)
    preview.consumption.mediaArtifacts.push({ mediaId: 'extra-large', mimeType: 'image/png',
      encodedBytes: randomBytes(megabytes * 0.75 * 1024 ** 2).toString('base64') })
    subject.components.consumer = preview
    subject.components.media.artifacts = { sha256: digestJson(preview.consumption.mediaArtifacts) }
    const checked = validateReviewSubject(subject)
    assert(checked.ok, JSON.stringify(checked))
    db.prepare('DELETE FROM import_review_product_previews WHERE revision_id = ?').run(revisionId)
    db.prepare('DELETE FROM review_subject WHERE revision_id = ?').run(revisionId)
    insert(db, 'import_review_product_previews', { ...previewRow, payload_json: JSON.stringify(preview), payload_digest: digestJson(preview) })
    insert(db, 'review_subject', { ...subjectRow, subject_json: JSON.stringify(subject), subject_digest: checked.subjectDigest,
      ...Object.fromEntries(REVIEW_COMPONENTS.map(key => [`${key}_digest`, digestJson(subject.components[key])])) })
  } finally { db.close() }
}

export function addReviewFile(dbPath, revisionId, { path: filePath, sha256, byteLength }) {
  const db = new DatabaseSync(dbPath)
  try {
    insert(db, 'import_review_files', { ...db.prepare('SELECT * FROM import_review_files WHERE revision_id = ? LIMIT 1').get(revisionId),
      path: filePath, sha256, byte_length: byteLength })
  } finally { db.close() }
}
