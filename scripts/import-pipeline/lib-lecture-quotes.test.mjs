import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { validateContinuationAnalysisV3, validateNarrativeContinuationAnalysis } from '../../server/paper-import-ai/analyzeNarrativeContinuation.mjs'
import { carryLectureQuotes } from './lib-lecture-quotes.mjs'
import { lectureFixtures, lostQuotes, smallEdits } from './lecture-quotes-fixture.mjs'

const fixtures = lectureFixtures()

for (const { name, document, group, validate } of fixtures) {
  test(`${name}: every small edit of the passage is followed or reported, and the submission check passes`, context => {
    validate(structuredClone(document), group)
    const paragraphs = group.paragraphs.map(({ id, text }) => ({ paragraphId: id, text }))
    const optionTexts = (group.optionBank ?? group.questions.flatMap(question => Object.values(question.options ?? {}).map(text => ({ text })))).map(({ text }) => text)
    const count = { edits: 0, followed: 0, lost: [], stopped: [], listed: [], refused: [] }
    for (const [index, paragraph] of paragraphs.entries()) {
      for (const { start, end, after } of smallEdits(paragraph.text)) {
        const newText = paragraph.text.slice(0, start) + after + paragraph.text.slice(end)
        const next = structuredClone(document)
        const { unresolved, review } = carryLectureQuotes({ lecture: next }, { paragraphId: paragraph.paragraphId, oldText: paragraph.text, newText }, { paragraphs, questions: group, optionTexts })
        count.edits += 1
        const whole = text => paragraphs.map((entry, at) => (at === index ? text : entry.text)).join('\n')
        const shift = paragraphs.slice(0, index).reduce((sum, entry) => sum + entry.text.length + 1, 0)
        const { lost, followed } = lostQuotes(document, next, [...unresolved, ...review], { oldText: whole(paragraph.text), newText: whole(newText), start: start + shift, end: end + shift, options: optionTexts })
        count.followed += followed
        count.lost.push(...lost)
        count.listed.push(...review)
        if (unresolved.length) { count.stopped.push(...unresolved); continue }
        try { validate(next, { ...group, paragraphs: group.paragraphs.map((entry, at) => (at === index ? { ...entry, text: newText } : entry)) }) }
        catch (error) { count.refused.push(`${paragraph.paragraphId} ${start}: ${error.message}`) }
      }
    }
    context.diagnostic(`${name}: ${count.edits} edits, ${count.followed} quotes followed, ${count.stopped.length} stopped, ${count.listed.length} listed, ${count.lost.length} lost, ${count.refused.length} refused`)
    assert.deepEqual(count.lost.slice(0, 5), [], 'neither followed nor reported')
    assert.deepEqual(count.refused.slice(0, 5), [], 'refused by the submission check')
    if (process.env.LECTURE_QUOTES_DETAIL) console.log([...new Set([...count.stopped, ...count.listed])].join('\n'))
  })
}

// --- continuation writing: V3 fields, and the named excerpts of V2 -----------------------------------------

const readJson = file => JSON.parse(readFileSync(path.join(import.meta.dirname, '../../docs/cuts/continuation-writing-v3', file), 'utf8'))
const continuations = ['round3-paper-2026-i', 'fix-check-paper-2020-i', 'fix-check-paper-zj-2025-jan'].map(name => {
  const { writingTask, output } = readJson(`qa/fixtures/${name}.json`)
  return { name: `V3 ${name}`, writingTask, document: validateContinuationAnalysisV3({ analysis: output, writingTask }).writing }
})
{
  const { writingTask } = readJson('qa/fixtures/round3-paper-2026-i.json')
  continuations.push({ name: 'V2 paper-2026-i', writingTask, document: readJson('trial/round3/paper-2026-i/v2-out.json') })
}
for (const { name, writingTask, document } of continuations) {
  test(`${name}: every small edit of the material and the starters is followed, and the submission check passes`, context => {
    const validate = (candidate, task) => validateNarrativeContinuationAnalysis(candidate.continuationAnalysis, { writingTask: task })
    validate(document, writingTask)
    const material = writingTask.materialText.split('\n')
    const count = { edits: 0, followed: 0, stopped: [], listed: [], lost: [], refused: [] }
    const run = (oldText, edit, change, paragraphs, task) => {
      const newText = oldText.slice(0, edit.start) + edit.after + oldText.slice(edit.end)
      const next = structuredClone(document)
      const { unresolved, review } = carryLectureQuotes({ lecture: next }, { ...change, oldText, newText }, { paragraphs })
      count.edits += 1
      const others = [writingTask.materialText, ...writingTask.continuationStarters].filter(text => !text.includes(oldText))
      const { lost, followed } = lostQuotes(document, next, [...unresolved, ...review], { ...edit, oldText, newText, options: others })
      count.followed += followed
      count.lost.push(...lost)
      count.listed.push(...review)
      if (unresolved.length) { count.stopped.push(...unresolved); return }
      if (next.continuationAnalysis.standard && next.modelAnswer !== next.continuationAnalysis.standard.essay) count.refused.push('modelAnswer')
      try { validate(next, task(newText)) } catch (error) { count.refused.push(`${change.paragraphId} ${edit.start}: ${error.message}`) }
    }
    const paragraphs = material.map((text, index) => ({ paragraphId: `material:${index}`, text }))
    for (const [index, text] of material.entries()) {
      for (const edit of smallEdits(text)) run(text, edit, { paragraphId: `material:${index}` }, paragraphs, now => ({ ...writingTask, materialText: material.with(index, now).join('\n') }))
    }
    for (const [index, text] of writingTask.continuationStarters.entries()) {
      for (const edit of smallEdits(text)) run(text, edit, { paragraphId: `starter:${index}`, source: `paragraph${index + 1}Starter` }, undefined, now => ({ ...writingTask, continuationStarters: writingTask.continuationStarters.with(index, now) }))
    }
    context.diagnostic(`${name}: ${count.edits} edits, ${count.followed} quotes followed, ${count.stopped.length} stopped, ${count.listed.length} listed, ${count.lost.length} lost, ${count.refused.length} refused`)
    if (process.env.LECTURE_QUOTES_DETAIL) console.log([...new Set([...count.stopped, ...count.listed])].join('\n'))
    assert.deepEqual(count.lost.slice(0, 5), [], 'neither followed nor reported')
    assert.deepEqual(count.refused.slice(0, 5), [], 'refused by the submission check')
  })
}

// --- one case each: what is reported instead of guessed -----------------------------------------------------

const carry = (lecture, oldText, newText, context = {}) => {
  const next = structuredClone(lecture)
  return { next, ...carryLectureQuotes({ lecture: next }, { paragraphId: 'p', oldText, newText }, context) }
}

test('a quote standing twice stops only when its words are gone, and is listed while they still stand', () => {
  const lecture = { questions: { 'q:21': { contextEvidence: { beforeQuote: 'the old tree' } } } }
  const beside = carry(lecture, 'Under the old tree he sat. By the old tree she stood.', 'Under the old tree she sat. By the old tree she stood.')
  assert.deepEqual([beside.unresolved, beside.review], [[], []], 'the edit beside the quote leaves the quote as printed')
  const inside = carry(lecture, 'Under the old tree he sat. By the old tree she stood.', 'Under the odd tree he sat. By the old tree she stood.')
  assert.deepEqual(inside.unresolved, [])
  assert.match(inside.review.join(), /第 21 题.*the old tree.*不止一处/u)
  assert.equal(inside.next.questions['q:21'].contextEvidence.beforeQuote, 'the old tree')
})

test('a word that grew at its end or start takes the whole word into the quote', () => {
  const lecture = { questions: { 'q:21': { contextEvidence: { beforeQuote: 'shook her head', afterQuote: 'even once' }, topicClues: ['her'] } } }
  const { next, unresolved, review } = carry(lecture, 'She shook her head, even once.', 'She shook her heads, even once.')
  assert.deepEqual([unresolved, review], [[], []])
  assert.equal(next.questions['q:21'].contextEvidence.beforeQuote, 'shook her heads')
  assert.equal(carry(lecture, 'She shook her head, even once.', 'She shook her head, seven once.').next.questions['q:21'].contextEvidence.afterQuote, 'seven once')
  assert.deepEqual(carry(lecture, 'She shook her head, even once.', 'She shook her head.., even once.').next, lecture)
})

test('a quote cut by the edit at one end stops the repair', () => {
  const lecture = { questions: { 'q:21': { contextEvidence: { beforeQuote: 'he reached the st' } } } }
  const { unresolved, next } = carry(lecture, 'Then he reached the station.', 'Then he reached the airport.')
  assert.match(unresolved.join(), /第 21 题 contextEvidence.beforeQuote.*只有一端/u)
  assert.deepEqual(next, lecture)
})

test('words quoted from an option are left alone by a passage edit', () => {
  const lecture = { blanks: { 'b:41': { evidence: [{ signalText: 'kind of', signalSide: 'option' }, { signalText: 'kind of', signalSide: 'context-before' }] } } }
  const { next } = carry(lecture, 'It was a kind of game.', 'It was a kid of game.')
  assert.deepEqual(next.blanks['b:41'].evidence.map(entry => entry.signalText), ['kind of', 'kid of'])
})

test('a quote that reads the blank as filled in follows the completed text', () => {
  const lecture = { groups: { g: { teachingContent: { sourceTextId: 's', annotations: [], completedSourceTexts: [{ textId: 'c', paragraphId: 'p', text: 'He finally found the misteke in it.' }] } } },
    blanks: { 'b:41': { evidence: [{ signalText: 'found the misteke', signalSide: 'context-after' }] } } }
  const { next, unresolved, review } = carry(lecture, 'He finally __41__ the misteke in it.', 'He finally __41__ the mistake in it.')
  assert.deepEqual([unresolved, review], [[], []])
  assert.equal(next.groups.g.teachingContent.completedSourceTexts[0].text, 'He finally found the mistake in it.')
  assert.equal(next.blanks['b:41'].evidence[0].signalText, 'found the mistake')
})

test('without a completed text a filled-in quote is listed', () => {
  const { review, unresolved } = carry({ blanks: { 'b:41': { evidence: [{ signalText: 'found the misteke in it', signalSide: 'context-after' }] } } },
    'He finally __41__ the misteke in it.', 'He finally __41__ the mistake in it.')
  assert.deepEqual(unresolved, [])
  assert.match(review.join(), /第 41 题.*填了答案/u)
})

test('prose that must repeat the quote follows with every copy of that prose; other prose stays', () => {
  const text = '空前 "the misteke he made" 说明他后悔。'
  const lecture = { blanks: { 'b:41': { find: { text, quotes: ['the misteke he made'] }, correctFit: { reason: `他很后悔。${text}` }, context: '写 misteke 之后的事。' } } }
  const { next, unresolved } = carry(lecture, 'He saw the misteke he made.', 'He saw the mistake he made.')
  assert.deepEqual(unresolved, [])
  const { find, correctFit, context } = next.blanks['b:41']
  assert.equal(find.text, '空前 "the mistake he made" 说明他后悔。')
  assert.equal(correctFit.reason, `他很后悔。${find.text}`)
  assert.equal(context, '写 misteke 之后的事。')
})

test('words copied into a paragraph mark follow, and curly marks read as straight ones', () => {
  const lecture = { questions: { 'q:22': { optionAnalysis: [{ label: 'A', evidence: [{ paragraphId: 'p', quote: "It's the misteke", anchor: 'misteke' }], trap: { explanation: '见 [[p|the misteke]]。' } }] } } }
  const { next, unresolved } = carry(lecture, 'It’s the misteke of all.', 'It’s the mistake of all.')
  assert.deepEqual(unresolved, [])
  const [option] = next.questions['q:22'].optionAnalysis
  assert.deepEqual(option.evidence[0], { paragraphId: 'p', quote: 'It’s the mistake', anchor: 'mistake' })
  assert.equal(option.trap.explanation, '见 [[p|the mistake]]。')
})

test('an edit of the bracketed hint of a blank stops: the question prints the same hint', () => {
  const { unresolved } = carry({ blanks: { 'b:57': { hint: 'reveel' } } }, 'He took photos, __57__ (reveel) a new China.', 'He took photos, __57__ (reveal) a new China.')
  assert.match(unresolved.join(), /第 57 题的提示词「reveel」/u)
})
