// What every repair does once its change is made: the records that name the old paper follow it, the PDFs are printed
// again, and the paper is checked as the server will check it (BUB-743). Nothing here uploads.
//   rebindRecords / retainListeningReview   the records follow the changed source
//   finishRepair                            print, compare with the sealed paper, finalize
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { finalizeContentSubject, finalizeInventory, finalizeProjection } from '../../server/import-review/finalizeComputation.mjs'
import { validateAgentOcrCorrectionReceipt } from '../../server/import-review/importReviewStore.mjs'
import { loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { LISTENING_STAGED_ANALYSIS_FILE_NAME } from '../../server/paper-import-ai/analyzeListening.mjs'
import { ANSWER_CORRECTIONS_FILE } from '../../server/paper-import/answerCorrections.mjs'
import { LISTENING_INSTRUCTION_CORRECTION_FILE } from '../../server/paper-import/listeningInstructionCorrection.mjs'
import { LISTENING_RECORDING_CHECK_FILE } from '../../server/paper-import/listeningRecordingCheckFile.mjs'
import { LISTENING_REVIEW_FILE, listeningReviewSubject, RETAINED_LISTENING_NAVIGATION } from '../../server/paper-import/listeningReview.mjs'
import { NCK1_OCR_CONFIRMATION_FILE_NAME } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { PAPER_PAGINATION_PLAN_FILE_NAME } from '../../server/paper-import/paginationPlan.mjs'
import { PARAGRAPH_JOIN_REVIEW_FILE } from '../../server/paper-import/paragraphJoinReview.mjs'
import { isDetachedSourceReferenceRaster, sourceReferenceFigurePath } from '../../server/paper-import/sourceReferenceImages.mjs'
import { LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION } from '../../server/paper-import/sourceReferenceSemantics.mjs'
import { parseSourceReferencesBytes, SOURCE_REFERENCES_FILE, sourceReferenceFigures } from '../../server/paper-import/sourceReferences.mjs'
import { SPELLING_REVIEW_FILE } from '../../server/paper-import/spellingReview.mjs'
import { WRITING_GIVENS_REVIEW_FILE } from '../../server/paper-import/writingGivensReview.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { carryAbsenceReview } from './lib-absence-review.mjs'
import { analysisPdfRetired } from './lib-fast-products.mjs'
import { freezeWithReplan, lastJson } from './lib-freeze-replan.mjs'
import { rebindDigests } from './lib-text-repair.mjs'
import { buildLocalReviewProjection, importLocalReviewCandidate, prepareReviewPush } from './review.mjs'

export const MATERIALIZATION_FILE = 'materialization/nck1-source-materialization-v1.json'
export const CONFIRMATION_FILE = `materialization/${NCK1_OCR_CONFIRMATION_FILE_NAME}`
export const OCR_REPORT_FILE = 'agent-ocr-correction-report-v2.json'
export const SUMMARIES_FILE = 'paragraph-summaries-v1.json'
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const jsonText = value => `${JSON.stringify(value, null, 2)}\n`

function fail(message) {
  throw Object.assign(new Error(`返修停下：${message}`), { code: 'REPAIR_STOPPED' })
}

// --- which file follows which change ------------------------------------------------------------

// Files whose content is the sealed source or this repair's own declaration; never rebound.
export const NOT_REBOUND = /^(?:materialization|signals|source|products)\/|^analysis-[a-z-]+\.json$|^spelling-review-v1\.json$|^answer-corrections\.json$|^config\.json$|^universal-source-manifest\.json$/u

const LISTENING_EVIDENCE = /^listening-review-evidence\//u
// A source written again (writeSource in repair-from-walk.mjs) takes these with it.
const FOLLOWS_SOURCE = [MATERIALIZATION_FILE, CONFIRMATION_FILE, SPELLING_REVIEW_FILE, OCR_REPORT_FILE, PARAGRAPH_JOIN_REVIEW_FILE, LISTENING_INSTRUCTION_CORRECTION_FILE, WRITING_GIVENS_REVIEW_FILE, ANSWER_CORRECTIONS_FILE]

/** Whether the change a repair names (see finishRepair) accounts for a file that differs from the sealed one. */
function accountsFor({ applied, sealed, planChanged }) {
  // An older sidecar holds its answer figures inside the JSON; the push stores the same bytes as files
  // named by their hash.
  const sidecar = existsSync(path.join(sealed, SOURCE_REFERENCES_FILE)) ? readJson(path.join(sealed, SOURCE_REFERENCES_FILE)) : null
  const detached = new Set(sidecar ? sourceReferenceFigures(sidecar).filter(({ figure }) => !isDetachedSourceReferenceRaster(figure.raster))
    .map(({ figure }) => sourceReferenceFigurePath(figure.raster.sha256)) : [])
  return file => file.startsWith('products/') || (applied.reboundFiles.includes(SOURCE_REFERENCES_FILE) && detached.has(file)) || applied.lectureFiles.includes(file)
    || (applied.answerItems.length && file === ANSWER_CORRECTIONS_FILE)
    || ((applied.changes.length || applied.joins.length) && file === SPELLING_REVIEW_FILE) || applied.reboundFiles.includes(file)
    || (applied.joins.length && [PARAGRAPH_JOIN_REVIEW_FILE, SUMMARIES_FILE].includes(file))
    || (applied.restored.length && FOLLOWS_SOURCE.includes(file))
    || applied.restored.some(entry => entry.added?.includes(file)) || (applied.restored.some(entry => entry.paragraphs) && file === SUMMARIES_FILE)
    || (applied.givensAdded && file === WRITING_GIVENS_REVIEW_FILE)
    || (applied.recordingChecked && file === LISTENING_RECORDING_CHECK_FILE)
    || (applied.listeningChanged && file === LISTENING_REVIEW_FILE) || applied.evidenceFiles.includes(file)
    || (applied.policyUpgraded && file === 'config.json')
    || (planChanged && file === PAPER_PAGINATION_PLAN_FILE_NAME)
}

// --- the records that name the paper ------------------------------------------------------------

// Papers sealed before source references named their producer (v1–v5) replay as v17 through the sealed
// receipt only. A changed bundle is a new admission, so it must name that version (BUB-597).
export function unversionedReferences(directory) {
  const file = path.join(directory, SOURCE_REFERENCES_FILE)
  const sidecar = existsSync(file) ? readJson(file) : null
  return sidecar && !Object.hasOwn(sidecar, 'producerVersion') && /^source-references-v[1-5]$/u.test(sidecar.schemaVersion)
    ? sidecar : null
}

export function nameReferencesProducer(bundle) {
  const sidecar = unversionedReferences(bundle)
  if (!sidecar) return false
  writeFileSync(path.join(bundle, SOURCE_REFERENCES_FILE), jsonText({ ...sidecar, producerVersion: LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION }))
  return true
}

// A paper without a listening review finds its Candidate through its references, and only their sealed
// bytes may still name the old one. References rewritten in this run (recaptured essays) step aside meanwhile.
export function withSealedReferences(sealed, bundle, compute) {
  const files = [sealed, bundle].map(directory => path.join(directory, SOURCE_REFERENCES_FILE))
  if (!files.every(file => existsSync(file))) return compute()
  const [before, after] = files.map(file => readFileSync(file))
  if (before.equals(after)) return compute()
  writeFileSync(files[1], before)
  try { return compute() } finally { writeFileSync(files[1], after) }
}

function candidateIdentity(directory) {
  const loaded = loadNck1ReviewSource(directory)
  const imported = importLocalReviewCandidate(directory, loaded)
  return {
    sourceDigest: imported.candidate.source.sha256,
    candidateDigest: imported.candidate.candidateDigest,
    materializationDigest: digestJson(loaded.materialization),
  }
}

export function jsonFiles(directory, prefix = '') {
  return readdirSync(path.join(directory, prefix)).flatMap(name => {
    const relative = prefix ? `${prefix}/${name}` : name
    return statSync(path.join(directory, relative)).isDirectory() ? jsonFiles(directory, relative)
      : relative.endsWith('.json') ? [relative] : []
  })
}

// The rebound sidecar text with the review of absent writing samples carried over, and the record of it.
function withAbsenceReview({ sealed, bundle, text }) {
  const bound = (directory, sidecar) => ({ sidecar, ...(({ materialization, sourceInput }) => ({ materialization, sourceInput }))(loadNck1ReviewSource(directory)),
    ...(({ sourceDigest, candidateDigest }) => ({ sourceDigest, candidateDigest }))(candidateIdentity(directory)) })
  const old = parseSourceReferencesBytes(readFileSync(path.join(sealed, SOURCE_REFERENCES_FILE)))
  if (!old.wholeDocumentWritingAbsence) return { text, record: null }
  const record = carryAbsenceReview(bound(sealed, old), bound(bundle, parseSourceReferencesBytes(Buffer.from(text))))
  return { text: rebindDigests(text, [[record.subjectDigestBefore, record.subjectDigestAfter]]), record }
}

// The hash swaps that follow a rebound file. A rule file may be named by the hash it was first
// written with; the file keeps its name, so a path to it does too.
export function reboundHashPairs(rebound) {
  return [...rebound.map(entry => [entry.before, entry.after]),
    ...rebound.filter(entry => entry.file.includes(entry.before)).map(entry => [entry.file.replaceAll(entry.before, entry.after), entry.file])]
}

/**
 * Every record that names the sealed paper names the changed one: by its digests, then by the hash of a record that
 * was itself rewritten. Call it once the source is as it will stay.
 * @param retainedListening the script changed: the listening review keeps its evidence byte for byte (retainListeningReview)
 * @returns { identity, absenceReview, files }: the new digests, the record of a carried review of absent essays, and what was rewritten
 */
export function rebindRecords({ sealed, bundle, retainedListening = false }) {
  const oldIdentity = candidateIdentity(sealed)
  // Before the producer is named: only a sidecar with its sealed bytes may still name the old Candidate.
  const identity = withSealedReferences(sealed, bundle, () => candidateIdentity(bundle))
  const legacy = nameReferencesProducer(bundle)
  const pairs = Object.keys(oldIdentity).map(key => [oldIdentity[key], identity[key]])
  const rebound = []
  let absenceReview = null
  const references = [sealed, bundle].map(directory => path.join(directory, SOURCE_REFERENCES_FILE)).filter(existsSync)
  const followed = references.length === 2 && sha256(readFileSync(references[0])) !== sha256(readFileSync(references[1])) // writeSource
  const reboundFiles = new Set(legacy || followed ? [SOURCE_REFERENCES_FILE] : [])
  // Retained navigation keeps the finalized evidence byte for byte.
  const rebindable = name => !NOT_REBOUND.test(name) && !(retainedListening && (LISTENING_EVIDENCE.test(name) || name === LISTENING_REVIEW_FILE))
  for (const file of jsonFiles(bundle).filter(rebindable)) {
    const bytes = readFileSync(path.join(bundle, file), 'utf8')
    let text = rebindDigests(bytes, pairs)
    if (file === SOURCE_REFERENCES_FILE) ({ text, record: absenceReview } = withAbsenceReview({ sealed, bundle, text }))
    if (text !== bytes) {
      writeFileSync(path.join(bundle, file), text)
      rebound.push({ file, before: createHash('sha256').update(bytes).digest('hex'), after: createHash('sha256').update(text).digest('hex') })
      reboundFiles.add(file)
    }
  }
  // Files that record another rebound file's hash (listening review → its rule evidence).
  const hashPairs = reboundHashPairs(rebound)
  for (const file of jsonFiles(bundle).filter(rebindable)) {
    const bytes = readFileSync(path.join(bundle, file), 'utf8')
    const text = rebindDigests(bytes, hashPairs)
    if (text !== bytes) { writeFileSync(path.join(bundle, file), text); reboundFiles.add(file) }
  }
  return { identity, absenceReview, files: [...reboundFiles] }
}

/** After an edit of the script, or a repair elsewhere on the paper, the clips stay; their review names the paper as it is now. */
export function retainListeningReview(bundle) {
  const file = path.join(bundle, LISTENING_REVIEW_FILE)
  const loaded = loadNck1ReviewSource(bundle)
  const { candidate } = importLocalReviewCandidate(bundle, loaded)
  writeFileSync(file, jsonText({ ...readJson(file), subject: listeningReviewSubject(loaded, candidate), method: RETAINED_LISTENING_NAVIGATION }))
}

// --- printing -----------------------------------------------------------------------------------

export function pdfPages(file) {
  try {
    const info = execFileSync('pdfinfo', [file], { encoding: 'utf8' })
    return Number(/^Pages:\s+(\d+)/mu.exec(info)?.[1] ?? NaN)
  } catch { return null }
}

// BUB-686: a repair prints the paper again anyway, so an old saved plan which leaves a section
// heading alone at the foot of a page is revised here. What cannot move within the page limit
// keeps its layout and is named in the receipt. BUB-688: so is a plan made before the
// heading+figure rule, which left most of a page empty; `beforeDir` gets those PDFs without it.
function moveStrandedHeadings(bundle, stranded, headingFigures, beforeDir) {
  const run = spawnSync(process.execPath, [path.join(import.meta.dirname, 'freeze-products.mjs'), '--keep-headings',
    '--paper-dir', bundle, '--stranded', stranded.join(','), '--heading-figure', headingFigures.join(','), '--before-dir', beforeDir], { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' })
  if (run.status !== 0) fail(`页底标题重排失败（退出 ${run.status}）`)
  const report = lastJson(run.stdout)
  if (report.revised.length) {
    rmSync(path.join(bundle, 'products'), { recursive: true, force: true })
    const again = freezeWithReplan(bundle)
    if (again.replanned.length) fail(`页底标题重排后 PDF 排不下：${again.replanned.join('、')}`)
  }
  return report
}

// Page counts of a freeze as they were before any heading moved.
export const reflowedPages = (pages, pagesBeforeHeadings = {}) => Object.fromEntries(Object.entries(pages)
  .map(([name, count]) => [name, pagesBeforeHeadings[name.replace(/\.pdf$/u, '')] ?? count]))

// The printed characters without page numbers and spacing, in no order: another font size wraps table
// cells and paired options elsewhere, and pdftotext then reads the same text in another order. A lost,
// repeated or changed character still shows.
const printedText = text => text.replace(/英语试题\s*第\s*\d+\s*页\s*[（(]\s*共\s*\d+\s*页\s*[）)]/gu, '').replace(/\s+/gu, '').split('').sort().join('')
export const samePrintedText = (a, b) => printedText(a) === printedText(b)
const pdfText = file => execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

/**
 * Editions whose page count changed without leave. `headingFigure` rows are editions replanned
 * with the heading+figure rule (BUB-688): `before` is their page count without the rule, and
 * `sameText` whether both PDFs print the same characters. Such an edition may lose the empty page
 * and nothing else.
 */
export function changedPages({ before, reflowed, after, headingFigure = [] }) {
  const rows = new Map(headingFigure.map(row => [`${row.edition}.pdf`, row]))
  return Object.keys(before).filter(name => Object.hasOwn(after, name)).flatMap((name) => {
    const row = rows.get(name)
    if (!row) return before[name] === reflowed[name] ? [] : [{ name, from: before[name], to: reflowed[name] }]
    if (!row.sameText) return [{ name, from: before[name], to: after[name], reason: '正文不同' }]
    if (reflowed[name] === before[name] || after[name] === before[name] || (row.pageCount.before === before[name] && after[name] < before[name])) return []
    return [{ name, from: before[name], to: after[name] }]
  })
}

/** Prints the changed paper; what the change does not reach keeps its sealed PDFs byte for byte. */
function printAgain({ bundle, base, applied, pageLimits, freeze }) {
  const listPdfs = () => Object.fromEntries(readdirSync(path.join(bundle, 'products')).filter(name => name.endsWith('.pdf'))
    .map(name => [name, pdfPages(path.join(bundle, 'products', name))]))
  const before = listPdfs()
  // Search metadata is not printed, nor are a new clip and its sentence times: a run that changed nothing else
  // keeps the sealed PDFs byte for byte. An old lecture PDF would print the lecture, so it is made again.
  const samePaper = !applied.changes.length && !applied.joins.length && !applied.answerItems.length && !applied.givensAdded && !applied.restored.length
  const newClipsOnly = samePaper && !applied.labels.length && !applied.notes.length && applied.newClips > 0 && !before['analysis.pdf']
    && applied.lectureFiles.every(file => file === LISTENING_STAGED_ANALYSIS_FILE_NAME)
  const metadataOnly = newClipsOnly || (samePaper && applied.labels.length > 0 && !applied.lectureFiles.length && !applied.listeningChanged && !applied.notes.length)
  // The PDFs name the files they were made from, so that list is written again beside the same bytes, as for a new lecture.
  if (newClipsOnly) {
    const kept = spawnSync(process.execPath, [path.join(import.meta.dirname, 'freeze-products.mjs'), '--paper-dir', bundle,
      '--replay-references-from-revision', base.id], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (kept.status !== 0) fail(`保留原 PDF 失败（退出 ${kept.status}）`)
  }
  // Early answer sidecars do not name their producer, and a fresh freeze has no sealed base to replay them from.
  if (!metadataOnly && nameReferencesProducer(bundle)) applied.reboundFiles.push(SOURCE_REFERENCES_FILE)
  if (!metadataOnly) rmSync(path.join(bundle, 'products'), { recursive: true })
  const { replanned, extraPages, strandedHeadings, headingFigures, pagesBeforeHeadings } = metadataOnly
    ? { replanned: [], extraPages: [], strandedHeadings: [], headingFigures: [] } : freezeWithReplan(bundle, pageLimits, freeze)
  // Page counts are compared before headings move: that step may add a page within the limit.
  const reflowed = reflowedPages(listPdfs(), pagesBeforeHeadings)
  let headings = null
  if (strandedHeadings.length || headingFigures.length) {
    const beforeDir = mkdtempSync(path.join(tmpdir(), 'eqb-heading-figure-'))
    try {
      headings = moveStrandedHeadings(bundle, strandedHeadings, headingFigures, beforeDir)
      headings.headingFigure = headings.headingFigure.map(row => ({ ...row, sameText: samePrintedText(
        ...[beforeDir, path.join(bundle, 'products')].map(dir => pdfText(path.join(dir, `${row.edition}.pdf`)))) }))
    } finally { rmSync(beforeDir, { recursive: true, force: true }) }
    if (!Object.values(headings).some(rows => rows.length)) headings = null
  }
  const after = listPdfs()
  // The receipt says so when the freeze dropped an old listening-only lecture PDF.
  const analysisRetired = !newClipsOnly && analysisPdfRetired(before, after, buildLocalReviewProjection(bundle))
  return { before, after, reflowed, headings, replanned, extraPages, analysisRetired }
}

// --- compared with the sealed paper ---------------------------------------------------------------

function samePdfEditions({ before, after, analysisRetired }) {
  const expected = Object.keys(before).filter(name => !(analysisRetired && name === 'analysis.pdf'))
  if (JSON.stringify(Object.keys(after).sort()) !== JSON.stringify(expected.sort())) fail('重冻后的 PDF 款式与原版不同')
}

export function samePageCounts({ before, after, reflowed, headings }, applied) {
  // A run that only moves clips prints the same words; the lecture PDF then changes pages only because its layout is newer (BUB-682).
  const clipsOnly = applied.listeningChanged && !applied.restoredListening && !applied.changes.length && !applied.answerItems.length && applied.lectureFiles.every(name => name === 'analysis-listening.json')
  const moved = changedPages({ before, reflowed, after, headingFigure: headings?.headingFigure })
    .filter(({ name }) => !(clipsOnly && name === 'analysis.pdf'))
  const lostText = moved.filter(({ reason }) => reason)
  if (lostText.length) fail(`小标题配图重排前后正文不同：${lostText.map(({ name }) => name).join('，')}`)
  // A joined paragraph, a restored line, a table that was a picture or an added given line may reflow; a run that also edits text must keep every page.
  if (moved.length && ((!applied.joins.length && !applied.givensAdded && !applied.restored.length) || applied.changes.length)) fail(`重冻后页数变了：${moved.map(({ name, from, to }) => `${name} ${from}→${to}`).join('，')}`)
}

function sameStructure(manifest, base) {
  if (manifest.visibleStructureDigest !== base.manifest.visibleStructureDigest) fail('题目结构发生变化')
}

function sameSource(manifest, base) {
  for (const key of ['sourceDigest', 'candidateDigest']) if (manifest[key] !== base.manifest[key]) fail(`${key} 发生变化`)
}

/** Every file that differs from the sealed one belongs to the change. @returns the files that differ */
function onlyDeclaredFiles({ manifest, base, sealed, applied, planChanged, analysisRetired }) {
  const baseFiles = new Map(base.manifest.files.map(file => [file.path, file.sha256]))
  const changed = manifest.files.filter(file => baseFiles.get(file.path) !== file.sha256).map(file => file.path)
  const removed = [...baseFiles.keys()].filter(file => !manifest.files.some(entry => entry.path === file)
    && !(analysisRetired && file === 'products/analysis.pdf') && !applied.restored.some(entry => entry.removed?.includes(file)) && !applied.evidenceFiles.includes(file))
  const declared = accountsFor({ applied, sealed, planChanged })
  const unexpected = [...changed.filter(file => !declared(file)), ...removed]
  if (unexpected.length) fail(`返修改到了不该改的文件：${unexpected.join('，')}`)
  return changed
}

// --- as the server will check it ------------------------------------------------------------------

/** Finalizes the bundle here, against the sealed base, as the server will after the upload. @returns its projection */
export function finalizeHere({ bundle, sealed, base, manifest }) {
  const local = { ...manifest, manifest, id: 'rev-local-repair', reviewKind: 'candidate',
    rendererBuildId: manifest.producerBuildId, evidenceBase: { revision: base, directory: sealed } }
  const projection = finalizeProjection(bundle, local)
  if (projection.ocrCorrectionReport) {
    validateAgentOcrCorrectionReceipt(projection.ocrCorrectionReport, readJson(path.join(sealed, 'signals/agent-proofreading-receipt.json')),
      JSON.parse(Buffer.from(projection.sourceInput.materializationBytes).toString('utf8')))
  }
  const inventory = finalizeInventory(bundle, local, projection)
  if (JSON.stringify(inventory) !== JSON.stringify(manifest.files.map(file => `${file.path}\0${file.mediaType}\0${file.role}`).sort())) {
    fail('本地 finalize 文件清单不符')
  }
  const subject = finalizeContentSubject(bundle, local, projection)
  if (!subject.ok) fail(`本地 finalize 失败：${subject.reasonCode}`)
  return projection
}

function answersApplied(projection, items) {
  const answers = projection.paperAsset.answerKey?.answers ?? {}
  const missed = items.filter(item => answers[item.questionId]?.answer !== item.correctedAnswer)
  if (missed.length) fail(`本地投影的生效答案没变：${missed.map(item => item.questionId).join('，')}`)
}

/**
 * Prints a repaired bundle again and checks it; it stops at the first thing the change does not account for.
 * @param applied what the repair changed, as applyRepairs in repair-from-walk.mjs returns it; accountsFor reads the files off it
 */
export function finishRepair({ bundle, sealed, base, applied, pageLimits, freeze }) {
  const printed = printAgain({ bundle, base, applied, pageLimits, freeze })
  const { before, after, headings, replanned, extraPages, analysisRetired } = printed
  samePdfEditions(printed)
  samePageCounts(printed, applied)
  const { manifest } = prepareReviewPush(bundle, { expectedBaseRevisionId: base.id })
  sameStructure(manifest, base)
  if (!applied.changes.length && !applied.joins.length && !applied.givensAdded && !applied.restored.length) sameSource(manifest, base)
  const changed = onlyDeclaredFiles({ manifest, base, sealed, applied, analysisRetired,
    planChanged: replanned.length || extraPages.length || headings?.revised.length })
  answersApplied(finalizeHere({ bundle, sealed, base, manifest }), applied.answerItems)
  return { manifest, changed, pdfPages: { before, after }, replanned, extraPages, headings, analysisRetired }
}
