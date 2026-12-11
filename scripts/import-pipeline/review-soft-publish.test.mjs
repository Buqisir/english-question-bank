// Spec docs/cuts/agent-soft-publish S6: the import account soft-publishes only the
// exact latest renderer-current Candidate, with the digests the server holds.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fillSimilarVectorsAfterPublish, softPublishBody } from './review.mjs'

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

// BUB-384: after a soft publish the paper fills its own pending vectors; failures never block.
test('after a soft publish the pending vectors are filled, and a failure only warns', () => {
  const ok = fillSimilarVectorsAfterPublish('paper-x', {
    hasDependency: () => true,
    exec: (_node, args) => {
      assert.match(args[0], /fill-pending\.mjs$/u)
      assert.equal(args[1], 'paper-x')
      return '{"kind":"passage","papers":1,"groups":3,"failed":[],"remaining":0}\n'
    },
  })
  assert.deepEqual(ok, { status: 'filled', groups: 3, remaining: 0 })
  const missing = fillSimilarVectorsAfterPublish('paper-x', { hasDependency: () => false, exec: () => assert.fail('no run') })
  assert.equal(missing.status, 'skipped')
  assert.match(missing.later, /fill-pending\.mjs paper-x/u)
  const failed = fillSimilarVectorsAfterPublish('paper-x', { hasDependency: () => true, exec: () => { throw new Error('HTTP 503') } })
  assert.equal(failed.status, 'failed')
})
