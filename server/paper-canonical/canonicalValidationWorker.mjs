// BUB-503: validates one canonical publication off the serving thread. The
// serving thread resolves visibility and the published refs; this worker only
// reads the version directory, runs the same strict loadPaperForConsumptionSync
// and returns the entry that function would have cached.
import { parentPort } from 'node:worker_threads'
import {
  createCapturingValidationCache,
  createFileSystemCanonicalPublicationStore,
  immutablePublicationSourceForConsumption,
  loadPaperForConsumptionSync,
} from './publication.mjs'

function ownBytes(bytes) {
  // A private, exactly-sized buffer that can be transferred without copying.
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

parentPort.on('message', ({ id, rootDir, request, refs, includeSource }) => {
  try {
    const store = {
      ...createFileSystemCanonicalPublicationStore({ rootDir, db: null }),
      readPublishedRefs: () => refs,
    }
    const cache = createCapturingValidationCache()
    const result = loadPaperForConsumptionSync(request, store, includeSource ? () => {} : undefined, cache)
    const captured = result?.disposition === 'ready' ? cache.captured() : null
    if (!captured) {
      parentPort.postMessage({ id, result: null, disposition: result?.disposition ?? null })
      return
    }
    const transfer = []
    let source = null
    if (captured.source?.record) {
      const { sourceAsset, compatibilityAsset, compatibilityIsSealed } = captured.source.record
      const bytes = ownBytes(sourceAsset)
      transfer.push(bytes.buffer)
      source = { record: { sourceAsset: bytes, compatibilityAsset, compatibilityIsSealed }, byteLength: captured.source.byteLength }
    }
    parentPort.postMessage({ id, result: {
      key: captured.key,
      fingerprint: captured.fingerprint,
      consumption: captured.consumption,
      publicationSource: immutablePublicationSourceForConsumption(captured.consumption),
      source,
    } }, transfer)
  } catch (error) {
    parentPort.postMessage({ id, error: { message: error?.message || String(error), code: error?.code || null } })
  }
})
