// ADR-0028 step 3: rest legacy listening rule evidence gzip compressed.
//
// Storage rule S4 lets a compressible Review revision file
// (reviewFileAtRest.mjs) rest as `<path>.gz`; readers rebuild the original bytes
// and check them against the manifest digest. This one-off migration compresses
// the large pre-v2 `listening-review-evidence/*-rule.json` files in place:
//   - no manifest, database row or digest changes; the original bytes stay exact;
//   - the compressed file is written, decompressed from disk and checked before
//     the blob dedup link and the whole file go;
//   - anything unexpected (digest mismatch, a conflicting .gz, an upload still
//     open, no database row) is skipped and reported, never repaired.
import {
  closeSync, constants, existsSync, fsyncSync, lstatSync, openSync, readdirSync, readFileSync,
  renameSync, unlinkSync, writeSync,
} from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { REVIEW_FILE_COMPRESSED_SUFFIX, gunzipReviewFile, readReviewFileSync, reviewFileMayRestCompressed } from './reviewFileAtRest.mjs'
import { collectRecordedBlobDigests } from './importOpsPrune.mjs'

// Current v2 rule summaries are a few KiB; compressing them saves nothing.
export const COMPRESS_MIN_BYTES = 1024 * 1024
const BLOB_PREFIX = path.join('eqb-blobs', 'v1', 'sha256')

function regularFile(file) {
  try {
    const stat = lstatSync(file)
    return stat.isFile() ? stat : null
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}

function writeNew(file, bytes) {
  const temporary = `${file}.${randomUUID()}.tmp`
  const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o400)
  try {
    let written = 0
    while (written < bytes.byteLength) written += writeSync(fd, bytes, written, bytes.byteLength - written)
    fsyncSync(fd)
  } finally { closeSync(fd) }
  if (existsSync(file)) { unlinkSync(temporary); throw new Error(`${file} appeared during migration`) }
  renameSync(temporary, file)
  const dir = openSync(path.dirname(file), constants.O_RDONLY | constants.O_DIRECTORY)
  try { fsyncSync(dir) } finally { closeSync(dir) }
}

/** One revision file (manifest descriptor `file`) under `revisionDirectory`. */
export function compressReviewFile(revisionDirectory, file, { apply = false, blobRoot = null, minBytes = COMPRESS_MIN_BYTES, recordedDigests = null } = {}) {
  if (!reviewFileMayRestCompressed(file.path)) return { status: 'skip_not_compressible' }
  const wholePath = path.join(revisionDirectory, file.path)
  const compressedPath = `${wholePath}${REVIEW_FILE_COMPRESSED_SUFFIX}`
  const directory = path.dirname(wholePath)
  const temporaries = (() => { try { return readdirSync(directory) } catch { return [] } })()
    .filter(name => name.startsWith(`${path.basename(compressedPath)}.`) && name.endsWith('.tmp'))
  if (apply) for (const name of temporaries) unlinkSync(path.join(directory, name))
  const wholeStat = regularFile(wholePath)
  if (!wholeStat) {
    return { status: regularFile(compressedPath) ? 'already_compressed' : 'skip_file_missing', staleTemporaries: temporaries.length }
  }
  if (wholeStat.size < minBytes) return { status: 'skip_small', staleTemporaries: temporaries.length }
  const whole = readFileSync(wholePath)
  if (whole.byteLength !== file.byteLength || sha256(whole) !== file.sha256) {
    return { status: 'skip_differs_from_manifest', staleTemporaries: temporaries.length }
  }
  const compressed = gzipSync(whole, { level: 9 })
  const existing = regularFile(compressedPath)
  if (existing) {
    let restored = null
    try { restored = gunzipReviewFile(readFileSync(compressedPath), file.byteLength) } catch { /* corrupt: skip below */ }
    if (!restored || sha256(restored) !== file.sha256) {
      return { status: 'skip_conflicting_compressed', staleTemporaries: temporaries.length }
    }
  }
  const blobPath = blobRoot ? path.join(blobRoot, BLOB_PREFIX, file.sha256.slice('sha256:'.length)) : null
  const blobStat = blobPath && regularFile(blobPath)
  const blobLinked = Boolean(blobStat && blobStat.dev === wholeStat.dev && blobStat.ino === wholeStat.ino)
  // A blob some receipt or main-database row names is formal storage (an
  // earlier publication reused the upload's blob): it stays, and so do the
  // original bytes, so compressing would save nothing.
  if (blobLinked && (!recordedDigests || recordedDigests.has(file.sha256.slice('sha256:'.length)))) {
    return { status: 'skip_blob_recorded', staleTemporaries: temporaries.length, wholeBytes: whole.byteLength }
  }
  const freesWhole = wholeStat.nlink === 1 + (blobLinked ? 1 : 0)
  const result = {
    staleTemporaries: temporaries.length, wholeBytes: whole.byteLength, compressedBytes: compressed.byteLength,
    nlink: wholeStat.nlink, blobLinked,
    savedBytes: (freesWhole ? wholeStat.blocks * 512 : 0) - (existing ? 0 : compressed.byteLength),
  }
  if (!apply) return { status: 'would_compress', ...result }
  if (!existing) writeNew(compressedPath, compressed)
  // Prove the file on disk gives back the manifest's bytes before anything goes.
  const restored = gunzipReviewFile(readFileSync(compressedPath), file.byteLength)
  if (restored.byteLength !== file.byteLength || sha256(restored) !== file.sha256) {
    throw new Error(`compressed copy differs in ${revisionDirectory}/${file.path}`)
  }
  // This blob link only lets a later upload of identical bytes reuse the inode
  // (no record names it); a later publication archives the original bytes again
  // (archiveReviewFiles). Remove
  // it first so a crash leaves at most the whole file, which a rerun finishes.
  if (blobLinked) unlinkSync(blobPath)
  unlinkSync(wholePath)
  return { status: 'compressed', ...result }
}

/**
 * Walks every revision with a database row (never an upload still open) and
 * compresses its large legacy listening rule evidence. Read-only unless `apply`.
 */
export function compressLegacyListeningRules({ opsDbPath, mainDbPaths = [], filesRoot, blobRoot = null, apply = false, minBytes = COMPRESS_MIN_BYTES, onResult = () => {} }) {
  const recordedDigests = blobRoot ? collectRecordedBlobDigests({ opsDbPath, mainDbPaths }) : null
  const db = new DatabaseSync(opsDbPath, { readOnly: true })
  const summary = {}
  const unlinkedBlobs = []
  try {
    const files = db.prepare(`SELECT f.revision_id AS revisionId, f.path, f.sha256, f.byte_length AS byteLength, r.state
      FROM import_review_files f JOIN import_review_revisions r ON r.id = f.revision_id
      WHERE f.path LIKE 'listening-review-evidence/%-rule.json' AND f.uploaded_at IS NOT NULL
      ORDER BY f.revision_id, f.path`).all()
    for (const file of files) {
      const directory = path.join(filesRoot, file.revisionId)
      const result = file.state === 'uploading' ? { status: 'skip_upload_open' }
        : !existsSync(directory) ? { status: 'skip_revision_pruned' }
          : compressReviewFile(directory, file, { apply, blobRoot, minBytes, recordedDigests })
      if (result.status === 'skip_small' || result.status === 'skip_revision_pruned') continue
      const entry = summary[result.status] ||= { files: 0, wholeBytes: 0, compressedBytes: 0, savedBytes: 0, staleTemporaries: 0 }
      entry.files += 1
      for (const key of ['wholeBytes', 'compressedBytes', 'savedBytes', 'staleTemporaries']) entry[key] += result[key] || 0
      onResult({ revisionId: file.revisionId, path: file.path, ...result })
      if (result.status === 'compressed' && result.blobLinked) unlinkedBlobs.push({ ...file, directory })
    }
  } finally { db.close() }
  // The prune lock does not stop a publication. One that reused a blob this
  // run removed would have recorded it meanwhile: put those blobs back from the
  // verified compressed copy.
  if (unlinkedBlobs.length) {
    const now = collectRecordedBlobDigests({ opsDbPath, mainDbPaths })
    for (const file of unlinkedBlobs) {
      const hex = file.sha256.slice('sha256:'.length)
      const blobPath = path.join(blobRoot, BLOB_PREFIX, hex)
      if (!now.has(hex) || regularFile(blobPath)) continue
      const restored = readReviewFileSync(path.join(file.directory, file.path), file.path, file)
      if (sha256(restored) !== file.sha256) throw new Error(`compressed copy differs in ${file.directory}/${file.path}`)
      writeNew(blobPath, restored)
      const entry = summary.blob_restored ||= { files: 0, wholeBytes: 0, compressedBytes: 0, savedBytes: 0, staleTemporaries: 0 }
      entry.files += 1
      entry.wholeBytes += restored.byteLength
      entry.savedBytes -= restored.byteLength
    }
  }
  return summary
}
