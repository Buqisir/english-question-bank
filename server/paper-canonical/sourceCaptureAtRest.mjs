// Source Capture at-rest form (storage rule S1, 2026-12-09).
//
// The canonical Source Capture embeds every source document as base64
// `encodedBytes`, while each document also names the exact bytes it carries
// (`immutableArtifactRef` -> `source-evidence/<id>.bin`, sha256, byteLength) and
// those bytes are written next to it anyway. Storing the base64 again roughly
// doubles the disk cost of a sealed or published paper (production 2026-12-09:
// 11.4 GiB of 11.7 GiB in Source Captures was embedded base64).
//
// This module changes only how the file rests on disk, never what it is: the
// at-rest file keeps the Capture without the embedded base64 of documents whose
// evidence file holds exactly those bytes, and a reader rebuilds the original
// bytes and checks them against the recorded sha256 before anyone sees them.
// Every digest, identity, manifest and historical authority stays as it was.
// (Same idea as a Git LFS pointer with clean/smudge filters.)
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { sha256, stableUtf8Bytes } from '../../shared/paper-canonical/stable.mjs'

export const SOURCE_CAPTURE_ARTIFACT_PATH = 'canonical/source-capture-v1.json'
export const SOURCE_CAPTURE_AT_REST_PATH = 'canonical/source-capture-v1.at-rest.json'
export const SOURCE_CAPTURE_AT_REST_SCHEMA_VERSION = 'source-capture-at-rest-v1'

function atRestError(message) {
  return Object.assign(new Error(`Source Capture at-rest file rejected: ${message}`), {
    code: 'SOURCE_CAPTURE_AT_REST_INVALID',
  })
}

function decodeUtf8Json(bytes) {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
}

function safeEvidencePath(relativePath) {
  return typeof relativePath === 'string' && /^source-evidence\/[A-Za-z0-9._-]+$/.test(relativePath)
}

function sameBytes(left, right) {
  return left.byteLength === right.byteLength && Buffer.compare(Buffer.from(left), Buffer.from(right)) === 0
}

/**
 * Returns the at-rest bytes for one sealed Source Capture, or null when the
 * capture cannot be stored detached exactly (then the caller keeps the whole
 * file). `evidence` maps `source-evidence/...` relative paths to the bytes the
 * same sealing writes beside the capture.
 */
export function detachSourceCaptureBytes(captureBytes, evidence) {
  if (!(captureBytes instanceof Uint8Array) || !evidence) return null
  let capture
  try { capture = decodeUtf8Json(captureBytes) } catch { return null }
  if (capture?.schemaVersion !== 'source-capture-v1' || !Array.isArray(capture.documents)) return null
  const detached = []
  for (const [index, document] of capture.documents.entries()) {
    const ref = document?.immutableArtifactRef
    if (typeof document?.encodedBytes !== 'string' || !safeEvidencePath(ref?.relativePath)) continue
    const bytes = evidence instanceof Map ? evidence.get(ref.relativePath) : evidence[ref.relativePath]
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== document.byteLength
      || sha256(bytes) !== document.sha256 || ref.sha256 !== document.sha256) continue
    if (Buffer.from(bytes).toString('base64') !== document.encodedBytes) continue
    delete document.encodedBytes
    detached.push(index)
  }
  if (detached.length === 0) return null
  const atRest = stableUtf8Bytes({
    schemaVersion: SOURCE_CAPTURE_AT_REST_SCHEMA_VERSION,
    target: {
      relativePath: SOURCE_CAPTURE_ARTIFACT_PATH,
      sha256: sha256(captureBytes),
      byteLength: captureBytes.byteLength,
    },
    detachedDocumentIndexes: detached,
    capture,
  })
  // Store detached only when the reader provably rebuilds the same bytes.
  let rebuilt
  try {
    rebuilt = attachSourceCaptureBytes(atRest, relativePath =>
      evidence instanceof Map ? evidence.get(relativePath) : evidence[relativePath])
  } catch { return null }
  return sameBytes(rebuilt, captureBytes) ? atRest : null
}

/**
 * Rebuilds the exact original Source Capture bytes from an at-rest file.
 * `readEvidence(relativePath)` returns the evidence bytes or null. Throws when
 * anything is missing or the rebuilt bytes differ from the recorded digest.
 */
export function attachSourceCaptureBytes(atRestBytes, readEvidence) {
  let atRest
  try { atRest = decodeUtf8Json(atRestBytes) } catch { throw atRestError('unreadable JSON') }
  const target = atRest?.target
  if (atRest?.schemaVersion !== SOURCE_CAPTURE_AT_REST_SCHEMA_VERSION
    || target?.relativePath !== SOURCE_CAPTURE_ARTIFACT_PATH
    || !/^sha256:[a-f0-9]{64}$/.test(target?.sha256 || '')
    || !Number.isSafeInteger(target?.byteLength) || target.byteLength <= 0
    || !Array.isArray(atRest.detachedDocumentIndexes) || atRest.detachedDocumentIndexes.length === 0
    || !Array.isArray(atRest.capture?.documents)) throw atRestError('unknown shape')
  const { capture } = atRest
  const seen = new Set()
  for (const index of atRest.detachedDocumentIndexes) {
    const document = capture.documents[index]
    const ref = document?.immutableArtifactRef
    if (!Number.isSafeInteger(index) || seen.has(index) || !document
      || Object.hasOwn(document, 'encodedBytes') || !safeEvidencePath(ref?.relativePath)) {
      throw atRestError(`invalid detached document ${index}`)
    }
    seen.add(index)
    const bytes = readEvidence(ref.relativePath)
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== document.byteLength
      || sha256(bytes) !== document.sha256) throw atRestError(`evidence missing or changed: ${ref.relativePath}`)
    document.encodedBytes = Buffer.from(bytes).toString('base64')
  }
  const rebuilt = stableUtf8Bytes(capture)
  if (rebuilt.byteLength !== target.byteLength || sha256(rebuilt) !== target.sha256) {
    throw atRestError('rebuilt bytes differ from the recorded digest')
  }
  return rebuilt
}

/**
 * Wraps a raw relative-path reader so the Source Capture artifact resolves to
 * its original bytes whether it rests whole or detached. Other paths pass
 * through unchanged. A whole file always wins over an at-rest file.
 */
export function readArtifactAtRest(readRaw, relativePath) {
  if (relativePath !== SOURCE_CAPTURE_ARTIFACT_PATH) return readRaw(relativePath)
  const whole = readRaw(relativePath)
  if (whole) return whole
  const atRest = readRaw(SOURCE_CAPTURE_AT_REST_PATH)
  if (!atRest) return whole
  return attachSourceCaptureBytes(atRest, readRaw)
}

/** Reads one artifact under a sealed or published directory, rebuilding a detached Source Capture. */
export function readDirectoryArtifactAtRest(directory, relativePath) {
  return readArtifactAtRest(file => {
    const full = path.join(directory, file)
    return existsSync(full) ? new Uint8Array(readFileSync(full)) : null
  }, relativePath)
}
