#!/usr/bin/env node
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { deserialize } from 'node:v8'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { digestJson, sha256, stableStringify } from '../shared/paper-canonical/stable.mjs'
import { createImportReviewStore, reviewBundleDigest } from '../server/import-review/importReviewStore.mjs'
import { finalizeProjection } from '../server/import-review/finalizeComputation.mjs'
import { buildNck1ReviewProjection, importNck1ReviewCandidate, loadNck1ReviewSource, printConsumption, reviewBundleFilePaths } from '../server/import-review/revisionProjection.mjs'
import { importCanonicalCandidate } from '../shared/paper-canonical/compiler.mjs'
import { nck1MaterializationHistoricalAuthorityRef58 } from '../shared/paper-canonical/authority.mjs'
import { createSinglePaperPromotionService } from '../server/import-review/singlePaperPromotion.mjs'
import { createReviewCompatibilityStore } from '../server/import-review/reviewCompatibilityStore.mjs'
import { bankQuestionId, publishUniversalNck1Import } from '../server/paper-import/publisher.mjs'
import { SHARED_FILE_MIN_BYTES } from '../server/paper-import/sharedVersionFiles.mjs'
import { buildPaperImportOutputInventory, readPaperAssetNormalizationBundle, writePaperImportVersion } from '../server/paper-import/storage.mjs'
import { materializeNck1CanonicalRequest } from '../server/paper-canonical/nck1MaterializationCanonicalRequest.mjs'
import { archiveReviewFiles, createBlobStore } from '../server/paper-import/blobStore.mjs'
import { manifestProductFiles } from '../server/paper-import/pdfProductSet.mjs'
import { productInputDigest } from '../server/paper-import/frozenProducts.mjs'
import { SOURCE_REFERENCES_FILE, sourceReferenceFigures } from '../server/paper-import/sourceReferences.mjs'
import { sourceReferenceFigurePath } from '../server/paper-import/sourceReferenceImages.mjs'
import { syntheticReviewReferences } from './lib/syntheticReviewAnswerFixture.mjs'
import { restSourceReferenceFigures } from './import-pipeline/source-reference-figure-files.mjs'
import { storageAuditIssues } from './import-pipeline/review.mjs'
import { buildObjectiveTeachingFixture } from './lib/objective-teaching-fixture.mjs'
import { productPdfBytes } from '../test-fixtures/paper-import/frozen-products-v1/fixture.mjs'
import { scoringFiguresFixture, captureScoringReferences } from '../test-fixtures/paper-import/source-reference-scoring-v4/fixture.mjs'
import { sourceReferenceFiguresFixture } from '../test-fixtures/paper-import/source-reference-figures-v3/fixture.mjs'
import { canonicalConsumptionPrintPayload } from './import-pipeline/canonical-consumption-print-payload.mjs'
import { buildPrintHtml } from '../server/print-renderer.mjs'
import { buildAnswerOnlyHtml, buildAssembledAnswerOnlyHtml } from '../server/answer-renderer.mjs'
import { readSourceReferencePublication } from '../server/paper-import/sourceReferencePublication.mjs'
import { ANSWER_CORRECTIONS_FILE } from '../server/paper-import/answerCorrections.mjs'
import { createImportReviewRoutes } from '../server/import-review/importReviewRoutes.mjs'
import { runRoutes } from '../server/router/index.mjs'
import { OCR_SOURCE_REFERENCES_PRODUCER_VERSION } from '../server/paper-import/sourceReferenceSemantics.mjs'
import listeningAnalysisEnricher from './import-pipeline/enrichers/listening-analysis.mjs'
import listeningSentencesEnricher from './import-pipeline/enrichers/listening-sentences.mjs'
import { LISTENING_REVIEW_FILE } from '../server/paper-import/listeningReview.mjs'

const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
const { makeReviewRoot, objectiveFixtureGroup } = await import('./verify-universal-nck1-publish.mjs')
if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous
const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'eqb-review-publication-'))
const json = (file, value) => writeFileSync(file, JSON.stringify(value))
const readJson = file => JSON.parse(readFileSync(file))
function outputFiles(directory, prefix = '') {
  return readdirSync(path.join(directory, prefix), { withFileTypes: true }).flatMap(entry => {
    const file = `${prefix}${entry.name}`
    return entry.isDirectory() ? outputFiles(directory, `${file}/`) : [file]
  }).sort()
}
function assertSameOutput(expectedDir, actualDir) {
  const files = outputFiles(expectedDir)
  assert.deepEqual(outputFiles(actualDir), files)
  for (const file of files) assert.ok(readFileSync(path.join(expectedDir, file))
    .equals(readFileSync(path.join(actualDir, file))), `output bytes differ: ${file}`)
  return files.length
}
function changeText(value) {
  if (value?.kind === 'text' && typeof value.text === 'string') { value.text += ' Changed question.'; return true }
  return value && typeof value === 'object' && Object.values(value).some(changeText)
}
let checks = 0
const pass = label => { checks++; console.log(`PASS ${label}`) }

try {
  // The Owner web route exposes only actionable diagnostics. Historical
  // catch-all codes cannot identify which publication input was missing.
  const privateMessage = 'synthetic internal file /private/review/bundle.json'
  const operationId = 'f1000000-0000-4000-8000-000000000001'
  for (const [code, expected] of [
    ['PUBLICATION_MANIFEST_MISSING', /找不到该版本的发布清单/u],
    ['PUBLICATION_VERSION_REF_MISMATCH', /题库版本与生效记录不一致/u],
    ['PUBLICATION_REF_DISAGREEMENT', /错误编号 PUBLICATION_REF_DISAGREEMENT/u],
    ['SYNTHETIC_UNKNOWN_FAILURE', /错误编号 SYNTHETIC_UNKNOWN_FAILURE/u],
    ['IMPORT_REVIEW_PROMOTION_UNKNOWN', /发布结果待确认。请刷新状态核实/u],
  ]) {
    const unknown = code === 'IMPORT_REVIEW_PROMOTION_UNKNOWN'
    const origin = 'https://fixture.test'
    const routes = createImportReviewRoutes({
      trustedPublicOrigin: origin,
      getStore: () => ({ listPapers: () => [{ paperId: 'paper-fixture', promotionState: 'failed', promotionFailureCode: code }] }),
      promotionService: { promoteOwner() {
        if (unknown) throw Object.assign(new Error(privateMessage), { code, status: 409, operationId })
        return { status: 'failed', operationId, promotion: { state: 'failed', failureCode: code, failureMessage: privateMessage } }
      } },
    })
    async function call(method, resource) {
      let response
      await runRoutes(routes, {
        request: { method, headers: { origin, 'x-eqb-csrf': 'owner-review' } },
        response: {}, url: new URL(resource, origin),
        context: {
          session: { role: 'owner', username: 'synthetic-owner' }, readJsonBody: async () => ({}),
          sendJson: (_response, status, data) => { response = { status, data } },
        },
      })
      return response
    }
    const failed = await call('POST', '/api/import-reviews/papers/paper-fixture/revisions/revision/publish')
    assert.equal(failed.status, 409)
    assert.equal(failed.data.code, code)
    assert.equal(failed.data.operationId, operationId)
    assert.match(failed.data.error, expected)
    assert.doesNotMatch(JSON.stringify(failed.data), /\/private\/review|未写入|未发布|Amp/u)
    if (!unknown) {
      const listed = await call('GET', '/api/import-reviews')
      assert.equal(listed.status, 200)
      assert.equal(listed.data.papers[0].promotionFailure, failed.data.error)
      assert(!Object.hasOwn(listed.data.papers[0], 'promotionFailureCode'))
    }
  }
  pass('Owner sees precise safe publication diagnostics on response and refresh')

  // Optional differential acceptance against exact inputs and files captured
  // from the pre-fix writer, including its original report timestamps/receipts.
  const oldOutput = process.env.EQB_REVIEW_PUBLICATION_OUTPUT_BASELINE
  if (oldOutput) {
    const input = deserialize(readFileSync(path.join(oldOutput, 'input.bin')))
    const inventory = buildPaperImportOutputInventory(input)
    const oldFiles = outputFiles(path.join(oldOutput, 'files'))
    assert.deepEqual(inventory.files.map(file => file.path).sort(), oldFiles)
    for (const file of inventory.files) assert.ok(file.bytes.equals(
      readFileSync(path.join(oldOutput, 'files', file.path))), `inventory differs from old writer: ${file.path}`)
    const written = writePaperImportVersion({ ...input, outputInventory: inventory,
      paperAssetsDir: path.join(root, 'baseline-replay') })
    const count = assertSameOutput(path.join(oldOutput, 'files'), written.versionDir)
    pass(`pre-fix writer and shared inventory have identical ${count} paths and bytes`)
  }
  // Real native NCK1 profile, all six analysis families, listening audio,
  // authoritative source references, explicit header and four frozen products.
  // Only invented source text is used; no browser, OCR, ASR or AI service.
  const { reviewRoot: source } = makeReviewRoot(root, 'paper-review-publication-2026', undefined, { listening: true })
  const config = readJson(path.join(source, 'config.json'))
  Object.assign(config, { pdfProductsRequired: true, headerTitle: config.provenance.paperName })
  config.provenance.month = 10
  json(path.join(source, 'config.json'), config)
  let figureReferences = null
  const scoringFigures = process.argv.includes('--v4-scoring-figures')
  if (process.argv.includes('--v3-figures') || scoringFigures) {
    const sourceManifest = readJson(path.join(source, 'universal-source-manifest.json'))
    const materialization = readJson(path.join(source, sourceManifest.materializationPath))
    // Both figure fixtures replace the question PDF with a one-page invented
    // source. The v26 base now locates its questions on ten distinct pages;
    // bind those locators to the replacement, not to pages it does not have.
    const questionIds = new Set(materialization.documents
      .filter(document => document.role === 'question_source').map(document => document.documentId))
    function locateSyntheticQuestionPage(value) {
      if (!value || typeof value !== 'object') return
      if (value.kind === 'page_region' && questionIds.has(value.documentId)) value.page = 1
      else for (const child of Object.values(value)) locateSyntheticQuestionPage(child)
    }
    locateSyntheticQuestionPage(materialization)
    const fixture = scoringFigures ? scoringFiguresFixture({ materialization })
      : sourceReferenceFiguresFixture(materialization, { currentCapture: true })
    if (scoringFigures) fixture.sourceReferences = captureScoringReferences(fixture)
    sourceManifest.documents = sourceManifest.documents.map(document => ({
      ...document, ...fixture.materialization.documents.find(item => item.documentId === document.documentId),
    }))
    json(path.join(source, 'universal-source-manifest.json'), sourceManifest)
    json(path.join(source, sourceManifest.materializationPath), fixture.materialization)
    for (const document of sourceManifest.documents) writeFileSync(path.join(source, document.path),
      fixture.sourceDocuments.find(item => item.documentId === document.documentId).bytes)
    json(path.join(source, 'materialization/nck1-ocr-source-evidence-v1.json'), fixture.evidence)
    json(path.join(source, 'materialization/nck1-ocr-source-confirmation-v1.json'), fixture.confirmation)
    const imported = importCanonicalCandidate(loadNck1ReviewSource(source).sourceInput)
    assert.deepEqual(imported.issues, [], 'figure fixtures must use the real source admission')
    figureReferences = { ...fixture.sourceReferences, sourceDigest: imported.candidate.source.sha256,
      candidateDigest: imported.candidate.candidateDigest }
    json(path.join(source, SOURCE_REFERENCES_FILE), figureReferences)
  }
  let projection = buildNck1ReviewProjection(source)
  json(path.join(source, 'pagination-plan.json'), {
    schemaVersion: 'paper-pagination-plan-v1', paperId: projection.paperId,
    sourceDigest: projection.sourceDigest, candidateDigest: projection.candidateDigest,
    editions: { friendly8: { targetPages: 8, includeListening: false, omitCover: true,
      coverGapsPt: null, breakSlotIds: [], allowSplitOptionBank: false } },
  })
  const references = figureReferences ?? syntheticReviewReferences(projection)
  assert(references, 'expected the synthetic answer PDF or figure references')
  if (!figureReferences && process.argv.includes('--v2-references')) {
    references.schemaVersion = 'source-references-v2'
    // The current sealed answer fixture contains scoring prose (the old
    // two-page fixture had none). v2 stores that same prose as ordered blocks.
    for (const group of references.groups) for (const entry of group.scoring.entries) {
      const paragraphs = structuredClone(entry.paragraphs)
      entry.blocks = entry.paragraphs.map(paragraph => ({ kind: 'paragraph', paragraph }))
      delete entry.paragraphs
      assert.deepEqual(entry.blocks.map(block => block.paragraph), paragraphs,
        'v2 fixture conversion preserves every scoring paragraph and source locator')
    }
  }
  // BUB-493: the current producer stores v3 figure PNGs beside the sidecar by
  // SHA; the v4 run keeps the historical embedded form (read-only compatibility).
  // The v3 run seals an embedded base revision first (finalize serialization of
  // the producers before BUB-493), then repairs and publishes it detached.
  const detachedFigures = Boolean(figureReferences) && !scoringFigures
  if (detachedFigures) writeFileSync(path.join(source, SOURCE_REFERENCES_FILE), `${stableStringify(references)}\n`)
  else json(path.join(source, SOURCE_REFERENCES_FILE), references)
  const questionId = 'question:listening:20'
  const grammarAnswer = projection.materialization.answers.find(answer => answer.canonicalNumber === 56)
  const grammarCorrection = { questionId: grammarAnswer.questionId, officialAnswer: grammarAnswer.value,
    correctedAnswer: 'had written', reason: '合成语法填空更正依据' }
  const correctionPath = path.join(source, ANSWER_CORRECTIONS_FILE)
  const uncorrectedInputs = productInputDigest(source, reviewBundleFilePaths(source))
  const declaration = {
    paperId: projection.paperId, sourceDigest: sha256(projection.sourceInput.materializationBytes),
    corrections: [{ questionId, officialAnswer: 'A', correctedAnswer: 'B', reason: '合成听力证据 01:20' },
      grammarCorrection],
  }
  for (const [change, message] of [[{ officialAnswer: 'wrong original' }, /封存抄录不符/u],
    [{ correctedAnswer: ' ' }, /缺少题目、答案或依据/u],
    [{ reason: ' ' }, /缺少题目、答案或依据/u]]) {
    json(correctionPath, { ...declaration, corrections: [{ ...grammarCorrection, ...change }] })
    assert.throws(() => buildNck1ReviewProjection(source), message)
  }
  for (const [change, message] of [[{ officialAnswer: 'C' }, /封存抄录不符/u],
    [{ correctedAnswer: 'D' }, /不属于本题选项/u]]) {
    json(correctionPath, { ...declaration, corrections: [{ ...declaration.corrections[0], ...change }] })
    assert.throws(() => buildNck1ReviewProjection(source), message)
  }
  json(correctionPath, { ...declaration, corrections: [...declaration.corrections, ...declaration.corrections] })
  assert.throws(() => buildNck1ReviewProjection(source), /重复声明/u)
  json(correctionPath, declaration)
  assert.throws(() => buildNck1ReviewProjection(source), /question:listening:20 official answer disagrees/u)
  const listeningPath = path.join(source, 'analysis-listening.json')
  const listening = readJson(listeningPath)
  listening.questions[questionId].officialAnswer = 'B'
  listening.questions[questionId].reasonZh = '录音中的信息与选项 B 一致。'
  json(listeningPath, listening)
  const grammarPath = path.join(source, 'analysis-grammar.json')
  const grammar = readJson(grammarPath)
  const grammarGroup = projection.materialization.groups.find(group => group.family === 'grammar-fill')
  const effectiveAnswers = new Map(projection.materialization.answers.map(answer => [answer.questionId, answer.value]))
  effectiveAnswers.set(grammarAnswer.questionId, grammarCorrection.correctedAnswer)
  Object.assign(grammar.groups[grammarGroup.groupId],
    buildObjectiveTeachingFixture(objectiveFixtureGroup(grammarGroup, effectiveAnswers)))
  grammar.blanks[grammarAnswer.questionId].answer = grammarCorrection.correctedAnswer
  json(grammarPath, grammar)
  projection = buildNck1ReviewProjection(source)
  assert.equal(projection.paperAsset.answerKey.answers[questionId].answer, 'B')
  assert.equal(projection.paperAsset.answerKey.answers[grammarAnswer.questionId].answer, grammarCorrection.correctedAnswer)
  assert.equal(projection.compilation.artifacts.sourceCapture.assertions.find(item => item.questionId === questionId).answer, 'A')
  assert.notEqual(productInputDigest(source, reviewBundleFilePaths(source)), uncorrectedInputs)
  const withdrawalRoutes = createImportReviewRoutes({ getStore: () => ({
    paperDetail: () => ({ revisions: [2, 1].map(revisionNumber => ({
      id: `r${revisionNumber}`, revisionNumber, reviewKind: 'candidate', finalizedAt: true,
      manifest: { files: revisionNumber === 1 ? [{ path: ANSWER_CORRECTIONS_FILE }] : [] },
    })) }),
    verifiedFileForRead: () => ({ filePath: correctionPath }),
    productPreviewForRevisionAsync: async id => {
      assert.equal(id, 'r2')
      return { preview: { paperAsset: { answerKey: { answers: {
        [questionId]: { answer: 'C' },
        [grammarAnswer.questionId]: { answer: grammarAnswer.value },
      } } } } }
    },
  }) })
  async function reviewCorrections(revisionId) {
    let result
    await runRoutes(withdrawalRoutes, {
      request: { method: 'GET' }, response: {},
      url: new URL(`/api/import-reviews/papers/${projection.paperId}/revisions/${revisionId}/answer-corrections`, 'https://fixture.test'),
      context: { session: { role: 'owner' }, sendJson: (_response, status, data) => { result = { status, data } } },
    })
    assert.equal(result.status, 200)
    return result.data.corrections
  }
  assert.deepEqual((await reviewCorrections('r1'))[1], {
    questionId: grammarAnswer.questionId, label: grammarAnswer.questionId, from: grammarAnswer.value,
    to: grammarCorrection.correctedAnswer, reason: grammarCorrection.reason, withdrawn: false,
  })
  assert.deepEqual(await reviewCorrections('r2'), [
    { questionId, label: '听力 20', from: 'B', to: 'C', reason: '合成听力证据 01:20', withdrawn: true },
    { questionId: grammarAnswer.questionId, label: grammarAnswer.questionId, from: grammarCorrection.correctedAnswer,
      to: grammarAnswer.value, reason: grammarCorrection.reason, withdrawn: true },
  ])
  // BUB-378 pruned an older revision's files: the newer revision's corrections still read.
  const prunedError = () => Object.assign(new Error('pruned'), { code: 'IMPORT_REVIEW_REVISION_PRUNED', status: 410 })
  const prunedRoutes = createImportReviewRoutes({ getStore: () => ({
    paperDetail: () => ({ revisions: [2, 1].map(revisionNumber => ({
      id: `r${revisionNumber}`, revisionNumber, reviewKind: 'candidate', finalizedAt: true,
      manifest: { files: [{ path: ANSWER_CORRECTIONS_FILE }] },
    })) }),
    verifiedFileForRead: id => { if (id === 'r1') throw prunedError(); return { filePath: correctionPath } },
    productPreviewForRevisionAsync: async () => { throw new Error('no withdrawn corrections to price') },
  }) })
  let prunedResult
  await runRoutes(prunedRoutes, {
    request: { method: 'GET' }, response: {},
    url: new URL(`/api/import-reviews/papers/${projection.paperId}/revisions/r2/answer-corrections`, 'https://fixture.test'),
    context: { session: { role: 'owner' }, sendJson: (_response, status, data) => { prunedResult = { status, data } } },
  })
  assert.equal(prunedResult.status, 200, JSON.stringify(prunedResult))
  assert.deepEqual(prunedResult.data.corrections.map(item => [item.questionId, item.withdrawn]),
    [[questionId, false], [grammarAnswer.questionId, false]])
  await runRoutes(prunedRoutes, {
    request: { method: 'GET' }, response: {},
    url: new URL(`/api/import-reviews/papers/${projection.paperId}/revisions/r1/answer-corrections`, 'https://fixture.test'),
    context: { session: { role: 'owner' }, sendJson: (_response, status, data) => { prunedResult = { status, data } } },
  }).catch(error => { prunedResult = { status: error.status } })
  assert.equal(prunedResult.status, 410, JSON.stringify(prunedResult))
  const evidence = {
    groups: [], evidence: [],
  }
  const enrichContext = {
    paperId: projection.paperId, baseRev: 'fixture', bundle: source, files: [],
    readBase: async () => evidence,
  }
  const draftListening = await listeningAnalysisEnricher.run(enrichContext, { reason: '' })
  const listeningRequest = listeningAnalysisEnricher.agentRequest(enrichContext, draftListening)
  assert.equal(listeningRequest.authoritativeAnswers[questionId], 'B')

  const segment = projection.materialization.listening.transcript[0]
  const words = segment.text.split(/\s+/u)
  const windowPath = 'synthetic-asr.json'
  const playback = { startSeconds: 0, endSeconds: words.length * 2 }
  evidence.groups.push({ segmentId: segment.segmentId, playback, occurrences: [
    { startSeconds: 0, endSeconds: words.length },
    { startSeconds: words.length, endSeconds: playback.endSeconds },
  ] })
  evidence.evidence.push({ kind: 'asr_window', path: windowPath, settings: { engine: 'whisper' } })
  const window = { startSeconds: 0, endSeconds: playback.endSeconds, segments: [{
    words: [...words, ...words].map((word, index) => ({ word, start: index + 0.1, end: index + 0.8 })),
  }] }
  const materializationPath = projection.manifest.materializationPath
  const inputs = new Map([
    [materializationPath, readJson(path.join(source, materializationPath))],
    ['analysis-listening.json', listening], [ANSWER_CORRECTIONS_FILE, declaration],
    [LISTENING_REVIEW_FILE, evidence], [windowPath, window],
  ])
  let mergedListening
  const sentenceContext = { ...enrichContext,
    files: [...inputs.keys()].map(file => ({ path: file, ...(file === materializationPath
      ? { role: 'materialization', sha256: declaration.sourceDigest } : {}) })),
    readBase: async file => inputs.get(file),
    writeJson: (_file, value) => { mergedListening = value },
  }
  const sentencePlan = await listeningSentencesEnricher.plan(sentenceContext)
  assert.equal(sentencePlan.state, 'ok', sentencePlan.reason)
  const sentenceResult = listeningSentencesEnricher.run(sentenceContext, sentencePlan)
  const sentenceRequest = listeningSentencesEnricher.agentRequest(sentenceContext, sentenceResult)
  listeningSentencesEnricher.mergeAgentResponse(sentenceContext, sentenceResult, sentenceRequest,
    { ...sentenceRequest, sentences: sentenceRequest.sentences.map(sentence => ({ ...sentence, zh: '合成译文' })) })
  assert.equal(mergedListening.questions[questionId].officialAnswer, 'B')
  assert(mergedListening.materials[segment.segmentId].sentences.length)
  pass('sealed official A remains enforceable, while teacher data and admitted listening analysis use B')

  mkdirSync(path.join(source, 'products'))
  const products = { schemaVersion: 'paper-pdf-products-v1',
    paperId: projection.paperId, paperName: projection.paperName,
    examDate: { year: 2026, month: 10 }, inputDigest: productInputDigest(source, reviewBundleFilePaths(source)), files: [] }
  for (const [index, file] of manifestProductFiles(products).entries()) {
    const pageCount = [12, 10, 8, 2][index]
    const bytes = productPdfBytes(pageCount, file.path)
    writeFileSync(path.join(source, file.path), bytes)
    products.files.push({ ...file, pageCount, sha256: sha256(bytes), byteLength: bytes.length })
  }
  json(path.join(source, 'products/manifest-v1.json'), products)
  projection = buildNck1ReviewProjection(source)
  if (figureReferences) {
    assert.match(buildAnswerOnlyHtml({ ...projection, includeScoring: scoringFigures, sourceDocuments: projection.sourceInput.documents }),
      /data-reference-figure=/u)
    assert.equal(projection.materialization.media.length, 0)
    assert(!JSON.stringify(projection.materialization.sourceCoverage).includes('answers:figure'))
    assert(!JSON.stringify(projection.compilation.artifacts.canonicalPaper).includes('figure:smile'))
    pass(`${references.schemaVersion} PNG stays outside materialization/Canonical media and appears in answerOnly`)
  }
  let files = reviewBundleFilePaths(source).map(file => {
    const bytes = readFileSync(path.join(source, file.path))
    return { ...file, sha256: sha256(bytes), byteLength: bytes.length }
  })
  let manifest = { schemaVersion: 'web-import-review-bundle-v1', paperId: projection.paperId,
    paperName: projection.paperName, sourceDigest: projection.sourceDigest,
    candidateDigest: projection.candidateDigest, visibleStructureDigest: projection.visibleStructureDigest,
    analysisDigest: projection.analysisDigest, producerBuildId: 'fixture', files }
  manifest.bundleDigest = reviewBundleDigest(manifest)
  // Recompute every uploaded digest, as an attacker can on first admission.
  // A newly valid bundle is not evidence that v17 references were ever sealed.
  const firstAdmission = createImportReviewStore({
    dbPath: path.join(root, 'first-admission.sqlite'), filesRoot: path.join(root, 'first-admission-files'),
    rendererBuildId: 'first-admission-regression',
  })
  await firstAdmission.ready()
  assert.equal(references.producerVersion, OCR_SOURCE_REFERENCES_PRODUCER_VERSION)
  const futureProducerVersion = OCR_SOURCE_REFERENCES_PRODUCER_VERSION.replace(/v(\d+)$/u,
    (_, version) => `v${Number(version) + 1}`)
  const admissionAttempt = producerVersion => {
    const changed = structuredClone(references)
    if (producerVersion === undefined) delete changed.producerVersion
    else changed.producerVersion = producerVersion
    const bytes = Buffer.from(JSON.stringify(changed))
    const changedFiles = files.map(file => file.path === SOURCE_REFERENCES_FILE
      ? { ...file, sha256: sha256(bytes), byteLength: bytes.length } : file)
    const changedManifest = { ...manifest, files: changedFiles }
    changedManifest.bundleDigest = reviewBundleDigest(changedManifest)
    const draft = firstAdmission.createRevision(changedManifest).revision
    for (const file of changedFiles) {
      const { destination } = firstAdmission.fileForUpload(draft.id, file.path)
      mkdirSync(path.dirname(destination), { recursive: true })
      writeFileSync(destination, file.path === SOURCE_REFERENCES_FILE ? bytes : readFileSync(path.join(source, file.path)))
      firstAdmission.completeFileUpload(draft.id, file.path, file)
    }
    return draft
  }
  for (const producerVersion of [undefined, 'ocr-source-references-producer-v16',
    'ocr-source-references-producer-v999', futureProducerVersion, null]) {
    const draft = admissionAttempt(producerVersion)
    assert.throws(() => firstAdmission.finalizeRevision(draft.id), { code: 'SOURCE_REFERENCES_PRODUCER_VERSION_INVALID' })
    assert.equal(firstAdmission.getRevision(draft.id).finalizedAt, null)
  }
  pass('first finalize rejects missing, unsupported, future and null producer versions before any seal, even with recomputed bundle digests')
  // A supported historical producer is admitted under its own rules: the
  // pre-OCR v58 fixture derives its original Candidate authority from the
  // admitted sidecar binding, and first finalize keeps every committed byte.
  {
    const historicalParent = path.join(root, 'historical-fixture')
    const { reviewRoot: historical } = makeReviewRoot(historicalParent, 'paper-review-publication-historical', undefined, { historicalSource: true, listening: false })
    rmSync(path.join(historical, 'materialization/nck1-ocr-source-evidence-v1.json'), { force: true })
    rmSync(path.join(historical, 'materialization/nck1-ocr-source-confirmation-v1.json'), { force: true })
    const loaded = loadNck1ReviewSource(historical)
    const imported = importCanonicalCandidate(loaded.sourceInput, undefined, {
      materializationAuthorityRef: nck1MaterializationHistoricalAuthorityRef58,
    })
    assert.deepEqual(imported.issues, [])
    const previous = imported.candidate
    const historicalReferences = syntheticReviewReferences({
      materialization: loaded.materialization,
      sourceInput: loaded.sourceInput,
      sourceDigest: previous.source.sha256,
      candidateDigest: previous.candidateDigest,
    })
    historicalReferences.producerVersion = 'ocr-source-references-producer-v18'
    json(path.join(historical, SOURCE_REFERENCES_FILE), historicalReferences)
    const historicalFiles = reviewBundleFilePaths(historical).map(file => ({
      ...file, sha256: sha256(readFileSync(path.join(historical, file.path))), byteLength: readFileSync(path.join(historical, file.path)).byteLength,
    }))
    const historicalManifest = { schemaVersion: 'web-import-review-bundle-v1', paperId: loaded.materialization.paperId,
      paperName: '2026 Contract Mock', sourceDigest: previous.source.sha256,
      candidateDigest: previous.candidateDigest, producerBuildId: 'historical-v18-fixture', files: historicalFiles }
    const historicalProjection = buildNck1ReviewProjection(historical)
    historicalManifest.visibleStructureDigest = historicalProjection.visibleStructureDigest
    historicalManifest.analysisDigest = historicalProjection.analysisDigest
    historicalManifest.bundleDigest = reviewBundleDigest(historicalManifest)
    const historicalStore = createImportReviewStore({
      dbPath: path.join(root, 'first-admission-historical.sqlite'),
      filesRoot: path.join(root, 'first-admission-historical-files'),
      rendererBuildId: 'first-admission-historical',
    })
    await historicalStore.ready()
    const draft = historicalStore.createRevision(historicalManifest).revision
    for (const file of historicalFiles) {
      const { destination } = historicalStore.fileForUpload(draft.id, file.path)
      mkdirSync(path.dirname(destination), { recursive: true })
      writeFileSync(destination, readFileSync(path.join(historical, file.path)))
      historicalStore.completeFileUpload(draft.id, file.path, file)
    }
    historicalStore.finalizeRevision(draft.id)
    assert(historicalStore.getRevision(draft.id).finalizedAt)
    pass('first finalize admits a supported historical producer and re-derives its original Candidate authority')
  }
  const reviewDb = path.join(root, 'review.sqlite')
  const store = createImportReviewStore({ dbPath: reviewDb, filesRoot: path.join(root, 'revisions'),
    rendererBuildId: 'publication-fixture-renderer' })
  await store.ready()
  if (detachedFigures) {
    // BUB-493 end to end: a sealed base whose sidecar embeds PNG base64, a
    // repair that rewrites the sidecar, rest beside it, refreeze, finalize
    // through the base receipt, approve and publish (asserted further below).
    const base = store.createRevision(manifest).revision
    for (const file of files) {
      const { destination } = store.fileForUpload(base.id, file.path)
      mkdirSync(path.dirname(destination), { recursive: true })
      writeFileSync(destination, readFileSync(path.join(source, file.path)))
      store.completeFileUpload(base.id, file.path, file)
    }
    store.finalizeRevision(base.id)
    assert(store.getRevision(base.id).finalizedAt)
    const sealedReferences = readFileSync(path.join(source, SOURCE_REFERENCES_FILE))
    assert(sealedReferences.includes('"base64"'), 'the sealed base embeds its figure PNGs')
    // The restored base is the default retained set: an unchanged sidecar stays embedded.
    const retained = Object.fromEntries(base.manifest.files.map(file => [file.path, file.sha256]))
    assert.deepEqual(restSourceReferenceFigures(source, retained), { changed: false, files: [] })
    const referencesDescriptor = base.manifest.files.find(file => file.path === SOURCE_REFERENCES_FILE)
    assert.deepEqual(storageAuditIssues(referencesDescriptor, sealedReferences, retained), [])
    // A repair tool rewrites the same content in another serialization.
    writeFileSync(path.join(source, SOURCE_REFERENCES_FILE), `${JSON.stringify(references, null, 2)}\n`)
    const rested = restSourceReferenceFigures(source, retained)
    assert.equal(rested.changed, true)
    assert.equal(rested.files.length, sourceReferenceFigures(references).length)
    const detachedBytes = readFileSync(path.join(source, SOURCE_REFERENCES_FILE))
    assert(!detachedBytes.includes('"base64"'))
    assert.deepEqual(storageAuditIssues(referencesDescriptor, detachedBytes), [])
    // Figure files are new print inputs: the repair refreezes the PDFs' input digest.
    const productManifest = readJson(path.join(source, 'products/manifest-v1.json'))
    productManifest.inputDigest = productInputDigest(source, reviewBundleFilePaths(source))
    json(path.join(source, 'products/manifest-v1.json'), productManifest)
    projection = buildNck1ReviewProjection(source)
    files = reviewBundleFilePaths(source).map(file => {
      const bytes = readFileSync(path.join(source, file.path))
      return { ...file, sha256: sha256(bytes), byteLength: bytes.length }
    })
    assert(files.some(file => file.role === 'source_reference_figure'))
    manifest = { ...manifest, files, expectedBaseRevisionId: base.id }
    delete manifest.bundleDigest
    manifest.bundleDigest = reviewBundleDigest(manifest)
    pass('v3 repair of an embedded sealed base rests figures beside the sidecar and keeps unchanged files retained')
    // The blocked papers' case: a historical unversioned v3 seal that full
    // admission now rejects. After the repair rests its figures, only the
    // base receipt (hydrated bytes equal to the sealed bytes) admits it.
    const unversioned = structuredClone(references)
    delete unversioned.producerVersion
    const sealedDir = path.join(root, 'strict-replay/sealed'), repairDir = path.join(root, 'strict-replay/repair')
    cpSync(source, sealedDir, { recursive: true })
    rmSync(path.join(sealedDir, 'source-references'), { recursive: true, force: true })
    writeFileSync(path.join(sealedDir, SOURCE_REFERENCES_FILE), `${stableStringify(unversioned)}\n`)
    const rebindProducts = (dir, list) => {
      const products = readJson(path.join(dir, 'products/manifest-v1.json'))
      products.inputDigest = productInputDigest(dir, list)
      json(path.join(dir, 'products/manifest-v1.json'), products)
    }
    const hashed = (dir, list) => list.map(file => {
      const bytes = readFileSync(path.join(dir, file.path))
      return { ...file, sha256: sha256(bytes), byteLength: bytes.length }
    })
    const sealed = (list, extra) => {
      const value = { ...list, ...extra }
      delete value.bundleDigest
      value.bundleDigest = reviewBundleDigest(value)
      return value
    }
    rebindProducts(sealedDir, base.manifest.files)
    const sealedManifest = sealed(base.manifest, { files: hashed(sealedDir, base.manifest.files) })
    const sealedRevision = { ...sealedManifest, manifest: sealedManifest, id: 'rev-sealed-unversioned-v3',
      state: 'changes_requested', reviewKind: 'candidate', finalizedAt: '2026-08-28T00:00:00.000Z' }
    cpSync(sealedDir, repairDir, { recursive: true })
    writeFileSync(path.join(repairDir, SOURCE_REFERENCES_FILE), `${JSON.stringify(unversioned, null, 2)}\n`)
    assert.equal(restSourceReferenceFigures(repairDir, Object.fromEntries(sealedManifest.files
      .map(file => [file.path, file.sha256]))).changed, true)
    rebindProducts(repairDir, files)
    const repairManifest = sealed(manifest, { files: hashed(repairDir, files), expectedBaseRevisionId: sealedRevision.id })
    const finalizeRepair = () => finalizeProjection(repairDir, { ...repairManifest, manifest: repairManifest,
      id: 'rev-strict-repair', state: 'uploading', reviewKind: 'candidate', finalizedAt: null },
    { evidenceBase: { revision: sealedRevision, directory: sealedDir } })
    assert.throws(() => buildNck1ReviewProjection(repairDir), { code: 'SOURCE_REFERENCES_PRODUCER_VERSION_INVALID' },
      'full admission still rejects the unversioned sidecar')
    const replayed = finalizeRepair()
    assert.deepEqual(Object.keys(replayed.sourceReferenceFigureFiles).sort(), rested.files.sort())
    const figureFile = path.join(repairDir, rested.files[0])
    const figureBytes = readFileSync(figureFile)
    const tampered = Buffer.from(figureBytes)
    tampered[tampered.length - 1] ^= 1
    writeFileSync(figureFile, tampered)
    assert.throws(finalizeRepair, { code: 'SOURCE_REFERENCES_FIGURE_PNG_INVALID' }, 'a changed figure cannot replay')
    rmSync(figureFile)
    assert.throws(finalizeRepair, { code: 'SOURCE_REFERENCES_FIGURE_FILE_MISSING' }, 'a missing figure cannot replay')
    writeFileSync(figureFile, figureBytes)
    // Changed content no longer rebuilds the sealed bytes: full admission decides.
    const repairedPath = path.join(repairDir, SOURCE_REFERENCES_FILE)
    const repairedBytes = readFileSync(repairedPath)
    const edited = JSON.parse(repairedBytes)
    edited.groups[0].essays.entries[0].sourceLabel = `${edited.groups[0].essays.entries[0].sourceLabel ?? ''}·`
    writeFileSync(repairedPath, `${stableStringify(edited)}\n`)
    assert.throws(finalizeRepair, { code: 'SOURCE_REFERENCES_PRODUCER_VERSION_INVALID' },
      'an edited detached sidecar cannot borrow the receipt')
    writeFileSync(repairedPath, repairedBytes)
    assert.deepEqual(Object.keys(finalizeRepair().sourceReferenceFigureFiles).sort(), rested.files.sort())
    pass('v3 unversioned embedded seal replays only through its receipt after figures rest beside the sidecar')
  }
  const revision = store.createRevision(manifest).revision
  for (const file of files) {
    const { destination } = store.fileForUpload(revision.id, file.path)
    mkdirSync(path.dirname(destination), { recursive: true })
    writeFileSync(destination, readFileSync(path.join(source, file.path)))
    store.completeFileUpload(revision.id, file.path, file)
  }
  store.finalizeRevision(revision.id)
  const approval = store.approveRevision(projection.paperId, revision.id, { bundleDigest: revision.bundleDigest }, 'fixture-owner')
  const dbRun = callback => {
    const db = new DatabaseSync(reviewDb)
    try { return callback(db) } finally { db.close() }
  }
  const subject = dbRun(db => JSON.parse(db.prepare('SELECT subject_json FROM review_subject WHERE revision_id=?').get(revision.id).subject_json))
  assert.equal(Object.keys(subject.components.consumer.analysisSidecars).length, 6)
  assert.equal(subject.components.products.files.length, 4)
  const blobStore = createBlobStore({ rootDir: path.join(root, 'blobs') })
  const fileStorage = await archiveReviewFiles({ rootDir: source, manifest, blobStore })
  const canonicalRequest = materializeNck1CanonicalRequest(projection.sourceInput, {
    schemaVersion: 'teacher-confirmation-v1', candidateDigest: projection.candidateDigest,
    sourceDigest: projection.sourceDigest, confirmed: true,
  }).request
  const bankPath = path.join(root, 'bank.sqlite')
  const openDatabase = () => new DatabaseSync(bankPath)
  {
    const db = openDatabase()
    db.exec(readFileSync(new URL('../data/sql/schema.sql', import.meta.url), 'utf8'))
    db.close()
  }
  function publish(label, mutate = null) {
    const db = openDatabase()
    try {
      return publishUniversalNck1Import({ reviewRootDir: source, approvedManifest: manifest,
        approvedIdentity: approval, approvedReviewSubject: subject, fileStorage,
        canonicalRequest, db, paperAssetsDir: path.join(root, label),
        withPreparedReviewSubject(snapshot, write) {
          if (mutate) {
            const before = JSON.stringify(snapshot)
            mutate(snapshot)
            assert.notEqual(JSON.stringify(snapshot), before, 'counterexample must really alter the actual writer snapshot')
          }
          return write()
        },
      })
    } finally { db.close() }
  }
  const rejected = (label, mutate, reason = 'SUBJECT_CHANGED') => {
    const bankRows = () => {
      const db = openDatabase()
      try {
        return Object.fromEntries(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
          .all().map(({ name }) => [name, db.prepare(`SELECT COUNT(*) AS n FROM "${name.replaceAll('"', '""')}"`).get().n])
          .filter(([, count]) => count > 0))
      } finally { db.close() }
    }
    const beforeBank = bankRows()
    let mutated = false
    assert.throws(() => publish(label, snapshot => { mutate(snapshot); mutated = true }), error => {
      assert.equal(error.reasonCode, reason, JSON.stringify({ code: error.code, reason: error.reasonCode, differences: error.differences }))
      return true
    })
    assert.equal(mutated, true, 'the rejection must follow the deliberate mutation, not a failing normal preflight')
    assert.deepEqual(bankRows(), beforeBank, 'rejection must not insert any formal bank rows')
    assert.equal(existsSync(path.join(root, label)), false, 'rejection must precede staging, journal and version writes')
    assert.equal(dbRun(db => db.prepare('SELECT COUNT(*) AS n FROM review_subject').get().n), detachedFigures ? 2 : 1)
    assert.deepEqual(store.getRevision(revision.id).approval, approval, 'rejected writes retain the original approval')
    pass(label)
  }
  if (figureReferences) {
    const mutateReferences = change => ({ packageData }) => {
      const references = JSON.parse(Buffer.from(packageData.sourceReferencesBytes).toString('utf8'))
      change(scoringFigures ? references.groups[0].scoring.entries[0] : references.groups[0].essays.entries[0])
      packageData.sourceReferencesBytes = Buffer.from(JSON.stringify(references))
    }
    if (detachedFigures) rejected('v3 approved figure file bytes cannot change', ({ packageData }) => {
      packageData.sourceReferenceFigureFiles = Object.fromEntries(Object.entries(packageData.sourceReferenceFigureFiles)
        .map(([file, bytes]) => { const changed = Buffer.from(bytes); changed[changed.length - 1] ^= 1; return [file, changed] }))
    }, 'PUBLICATION_OUTPUT_DESCRIPTOR_MISMATCH')
    else rejected(`${scoringFigures ? 'v4' : 'v3'} approved PNG bytes cannot change`, mutateReferences(entry => {
      const raster = (scoringFigures ? entry.blocks.find(block => block.kind === 'figure') : entry.figures[0]).raster
      const bytes = Buffer.from(raster.base64, 'base64')
      bytes[bytes.length - 1] ^= 1
      raster.base64 = bytes.toString('base64')
      raster.sha256 = sha256(bytes)
    }))
    rejected(`${scoringFigures ? 'v4' : 'v3'} approved crop cannot change`, mutateReferences(entry => {
      (scoringFigures ? entry.blocks.find(block => block.kind === 'figure') : entry.figures[0]).source.locator.region.x -= 0.01
    }))
    rejected(`${scoringFigures ? 'v4' : 'v3'} approved anchor cannot change`, mutateReferences(entry => {
      if (scoringFigures) entry.blocks.reverse()
      else entry.figures[0].afterParagraphId = entry.paragraphs[1].paragraphId
    }))
    rejected(`${scoringFigures ? 'v4' : 'v3'} approved figure cannot be deleted`, mutateReferences(entry => {
      if (scoringFigures) entry.blocks = entry.blocks.filter(block => block.kind !== 'figure')
      else delete entry.figures
    }), detachedFigures ? 'UNDECLARED_PUBLICATION_OUTPUT' : undefined)
  }
  if (!process.argv.includes('--references-only') || scoringFigures) {
  rejected('preview unchanged but actual admission consumer changes a question', ({ admission }) => {
    const selection = admission.consumers.screen.selections.find(item => item.familyContractId === 'reading')
    assert.equal(changeText(selection.projectedOccurrences[0].questions[0].stem), true)
  })
  rejected('actual writer adds an unmapped display field', ({ packageData }) => {
    packageData.unmappedDisplay = 'unreviewed'
  }, 'UNSUPPORTED_PUBLICATION_MAPPING')
  rejected('actual formal compilation changes a question independently of preview and consumers', ({ admission }) => {
    const group = admission.compilation.artifacts.canonicalPaper.questionGroups.find(item => item.contractRef.familyContractId === 'reading')
    assert.equal(changeText(group.variant.questions[0].stem), true)
    // Maintain the Canonical Group's own integrity envelope, so the public
    // projector must inspect the altered meaning rather than reject bad hashes.
    const { sourceMap, sourceFingerprint, semanticDigest, ...meaning } = group
    group.semanticDigest = digestJson(meaning)
  })
  rejected('actual persisted publication report changes the approval receipt', ({ publishReport }) => {
    publishReport.pdfProducts = { ...publishReport.pdfProducts, approvalId: 'another-approval' }
  }, 'UNSUPPORTED_PUBLICATION_MAPPING')
  rejected('frozen PDF snapshot is replaced after preflight', ({ packageData }) => {
    packageData.frozenProducts.bytes['products/economy8.pdf'] = Buffer.from('%PDF-replaced')
  })
  rejected('actual pagination plan changes after Review', ({ packageData }) => {
    packageData.paginationPlan.editions.friendly8.allowSplitOptionBank = true
  })
  rejected('actual pagination binding changes its canonical source', ({ packageData }) => {
    packageData.paginationPlanBinding.canonicalSourceDigest = sha256('different canonical source')
  }, 'UNSUPPORTED_PUBLICATION_MAPPING')
  rejected('source identity receipt cannot be widened', ({ packageData }) => {
    packageData.sourceReferenceApproval.approvalId = 'another-approval'
  }, 'UNSUPPORTED_PUBLICATION_MAPPING')
  rejected('storage inventory cannot omit frozen bytes', ({ packageData }) => {
    packageData.fileStorage = structuredClone(packageData.fileStorage)
    delete packageData.fileStorage.files['products/economy8.pdf']
  }, 'UNSUPPORTED_PUBLICATION_MAPPING')
  rejected('Astra sourceEvidence cannot overwrite the reviewed answer key', ({ admission, packageData }) => {
    admission.sealed.sourceEvidence['answer-key.json'] = Buffer.from(JSON.stringify({
      ...packageData.answerKey, answers: { unreviewed: 'B' },
    }))
  }, 'PUBLICATION_OUTPUT_PATH_CONFLICT')
  rejected('sealed collections cannot share a path', ({ admission }) => {
    const [file, bytes] = Object.entries(admission.sealed.artifacts)[0]
    admission.sealed.sourceEvidence[file] = Buffer.from(bytes)
  }, 'PUBLICATION_OUTPUT_PATH_CONFLICT')
  rejected('sealed artifacts cannot add an undeclared output', ({ admission }) => {
    admission.sealed.artifacts['canonical/unreviewed.json'] = Buffer.from('{}')
  }, 'UNDECLARED_PUBLICATION_OUTPUT')
  rejected('source evidence cannot add an undeclared output', ({ admission }) => {
    admission.sealed.sourceEvidence['source-evidence/unreviewed.bin'] = Buffer.from('unreviewed')
  }, 'UNDECLARED_PUBLICATION_OUTPUT')
  rejected('playback derivatives cannot add an undeclared output', ({ admission }) => {
    admission.sealed.playbackDerivatives['listening/unreviewed.json'] = Buffer.from('{}')
  }, 'UNDECLARED_PUBLICATION_OUTPUT')
  rejected('sealed artifact bytes must match their descriptor', ({ admission }) => {
    admission.sealed.artifacts[Object.keys(admission.sealed.artifacts)[0]] = Buffer.from('{}')
  }, 'PUBLICATION_OUTPUT_DESCRIPTOR_MISMATCH')
  rejected('declared source evidence cannot be omitted', ({ admission }) => {
    delete admission.sealed.sourceEvidence[Object.keys(admission.sealed.sourceEvidence)[0]]
  }, 'MISSING_PUBLICATION_OUTPUT')
  }
  if (!process.argv.includes('--references-only')) {
    // Revalidate real writer inputs against an owned prepared snapshot, after
    // the first prepared check has already completed. No replacement "SHA" is
    // trusted; frozen wrappers still have mutable TypedArray backing.
    const mutations = [
      ['source backing under frozen shell', (input, inventory) => {
        Object.freeze(input.canonicalPublication)
        input.canonicalPublication.sourceAsset[0] ^= 1
      }],
      ['inventory backing under frozen shell', (_input, inventory) => {
        Object.freeze(inventory); Object.freeze(inventory.files[0])
        inventory.files[0].bytes[0] ^= 1
      }],
      ['path', (_input, inventory) => { inventory.files[0].path += '.changed' }],
      ['source', (_input, inventory) => { inventory.files[0].source = 'changed' }],
      ['SHA', (_input, inventory) => { inventory.files[0].sha256 = sha256('changed') }],
      ['length', (_input, inventory) => { inventory.files[0].byteLength++ }],
      ['missing snapshot item', (_input, inventory) => { inventory.files.pop() }],
      ['extra snapshot item', (_input, inventory) => { inventory.files.push(inventory.files[0]) }],
      ['source descriptor', input => { input.canonicalPublication.manifest.artifacts[0].byteLength++ }],
      ['missing source item', input => { delete input.canonicalPublication.artifacts[Object.keys(input.canonicalPublication.artifacts)[0]] }],
      ['extra source item', input => { input.canonicalPublication.artifacts['canonical/extra.json'] = Buffer.from('{}') }],
    ]
    for (const [label, mutate] of mutations) {
      const sentinel = new Error('writer-only rejection verified')
      assert.throws(() => publish(`writer-recheck-${label}`, snapshot => {
        const input = {
          packageData: snapshot.packageData, version: snapshot.version,
          canonicalPublication: snapshot.admission.sealed,
          publishReport: snapshot.publishReport, validationReport: snapshot.validationReport,
        }
        const inventory = buildPaperImportOutputInventory(input)
        mutate(input, inventory)
        const paperAssetsDir = path.join(root, `writer-direct-${label}`)
        assert.throws(() => writePaperImportVersion({ ...input, outputInventory: inventory, paperAssetsDir }),
          error => error.code === 'PAPER_IMPORT_OUTPUT_REJECTED')
        assert.equal(existsSync(paperAssetsDir), false)
        throw sentinel
      }), error => error === sentinel)
      pass(`writer rechecks ${label} before staging`)
    }
  }
  const published = publish('normal-envelope')
  assert.equal(published.ok, true)
  assert.equal(published.publish.assetVersion, 1)
  assert.deepEqual(published.publish.answerCorrections, {
    declaration, approvalId: approval.approvalId, revisionId: approval.revisionId, bundleDigest: approval.bundleDigest,
    approvedBy: approval.approvedBy, approvedAt: approval.approvedAt,
  })
  const officialKey = readJson(path.join(root, 'normal-envelope', projection.paperId, 'versions/v1/answer-key.json'))
  assert.equal(officialKey.answers[questionId].answer, 'A')
  assert.equal(officialKey.answers[grammarAnswer.questionId].answer, grammarAnswer.value)
  const second = publish('normal-envelope')
  assert.equal(second.ok, true)
  assert.equal(second.publish.assetVersion, 2)
  // BUB-527: unchanged large files of version 2 are the files of version 1, read-only.
  const versionsDir = path.join(root, 'normal-envelope', projection.paperId, 'versions')
  const shared = outputFiles(path.join(versionsDir, 'v2')).filter(file => existsSync(path.join(versionsDir, 'v1', file))
    && statSync(path.join(versionsDir, 'v2', file)).size >= SHARED_FILE_MIN_BYTES
    && readFileSync(path.join(versionsDir, 'v1', file)).equals(readFileSync(path.join(versionsDir, 'v2', file))))
  assert(shared.some(file => file.endsWith('.mp3')), 'the fixture has an unchanged recording')
  for (const file of shared) {
    const [before, after] = ['v1', 'v2'].map(version => statSync(path.join(versionsDir, version, file)))
    assert.equal(after.ino, before.ino, `${file} is stored once`)
    assert.equal(after.mode & 0o777, 0o400)
  }
  pass(`the second version shares ${shared.length} unchanged large files with the first`)
  pass('real listening profile covers all fields and ordinary version/status/source/audio envelopes')
  const retained = readFileSync(path.join(root, 'normal-envelope', projection.paperId, 'versions/v1', SOURCE_REFERENCES_FILE))
  assert.ok(retained.equals(readFileSync(path.join(source, SOURCE_REFERENCES_FILE))))
  assert.equal(JSON.parse(retained).schemaVersion, references.schemaVersion)
  assert.deepEqual(dbRun(db => JSON.parse(db.prepare('SELECT subject_json FROM review_subject WHERE revision_id=?')
    .get(revision.id).subject_json)), subject, 'published references do not migrate the approved subject')
  pass(`${references.schemaVersion} publishes exact bytes and retains its original approved subject`)
  const publishedDb = openDatabase()
  try {
    const frozen = readSourceReferencePublication({ db: publishedDb,
      paperAssetsDir: path.join(root, 'normal-envelope'), consumption: Object.values(published.publish.consumers)[0] })
    assert(frozen.sourceReferencesBytes.equals(retained))
    const html = buildAnswerOnlyHtml(frozen)
    assert.match(html, /data-answer-number="20" aria-label="第20题 B">B</u)
    assert.match(html, /data-answer-number="56">had written</u)
    assert.equal(publishedDb.prepare('SELECT answer FROM questions WHERE id = ?')
      .get(bankQuestionId(projection.paperId, questionId)).answer, 'B')
    assert.equal(publishedDb.prepare('SELECT answer FROM questions WHERE id = ?')
      .get(bankQuestionId(projection.paperId, grammarAnswer.questionId)).answer,
      grammarCorrection.correctedAnswer)
    const groupId = `group:${projection.paperId}:listening.long-form`
    const questions = projection.paperAsset.content.groups[groupId].questionIds.map(questionId => ({ questionId }))
    const assembled = buildAssembledAnswerOnlyHtml({ paperName: projection.paperName, questionNumberStart: 6, items: [{
      source: frozen, detail: { id: groupId, paperId: projection.paperId, groupType: 'listening',
        questions: questions.map(({ questionId }) => ({ id: questionId })) },
      canonicalGroup: { groupId, paperId: projection.paperId, groupType: 'listening', questions },
    }] })
    assert.match(assembled, /data-answer-number="20" aria-label="第20题 B">B</u)
    assert.equal(html.includes('data-reference-figure='), Boolean(figureReferences) && !scoringFigures)
    if (detachedFigures) {
      const versionDir = published.publish.versionDir
      assert(!readFileSync(path.join(versionDir, SOURCE_REFERENCES_FILE), 'utf8').includes('"base64"'))
      for (const { figure } of sourceReferenceFigures(references)) {
        assert(readFileSync(path.join(versionDir, sourceReferenceFigurePath(figure.raster.sha256))).equals(Buffer.from(figure.raster.base64, 'base64')))
        assert(readFileSync(path.join(path.dirname(path.dirname(versionDir)), 'latest', sourceReferenceFigurePath(figure.raster.sha256)))
          .equals(Buffer.from(figure.raster.base64, 'base64')), 'latest keeps the figure beside the sidecar')
        assert(html.includes(`data:image/png;base64,${figure.raster.base64}`), 'answer page embeds the exact stored PNG')
      }
      pass('v3 detached figure PNGs publish beside the sidecar and render the same dataUrl')
    }
    if (scoringFigures) {
      const included = buildAnswerOnlyHtml({ ...frozen, includeScoring: true })
      for (const { figure } of sourceReferenceFigures(references)) assert(included.includes(figure.raster.base64))
    }
    pass(`${references.schemaVersion} exact published consumer replays SQLite commitment and frozen answer rendering`)
  } finally { publishedDb.close() }
  if (!process.argv.includes('--references-only')) {
  const frozenPath = path.join(source, 'products/economy8.pdf')
  const frozenBytes = readFileSync(frozenPath)
  try {
    writeFileSync(frozenPath, Buffer.from('%PDF-changed-before-snapshot'))
    assert.notEqual(sha256(readFileSync(frozenPath)), sha256(frozenBytes))
    assert.throws(() => publish('changed-sealed-pdf'), { reasonCode: 'SEALED_FILE_CHANGED' })
  } finally { writeFileSync(frozenPath, frozenBytes) }
  pass('replaced sealed PDF is rejected before publisher projection or writing')
  }

  if (!process.argv.includes('--references-only') || scoringFigures) {
    const sealedRoot = path.join(store.revisionDirectory(revision.id), 'sealed-publication')
    const sealedManifestPath = path.join(sealedRoot, 'manifest.json')
    const originalSeal = readFileSync(sealedManifestPath)
    const seal = JSON.parse(originalSeal)
    assert.equal(store.sealedPublicationCommitmentForRevision(revision.id).commitment, sha256(originalSeal))
    const sealedService = label => {
      label = label.replace(/[^a-z0-9-]/gi, '-')
      const dbPath = path.join(root, `${label}-review.sqlite`)
      copyFileSync(reviewDb, dbPath)
      const copy = createImportReviewStore({ dbPath, filesRoot: path.join(root, 'revisions'), rendererBuildId: 'changed-renderer' })
      const bank = path.join(root, `${label}-bank.sqlite`)
      const db = new DatabaseSync(bank)
      db.exec(readFileSync(new URL('../data/sql/schema.sql', import.meta.url), 'utf8'))
      db.close()
      const assets = path.join(root, `${label}-assets`)
      return { dbPath, bank, assets, store: copy, service: createSinglePaperPromotionService({
        getStore: () => copy, openDatabase: () => new DatabaseSync(bank), paperAssetsDir: assets, blobStore,
      }) }
    }
    const rejectedSeal = async (label, change) => {
      const fixture = sealedService(label)
      const cleanup = change(fixture)
      try {
        const result = await fixture.service.promote(projection.paperId,
          { ...approval, intent: 'ship' }, 'fixture-owner')
        assert.equal(result.status, 'failed')
        assert.ok(['IMPORT_REVIEW_SEALED_PUBLICATION_INVALID', 'CANONICAL_IMPORT_CONSUMER_UNAVAILABLE']
          .includes(result.failure.failureCode))
        if (result.failure.failureCode === 'CANONICAL_IMPORT_CONSUMER_UNAVAILABLE') {
          assert.match(result.failure.failureMessage, /print_pdf.*unavailable/)
        }
        assert.equal(existsSync(fixture.assets), false)
        const db = new DatabaseSync(fixture.bank)
        assert.equal(db.prepare('SELECT COUNT(*) n FROM sources').get().n, 0)
        const versions = db.prepare("SELECT 1 FROM sqlite_master WHERE name='paper_asset_versions'").get()
        assert.equal(versions ? db.prepare('SELECT COUNT(*) n FROM paper_asset_versions').get().n : 0, 0)
        db.close()
        pass(label)
      } finally { cleanup() }
    }
    const sourceAssetPath = path.join(sealedRoot, 'canonical/source-asset.bin')
    const sourceAssetBytes = readFileSync(sourceAssetPath)
    await rejectedSeal('sealed source bytes tampered cannot fall back or write', () => {
      writeFileSync(sourceAssetPath, 'tampered')
      return () => writeFileSync(sourceAssetPath, sourceAssetBytes)
    })
    await rejectedSeal('sealed source file missing cannot fall back or write', () => {
      rmSync(sourceAssetPath)
      return () => writeFileSync(sourceAssetPath, sourceAssetBytes)
    })
    await rejectedSeal('unsupported sealed print contract rejects before any bank/version write', fixture => {
      const changed = structuredClone(seal)
      changed.consumerRefs.print_pdf.version = 'unavailable'
      writeFileSync(sealedManifestPath, JSON.stringify(changed))
      const db = new DatabaseSync(fixture.dbPath)
      db.prepare('UPDATE import_review_product_previews SET sealed_publication_manifest_digest=? WHERE revision_id=?')
        .run(sha256(readFileSync(sealedManifestPath)), revision.id)
      db.close()
      return () => writeFileSync(sealedManifestPath, originalSeal)
    })
    const fixture = sealedService('sealed-no-rebuild')
    // Allocate an actual version different from Review's v1 without copying
    // any paper data. The existing allocator treats this directory as v6.
    mkdirSync(path.join(fixture.assets, projection.paperId, 'versions/v6'), { recursive: true })
    const program = `
      import assert from 'node:assert/strict';
      import { registerHooks } from 'node:module';
      import { DatabaseSync } from 'node:sqlite';
      import { readFileSync, readdirSync } from 'node:fs';
      import path from 'node:path';
      const forbidden = {
        'revisionProjection.mjs': ['buildNck1ReviewProjection', 'buildNck1SealedReviewProjection', 'buildNck1CompatibilityPackage'],
        'nck1MaterializationCanonicalRequest.mjs': ['materializeNck1CanonicalRequest'],
        'compiler.mjs': ['compileCanonicalPaper', 'compileNck1MaterializationCandidatePreview', 'importCanonicalCandidate'],
        'normalization.mjs': ['buildPaperNormalizedGroupsSidecar', 'validatePaperNormalizedGroupsSidecar'],
      };
      let trapped = 0;
      registerHooks({ load(url, context, next) {
        const loaded = next(url, context);
        const names = forbidden[url.split('/').at(-1)];
        if (!names) return loaded;
        let source = String(loaded.source);
        for (const name of names) {
          const pattern = new RegExp('(function ' + name + '\\\\([^]*?\\\\)\\\\s*\\\\{)');
          assert(pattern.test(source), 'missing rebuild trap: ' + name);
          source = source.replace(pattern, '$1 throw new Error("REBUILD_FORBIDDEN:' + name + '");');
          trapped++;
        }
        return { ...loaded, source };
      } });
      const { createImportReviewStore } = await import(${JSON.stringify(new URL('../server/import-review/importReviewStore.mjs', import.meta.url).href)});
      const { createSinglePaperPromotionService } = await import(${JSON.stringify(new URL('../server/import-review/singlePaperPromotion.mjs', import.meta.url).href)});
      const { createBlobStore } = await import(${JSON.stringify(new URL('../server/paper-import/blobStore.mjs', import.meta.url).href)});
      const { printConsumption } = await import(${JSON.stringify(new URL('../server/import-review/revisionProjection.mjs', import.meta.url).href)});
      const { canonicalConsumptionPrintPayload } = await import(${JSON.stringify(new URL('./import-pipeline/canonical-consumption-print-payload.mjs', import.meta.url).href)});
      const { buildPrintHtml } = await import(${JSON.stringify(new URL('../server/print-renderer.mjs', import.meta.url).href)});
      const { createReviewCompatibilityStore } = await import(${JSON.stringify(new URL('../server/import-review/reviewCompatibilityStore.mjs', import.meta.url).href)});
      const [dbPath, filesRoot, bank, assets, blobs, revisionId] = process.argv.slice(1);
      const store = createImportReviewStore({ dbPath, filesRoot, rendererBuildId: 'changed-with-rebuild-disabled' });
      const revision = store.getRevision(revisionId);
      const review = store.productPreviewForRevision(revisionId).preview;
      const reviewDb = new DatabaseSync(dbPath);
      reviewDb.exec('DELETE FROM review_compatibility');
      reviewDb.close();
      assert.equal(store.compatibilityForRevision(revisionId).reasonCode, 'SEALED_PUBLICATION');
      assert.equal(store.listPapers()[0].compatibility.reasonCode, 'SEALED_PUBLICATION');
      assert.deepEqual(await createReviewCompatibilityStore({ dbPath, filesRoot }).checkRevision(revisionId),
        { committed: false, reasonCode: 'SEALED_PUBLICATION' });
      const make = crash => createSinglePaperPromotionService({ getStore: () => store,
        openDatabase: () => new DatabaseSync(bank), paperAssetsDir: assets,
        blobStore: createBlobStore({ rootDir: blobs }),
        afterPublish: crash ? () => { throw new Error('sealed-receipt-loss'); } : null });
      await assert.rejects(async () => make(true).promote(revision.paperId,
        { ...revision.approval, intent: 'ship' }, 'owner'), /sealed-receipt-loss/);
      const result = await make(false).promote(revision.paperId,
        { ...revision.approval, intent: 'retry_ship' }, 'owner');
      assert.equal(result.status, 'idempotent');
      assert.equal(result.promotion.assetVersion, 7);
      assert.equal(trapped, 9);
      const versionDir = path.join(assets, revision.paperId, 'versions/v7');
      const read = file => JSON.parse(readFileSync(path.join(versionDir, file)));
      assert.equal(read('paper-asset.json').paper.assetVersion, 7);
      assert.equal(read('answer-key.json').sourceAssetVersion, 7);
      assert.equal(read('paper-normalized-groups-v1.json').sourceAssetVersion, 7);
      const official = read('answer-key.json').answers;
      const effective = review.paperAsset.answerKey.answers;
      const otherOfficial = { ...official };
      const otherEffective = { ...effective };
      for (const { questionId, officialAnswer, correctedAnswer } of ${JSON.stringify(declaration.corrections)}) {
        assert.equal(official[questionId].answer, officialAnswer);
        assert.equal(effective[questionId].answer, correctedAnswer);
        delete otherOfficial[questionId];
        delete otherEffective[questionId];
      }
      assert.deepEqual(otherOfficial, otherEffective);
      for (const [file, expected] of Object.entries(review.analysisSidecars)) {
        const actual = read('analyses/' + file);
        if (file !== 'writing-analysis-v1.json') assert.equal(actual.sourceAssetVersion, 7);
        for (const group of Object.values(actual.groups || {})) {
          if (group.teachingContent?.schemaVersion === 'objective-teaching-content-v1') {
            assert.equal(group.teachingContent.sourceAssetVersion, 7);
          }
        }
      }
      assert.equal(result.consumers.screen.sourceAssetVersion, 7);
      assert.equal(result.consumers.print_pdf.sourceAssetVersion, 7);
      assert.match(result.consumers.screen.listeningAudio.url, /versions\\/v7\\//);
      assert.deepEqual(result.consumers.screen.listeningAudio.segments, review.consumption.listeningAudio.segments);
      const printHtml = consumption => {
        const payload = canonicalConsumptionPrintPayload(consumption, revision.manifest.paperName);
        const items = payload.items.map(({ questionGroupId }) => ({ detail: payload.details.get(questionGroupId) }));
        return buildPrintHtml({ ...payload, items, canonicalConsumption: consumption, versionType: 'student' });
      };
      assert.equal(printHtml(result.consumers.print_pdf), printHtml(printConsumption(review.consumption)),
        'real Print HTML must match the reviewed content at a different publication version');
      for (const file of revision.manifest.files.filter(file => file.path.startsWith('products/'))) {
        assert.deepEqual(readFileSync(path.join(versionDir, file.path)), readFileSync(path.join(filesRoot, revisionId, file.path)));
      }
      const db = new DatabaseSync(bank);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM paper_asset_versions').get().n, 1);
      db.close();
      assert.deepEqual(readdirSync(path.join(assets, revision.paperId, 'versions')).sort(), ['v6', 'v7']);
      console.log('PASS all rebuild entries throw; approved Screen/Print loaders, v7 binding, exact PDFs and interrupted retry remain correct');
    `
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', program,
      fixture.dbPath, path.join(root, 'revisions'), fixture.bank, fixture.assets, path.join(root, 'blobs'), revision.id],
    { encoding: 'utf8', timeout: 120_000 })
    assert.match(output, /PASS all rebuild entries throw/)
    assert.equal(readPaperAssetNormalizationBundle(fixture.assets, projection.paperId, 'v7')
      .normalizedGroupsSidecar.sourceAssetVersion, 7)
    pass('all rebuilding/normalizing entries disabled; sealed v7 publication and committed retry succeed')
  }
  if (!process.argv.includes('--references-only')) {
  // Remaining race/comparison probes deliberately retain #668 behavior.
  dbRun(db => db.prepare(`UPDATE import_review_product_previews
    SET sealed_publication_manifest_digest=NULL WHERE revision_id=?`).run(revision.id))

  // Promotion exercises the real store guard around the same publisher.
  const intent = { ...approval, intent: 'ship' }
  let archived = 0
  let changedRevision = false
  const archiveRace = { identity: blobStore.identity, async put(bytes, mediaType) {
    const result = await blobStore.put(bytes, mediaType)
    if (!changedRevision) {
      changedRevision = true
      dbRun(db => db.prepare('UPDATE import_review_revisions SET updated_at=? WHERE id=?').run('race-changed', revision.id))
    }
    archived++
    return result
  } }
  const service = options => createSinglePaperPromotionService({ getStore: () => store, openDatabase,
    paperAssetsDir: path.join(root, 'promoted'), blobStore, ...options })
  const oldUpdatedAt = store.getRevision(revision.id).updatedAt
  await assert.rejects(Promise.resolve().then(() => service({ blobStore: archiveRace }).promote(projection.paperId, intent, 'fixture')), {
    code: 'IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED', reasonCode: 'CAS_CHANGED',
  })
  assert.ok(archived > 0)
  assert.equal(store.latestPromotion(projection.paperId).assetVersion, null)
  assert.equal(store.latestPromotion(projection.paperId).state, 'publishing')
  dbRun(db => db.prepare('UPDATE import_review_revisions SET updated_at=? WHERE id=?').run(oldUpdatedAt, revision.id))
  pass('asynchronous archive revision race rejects and retains guard/evidence without publishing')

  // A target-identity race is a content-binding test. A cold/pending target
  // legitimately uses the legacy renderer guard, which does not bind origin.
  // Close the preceding proven pre-write rejection and establish real equal
  // before capturing the archive guard, as for the onPrepared race below.
  await refreshEqualAfterRejectedFixture()
  const beforeOrigin = process.env.QUESTION_BANK_PUBLIC_ORIGIN
  let changedTarget = false
  const targetRace = { identity: blobStore.identity, async put(bytes, mediaType) {
    const result = await blobStore.put(bytes, mediaType)
    if (!changedTarget) {
      const current = store.latestPromotion(projection.paperId)
      const context = store.withPromotionContentGuard(projection.paperId, current.promotionId, null, value => value)
      assert.ok(context.subject, 'target race must start with a real content-bound subject')
      assert.notEqual(context.binding.guard, 'legacy_renderer')
      changedTarget = true
      process.env.QUESTION_BANK_PUBLIC_ORIGIN = 'https://review-target.invalid'
    }
    return result
  } }
  try {
    await assert.rejects(Promise.resolve().then(() => service({ blobStore: targetRace })
      .promote(projection.paperId, { ...intent, intent: 'retry_ship' }, 'fixture')),
    error => error.code === 'IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED'
      && ['TARGET_CHANGED', 'TARGET_IDENTITY_PENDING', 'CAS_CHANGED'].includes(error.reasonCode))
    assert.equal(changedTarget, true)
    assert.equal(store.latestPromotion(projection.paperId).assetVersion, null)
    assert.equal(store.latestPromotion(projection.paperId).state, 'publishing')
    assert.equal(dbRun(db => db.prepare('SELECT COUNT(*) AS n FROM import_review_shipping_guards').get().n), 1)
  } finally {
    if (beforeOrigin === undefined) delete process.env.QUESTION_BANK_PUBLIC_ORIGIN
    else process.env.QUESTION_BANK_PUBLIC_ORIGIN = beforeOrigin
    await store.ready()
  }
  pass('asynchronous archive target identity race rejects')
  const originalPreviewDigest = dbRun(db => db.prepare(
    'SELECT payload_digest FROM import_review_product_previews WHERE revision_id=?',
  ).get(revision.id).payload_digest)
  try {
    const changedDigest = sha256('corrupted original preview record')
    assert.notEqual(changedDigest, originalPreviewDigest)
    dbRun(db => db.prepare('UPDATE import_review_product_previews SET payload_digest=? WHERE revision_id=?').run(changedDigest, revision.id))
    const unavailable = store.compatibilityForRevision(revision.id)
    assert.equal(unavailable.fallback, true)
    assert.notEqual(unavailable.result, 'equal')
    assert.equal(unavailable.guard, 'legacy_renderer')
    const current = store.latestPromotion(projection.paperId)
    const context = store.withPromotionContentGuard(projection.paperId, current.promotionId, null, value => value)
    assert.equal(context.subject, null)
    assert.equal(context.binding.guard, 'legacy_renderer')
    assert.equal(current.assetVersion, null)
  } finally {
    dbRun(db => db.prepare('UPDATE import_review_product_previews SET payload_digest=? WHERE revision_id=?').run(originalPreviewDigest, revision.id))
  }
  pass('damaged preview invalidates cached equal and selects explicit legacy guard without manufacturing evidence')
  async function refreshEqualAfterRejectedFixture() {
    // Each preceding injected guard failure happened before any target write.
    // Finish that fixture operation through the store, then let a real worker
    // establish current equal before testing the content-binding writer again.
    assert.equal(existsSync(path.join(root, 'promoted', projection.paperId, 'versions')), false)
    store.markPromotionFailed(projection.paperId, store.latestPromotion(projection.paperId).promotionId, {
      failureCode: 'FIXTURE_PRE_WRITE_REJECTION', failureMessage: 'Injected fixture rejected before publisher write',
    })
    const compatibility = await createReviewCompatibilityStore({
      dbPath: reviewDb, filesRoot: path.join(root, 'revisions'),
    }).checkRevision(revision.id)
    assert.equal(compatibility.comparison?.result, 'equal', JSON.stringify(compatibility))
    await store.ready()
    assert.equal(store.compatibilityForRevision(revision.id).result, 'equal')
  }
  await refreshEqualAfterRejectedFixture()
  try {
    await assert.rejects(Promise.resolve().then(() => service({
      publish(options) {
        return publishUniversalNck1Import({ ...options, onPrepared(target) {
          options.onPrepared(target)
          process.env.QUESTION_BANK_PUBLIC_ORIGIN = 'https://review-target-after-prepared.invalid'
        } })
      },
    }).promote(projection.paperId, { ...intent, intent: 'retry_ship' }, 'fixture')),
    error => error.code === 'IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED'
      && ['TARGET_CHANGED', 'TARGET_IDENTITY_PENDING', 'CAS_CHANGED'].includes(error.reasonCode))
    assert.equal(store.latestPromotion(projection.paperId).state, 'publishing')
    assert.equal(dbRun(db => db.prepare('SELECT COUNT(*) AS n FROM import_review_shipping_guards').get().n), 1)
  } finally {
    if (beforeOrigin === undefined) delete process.env.QUESTION_BANK_PUBLIC_ORIGIN
    else process.env.QUESTION_BANK_PUBLIC_ORIGIN = beforeOrigin
    await store.ready()
  }
  pass('target change after prepared callback is rejected by the final transaction before writing')
  await refreshEqualAfterRejectedFixture()
  await assert.rejects(Promise.resolve().then(() => service({
    publish(options) {
      return publishUniversalNck1Import({ ...options, withPreparedReviewSubject(snapshot, write) {
        return options.withPreparedReviewSubject(snapshot, () => {
          snapshot.packageData.paperAsset.paper.title += ' changed after prepared'
          return write()
        })
      } })
    },
  }).promote(projection.paperId, { ...intent, intent: 'retry_ship' }, 'fixture')),
  { code: 'IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED', reasonCode: 'SUBJECT_CHANGED' })
  assert.equal(store.latestPromotion(projection.paperId).state, 'failed')
  assert.equal(dbRun(db => db.prepare('SELECT COUNT(*) AS n FROM import_review_shipping_guards').get().n), 0)
  pass('proven pre-write content rejection records failure and releases its guard')
  let crashed = false
  await assert.rejects(Promise.resolve().then(() => service({ afterPublish() {
    crashed = true
    throw new Error('fixture crash after bank commit before Review receipt')
  } }).promote(projection.paperId, { ...intent, intent: 'retry_ship' }, 'fixture')), /fixture crash/)
  assert.equal(crashed, true)
  const versions = () => readdirSync(path.join(root, 'promoted', projection.paperId, 'versions'))
  const beforeVersions = versions()
  const recovered = await service().promote(projection.paperId, { ...intent, intent: 'retry_ship' }, 'fixture')
  assert.equal(recovered.status, 'idempotent')
  assert.deepEqual(versions(), beforeVersions)
  assert.equal(store.latestPromotion(projection.paperId).state, 'published')
  pass('committed crash reconciliation records the existing target without another publication')
  }
  console.log(`PASS review publication content: ${checks} checks`)
} finally { rmSync(root, { recursive: true, force: true }) }

// Existing publication CI seam owns these new independent rejection layers;
// no change to the CI planner or publication mapping is required.
if (!process.argv.includes('--v3-figures') && !process.argv.includes('--v2-references')
  && !process.argv.includes('--v4-scoring-figures')) {
  await import('./verify-source-reference-figures.mjs')
  // CI registers each reference version as its own part (scripts/verify-ci.mjs
  // splitChecks) and sets EQB_REVIEW_PUBLICATION_PART=main here.
  if (process.env.EQB_REVIEW_PUBLICATION_PART !== 'main') {
    for (const version of ['--v2-references', '--v3-figures', '--v4-scoring-figures']) {
      execFileSync(process.execPath, [import.meta.filename, version, '--references-only'], { stdio: 'inherit' })
    }
  }
}
