// BUB-584: a Review file is checked in full before the first header, without
// holding the event loop, and sent from the handle that was checked.
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, get } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'
import '../../scripts/lib/reviewTestLockRoot.mjs'
import { runRoutes } from '../router/index.mjs'
import { createImportReviewRoutes } from './importReviewRoutes.mjs'
import { createImportReviewStore } from './importReviewStore.mjs'
import { storedReviewFileDigest, VERIFY_CHUNK_BYTES } from './verifiedReviewFile.mjs'

const MB = 1024 * 1024
const sha = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const root = mkdtempSync(path.join(tmpdir(), 'verified-review-file-'))
const filesRoot = path.join(root, 'files')
const revisionId = `rev-${randomUUID()}`
const directory = path.join(filesRoot, revisionId)
const RULE = 'listening-review-evidence/a-rule.json'
const contents = {
  'big.pdf': [randomBytes(9 * MB + 17), 'official_answers', 'application/pdf'],
  'empty.txt': [Buffer.alloc(0), 'question_source', 'text/plain'],
  'play.mp3': [randomBytes(2 * MB + 5), 'listening_audio_playback', 'audio/mpeg'],
  [RULE]: [Buffer.from(JSON.stringify(Array.from({ length: 400_000 }, (_, i) => i))), 'listening_review_evidence', 'application/json'],
}
let store, server, origin

const whole = name => path.join(directory, name)
function restore() {
  for (const [name, [bytes]] of Object.entries(contents)) {
    mkdirSync(path.dirname(whole(name)), { recursive: true })
    if (name === RULE) writeFileSync(`${whole(name)}.gz`, gzipSync(bytes))
    else writeFileSync(whole(name), bytes)
  }
}
const openFiles = () => readdirSync('/proc/self/fd').filter(fd => {
  try { return readlinkSync(`/proc/self/fd/${fd}`).startsWith(directory) } catch { return false }
}).length
async function noOpenFiles() {
  for (let i = 0; i < 100 && openFiles(); i++) await delay(20)
  assert.equal(openFiles(), 0, 'every handle is closed')
}
function fetchFile(name, headers = {}) {
  return new Promise((resolve, reject) => {
    get(`${origin}/api/import-review-preview/revisions/${revisionId}/files?path=${encodeURIComponent(name)}`, { headers }, response => {
      const parts = []
      response.on('data', part => parts.push(part)).on('error', reject)
        .on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(parts) }))
    }).on('error', reject)
  })
}

before(async () => {
  store = createImportReviewStore({ dbPath: path.join(root, 'review.sqlite'), filesRoot, rendererBuildId: 'test-renderer' })
  restore()
  const files = Object.entries(contents).map(([name, [bytes, role, mediaType]]) =>
    ({ path: name, sha256: sha(bytes), byteLength: bytes.length, role, mediaType }))
  const db = new DatabaseSync(path.join(root, 'review.sqlite'))
  db.exec('PRAGMA foreign_keys = OFF')
  db.prepare(`INSERT INTO import_review_revisions (id, paper_id, revision_number, state, source_digest, candidate_digest,
    visible_structure_digest, bundle_digest, producer_build_id, manifest_json, created_at, finalized_at, updated_at)
    VALUES (?, 'paper-a', 1, 'awaiting_review', 'a', 'b', 'c', 'd', 'e', ?, 't', 't', 't')`)
    .run(revisionId, JSON.stringify({ files }))
  db.close()
  const routes = createImportReviewRoutes({ getStore: () => store, agentToken: '', shipToken: '', buildPrintHtml: () => '' })
  server = createServer((request, response) => runRoutes(routes, { request, response, url: new URL(request.url, 'http://local'),
    context: { session: { role: 'owner', username: 'owner' }, sendJson(target, status, body) {
      target.writeHead(status, { 'content-type': 'application/json' })
      target.end(JSON.stringify(body))
    } } }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${server.address().port}`
})
after(async () => {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  rmSync(root, { recursive: true, force: true })
})

test('serves the original bytes, whole or compressed at rest', async () => {
  for (const [name, [bytes, , mediaType]] of Object.entries(contents)) {
    const answer = await fetchFile(name)
    assert.equal(answer.status, 200, name)
    assert.equal(answer.headers['content-type'], mediaType)
    const audio = name === 'play.mp3'
    assert.equal(answer.headers['cache-control'], audio ? 'private, no-store' : 'no-store')
    assert.equal(answer.headers['content-disposition'], audio ? undefined : `inline; filename*=UTF-8''${path.basename(name)}`)
    assert.ok(answer.body.equals(bytes), name)
    assert.ok((await store.readVerifiedFile(revisionId, name)).bytes.equals(bytes), name)
  }
  await noOpenFiles()
})

test('listening audio keeps Range, 416 and full answers, and closes the file each time', async () => {
  const bytes = contents['play.mp3'][0]
  const size = bytes.length
  for (const [range, status, start, end] of [['bytes=0-99', 206, 0, 99], ['bytes=1000-', 206, 1000, size - 1],
    ['bytes=-10', 206, size - 10, size - 1], [`bytes=${size}-`, 416], ['bytes=5-2', 416]]) {
    const answer = await fetchFile('play.mp3', { range })
    assert.equal(answer.status, status, range)
    assert.equal(answer.headers['content-range'], status === 416 ? `bytes */${size}` : `bytes ${start}-${end}/${size}`)
    assert.ok(answer.body.equals(status === 416 ? Buffer.alloc(0) : bytes.subarray(start, end + 1)), range)
  }
  await noOpenFiles()
})

test('a changed file answers the same error as the synchronous check and none of its bytes', async () => {
  const flip = bytes => { const copy = Buffer.from(bytes); copy[copy.length - 1] ^= 1; return copy }
  const rule = contents[RULE][0]
  for (const [name, file, bytes] of [
    ['big.pdf', whole('big.pdf'), flip(contents['big.pdf'][0])], // the last byte only
    ['big.pdf', whole('big.pdf'), contents['big.pdf'][0].subarray(1)],
    ['big.pdf', whole('big.pdf'), null],
    ['play.mp3', whole('play.mp3'), flip(contents['play.mp3'][0])],
    [RULE, `${whole(RULE)}.gz`, gzipSync(flip(rule))],
    [RULE, `${whole(RULE)}.gz`, gzipSync(rule.subarray(1))],
    [RULE, `${whole(RULE)}.gz`, gzipSync(Buffer.concat([rule, Buffer.alloc(5)]))], // too long
    [RULE, `${whole(RULE)}.gz`, gzipSync(randomBytes(3 * MB))], // too long, input still coming
    [RULE, `${whole(RULE)}.gz`, gzipSync(rule).subarray(0, -20)], // cut short
    [RULE, `${whole(RULE)}.gz`, Buffer.from('not gzip')],
  ]) {
    rmSync(file, { force: true })
    if (bytes) writeFileSync(file, bytes)
    let expected
    try { store.verifiedFileForRead(revisionId, name) } catch (error) { expected = error }
    assert.equal(expected.code, 'IMPORT_REVIEW_FILE_DIGEST_MISMATCH')
    const answer = await fetchFile(name, { range: 'bytes=0-9' })
    assert.equal(answer.status, expected.status || 500)
    assert.deepEqual(JSON.parse(answer.body), { error: expected.message, code: expected.code,
      ...(expected.reasonCode ? { reasonCode: expected.reasonCode } : {}) })
    restore()
  }
  await noOpenFiles()
})

test('a file replaced after the check still sends the checked bytes', async () => {
  const verified = await store.openVerifiedFile(revisionId, 'big.pdf')
  writeFileSync(`${whole('big.pdf')}.new`, 'other')
  renameSync(`${whole('big.pdf')}.new`, whole('big.pdf'))
  const parts = []
  for await (const part of verified.stream()) parts.push(part)
  assert.ok(Buffer.concat(parts).equals(contents['big.pdf'][0]))
  restore()
  await noOpenFiles()
})

test('a header that cannot be written leaves no open file', async () => {
  const { openVerifiedFile } = store
  store.openVerifiedFile = async (...args) => {
    const verified = await openVerifiedFile(...args)
    return { ...verified, file: { ...verified.file, mediaType: 'text/plain\nx' } }
  }
  try { assert.equal((await fetchFile('big.pdf')).status, 500) } finally { store.openVerifiedFile = openVerifiedFile }
  await noOpenFiles()
})

test('a client that leaves during the check or the body stops the reading and leaks no handle', async () => {
  const open = store.openVerifiedFile
  let settled = 0, reached = 0
  store.openVerifiedFile = async (...args) => { reached++; try { return await open(...args) } finally { settled++ } }
  try {
    for (const name of ['big.pdf', 'play.mp3', RULE]) {
      for (const phase of ['check', 'body']) {
        const target = reached + 1
        const request = get(`${origin}/api/import-review-preview/revisions/${revisionId}/files?path=${encodeURIComponent(name)}`)
        request.on('error', () => {})
        if (phase === 'body') await new Promise(resolve => request.on('response', response => response.once('data', resolve)))
        else while (reached < target) await delay(0)
        request.destroy()
        while (settled < target) await delay(5)
      }
    }
  } finally { store.openVerifiedFile = open }
  await noOpenFiles()
  const gone = new AbortController()
  gone.abort()
  await assert.rejects(store.openVerifiedFile(revisionId, 'big.pdf', { signal: gone.signal }), { name: 'AbortError' })
  await noOpenFiles()
  assert.equal((await fetchFile('big.pdf')).status, 200, 'the server still answers')
})

test('checking yields between pieces, also for a compressed file', async () => {
  for (const name of ['big.pdf', RULE]) {
    const compressed = name === RULE
    const [bytes] = contents[name]
    let turns = 0, running = true
    const count = () => { turns++; if (running) setImmediate(count) }
    setImmediate(count)
    const digest = await storedReviewFileDigest({ compressed, filePath: compressed ? `${whole(name)}.gz` : whole(name) },
      { byteLength: bytes.length })
    running = false
    assert.equal(digest, sha(bytes))
    assert.ok(turns >= Math.floor(bytes.length / VERIFY_CHUNK_BYTES), `${name}: ${turns} turns`)
  }
})

// The request path must not come back to the whole-file synchronous reads.
test('request handlers use the asynchronous checks', () => {
  for (const file of ['server/import-review/importReviewRoutes.mjs', 'server/import-review/agentHardPublish.mjs',
    'server/paper-browse/paperBrowseOpen.mjs']) {
    const source = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /\.productPreviewForRevision\(/, `${file}: use productPreviewForRevisionAsync`)
    // correctionSummary reads two small JSON files (0.3 MB at most).
    const allowed = file.endsWith('importReviewRoutes.mjs') ? 1 : 0
    assert.equal((source.match(/\.verifiedFileForRead\(/g) || []).length, allowed, `${file}: use openVerifiedFile`)
  }
  assert.ok(existsSync(directory))
})
