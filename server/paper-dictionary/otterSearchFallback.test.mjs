// 查词落空后的两条回退（BUB-518，规划线程 12-16）：写法变体（e-mail → email）、只作为短语开头的词（according → according to）。
// 用仓库里的真词条跑。
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { otherSpellings } from '../../shared/paper-dictionary/otherSpellings.mjs'
import { openOtterDictionary } from './otter.mjs'

const otter = openOtterDictionary(path.resolve(import.meta.dirname, '../..'))

test('连字符、空格写法不同的同一个词回退到已有单词词条', () => {
  assert.equal(otter.search('e-mail', null)?.entryId, 'w:email')
  // 只认词头和变体本身：kick-out 不落到短语 kick sb out，beef-up 不落到 beef sth up
  // （built-in、startup 12-19 补漏批升了自己的词条，查到的是自己）
  assert.equal(otter.search('kick-out', null), null)
  assert.equal(otter.search('beef-up', null), null)
  assert.equal(otter.search('built-in', null)?.entryId, 'w:built-in')
})

test('只作为短语开头出现的词进那条短语', () => {
  assert.equal(otter.search('according', null)?.entryId, 'w:according-to')
  assert.equal(otter.search('xyzzyq', null), null)
})

test('连字符词落到动词短语上不给短语释义，同一串词的固定短语照常给（BUB-401，规划线程 12-17）', () => {
  for (const word of ['write-up', 'plug-in', 'cut-down', 'call-in']) {
    assert.equal(otter.search(word, null), null, word)
  }
  assert.equal(otter.search('long-term', null)?.entryId, 'w:long-term')
  assert.equal(otter.search('face-to-face', null)?.entryId, 'w:face-to-face')
  // 名词 add-on 有自己的词条（BUB-596），不落到短语 add sth on
  assert.equal(otter.search('add-on', null)?.entryId, 'w:add-on-word')
  assert.equal(otter.search('step-by-step', null)?.entryId, 'w:step-by-step')
  // 不带连字符的照旧：follow up 还是动词短语
  assert.equal(otter.search('follow up', null)?.entryId, 'w:follow-up')
})

test('另一种英美拼写查得到同一个词条（BUB-518，规划线程 12-24）', () => {
  const cases = { capitalise: 'capitalize', categorise: 'categorize', characterise: 'characterize', customise: 'customize', decarbonise: 'decarbonize',
    digitalise: 'digitalize', energise: 'energize', finalise: 'finalize', overemphasise: 'overemphasize', popularise: 'popularize', publicise: 'publicize',
    revolutionise: 'revolutionize', summarise: 'summarize', symbolise: 'symbolize', sympathise: 'sympathize', summarised: 'summarize', summarising: 'summarize',
    labourer: 'laborer', fulfilment: 'fulfillment', oestrogen: 'estrogen', millimetres: 'millimetre' }
  for (const [word, headword] of Object.entries(cases)) assert.equal(otter.search(word, null)?.entryId, `w:${headword}`, word)
  for (const word of ['characterization', 'disorganised', 'popularisation', 'realisation', 'revitalisation']) assert.ok(otter.search(word, null), word)
})

test('换拼写不撞别的词，拼错的也不替它找', () => {
  // tiled ≠ tilled、scoured ≠ scored、timbre ≠ timber、prise ≠ prize、loess ≠ less
  for (const [word, wrong] of [['tiled', 'till'], ['scoured', 'score'], ['timbre', 'timber'], ['prise', 'prize'], ['loess', 'less'], ['staling', 'stall'], ['wiled', 'will'], ['logue', 'log']]) {
    assert.ok(!otherSpellings(word).some(form => otter.search(form, null)?.entryId.startsWith(`w:${wrong}`)), word)
  }
  for (const word of ['advertize', 'surprize', 'practize', 'oversised', 'capsise']) assert.deepEqual(otherSpellings(word), [], word)
})
