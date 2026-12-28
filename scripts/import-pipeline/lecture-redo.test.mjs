import { deepStrictEqual, equal, match, rejects, throws } from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildNck1AnalysisGroup, buildNck1AnalysisProjection, validateNck1StagedAnalysis } from '../../server/import-review/nck1AnalysisProjection.mjs'
import { buildNck1CompatibilityPaperAsset, buildNck1SealedReviewProjection, reviewBundleFilePathsForProjection } from '../../server/import-review/revisionProjection.mjs'
import { analyzeReadingImportCandidate } from '../../server/paper-import-ai/analyzeReading.mjs'
import { PRODUCT_MANIFEST, productInputDigest } from '../../server/paper-import/frozenProducts.mjs'
import { ANALYSIS_PDF_EDITION, productFiles } from '../../server/paper-import/pdfProductSet.mjs'
import { PAPER_PDF_EDITIONS } from '../../shared/paperPdfProducts.mjs'
import { freezeReviewFixture } from '../lib/reviewPublicationFixture.mjs'
import { makeFixture } from '../verify-nck1-source-materialization.mjs'
import { assertLectureAnalysisPdf, buildLectureGroupRequest, completeStagedDraft, draftsForMerge, fixListeningTranslation, givenWentToPrompt, pushPreparedCandidate, underlinedParts, withoutPrintedEssay, withPrintedEssay, writingGivenLines } from './lecture-redo.mjs'
import { reviewManifest } from './review.mjs'

const base = { id: 'rev-12345678-abcd', paperId: 'paper-fixture' }
const requests = [
  { key: 'application', path: 'analysis-application.json' },
  { key: 'reading-a', path: 'analysis-reading-a.json' },
]

function fixture(t) {
  const work = mkdtempSync(path.join(realpathSync(tmpdir()), 'lecture-redo-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  mkdirSync(path.join(work, 'drafts'))
  mkdirSync(path.join(work, 'requests'))
  const draftPath = filename => path.join(work, 'drafts', filename)
  const boundPath = key => draftPath(`paper-fixture__12345678__${key}.json`)
  const current = []
  for (const descriptor of requests) {
    const { key } = descriptor
    const request = {
      group: key, baseRevisionId: base.id, draftPath: boundPath(key),
      sourceGroup: { groupKey: key, material: { paper: { paperId: base.paperId }, group: { groupId: `group:${key}` } } },
      authoritativeAnswers: { 'question:21': { answer: 'A' } },
    }
    writeFileSync(path.join(work, 'requests', `${key}.request.json`), JSON.stringify(request))
    current.push({ ...descriptor, request })
  }
  return { work, draftPath, boundPath, current }
}

test('the writer gets the fixed text the paper prints, wherever the review found it', () => {
  const source = { groupId: 'w', writingTask: { givenSkeleton: [{ role: 'title', text: 'Stored' }] } }
  const candidate = { interpretation: { groups: [{ groupId: 'w', variant: { givenSkeleton: { parts: [{ role: 'closing', blockRef: 'b' }] } },
    content: { blocks: [{ nodeId: 'b', inlines: [{ text: 'Yours,' }] }] } }] } }
  deepStrictEqual(writingGivenLines({ candidate }, source), source.writingTask.givenSkeleton)
  for (const [entry, expected] of [[{ placed: [{ role: 'prompt' }, { role: 'closing' }] }, true], [{ placed: [{ role: 'closing' }] }, false], [{ givens: [{ role: 'closing' }] }, false]]) {
    deepStrictEqual(givenWentToPrompt({ writingGivens: [{ groupId: 'w', ...entry }] }, 'w'), expected)
  }
  deepStrictEqual(givenWentToPrompt({}, 'w'), false)
  deepStrictEqual(writingGivenLines({ candidate, writingGivens: [{ groupId: 'other', givens: [] }] }, source), source.writingTask.givenSkeleton)
  deepStrictEqual(writingGivenLines({ candidate, writingGivens: [{ groupId: 'w', placed: [{ role: 'closing', blockId: 'b' }] }] }, source),
    [{ role: 'closing', text: 'Yours,' }])
  const emptied = { interpretation: { groups: [{ groupId: 'w', variant: { givenSkeleton: { presence: 'none' } } }] } }
  deepStrictEqual(writingGivenLines({ candidate: emptied, writingGivens: [{ groupId: 'w', placed: [{ role: 'prompt', blockId: 'b' }] }] }, source), [])
  deepStrictEqual(writingGivenLines({ candidate, writingGivens: [{ groupId: 'w', givens: [
    { role: 'salutation', blockId: 'p', start: 0, end: 3, text: 'Dear Tom,' }, { role: 'signature', text: 'Li Hua', ownerRef: 'x' }] }] },
  { ...source, writingTask: {} }), [{ role: 'salutation', text: 'Dear Tom,' }, { role: 'signature', text: 'Li Hua' }])
})

test('merge stores the printed essay in a writing lecture, only where the paper has an official one', () => {
  const request = officialModelAnswer => ({ sourceGroup: { material: { group: { groupId: 'w' } } }, authoritativeAnswers: { officialModelAnswer } })
  const draft = { taskType: 'application' }
  deepStrictEqual(withPrintedEssay(draft, request('Essay.\n1. Marks'), { w: 'Essay.' }), { ...draft, officialModelAnswer: 'Essay.' })
  equal(withPrintedEssay(draft, request('Essay.'), { other: 'Essay.' }), null)
  // BUB-693: an essay recaptured into the references alone is stored too; without one nothing is.
  deepStrictEqual(withPrintedEssay(draft, request(null), { w: 'Essay.' }), { ...draft, officialModelAnswer: 'Essay.' })
  equal(withPrintedEssay(draft, request(null), {}), null)
  equal(withPrintedEssay(draft, { sourceGroup: { material: {} }, authoritativeAnswers: {} }, { undefined: 'Essay.' }), null)
  deepStrictEqual(draft, { taskType: 'application' })
  // A merged lecture merges again; a text that is neither essay is left for the checks to refuse.
  deepStrictEqual(withoutPrintedEssay({ ...draft, officialModelAnswer: 'Essay.' }, request('Essay.\n1. Marks'), { w: 'Essay.' }), draft)
  equal(withoutPrintedEssay({ ...draft, officialModelAnswer: 'Forged.' }, request('Essay.'), { w: 'Essay.' }).officialModelAnswer, 'Forged.')
})

test('default merge stops when any requested draft is missing', t => {
  const { work, boundPath, current } = fixture(t)
  writeFileSync(boundPath('application'), '{}')
  throws(() => draftsForMerge(work, base, current), /缺少草稿：paper-fixture__12345678__reading-a\.json/u)
})

test('--only selects the specified output and leaves other drafts unread', t => {
  const { work, boundPath, current } = fixture(t)
  writeFileSync(boundPath('application'), '{}')
  writeFileSync(boundPath('reading-a'), 'not JSON')
  deepStrictEqual(draftsForMerge(work, base, current, 'analysis-application.json')
    .map(({ output }) => output), ['analysis-application.json'])
})

test('merge rejects a wrong filename or a conflicting identity in a correctly named draft', t => {
  const { work, draftPath, boundPath, current } = fixture(t)
  const wrong = draftPath('application.json')
  writeFileSync(wrong, '{}')
  throws(() => draftsForMerge(work, base, current, 'application'), /草稿文件名/u)
  unlinkSync(wrong)
  for (const draft of ['null', '[]', '"text"']) {
    writeFileSync(boundPath('application'), draft)
    throws(() => draftsForMerge(work, base, current, 'application'), /^Error: 讲评草稿不合格（application）：草稿不是一个 JSON 对象$/u)
  }
  for (const [draft, field] of [
    [{ paperId: 'paper-other' }, 'paperId'],
    [{ reviewCard: { groupId: 'group:other' } }, 'groupId'],
    [{ questions: [{ questionId: 'question:88' }] }, 'questionId'],
    [{ baseRevisionId: 'rev-12345678-efgh' }, 'baseRevisionId'],
  ]) {
    writeFileSync(boundPath('application'), JSON.stringify(draft))
    throws(() => draftsForMerge(work, base, current, 'application'), new RegExp(`请求不一致：application\\.${field}$`, 'u'))
  }
})

test('merge rejects a same-revision request with stale source or answers', async t => {
  const { work, boundPath, current } = fixture(t)
  const requestPath = path.join(work, 'requests', 'reading-a.request.json')
  const request = current.find(({ key }) => key === 'reading-a').request
  request.sourceGroup.material.group.paragraphs = [{ id: 'left', text: 'Current joined paragraph.' }]
  writeFileSync(boundPath('reading-a'), '{}')
  for (const field of ['sourceGroup', 'authoritativeAnswers']) {
    await t.test(field, () => {
      const stale = structuredClone(request)
      if (field === 'sourceGroup') stale.sourceGroup.material.group.paragraphs.push({ id: 'right', text: 'Retired fragment.' })
      else stale.authoritativeAnswers['question:21'].answer = 'B'
      writeFileSync(requestPath, JSON.stringify(stale))
      throws(() => draftsForMerge(work, base, current, 'reading-a'), /请求内容与当前 Candidate 不一致：reading-a/u)
    })
  }
  writeFileSync(requestPath, JSON.stringify(request))
  equal(draftsForMerge(work, base, current, 'reading-a').length, 1)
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

async function universalFixtures() {
  const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  try {
    return await import('../verify-universal-nck1-publish.mjs')
  } finally {
    if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
    else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous
  }
}

test('lecture merge refreshes only byte-identical sealed historical source references', async t => {
  const { work, boundPath } = fixture(t)
  const { makeReviewRoot } = await universalFixtures()
  const { reviewRoot } = makeReviewRoot(work, base.paperId)
  const projection = freezeReviewFixture(reviewRoot)
  const read = file => JSON.parse(readFileSync(path.join(reviewRoot, file)))
  const write = (file, data) => writeFileSync(file, JSON.stringify(data))
  const referenceFile = 'source-references-v1.json'
  const references = read(referenceFile)
  delete references.producerVersion
  write(path.join(reviewRoot, referenceFile), references)
  write(path.join(reviewRoot, PRODUCT_MANIFEST), { ...read(PRODUCT_MANIFEST),
    inputDigest: productInputDigest(reviewRoot, reviewBundleFilePathsForProjection(reviewRoot, projection)) })
  const manifest = reviewManifest(reviewRoot, projection, [], 'lecture-redo-fixture')
  const origin = 'http://127.0.0.1:18890'
  const revision = { ...manifest, ...base, manifest, state: 'ready', reviewKind: 'candidate', finalizedAt: '2026-10-01T00:00:00Z' }
  mkdirSync(path.join(reviewRoot, 'signals'), { recursive: true })
  write(path.join(reviewRoot, 'signals/review-restore.json'), {
    schemaVersion: 'review-restore-v1', origin, paperId: base.paperId, revisionId: base.id, bundleDigest: manifest.bundleDigest,
    sealedRevision: revision,
  })
  cpSync(reviewRoot, path.join(work, 'sealed'), { recursive: true })
  const bundle = path.join(work, 'bundle')
  cpSync(reviewRoot, bundle, { recursive: true })
  writeFileSync(path.join(work, 'requests/INDEX.md'), '')
  const key = 'reading-a'
  const sealed = buildNck1SealedReviewProjection(path.join(work, 'sealed'), revision, { requireAnalyses: true })
  const materialization = sealed.effectiveMaterialization ?? sealed.materialization
  const order = materialization.groups.findIndex(({ slotId }) => slotId === 'reading.a')
  const source = materialization.groups[order]
  write(path.join(work, 'requests/reading-a.request.json'), {
    ...buildLectureGroupRequest(sealed, source, order + 1, key), baseRevisionId: base.id, draftPath: boundPath(key),
  })
  const draft = read('analysis-reading-a.json')
  draft.groups[source.groupId].overview += ' 更新讲评。'
  write(boundPath(key), draft)
  const merge = () => spawnSync(process.execPath, [path.join(import.meta.dirname, 'lecture-redo.mjs'),
    'merge', '--work', work, '--only', key, '--resolves', 'issue-1,issue-2'], {
    encoding: 'utf8', timeout: 60_000, env: { ...process.env, QUESTION_BANK_IMPORT_OPS_ORIGIN: origin },
  })
  const bundleReferences = path.join(bundle, referenceFile)
  appendFileSync(bundleReferences, ' ')
  const changed = merge()
  equal(changed.status, 1, changed.stderr || String(changed.error))
  match(changed.stderr, /Unsupported source-reference producer semantics/u)
  cpSync(path.join(reviewRoot, referenceFile), bundleReferences)
  const unchanged = merge()
  equal(unchanged.status, 0, unchanged.stderr || String(unchanged.error))
  const mergedManifest = JSON.parse(readFileSync(path.join(work, 'ready/manifest.json')))
  deepStrictEqual(mergedManifest.resolvesIssueIds, ['issue-1', 'issue-2'])
  deepStrictEqual(JSON.parse(readFileSync(path.join(work, 'ready/merge-receipt.json'))).resolvesIssueIds, mergedManifest.resolvesIssueIds)
  write(path.join(work, 'ready/manifest.json'), { ...mergedManifest, resolvesIssueIds: ['issue-1', 'issue-other'] })
  await rejects(pushPreparedCandidate(work), /待上传反馈 ID 不一致/u)
  match(unchanged.stdout, /"status": "local_finalized"/u)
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
  const { writeStagedAnalyses } = await universalFixtures()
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

test('merge fills the server-derived cloze fields the prompt leaves out, without touching the draft', () => {
  const draft = { blanks: { 'blank:41': { context: '她重新骑车。', find: { check: 'collocation', text: 'turn into a passion' },
    correctFit: { optionLabel: 'A', dictMeaning: '激情' } } } }
  const completed = completeStagedDraft('cloze', draft, {})
  equal(draft.blanks['blank:41'].correctFit.reason, undefined)
  equal(completed.blanks['blank:41'].correctFit.reason, '她重新骑车。看搭配：turn into a passion')
  equal(completeStagedDraft('reading-a', draft, {}), null)
})

test('listening translation fix changes one Chinese phrase and nothing else', () => {
  const analysis = { materials: {
    'segment-1': { transcript: 'Janet and Rod.', translationZh: '我妻子叫珍妮特。香农和罗德。', sentences: [{ en: 'Janet and Rod.', zh: '' }] },
    'segment-2': { transcript: 'Hi.', translationZh: '你好。你好。', sentences: [] },
  }, questions: { 'question:listening:4': { officialAnswer: 'A', noteZh: '看这一句' } } }
  const bytes = Buffer.from(`${JSON.stringify(analysis, null, 2)}\n`)
  const fix = { materialId: 'segment-1', before: '香农和罗德', after: '珍妮特和罗德', reason: '英文原句是 Janet and Rod' }
  equal(fixListeningTranslation(bytes, fix).toString(), bytes.toString().replace('香农和罗德', '珍妮特和罗德'))

  const refused = (change, message) => throws(() => fixListeningTranslation(bytes, { ...fix, ...change }), message)
  refused({ materialId: 'segment-2', before: '你好', after: '您好' }, /现有 2 处/u)
  refused({ before: '没有这句' }, /现有 0 处/u)
  refused({ materialId: 'segment-2' }, /恰好一处/u)
  refused({ before: '看这一句', after: '看那一句' }, /恰好一处/u)
  refused({ materialId: 'segment-3' }, /没有这段/u)
  refused({ before: 'Janet and Rod' }, /只改中文/u)
  refused({ after: '珍妮特（Janet）和罗德' }, /只改中文/u)
  refused({ after: '珍妮特"和罗德' }, /只改中文/u)
  refused({ after: fix.before }, /相同/u)
  refused({ transcript: 'Shannon and Rod.' }, /只能有/u)
  refused({ reason: ' ' }, /只能有/u)
  const twice = structuredClone(analysis)
  twice.materials['segment-1'].sentences[0].zh = '香农和罗德。'
  throws(() => fixListeningTranslation(Buffer.from(JSON.stringify(twice)), fix), /现有 2 处/u)
})

test('the request says which words the page underlines', () => {
  const run = (text, marks) => ({ kind: 'text', nodeId: 'run', text, ...(marks ? { marks } : {}) })
  const paragraph = (nodeId, ...inlines) => ({ kind: 'paragraph', nodeId, inlines })
  const candidate = { interpretation: { groups: [
    { groupId: 'other', content: { blocks: [paragraph('o:1', run('Not here', ['underline']))] } },
    { groupId: 'c', content: { blocks: [
      paragraph('c:1', run('She leaked these. '), run('A lot of ', ['bold', 'underline']), run('stories', ['underline']), run(' soon ran', ['bold'])),
      paragraph('c:2', run('It', ['underline']), run(' ', ['underline'])),
      { kind: 'table', nodeId: 'c:3', rows: [{ cells: [{ blocks: [paragraph('c:3:1', run('yield', ['underline']))] }] }] },
    ] } },
  ] } }
  deepStrictEqual(underlinedParts(candidate, 'c'), [
    { paragraphId: 'c:1', text: 'A lot of stories' }, { paragraphId: 'c:2', text: 'It ' }, { paragraphId: 'c:3:1', text: 'yield' }])
  deepStrictEqual(underlinedParts(candidate, 'missing'), [])
})
