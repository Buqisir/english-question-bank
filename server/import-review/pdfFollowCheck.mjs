// BUB-766: whether a revision may go live before its PDFs are typeset again, checked against the stored revision the
// PDFs were made from. Finalize and publish both come here; the rule itself is paper-import/pdfBehind.mjs.
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { PRODUCT_MANIFEST, productInputFiles } from '../paper-import/frozenProducts.mjs'
import { assertPdfsMayFollow, comparePrintedContent, pdfFollowRefusal } from '../paper-import/pdfBehind.mjs'
import { resolveReviewFile } from './revisionProjection.mjs'
import { readReviewFileSync } from './reviewFileAtRest.mjs'

// Every byte read here is checked against the revision's own file list.
function readRevisionFile({ directory, manifest }, name) {
  const file = manifest.files.find(entry => entry.path === name)
  if (!file) throw pdfFollowRefusal('PDF_FOLLOW_SOURCE_MISSING', `缺少文件 ${name}`)
  let bytes
  try { bytes = readReviewFileSync(resolveReviewFile(directory, name), name, file) } catch (error) {
    if (error.code !== 'ENOENT') throw error
    throw pdfFollowRefusal('PDF_FOLLOW_SOURCE_MISSING', `缺少文件 ${name}`)
  }
  if (bytes.byteLength !== file.byteLength || sha256(bytes) !== file.sha256) {
    throw pdfFollowRefusal('PDF_FOLLOW_SOURCE_MISSING', `文件和清单不同 ${name}`)
  }
  return bytes.toString('utf8')
}

export const behindOf = (directory, manifest) => manifest.files.some(file => file.path === PRODUCT_MANIFEST)
  ? JSON.parse(readRevisionFile({ directory, manifest }, PRODUCT_MANIFEST)).behind : undefined

// `revision` is { directory, manifest } plus either `preview`, or the stored row as `previewJson` and `payloadDigest`.
function side(revision) {
  const read = name => readRevisionFile(revision, name)
  const preview = revision.preview ?? JSON.parse(revision.previewJson)
  if (!revision.preview && digestJson(preview) !== revision.payloadDigest) {
    throw pdfFollowRefusal('PDF_FOLLOW_SOURCE_MISSING', '存好的预览读不出来')
  }
  return { preview, manifest: JSON.parse(read(PRODUCT_MANIFEST)), files: productInputFiles(revision.manifest.files), read }
}

// `source` is null when the revision the record names is gone, was never published, or is not the one recorded.
export function assertRevisionPdfsMayFollow({ current, source }) {
  if (!source) throw pdfFollowRefusal('PDF_FOLLOW_SOURCE_MISSING', '找不到出 PDF 的那一版')
  assertPdfsMayFollow({ source: side(source), current: side(current) })
}

/** What two stored revisions print, compared: { same, later }. */
export const compareStoredRevisions = (before, after) => comparePrintedContent(side(before), side(after))
