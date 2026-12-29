import { reviewCompatibilityShapeAvailable } from './reviewCompatibilitySchema.mjs'
import { isTransientReviewFailure } from './reviewRecoveryPolicy.mjs'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { digestJson, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { REVIEW_COMPARATOR_VERSION } from './reviewCompatibility.mjs'
import { reviewBuildIdentityProvider } from './reviewBuildIdentity.mjs'
import { directEvidence, EVIDENCE_CHANGED } from './reviewEvidence.mjs'
import { runReviewCompatibilityWorker } from './runReviewCompatibilityWorker.mjs'
import {
  checkedStoredReviewSubject, reviewCompatibilityAttempts, prepareReviewCompatibilityWrite, applyReviewCompatibilityWrite,
} from './reviewCompatibilityWrite.mjs'
import { reviewWriteStarts, whenReviewWritable } from './reviewWriteGate.mjs'

const error = code => Object.assign(new Error(code), { code })
const hasTable = (db, table) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
const identityUnknown = () => ({ result: 'unknown', reasonCode: 'TARGET_IDENTITY_INVALID', pending: false,
  targetBuildId: null, comparatorVersion: REVIEW_COMPARATOR_VERSION })
const subjectWithPreview = subjectCells => `SELECT ${subjectCells.split(', ').map(name => `s.${name}`).join(', ')}, v.revision_id AS preview_revision_id,
  v.bundle_digest AS preview_bundle_digest, v.renderer_build_id AS preview_renderer_build_id,
  v.payload_digest AS preview_payload_digest
  FROM review_subject s LEFT JOIN import_review_product_previews v ON v.revision_id = s.revision_id`

function compatibilityFromRows(revision, subject, rows, checked) {
  try {
    const baseline = checked.subject(subject)
    if (baseline && (baseline.row.bundle_digest !== revision.bundleDigest
      || baseline.row.source_renderer_build_id !== revision.rendererBuildId)) throw error('BASELINE_UNTRUSTED')
    if (baseline && !subject.preview_revision_id) {
      return { result: 'unknown', reasonCode: 'MISSING_BASELINE', pending: false }
    }
    if (baseline && (subject.preview_bundle_digest !== revision.bundleDigest
      || subject.preview_renderer_build_id !== revision.rendererBuildId
      || subject.preview_payload_digest !== baseline.row.consumer_digest)) throw error('BASELINE_UNTRUSTED')
    if (!rows.length) return { result: 'unknown', reasonCode: 'NOT_CHECKED', pending: true }
    for (const row of rows) {
      const evidence = JSON.parse(row.evidence_json)
      if (digestJson(evidence) !== row.evidence_digest
        || evidence.result !== row.result || evidence.reasonCode !== row.reason_code
        || row.bundle_digest !== revision.bundleDigest
        || (row.subject_digest && row.subject_digest !== baseline?.row.subject_digest)) throw error('BASELINE_UNTRUSTED')
    }
    const row = rows.find(row => row.result === 'different') || rows[0]
    if (row.result === 'equal' && !baseline) throw error('BASELINE_UNTRUSTED')
    return { result: row.result, reasonCode: row.reason_code, pending: false, attemptNo: row.attempt_no,
      subjectDigest: row.subject_digest, targetBuildId: row.target_build_id,
      differences: JSON.parse(row.evidence_json).differences || [],
      comparatorVersion: row.comparator_version, checkedAt: row.checked_at }
  } catch (error) {
    if (error.code === EVIDENCE_CHANGED) throw error
    return { result: 'unknown', reasonCode: 'BASELINE_UNTRUSTED', pending: false }
  }
}

// Consult all target namespaces before attempting to resolve the current identity.
// A validated equal may supersede old differences only when it was appended later
// for this exact, currently trusted target. Never borrow another target's equal.
export function retainedReviewDifference(db, revisionId) {
  if (!hasTable(db, 'review_compatibility')) return null
  return db.prepare(`SELECT rowid AS sequence, * FROM review_compatibility
    WHERE revision_id=? AND result='different' ORDER BY rowid DESC LIMIT 1`).get(revisionId) || null
}
export function enforceRetainedReviewDifference(db, revisionId, difference, value, target) {
  if (!difference) return value
  if (target && value.result === 'equal' && value.targetBuildId === target.targetBuildId) {
    const equal = db.prepare(`SELECT rowid AS sequence FROM review_compatibility
      WHERE revision_id=? AND target_build_id=? AND comparator_version=? AND attempt_no=? AND result='equal'`)
      .get(revisionId, target.targetBuildId, value.comparatorVersion, value.attemptNo)
    if (equal?.sequence > difference.sequence) return value
  }
  return { result: 'different', reasonCode: 'RETAINED_CONTENT_DIFFERENT', pending: false,
    targetBuildId: difference.target_build_id, comparatorVersion: difference.comparator_version,
    checkedAt: difference.checked_at }
}

// `checked`: how the stored subject is checked; in place, or against what the evidence thread found (reviewEvidence.mjs).
export function getReviewCompatibility(db, revision, targetDescriptor, checked = directEvidence) {
  if (!reviewCompatibilityShapeAvailable(db)) return { result: 'unknown', reasonCode: 'REVIEW_COMPATIBILITY_SCHEMA_UNAVAILABLE', pending: false }
  const subject = hasTable(db, 'review_subject')
    ? db.prepare(`${subjectWithPreview(checked.subjectCells)} WHERE s.revision_id = ?`).get(revision.id) : null
  const rows = hasTable(db, 'review_compatibility') ? db.prepare(`SELECT * FROM review_compatibility
    WHERE revision_id = ? AND target_build_id = ? AND comparator_version = ? ORDER BY attempt_no DESC`)
    .all(revision.id, targetDescriptor.targetBuildId, REVIEW_COMPARATOR_VERSION) : []
  return compatibilityFromRows(revision, subject, rows, checked)
}

// Immutable subject rows are validated when written and at mutation gates.
// Read-only status consumes only the worker's latest verdict and small binding
// cells; never load subject_json or rehash content on the API thread.
const summarySubject = `SELECT s.revision_id, s.subject_digest, s.bundle_digest,
  s.source_renderer_build_id, s.consumer_digest, v.revision_id AS preview_revision_id,
  v.bundle_digest AS preview_bundle_digest, v.renderer_build_id AS preview_renderer_build_id,
  v.payload_digest AS preview_payload_digest FROM review_subject s
  LEFT JOIN import_review_product_previews v ON v.revision_id = s.revision_id`
function compatibilitySummary(revision, subject, row, target) {
  const pending = { result: 'unknown', reasonCode: 'NOT_CHECKED', pending: true }
  if (!row) return pending
  if (subject && !subject.preview_revision_id) {
    return { result: 'unknown', reasonCode: 'MISSING_BASELINE', pending: false }
  }
  try {
    const evidence = JSON.parse(row.evidence_json)
    const evidenceDigest = `sha256:${createHash('sha256').update(stableStringify(evidence)).digest('hex')}`
    if (evidenceDigest !== row.evidence_digest || evidence.result !== row.result
      || evidence.reasonCode !== row.reason_code) {
      return { result: 'unknown', reasonCode: 'BASELINE_UNTRUSTED', pending: false }
    }
    const binding = evidence.binding
    if (!binding || binding.revisionId !== revision.id
      || binding.bundleDigest !== revision.bundleDigest || row.bundle_digest !== revision.bundleDigest
      || binding.rendererBuildId !== revision.rendererBuildId
      || binding.targetBuildId !== target.targetBuildId || row.target_build_id !== target.targetBuildId
      || row.comparator_version !== REVIEW_COMPARATOR_VERSION) return pending
    // Finalize can durably record an unknown reason before a subject exists
    // (for example missing frozen PDFs). Preserve that checked evidence;
    // it supplies diagnostics only and can never grant equal eligibility.
    if (!subject) {
      if (row.result !== 'unknown' || row.subject_digest !== null
        || binding.subjectDigest !== null || binding.previewDigest !== null) {
        return { result: 'unknown', reasonCode: 'MISSING_BASELINE', pending: false }
      }
    } else if (binding.revisionId !== subject.revision_id || subject.revision_id !== revision.id
      || binding.subjectDigest !== subject.subject_digest || row.subject_digest !== subject.subject_digest
      || binding.previewDigest !== subject.preview_payload_digest || binding.previewDigest !== subject.consumer_digest
      || subject.preview_revision_id !== revision.id
      || binding.bundleDigest !== revision.bundleDigest || subject.bundle_digest !== revision.bundleDigest
      || subject.preview_bundle_digest !== revision.bundleDigest || row.bundle_digest !== revision.bundleDigest
      || binding.rendererBuildId !== revision.rendererBuildId
      || subject.source_renderer_build_id !== revision.rendererBuildId
      || subject.preview_renderer_build_id !== revision.rendererBuildId) return pending
    return { result: row.result, reasonCode: row.reason_code, pending: false, attemptNo: row.attempt_no,
      subjectDigest: row.subject_digest, targetBuildId: row.target_build_id,
      comparatorVersion: row.comparator_version, checkedAt: row.checked_at }
  } catch { return pending }
}
export function getReviewCompatibilitySummary(db, revision, target) {
  if (!reviewCompatibilityShapeAvailable(db)) return { result: 'unknown', reasonCode: 'REVIEW_COMPATIBILITY_SCHEMA_UNAVAILABLE', pending: false }
  const subject = db.prepare(`${summarySubject} WHERE s.revision_id=?`).get(revision.id)
  const row = db.prepare(`SELECT * FROM review_compatibility WHERE revision_id=?
    AND target_build_id=? AND comparator_version=? ORDER BY (result='different') DESC, attempt_no DESC LIMIT 1`)
    .get(revision.id, target.targetBuildId, REVIEW_COMPARATOR_VERSION)
  return compatibilitySummary(revision, subject, row, target)
}

export function getLatestReviewCompatibilities(db, revisions, targetDescriptor) {
  if (!reviewCompatibilityShapeAvailable(db)) return new Map(revisions.map(revision =>
    [revision.id, { result: 'unknown', reasonCode: 'REVIEW_COMPATIBILITY_SCHEMA_UNAVAILABLE', pending: false }]))
  const subjects = new Map(db.prepare(`${summarySubject}
    JOIN import_review_papers p ON p.latest_revision_id = s.revision_id`).all().map(row => [row.revision_id, row]))
  const attempts = new Map(db.prepare(`SELECT c.* FROM review_compatibility c
    JOIN import_review_papers p ON p.latest_revision_id = c.revision_id
    WHERE c.target_build_id = ? AND c.comparator_version = ?
      AND c.attempt_no = (SELECT a.attempt_no FROM review_compatibility a
        WHERE a.revision_id=c.revision_id AND a.target_build_id=c.target_build_id
          AND a.comparator_version=c.comparator_version
        ORDER BY (a.result='different') DESC, a.attempt_no DESC LIMIT 1)`)
    .all(targetDescriptor.targetBuildId, REVIEW_COMPARATOR_VERSION).map(row => [row.revision_id, row]))
  return new Map(revisions.map(revision => [revision.id,
    compatibilitySummary(revision, subjects.get(revision.id), attempts.get(revision.id), targetDescriptor)]))
}

// Caller owns BEGIN IMMEDIATE. These are INSERT-only; no UPDATE/REPLACE/DELETE.
// Used by finalize in its existing preview/state transaction and by CAS below.
export function appendReviewCompatibility(db, revision, baseline, comparison) {
  if (!reviewCompatibilityShapeAvailable(db)) return { appended: false, reasonCode: 'REVIEW_COMPATIBILITY_SCHEMA_UNAVAILABLE' }
  if (!db.isTransaction) throw error('REVIEW_TRANSACTION_REQUIRED')
  const subject = db.prepare('SELECT * FROM review_subject WHERE revision_id = ?').get(revision.id)
  const previous = reviewCompatibilityAttempts(db, revision.id, comparison.targetBuildId)
  return applyReviewCompatibilityWrite(db, prepareReviewCompatibilityWrite(revision, subject, previous, baseline, comparison))
}

// Same write for a revision whose rows the finalize worker prepared. It has no earlier rows: the plan is
// INSERT-only, so an existing row fails the transaction instead of being replaced.
export function appendPreparedReviewCompatibility(db, preparedPlan) {
  if (!reviewCompatibilityShapeAvailable(db)) return { appended: false, reasonCode: 'REVIEW_COMPATIBILITY_SCHEMA_UNAVAILABLE' }
  return applyReviewCompatibilityWrite(db, preparedPlan())
}

// Snapshot values are raw SQLite cells (including exact JSON strings), not
// decoded JSON. Compare every cell directly instead of serializing/hashing a
// potentially large preview again while holding the write transaction.
function sameSnapshot(left, right) {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  if (left instanceof Uint8Array || right instanceof Uint8Array) {
    return left instanceof Uint8Array && right instanceof Uint8Array && Buffer.compare(left, right) === 0
  }
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length
    && keys.every(key => Object.hasOwn(right, key) && sameSnapshot(left[key], right[key]))
}
function snapshot(db, revisionId) {
  const revision = db.prepare('SELECT * FROM import_review_revisions WHERE id = ?').get(revisionId)
  if (!revision) return null
  const paper = db.prepare('SELECT * FROM import_review_papers WHERE paper_id = ?').get(revision.paper_id)
  const related = {}
  for (const table of ['issues', 'media_confirmations', 'shipping_guards', 'promotions', 'publication_requests']) {
    related[table] = db.prepare(`SELECT * FROM import_review_${table} WHERE paper_id = ? ORDER BY rowid`).all(revision.paper_id)
  }
  return { revision, paper, ...related,
    files: db.prepare('SELECT * FROM import_review_files WHERE revision_id = ? ORDER BY path').all(revisionId),
    preview: db.prepare('SELECT * FROM import_review_product_previews WHERE revision_id = ?').get(revisionId) ?? null,
    subject: hasTable(db, 'review_subject')
      ? db.prepare('SELECT * FROM review_subject WHERE revision_id = ?').get(revisionId) ?? null : null }
}

function revisionValue(row) {
  const manifest = JSON.parse(row.manifest_json)
  return { id: row.id, paperId: row.paper_id, state: row.state,
    reviewKind: manifest.schemaVersion === 'web-import-ocr-review-bundle-v1' ? 'ocr' : 'candidate', rendererBuildId: row.renderer_build_id,
    bundleDigest: row.bundle_digest, sourceDigest: row.source_digest, candidateDigest: row.candidate_digest,
    visibleStructureDigest: row.visible_structure_digest, manifest }
}
const eligible = value => value && value.paper.latest_revision_id === value.revision.id
  && value.preview?.sealed_publication_manifest_digest == null
  && ['awaiting_review', 'changes_requested', 'approved'].includes(value.revision.state)
  && !value.shipping_guards.length && !value.promotions.some(row => row.state === 'publishing')
  && revisionValue(value.revision).reviewKind === 'candidate'

// Internal maintenance reuses exactly the worker's raw-cell CAS snapshot.
export { snapshot as captureReviewCompatibilitySnapshot, sameSnapshot as sameReviewCompatibilitySnapshot,
  revisionValue as storedReviewRevision }

export function createReviewCompatibilityStore({ dbPath, filesRoot, repoRoot, production } = {}) {
  const descriptor = reviewBuildIdentityProvider({ repoRoot, production })
  const jobs = new WeakMap()
  const results = new WeakMap()
  const pending = new Set()
  function withDb(write, callback) {
    if (write) reviewWriteStarts('review compatibility')
    const db = new DatabaseSync(dbPath, { readOnly: !write })
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000')
    try { return callback(db) } finally { db.close() }
  }
  function prepare(revisionId) {
    if (!/^rev-[a-f0-9-]{36}$/.test(revisionId || '')) throw error('REVIEW_REVISION_INVALID')
    if (isBusy()) return null
    const value = withDb(false, db => snapshot(db, revisionId))
    if (!eligible(value) || !withDb(false, reviewCompatibilityShapeAvailable)) return null
    const target = descriptor()
    const job = Object.freeze({ revisionId, targetBuildId: target.targetBuildId })
    jobs.set(job, { value, target })
    pending.add(revisionId)
    return job
  }
  async function compute(job, options = {}) {
    const captured = jobs.get(job)
    if (!captured) throw error('REVIEW_JOB_INVALID')
    const value = captured.value
    const revision = revisionValue(value.revision)
    const output = await runReviewCompatibilityWorker({
      directory: path.join(filesRoot, revision.id), revision, preview: value.preview,
      storedFiles: value.files.map(row => ({ path: row.path, role: row.role, mediaType: row.media_type,
        sha256: row.sha256, byteLength: row.byte_length })),
      storedSubjectJson: value.subject?.subject_json ?? null,
      targetBuildId: captured.target.targetBuildId,
    }, options)
    // Keep our own copy: mutating the diagnostic object returned to an internal
    // caller cannot forge equal, baseline, projection or build identity.
    results.set(output, { job, output: structuredClone(output) })
    return output
  }
  async function commit(job, output) {
    const captured = jobs.get(job)
    const computed = results.get(output)
    if (!captured || computed?.job !== job) throw error('REVIEW_RESULT_INVALID')
    try {
      let currentTarget
      try {
        currentTarget = await descriptor.fresh({
          dbPath, revision: revisionValue(captured.value.revision), subject: captured.value.subject,
          baseline: computed.output.baseline, comparison: computed.output.comparison,
          expectedTargetBuildId: captured.target.targetBuildId,
        })
      }
      catch { return { committed: false, reasonCode: 'TARGET_IDENTITY_INVALID' } }
      if (currentTarget.targetBuildId !== captured.target.targetBuildId) return { committed: false, reasonCode: 'TARGET_CHANGED' }
      if (jobs.get(job) !== captured || results.get(output) !== computed) return { committed: false, reasonCode: 'REVIEW_JOB_INVALID' }
      const { comparison, executionIdentity } = computed.output
      if (comparison.targetBuildId !== captured.target.targetBuildId
        || ['TARGET_CHANGED', 'TARGET_IDENTITY_MISMATCH', 'TARGET_IDENTITY_INVALID'].includes(comparison.reasonCode)
        || (comparison.result !== 'unknown' && !executionIdentity)
        || (executionIdentity && (executionIdentity.targetBuildId !== captured.target.targetBuildId
          || executionIdentity.releaseRoot !== captured.target.releaseRoot))) {
        return { committed: false, reasonCode: 'TARGET_IDENTITY_MISMATCH' }
      }
      return await whenReviewWritable(() => withDb(true, db => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const current = snapshot(db, job.revisionId)
          if (!eligible(current) || !sameSnapshot(current, captured.value)
            || !sameSnapshot(reviewCompatibilityAttempts(db, job.revisionId, captured.target.targetBuildId), currentTarget.previous)) {
            db.exec('ROLLBACK')
            return { committed: false, reasonCode: 'CAS_CHANGED' }
          }
          const { comparison } = computed.output
          if (['LEADER_BUSY', 'ACTIVITY_PENDING'].includes(comparison.reasonCode)) {
            db.exec('ROLLBACK')
            return { committed: false, reasonCode: comparison.reasonCode }
          }
          const outcome = applyReviewCompatibilityWrite(db, currentTarget.writePlan)
          db.exec('COMMIT')
          return { committed: true, ...outcome }
        } catch (failure) { if (db.isTransaction) db.exec('ROLLBACK'); throw failure }
      }))
    } finally { pending.delete(job.revisionId); jobs.delete(job); results.delete(output) }
  }
  async function checkRevision(revisionId, options = {}) {
    try {
      const preview = withDb(false, db => db.prepare(
        'SELECT * FROM import_review_product_previews WHERE revision_id = ?').get(revisionId))
      if (preview?.sealed_publication_manifest_digest != null) {
        return { committed: false, reasonCode: 'SEALED_PUBLICATION' }
      }
      await descriptor.ready(options)
      const job = prepare(revisionId)
      if (!job) return { committed: false, reasonCode: 'NOT_ELIGIBLE' }
      const output = await compute(job, options)
      return { ...await commit(job, output), comparison: output.comparison }
    } catch (error) {
      if (!['REVIEW_TARGET_IDENTITY_INVALID', 'REVIEW_TARGET_IDENTITY_UNAVAILABLE'].includes(error.code)) throw error
      return { committed: false, reasonCode: 'TARGET_IDENTITY_INVALID', comparison: identityUnknown() }
    }
  }
  function discard(job) {
    pending.delete(job.revisionId)
    jobs.delete(job)
  }
  function get(revisionId) {
    let target
    try { target = descriptor() } catch (error) {
      return error.code === 'REVIEW_TARGET_IDENTITY_PENDING'
        ? { result: 'pending', reasonCode: 'TARGET_IDENTITY_PENDING', pending: true } : identityUnknown()
    }
    return withDb(false, db => {
      const row = db.prepare('SELECT * FROM import_review_revisions WHERE id = ?').get(revisionId)
      if (!row) return { result: 'unknown', reasonCode: 'NOT_FOUND', pending: false }
      const result = getReviewCompatibility(db, revisionValue(row), target)
      return { ...result, pending: pending.has(revisionId) || result.pending }
    })
  }
  function scan({ nowMs = Date.now(), limit = 5 } = {}) {
    let target
    try { target = descriptor() } catch (failure) {
      if (failure.code === 'REVIEW_TARGET_IDENTITY_PENDING') return []
      throw failure
    }
    return withDb(false, db => {
      if (!reviewCompatibilityShapeAvailable(db)) return []
      if (db.prepare('SELECT 1 FROM import_review_shipping_guards LIMIT 1').get()
        || db.prepare("SELECT 1 FROM import_review_promotions WHERE state = 'publishing' LIMIT 1").get()) return []
      const rows = db.prepare(`SELECT r.* FROM import_review_revisions r JOIN import_review_papers p
        ON p.latest_revision_id = r.id WHERE r.state IN ('awaiting_review','changes_requested','approved')
        ORDER BY r.finalized_at, r.id`).all()
      return rows.filter(row => {
        if (revisionValue(row).reviewKind !== 'candidate') return false
        const latest = hasTable(db, 'review_compatibility') ? db.prepare(`SELECT * FROM review_compatibility WHERE revision_id = ?
          AND target_build_id = ? AND comparator_version = ? ORDER BY attempt_no DESC LIMIT 1`)
          .get(row.id, target.targetBuildId, REVIEW_COMPARATOR_VERSION) : null
        if (!latest) return true
        if (latest.result === 'unknown' && latest.reason_code === 'BACKFILL_PENDING') return true
        // A baseline may be inserted by another release/environment. Recovery
        // belongs to this scanner's target, never the maintenance target label.
        if (latest.result === 'unknown' && ['MISSING_BASELINE', 'MISSING_EVIDENCE',
          'MISSING_FROZEN_PRODUCTS', 'MISSING_VALIDATED_LISTENING_REVIEW'].includes(latest.reason_code)) {
          const subject = db.prepare('SELECT subject_digest FROM review_subject WHERE revision_id=?').get(row.id)
          if (subject && subject.subject_digest !== latest.subject_digest) return true
        }
        const failures = reviewCompatibilityAttempts(db, row.id, target.targetBuildId)
          .filter(attempt => attempt.result === 'unknown' && isTransientReviewFailure(attempt.reason_code))
        return latest.result === 'unknown' && isTransientReviewFailure(latest.reason_code) && failures.length <= 2
          && nowMs >= Date.parse(latest.checked_at) + (failures.length === 1 ? 30_000 : 300_000)
      }).slice(0, Math.min(limit, 5)).map(row => row.id)
    })
  }
  function isBusy() {
    return withDb(false, db => Boolean(db.prepare('SELECT 1 FROM import_review_shipping_guards LIMIT 1').get()
      || db.prepare("SELECT 1 FROM import_review_promotions WHERE state='publishing' LIMIT 1").get()))
  }
  return { prepare, compute, commit, discard, checkRevision, get, scan, isBusy, ready: descriptor.ready }
}
