// One invented paper, sealed the way the review store seals it, for the end-to-end check of repair-from-walk.mjs.
// Its page text is written here by hand: no real paper, no OCR engine and no browser. The materialization, the OCR
// evidence, the confirmation, the source references and the final checks are the production ones.
import { importCanonicalCandidate } from '../../../shared/paper-canonical/compiler.mjs'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildNck1ProductRefreshProjection, buildNck1ReviewProjection, importNck1ReviewCandidate, loadNck1ReviewSource, reviewBundleFilePaths, reviewMediaFileName, sourceEssays } from '../../../server/import-review/revisionProjection.mjs'
import { buildNck1OcrSourceEvidence } from '../../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { produceNck1OcrMaterialization } from '../../../server/paper-import/nck1OcrMaterializationProducer.mjs'
import { ABSENT_BY_EXAM_DESIGN, ANALYSIS_PDF_EDITION, manifestProductFiles, productFiles } from '../../../server/paper-import/pdfProductSet.mjs'
import { PRODUCT_MANIFEST, productInputDigest } from '../../../server/paper-import/frozenProducts.mjs'
import { LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION } from '../../../server/paper-import/sourceReferenceSemantics.mjs'
import { prepareSourceReferences, SOURCE_REFERENCES_FILE } from '../../../server/paper-import/sourceReferences.mjs'
import { WHOLE_DOCUMENT_ABSENCE_KIND, wholeDocumentAbsenceSubject } from '../../../server/paper-import/sourceReferenceWholeDocumentAbsence.mjs'
import { TEXT_REVIEW_POLICY_V5, prepareSpellingReview } from '../../../server/paper-import/spellingReview.mjs'
import { analysisPdfDigest } from '../../../scripts/import-pipeline/lib-fast-products.mjs'
import { recordPdfBehind } from '../../../scripts/import-pipeline/lib-pdf-behind.mjs'
import { buildLocalReviewProjection } from '../../../scripts/import-pipeline/review.mjs'
import { hydratedEvidenceBase as hydratedBase } from '../../../scripts/import-pipeline/review-target.mjs'
import { restoreOcrSourcePresentation } from '../../../scripts/import-pipeline/materialization-presentation.mjs'
import { buildSourceReferences } from '../../../scripts/import-pipeline/ocr-proofread.mjs'
import { freezeReviewFixture, reviewFixtureManifest } from '../../../scripts/lib/reviewPublicationFixture.mjs'
import { sha256 } from '../../../shared/paper-canonical/stable.mjs'
import { productPdfBytes } from '../frozen-products-v1/fixture.mjs'
import { correctReadCount, listeningAnswers, listeningQuestions, reviewRecording, stageRecording, writeListeningBase } from './listening.mjs'

export const PAPER_ID = 'paper-synthetic-repair-whole'
export const REVISION_ID = 'rev-00000000-0000-4000-8000-000000000743'
export const ORIGIN = 'http://127.0.0.1:9'
const json = value => `${JSON.stringify(value, null, 2)}\n`
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index)

const choices = (number, options = ['Alpha', 'Bravo', 'Charlie', 'Delta']) => [
  `${number}. Which choice fits item ${number}?`, ...options.map((text, index) => `${'ABCD'[index]}. ${text}`)]

// A page is a list of lines. A line is its text, or { text, ... } with another place on the page (left, top, width),
// another reading by the OCR engine (`ocr`) or underlined words (`underline`). { figure } is a picture under the line
// before it, with the words OCR read inside it.
// The passages carry the faults the repair rules look for; each stands in one place, so a finding can name it.
export function questionPages({ pictures = false, listening = false } = {}) {
  const picture = (...figure) => (pictures ? [{ figure }] : [])
  return [
    ...(listening ? listeningQuestions() : []),
    ['Synthetic repair paper', '第二部分 阅读 (共两节，满分50分)', '第一节(共15小题；每小题2.5分，满分37.5分)',
      '阅读下列短文，从每题所给的四个选项中选出最佳选项。',
      'A', 'The library keeps one small promise to every reader in town.', ...picture('Day Room', 'Monday Hall', 'Friday Garden'),
      ...choices(21, ['Alpha.', 'Bravo.', 'Charlie', 'Delta.']), ...range(22, 23).flatMap(n => choices(n))],
    ['B', "A small garden grew behind the old school building, and it didn't need much care.", ...picture(),
      'How the Garden Began', { text: 'Neighbours brought seeds, tools and plenty of water.', underline: 'plenty of water' },
      'Everyone shared the vegtables at the end of the year.', ...range(24, 27).flatMap(n => choices(n))],
    ['C', 'Many birds return to the quiet lake each spring and they', 'rest on the water until the sun goes down.', ...picture(),
      'Season Birds', 'Spring Geese', 'Autumn Swans', ...range(28, 31).flatMap(n => choices(n)),
      'D', '最佳选项。Scientists tested a simple tool that slowly cleans'],
    ['river water without any power.', { text: 'The tool costs very little,', top: 0.05, width: 0.3 }, { text: 'Children learn to use it inone day.', top: 0.07 },
      { text: 'so villages can afford it.', top: 0.05, left: 0.41, width: 0.28 }, 'It works in rain and sun alike.', ...range(32, 35).flatMap(n => choices(n))],
    ['第二节(共5小题；每小题2.5分，满分12.5分)', '阅读下面短文，从短文后的选项中选出可以填入空白处的最佳选项。选项中有两项为多余选项。',
      ...range(36, 40).map(n => `The seven-choices source text has ${n}._____ for learners.`),
      ...['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'last'].map((word, index) => `${'ABCDEFG'[index]}. A option sentence for the ${word} place.`)],
    ['第三部分 语言运用 (共两节，满分30分)', '第一节(共15小题；每小题1分，满分15分)',
      '阅读下面短文，从每题所给的四个选项中选出可以填入空白处的最佳选项。',
      `The cloze source text says: ${range(41, 55).map(n => `${n}._____`).join(' and ')}.`, ...range(41, 45).flatMap(n => choices(n))],
    range(46, 53).flatMap(n => choices(n)),
    [...range(54, 55).flatMap(n => choices(n)),
      '第二节(共10小题；每小题1.5分，满分15分)', '阅读下面材料，在空白处填入适当的单词或括号内单词的正确形式。',
      `The grammar-fill source text helps: ${range(56, 65).map((n, index) => `${n}._____${index % 2 ? '' : '(learn)'}`).join(' and ')}.`],
    ['第四部分 写作 (共两节，满分40分)', '第一节(满分15分)', '假定你是李华，请给Chris写一封邮件。', '内容包括：',
      '1. Share the meeting time;', '2. Invite new members.', '注意：', '1. 写作词数应为80个左右；', '2. 请按如下格式在答题卡的相应位置作答。',
      'Dear Chris,', 'Yours,', 'Li Hua',
      '第二节(满分25分)', '阅读下面材料，根据其内容和所给段落开头语续写两段。', 'Story material tells how Mia found a lost notebook.',
      'The owner name was written on its first page.', '注意：', '1. 续写词数应为150左右；', '2. 请按如下格式在答题卡的相应位置作答。',
      'Paragraph one starter.', 'Paragraph two starter.'],
  ]
}

export function answerPages({ essays = true, listening = false } = {}) {
  return [
    ['Synthetic official answers', ...(listening ? [listeningAnswers.key] : []), '21-23ABC24-27DABC28-31BCDA32-35CDAB', '36-40ABCDE', '41-45ABCDA46-50BCDAB51-55CDABC',
      '56.Learning 57.quick ly 58.on 59.the 60.Path 61.and 62.shared 63.a 64.kind 65.note'],
    ...(essays ? [['第四部分 写作', '第一节：应用文（满分15分）', 'Dear Chris,', 'Join us on Friday to read and share new ideas.', 'Yours,', 'Li Hua',
      '第二节：读后续写（满分25分）', 'Paragraph one starter. The teacher soon found its owner.',
      'Paragraph two starter. They became good friends.']] : []),
    ...(listening ? [listeningAnswers.page] : []),
  ]
}

const PAGES = { 'largeComplete.pdf': 12, 'largeNoListening.pdf': 10, 'economy8.pdf': 8, 'answerOnly.pdf': 2 }
const LINE = 0.02
/** One page as the OCR engine reads it and as it is confirmed. */
export function page(documentId, number, content) {
  const figures = []
  let row = 0
  const placed = content.flatMap(entry => {
    const lines = entry.figure?.map(text => ({ text })) ?? [typeof entry === 'string' ? { text: entry } : entry]
    if (entry.figure) {
      const first = row
      row += Math.max(2, lines.length) + 1
      figures.push({ regionId: `${documentId}:p${number}:f${figures.length + 1}`, lines, region: { x: 0.08, y: Number((0.03 + first * LINE - 0.003).toFixed(4)), width: 0.5, height: Number(((row - first) * LINE - 0.004).toFixed(4)) } })
      row = first
    }
    const boxes = lines.map(line => {
      const { text, ocr = text, left = 0.1, top = 0.03 + row * LINE, width = Math.min(0.8, 0.02 + ocr.length * 0.0095), height = 0.014, underline } = line
      row += 1
      return { line, text, ocr, underline, region: { x: left, y: Number(top.toFixed(4)), width: Number(width.toFixed(4)), height } }
    })
    if (entry.figure) row += Math.max(2, lines.length) + 1 - lines.length
    return boxes
  })
  const observations = placed.map(({ ocr, region }, index) => ({ observationId: `${documentId}:p${number}:o${index + 1}`, regionId: `${documentId}:p${number}:r${index + 1}`,
    region, text: ocr, confidence: 0.995, alternatives: [] }))
  const itemId = index => `${documentId}:page-${number}:item-${index + 1}`
  const before = new Map(figures.map(({ regionId }, index) => [regionId, content.slice(0, content.findIndex(entry => entry.figure && content.filter(other => other.figure).indexOf(entry) === index))
    .reduce((sum, entry) => sum + (entry.figure?.length ?? 1), 0) - 1]))
  return {
    engine: { page: number, regions: [...observations.map(({ regionId, region }) => ({ regionId, kind: 'text', region })),
      ...figures.map(({ regionId, region }) => ({ regionId, kind: 'visual', region }))], observations,
      readingOrderEdges: observations.slice(1).map((observation, index) => ({ before: observations[index].observationId, after: observation.observationId })) },
    confirmed: { page: number, orderedItems: placed.map(({ text, underline }, index) => ({ itemId: itemId(index), observationIds: [observations[index].observationId], text,
      ...(underline ? { sourceEmphasis: [{ start: text.indexOf(underline), end: text.indexOf(underline) + underline.length, marks: ['underline'] }] } : {}) })),
      furnitureObservationIds: [], visualClassifications: figures.map(({ regionId, lines }) => ({ regionId, classification: 'content_media',
        itemIds: lines.map((_, index) => itemId(before.get(regionId) + 1 + index)), afterItemId: itemId(before.get(regionId)) })) },
  }
}

/** @param misplacedEssay the import stored the essay of the first writing task under the second one as well */
export function capturePaper({ questions = questionPages(), answers = answerPages(), misplacedEssay = false } = {}) {
  const sources = [['questions', 'question_source', questions], ['answers', 'official_answers', answers]].map(([documentId, role, pages]) => {
    const bytes = new Uint8Array(productPdfBytes(pages.length, documentId))
    return { document: { documentId, role, mediaType: 'application/pdf', sha256: sha256(bytes), byteLength: bytes.byteLength, pageCount: pages.length, path: `source/${documentId}.pdf`, bytes },
      pages: pages.map((lines, index) => page(documentId, index + 1, lines)) }
  })
  const documents = sources.map(({ document }) => document)
  const evidence = buildNck1OcrSourceEvidence({ paperId: PAPER_ID, documents, engine: { name: 'synthetic-fixed-ocr', version: '1.0.0' }, confidenceThreshold: 0.97,
    engineDocuments: sources.map(({ document, pages }) => ({ documentId: document.documentId, pages: pages.map(({ engine }) => engine) })) })
  const confirmation = { schemaVersion: `nck1-ocr-source-confirmation-v${questions.flat().some(line => line.figure) ? 3 : 2}`, paperId: PAPER_ID, sourceSetDigest: evidence.sourceSetDigest,
    evidenceDigest: evidence.evidenceDigest, confirmed: true,
    documents: sources.map(({ document, pages }) => ({ documentId: document.documentId, pages: pages.map(({ confirmed }) => confirmed) })) }
  const produced = produceNck1OcrMaterialization({ paperId: PAPER_ID, documents, evidence, confirmation })
  if (produced.disposition !== 'ready_for_verification') throw new Error(`Synthetic paper was not captured: ${JSON.stringify(produced.materialization.issues)}`)
  const { materialization } = produced
  if (misplacedEssay) {
    const [application, continuation] = materialization.groups.filter(({ writingTask }) => writingTask).map(({ writingTask }) => writingTask)
    continuation.officialModelAnswer = application.officialModelAnswer
  }
  return { documents, evidence, confirmation, mediaFiles: produced.mediaFiles,
    // How often each script is read stands in the printed directions.
    materialization: materialization.listening.state === 'captured' ? restoreOcrSourcePresentation({ materialization, evidence, confirmation }) : materialization }
}

/**
 * Writes the captured paper as a review workspace with lectures, summaries and search metadata.
 * @param planned the editions whose page breaks were set by hand
 * @param authorityRef an earlier version of the import rules, that the paper was sealed under
 */
export async function writePaper(directory, captured, { lectures = true, recording, essaysAbsent = false, oldReferences = false, wordlessTargets = true, planned = [], authorityRef } = {}) {
  const { documents, evidence, confirmation, materialization, mediaFiles } = captured
  const write = (file, value) => {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true })
    writeFileSync(path.join(directory, file), value instanceof Uint8Array ? value : json(value))
  }
  const provenance = { paperName: 'Synthetic Repair Paper', source: 'Fixture', sourceType: '自编题', region: 'Fixture', year: 2026, month: 10 }
  const materializationPath = 'materialization/nck1-source-materialization-v1.json'
  write('config.json', { paperId: PAPER_ID, format: 'universal-nck1', ...(recording ? {} : { listening: ABSENT_BY_EXAM_DESIGN }), provenance })
  write('universal-source-manifest.json', { schemaVersion: 'universal-nck1-source-manifest-v1', paperId: PAPER_ID, profileId: 'nck1', provenance,
    documents: documents.map(({ bytes: _, ...document }) => document), materializationPath, mediaDirectory: 'materialization/media' })
  for (const document of documents) write(document.path, document.bytes)
  write(materializationPath, materialization)
  write('materialization/nck1-ocr-source-evidence-v1.json', evidence)
  write('materialization/nck1-ocr-source-confirmation-v1.json', confirmation)
  for (const { mediaId, bytes } of mediaFiles) write(`materialization/media/${reviewMediaFileName(materialization.media.find(entry => entry.mediaId === mediaId))}`, new Uint8Array(bytes))
  mkdirSync(path.join(directory, 'materialization/media'), { recursive: true })

  if (recording) stageRecording(directory, PAPER_ID)

  const review = prepareSpellingReview(readFileSync(path.join(directory, materializationPath)), TEXT_REVIEW_POLICY_V5)
  write('spelling-review-v1.json', { ...review, reviewedBy: 'import_agent', reviewedAt: '2026-12-01T00:00:00.000Z',
    // `wordlessTargets: false`: as reviews were sealed before a price or a time without a word was listed (BUB-679).
    targets: review.targets.filter(({ before }) => wordlessTargets || /[A-Za-z]{2}/u.test(before)).map(target => ({ ...target, decision: 'unchanged' })) })
  write('config.json', { ...read(path.join(directory, 'config.json')), spellingReview: review.schemaVersion })

  if (recording) correctReadCount(directory, loadNck1ReviewSource(directory))
  const loaded = loadNck1ReviewSource(directory)
  const imported = authorityRef ? importCanonicalCandidate(loaded.sourceInput, undefined, { materializationAuthorityRef: authorityRef }) : importNck1ReviewCandidate(directory, loaded)
  if (imported.issues.length) throw new Error(`Synthetic Candidate is invalid: ${JSON.stringify(imported.issues)}`)
  const binding = { materialization: loaded.materialization, sourceInput: loaded.sourceInput, sourceDigest: imported.candidate.source.sha256, candidateDigest: imported.candidate.candidateDigest }
  const references = buildSourceReferences(loaded.materialization, evidence, confirmation, { ...binding, sourceDocuments: loaded.sourceInput.documents })
  const sidecar = { ...prepareSourceReferences({ ...binding, structuredScoring: references.structuredScoring }),
    ...(references.schemaVersion ? { schemaVersion: references.schemaVersion } : {}), groups: references.groups }
  if (oldReferences) sidecar.producerVersion = LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION
  write(SOURCE_REFERENCES_FILE, essaysAbsent ? withoutEssays(sidecar, binding, evidence) : sidecar)

  if (planned.length) write('pagination-plan.json', { schemaVersion: 'paper-pagination-plan-v2', paperId: PAPER_ID, sourceDigest: binding.sourceDigest, candidateDigest: binding.candidateDigest,
    editions: Object.fromEntries(planned.map(edition => [edition, { targetPages: Number(/\d+$/u.exec(edition)[0]), includeListening: false, omitCover: false, coverGapsPt: [72, 72], breakSlotIds: [], allowSplitOptionBank: false }])) })

  const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  const { usePublicPaperFixtureProfile, writeStagedAnalyses } = await import('../../../scripts/verify-universal-nck1-publish.mjs').finally(() => {
    if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
    else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous
  })
  writeStagedAnalyses(directory, loaded.materialization)
  oneCompletedText(path.join(directory, 'analysis-grammar.json'), write)
  // The writing lecture carries the essay the paper prints.
  const essay = sourceEssays(directory, loaded).printed[loaded.materialization.groups.find(group => group.slotId === 'writing.application').groupId]
  if (essay) write('analysis-application.json', { ...read(path.join(directory, 'analysis-application.json')), officialModelAnswer: essay })
  if (recording) reviewRecording(directory, { loaded, candidate: imported.candidate }, recording)
  if (!lectures || recording) for (const name of readdirSync(directory).filter(file => file.startsWith('analysis-') && !(recording && (file === 'analysis-listening.json' || recording.lectures)))) rmSync(path.join(directory, name))
  usePublicPaperFixtureProfile({ reviewRoot: directory, projection: { ...binding, paperId: PAPER_ID } }, { preservePublicAnalyses: true })
}

// The answer document holds no writing samples, and a second reader confirmed it page by page.
function withoutEssays(sidecar, binding, evidence) {
  const answers = binding.materialization.documents.find(({ role }) => role === 'official_answers')
  const pages = range(1, answers.pageCount).map(page => ({ documentSha256: answers.sha256,
    locator: { kind: 'page_region', documentId: answers.documentId, page, region: { x: 0, y: 0, width: 1, height: 1 } } }))
  const { evidenceBytes, confirmationBytes } = binding.sourceInput.ocrSourceBytes
  const declared = { ...sidecar, groups: sidecar.groups.map(group => ({ ...group, essays: { state: 'not_supplied', entries: [], evidence: pages }, scoring: { state: 'not_supplied', entries: [], evidence: pages } })),
    wholeDocumentWritingAbsence: { kind: WHOLE_DOCUMENT_ABSENCE_KIND, sourceSetDigest: evidence.sourceSetDigest, evidenceSha256: sha256(evidenceBytes),
      confirmationSha256: sha256(confirmationBytes), authorSessionId: 'fixture-author', review: null } }
  const { subject, subjectDigest } = wholeDocumentAbsenceSubject({ ...binding, sidecar: declared, requireReview: false })
  declared.wholeDocumentWritingAbsence.review = { reviewedBy: 'import_agent', reviewerSessionId: 'fixture-reviewer', reviewedSubjectDigest: subjectDigest,
    verdict: 'confirmed_absent', pages: subject.inventory[0].pages.map(page => ({ ...page, finding: '这一页没有写作范文。' })) }
  return declared
}

// The shared teaching fixture repeats the completed passage for every blank; a real lecture keeps one per paragraph.
function oneCompletedText(file, write) {
  const lecture = read(file)
  for (const { teachingContent: teaching } of Object.values(lecture.groups)) {
    const kept = new Map(teaching.completedSourceTexts.map(entry => [entry.textId, teaching.completedSourceTexts.find(other => other.paragraphId === entry.paragraphId)]))
    teaching.completedSourceTexts = [...new Set(kept.values())]
    for (const range of teaching.annotations.flatMap(entry => entry.sourceRanges)) if (kept.has(range.textId)) range.textId = kept.get(range.textId).textId
  }
  // A lecture names the route of its label; the label of this one is wrong.
  const [, article, noun] = Object.values(lecture.blanks)
  article.similarityProfile = { route: 'the-anaphoric', features: [] }
  noun.similarityProfile = { route: 'derived-noun', features: [] }
  write(path.basename(file), lecture)
}

const [ANALYSIS_PDF] = productFiles([ANALYSIS_PDF_EDITION])
// A lecture PDF that shows which lecture it was made from.
function writeAnalysisPdf(directory, analysisDigest) {
  const bytes = productPdfBytes(3, `${ANALYSIS_PDF.path} ${analysisDigest}`)
  writeFileSync(path.join(directory, ANALYSIS_PDF.path), bytes)
  return { ...ANALYSIS_PDF, pageCount: 3, sha256: sha256(bytes), byteLength: bytes.length }
}

/**
 * Freezes stand-in PDFs and records the sealed revision, as hydrating a real one does.
 * @param oldReferences as the first papers were sealed: the list of references does not say which program made it
 * @param analysisPdf the paper has a PDF of its lectures too, as papers with lectures do
 * @param printedFrom the sealed paper whose PDFs this one still has: its words were corrected and went online first (BUB-766)
 */
export function sealPaper(directory, { oldReferences = false, analysisPdf = false, printedFrom } = {}) {
  let projection = freezeReviewFixture(directory)
  if (analysisPdf) {
    const products = read(path.join(directory, PRODUCT_MANIFEST)), { analysisDigest } = projection
    writeFileSync(path.join(directory, PRODUCT_MANIFEST), json({ ...products, analysisDigest, files: [...products.files, writeAnalysisPdf(directory, analysisDigest)] }))
    projection = buildNck1ReviewProjection(directory, { requireAnalyses: true })
  }
  if (printedFrom) {
    rmSync(path.join(directory, 'products'), { recursive: true })
    cpSync(path.join(printedFrom, 'products'), path.join(directory, 'products'), { recursive: true })
    recordPdfBehind({ beforeDirectory: printedFrom, afterDirectory: directory })
    projection = buildNck1ReviewProjection(directory, { requireAnalyses: true })
  }
  if (oldReferences) {
    const [references, products] = [SOURCE_REFERENCES_FILE, PRODUCT_MANIFEST].map(file => path.join(directory, file))
    const { producerVersion: _, ...unnamed } = read(references)
    writeFileSync(references, json(unnamed))
    writeFileSync(products, json({ ...read(products), inputDigest: productInputDigest(directory, reviewBundleFilePaths(directory)) }))
  }
  const manifest = reviewFixtureManifest(directory, projection)
  const revision = { id: REVISION_ID, reviewKind: 'candidate', state: 'pending_review', finalizedAt: '2026-12-01T00:00:00.000Z',
    paperId: manifest.paperId, sourceDigest: manifest.sourceDigest, candidateDigest: manifest.candidateDigest, bundleDigest: manifest.bundleDigest, manifest }
  mkdirSync(path.join(directory, 'signals'), { recursive: true })
  writeFileSync(path.join(directory, 'signals/review-restore.json'), json({ schemaVersion: 'review-restore-v1', origin: ORIGIN, paperId: revision.paperId,
    revisionId: revision.id, bundleDigest: revision.bundleDigest, sealedRevision: revision }))
  if (existsSync(path.join(directory, 'listening-review-v1.json'))) writeListeningBase(directory, loadNck1ReviewSource(directory), REVISION_ID)
  return projection
}

/**
 * Stands in for freeze-products.mjs: the same product list, bound to the same input files, with blank PDFs of the
 * given page counts. The repair reads the counts back from the PDFs itself. As the real one does, it keeps the
 * student PDFs that are there, and makes a PDF of the lectures where the sealed paper has one.
 */
export function standInFreeze(pages = {}) {
  return ([, directory, , replayReferencesFromRevisionId = null]) => {
    const config = read(path.join(directory, 'config.json')), base = hydratedBase(directory), file = path.join(directory, PRODUCT_MANIFEST)
    const kept = existsSync(file) ? read(file) : null
    const { analysisDigest } = base?.revision.manifest.files.some(entry => entry.path === ANALYSIS_PDF.path) ? { analysisDigest: analysisPdfDigest(kept
      ? buildNck1ProductRefreshProjection(directory, { requireAnalyses: true, replayReferencesFromRevisionId }, base) : buildLocalReviewProjection(directory, { requireAnalyses: true })) } : {}
    const noListening = config.listening === ABSENT_BY_EXAM_DESIGN
    const manifest = { schemaVersion: noListening ? 'paper-pdf-products-v3' : 'paper-pdf-products-v1',
      ...(noListening ? { listening: ABSENT_BY_EXAM_DESIGN, economyPageLimit: 8 } : {}),
      paperId: PAPER_ID, paperName: config.provenance.paperName, examDate: { year: config.provenance.year, month: config.provenance.month },
      inputDigest: productInputDigest(directory, reviewBundleFilePaths(directory, null, base)), files: [] }
    mkdirSync(path.join(directory, 'products'), { recursive: true })
    for (const file of manifestProductFiles(manifest)) {
      const same = kept?.files.find(entry => entry.path === file.path)
      if (same) { manifest.files.push(same); continue }
      const pageCount = pages[path.basename(file.path)] ?? PAGES[path.basename(file.path)]
      const bytes = productPdfBytes(pageCount, file.path)
      writeFileSync(path.join(directory, file.path), bytes)
      manifest.files.push({ ...file, pageCount, sha256: sha256(bytes), byteLength: bytes.length })
    }
    if (analysisDigest) Object.assign(manifest, { analysisDigest, files: [...manifest.files, writeAnalysisPdf(directory, analysisDigest)] })
    writeFileSync(file, JSON.stringify(manifest))
    return { status: 0, stdout: '{}', stderr: '' }
  }
}
