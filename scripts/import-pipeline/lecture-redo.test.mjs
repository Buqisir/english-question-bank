import { deepStrictEqual, equal, rejects, throws } from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildNck1AnalysisGroup, buildNck1AnalysisProjection, validateNck1StagedAnalysis } from '../../server/import-review/nck1AnalysisProjection.mjs'
import { buildNck1CompatibilityPaperAsset } from '../../server/import-review/revisionProjection.mjs'
import { analyzeReadingImportCandidate } from '../../server/paper-import-ai/analyzeReading.mjs'
import { ANALYSIS_PDF_EDITION, productFiles } from '../../server/paper-import/pdfProductSet.mjs'
import { PAPER_PDF_EDITIONS } from '../../shared/paperPdfProducts.mjs'
import { makeFixture } from '../verify-nck1-source-materialization.mjs'
import { assertLectureAnalysisPdf, draftsForMerge } from './lecture-redo.mjs'

const base = { id: 'rev-12345678-abcd', paperId: 'paper-fixture' }
const requests = [
  { key: 'application', path: 'analysis-application.json' },
  { key: 'reading-a', path: 'analysis-reading-a.json' },
]

function fixture(t) {
  const work = mkdtempSync(path.join(tmpdir(), 'lecture-redo-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  mkdirSync(path.join(work, 'drafts'))
  mkdirSync(path.join(work, 'requests'))
  const draftPath = filename => path.join(work, 'drafts', filename)
  const boundPath = key => draftPath(`paper-fixture__12345678__${key}.json`)
  for (const { key } of requests) {
    writeFileSync(path.join(work, 'requests', `${key}.request.json`), JSON.stringify({
      group: key, baseRevisionId: base.id, draftPath: boundPath(key),
      sourceGroup: { groupKey: key, material: { paper: { paperId: base.paperId }, group: { groupId: `group:${key}` } } },
      authoritativeAnswers: { 'question:21': { answer: 'A' } },
    }))
  }
  return { work, draftPath, boundPath }
}

test('default merge stops when any requested draft is missing', t => {
  const { work, boundPath } = fixture(t)
  writeFileSync(boundPath('application'), '{}')
  throws(() => draftsForMerge(work, base, requests), /缺少草稿：paper-fixture__12345678__reading-a\.json/u)
})

test('--only selects the specified output and leaves other drafts unread', t => {
  const { work, boundPath } = fixture(t)
  writeFileSync(boundPath('application'), '{}')
  writeFileSync(boundPath('reading-a'), 'not JSON')
  deepStrictEqual(draftsForMerge(work, base, requests, 'analysis-application.json')
    .map(({ output }) => output), ['analysis-application.json'])
})

test('merge rejects a wrong filename or a conflicting identity in a correctly named draft', t => {
  const { work, draftPath, boundPath } = fixture(t)
  const wrong = draftPath('application.json')
  writeFileSync(wrong, '{}')
  throws(() => draftsForMerge(work, base, requests, 'application'), /草稿文件名/u)
  unlinkSync(wrong)
  for (const [draft, field] of [
    [{ paperId: 'paper-other' }, 'paperId'],
    [{ reviewCard: { groupId: 'group:other' } }, 'groupId'],
    [{ questions: [{ questionId: 'question:88' }] }, 'questionId'],
    [{ baseRevisionId: 'rev-12345678-efgh' }, 'baseRevisionId'],
  ]) {
    writeFileSync(boundPath('application'), JSON.stringify(draft))
    throws(() => draftsForMerge(work, base, requests, 'application'), new RegExp(`请求不一致：application\\.${field}$`, 'u'))
  }
})

test('lecture merge accepts four PDFs for listening-only analysis and requires five for full teaching analysis', () => {
  const standard = productFiles(PAPER_PDF_EDITIONS)
  const withCompanion = productFiles([...PAPER_PDF_EDITIONS, ANALYSIS_PDF_EDITION])
  const listeningOnly = { importProfile: 'public-paper-v1', analysisDigest: `sha256:${'a'.repeat(64)}`,
    analysisSidecars: { 'listening-analysis-v1.json': {} } }
  const full = { ...listeningOnly,
    analysisSidecars: { ...listeningOnly.analysisSidecars, 'reading-choice-analysis-v1.json': {} } }

  assertLectureAnalysisPdf(standard, listeningOnly)
  throws(() => assertLectureAnalysisPdf(standard, full), /缺少解析 PDF/u)
  assertLectureAnalysisPdf(withCompanion, full)
})

test('picture options close against the authoritative answer and are rejected by the text analyzer', async (t) => {
  const materialization = makeFixture()
  const source = materialization.groups.find(({ slotId }) => slotId === 'reading.a')
  const question = source.questions[0]
  question.options = question.options.map(({ label }) => ({ label, figure: { mediaId: `media:option-${label}` } }))
  materialization.answers.find(({ questionId }) => questionId === question.questionId).value = 'B'
  const paper = { paperId: materialization.paperId, sourceAssetVersion: 1 }
  const paperAsset = buildNck1CompatibilityPaperAsset({
    config: { provenance: { paperName: 'Picture options', source: 'Verifier', year: 2026 } },
    materialization,
    sourceAssetVersion: paper.sourceAssetVersion,
  })
  const group = buildNck1AnalysisGroup(paperAsset, source, 1)
  const request = JSON.parse(JSON.stringify({
    group: 'reading-a',
    sourceGroup: { groupKey: 'reading-a', material: { paper, group } },
    authoritativeAnswers: Object.fromEntries(group.questions.map(({ id, answerKey }) => [id, { questionId: id, answer: answerKey }])),
  }))
  const input = request.sourceGroup.material
  deepStrictEqual(input.group.questions[0].options, { A: '', B: '', C: '', D: '' })
  deepStrictEqual(input.group.questions[0].optionFigures, {
    A: 'media:option-A', B: 'media:option-B', C: 'media:option-C', D: 'media:option-D',
  })
  const callProvider = t.mock.fn()
  await rejects(analyzeReadingImportCandidate(input, {
    providerCallers: { deepseek: callProvider },
  }), /缺少 A-D 选项/u)
  equal(callProvider.mock.callCount(), 0)

  const root = mkdtempSync(path.join(tmpdir(), 'picture-option-analysis-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  let writeStagedAnalyses
  try {
    ({ writeStagedAnalyses } = await import('../verify-universal-nck1-publish.mjs'))
  } finally {
    if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
    else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous
  }
  writeStagedAnalyses(root, materialization)
  const file = path.join(root, 'analysis-reading-a.json')
  const analysis = JSON.parse(readFileSync(file, 'utf8'))
  equal(validateNck1StagedAnalysis(request, analysis).ok, true)
  const { sidecars } = buildNck1AnalysisProjection({ rootDir: root, materialization, paperAsset, requireTeachingContent: true })
  const options = sidecars['reading-choice-analysis-v1.json'].questions[question.questionId].optionAnalysis
  deepStrictEqual(options.map(({ label }) => label), ['A', 'B', 'C', 'D'])
  deepStrictEqual(options.filter(({ status }) => status === 'correct').map(({ label }) => label), ['B'])

  analysis.questions[question.questionId].optionAnalysis[0].status = 'correct'
  throws(() => validateNck1StagedAnalysis(request, analysis), /有且只有一个 correct/u)
})
