// What every repair does once its change is made: the records that name the old paper follow it, the PDFs are printed
// again, and the paper is checked as the server will check it (BUB-743). Nothing here uploads.
//   rebindRecords / retainListeningReview   the records follow the changed source
//   sameContent                             what a command must leave as it was
//   finishRepair                            print, compare with the sealed paper, finalize; takes what the repair changed
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { finalizeContentSubject, finalizeInventory, finalizeProjection } from '../../server/import-review/finalizeComputation.mjs'
import { validateAgentOcrCorrectionReceipt } from '../../server/import-review/importReviewStore.mjs'
import { buildProductPreviewPayload } from '../../server/import-review/reviewSubject.mjs'
import { buildNck1PrintedContentProjection, loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { LISTENING_REVIEW_FILE, listeningReviewSubject, RETAINED_LISTENING_NAVIGATION } from '../../server/paper-import/listeningReview.mjs'
import { NCK1_OCR_CONFIRMATION_FILE_NAME } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { PAPER_PAGINATION_PLAN_FILE_NAME } from '../../server/paper-import/paginationPlan.mjs'
import { PRODUCT_MANIFEST } from '../../server/paper-import/frozenProducts.mjs'
import { isDetachedSourceReferenceRaster, sourceReferenceFigurePath } from '../../server/paper-import/sourceReferenceImages.mjs'
import { LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION } from '../../server/paper-import/sourceReferenceSemantics.mjs'
import { parseSourceReferencesBytes, SOURCE_REFERENCES_FILE, sourceReferenceFigures } from '../../server/paper-import/sourceReferences.mjs'
import { importCanonicalCandidate } from '../../shared/paper-canonical/compiler.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { carryAbsenceReview } from './lib-absence-review.mjs'
import { analysisPdfDigest } from './lib-fast-products.mjs'
import { freezeProducts, freezeWithReplan, lastJson } from './lib-freeze-replan.mjs'
import { rebindDigests } from './lib-text-repair.mjs'
import { namesPaper, sayWrong, wrongFollowsIn } from './repair-follows.mjs'
import { importLocalReviewCandidate, prepareReviewPush, withLocalReviewEvidence } from './review.mjs'

export const MATERIALIZATION_FILE = 'materialization/nck1-source-materialization-v1.json'
export const CONFIRMATION_FILE = `materialization/${NCK1_OCR_CONFIRMATION_FILE_NAME}`
export const OCR_REPORT_FILE = 'agent-ocr-correction-report-v2.json'
export const SUMMARIES_FILE = 'paragraph-summaries-v1.json'
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const jsonText = value => `${JSON.stringify(value, null, 2)}\n`

function fail(message) {
  throw Object.assign(new Error(`返修停下：${message}`), { code: 'REPAIR_STOPPED' })
}

const LISTENING_EVIDENCE = /^listening-review-evidence\//u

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

// A changed paper no longer matches the version of the import rules it was sealed under, so the import takes today's,
// and words nobody touched may print otherwise. `authorityRef` keeps it on the version given.
function importedCandidate(directory, loaded, authorityRef) {
  return authorityRef ? withLocalReviewEvidence(directory, () => importCanonicalCandidate(loaded.sourceInput, undefined, { materializationAuthorityRef: authorityRef }))
    : importLocalReviewCandidate(directory, loaded)
}

function candidateIdentity(directory, authorityRef) {
  const loaded = loadNck1ReviewSource(directory)
  const imported = importedCandidate(directory, loaded, authorityRef)
  if (!imported.candidate) fail(imported.issues[0]?.message ?? '无法重建 Candidate')
  return {
    sourceDigest: imported.candidate.source.sha256,
    candidateDigest: imported.candidate.candidateDigest,
    materializationDigest: digestJson(loaded.materialization),
    issues: imported.issues,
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
function withAbsenceReview({ sealed, bundle, text, authorityRef }) {
  const bound = (directory, sidecar, ref) => ({ sidecar, ...(({ materialization, sourceInput }) => ({ materialization, sourceInput }))(loadNck1ReviewSource(directory)),
    ...(({ sourceDigest, candidateDigest }) => ({ sourceDigest, candidateDigest }))(candidateIdentity(directory, ref)) })
  const old = parseSourceReferencesBytes(readFileSync(path.join(sealed, SOURCE_REFERENCES_FILE)))
  if (!old.wholeDocumentWritingAbsence) return { text, record: null }
  const record = carryAbsenceReview(bound(sealed, old), bound(bundle, parseSourceReferencesBytes(Buffer.from(text)), authorityRef))
  return { text: rebindDigests(text, [[record.subjectDigestBefore, record.subjectDigestAfter]]), record }
}

// The hash swaps that follow a rebound file. A rule file may be named by the hash it was first
// written with; the file keeps its name, so a path to it does too.
export function reboundHashPairs(rebound) {
  return [...rebound.map(entry => [entry.before, entry.after]),
    ...rebound.filter(entry => entry.file.includes(entry.before)).map(entry => [entry.file.replaceAll(entry.before, entry.after), entry.file])]
}

// The files of the source that others name; whoever wrote them (writeSource) has already brought those along.
function sourcePairs(sealed, bundle) {
  const [before, after] = [sealed, bundle].map(directory => [MATERIALIZATION_FILE, CONFIRMATION_FILE].map(file => readFileSync(path.join(directory, file))))
  const said = bytes => [...bytes.map(sha256), digestJson(JSON.parse(bytes[1].toString('utf8')))]
  const now = said(after)
  return said(before).map((value, index) => [value, now[index]])
}

/**
 * Every record that names the sealed paper names the changed one: by its digests, then by the hash of a record that
 * was itself rewritten. Call it once the source is as it will stay.
 * @param authorityRef the version of the import rules the changed paper stays on, the sealed one's `consumption.authorityRef`; without it, today's
 * @param retainedListening the script changed: the listening review keeps its evidence byte for byte (retainListeningReview)
 * @returns { identity, issues, absenceReview, files }: the new digests, what the import finds wrong with the changed paper, the record of a carried review of absent essays, and what was rewritten
 */
export function rebindRecords({ sealed, bundle, retainedListening = false, authorityRef }) {
  const { issues: _, ...oldIdentity } = candidateIdentity(sealed)
  // Before the producer is named: only a sidecar with its sealed bytes may still name the old Candidate.
  const { issues, ...identity } = withSealedReferences(sealed, bundle, () => candidateIdentity(bundle, authorityRef))
  const legacy = nameReferencesProducer(bundle)
  const pairs = Object.keys(oldIdentity).map(key => [oldIdentity[key], identity[key]])
  const rebound = []
  let absenceReview = null
  const references = [sealed, bundle].map(directory => path.join(directory, SOURCE_REFERENCES_FILE)).filter(existsSync)
  const followed = references.length === 2 && sha256(readFileSync(references[0])) !== sha256(readFileSync(references[1])) // writeSource
  const reboundFiles = new Set(legacy || followed ? [SOURCE_REFERENCES_FILE] : [])
  // Retained navigation keeps the finalized evidence byte for byte.
  const kept = name => retainedListening && (LISTENING_EVIDENCE.test(name) || name === LISTENING_REVIEW_FILE)
  const rebindable = name => namesPaper(name) && !kept(name)
  for (const file of jsonFiles(bundle).filter(rebindable)) {
    const bytes = readFileSync(path.join(bundle, file), 'utf8')
    let text = rebindDigests(bytes, pairs)
    if (file === SOURCE_REFERENCES_FILE) ({ text, record: absenceReview } = withAbsenceReview({ sealed, bundle, text, authorityRef }))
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
  // The text was replaced, whatever field it stood in; now look at every field, also in the files nobody rebinds.
  const wrong = wrongFollowsIn({ sealed, bundle, files: jsonFiles(bundle).filter(name => !name.startsWith('signals/') && !kept(name)), pairs: [...pairs, ...hashPairs, ...sourcePairs(sealed, bundle)] })
  if (wrong.length) fail(wrong.map(sayWrong).join('；'))
  return { identity, issues, absenceReview, files: [...reboundFiles] }
}

/** After an edit of the script, or a repair elsewhere on the paper, the clips stay; their review names the paper as it is now. */
export function retainListeningReview(bundle, authorityRef) {
  const file = path.join(bundle, LISTENING_REVIEW_FILE)
  const loaded = loadNck1ReviewSource(bundle)
  const { candidate } = importedCandidate(bundle, loaded, authorityRef)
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

const ANALYSIS_PDF = 'products/analysis.pdf'
const listPdfs = directory => Object.fromEntries(readdirSync(path.join(directory, 'products')).filter(name => name.endsWith('.pdf'))
  .map(name => [name, pdfPages(path.join(directory, 'products', name))]))

/** Makes the PDFs the change asks for. @returns the page counts, and what the printing itself changed */
function print({ bundle, sealed, base, change, without, pageLimits, freeze }) {
  const before = listPdfs(sealed)
  let printed = { replanned: [], extraPages: [], strandedHeadings: [], headingFigures: [] }
  // The PDFs name the files they were made from, so that list is written again beside the same bytes.
  if (change.pdfs === 'lecture') printOnce(freeze, ['--paper-dir', bundle, '--replay-references-from-revision', base.id])
  // Early answer sidecars do not name their producer, and a fresh freeze has no sealed base to replay them from.
  const producerNamed = change.pdfs === 'all' && !without.has('producer') && nameReferencesProducer(bundle)
  if (change.pdfs === 'all') {
    rmSync(path.join(bundle, 'products'), { recursive: true, force: true })
    if (without.has('replan')) printOnce(freeze, ['--paper-dir', bundle, '--parallel'])
    else printed = freezeWithReplan(bundle, pageLimits, freeze)
  }
  const { replanned, extraPages, strandedHeadings, headingFigures, pagesBeforeHeadings } = printed
  // Page counts are compared before headings move: that step may add a page within the limit.
  const reflowed = reflowedPages(listPdfs(bundle), pagesBeforeHeadings)
  let headings = null
  if (!without.has('headings') && (strandedHeadings.length || headingFigures.length)) {
    const beforeDir = mkdtempSync(path.join(tmpdir(), 'eqb-heading-figure-'))
    try {
      headings = moveStrandedHeadings(bundle, strandedHeadings, headingFigures, beforeDir)
      headings.headingFigure = headings.headingFigure.map(row => ({ ...row, sameText: samePrintedText(
        ...[beforeDir, path.join(bundle, 'products')].map(dir => pdfText(path.join(dir, `${row.edition}.pdf`)))) }))
    } finally { rmSync(beforeDir, { recursive: true, force: true }) }
    if (!Object.values(headings).some(rows => rows.length)) headings = null
  }
  return { before, after: listPdfs(bundle), reflowed, headings, replanned, extraPages,
    files: [...(producerNamed ? [SOURCE_REFERENCES_FILE] : []), ...(replanned.length || extraPages.length || headings?.revised.length ? [PAPER_PAGINATION_PLAN_FILE_NAME] : [])] }
}

// The plan of page breaks set by hand goes when none of them fits any more; the upload has to say why.
function outgrownPlan({ replanned }, bundle, base) {
  const gone = replanned.length && !existsSync(path.join(bundle, PAPER_PAGINATION_PLAN_FILE_NAME)) && base.manifest.files.some(file => file.path === PAPER_PAGINATION_PLAN_FILE_NAME)
  return gone ? { removedFiles: [{ path: PAPER_PAGINATION_PLAN_FILE_NAME, reason: `返修后手工排版放不下，${replanned.join('、')} 改用自动排版` }] } : {}
}

function printOnce(freeze, args) {
  const { status } = freeze(args)
  if (status !== 0) fail(`重冻 PDF 失败（freeze-products 退出 ${status}）`)
}

// --- compared with the sealed paper ---------------------------------------------------------------

/** A PDF of the lectures goes where no lecture but listening is left; where `lecturePdf` says so, it comes with the first lecture. */
export function samePdfEditions({ before, after }, change, projection) {
  const lecture = change.lecturePdf === 'may come' || (before['analysis.pdf'] !== undefined && after['analysis.pdf'] === undefined)
    ? Boolean(analysisPdfDigest(projection)) : before['analysis.pdf'] !== undefined
  const expected = [...Object.keys(before).filter(name => name !== 'analysis.pdf'), ...(lecture ? ['analysis.pdf'] : [])]
  if (JSON.stringify(Object.keys(after).sort()) !== JSON.stringify(expected.sort())) fail('重冻后的 PDF 款式与原版不同')
}

export function samePageCounts({ before, after, reflowed, headings }, change) {
  const moved = changedPages({ before, reflowed, after, headingFigure: headings?.headingFigure })
  const lostText = moved.filter(({ reason }) => reason)
  if (lostText.length) fail(`小标题配图重排前后正文不同：${lostText.map(({ name }) => name).join('，')}`)
  const stopped = change.reflow === 'all' ? [] : moved.filter(({ name }) => !change.reflow.includes(name))
  if (stopped.length) fail(`重冻后页数变了：${stopped.map(({ name, from, to }) => `${name} ${from}→${to}`).join('，')}`)
}

function sameStructure(manifest, base) {
  if (manifest.visibleStructureDigest !== base.manifest.visibleStructureDigest) fail('题目结构发生变化')
}

function sameSource(manifest, base) {
  for (const key of ['sourceDigest', 'candidateDigest']) if (manifest[key] !== base.manifest[key]) fail(`${key} 发生变化`)
}

/** Every file that differs from the sealed one belongs to the change, or to the printing of it. */
function onlyNamedFiles({ changed, removed, sealed, change, printed }) {
  const named = new Set([...change.files, ...printed.files])
  // An older sidecar holds its answer figures inside the JSON; the push stores the same bytes as files
  // named by their hash.
  if (named.has(SOURCE_REFERENCES_FILE) && existsSync(path.join(sealed, SOURCE_REFERENCES_FILE))) {
    for (const { figure } of sourceReferenceFigures(readJson(path.join(sealed, SOURCE_REFERENCES_FILE)))) {
      if (!isDetachedSourceReferenceRaster(figure.raster)) named.add(sourceReferenceFigurePath(figure.raster.sha256))
    }
  }
  // Which PDFs there are is compared by samePdfEditions. Those the change does not print keep their bytes; an older
  // list of them may still be bound to today's rule for what they were made from.
  const printedFile = { all: file => file.startsWith('products/'), lecture: file => [PRODUCT_MANIFEST, ANALYSIS_PDF].includes(file), none: file => file === PRODUCT_MANIFEST }[change.pdfs]
  const unexpected = [...changed.filter(file => !named.has(file)), ...removed.filter(file => !change.gone.includes(file) && !printed.files.includes(file))].filter(file => !printedFile(file))
  if (unexpected.length) fail(`返修改到了不该改的文件：${unexpected.join('，')}`)
}

// --- as the server will check it ------------------------------------------------------------------

// Where the PDFs stay behind the text, the server compares it with the published paper they were made from (BUB-766).
// Here that can only be the sealed paper itself.
function pdfSourceHere({ bundle, sealed, base }) {
  const file = path.join(bundle, PRODUCT_MANIFEST)
  if (!existsSync(file) || readJson(file).behind?.typesetFrom.revisionId !== base.id) return null
  const projection = buildNck1PrintedContentProjection(sealed, { requireAnalyses: true }, { revision: base, directory: sealed })
  return { directory: sealed, manifest: base.manifest, preview: buildProductPreviewPayload({ id: base.id }, projection) }
}

/** Finalizes the bundle here, against the sealed base, as the server will after the upload. @returns its projection */
export function finalizeHere({ bundle, sealed, base, manifest, without = new Set() }) {
  const local = { ...manifest, manifest, id: 'rev-local-repair', reviewKind: 'candidate',
    rendererBuildId: manifest.producerBuildId, evidenceBase: { revision: base, directory: sealed },
    pdfSource: pdfSourceHere({ bundle, sealed, base }) }
  const projection = finalizeProjection(bundle, local)
  if (projection.ocrCorrectionReport && !without.has('receipt')) {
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

const digestOf = value => digestJson(value ?? null)
const CONTENT = {
  materialization: ['源稿', projection => digestOf(projection.materialization)],
  questions: ['题目', projection => digestOf(projection.paperAsset.content.questions)],
  answers: ['答案', projection => digestOf(projection.paperAsset.answerKey)],
  analysis: ['讲评', projection => projection.analysisDigest],
  listeningReview: ['听力复核', projection => digestOf(projection.reviewedListening?.review)],
  listeningGroups: ['听力分段', projection => digestOf(projection.reviewedListening?.review.groups)],
}

/** For a command that must leave these parts of the paper as they were (CONTENT). @returns the digest of each, before and after */
export function sameContent(before, after, parts) {
  const digests = projection => Object.fromEntries(parts.map(part => [part, CONTENT[part][1](projection)]))
  const was = digests(before), now = digests(after)
  const changed = parts.filter(part => was[part] !== now[part])
  if (changed.length) fail(`不该变的内容变了：${changed.map(part => CONTENT[part][0]).join('，')}`)
  return { before: was, after: now }
}

// What a command may say it does without, each by its name. A command that gains one drops the name.
const GATES = ['producer', 'replan', 'headings', 'files', 'editions', 'pages', 'structure', 'receipt']

/**
 * Prints a repaired bundle and checks it; it stops at the first thing the change does not account for.
 * @param change what the repair changed:
 *   files       the files that may differ or be new, PDFs aside
 *   gone        the files that may be gone (none)
 *   sourceKept  the source and the Candidate are still the sealed ones
 *   answers     the corrected answers, { questionId, correctedAnswer }, that the paper must now show (none)
 *   pdfs        which are made again: 'all'; 'lecture', only the one of the lectures; or 'none'
 *   lecturePdf  'may come': the paper may get its first PDF of the lectures (it stays as it was)
 *   reflow      the PDFs whose page count may change, or 'all' (none)
 * @param without the steps and checks this command does not have, by name (GATES)
 * @param printed the PDFs in the bundle are already the ones `pdfs` speaks of
 * @param push options of prepareReviewPush
 */
export function finishRepair({ bundle, sealed, base, change, without = [], printed = false, push = {}, pageLimits, freeze = freezeProducts }) {
  const unknown = without.filter(name => !GATES.includes(name))
  if (unknown.length) throw new Error(`没有这一条核对：${unknown.join('，')}`)
  const skipped = new Set(without), has = name => !skipped.has(name)
  change = { files: [], gone: [], answers: [], reflow: [], ...change }
  const made = printed ? { before: listPdfs(sealed), after: listPdfs(bundle), reflowed: listPdfs(bundle), headings: null, replanned: [], extraPages: [], files: [] }
    : print({ bundle, sealed, base, change, without: skipped, pageLimits, freeze })
  if (has('pages')) samePageCounts(made, change)
  const { manifest } = prepareReviewPush(bundle, { ...push, expectedBaseRevisionId: base.id, ...outgrownPlan(made, bundle, base) })
  if (has('structure')) sameStructure(manifest, base)
  if (change.sourceKept) sameSource(manifest, base)
  const said = ({ sha256: digest, byteLength, mediaType, role }) => [digest, byteLength, mediaType, role].join()
  const sealedFiles = new Map(base.manifest.files.map(file => [file.path, said(file)])), now = new Set(manifest.files.map(file => file.path))
  const changed = manifest.files.filter(file => sealedFiles.get(file.path) !== said(file)).map(file => file.path)
  const removed = [...sealedFiles.keys()].filter(file => !now.has(file))
  if (has('files')) onlyNamedFiles({ changed, removed, sealed, change, printed: made })
  const projection = finalizeHere({ bundle, sealed, base, manifest, without: skipped })
  if (has('editions')) samePdfEditions(made, change, projection)
  answersApplied(projection, change.answers)
  const { before, after, headings, replanned, extraPages } = made
  return { manifest, projection, changed, removed, pdfPages: { before, after }, replanned, extraPages, headings,
    // An old PDF of a listening lecture alone is dropped by the freeze; the receipt says so.
    analysisRetired: before['analysis.pdf'] !== undefined && after['analysis.pdf'] === undefined }
}
