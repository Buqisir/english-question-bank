// Spec docs/cuts/agent-soft-publish S6: the import account soft-publishes only the
// exact latest renderer-current Candidate, with the digests the server holds.
import test from 'node:test'
import assert from 'node:assert/strict'
import { unfinishedVectorLines } from './batch-run.mjs'
import { SOFT_PUBLISH_MEMORY_BUSY_EXIT, softPublish, softPublishBody, softPublishMemoryBusy, withMemoryBusyRetry } from './review.mjs'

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
        phrases: (paperId) => { steps.push(`phrases ${paperId}`) }, ...deps })
    } catch (error) { steps.push(error.message) } finally { process.argv = argv }
    return steps
  }
  assert.deepEqual(await run([]), ['check', 'publish', 'fill paper-x', 'phrases paper-x'])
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
