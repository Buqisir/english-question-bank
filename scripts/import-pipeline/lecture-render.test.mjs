import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { assertLecturesRender, unrenderableLectures } from './lib-lecture-render.mjs'
import { buildClozeAnalysisSurfaceModel } from '../../app/src/features/paper-intelligence/clozeAnalysisSurfaceAdapter.ts'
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
})
