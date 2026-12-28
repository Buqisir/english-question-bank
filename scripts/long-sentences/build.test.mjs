import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compileFixture } from '../../shared/sentence-analysis/compileFixture.mjs'
import { mainSample } from '../../shared/sentence-analysis/fixtures/core-samples.mjs'
import { buildUploads, uploadPaper } from './build.mjs'
import { checkOnlineLongSentences, longSentenceReport } from './online.mjs'

const text = mainSample.sentenceText
const row = (overrides = {}) => ({ id: '101-001', papers: ['paper-a'], t: text, a: compileFixture(mainSample, { id: 'x' }), ...overrides })

test('a sentence shared by two papers is written into both; one with blanks keeps the way it is printed', () => {
  const { uploads, problems } = buildUploads([row({ papers: ['paper-b', 'paper-a'] }), row({ id: '101-002', src: text.replace('postponed', '__56__ (postpone)') })])
  assert.deepEqual(problems, [])
  assert.deepEqual([...uploads].map(([paperId, { sentences }]) => [paperId, sentences.map(({ id, shown }) => [id, Boolean(shown)])]),
    [['paper-a', [['101-001', false], ['101-002', true]]], ['paper-b', [['101-001', false]]]])
})

test('the same sentence twice, or one the server would refuse, is reported', () => {
  const { uploads, problems } = buildUploads([row(), row({ id: '101-009' }), row({ id: '102-001', papers: ['paper-b'], t: 'Other words altogether here.' })])
  assert.deepEqual([...uploads.keys()], ['paper-a'])
  assert.match(problems.join('\n'), /101-009 和 101-001 是同一句[^]*paper-b：/)
})

test('an upload is read back and compared', async () => {
  const body = buildUploads([row()]).uploads.get('paper-a')
  const get = Object.assign(async () => ({ status: 200, body }), { put: async () => ({ status: 200, body: {} }) })
  assert.equal(await uploadPaper(body, get), 1)
  await assert.rejects(uploadPaper(body, Object.assign(async () => ({ status: 200, body: { ...body, sentences: [] } }), { put: get.put })), /不一样/)
  await assert.rejects(uploadPaper(body, Object.assign(async () => assert.fail('no read'), { put: async () => ({ status: 403, body: { error: 'forbidden' } }) })), /403 forbidden/)
})

test('a paper without long sentences, or a server without the route, costs one read', async () => {
  const seen = []
  const answer = reply => async target => { seen.push(target); return reply }
  assert.equal(await checkOnlineLongSentences('paper-x', answer({ status: 200, body: { sentences: [] } })), null)
  assert.equal(await checkOnlineLongSentences('paper-x', answer({ status: 404, body: null })), null)
  assert.equal(seen.length, 2)
  await assert.rejects(checkOnlineLongSentences('paper-x', answer({ status: 503, body: null })), /503/)
})

test('the report names the sentences whose words were changed', () => {
  assert.match(longSentenceReport({ paperId: 'paper-x', sentences: 2, placed: 1, missing: [{ id: '101-001', text: 'It rained.' }] }), /^⚠ paper-x：长难句 1\/2 [^]*✗ 101-001：It rained\.$/)
  assert.equal(longSentenceReport({ paperId: 'paper-x', sentences: 1, placed: 1, missing: [] }), 'paper-x：长难句 1/1 对得上')
})
