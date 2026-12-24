#!/usr/bin/env node
// BUB-554: builds the index that lets a paper's Review status be read without its OCR confirmations
// (server/import-review/revisionListRows.mjs). The code works without it, only as slowly as before.
//
//   node scripts/build-review-list-index.mjs            # says what it would do; reads only
//   node scripts/build-review-list-index.mjs --apply    # builds it (production: snapshot first, a quiet moment)
//   node scripts/build-review-list-index.mjs --drop     # takes it back
//
// Building holds the write lock. The service waits for that lock on its main thread: one upload, confirmation or
// publication meanwhile stops the whole site for as long as the lock is held, 5 s at most, and then answers BUSY.
// Readers do not wait. So: try it on a snapshot first (QUESTION_BANK_IMPORT_OPS_DB=<copy>), and go on only when
// lockedMs is 3000 or less; then a moment without imports and publications. The receipts (~310 MB) are read once
// before the lock, so that building finds them in the system's cache.
// It refuses while a publication or an upload is under way, when a stored receipt is not valid JSON (every later
// write to that row would fail), and when the database is not in WAL mode (there the reading would block writers).
// Run from the release directory as the service user, with nice/ionice.
import { existsSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { REVISION_LIST_COLUMNS, REVISION_LIST_SQL } from '../server/import-review/revisionListRows.mjs'

export const REVISION_LIST_INDEX = 'idx_import_review_revisions_list'
const INDEX_SQL = `CREATE INDEX ${REVISION_LIST_INDEX}
  ON import_review_revisions(paper_id, revision_number, ${REVISION_LIST_COLUMNS})`
const RECENT_UPLOAD_MS = 60 * 60_000

/** Work under way that would meet the write lock. Cheap: asked again once the lock is held. */
export function reviewWorkUnderWay(db, { now = Date.now() } = {}) {
  const one = sql => Number(Object.values(db.prepare(sql).get())[0])
  const reasons = []
  if (one("SELECT count(*) FROM import_review_promotion_operations WHERE state IN ('reserved', 'running', 'unknown')")) reasons.push('a publication is reserved or running')
  if (one('SELECT count(*) FROM import_review_shipping_guards')) reasons.push('a shipping guard is held')
  if (one("SELECT count(*) FROM import_review_promotions WHERE state = 'publishing'")) reasons.push('a publication is under way')
  const uploads = db.prepare("SELECT updated_at FROM import_review_revisions WHERE state = 'uploading' AND finalized_at IS NULL").all()
    .filter(row => now - Date.parse(row.updated_at) < RECENT_UPLOAD_MS).length
  if (uploads) reasons.push(`${uploads} uploads started within the hour`)
  return reasons
}

export function planReviewListIndex(db, options) {
  const one = sql => Number(Object.values(db.prepare(sql).get())[0])
  const refuse = reviewWorkUnderWay(db, options)
  const wal = db.prepare('PRAGMA journal_mode').get().journal_mode === 'wal'
  const invalid = wal
    ? one('SELECT count(*) FROM import_review_revisions WHERE approval_receipt_json IS NOT NULL AND NOT json_valid(approval_receipt_json)') : null
  if (!wal) refuse.push('the database is not in WAL mode; receipts were not scanned')
  if (invalid) refuse.push(`${invalid} receipts are not valid JSON`)
  return {
    exists: Boolean(one(`SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = '${REVISION_LIST_INDEX}'`)),
    wal, invalidReceipts: invalid,
    receipts: one('SELECT count(*) FROM import_review_revisions WHERE approval_receipt_json IS NOT NULL'),
    refuse,
  }
}

export function reviewListQueryPlan(db) {
  return db.prepare(`EXPLAIN QUERY PLAN ${REVISION_LIST_SQL}`).all('paper-x').map(row => row.detail).join('; ')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  if (args.length > 1 || args.some(arg => !['--apply', '--drop'].includes(arg))) { console.error('Usage: build-review-list-index.mjs [--apply | --drop]'); process.exit(2) }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const file = process.env.QUESTION_BANK_IMPORT_OPS_DB || path.join(root, 'data/import-ops.sqlite')
  if (!existsSync(file)) { console.error(`No database at ${file}`); process.exit(2) }
  const db = new DatabaseSync(file, { readOnly: args.length === 0 })
  db.exec('PRAGMA busy_timeout = 5000')
  try {
    const plan = planReviewListIndex(db)
    let lockedMs = null
    if (args[0] === '--apply' && !plan.exists) {
      const started = performance.now()
      let refuse = plan.refuse
      if (!refuse.length) {
        db.exec('BEGIN IMMEDIATE')
        try {
          refuse = reviewWorkUnderWay(db)
          if (!refuse.length) {
            db.exec(INDEX_SQL)
            db.exec('COMMIT')
            lockedMs = Math.round(performance.now() - started)
          }
        } finally { if (db.isTransaction) db.exec('ROLLBACK') }
      }
      if (refuse.length) { console.error(`Not now: ${refuse.join('; ')}`); process.exitCode = 3 }
    }
    if (args[0] === '--drop') db.exec(`DROP INDEX IF EXISTS ${REVISION_LIST_INDEX}`)
    console.log(JSON.stringify({ file, before: plan, lockedMs, after: planReviewListIndex(db).exists, queryPlan: reviewListQueryPlan(db) }, null, 2))
  } finally { db.close() }
}
