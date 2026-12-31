// BUB-481: audio requests read only the digest-bound playback descriptor of the
// selected publication, never the whole Source Capture.
import assert from 'node:assert/strict'
import test from 'node:test'
import { digestJson, stableUtf8Bytes } from '../../shared/paper-canonical/stable.mjs'
import { loadPublicationPlaybackBindingSync } from './publication.mjs'

const audio = { relativePath: 'listening/playback.mp3', sha256: 'a'.repeat(64), byteLength: 1234, mediaType: 'audio/mpeg' }
function manifest(overrides = {}) {
  const base = { paperId: 'paper-x', sourceAssetVersion: 3, listeningAudio: audio, sourceAssetDigest: 'sha256:s', ...overrides }
  return { ...base, publicationDigest: digestJson(base) }
}
function storeFor(value, { ref } = {}) {
  const reads = []
  const current = ref || { paperId: 'paper-x', versionName: 'v3', sourceAssetVersion: 3, publicationDigest: value.publicationDigest }
  return {
    reads,
    readPublishedRefs: () => ({ current, latest: current }),
    readVersionArtifact(_ref, relativePath) {
      reads.push(relativePath)
      return relativePath.startsWith('canonical/canonical-paper-publication') ? stableUtf8Bytes(value) : null
    },
    readSourceAsset() { throw new Error('the Source Capture must not be read for playback') },
  }
}

test('returns the playback descriptor bound to the selected publication', () => {
  const value = manifest()
  const store = storeFor(value)
  const binding = loadPublicationPlaybackBindingSync({ paperId: 'paper-x' }, store)
  assert.deepEqual(binding, { paperId: 'paper-x', versionName: 'v3', sourceAssetVersion: 3, publicationDigest: value.publicationDigest,
    listeningAudio: { sha256: audio.sha256, byteLength: audio.byteLength, relativePath: audio.relativePath } })
  assert.ok(store.reads.every(file => file.startsWith('canonical/canonical-paper-publication')), store.reads.join(','))
})

test('a substituted descriptor fails its own digest', () => {
  const value = { ...manifest(), listeningAudio: { ...audio, sha256: 'b'.repeat(64) } }
  assert.throws(() => loadPublicationPlaybackBindingSync({ paperId: 'paper-x' }, storeFor(value)),
    error => error.code === 'CANONICAL_PUBLICATION_DIGEST_INVALID')
})

test('a manifest of another publication than the database reference is refused', () => {
  const value = manifest()
  const ref = { paperId: 'paper-x', versionName: 'v3', sourceAssetVersion: 3, publicationDigest: `sha256:${'c'.repeat(64)}` }
  assert.throws(() => loadPublicationPlaybackBindingSync({ paperId: 'paper-x' }, storeFor(value, { ref })),
    error => error.code === 'CANONICAL_PUBLICATION_DIGEST_INVALID')
  const otherVersion = { ...ref, publicationDigest: value.publicationDigest, sourceAssetVersion: 4 }
  assert.throws(() => loadPublicationPlaybackBindingSync({ paperId: 'paper-x' }, storeFor(value, { ref: otherVersion })),
    error => error.code === 'CANONICAL_PUBLICATION_DIGEST_INVALID')
})

test('no publication and no listening audio', () => {
  const none = { readPublishedRefs: () => ({ current: null, latest: null }), readVersionArtifact: () => null }
  assert.equal(loadPublicationPlaybackBindingSync({ paperId: 'paper-x' }, none), null)
  const { listeningAudio: _audio, publicationDigest: _digest, ...silent } = manifest()
  const value = { ...silent, publicationDigest: digestJson(silent) }
  assert.equal(loadPublicationPlaybackBindingSync({ paperId: 'paper-x' }, storeFor(value)).listeningAudio, null)
})

test('a selected publication whose manifest is missing stays retryable, not not-found', () => {
  const value = manifest()
  const store = { ...storeFor(value), readVersionArtifact: () => null }
  assert.deepEqual(loadPublicationPlaybackBindingSync({ paperId: 'paper-x' }, store), { retryable: 'PUBLICATION_MANIFEST_MISSING' })
})
