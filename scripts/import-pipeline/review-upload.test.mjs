import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { hostname, networkInterfaces, tmpdir } from 'node:os'
import path from 'node:path'
import { buffer } from 'node:stream/consumers'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { receiveVerifiedUpload } from '../../server/import-ops/receiveVerifiedUpload.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { assertSubmissionPaper, boundOcrReceipt, matchingOcr, ocrDeclarationNeedsBase, strandedUploads } from './review.mjs'
import { finishSubmissionHandoff } from './fast-import.mjs'
import { withReviewPaperLock } from './review-target.mjs'
import { readUploadReceipt, reconcileRevision, uploadFailureText, uploadReviewBundle, writeUploadReceipt } from './lib-review-upload.mjs'

const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const PART_BYTES = 1024 * 1024

test('push-ocr CLI reconciles a lost part reply, then replays that part over HTTP', { timeout: 20_000 }, async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'eqb-review-cli-put-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pipeline = path.join(root, 'scripts/import-pipeline')
  mkdirSync(path.join(pipeline, 'papers'), { recursive: true })
  mkdirSync(path.join(root, '.amp'))
  for (const dir of ['server', 'shared', 'import-ops', 'scripts/lib', 'scripts/similar']) {
    symlinkSync(path.resolve(import.meta.dirname, '../..', dir), path.join(root, dir))
  }
  for (const file of readdirSync(import.meta.dirname).filter(name => name.endsWith('.mjs'))) {
    symlinkSync(path.join(import.meta.dirname, file), path.join(pipeline, file))
  }
  const previous = process.env.EQB_OCR_REVIEW_FIXTURE_ONLY
  process.env.EQB_OCR_REVIEW_FIXTURE_ONLY = '1'
  let writeSyntheticSource
  try {
    ({ writeSyntheticSource } = await import('../verify-import-review-ocr-confirmation.mjs'))
  } finally {
    if (previous === undefined) delete process.env.EQB_OCR_REVIEW_FIXTURE_ONLY
    else process.env.EQB_OCR_REVIEW_FIXTURE_ONLY = previous
  }
  const staging = path.join(root, 'source')
  const { manifest: { paperId } } = writeSyntheticSource(staging)
  const filePath = 'config.json'
  const config = path.join(staging, filePath)
  const original = readFileSync(config)
  const total = 3 * PART_BYTES + 47
  const expected = Buffer.concat([original, Buffer.alloc(total - original.length, 32)])
  writeFileSync(config, expected)
  renameSync(staging, path.join(pipeline, 'papers', paperId))

  const base = '/api/import-agent-reviews/revisions'
  const revisionId = 'rev-file-parts'
  const credential = 'synthetic-import-token'
  const operations = [], errors = [], parts = []
  let revision
  let stored = 0
  const server = createServer(async (req, res) => {
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    try {
      operations.push(req.method)
      assert.equal(req.headers.authorization, `Bearer ${credential}`)
      if (req.method === 'GET') {
        assert.equal(req.url, `/api/import-agent-reviews/papers/${paperId}`)
        const latest = revision?.finalizedAt ? revision : null
        return json(200, { paperId, revisions: revision ? [revision] : [],
          latest, latestRevisionId: latest?.id ?? null })
      }
      if (req.method === 'POST' && req.url === base) {
        const manifest = JSON.parse(await buffer(req))
        const created = !revision
        assert.equal(manifest.paperId, paperId)
        if (created) revision = { id: revisionId, paperId, reviewKind: 'ocr', state: 'uploading',
          bundleDigest: manifest.bundleDigest, finalizedAt: null, manifest }
        else assert.deepEqual(manifest, revision.manifest)
        return json(created ? 201 : 200, { revision, created, missingFiles: [filePath], filePartBytes: PART_BYTES })
      }
      if (req.method === 'PUT') {
        assert.equal(req.url, `${base}/${revisionId}/files?path=${encodeURIComponent(filePath)}`)
        const file = revision.manifest.files.find(item => item.path === filePath)
        assert.equal(file.byteLength, total)
        assert.equal(req.headers['content-type'], file.mediaType)
        const match = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(req.headers['content-range'])
        assert(match)
        const [start, end, declaredTotal] = match.slice(1).map(Number)
        assert.equal(declaredTotal, total)
        assert.equal(end, Math.min(start + PART_BYTES, total) - 1)
        assert.equal(req.headers['content-length'], String(end - start + 1))
        assert(start <= stored)
        const bytes = await buffer(req)
        assert.deepEqual(bytes, expected.subarray(start, end + 1))
        operations.push(start)
        if (start === stored) {
          parts.push(bytes)
          stored = end + 1
          if (start === PART_BYTES) return req.socket.destroy()
        }
        if (stored < total) return json(200, { filePart: { nextOffset: stored } })
        assert.equal(digest(Buffer.concat(parts)), file.sha256)
        return json(200, { revision, files: [{ ...file, uploadedAt: 'uploaded' }], missingFiles: [] })
      }
      assert.equal(req.method, 'POST')
      assert.equal(req.url, `${base}/${revisionId}/finalize`)
      assert.equal(stored, total)
      Object.assign(revision, { state: 'awaiting_review', finalizedAt: new Date().toISOString() })
      return req.socket.destroy() // finalized, but the reply is lost
    } catch (error) {
      errors.push(error)
      json(500, { error: error.message })
    }
  })
  // IPv6 loopback exercises reconciliation with the remote upload policy (only
  // 127.0.0.1/localhost count as a local Review). A host without IPv6 (the cloud sandbox,
  // listen ::1 -> EAFNOSUPPORT) uses its own non-loopback IPv4 address, also remote.
  const remoteHost = await new Promise(resolve => {
    const probe = createServer()
    probe.once('error', () => resolve(Object.values(networkInterfaces()).flat()
      .find(address => address?.family === 'IPv4' && !address.internal)?.address ?? null))
    probe.listen(0, '::1', () => probe.close(() => resolve('::1')))
  })
  if (!remoteHost) return t.skip('no IPv6 loopback and no non-loopback IPv4 address')
  server.listen(0, remoteHost)
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    return new Promise(resolve => server.close(resolve))
  })
  const origin = `http://${remoteHost === '::1' ? '[::1]' : remoteHost}:${server.address().port}`
  writeFileSync(path.join(root, '.amp/import-review-origin'), origin)
  const run = () => promisify(execFile)(process.execPath, [
    '--preserve-symlinks-main', path.join(pipeline, 'review.mjs'), 'push-ocr', paperId,
  ], {
    cwd: root,
    env: { ...process.env, QUESTION_BANK_BUILD_ID: 'synthetic',
      QUESTION_BANK_IMPORT_OPS_ORIGIN: origin, QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN: credential },
    timeout: 8000,
  })
  // BUB-738: the lost part is replayed in the same run, after a read that this upload is still ours.
  // Finalize is sent once: its lost reply ends the run as UNKNOWN, and the next run only reads.
  await assert.rejects(run(), { code: 1, stderr: /UNKNOWN:/u })
  assert.deepEqual(operations.splice(0), ['GET', 'POST', 'GET', 'PUT', 0, 'PUT', PART_BYTES,
    'GET', 'PUT', PART_BYTES, 'PUT', 2 * PART_BYTES, 'PUT', 3 * PART_BYTES, 'GET', 'POST'])
  const { stdout } = await run()
  assert.equal(JSON.parse(stdout).revisionId, revisionId)
  assert.deepEqual(operations, ['GET'])
  assert.deepEqual(errors, [])
})

function partFixture(t, { registration = { filePartBytes: PART_BYTES },
  byteLength = 2 * PART_BYTES + 5, reply } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-upload-parts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bytes = Buffer.alloc(byteLength, 7)
  const file = { path: 'large file.bin', byteLength, mediaType: 'application/octet-stream', sha256: digest(bytes) }
  const revision = { id: 'rev-file-parts' }
  const status = { revision, files: [{ ...file, uploadedAt: 'uploaded' }], missingFiles: [] }
  writeFileSync(path.join(dir, file.path), bytes)
  const timelinePath = path.join(dir, 'timing.jsonl')
  const requests = []
  let finalized = 0
  const run = () => uploadReviewBundle({
    paperDir: dir, manifest: { paperId: 'paper-test', files: [file] },
    resolveReviewFile: path.join, timelinePath, concurrency: 1,
    api: async (pathname, init) => {
      if (pathname.endsWith('/revisions')) {
        return { revision, missingFiles: [file.path], ...registration }
      }
      if (pathname.endsWith('/finalize')) {
        finalized++
        return { revision }
      }
      assert.equal(pathname, `/api/import-agent-reviews/revisions/${revision.id}/files?path=${encodeURIComponent(file.path)}`)
      assert.equal(init.method, 'PUT')
      assert.equal(init.headers['content-type'], file.mediaType)
      assert.equal(init.headers['content-length'], String(init.body.byteLength))
      requests.push(init.headers['content-range'])
      return reply(requests.length, status)
    },
  })
  const timing = () => JSON.parse(readFileSync(timelinePath, 'utf8').trim())
  return { run, requests, timing, finalized: () => finalized }
}

test('only the announced numeric 1 MiB limit enables splitting files larger than 1 MiB', async t => {
  const modes = [
    ['no capability', {}, PART_BYTES + 1],
    ['string capability', { filePartBytes: String(PART_BYTES) }, PART_BYTES + 1],
    ['different capability', { filePartBytes: PART_BYTES * 2 }, PART_BYTES + 1],
    ['exact size', { filePartBytes: PART_BYTES }, PART_BYTES],
  ]
  for (const [name, registration, byteLength] of modes) {
    await t.test(name, async t => {
      const f = partFixture(t, { registration, byteLength, reply: () => ({}) })
      await f.run()
      assert.deepEqual(f.requests, [undefined])
      assert.equal(f.finalized(), 1)
      assert.equal(f.timing().uploadedBytes, byteLength)
    })
  }
})

test('a complete upload status can close a large file before the last part', async t => {
  const byteLength = PART_BYTES + 5
  const f = partFixture(t, { byteLength, reply: (_, status) => status })
  await f.run()
  assert.deepEqual(f.requests, [`bytes 0-${PART_BYTES - 1}/${byteLength}`])
  assert.equal(f.finalized(), 1)
  assert.equal(f.timing().uploadedFiles, 1)
  assert.equal(f.timing().uploadedBytes, byteLength)
})

test('a rerun replays the first part and jumps to what the server already holds', async t => {
  const byteLength = 3 * PART_BYTES + 5
  const f = partFixture(t, { byteLength, reply: (attempt, status) => attempt === 3 ? status
    : { filePart: { nextOffset: (attempt + 1) * PART_BYTES } } })
  await f.run()
  assert.deepEqual(f.requests, [0, 2 * PART_BYTES, 3 * PART_BYTES]
    .map(start => `bytes ${start}-${Math.min(start + PART_BYTES, byteLength) - 1}/${byteLength}`))
})

test('local part retry repeats only the lost part and reports file-level metrics', async t => {
  const byteLength = 2 * PART_BYTES + 5
  const f = partFixture(t, { byteLength, reply: (attempt, status) => {
    const metrics = { totalMs: attempt, durationsMs: { receive: attempt } }
    if (attempt === 1) return { filePart: { nextOffset: PART_BYTES }, metrics }
    if (attempt === 2) throw Object.assign(new TypeError('lost response'), { metrics })
    if (attempt === 3) return { filePart: { nextOffset: 2 * PART_BYTES }, metrics }
    return { ...status, metrics }
  } })
  await f.run()
  assert.deepEqual(f.requests, [
    `bytes 0-${PART_BYTES - 1}/${byteLength}`,
    `bytes ${PART_BYTES}-${2 * PART_BYTES - 1}/${byteLength}`,
    `bytes ${PART_BYTES}-${2 * PART_BYTES - 1}/${byteLength}`,
    `bytes ${2 * PART_BYTES}-${byteLength - 1}/${byteLength}`,
  ])
  assert.equal(f.finalized(), 1)
  const timing = f.timing()
  assert.equal(timing.uploadedFiles, 1)
  assert.equal(timing.uploadedBytes, byteLength)
  assert.equal(timing.putAttempts, 2)
  assert.equal(timing.putRetries, 1)
  assert.deepEqual(timing.putMetrics, {
    count: 1, totalMs: 10, maxTotalMs: 10,
    durationsMs: { receive: 10 }, maxDurationsMs: { receive: 10 },
  })
})

test('invalid part offsets and incomplete upload statuses stop before finalize', async t => {
  const byteLength = 2 * PART_BYTES + 5
  for (const nextOffset of [0, PART_BYTES - 1, PART_BYTES + 1, '1048576', 1.5, byteLength, 3 * PART_BYTES]) {
    await t.test(`offset ${JSON.stringify(nextOffset)}`, async t => {
      const f = partFixture(t, { byteLength, reply: () => ({ filePart: { nextOffset } }) })
      await assert.rejects(f.run(), /Invalid Review file part offset/u)
      assert.equal(f.requests.length, 1)
      assert.equal(f.finalized(), 0)
      assert.equal(f.timing().uploadedFiles, 0)
    })
  }
  await t.test('aligned EOF', async t => {
    const byteLength = 2 * PART_BYTES
    const f = partFixture(t, { byteLength, reply: () => ({ filePart: { nextOffset: byteLength } }) })
    await assert.rejects(f.run(), /Invalid Review file part offset/u)
    assert.equal(f.requests.length, 1)
    assert.equal(f.finalized(), 0)
  })
  const invalidStatuses = [
    ['empty', () => ({})],
    ['wrong revision', status => ({ ...status, revision: { id: 'rev-other' } })],
    ['missing file row', status => ({ ...status, files: [] })],
    ['still missing', status => ({ ...status, missingFiles: [status.files[0].path] })],
  ]
  for (const [name, invalid] of invalidStatuses) {
    await t.test(`final status ${name}`, async t => {
      const f = partFixture(t, { byteLength, reply: (attempt, status) => attempt < 3
        ? { filePart: { nextOffset: attempt * PART_BYTES } } : invalid(status) })
      await assert.rejects(f.run(), /Missing completed Review upload status/u)
      assert.equal(f.requests.length, 3)
      assert.equal(f.finalized(), 0)
      assert.equal(f.timing().uploadedBytes, 0)
    })
  }
})

async function fixture(t, { status = 503, failures = 0, lostResponse = false,
  missingPaths = null, unknownPath = false, requestDelay = 60, failPhase = null,
  metrics = false } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-upload-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const files = Array.from({ length: 8 }, (_, i) => {
    const bytes = Buffer.alloc(4096 + i, i)
    const name = `file ${i}.bin`
    writeFileSync(path.join(dir, name), bytes)
    return { path: name, byteLength: bytes.length, sha256: digest(bytes), mediaType: 'application/octet-stream' }
  })
  const manifest = { paperId: 'paper-test', files }
  const received = new Map()
  const attempts = new Map()
  const state = { active: 0, maximum: 0, finalized: 0, manifestCalls: 0, serverErrors: [] }
  const requested = missingPaths ?? files.map(f => f.path)
  const telemetry = (operation, durationsMs, failedStage = null) => metrics ? { metrics: {
    operation, outcome: failedStage ? 'failed' : 'succeeded', failedStage,
    durationsMs, totalMs: Object.values(durationsMs).reduce((sum, value) => sum + value, 0),
  } } : {}
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const json = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    try {
      if (req.method === 'PUT') {
        state.active++
        state.maximum = Math.max(state.maximum, state.active)
        try {
          const name = url.searchParams.get('path')
          const attempt = (attempts.get(name) || 0) + 1
          attempts.set(name, attempt)
          await delay(requestDelay)
          if (name === files[0].path && attempt <= failures) {
            req.resume()
            json(status, { error: 'simulated failure' })
            return
          }
          const file = files.find(f => f.path === name)
          const destination = path.join(dir, `stored-${name}`)
          const verified = await receiveVerifiedUpload(req, destination, file)
          received.set(name, verified)
          if (lostResponse && name === files[0].path && attempt === 1) {
            req.socket.destroy()
            return
          }
          json(200, telemetry('put', {
            status: attempt, receive: attempt > 1 ? 0 : 2, adoption: 3, installationAndMark: 4,
          }))
        } finally {
          state.active--
        }
      } else if (url.pathname.endsWith('/finalize')) {
        state.finalized++
        assert.equal(state.active, 0, 'finalize must wait for all active PUTs')
        assert.equal(received.size, requested.length)
        const timing = telemetry('finalize', {
          status: 1, fileHash: 2, projection: 3, identityAndReport: 4, inventory: 5, transactionAndPreview: 6,
        }, failPhase === 'finalize' ? 'projection' : null)
        if (failPhase === 'finalize') return json(503, timing)
        json(200, { revision: { id: 'rev-test', state: 'awaiting_review' }, ...timing })
      } else {
        state.manifestCalls++
        let body = ''
        for await (const chunk of req) body += chunk
        assert.deepEqual(JSON.parse(body), manifest)
        if (failPhase === 'manifest') return json(503, {})
        json(201, { revision: { id: 'rev-test' }, missingFiles: unknownPath ? ['unknown'] : requested,
          ...telemetry('register', { registration: 1, reuse: 2 }) })
      }
    } catch (error) {
      state.serverErrors.push(error)
      json(500, { error: error.message })
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const api = async (pathname, init) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${pathname}`, init)
    const body = await response.json()
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), {
      status: response.status, ...(body.metrics ? { metrics: body.metrics } : {}),
    })
    return body
  }
  const localOrigin = `http://127.0.0.1:${server.address().port}`
  const run = (concurrency, retainLocalReceipt = false) => uploadReviewBundle({
    paperDir: dir, manifest, api, resolveReviewFile: path.join,
    timelinePath: path.join(dir, 'timing.jsonl'), concurrency,
    ...(retainLocalReceipt ? { localOrigin } : {}),
  })
  const timing = () => JSON.parse(readFileSync(path.join(dir, 'timing.jsonl'), 'utf8').trim())
  return { dir, manifest, run, timing, state, received, attempts, localOrigin }
}

test('local HTTP: successful upload returns the ID of its exact loopback receipt', async t => {
  const f = await fixture(t, { missingPaths: [] })
  const result = await f.run(1, true)
  assert.match(result.localUploadId, /^[0-9a-f-]{36}$/u)
  assert.deepEqual(f.timing().localReceipt,
    { uploadId: result.localUploadId, origin: f.localOrigin, revisionId: result.revision.id })
  const failed = await fixture(t, { missingPaths: [], failPhase: 'finalize' })
  await assert.rejects(failed.run(1, true), /HTTP 503/)
  assert(!failed.timing().localReceipt)
})

test('local HTTP: parallel and serial produce identical verified bytes and finalize results', async t => {
  const serial = await fixture(t)
  const parallel = await fixture(t)
  const started = performance.now()
  const a = await serial.run(1)
  const serialMs = performance.now() - started
  const parallelStarted = performance.now()
  const b = await parallel.run(4)
  const parallelMs = performance.now() - parallelStarted
  assert.deepEqual(a, b)
  assert.deepEqual([...serial.received].sort(), [...parallel.received].sort())
  assert.equal(serial.state.maximum, 1)
  assert.equal(parallel.state.maximum, 4)
  for (const f of [serial, parallel]) {
    assert.equal(f.state.finalized, 1)
    assert.deepEqual(f.state.serverErrors, [])
    assert.equal(f.timing().uploadedFiles, 8)
    assert.equal(f.timing().uploadedBytes, f.manifest.files.reduce((sum, f) => sum + f.byteLength, 0))
    assert.equal(f.timing().putAttempts, 8)
    assert.equal(f.timing().putRetries, 0)
    assert.equal(f.timing().completed, true)
    assert.ok(f.timing().putWallSeconds > 0)
    // putSeconds sums every request, wall time is measured once. Bounds that hold however
    // busy the runner is: each of the 8 PUTs waits the fixture's 60 ms, and requests run at
    // most state.maximum at a time inside the wall window. (The old ">= 0.9 x wall" failed on
    // a busy runner on 2026-12-21, 5cd8ea12 verify-1: reading files between PUTs is outside
    // the request time and took more than a tenth of the wall time.)
    assert.ok(f.timing().putSeconds >= 8 * 0.06, `putSeconds ${f.timing().putSeconds} covers the 8 delayed PUTs`)
    assert.ok(f.timing().putSeconds <= f.timing().putWallSeconds * f.state.maximum + 0.005,
      `putSeconds ${f.timing().putSeconds} fits ${f.state.maximum} at a time in ${f.timing().putWallSeconds} s`)
    assert.ok(f.timing().finalizeSeconds > 0)
    for (const field of ['registerMetrics', 'putMetrics', 'finalizeMetrics']) {
      assert.equal(Object.hasOwn(f.timing(), field), false, `${field} stays absent on legacy servers`)
    }
  }
  // Report timings without making correctness depend on scheduler performance.
  t.diagnostic(`serial=${serialMs.toFixed(1)}ms parallel=${parallelMs.toFixed(1)}ms speedup=${(serialMs / parallelMs).toFixed(2)}x`)
})

for (const options of [{ failures: 1 }, { lostResponse: true }]) {
  test(`local HTTP: transient PUT retry (${JSON.stringify(options)}) counts each file once`, async t => {
    const f = await fixture(t, options)
    await f.run(4)
    assert.equal(f.attempts.get(f.manifest.files[0].path), 2)
    assert.equal(f.timing().uploadedFiles, 8)
    assert.equal(f.timing().uploadedBytes, f.manifest.files.reduce((sum, f) => sum + f.byteLength, 0))
    assert.equal(f.timing().putAttempts, 9)
    assert.equal(f.timing().putRetries, 1)
    assert.equal(f.timing().completed, true)
    assert.deepEqual(f.state.serverErrors, [])
  })
}

for (const [status, expectedAttempts] of [[503, 3], [400, 1], [401, 1], [409, 1]]) {
  test(`local HTTP: HTTP ${status} failure drains workers and never finalizes`, async t => {
    const f = await fixture(t, { status, failures: 99 })
    await assert.rejects(f.run(4), new RegExp(`HTTP ${status}`))
    assert.equal(f.state.active, 0)
    assert.equal(f.state.finalized, 0)
    assert.equal(f.attempts.get(f.manifest.files[0].path), expectedAttempts)
    assert.equal(f.timing().uploadedFiles, f.received.size)
    assert.equal(f.timing().completed, false)
    assert.equal(f.timing().finalizeSeconds, 0)
    assert.deepEqual(f.state.serverErrors, [])
  })
}

test('local HTTP: resume uploads only missing files; unknown paths fail before any PUT', async t => {
  const resumed = await fixture(t, { missingPaths: ['file 2.bin'] })
  await resumed.run(4)
  assert.equal(resumed.timing().manifestFiles, 8)
  assert.equal(resumed.timing().uploadedFiles, 1)
  assert.equal(resumed.timing().uploadedBytes, 4098)
  assert.equal(resumed.timing().reusedFiles, 7)
  assert.equal(resumed.timing().reusedBytes, resumed.manifest.files.reduce((sum, f) => sum + f.byteLength, 0) - 4098)
  const complete = await fixture(t, { missingPaths: [] })
  await complete.run(4)
  assert.equal(complete.timing().uploadedFiles, 0)
  assert.equal(complete.timing().reusedFiles, 8)
  assert.equal(complete.timing().reusedBytes, complete.manifest.files.reduce((sum, f) => sum + f.byteLength, 0))
  assert.equal(complete.state.finalized, 1)
  const unknown = await fixture(t, { unknownPath: true })
  await assert.rejects(unknown.run(4), /unknown file/)
  assert.equal(unknown.attempts.size, 0)
  assert.equal(unknown.state.finalized, 0)
})

test('local HTTP: metrics record registration, aggregate PUT/replay phases and successful finalize', async t => {
  const f = await fixture(t, { metrics: true, lostResponse: true, requestDelay: 0 })
  await f.run(4)
  const timing = f.timing()
  assert.deepEqual(timing.registerMetrics, {
    operation: 'register', outcome: 'succeeded', failedStage: null,
    durationsMs: { registration: 1, reuse: 2 }, totalMs: 3,
  })
  assert.deepEqual(timing.putMetrics, {
    count: 8, totalMs: 79, maxTotalMs: 10,
    durationsMs: { status: 9, receive: 14, adoption: 24, installationAndMark: 32 },
    maxDurationsMs: { status: 2, receive: 2, adoption: 3, installationAndMark: 4 },
  })
  assert.equal(timing.finalizeMetrics.operation, 'finalize')
  assert.equal(timing.finalizeMetrics.outcome, 'succeeded')
  assert.equal(timing.finalizeMetrics.durationsMs.transactionAndPreview, 6)
  assert.equal(timing.reusedFiles, 0)
  assert.equal(timing.reusedBytes, 0)
  assert.deepEqual(f.state.serverErrors, [])
})

test('local HTTP: reused files need no PUT and failed finalize retains metrics', async t => {
  const f = await fixture(t, { metrics: true, missingPaths: [], failPhase: 'finalize' })
  await assert.rejects(f.run(4), /HTTP 503/)
  const timing = f.timing()
  assert.equal(timing.reusedFiles, 8)
  assert.equal(timing.reusedBytes, f.manifest.files.reduce((sum, file) => sum + file.byteLength, 0))
  assert.equal(timing.finalizeMetrics.outcome, 'failed')
  assert.equal(timing.finalizeMetrics.failedStage, 'projection')
  assert.equal(timing.finalizeMetrics.durationsMs.fileHash, 2)
  assert.equal(Object.hasOwn(timing, 'putMetrics'), false)
  assert.equal(timing.completed, false)
  assert.deepEqual(f.state.serverErrors, [])
})

for (const failPhase of ['manifest', 'finalize']) {
  test(`local HTTP: ${failPhase} is never retried`, async t => {
    const f = await fixture(t, { failPhase })
    await assert.rejects(f.run(4), /HTTP 503/)
    assert.equal(f.state.manifestCalls, 1)
    assert.equal(f.state.finalized, failPhase === 'finalize' ? 1 : 0)
    assert.equal(f.timing().completed, false)
  })
}

test('production resumes the frozen manifest through lost PUT and finalize replies', async t => {
  const { dir, manifest } = await fixture(t)
  const { paperId } = manifest
  Object.assign(manifest, { producerBuildId: 'old-build', bundleDigest: digest('frozen') })
  const revision = { paperId, id: 'rev-own', bundleDigest: manifest.bundleDigest, reviewKind: 'candidate',
    state: 'uploading', finalizedAt: null, manifest }
  const stranded = { ...revision, id: 'rev-old', bundleDigest: digest('old invalid report') }
  const status = { paperId, latest: null, latestRevisionId: null, revisions: [stranded] }
  const observe = () => reconcileRevision(status, manifest, 'candidate', null, [stranded])
  const missing = new Set(manifest.files.slice(0, 2).map(file => file.path))
  const operations = []
  const api = async (route, init) => {
    operations.push(init.method)
    if (route.endsWith('/revisions')) {
      assert.deepEqual(JSON.parse(init.body), manifest)
      const created = !status.revisions.includes(revision)
      if (created) status.revisions.push(revision)
      return { revision, created, missingFiles: [...missing] }
    }
    if (init.method === 'PUT') {
      assert(missing.delete(decodeURIComponent(route.split('path=')[1])))
      if (missing.size) throw new TypeError('lost PUT reply')
      return {}
    }
    assert.equal(missing.size, 0)
    Object.assign(revision, { finalizedAt: '2026-01-01', state: 'awaiting_review' })
    Object.assign(status, { latest: revision, latestRevisionId: revision.id })
    throw new TypeError('lost finalize reply')
  }
  const run = () => uploadReviewBundle({ paperDir: dir, manifest, api, resolveReviewFile: path.join,
    timelinePath: path.join(dir, 'production.jsonl'), concurrency: 1, observe, retryDelaysMs: [] })
  status.revisions.push({ ...stranded, id: 'rev-foreign' })
  await assert.rejects(run, /UNKNOWN/)
  assert.deepEqual(operations, [])
  status.revisions.pop()
  await assert.rejects(run, /lost PUT/)
  await assert.rejects(run, /lost finalize/)
  assert.deepEqual(await run(), { revision, reconciled: true })
  assert.deepEqual(operations, ['POST', 'PUT', 'POST', 'PUT', 'POST'])
})

test('production replays a dropped PUT only while the upload is still its own', async t => {
  const { dir, manifest } = await fixture(t)
  Object.assign(manifest, { bundleDigest: digest('frozen') })
  const dropped = () => new TypeError('fetch failed')
  const unread = () => new Error('UNKNOWN: fetch failed', { cause: dropped() })
  async function attempt({ observations, puts, delays = [0, 0, 0] }) {
    const revision = { paperId: manifest.paperId, id: 'rev-own', bundleDigest: manifest.bundleDigest,
      state: 'uploading', finalizedAt: null }
    const calls = []
    const next = (queue, fallback) => {
      const value = queue.length ? queue.shift() : fallback
      if (value instanceof Error) throw value
      return value
    }
    const timelinePath = path.join(dir, `replay-${Math.random()}.jsonl`)
    const run = uploadReviewBundle({ paperDir: dir, manifest, resolveReviewFile: path.join, timelinePath,
      concurrency: 1, retryDelaysMs: delays,
      observe: async () => { calls.push('read'); return next(observations, revision) },
      api: async route => {
        if (route.endsWith('/revisions')) {
          return { revision, created: false, missingFiles: [manifest.files[0].path] }
        }
        if (route.endsWith('/finalize')) {
          calls.push('finalize')
          Object.assign(revision, { state: 'awaiting_review', finalizedAt: 'now' })
          return { revision }
        }
        calls.push('put')
        return next(puts, {})
      } })
    const error = await run.then(() => null, value => value)
    return { calls, error, timing: JSON.parse(readFileSync(timelinePath, 'utf8').trim()) }
  }
  const own = { id: 'rev-own', state: 'uploading', finalizedAt: null, paperId: manifest.paperId,
    bundleDigest: manifest.bundleDigest }
  const lateRead = await attempt({ observations: [own, own, unread()], puts: [] })
  assert.equal(lateRead.error, null)
  assert.deepEqual(lateRead.calls, ['read', 'read', 'put', 'read', 'read', 'finalize', 'read'])
  const resumed = await attempt({ observations: [own, own, unread()], puts: [dropped()] })
  assert.equal(resumed.error, null)
  assert.deepEqual(resumed.calls, ['read', 'read', 'put', 'read', 'read', 'put', 'read', 'finalize', 'read'])
  assert.equal(resumed.timing.putRetries, 2)
  const locked = Object.assign(new Error('busy'), { status: 409, code: 'IMPORT_REVIEW_PROMOTION_BUSY' })
  const waited = await attempt({ observations: [], puts: [locked] })
  assert.equal(waited.error, null)
  assert.equal(waited.calls.filter(call => call === 'put').length, 2)
  const taken = await attempt({ observations: [own, own, { ...own, id: 'rev-other' }], puts: [dropped()] })
  assert.match(taken.error.message, /UNKNOWN: 上传目标变化/u)
  assert.deepEqual(taken.calls, ['read', 'read', 'put', 'read'])
  const exhausted = await attempt({ observations: [], puts: [dropped(), dropped(), dropped()], delays: [0, 0] })
  assert.match(exhausted.error.message, /fetch failed/u)
  assert.equal(exhausted.calls.filter(call => call === 'put').length, 3)
  assert(!exhausted.calls.includes('finalize'))
  const refused = await attempt({ observations: [], puts: [Object.assign(new Error('mismatch'), { status: 409 })] })
  assert.equal(refused.calls.filter(call => call === 'put').length, 1)
})

test('a busy review database tells the operator to rerun the same command (BUB-738)', () => {
  const busy = Object.assign(new Error('409 IMPORT_REVIEW_PROMOTION_BUSY 正忙'), { code: 'IMPORT_REVIEW_PROMOTION_BUSY' })
  assert.match(uploadFailureText(busy), /^409 IMPORT_REVIEW_PROMOTION_BUSY 正忙（.*已传的文件都在.*重跑同一条命令.*不会从头重传.*）$/u)
  assert.equal(uploadFailureText(new Error('fetch failed')), 'fetch failed')
})

test('candidate referencing loopback OCR fails the production receipt check', async t => {
  const { dir, manifest } = await fixture(t)
  const file = 'agent-ocr-correction-report-v2.json'
  const report = { ocrRevisionId: 'rev-local', ocrConfirmationId: 'local-confirmation' }
  writeFileSync(path.join(dir, file), JSON.stringify(report))
  await assert.rejects(() => boundOcrReceipt(dir, { ...manifest, files: [{ path: file }],
    ocrCorrectionReportDigest: digestJson(report) }, async () => ({ receipt: {
      schemaVersion: 'web-import-ocr-review-confirmation-v1', paperId: manifest.paperId, revisionId: 'rev-production',
    } })), /exact historical correction binding/)
})

test('an absent production OCR needs upload, an exact evidence match reuses its revision', () => {
  const projection = { sourceSetDigest: digest('source'), evidenceDigest: digest('evidence') }
  const ocr = { reviewKind: 'ocr', manifest: projection }
  assert.equal(matchingOcr([], projection), undefined)
  assert.equal(matchingOcr([{ ...ocr, manifest: { ...projection, evidenceDigest: digest('other') } }, ocr], projection), ocr)
})

test('a local OCR correction needs its base only where the paper already has another revision (BUB-667)', t => {
  const paperDir = mkdtempSync(path.join(tmpdir(), 'ocr-declaration-'))
  t.after(() => rmSync(paperDir, { recursive: true, force: true }))
  assert.equal(ocrDeclarationNeedsBase(paperDir, [{ id: 'rev-old' }]), false, 'no declaration')
  writeFileSync(path.join(paperDir, 'ocr-revision-declaration.json'), '{}')
  assert.equal(ocrDeclarationNeedsBase(paperDir, []), false, 'first submission')
  assert.equal(ocrDeclarationNeedsBase(paperDir, [{ id: 'rev-ocr' }], { id: 'rev-ocr' }), false, 'resumed after its own OCR upload')
  assert.equal(ocrDeclarationNeedsBase(paperDir, [{ id: 'rev-ocr' }, { id: 'rev-old' }], { id: 'rev-ocr' }), true)
  assert.equal(ocrDeclarationNeedsBase(paperDir, [{ id: 'rev-old' }]), true)
})

test('the command paperId binds both OCR and Candidate registration', () => {
  assertSubmissionPaper('paper-one', { paperId: 'paper-one' })
  assert.throws(() => assertSubmissionPaper('paper-one', { paperId: 'paper-two' }), /paperId 不一致/)
})

test('latest finalized reconciliation fills missing screenshots and an unreviewed handoff', async t => {
  const { dir, manifest: { paperId } } = await fixture(t)
  const ctx = { paperId, fast: dir, work: dir, statePath: path.join(dir, 'state.json'),
    state: { steps: { screen: { finishedAt: 'yesterday', result: { skipped: 'offline' } } } } }
  const pushed = { revisionId: 'rev-final', reconciled: true, target: 'https://example.test' }
  let captures = 0
  const capture = async (_, id, qa) => {
    assert.equal(id, pushed.revisionId)
    captures++
    mkdirSync(qa, { recursive: true })
    writeFileSync(path.join(qa, 'screen-tile-00.png'), '')
    return { tiles: 1, url: `https://example.test/?paperId=${paperId}&reviewRevision=${id}` }
  }
  await finishSubmissionHandoff(ctx, pushed, false, capture)
  await finishSubmissionHandoff(ctx, pushed, false, capture)
  assert.equal(captures, 1)
  const report = readFileSync(path.join(dir, 'handoff/校正报告与预处理完成表.md'), 'utf8')
  assert.match(report, /rev-final/)
  assert.match(report, /Screen 和 PDF 待目检/)
})

for (const reviewKind of ['candidate', 'ocr']) {
  test(`reconciliation ignores only other ${reviewKind} uploads older than a finalized latest revision`, () => {
    const paperId = 'paper-test'
    const latest = { paperId, id: 'rev-latest', reviewKind, state: 'approved', finalizedAt: '2026-01-01',
      bundleDigest: digest('latest'), revisionNumber: 8 }
    const upload = { paperId, id: 'rev-upload', reviewKind, state: 'uploading', finalizedAt: null,
      bundleDigest: digest('upload'), revisionNumber: 4 }
    const status = { paperId, latest, latestRevisionId: latest.id, revisions: [latest, upload] }
    const observe = (bundleDigest = digest('new submission')) =>
      reconcileRevision(status, { paperId, bundleDigest }, reviewKind, latest.id)
    assert.equal(observe(), undefined)
    assert.equal(observe(upload.bundleDigest), upload)
    upload.revisionNumber = 9
    assert.throws(() => observe(), /UNKNOWN/)
    upload.revisionNumber = 4
    Object.assign(latest, { state: 'uploading', finalizedAt: null })
    assert.throws(() => observe(latest.bundleDigest), /UNKNOWN/)
  })
}

test('a fresh worktree reconciles stranded Candidates against production OCR history', () => {
  const paperId = 'paper-test'
  const manifest = { paperId, bundleDigest: digest('lecture') }
  const base = { paperId, id: 'rev-base', reviewKind: 'candidate', state: 'approved', finalizedAt: '2026-01-01',
    bundleDigest: digest('base'), revisionNumber: 1 }
  const report = { paperId, ocrRevisionId: 'rev-local' }
  const old = { paperId, id: 'rev-old', reviewKind: 'candidate', state: 'uploading', finalizedAt: null,
    revisionNumber: 2, bundleDigest: digest('old'), manifest: { schemaVersion: 'web-import-review-bundle-v3', ocrCorrectionReportDigest: digestJson(report) } }
  const status = { paperId, latest: base, latestRevisionId: base.id, revisions: [base, old] }
  const observe = report => reconcileRevision(status, manifest, 'candidate', base.id, strandedUploads(status, report))
  assert.equal(observe(), undefined)
  const ocr = { ...base, reviewKind: 'ocr', id: 'rev-production', revisionNumber: 3 }
  status.revisions.push(ocr)
  assert.equal(observe(), undefined)
  old.revisionNumber = 4
  assert.throws(() => observe(), /UNKNOWN/)
  assert.equal(observe(report), undefined)
  assert.throws(() => observe({ ...report, ocrRevisionId: 'rev-other' }), /UNKNOWN/)
  ocr.id = report.ocrRevisionId
  assert.throws(() => observe(report), /UNKNOWN/)
  status.revisions.splice(2)
  delete old.manifest.ocrCorrectionReportDigest
  assert.throws(() => observe(), /UNKNOWN/)
})

test('a truncated upload receipt is absent until replaced after exact finalized reconciliation', async t => {
  const { dir, manifest } = await fixture(t)
  const file = path.join(dir, 'upload-receipt.json')
  writeFileSync(file, '{"revision":')
  assert.equal(readUploadReceipt(file), null)
  const revision = { paperId: manifest.paperId, reviewKind: 'candidate', id: 'rev-latest',
    state: 'awaiting_review', finalizedAt: '2026-01-01', bundleDigest: digest('sealed') }
  const status = { paperId: manifest.paperId, latestRevisionId: revision.id, latest: revision, revisions: [revision] }
  manifest.bundleDigest = revision.bundleDigest
  const result = await uploadReviewBundle({ manifest, api: assert.fail, timelinePath: path.join(dir, 'timing.jsonl'),
    observe: () => reconcileRevision(status, manifest, 'candidate', null, strandedUploads(status)) })
  writeUploadReceipt(file, result)
  assert.deepEqual(readUploadReceipt(file), { revision, reconciled: true })
})

test('only a dead same-host lock owner can be replaced', async t => {
  const { dir } = await fixture(t)
  const lock = path.join(dir, 'review.lock')
  const moduleUrl = new URL('./review-target.mjs', import.meta.url).href
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `import {withReviewPaperLock} from ${JSON.stringify(moduleUrl)}
     await withReviewPaperLock(process.argv[1], () => { process.send('locked'); return new Promise(() => setInterval(() => {}, 1000)) })`, lock],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill() })
  await once(child, 'message')
  const file = path.join(lock, 'owner.json'), owner = JSON.parse(readFileSync(file))
  assert.equal(owner.pid, child.pid)
  assert.equal(owner.host, hostname())
  await assert.rejects(() => withReviewPaperLock(lock, assert.fail), /已持锁/)
  const exited = once(child, 'exit')
  child.kill('SIGKILL')
  await exited
  writeFileSync(file, JSON.stringify({ ...owner, host: 'another-host' }))
  await assert.rejects(() => withReviewPaperLock(lock, assert.fail), /已持锁/)
  writeFileSync(file, JSON.stringify(owner))
  await withReviewPaperLock(lock, () => assert.equal(JSON.parse(readFileSync(file)).pid, process.pid))
})
