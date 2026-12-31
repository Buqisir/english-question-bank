// Spec docs/cuts/agent-soft-publish S6: the import account soft-publishes only the
// exact latest renderer-current Candidate, with the digests the server holds.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { unfinishedVectorLines } from './batch-run.mjs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { patientDispatcher, pushReadingCards, SOFT_PUBLISH_MEMORY_BUSY_EXIT, SOFT_PUBLISH_WAIT_MS, softPublish, softPublishBody, softPublishMemoryBusy, withMemoryBusyRetry } from './review.mjs'

const revisionId = 'rev-11111111-2222-3333-4444-555555555555'
const status = (latest, extra = {}) => ({ latestRevisionId: latest?.id ?? null, latest, rendererStale: false, ...extra })
const candidate = { id: revisionId, reviewKind: 'candidate', bundleDigest: 'sha256:b', rendererBuildId: 'sha256:r' }

test('the exact latest Candidate yields the staff-only publish body', () => {
  assert.deepEqual(softPublishBody(status(candidate), revisionId).body,
    { intent: 'publish', bundleDigest: 'sha256:b', rendererBuildId: 'sha256:r' })
  assert.equal('targetVisibility' in softPublishBody(status(candidate), revisionId).body, false)
})

test('an already public paper is left to the Owner, without a request body', () => {
  const result = softPublishBody(status(candidate, { promotion: { targetVisibility: 'public', state: 'published' } }), revisionId)
  assert.equal(result.body, undefined)
  assert.match(result.skip, /Owner/u)
  assert.ok(softPublishBody(status(candidate, { promotion: { targetVisibility: 'staff', state: 'published' } }), revisionId).body)
})

test('another revision, an OCR revision, a stale renderer or missing digests are refused', () => {
  assert.match(softPublishBody(status({ ...candidate, id: 'rev-other' }), revisionId).error, /最新的送审版本/u)
  assert.match(softPublishBody(status({ ...candidate, reviewKind: 'ocr' }), revisionId).error, /不是 Candidate/u)
  assert.match(softPublishBody(status(candidate, { rendererStale: true }), revisionId).error, /渲染构建已过期/u)
  assert.match(softPublishBody(status({ ...candidate, bundleDigest: null }), revisionId).error, /缺少/u)
  assert.match(softPublishBody(null, revisionId).error, /最新的送审版本/u)
})

// BUB-532: a 503 MEMORY_BUSY refusal happens before admission, so only it is retried.
const busy = () => Object.assign(new Error('503 IMPORT_REVIEW_PROMOTION_MEMORY_BUSY'),
  { status: 503, code: 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY' })

test('MEMORY_BUSY is retried after a wait and then succeeds', async () => {
  const sleeps = []
  let calls = 0
  const result = await withMemoryBusyRetry(async () => { if (++calls < 3) throw busy(); return { status: 'published' } },
    { attempts: 3, delayMs: 60_000, sleep: async (ms) => { sleeps.push(ms) } })
  assert.deepEqual(result, { status: 'published' })
  assert.equal(calls, 3)
  assert.deepEqual(sleeps, [60_000, 60_000])
})

test('MEMORY_BUSY on every attempt returns the busy marker without throwing', async () => {
  let calls = 0
  const result = await withMemoryBusyRetry(async () => { calls++; throw busy() }, { attempts: 3, sleep: async () => {} })
  assert.equal(result, softPublishMemoryBusy)
  assert.equal(calls, 3)
  assert.equal(SOFT_PUBLISH_MEMORY_BUSY_EXIT, 75)
})

test('any other failure is thrown at once and never replayed', async () => {
  for (const error of [Object.assign(new Error('503'), { status: 503, code: 'IMPORT_REVIEW_PROMOTION_UNKNOWN' }),
    Object.assign(new Error('409'), { status: 409, code: 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY' }), new Error('network')]) {
    let calls = 0
    await assert.rejects(withMemoryBusyRetry(async () => { calls++; throw error }, { sleep: async () => {} }), error)
    assert.equal(calls, 1)
  }
})

// BUB-384: a direct soft publish fills the paper's vectors; repair and fast-import fill after their receipt.
test('only a direct soft publish fills the vectors and checks the search phrases, once, after checking that it can', async (t) => {
  t.mock.method(console, 'log', () => {})
  const warned = t.mock.method(console, 'error', () => {})
  const argv = process.argv
  const run = async (flags, { latest = status(candidate), ...deps } = {}) => {
    const steps = []
    process.argv = [...argv.slice(0, 2), 'soft-publish', 'paper-x', '--revision', revisionId, ...flags]
    try {
      await softPublish('paper-x', { requireDependency: () => steps.push('check'),
        request: async (_url, options) => { if (!options) return latest; steps.push('publish'); return { status: 'published' } },
        fill: (paperId) => { steps.push(`fill ${paperId}`); return { status: 'failed', later: 'the command' } },
        phrases: (paperId) => { steps.push(`phrases ${paperId}`) }, cards: (paperId) => { steps.push(`cards ${paperId}`) }, speechBefore: (paperId) => { steps.push(`speech before ${paperId}`) }, speech: (paperId) => { steps.push(`speech ${paperId}`) }, ...deps })
    } catch (error) { steps.push(error.message) } finally { process.argv = argv }
    return steps
  }
  assert.deepEqual(await run([]), ['check', 'speech before paper-x', 'publish', 'fill paper-x', 'phrases paper-x', 'cards paper-x', 'speech paper-x'])
  assert.match(warned.mock.calls.at(-1).arguments[0], /未完成.*\n {2}the command/u)
  assert.deepEqual(await run(['--fill-by-caller']), ['publish'])
  assert.deepEqual(await run([], { requireDependency: () => { throw new Error('missing') } }), ['missing'], 'nothing was published')
  assert.deepEqual(await run([], { latest: status(candidate, { promotion: { targetVisibility: 'public', state: 'published' } }) }), [])
  assert.match(warned.mock.calls.at(-1).arguments[0], /waiting-owner-publish/u)
})

test('a batch lists every paper whose vectors are not complete, with the commands', () => {
  assert.deepEqual(unfinishedVectorLines({ a: { paperName: '甲', paperId: 'paper-a', vectorsUnfinished: [] }, b: {} }), [])
  const lines = unfinishedVectorLines({ a: { paperName: '甲', paperId: 'paper-a', vectorsUnfinished: ['fill a', 'fill b'] } })
  assert.match(lines[0], /1 份卷/u)
  assert.deepEqual(lines.slice(1), ['- 甲（paper-a）', '  fill a', '  fill b'])
})

// BUB-651: 150 s of memory wait plus 300 s for the result must not end as "fetch failed".
test('the publish request waits longer than the memory wait plus the result wait, and still ends as an error when it runs out', async (t) => {
  assert.ok(SOFT_PUBLISH_WAIT_MS > 150_000 + 300_000)
  const server = createServer((_request, response) => setTimeout(() => response.end('late'), 2_500))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const url = `http://127.0.0.1:${server.address().port}/`
  assert.equal(await (await fetch(url, { dispatcher: patientDispatcher(20_000) })).text(), 'late')
  await assert.rejects(fetch(url, { dispatcher: patientDispatcher(500) }), (error) => error.cause?.code === 'UND_ERR_HEADERS_TIMEOUT')
  let sent
  const argv = process.argv
  process.argv = [...argv.slice(0, 2), 'soft-publish', 'paper-x', '--revision', revisionId, '--fill-by-caller']
  t.mock.method(console, 'log', () => {})
  try {
    await softPublish('paper-x', { request: async (_url, options) => {
      if (!options) return status(candidate)
      sent = options
      return { status: 'published' }
    } })
  } finally { process.argv = argv }
  assert.equal(typeof sent.dispatcher?.dispatch, 'function')
})

test('reading cards: what went up last time may be replaced, what anybody else wrote or changed may not (BUB-694)', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-push-cards-'))
  const file = path.join(dir, 'cards.json')
  const [A, B, C] = ['x-r1-aaaaaaaa', 'x-r1-bbbbbbbb', 'x-r2-aaaaaaaa']
  const paper = (ids, concept = '甲') => ({ paperId: 'paper-x', cards: ids.map(id => ({ id, conceptId: id })), concepts: Object.fromEntries(ids.map(id => [id, { concept }])) })
  const upload = (...args) => writeFileSync(file, JSON.stringify({ ...paper(...args), overwriteConcepts: ['somebody-elses'] }))
  let online = null
  let asked = null
  const request = async (_route, init) => {
    if (init?.method === 'PUT') { ({ overwriteConcepts: asked, ...online } = JSON.parse(init.body)); return { ok: true } }
    if (!online) throw Object.assign(new Error('not found'), { status: 404 })
    return online
  }
  const push = extra => pushReadingCards('paper-x', { file, replace: false, request, ...extra })
  const ids = () => online.cards.map(({ id }) => id)
  try {
    upload([A, B])
    await push()
    assert.deepEqual([ids(), asked], [[A, B], [A, B]], 'only this paper’s own entries may be rewritten')
    upload([A, B], '改过的解释')
    await push()
    assert.equal(online.concepts[A].concept, '改过的解释')
    upload([C])
    await push()
    assert.deepEqual(ids(), [C], 'a rewritten passage')
    upload([])
    await push()
    assert.deepEqual(ids(), [], 'every card refused')

    upload([A])
    await push()
    online = structuredClone(online)
    online.cards[0].here = '别处改的'
    await assert.rejects(push(), /别处写过或改过/u)
    assert.equal(online.cards[0].here, '别处改的')
    await push({ replace: true })
    assert.equal(online.cards[0].here, undefined)
    online = paper(['by-hand-1'])
    await assert.rejects(push(), /别处写过或改过/u)
    rmSync(path.join(dir, 'reading-cards-uploaded.json'))
    online = paper([A])
    await push()
    online = paper([A], '另一台机器传的')
    rmSync(path.join(dir, 'reading-cards-uploaded.json'))
    await assert.rejects(push(), /别处写过或改过/u, 'no record of the last upload')

    await assert.rejects(push({ replace: true, request: async (route, init) => (init ? {} : online) }), /读回来和上传的不一样/u)
    await assert.rejects(push({ request: async () => { throw Object.assign(new Error('HTTP 502'), { status: 502 }) } }), /502/u)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
