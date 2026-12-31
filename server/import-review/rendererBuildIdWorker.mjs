// BUB-476: hashes the renderer tree for rendererBuildId off the API main thread.
// Same function and files as the synchronous fallback, so the value is identical.
import { parentPort } from 'node:worker_threads'
import { actualRendererBuildId } from './promotionBootstrap.mjs'

try {
  parentPort.postMessage({ buildId: actualRendererBuildId() })
} catch (error) {
  parentPort.postMessage({ error: String(error?.message || error) })
}
