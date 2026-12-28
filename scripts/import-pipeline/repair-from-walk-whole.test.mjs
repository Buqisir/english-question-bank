// The whole repair-from-walk command on invented sealed papers: findings in, repaired files or a refusal out (BUB-743).
// Nothing here looks inside the command. The other repairs are in repair-from-walk-whole-source, -pictures and -listening.test.mjs,
// so that the four files run at the same time; KINDS in repair-whole-v1/run.mjs says which file runs which kind.
import { deepStrictEqual, doesNotMatch, equal, match, ok, rejects } from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import test, { after, before } from 'node:test'
import { capturePaper } from '../../test-fixtures/paper-import/repair-whole-v1/fixture.mjs'
import { everyKind, KINDS, workshop } from '../../test-fixtures/paper-import/repair-whole-v1/run.mjs'
import { buildLocalReviewProjection } from './review.mjs'

const shop = workshop()
const reason = '对照原卷改', ownerRef = '合成依据'
const Q = number => `question:paper-synthetic-repair-whole:${number}`
const REVIEW = 'spelling-review-v1.json', SUMMARIES = 'paragraph-summaries-v1.json', METADATA = 'public-search-metadata-v1.json', REFERENCES = 'source-references-v1.json'
const CONFIRMATION = 'materialization/nck1-ocr-source-confirmation-v1.json', JOINS = 'paragraph-join-review-v1.json'
const word = (context, before, after, more = {}) => ({ ruleId: 'X1.reviewed-text-edit', detail: { context, edits: [{ before, after }], reason, ownerRef, ...more } })
const SMART = word('one small promise', 'small', 'smart')
// Everything a lecture says, as one text to look for quotes in.
const says = (paper, file) => JSON.stringify(paper.read(file))
// The paragraphs of reading D as the paper shows them, joined ones as one.
const readingD = ({ directory }) => buildLocalReviewProjection(directory).compilation.artifacts.canonicalPaper.questionGroups[3].content.blocks
  .map(({ inlines }) => inlines.map(inline => inline.text ?? ' ').join('').replaceAll(/\s+/gu, ' '))

let paper
before(async () => { paper = await shop.seal('lectured', capturePaper()) })
after(() => shop.close())

test('words, marks, an option and two answers in one round: the paper, the answers and every quote follow, nothing else moves', async () => {
  const { result, changed, after } = await shop.repair(paper, [SMART, word('use it inone day.', 'inone', 'in one'),
    { ruleId: 'T1.straight-apostrophe', excerpt: "building, and it didn't need much care" },
    { ruleId: 'T8.unknown-word', excerpt: 'shared the vegtables at the end', detail: { word: 'vegtables', suggestions: ['vegetables'] } },
    { ruleId: 'W4.option-period-mismatch', detail: { q: 21 } },
    { ruleId: 'A1.grammar-answer-capitalized-mid-sentence', detail: { questionNo: 60, suggested: 'path' } },
    { ruleId: 'A2.reviewed-answer-space', detail: { questionNo: 57, officialAnswer: 'quick ly', suggested: 'quickly', ownerRef, ownerAt: '2026-12-02T00:00:00Z' } }])
  equal(result.fixed.length, 7, JSON.stringify(result))
  deepStrictEqual([result.skipped, result.owner], [[], []])
  deepStrictEqual(changed, ['analysis-grammar.json', 'analysis-reading-a.json', 'analysis-reading-b.json', 'answer-corrections.json', SUMMARIES, METADATA, REFERENCES, REVIEW].sort())
  deepStrictEqual(after.texts(0), ['The library keeps one smart promise to every reader in town.'])
  deepStrictEqual(after.texts(1), ['A small garden grew behind the old school building, and it didn’t need much care.', 'How the Garden Began',
    'Neighbours brought seeds, tools and plenty of water.', 'Everyone shared the vegetables at the end of the year.'])
  deepStrictEqual(after.materialization.groups[0].questions[0].options.map(({ text }) => text), ['Alpha.', 'Bravo.', 'Charlie.', 'Delta.'])
  match(says(after, 'analysis-reading-a.json'), /one smart promise/u)
  doesNotMatch(says(after, 'analysis-reading-a.json'), /one small promise/u)
  match(says(after, 'analysis-reading-b.json'), /it didn’t need/u)
  doesNotMatch(says(after, 'analysis-reading-b.json'), /vegtables|didn't/u)
  const wordCounts = ({ read }) => read(METADATA).groups.slice(0, 4).map(({ counts }) => counts.wordCount)
  deepStrictEqual(wordCounts(after), wordCounts(paper).map((count, at) => (at === 3 ? count + 1 : count)), '「inone」改成「in one」多了一个词，检索资料里的词数要跟着重算')
  const { blanks } = after.read('analysis-grammar.json')
  deepStrictEqual([57, 60].map(number => blanks[Q(number)].answer), ['quickly', 'path'])
  doesNotMatch(says(after, 'analysis-grammar.json'), /quick ly|Path/u)
})

test('the printed essay changes: the copy in the writing lecture changes with it', async () => {
  const { changed, after } = await shop.repair(paper, [word('share new ideas.', 'new', 'fresh', { jsonPointer: '/groups/7/writingTask/officialModelAnswer' })])
  match(after.materialization.groups[7].writingTask.officialModelAnswer, /share fresh ideas\./u)
  equal(after.read('analysis-application.json').officialModelAnswer, after.materialization.groups[7].writingTask.officialModelAnswer, '讲评里的范文没有跟着原卷范文改')
  ok(changed.includes('analysis-application.json'))
})

test('broken paragraphs are joined, and a word inside a joined one is still changed in a later round', async () => {
  const joined = await shop.repair(paper, [{ ruleId: 'S1.paragraph-split', excerpt: 'tool that slowly cleans⏎river water without' },
    { ruleId: 'S2.line-wrap-split', excerpt: 'each spring and they⏎rest on the water' }])
  equal(joined.result.joinedBreaks, 2)
  deepStrictEqual(joined.changed, ['analysis-reading-c.json', 'analysis-reading-d.json', JOINS, SUMMARIES, METADATA, REFERENCES, REVIEW].sort())
  match(readingD(joined.after)[0], /tool that slowly cleans river water without any power\.$/u)

  const again = await shop.seal('joined', joined.bundle)
  const { changed, after } = await shop.repair(again, [word('simple tool that slowly cleans', 'slowly', 'gently')])
  deepStrictEqual(changed, ['analysis-reading-d.json', SUMMARIES, METADATA, REFERENCES, REVIEW].sort())
  match(readingD(after)[0], /tool that gently cleans river water without any power\.$/u)
  match(says(after, 'analysis-reading-d.json'), /tool that gently cleans/u)
  doesNotMatch(says(after, 'analysis-reading-d.json'), /slowly/u)
})

test('an underline that is not on the page goes, and a heading stored as a paragraph becomes one', async () => {
  const text = 'Neighbours brought seeds, tools and plenty of water.'
  const { result, after } = await shop.repair(paper, [{ ruleId: 'M1.stray-underline', detail: { itemId: paper.itemId(text), text: 'plenty of water', reason } },
    { ruleId: 'S9.heading-role', detail: { groupId: paper.materialization.groups[1].groupId, text: 'How the Garden Began', role: 'subtitle', reason } }])
  equal(result.fixed.length, 2, JSON.stringify(result.skipped))
  const underlined = ({ read }) => read(CONFIRMATION).documents.flatMap(({ pages }) => pages.flatMap(({ orderedItems }) => orderedItems)).filter(item => item.sourceEmphasis?.length).map(item => item.text)
  deepStrictEqual([paper, after].map(underlined), [[text], []])
  deepStrictEqual([paper, after].map(({ blocks, textOf }) => blocks.find(block => textOf(block) === 'How the Garden Began').role), ['body', 'subtitle'])
})

test('the given lines of the writing task are moved to their place', async () => {
  const { result, changed } = await shop.repair(paper, [{ ruleId: 'G2.application-given-misplaced', detail: { roles: ['opening', 'closing', 'signature'], reason } }])
  equal(result.fixed.length, 1, JSON.stringify(result))
  ok(changed.some(file => file.startsWith('writing-givens-review')), changed.join())
})

test('a grammar label changes in the search metadata and in the lecture', async () => {
  const from = { metadata: { facetKey: 'grammar-fill.given.verb.finite', role: null, route: 'present-stable-description', features: [] },
    lecture: { facetKey: 'grammar-fill.given.conversion.verb-to-noun', role: null, route: 'derived-noun', features: [] } }
  const to = { facetKey: 'grammar-fill.given.verb.non-finite', role: 'adverbial', route: 'adverbial-active', features: [] }
  const { result, changed, after } = await shop.repair(paper, [{ ruleId: 'K1.grammar-label', detail: { q: 58, from, to, reason, ownerRef } }])
  equal(result.fixed.length, 1, JSON.stringify(result))
  deepStrictEqual(changed, ['analysis-grammar.json', METADATA])
  const labels = [after.read('analysis-grammar.json').blanks[Q(58)], after.read(METADATA).groups.flatMap(({ metadata }) => metadata.questions ?? []).find(({ questionId }) => questionId === Q(58))]
  deepStrictEqual(labels.map(({ facetKey, role, similarityProfile: { route } }) => [facetKey, role, route]), Array(2).fill([to.facetKey, to.role, to.route]))
})

test('what cannot be done is told, not done: nothing is left to upload', async () => {
  const { result, changed, left } = await shop.repair(paper, [{ ruleId: 'A1.grammar-answer-capitalized-mid-sentence', detail: { questionNo: 56, suggested: 'learning' } },
    word('no such words', 'such', 'more')])
  deepStrictEqual([result.fixed, result.owner.length + result.skipped.length, changed, left], [[], 2, [], false], JSON.stringify(result))
  await rejects(shop.repair(paper, [], { report: { schemaVersion: 'walk-findings-v1', paperId: 'paper-other', revisionId: 'x', findings: [] } }), /走查文件版本或卷号不符/u)
  const older = { schemaVersion: 'walk-findings-v1', paperId: 'paper-synthetic-repair-whole', revisionId: 'rev-00000000-0000-4000-8000-000000000000', findings: [{ key: 'a', route: 'repair', ...SMART }] }
  await rejects(shop.repair(paper, [], { report: older }), /不是走查的/u)
})

test('a word that makes a PDF longer or shorter stops the round', async () => {
  await rejects(shop.repair(paper, [SMART], { pages: { 'answerOnly.pdf': 3 } }), /重冻后页数变了：answerOnly\.pdf 2→3/u)
})

test('a round that touches a file no finding speaks of stops', async () => {
  // The lecture of another passage, saved again in another form.
  const afterRepairs = bundle => writeFileSync(path.join(bundle, 'analysis-cloze.json'), JSON.stringify(paper.read('analysis-cloze.json')))
  await rejects(shop.repair(paper, [SMART], { afterRepairs }), /返修改到了不该改的文件：analysis-cloze\.json/u)
})

test('every kind of repair runs in one of the four files', () => {
  deepStrictEqual([...shop.seen].sort(), KINDS.written)
  deepStrictEqual([...new Set(Object.values(KINDS).flat())].sort(), everyKind.toSorted(), '返修命令多了或少了一类规则：给它补一次整套的跑法，再登记到 KINDS')
})
