import assert from 'node:assert/strict'
import test from 'node:test'
import { analysisPdfRetired, declareFastListening, fastProductSet } from './lib-fast-products.mjs'

test('无听力必须显式声明，产品选择不取决于音频文件', () => {
  assert.deepEqual(fastProductSet({}).products, ['largeComplete', 'largeNoListening', 'economy8', 'answerOnly'])
  const config = declareFastListening({}, 'absent-by-exam-design', null)
  assert.deepEqual(fastProductSet(config, 0), {
    products: ['largeNoListening', 'economy8', 'answerOnly'],
    editions: ['largeNoListening', 'economy8'], hasListening: false,
  })
  assert.throws(() => declareFastListening({}, 'none', null), /只接受/)
  assert.throws(() => declareFastListening(config, null, '/recording.mp3'), /不能附带/)
  assert.throws(() => fastProductSet(config, 2), /Canonical/)
  assert.throws(() => fastProductSet({}, 0), /Canonical/)
  assert.throws(() => fastProductSet({ listening: 'absent' }, 0), /Canonical/)
})

test('历史有听力保留四产品与三版分页，不改既有来源配置', () => {
  const config = { paperId: 'paper-historical', provenance: { year: 2026, month: 4 } }
  assert.equal(declareFastListening(config, null, '/recording.mp3'), config)
  assert.deepEqual(fastProductSet(config, 2), {
    products: ['largeComplete', 'largeNoListening', 'economy8', 'answerOnly'],
    editions: ['largeComplete', 'largeNoListening', 'economy8'], hasListening: true,
  })
})

test('返修重冻时，只有听力讲评的旧解析 PDF 可以消失；有讲评的不行（BUB-655）', () => {
  const before = { 'analysis.pdf': 7, 'economy8.pdf': 8 }, after = { 'economy8.pdf': 8 }
  assert.equal(analysisPdfRetired(before, after, {}), true)
  assert.equal(analysisPdfRetired(before, after, { analysisDigest: 'a' }), false)
  assert.equal(analysisPdfRetired(before, before, {}), false)
  assert.equal(analysisPdfRetired(after, after, {}), false)
})
