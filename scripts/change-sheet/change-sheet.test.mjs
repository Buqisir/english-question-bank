// 改动单从头跑到尾（BUB-768）：自造的封存卷摆成底稿，交一张单，看备出来的卷或退回的原因。只看磁盘上留下了什么。
import { deepStrictEqual, equal, match, ok, rejects, throws } from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, before, mock } from 'node:test'
import { sealPaperBundle } from '../../test-fixtures/loose-leaf/sealed.mjs'
import { answerPages, capturePaper, PAPER_ID, questionPages, standInFreeze } from '../../test-fixtures/paper-import/repair-whole-v1/fixture.mjs'
import { recordingCheckFile } from '../../test-fixtures/paper-import/repair-whole-v1/listening.mjs'
import { open, workshop } from '../../test-fixtures/paper-import/repair-whole-v1/run.mjs'
import { withContentReuse } from '../../server/paper-canonical/contentReuse.mjs'
import { rasterPdfRegion, withPdfRegionsKept } from '../../server/paper-canonical/pdfRegionRaster.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { finalizeHere } from '../import-pipeline/lib-repair-finish.mjs'
import { buildLocalReviewProjection, hydratedEvidenceBase } from '../import-pipeline/review.mjs'
import { BASE_ORIGIN, layOutRevision } from './base-folder.mjs'
import { answersOf, conflictOf, movedPlaces, takeApart, unapprovedAnswers, wronglyChanged } from './compare.mjs'
import { splitPaper } from '../loose-leaf/split.mjs'
import { ObjectStore } from '../loose-leaf/store.mjs'
import { prepareOne } from './prepare-one.mjs'

const shop = workshop()
const root = mkdtempSync(path.join(tmpdir(), 'change-sheet-'))
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const reason = '对照原卷改', ownerRef = '合成依据'
const idOf = number => `rev-00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const word = (context, before, after, more = {}) => ({ ruleId: 'X1.reviewed-text-edit', detail: { context, edits: [{ before, after }], reason, ownerRef, ...more } })
const SMART = word('one small promise', 'small', 'smart')          // 阅读 A
const TINY = word('one small promise', 'small', 'tiny')            // 同一个词改成别的
const IN_ONE = word('use it inone day.', 'inone', 'in one')        // 阅读 D
const TYPO = word('rest on the water', 'water', 'watre')           // 阅读 C，只差字母
const NOWHERE = word('no such words on this paper', 'such', 'more')
const ANSWER = { ruleId: 'A1.grammar-answer-capitalized-mid-sentence', detail: { questionNo: 60, suggested: 'path' } }

/** 把封存好的卷摆成底稿。校对收据照报告补一份。 */
let folders = 0
function asBase({ directory, manifest }, number) {
  const report = read(path.join(directory, 'agent-ocr-correction-report-v2.json'))
  const ocrReceipt = { schemaVersion: 'web-import-ocr-review-confirmation-v1', paperId: PAPER_ID, revisionId: report.ocrRevisionId, confirmationId: report.ocrConfirmationId,
    reviewerKind: 'import_agent', sourceSetDigest: report.originalSourceSetDigest, evidenceDigest: report.ocrEvidenceDigest,
    confirmation: read(path.join(directory, 'materialization/nck1-ocr-source-confirmation-v1.json')),
    correctionReport: { sourceSetDigest: report.originalSourceSetDigest, entries: report.entries.map(entry => ({ itemId: entry.ocrItemId, ...entry.sourceLocator, ocrText: entry.before, correctedText: entry.after })) } }
  const out = path.join(root, `base-${folders += 1}`)
  layOutRevision({ revision: { id: idOf(number), paperId: PAPER_ID, reviewKind: 'candidate', state: 'pending_review', finalizedAt: '2026-12-01T00:00:00.000Z',
    bundleDigest: manifest.bundleDigest, sourceDigest: manifest.sourceDigest, candidateDigest: manifest.candidateDigest, manifest }, sourceDirectory: directory, ocrReceipt, out })
  return { directory: out, id: idOf(number), manifest }
}
const asNext = (result, number) => asBase({ directory: path.join(result.ready.directory, 'bundle'), manifest: read(path.join(result.ready.directory, 'manifest.json')) }, number)

let jobs = 0
function writeJob(base, findings, { asked, giveAsked = true, attachments = {}, pdf = 'now', ...sheet } = {}) {
  const home = path.join(root, `job-${jobs += 1}`)
  mkdirSync(path.join(home, 'files'), { recursive: true })
  for (const [name, bytes] of Object.entries(attachments)) writeFileSync(path.join(home, 'files', name), bytes)
  const job = { sheetFile: path.join(home, 'sheet.json'), baseDirectory: base.directory, attachmentsDirectory: path.join(home, 'files'), workDirectory: path.join(home, 'work'), pdf,
    ...(asked && giveAsked ? { askedDirectory: asked.directory } : {}) }
  writeFileSync(job.sheetFile, JSON.stringify({ schemaVersion: 'walk-findings-v1', paperId: PAPER_ID, revisionId: (asked ?? base).id,
    findings: findings.map((finding, index) => ({ key: `k${index + 1}`, route: 'repair', ...finding })), ...sheet }))
  return { job, home }
}
const change = (file, edit) => { const value = read(file); edit(value); writeFileSync(file, JSON.stringify(value)) }
/** @returns 底稿抄一份再改坏 */
function copyOf(base, edit) {
  const directory = path.join(root, `base-${folders += 1}`)
  cpSync(base.directory, directory, { recursive: true })
  edit(directory)
  return { ...base, directory }
}
/** @returns 结果，加上印了几次 PDF、备好的卷打开来的样子 */
async function prepare(base, findings, { spoil, freeze = standInFreeze(), ...options } = {}) {
  const { job } = writeJob(base, findings, options)
  let printed = 0
  const result = await prepareOne(job, { spoil, freeze: args => {
    printed += 1
    ok(!existsSync(path.join(args[args.indexOf('--paper-dir') + 1], 'products')), '出 PDF 的时候旧的不许还在')
    return freeze(args)
  } })
  equal(existsSync(path.join(job.workDirectory, 'ready')), result.outcome === 'ready', '退回的单子什么都不许留在 ready')
  const keys = [...result.applied, ...result.returned.map(({ key }) => key)]
  equal(new Set(keys).size, keys.length, '一条不能又算改好又算退回')
  return { ...result, printed, ...(result.ready ? { paper: open(path.join(result.ready.directory, 'bundle')) } : {}) }
}
const returned = (result, code, message) => { deepStrictEqual([result.outcome, result.code, result.applied, result.printed], ['returned', code, [], result.printed], JSON.stringify(result)); match(result.reason, message) }
const files = (directory, prefix = '') => readdirSync(path.join(directory, prefix), { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? files(directory, `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`])).sort()
const sameFiles = (one, other) => { deepStrictEqual(files(one), files(other)); for (const file of files(one)) ok(readFileSync(path.join(one, file)).equals(readFileSync(path.join(other, file))), file) }

let written, heard
before(async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-29T15:00:00Z') }) // 收据里写着时间，同一张单两次才比得了
  written = asBase(await sealPaperBundle({ shop, root }, 'written', capturePaper()), 1)
  // 带录音的自造卷封成 v2，分不成题组。
  const { directory } = await shop.seal('heard', capturePaper({ questions: questionPages({ listening: true }), answers: answerPages({ listening: true }) }), { recording: {} })
  const restore = path.join(directory, 'signals/review-restore.json')
  change(restore, value => { value.origin = BASE_ORIGIN })
  heard = { directory, id: read(restore).revisionId }
})
after(() => { shop.close(); rmSync(root, { recursive: true, force: true }) })

test('一条改不成就退那一条，其余和单子上本来没有它时改得一模一样，PDF 只出一次', async () => {
  const mixed = await prepare(written, [SMART, NOWHERE, IN_ONE])
  equal(mixed.outcome, 'ready', JSON.stringify(mixed))
  deepStrictEqual([mixed.applied, mixed.returned.map(({ key }) => key), mixed.printed], [['k1', 'k3'], ['k2'], 1])
  match(mixed.paper.texts(0)[0], /one smart promise/u)
  const alone = await prepare(written, [SMART, IN_ONE])
  sameFiles(path.join(mixed.ready.directory, 'bundle'), path.join(alone.ready.directory, 'bundle'))
  equal(mixed.ready.bundleDigest, alone.ready.bundleDigest)
  ok(mixed.ready.changedFiles.includes('spelling-review-v1.json'))
  deepStrictEqual([mixed.askedRevisionId, mixed.baseRevisionId], [idOf(1), idOf(1)])
})

test('一条都套不上、单子不合格：整张退回', async () => {
  returned(await prepare(written, [NOWHERE]), 'NOTHING_APPLIED', /一条都没套上/u)
  returned(await prepare(written, [{ ...SMART, route: 'owner' }]), 'SHEET_INVALID', /只收 repair/u)
  returned(await prepare(written, [SMART], { recordingCheck: `${'0'.repeat(64)}.json` }), 'SHEET_INVALID', /没有，或内容和名字对不上/u)
  returned(await prepare(written, [SMART], { recordingCheck: `${'0'.repeat(64)}.json`, attachments: { [`${'0'.repeat(64)}.json`]: '{}' } }), 'SHEET_INVALID', /没有，或内容和名字对不上/u)
  const unknown = { ruleId: 'Z9.no-such-rule', detail: {} }
  const mixed = await prepare(written, [unknown, SMART])
  deepStrictEqual([mixed.applied, mixed.returned.map(({ key }) => key)], [['k2'], ['k1']])
})

test('返修命令没说改成也没说没改成的，整张停下，不当成改好了', async () => {
  returned(await prepare(written, [SMART, IN_ONE], { spoil: (_bundle, applied) => { applied.fixed.splice(applied.fixed.indexOf('k2'), 1) } }), 'STOPPED', /没说.*k2/u)
  // 说改成了，却什么都没变：不备出一份和底稿一样的卷。
  returned(await prepare(written, [SMART], { spoil: (_bundle, applied) => { applied.changes.length = 0 } }), 'NOTHING_APPLIED', /和底稿一样/u)
})

test('改了事实的说明要和正文一起改：有一条没改成，整张不套', async () => {
  const note = { ruleId: 'N1.reviewed-note', detail: { file: 'analysis-reading-a.json', before: '合成译文', after: '合成的中文译文', places: 1, reason, ownerRef } }
  const places = readFileSync(path.join(written.directory, note.detail.file), 'utf8').split('合成译文').length - 1
  const right = { ...note, detail: { ...note.detail, places } }
  equal((await prepare(written, [SMART, right])).outcome, 'ready')
  returned(await prepare(written, [NOWHERE, right]), 'STOPPED', /./u)
  returned(await prepare(written, [SMART, { ...note, detail: { ...note.detail, places: places + 1 } }]), 'STOPPED', /./u)
})

test('会变到答案的，没有批准记录就整张退回', async () => {
  const approved = await prepare(written, [ANSWER, SMART])
  equal(approved.outcome, 'ready', JSON.stringify(approved))
  equal(approved.paper.read('analysis-grammar.json').blanks[`question:${PAPER_ID}:60`].answer, 'path')
  returned(await prepare(written, [ANSWER, SMART], { spoil: (_bundle, applied) => { applied.answerItems.length = 0 } }), 'ANSWER_NOT_APPROVED', /:60/u)
  // 范文的字也是答案，单子上要有一条指着它、写明谁批准的。
  const essays = bundle => { const file = path.join(bundle, 'source-references-v1.json'); writeFileSync(file, readFileSync(file, 'utf8').replaceAll('share new ideas', 'share new idols')) }
  returned(await prepare(written, [SMART], { spoil: essays }), 'ANSWER_NOT_APPROVED', /writing-application/u)
})

test('批准记录要对得上那一题、改成的那个答案', () => {
  const answers = value => ({ questions: new Map([['q1', value]]), essays: new Map() })
  const item = { questionId: 'q1', correctedAnswer: 'path', approval: { by: 'owner', ref: '原话', at: '2026-12-02T00:00:00Z' } }
  const left = answerItems => unapprovedAnswers({ before: answers('Path'), after: answers('path'), answerItems, findings: [] })
  deepStrictEqual(left([item]), [])
  for (const wrong of [{ questionId: 'q2' }, { correctedAnswer: 'paths' }, { approval: undefined }, { approval: { ...item.approval, by: 'agent' } }, { approval: { ...item.approval, ref: ' ' } }, { approval: { ...item.approval, at: '昨天' } }]) deepStrictEqual(left([{ ...item, ...wrong }]), ['q1'])
  // 范文：指着这个题组，并写明谁批准的。
  const essay = text => ({ questions: new Map(), essays: new Map([['g', { index: 2, text }]]) })
  const essayLeft = detail => unapprovedAnswers({ before: essay('new ideas'), after: essay('new idols'), answerItems: [], findings: [{ ruleId: 'X1.reviewed-text-edit', detail }] })
  const jsonPointer = '/groups/2/writingTask/officialModelAnswer'
  for (const who of [{ ownerRef: '原话' }, { coordinatorRef: '原话' }]) deepStrictEqual(essayLeft({ jsonPointer, ...who }), [])
  for (const wrong of [{ jsonPointer }, { jsonPointer, ownerRef: ' ' }, { ownerRef: '原话' }, { jsonPointer: '/groups/20/writingTask/officialModelAnswer', ownerRef: '原话' }]) deepStrictEqual(essayLeft(wrong), ['g'])
})

test('底稿换过一版：动别处的接着套，两版的改动都在；动同一处的、改答案的、有一条套不上的，整张退回', async () => {
  const first = await prepare(written, [SMART])
  const now = asNext(first, 2)
  const later = await prepare(now, [IN_ONE], { asked: written })
  equal(later.outcome, 'ready', JSON.stringify(later))
  match(later.paper.texts(0)[0], /one smart promise/u)
  match(later.paper.texts(3).join(' '), /in one day/u)
  deepStrictEqual([later.askedRevisionId, later.baseRevisionId, read(path.join(later.ready.directory, 'manifest.json')).expectedBaseRevisionId], [idOf(1), idOf(2), idOf(2)])
  const direct = await prepare(now, [IN_ONE])
  equal(later.ready.bundleDigest, direct.ready.bundleDigest)

  returned(await prepare(now, [word('every reader in town', 'town', 'towns')], { asked: written }), 'BASE_CHANGED', /同一处已经被别人改过.*reading-a/u)
  returned(await prepare(now, [TINY, IN_ONE], { asked: written }), 'BASE_CHANGED', /套不上.*k1/u)
  returned(await prepare(now, [ANSWER], { asked: written }), 'BASE_CHANGED', /改答案的单子/u)
  returned(await prepare(now, [IN_ONE], { asked: written, giveAsked: false }), 'ASKED_MISSING', /没有那一版/u)
  returned(await prepare(now, [IN_ONE], { asked: { ...now, id: idOf(1) } }), 'ASKED_MISSING', /给的旧版是/u)
})

test('底稿换过版：动听力的不接，哪怕没有别人动过听力；同一处的不接，别处的接', () => {
  const then = takeApart(written.directory, written.manifest, null)
  const [one, other] = [...then.places.keys()].filter(place => place.startsWith('题组页'))
  const moved = (from, place) => { const copy = structuredClone(from); copy.places.set(place, `${place} 改过`); return copy }
  const now = moved(then, one)
  equal(conflictOf(then, now, moved(now, other)), null)
  match(conflictOf(then, now, { ...now, places: new Map([...now.places, [one, '又改了']]) }), /同一处/u)
  match(conflictOf(then, now, moved(now, '听力页')), /动听力/u)
})

test('撤掉没有题目用到的画线：只动确认稿那一页，照样备得出；底稿这样换过版，改别处的接着套', async () => {
  const itemId = open(written.directory).itemId('Neighbours brought seeds, tools and plenty of water.')
  const cut = await prepare(written, [{ ruleId: 'M1.stray-underline', detail: { itemId, text: 'plenty of water', reason } }])
  equal(cut.outcome, 'ready', JSON.stringify(cut))
  const now = asNext(cut, 6)
  deepStrictEqual(movedPlaces(...[written, now].map(({ directory, manifest }) => takeApart(directory, manifest, null))), ['原卷 questions 第 2 页'])
  equal((await prepare(now, [SMART], { asked: written })).outcome, 'ready')
})

test('补原页的加粗：和撤画线一样只动确认稿那一页，卷面上那几个字变粗', async () => {
  const text = 'How the Garden Began'
  const bold = await prepare(written, [{ ruleId: 'M2.missing-bold', detail: { itemId: open(written.directory).itemId(text), text, reason } }])
  equal(bold.outcome, 'ready', JSON.stringify(bold))
  const now = asNext(bold, 7)
  deepStrictEqual(movedPlaces(...[written, now].map(({ directory, manifest }) => takeApart(directory, manifest, null))), ['原卷 questions 第 2 页'])
  const bolds = ({ directory }) => JSON.stringify(buildLocalReviewProjection(directory).compilation.artifacts.canonicalPaper).split('"marks":["bold"]').length
  ok(bolds(now) > bolds(written), '卷面上没有变粗')
})

test('给别的题组标小标题，不算动了这个题组', async () => {
  const heading = (slug, text) => ({ ruleId: 'S9.heading-role', detail: { groupId: `group:${PAPER_ID}:${slug}`, text, role: 'subtitle', reason } })
  // 合过段的题组记着确认稿整份的校验值。
  const joined = asNext(await prepare(written, [{ ruleId: 'S2.line-wrap-split', excerpt: 'each spring and they⏎rest on the water' }]), 3)
  const now = asNext(await prepare(joined, [heading('reading-b', 'How the Garden Began')]), 4)
  const other = await prepare(now, [TYPO], { asked: joined })
  equal(other.outcome, 'ready', JSON.stringify(other))
  returned(await prepare(now, [word('small garden grew', 'garden', 'gardens')], { asked: joined }), 'BASE_CHANGED', /reading-b/u)
})

test('只改错字的先不出 PDF：旧 PDF 一个字节不动，写明落后；拆成活页也认得。改到别处的停下，自己不出', async () => {
  const products = ({ directory }) => files(path.join(directory, 'products')).filter(file => file.endsWith('.pdf'))
  const off = await prepare(written, [TYPO], { pdf: 'later' })
  const print = (result, reason) => { deepStrictEqual([result.outcome, result.printed, result.paperId, result.applied, result.returned], ['print', 0, PAPER_ID, [], []], JSON.stringify(result)); match(result.reason, reason) }
  print(off, /没有打开/u)
  process.env.EQB_PDF_FOLLOWS = '1'
  after(() => { delete process.env.EQB_PDF_FOLLOWS })
  const later = await prepare(written, [TYPO], { pdf: 'later' })
  deepStrictEqual([later.outcome, later.pdfBehind, later.printed], ['ready', true, 0], JSON.stringify(later))
  const bundle = path.join(later.ready.directory, 'bundle')
  ok(products(written).length)
  for (const file of products(written)) ok(readFileSync(path.join(bundle, 'products', file)).equals(readFileSync(path.join(written.directory, 'products', file))), file)
  const { behind } = read(path.join(bundle, 'products/manifest-v1.json'))
  equal(behind.typesetFrom.revisionId, written.id)
  const manifest = read(path.join(later.ready.directory, 'manifest.json'))
  equal(splitPaper({ dir: bundle, manifest, objects: new ObjectStore(path.join(root, 'objects')) }).catalog.pdfBehind, true)
  // 送上去以前先照服务器那样核一遍：出 PDF 的是别的版本，就不认。
  const finalize = base => finalizeHere({ bundle, manifest, sealed: base.directory, base: hydratedEvidenceBase(base.directory).revision })
  finalize(written)
  throws(() => finalize(asBase({ directory: written.directory, manifest: written.manifest }, 7)), /找不到出 PDF 的那一版/u)
  // 落后的记录写不下去，不是「判下来不行」，不许说成要出 PDF。（底稿的 PDF 坏了的，返修命令在这之前就停。）
  const stuck = copyOf(written, directory => mkdirSync(path.join(directory, 'products/manifest-v1.json.partial')))
  await rejects(prepare(stuck, [TYPO], { pdf: 'later' }), { code: 'EISDIR' })
  const more = await prepare(written, [TYPO, word('one small promise', 'promise', 'pledge')], { pdf: 'later' })
  print(more, /要和 PDF 一起上/u)
  const next = asNext(later, 8)
  print(await prepare(next, [SMART], { pdf: 'later' }), /已经落后/u)
  const caught = await prepare(next, [SMART], { pdf: 'now' })
  deepStrictEqual([caught.outcome, caught.pdfBehind, caught.printed], ['ready', false, 1], JSON.stringify(caught))
  equal(read(path.join(caught.ready.directory, 'bundle/products/manifest-v1.json')).behind, undefined)
})

test('早年封存、没写源参考是哪一版做的卷：判得下来，要和 PDF 一起出，不许当成出错', async () => {
  process.env.EQB_PDF_FOLLOWS = '1'
  after(() => { delete process.env.EQB_PDF_FOLLOWS })
  const old = asBase(await sealPaperBundle({ shop, root }, 'old', capturePaper(), { oldReferences: true }), 1)
  equal(read(path.join(old.directory, 'source-references-v1.json')).producerVersion, undefined)
  const later = await prepare(old, [TYPO], { pdf: 'later' })
  deepStrictEqual([later.outcome, later.printed, later.applied, later.returned], ['print', 0, [], []], JSON.stringify(later))
  match(later.reason, /要和 PDF 一起上：source-references-v1\.json/u)
  const now = await prepare(old, [TYPO], { pdf: 'now' })
  deepStrictEqual([now.outcome, now.printed, now.pdfBehind], ['ready', 1, false], JSON.stringify(now))
})

test('原卷、录音和证据不许变，跟着卷走的校验值不许换存法；每一样弄坏都认得出', () => {
  const sound = takeApart(written.directory, written.manifest, null)
  // 带录音的自造卷拆不了，听力那几样照真卷的样子补上。
  const file = 'listening-review-evidence/a-rule.json', playback = 'materialization/listening-audio/playback.mp3'
  sound.kept.set(file, { digest: 'a', computed: ['/subject/sourceDigest'], older: [] }).set(playback, { digest: 'b', computed: [], older: [] })
  const spoil = edit => { const copy = structuredClone(sound); edit(copy); return wronglyChanged(sound, copy, () => true) }
  deepStrictEqual(spoil(() => {}), [])
  for (const name of ['source/questions.pdf', playback, 'materialization/nck1-ocr-source-evidence-v1.json', file]) {
    match(spoil(({ kept }) => { kept.get(name).digest = 'x' }).join(), /内容变了/u, name)
  }
  match(spoil(({ kept }) => kept.delete('source/questions.pdf')).join(), /没了/u)
  deepStrictEqual(spoil(({ kept }) => { kept.delete(file); kept.set('listening-review-evidence/new.json', { digest: 'n', computed: [], older: [] }) }), [], '旧证据可以撤，新的可以加')
  const flip = ({ kept }) => kept.set(file, { digest: 'x', computed: [], older: ['/subject/sourceDigest'] })
  match(spoil(flip).join(), /换了存法/u)
  // 三样都有才许换：改完的听力记成沿用旧复核，这次真改了听力原文，文件一个字节没动。
  const retained = structuredClone(sound); retained.listening.method = 'retained_navigation'
  const changed = structuredClone(retained); changed.listening.transcript = 'x'; flip(changed)
  deepStrictEqual(wronglyChanged(retained, changed, () => true), [])
  match(wronglyChanged(retained, changed, () => false).join(), /换了存法/u)
  match(wronglyChanged(sound, changed, () => true).join(), /换了存法/u)
  // 头一次复核的卷，改原文后才记成沿用（南宁 2026-04）。
  const first = structuredClone(sound); first.listening.method = 'asr_source_comparison'
  deepStrictEqual(wronglyChanged(first, changed, () => true), [])
  match(wronglyChanged(first, changed, () => false).join(), /换了存法/u)
  const unmarked = structuredClone(changed); unmarked.listening.method = 'asr_source_comparison'
  match(wronglyChanged(first, unmarked, () => true).join(), /换了存法/u, '改了原文却没记成沿用')
  match(wronglyChanged(first, { ...changed, listening: { ...changed.listening, transcript: first.listening.transcript } }, () => true).join(), /换了存法/u, '原文没变')
  match(wronglyChanged(changed, retained, () => true).join(), /换了存法/u)
  const page = '原卷 questions 第 1 页'
  match(spoil(({ places, confirmedText }) => { places.set(page, 'x'); confirmedText.set(page, 'x') }).join(), /没有改到的题组/u)
  deepStrictEqual(spoil(({ places }) => places.set(page, 'x')), [], '只差画线的可以')
})

test('分不成题组的卷：同一版照改，写明是哪一处分不成；底稿换过版就退回', async () => {
  const same = await prepare(heard, [SMART])
  equal(same.outcome, 'ready', JSON.stringify(same))
  match(same.notApart, /schemaVersion 是 web-import-review-bundle-v2/u)
  returned(await prepare(heard, [SMART], { asked: written }), 'BASE_CHANGED', /这份卷又分不成题组/u)
  returned(await prepare(written, [SMART], { asked: heard }), 'BASE_CHANGED', /单子按的那一版分不成题组/u)
  // 底稿分得成、改完分不成的，不能当成本来就分不成放过去。
  returned(await prepare(written, [SMART], { spoil: bundle => change(path.join(bundle, 'analysis-reading-a.json'), value => { value.unknown = 'x' }) }), 'STOPPED', /改完分不成了/u)
})

test('听力：答案变了要批准；改原文要带的听力核对记录交到返修命令手里', async () => {
  // 整套跑时拼写复核先拦：它记着整份内容，听力答案一动就对不上。这里只看两边比不比得出。
  const then = answersOf(heard.directory), now = structuredClone(then)
  equal(then.questions.get('question:listening:3'), 'C')
  now.questions.set('question:listening:3', 'A')
  deepStrictEqual(unapprovedAnswers({ before: then, after: now, answerItems: [], findings: [] }), ['question:listening:3'])

  const script = word('often buy worm bread', 'worm', 'warm', { jsonPointer: '/listening/transcript/3/text' })
  const bytes = readFileSync(recordingCheckFile(heard.directory, PAPER_ID, ['listening-text-4'])), name = `${sha256(bytes).slice('sha256:'.length)}.json`
  const checked = await prepare(heard, [script], { recordingCheck: name, attachments: { [name]: bytes } })
  equal(checked.outcome, 'ready', JSON.stringify(checked))
  match(checked.paper.materialization.listening.transcript[3].text, /often buy warm bread/u)
})

test('单子写的大字版页数交到出 PDF 的命令手里', async () => {
  const wider = []
  const freeze = args => {
    if (args.includes('--plan-large')) { wider.push(args.slice(args.indexOf('--edition'))); return { status: 0, stdout: '{}', stderr: '' } }
    return wider.length ? standInFreeze()(args) : { status: 1, stdout: '', stderr: 'largeNoListening: 未在有界搜索内找到合格的排法' }
  }
  const result = await prepare(written, [SMART], { freeze, pageLimits: { largeNoListeningPageLimit: 11 } })
  equal(result.outcome, 'ready', JSON.stringify(result))
  deepStrictEqual(wider, [['--edition', 'largeNoListening', '--page-limit', '11']])
})

test('底稿、单子按的那一版，是别的卷的不收', async () => {
  returned(await prepare(written, [SMART], { paperId: 'paper-another' }), 'SHEET_INVALID', /单子是 paper-another 的/u)
  const now = asNext(await prepare(written, [SMART]), 5)
  const another = copyOf(written, directory => change(path.join(directory, 'signals/review-restore.json'), value => { value.paperId = value.sealedRevision.paperId = 'paper-another' }))
  returned(await prepare(now, [IN_ONE], { asked: another }), 'ASKED_MISSING', /给的旧版是/u)
})

test('当成一个进程跑：结果写在任务旁边；做到一半留下的工作文件夹不接着用', () => {
  const { job, home } = writeJob(written, [SMART])
  const jobFile = path.join(home, 'job.json')
  writeFileSync(jobFile, JSON.stringify(job))
  const probe = path.join(home, 'reuse.json')
  const run = (more = {}) => {
    const fixtures = path.resolve(import.meta.dirname, '../../test-fixtures/paper-import/repair-whole-v1')
    rmSync(probe, { force: true })
    const { status, stderr } = spawnSync(process.execPath, [path.join(import.meta.dirname, 'prepare-one.mjs'), jobFile], { encoding: 'utf8', env: { ...process.env,
      NODE_OPTIONS: `--import ${path.join(fixtures, 'freeze-stand-in.mjs')} --import ${path.resolve(import.meta.dirname, '../../test-fixtures/change-sheet/reuse-probe.mjs')}`, EQB_REUSE_PROBE: probe, EQB_REPAIR_WHOLE_FROZEN: path.join(home, 'frozen.txt'), EQB_REPAIR_WHOLE_PAGES: '{}', EQB_REPAIR_WHOLE_ASKED: path.join(home, 'asked.txt'), ...more } })
    equal(status, 0, stderr)
    return read(path.join(home, 'result.json'))
  }
  mkdirSync(path.join(job.workDirectory, 'ready/bundle'), { recursive: true })
  writeFileSync(path.join(job.workDirectory, 'ready/bundle/left-over.json'), '{}')
  const stale = run()
  deepStrictEqual([stale.outcome, stale.applied], ['failed', []])
  match(stale.reason, /已经在了/u)
  rmSync(job.workDirectory, { recursive: true })
  const fresh = run()
  deepStrictEqual([fresh.schemaVersion, fresh.outcome, fresh.applied, fresh.pdfBehind], ['change-sheet-result-v1', 'ready', ['k1'], false], JSON.stringify(fresh))
  equal(fresh.sheetSha256, sha256(readFileSync(job.sheetFile)))
  ok(!files(fresh.ready.directory).some(file => file.includes('left-over')))
  ok(fresh.peakMiB > 0)
  // 真入口默认打开沿用；应急开关写 off，这个进程从头到尾没打开过，备出来的内容不变。
  ok(read(probe).candidate.reused > 0 && read(probe).sha256.reused > 0)
  rmSync(job.workDirectory, { recursive: true })
  const plain = run({ EQB_CONTENT_REUSE: 'off' })
  deepStrictEqual([plain.outcome, plain.applied, plain.ready.changedFiles], [fresh.outcome, fresh.applied, fresh.ready.changedFiles], JSON.stringify(plain))
  ok(!existsSync(probe), '关掉以后不许沿用')
})

test('做到一半进程没了：上一次的结果不留着，免得被当成这一次的', async () => {
  const { job, home } = writeJob(written, [SMART])
  const jobFile = path.join(home, 'job.json'), result = path.join(home, 'result.json'), stuck = path.join(home, 'stuck')
  equal(spawnSync('mkfifo', [stuck]).status, 0)
  writeFileSync(jobFile, JSON.stringify({ ...job, sheetFile: stuck })) // 读单子时一直等着
  writeFileSync(result, '{"outcome":"ready"}')
  const child = spawn(process.execPath, [path.join(import.meta.dirname, 'prepare-one.mjs'), jobFile])
  const closed = new Promise(resolve => child.once('close', resolve))
  for (let tries = 0; existsSync(result) && tries < 600; tries += 1) await new Promise(resolve => setTimeout(resolve, 100))
  child.kill('SIGKILL')
  await closed
  ok(!existsSync(result))
})

test('同一块原卷只画一次；原卷、页、范围、清晰度差一样就重画', async () => {
  const pdf = name => readFileSync(path.join(written.directory, `source/${name}.pdf`))
  const one = { pdfBytes: pdf('questions'), page: 1, region: { x: 0.1, y: 0.1, width: 0.5, height: 0.2 }, density: 144 }
  const others = [{ pdfBytes: pdf('answers') }, { page: 2 }, { density: 150 }, { resourceLimits: { maxPagePixels: 40_000_000, maxPageDimension: 20_000, timeoutMs: 60_000 } },
    ...['x', 'y', 'width', 'height'].map(key => ({ region: { ...one.region, [key]: 0.3 } }))].map(change => ({ ...one, ...change }))
  const plain = [one, ...others].map(rasterPdfRegion), { PATH } = process.env
  await withPdfRegionsKept(async () => {
    rasterPdfRegion(one).bytes.fill(0) // 拿到的人改了它，不影响下一个
    deepStrictEqual([one, ...others].map(rasterPdfRegion), plain)
    try {
      process.env.PATH = '' // 画图的程序找不到了：画过的照给，没画过的画不出
      deepStrictEqual(rasterPdfRegion({ ...one, pdfBytes: Buffer.from(one.pdfBytes) }), plain[0])
      throws(() => rasterPdfRegion({ ...one, density: 200 }), /ENOENT/u)
    } finally { process.env.PATH = PATH }
  })
  try { process.env.PATH = ''; throws(() => rasterPdfRegion(one), /ENOENT/u) } finally { process.env.PATH = PATH }
  // 没画成的不许记住：备卷留着的整块图、备卷和定稿都沿用的整页图，下一次都要重画。
  const bounded = others.find(({ resourceLimits }) => resourceLimits), expected = [plain[0], plain[1 + others.indexOf(bounded)]]
  for (const open of [withPdfRegionsKept, withContentReuse]) {
    await open(async () => {
      try { process.env.PATH = ''; for (const input of [one, bounded]) throws(() => rasterPdfRegion(input)) } finally { process.env.PATH = PATH }
      deepStrictEqual([one, bounded].map(rasterPdfRegion), expected, `${open.name} 记住了没画成的`)
    })
  }
})
