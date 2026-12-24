import { reviewCompatibilityShapeAvailable, readReviewCompatibilitySchemaStatus } from './reviewCompatibilitySchema.mjs'
import { isTransientReviewFailure, reviewBackfillRetryState, reviewCompatibilityAutorunEnabled } from './reviewRecoveryPolicy.mjs'
export const reviewSubjectBackfillEnabled = () => reviewCompatibilityAutorunEnabled() && process.env.EQB_REVIEW_SUBJECT_BACKFILL !== '0'
export const backfillScopeSql = `FROM import_review_revisions r
  JOIN import_review_papers p ON p.latest_revision_id=r.id
  WHERE r.state IN ('awaiting_review','approved')
    AND json_extract(r.manifest_json, '$.schemaVersion') <> 'web-import-ocr-review-bundle-v1'`

// Read-only aggregates over every latest revision (no subject, preview or file hashing). Cold, their scattered pages took
// 0.5 s and more from the disk, so the API server runs this in its review-evidence thread.
/** The progress of the whole database: everything in the status but `revision`. */
export function readReviewSubjectBackfillProgress(db) {
  const enabled = reviewSubjectBackfillEnabled()
  const schema = readReviewCompatibilitySchemaStatus(db)
  const has = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name))
  if (!reviewCompatibilityShapeAvailable(db)) return {
    schema, enabled: false, reasonCode: 'REVIEW_COMPATIBILITY_SCHEMA_UNAVAILABLE', completed: false,
    inserted: 0, skipped: 0, skippedByReason: {}, pending: null,
  }
  if (!has('review_subject_backfill')) return {
    schema, enabled, completed: false, inserted: 0, skipped: 0, skippedByReason: {}, pending: null,
  }
  const { inserted, missing } = db.prepare(`WITH latest AS MATERIALIZED (
      SELECT (SELECT s.origin FROM review_subject s WHERE s.revision_id=r.id) origin ${backfillScopeSql})
    SELECT COUNT(*) FILTER (WHERE origin='stored_evidence') inserted, COUNT(*) FILTER (WHERE origin IS NULL) missing
    FROM latest`).get()
  const hasAttempts = has('review_subject_backfill_attempt')
  const skippedRows = db.prepare(`SELECT b.reason_code, COUNT(*) n
    FROM review_subject_backfill b JOIN import_review_revisions r ON r.id=b.revision_id
    JOIN import_review_papers p ON p.latest_revision_id=r.id
    WHERE r.state IN ('awaiting_review','approved') AND b.outcome='skipped'
      AND NOT EXISTS (SELECT 1 FROM review_subject s WHERE s.revision_id=r.id)
      AND b.id=(SELECT MAX(b2.id) FROM review_subject_backfill b2 WHERE b2.revision_id=b.revision_id)
      ${hasAttempts ? `AND NOT EXISTS (SELECT 1 FROM review_subject_backfill_attempt a
        WHERE a.revision_id=b.revision_id AND a.checked_at>=b.checked_at)` : ''}
    GROUP BY b.reason_code`).all().filter(row => !isTransientReviewFailure(row.reason_code))
  const skipped = skippedRows.reduce((sum, row) => sum + row.n, 0)
  const transientRows = hasAttempts ? db.prepare(`SELECT a.* FROM review_subject_backfill_attempt a
    JOIN import_review_revisions r ON r.id=a.revision_id JOIN import_review_papers p ON p.latest_revision_id=r.id
    WHERE r.state IN ('awaiting_review','approved')
      AND NOT EXISTS (SELECT 1 FROM review_subject s WHERE s.revision_id=r.id)
      AND NOT EXISTS (SELECT 1 FROM review_subject_backfill b
        WHERE b.revision_id=a.revision_id AND b.checked_at>a.checked_at)
    ORDER BY a.id`).all() : []
  const byRevision = Map.groupBy(transientRows, row => row.revision_id)
  let exhausted = 0
  for (const rows of byRevision.values()) if (retryState(rows).exhausted) exhausted++
  return { schema, enabled, completed: missing === skipped + exhausted, inserted, skipped, exhausted,
    skippedByReason: Object.fromEntries(skippedRows.map(row => [row.reason_code, row.n])),
    pending: missing - skipped - exhausted,
    lastCheckedAt: db.prepare(hasAttempts ? `SELECT MAX(checked_at) value FROM (
      SELECT checked_at FROM review_subject_backfill UNION ALL SELECT checked_at FROM review_subject_backfill_attempt)`
      : 'SELECT MAX(checked_at) value FROM review_subject_backfill').get().value }
}

const retryState = rows => reviewBackfillRetryState(rows.filter(row => row.input_token === rows.at(-1).input_token))

/** The last outcome of one revision, or null. A few rows by key. */
function revisionBackfillStatus(db, revisionId) {
  const has = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name))
  if (!revisionId || !reviewCompatibilityShapeAvailable(db) || !has('review_subject_backfill')) return null
  let revision = db.prepare(`SELECT outcome, reason_code AS reasonCode, checked_at AS checkedAt, diagnostic_json
    FROM review_subject_backfill WHERE revision_id=? ORDER BY id DESC LIMIT 1`).get(revisionId) ?? null
  const rows = has('review_subject_backfill_attempt') ? db.prepare(`SELECT a.* FROM review_subject_backfill_attempt a
    JOIN import_review_revisions r ON r.id=a.revision_id JOIN import_review_papers p ON p.latest_revision_id=r.id
    WHERE a.revision_id=? AND r.state IN ('awaiting_review','approved')
      AND NOT EXISTS (SELECT 1 FROM review_subject s WHERE s.revision_id=r.id)
      AND NOT EXISTS (SELECT 1 FROM review_subject_backfill b
        WHERE b.revision_id=a.revision_id AND b.checked_at>a.checked_at)
    ORDER BY a.id`).all(revisionId) : []
  const latest = rows.at(-1)
  if (latest && (!revision || latest.checked_at >= revision.checkedAt)) {
    const state = retryState(rows)
    revision = { outcome: state.exhausted ? 'exhausted' : 'retry_pending',
      reasonCode: latest.reason_code, checkedAt: latest.checked_at, diagnostic_json: latest.diagnostic_json, ...state }
  }
  if (!revision) return null
  const { diagnostic_json, ...rest } = revision
  return { ...rest, diagnostic: JSON.parse(diagnostic_json || 'null') }
}

export function readReviewSubjectBackfillStatus(db, revisionId = null, progress = readReviewSubjectBackfillProgress(db)) {
  return { ...progress, revision: revisionBackfillStatus(db, revisionId) }
}

/**
 * The same status over one connection that stays open, for the review-evidence thread, where approvals wait in the same
 * line. The progress is counted again only when something was committed since, and at most every `maxAgeMs` while uploads
 * keep committing; the revision's own outcome is always read fresh.
 */
export function createReviewSubjectBackfillStatusReader(db, { maxAgeMs = 30_000, now = Date.now } = {}) {
  let progress = null, version = null, countedAt = 0
  return revisionId => {
    const seen = db.prepare('PRAGMA data_version').get().data_version
    if (!progress || (seen !== version && now() - countedAt >= maxAgeMs)) {
      progress = readReviewSubjectBackfillProgress(db)
      version = seen
      countedAt = now()
    }
    return readReviewSubjectBackfillStatus(db, revisionId, progress)
  }
}
