// BUB-503: validates one canonical publication off the serving thread. The
// serving thread resolves visibility and the published refs; this worker only
// reads the version directory, runs the same strict loadPaperForConsumptionSync
// and returns the entry that function would have cached.
//
// BUB-504: with a cache directory, the worker first looks for an on-disk entry
// written by an earlier full validation of the same files under the same
// validator identity (validatedConsumptionCache.mjs). A hit skips the full
// validation; anything else validates in full and stores the result.
import { parentPort } from 'node:worker_threads'
import {
  canonicalValidationCacheKey,
  canonicalVersionDirectory,
  createCapturingValidationCache,
  createFileSystemCanonicalPublicationStore,
  immutablePublicationSourceForConsumption,
  loadPaperForConsumptionSync,
  readValidatedSourceRecord,
} from './publication.mjs'
import {
  readValidatedConsumption,
  takeVersionFingerprint,
  validatorIdentity,
  versionStatFingerprint,
  writeValidatedConsumption,
} from './validatedConsumptionCache.mjs'

function ownBytes(bytes) {
  // A private, exactly-sized buffer that can be transferred without copying.
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

function transferableSource(source, transfer) {
  if (!source?.record) return null
  const { sourceAsset, compatibilityAsset, compatibilityIsSealed } = source.record
  const bytes = ownBytes(sourceAsset)
  transfer.push(bytes.buffer)
  return { record: { sourceAsset: bytes, compatibilityAsset, compatibilityIsSealed }, byteLength: source.byteLength }
}

// The on-disk entry for this exact request, or null (any doubt is a miss).
function persistedHit({ store, request, ref, cacheKey, cacheDir, identity, versionDir, includeSource }) {
  const fingerprint = store.versionFingerprint(ref)
  if (fingerprint === null) return null
  const hit = readValidatedConsumption({ cacheDir, identity, cacheKey, ref, versionDir })
  if (!hit) return null
  const source = includeSource
    ? readValidatedSourceRecord(store, ref, { sourceAssetDigest: hit.sourceAssetDigest, publicationSource: hit.publicationSource })
    : null
  if (includeSource && !source) return null
  // Nothing changed while the entry and the source bytes were read.
  if (store.versionFingerprint(ref) !== fingerprint || versionStatFingerprint(versionDir)?.text !== hit.fingerprint) return null
  return { key: cacheKey, fingerprint, consumption: hit.consumption, publicationSource: hit.publicationSource, source }
}

parentPort.on('message', ({ id, rootDir, request, refs, includeSource, cacheDir = null, validatorIdentity: givenIdentity = null, identityOnly = false }) => {
  try {
    // Startup warm-up: compute the identity once, off the serving thread.
    if (identityOnly) {
      parentPort.postMessage({ id, result: null, persisted: 'off', validatorIdentity: validatorIdentity() })
      return
    }
    const store = {
      ...createFileSystemCanonicalPublicationStore({ rootDir, db: null }),
      readPublishedRefs: () => refs,
    }
    let persisted = 'off'
    let identity = null
    // Only an identity this worker computed itself is reported back as the hint.
    let computedIdentity = null
    let persistent = null
    const ref = refs?.current ?? null
    if (cacheDir && ref) {
      try {
        identity = givenIdentity || (computedIdentity = validatorIdentity())
        const versionDir = canonicalVersionDirectory(rootDir, ref)
        persistent = versionDir ? { cacheKey: canonicalValidationCacheKey(store, request, ref), versionDir } : null
      } catch {
        persistent = null
      }
      persisted = persistent ? 'miss' : 'unavailable'
    }
    if (persistent) {
      const hit = persistedHit({ store, request, ref, includeSource, cacheDir, identity, ...persistent })
      if (hit) {
        const transfer = []
        const source = transferableSource(hit.source, transfer)
        parentPort.postMessage({ id, persisted: 'hit', validatorIdentity: computedIdentity,
          result: { key: hit.key, fingerprint: hit.fingerprint, consumption: hit.consumption, publicationSource: hit.publicationSource, source } }, transfer)
        return
      }
    }
    const before = persistent ? takeVersionFingerprint(persistent.versionDir) : null
    const cache = createCapturingValidationCache()
    const result = loadPaperForConsumptionSync(request, store, includeSource ? () => {} : undefined, cache)
    const captured = result?.disposition === 'ready' ? cache.captured() : null
    if (!captured) {
      parentPort.postMessage({ id, result: null, disposition: result?.disposition ?? null, persisted, validatorIdentity: computedIdentity })
      return
    }
    const publicationSource = immutablePublicationSourceForConsumption(captured.consumption)
    if (persistent && captured.key === persistent.cacheKey) {
      persisted = writeValidatedConsumption({
        cacheDir, identity, cacheKey: persistent.cacheKey, ref, request, versionDir: persistent.versionDir, before,
        consumption: captured.consumption, publicationSource,
        sourceAssetDigest: captured.consumption.sourceAssetDigest ?? null,
      })
    }
    const transfer = []
    const source = transferableSource(captured.source, transfer)
    parentPort.postMessage({ id, persisted, validatorIdentity: computedIdentity, result: {
      key: captured.key,
      fingerprint: captured.fingerprint,
      consumption: captured.consumption,
      publicationSource,
      source,
    } }, transfer)
  } catch (error) {
    parentPort.postMessage({ id, error: { message: error?.message || String(error), code: error?.code || null } })
  }
})
