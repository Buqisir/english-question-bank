// The whole repair-from-walk command on invented sealed papers: findings in, repaired files or a refusal out (BUB-743).
// Nothing here looks inside the command. The other repairs are in repair-from-walk-whole-source, -pictures and -listening.test.mjs,
// so that the four files run at the same time; KINDS in repair-whole-v1/run.mjs says which file runs which kind.
import { deepStrictEqual, doesNotMatch, equal, match, ok, rejects } from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'
import { capturePaper, questionPages } from '../../test-fixtures/paper-import/repair-whole-v1/fixture.mjs'
import { everyKind, KINDS, workshop } from '../../test-fixtures/paper-import/repair-whole-v1/run.mjs'
import { sha256, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { buildLocalReviewProjection } from './review.mjs'

const shop = workshop()
const reason = '对照原卷改', ownerRef = '合成依据'
const Q = number => `question:paper-synthetic-repair-whole:${number}`
const REVIEW = 'spelling-review-v1.json', SUMMARIES = 'paragraph-summaries-v1.json', METADATA = 'public-search-metadata-v1.json', REFERENCES = 'source-references-v1.json'
const CONFIRMATION = 'materialization/nck1-ocr-source-confirmation-v1.json', JOINS = 'paragraph-join-review-v1.json'
const MATERIAL = 'materialization/nck1-source-materialization-v1.json', ANSWERS = 'answer-corrections.json'
const word = (context, before, after, more = {}) => ({ ruleId: 'X1.reviewed-text-edit', detail: { context, edits: [{ before, after }], reason, ownerRef, ...more } })
const SMART = word('one small promise', 'small', 'smart')
const UNDERLINED = 'Neighbours brought seeds, tools and plenty of water.'
const HEADING = { ruleId: 'S9.heading-role', detail: { groupId: 'group:paper-synthetic-repair-whole:reading-b', text: 'How the Garden Began', role: 'subtitle', reason } }
// Everything a lecture says, as one text to look for quotes in.
const says = (paper, file) => JSON.stringify(paper.read(file))
// The paragraphs of a passage as the paper shows them, joined ones as one.
const shown = ({ directory }, group) => buildLocalReviewProjection(directory).compilation.artifacts.canonicalPaper.questionGroups[group].content.blocks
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

test('Chinese written about a corrected word is corrected with it, in the lecture and in the paragraph summaries', async () => {
  const [LECTURE, block] = ['analysis-reading-a.json', 'block:paper-synthetic-repair-whole:reading-a:1']
  const places = says(paper, LECTURE).split('合成译文').length - 1
  const notes = [{ ruleId: 'N1.reviewed-note', detail: { file: LECTURE, before: '合成译文', after: '合成的中文译文', places, reason, ownerRef } },
    { ruleId: 'N1.reviewed-note', detail: { file: SUMMARIES, before: `摘要 ${block}`, after: `段意 ${block}`, places: 1, reason, ownerRef } }]
  const alone = await shop.repair(paper, notes)
  equal(alone.result.fixed.length, 2, JSON.stringify(alone.result.skipped))
  deepStrictEqual(alone.changed.filter(file => file !== REFERENCES), [LECTURE, SUMMARIES])
  const { result, changed, after } = await shop.repair(paper, [SMART, ...notes])
  equal(result.fixed.length, 3, JSON.stringify(result.skipped))
  deepStrictEqual(changed, [LECTURE, SUMMARIES, METADATA, REFERENCES, REVIEW].sort())
  equal(says(after, LECTURE).split('合成的中文译文').length - 1, places)
  match(says(after, LECTURE), /one smart promise/u)
  match(says(after, SUMMARIES), new RegExp(`段意 ${block}`, 'u'))
  await rejects(shop.repair(paper, [SMART, { ...notes[0], detail: { ...notes[0].detail, places: places + 1 } }]), /整轮停下（.+）：.*不是/u)
  // Nor does the note go out alone when the word it follows could not be corrected.
  await rejects(shop.repair(paper, [word('no such words on this paper', 'such', 'more'), ...notes]), /停下/u)
})

test('a corrected gist reaches the search metadata, whose word counts are made again on the corrected text', async () => {
  const written = mkdtempSync(path.join(tmpdir(), 'eqb-gist-'))
  cpSync(paper.directory, written, { recursive: true })
  const metadata = paper.read(METADATA)
  metadata.groups[0].gist = '合成大意，地点写错。'
  writeFileSync(path.join(written, METADATA), `${stableStringify(metadata)}\n`)
  const told = await shop.seal('gist', written)
  rmSync(written, { recursive: true, force: true })
  const { result, after } = await shop.repair(told, [SMART, { ruleId: 'N1.reviewed-note', detail: { file: METADATA, before: '地点写错', after: '地点改正', places: 1, reason, ownerRef } }])
  equal(result.fixed.length, 2, JSON.stringify(result.skipped))
  const [group] = after.read(METADATA).groups
  equal(group.gist, '合成大意，地点改正。')
  equal(after.read(METADATA).candidateDigest === metadata.candidateDigest, false)
})

test('a sentence the paper itself breaks into two paragraphs is joined only with the Owner’s word', async () => {
  const [upper, lower] = ['Many birds return to the quiet lake each spring and they', 'rest on the water until the sun goes down.']
  const printed = await shop.seal('indented', capturePaper({ questions: questionPages().map(lines => lines.map(line => (line === lower ? { text: lower, left: 0.14 } : line))) }))
  const S1 = { ruleId: 'S1.paragraph-split', excerpt: 'each spring and they⏎rest on the water' }
  const detail = { ownerRef: `cmsg_${'0'.repeat(46)}`, reason: '原卷把一句话分成两段' }
  const refused = await shop.repair(printed, [S1, HEADING])
  deepStrictEqual([refused.result.fixed.length, refused.result.skipped.length], [1, 1], JSON.stringify(refused.result))
  const noFallback = await shop.repair(paper, [{ ...S1, ruleId: 'S2.line-wrap-split', detail }, HEADING])
  match(JSON.stringify(noFallback.result.skipped), /只走 S1/u)

  const { result, changed, after } = await shop.repair(printed, [{ ...S1, detail }])
  deepStrictEqual([result.joinedBreaks, result.skipped, result.owner], [1, [], []], JSON.stringify(result))
  ok(changed.includes(JOINS))
  const [join] = after.read(JOINS).joins
  equal(join.kind, 'same_page')
  match(join.reason, /Owner 批准合段：原卷把一句话分成两段（cmsg_0{46}）；原卷版面：/u)
  deepStrictEqual([printed, after].map(entry => shown(entry, 2)[0].trim()), [upper, `${upper} ${lower}`])
  const words = ({ read }) => read(METADATA).groups[2].counts.wordCount
  equal(words(after), words(printed))
})

test('spaces beside a sign close up and a bracket gets its space, in an option without a word and in a review sealed before those were listed', async () => {
  const lines = { 'Alpha.': '$ 60.', 'Bravo.': '9: 00-17: 10.', 'Delta.': '35 %.', 'It works in rain and sun alike.': 'It works in Augmented Reality(AR) for boys/ girls.' }
  const questions = questionPages().map(page => page.map(line => (typeof line === 'string' ? line.replace(/^([A-D]\. )?(.*)$/u, (whole, label, text) => (page[0] === 'Synthetic repair paper' || !label) && lines[text] ? `${label ?? ''}${lines[text]}` : whole) : line)))
  const signs = await shop.seal('signs', capturePaper({ questions }))
  const review = signs.read(REVIEW)
  const options = review.targets.filter(({ before }) => !/[A-Za-z]{2}/u.test(before))
  equal(options.length, 3, '没有单词的价钱、时间选项要进审查名单')
  const findings = [word('$ 60.', '$ 60.', '$60.'), word('9: 00-17: 10.', '9: 00-17: 10.', '9:00-17:10.'), { ruleId: 'T3.space-before-percent', excerpt: '35 %.' },
    { ruleId: 'T3.no-space-before-bracket', excerpt: 'in Augmented Reality(AR) for' }, { ruleId: 'T3.uneven-slash', excerpt: 'for boys/ girls.' }]
  const check = async sealed => {
    const { result, after } = await shop.repair(sealed, findings)
    deepStrictEqual([result.fixed.length, result.skipped], [5, []], JSON.stringify(result))
    const loaded = buildLocalReviewProjection(after.directory).materialization
    deepStrictEqual(loaded.groups[0].questions[0].options.map(({ text }) => text), ['$60.', '9:00-17:10.', 'Charlie', '35%.'])
    match(JSON.stringify(loaded.groups), /Augmented Reality \(AR\) for boys\/girls\./u)
  }
  await check(signs)
  await check(await shop.seal('signs-before', capturePaper({ questions }), { wordlessTargets: false }))
})

test('the printed essay changes: the copy in the writing lecture changes with it', async () => {
  const { changed, after } = await shop.repair(paper, [word('share new ideas.', 'new', 'fresh', { jsonPointer: '/groups/7/writingTask/officialModelAnswer' })])
  match(after.materialization.groups[7].writingTask.officialModelAnswer, /share fresh ideas\./u)
  equal(after.read('analysis-application.json').officialModelAnswer, after.materialization.groups[7].writingTask.officialModelAnswer, '讲评里的范文没有跟着原卷范文改')
  ok(changed.includes('analysis-application.json'))
})

test('broken paragraphs are joined and an answer is corrected; the repaired paper is repaired again: a word; an underline and a heading; a label', async () => {
  const first = await shop.repair(paper, [{ ruleId: 'S1.paragraph-split', excerpt: 'tool that slowly cleans⏎river water without' },
    { ruleId: 'S2.line-wrap-split', excerpt: 'each spring and they⏎rest on the water' },
    { ruleId: 'A1.grammar-answer-capitalized-mid-sentence', detail: { questionNo: 60, suggested: 'path' } }])
  deepStrictEqual([first.result.joinedBreaks, first.result.fixed.length], [2, 3], JSON.stringify(first.result))
  deepStrictEqual(first.changed, ['analysis-grammar.json', 'analysis-reading-c.json', 'analysis-reading-d.json', ANSWERS, JOINS, SUMMARIES, METADATA, REFERENCES, REVIEW].sort())
  match(shown(first.after, 3)[0], /tool that slowly cleans river water without any power\.$/u)
  const again = await shop.seal('again', first.bundle)

  // A word inside a joined paragraph.
  const edited = await shop.repair(again, [word('simple tool that slowly cleans', 'slowly', 'gently')])
  deepStrictEqual(edited.changed, ['analysis-reading-d.json', SUMMARIES, METADATA, REFERENCES, REVIEW].sort())
  match(shown(edited.after, 3)[0], /tool that gently cleans river water without any power\.$/u)
  match(says(edited.after, 'analysis-reading-d.json'), /tool that gently cleans/u)
  doesNotMatch(says(edited.after, 'analysis-reading-d.json'), /slowly/u)

  // An underline and a heading change the source files themselves: every record that names their bytes names the new ones, and says nothing else new.
  const { result, changed, after } = await shop.repair(again, [{ ruleId: 'M1.stray-underline', detail: { itemId: again.itemId(UNDERLINED), text: 'plenty of water', reason } }, HEADING])
  equal(result.fixed.length, 2, JSON.stringify(result.skipped))
  const underlined = ({ read }) => read(CONFIRMATION).documents.flatMap(({ pages }) => pages.flatMap(({ orderedItems }) => orderedItems)).filter(item => item.sourceEmphasis?.length).map(item => item.text)
  deepStrictEqual([again, after].map(underlined), [[UNDERLINED], []])
  deepStrictEqual([again, after].map(({ blocks, textOf }) => blocks.find(block => textOf(block) === 'How the Garden Began').role), ['body', 'subtitle'])
  const digests = Object.fromEntries(Object.entries({ materialization: MATERIAL, confirmation: CONFIRMATION }).map(([name, file]) => [name, sha256(readFileSync(path.join(after.directory, file)))]))
  const bound = { [JOINS]: { materializationSha256: digests.materialization, confirmationSha256: digests.confirmation }, [ANSWERS]: { sourceDigest: digests.materialization } }
  for (const [file, names] of Object.entries(bound)) {
    ok(changed.includes(file), file)
    deepStrictEqual(after.read(file), { ...again.read(file), ...names }, `${file} 要跟着改绑，别的不动`)
  }

  // A label from which nothing is counted again: the search metadata of an earlier round is already in order, so only the label moves.
  const label = route => ({ facetKey: 'grammar-fill.no-hint.article', role: null, route, features: [] })
  const from = label('the-anaphoric'), to = label('the-shared-context')
  const labelled = await shop.repair(again, [{ ruleId: 'K1.grammar-label', detail: { q: 57, from: { metadata: from, lecture: from }, to, reason, ownerRef } }])
  deepStrictEqual(labelled.changed, ['analysis-grammar.json', METADATA])
  equal(labelled.after.read(METADATA).groups.flatMap(({ metadata }) => metadata.questions ?? []).find(({ questionId }) => questionId === Q(57)).similarityProfile.route, to.route)
})

test('a grammar label changes in the search metadata and in the lecture', async () => {
  const from = { metadata: { facetKey: 'grammar-fill.given.verb.finite', role: null, route: 'present-stable-description', features: [] },
    lecture: { facetKey: 'grammar-fill.given.conversion.verb-to-noun', role: null, route: 'derived-noun', features: [] } }
  const to = { facetKey: 'grammar-fill.given.verb.non-finite', role: 'adverbial', route: 'adverbial-active', features: [] }
  const { result, changed, after, frozen } = await shop.repair(paper, [{ ruleId: 'K1.grammar-label', detail: { q: 58, from, to, reason, ownerRef } }])
  equal(result.fixed.length, 1, JSON.stringify(result))
  deepStrictEqual([changed, frozen], [['analysis-grammar.json', METADATA], [['--parallel']]])
  const labels = [after.read('analysis-grammar.json').blanks[Q(58)], after.read(METADATA).groups.flatMap(({ metadata }) => metadata.questions ?? []).find(({ questionId }) => questionId === Q(58))]
  deepStrictEqual(labels.map(({ facetKey, role, similarityProfile: { route } }) => [facetKey, role, route]), Array(2).fill([to.facetKey, to.role, to.route]))

  // The lecture has it right already: search metadata is on no PDF, so none is made again.
  const only = await shop.repair(paper, [{ ruleId: 'K1.grammar-label', detail: { q: 58, from, to: from.lecture, reason, ownerRef } }])
  deepStrictEqual([only.result.fixed.length, only.changed, only.frozen], [1, [METADATA], []], JSON.stringify(only.result))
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
