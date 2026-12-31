import assert from 'node:assert/strict'
import test from 'node:test'
import { sha256, stableUtf8Bytes } from '../../shared/paper-canonical/stable.mjs'
import {
  SOURCE_CAPTURE_ARTIFACT_PATH, SOURCE_CAPTURE_AT_REST_PATH,
  attachSourceCaptureBytes, detachSourceCaptureBytes, readArtifactAtRest,
} from './sourceCaptureAtRest.mjs'

function document(name, bytes, extra = {}) {
  const digest = sha256(bytes)
  return {
    documentId: `document:${name}`, inputKey: name, roles: ['source_provenance'], mediaType: 'application/pdf',
    originalName: `${name}.pdf`, byteLength: bytes.byteLength, sha256: digest,
    immutableArtifactRef: { artifactId: `source-document:${name}`, relativePath: `source-evidence/${name}.bin`,
      sha256: digest, byteLength: bytes.byteLength },
    encodedBytes: Buffer.from(bytes).toString('base64'), ...extra,
  }
}

function fixture() {
  const pdf = new Uint8Array(Buffer.from('%PDF-1.7 '.repeat(4000)))
  const ocr = new Uint8Array(Buffer.from(JSON.stringify({ regions: Array.from({ length: 500 }, (_, i) => ({ i, t: 'wörd' })) })))
  const capture = { schemaVersion: 'source-capture-v1', captureId: 'source-capture:x', digest: 'sha256:y',
    documents: [document('question', pdf), document('ocr', ocr, { mediaType: 'application/json' })],
    observations: [{ kind: 'n', value: 1.5 }], sourceSpans: [], assertions: [] }
  const evidence = { 'source-evidence/question.bin': pdf, 'source-evidence/ocr.bin': ocr }
  return { bytes: stableUtf8Bytes(capture), evidence }
}

test('detached capture rebuilds byte-identical bytes and is much smaller', () => {
  const { bytes, evidence } = fixture()
  const atRest = detachSourceCaptureBytes(bytes, evidence)
  assert.ok(atRest && atRest.byteLength < bytes.byteLength / 3)
  assert.ok(!Buffer.from(atRest).includes('encodedBytes'))
  const rebuilt = attachSourceCaptureBytes(atRest, path => evidence[path] ?? null)
  assert.equal(Buffer.compare(Buffer.from(rebuilt), Buffer.from(bytes)), 0)
})

test('changed or missing evidence fails closed', () => {
  const { bytes, evidence } = fixture()
  const atRest = detachSourceCaptureBytes(bytes, evidence)
  assert.throws(() => attachSourceCaptureBytes(atRest, () => null), /evidence missing/)
  const tampered = new Uint8Array(evidence['source-evidence/ocr.bin']); tampered[3] ^= 1
  assert.throws(() => attachSourceCaptureBytes(atRest, p => p.endsWith('ocr.bin') ? tampered : evidence[p]), /evidence missing or changed/)
})

test('keeps the whole file when evidence does not match or is absent', () => {
  const { bytes, evidence } = fixture()
  assert.equal(detachSourceCaptureBytes(bytes, {}), null)
  assert.equal(detachSourceCaptureBytes(bytes, { ...evidence,
    'source-evidence/question.bin': new Uint8Array([1, 2, 3]), 'source-evidence/ocr.bin': new Uint8Array([4]) }), null)
  assert.equal(detachSourceCaptureBytes(new Uint8Array(Buffer.from('{"schemaVersion":"other"}')), evidence), null)
  // Non-canonical source bytes (not stable JSON) cannot be rebuilt exactly.
  const pretty = new Uint8Array(Buffer.from(JSON.stringify(JSON.parse(Buffer.from(bytes).toString()), null, 2)))
  assert.equal(detachSourceCaptureBytes(pretty, evidence), null)
})

test('reader prefers a whole file and resolves the at-rest form otherwise', () => {
  const { bytes, evidence } = fixture()
  const atRest = detachSourceCaptureBytes(bytes, evidence)
  const files = { [SOURCE_CAPTURE_AT_REST_PATH]: atRest, ...evidence, 'canonical/other.json': new Uint8Array([7]) }
  const read = p => files[p] ?? null
  assert.deepEqual(readArtifactAtRest(read, SOURCE_CAPTURE_ARTIFACT_PATH), bytes)
  assert.deepEqual(readArtifactAtRest(read, 'canonical/other.json'), new Uint8Array([7]))
  assert.equal(readArtifactAtRest(() => null, SOURCE_CAPTURE_ARTIFACT_PATH), null)
  const whole = new Uint8Array([9])
  assert.equal(readArtifactAtRest(p => p === SOURCE_CAPTURE_ARTIFACT_PATH ? whole : read(p), SOURCE_CAPTURE_ARTIFACT_PATH), whole)
})
