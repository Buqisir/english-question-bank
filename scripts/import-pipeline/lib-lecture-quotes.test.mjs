import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { validateContinuationAnalysisV3, validateNarrativeContinuationAnalysis } from '../../server/paper-import-ai/analyzeNarrativeContinuation.mjs'
import { essayStarter } from '../../shared/writing/continuationAnalysisV3.mjs'
import { carryLectureQuotes, carryOptionText, carryStemText, settleLectures, withOptionText } from './lib-lecture-quotes.mjs'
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
        const { lost, followed } = lostQuotes(document, next, [...unresolved, ...review], { oldText: whole(paragraph.text), newText: whole(newText), start: start + shift, end: end + shift, options: [...optionTexts, ...group.questions.map(({ stem }) => stem)] })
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

// --- options and stems -------------------------------------------------------------------------------------

// Every option of a group: its question (null for a bank), letter and words.
const optionsOf = group => (group.optionBank?.length ? group.optionBank.map(({ label, text }) => ({ questionId: null, label, oldText: text }))
  : group.questions.flatMap(question => Object.entries(question.options ?? {}).map(([label, oldText]) => ({ questionId: question.id, label, oldText }))))
// W4 puts a full stop at the end or takes it away; the rest are misspelt words.
const stopEdit = text => (/\.$/u.test(text) ? { start: text.length - 1, end: text.length, after: '' } : { start: text.length, end: text.length, after: '.' })

for (const { name, family, document, group, validate } of fixtures.filter(({ family }) => family !== 'grammarFill')) {
  test(`${name}: every small edit of an option or a stem is followed or reported, and the submission check passes`, context => {
    const paragraphs = group.paragraphs.map(({ id, text }) => ({ paragraphId: id, text }))
    const passage = paragraphs.map(({ text }) => text).join('\n')
    const count = { edits: 0, followed: 0, stopped: [], listed: [], lost: [], refused: [] }
    const check = (next, after, { unresolved, review }, where) => {
      count.edits += 1
      count.listed.push(...review)
      if (unresolved.length) { count.stopped.push(...unresolved); return }
      try { validate(next, after) } catch (error) { count.refused.push(`${where}: ${error.message}`) }
    }
    for (const option of optionsOf(group)) {
      for (const { start, end, after } of [stopEdit(option.oldText), ...smallEdits(option.oldText)]) {
        const change = { ...option, newText: option.oldText.slice(0, start) + after + option.oldText.slice(end) }
        const next = structuredClone(document)
        const result = carryOptionText({ lecture: next }, change, { paragraphs, questions: group })
        const reports = [...result.unresolved, ...result.review]
        const now = withOptionText(group, change)
        // Copies of the whole option, and texts filled in with it: the words may stand elsewhere only by right.
        const others = [passage, ...optionsOf(group).filter(other => other.questionId !== option.questionId || other.label !== option.label).map(({ oldText }) => oldText),
          ...group.questions.map(question => question.stem ?? '')]
        const { lost, followed } = lostQuotes(document, next, reports, { oldText: option.oldText, newText: change.newText, start, end, options: others, edges: true })
        count.followed += followed
        count.lost.push(...lost)
        check(next, now, result, `${option.questionId ?? 'bank'} ${option.label} ${start}`)
      }
    }
    for (const question of family === 'reading' ? group.questions : []) {
      for (const { start, end, after } of smallEdits(question.stem)) {
        const change = { questionId: question.id, oldText: question.stem, newText: question.stem.slice(0, start) + after + question.stem.slice(end) }
        const next = structuredClone(document)
        const result = carryStemText({ lecture: next }, change)
        const { lost, followed } = lostQuotes(document, next, [...result.unresolved, ...result.review], { ...change, start, end, options: [passage, ...optionsOf(group).map(({ oldText }) => oldText)] })
        count.followed += followed
        count.lost.push(...lost)
        check(next, { ...group, questions: group.questions.map(entry => (entry === question ? { ...entry, stem: change.newText } : entry)) }, result, `${question.id} stem ${start}`)
      }
    }
    context.diagnostic(`${name} options and stems: ${count.edits} edits, ${count.followed} followed, ${count.stopped.length} stopped, ${count.listed.length} listed, ${count.lost.length} lost, ${count.refused.length} refused`)
    if (process.env.LECTURE_QUOTES_DETAIL) console.log([...new Set([...count.stopped, ...count.listed])].join('\n'))
    assert.deepEqual([...new Set(count.lost)].slice(0, 5), [], 'neither followed nor reported')
    assert.deepEqual(count.refused.slice(0, 5), [], 'refused by the submission check')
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

// --- options ------------------------------------------------------------------------------------------------

const reading = { questions: [{ id: 'q:21', stem: 'Why?', answerKey: 'A', options: { A: 'To raise mony.', B: 'To raise mony at last.' } }, { id: 'q:22', stem: 'What?', answerKey: 'B', options: { A: 'To raise mony.', B: 'Never.' } }] }
const carryOption = (lecture, change, questions, paragraphs = []) => {
  const next = structuredClone(lecture)
  return { next, ...carryOptionText({ lecture: next }, change, { paragraphs, questions }) }
}

test('an option is found by its question and letter, not by its words', () => {
  const trap = optionText => ({ status: 'wrong', trap: { optionText } })
  const lecture = { questions: { 'q:21': { optionAnalysis: [{ label: 'A', ...trap('raise mony') }, { label: 'B', ...trap('raise mony') }] }, 'q:22': { optionAnalysis: [{ label: 'A', ...trap('To raise mony.') }] } } }
  const { next, unresolved, review } = carryOption(lecture, { questionId: 'q:21', label: 'B', oldText: 'To raise mony at last.', newText: 'To raise money at last.' }, reading)
  assert.deepEqual([unresolved, review], [[], []])
  assert.deepEqual(next.questions['q:21'].optionAnalysis.map(option => option.trap.optionText), ['raise mony', 'raise money'])
  assert.deepEqual(next.questions['q:22'], lecture.questions['q:22'])
})

test('an option edit leaves the same letter of another question alone, though both print the same words', () => {
  const analysis = () => ({ optionAnalysis: [{ label: 'A', status: 'wrong', trap: { optionText: 'raise mony' } }] })
  const lecture = { questions: { 'q:21': analysis(), 'q:22': analysis() } }
  const { next, unresolved, review } = carryOption(lecture, { questionId: 'q:21', label: 'A', oldText: 'To raise mony.', newText: 'To raise money.' }, reading)
  assert.deepEqual([unresolved, review], [[], []])
  assert.deepEqual(['q:21', 'q:22'].map(id => next.questions[id].optionAnalysis[0].trap.optionText), ['raise money', 'raise mony'])
})

test('words that several options of the blank hold are listed, or stop once they are gone', () => {
  const cloze = { questions: [{ id: 'b:41', stem: '41', answerKey: 'A', options: { A: 'kindd of', B: 'kindd man', C: 'x', D: 'y' } }] }
  const lecture = { blanks: { 'b:41': { evidence: [{ signalText: 'kindd', signalSide: 'option' }, { signalText: 'kindd of', signalSide: 'option' }] } } }
  const { next, unresolved, review } = carryOption(lecture, { questionId: 'b:41', label: 'A', oldText: 'kindd of', newText: 'kind of' }, cloze)
  assert.deepEqual(unresolved, [])
  assert.match(review.join(), /第 41 题.*「kindd」/u)
  assert.deepEqual(next.blanks['b:41'].evidence.map(entry => entry.signalText), ['kindd', 'kind of'])
})

test('a word shared by a spare option and the answer it shadows must stay in both', () => {
  const seven = { questions: [{ id: 'q:36', stem: '36', answerKey: 'B' }], optionBank: [{ label: 'A', text: 'Take a brake.' }, { label: 'B', text: 'Take a brake now.' }] }
  const lecture = { groups: { g: { extraOptions: { A: { shadowOf: 'B', shared: ['brake', 'take'], quotes: [] } } } } }
  const { unresolved } = carryOption(lecture, { questionId: null, label: 'A', oldText: 'Take a brake.', newText: 'Take a break.' }, seven)
  assert.equal(unresolved.length, 1)
  assert.match(unresolved[0], /「brake」.*共有/u)
})

test('a completed text that was not filled with the printed answer stops the repair', () => {
  const lecture = { groups: { g: { teachingContent: { annotations: [], completedSourceTexts: [{ textId: 'c', paragraphId: 'p', text: 'He was hapy today.' }] } } } }
  const cloze = { questions: [{ id: 'b:41', stem: '41', answerKey: 'A', options: { A: 'glat', B: 'sad' } }] }
  const { unresolved, next } = carryOption(lecture, { questionId: 'b:41', label: 'A', oldText: 'glat', newText: 'glad' }, cloze, [{ paragraphId: 'p', text: 'He was __41__ today.' }])
  assert.match(unresolved.join(), /不是按现在的答案补的/u)
  assert.deepEqual(next, lecture)
})

test('a stem and a passage that come to read alike lose the glosses, and gain the passage word when they part', () => {
  const located = extra => ({ questions: { 'q:21': { locationParaphrases: [{ sourceRole: 'stem', relationType: 'locationCue', targetText: 'He saw a wasteful age.', targetParagraphId: 'p', ...extra }] } } })
  const stem = (lecture, oldText, newText) => {
    const next = structuredClone(lecture)
    const carried = carryStemText({ lecture: next }, { questionId: 'q:21', oldText, newText })
    const settled = settleLectures({ lecture: next }, { lecture }, { layouts: [[]], questions: { questions: [] } })
    return { unresolved: [...carried.unresolved, ...settled.unresolved], review: [...carried.review, ...settled.review], item: next.questions['q:21'].locationParaphrases[0] }
  }
  const alike = stem(located({ sourceText: 'wastefull', targetCue: 'wasteful', sourceZh: '浪费', targetCueZh: '浪费的' }), 'Why wastefull?', 'Why wasteful?')
  assert.deepEqual([alike.unresolved, alike.review.length, alike.item.sourceText, alike.item.targetCue, alike.item.sourceZh, alike.item.targetCueZh], [[], 1, 'wasteful', 'wasteful', undefined, undefined])
  const apart = stem(located({ sourceText: 'wasteful' }), 'Why wasteful?', 'Why wastful?')
  assert.deepEqual([apart.unresolved, apart.review.length, apart.item.sourceText, apart.item.targetCue], [[], 1, 'wastful', 'wasteful'])
})

// --- found by the independent review ------------------------------------------------------------------------

test('a quote is replaced in its sentence as a word, never inside another word', () => {
  const lecture = { blanks: { 'b:41': { find: { text: '空前 form 接地点；perform 和 information 不涉及来处。', quotes: ['form'] } } } }
  const { next, unresolved, review } = carry(lecture, 'He came form the city.', 'He came from the city.')
  assert.deepEqual([unresolved, review], [[], []])
  assert.deepEqual(next.blanks['b:41'].find, { text: '空前 from 接地点；perform 和 information 不涉及来处。', quotes: ['from'] })
})

test('quotes of one sentence that hold each other all follow', () => {
  const lecture = { blanks: { 'b:41': { find: { text: '看 recieve him 这里。', quotes: ['recieve', 'recieve him'] } } } }
  const { next, unresolved, review } = carry(lecture, 'They recieve him.', 'They receive him.')
  assert.deepEqual([unresolved, review], [[], []])
  assert.deepEqual(next.blanks['b:41'].find, { text: '看 receive him 这里。', quotes: ['receive', 'receive him'] })
})

test('a repeated word taken out leaves the quotes that still read the same', () => {
  const lecture = { questions: { 'q:21': { contextEvidence: { beforeQuote: 'the cat' } } }, groups: { g: { teachingContent: { sourceTextId: 's', completedSourceTexts: [], annotations: [{ annotationId: 'a', sourceRanges: [{ textId: 's', paragraphId: 'p', start: 8, end: 15, quote: 'the cat' }] }] } } } }
  const { next, unresolved, review } = carry(lecture, 'See the the cat.', 'See the cat.')
  assert.deepEqual([unresolved, review], [[], []])
  assert.equal(next.questions['q:21'].contextEvidence.beforeQuote, 'the cat')
  assert.deepEqual(next.groups.g.teachingContent.annotations[0].sourceRanges[0], { textId: 's', paragraphId: 'p', start: 4, end: 11, quote: 'the cat' })
})

test('a part of a quote that no check reads is listed once and does not stop', () => {
  const lecture = { questions: { 'q:21': { optionAnalysis: [{ label: 'A', trap: { sourceQuote: 'They got a wastful of gift today.', sourceHighlight: 'got a' } }] } } }
  const { unresolved, review } = carry(lecture, 'They got a wastful of gift today.', 'They got wasteful gifts today.')
  assert.deepEqual(unresolved, [])
  assert.equal(review.length, 1)
})

test('a starter whose quote marks turn curly finds the essay that has them already', () => {
  const { document, writingTask } = continuations[0]
  const straight = `${essayStarter(writingTask.continuationStarters[0])} It was her friend's car.`
  const curly = straight.replace("friend's", 'friend’s')
  for (const essayOpens of [straight, curly]) {
    const next = structuredClone(document)
    const essay = `${essayOpens} Then it went on.`
    next.continuationAnalysis.standard.essay = essay
    next.continuationAnalysis.advanced.essay = essay
    const { unresolved } = carryLectureQuotes({ lecture: next }, { paragraphId: 'starter:0', source: 'paragraph1Starter', oldText: straight, newText: curly }, {})
    assert.deepEqual(unresolved, [])
    assert.equal(next.continuationAnalysis.standard.essay, `${curly} Then it went on.`)
  }
})

test('letters taken out of a quoted word are followed, though the old letters stand inside another word', () => {
  const lecture = { blanks: { 'b:41': { evidence: [{ signalText: 'then', signalSide: 'context-after' }] } } }
  const { next, unresolved, review } = carry(lecture, 'He thanked them, then teacher left. It felt authentic.', 'He thanked them, the teacher left. It felt authentic.')
  assert.deepEqual([unresolved, review], [[], []])
  assert.equal(next.blanks['b:41'].evidence[0].signalText, 'the')
})

test('a long sentence and its mark keep the same words when a repeated word is taken out', () => {
  const words = 'that boy ran home.'
  const lecture = { groups: { g: { selectedLongSentences: [{ sentenceId: 's1', paragraphId: 'p', sourceText: words, displayText: words }],
    teachingContent: { sourceTextId: 's', completedSourceTexts: [], annotations: [{ annotationId: 'a', sourceRanges: [{ textId: 's', paragraphId: 'p', start: 13, end: 31, quote: words }] }] } } } }
  const { next, unresolved } = carry(lecture, `He said that ${words}`, `He said ${words}`)
  assert.deepEqual(unresolved, [])
  assert.equal(next.groups.g.selectedLongSentences[0].sourceText, words)
  assert.deepEqual(next.groups.g.teachingContent.annotations[0].sourceRanges[0], { textId: 's', paragraphId: 'p', start: 8, end: 26, quote: words })
})

test('a lock word that the check still reads with other quote marks does not stop', () => {
  const seven = { questions: [{ id: 'q:36', stem: '36', answerKey: 'B' }], optionBank: [{ label: 'B', text: "Still, it's fine." }] }
  const { unresolved } = carryOption({ questions: { 'q:36': { lock: ["it's"] } } }, { questionId: null, label: 'B', oldText: "Still, it's fine.", newText: 'Still, it’s fine.' }, seven, [{ paragraphId: 'p', text: 'But it’s hard. __36__' }])
  assert.deepEqual(unresolved, [])
})

test('a quoted word that an edit runs into its neighbour is listed', () => {
  const lecture = { blanks: { 'b:41': { evidence: [{ signalText: 'every', signalSide: 'context-after' }, { signalText: 'every day', signalSide: 'context-after' }] } } }
  const { next, unresolved, review } = carry(lecture, 'It is every day life.', 'It is everyday life.')
  assert.deepEqual([unresolved, review.length], [[], 1])
  assert.match(review[0], /第 41 题.*「every」/u)
  assert.equal(next.blanks['b:41'].evidence[1].signalText, 'everyday')
})
