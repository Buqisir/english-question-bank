// BUB-766: 只改正文错字时，正文先上、固定 PDF 后跟。整条流程用真的程序走一遍：备好、定稿（子进程）、发布、读出、补好换上；
// 再把每一处弄坏，都要被拦下。卷和 PDF 是编出来的，核对它们的程序都是正式那一份。
import assert from 'node:assert/strict'
import './lib/reviewTestLockRoot.mjs'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import { DatabaseSync } from 'node:sqlite'

const root = mkdtempSync(path.join(tmpdir(), 'eqb-pdf-behind-'))
Object.assign(process.env, { EQB_ANALYZED_PACKAGE_FIXTURE_ONLY: '1', EQB_PDF_FOLLOWS: '1', EQB_BLOCK_PDF_PRODUCTS: '1', QUESTION_BANK_FILE_STORE: 'local',
  QUESTION_BANK_DB: path.join(root, 'bank.sqlite'), QUESTION_BANK_PAPER_ASSET_ROOT: path.join(root, 'assets'), QUESTION_BANK_BLOB_ROOT: path.join(root, 'blobs'), QUESTION_BANK_IMPORT_OPS_ORIGIN: 'http://127.0.0.1:1' })
const { makeReviewRoot } = await import('./verify-universal-nck1-publish.mjs')
const { freezeReviewFixture, reviewFixtureManifest } = await import('./lib/reviewPublicationFixture.mjs')
const { prebindReviewFixtureReferences, removeOwnedReviewReferences } = await import('./lib/syntheticReviewAnswerFixture.mjs')
const { judgePdfFollow, recordPdfBehind } = await import('./import-pipeline/lib-pdf-behind.mjs')
const { reviewBundleDigest, createImportReviewStore } = await import('../server/import-review/importReviewStore.mjs')
const { buildNck1PrintedContentProjection, buildNck1ReviewProjection, buildNck1SealedReviewProjection, reviewBundleFilePathsForProjection } = await import('../server/import-review/revisionProjection.mjs')
const { createSinglePaperPromotionService } = await import('../server/import-review/singlePaperPromotion.mjs')
const { configuredBlobStore } = await import('../server/paper-import/blobStore.mjs')
const { PRODUCT_MANIFEST } = await import('../server/paper-import/frozenProducts.mjs')
const { prepareSpellingReview, SPELLING_REVIEW_FILE } = await import('../server/paper-import/spellingReview.mjs')
const { createDraftPaperStore } = await import('../server/draft-paper/draftPaperStore.mjs')
const { packFromForPublication, recordUpgradePack, upgradePackSource, validateUpgradePackManifest } = await import('../server/paper-import/pdfUpgradePack.mjs')
const { createPdfFollow } = await import('../server/import-review/pdfFollow.mjs')
const { readReviewProductInventory } = await import('../server/import-review/importReviewRoutes.mjs')
const { createPaperBrowseOpenRoutes } = await import('../server/paper-browse/paperBrowseOpen.mjs')
const { withPublicationReader } = await import('../server/paper-canonical/visibility.mjs')
const { withReadablePaperGroupWorkset, projectPaperBrowseGroupCards } = await import('../server/api.mjs')
const { migrateGroupOwnershipFixture } = await import('./lib/groupOwnershipFixture.mjs')
const { BLOCK_PLANNER_VERSION } = await import('../server/draft-paper/blockStudentPdf.mjs')
const { digestJson, sha256 } = await import('../shared/paper-canonical/stable.mjs')
const { buildProductPreviewPayload } = await import('../server/import-review/reviewSubject.mjs')

const paperId = 'paper-pdf-behind'
const bankPath = path.join(root, 'bank.sqlite'), assets = path.join(root, 'assets')
const readJson = (dir, name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8'))
const writeJson = (dir, name, value) => { mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); writeFileSync(path.join(dir, name), JSON.stringify(value)) }
{ mkdirSync(assets); const db = new DatabaseSync(bankPath); db.exec(readFileSync(new URL('../data/sql/schema.sql', import.meta.url), 'utf8')); migrateGroupOwnershipFixture(db, assets); db.close() }
let passed = 0
const ok = name => { passed++; console.log(`PASS ${name}`) }
const store = createImportReviewStore({ dbPath: path.join(root, 'review.sqlite'), filesRoot: path.join(root, 'files'), rendererBuildId: 'fixture' })
const service = createSinglePaperPromotionService({ getStore: () => store, openDatabase: () => new DatabaseSync(bankPath),
  paperAssetsDir: assets, blobStore: configuredBlobStore() })
const reader = createDraftPaperStore({ groupTypeLabels: {}, isGroupPrintReady: () => ({ ok: true }), getQuestionGroupDetail: () => null,
  openDatabase: options => new DatabaseSync(bankPath, { readOnly: options?.readOnly ?? false }), openUserDatabase: () => null, paperAssetsDir: assets })
const currentDigest = () => {
  const db = new DatabaseSync(bankPath, { readOnly: true })
  try { return db.prepare('SELECT publication_digest AS digest FROM canonical_paper_publications WHERE paper_id = ? AND is_current = 1').get(paperId).digest } finally { db.close() }
}

// --- one paper, as a repair makes it --------------------------------------------------------------
let serial = 0
const folder = name => path.join(root, `${String(++serial).padStart(2, '0')}-${name}`)

/** `edits` are typo fixes: [pointer, before, after] on the printed text. The folder names `base`, as hydrate leaves it. */
function repaired(from, edits, { base }) {
  const dir = folder('repair')
  cpSync(from, dir, { recursive: true })
  const report = readJson(dir, SPELLING_REVIEW_FILE)
  for (const [pointer, before, after] of edits) {
    const target = report.targets.find(entry => entry.jsonPointer === pointer)
    const start = target.before.indexOf(before)
    assert(start >= 0, `${pointer} has no ${before}`)
    const was = printed(target)
    target.decision = 'correct'
    target.corrections = [...target.corrections.filter(entry => entry.start !== start), { start, before, after, category: 'spelling', certainty: 'unambiguous', reason: 'Synthetic typo' }]
      .sort((a, b) => a.start - b.start)
    target.note = 'Synthetic typo'
    // A repair writes the same fix wherever a lecture quotes the passage.
    for (const name of readdirSync(dir).filter(file => /^analysis-.*\.json$/u.test(file))) {
      const text = readFileSync(path.join(dir, name), 'utf8')
      writeFileSync(path.join(dir, name), text.replaceAll(JSON.stringify(was), JSON.stringify(printed(target))))
    }
  }
  writeJson(dir, SPELLING_REVIEW_FILE, report)
  if (removeOwnedReviewReferences(dir)) prebindReviewFixtureReferences(dir)
  if (base) hydrated(dir, base)
  return dir
}
const printed = target => target.corrections.toReversed().reduce((text, { start, before, after }) => text.slice(0, start) + after + text.slice(start + before.length), target.before)
function hydrated(dir, revision) {
  const sealedRevision = Object.fromEntries(['id', 'paperId', 'reviewKind', 'state', 'finalizedAt', 'bundleDigest', 'sourceDigest', 'candidateDigest', 'manifest'].map(key => [key, revision[key]]))
  writeJson(dir, 'signals/review-restore.json', { schemaVersion: 'review-restore-v1', paperId, origin: process.env.QUESTION_BANK_IMPORT_OPS_ORIGIN,
    revisionId: revision.id, bundleDigest: revision.bundleDigest, sealedRevision })
}
function restoreProducts(dir, from) {
  rmSync(path.join(dir, 'products'), { recursive: true })
  cpSync(path.join(from, 'products'), path.join(dir, 'products'), { recursive: true })
}

// A manifest for whatever the folder holds, also a spoiled one: the server, not this script, has to notice.
function upload(dir, baseRevisionId) {
  const projection = buildNck1PrintedContentProjection(dir, { requireAnalyses: true }, null)
  const { bundleDigest: _, ...body } = reviewFixtureManifest(dir, projection)
  const manifest = { ...body, ...(baseRevisionId ? { expectedBaseRevisionId: baseRevisionId } : {}) }
  manifest.files = reviewBundleFilePathsForProjection(dir, projection).map(file => {
    const bytes = readFileSync(path.join(dir, file.path))
    return { ...file, sha256: sha256(bytes), byteLength: bytes.length }
  })
  manifest.bundleDigest = reviewBundleDigest(manifest)
  const { id } = store.createRevision(manifest).revision
  for (const file of manifest.files) {
    const { destination } = store.fileForUpload(id, file.path)
    mkdirSync(path.dirname(destination), { recursive: true })
    writeFileSync(destination, readFileSync(path.join(dir, file.path)))
    store.completeFileUpload(id, file.path, file)
  }
  return id
}
async function finalize(dir, baseRevisionId) {
  const id = upload(dir, baseRevisionId)
  await store.finalizeUploadedRevision(id)
  return store.getRevision(id)
}
const publish = async revision => service.promoteOwner(paperId, revision.id, { intent: 'publish', bundleDigest: revision.bundleDigest,
  rendererBuildId: revision.rendererBuildId, targetVisibility: 'staff' }, 'synthetic-owner')
async function published(revision) {
  const result = await publish(revision)
  assert.equal(result.status, 'published', JSON.stringify(result.failure))
  return currentDigest()
}
const withBank = action => { const db = new DatabaseSync(bankPath); try { return action(db) } finally { db.close() } }
/** A pack as the build route leaves it: made for `source`, recorded only if that is still the current publication. */
async function makePack(source, { pages = 8, ...options } = {}) {
  const blobs = configuredBlobStore()
  const pdf = await blobs.put(Buffer.from(`%PDF-1.7 pack for ${source.revisionId}, ${pages} pages`), 'application/pdf')
  const plan = { planner: BLOCK_PLANNER_VERSION, edition: 'noListening8', tier: 'strict', fontSizePt: 12, pageCount: pages, verifyRounds: 1,
    answerBoxHeightsMm: { application: 65, continuation: 57 }, blocks: [{ fromGroupId: 'g1', toGroupId: 'g9', pages, lineHeightPt: 18 }] }
  const { paperId: id, sourceAssetVersion, publicationDigest, revisionId } = source
  const manifest = validateUpgradePackManifest({ schemaVersion: 'paper-pdf-upgrade-pack-v1', planner: BLOCK_PLANNER_VERSION, paperId: id,
    sourceAssetVersion, publicationDigest, revisionId, pageCounts: { noListening8: pages },
    files: [{ edition: 'noListening8', path: 'products/noListening8.pdf', pageCount: pages, sha256: pdf.sha256, byteLength: pdf.byteLength, inputSha256: pdf.sha256, plan }] })
  const manifestFile = await blobs.put(Buffer.from(JSON.stringify(manifest)), 'application/json')
  return withBank(db => recordUpgradePack(db, { manifest, manifestFile, store: blobs.identity, ...options })) && pdf.sha256
}
const told = []
/** The PDF list inside what the whole-paper page opens with, from the page's own route. */
const openRoute = createPaperBrowseOpenRoutes({ projectPaperBrowseGroupCards, getReviewStore: () => store })[0]
async function pageInventory() {
  let sent
  const request = Object.assign(new EventEmitter(), { headers: {} })
  const response = Object.assign(new EventEmitter(), { setHeader() {}, destroyed: false, writableEnded: false })
  const actor = { authMode: 'enforced', session: { role: 'owner', accountKind: 'human', userId: 'fixture-owner' } }
  await withPublicationReader(actor, () => new DatabaseSync(bankPath, { readOnly: true }), response, () => openRoute.handle({ request, response,
    url: new URL(`http://fixture/api/paper-browse/open?paperId=${paperId}`), context: { ...actor, paperAssetsDir: assets, resolveDataUserId: () => 'fixture-owner', withReadablePaperGroupWorkset,
      draftPaperStore: { readCurrentDraftPaperRefs: () => ({}), projectCurrentDraftPaper: () => ({ summary: null, draftContext: { currentDraftPaperId: null, groupIds: new Set() } }) },
      sendJson: (_response, status, payload) => { sent = { status, payload } } } }))
  response.emit('finish')
  assert.equal(sent?.status, 200, JSON.stringify(sent))
  assert.equal(sent.payload.pdfInventory.status, 'ok', JSON.stringify(sent.payload.pdfInventory))
  return sent.payload.pdfInventory.inventory
}
const waitlist = createPdfFollow({ dbPath: path.join(root, 'publish-queue.sqlite'), openDatabase: options => new DatabaseSync(bankPath, options),
  notify: message => { told.push(message) }, log() {} })
/** What the server has written down about the PDFs still to be made: the editions, or null when nothing is behind. */
const waitingFor = async () => { await waitlist.tick(); return waitlist.behind()[0]?.editions ?? null }
const packSource = () => withBank(db => upgradePackSource(db, paperId))
async function refused(name, run, code) {
  await assert.rejects(run, error => {
    assert.equal(error.code, code, `${name}: ${error.code} ${error.message}`)
    return true
  }, name)
  ok(`${name} → ${code}`)
}

const FIRST = ['/groups/0/blocks/0/content/0/text', 'source', 'sourse']
const SECOND = ['/groups/0/blocks/1/content/0/text', 'paragraph', 'paragreph']
try {
  const made = makeReviewRoot(folder('original'), paperId, undefined, { listening: false }).reviewRoot
  const spelling = prepareSpellingReview(readFileSync(path.join(made, 'materialization/nck1-source-materialization-v1.json')))
  Object.assign(spelling, { reviewedBy: 'import_agent', reviewedAt: '2026-09-02T00:00:00Z' })
  for (const target of spelling.targets) target.decision = 'unchanged'
  writeJson(made, SPELLING_REVIEW_FILE, spelling)
  removeOwnedReviewReferences(made)
  freezeReviewFixture(made)

  // --- before anything is published -----------------------------------------------------------------
  const original = await finalize(made)
  hydrated(made, original)
  const follow = repaired(made, [FIRST, SECOND], { base: original })
  const judged = judgePdfFollow({ beforeDirectory: made, afterDirectory: follow })
  assert.deepEqual([judged.later, judged.reasons, judged.changes.length], [true, [], 2])
  const unrecorded = folder('unrecorded'); cpSync(follow, unrecorded, { recursive: true })
  const behind = recordPdfBehind({ beforeDirectory: made, afterDirectory: follow })
  assert.deepEqual(behind.changes, judged.changes)
  assert.deepEqual(behind.typesetFrom, { revisionId: original.id, bundleDigest: original.bundleDigest })
  await refused('PDF 那一版没发布过', () => finalize(follow, original.id), 'PDF_FOLLOW_SOURCE_MISSING')

  const originalDigest = await published(original)
  const inventory = await reader.getPublishedPaperProductInventory(paperId, originalDigest)
  assert.equal(Object.hasOwn(inventory, 'behind'), false)
  ok('没落后的卷，库存里没有这个字段')
  const originalPack = await makePack(packSource())
  assert.equal(await waitingFor(), null)

  // --- finalize: every spoiled bundle is refused --------------------------------------------------
  const spoiled = (name, change, code, from = follow) => refused(name, () => {
    const dir = folder('spoiled'); cpSync(from, dir, { recursive: true })
    change(dir)
    return finalize(dir, original.id)
  }, code)
  const record = change => dir => { const manifest = readJson(dir, PRODUCT_MANIFEST); change(manifest.behind, manifest); writeJson(dir, PRODUCT_MANIFEST, manifest) }
  process.env.EQB_PDF_FOLLOWS = '0'
  await spoiled('开关关着却带记录', () => {}, 'PDF_FOLLOW_OFF')
  process.env.EQB_PDF_FOLLOWS = '1'
  await spoiled('正文改了却没写记录', () => {}, 'FROZEN_PRODUCTS_INVALID', unrecorded)
  await spoiled('正文没改却写了记录', dir => { const manifest = readJson(dir, PRODUCT_MANIFEST); writeJson(dir, PRODUCT_MANIFEST, { ...manifest, behind }) }, 'FROZEN_PRODUCTS_INVALID', made)
  await spoiled('typesetFrom 写成不存在的版本', record(value => { value.typesetFrom.revisionId = 'rev-none' }), 'PDF_FOLLOW_SOURCE_MISSING')
  await spoiled('typesetFrom 的校验值不对', record(value => { value.typesetFrom.bundleDigest = value.inputDigest }), 'PDF_FOLLOW_SOURCE_MISSING')
  await spoiled('changes 少一条', record(value => { value.changes.pop() }), 'PDF_FOLLOW_REFUSED')
  await spoiled('changes 多一条', record(value => { value.changes.push({ path: value.changes[1].path.replace(/\[\d+\]/u, '[9]'), before: 'a word', after: 'a ward' }) }), 'PDF_FOLLOW_REFUSED')
  await spoiled('changes 的 before 写错', record(value => { value.changes[0].before = value.changes[0].before.replace('text', 'tent') }), 'PDF_FOLLOW_REFUSED')
  await spoiled('记录里的进 PDF 文件校验值写错', record((value, manifest) => { value.inputDigest = manifest.files[0].sha256 }), 'FROZEN_PRODUCTS_INVALID')
  await spoiled('记录多一个没见过的字段', record(value => { value.note = 'x' }), 'FROZEN_PRODUCTS_INVALID')
  await spoiled('PDF 字节换掉，清单没换', dir => writeFileSync(path.join(dir, 'products/answerOnly.pdf'), readFileSync(path.join(dir, 'products/economy8.pdf'))), 'FROZEN_PRODUCTS_INVALID')
  await spoiled('PDF 其实是新的，却写着落后', dir => {
    const manifest = readJson(dir, PRODUCT_MANIFEST), file = manifest.files[0]
    const bytes = Buffer.concat([readFileSync(path.join(dir, file.path)), Buffer.from('\n')])
    writeFileSync(path.join(dir, file.path), bytes)
    Object.assign(file, { sha256: sha256(bytes), byteLength: bytes.length })
    writeJson(dir, PRODUCT_MANIFEST, manifest)
  }, 'PDF_FOLLOW_REFUSED')
  // The same record over a bundle that also changes something else: the digest is honest, the content is not.
  for (const [name, edit] of [
    ['夹带改一个选项', dir => correct(dir, /^\/groups\/0\/questions\/0\/options\/0\/text$/u)],
    ['夹带改一个题干', dir => correct(dir, /^\/groups\/0\/questions\/0\/stem$/u)],
['夹带改一句讲评', dir => {
      const analysis = readJson(dir, 'analysis-cloze.json')
      analysis.groups['group:cloze'].selectedLongSentences[0].analysisZh += '另外一句。'
      writeJson(dir, 'analysis-cloze.json', analysis)
    }],
  ]) {
    await refused(name, async () => {
      const dir = repaired(made, [FIRST, SECOND], { base: original })
      edit(dir)
      if (removeOwnedReviewReferences(dir)) prebindReviewFixtureReferences(dir)
      const verdict = judgePdfFollow({ beforeDirectory: made, afterDirectory: dir })
      assert.equal(verdict.later, false, name)
      const projection = buildNck1PrintedContentProjection(dir, { requireAnalyses: true }, null)
      const manifest = readJson(dir, PRODUCT_MANIFEST)
      writeJson(dir, PRODUCT_MANIFEST, { ...manifest, behind: { ...behind, inputDigest: projection.printInputDigest } })
      return finalize(dir, original.id)
    }, 'PDF_FOLLOW_REFUSED')
  }
  function correct(dir, pointer) {
    const WORD = /(?<![\w-])[A-Za-z]{5,}(?![\w-])/u
    const report = readJson(dir, SPELLING_REVIEW_FILE)
    const target = report.targets.find(entry => pointer.test(entry.jsonPointer) && WORD.test(entry.before))
    assert(target, `no target for ${pointer}`)
    const [word] = WORD.exec(target.before), start = target.before.indexOf(word)
    Object.assign(target, { decision: 'correct', note: 'x', corrections: [{ start, before: word, after: `${word.slice(0, 2)}q${word.slice(3)}`, category: 'spelling', certainty: 'unambiguous', reason: 'x' }] })
    writeJson(dir, SPELLING_REVIEW_FILE, report)
  }

  // --- the revision the PDFs were made from, damaged where it is stored: finalize and the check before publication both stop.
  // Each damage leaves a readable file that would compare as well as before, so only its digest can tell.
  const stored = await finalize(follow, original.id)
  store.assertPdfsMayFollowForPublication(stored.id)
  const withReview = action => { const db = new DatabaseSync(path.join(root, 'review.sqlite')); try { return action(db) } finally { db.close() } }
  async function damaged(name, damage) {
    const undo = damage()
    try {
      await refused(`${name}，定稿`, () => finalize(follow, stored.id), 'PDF_FOLLOW_SOURCE_MISSING')
      await refused(`${name}，发布前`, async () => store.assertPdfsMayFollowForPublication(stored.id), 'PDF_FOLLOW_SOURCE_MISSING')
    } finally { undo() }
    store.assertPdfsMayFollowForPublication(stored.id)
  }
  await damaged('出 PDF 那一版的文件坏了一个字节', () => {
    const file = path.join(store.revisionDirectory(original.id), SPELLING_REVIEW_FILE), bytes = readFileSync(file)
    const spoilt = Buffer.from(bytes.toString('utf8').replace('2026-09-02T', '2026-09-03T'))
    assert.deepEqual([spoilt.length, spoilt.equals(bytes)], [bytes.length, false])
    writeFileSync(file, spoilt)
    return () => writeFileSync(file, bytes)
  })
  await damaged('出 PDF 那一版存好的预览和校验值对不上', () => {
    const json = withReview(db => db.prepare('SELECT payload_json AS json FROM import_review_product_previews WHERE revision_id = ?').get(original.id).json)
    const save = value => withReview(db => assert.equal(db.prepare('UPDATE import_review_product_previews SET payload_json = ? WHERE revision_id = ?').run(value, original.id).changes, 1))
    const preview = JSON.parse(json)
    preview.paperAsset.paper.assetVersion = `${preview.paperAsset.paper.assetVersion}x`
    save(JSON.stringify(preview))
    return () => save(json)
  })

  // --- the honest one goes through, published first by nobody ---------------------------------------
  const early = await finalize(follow, stored.id)
  process.env.EQB_PDF_FOLLOWS = '0'
  const late = await publish(early)
  assert.deepEqual([late.status, late.failure?.failureCode], ['failed', 'PDF_FOLLOW_OFF'])
  ok('定稿以后把开关关了：不发，发布记成失败，不卡着发布位')
  assert.equal(currentDigest(), originalDigest)
  process.env.EQB_PDF_FOLLOWS = '1'
  const first = await finalize(follow, early.id)
  hydrated(follow, first)
  // Both ways a later repair opens its base: the stored revision, and the folder hydrated from it.
  assert(buildNck1SealedReviewProjection(store.revisionDirectory(first.id), first, { requireAnalyses: true }).frozenProducts.manifest.behind)
  assert(buildNck1ReviewProjection(follow, { requireAnalyses: true }, { revision: first, directory: follow }).frozenProducts.manifest.behind)
  ok('落后的那一版还能当底稿打开')
  const firstDigest = await published(first)
  const products = async (digest, edition = 'economy8') => ({ inventory: await reader.getPublishedPaperProductInventory(paperId, digest),
    sha: sha256((await reader.getPublishedPaperProduct(paperId, edition, digest)).pdfBytes) })
  const frozenSha = dir => readJson(dir, PRODUCT_MANIFEST).files.find(file => file.path === 'products/economy8.pdf').sha256
  let read = await products(firstDigest)
  assert.deepEqual(read.inventory.behind, { state: 'stopped', editions: ['largeNoListening', 'economy8', 'noListening8'] })
  assert.equal((await products(firstDigest, 'noListening8')).sha, originalPack)
  assert.equal(read.sha, frozenSha(made))
  ok('发布以后：正文是新的，印正文的款都标着落后，纯答案版不标，旧 PDF 照样能下')
  ok('新三款沿用上一版的包，也标着落后')
  assert.deepEqual((await pageInventory()).behind, read.inventory.behind)
  ok('整卷页打开时拿到的清单，和下载处的一样标着落后')
  assert.deepEqual((await readReviewProductInventory(store, first.id)).behind, { state: 'stopped', editions: ['largeNoListening', 'economy8'] })
  assert.equal(Object.hasOwn(await readReviewProductInventory(store, original.id), 'behind'), false)
  ok('试卷审核拿到的清单，也标着旧款落后；没落后的那一版没有')
  assert.deepEqual(await waitingFor(), ['largeNoListening', 'economy8', 'noListening8'])
  process.env.EQB_PDF_FOLLOWS = '0'
  assert.equal(withBank(db => packFromForPublication(db, { paperId, revisionId: first.id, compare: store.compareRevisionPrints })), null)
  process.env.EQB_PDF_FOLLOWS = '1'
  ok('开关关着，不沿用旧包，和现在一样')
  const interrupted = packSource()

  // --- the freeze command must not refresh the lecture alone and leave the student PDFs behind for good ---
  {
    const before = readFileSync(path.join(follow, PRODUCT_MANIFEST), 'utf8')
    const { status, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL('./import-pipeline/freeze-products.mjs', import.meta.url)), '--paper-dir', follow], { encoding: 'utf8' })
    assert.deepEqual([status, /这一版的 PDF 落后于正文，先删掉 products\/ 整套重出/u.test(stderr)], [1, true], stderr)
    assert.equal(readFileSync(path.join(follow, PRODUCT_MANIFEST), 'utf8'), before)
    ok('落后的卷不许只刷新讲评 PDF')
  }

  // --- a second typo before the PDFs caught up: the record says everything since the PDFs were made -------
  const wrong = repaired(follow, [['/groups/1/blocks/0/content/0/text', 'source', 'sourse']], { base: first })
  await refused('第二次改错字，记录却只写上一次的', async () => {
    const manifest = readJson(wrong, PRODUCT_MANIFEST)
    const projection = buildNck1PrintedContentProjection(wrong, { requireAnalyses: true }, null)
    writeJson(wrong, PRODUCT_MANIFEST, { ...manifest, behind: { ...manifest.behind, inputDigest: projection.printInputDigest } })
    return finalize(wrong, first.id)
  }, 'PDF_FOLLOW_REFUSED')
  // The version in between is behind itself: its files and digests are those of the PDFs, and the last fix alone is an honest difference from it.
  const between = repaired(follow, [['/groups/1/blocks/0/content/0/text', 'source', 'sourse']], { base: first })
  {
    const manifest = readJson(between, PRODUCT_MANIFEST)
    const { changes } = judgePdfFollow({ beforeDirectory: follow, afterDirectory: between })
    const last = changes.filter(change => !manifest.behind.changes.some(known => known.path === change.path))
    assert.equal(last.length, 1)
    writeJson(between, PRODUCT_MANIFEST, { ...manifest, behind: { ...manifest.behind, typesetFrom: { revisionId: first.id, bundleDigest: first.bundleDigest }, changes: last,
      inputDigest: buildNck1PrintedContentProjection(between, { requireAnalyses: true }, null).printInputDigest } })
  }
  await refused('第二次改错字，记录写成从中间那版出的 PDF，定稿', () => finalize(between, first.id), 'PDF_FOLLOW_REFUSED')
  // Finalize never lets such a revision exist, so it is entered by hand to ask publication on its own.
  const forged = upload(between, first.id)
  const finalized = state => withReview(db => db.prepare('UPDATE import_review_revisions SET state = ?, finalized_at = ? WHERE id = ?').run(state, state === 'uploading' ? null : new Date().toISOString(), forged))
  const payload = buildProductPreviewPayload(store.getRevision(forged), buildNck1ReviewProjection(between, { requireAnalyses: true }, { revision: first, directory: follow }))
  const text = JSON.stringify(payload)
  withReview(db => db.prepare(`INSERT INTO import_review_product_previews (revision_id, bundle_digest, renderer_build_id, payload_digest, payload_json)
    VALUES (?, ?, 'fixture', ?, ?)`).run(forged, store.getRevision(forged).bundleDigest, digestJson(JSON.parse(text)), text))
  finalized('awaiting_review')
  await refused('第二次改错字，记录写成从中间那版出的 PDF，发布前', async () => store.assertPdfsMayFollowForPublication(forged), 'PDF_FOLLOW_REFUSED')
  finalized('uploading')
  withReview(db => db.prepare('DELETE FROM import_review_product_previews WHERE revision_id = ?').run(forged))
  const next = repaired(follow, [['/groups/1/blocks/0/content/0/text', 'source', 'sourse']], { base: first })
  assert.equal(recordPdfBehind({ beforeDirectory: follow, afterDirectory: next }).changes.length, 3)
  assert.equal(readJson(next, PRODUCT_MANIFEST).behind.typesetFrom.revisionId, original.id)
  const drift = repaired(follow, [[SECOND[0], 'paragraph', 'perebreph']], { base: first })
  assert.equal(judgePdfFollow({ beforeDirectory: follow, afterDirectory: drift }).later, false)
  ok('连改几次凑成另一个词，不许后跟')
  const second = await finalize(next, first.id)
  hydrated(next, second)
  const secondDigest = await published(second)
  assert.equal((await products(secondDigest)).sha, frozenSha(made))
  assert.deepEqual(packSource().packFrom, { publicationDigest: originalDigest, revisionId: original.id, behind: true })
  await assert.rejects(makePack(interrupted), /发布了新版本/)
  ok('包做到一半又发了新正文：做出来的不登记，继续用原来那一包')
  await refused('补做的包多了一页，先等点头', () => makePack(packSource(), { pages: 9 }), 'PDF_UPGRADE_PACK_MORE_PAGES')
  assert.equal((await products(secondDigest, 'noListening8')).sha, originalPack)
  await refused('底稿已经被别人换了', () => {
    const stale = repaired(follow, [['/groups/2/blocks/0/content/0/text', 'source', 'sourse']], { base: first })
    recordPdfBehind({ beforeDirectory: follow, afterDirectory: stale })
    return finalize(stale, first.id)
  }, 'IMPORT_REVIEW_BASE_REVISION_STALE')

  // A pack made for this text ends the mark on its editions at once; the reviewed files still wait.
  const secondPack = await makePack(packSource())
  read = await products(secondDigest, 'noListening8')
  assert.deepEqual([read.sha, read.inventory.behind.editions], [secondPack, ['largeNoListening', 'economy8']])
  await waitlist.refresh(paperId)
  assert.deepEqual(await waitingFor(), ['largeNoListening', 'economy8'])
  ok('新三款补好：新文件先能下，这几款的标记同时没了，旧三款继续等')

  // --- the PDFs catch up: same text, new files, no record --------------------------------------------
  const caught = folder('caught'); cpSync(next, caught, { recursive: true })
  freezeReviewFixture(caught)
  const moved = readJson(caught, PRODUCT_MANIFEST).files.map(file => {
    const bytes = Buffer.concat([readFileSync(path.join(caught, file.path)), Buffer.from('%caught up\n')])
    writeFileSync(path.join(caught, file.path), bytes)
    return { ...file, sha256: sha256(bytes), byteLength: bytes.length }
  })
  writeJson(caught, PRODUCT_MANIFEST, { ...readJson(caught, PRODUCT_MANIFEST), files: moved })
  const done = await finalize(caught, second.id)
  const doneDigest = await published(done)
  read = await products(doneDigest)
  assert.equal(Object.hasOwn(read.inventory, 'behind'), false)
  assert.notEqual(read.sha, frozenSha(made))
  assert.deepEqual([packSource().packFrom, (await products(doneDigest, 'noListening8')).sha],
    [{ publicationDigest: secondDigest, revisionId: second.id, behind: false }, secondPack])
  ok('正文没变的新版本接着用同一包，不标落后')
  const stale = await products(secondDigest)
  assert.equal(stale.inventory.publicationDigest, secondDigest)
  assert.deepEqual([Object.hasOwn(stale.inventory, 'behind'), stale.sha], [false, read.sha])
  assert.deepEqual([await waitingFor(), told], [null, []])
  ok('补好以后：标记没了，字节是新的；早先打开的页面用旧地址重看，也拿到新的')
  assert.deepEqual([(await products(firstDigest)).sha, Boolean((await products(firstDigest)).inventory.behind)], [frozenSha(made), true])
  ok('正文不同的更早一版，不会配上别版的新 PDF')

  // --- only the pack is behind: the reviewed files were made again with the text, the new editions still print the last one ---
  const typo = repaired(caught, [['/groups/2/blocks/0/content/0/text', 'source', 'sourse']], { base: done })
  freezeReviewFixture(typo)
  const ahead = await finalize(typo, done.id)
  const aheadDigest = await published(ahead)
  const onlyPack = { state: 'stopped', editions: ['noListening8'] }
  assert.deepEqual([(await products(aheadDigest)).inventory.behind, (await pageInventory()).behind], [onlyPack, onlyPack])
  assert.deepEqual(await waitingFor(), ['noListening8'])
  ok('旧款已是新的、只有新三款沿用上一版的包：下载处和整卷页都标着新三款落后')

  // --- a repair that is more than typos leaves the pack behind it --------------------------------------
  const stem = folder('stem'); cpSync(typo, stem, { recursive: true })
  hydrated(stem, ahead)
  correct(stem, /^\/groups\/0\/questions\/0\/options\/0\/text$/u)
  if (removeOwnedReviewReferences(stem)) prebindReviewFixtureReferences(stem)
  freezeReviewFixture(stem)
  const stemDigest = await published(await finalize(stem, ahead.id))
  assert.equal(packSource().packFrom, undefined)
  await assert.rejects(reader.getPublishedPaperProduct(paperId, 'noListening8', stemDigest))
  ok('改到选项的新版本不沿用旧包')
  console.log(`${passed} 过`)
} finally { waitlist.stop(); if (process.env.KEEP) console.log(root); else rmSync(root, { recursive: true, force: true }) }
