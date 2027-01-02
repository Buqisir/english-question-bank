import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { asksWhole, sentenceCount, wideGroups, wideMarks } from './lib-lecture-wide-marks.mjs'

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
  assert.equal(sentenceCount('It opens at 9 a.m. Monday and 9 P.M. Tuesday, e.g. This one.'), 1)
  assert.equal(sentenceCount('He left. “Why?” she asked.'), 2)
})

test('which questions rest on a whole paragraph', () => {
  for (const stem of ['What can we learn about John from the first two paragraphs?', 'What does the author imply in the last paragraph?', 'How does the author present the issue in the first paragraph?',
    'How does the author develop paragraph 2?', 'Paragraph 2 serves to ______.', '第二段的作用是什么', 'What is the text?', 'Where is the text probably taken from?', 'What is the best title for the text?',
    'What message does the author seem to convey in the text?', 'It can be inferred from the passage that ___.', 'What can we learn from the text?']) assert.equal(asksWhole(stem), true, stem)
  for (const stem of ['What is a feature of AI by Design according to the text?', 'Which is closest in meaning to “a dab hand” in paragraph 1?', 'Which best explains the phrase “take it up a notch” in Paragraph 3?', '第二段中的 wanderlust 一词意为', 'Why is the May event mentioned in paragraph 4?', 'What does the underlined word “simulating” mean in paragraph 2?',
    'What does “it” in paragraph 3 refer to?', 'Why did they walk downriver?', '第三段画线词是什么意思']) assert.equal(asksWhole(stem), false, stem)
})

test('a malformed draft never breaks the check, and the merge still gets to name it', t => {
  const bad = draft('answer-evidence', 'walked downriver', ZH1)
  const teaching = bad.groups.g.teachingContent
  teaching.annotations[0].questionIds = 'question:p:46'
  teaching.completedSourceTexts = [{ textId: 's', text: 5 }]
  teaching.translation.paragraphs.push({ paragraphId: 'z:1', quote: 7 })
  assert.equal(wideMarks(paper(WHY), bad).length, 1)
  for (const value of [null, [], 'x', { groups: null }, { groups: { g: { teachingContent: 'x' } } }]) assert.deepEqual(wideMarks(paper(WHY), value), [])
  const folder = mkdtempSync(path.join(tmpdir(), 'wide-marks-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = (name, text) => { const at = path.join(folder, name); writeFileSync(at, text); return at }
  const request = file('request.json', JSON.stringify(paper(WHY)))
  const groups = [{ key: 'cloze', request, draft: file('wide.json', JSON.stringify(draft('answer-evidence', 'walked downriver', ZH1))) }, { key: 'seven', request, draft: file('broken.json', '{') }]
  assert.deepEqual(wideGroups(groups).map(({ group, marks }) => [group.key, marks.length]), [['cloze', 1]])
})
