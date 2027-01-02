import assert from 'node:assert/strict'
import test from 'node:test'
import { sentenceCount, wideMarks } from './lib-lecture-wide-marks.mjs'

const P1 = 'I could feel fear. Time stood still. We walked downriver to put some distance between us.'
const ZH1 = '我感到恐惧。时间仿佛静止了。我们向下游走去，与它们拉开距离。'
const paper = stem => ({ sourceGroup: { material: { group: { paragraphs: [{ id: 'b:1', text: P1 }], questions: [{ id: 'question:p:46', stem }] } } } })
const draft = (kind, source, translation) => ({ groups: { g: { teachingContent: {
  translation: { paragraphs: [{ paragraphId: 'z:1', quote: ZH1 }] },
  annotations: [{ annotationId: 'a', kind, questionIds: ['question:p:46'], sourceRanges: [{ textId: 's', paragraphId: 'b:1', quote: source }], translationRanges: [{ paragraphId: 'z:1', quote: translation }] }] } } } })
const sides = (stem, ...args) => wideMarks(paper(stem), draft(...args)).map(({ side }) => side)
const WHY = 'Why did they walk downriver?'

test('the translation of a few words may not be the whole paragraph', () => {
  const [only, ...more] = wideMarks(paper(WHY), draft('answer-evidence', 'walked downriver', ZH1))
  assert.equal(more.length, 0)
  assert.match(only.text, /^第 46 题的证据标注（annotationId a，译文）划得太宽：「我感到恐惧。.*只划和原文标注「walked downriver」对应的那几个字$/u)
  assert.deepEqual(sides(null, 'answer-insertion', 'downriver', ZH1), ['译文'])
  assert.deepEqual(sides(null, 'sentence-structure', 'Time stood still.', ZH1), ['译文'])
})

test('most of the paragraph is too wide as well, one clause or sentence is not', () => {
  assert.deepEqual(sides(WHY, 'answer-evidence', 'walked downriver', '时间仿佛静止了。我们向下游走去'), ['译文'])
  assert.deepEqual(sides(WHY, 'answer-evidence', 'We walked downriver', '我们向下游走去，与它们拉开距离。'), [])
  assert.deepEqual(sides(WHY, 'answer-evidence', 'I could feel fear. Time stood still.', '我感到恐惧。时间仿佛静止了。'), [])
})

test('a long English sentence does not excuse a translation of the whole paragraph', () => {
  const long = 'Time stood still. We walked downriver to put some distance between us.'
  assert.deepEqual(sides(WHY, 'answer-evidence', long, ZH1), ['译文'])
  assert.deepEqual(sides(WHY, 'answer-evidence', long, '时间仿佛静止了。我们向下游走去，与它们拉开距离。'), [])
})

test('a whole paragraph is the evidence only where the question asks about the whole', () => {
  assert.deepEqual(sides(WHY, 'answer-evidence', P1, ZH1), ['原文', '译文'])
  assert.deepEqual(sides('What is the text mainly about?', 'answer-evidence', P1, ZH1), [])
  assert.deepEqual(sides('What does paragraph 1 tell us?', 'answer-evidence', P1, ZH1), [])
  assert.deepEqual(sides('What does the word “still” in paragraph 1 mean?', 'answer-evidence', P1, ZH1), ['原文', '译文'])
  assert.deepEqual(sides('What is the text mainly about?', 'answer-evidence', 'Time stood still.', ZH1), ['译文'])
})

test('drafts without marks pass', () => assert.deepEqual(wideMarks(paper(WHY), { groups: { g: { overview: 'x' } } }), []))

test('sentences are counted in both languages', () => {
  assert.equal(sentenceCount(ZH1), 3)
  assert.equal(sentenceCount('“嘿，熊！”我说。'), 1)
  assert.equal(sentenceCount('他走了。“真的？”她问道。'), 2)
  assert.equal(sentenceCount('准确率达到82.3%，高出18%'), 1)
  assert.equal(sentenceCount(P1), 3)
  assert.equal(sentenceCount('Mr. Smith paid 3.5 dollars to J. Cline.'), 1)
  assert.equal(sentenceCount('“Is it?” he asked.'), 1)
  assert.equal(sentenceCount('He left. “Why?” she asked.'), 2)
})
