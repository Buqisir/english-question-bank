// B1 (health check 2026-12-09): stored playback (new-storage papers) is served by
// byte range from the blob store instead of reading the whole MP3 into memory and
// re-hashing it on every Range/HEAD request.
// Independently guards: byte-exact Range/HEAD/416 for local and R2 sources; the
// whole-blob sha256 is proven before the first byte, once per stored identity,
// and again after the stored file changes (a corrupt blob fails closed, never a
// truncated 200); R2 sends the client's range, not the whole object; an aborted
// client does not leak the open stream. `--bench` adds a 50-client classroom run
// against the old whole-read path for the record (not a gate).
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, chmodSync, utimesSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createRequire } from 'node:module'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { createBlobStore, resetVerifiedBlobIdentities } from '../server/paper-import/blobStore.mjs'
import { sendListeningAudio, sendListeningAudioFile } from '../server/paper-import/paperAssetStatic.mjs'

const root = mkdtempSync(path.join(tmpdir(), 'stored-playback-'))
const audio = randomBytes(5 * 1024 * 1024 + 17)
const local = createBlobStore({ rootDir: root, storageEnv: {} })
const file = await local.put(audio, 'audio/mpeg')
const blobPath = path.join(root, `eqb-blobs/v1/sha256/${file.sha256.slice(7)}`)

function serve(handler) {
  const server = createServer((request, response) => {
    Promise.resolve(handler(request, response)).catch(() => {
      if (!response.headersSent) { response.writeHead(500); response.end('fail') } else response.destroy()
    })
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({
    server, origin: `http://127.0.0.1:${server.address().port}`,
  })))
}

async function checkRanges(origin, bytes, label) {
  const size = bytes.length
  const full = await fetch(origin)
  assert.equal(full.status, 200, label)
  assert.equal(full.headers.get('accept-ranges'), 'bytes')
  assert.equal(full.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(Number(full.headers.get('content-length')), size)
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes, `${label} full body`)
  for (const [range, start, end] of [
    ['bytes=0-1', 0, 1], ['bytes=1000-200000', 1000, 200000], [`bytes=${size - 9}-`, size - 9, size - 1],
    ['bytes=-4096', size - 4096, size - 1], [`bytes=4000000-${size + 999}`, 4000000, size - 1],
  ]) {
    const response = await fetch(origin, { headers: { range } })
    assert.equal(response.status, 206, `${label} ${range}`)
    assert.equal(response.headers.get('content-range'), `bytes ${start}-${end}/${size}`)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(start, end + 1), `${label} ${range}`)
  }
  for (const range of [`bytes=${size}-`, 'bytes=9-2', 'bytes=-0', 'bytes=0-1,3-4', 'nope']) {
    const response = await fetch(origin, { headers: { range } })
    assert.equal(response.status, 416, `${label} ${range}`)
    assert.equal(response.headers.get('content-range'), `bytes */${size}`)
  }
  const head = await fetch(origin, { method: 'HEAD', headers: { range: 'bytes=10-19' } })
  assert.equal(head.status, 206)
  assert.equal(head.headers.get('content-length'), '10')
}

try {
  // Local: one verification per stored identity, byte-exact ranges.
  let opens = 0
  const source = local.rangeSource(file)
  const counted = { byteLength: source.byteLength, open: (start, end) => { opens++; return source.open(start, end) } }
  const { server, origin } = await serve((request, response) => sendListeningAudio(request, response, counted,
    { cacheControl: 'private, no-store' }))
  try {
    await checkRanges(origin, audio, 'local')
    assert.equal(opens, 6, 'HEAD and 416 never open the blob')

    // The stored file changes in place (new mtime): it is proven again and fails closed.
    chmodSync(blobPath, 0o600)
    const corrupt = Buffer.from(audio)
    corrupt[123] ^= 0xff
    writeFileSync(blobPath, corrupt)
    utimesSync(blobPath, new Date(), new Date(Date.now() + 5_000))
    const failed = await fetch(origin, { headers: { range: 'bytes=0-9' } })
    assert.equal(failed.status, 500, 'a changed, corrupt blob is rejected before any byte')
    const truncated = Buffer.from(audio.subarray(0, 100))
    writeFileSync(blobPath, truncated)
    assert.equal((await fetch(origin)).status, 500, 'a short blob is rejected')
    writeFileSync(blobPath, audio)
    utimesSync(blobPath, new Date(), new Date(Date.now() + 10_000))
    assert.equal((await fetch(origin, { headers: { range: 'bytes=0-9' } })).status, 206)

    // A client that disconnects mid-body leaves no stream behind.
    const controller = new AbortController()
    const partial = await fetch(origin, { signal: controller.signal })
    const reader = partial.body.getReader()
    await reader.read()
    controller.abort()
    await new Promise(resolve => setTimeout(resolve, 100))
    const after = await fetch(origin, { headers: { range: 'bytes=5-9' } })
    assert.deepEqual(Buffer.from(await after.arrayBuffer()), audio.subarray(5, 10))
  } finally { server.close() }

  // R2: the whole object is hashed once, then only the requested range is fetched.
  const objects = new Map([[`eqb-blobs/v1/sha256/${file.sha256.slice(7)}`, audio]])
  const requests = []
  const client = {
    async send(command) {
      const { Key, Range } = command.input
      const bytes = objects.get(Key)
      requests.push(Range ?? 'whole')
      let body = bytes
      if (Range) {
        const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(Range)
        body = bytes.subarray(Number(start), Number(end) + 1)
      }
      return { ContentLength: body.length, Body: Readable.from([body.subarray(0, 1000), body.subarray(1000)]) }
    },
  }
  const remote = createBlobStore({ backend: 'r2', bucket: 'b', endpoint: 'https://r2.example', client })
  const remoteSource = remote.rangeSource(file)
  const r2 = await serve((request, response) => sendListeningAudio(request, response, remoteSource))
  try {
    await checkRanges(r2.origin, audio, 'r2')
    assert.equal(requests.filter(value => value === 'whole').length, 1, 'R2 object verified once')
    assert.ok(requests.includes('bytes=1000-200000'), 'R2 receives the client range')
    objects.set([...objects.keys()][0], Buffer.alloc(audio.length))
    resetVerifiedBlobIdentities()
    assert.equal((await fetch(r2.origin, { headers: { range: 'bytes=0-9' } })).status, 500, 'corrupt R2 object fails closed')
  } finally { r2.server.close() }

  // R2 through the real SDK: the request deadline ends once headers arrive, so a
  // slow browser (paused <audio>) still receives the whole 206 body.
  {
    const { S3Client } = createRequire(new URL('../server/api.mjs', import.meta.url))('@aws-sdk/client-s3')
    // The fake R2 dribbles its body (8 KB every 30 ms, well past the 300 ms
    // header deadline), so a deadline that still covered the body would cut it.
    let etag = '"v1"'
    const fakeRequests = []
    const fakeR2 = createServer(async (request, response) => {
      const match = /bytes=(\d+)-(\d+)/.exec(request.headers.range || '')
      fakeRequests.push({ range: match ? match[0] : 'whole', ifMatch: request.headers['if-match'] || null })
      if (request.headers['if-match'] && request.headers['if-match'] !== etag) {
        response.writeHead(412, { 'content-type': 'application/xml' })
        response.end('<Error><Code>PreconditionFailed</Code><Message>x</Message></Error>')
        return
      }
      const body = match ? audio.subarray(Number(match[1]), Number(match[2]) + 1) : audio
      response.writeHead(match ? 206 : 200, { 'content-length': body.length, etag })
      for (let offset = 0; offset < body.length && !response.destroyed; offset += 8192) {
        response.write(body.subarray(offset, offset + 8192))
        await new Promise(resolve => setTimeout(resolve, 30))
      }
      response.end()
    })
    await new Promise(resolve => fakeR2.listen(0, '127.0.0.1', resolve))
    const sdk = new S3Client({ region: 'auto', endpoint: `http://127.0.0.1:${fakeR2.address().port}`, forcePathStyle: true,
      credentials: { accessKeyId: 'a', secretAccessKey: 'b' }, maxAttempts: 1 })
    resetVerifiedBlobIdentities()
    const slowStore = createBlobStore({ backend: 'r2', bucket: 'b', endpoint: 'https://r2.example', client: sdk, remoteHeaderTimeoutMs: 300 })
    const slowSource = slowStore.rangeSource(file)
    const slow = await serve((request, response) => sendListeningAudio(request, response, slowSource))
    try {
      const received = await new Promise((resolve, reject) => {
        import('node:http').then(({ get }) => get(`${slow.origin}/`, { headers: { range: 'bytes=0-' } }, response => {
          let size = 0
          response.on('data', chunk => { size += chunk.length; response.pause(); setTimeout(() => response.resume(), 20) })
          response.on('end', () => resolve(size))
          response.on('aborted', () => reject(new Error(`slow client cut at ${size}`)))
          response.on('close', () => { if (!response.complete) reject(new Error(`slow client cut at ${size}`)) })
          response.on('error', reject)
        }).on('error', reject))
      })
      assert.equal(received, audio.length, 'a slow client gets the whole body past the header deadline')
      assert.ok(fakeRequests.some(({ range, ifMatch }) => range !== 'whole' && ifMatch === '"v1"'), 'ranges carry If-Match of the proven ETag')
      // A new object version answers 412: that request fails closed, and the
      // proof is forgotten so the next request verifies the new version once.
      etag = '"v2"'
      const wholeBefore = fakeRequests.filter(({ range }) => range === 'whole').length
      const changed = await fetch(slow.origin, { headers: { range: 'bytes=0-9' } })
      await changed.arrayBuffer().catch(() => null)
      assert.notEqual(changed.status, 206, 'a changed R2 object is not served from the old proof')
      const again = await fetch(slow.origin, { headers: { range: 'bytes=0-9' } })
      assert.equal(again.status, 206, 'the next request re-verifies and serves the new version')
      assert.deepEqual(Buffer.from(await again.arrayBuffer()), audio.subarray(0, 10))
      assert.equal(fakeRequests.filter(({ range }) => range === 'whole').length, wholeBefore + 1, 'the new version is verified exactly once')
    } finally { slow.server.close(); fakeR2.close(); sdk.destroy() }
  }

  // Sync sources (legacy file path, Buffer) still answer synchronously.
  const legacy = path.join(root, 'legacy.mp3')
  writeFileSync(legacy, audio.subarray(0, 20))
  let output
  const fake = { writeHead(code, headers) { output = { code, headers } }, end(body) { output.body = body?.toString('hex') } }
  sendListeningAudioFile({ method: 'GET', headers: { range: 'bytes=3-8' } }, fake, null, { bytes: audio.subarray(0, 20) })
  assert.equal(output.code, 206)
  assert.equal(output.body, audio.subarray(3, 9).toString('hex'))
  const legacyServer = await serve((request, response) => sendListeningAudioFile(request, response, legacy))
  try {
    const response = await fetch(legacyServer.origin, { headers: { range: 'bytes=4-7' } })
    assert.equal(response.status, 206)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), audio.subarray(4, 8))
  } finally { legacyServer.server.close() }
  assert.equal(statSync(legacy).size, 20)

  if (process.argv.includes('--bench')) {
    resetVerifiedBlobIdentities()
    const bench = async (label, handler) => {
      const { server: benchServer, origin: benchOrigin } = await serve(handler)
      const delay = monitorEventLoopDelay({ resolution: 5 })
      const rssBefore = process.memoryUsage().rss
      let rssPeak = rssBefore
      const sampler = setInterval(() => { rssPeak = Math.max(rssPeak, process.memoryUsage().rss) }, 10)
      delay.enable()
      const started = performance.now()
      const firstBytes = []
      let bytesOut = 0
      await Promise.all(Array.from({ length: 50 }, async (_, index) => {
        for (const range of ['bytes=0-', `bytes=${1_000_000 + index * 1000}-`, `bytes=${3_000_000 + index * 1000}-`]) {
          const t0 = performance.now()
          const response = await fetch(benchOrigin, { headers: { range } })
          const reader = response.body.getReader()
          let first = true
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (first) { firstBytes.push(performance.now() - t0); first = false }
            bytesOut += value.length
          }
        }
      }))
      delay.disable()
      clearInterval(sampler)
      benchServer.close()
      firstBytes.sort((a, b) => a - b)
      console.log(JSON.stringify({ label, clients: 50, requests: 150, ms: Math.round(performance.now() - started),
        firstByteP50: Math.round(firstBytes[74]), firstByteP95: Math.round(firstBytes[142]),
        loopMaxMs: Math.round(delay.max / 1e6), loopP99Ms: Math.round(delay.percentile(99) / 1e6),
        rssGrowthMB: Math.round((rssPeak - rssBefore) / 1048576), mbOut: Math.round(bytesOut / 1048576) }))
    }
    // Old path: whole read + full sha256 per request, then a Buffer slice.
    await bench('old-whole-read', async (request, response) => {
      const bytes = await local.get(file)
      return sendListeningAudioFile(request, response, null, { bytes })
    })
    global.gc?.()
    await bench('new-range-stream', (request, response) => sendListeningAudio(request, response, local.rangeSource(file)))
  }
  console.log('PASS stored playback: byte-range local/R2 sources, verify-once with re-proof on change, fail-closed corruption, HEAD/416 without opening')
} finally {
  rmSync(root, { recursive: true, force: true })
}
