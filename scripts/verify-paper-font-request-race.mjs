import assert from 'node:assert/strict'
import { fetchPaperFontBytes, releasePaperFontBytes } from '../app/src/shared-ui/papersurface/paperFontBytes.ts'

const asset = { path: '/font.woff2', sha256: 'test' }
const requests = []
const marked = []
globalThis.fetch = () => new Promise((resolve) => requests.push(resolve))

const first = fetchPaperFontBytes(asset)
assert.equal(fetchPaperFontBytes(asset, () => marked.push('reused preload')), first)
let finishOldLoader
const oldLoader = (async () => {
  try { await first } catch { /* The loader propagates failure to its caller. */ }
  await new Promise(resolve => { finishOldLoader = resolve })
  releasePaperFontBytes(asset, first)
})()
requests[0]({ ok: false })
await assert.rejects(first, /unavailable/)
const retry = fetchPaperFontBytes(asset, () => marked.push('new request'))
const rejection = assert.rejects(retry, /unavailable/)
finishOldLoader()
await oldLoader
assert.equal(fetchPaperFontBytes(asset), retry, 'Old cleanup evicted a newer in-flight request')
assert.equal(requests.length, 2)
assert.deepEqual(marked, ['new request'], 'a shared preload keeps its original initiator')
requests[1]({ ok: false })
await rejection
console.log('PASS: delayed cleanup of a rejected font request preserves the concurrent retry')
