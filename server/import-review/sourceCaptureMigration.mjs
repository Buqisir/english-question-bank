// ADR-0028 step 2: rest Source Captures written before step 1 detached.
//
// Step 1 made new sealings and publications store `source-capture-v1.at-rest.json`
// (the Capture without base64 copies of evidence files that sit beside it). This
// one-off migration does the same for older directories, under storage rule S6:
//   - no manifest, database row or digest changes; the logical bytes stay exact;
//   - the at-rest file is written and rebuilt from disk before the whole file goes;
//   - anything unexpected (digest mismatch, missing evidence, a conflicting
//     at-rest file, a symlink) is skipped and reported, never repaired.
// Readers already accept the at-rest form: `restoreSealedReviewPublication`
// (sealed publications) and `validateCanonicalPublicationBundle` /
// `readDirectoryArtifactAtRest` (published version directories).
import {
  closeSync, constants, existsSync, fsyncSync, lstatSync, openSync, readdirSync, readFileSync,
  renameSync, unlinkSync, writeSync,
} from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import {
  SOURCE_CAPTURE_ARTIFACT_PATH, SOURCE_CAPTURE_AT_REST_PATH, attachSourceCaptureBytes, detachSourceCaptureBytes,
} from '../paper-canonical/sourceCaptureAtRest.mjs'
import { importOwnershipJournal } from '../paper-import/assetPaths.mjs'

const SEALED_DIR = 'sealed-publication'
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

function readExact(file, descriptor) {
  if (!regularFile(file)) return null
  const bytes = new Uint8Array(readFileSync(file))
  return bytes.byteLength === descriptor.byteLength && sha256(bytes) === descriptor.sha256 ? bytes : null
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

/**
 * One directory holding `canonical/source-capture-v1.json` and its evidence.
 * `expected` is the manifest descriptor of the whole Capture; `evidence` lists
 * evidence descriptors ({relativePath, sha256, byteLength}).
 */
function migrateDirectory({ directory, expected, evidence, apply, blobRoot }) {
  const wholePath = path.join(directory, SOURCE_CAPTURE_ARTIFACT_PATH)
  const atRestPath = path.join(directory, SOURCE_CAPTURE_AT_REST_PATH)
  // A crash before rename leaves `<at-rest>.<uuid>.tmp`; only this tool writes
  // that name, so a real run removes it and a dry run reports it.
  const canonicalDir = path.dirname(atRestPath)
  const temporaries = (() => { try { return readdirSync(canonicalDir) } catch { return [] } })()
    .filter(name => name.startsWith(`${path.basename(atRestPath)}.`) && name.endsWith('.tmp'))
  if (apply) for (const name of temporaries) unlinkSync(path.join(canonicalDir, name))
  const wholeStat = regularFile(wholePath)
  if (!wholeStat) return { status: regularFile(atRestPath) ? 'already_at_rest' : 'skip_capture_missing', staleTemporaries: temporaries.length }
  const whole = readExact(wholePath, expected)
  if (!whole) return { status: 'skip_whole_differs_from_manifest', staleTemporaries: temporaries.length }
  const evidenceBytes = new Map()
  for (const file of evidence) {
    const bytes = readExact(path.join(directory, file.relativePath), file)
    if (bytes) evidenceBytes.set(file.relativePath, bytes)
  }
  const atRest = detachSourceCaptureBytes(whole, evidenceBytes)
  if (!atRest) return { status: 'skip_not_detachable', staleTemporaries: temporaries.length }
  const existing = regularFile(atRestPath)
  if (existing && Buffer.compare(readFileSync(atRestPath), Buffer.from(atRest)) !== 0) {
    return { status: 'skip_conflicting_at_rest', staleTemporaries: temporaries.length }
  }
  const blobPath = blobRoot ? path.join(blobRoot, BLOB_PREFIX, expected.sha256.slice('sha256:'.length)) : null
  const blobStat = blobPath && regularFile(blobPath)
  const blobLinked = Boolean(blobStat && blobStat.dev === wholeStat.dev && blobStat.ino === wholeStat.ino)
  const linksRemoved = 1 + (blobLinked ? 1 : 0)
  const freesWhole = wholeStat.nlink === linksRemoved
  const result = {
    staleTemporaries: temporaries.length,
    wholeBytes: whole.byteLength, atRestBytes: atRest.byteLength, nlink: wholeStat.nlink, blobLinked,
    // Allocated bytes this directory gives back once done (the whole inode
    // only when no other directory still links it), minus the new file.
    savedBytes: (freesWhole ? wholeStat.blocks * 512 : 0) - (existing ? 0 : atRest.byteLength),
  }
  if (!apply) return { status: 'would_migrate', ...result }
  if (!existing) writeNew(atRestPath, atRest)
  // Prove the file on disk rebuilds the manifest's bytes before anything goes.
  const rebuilt = attachSourceCaptureBytes(new Uint8Array(readFileSync(atRestPath)),
    relativePath => evidenceBytes.get(relativePath) ?? null)
  if (rebuilt.byteLength !== expected.byteLength || sha256(rebuilt) !== expected.sha256) {
    throw new Error(`at-rest rebuild differs in ${directory}`)
  }
  // The blob link only lets a later identical sealing reuse the inode; no reader
  // fetches a Source Capture by digest. Remove it first so a crash leaves at most
  // the whole file, which a rerun finishes.
  if (blobLinked) unlinkSync(blobPath)
  unlinkSync(wholePath)
  return { status: 'migrated', ...result }
}

/** A Review revision directory's sealed publication (manifest.json is never rewritten). */
export function migrateSealedSourceCapture(revisionDirectory, { apply = false, blobRoot = null } = {}) {
  const directory = path.join(revisionDirectory, SEALED_DIR)
  const manifestPath = path.join(directory, 'manifest.json')
  if (!regularFile(manifestPath)) return { status: 'skip_no_sealed_publication' }
  let manifest
  try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) } catch { return { status: 'skip_manifest_unreadable' } }
  const own = (manifest.files || []).filter(file => file.origin === 'sealed')
  if (own.some(file => file.path === SOURCE_CAPTURE_AT_REST_PATH)) return { status: 'already_at_rest' }
  const expected = own.find(file => file.path === SOURCE_CAPTURE_ARTIFACT_PATH)
  if (!expected) return { status: 'skip_no_capture' }
  const evidence = own.filter(file => file.path.startsWith('source-evidence/'))
    .map(file => ({ relativePath: file.path, sha256: file.sha256, byteLength: file.byteLength }))
  return migrateDirectory({ directory, expected, evidence, apply, blobRoot })
}

/** A published version directory; its publication manifest names the Capture and evidence. */
export function migrateVersionSourceCapture(versionDirectory, { apply = false } = {}) {
  const canonical = path.join(versionDirectory, 'canonical')
  let names
  try { names = readdirSync(canonical) } catch { return { status: 'skip_no_capture' } }
  const manifests = names.filter(name => /^canonical-paper-publication-v\d+\.json$/.test(name)).flatMap(name => {
    try { return [JSON.parse(readFileSync(path.join(canonical, name), 'utf8'))] } catch { return [] }
  })
  const descriptors = manifests.map(manifest => ({
    expected: manifest.artifacts?.find(item => item.role === 'source_capture'
      && item.relativePath === SOURCE_CAPTURE_ARTIFACT_PATH),
    evidence: manifest.sourceEvidence || [],
  })).filter(item => item.expected)
  if (!descriptors.length) {
    return { status: regularFile(path.join(versionDirectory, SOURCE_CAPTURE_ARTIFACT_PATH))
      ? 'skip_no_publication_manifest' : 'skip_no_capture' }
  }
  if (new Set(descriptors.map(item => item.expected.sha256)).size !== 1) return { status: 'skip_manifests_disagree' }
  return migrateDirectory({ directory: versionDirectory, ...descriptors[0], apply })
}

/** Walks the Review files root and the paper-assets root; one result per directory with a Capture. */
export function migrateSourceCaptures({ filesRoot, paperAssetsDir, blobRoot = null, apply = false, onResult = () => {} }) {
  const summary = {}
  const record = (kind, directory, result) => {
    const key = `${kind}:${result.status}`
    const entry = summary[key] ||= { directories: 0, savedBytes: 0, wholeBytes: 0 }
    entry.directories += 1
    entry.savedBytes += result.savedBytes || 0
    entry.wholeBytes += result.wholeBytes || 0
    entry.staleTemporaries = (entry.staleTemporaries || 0) + (result.staleTemporaries || 0)
    onResult({ kind, directory, ...result })
  }
  const list = dir => { try { return readdirSync(dir, { withFileTypes: true }) } catch { return [] } }
  if (filesRoot) {
    for (const entry of list(filesRoot)) {
      if (!entry.isDirectory() || !entry.name.startsWith('rev-')) continue
      const result = migrateSealedSourceCapture(path.join(filesRoot, entry.name), { apply, blobRoot })
      if (result.status !== 'skip_no_sealed_publication' && result.status !== 'skip_no_capture') {
        record('sealed', entry.name, result)
      }
    }
  }
  if (paperAssetsDir) {
    for (const paper of list(paperAssetsDir)) {
      if (!paper.isDirectory()) continue
      // A public promotion records the whole version tree's digest in this
      // journal and later compares it; never change a paper while one is open
      // (same rule as cleanupPaperImportTempArtifacts).
      if (existsSync(path.join(paperAssetsDir, paper.name, importOwnershipJournal))) {
        record('version', paper.name, { status: 'skip_latest_swap_in_progress' })
        continue
      }
      const versions = path.join(paperAssetsDir, paper.name, 'versions')
      for (const version of list(versions)) {
        // Staging directories (`.tmp-<version>-<uuid>`) are not versions; and
        // check the journal again in case a promotion opened mid-run.
        if (!version.isDirectory() || version.name.startsWith('.')) continue
        if (existsSync(path.join(paperAssetsDir, paper.name, importOwnershipJournal))) {
          record('version', paper.name, { status: 'skip_latest_swap_in_progress' })
          break
        }
        const result = migrateVersionSourceCapture(path.join(versions, version.name), { apply })
        if (result.status !== 'skip_no_capture') record('version', `${paper.name}/versions/${version.name}`, result)
      }
    }
  }
  return summary
}
