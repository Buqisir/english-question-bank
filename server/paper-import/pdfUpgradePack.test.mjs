// BUB-524 stage B: upgrade-pack storage, per-paper rollback and the serving
// switch. Planning itself (Chromium) is covered by blockStudentPdf tests and
// the 15-paper acceptance runs.
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { sha256, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { ensureCanonicalPublicationDatabaseShape } from '../paper-canonical/publicationSchema.mjs'
import { BLOCK_PLANNER_VERSION } from '../draft-paper/blockStudentPdf.mjs'
import { createBlobStore } from './blobStore.mjs'
import {
  loadUpgradePackProduct, packFromForPublication, readPublicationPack, readUpgradePackRow, recordUpgradePack, setUpgradePackStatus, upgradePackEditions,
  upgradePackSource, validateUpgradePackManifest,
} from './pdfUpgradePack.mjs'

const PAPER = 'paper-mock-test'
const DIGEST = `sha256:${'a'.repeat(64)}`
const ON = { EQB_BLOCK_PDF_PRODUCTS: '1' }

function database({ digest = DIGEST } = {}) {
  const db = new DatabaseSync(':memory:')
  ensureCanonicalPublicationDatabaseShape(db)
  db.exec(`CREATE TABLE paper_asset_versions (paper_id TEXT, version_name TEXT, asset_version INTEGER, status TEXT);
    CREATE TABLE paper_import_runs (paper_id TEXT, asset_version INTEGER, status TEXT, publish_report_json TEXT);`)
  db.prepare(`INSERT INTO canonical_paper_publications (paper_id, version_name, source_asset_version, publication_digest, visibility, is_current)
    VALUES (?, 'v1', 1, ?, 'staff', 1)`).run(PAPER, digest)
  db.prepare("INSERT INTO paper_asset_versions VALUES (?, 'v1', 1, 'published')").run(PAPER)
  db.prepare("INSERT INTO paper_import_runs VALUES (?, 1, 'published', ?)").run(PAPER, JSON.stringify({
    paperId: PAPER, assetVersion: 1, versionName: 'v1', canonicalPublicationDigest: digest,
    pdfProducts: { approvalId: 'approval-1', revisionId: 'revision-1', bundleDigest: `sha256:${'b'.repeat(64)}` },
  }))
  return db
}

const plan = (edition, pageCount, tier, fontSizePt, blocks) => ({
  planner: BLOCK_PLANNER_VERSION, edition, tier, fontSizePt, pageCount, verifyRounds: 1,
  answerBoxHeightsMm: { application: 65, continuation: 57 },
  blocks: blocks.map(([from, to, pages, lineHeightPt]) => ({ fromGroupId: from, toGroupId: to, pages, lineHeightPt })),
})

async function storedPack(blobStore) {
  const pdf = text => Buffer.from(`%PDF-1.7 ${text}`)
  const files = []
  for (const [edition, pageCount, product] of [
    ['noListening8', 8, plan('noListening8', 8, 'strict', 12, [['g1', 'g9', 8, 18]])],
    ['listening8', 9, plan('listening8', 9, 'over', 10.5, [['l1', 'g9', 9, 15]])],
    ['listeningComfort', 10, plan('listeningComfort', 10, 'strict', 12, [['l1', 'l2', 2, 18], ['g1', 'g9', 8, 18]])],
  ]) {
    const blob = await blobStore.put(pdf(edition), 'application/pdf')
    files.push({ edition, path: `products/${edition}.pdf`, pageCount, sha256: blob.sha256, byteLength: blob.byteLength,
      inputSha256: sha256(Buffer.from(edition)), plan: product })
  }
  const manifest = validateUpgradePackManifest({ schemaVersion: 'paper-pdf-upgrade-pack-v1', planner: BLOCK_PLANNER_VERSION,
    paperId: PAPER, sourceAssetVersion: 1, publicationDigest: DIGEST, revisionId: 'revision-1',
    pageCounts: { noListening8: 8, listening8: 9, listeningComfort: 10 }, files })
  const manifestFile = await blobStore.put(Buffer.from(`${stableStringify(manifest)}\n`), 'application/json')
  return { manifest, manifestFile }
}

// Routes close the database after each request; the test reuses one in memory.
function keepOpen(db) {
  return new Proxy(db, { get: (target, key) => key === 'close' ? () => {}
    : typeof target[key] === 'function' ? target[key].bind(target) : target[key] })
}

function blobs() {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'eqb-pack-'))
  return createBlobStore({ backend: 'local', rootDir, storageEnv: {} })
}

test('source is the current publication and the revision its reviewed products came from', () => {
  const source = upgradePackSource(database(), PAPER)
  assert.deepEqual(source, { paperId: PAPER, sourceAssetVersion: 1, publicationDigest: DIGEST, versionName: 'v1', revisionId: 'revision-1' })
  assert.throws(() => upgradePackSource(database(), 'paper-missing'), { code: 'PUBLICATION_NOT_FOUND' })
})

test('a recorded pack is served only with the switch on and while active; disabled rolls back per paper', async () => {
  const db = database()
  const blobStore = blobs()
  const { manifest, manifestFile } = await storedPack(blobStore)
  const row = recordUpgradePack(db, { manifest, manifestFile, store: blobStore.identity })
  assert.equal(row.status, 'active')
  assert.deepEqual(upgradePackEditions(row, {}), [])
  assert.deepEqual(upgradePackEditions(row, ON).map(entry => [entry.label, entry.pageCount]),
    [['无听力大字', 8], ['有听力小字', 9], ['有听力大字', 10]])
  const product = await loadUpgradePackProduct({ row, edition: 'listening8', blobStore, env: ON })
  assert.equal(product.pageCount, 9)
  assert.equal(product.pdfBytes.subarray(0, 5).toString(), '%PDF-')
  await assert.rejects(loadUpgradePackProduct({ row, edition: 'listening8', blobStore, env: {} }), { code: 'PDF_UPGRADE_PACK_NOT_FOUND' })

  const disabled = setUpgradePackStatus(db, PAPER, DIGEST, 'disabled')
  assert.deepEqual(upgradePackEditions(disabled, ON), [])
  await assert.rejects(loadUpgradePackProduct({ row: disabled, edition: 'noListening8', blobStore, env: ON }), { code: 'PDF_UPGRADE_PACK_NOT_FOUND' })
  // Rebuilding re-activates the same publication's row.
  assert.equal(recordUpgradePack(db, { manifest, manifestFile, store: blobStore.identity }).status, 'active')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM paper_pdf_upgrade_packs').get().n, 1)
  // A damaged page table never breaks paper open: the row just offers no new editions.
  db.prepare("UPDATE paper_pdf_upgrade_packs SET page_counts_json = '{oops'").run()
  assert.deepEqual(upgradePackEditions(readUpgradePackRow(db, PAPER, DIGEST), ON), [])
})

test('a pack built for an older publication is refused', async () => {
  const blobStore = blobs()
  const { manifest, manifestFile } = await storedPack(blobStore)
  const moved = database({ digest: `sha256:${'c'.repeat(64)}` })
  assert.throws(() => recordUpgradePack(moved, { manifest, manifestFile, store: blobStore.identity }), /发布了新版本/)
  assert.equal(readUpgradePackRow(moved, PAPER, DIGEST), null)
})

// BUB-766: which earlier pack a new publication keeps using.
test('an earlier pack stays in use only when both print the same or differ in passage typos', async () => {
  const db = database(), blobStore = blobs()
  const { manifest, manifestFile } = await storedPack(blobStore)
  const asked = []
  const from = (result, enabled = '1') => {
    const before = process.env.EQB_PDF_FOLLOWS
    process.env.EQB_PDF_FOLLOWS = enabled
    try {
      return packFromForPublication(db, { paperId: PAPER, revisionId: 'revision-2',
        compare: (...ids) => { asked.push(ids); return result } })
    } finally { if (before === undefined) delete process.env.EQB_PDF_FOLLOWS; else process.env.EQB_PDF_FOLLOWS = before }
  }
  const later = { same: false, later: true }
  assert.equal(from(later), null)
  recordUpgradePack(db, { manifest, manifestFile, store: blobStore.identity })
  const named = { publicationDigest: DIGEST, revisionId: 'revision-1' }
  assert.equal(from(later, '0'), null)
  assert.deepEqual(asked, [])
  assert.deepEqual(from(later), { ...named, behind: true })
  assert.deepEqual(from({ same: true, later: false }), { ...named, behind: false })
  assert.equal(from({ same: false, later: false }), null)
  assert.equal(from(null), null)
  assert.deepEqual(asked[0], ['revision-1', 'revision-2'])

  // The next publication borrows it; the one after compares with the pack's own revision, not with the publication between.
  const next = `sha256:${'c'.repeat(64)}`
  const report = { paperId: PAPER, assetVersion: 1, versionName: 'v1', canonicalPublicationDigest: next, pdfPackFrom: { ...named, behind: true },
    pdfProducts: { approvalId: 'approval-2', revisionId: 'revision-1b', bundleDigest: `sha256:${'b'.repeat(64)}` } }
  db.prepare('UPDATE canonical_paper_publications SET publication_digest = ?').run(next)
  db.prepare('UPDATE paper_import_runs SET publish_report_json = ?').run(JSON.stringify(report))
  assert.equal(readPublicationPack(db, PAPER, next, report).behind, true)
  assert.deepEqual(from(later), { ...named, behind: true })
  assert.deepEqual(asked.at(-1), ['revision-1', 'revision-2'])

  // One page more waits for a yes; without it the earlier pack stays in use.
  const grown = structuredClone(manifest)
  Object.assign(grown, { publicationDigest: next, revisionId: 'revision-1b' })
  grown.pageCounts.noListening8 = 9; grown.files[0].pageCount = 9; grown.files[0].plan.pageCount = 9; grown.files[0].plan.blocks[0].pages = 9
  assert.throws(() => recordUpgradePack(db, { manifest: grown, manifestFile, store: blobStore.identity }),
    { code: 'PDF_UPGRADE_PACK_MORE_PAGES', message: /noListening8 8 → 9/ })
  assert.equal(readPublicationPack(db, PAPER, next, report).publicationDigest, DIGEST)
  recordUpgradePack(db, { manifest: grown, manifestFile, store: blobStore.identity, acceptMorePages: true })
  assert.deepEqual([readPublicationPack(db, PAPER, next, report).publicationDigest, readPublicationPack(db, PAPER, next, report).behind], [next, undefined])

  // A pack rolled back for this paper is neither served nor handed on, and the borrowed one does not come back.
  setUpgradePackStatus(db, PAPER, next, 'disabled')
  assert.deepEqual(upgradePackEditions(readPublicationPack(db, PAPER, next, report), ON), [])
  assert.equal(from(later), null)
})

test('manifest validation rejects a wrong product set, page table or plan', async () => {
  const { manifest } = await storedPack(blobs())
  assert.throws(() => validateUpgradePackManifest({ ...manifest, files: manifest.files.slice(1) }), /产品组合/)
  assert.throws(() => validateUpgradePackManifest({ ...manifest, pageCounts: { ...manifest.pageCounts, listening8: 8 } }), /listening8/)
  const broken = structuredClone(manifest)
  broken.files[0].plan.blocks[0].lineHeightPt = 13
  assert.throws(() => validateUpgradePackManifest(broken), /分页计划/)
})

test('a byte-changed stored PDF is refused', async () => {
  const db = database()
  const blobStore = blobs()
  const { manifest, manifestFile } = await storedPack(blobStore)
  const row = recordUpgradePack(db, { manifest, manifestFile, store: blobStore.identity })
  await assert.rejects(loadUpgradePackProduct({ row: { ...row, store: 'r2:other/bucket' }, edition: 'noListening8', blobStore, env: ON }), /存储/)
})

test('routes: build/rollback needs an agent or a same-origin Owner; exports refuse print and 404 an absent pack', async () => {
  const { createImportReviewRoutes } = await import('../import-review/importReviewRoutes.mjs')
  const { createExportRoutes } = await import('../exports/exportRoutes.mjs')
  const { runRoutes } = await import('../router/index.mjs')
  const reviewRoutes = createImportReviewRoutes({ getStore: () => ({}), openDatabase: () => database(), agentToken: 'agent', shipToken: 'ship' })
  const call = async (routes, method, url, context, headers = {}) => {
    const out = {}
    await runRoutes(routes, { request: { method, headers }, url: new URL(`http://localhost${url}`),
      response: { setHeader() {}, getHeader() {}, writeHead(status, headers) { Object.assign(out, { status, headers }) }, end(body) { out.bytes = body } },
      context: { readJsonBody: async () => ({ status: 'disabled' }), sendJson(_r, status, body) { Object.assign(out, { status, body }) }, ...context } })
    return out
  }
  const packUrl = `/api/import-agent-reviews/papers/${PAPER}/pdf-upgrade-pack`
  assert.equal((await call(reviewRoutes, 'POST', packUrl, { session: null })).status, 401)
  assert.equal((await call(reviewRoutes, 'POST', packUrl, { session: { role: 'member', accountKind: 'human' } })).status, 401)
  assert.equal((await call(reviewRoutes, 'POST', packUrl, { session: { role: 'owner', accountKind: 'human' } })).status, 403)
  // Agent rollback on a paper without a pack: 404, not a silent success.
  assert.equal((await call(reviewRoutes, 'POST', packUrl, { session: { accountKind: 'import_agent', username: 'agent-cloud' } })).status, 404)

  // Review download: switch off and pack disabled, still served (byte-checked) to the Agent.
  const agent = { session: { accountKind: 'import_agent', username: 'agent-cloud' } }
  const shared = database()
  const store = blobs()
  const stored = await storedPack(store)
  recordUpgradePack(shared, { ...stored, store: store.identity })
  setUpgradePackStatus(shared, PAPER, DIGEST, 'disabled')
  const checkRoutes = createImportReviewRoutes({ getStore: () => ({}), openDatabase: () => keepOpen(shared), getBlobStore: () => store,
    agentToken: 'agent', shipToken: 'ship' })
  const download = await call(checkRoutes, 'GET', `${packUrl}?edition=listening8`, agent)
  assert.equal(download.status, 200)
  assert.equal(download.headers['x-eqb-pagination-pages'], '9')
  assert.equal(download.bytes.subarray(0, 5).toString(), '%PDF-')
  const status = await call(checkRoutes, 'GET', packUrl, agent)
  assert.equal(status.body.pack.status, 'disabled')
  assert.equal(status.body.plans.listening8.pageCount, 9)
  assert.deepEqual([status.body.plans.listening8.orphanAccepted, status.body.plans.listening8.lowStartAccepted, status.body.plans.listening8.clozeStartInfeasible], [false, false, false])
  assert.equal((await call(checkRoutes, 'GET', `${packUrl}?edition=economy8`, agent)).status, 400)
  assert.equal((await call(checkRoutes, 'GET', `${packUrl}?edition=listening8`, { session: null })).status, 401)
  assert.equal((await call(reviewRoutes, 'GET', `${packUrl}?edition=listening8`, agent)).status, 404)

  const absent = Object.assign(new Error('none'), { code: 'PDF_UPGRADE_PACK_NOT_FOUND' })
  const exportRoutes = createExportRoutes({})
  const draftPaperStore = { async getPublishedPaperProduct() { throw absent } }
  const pdf = await call(exportRoutes, 'GET', `/api/exports/papers/${PAPER}/pdf?edition=noListening8&publicationDigest=${DIGEST}`, { draftPaperStore })
  assert.equal(pdf.status, 404)
  const print = await call(exportRoutes, 'GET', `/api/exports/papers/${PAPER}/print?edition=listening8&publicationDigest=${DIGEST}`, { draftPaperStore })
  assert.equal(print.status, 400)
  assert.match(print.body.error, /只有 PDF/)
})

test('routes: a build waits for memory first; a refusal is a retryable 503 and frees the build slot', async () => {
  const { createImportReviewRoutes } = await import('../import-review/importReviewRoutes.mjs')
  const { runRoutes } = await import('../router/index.mjs')
  let gates = 0
  const marks = []
  const routes = createImportReviewRoutes({ getStore: () => ({}), openDatabase: () => database(),
    getPdfFollow: () => ({ async mark(paperId, state) { marks.push([paperId, state]); if (state === 'making') throw new Error('no table') } }), agentToken: 'agent', shipToken: 'ship',
    async upgradePackMemoryGate({ code, config }) {
      gates++
      assert.ok(config === null || config.waitMs <= 60_000)
      throw Object.assign(new Error('服务器内存紧张，这次没有制作 PDF 升级包。请过一会再试。'), { code, status: 503, retryable: true })
    } })
  const call = async body => {
    const out = {}
    await runRoutes(routes, { request: { method: 'POST', headers: {} },
      url: new URL(`http://localhost/api/import-agent-reviews/papers/${PAPER}/pdf-upgrade-pack`),
      response: { setHeader() {}, getHeader() {}, writeHead() {}, end() {} },
      context: { session: { accountKind: 'import_agent', username: 'agent-cloud' }, readJsonBody: async () => body,
        sendJson(_r, status, payload) { Object.assign(out, { status, body: payload }) } } })
    return out
  }
  for (const body of [{}, { dryRun: true }]) {
    const refused = await call(body)
    assert.equal(refused.status, 503)
    assert.equal(refused.body.code, 'PDF_UPGRADE_PACK_MEMORY_BUSY')
    assert.equal(refused.body.retryable, true)
  }
  // BUB-766: only a real build says how the PDFs of a paper come along; a busy server is not a failure, and nothing here stops a build.
  assert.deepEqual(marks, [[PAPER, 'making'], [PAPER, 'waiting']])
  assert.equal(gates, 2, 'the second build was not refused as BUSY: the slot was freed')
  // A status change does not build, so it never waits for memory.
  assert.equal((await call({ status: 'disabled' })).status, 404)
  assert.equal(gates, 2)
})

test('the pack planner renders PDF-only: no serialized HTML, other options kept', async () => {
  const { pdfOnlyRender } = await import('./pdfUpgradePack.mjs')
  const seen = []
  let collected = 0
  const render = pdfOnlyRender(async (html, options) => {
    seen.push([html, options])
    if (html === 'fail') throw new Error('render failed')
    return { pageCount: 1 }
  }, { collect: () => { collected += 1 } })
  await render('<p>x</p>', { generatePdf: false, inspect: null })
  await render('<p>y</p>')
  assert.deepEqual(seen, [['<p>x</p>', { generatePdf: false, inspect: null, serializeHtml: false }], ['<p>y</p>', { serializeHtml: false }]])
  // Every try is followed by a full GC, a failed one too.
  await assert.rejects(render('fail'), /render failed/)
  assert.equal(collected, 3)
})

test('collectGarbage runs a full GC without --expose-gc', async () => {
  const { collectGarbage } = await import('./pdfUpgradePack.mjs')
  collectGarbage()
  collectGarbage()
})

test('BUB-553: a build runs in a child process; its errors come back and its temp directory goes', async () => {
  const { readdirSync, mkdirSync, utimesSync } = await import('node:fs')
  const { runUpgradePackChild, sweepUpgradePackTempDirs, upgradePackChildConfig, UPGRADE_PACK_TEMP_PREFIX } = await import('./pdfUpgradePackChild.mjs')
  const root = mkdtempSync(path.join(tmpdir(), 'pack-child-test-'))
  // Not a print HTML: the planner refuses in the child, before any render.
  await assert.rejects(runUpgradePackChild({ plain: Buffer.from('<html><body><p>x</p></body></html>'), full: '<html><body></body></html>',
    heapMb: 256, deadlineMs: 60_000, root }), error => /canonical A4 print geometry/.test(error.message)
    // No invented status: the route maps it exactly as it did in-process.
    && error.status === undefined && error.name === 'Error')
  assert.deepEqual(readdirSync(root), [])
  // Start-up sweep: only directories older than any build.
  mkdirSync(path.join(root, `${UPGRADE_PACK_TEMP_PREFIX}old`))
  mkdirSync(path.join(root, `${UPGRADE_PACK_TEMP_PREFIX}new`))
  mkdirSync(path.join(root, 'other'))
  const old = new Date(Date.now() - 3_600_000)
  utimesSync(path.join(root, `${UPGRADE_PACK_TEMP_PREFIX}old`), old, old)
  assert.equal(await sweepUpgradePackTempDirs({ root, olderThanMs: 600_000 }), 1)
  assert.deepEqual(readdirSync(root).sort(), [`${UPGRADE_PACK_TEMP_PREFIX}new`, 'other'])
  assert.deepEqual(upgradePackChildConfig({}), { heapMb: 1536, deadlineMs: 600_000 })
  assert.throws(() => upgradePackChildConfig({ EQB_PDF_PACK_HEAP_MB: '64' }), /EQB_PDF_PACK_HEAP_MB/)
})

test('BUB-553 step 0: the child makes the worker\'s exact student print HTMLs from the stored revision', async () => {
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  const { makeReviewRoot } = await import('../../scripts/verify-universal-nck1-publish.mjs')
  delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  const { freezeReviewFixture, finalizeReviewFixture } = await import('../../scripts/lib/reviewPublicationFixture.mjs')
  const { createImportReviewStore } = await import('../import-review/importReviewStore.mjs')
  const { childRevisionBuilder, revisionStudentHtmls } = await import('./pdfUpgradePackChild.mjs')
  const root = mkdtempSync(path.join(tmpdir(), 'pack-revision-test-'))
  const store = createImportReviewStore({ dbPath: path.join(root, 'review.sqlite'), filesRoot: path.join(root, 'files'),
    rendererBuildId: 'fixture-original-renderer' })
  await store.ready()
  const fixture = makeReviewRoot(path.join(root, 'source'), 'paper-pack-step0', undefined, { listening: true })
  finalizeReviewFixture({ directory: fixture.reviewRoot, output: root, projection: freezeReviewFixture(fixture.reviewRoot), store, approve: false })
  const revisionId = store.paperDetail('paper-pack-step0', { includeProjection: false }).revisions[0].id
  const worker = async includeListening => sha256(Buffer.from((await store.revisionTask(revisionId,
    { kind: 'printHtml', version: 'student', includeListening })).projection.printHtml))
  const child = await revisionStudentHtmls(await store.revisionTaskSource(revisionId))
  assert.equal(sha256(child.plain), await worker(false))
  assert.equal(sha256(child.full), await worker(true))
  // A whole build: input digests are the worker HTMLs'; the identity check runs on what came back.
  const checked = []
  const build = childRevisionBuilder({ source: id => store.revisionTaskSource(id), check: identity => checked.push(identity.paperId),
    config: () => ({ heapMb: 1536, deadlineMs: 600_000 }) })
  const { results, inputSha256 } = await build(revisionId)()
  assert.deepEqual(results.map(result => result.edition), ['noListening8', 'listening8', 'listeningComfort'])
  assert.deepEqual(inputSha256, { noListening8: await worker(false), listening8: await worker(true), listeningComfort: await worker(true) })
  // First the revision alone (before the build), then each returned identity.
  assert.deepEqual(checked, [undefined, 'paper-pack-step0', 'paper-pack-step0'])
  // A projection that does not match the store's revision fails the build.
  const refusing = childRevisionBuilder({ source: async id => ({ ...await store.revisionTaskSource(id),
    assertIdentity: () => { throw Object.assign(new Error('mismatch'), { code: 'IMPORT_REVIEW_PROJECTION_MISMATCH' }) } }),
  config: () => ({ heapMb: 1536, deadlineMs: 600_000 }) })
  await assert.rejects(refusing(revisionId)(), { code: 'IMPORT_REVIEW_PROJECTION_MISMATCH' })
  // A build that fails while another measuring render runs answers with its error, not at the deadline.
  const { runUpgradePackChild } = await import('./pdfUpgradePackChild.mjs')
  const tooTall = html => html.toString().replace('</head>', '<style>.canonical-options{height:4000px!important}</style></head>')
  const failed = Date.now()
  await assert.rejects(runUpgradePackChild({ plain: Buffer.from(tooTall(child.plain)), full: tooTall(child.full), heapMb: 1536, deadlineMs: 45_000,
    root: path.join(root, 'too-tall') }), error => { assert.equal(error.timedOut, undefined, error.message); return /超出排版/.test(error.message) })
  assert.ok(Date.now() - failed < 45_000)
  // A child that does not finish in time is stopped and the build answers 500, never hangs.
  // (A small heap cap is not a reliable way to kill it: this fixture fits in 128 MB on CI.)
  const stalled = childRevisionBuilder({ source: id => store.revisionTaskSource(id), config: () => ({ heapMb: 1536, deadlineMs: 1 }) })
  const { captureLogLines } = await import('../observability.mjs')
  const lines = []
  const restore = captureLogLines(line => lines.push(JSON.parse(line)))
  try {
    await assert.rejects(stalled(revisionId)(), { code: 'PDF_UPGRADE_PACK_CHILD_FAILED', status: 500, timedOut: true })
  } finally { restore() }
  assert.deepEqual(lines.filter(line => line.ev === 'pdf-upgrade-pack-timeout').map(line => [line.revisionId, line.deadlineMs]), [[revisionId, 1]])
})

test('a heading keeps with the styled table behind it, not with the question after the table', async () => {
  const { renderPaginatedPaper } = await import('../draft-paper/paginationRenderer.mjs')
  const { closeChromiumPool } = await import('../draft-paper/chromiumPool.mjs')
  // The table ends the page; the question after it opens the next one.
  const html = marker => `<!doctype html><html><head><style>@page{size:A4;margin:20mm}body{margin:0}h3,p,table{margin:0}
.letter,h3{height:20px;break-after:avoid}table{height:100px}.q{height:100px;break-inside:avoid}</style>${marker}</head><body>
<div class="letter">A</div><div><p style="height:760px">Text</p><h3>Costs</h3><table style="width:100%"><tr><td>x</td></tr></table></div>
<div class="q">21</div><div class="q">22</div></body></html>`
  const pages = async marker => (await renderPaginatedPaper(html(marker), { generatePdf: false,
    inspect: page => page.evaluate(() => [...document.querySelectorAll('.pagedjs_page')].map(sheet =>
      [...sheet.querySelectorAll('.letter,h3,table,.q')].map(node => node.className || node.localName).join(' '))) })).inspection
  try {
    assert.deepEqual(await pages('<style data-pdf-block-product="student-block-v1"></style>'), ['letter h3 table', 'q q'])
    // Other products replay plans made with the paged.js fault, so theirs stays.
    assert.deepEqual(await pages(''), ['letter', 'h3 table q', 'q q'])
  } finally { await closeChromiumPool() }
})

test('BUB-553: the API charges its own memory to main from start-up; memory.low is opt-in and must fit; nothing else changes', async () => {
  const { startMainMemoryAccounting } = await import('../unitMemoryCgroup.mjs')
  const unit = '/cg/system.slice/eqb.service'
  const start = ({ env = {}, self = '0::/system.slice/eqb.service/main\n', control = '\n', high = String(2611 * 2 ** 20), failOn = null } = {}) => {
    const files = { '/proc/self/cgroup': self, [`${unit}/cgroup.subtree_control`]: control, [`${unit}/memory.high`]: `${high}\n` }
    const writes = []
    const result = startMainMemoryAccounting({ env, root: '/cg',
      read: file => { if (files[file] == null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return files[file] },
      write: (file, text) => { if (failOn && file.endsWith(failOn)) throw Object.assign(new Error('denied'), { code: 'EACCES' }); writes.push([file.replace(`${unit}/`, ''), text]) } })
    return { result, writes }
  }
  const on = ['cgroup.subtree_control', '+memory']
  const noLow = ['main/memory.low', '0']
  assert.deepEqual(start(), { result: { enabled: true, lowMb: 0 }, writes: [on, noLow] })
  assert.deepEqual(start({ control: 'memory pids\n' }), { result: { enabled: true, lowMb: 0 }, writes: [noLow] })
  assert.deepEqual(start({ env: { EQB_MAIN_MEMORY_LOW_MB: '1000' } }),
    { result: { enabled: true, lowMb: 1000 }, writes: [on, ['main/memory.low', String(1000 * 2 ** 20)]] })
  // Over the unit's limit with a full leaf, or not a number: accounting stays, no memory.low.
  for (const low of ['1100', 'lots']) {
    const { result, writes } = start({ env: { EQB_MAIN_MEMORY_LOW_MB: low } })
    assert.deepEqual([result.enabled, result.lowMb, writes], [true, 0, [on]])
    assert.match(result.error, /EQB_MAIN_MEMORY_LOW_MB/)
  }
  assert.deepEqual(start({ failOn: 'subtree_control' }), { result: { enabled: false, lowMb: 0, error: 'denied', code: 'EACCES' }, writes: [] })
  // Switched off, not delegated, cgroup v1, or no /proc at all: nothing is written and nothing is said.
  for (const options of [{ env: { EQB_PDF_PACK_CGROUP: 'off' } }, { self: '0::/system.slice/eqb.service\n' }, { self: '4:memory:/x\n' }, { self: null }])
    assert.deepEqual(start(options), { result: null, writes: [] })
  // It only helps if it runs before the other modules do.
  const api = readFileSync(new URL('../api.mjs', import.meta.url), 'utf8')
  assert.equal(api.split('\n').find(line => line.startsWith('import')), "import { mainMemoryAccounting } from './startMemoryAccounting.mjs'")
})

test('BUB-553 C: a build gets its own pdf-pack leaf beside main; no delegation or a failed write keeps the old path', async () => {
  const { prepareUpgradePackCgroup, runUpgradePackChild, upgradePackCgroupLimits, upgradePackReserveMb } = await import('./pdfUpgradePackChild.mjs')
  const files = { '/proc/self/cgroup': '0::/system.slice/eqb.service/main\n', '/cg/system.slice/eqb.service/cgroup.subtree_control': '\n',
    '/cg/system.slice/eqb.service/pdf-pack/memory.events': 'oom 0\noom_kill 0\n' }
  const read = file => { if (!(file in files)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return files[file] }
  const writes = []
  const leaf = prepareUpgradePackCgroup({ limits: { highMb: 1280, maxMb: 1536 }, root: '/cg', read,
    write: (file, text) => writes.push([file, text]), mkdir: () => {} })
  assert.equal(leaf.dir, '/cg/system.slice/eqb.service/pdf-pack')
  assert.deepEqual(writes.map(([file, text]) => [file.replace('/cg/system.slice/eqb.service/', ''), text]), [
    ['cgroup.subtree_control', '+memory'], ['pdf-pack/memory.max', String(1536 * 2 ** 20)],
    ['pdf-pack/memory.high', String(1280 * 2 ** 20)], ['pdf-pack/memory.swap.max', '0'], ['pdf-pack/memory.oom.group', '1']])
  assert.equal(leaf.oomKills(), 0)
  // Not delegated (the API in the unit's own cgroup): no leaf.
  files['/proc/self/cgroup'] = '0::/system.slice/eqb.service\n'
  assert.equal(prepareUpgradePackCgroup({ limits: { highMb: 1280, maxMb: 1536 }, root: '/cg', read, write: () => {}, mkdir: () => {} }), null)
  assert.equal(upgradePackCgroupLimits({ EQB_PDF_PACK_CGROUP: 'off' }), null)
  assert.deepEqual(upgradePackCgroupLimits({}), { highMb: 1280, maxMb: 1536 })
  // API anon + a full leaf must fit under the unit: the start reserve is never below the leaf's max.
  assert.equal(upgradePackReserveMb({}), 1536)
  assert.equal(upgradePackReserveMb({ EQB_PDF_PACK_MEMORY_RESERVE_MB: '1400' }), 1536)
  assert.equal(upgradePackReserveMb({ EQB_PDF_PACK_MEMORY_RESERVE_MB: '1700' }), 1700)
  assert.equal(upgradePackReserveMb({ EQB_PDF_PACK_CGROUP_HIGH_MB: '1500', EQB_PDF_PACK_CGROUP_MAX_MB: '1800' }), 1800)
  assert.equal(upgradePackReserveMb({ EQB_PDF_PACK_CGROUP: 'off' }), 1400)
  assert.throws(() => upgradePackCgroupLimits({ EQB_PDF_PACK_CGROUP_HIGH_MB: '1600' }), /below/)
  const root = mkdtempSync(path.join(tmpdir(), 'pack-cgroup-test-'))
  const html = { plain: Buffer.from('<html><body><p>x</p></body></html>'), full: '<html><body></body></html>', heapMb: 256, deadlineMs: 60_000, root }
  // A leaf that cannot take the child: the build runs (and fails as before) where it is.
  await assert.rejects(runUpgradePackChild({ ...html, cgroup: () => ({ oomKills: () => 0, enter: () => { throw new Error('EACCES') }, limits: {} }) }),
    error => /canonical A4 print geometry/.test(error.message))
  // Killed by the leaf's OOM: reported as such.
  let kills = 0
  await assert.rejects(runUpgradePackChild({ ...html, cgroup: () => ({ limits: { maxMb: 1536 }, oomKills: () => kills,
    enter: pid => { kills += 1; process.kill(pid, 'SIGKILL') } }) }),
  error => error.code === 'PDF_UPGRADE_PACK_CHILD_FAILED' && error.status === 500 && error.reason === 'cgroup-oom' && /cgroup oom/.test(error.message))
})
