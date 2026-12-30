import { checkGoldenText } from '../../shared/paper-qa/goldenText.mjs'
import { deepStrictEqual, equal, match, ok, throws } from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { passageSentences } from '../../shared/analysis/readingProse.mjs'
import { applySpellingReview } from '../../server/paper-import/spellingReview.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import {
  effectiveText, goldenFixes, lectureMentions, markFixes, optionPunctuationEdits, planReviewTextEdits, rebindDigests, reviewedTextEdits,
} from './lib-text-repair.mjs'
import { lectureFixtures, lostQuotes, sentenceEdits, smallEdits } from './lecture-quotes-fixture.mjs'
import { carryLectureQuotes, codePointRegion, locateRegion, remapRange } from './lib-lecture-quotes.mjs'
import { carryEdits, carryTextEdit, classifyFindings, findingQuestionNo, followPrintedEssays, materializationFileOf, mentionsLeft, optionsPointer, paragraphChangesFor, printResult, stillPrinted, textFindingFixed } from './repair-from-walk.mjs'
import { changedPages, reboundHashPairs, reflowedPages, samePrintedText, withSealedReferences } from './lib-repair-finish.mjs'

const target = (jsonPointer, before, corrections = []) => ({ jsonPointer, before, sourceLocator: { kind: 'fixture' },
  decision: corrections.length ? 'correct' : 'unchanged', note: '', corrections })

test('mark fixes keep every letter and digit and skip what source_mark cannot carry', () => {
  const rules = new Set(['T3.no-space-after-punctuation', 'T3.space-before-punctuation', 'T6.chinese-punctuation-in-english', 'T2.em-dash-in-english'])
  const edits = markFixes('So two by two,I read . It was hard，but fine—really.', rules)
  deepStrictEqual(edits.map(({ before, after }) => [before, after]),
    [['two,I', 'two, I'], ['read .', 'read.'], ['hard，but', 'hard, but'], ['fine—really', 'fine – really']])
  // A blank number before the mark has no letter to carry: left for a person.
  deepStrictEqual(markFixes('the __46__ . It', rules), [])
  // Prices keep their numbers: no fix is proposed that would change them.
  deepStrictEqual(markFixes('costs £9. 15 now', new Set(['T3.space-inside-currency'])), [])
})

test('golden fixes follow only the rules the walk flagged', () => {
  const text = 'He said "fine" - and left.'
  deepStrictEqual(goldenFixes(text, new Set(['T2.hyphen-as-dash'])).map(edit => edit.after), [' – '])
  deepStrictEqual(goldenFixes(text, new Set(['T1.straight-double-quote'])).map(edit => edit.after), ['“', '”'])
  deepStrictEqual(goldenFixes(text, new Set(['T3.space-before-punctuation'])), [])
})

test('planReviewTextEdits keeps sealed decisions, skips overlaps and only upgrades policy for golden edits', () => {
  const review = { schemaVersion: 'source-text-review-v3', targets: [
    target('/groups/0/blocks/0/content/0/text', 'Aa two,I read', [{ start: 0, before: 'Aa', after: 'An', category: 'spelling', certainty: 'unambiguous', reason: '拼写' }]),
    target('/groups/0/blocks/1/content/0/text', 'Clean text.'),
    target('/answers/0/value', 'two,I'),
  ] }
  const marks = planReviewTextEdits(review, new Set(['T3.no-space-after-punctuation']))
  equal(marks.review.schemaVersion, 'source-text-review-v3')
  equal(marks.review.targets[0].corrections.length, 2)
  equal(effectiveText(marks.review.targets[0]), 'An two, I read')
  equal(marks.review.targets[2].corrections.length, 0, 'answers are never edited as text')
  deepStrictEqual(marks.changes.map(change => [change.oldText, change.newText]), [['An two,I read', 'An two, I read']])
  const golden = planReviewTextEdits({ ...review, targets: [target('/groups/0/blocks/0/content/0/text', 'a - b')] }, new Set(['T2.hyphen-as-dash']))
  equal(golden.review.schemaVersion, 'source-text-review-v5')
  // An edit that overlaps a sealed correction is dropped, not merged.
  const overlap = planReviewTextEdits({ ...review, targets: [target('/x', 'two,I', [{ start: 0, before: 'two,I', after: 'too,I', category: 'spelling', certainty: 'unambiguous', reason: 'r' }])] },
    new Set(['T3.no-space-after-punctuation']))
  deepStrictEqual(overlap.changes, [])
})

test('a dash next to an emphasised word is fixed from the plain side; between two marked words it stays', () => {
  const pointer = '/groups/0/blocks/0/content/0/text'
  const plan = ranges => planReviewTextEdits({ schemaVersion: 'source-text-review-v3', targets: [target(pointer, 'what you think—you can')] },
    new Set(['T2.em-dash-in-english']), undefined, new Map([[pointer, ranges]])).changes[0]?.edits.map(({ start, before, after }) => [start, before, after])
  const mark = (start, end) => ({ start, end, marks: ['italic'] })
  deepStrictEqual(plan([]), [[9, 'think—you', 'think – you']])
  deepStrictEqual(plan([mark(9, 14)]), [[14, '—you', ' – you']])
  deepStrictEqual(plan([mark(15, 18)]), [[9, 'think—', 'think – ']])
  deepStrictEqual(plan([mark(9, 14), mark(15, 18)]), undefined)
})

test('the planned review passes the real review validator', () => {
  const materialization = { paperId: 'paper-fixture', groups: [{ groupId: 'g', family: 'reading', blocks: [{ blockId: 'b', kind: 'paragraph',
    content: [{ kind: 'text', text: 'So two by two,I read - happily.' }] }], questions: [] }], answers: [], listening: {} }
  const bytes = Buffer.from(JSON.stringify(materialization))
  const review = { schemaVersion: 'source-text-review-v3', materializationSha256: sha256(bytes), reviewedBy: 'import_agent',
    reviewedAt: '2026-12-10T00:00:00Z', targets: [] }
  // Target enumeration is the validator's; the fixture mirrors its one text target.
  review.targets = [{ jsonPointer: '/groups/0/blocks/0/content/0/text', before: 'So two by two,I read - happily.',
    sourceLocator: null, decision: 'unchanged', note: '', corrections: [] }]
  const { review: next } = planReviewTextEdits(review, new Set(['T3.no-space-after-punctuation', 'T2.hyphen-as-dash']))
  try {
    const effective = applySpellingReview(bytes, Buffer.from(JSON.stringify(next)), null)
    equal(effective.groups[0].blocks[0].content[0].text, 'So two by two, I read – happily.')
  } catch (error) {
    // The fixture's target list must match the validator's enumeration; report it plainly if not.
    throw new Error(`validator rejected the fixture: ${error.message}`)
  }
})

test('a page-wide rule never undoes what a person changed in the same round (BUB-597)', () => {
  const pointer = '/groups/0/blocks/0/content/0/text'
  const review = { schemaVersion: 'source-text-review-v5', targets: [{ jsonPointer: pointer, before: 'in a mirror—We got', decision: 'correct', note: '',
    corrections: [{ start: 5, before: 'mirror—We', after: 'mirror – We', category: 'punctuation', certainty: 'unambiguous', reason: 'r' }] }] }
  const run = detail => {
    const { edits, reason } = reviewedTextEdits(review, { detail: { jsonPointer: pointer, reason: '原卷印的就是这样', ownerRef: '合成依据', ...detail } })
    equal(reason, undefined)
    return planReviewTextEdits(review, new Set(['T2.em-dash-in-english']), new Map([[pointer, edits]])).changes[0]
  }
  equal(run({ context: 'mirror—We got', edits: [{ before: 'mirror—We', after: 'mirror – we' }], replaces: true }).newText, 'in a mirror – we got')
  deepStrictEqual(run({ context: 'mirror—We got', edits: [{ before: 'mirror—We', after: 'mirror – we' }], replaces: true }).steps, ['in a mirror – We got', 'in a mirror – we got'])
  equal(run({ context: 'mirror—We got', edits: [{ before: 'mirror – We', after: 'mirror—We' }], withdraw: true }).newText, 'in a mirror—We got')
})

test('W4 option punctuation follows the majority and leaves ties alone', () => {
  const review = { targets: ['At a zoo.', 'In a library.', 'In a drugstore'].map((text, index) =>
    target(`/groups/0/questions/0/options/${index}/text`, text)) }
  const edits = optionPunctuationEdits(review, '/groups/0/questions/0/options/')
  deepStrictEqual([...edits].map(([pointer, [edit]]) => [pointer, edit.before, edit.after]),
    [['/groups/0/questions/0/options/2/text', 'drugstore', 'drugstore.']])
  const tie = { targets: ['A one.', 'Two'].map((text, index) => target(`/groups/0/questions/0/options/${index}/text`, text)) }
  equal(optionPunctuationEdits(tie, '/groups/0/questions/0/options/'), null)
})

test('code-point regions move, requote and locate lecture ranges exactly', () => {
  const oldText = 'Numbers __58__ (number) are striking -- 22 in 1950. Then 😀 more.'
  const newText = oldText.replace(' -- ', ' – ')
  const region = codePointRegion(oldText, newText)
  const after = { start: 52, end: 56, quote: Array.from(oldText).slice(52, 56).join('') }
  const moved = remapRange(after, region, newText)
  equal(moved.quote, Array.from(newText).slice(moved.start, moved.end).join(''))
  equal(moved.start, 51)
  const over = remapRange({ start: 30, end: 42, quote: 'x' }, region, newText)
  equal(over.quote, Array.from(newText).slice(30, over.end).join(''))
  equal(remapRange({ start: region.start + 1, end: 50, quote: 'x' }, region, newText), null)
  deepStrictEqual(remapRange({ start: 0, end: 7, quote: 'Numbers' }, region, newText), { start: 0, end: 7, quote: 'Numbers' })
  const completed = 'Numbers numbers are striking -- 22 in 1950. Then 😀 more.'
  const located = locateRegion(oldText, region, completed)
  equal(Array.from(completed).slice(located.start, located.oldEnd).join(''), '--')
  equal(locateRegion(oldText, region, 'nothing alike'), null)
})

test('an edited paragraph updates source and completed ranges and long sentences', () => {
  const oldText = 'He was strong -- and kind.'
  const newText = 'He was strong – and kind.'
  const documents = { 'analysis-reading-a.json': { groups: { g: {
    teachingContent: {
      sourceTextId: 'src',
      completedSourceTexts: [{ textId: 'done', paragraphId: 'p1', text: 'He was strong -- and kind.' }],
      annotations: [{ sourceRanges: [
        { textId: 'src', paragraphId: 'p1', start: 20, end: 24, quote: 'kind' },
        { textId: 'done', paragraphId: 'p1', start: 7, end: 13, quote: 'strong' },
      ] }],
    },
    selectedLongSentences: [{ sentenceId: 's', paragraphId: 'p1', sourceText: oldText, displayText: oldText,
      underlineRanges: [{ start: 20, end: 24, quote: 'kind' }] }],
  } } } }
  deepStrictEqual(carryLectureQuotes(documents, { paragraphId: 'p1', oldText, newText }).unresolved, [])
  const group = documents['analysis-reading-a.json'].groups.g
  deepStrictEqual(group.teachingContent.annotations[0].sourceRanges[0], { textId: 'src', paragraphId: 'p1', start: 19, end: 23, quote: 'kind' })
  equal(group.teachingContent.completedSourceTexts[0].text, newText)
  equal(group.selectedLongSentences[0].displayText, newText)
  deepStrictEqual(group.selectedLongSentences[0].underlineRanges[0], { start: 19, end: 23, quote: 'kind' })
})

test('an edit just outside a long sentence leaves it alone; one inside follows by offset', () => {
  const oldText = 'Intro line.●Take the bus to school.'
  const newText = 'Intro line.● Take the bus to school.'
  const sentence = () => ({ sentenceId: 's', paragraphId: 'p', sourceText: 'Take the bus to school.', displayText: 'Take the bus to school.' })
  const documents = { 'analysis-reading-a.json': { groups: { g: { selectedLongSentences: [sentence()] } } } }
  deepStrictEqual(carryLectureQuotes(documents, { paragraphId: 'p', oldText, newText }).unresolved, [])
  deepStrictEqual(documents['analysis-reading-a.json'].groups.g.selectedLongSentences[0], sentence())
  const inside = { 'analysis-reading-a.json': { groups: { g: { selectedLongSentences: [{ ...sentence(), sourceText: 'Take the bus -- to school.', displayText: 'Take the bus -- to school.' }] } } } }
  deepStrictEqual(carryLectureQuotes(inside, { paragraphId: 'p', oldText: 'Intro. Take the bus -- to school.', newText: 'Intro. Take the bus – to school.' }).unresolved, [])
  equal(inside['analysis-reading-a.json'].groups.g.selectedLongSentences[0].sourceText, 'Take the bus – to school.')
  equal(inside['analysis-reading-a.json'].groups.g.selectedLongSentences[0].displayText, 'Take the bus – to school.')
})

test('remapRange stops on a range that cuts into an edit and multi-edit steps stay exact', () => {
  const oldText = 'Tom,Ann and Bob,Sue'
  const first = 'Tom, Ann and Bob,Sue'
  const region = codePointRegion(oldText, first)
  equal(remapRange({ start: 3, end: 6, quote: ',An' }, { start: 2, oldEnd: 4, newEnd: 5 }, 'To – Ann'), null)
  deepStrictEqual(remapRange({ start: 8, end: 11, quote: 'and' }, region, first), { start: 9, end: 12, quote: 'and' })
  const review = { schemaVersion: 'source-text-review-v3', targets: [target('/groups/0/blocks/0/content/0/text', oldText)] }
  const { changes } = planReviewTextEdits(review, new Set(['T3.no-space-after-punctuation']))
  deepStrictEqual(changes[0].steps, [oldText, first, 'Tom, Ann and Bob, Sue'])
  const documents = { 'analysis-reading-a.json': { groups: { g: { teachingContent: { sourceTextId: 'src', completedSourceTexts: [],
    annotations: [{ sourceRanges: [{ textId: 'src', paragraphId: 'p', start: 8, end: 11, quote: 'and' }] }] } } } } }
  for (let step = 1; step < changes[0].steps.length; step++) {
    deepStrictEqual(carryLectureQuotes(documents, { paragraphId: 'p', oldText: changes[0].steps[step - 1], newText: changes[0].steps[step] }).unresolved, [])
  }
  deepStrictEqual(documents['analysis-reading-a.json'].groups.g.teachingContent.annotations[0].sourceRanges[0],
    { textId: 'src', paragraphId: 'p', start: 9, end: 12, quote: 'and' })
})

test('paragraphChangesFor needs one exact home for each edited run', () => {
  const paragraphs = new Map([['p1', 'One two,I read.'], ['p2', 'Other text.']])
  deepStrictEqual(paragraphChangesFor(paragraphs, [{ jsonPointer: '/x', oldText: 'two,I read', newText: 'two, I read' }]),
    [{ paragraphId: 'p1', oldText: 'One two,I read.', newText: 'One two, I read.' }])
  deepStrictEqual(paragraphChangesFor(paragraphs, [{ jsonPointer: '/y', oldText: 'option only', newText: 'option only.' }]), [])
  throws(() => paragraphChangesFor(new Map([['p1', 'a,b a,b']]), [{ jsonPointer: '/z', oldText: 'a,b', newText: 'a, b' }]), /不止一次/u)
})

test('rebindDigests swaps only the named digests', () => {
  equal(rebindDigests('{"sourceDigest":"sha256:aa","x":"sha256:bb"}', [['sha256:aa', 'sha256:cc'], ['', 'x']]),
    '{"sourceDigest":"sha256:cc","x":"sha256:bb"}')
})

test('classifyFindings routes rules and textFindingFixed matches edits by excerpt', () => {
  const finding = (ruleId, extra = {}) => ({ key: ruleId, ruleId, route: 'repair', excerpt: 'So two by two,I read library', ...extra })
  const plan = classifyFindings({ findings: [
    finding('T3.no-space-after-punctuation'), finding('W4.option-period-mismatch', { detail: { q: '3', questionId: 'question:listening:3' } }),
    finding('A1.grammar-answer-capitalized-mid-sentence', { detail: { questionNo: 60 } }), finding('A2.other'),
    finding('A2.reviewed-answer-space', { detail: { questionNo: 62 } }),
    finding('L1.prompt-tone-before-first-word'), finding('W8.paragraph-not-split'), { ...finding('T1.straight-double-quote'), route: 'owner' },
  ] })
  equal(classifyFindings({ findings: [finding('L5.no-playback', { detail: { segmentId: 'listening-text-1' } })] }).newClips.length, 1)
  equal(classifyFindings({ findings: [finding('W4.option-period-mismatch', { detail: { questionId: 'question:listening:3' } })] }).options.length, 1)
  deepStrictEqual([plan.text.length, plan.options.length, plan.answers.length, plan.owner.length, plan.skipped.length, plan.structure.length, plan.listening.length], [1, 1, 2, 1, 0, 1, 1])
  const changes = [{ oldText: 'So two by two,I read library books', edits: [{ start: 10, before: 'two,I', after: 'two, I' }] }]
  equal(textFindingFixed(plan.text[0], changes), true)
  equal(textFindingFixed({ excerpt: 'somewhere else entirely' }, changes), false)
  // A short option answers for itself only, not for the same price or share inside a sentence.
  const short = (oldText, excerpt) => textFindingFixed({ excerpt }, [{ oldText, edits: [{ start: 0, before: oldText }] }])
  deepStrictEqual([short('$ 60.', '$ 60.'), short('$ 60.', 'A. $ 60.'), short('$ 60.', 'The ticket costs $ 60. You can'), short('35 %', 'rose by 135 % last')], [true, true, false, false])
})

test('optionsPointer finds reading and listening questions by printed number', () => {
  const materialization = { groups: [{ questions: [{ canonicalNumber: 21 }] }], listening: { questions: [{ canonicalNumber: 1 }, { canonicalNumber: 3 }] } }
  equal(optionsPointer(materialization, 21), '/groups/0/questions/0/options/')
  equal(optionsPointer(materialization, 3), '/listening/questions/1/options/')
  equal(optionsPointer(materialization, 99), null)
  const withIds = { groups: [{ questions: [{ canonicalNumber: 21, questionId: 'question:p:21' }] }], listening: { questions: [{ canonicalNumber: 3 }] } }
  equal(optionsPointer(withIds, 3, 'question:listening:3'), '/listening/questions/0/options/')
  equal(optionsPointer(withIds, 99, 'question:p:21'), '/groups/0/questions/0/options/')
  equal(optionsPointer(withIds, 21, 'question:p:missing'), '/groups/0/questions/0/options/')
  equal(optionsPointer(withIds, null, 'question:p:missing'), null)
  equal(findingQuestionNo({ detail: { q: '3' } }), 3)
  equal(findingQuestionNo({ detail: { q: '3a' } }), null)
})

test('W4 on a listening question edits only that question', () => {
  const review = { targets: [
    ...['Buying a computer', 'Hiring an assistant.', 'Starting a business.'].map((text, index) => target(`/listening/questions/1/options/${index}/text`, text)),
    ...['Ten', 'Eleven.'].map((text, index) => target(`/listening/questions/10/options/${index}/text`, text)),
  ] }
  const edits = optionPunctuationEdits(review, '/listening/questions/1/options/')
  deepStrictEqual([...edits].map(([pointer, [edit]]) => [pointer, edit.before, edit.after]),
    [['/listening/questions/1/options/0/text', 'computer', 'computer.']])
})

test('T8 spelling: one suggestion, a small whole-word change, one place in the source', async () => {
  const { spellingEdit } = await import('./lib-text-repair.mjs')
  const target = (jsonPointer, before, corrections = []) => ({ jsonPointer, before, corrections })
  const review = { targets: [
    target('/groups/0/blocks/1/content/0/text', 'Matmata, uique for underground cities.'),
    target('/groups/0/blocks/2/content/0/text', 'The tuming point and a habital here.'),
    target('/groups/0/blocks/3/content/0/text', 'Another habital there.'),
    target('/answers/0/value', 'uique'),
  ] }
  const finding = (word, suggestions, excerpt = '') => ({ ruleId: 'T8.unknown-word', excerpt, detail: { word, suggestions } })
  const fixed = spellingEdit(review, finding('uique', ['unique']))
  equal(fixed.pointer, '/groups/0/blocks/1/content/0/text')
  deepStrictEqual([fixed.edit.start, fixed.edit.before, fixed.edit.after, fixed.edit.category], [9, 'uique', 'unique', 'spelling'])
  ok(/不止一个/u.test(spellingEdit(review, finding('tuming', ['timing', 'tuning'])).reason))
  ok(/两个字母/u.test(spellingEdit(review, finding('tuming', ['twisting'])).reason))
  ok(/不止一处/u.test(spellingEdit(review, finding('habital', ['habitat'])).reason))
  equal(spellingEdit(review, finding('habital', ['habitat'], 'Another habital there')).edit.start, 8)
  ok(/没找到/u.test(spellingEdit(review, finding('nowhere', ['nowhen'])).reason))
  ok(/专名/u.test(spellingEdit(review, finding('Matmata', ['Mamata'])).reason))
  ok(/两个字母/u.test(spellingEdit(review, finding('uique', ['uIque'])).reason))
  ok(/对不上/u.test(spellingEdit(review, finding('uique', ['unique'], 'the answer is uique')).reason))
  review.targets[0].corrections = [{ start: 9, before: 'uique', after: 'unique' }]
  ok(/已有更正/u.test(spellingEdit(review, finding('uique', ['unique'])).reason))
})

test('T8 capitalized: Title case, same first letter, one letter apart; names still go to a person', async () => {
  const { spellingEdit } = await import('./lib-text-repair.mjs')
  const review = { targets: [{ jsonPointer: '/groups/0/blocks/0/content/0/text', before: '"Wonderland Ilustrated" opens in Matmata.', corrections: [] }] }
  const finding = (word, suggestions) => ({ ruleId: 'T8.unknown-capitalized-word', excerpt: '', detail: { word, suggestions } })
  const fixed = spellingEdit(review, finding('Ilustrated', ['Illustrated']))
  deepStrictEqual([fixed.edit.ruleId, fixed.edit.start, fixed.edit.after, fixed.edit.category], ['T8.unknown-capitalized-word', 12, 'Illustrated', 'spelling'])
  ok(/只差一个字母/u.test(spellingEdit(review, finding('Matmata', ['Mamaata'])).reason))
  ok(/只差一个字母/u.test(spellingEdit(review, finding('Ilustrated', ['illustrated'])).reason))
  ok(/只差一个字母/u.test(spellingEdit(review, finding('Ilustrated', ['ILLUSTRATED'])).reason))
})

test('a spelling edit that loses to an overlapping mark fix is not counted fixed', async () => {
  const { spellingEdit, planReviewTextEdits } = await import('./lib-text-repair.mjs')
  const review = { schemaVersion: 'source-text-review-v5', targets: [{ jsonPointer: '/groups/0/blocks/0/content/0/text', before: 'It is uique,and old.', corrections: [], decision: 'unchanged' }] }
  const proposal = spellingEdit(review, { detail: { word: 'uique', suggestions: ['unique'] } })
  const { changes } = planReviewTextEdits(review, new Set(['T3.no-space-after-punctuation']), new Map([[proposal.pointer, [proposal.edit]]]))
  equal(changes[0].edits.some(edit => edit.ruleId === 'T8.unknown-word'), false)
  equal(changes[0].newText, 'It is uique, and old.')
})

test('a line-end hyphen before a bare suffix goes to a person; a compound joins (BUB-537)', async () => {
  const { hyphenBreak } = await import('./repair-from-walk.mjs')
  const { deepStrictEqual: same } = await import('node:assert/strict')
  same(hyphenBreak('include AI-', 'generated images'), { pair: 'AI- ⏎ generated', wordBreak: false })
  same(hyphenBreak('it was beauti-', 'ful and calm'), { pair: 'beauti- ⏎ ful', wordBreak: true })
  same(hyphenBreak('a well-', 'known road'), { pair: 'well- ⏎ known', wordBreak: false })
  same(hyphenBreak('no hyphen', 'here'), null)
  same(hyphenBreak('ends AI-', 'Generated'), null)
})

test('new chains fuse end to end with earlier overlay joins and replace them (BUB-537)', async () => {
  const { fuseWithEarlierJoins } = await import('./repair-from-walk.mjs')
  const { deepStrictEqual: same } = await import('node:assert/strict')
  const position = new Map(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id, index) => [id, index]))
  const earlier = [
    { joinId: 'join:x:1', groupId: 'g', fragments: [{ blockId: 'a', itemId: 'ia' }, { blockId: 'b', itemId: 'ib' }], reason: 'r1' },
    { joinId: 'join:x:2', groupId: 'g', fragments: [{ blockId: 'd', itemId: 'id' }, { blockId: 'e', itemId: 'ie' }], reason: 'r2' },
    { joinId: 'join:x:3', groupId: 'g', fragments: [{ blockId: 'f', itemId: 'if' }, { blockId: 'g', itemId: 'ig' }], reason: 'r3' },
  ]
  // b→c and c→d bridge join 1 and join 2; join 3 is untouched.
  const chains = [{ groupId: 'g', blockIds: ['a', 'b', 'c', 'd'], itemIds: ['ia', 'ib', 'ic', 'id'], keys: ['k1', 'k2'], reasons: ['n1', 'n2'] }]
  const fused = fuseWithEarlierJoins(chains, earlier, position)
  same(fused.replaces, ['join:x:1', 'join:x:2'])
  same(fused.joins, [{ joinId: 'join:x:1', groupId: 'g', blockIds: ['a', 'b', 'c', 'd', 'e'], itemIds: ['ia', 'ib', 'ic', 'id', 'ie'],
    key: 'k1,k2', reason: 'r1；r2；n1；n2' }])
})

test('an earlier join extended at both ends in one run keeps all its blocks (BUB-537 review)', async () => {
  const { fuseWithEarlierJoins } = await import('./repair-from-walk.mjs')
  const { deepStrictEqual: same } = await import('node:assert/strict')
  const position = new Map(['b1', 'b2', 'b3', 'b4', 'b5', 'b6'].map((id, index) => [id, index]))
  const earlier = [{ joinId: 'join:x:1', groupId: 'g', fragments: [{ blockId: 'b3', itemId: 'i3' }, { blockId: 'b4', itemId: 'i4' }], reason: 'old' }]
  const pair = (upper, lower, key) => ({ groupId: 'g', blockIds: [upper, lower], itemIds: [`i${upper.slice(1)}`, `i${lower.slice(1)}`], keys: [key], reasons: [key] })
  const fused = fuseWithEarlierJoins([pair('b2', 'b3', 'k1'), pair('b4', 'b5', 'k2')], earlier, position)
  same(fused.replaces, ['join:x:1'])
  same(fused.joins.map(join => [join.joinId, join.blockIds, join.itemIds]), [['join:x:1', ['b2', 'b3', 'b4', 'b5'], ['i2', 'i3', 'i4', 'i5']]])
})

test('a freeze that found no fitting layout names its edition; other failures name none (BUB-551)', async () => {
  const { unplannableEdition } = await import('./lib-freeze-replan.mjs')
  equal(unplannableEdition('largeNoListening: (node:1) ExperimentalWarning: SQLite\n未在有界搜索内找到合格的大字版；未删改正文或裁切答题框'), 'largeNoListening')
  equal(unplannableEdition('economy8: 未在有界搜索内找到合格的经济版'), 'economy8')
  equal(unplannableEdition('largeComplete: Error: 字体缺字'), null)
})

test('a file named by its first hash keeps its name when its content is rebound', () => {
  const [before, after] = ['a'.repeat(64), 'b'.repeat(64)]
  const file = `listening-review-evidence/rule-${before}.json`
  equal(rebindDigests(`{"path":"${file}","sha256":"sha256:${before}"}`, reboundHashPairs([{ file, before, after }])),
    `{"path":"${file}","sha256":"sha256:${after}"}`)
})

test('a re-cut after a script edit names every clip it moved, and answers only the edge a finding names (BUB-682)', async () => {
  const { movedClips } = await import('./repair-from-walk.mjs')
  const review = (...starts) => ({ groups: starts.map((startSeconds, i) => ({ segmentId: `s${i + 6}`, playback: { startSeconds, endSeconds: 641 } })) })
  const finding = ruleId => ({ key: ruleId, ruleId, detail: { segmentId: 's7' } })
  const { fixed, skipped, moved } = movedClips([finding('L1.x'), finding('L3.x')], review(1.2, 521.4, 650), review(1.8, 519.8, 650))
  deepStrictEqual([fixed, skipped.map(({ key }) => key), moved.map(({ segmentId }) => segmentId)], [['L1.x'], ['L3.x'], ['s6', 's7']])
  deepStrictEqual(movedClips([finding('L3.x')], review(1.2, 521.4), review(1.2, 519.8)).fixed, [])
})

test('extending an earlier join keeps its no-space breaks and adds its own (BUB-605)', async () => {
  const { tightBreakIndexes } = await import('./repair-from-walk.mjs')
  const { deepStrictEqual: same } = await import('node:assert/strict')
  const texts = { a: 'to restock（补', b: '给）. Then the', c: 'art lovers—', d: 'just like you（制', e: '造商）' }
  const earlier = [{ fragments: ['a', 'b'].map(blockId => ({ blockId })), noSpaceBefore: [1] }, { fragments: ['d', 'e'].map(blockId => ({ blockId })) }]
  same(tightBreakIndexes(['a', 'b', 'c', 'd', 'e'], { earlier, textOf: id => texts[id], provedBreaks: new Set(['b\u0000c', 'c\u0000d']) }), [1, 3],
    'an earlier break printed with a space keeps it')
})

test('a web or email address is never respaced; the marks around it are (BUB-627)', () => {
  const rules = new Set(['T3.no-space-after-punctuation', 'T3.no-space-after-percent', 'T2.en-dash-spacing', 'T1.straight-apostrophe', 'T2.hyphen-as-dash'])
  const text = 'See https://www.a.com/watch?v=x%E4b and www.a.com/red--blue, or tom@a.org,then go.'
  deepStrictEqual(goldenFixes(text, rules), [])
  const { review } = planReviewTextEdits({ schemaVersion: 'source-text-review-v5', targets: [target('/groups/0/blocks/0/content/0/text', text)] }, rules)
  equal(effectiveText(review.targets[0]), text.replace('org,then', 'org, then'))
})

test('spaces around the colon of a clock time go, with one finding for the whole paper (BUB-679)', () => {
  const fixed = text => effectiveText(planReviewTextEdits({ schemaVersion: 'source-text-review-v5', targets: [target('/groups/0/blocks/0/content/0/text', text)] }, new Set(['T3.time-colon-spacing'])).review.targets[0])
  equal(fixed('From 10: 30 to 11 : 30, then at 9 :15.'), 'From 10:30 to 11:30, then at 9:15.')
  equal(fixed('10: 30 a.m. to 11: 00 a.m.'), '10:30 a.m. to 11:00 a.m.')
  for (const text of ['from 8: 300 to 8:30', 'Chapter 3: 10 Ways', 'Day 1: 30 minutes', 'won 21 : 15', 'at 10:30: 45 people', 'at 99: 88', 'It costs £5: 30 pm',
    'Day 1: 10 a.m. Meet at the gate.', 'June 3: 11 am – 4 pm', 'Tour 2: 12 p.m.', 'Session 1: 10 o’clock', 'Day 1: 10: 30 a.m. Meet', 'June 3: 10 : 30 a.m.']) {
    equal(fixed(text), text)
    deepStrictEqual(checkGoldenText(text).filter(({ ruleId }) => ruleId.startsWith('T3.time')), [], 'and the check does not report it')
  }
})

// The paper keeps the two halves of a joined paragraph; a lecture written since reads them as one (BUB-637).
for (const { name, document, group, validate } of lectureFixtures().filter(({ family }) => family !== 'reading')) {
  test(`${name}: an edit in either half of a joined paragraph moves the lecture of the whole one`, () => {
    // A sentence end in a paragraph with blanks on both sides, or the best there is.
    const cuts = group.paragraphs.flatMap(({ id, text }, index) => [...text.matchAll(/[.?!]”? (?=\p{Lu})/gu)].map(({ 0: mark, index: at }) => ({ id, index, upper: text.slice(0, at + mark.length - 1), lower: text.slice(at + mark.length) })))
    const blanks = text => text.match(/__\d+__/gu)?.length ?? 0
    const cut = cuts.sort((a, b) => Math.min(blanks(b.upper), blanks(b.lower)) - Math.min(blanks(a.upper), blanks(a.lower)))[0]
    const halves = [{ paragraphId: cut.id, text: cut.upper }, { paragraphId: `${cut.id}:lower`, text: cut.lower }]
    const paragraphs = group.paragraphs.flatMap(({ id, text }) => (id === cut.id ? halves : [{ paragraphId: id, text }]))
    const joins = [{ fragments: halves.map(({ paragraphId }) => ({ blockId: paragraphId })), space: () => ' ' }]
    const count = { followed: 0, lost: [], refused: [] }
    for (const half of halves) {
      for (const edit of smallEdits(half.text)) {
        const newText = half.text.slice(0, edit.start) + edit.after + half.text.slice(edit.end)
        const next = structuredClone(document)
        const texts = [{ groupId: group.groupId, lectures: ['lecture'], questions: { optionBank: [], ...group }, joins, paragraphs }]
        const { unresolved, review } = carryTextEdit(texts, { lecture: next }, { jsonPointer: '/groups/0/blocks/0/content/0/text', oldText: half.text, newText })
        const { lost, followed } = lostQuotes(document, next, [...unresolved, ...review], { ...edit, oldText: half.text, newText: `${newText}\n${paragraphs.filter(entry => entry !== half).map(({ text }) => text).join('\n')}`, options: [...group.optionBank ?? [], ...group.questions.flatMap(({ options }) => Object.values(options ?? {}).map(text => ({ text })))].map(({ text }) => text) })
        count.followed += followed
        count.lost.push(...lost)
        if (unresolved.length) continue
        const passage = { ...group, paragraphs: group.paragraphs.map(entry => (entry.id === cut.id ? { ...entry, text: halves.map(entry => (entry === half ? newText : entry.text)).join(' ') } : entry)) }
        try { validate(next, passage) } catch (error) { count.refused.push(`${half.paragraphId} ${edit.start}: ${error.message}`) }
      }
    }
    equal(count.followed > 0, true)
    deepStrictEqual([count.lost.slice(0, 3), count.refused.slice(0, 3)], [[], []])
  })
}

test('a lecture written before the join keeps pointing into the halves', () => {
  const paragraphs = [{ paragraphId: 'b:1', text: 'One misteke here.' }, { paragraphId: 'b:2', text: 'Then a misteke there.' }]
  const texts = [{ groupId: 'g', lectures: ['lecture'], questions: { questions: [], optionBank: [] }, joins: [{ fragments: [{ blockId: 'b:1' }, { blockId: 'b:2' }], space: () => ' ' }], paragraphs }]
  const documents = { lecture: { groups: { g: { teachingContent: { sourceTextId: 's', completedSourceTexts: [], annotations: [{ annotationId: 'a', sourceRanges: [{ textId: 's', paragraphId: 'b:2', start: 7, end: 14, quote: 'misteke' }] }] } } } } }
  const edit = { jsonPointer: '/groups/0/blocks/1/content/0/text', oldText: 'Then a misteke there.', newText: 'Then a mistake there.' }
  deepStrictEqual(carryTextEdit(texts, documents, edit), { unresolved: [], review: [] })
  deepStrictEqual(documents.lecture.groups.g.teachingContent.annotations[0].sourceRanges[0], { textId: 's', paragraphId: 'b:2', start: 7, end: 14, quote: 'mistake' })
})

// Options and stems by their place in the paper: the walk's full stop (W4), then a misspelt word, then the
// passage around the blank, all in one repair (BUB-637).
for (const { name, family, document, group, validate } of lectureFixtures().filter(({ family }) => family !== 'grammarFill')) {
  test(`${name}: full stops, spelling and passage edits of one repair add up`, () => {
    const listed = options => Object.entries(options ?? {}).map(([label, text]) => ({ label, text }))
    const source = { questions: group.questions.map(({ id, options }) => ({ questionId: id, options: listed(options) })), optionBank: group.optionBank ?? [] }
    const texts = [{ groupId: group.groupId, lectures: ['lecture'], source, questions: { optionBank: [], ...group }, joins: [], paragraphs: group.paragraphs.map(({ id, text }) => ({ paragraphId: id, text })) }]
    const next = structuredClone(document)
    const now = structuredClone(group)
    const sealed = structuredClone(texts)
    const changes = []
    const edit = (jsonPointer, oldText, newText) => {
      changes.push({ jsonPointer, steps: [oldText, newText] })
      const { unresolved, review } = carryTextEdit(texts, { lecture: next }, { jsonPointer, oldText, newText })
      // A stem and its passage are misspelt one at a time, so only their locating word is worth a look.
      deepStrictEqual([unresolved, review.filter(text => !text.includes('的写法不再相同'))], [[], []], `${jsonPointer} ${newText}`)
      return newText
    }
    const misspell = text => text.replace(/[a-z]{4,}/u, word => `${word.slice(0, 2)}x${word.slice(2)}`)
    const restop = text => (text.endsWith('.') ? text.slice(0, -1) : `${text}.`)
    now.optionBank?.forEach((option, index) => { for (const change of [restop, misspell]) option.text = edit(`/groups/0/optionBank/${index}/text`, option.text, change(option.text)) })
    now.questions.forEach((question, index) => {
      source.questions[index].options.forEach(({ label }, at) => {
        for (const change of [restop, misspell]) question.options[label] = edit(`/groups/0/questions/${index}/options/${at}/text`, question.options[label], change(question.options[label]))
      })
      if (family === 'reading') question.stem = edit(`/groups/0/questions/${index}/stem`, question.stem, misspell(question.stem))
    })
    now.paragraphs.forEach((paragraph, index) => { paragraph.text = edit(`/groups/0/blocks/${index}/content/0/text`, paragraph.text, misspell(paragraph.text)) })
    validate(next, now)
    const documents = { lecture: structuredClone(document) }
    deepStrictEqual(carryEdits(sealed, documents, changes).unresolved, [])
    validate(documents.lecture, now)
  })
}

// The passage of a fixture as the repair holds it, each paragraph one run.
const passageTexts = (group, paragraphs = group.paragraphs) => [{ groupId: group.groupId, lectures: ['lecture'],
  source: { questions: group.questions.map(({ id }) => ({ questionId: id, options: [] })), blocks: paragraphs.map(({ id, text }) => ({ kind: 'paragraph', blockId: id, content: [{ kind: 'text', text }] })) },
  questions: { optionBank: [], ...group }, joins: [], paragraphs: paragraphs.map(({ id, text }) => ({ paragraphId: id, text })) }]
const editRun = (index, oldText, newText) => ({ jsonPointer: `/groups/0/blocks/${index}/content/0/text`, steps: [oldText, newText] })

for (const { name, family, document, group, validate } of lectureFixtures()) {
  test(`${name}: an edit that moves the end of a sentence is accepted by the submission check or stops with the sentence`, context => {
    const count = { edits: 0, stopped: [], refused: [] }
    const run = (before, index, newText, lecture) => {
      const documents = { lecture: structuredClone(lecture) }
      const { unresolved } = carryEdits(passageTexts(group, before), documents, [editRun(index, before[index].text, newText)])
      const now = { ...group, paragraphs: before.map((entry, at) => (at === index ? { ...entry, text: newText } : entry)) }
      count.edits += 1
      if (unresolved.length) { count.stopped.push(...unresolved); return null }
      try { validate(documents.lecture, now) } catch (error) { count.refused.push(error.message); return null }
      return { lecture: documents.lecture, paragraphs: now.paragraphs }
    }
    for (const [index, { text }] of group.paragraphs.entries()) {
      for (const { start, end, after } of sentenceEdits(text)) run(group.paragraphs, index, text.slice(0, start) + after + text.slice(end), document)
      // The paper printed without a full stop, its lecture written for that; the repair puts it back.
      for (const { index: stop } of text.matchAll(/(?<=[a-z])\. (?=[A-Z])/gu)) {
        const printed = text.slice(0, stop) + text.slice(stop + 1)
        const paragraphs = group.paragraphs.map((entry, at) => (at === index ? { ...entry, text: printed } : entry))
        const lecture = structuredClone(document)
        carryTextEdit(passageTexts(group), { lecture }, { ...editRun(index, text, printed), oldText: text, newText: printed })
        for (const item of Object.values(lecture.questions ?? {})) {
          for (const located of item.locationParaphrases ?? []) {
            if (located.sourceRole !== 'stem' || located.targetParagraphId !== group.paragraphs[index].id) continue
            const sentence = passageSentences(printed).find(entry => entry.text.includes(located.targetText.trim()))
            if (sentence) located.targetText = sentence.text.trim()
          }
        }
        try { validate(structuredClone(lecture), { ...group, paragraphs }) } catch { continue }
        run(paragraphs, index, text, lecture)
      }
    }
    context.diagnostic(`${name}: ${count.edits} edits, ${count.stopped.length} stopped, ${count.refused.length} refused`)
    deepStrictEqual(count.refused.slice(0, 5), [], 'refused by the submission check, and not reported')
    // The locating sentences of reading A are lines of an advert, which end without a mark.
    if (family === 'reading' && name !== 'reading-a') ok(count.stopped.some(entry => /第 \d+ 题 定位句 「.+」：.*完整的一句/u.test(entry)))
  })
}

test('a word misspelt in the stem and the passage, both corrected in one repair, leaves nothing to look at', () => {
  const lecture = { questions: { 'q:25': { locationParaphrases: [{ sourceRole: 'stem', relationType: 'locationCue', sourceText: 'wastefull', targetText: 'It is a wastefull age.', targetParagraphId: 'p' }] } } }
  const group = { groupId: 'g', paragraphs: [{ id: 'p', text: 'It is a wastefull age.' }], questions: [{ id: 'q:25', stem: 'Why wastefull?' }] }
  const passage = editRun(0, 'It is a wastefull age.', 'It is a wasteful age.')
  const stem = { jsonPointer: '/groups/0/questions/0/stem', steps: ['Why wastefull?', 'Why wasteful?'] }
  for (const changes of [[passage, stem], [stem, passage]]) {
    const documents = { lecture: structuredClone(lecture) }
    deepStrictEqual(carryEdits(passageTexts(group), documents, changes), { unresolved: [], review: [] })
    deepStrictEqual(documents.lecture.questions['q:25'].locationParaphrases, [{ ...lecture.questions['q:25'].locationParaphrases[0], sourceText: 'wasteful', targetText: 'It is a wasteful age.' }])
  }
  const documents = { lecture: structuredClone(lecture) }
  const { review } = carryEdits(passageTexts(group), documents, [passage])
  equal(review.length, 1)
  match(review[0], /第 25 题.*写法不再相同/u)
  equal(documents.lecture.questions['q:25'].locationParaphrases[0].targetCue, 'wasteful')
})

test('what did not follow reaches the list, from the quotes and from the notes, and the list is printed beside the result', () => {
  const group = { groupId: 'g', paragraphs: [{ id: 'p', text: 'I recieve it. You recieve it too.' }], questions: [{ id: 'q:21', stem: 'Why?' }] }
  const documents = { lecture: { questions: { 'q:21': { topicClues: ['recieve 礼物'], optionAnalysis: [{ label: 'A', evidence: [{ paragraphId: 'p', quote: 'recieve it' }] }] } } } }
  const texts = passageTexts(group)
  const changes = [{ ...editRun(0, group.paragraphs[0].text, 'I receive it. You recieve it too.'), edits: [{ ruleId: 'X1.reviewed-text-edit', category: 'spelling', before: 'recieve' }] }]
  const { unresolved, review } = carryEdits(texts, documents, changes)
  deepStrictEqual([unresolved, review.length], [[], 1])
  match(review[0], /evidence/u)
  deepStrictEqual(mentionsLeft(texts, documents, changes), ['lecture/questions/q:21/topicClues/0：recieve'])

  // An option edit has a branch of its own.
  const chosen = { lecture: { questions: { 'q:21': { optionAnalysis: [{ label: 'A', trap: { optionText: 'mony' } }, { label: 'B', trap: { optionText: 'mony' } }] } } } }
  const asked = { ...group, questions: [{ id: 'q:21', stem: 'Why?', options: { A: 'mony or mony', B: 'mony' } }] }
  const optioned = passageTexts(asked)
  optioned[0].source.questions[0].options = [{ label: 'A', text: 'mony or mony' }, { label: 'B', text: 'mony' }]
  equal(carryEdits(optioned, chosen, [{ jsonPointer: '/groups/0/questions/0/options/0/text', steps: ['mony or mony', 'money or mony'] }]).review.length, 1)

  const printed = []
  const out = { log: line => printed.push(['log', line]), error: line => printed.push(['error', line]) }
  printResult({ fixed: [], lectureMentions: ['one', 'two'] }, out)
  deepStrictEqual(printed, [['error', '讲评里有 2 处没跟着改，请人看：\n- one\n- two'], ['log', '{"fixed":[],"lectureMentions":["one","two"]}']])
  printResult({ fixed: [] }, out)
  equal(printed.length, 3)
})

test('words marked in a note that the edit cuts into two sentences stop the repair', () => {
  const group = { groupId: 'g', paragraphs: [{ id: 'p', text: 'He ran home, then he slept.' }], questions: [{ id: 'q:21', stem: 'Why?' }] }
  const documents = { lecture: { questions: { 'q:21': { optionAnalysis: [{ label: 'A', status: 'wrong', trap: { explanation: '见 [[p|ran home, then he slept]]。' } }] } } } }
  const { unresolved } = carryEdits(passageTexts(group), documents, [editRun(0, group.paragraphs[0].text, 'He ran home. Then he slept.')])
  equal(unresolved.length, 1)
  match(unresolved[0], /第 21 题.*不跨句/u)
})

test('a note that the submission check does not read never stops the repair', () => {
  const { document, group, validate } = lectureFixtures().find(({ name }) => name === 'reading-b')
  const lecture = structuredClone(document)
  for (const item of Object.values(lecture.questions)) {
    for (const located of item.locationParaphrases) if (located.sourceRole === 'stem' && located.relationType === 'locationCue') located.note = '见 [[第2段]]。'
    for (const option of item.optionAnalysis) if (option.status === 'correct') option.trap = { ...option.trap, explanation: '见 [[第2段]]。' }
  }
  const index = group.paragraphs.length - 1
  const { text } = group.paragraphs[index]
  const newText = text.replace(/[a-z]{4,}/u, word => `${word.slice(0, 2)}x${word.slice(2)}`)
  const documents = { lecture }
  validate(structuredClone(lecture), group)
  deepStrictEqual(carryEdits(passageTexts(group), documents, [editRun(index, text, newText)]).unresolved, [])
  validate(documents.lecture, { ...group, paragraphs: group.paragraphs.map((entry, at) => (at === index ? { ...entry, text: newText } : entry)) })
})

test('a sentence of a joined paragraph that the edit cuts is reported as cut, in the layout its lecture reads', () => {
  const halves = [{ id: 'p:1', text: 'She walked home, then' }, { id: 'p:2', text: 'she slept, and all was well.' }]
  const joins = [{ fragments: [{ blockId: 'p:1' }, { blockId: 'p:2' }], space: () => ' ' }]
  const group = { groupId: 'g', paragraphs: halves, questions: [{ id: 'q:21', stem: 'When did she sleep?', options: { A: 'Late.' } }] }
  const quote = 'She walked home, then she slept, and all was well.'
  const lecture = { questions: { 'q:21': { locateBy: 'stem', locationParaphrases: [{ sourceRole: 'stem', relationType: 'locationCue', sourceText: 'sleep', targetCue: 'slept', targetText: quote, targetParagraphId: 'p:1' }], optionAnalysis: [{ label: 'A', status: 'correct', evidence: [{ paragraphId: 'p:1', quote }] }] } } }
  const texts = passageTexts(group)
  texts[0].joins = joins
  const { unresolved } = carryEdits(texts, { lecture }, [editRun(1, halves[1].text, 'she slept. And all was well.')])
  equal(unresolved.length, 1)
  match(unresolved[0], /第 21 题 定位句.*完整的一句/u)
})

test('a run of a table cell or a framed column is found by its place, though other cells read the same', () => {
  const run = text => [{ kind: 'text', text }]
  const source = { questions: [], blocks: [
    { kind: 'table', blockId: 't', rows: [{ cells: [{ cellId: 'c1', content: run('One two') }, { cellId: 'c2', content: run('One two') }] }] },
    { kind: 'framed_columns', blockId: 'f', columns: [{ blocks: [{ kind: 'paragraph', blockId: 'f1', content: run('Fre entry') }] }] },
  ] }
  const evidence = (paragraphId, quote) => ({ paragraphId, quote })
  const documents = { lecture: { questions: { 'q:21': { optionAnalysis: [{ label: 'A', evidence: [evidence('c1', 'One two'), evidence('c2', 'One two'), evidence('f1', 'Fre entry')] }] } } } }
  const texts = [{ groupId: 'g', lectures: ['lecture'], source, questions: { questions: [], optionBank: [] }, joins: [], paragraphs: [['c1', 'One two'], ['c2', 'One two'], ['f1', 'Fre entry']].map(([paragraphId, text]) => ({ paragraphId, text })) }]
  const edits = [['/groups/0/blocks/0/rows/0/cells/1/content/0/text', 'One two', 'One, two'], ['/groups/0/blocks/1/columns/0/blocks/0/content/0/text', 'Fre entry', 'Free entry']]
  for (const [jsonPointer, oldText, newText] of edits) deepStrictEqual(carryTextEdit(texts, documents, { jsonPointer, oldText, newText }), { unresolved: [], review: [] })
  deepStrictEqual(documents.lecture.questions['q:21'].optionAnalysis[0].evidence.map(({ quote }) => quote), ['One two', 'One, two', 'Free entry'])
})

test('a run that stands twice in its paragraph is found by its place', () => {
  const content = [{ kind: 'text', text: 'He said yes,' }, { kind: 'blank', blankId: 'b' }, { kind: 'text', text: 'He said yes,' }]
  const texts = [{ groupId: 'g', lectures: ['lecture'], source: { questions: [], blocks: [{ kind: 'paragraph', blockId: 'p', content }] }, questions: { questions: [], optionBank: [] }, joins: [], paragraphs: [{ paragraphId: 'p', text: 'He said yes,__41__He said yes,' }] }]
  carryTextEdit(texts, { lecture: {} }, { jsonPointer: '/groups/0/blocks/0/content/2/text', oldText: 'He said yes,', newText: 'He said yes.' })
  equal(texts[0].paragraphs[0].text, 'He said yes,__41__He said yes.')
})

test('a blank put at the break of a joined paragraph changes nothing', () => {
  const texts = [{ groupId: 'g', lectures: ['lecture'], questions: { questions: [], optionBank: [] }, joins: [{ fragments: [{ blockId: 'b:1' }, { blockId: 'b:2' }], space: left => (/\s$/u.test(left) ? '' : ' ') }], paragraphs: [{ paragraphId: 'b:1', text: 'One here.' }, { paragraphId: 'b:2', text: 'Then there.' }] }]
  deepStrictEqual(carryTextEdit(texts, { lecture: {} }, { jsonPointer: '/groups/0/blocks/0/content/0/text', oldText: 'One here.', newText: 'One here. ' }), { unresolved: [], review: [] })
})

test('words that no longer stand in the paper are listed wherever they are kept; quotes that still read as printed are not', () => {
  const group = { questions: { questions: [], optionBank: [] }, joins: [], paragraphs: [{ paragraphId: 'p', text: 'They receive many gifts, authentic ones, and think again.' }] }
  const lecture = { questions: { 'q:36': { topicClues: ['recieve 礼物', 'think again', 'then', 'Recieve'], mechanismSignals: [{ targetText: 'recieve + gifts' }, { targetText: 'think / gifts' }], contextEvidence: { headingAnchor: 'recieve the gifts' } } } }
  const edits = [{ edits: ['recieve', 'think', 'then'].map(before => ({ ruleId: 'X1.reviewed-text-edit', category: 'spelling', before })) }]
  deepStrictEqual(lectureMentions({ lecture }, edits, stillPrinted(group, lecture)), ['topicClues/0：recieve', 'topicClues/2：then', 'topicClues/3：recieve', 'mechanismSignals/0/targetText：recieve', 'contextEvidence/headingAnchor：recieve'].map(at => `lecture/questions/q:36/${at}`))
})

test('an edit of a printed hint stops and names the question', () => {
  const texts = [{ groupId: 'g', lectures: ['lecture'], source: { questions: [{ questionId: 'b:57', canonicalNumber: 57, options: [] }] }, questions: { questions: [], optionBank: [] }, joins: [], paragraphs: [] }]
  const { unresolved } = carryTextEdit(texts, { lecture: { blanks: { 'b:57': { hint: 'reveel' } } } }, { jsonPointer: '/groups/0/questions/0/prompt', oldText: 'reveel', newText: 'reveal' })
  equal(unresolved.length, 1)
  match(unresolved[0], /第 57 题/u)
})

test('a lecture that carries the printed essay follows a correction; a raw or foreign text stays', () => {
  const documents = { 'analysis-application.json': { officialModelAnswer: 'I saw teh cat.' },
    'analysis-continuation.json': { officialModelAnswer: 'Raw.' }, 'analysis-seven.json': {} }
  followPrintedEssays(documents, { a: 'I saw teh cat.', c: 'Printed.' }, { a: 'I saw the cat.', c: 'Printed!' })
  deepStrictEqual(documents, { 'analysis-application.json': { officialModelAnswer: 'I saw the cat.' },
    'analysis-continuation.json': { officialModelAnswer: 'Raw.' }, 'analysis-seven.json': {} })
  followPrintedEssays(documents, { a: 'I saw the cat.' }, {})
  deepStrictEqual(documents['analysis-application.json'], {})
})

test('BUB-686: a page added by moving a heading is not a reflow of the repair', async () => {
  deepStrictEqual(reflowedPages({ 'largeComplete.pdf': 10, 'economy8.pdf': 8 }, { largeComplete: 9 }), { 'largeComplete.pdf': 9, 'economy8.pdf': 8 })
  deepStrictEqual(reflowedPages({ 'economy8.pdf': 8 }), { 'economy8.pdf': 8 })
})

test('rewritten references step aside while a paper without a listening review finds its Candidate', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sealed-references-'))
  try {
    const [sealed, bundle] = ['sealed', 'bundle'].map(name => path.join(root, name))
    const file = path.join(bundle, 'source-references-v1.json')
    for (const [directory, text] of [[sealed, 'old'], [bundle, 'new']]) { mkdirSync(directory); writeFileSync(path.join(directory, 'source-references-v1.json'), text) }
    equal(withSealedReferences(sealed, bundle, () => readFileSync(file, 'utf8')), 'old')
    equal(readFileSync(file, 'utf8'), 'new')
    throws(() => withSealedReferences(sealed, bundle, () => { throw new Error('stop') }), /stop/)
    equal(readFileSync(file, 'utf8'), 'new')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('BUB-688: a heading+figure edition may lose its empty page, and nothing else', async () => {
  const before = { 'largeNoListening.pdf': 10, 'economy8.pdf': 8 }
  const figure = (sameText = true, pages = 10) => [{ edition: 'largeNoListening', pageCount: { before: pages, after: 9 }, sameText }]
  const changed = (reflowed, after, headingFigure) => changedPages({ before, reflowed: { ...before, ...reflowed }, after: { ...before, ...after }, headingFigure })
  const nine = { 'largeNoListening.pdf': 9 }
  deepStrictEqual(changed({}, nine, figure()), [])
  deepStrictEqual(changed({}, nine, figure(false)), [{ name: 'largeNoListening.pdf', from: 10, to: 9, reason: '正文不同' }], 'fewer pages with other text is refused')
  deepStrictEqual(changed({}, {}, figure(false)).length, 1, 'other text is refused even on the same page count')
  deepStrictEqual(changed(nine, nine), [{ name: 'largeNoListening.pdf', from: 10, to: 9 }], 'an edition without the pair may not lose a page')
  deepStrictEqual(changed(nine, nine, figure(true, 9)).length, 1, 'the page was lost without the rule: something else changed')
  deepStrictEqual(changed({ 'largeNoListening.pdf': 11 }, { 'largeNoListening.pdf': 11 }, figure()).length, 1, 'a page more is refused')
  deepStrictEqual(changed({}, { 'largeNoListening.pdf': 11 }, figure()), [], 'moving a stranded heading may add a page (BUB-686)')
  deepStrictEqual(changed({ 'economy8.pdf': 7 }, { ...nine, 'economy8.pdf': 7 }, figure()), [{ name: 'economy8.pdf', from: 8, to: 7 }])
  const { freezeWithReplan } = await import('./lib-freeze-replan.mjs')
  const frozen = freezeWithReplan('/nowhere', {}, () => ({ status: 0, stdout: '{"headingFigureEditions":["largeNoListening"]}\n', stderr: '' }))
  deepStrictEqual([frozen.headingFigures, frozen.extraPages], [['largeNoListening'], []], 'the freeze names the editions to compare')
  deepStrictEqual(samePrintedText('A big  cat\n英语试题第 1 页（共 10 页）\n\fsat.', 'A big cat sat.\n英语试题第1 页 (共9 页)'), true)
  deepStrictEqual(samePrintedText('A big cat sat.', 'A cat sat.'), false)
  deepStrictEqual(samePrintedText('A. one two  B. three\n   four', 'A. one  B. three four\n   two'), true, 'cells that wrap elsewhere read in another order')
})

test('an early import whose captured source has another name is still found through its manifest (BUB-682)', t => {
  const bundle = mkdtempSync(path.join(tmpdir(), 'repair-source-name-'))
  t.after(() => rmSync(bundle, { recursive: true, force: true }))
  mkdirSync(path.join(bundle, 'materialization'))
  writeFileSync(path.join(bundle, 'universal-source-manifest.json'), JSON.stringify({ materializationPath: 'materialization/attempt/other.json' }))
  equal(materializationFileOf(bundle), 'materialization/attempt/other.json')
  writeFileSync(path.join(bundle, 'materialization/nck1-source-materialization-v1.json'), '{}')
  equal(materializationFileOf(bundle), 'materialization/nck1-source-materialization-v1.json')
})
