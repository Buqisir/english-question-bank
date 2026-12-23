#!/usr/bin/env node
// 听力原文里印着的题号（BUB-638）：读出时去掉，偏移、依据原句和连读标注一起跟着走；存着的原文不动。
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { listeningAnalysisForReading, stripPrintedQuestionMarks } from '../shared/listening-sentences/printedQuestionMarks.mjs'
import { questionMarkRuns, quoteRanges, rangesInPiece } from '../shared/analysis/questionMarks.mjs'
import { CONNECTED_SPEECH_SCHEMA } from '../shared/listening-connected-speech/format.mjs'
import { bindToAnalysis, sentenceTextSha } from '../server/listening-connected-speech/store.mjs'
import { renderListeningGroup } from '../server/exports/companion-analysis/listening.mjs'

// 三份福州卷里见过的写法都在：标签后、句首、连写两个、带圈码、后面没有空格、换行后；
// [2024] 和第 99 题不是本段的题，第 10 题没有依据原句（页面不会标它的号），都要留着。
const transcript = 'M: [6] Sorry, I was out.\nW: [8][9] Yes, I read the [2024] plan. [8]② It’s in\nthe paper.\n[7]① Good. [10] Bye. [99] End [6].'
const sentence = (id, text, start, extra = {}) => {
  const utf16Start = transcript.indexOf(text)
  assert.ok(utf16Start >= 0, text)
  return { id, en: text, utf16Start, utf16End: utf16Start + text.length, passes: [{ start, end: start + 1 }], ...extra }
}
const question = (number, quote) => ({ questionId: `question:listening:${number}`, segmentId: 's', evidence: { quote } })
const analysis = () => ({
  schemaVersion: 'listening-analysis-v1',
  materials: { s: {
    segmentId: 's', transcript, questionIds: [6, 7, 8, 9, 10].map(number => `question:listening:${number}`),
    topic: { theme: '', themeGroup: '', subtopic: '' }, summaryZh: '', translationZh: '',
    sentences: [
      sentence('s:1', '[6] Sorry, I was out.', 0, { speaker: 'M', questionNumbers: [6] }),
      sentence('s:2', '[8][9] Yes, I read the [2024] plan.', 1, { speaker: 'W', questionNumbers: [9] }),
      sentence('s:3', '[8]② It’s in', 2, { speaker: 'W' }),
      sentence('s:4', 'the paper.', 3, { speaker: 'W' }),
      // 2026-05 那份的切句把标记留在两句之间。
      sentence('s:5', 'Good.', 4, { speaker: 'W', questionNumbers: [7] }),
    ],
  } },
  questions: Object.fromEntries([question(6, 'Sorry, I was out.'), question(7, 'Good.'), question(8, '[8]② It’s in\nthe paper.'),
    question(9, 'Yes, I read the [2024] plan.'), question(10, '')].map(item => [item.questionId, item])),
})
const clean = 'M: Sorry, I was out.\nW: Yes, I read the [2024] plan. It’s in\nthe paper.\nGood. [10] Bye. [99] End.'

test('removes only the printed numbers of questions the page numbers itself', () => {
  const stored = analysis()
  const read = listeningAnalysisForReading(stored)
  assert.equal(read.materials.s.transcript, clean)
  assert.deepEqual(stored, analysis(), 'the stored analysis is not changed')
  assert.equal(read.questions['question:listening:8'].evidence.quote, 'It’s in\nthe paper.')
})

test('sentence text and offsets follow, with ids, times and numbers kept', () => {
  const { sentences, transcript: text } = listeningAnalysisForReading(analysis()).materials.s
  assert.deepEqual(sentences.map(item => item.en),
    ['Sorry, I was out.', 'Yes, I read the [2024] plan.', 'It’s in\nthe paper.', 'Good.'])
  for (const item of sentences) assert.equal(text.slice(item.utf16Start, item.utf16End), item.en)
  assert.deepEqual(sentences.map(item => item.id), ['s:1', 's:2', 's:3', 's:5'])
  assert.deepEqual(sentences[2].passes, [{ start: 2, end: 4 }])
  assert.deepEqual(sentences[1].questionNumbers, [9])
})

test('each question is numbered once, at its own evidence', () => {
  const read = listeningAnalysisForReading(analysis())
  const { transcript: text } = read.materials.s
  const ranges = quoteRanges(text, Object.values(read.questions).map(item => ({ quote: item.evidence.quote, questionIds: [item.questionId] })))
  const options = { questionNo: id => id.split(':').at(-1), answersInText: false }
  const runs = questionMarkRuns(text, rangesInPiece(text, ranges, 0, Array.from(text).length), options).filter(run => run.clue)
  assert.deepEqual(runs.map(run => [run.before.join(), run.text]),
    [['6', 'Sorry, I was out.'], ['9', 'Yes, I read the [2024] plan.'], ['8', 'It’s in\nthe paper.'], ['7', 'Good.']])
})

test('an analysis without printed numbers comes back as the same object', () => {
  const plain = analysis()
  plain.materials.s = { ...plain.materials.s, transcript: 'M: See note [2024].', sentences: undefined }
  assert.equal(stripPrintedQuestionMarks(plain), plain)
})

test('connected-speech marks move with the text; the dictionary index keeps the stored offsets', () => {
  const stored = analysis()
  const [first] = stored.materials.s.sentences
  const at = first.en.indexOf('was out')
  const document = (en, from) => ({ schemaVersion: CONNECTED_SPEECH_SCHEMA, segments: { s: { accent: 'us' } }, sentences: { 's:1': {
    segmentId: 's', binding: { textSha256: sentenceTextSha(en), start: 0, end: 1 }, marks: [{ type: 'link', from, to: from + 7, heard: 'x' }] } } })
  const marksOf = (doc, options) => bindToAnalysis(doc, stored, options).segments.s.sentences['s:1']
  const read = listeningAnalysisForReading(stored).materials.s.sentences[0].en
  const [moved] = marksOf(document(first.en, at))
  assert.equal(read.slice(moved.from, moved.to), 'was out')
  assert.equal(marksOf(document(first.en, at), { printedMarks: true })[0].from, at)
  // 离线补标下载的是去掉题号后的讲评：按那种句子标的也对得上。
  assert.equal(marksOf(document(read, read.indexOf('was out')))[0].from, read.indexOf('was out'))
})

// 一段原文、一句一条，第 6 题的引文是 quote。
const single = (text, quote, pieces = []) => ({ materials: { s: { segmentId: 's', transcript: text, questionIds: ['question:listening:6'],
  sentences: pieces.map((piece, index) => ({ id: `s:${index + 1}`, en: piece, utf16Start: text.lastIndexOf(piece),
    utf16End: text.lastIndexOf(piece) + piece.length, passes: [{ start: index, end: index + 0.9 }] })) } },
questions: { 'question:listening:6': question(6, quote) } })

test('keeps the number when the quote would otherwise match an earlier line', () => {
  const stored = single('M: Yes, I do.\nW: Really?\nM: [6] Yes, I do.', '[6] Yes, I do.')
  assert.equal(stripPrintedQuestionMarks(stored), stored)
  // 引文里印的是别的题的题号，或者题号印在前面那句里，也一样不能跳。
  const withSeven = (text, six, seven) => {
    const item = single(text, six)
    item.materials.s.questionIds.push('question:listening:7')
    item.questions['question:listening:7'] = question(7, seven)
    return item
  }
  for (const item of [
    withSeven('M: Yes, I do.\nW: Really?\nM: [6] Yes, I do. It is late.', '[6] Yes, I do. It is late.', '[6] Yes, I do.'),
    withSeven('M: Yes, [6] I do. It is late.\nW: Really?\nM: Yes, I do.', 'It is late.', 'Yes, I do.'),
  ]) {
    const read = stripPrintedQuestionMarks(item)
    const { quote } = read.questions['question:listening:7'].evidence
    assert.equal(read.materials.s.transcript.indexOf(quote), item.materials.s.transcript.lastIndexOf(quote))
  }
})

test('words around a removed number stay apart, and a sentence has no space at its ends', () => {
  const read = (...args) => stripPrintedQuestionMarks(single(...args)).materials.s
  assert.equal(read('I was out[6] and left.', 'I was out').transcript, 'I was out and left.')
  assert.equal(read('He said “[6] Sorry.”', 'He said').transcript, 'He said “Sorry.”')
  assert.equal(read('"Go."[6] Then he left.', 'Then he left.').transcript, '"Go." Then he left.')
  assert.equal(read('He said "[6] Sorry."', 'He said').transcript, 'He said "Sorry."')
  const glued = read('M:[6] Sorry. Fine. [6]\nW: Bye.', 'Sorry.', ['[6] Sorry.', 'Fine. [6]'])
  assert.equal(glued.transcript, 'M: Sorry. Fine.\nW: Bye.')
  assert.deepEqual(glued.sentences.map(item => item.en), ['Sorry.', 'Fine.'])
  for (const item of glued.sentences) assert.equal(glued.transcript.slice(item.utf16Start, item.utf16End), item.en)
})

test('marks labelled on the stored halves of a wrapped sentence land on the merged, unnumbered one', () => {
  const stored = analysis()
  const [, , head, tail] = stored.materials.s.sentences
  const mark = (item, word) => ({ segmentId: 's', binding: { textSha256: sentenceTextSha(item.en), ...item.passes[0] },
    marks: [{ type: 'link', from: item.en.indexOf(word), to: item.en.indexOf(word) + word.length, heard: 'x' }] })
  const bound = bindToAnalysis({ segments: { s: { accent: 'us' } }, sentences: { 's:3': mark(head, 'in'), 's:4': mark(tail, 'the paper') } }, stored)
  const { en } = listeningAnalysisForReading(stored).materials.s.sentences[2]
  assert.deepEqual(bound.segments.s.sentences['s:3'].map(item => en.slice(item.from, item.to)), ['in', 'the paper'])
})

test('the page route and the companion PDF both use the rule', async () => {
  const { sendPaperAssetStatic } = await import('../server/paper-import/paperAssetStatic.mjs')
  const root = mkdtempSync(path.join(tmpdir(), 'printed-marks-'))
  try {
    const dir = path.join(root, 'paper-x', 'versions', 'v1', 'analyses')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'listening-analysis-v1.json'), JSON.stringify(analysis()))
    let body
    sendPaperAssetStatic({ method: 'GET', headers: {} }, { writeHead() {}, end(bytes) { body = bytes } },
      '/paper-assets/paper-x/versions/v1/analyses/listening-analysis-v1.json', root, 'private, no-cache')
    assert.equal(JSON.parse(body).materials.s.transcript, clean)
  } finally { rmSync(root, { recursive: true, force: true }) }

  const questionIds = [6, 7, 8, 9].map(number => `question:listening:${number}`)
  const html = renderListeningGroup({ group: { questionIds }, title: '听力', analysis: analysis(), answers: [], openingHeadings: '',
    paperAsset: { content: { questions: Object.fromEntries(questionIds.map((id, index) => [id, { questionId: id, questionNo: 6 + index }])) },
      answerKey: { answers: {} } } })
  const lines = html.slice(html.indexOf('听力原文')).replace(/<[^>]+>/gu, '')
  assert.equal(lines.match(/\[6\]/gu)?.length, 1)
  assert.ok(!lines.includes('②'))
})
