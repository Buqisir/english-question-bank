import { deepStrictEqual, equal, throws } from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { recordPublication } from './repair-from-walk.mjs'
import { applyLectureTextEdits, mergeAnswerCorrections, planLectureSync, softPublish, syncGrammarAnswerCase, validateRepairRequest } from './repair.mjs'

const paperId = 'paper-fixture'
const q60 = `question:${paperId}:60`
const approval = { by: 'owner', ref: 'cmsg_fixture', at: '2026-12-09T15:16:44Z' }
const item = { id: 'walk-1', kind: 'answer_correction', questionId: q60, officialAnswer: 'Compared',
  correctedAnswer: 'compared', reason: '句中小写', approval }
const request = extra => ({ schemaVersion: 'repair-request-v1', paperId, items: [item], ...extra })

function grammar() {
  const completed = 'Old generations are large Compared to younger ones.'
  const start = completed.indexOf('Compared')
  return {
    groups: { g: {
      selectedLongSentences: [{ relatedQuestionIds: [q60], displayText: completed,
        analysisZh: 'compared to 引出比较对象。' }],
      teachingContent: {
        completedSourceTexts: [{ textId: 'completed-1', text: completed }],
        annotations: [
          { kind: 'answer-evidence', questionIds: [q60], sourceRanges: [{ textId: 'source', quote: 'large', start: 20, end: 25 }] },
          { kind: 'answer-insertion', questionIds: [q60], sourceRanges: [{ textId: 'completed-1', quote: 'Compared', start, end: start + 8 }] },
        ],
      },
    } },
    blanks: { [q60]: { answer: 'Compared', reason: '源答案为 Compared，沿用官方词形。',
      evidence: [{ relation: 'compared to 为与……相比。' }] } },
  }
}

test('validateRepairRequest requires Owner approval for answers and defers phase-two kinds', () => {
  equal(validateRepairRequest(request()).paperId, paperId)
  throws(() => validateRepairRequest(request({ items: [{ ...item, approval: undefined }] })), /Owner 先同意/u)
  throws(() => validateRepairRequest(request({ items: [{ ...item, approval: { ...approval, by: 'agent' } }] })), /Owner 先同意/u)
  throws(() => validateRepairRequest(request({ items: [{ id: 't', kind: 'text_correction' }] })), /第二阶段/u)
  throws(() => validateRepairRequest(request({ items: [{ ...item, questionId: 'question:paper-other:60' }] })), /不属于/u)
  throws(() => validateRepairRequest(request({ items: [item, { ...item, id: 'walk-2' }] })), /重复/u)
  throws(() => validateRepairRequest(request({ items: [{ ...item, correctedAnswer: 'Compared' }] })), /相同/u)
  throws(() => validateRepairRequest(request({ lectureTextEdits: [{ file: 'x.json', pointer: '/a', before: 'a', after: 'b' }] })), /lectureTextEdits/u)
})

test('mergeAnswerCorrections keeps earlier corrections and refuses another source', () => {
  const earlier = { paperId, sourceDigest: 'sha256:a', corrections: [
    { questionId: `question:${paperId}:65`, officialAnswer: 'And', correctedAnswer: 'and', reason: 'r' }] }
  const merged = mergeAnswerCorrections(earlier, { paperId, sourceDigest: 'sha256:a', items: [item] })
  deepStrictEqual(merged.corrections.map(entry => entry.questionId), [`question:${paperId}:65`, q60])
  equal(merged.corrections[1].reason, '句中小写；Owner 2026-12-09T15:16:44Z 同意（cmsg_fixture）')
  throws(() => mergeAnswerCorrections(earlier, { paperId, sourceDigest: 'sha256:b', items: [item] }), /源版本/u)
  throws(() => mergeAnswerCorrections({ ...earlier, corrections: [{ ...item, officialAnswer: 'X' }] },
    { paperId, sourceDigest: 'sha256:a', items: [item] }), /原答案/u)
})

test('syncGrammarAnswerCase updates answer-bearing fields and reports stale prose', () => {
  const analysis = grammar()
  const { changed, unresolved } = syncGrammarAnswerCase(analysis, item)
  deepStrictEqual(changed.map(entry => entry.kind), ['answer', 'completed-text', 'quote', 'display-text'])
  equal(analysis.blanks[q60].answer, 'compared')
  equal(analysis.groups.g.teachingContent.completedSourceTexts[0].text, 'Old generations are large compared to younger ones.')
  equal(analysis.groups.g.selectedLongSentences[0].displayText, 'Old generations are large compared to younger ones.')
  equal(analysis.groups.g.teachingContent.annotations[0].sourceRanges[0].quote, 'large')
  deepStrictEqual(unresolved, [`/blanks/${q60}/reason`])
  // Running again is a no-op: the lecture already carries the corrected answer.
  deepStrictEqual(syncGrammarAnswerCase(analysis, item).changed, [])
})

test('syncGrammarAnswerCase stops when the answer position is ambiguous or wrong', () => {
  const twice = grammar()
  twice.groups.g.selectedLongSentences[0].displayText = 'Compared to them, they are large Compared to younger ones.'
  throws(() => syncGrammarAnswerCase(twice, item), /出现 2 次/u)
  const shifted = grammar()
  shifted.groups.g.teachingContent.annotations[1].sourceRanges[0].start += 1
  shifted.groups.g.teachingContent.annotations[1].sourceRanges[0].end += 1
  throws(() => syncGrammarAnswerCase(shifted, item), /不是答案/u)
  throws(() => syncGrammarAnswerCase(grammar(), { ...item, questionId: `question:${paperId}:61` }), /不在语法填空讲评里/u)
  const underlined = grammar()
  underlined.groups.g.selectedLongSentences[0].underlineRanges = [{ quote: 'Compared to younger', start: 26, end: 45 }]
  throws(() => syncGrammarAnswerCase(underlined, item), /长难句划线/u)
})

test('planLectureSync applies requested rewrites and refuses non-case or non-grammar answers', () => {
  const pointer = `/blanks/${q60}/reason`
  const documents = { 'analysis-grammar.json': grammar(), 'analysis-cloze.json': { blanks: {} } }
  throws(() => planLectureSync(structuredClone(documents), [item], new Set()), /lectureTextEdits/u)
  const rewritten = applyLectureTextEdits(documents, [{ file: 'analysis-grammar.json', pointer,
    before: '源答案为 Compared，沿用官方词形。', after: '源答案印作 Compared；空位在句中，生效答案为小写 compared。' }], [q60])
  const synced = planLectureSync(documents, [item], rewritten)
  equal(synced[0].file, 'analysis-grammar.json')
  throws(() => applyLectureTextEdits(documents, [{ file: 'analysis-grammar.json', pointer, before: 'stale', after: 'x' }], [q60]), /原文不符/u)
  // Rewrites stay on the notes of the corrected questions.
  throws(() => applyLectureTextEdits(documents, [{ file: 'analysis-grammar.json', pointer, before: 'x', after: 'y' }], []), /本单题目/u)
  throws(() => applyLectureTextEdits(documents, [{ file: 'analysis-grammar.json', pointer: '/groups/g/overview', before: 'x', after: 'y' }], [q60]), /本单题目/u)
  throws(() => applyLectureTextEdits(documents, [{ file: 'analysis-cloze.json', pointer, before: 'x', after: 'y' }], [q60]), /本单题目/u)
  throws(() => planLectureSync({ 'analysis-grammar.json': grammar() }, [{ ...item, correctedAnswer: 'comparing' }], new Set()), /重写讲评/u)
  const cloze = { 'analysis-cloze.json': { questions: [{ questionId: q60 }] } }
  throws(() => planLectureSync(cloze, [item], new Set()), /analysis-cloze\.json/u)
  deepStrictEqual(planLectureSync({ 'analysis-cloze.json': {} }, [item], new Set()), [])
  // A listening lecture rewritten for the new answer comes with the request; any other lecture still stops.
  const listening = { 'analysis-listening.json': { questions: [{ questionId: item.questionId }] } }
  throws(() => planLectureSync(listening, [item], new Set()), /analysis-listening\.json/u)
  deepStrictEqual(planLectureSync(listening, [item], new Set(), new Set(['analysis-listening.json'])), [])
  throws(() => planLectureSync({ ...cloze, ...listening }, [item], new Set(), new Set(['analysis-listening.json'])), /analysis-cloze\.json/u)
})

test('softPublish refuses before publishing without the vector dependency, and its receipt names what is unfinished', () => {
  const work = mkdtempSync(path.join(tmpdir(), 'eqb-repair-soft-'))
  const receipt = path.join(work, 'soft-publish.json')
  try {
    writeFileSync(path.join(work, 'request.json'), JSON.stringify({ paperId }))
    writeFileSync(path.join(work, 'upload-receipt.json'), JSON.stringify({ revision: { id: 'rev-1' } }))
    const run = (status, extra) => softPublish(work, { requireDependency: () => {}, phrasesAfterPublish: () => {},
      exec: (_node, args) => { equal(args.at(-1), '--fill-by-caller'); return JSON.stringify({ paperId, status }) }, ...extra })
    throws(() => run('published', { requireDependency: () => { throw new Error('没装向量依赖') }, exec: () => { throw new Error('published') } }), /没装向量依赖/u)
    equal(existsSync(receipt), false, 'nothing started, so the command can run again')

    // Killed during the fill (up to 30 minutes): the receipt already says so, and so does a rerun.
    throws(() => run('published', { fillAfterPublish: () => { throw new Error('killed') } }), /killed/u)
    const killed = JSON.parse(readFileSync(receipt, 'utf8'))
    deepStrictEqual([killed.outcome, killed.similarVectors.status, killed.unfinished.length], ['done', 'started', 2])
    throws(() => run('published'), /不要重发.*fill-pending\.mjs paper-fixture/u)
    deepStrictEqual(recordPublication({}, killed), { softPublished: true, unfinished: killed.unfinished })

    rmSync(receipt)
    const skipped = run('published', { fillAfterPublish: () => ({ status: 'skipped', later: ['fill a', 'fill b'] }) })
    deepStrictEqual([skipped.outcome, skipped.similarVectors.status, skipped.unfinished], ['done', 'skipped', ['fill a', 'fill b']])
    deepStrictEqual(JSON.parse(readFileSync(receipt, 'utf8')), skipped)

    rmSync(receipt)
    const filled = run('published', { fillAfterPublish: () => ({ status: 'filled', groups: 3, remaining: 0, listening: { status: 'filled', groups: 0, remaining: 0 } }) })
    deepStrictEqual([filled.outcome, filled.unfinished], ['done', []])

    rmSync(receipt)
    const waiting = run('owner_promotes', { fillAfterPublish: () => { throw new Error('the public version is unchanged: nothing to fill yet') } })
    deepStrictEqual([waiting.outcome, waiting.unfinished.length], ['skipped_owner_promotes', 2])
  } finally { rmSync(work, { recursive: true, force: true }) }
})
