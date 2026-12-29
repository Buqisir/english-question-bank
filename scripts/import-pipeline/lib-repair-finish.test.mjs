// Every check behind a repair (lib-repair-finish.mjs) stops what it is there to stop (BUB-743): each gets a sealed invented
// paper with one thing wrong, and nothing of the repair that would have made it. The commands themselves run whole in
// repair-from-walk-whole*.test.mjs and repair-commands-whole*.test.mjs.
import { deepStrictEqual, equal, throws } from 'node:assert/strict'
import { appendFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test, { after, before } from 'node:test'
import { capturePaper, PAPER_ID, standInFreeze } from '../../test-fixtures/paper-import/repair-whole-v1/fixture.mjs'
import { workshop } from '../../test-fixtures/paper-import/repair-whole-v1/run.mjs'
import { productPdfBytes } from '../../test-fixtures/paper-import/frozen-products-v1/fixture.mjs'
import { PRODUCT_MANIFEST } from '../../server/paper-import/frozenProducts.mjs'
import { nck1OcrSourceSetDigest } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { finalizeHere, finishRepair, MATERIALIZATION_FILE, OCR_REPORT_FILE, rebindRecords, sameContent, samePageCounts, samePdfEditions } from './lib-repair-finish.mjs'
import { writeSource } from './repair-from-walk.mjs'
import { hydratedEvidenceBase, prepareReviewPush } from './review.mjs'

const shop = workshop()
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const write = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
const LECTURE = 'analysis-reading-a.json', METADATA = 'public-search-metadata-v1.json'
const NOTHING = { files: [], sourceKept: true, pdfs: 'all' }, LECTURE_CHANGED = { ...NOTHING, files: [LECTURE] }

/** Puts other bytes in the place of a PDF, and says so in the list of PDFs. */
function rebind(bundle, file) {
  const list = path.join(bundle, PRODUCT_MANIFEST), manifest = read(list), bytes = Buffer.from(productPdfBytes(2, 'another'))
  writeFileSync(path.join(bundle, file), bytes)
  Object.assign(manifest.files.find(entry => entry.path === file), { sha256: sha256(bytes), byteLength: bytes.length })
  writeFileSync(list, JSON.stringify(manifest))
}

let sealed, runs = 0
before(async () => { sealed = (await shop.seal('paper', capturePaper())).directory })
after(() => shop.close())

const copy = () => {
  const bundle = path.join(path.dirname(sealed), `bundle-${runs += 1}`)
  cpSync(sealed, bundle, { recursive: true })
  return bundle
}
/**
 * A repair that rewrote a lecture and did it right, but for what `spoil` does to its bundle, `was` to the sealed paper,
 * `base` to the sealed record or `pages` to the PDFs.
 */
function finish({ spoil = () => {}, was = null, base = value => value, change = LECTURE_CHANGED, pages, ...options } = {}) {
  const bundle = copy(), lecture = path.join(bundle, LECTURE), before = was ? copy() : sealed
  writeFileSync(lecture, `${readFileSync(lecture, 'utf8')}\n`)
  spoil(bundle)
  was?.(before)
  return finishRepair({ bundle, sealed: before, base: base(structuredClone(hydratedEvidenceBase(sealed).revision)), change, freeze: standInFreeze(pages), ...options })
}
const differs = key => base => { base.manifest[key] = `sha256:${'0'.repeat(64)}`; return base }

test('a repair that is right is let through, with the file it changed', () => {
  const { changed, pdfPages } = finish()
  deepStrictEqual(changed.filter(file => !file.startsWith('products/')), [LECTURE])
  deepStrictEqual(pdfPages.after, pdfPages.before)
})

test('PDFs: another set of editions, or another number of pages', () => {
  const old = paper => cpSync(path.join(paper, 'products/answerOnly.pdf'), path.join(paper, 'products/oldEdition.pdf'))
  throws(() => finish({ was: old }), /PDF 款式与原版不同/u)
  throws(() => finish({ pages: { 'answerOnly.pdf': 3 } }), /页数变了：answerOnly\.pdf 2→3/u)
  // A joined paragraph may move the page breaks, but never with other words on the page.
  equal(finish({ pages: { 'answerOnly.pdf': 3 }, change: { ...LECTURE_CHANGED, reflow: ['answerOnly.pdf'] } }).pdfPages.after['answerOnly.pdf'], 3)
  equal(finish({ pages: { 'answerOnly.pdf': 3 }, change: { ...LECTURE_CHANGED, reflow: 'all' } }).pdfPages.after['answerOnly.pdf'], 3)
  const headings = { headingFigure: [{ edition: 'economy8', pageCount: { before: 8, after: 7 }, sameText: false }] }
  throws(() => samePageCounts({ before: { 'economy8.pdf': 8 }, after: { 'economy8.pdf': 7 }, reflowed: { 'economy8.pdf': 7 }, headings }, { reflow: 'all' }), /重排前后正文不同：economy8\.pdf/u)
})

test('PDFs: where the lectures may bring their first one, it is there for full lectures and not for listening alone', () => {
  const [four, five] = [{}, { 'analysis.pdf': 3 }].map(more => ({ 'answerOnly.pdf': 2, 'economy8.pdf': 8, ...more }))
  const listening = { importProfile: 'public-paper-v1', analysisDigest: 'sha256:a', analysisSidecars: { 'listening-analysis-v1.json': {} } }
  const full = { ...listening, analysisSidecars: { ...listening.analysisSidecars, 'reading-choice-analysis-v1.json': {} } }
  const may = { lecturePdf: 'may come' }
  for (const [before, after, change, projection] of [[four, four, may, listening], [four, five, may, full], [five, five, may, full], [five, four, may, listening], [five, four, {}, listening]]) samePdfEditions({ before, after }, change, projection)
  for (const [before, after, change, projection] of [[four, four, may, full], [five, four, may, full], [five, four, {}, full], [four, five, {}, full]]) {
    throws(() => samePdfEditions({ before, after }, change, projection), /PDF 款式与原版不同/u)
  }
})

test('a file with the same bytes that is now something else on the paper stops it', () => {
  const was = key => base => { Object.assign(base.manifest.files.find(file => file.path === 'analysis-cloze.json'), key); return base }
  for (const key of [{ role: 'other' }, { mediaType: 'text/plain' }]) throws(() => finish({ base: was(key) }), /不该改的文件：analysis-cloze\.json/u)
})

test('PDFs that the change does not reach are not made again, and may not differ', () => {
  const run = (pdfs, options) => {
    const asked = []
    const result = finish({ change: { ...LECTURE_CHANGED, pdfs }, freeze: args => { asked.push(args.slice(2)); return standInFreeze()(args) }, ...options })
    return { asked, products: result.changed.filter(file => file.startsWith('products/')) }
  }
  deepStrictEqual(run('all').asked, [['--parallel']])
  deepStrictEqual(run('lecture').asked, [['--replay-references-from-revision', hydratedEvidenceBase(sealed).revision.id]])
  const spoil = bundle => standInFreeze()(['--paper-dir', bundle])
  deepStrictEqual(run('none', { spoil }).asked, [])
  // Another PDF of the same length, bound in the list of PDFs as it should be.
  const other = bundle => { spoil(bundle); rebind(bundle, 'products/answerOnly.pdf') }
  for (const pdfs of ['lecture', 'none']) throws(() => run(pdfs, { spoil: other }), /不该改的文件：products\/answerOnly\.pdf$/u, pdfs)
  equal(run('all', { spoil: other, printed: true }).products.includes('products/answerOnly.pdf'), true)
})

test('a command says by name what it does not check, and only that', () => {
  equal(finish({ change: NOTHING, without: ['files'] }).changed.includes(LECTURE), true)
  finish({ pages: { 'answerOnly.pdf': 3 }, without: ['pages'] })
  finish({ base: differs('visibleStructureDigest'), without: ['structure'] })
  finish({ was: paper => cpSync(path.join(paper, 'products/answerOnly.pdf'), path.join(paper, 'products/oldEdition.pdf')), without: ['editions', 'pages'] })
  throws(() => finish({ without: ['page'] }), /没有这一条核对：page/u)
})

test('the paper: another structure, source or Candidate than the sealed one', () => {
  throws(() => finish({ base: differs('visibleStructureDigest') }), /题目结构发生变化/u)
  for (const key of ['sourceDigest', 'candidateDigest']) throws(() => finish({ base: differs(key) }), new RegExp(`${key} 发生变化`, 'u'))
})

test('files: one changed or gone without the repair naming it', () => {
  throws(() => finish({ change: NOTHING }), /不该改的文件：analysis-reading-a\.json$/u)
  const more = base => { base.manifest.files.push({ ...base.manifest.files[0], path: 'signals/kept.json' }); return base }
  throws(() => finish({ base: more }), /不该改的文件：signals\/kept\.json$/u)
  // A lecture that may change must still be there (BUB-655); only `gone` lets a file go.
  throws(() => finish({ base: more, change: { ...LECTURE_CHANGED, files: [LECTURE, 'signals/kept.json'] } }), /不该改的文件：signals\/kept\.json$/u)
  finish({ base: more, change: { ...LECTURE_CHANGED, gone: ['signals/kept.json'] } })
  throws(() => finish({ spoil: bundle => appendFileSync(path.join(bundle, METADATA), '\n') }), /不该改的文件：public-search-metadata-v1\.json$/u)
})

test('an answer the repair corrected still reads as before', () => {
  throws(() => finish({ change: { ...LECTURE_CHANGED, answers: [{ questionId: `question:${PAPER_ID}:21`, correctedAnswer: 'D' }] } }), /生效答案没变：question:paper-synthetic-repair-whole:21/u)
})

test('content that a command must leave as it was', () => {
  const paper = () => ({ materialization: { a: 1 }, analysisDigest: 'sha256:a', reviewedListening: { review: { method: 'm', groups: [1] } }, paperAsset: { content: { questions: [1] }, answerKey: { answers: { q: 'A' } } } })
  const changes = { materialization: ['源稿', p => { p.materialization.a = 2 }], questions: ['题目', p => p.paperAsset.content.questions.push(2)], answers: ['答案', p => { p.paperAsset.answerKey.answers.q = 'B' }],
    analysis: ['讲评', p => { p.analysisDigest = 'sha256:b' }], listeningReview: ['听力复核', p => { p.reviewedListening.review.method = 'n' }], listeningGroups: ['听力分段', p => p.reviewedListening.review.groups.push(2)] }
  const parts = Object.keys(changes)
  deepStrictEqual(Object.keys(sameContent(paper(), paper(), parts).after), parts)
  for (const [part, [name, change]] of Object.entries(changes)) {
    const other = paper()
    change(other)
    throws(() => sameContent(paper(), other, [part]), new RegExp(`不该变的内容变了：${name}$`, 'u'))
  }
  const silent = { ...paper(), reviewedListening: undefined }
  sameContent(silent, silent, parts)
})

test('finalize: a proofreading receipt of another OCR reading, another list of files, content that cannot be sealed', () => {
  const bundle = copy(), base = hydratedEvidenceBase(sealed).revision
  const here = (change, directory = bundle) => finalizeHere({ bundle: directory, sealed: directory, base, manifest: { ...prepared(directory), ...change } })
  const prepared = directory => prepareReviewPush(directory, { expectedBaseRevisionId: base.id }).manifest
  const { files } = prepared(bundle)
  equal(here({}).paperId, PAPER_ID)
  throws(() => here({ files: files.filter(file => file.path !== METADATA) }), /文件清单不符/u)
  throws(() => here({ paperName: 'Another paper' }), /本地 finalize 失败：BASELINE_UNTRUSTED/u)

  const corrected = copy()
  const source = read(path.join(corrected, 'universal-source-manifest.json')), receipt = path.join(corrected, 'signals/agent-proofreading-receipt.json')
  const { evidenceDigest } = read(path.join(corrected, 'materialization/nck1-ocr-source-evidence-v1.json'))
  const sourceSetDigest = nck1OcrSourceSetDigest(source.documents)
  const report = { schemaVersion: 'agent-ocr-correction-report-v2', paperId: PAPER_ID, ocrRevisionId: 'rev-ocr', ocrConfirmationId: 'confirmed-1',
    originalSourceSetDigest: sourceSetDigest, ocrEvidenceDigest: evidenceDigest, sourceDigest: base.manifest.sourceDigest, candidateDigest: base.manifest.candidateDigest, entries: [] }
  write(path.join(corrected, OCR_REPORT_FILE), report)
  const held = { paperId: PAPER_ID, revisionId: 'rev-ocr', confirmationId: 'confirmed-1', reviewerKind: 'import_agent', sourceSetDigest, evidenceDigest,
    correctionReport: { sourceSetDigest, entries: [] }, confirmation: { documents: [] } }
  standInFreeze()(['--paper-dir', corrected])
  write(receipt, held)
  equal(here({}, corrected).ocrCorrectionReport.ocrRevisionId, 'rev-ocr')
  write(receipt, { ...held, confirmationId: 'confirmed-2' })
  throws(() => here({}, corrected), /exact server-held OCR receipt/u)
})

test('records: whatever still names the old paper stops, by file, field and kind, before anything is printed', () => {
  const review = 'spelling-review-v1.json', evidence = 'listening-review-evidence/cut-1.json'
  /** One word of the paper changes; `spoil` writes to the sealed paper first. */
  const rebound = (spoil) => {
    const was = copy()
    mkdirSync(path.join(was, 'listening-review-evidence'), { recursive: true })
    spoil(was, read(path.join(was, METADATA)).candidateDigest)
    const bundle = path.join(path.dirname(was), `changed-${runs}`)
    cpSync(was, bundle, { recursive: true })
    const materialization = read(path.join(bundle, MATERIALIZATION_FILE))
    const part = materialization.groups[0].blocks.find(block => block.content?.[0]?.text).content[0], [old, now] = [part.text, `${part.text} Indeed.`]
    part.text = now
    writeSource(bundle, { materialization, confirmation: null, review: JSON.parse(readFileSync(path.join(bundle, review), 'utf8').replaceAll(JSON.stringify(old), JSON.stringify(now))) })
    return { bundle, run: () => rebindRecords({ sealed: was, bundle }) }
  }
  const { bundle, run } = rebound((was, digest) => write(path.join(was, evidence), { subject: { candidateDigest: digest } }))
  const { identity, files } = run()
  equal(files.includes(evidence), true)
  equal(read(path.join(bundle, evidence)).subject.candidateDigest, identity.candidateDigest)

  throws(rebound((was, digest) => write(path.join(was, 'new-record.json'), { subject: [{ madeFrom: digest }] })).run, /new-record\.json 的 \/subject\/0\/madeFrom 没登记：/u)
  // The evidence is rebound as text; what the recogniser said is not ours to change.
  throws(rebound((was, digest) => write(path.join(was, evidence), { raw: digest })).run, /cut-1\.json 的 \/raw 不该动：/u)
})
