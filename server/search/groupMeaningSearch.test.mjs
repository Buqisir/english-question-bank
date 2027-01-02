// 找题检索第二期（BUB-800）：换个说法也能搜到。用仓库里真的词片向量表测。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildLexicalIndex, searchLexicalIndex } from './groupLexicalSearch.mjs'
import {
  MEANING_ONLY_FLOOR, MEANING_TOP, buildMeaningIndexSteps, embedText, loadWordVectors, rankByMeaning, segmentHan,
} from './groupMeaningSearch.mjs'

const words = loadWordVectors()
const cosine = (a, b) => {
  const x = embedText(words, a)
  const y = embedText(words, b)
  return x.reduce((sum, value, index) => sum + value * y[index], 0)
}
function finish(steps) {
  for (;;) { const step = steps.next(); if (step.done) return step.value }
}
function doc(groupId, fields = {}) {
  return { groupId, paperId: `paper-${groupId}`, family: 'reading', genre: '说明', year: 2025, slot: 'A', realExam: false, ...fields }
}
function build(documents) {
  const index = buildLexicalIndex(documents)
  index.meaning = finish(buildMeaningIndexSteps(documents, () => words))
  return index
}
const ids = result => result.hits.map(hit => hit.groupId)

test('切词片：取整词，表里没有的字跳过', () => {
  const text = run => segmentHan(words, run).map(id => [...words.pieces.keys()][id])
  assert.deepEqual(text('人工智能'), ['人工智能'])
  assert.equal(text('保护动物').join(''), '保护动物')
  assert.deepEqual(text('\u3400'), [])
})

test('意思相近的说法比不相干的近；没有汉字的没有向量', () => {
  assert.ok(cosine('母亲', '妈妈') > cosine('母亲', '海洋') + 0.3)
  assert.equal(embedText(words, 'climate change 2024'), null)
  assert.equal(embedText(words, ''), null)
})

const library = [
  doc('mother', { profile: '妈妈照顾生病的孩子', phrases: ['妈妈的爱', '妈妈照顾孩子'] }),
  doc('ocean', { profile: '海洋塑料污染威胁鱼类', phrases: ['海洋污染'] }),
  doc('music', { profile: '音乐帮助人们放松心情', phrases: ['音乐的作用'] }),
  doc('letter', { family: 'application-writing', genre: null, profile: '', prompt: '假定你是李华，请给外教写一封感谢信' }),
]

test('一个字都没对上、意思对上的也能搜到；没有向量时照旧搜不到', () => {
  assert.deepEqual(ids(searchLexicalIndex(buildLexicalIndex(library), '母亲')), [])
  const result = searchLexicalIndex(build(library), '母亲')
  assert.equal(ids(result)[0], 'mother')
  assert.deepEqual(result.hits[0].matchedSegments, [], '没对上的字不能说对上了')
  assert.ok(!ids(result).includes('music'), `余弦不到 ${MEANING_ONLY_FLOOR} 的不列`)
})

test('应用文没有向量，不会因此被挤下去', () => {
  assert.equal(ids(searchLexicalIndex(build(library), '感谢信'))[0], 'letter')
})

test('条件和可见范围照样管意思分', () => {
  const index = build(library)
  assert.ok(!ids(searchLexicalIndex(index, '母亲', { visible: document => document.groupId !== 'mother' })).includes('mother'))
  const cloze = build([...library, doc('cloze', { family: 'cloze', profile: '妈妈陪伴孩子', phrases: ['妈妈'] })])
  assert.deepEqual(ids(searchLexicalIndex(cloze, '母亲 完型')), ['cloze'])
})

test('英文查询、只有条件的查询和没有向量时一样', () => {
  const documents = [...library, doc('en', { profile: '气候', english: 'climate change is real', year: 2023 })]
  for (const query of ['climate change', '2023', '说明文']) {
    assert.deepEqual(ids(searchLexicalIndex(build(documents), query)), ids(searchLexicalIndex(buildLexicalIndex(documents), query)))
  }
})

test('可见范围只问排在前面的，最多回 MEANING_TOP 组', () => {
  const documents = Array.from({ length: 1000 }, (_, index) => doc(`g${index}`, { profile: `妈妈照顾孩子${'的'.repeat(index % 3)}` }))
  const meaning = finish(buildMeaningIndexSteps(documents, () => words))
  let asked = 0
  const ranked = rankByMeaning(meaning, embedText(words, '母亲'), documents.map((_, index) => index), () => { asked += 1; return true })
  assert.equal(ranked.length, MEANING_TOP)
  assert.ok(asked <= 200, `问了 ${asked} 次`)
})

test('词片清单和向量表对不上时报错，不悄悄算错', () => {
  assert.throws(() => loadWordVectors(new URL('./no-such-dir/', import.meta.url)))
})
