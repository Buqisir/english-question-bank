// BUB-681: a revision's two stored proofs are big JSON cells (up to 5 MB each): the review subject (its baseline) and
// the product preview. Reading, parsing and digesting them held the main thread up to 460 ms. The checks live here
// once; reviewEvidenceWorker.mjs runs them for the API server and hands back only small cells, and the synchronous
// store functions (promotion process, tests) run them in place. The checks are the same either way.
import { passageJoins } from '../../shared/analysis/passageParagraphs.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { readPreviewCells } from './previewCells.mjs'
import { checkedStoredReviewSubject } from './reviewCompatibilityWrite.mjs'

export const EVIDENCE_CHANGED = 'IMPORT_REVIEW_EVIDENCE_CHANGED'
/** The checked bytes are not the ones this transaction sees: check again. `what`: 'database' | 'files'. */
export const evidenceChanged = what => Object.assign(new Error('Review evidence changed while it was checked'),
  { code: EVIDENCE_CHANGED, status: 503, what })

/** The review_subject columns before subject_json: one behind it (provenance, created_at) costs the walk through it. */
export const SUBJECT_CELLS = Object.freeze(['revision_id', 'subject_version', 'origin', 'source_renderer_build_id',
  'bundle_digest', 'identity_digest', 'consumer_digest', 'sidecar_digest', 'media_digest', 'products_digest',
  'inventory_digest', 'subject_digest'])
const PREVIEW_CELLS = Object.freeze(['revision_id', 'bundle_digest', 'renderer_build_id', 'payload_digest',
  'sealed_publication_manifest_digest'])
const cells = (row, names) => Object.fromEntries(names.map(name => [name, row[name]]))
const sameCells = (left, right, names) => names.every(name => left[name] === right[name])

const plainError = error => ({ message: error.message, ...Object.fromEntries(
  ['code', 'status', 'reasonCode'].filter(key => error[key] != null).map(key => [key, error[key]])) })
const restored = ({ message, ...fields }) => Object.assign(new Error(message), fields)

/** The stored preview of a finalized Candidate `revision` ({ id, bundleDigest, rendererBuildId }), checked. */
export const checkedStoredPreview = (db, revision) => checkedPreviewRow(previewRow(db, revision.id), revision)
const previewRow = (db, revisionId) =>
  db.prepare('SELECT * FROM import_review_product_previews WHERE revision_id = ?').get(revisionId)
function checkedPreviewRow(row, revision) {
  if (!row) throw Object.assign(new Error('Original preview evidence is missing'),
    { code: 'IMPORT_REVIEW_PREVIEW_NOT_PREPARED', status: 409, reasonCode: 'MISSING_BASELINE' })
  const preview = JSON.parse(row.payload_json)
  if (row.bundle_digest !== revision.bundleDigest || row.renderer_build_id !== revision.rendererBuildId
    || digestJson(preview) !== row.payload_digest) {
    throw Object.assign(new Error('Stored preview identity differs from the finalized revision'),
      { code: 'IMPORT_REVIEW_PREVIEW_IDENTITY_INVALID', status: 409 })
  }
  return { row, preview }
}

// What a caller needs of the preview; the whole of it (images included) crosses to the main thread only as `full`.
const approvalFacts = preview => ({
  listeningAudio: preview?.consumption.listeningAudio,
  provenanceKind: preview.paperAsset.sources.provenance?.kind,
})
// The paragraphs the paper joined (BUB-539), by group: ids only, the blocks stay on this side.
function previewPassageJoins({ paperAsset, consumption }) {
  const joins = {}
  for (const { groupId, content } of (consumption?.selections ?? []).flatMap(selection => selection.projectedOccurrences ?? [])) {
    const found = passageJoins(paperAsset?.content?.groups?.[groupId], content?.blocks)
    if (found.length) joins[groupId] = found
  }
  return joins
}
const PREVIEW_VIEWS = {
  none: () => null,
  full: (preview, row) => ({ json: row.payload_json }),
  approval: approvalFacts,
  agentAsset: preview => ({ paperAsset: preview.paperAsset,
    passageJoins: previewPassageJoins(preview),
    media: preview.consumption?.mediaArtifacts?.map(item => {
      const { mimeType, sha256, pixelWidth, pixelHeight } = item.displayVariant ?? item
      return { mediaId: item.mediaId, mimeType, sha256, pixelWidth, pixelHeight }
    }) }),
  agentMedia: (preview, row, { mediaId }) => {
    const item = preview.consumption?.mediaArtifacts?.find(item => item.mediaId === mediaId)
    const encoded = (item?.displayVariant ?? item)?.encodedBytes
    return { encoded: typeof encoded === 'string' ? encoded : null }
  },
}

function outcome(check) {
  try { return check() } catch (error) { return { error: plainError(error) } }
}

/**
 * Both checks of one revision in one read transaction, as a message: small cells, or the error the check throws.
 * `view` picks what of the preview comes along (PREVIEW_VIEWS); no view: the preview is not read.
 */
export function readReviewEvidence(db, revision, { subject = false, view = null, mediaId = null } = {}) {
  const result = { revisionId: revision.id, subject: null, preview: null }
  // One read transaction for both rows, ended before the parsing: outside WAL mode a reader holds up commits.
  db.exec('BEGIN')
  let subjectRow, storedPreview
  try {
    if (subject) subjectRow = db.prepare('SELECT * FROM review_subject WHERE revision_id = ?').get(revision.id)
    if (view) storedPreview = previewRow(db, revision.id)
  } finally { db.exec('ROLLBACK') }
  if (subject) {
    const row = subjectRow
    result.subject = { row: row ? cells(row, SUBJECT_CELLS) : null, ...outcome(() => {
      const checked = checkedStoredReviewSubject(row)
      return checked ? { bundleDigest: checked.subject.bundleDigest,
        sourceRendererBuildId: checked.subject.sourceRendererBuildId,
        sidecar: checked.subject.components.sidecar } : {}
    }) }
  }
  if (view) {
    result.preview = outcome(() => {
      const { row, preview } = checkedPreviewRow(storedPreview, revision)
      return { row: cells(row, PREVIEW_CELLS), view: PREVIEW_VIEWS[view](preview, row, { mediaId }) }
    })
  }
  return result
}

/** The awaiting Candidates whose stored preview has the group: reads those previews, each in a read of its own. */
export function awaitingRevisionIdsForGroup(db, groupId) {
  const payload = db.prepare('SELECT payload_json FROM import_review_product_previews WHERE revision_id = ?')
  return db.prepare("SELECT id FROM import_review_revisions WHERE state = 'awaiting_review'").all().map(row => row.id).filter(id => {
    const row = payload.get(id)
    return row && JSON.parse(row.payload_json).paperAsset?.content?.blocks?.some(block =>
      block.type === 'group' && block.groupId === groupId)
  })
}

/** In place, in the caller's transaction: promotion process, tests, and the last resort of a contended write. */
export const directEvidence = Object.freeze({
  subjectCells: '*',
  subject: checkedStoredReviewSubject,
  approvalPreview(db, revision) {
    const { row, preview } = checkedStoredPreview(db, revision)
    return { payloadDigest: row.payload_digest, ...approvalFacts(preview) }
  },
})

/**
 * What readReviewEvidence found, for code that holds the row's small cells. The cells must be the checked ones;
 * otherwise evidenceChanged. The big cell itself is covered by the caller: a write compares PRAGMA data_version.
 */
export function checkedEvidence(evidence) {
  return {
    subjectCells: SUBJECT_CELLS.join(', '),
    subject(row) {
      const checked = evidence?.subject
      if (!row) {
        if (checked?.row) throw evidenceChanged('database')
        return null
      }
      if (!checked?.row || !sameCells(checked.row, row, SUBJECT_CELLS)) throw evidenceChanged('database')
      if (checked.error) throw restored(checked.error)
      return { row, subject: { bundleDigest: checked.bundleDigest, sourceRendererBuildId: checked.sourceRendererBuildId,
        components: { sidecar: checked.sidecar } } }
    },
    approvalPreview(db, revision) {
      const { payloadDigest, view } = checkedPreview(db, revision, evidence)
      return { payloadDigest, ...view }
    },
  }
}

/** The preview part of `evidence`, bound to the row the caller's connection sees. */
export function checkedPreview(db, revision, evidence) {
  if (evidence?.revisionId !== revision.id || !evidence.preview) throw evidenceChanged('database')
  if (evidence.preview.error) throw restored(evidence.preview.error)
  const row = readPreviewCells(source => db.prepare(`SELECT ${PREVIEW_CELLS.map(name => `v.${name}`).join(', ')}
    FROM ${source} WHERE v.revision_id = ?`).get(revision.id))
  if (!row || !sameCells(evidence.preview.row, row, PREVIEW_CELLS)) throw evidenceChanged('database')
  return { payloadDigest: row.payload_digest, view: evidence.preview.view }
}
