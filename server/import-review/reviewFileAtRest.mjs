// Storage rule S4 (ADR-0028 step 3): a Review revision file's identity is the
// sha256 of its original bytes; how it rests on disk may differ. Only the
// legacy listening rule evidence (`listening-review-evidence/*-rule.json`, the
// pre-v2 full diagnostics, ~40 MiB each, ~95% compressible) may rest gzip
// compressed as `<path>.gz`. Every reader gets the original bytes back and
// still checks them against the manifest digest; a whole file always wins.
// (Same split as Git loose objects and restic blobs: id of the plaintext,
// compressed at rest.)
import { gunzipSync } from 'node:zlib'
import { lstatSync, readFileSync } from 'node:fs'

export const REVIEW_FILE_COMPRESSED_SUFFIX = '.gz'
const COMPRESSIBLE = /^listening-review-evidence\/[A-Za-z0-9._-]+-rule\.json$/

export function reviewFileMayRestCompressed(relativePath) {
  return typeof relativePath === 'string' && COMPRESSIBLE.test(relativePath)
}

function entry(filePath) {
  try {
    return lstatSync(filePath)
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}

/**
 * Where a revision file rests: `{ compressed, filePath }`, or null when no
 * regular file holds it. `whole` is the already resolved path of the original
 * file. The compressed form is only looked at when nothing exists at `whole`.
 */
export function reviewFileAtRest(whole, relativePath) {
  const stat = entry(whole)
  if (stat) return stat.isFile() ? { compressed: false, filePath: whole } : null
  if (!reviewFileMayRestCompressed(relativePath)) return null
  const compressed = `${whole}${REVIEW_FILE_COMPRESSED_SUFFIX}`
  return entry(compressed)?.isFile() ? { compressed: true, filePath: compressed } : null
}

/** Decompresses at most `byteLength + 1` bytes so a wrong or hostile file cannot balloon. */
export function gunzipReviewFile(compressedBytes, byteLength) {
  try {
    return gunzipSync(compressedBytes, { maxOutputLength: byteLength + 1 })
  } catch (error) {
    throw Object.assign(new Error(`Compressed Review file is unreadable: ${error.message}`), { code: 'IMPORT_REVIEW_FILE_DIGEST_MISMATCH', reasonCode: 'SEALED_FILE_CHANGED' })
  }
}

/**
 * The original bytes of a revision file, whichever form rests on disk. `file`
 * (the manifest descriptor) bounds decompression; callers still check sha256.
 * Throws ENOENT when neither form exists, like readFileSync.
 */
export function readReviewFileSync(whole, relativePath, file = null) {
  const atRest = reviewFileAtRest(whole, relativePath)
  if (!atRest) {
    throw Object.assign(new Error(`ENOENT: no such Review file, ${relativePath}`), { code: 'ENOENT' })
  }
  const bytes = readFileSync(atRest.filePath)
  if (!atRest.compressed) return bytes
  return gunzipReviewFile(bytes, Number.isSafeInteger(file?.byteLength) ? file.byteLength : 256 * 1024 * 1024)
}
