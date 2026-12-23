// BUB-554: one paper's Review revisions without the full text of its OCR confirmations.
// An OCR approval receipt holds every confirmed line and the whole correction report, up to 1.8 MB, and a paper
// keeps all of them (3.5 MB for one paper, 12-23). The status route read them all on the main thread to answer
// with revision states: 52 stalls of 200 ms and more in a day, 2.8 s the longest, most of it waiting on the disk.
// These rows leave out the two long lists and nothing else. Whoever checks, signs or publishes an approval reads
// the revision's own full row; clients read GET .../revisions/:id/ocr-confirmation (import-ops/public/app.js does).

// scripts/build-review-list-index.mjs builds a covering index from these very words, by hand and never at startup:
// it reads every receipt (~310 MB) under the write lock. Written otherwise, SQLite would read the receipts again.
const LIGHT_RECEIPT = "json_remove(approval_receipt_json, '$.confirmation.documents', '$.correctionReport.entries')"
export const REVISION_LIST_COLUMNS = `id, state, created_at, finalized_at, updated_at, void_receipt_json, ${LIGHT_RECEIPT}`

// The receipt's column comes before created_at … void_receipt_json, so reading any of those from the table walks
// through the whole receipt. They come from the index (light); the columns before the receipt come from the table (head).
export const REVISION_LIST_SQL = `SELECT light.*, head.paper_id, head.revision_number, head.source_digest,
    head.candidate_digest, head.visible_structure_digest, head.bundle_digest, head.producer_build_id,
    head.renderer_build_id, head.manifest_json
  FROM (SELECT ${REVISION_LIST_COLUMNS} AS approval_receipt_json, revision_number AS listed
    FROM import_review_revisions WHERE paper_id = ?) light
  CROSS JOIN import_review_revisions head ON head.id = light.id ORDER BY light.listed DESC`

/** Rows with the table's column names, newest first. Same values as SELECT * except the light receipt. */
export function revisionListRows(db, paperId) {
  return db.prepare(REVISION_LIST_SQL).all(paperId).map(({ listed: _, ...row }) => row)
}

/** Says in the receipt itself that a list was left out, so nobody takes it for an empty one. */
export function markLightReceipt(receipt) {
  if (receipt?.confirmation && !receipt.confirmation.documents) receipt.confirmation.documentsOmitted = true
  if (receipt?.correctionReport && !receipt.correctionReport.entries) receipt.correctionReport.entriesOmitted = true
  return receipt
}
