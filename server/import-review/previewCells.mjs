// BUB-692: the small cells of import_review_product_previews without its payload (up to 5 MB a row).
// SQLite reaches a column by walking the row from its start. In production sealed_publication_manifest_digest was added
// later, so it lies after payload_json: asking one row for it read 5 MB from the disk, the paper list 177 MB (11 s cold).
// This index answers from itself. SQLite would still take the primary key's own index (both find one row), so the
// queries name this one. Which columns lie behind the payload differs per database: always read them through here.
//
// A new database gets the index with its table. An existing one gets it from scripts/build-preview-cells-index.mjs only,
// never at startup: building reads every payload (~1.2 GB) under the write lock.
export const PREVIEW_CELLS_INDEX = 'idx_import_review_product_previews_cells'
export const PREVIEW_CELLS_INDEX_SQL = `CREATE INDEX ${PREVIEW_CELLS_INDEX} ON import_review_product_previews
  (revision_id, sealed_publication_manifest_digest, payload_digest, bundle_digest, renderer_build_id)`

/**
 * run(source) prepares and runs a query whose FROM or JOIN names `source`; the table is `v` in it. Every column it
 * takes from `v` has to be in the index. Without the index (not built yet, or dropped a moment ago) it runs on the table.
 */
export function readPreviewCells(run) {
  try { return run(`import_review_product_previews v INDEXED BY ${PREVIEW_CELLS_INDEX}`) } catch (error) {
    if (!/no such index/iu.test(error.message)) throw error
    return run('import_review_product_previews v')
  }
}

/** { sealed, payloadDigest } of one revision's stored preview, or null. */
export function previewCells(db, revisionId) {
  const row = readPreviewCells(source => db.prepare(`SELECT v.sealed_publication_manifest_digest AS sealed,
    v.payload_digest AS payloadDigest FROM ${source} WHERE v.revision_id = ?`).get(revisionId))
  return row ?? null
}
