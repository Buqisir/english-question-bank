import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { assertLecturesRender, unrenderableLectures } from './lib-lecture-render.mjs'
import { buildClozeAnalysisSurfaceModel } from '../../app/src/features/paper-intelligence/clozeAnalysisSurfaceAdapter.ts'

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
