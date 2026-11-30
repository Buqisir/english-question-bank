import '../../scripts/lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { appendFileSync, chmodSync, closeSync, existsSync, fstatSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { readJsonRouteBody, runRoutes } from '../router/index.mjs'
import { createImportReviewRoutes } from '../import-review/importReviewRoutes.mjs'
import { createImportReviewStore, reviewBundleDigest } from '../import-review/importReviewStore.mjs'

const partSize = 1048576
const bytes = Buffer.concat([Buffer.alloc(partSize, 1), Buffer.alloc(partSize, 2), Buffer.from('tail')])
const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const firstPath = 'sources/first.bin'
const otherPath = 'sources/other.bin'

async function fixture(t, names = [firstPath], blobStore = null, httpOptions = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'review-file-parts-'))
  const filesRoot = path.join(root, 'files')
  const options = { dbPath: path.join(root, 'review.sqlite'), filesRoot, rendererBuildId: 'parts-test' }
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
    put, url, full: () => send(url(firstPath), 'PUT', bytes),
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
