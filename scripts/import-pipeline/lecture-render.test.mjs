import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { assertLecturesRender, unrenderableLectures } from './lib-lecture-render.mjs'
import { buildClozeAnalysisSurfaceModel } from '../../app/src/features/paper-intelligence/clozeAnalysisSurfaceAdapter.ts'
import { buildPaperAssetSurfaceModel } from '../../app/src/features/paper-intelligence/paperAssetSurfaceAdapter.ts'
import { buildSevenChoicesSurfaceModel } from '../../app/src/features/paper-intelligence/sevenChoicesSurfaceAdapter.ts'
import { resolveCanonicalAuthority } from '../../shared/paper-canonical/authority.mjs'
import { compileCanonicalPaper } from '../../shared/paper-canonical/compiler.mjs'
import { projectCanonicalPaper } from '../../shared/paper-canonical/projector.mjs'
import { makeSevenChoicesCanonicalReferenceFixture } from '../../test-fixtures/paper-canonical/sevenChoicesReferenceFixture.mjs'

// 太原 2025 二模's cloze (BUB-629), letters masked: blanks 51–53 sit in the second half of a joined paragraph.
const fixture = JSON.parse(readFileSync(new URL('../../test-fixtures/paper-import/cloze-paragraph-join-v1.json', import.meta.url), 'utf8'))
const FILE = 'cloze-analysis-v1.json'
const [groupId] = Object.keys(fixture.analysis.groups)
const projection = (change = () => {}) => {
  const copy = structuredClone({ paperAsset: fixture.asset, consumption: fixture.consumption, analysisSidecars: { [FILE]: fixture.analysis } })
  change(copy)
  return copy
}

test('a lecture across a joined paragraph renders whole, its marks on the quoted words', () => {
  assert.deepEqual(unrenderableLectures(projection()), [])
  assert.doesNotThrow(() => assertLecturesRender(projection()))
  const model = buildClozeAnalysisSurfaceModel({ asset: fixture.asset, analysis: fixture.analysis, groupId, canonicalConsumption: fixture.consumption })
  assert.equal(Object.keys(model.analysisByQuestionId).length, 15)
  const sentences = new Map(model.surfaceData.textMap.paragraphs.flatMap(paragraph => paragraph.sentences).map(item => [item.id, item.text]))
  const letters = value => value.replace(/__(\d+)__/gu, '$1').replace(/[^\p{L}\p{N}]/gu, '')
  const quotes = new Map(fixture.analysis.groups[groupId].teachingContent.annotations.map(item => [item.annotationId, item.sourceRanges.map(({ quote }) => letters(quote))]))
  assert.ok(model.surfaceData.annotations.length > 0)
  for (const { id, range } of model.surfaceData.annotations) {
    const marked = letters(sentences.get(range.sentenceId).slice(range.start, range.end))
    const annotationId = id.slice(0, id.indexOf(':source:'))
    assert.ok(marked && quotes.get(annotationId).some(quote => quote.includes(marked)), `${id} marks its own quote`)
  }
})

test('a lecture that exists but cannot render stops the submission and names the group', () => {
  // The defect as it reached production: the asset has no text for the blanks of the second half.
  const broken = projection(({ paperAsset }) => { paperAsset.content.groups[groupId].passage.paragraphs.splice(2, 1) })
  const issues = unrenderableLectures(broken)
  assert.deepEqual(issues.map(issue => issue.groupId), [groupId])
  assert.throws(() => assertLecturesRender(broken), error => /LECTURE_UNRENDERABLE/u.test(error.message) && error.message.includes(groupId))
  // A range one character off its quote hides the page's lecture the same way.
  const shifted = projection(({ analysisSidecars }) => { analysisSidecars[FILE].groups[groupId].teachingContent.annotations[0].sourceRanges[0].start += 1 })
  assert.equal(unrenderableLectures(shifted).length, 1)
})

test('a group without a lecture is not an issue', () => {
  assert.deepEqual(unrenderableLectures(projection(copy => { copy.analysisSidecars = {} })), [])
  assert.deepEqual(unrenderableLectures(projection(({ analysisSidecars }) => { Object.assign(analysisSidecars[FILE], { groups: {}, blanks: {} }) })), [])
})

test('a seven-choices clue filed under the half it was joined from keeps its highlight', () => {
  const fixture = makeSevenChoicesCanonicalReferenceFixture('paper-2026-i')
  const { canonicalPaper, sourceCapture } = compileCanonicalPaper(fixture.request).artifacts
  const projected = projectCanonicalPaper({ plan: canonicalPaper.paperPlan, groups: canonicalPaper.questionGroups, sourceCapture,
    authorityClosure: resolveCanonicalAuthority(canonicalPaper.paperPlan.authorityRef).closure })
  const occurrence = structuredClone(projected.nodes.find(node => node.kind === 'group' && node.familyContractId === 'seven-choices'))
  const { blocks } = occurrence.content
  const plain = block => block.inlines.map(inline => inline.text ?? `__${inline.blankId.match(/\d+$/u)[0]}__`).join('')
  const isParagraph = block => block?.kind === 'paragraph' && Array.isArray(block.inlines)
  const second = blocks.findIndex((block, index) => isParagraph(block) && isParagraph(blocks[index - 1])
    && block.inlines.some(inline => inline.kind === 'blank_ref') && block.inlines.some(inline => inline.kind === 'text' && /\w{5}/u.test(inline.text)))
  const [first, half] = [blocks[second - 1], blocks[second]]
  const paragraphs = blocks.filter(isParagraph).map(block => ({ paragraphId: block.nodeId, text: plain(block) }))
  const source = id => (inline, index) => inline.kind === 'text' ? { ...inline, nodeId: `text:${id}:${index + 1}` } : inline
  first.inlines = [...first.inlines.map(source(first.nodeId)), { kind: 'text', nodeId: 'text:paragraph-join:j1:separator', text: ' ' }, ...half.inlines.map(source(half.nodeId))]
  blocks.splice(second, 1)

  const { groupId } = occurrence
  const { blankId } = half.inlines.find(inline => inline.kind === 'blank_ref')
  const { questionId } = occurrence.blanks.find(blank => blank.blankId === blankId)
  const clue = half.inlines.find(inline => inline.kind === 'text' && /\w{5}/u.test(inline.text)).text.match(/\w{5,}/u)[0]
  const consumption = { disposition: 'ready', paperId: fixture.paperId, selections: [{ mode: 'canonical', familyContractId: 'seven-choices', groupIds: [groupId], projectedOccurrences: [occurrence] }] }
  const surface = analysis => buildSevenChoicesSurfaceModel({ groupId, analysis, canonicalConsumption: consumption,
    asset: { schemaVersion: 'paper-asset-v1', paper: { paperId: fixture.paperId }, sources: {}, sourceAssetVersion: 1, content: { groups: { [groupId]: { groupId, groupType: 'sevenChoices', questionIds: [], passage: { paragraphs } } }, questions: {} } } })
  const analysis = { schemaVersion: 'seven-choices-analysis-v1', paperId: fixture.paperId, sourceAssetVersion: 1, targetGroups: [groupId], groups: {}, questions: { [questionId]: { topicClues: [clue], contextEvidence: { paragraphId: half.nodeId }, optionFit: { correctOptionLabel: 'A', fitSummary: '' } } } }
  const [chain] = surface(analysis).chains
  assert.deepEqual(chain.unresolvedClues, [])
  assert.ok(chain.leftHighlights.length > 0)

  // BUB-633: a clue outside the blank's paragraph is marked when the passage has it once, and left alone when it has it twice.
  const texts = surface(analysis).surfaceData.textMap.paragraphs.map(paragraph => ({ id: paragraph.id, text: paragraph.sentences.map(({ text }) => text).join(' ') }))
  const all = ` ${texts.map(({ text }) => text).join(' ')} `
  const count = word => all.split(new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'u')).length - 1
  const blankParagraph = first.nodeId
  const outside = texts.filter(({ id }) => id !== blankParagraph).flatMap(({ text }) => text.match(/(?<![\p{L}\p{N}])[a-z]{3,}(?![\p{L}\p{N}])/gu) ?? [])
    .filter(word => !texts.find(({ id }) => id === blankParagraph).text.includes(word))
  const once = outside.find(word => count(word) === 1)
  const twice = outside.find(word => count(word) > 1)
  assert.ok(once && twice)
  analysis.questions[questionId].topicClues = [once, twice, clue]
  const [far] = surface(analysis).chains
  assert.deepEqual(far.unresolvedClues, [`topic:${twice}`])
  assert.deepEqual([far.leftHighlights[0].text, far.leftHighlights.at(-1).text], [clue, once], "the blank's own paragraph stays first")

  // The analysis writes 「word（中文）」 and 「it's」 where the paper prints 「word (中文)」 and 「it’s」; twice in one sentence is still twice.
  blocks.findLast(block => isParagraph(block) && block !== first).inlines.push({ kind: 'text', nodeId: 'text:bub-633',
    text: ' The grid (电网) ran and the grid (电网) stopped at the bank (银行). We say zq’s good and zq’s cheap.' })
  first.inlines.push({ kind: 'text', nodeId: 'text:bub-633-own', text: ' The tide (潮) met the tide (潮).' })
  analysis.questions[questionId].topicClues = [clue, 'grid（电网）', 'bank（银行）', "zq's", 'tide（潮）']
  const [glossed] = surface(analysis).chains
  assert.deepEqual(glossed.unresolvedClues, ['topic:grid（电网）', "topic:zq's"])
  assert.equal(glossed.leftHighlights.at(-1).text, 'bank（银行）')
  assert.ok(glossed.leftHighlights.some(({ text }) => text === 'tide（潮）'), "the blank's own paragraph does not need it to be the only one")
})

test('a reading quote over a sentence break is still listed, and one the passage lacks is not', () => {
  const [groupId, questionId, paragraphId] = ['group:p:reading-a', 'q:21', 'p:1']
  const quotes = ['educator E. D. Hirsch wrote', 'He was right. Nobody listened.', 'He was wrong.']
  const model = buildPaperAssetSurfaceModel({ groupId,
    asset: { schemaVersion: 'paper-asset-v1', paper: { paperId: 'p' }, sources: {}, answerKey: { answers: { [questionId]: { answer: 'A' } } }, content: {
      groups: { [groupId]: { groupId, groupType: 'reading', title: 'Reading A', questionIds: [questionId],
        passage: { paragraphs: [{ paragraphId, parts: [{ paragraphId }, { paragraphId: 'p:1b' }], text: 'In 2000, educator E. D. Hirsch wrote an essay. He was right. Nobody listened.' }] } } },
      questions: { [questionId]: { questionId, questionNo: 21, stem: 'Who?', options: [{ label: 'A', text: 'Hirsch' }, { label: 'B', text: 'Bob' }] } } } },
    analysis: { schemaVersion: 'reading-choice-analysis-v1', paperId: 'p', groups: {}, questions: { [questionId]: { optionAnalysis: [
      { label: 'A', status: 'correct', evidence: quotes.map(quote => ({ paragraphId: 'p:1b', quote, role: 'primary' })) },
      { label: 'B', status: 'wrong', trapEvidence: [{ paragraphId, quote: quotes[1], role: 'trap' }] }] } } } })
  const view = model.analysisByQuestionId[questionId]
  assert.deepEqual(view.supportEvidenceRows.map(({ quote }) => quote), quotes.slice(0, 2))
  assert.deepEqual(view.options[1].trapEvidenceRows.map(({ quote }) => quote), [quotes[1]])
  assert.equal(model.evidenceKindById[view.supportEvidenceId], 'support')
  assert.ok(model.surfaceData.evidence.every(({ range }) => range))
  assert.ok(view.supportEvidenceRows.every(row => row.paragraphId === paragraphId), 'a half is named by its joined paragraph')
})

test('「见图」 names the picture in the panel and leaves nothing to highlight (BUB-655)', () => {
  const [groupId, questionId] = ['group:p:reading-a', 'q:23']
  const model = buildPaperAssetSurfaceModel({ groupId,
    asset: { schemaVersion: 'paper-asset-v1', paper: { paperId: 'p' }, sources: {}, answerKey: { answers: { [questionId]: { answer: 'A' } } }, content: {
      groups: { [groupId]: { groupId, groupType: 'reading', title: 'Reading A', questionIds: [questionId],
        passage: { paragraphs: [{ paragraphId: 'p:1', text: 'Amsterdam is below sea level.' }] } } },
      questions: { [questionId]: { questionId, questionNo: 23, stem: 'When?', options: [{ label: 'A', text: 'In 2176.' }] } } } },
    analysis: { schemaVersion: 'reading-choice-analysis-v1', paperId: 'p', groups: {}, questions: { [questionId]: {
      optionAnalysis: [{ label: 'A', status: 'correct', evidence: [{ role: 'primary', mediaId: 'media:1', figureZh: '海平面上升图', lookZh: '看左边的年数' }] }],
      locationParaphrases: [{ sourceText: '2176', sourceRole: 'correctOption', relationType: 'calculation', note: '约 150 年后。' }] } } } })
  const view = model.analysisByQuestionId[questionId]
  assert.deepEqual(view.seeFigure, ['见图：海平面上升图，看左边的年数。'])
  assert.deepEqual([view.supportEvidenceRows, view.supportEvidenceId, model.surfaceData.evidence], [[], null, []])
  assert.equal(view.locationParaphrases[0].targetText, '')
})
