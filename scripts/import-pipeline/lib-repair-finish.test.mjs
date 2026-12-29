// Every check behind a repair (lib-repair-finish.mjs) stops what it is there to stop (BUB-743): each gets a sealed invented
// paper with one thing wrong, and nothing of the repair that would have made it. The commands themselves run whole in
// repair-from-walk-whole*.test.mjs and repair-commands-whole*.test.mjs.
import { deepStrictEqual, equal, throws } from 'node:assert/strict'
import { appendFileSync, cpSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test, { after, before } from 'node:test'
import { capturePaper, PAPER_ID, standInFreeze } from '../../test-fixtures/paper-import/repair-whole-v1/fixture.mjs'
import { workshop } from '../../test-fixtures/paper-import/repair-whole-v1/run.mjs'
import { nck1OcrSourceSetDigest } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { finalizeHere, finishRepair, OCR_REPORT_FILE, samePageCounts } from './lib-repair-finish.mjs'
import { hydratedEvidenceBase, prepareReviewPush } from './review.mjs'

const shop = workshop()
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const write = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
const LECTURE = 'analysis-reading-a.json', METADATA = 'public-search-metadata-v1.json'
const NOTHING = { changes: [], joins: [], restored: [], answerItems: [], labels: [], notes: [], lectureFiles: [], reboundFiles: [], evidenceFiles: [], newClips: 0,
  givensAdded: null, listeningChanged: false, restoredListening: null, recordingChecked: false, policyUpgraded: false }
const LECTURE_CHANGED = { ...NOTHING, lectureFiles: [LECTURE] }

let sealed, runs = 0
before(async () => { sealed = (await shop.seal('paper', capturePaper())).directory })
after(() => shop.close())

const copy = () => {
  const bundle = path.join(path.dirname(sealed), `bundle-${runs += 1}`)
  cpSync(sealed, bundle, { recursive: true })
  return bundle
}
/** A repair that rewrote a lecture and did it right, but for what `spoil` does to its bundle, `base` to the sealed record or `freeze` to the PDFs. */
function finish({ spoil = () => {}, base = value => value, applied = LECTURE_CHANGED, pages, freeze = standInFreeze(pages) } = {}) {
  const bundle = copy(), lecture = path.join(bundle, LECTURE)
  writeFileSync(lecture, `${readFileSync(lecture, 'utf8')}\n`)
  spoil(bundle)
  return finishRepair({ bundle, sealed, base: base(structuredClone(hydratedEvidenceBase(sealed).revision)), applied: structuredClone(applied), freeze })
}
const differs = key => base => { base.manifest[key] = `sha256:${'0'.repeat(64)}`; return base }

test('a repair that is right is let through, with the file it changed', () => {
  const { changed, pdfPages } = finish()
  deepStrictEqual(changed.filter(file => !file.startsWith('products/')), [LECTURE])
  deepStrictEqual(pdfPages.after, pdfPages.before)
})

test('PDFs: another set of editions, or another number of pages', () => {
  const old = bundle => cpSync(path.join(bundle, 'products/answerOnly.pdf'), path.join(bundle, 'products/oldEdition.pdf'))
  throws(() => finish({ spoil: old }), /PDF 款式与原版不同/u)
  throws(() => finish({ pages: { 'answerOnly.pdf': 3 } }), /页数变了：answerOnly\.pdf 2→3/u)
  // A joined paragraph may move the page breaks; not beside an edited word, and never with other words on the page.
  const printed = { before: { 'economy8.pdf': 8 }, after: { 'economy8.pdf': 7 }, reflowed: { 'economy8.pdf': 7 }, headings: null }
  const joined = { ...NOTHING, joins: [{}] }
  samePageCounts(printed, joined)
  throws(() => samePageCounts(printed, { ...joined, changes: [{}] }), /页数变了/u)
  const headings = { headingFigure: [{ edition: 'economy8', pageCount: { before: 8, after: 7 }, sameText: false }] }
  throws(() => samePageCounts({ ...printed, headings }, joined), /重排前后正文不同：economy8\.pdf/u)
})

test('the paper: another structure, source or Candidate than the sealed one', () => {
  throws(() => finish({ base: differs('visibleStructureDigest') }), /题目结构发生变化/u)
  for (const key of ['sourceDigest', 'candidateDigest']) throws(() => finish({ base: differs(key) }), new RegExp(`${key} 发生变化`, 'u'))
})

test('files: one changed or gone without the repair naming it', () => {
  throws(() => finish({ applied: NOTHING }), /不该改的文件：analysis-reading-a\.json$/u)
  const more = base => { base.manifest.files.push({ ...base.manifest.files[0], path: 'signals/kept.json' }); return base }
  throws(() => finish({ base: more }), /不该改的文件：signals\/kept\.json$/u)
  throws(() => finish({ spoil: bundle => appendFileSync(path.join(bundle, METADATA), '\n') }), /不该改的文件：public-search-metadata-v1\.json$/u)
})

test('an answer the repair corrected still reads as before', () => {
  throws(() => finish({ applied: { ...LECTURE_CHANGED, answerItems: [{ questionId: `question:${PAPER_ID}:21`, correctedAnswer: 'D' }] } }), /生效答案没变：question:paper-synthetic-repair-whole:21/u)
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
