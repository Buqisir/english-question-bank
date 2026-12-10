// 单词复习前端检查：待传队列按账号分开、批量上传带客户端 id（服务器按 id 防重）、换账号不串；填空卡空格长度和词一致。
import assert from 'node:assert/strict'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const store = new Map()
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)) },
  removeItem: (key) => { store.delete(key) },
}
const posted = []
let online = true
globalThis.fetch = async (url, init = {}) => {
  if (!online) throw new TypeError('Failed to fetch')
  posted.push({ url: String(url), body: JSON.parse(init.body) })
  return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
}

const vite = await createServer({
  root: new URL('../app', import.meta.url).pathname,
  logLevel: 'error',
  server: { middlewareMode: true },
  appType: 'custom',
})
try {
  const review = await vite.ssrLoadModule('/src/services/wordReview.ts')
  const { clozeBlank } = await vite.ssrLoadModule('/src/shared-ui/reviewCardBlank.ts')
  const answer = (id, cardId) => ({ clientMutationId: id, cardId, rating: 'good', reviewedAt: '2026-12-10T00:00:00.000Z' })

  online = false
  review.queueWordReviewAnswer('alice', answer('a1', 'c1'))
  review.queueWordReviewAnswer('alice', answer('a2', 'c2'))
  assert.equal(await review.flushWordReviewAnswers('alice'), 2, 'offline answers stay queued')
  assert.equal(await review.flushWordReviewAnswers('bob'), 0, 'another account on the same device has nothing queued')
  assert.equal(posted.length, 0)

  online = true
  review.queueWordReviewAnswer('bob', answer('b1', 'c9'))
  assert.equal(await review.flushWordReviewAnswers('bob'), 0)
  assert.deepEqual(posted.map((p) => p.body.answers.map((a) => a.clientMutationId)), [['b1']], 'switching account never uploads the previous account\'s answers')
  assert.ok(store.has(review.wordReviewOutboxKey('alice')), 'alice\'s answers wait in her own queue')

  assert.equal(await review.flushWordReviewAnswers('alice'), 0)
  assert.deepEqual(posted[1].body.answers.map((a) => a.clientMutationId), ['a1', 'a2'], 'every upload carries the client id the server dedupes on')
  assert.ok(!store.has(review.wordReviewOutboxKey('alice')), 'sent answers leave the queue')

  // 上传途中又答了一张：这一轮传完接着传，不留在本地。
  const slowFetch = globalThis.fetch
  let release
  globalThis.fetch = (url, init) => new Promise((resolve) => { release = () => resolve(slowFetch(url, init)) })
  review.queueWordReviewAnswer('carol', answer('c1', 'k1'))
  const flushed = review.flushWordReviewAnswers('carol')
  await new Promise((r) => setTimeout(r, 0))
  review.queueWordReviewAnswer('carol', answer('c2', 'k2'))
  globalThis.fetch = slowFetch
  release()
  assert.equal(await flushed, 0, 'an answer queued while an upload is in flight goes up in the next round')
  assert.deepEqual(posted.slice(-2).map((p) => p.body.answers.map((a) => a.clientMutationId)), [['c1'], ['c2']])

  const nine = clozeBlank('observing')
  assert.equal(nine.first, 'o')
  assert.equal(nine.dashes.split('_').length - 1, 8, 'blank has one dash per remaining letter')
  assert.equal(nine.letters, null)
  const long = clozeBlank('responsibilities')
  assert.equal(long.letters, 16, 'a long word shows its letter count instead of a wrong-length blank')
  console.log('word review client checks passed')
} finally {
  await vite.close()
}
