import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { CACHED_FILE_MIN_BYTES, createReviewFileCache, reviewFileCacheDirectory } from './lib-review-file-cache.mjs'

const describe = (bytes, name = 'source/listening-audio.mp3') => ({ path: name, byteLength: bytes.length, sha256: sha256(bytes) })
function temporary(context) {
  const directory = mkdtempSync(path.join(tmpdir(), 'eqb-review-cache-'))
  context.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}
const stored = (directory, file) => path.join(directory, file.sha256.slice(7, 9), `${file.sha256.slice(7)}.gz`)

test('returns exactly the bytes asked for, and nothing else', context => {
  const directory = temporary(context)
  const cache = createReviewFileCache(directory)
  const bytes = randomBytes(50_000)
  const file = describe(bytes)
  assert.equal(cache.read(file), null)
  cache.write(file, () => Buffer.from('not the content the manifest names'))
  assert.equal(existsSync(stored(directory, file)), false)
  cache.write(file, () => bytes)
  assert(cache.read(file).equals(bytes))
  assert(cache.read({ ...file, path: 'other/name.mp3' }).equals(bytes), 'found under any name')
  cache.write(file, () => assert.fail('a stored file is not read again'))
  assert.equal(cache.read({ ...file, byteLength: file.byteLength + 1 }), null, 'the length in the manifest counts too')
  cache.write(file, () => bytes)

  writeFileSync(stored(directory, file), 'damaged')
  assert.equal(cache.read(file), null)
  assert.equal(existsSync(stored(directory, file)), false, 'a damaged copy makes room for a good one')

  const small = describe(randomBytes(CACHED_FILE_MIN_BYTES - 1))
  cache.write(small, () => assert.fail('small files are not kept'))
  assert.equal(createReviewFileCache(null).read(file), null)
  // A place where no folder can be made. Not below /proc: Node before 24.24 never returns from mkdir -p there.
  const blocked = path.join(directory, 'a-file')
  writeFileSync(blocked, '')
  createReviewFileCache(blocked).write(file, () => bytes)
})

test('copies older than two weeks go when their folder is next written', context => {
  const directory = temporary(context)
  const cache = createReviewFileCache(directory)
  const bytes = randomBytes(20_000)
  const kept = stored(directory, describe(bytes))
  const shard = path.dirname(kept)
  mkdirSync(shard)
  const old = path.join(shard, `${'a'.repeat(64)}.gz`)
  const foreign = path.join(shard, 'notes.txt')
  for (const name of [old, foreign]) { writeFileSync(name, ''); utimesSync(name, 1, 1) }
  cache.write(describe(bytes), () => bytes)
  assert.deepEqual(readdirSync(shard).sort(), [path.basename(kept), 'notes.txt'].sort())
})

test('a local server has no cache unless one is named', () => {
  assert.equal(reviewFileCacheDirectory('http://127.0.0.1:4000', {}), null)
  assert.equal(reviewFileCacheDirectory('https://example.org', { EQB_REVIEW_FILE_CACHE: 'off' }), null)
  assert.equal(reviewFileCacheDirectory('http://127.0.0.1:4000', { EQB_REVIEW_FILE_CACHE: '/x' }), '/x')
  assert.match(reviewFileCacheDirectory('https://example.org', {}), /by-sha256$/u)
})

test('a second revision downloads only what changed; a changed download is refused and not kept', async context => {
  const directory = temporary(context)
  const [audio, page, edited] = [randomBytes(200_000), randomBytes(30_000), randomBytes(30_000)]
  const served = []
  let reply = {}
  const slow = randomBytes(40_000)
  const server = createServer(async (request, response) => {
    const name = new URL(request.url, 'http://x').searchParams.get('path')
    served.push(name)
    if (name === 'slow.mp3') {
      for (let start = 0; start < slow.length; start += 5000) {
        response.write(slow.subarray(start, start + 5000))
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      return response.end()
    }
    response.end(reply[name])
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  context.after(() => server.close())
  Object.assign(process.env, { EQB_REVIEW_FILE_CACHE: directory, QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN: 'test',
    QUESTION_BANK_IMPORT_OPS_ORIGIN: `http://127.0.0.1:${server.address().port}` })
  const { downloadReviewFile, retryHydrationRead } = await import('./review.mjs')
  const download = (id, name, bytes) => downloadReviewFile({ id }, describe(bytes, name))
  reply = { 'a.mp3': audio, 'p.png': page }
  await download('rev-1', 'a.mp3', audio)
  await download('rev-1', 'p.png', page)
  reply['p.png'] = edited
  assert((await download('rev-2', 'a.mp3', audio)).equals(audio))
  assert((await download('rev-2', 'p.png', edited)).equals(edited))
  assert.deepEqual(served, ['a.mp3', 'p.png', 'p.png'])
  const other = randomBytes(30_000)
  await assert.rejects(download('rev-3', 'p.png', other), /changed in transit/)
  assert.equal(existsSync(stored(directory, describe(other))), false)

  // 0.8 s in all, never 0.5 s without data.
  const once = served.length
  assert((await retryHydrationRead((signal, onData) => downloadReviewFile({ id: 'rev-4' }, describe(slow, 'slow.mp3'), signal, onData), 500)).equals(slow))
  assert.equal(served.length, once + 1, 'a slow line is not cut off and tried again')
})
