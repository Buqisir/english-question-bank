// BUB-766: may this repair go live before its PDFs are printed again? Local, read-only judgement plus the record that
// says so. The server decides again from its own stored revisions (server/import-review/pdfFollowCheck.mjs), so a wrong
// answer here costs a refusal, never a wrong PDF.
//   judgePdfFollow   → { later, reasons, changes }; `later` false means print the PDFs now
//   recordPdfBehind  judges again and writes `behind` into the new bundle's product manifest
// Both take folders as `review.mjs hydrate` lays them out. The new one still holds the old products/ byte for byte.
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildNck1PrintedContentProjection, reviewBundleFilePathsForProjection } from '../../server/import-review/revisionProjection.mjs'
import { buildProductPreviewPayload } from '../../server/import-review/reviewSubject.mjs'
import { PRODUCT_MANIFEST, productInputFiles } from '../../server/paper-import/frozenProducts.mjs'
import { accumulateChanges, comparePrintedContent, pdfBehindRecord, pdfBindingProblem, pdfFollowRefusal } from '../../server/paper-import/pdfBehind.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { hydratedEvidenceBase } from './review-target.mjs'

// The base may name no references producer (v1–v5, sealed long ago): only its own sealed bytes may be replayed, as finalize does.
function side(directory) {
  const evidenceBase = hydratedEvidenceBase(directory)
  const projection = buildNck1PrintedContentProjection(directory,
    { requireAnalyses: true, replayReferencesFromRevisionId: evidenceBase?.revision.id ?? null }, evidenceBase)
  const read = name => readFileSync(path.join(directory, name))
  const files = productInputFiles(reviewBundleFilePathsForProjection(directory, projection)).map(file => ({ ...file, sha256: sha256(read(file.path)) }))
  return { projection, files, read, preview: buildProductPreviewPayload({ id: 'local' }, projection), manifest: projection.frozenProducts?.manifest }
}

function judge({ beforeDirectory, afterDirectory }) {
  const no = reason => ({ later: false, reasons: [reason], changes: [] })
  const before = side(beforeDirectory)
  if (!before.manifest) return no('底稿没有固定 PDF')
  for (const name of [PRODUCT_MANIFEST, ...before.manifest.files.map(file => file.path)]) {
    if (!readFileSync(path.join(beforeDirectory, name)).equals(readFileSync(path.join(afterDirectory, name)))) return no(`${name} 和底稿不同`)
  }
  const after = side(afterDirectory)
  const { later, reasons, changes: latest } = comparePrintedContent(before, after)
  if (!later) return { later, reasons: reasons.length ? reasons : ['正文没有改动'], changes: latest }
  const changes = accumulateChanges(before.manifest.behind?.changes ?? [], latest)
  if (!changes.length) return no('改回了 PDF 上印的字')
  const base = hydratedEvidenceBase(beforeDirectory)?.revision
  if (!base) return no('底稿没有版本记录')
  const behind = pdfBehindRecord({ changes, typesetFrom: before.manifest.behind?.typesetFrom ?? { revisionId: base.id, bundleDigest: base.bundleDigest },
    inputDigest: after.projection.printInputDigest, analysisDigest: before.manifest.analysisDigest === undefined ? undefined : after.projection.analysisDigest })
  const problem = pdfBindingProblem({ ...before.manifest, behind }, { inputDigest: after.projection.printInputDigest, analysisDigest: after.projection.analysisDigest ?? null })
  return problem ? { ...no(problem), changes } : { later, reasons: [], changes, behind }
}

export function judgePdfFollow(directories) {
  const { later, reasons, changes } = judge(directories)
  return { later, reasons, changes }
}

export function recordPdfBehind(directories) {
  const { later, reasons, behind } = judge(directories)
  if (!later) throw pdfFollowRefusal('PDF_FOLLOW_REFUSED', reasons.slice(0, 3).join('；'))
  const file = path.join(directories.afterDirectory, PRODUCT_MANIFEST)
  const manifest = { ...JSON.parse(readFileSync(file, 'utf8')), behind }
  writeFileSync(`${file}.partial`, `${JSON.stringify(manifest, null, 2)}\n`)
  renameSync(`${file}.partial`, file)
  return behind
}
