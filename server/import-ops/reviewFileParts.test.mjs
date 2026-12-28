import '../../scripts/lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { appendFileSync, chmodSync, closeSync, existsSync, fstatSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { gunzipSync, gzipSync } from 'node:zlib'
import { uploadReviewBundle } from '../../scripts/import-pipeline/lib-review-upload.mjs'
import { readJsonRouteBody, runRoutes } from '../router/index.mjs'
import { createImportReviewRoutes } from '../import-review/importReviewRoutes.mjs'
import { createImportReviewStore, reviewBundleDigest } from '../import-review/importReviewStore.mjs'

const partSize = 1048576
const defaultBytes = Buffer.concat([Buffer.alloc(partSize, 1), Buffer.alloc(partSize, 2), Buffer.from('tail')])
const bytes = defaultBytes
const firstPath = 'sources/first.bin'
const otherPath = 'sources/other.bin'

async function fixture(t, names = [firstPath], blobStore = null, httpOptions = {}, bytes = defaultBytes) {
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
  const root = mkdtempSync(path.join(os.tmpdir(), 'review-file-parts-'))
  const filesRoot = path.join(root, 'files')
  const options = { dbPath: path.join(root, 'review.sqlite'), filesRoot, rendererBuildId: 'parts-test', busyTimeoutMs: 0 }
  let store = createImportReviewStore(options)
  const routes = createImportReviewRoutes({ getStore: () => store, agentToken: 'parts-test', getBlobStore: () => blobStore })
  const server = createServer(httpOptions, (request, response) => runRoutes(routes, {
    request, response, url: new URL(request.url, 'http://localhost'),
    context: { readJsonBody: readJsonRouteBody, sendJson(res, status, value) { res.writeHead(status).end(JSON.stringify(value)) } },
  }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    rmSync(root, { recursive: true, force: true })
  })
  const base = `http://127.0.0.1:${server.address().port}/api/import-agent-reviews/revisions`
  async function send(url, method, body, headers) {
    const res = await fetch(url, { method, body, headers: { authorization: 'Bearer parts-test', ...headers } })
    return { status: res.status, body: await res.json() }
  }
  const files = names.map(name => ({ path: name, sha256: digest, byteLength: bytes.length, mediaType: 'audio/mpeg', role: 'source' }))
  const manifest = {
    schemaVersion: 'web-import-review-bundle-v1', paperId: 'paper-parts', paperName: 'Parts',
    sourceDigest: digest, candidateDigest: digest, visibleStructureDigest: digest, analysisDigest: digest,
    producerBuildId: 'parts-test', files,
  }
  manifest.bundleDigest = reviewBundleDigest(manifest)
  const registered = await send(base, 'POST', JSON.stringify(manifest))
  assert.equal(registered.status, 201)
  assert.equal(registered.body.filePartBytes, partSize)
  const id = registered.body.revision.id
  const url = name => `${base}/${id}/files?path=${encodeURIComponent(name)}`
  function put(index, { name = firstPath, body, range, headers } = {}) {
    const start = index * partSize
    const end = Math.min(start + partSize, bytes.length)
    return send(url(name), 'PUT', body ?? bytes.subarray(start, end), {
      'content-range': range ?? `bytes ${start}-${end - 1}/${bytes.length}`, ...headers,
    })
  }
  return {
    base, manifest, send, root, put, url, full: () => send(url(firstPath), 'PUT', bytes),
    void: () => send(`${base}/${id}/void-upload`, 'POST', '{"reason":"test"}'),
    status: () => store.uploadStatus(id),
    reload() { store = createImportReviewStore(options) },
    directory: path.join(filesRoot, id),
    staging: path.join(filesRoot, '.review-upload-parts', id),
  }
}

function intermediate(result, nextOffset) {
  assert.equal(result.status, 200)
  assert.deepEqual(result.body.filePart, { nextOffset })
  assert.equal(result.body.metrics.outcome, 'succeeded')
  assert.equal(result.body.metrics.operation, 'put')
  assert.ok(result.body.metrics.durationsMs.receive >= 0)
}

test('same paced transfer hits native 408 as one PUT and finishes as independent bounded requests', async t => {
  const f = await fixture(t, [firstPath], null, { requestTimeout: 350, connectionsCheckingInterval: 10 })
  async function paced(start, end, segmented) {
    const headers = { authorization: 'Bearer parts-test', 'content-length': end - start }
    if (segmented) headers['content-range'] = `bytes ${start}-${end - 1}/${bytes.length}`
    const req = httpRequest(f.url(firstPath), { method: 'PUT', headers })
    const response = once(req, 'response').then(async ([res]) => {
      const chunks = []
      for await (const chunk of res) chunks.push(chunk)
      return { status: res.statusCode, body: chunks.length ? JSON.parse(Buffer.concat(chunks)) : null }
    })
    const stride = partSize / 2
    for (let offset = start; offset < end; offset += stride) {
      if (offset > start) await delay(160)
      if (req.destroyed) break
      req.write(bytes.subarray(offset, Math.min(end, offset + stride)))
    }
    req.end()
    return response
  }
  assert.equal((await paced(0, bytes.length, false)).status, 408)
  assert.deepEqual(f.status().missingFiles, [firstPath])
  intermediate(await paced(0, partSize, true), partSize)
  intermediate(await paced(partSize, 2 * partSize, true), 2 * partSize)
  const final = await paced(2 * partSize, bytes.length, true)
  assert.deepEqual(final.body.missingFiles, [])
  assert.deepEqual(readFileSync(path.join(f.directory, firstPath)), bytes)
})

test('aligned parts resume at the committed offset after restart and install the exact manifest bytes once', async t => {
  const f = await fixture(t)
  for (const result of await Promise.all([f.put(0), f.put(0)])) intermediate(result, partSize)
  assert.deepEqual(f.status().missingFiles, [firstPath])
  assert.equal(existsSync(path.join(f.directory, firstPath)), false)
  const [key] = readdirSync(f.staging)
  const partDir = path.join(f.staging, key)
  appendFileSync(path.join(partDir, 'data'), 'uncommitted tail')
  writeFileSync(path.join(partDir, 'offset.pending'), String(2 * partSize))
  f.reload()
  intermediate(await f.put(0), partSize)
  intermediate(await f.put(1), 2 * partSize)
  intermediate(await f.put(0), 2 * partSize)
  const final = await f.put(2)
  assert.equal(final.status, 200)
  assert.equal(final.body.filePart, undefined)
  assert.deepEqual(final.body.missingFiles, [])
  assert.deepEqual(readFileSync(path.join(f.directory, firstPath)), bytes)
  assert.equal(existsSync(f.staging), false)
  const replay = await f.put(0)
  assert.equal(replay.body.filePart, undefined)
  assert.equal(replay.body.files[0].uploadedAt, final.body.files[0].uploadedAt)
})

test('out-of-order, malformed, unauthenticated and unregistered parts leave no staging files', async t => {
  const f = await fixture(t)
  assert.equal((await f.put(1)).status, 409)
  assert.equal((await f.put(0, { headers: { authorization: '' } })).status, 401)
  assert.equal((await f.put(0, { name: otherPath })).status, 404)
  for (const range of [`bytes 1-${partSize}/${bytes.length}`, `bytes 0-0/${bytes.length}`,
    `bytes 0-${partSize - 1}/${bytes.length + 1}`, 'invalid']) {
    assert.equal((await f.put(0, { range })).status, 400)
  }
  assert.equal((await f.put(0, { body: Buffer.from('short') })).status, 400)
  assert.equal(existsSync(f.staging), false)
})

test('mismatched replay and whole-file digest failures both permit a clean restart', async t => {
  const f = await fixture(t)
  intermediate(await f.put(0), partSize)
  assert.equal((await f.put(0, { body: Buffer.alloc(partSize) })).status, 409)
  assert.equal(existsSync(f.staging), false)
  intermediate(await f.put(0), partSize)
  intermediate(await f.put(1, { body: Buffer.alloc(partSize) }), 2 * partSize)
  const bad = await f.put(2)
  assert.equal(bad.body.code, 'IMPORT_REVIEW_FILE_DIGEST_MISMATCH')
  assert.equal(existsSync(f.staging), false)
  assert.equal(existsSync(path.join(f.directory, firstPath)), false)
  assert.deepEqual(f.status().missingFiles, [firstPath])
  intermediate(await f.put(0), partSize)
  intermediate(await f.put(1), 2 * partSize)
  assert.deepEqual((await f.put(2)).body.missingFiles, [])
})

test('interrupted request cannot commit a partial body; entire PUT cleans only its own staging and void cleans the rest', async t => {
  const f = await fixture(t, [firstPath, otherPath])
  intermediate(await f.put(0), partSize)
  const req = httpRequest(f.url(firstPath), { method: 'PUT', headers: {
    authorization: 'Bearer parts-test', 'content-length': partSize,
    'content-range': `bytes ${partSize}-${2 * partSize - 1}/${bytes.length}`, expect: '100-continue',
  } })
  req.on('error', () => {})
  req.flushHeaders()
  await once(req, 'continue')
  await new Promise(resolve => req.write('partial', resolve))
  req.destroy()
  intermediate(await f.put(0), partSize)
  intermediate(await f.put(0, { name: otherPath }), partSize)
  assert.equal(readdirSync(f.staging).length, 2)
  assert.deepEqual((await f.full()).body.missingFiles, [otherPath])
  assert.equal(readdirSync(f.staging).length, 1)
  assert.equal((await f.void()).status, 200)
  assert.equal(existsSync(f.staging), false)
  assert.equal((await f.put(1, { name: otherPath })).status, 409)
})

test('invalid checkpoints replace a residual read-only inode before restarting at zero', async t => {
  const f = await fixture(t)
  intermediate(await f.put(0), partSize)
  const dir = path.join(f.staging, readdirSync(f.staging)[0])
  const data = path.join(dir, 'data')
  const offset = path.join(dir, 'offset')
  for (const value of [null, '', '0', ' ', '1e6', '01048576', String(partSize + 1), String(bytes.length)]) {
    if (value === null) rmSync(offset)
    else writeFileSync(offset, value)
    chmodSync(data, 0o400)
    const old = openSync(data, 'r')
    try {
      intermediate(await f.put(0), partSize)
      assert.notEqual(statSync(data).ino, fstatSync(old).ino)
    } finally { closeSync(old) }
  }
  intermediate(await f.put(1), 2 * partSize)
  assert.deepEqual((await f.put(2)).body.missingFiles, [])
})

test('partial checkpoint cannot write through a hard link or resume a read-only file', async t => {
  const f = await fixture(t)
  intermediate(await f.put(0), partSize)
  const dir = path.join(f.staging, readdirSync(f.staging)[0])
  const data = path.join(dir, 'data')
  const blob = path.join(path.dirname(f.directory), 'test-blob')
  const immutableBytes = bytes.subarray(0, partSize + 7)
  writeFileSync(blob, immutableBytes)
  rmSync(data)
  linkSync(blob, data)
  assert.equal((await f.put(1)).status, 409)
  assert.deepEqual(readFileSync(blob), immutableBytes)
  intermediate(await f.put(0), partSize)
  assert.notEqual(statSync(data).ino, statSync(blob).ino)
  chmodSync(data, 0o400)
  assert.equal((await f.put(1)).status, 409)
  intermediate(await f.put(0), partSize)
  intermediate(await f.put(1), 2 * partSize)
  assert.deepEqual((await f.put(2)).body.missingFiles, [])
  assert.deepEqual(readFileSync(blob), immutableBytes)
})

test('non-regular data and checkpoint offsets outside recoverable file bounds restart cleanly', async t => {
  const f = await fixture(t)
  intermediate(await f.put(0), partSize)
  const dir = path.join(f.staging, readdirSync(f.staging)[0])
  const data = path.join(dir, 'data')
  const offset = path.join(dir, 'offset')
  const other = path.join(path.dirname(f.directory), 'test-target')
  writeFileSync(other, bytes)
  for (const prepare of [
    () => { rmSync(data); mkdirSync(data) },
    () => { rmSync(data); symlinkSync(other, data) },
    () => { truncateSync(data, partSize - 1) },
    () => { writeFileSync(data, bytes) }, // more than one uncommitted part
    () => { rmSync(offset); mkdirSync(offset) },
  ]) {
    prepare()
    assert.equal((await f.put(1)).status, 409)
    intermediate(await f.put(0), partSize)
  }
  assert.deepEqual(readFileSync(other), bytes)
})

test('failed adoption leaves a complete read-only hard-linked checkpoint which a replay can finish', async t => {
  let calls = 0
  const f = await fixture(t, [firstPath], { adoptLocalFile(data) {
    if (++calls === 1) {
      linkSync(data, path.join(path.dirname(f.directory), 'adopted-blob'))
      chmodSync(data, 0o400)
      throw new Error('temporary storage failure')
    }
  } })
  intermediate(await f.put(0), partSize)
  intermediate(await f.put(1), 2 * partSize)
  assert.equal((await f.put(2)).status, 500)
  assert.deepEqual(f.status().missingFiles, [firstPath])
  assert.deepEqual((await f.put(0)).body.missingFiles, [])
  assert.equal(calls, 2)
  assert.equal(existsSync(f.staging), false)
  assert.deepEqual(readFileSync(path.join(path.dirname(f.directory), 'adopted-blob')), bytes)
})

// BUB-738: compression changes only what travels; every check stays on the original bytes.
const gz = { 'content-encoding': 'gzip' }

test('gzip parts mix with plain ones, replay, and install the exact manifest bytes', async t => {
  const f = await fixture(t)
  intermediate(await f.put(0, { body: gzipSync(bytes.subarray(0, partSize)), headers: gz }), partSize)
  intermediate(await f.put(0), partSize)
  intermediate(await f.put(1), 2 * partSize)
  intermediate(await f.put(1, { body: gzipSync(bytes.subarray(partSize, 2 * partSize)), headers: gz }), 2 * partSize)
  const final = await f.put(2, { body: gzipSync(bytes.subarray(2 * partSize)), headers: gz })
  assert.deepEqual(final.body.missingFiles, [])
  assert.deepEqual(readFileSync(path.join(f.directory, firstPath)), bytes)
})

test('a gzip part that is corrupt, short, long, wrong or unknown never becomes stored bytes', async t => {
  const f = await fixture(t)
  const part = bytes.subarray(0, partSize)
  const packed = gzipSync(part)
  for (const [name, body, headers, status] of [
    ['not gzip', Buffer.from('plain text'), gz, 400],
    ['cut off', packed.subarray(0, packed.length - 12), gz, 400],
    ['shorter original', gzipSync(part.subarray(1)), gz, 400],
    ['longer original', gzipSync(Buffer.concat([part, Buffer.from('x')])), gz, 400],
    ['far longer original', gzipSync(Buffer.alloc(64 * partSize)), gz, 400],
    ['unknown encoding', packed, { 'content-encoding': 'br' }, 415],
    ['compressed bytes without the header', packed, {}, 400],
  ]) {
    assert.equal((await f.put(0, { body, headers })).status, status, name)
    assert.equal(existsSync(f.staging), false, name)
  }
  intermediate(await f.put(0, { body: packed, headers: gz }), partSize)
  assert.equal((await f.put(0, { body: gzipSync(Buffer.alloc(partSize)), headers: gz })).status, 409)
  intermediate(await f.put(0, { body: packed, headers: gz }), partSize)
  intermediate(await f.put(1, { body: gzipSync(Buffer.alloc(partSize)), headers: gz }), 2 * partSize)
  assert.equal((await f.put(2)).body.code, 'IMPORT_REVIEW_FILE_DIGEST_MISMATCH')
  assert.deepEqual(f.status().missingFiles, [firstPath])
})

test('a whole gzip PUT is only for files that fit in one part, and is checked against the manifest', async t => {
  const small = Buffer.from(JSON.stringify({ text: 'word '.repeat(5000) }))
  const f = await fixture(t, [firstPath], null, {}, small)
  const whole = (body, headers = gz) => f.send(f.url(firstPath), 'PUT', body, headers)
  assert.equal((await whole(gzipSync(Buffer.alloc(small.length)))).body.code, 'IMPORT_REVIEW_FILE_DIGEST_MISMATCH')
  assert.equal((await whole(gzipSync(small.subarray(1)))).status, 400)
  assert.deepEqual(f.status().missingFiles, [firstPath])
  assert.deepEqual((await whole(gzipSync(small))).body.missingFiles, [])
  assert.deepEqual(readFileSync(path.join(f.directory, firstPath)), small)
  const large = await fixture(t)
  assert.equal((await large.send(large.url(firstPath), 'PUT', gzipSync(bytes), gz)).status, 400)
  assert.deepEqual(large.status().missingFiles, [firstPath])
})

test('the real client compresses only when the server announces it, and replays a dropped part', async t => {
  for (const announced of [true, false]) {
    await t.test(announced ? 'current server' : 'server without the announcement', async t => {
      const f = await fixture(t)
      const source = path.join(f.root, 'source')
      mkdirSync(path.join(source, 'sources'), { recursive: true })
      writeFileSync(path.join(source, firstPath), bytes)
      const puts = []
      const timelinePath = path.join(f.root, 'timing.jsonl')
      const stop = new Error('uploaded')
      await assert.rejects(uploadReviewBundle({ paperDir: source, manifest: f.manifest, resolveReviewFile: path.join,
        timelinePath, concurrency: 1, retryDelaysMs: [0],
        api: async (pathname, init) => {
          if (pathname.endsWith('/finalize')) throw stop // these bytes are not a real paper
          if (init.method === 'PUT') {
            puts.push(init)
            if (puts.length === 2) throw new TypeError('fetch failed')
          }
          const { status, body } = await f.send(new URL(pathname, f.base), init.method, init.body, init.headers)
          assert(status < 300, JSON.stringify(body))
          if (pathname.endsWith('/revisions') && !announced) delete body.uploadEncodings
          return body
        } }), stop)
      assert.deepEqual(readFileSync(path.join(f.directory, firstPath)), bytes)
      assert.equal(puts.length, 4)
      assert.equal(puts[1].headers['content-range'], puts[2].headers['content-range'])
      assert.equal(puts[0].headers['content-encoding'], announced ? 'gzip' : undefined)
      assert.deepEqual(announced ? gunzipSync(puts[0].body) : puts[0].body, bytes.subarray(0, partSize))
      const timing = JSON.parse(readFileSync(timelinePath, 'utf8').trim())
      assert.equal(timing.uploadedBytes, bytes.length)
      assert(announced ? timing.sentBytes < bytes.length / 100 : timing.sentBytes === bytes.length)
    })
  }
})

test('a PUT that goes silent halfway times out and its replay waits out the dead request', async t => {
  const f = await fixture(t, [firstPath], null, { requestTimeout: 700, connectionsCheckingInterval: 20 })
  const source = path.join(f.root, 'source')
  mkdirSync(path.join(source, 'sources'), { recursive: true })
  writeFileSync(path.join(source, firstPath), bytes)
  const revision = { id: null, state: 'uploading', finalizedAt: null }
  const stop = new Error('uploaded')
  let puts = 0
  let timeouts = 0
  let silent
  t.after(() => silent?.destroy())
  await assert.rejects(uploadReviewBundle({ paperDir: source, manifest: f.manifest, resolveReviewFile: path.join,
    timelinePath: path.join(f.root, 'timing.jsonl'), concurrency: 1,
    retryDelaysMs: Array(8).fill(20), putTimeoutMs: 250,
    observe: async () => revision.id && { ...revision, paperId: f.manifest.paperId },
    api: async (pathname, init) => {
      if (pathname.endsWith('/finalize')) throw stop
      if (init.method === 'PUT') {
        assert.equal(init.timeoutMs, 250)
        if (++puts === 1) {
          // The line dies without a close: the server keeps the request, and the file lease, open.
          silent = httpRequest(f.url(firstPath), { method: 'PUT', headers: {
            authorization: 'Bearer parts-test', ...init.headers, expect: '100-continue' } })
          silent.on('error', () => {})
          silent.flushHeaders()
          await once(silent, 'continue')
          silent.write(init.body.subarray(0, init.body.byteLength / 2))
          await delay(init.timeoutMs)
          throw new DOMException('timed out', 'TimeoutError')
        }
      }
      const response = await fetch(new URL(pathname, f.base), { method: init.method, body: init.body,
        headers: { authorization: 'Bearer parts-test', ...init.headers },
        ...(init.timeoutMs && { signal: AbortSignal.timeout(init.timeoutMs) }) })
        .catch(error => { if (error.name === 'TimeoutError') timeouts++; throw error })
      const body = await response.json()
      assert(response.ok, JSON.stringify(body))
      if (pathname.endsWith('/revisions')) {
        Object.assign(revision, { id: body.revision.id })
        body.revision.bundleDigest ??= f.manifest.bundleDigest
      }
      return body
    } }), stop)
  assert(timeouts >= 1, 'a replay queued behind the dead request')
  assert.deepEqual(readFileSync(path.join(f.directory, firstPath)), bytes)
})

test('a mark refused by a locked database keeps the installed file; the next request finishes it', async t => {
  const f = await fixture(t)
  const destination = path.join(f.directory, firstPath)
  const lock = new DatabaseSync(path.join(f.root, 'review.sqlite'))
  t.after(() => lock.close())
  async function refusedLastPart() {
    intermediate(await f.put(0), partSize)
    intermediate(await f.put(1), 2 * partSize)
    lock.exec('BEGIN IMMEDIATE')
    try {
      const refused = await f.put(2)
      assert.equal(refused.status, 409)
      assert.equal(refused.body.code, 'IMPORT_REVIEW_PROMOTION_BUSY')
    } finally { lock.exec('ROLLBACK') }
    assert.deepEqual(f.status().missingFiles, [firstPath])
  }
  await refusedLastPart()
  // Bytes that changed on disk are never taken over: the file is sent again.
  chmodSync(destination, 0o600)
  writeFileSync(destination, Buffer.alloc(bytes.length))
  assert.equal((await f.put(2)).status, 409)
  assert.deepEqual(f.status().missingFiles, [firstPath])
  await refusedLastPart()
  assert.deepEqual((await f.put(2)).body.missingFiles, [])
  assert.deepEqual(readFileSync(destination), bytes)
})
