// Invented papers sealed in the present bundle format, and a small server's worth of folders to keep them in (BUB-756, BUB-759).
import { equal } from 'node:assert/strict'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createImportReviewStore, reviewBundleDigest } from '../../server/import-review/importReviewStore.mjs'
import { buildNck1ReviewProjection, reviewBundleFilePaths } from '../../server/import-review/revisionProjection.mjs'
import { ensureCanonicalPublicationDatabaseShape } from '../../server/paper-canonical/publicationSchema.mjs'
import { productInputDigest } from '../../server/paper-import/frozenProducts.mjs'
import { nck1OcrEvidenceDigest, nck1OcrSourceSetDigest } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION } from '../../server/paper-import/sourceReferenceSemantics.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { reviewFixtureManifest } from '../../scripts/lib/reviewPublicationFixture.mjs'

const PRODUCTS = 'products/manifest-v1.json', REFERENCES = 'source-references-v1.json', REPORT = 'agent-ocr-correction-report-v2.json'
const read = file => JSON.parse(readFileSync(file))

/** Seals an invented paper in the present format, with one OCR correction in each of two groups. `captured.bundle`: a repaired paper instead of a new one. */
export async function sealPaperBundle({ shop, root }, name, captured, options) {
  const { directory: workspace } = await shop.seal(name, captured.bundle ?? captured, options)
  const directory = path.join(root, `sealed-${name}`)
  cpSync(workspace, directory, { recursive: true })
  const at = file => path.join(directory, file)
  const { materialization } = captured, { documents } = read(at('universal-source-manifest.json'))
  const write = (file, value) => writeFileSync(at(file), JSON.stringify(value, null, 2))
  const typeset = () => write(PRODUCTS, { ...read(at(PRODUCTS)), inputDigest: productInputDigest(directory, reviewBundleFilePaths(directory)) })
  const project = () => buildNck1ReviewProjection(directory, { requireAnalyses: true })
  const { producerVersion: _named, ...unnamed } = read(at(REFERENCES))
  if (options?.oldReferences) write(REFERENCES, { ...unnamed, producerVersion: LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION })
  // The fixture calls the meaning of a wrong option by a name that no real lecture has.
  const cloze = read(at('analysis-cloze.json'))
  for (const blank of Object.values(cloze.blanks)) for (const entry of blank.distractorGlosses) { entry.meaning ??= entry.gloss; delete entry.gloss }
  write('analysis-cloze.json', cloze)
  typeset()
  const before = project()
  const items = new Map(read(at('materialization/nck1-ocr-source-confirmation-v1.json')).documents.flatMap(({ documentId, pages }) =>
    pages.flatMap(({ page, orderedItems }) => orderedItems.map(({ itemId, text }) => [text, { itemId, place: { documentId, page } }]))))
  const entries = materialization.groups.filter(({ slotId }) => ['reading.b', 'reading.c'].includes(slotId)).map(({ groupId }) => {
    const group = materialization.groups.findIndex(entry => entry.groupId === groupId)
    const textAt = block => materialization.groups[group].blocks[block].content?.[0]?.text
    const block = materialization.groups[group].blocks.findIndex((_entry, index) => items.has(textAt(index)))
    return { category: 'ocr_misrecognition', before: 'misread', after: textAt(block), reason: 'fixture', ocrItemId: items.get(textAt(block)).itemId,
      sourceLocator: items.get(textAt(block)).place, materializationTarget: { jsonPointer: `/groups/${group}/blocks/${block}/content/0/text` } }
  })
  equal(entries.length, 2)
  const evidence = read(at('materialization/nck1-ocr-source-evidence-v1.json'))
  write(REPORT, { schemaVersion: 'agent-ocr-correction-report-v2', paperId: before.paperId, sourceDigest: before.sourceDigest, candidateDigest: before.candidateDigest,
    ocrConfirmationId: 'ocr-confirmation-fixture', ocrRevisionId: 'rev-fixture', originalSourceSetDigest: nck1OcrSourceSetDigest(documents), ocrEvidenceDigest: nck1OcrEvidenceDigest(evidence), entries })
  typeset()
  const projection = project()
  if (options?.oldReferences) { write(REFERENCES, unnamed); typeset() }
  const { bundleDigest: _, ...fields } = reviewFixtureManifest(directory, projection)
  const manifest = { ...fields, schemaVersion: 'web-import-review-bundle-v3',
    ocrCorrectionReportVersion: projection.ocrCorrectionReport.schemaVersion, ocrCorrectionReportDigest: digestJson(projection.ocrCorrectionReport) }
  // Only what the manifest lists is sealed; the workspace also holds what the tools left behind.
  const bundle = path.join(root, `bundle-${name}`)
  for (const file of manifest.files) { mkdirSync(path.dirname(path.join(bundle, file.path)), { recursive: true }); cpSync(at(file.path), path.join(bundle, file.path)) }
  return { directory: bundle, manifest: { ...manifest, bundleDigest: reviewBundleDigest(manifest) } }
}

/** The frozen sample: a bundle, the pages it was split into, and the catalog, all as they were on 2026-12-29. */
export function frozenSample(directory = path.join(import.meta.dirname, 'frozen-2026-12-29')) {
  return { directory: path.join(directory, 'bundle'), manifest: read(path.join(directory, 'manifest.json')), pages: path.join(directory, 'pages'),
    catalogBytes: readFileSync(path.join(directory, 'catalog.json')) }
}

/** The databases and folders the background work reads on the server. `publish` puts a sealed bundle there as the paper's current version. */
export function smallServer(root) {
  const at = name => path.join(root, name)
  const paths = { opsDbPath: at('import-ops.sqlite'), mainDbPath: at('question-bank.sqlite'), filesRoot: at('files'), blobRoot: at('blobs') }
  const workRoot = at('work')
  for (const directory of [root, paths.filesRoot, paths.blobRoot, workRoot]) mkdirSync(directory, { recursive: true })
  createImportReviewStore({ dbPath: paths.opsDbPath, filesRoot: paths.filesRoot, rendererBuildId: 'loose-leaf-fixture' })
  const using = (file, use) => { const db = new DatabaseSync(file); try { return use(db) } finally { db.close() } }
  using(paths.mainDbPath, ensureCanonicalPublicationDatabaseShape)
  let count = 0
  return { paths, workRoot, using,
    publish({ directory, manifest }, { paperId = manifest.paperId } = {}) {
      count += 1
      const revisionId = `rev-00000000-0000-4000-8000-${String(count).padStart(12, '0')}`, digest = `sha256:${String(count).padStart(64, '0')}`
      const stamp = new Date(Date.UTC(2026, 0, count)).toISOString()
      cpSync(directory, path.join(paths.filesRoot, revisionId), { recursive: true })
      using(paths.opsDbPath, db => {
        db.exec('PRAGMA foreign_keys = OFF')
        db.prepare('INSERT INTO import_review_papers (paper_id, paper_name, latest_revision_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(paper_id) DO UPDATE SET latest_revision_id = excluded.latest_revision_id')
          .run(paperId, 'fixture', revisionId, stamp, stamp)
        db.prepare(`INSERT INTO import_review_revisions (id, paper_id, revision_number, state, source_digest, candidate_digest, visible_structure_digest, bundle_digest, producer_build_id, manifest_json, created_at, updated_at)
          VALUES (?, ?, ?, 'approved', 's', 'c', 'v', ?, 'fixture', ?, ?, ?)`).run(revisionId, paperId, count, manifest.bundleDigest, JSON.stringify(manifest), stamp, stamp)
        db.prepare(`INSERT INTO import_review_promotions (id, paper_id, revision_id, approval_id, source_digest, candidate_digest, visible_structure_digest, analysis_digest, bundle_digest, guard_id,
          state, requested_by, requested_at, canonical_publication_digest, published_at, updated_at) VALUES (?, ?, ?, ?, 's', 'c', 'v', 'a', ?, ?, 'published', 'owner', ?, ?, ?, ?)`)
          .run(`p${count}`, paperId, revisionId, `a${count}`, manifest.bundleDigest, `g${count}`, stamp, digest, stamp, stamp)
      })
      using(paths.mainDbPath, db => {
        db.prepare('UPDATE canonical_paper_publications SET is_current = 0 WHERE paper_id = ?').run(paperId)
        db.prepare("INSERT INTO canonical_paper_publications (paper_id, version_name, source_asset_version, publication_digest, visibility, is_current) VALUES (?, ?, ?, ?, 'staff', 1)").run(paperId, `v${count}`, count, digest)
      })
      return { revisionId, digest, paperId }
    } }
}
