// 学习记录待发箱（app/src/services/studyOutbox.ts，BUB-654）的规则：断网不丢、一条坏的不卡住其余、换账号不串、
// 补发不改作答时间、听写发到后接着放进复习、接过旧的两个本机键。只跑模块，不开浏览器；页面上的样子见 verify-study-outbox-pages.mjs。
import assert from 'node:assert/strict'
import path from 'node:path'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const root = path.resolve(import.meta.dirname, '..')
const store = new Map()
globalThis.localStorage = {
  get length() { return store.size },
  key: index => [...store.keys()][index] ?? null,
  getItem: key => store.get(key) ?? null,
  setItem: (key, value) => { store.set(key, String(value)) },
  removeItem: key => { store.delete(key) },
}
globalThis.window = new EventTarget()
globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
const warnings = []
console.warn = (...args) => { warnings.push(args.join(' ')) }

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const posted = []
let answer = () => json(200, {})
globalThis.fetch = async (url, init = {}) => {
  const request = { url: String(url), body: JSON.parse(init.body), owner: new Headers(init.headers).get('x-eqb-owner') }
  const response = await answer(request)
  posted.push(request)
  return response
}
const normalFetch = globalThis.fetch
const offline = () => { throw new TypeError('Failed to fetch') }
const ok = ({ body }) => json(200, body.answers ? { results: body.answers.map(({ clientMutationId }) => ({ clientMutationId, status: 'saved' })) } : { cause: null })
const settle = () => new Promise(resolve => setTimeout(resolve, 15))
/** 恢复联网：登录外壳听的就是这个事件。 */
const reconnect = async () => { window.dispatchEvent(new Event('online')); await settle() }
const sentTo = suffix => posted.filter(({ url }) => url.endsWith(suffix))
const localKeys = () => [...store.keys()].filter(key => key.startsWith('eqb.study-outbox.v1|'))
let stopShell = () => {}
let box
function reset(userId = 'alice') {
  stopShell()
  store.clear()
  posted.length = 0
  warnings.length = 0
  answer = ok
  stopShell = box.startStudyOutbox(userId)
}

const vite = await createServer({ root: `${root}/app`, cacheDir: `${root}/app/node_modules/.vite-study-outbox`, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
let checks = 0
async function check(name, run, userId) {
  reset(userId)
  await settle()
  try { await run() } catch (error) { error.message = `${name}：${error.message}`; throw error }
  checks += 1
}

try {
  box = await vite.ssrLoadModule('/src/services/studyOutbox.ts')
  const listening = await vite.ssrLoadModule('/src/features/listening-notebook/outbox.ts')
  const review = await vite.ssrLoadModule('/src/services/wordReview.ts')
  const session = { id: 's-1', entry: 'mistakes', paperId: 'p1', segmentId: 'seg-1', checkedAt: '2026-12-10T00:00:00.000Z', revealed: true }
  const attempt = (questionId, choice = 'B') => ({ paperId: 'p1', groupId: 'g1', questionId, sourceAssetVersion: 1, publicationDigest: 'd', choice })
  const dictation = (clientId, extra = {}) => ({ clientId, paperId: 'p1', questionId: 'q1', sourceAssetVersion: 1, mode: 'sentence', asked: 4, correct: 3,
    missed: [{ word: 'friend', kind: 'missing' }], unknown: [], sentenceId: 's1', sentenceText: 'Hello there my friend.', ...extra })

  await check('断网答的，联网后补发，内容和作答时间不变', async () => {
    answer = offline
    listening.sendAttempts('alice', { items: [attempt('q1'), attempt('q2', null)], session })
    review.answerReviewCard('alice', { cardId: 'c1', rating: 'good' })
    await settle()
    const pending = box.pendingRecords('alice')
    assert.deepEqual(pending.map(({ kind, questionId, cardId }) => [kind, questionId ?? cardId]), [['attempt', 'q1'], ['attempt', 'q2'], ['review', 'c1']])
    assert.deepEqual([pending[0].choice, pending[0].marked, pending[0].session], ['B', false, session])
    assert.equal(box.unsentCount('alice'), 3)
    let notified = 0
    const stop = box.onStudyOutboxSent('alice', () => { notified += 1 })
    answer = ok
    await reconnect()
    stop()
    assert.equal(sentTo('listening-attempts')[0].body.occurredAt, pending[0].occurredAt)
    assert.deepEqual(sentTo('listening-attempts')[0].body.session, session)
    assert.equal(sentTo('word-review/answers')[0].body.answers[0].reviewedAt, pending[2].occurredAt)
    assert.equal(posted[0].owner, 'alice')
    assert.deepEqual([localKeys().length, box.unsentCount('alice'), notified], [0, 0, 1])
  })

  await check('一条坏的不卡住其余', async () => {
    answer = offline
    listening.sendAttempts('alice', { items: [attempt('bad')] })
    listening.sendAttempts('alice', { items: [attempt('q2')] })
    for (const cardId of ['c1', 'bad', 'c3']) review.answerReviewCard('alice', { cardId, rating: 'good' })
    await settle()
    // 服务器整批退（旧服务器）：拆开一条一条发。
    answer = request => JSON.stringify(request.body).includes('"bad"') ? json(400, { error: '作答不对', code: 'WORD_REVIEW_REQUEST_INVALID' }) : ok(request)
    await reconnect()
    assert.equal(localKeys().length, 0)
    assert.deepEqual(sentTo('word-review/answers').filter(({ body }) => body.answers.length === 1).map(({ body }) => body.answers[0].cardId), ['c1', 'bad', 'c3'])
    assert.ok(sentTo('listening-attempts').some(({ body }) => body.items[0].questionId === 'q2'))
    assert.equal(warnings.length, 2, '不收的两条都记了日志')
  })

  await check('服务器逐条点名不收的，别的照样算存上', async () => {
    answer = ({ body }) => json(200, { results: body.answers.map(({ clientMutationId, cardId }) => ({ clientMutationId, status: cardId === 'bad' ? 'invalid' : 'saved' })) })
    for (const cardId of ['c1', 'bad']) review.answerReviewCard('alice', { cardId, rating: 'good' })
    await settle()
    assert.deepEqual([localKeys().length, warnings.length], [0, 1])
  })

  await check('一条让服务器出错的留着，后面的先发', async () => {
    answer = request => JSON.stringify(request.body).includes('"boom"') ? json(500, { error: 'x' }) : ok(request)
    listening.sendAttempts('alice', { items: [attempt('boom')] })
    listening.sendAttempts('alice', { items: [attempt('q2')] })
    await settle()
    assert.deepEqual(box.pendingRecords('alice').map(({ questionId }) => questionId), ['boom'])
    assert.ok(sentTo('listening-attempts').some(({ body }) => body.items[0].questionId === 'q2'))
  })

  await check('校园网登录页、限流、登录过期、数据库正忙、新旧版本交接都不算存上，也不丢', async () => {
    const replies = [() => new Response('<html>请登录校园网</html>', { status: 200 }), () => new Response('<html></html>', { status: 404 }),
      () => json(401, { error: 'not_authenticated' }), () => json(429, { error: 'x' }), () => json(503, { error: 'x' }),
      () => json(409, { error: '数据库正忙，稍后重试。', code: 'DATABASE_BUSY', retryable: true }), () => json(404, { error: 'Not found' })]
    answer = offline
    listening.sendAttempts('alice', { items: [attempt('q1')] })
    await settle()
    for (const reply of replies) {
      answer = reply
      await reconnect()
      assert.equal(box.pendingRecords('alice').length, 1)
    }
  })

  await check('换了账号：上一个人的留在本机，等 TA 再登录才发', async () => {
    answer = offline
    review.answerReviewCard('alice', { cardId: 'c1', rating: 'good' })
    await settle()
    answer = ok
    stopShell()
    stopShell = box.startStudyOutbox('bob')
    review.answerReviewCard('bob', { cardId: 'c9', rating: 'good' })
    await reconnect()
    assert.deepEqual(posted.map(({ owner }) => owner), ['bob'])
    assert.equal(box.pendingRecords('alice').length, 1)
    assert.equal(box.pendingRecords('bob').length, 0)
    stopShell()
    stopShell = box.startStudyOutbox('alice')
    await settle()
    assert.deepEqual(posted.map(({ owner }) => owner), ['bob', 'alice'])
  })

  await check('换账号时上一个人的请求还在路上：不耽误现在这个人的重试', async () => {
    const { setTimeout: realSet, clearTimeout: realClear } = globalThis
    const retries = new Set()
    globalThis.setTimeout = (run, ms, ...rest) => { const id = realSet(run, ms, ...rest); if (ms === 15_000) retries.add(id); return id }
    globalThis.clearTimeout = id => { retries.delete(id); realClear(id) }
    try {
      let release
      answer = () => new Promise(resolve => { release = () => resolve(json(200, {})) })
      review.answerReviewCard('alice', { cardId: 'c1', rating: 'good' })
      await settle()
      stopShell()
      stopShell = box.startStudyOutbox('bob')
      answer = offline
      review.answerReviewCard('bob', { cardId: 'c2', rating: 'good' })
      await settle()
      assert.equal(retries.size, 1)
      release()
      await settle()
      assert.equal(retries.size, 1)
    } finally { Object.assign(globalThis, { setTimeout: realSet, clearTimeout: realClear }) }
  })

  await check('别的标签页换了登录的人：服务器回 409，记录留着', async () => {
    answer = () => json(409, { code: 'study_owner_changed' })
    listening.sendAttempts('alice', { items: [attempt('q1')] })
    await settle()
    assert.equal(box.pendingRecords('alice').length, 1)
  })

  await check('听写发到后接着放进复习；作答先到', async () => {
    answer = offline
    listening.sendAttempts('alice', { items: [attempt('q1')] })
    const states = []
    listening.saveDictation('alice', dictation('d1'), state => states.push(state))
    await settle()
    answer = ok
    await reconnect()
    assert.deepEqual(posted.map(({ url }) => url), ['/api/listening-attempts', '/api/listening-dictation-results', '/api/listening-today/dictation-cards'])
    assert.ok(!('sentenceText' in posted[1].body))
    assert.deepEqual(posted[2].body, { paperId: 'p1', questionId: 'q1', sentenceId: 's1', sentenceText: 'Hello there my friend.' })
    assert.deepEqual(states, [{ status: 'pending' }, { status: 'saved', cause: null }])
  })

  await check('放进复习没成功的会再试，不丢', async () => {
    answer = request => request.url.endsWith('dictation-cards') ? json(500, {}) : ok(request)
    listening.saveDictation('alice', dictation('d2', { sentenceId: 's2' }))
    await settle()
    assert.equal(localKeys().length, 1)
    answer = ok
    await reconnect()
    assert.equal(localKeys().length, 0)
  })

  await check('作答还没传上时，放进复习被退回也留着，等作答到了再放', async () => {
    answer = request => request.url.endsWith('listening-attempts') ? json(500, {})
      : request.url.endsWith('dictation-cards') ? json(404, { error: '这句暂时放不进复习。', code: 'LISTENING_TODAY_SENTENCE_UNAVAILABLE' }) : ok(request)
    listening.sendAttempts('alice', { items: [attempt('q1')] })
    listening.saveDictation('alice', dictation('d4', { sentenceId: 's4' }))
    await settle()
    assert.equal(sentTo('dictation-cards').length, 1)
    assert.deepEqual(localKeys().map(key => key.split('|')[2].split(':')[0]).sort(), ['attempts', 'dictation-card'])
    answer = ok
    await reconnect()
    assert.equal(sentTo('dictation-cards').length, 2)
    assert.equal(localKeys().length, 0)
  })

  await check('对照后点「不认识」改的是同一条：断网时合成一条，发送途中改的再发一次', async () => {
    answer = offline
    listening.saveDictation('alice', dictation('d3'))
    listening.saveDictation('alice', dictation('d3', { unknown: ['friend'] }))
    await settle()
    assert.equal(localKeys().length, 1)
    let release
    answer = request => new Promise(resolve => { release = () => resolve(ok(request)) })
    window.dispatchEvent(new Event('online'))
    await settle()
    listening.saveDictation('alice', dictation('d3'))
    answer = ok
    release()
    await settle()
    assert.deepEqual(sentTo('listening-dictation-results').map(({ body }) => [body.clientId, body.unknown]), [['d3', ['friend']], ['d3', []]])
    assert.equal(new Set(sentTo('listening-dictation-results').map(({ body }) => body.occurredAt)).size, 1, '听写时间是第一次对照的时间')
    assert.equal(localKeys().length, 0)
  })

  await check('一页正在补发，另一页刚点了「不认识」、这一页还看不到：点的那一下不丢，也不被旧内容盖回去', async () => {
    // 别的标签页刚写的本机记录，这一页可能晚几百毫秒才看得到（机器忙时实测有）。
    const other = await vite.ssrLoadModule('/src/services/studyOutbox.ts?other-tab')
    const closeOther = other.startStudyOutbox('nobody')
    const live = globalThis.localStorage
    for (const reply of [ok, () => json(500, { error: 'x' })]) {
      posted.length = 0
      answer = offline
      listening.saveDictation('alice', dictation('d1'))
      await settle()
      answer = request => {
        const seen = new Map(store)
        other.record('alice', 'dictation', 'd1', { ...dictation('d1', { unknown: ['friend'] }), occurredAt: new Date().toISOString() })
        globalThis.localStorage = {
          get length() { return seen.size },
          key: index => [...seen.keys()][index] ?? null,
          getItem: key => seen.get(key) ?? null,
          setItem: (key, value) => { seen.set(key, value); live.setItem(key, value) },
          removeItem: key => { seen.delete(key); live.removeItem(key) },
        }
        answer = reply
        return reply(request)
      }
      try { await reconnect() } finally { globalThis.localStorage = live }
      assert.equal(box.pendingRecords('alice').length, 1, '两次改动算一条')
      answer = ok
      await reconnect()
      assert.deepEqual(sentTo('dictation-results').at(-1).body.unknown, ['friend'])
      assert.equal(box.pendingRecords('alice').length, 0)
    }
    closeOther()
  })

  await check('发送途中又答了一张，接着发', async () => {
    let release
    answer = request => new Promise(resolve => { release = () => resolve(ok(request)) })
    review.answerReviewCard('alice', { cardId: 'c1', rating: 'good' })
    await settle()
    review.answerReviewCard('alice', { cardId: 'c2', rating: 'again' })
    answer = ok
    release()
    await settle()
    assert.deepEqual(posted.map(({ body }) => body.answers.map(({ cardId }) => cardId)), [['c1'], ['c2']])
  })

  await check('同一张卡先「忘了」后「记得」：忘了那次发失败过，也按先后到服务器', async () => {
    const received = () => sentTo('word-review/answers').flatMap(({ body }) => body.answers.map(({ cardId, rating }) => `${cardId} ${rating}`))
    answer = () => json(500, { error: 'x' })
    review.answerReviewCard('alice', { cardId: 'c1', rating: 'again' })
    await settle()
    // 忘了那次还没发到，就先不发后面的；别的卡照发。
    answer = request => JSON.stringify(request.body).includes('again') ? json(500, { error: 'x' }) : ok(request)
    review.answerReviewCard('alice', { cardId: 'c1', rating: 'good' })
    review.answerReviewCard('alice', { cardId: 'c2', rating: 'good' })
    await settle()
    assert.deepEqual(box.pendingRecords('alice').map(({ rating }) => rating), ['again', 'good'])
    posted.length = 0
    answer = ok
    await reconnect()
    assert.deepEqual(received(), ['c1 again', 'c1 good'])
    assert.equal(localKeys().length, 0)
  })

  await check('旧版本留在本机的两份待发，升级后接着发，编号不变', async () => {
    stopShell()
    const queuedAt = Date.now() - 60_000
    store.set('eqb.listening.outbox.v1', JSON.stringify([
      { id: 'o1', userId: 'alice', path: '/api/listening-attempts', body: { items: [{ ...attempt('q1'), clientId: 'k1' }], occurredAt: '2026-12-09T00:00:00.000Z' }, queuedAt },
      { id: 'o2', userId: 'bob', path: '/api/listening-dictations', body: { clientId: 'k2', paperId: 'p1', questionId: 'q1', occurredAt: '2026-12-09T00:00:00.000Z' }, queuedAt },
    ]))
    store.set('eqb-word-review-outbox:alice', JSON.stringify([{ clientMutationId: 'm1', cardId: 'c1', rating: 'good', reviewedAt: new Date(queuedAt).toISOString() }]))
    stopShell = box.startStudyOutbox('alice')
    await settle()
    assert.deepEqual(sentTo('listening-attempts').map(({ body }) => [body.items[0].clientId, body.occurredAt]), [['k1', '2026-12-09T00:00:00.000Z']])
    assert.deepEqual(sentTo('word-review/answers').map(({ body }) => body.answers[0].clientMutationId), ['m1'])
    assert.deepEqual([...store.keys()].filter(key => key.includes('outbox.v1') && !key.startsWith('eqb.study-outbox')), [])
    assert.equal(box.pendingRecords('bob').length, 1, '另一个人的也搬过来，等 TA 登录')
  })

  await check('本机满了：旧键先留着，发到以后不反复重发', async () => {
    stopShell()
    store.set('eqb-word-review-outbox:alice', JSON.stringify([{ clientMutationId: 'm9', cardId: 'c1', rating: 'good', reviewedAt: new Date().toISOString() }]))
    const { setItem } = localStorage
    localStorage.setItem = () => { throw new Error('QuotaExceededError') }
    stopShell = box.startStudyOutbox('alice')
    await settle()
    localStorage.setItem = setItem
    await reconnect()
    await reconnect()
    assert.equal(posted.length, 1)
    assert.equal(store.has('eqb-word-review-outbox:alice'), false)
  })

  await check('旧键接过来的合计超过 500 条：一条不少地发出去', async () => {
    stopShell()
    const now = Date.now()
    const { warn } = console
    const warned = []
    console.warn = message => warned.push(message)
    const queued = (kind, index) => ({ id: `${kind}:${index}`, kind, userId: 'alice', at: now - 60_000 + index, tries: 0,
      body: kind === 'review' ? { clientMutationId: `${kind}${index}`, cardId: 'c1' } : { clientId: `${kind}${index}` } })
    for (let index = 0; index < 200; index += 1) store.set(`eqb.study-outbox.v1|alice|dictation:${index}`, JSON.stringify(queued('dictation', index)))
    store.set('eqb-word-review-outbox:alice', JSON.stringify(Array.from({ length: 500 }, (_, index) => ({ clientMutationId: `r${index}`, cardId: 'c1', rating: 'good', reviewedAt: new Date(now - 1000 + index).toISOString() }))))
    try {
      stopShell = box.startStudyOutbox('alice')
      for (let wait = 0; wait < 100 && [...store.keys()].some(key => key.startsWith('eqb.study-outbox.v1|alice|')); wait += 1) await settle()
    } finally { console.warn = warn }
    assert.equal(sentTo('listening-dictation-results').length, 200)
    assert.deepEqual(warned, [])
  })

  await check('放了超过 30 天的不再试；认不出来的一条不碍着别的', async () => {
    const old = Date.now() - 31 * 24 * 60 * 60 * 1000
    store.set('eqb.study-outbox.v1|alice|review:old', JSON.stringify({ id: 'review:old', kind: 'review', userId: 'alice', at: old, tries: 9, body: { clientMutationId: 'old', cardId: 'c1' } }))
    store.set('eqb.study-outbox.v1|alice|attempts:odd', JSON.stringify({ id: 'attempts:odd', kind: 'attempts', userId: 'alice', at: Date.now(), tries: 0, body: {} }))
    await reconnect()
    assert.equal(posted.length, 0)
    assert.deepEqual(box.pendingRecords('alice'), [])
  })

  await check('先补发再读：离线和刚失败过时不等', async () => {
    answer = offline
    review.answerReviewCard('alice', { cardId: 'c1', rating: 'good' })
    await settle()
    answer = () => new Promise(() => {})
    const before = performance.now()
    await box.flushStudyOutbox('alice')
    assert.ok(performance.now() - before < 500)
  })
  // 上一项留了一个永远不回的请求：换一个人再看今天的卡。
  await check('还没传上的复习卡，记得的不再出，最后答「忘了」的还出', async () => {
    answer = offline
    for (const [cardId, rating] of [['c1', 'again'], ['c1', 'good'], ['c3', 'again']]) review.answerReviewCard('dora', { cardId, rating })
    // 词书的新词没有卡号，按词义认。
    review.answerReviewCard('dora', { cardId: null, senseKey: 'sense:n1', rating: 'easy' })
    review.answerReviewCard('dora', { cardId: null, senseKey: 'sense:n2', rating: 'again' })
    await settle()
    const fetchAnswers = globalThis.fetch
    globalThis.fetch = async url => String(url).includes('/session') ? json(200, {
      reviews: ['c1', 'c2', 'c3'].map(cardId => ({ cardId, senseKey: `sense:${cardId}` })),
      newWords: ['n1', 'n2', 'n3'].map(word => ({ cardId: null, senseKey: `sense:${word}` })),
    }) : offline()
    const { reviews, newWords } = await review.fetchStudySession('dora')
    globalThis.fetch = fetchAnswers
    assert.deepEqual(reviews.map(({ cardId }) => cardId), ['c2', 'c3'])
    assert.deepEqual(newWords.map(({ senseKey }) => senseKey), ['sense:n2', 'sense:n3'])
  }, 'dora')

  await check('背词新词还没有卡：按词义编号存和发，后来有了卡号也按先后到', async () => {
    answer = offline
    const first = { cardId: null, senseKey: 'sense:w:lamp#s1', rating: 'again', answerMode: 'quiz' }
    review.answerReviewCard('erin', first)
    await settle()
    review.answerReviewCard('erin', { ...first, cardId: 'c-lamp', rating: 'good' })
    review.answerReviewCard('erin', { cardId: 'c-old', rating: 'easy' })
    assert.deepEqual(box.pendingRecords('erin').map(({ cardId, senseKey, rating }) => [cardId, senseKey, rating]),
      [[null, first.senseKey, 'again'], ['c-lamp', first.senseKey, 'good'], ['c-old', null, 'easy']])
    answer = ok
    await reconnect()
    const sent = sentTo('word-review/answers').flatMap(({ body }) => body.answers)
    assert.deepEqual(sent.filter(({ senseKey }) => senseKey).map(({ cardId, rating, answerMode }) => [cardId, rating, answerMode]), [[null, 'again', 'quiz'], ['c-lamp', 'good', 'quiz']])
    assert.equal(sent.length, 3)
    assert.equal(box.unsentCount('erin'), 0)
  }, 'erin')

  await check('撤销：没发到的从本机拿掉不再发；发到了的请服务器撤；撤不了和断网分得清', async () => {
    const undoAs = reply => request => request.url.endsWith('word-review/undo') ? reply() : ok(request)
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    answer = offline
    const unsent = review.answerReviewCard('fay', { cardId: 'c1', rating: 'good' })
    await settle()
    assert.equal(await review.undoReviewAnswer('fay', unsent), 'undone')
    assert.equal(box.unsentCount('fay'), 0)
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
    answer = undoAs(() => json(200, { status: 'undone', cardId: 'c2' }))
    await reconnect()
    assert.equal(sentTo('word-review/answers').length, 0)

    const sent = review.answerReviewCard('fay', { cardId: 'c2', rating: 'good' })
    await settle()
    assert.equal(sentTo('word-review/answers').length, 1)
    assert.equal(await review.undoReviewAnswer('fay', sent), 'undone')
    assert.deepEqual([sentTo('word-review/undo').at(-1).body, sentTo('word-review/undo').at(-1).owner], [{ clientMutationId: sent }, 'fay'])
    for (const [reply, status] of [
      [() => json(200, { status: 'missing' }), 'missing'],
      [() => json(409, { code: 'WORD_REVIEW_UNDO_NOT_LATEST' }), 'refused'],
      [() => json(409, { code: 'ACCOUNT_CHANGED' }), 'failed'],
      [() => json(503, {}), 'failed'],
      [offline, 'failed'],
    ]) {
      answer = undoAs(reply)
      assert.equal(await review.undoReviewAnswer('fay', sent), status)
    }
  }, 'fay')

  await check('撤销时那一条正在路上：等它有了结果再请服务器撤', async () => {
    let arrive
    answer = request => request.url.endsWith('word-review/undo') ? json(200, { status: 'undone', cardId: null })
      : new Promise(resolve => { arrive = () => resolve(ok(request)) })
    const id = review.answerReviewCard('gil', { cardId: null, senseKey: 'sense:w:lamp#s1', rating: 'good', answerMode: 'quiz' })
    await settle()
    const undoing = review.undoReviewAnswer('gil', id)
    await settle()
    assert.equal(sentTo('word-review/undo').length, 0)
    arrive()
    assert.equal(await undoing, 'undone')
    assert.deepEqual(posted.map(({ url }) => url.split('/').at(-1)), ['answers', 'undo'])
  }, 'gil')

  await check('服务器收下了、回应丢在路上：撤没撤成以服务器为准，断网时不说已撤，联网后还能再撤', async () => {
    const saved = new Set()
    let undoWorks = false
    answer = request => {
      if (request.url.endsWith('word-review/undo')) {
        if (!undoWorks) return offline()
        return json(200, { status: saved.delete(request.body.clientMutationId) ? 'undone' : 'missing', cardId: null })
      }
      for (const { clientMutationId } of request.body.answers) saved.add(clientMutationId)
      return offline()
    }
    const id = review.answerReviewCard('hal', { cardId: 'c1', rating: 'again' })
    await settle()
    assert.deepEqual([...saved], [id])
    assert.equal(await review.undoReviewAnswer('hal', id), 'failed')
    assert.equal(box.unsentCount('hal'), 1)
    undoWorks = true
    assert.equal(await review.undoReviewAnswer('hal', id), 'undone')
    await settle()
    assert.deepEqual([saved.size, box.unsentCount('hal')], [0, 0])
  }, 'hal')

  await check('撤销一直没有回应：到时限算没撤成，别的记录接着发', async () => {
    const realTimeout = globalThis.setTimeout
    globalThis.fetch = (inner => (url, init = {}) => String(url).endsWith('word-review/undo')
      ? new Promise((_, reject) => { init.signal.addEventListener('abort', () => reject(init.signal.reason)) }) : inner(url, init))(normalFetch)
    globalThis.setTimeout = (run, ms, ...rest) => realTimeout(run, ms === 30_000 ? 60 : ms, ...rest)
    try {
      const id = review.answerReviewCard('jo', { cardId: 'c1', rating: 'good' })
      await settle()
      const undoing = review.undoReviewAnswer('jo', id)
      review.answerReviewCard('jo', { cardId: 'c2', rating: 'good' })
      assert.equal(await undoing, 'failed')
      await settle()
      assert.equal(box.unsentCount('jo'), 0)
    } finally {
      globalThis.setTimeout = realTimeout
      globalThis.fetch = normalFetch
    }
  }, 'jo')

  await check('旧版服务器不认的新作答先留着，换成新版后发到；别的照旧跳过', async () => {
    let old = true
    answer = ({ body }) => json(200, { results: body.answers.map(({ clientMutationId, cardId, rating }) => ({ clientMutationId, status: old && (!cardId || rating === 'easy' || cardId === 'bad') ? 'invalid' : 'saved' })) })
    review.answerReviewCard('ivy', { cardId: null, senseKey: 'sense:w:lamp#s1', rating: 'good', answerMode: 'quiz' })
    review.answerReviewCard('ivy', { cardId: 'c1', rating: 'easy' })
    review.answerReviewCard('ivy', { cardId: 'bad', rating: 'good' })
    await settle()
    assert.deepEqual(box.pendingRecords('ivy').map(({ cardId }) => cardId), [null, 'c1'])
    old = false
    await reconnect()
    assert.equal(box.unsentCount('ivy'), 0)
  }, 'ivy')

  console.log(`study outbox checks passed (${checks})`)
} finally {
  stopShell()
  await vite.close()
}
process.exit(0)
