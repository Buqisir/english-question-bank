// BUB-524 stage B: PDF upgrade packs. A published paper keeps its reviewed
// products (manifest-v1, bound by the publish report); a pack adds the three
// A3-sheet products (无听力大字 / 有听力小字 / 有听力大字) next to them for the
// same publication, in the content-addressed blob store, with one row per
// publication in paper_pdf_upgrade_packs (DDL: paper-canonical/publicationSchema.mjs).
//
// Serving is off unless EQB_BLOCK_PDF_PRODUCTS=1; a pack whose status is
// 'disabled' is never served, so the old products come back for that paper.
// Packs never replace or rewrite the reviewed products.
import v8 from 'node:v8'
import vm from 'node:vm'
import { sha256, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { BLOCK_PDF_EDITIONS, BLOCK_PDF_PRODUCTS } from '../../shared/paperPdfProducts.mjs'
import { BLOCK_PLANNER_VERSION, planBlockStudentPdf, validateBlockPlan } from '../draft-paper/blockStudentPdf.mjs'
import { publishedProductReport } from './frozenProducts.mjs'
import { pdfFollowsEnabled } from './pdfBehind.mjs'

export const UPGRADE_PACK_SCHEMA = 'paper-pdf-upgrade-pack-v1'
export const UPGRADE_PACK_STATUSES = Object.freeze(['active', 'disabled'])

export function blockPdfProductsEnabled(env = process.env) {
  return env.EQB_BLOCK_PDF_PRODUCTS === '1'
}

function packError(message, status = 409, code = 'PDF_UPGRADE_PACK_INVALID') {
  return Object.assign(new Error(`PDF 升级包不可用：${message}`), { code, status })
}

function hasTable(db) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'paper_pdf_upgrade_packs'").get())
}

// The one current publication of a paper and the Review revision whose
// reviewed products it published. Read-only; no rendering here.
export function upgradePackSource(db, paperId) {
  if (!/^[a-z0-9][a-z0-9._-]{0,127}$/u.test(paperId || '')) throw packError('卷号无效', 400)
  const rows = db.prepare(`SELECT version_name, source_asset_version, publication_digest
    FROM canonical_paper_publications WHERE paper_id = ? AND is_current = 1 AND visibility IN ('staff','public')`).all(paperId)
  if (rows.length !== 1) throw packError('这份卷没有唯一的当前发布版本', 404, 'PUBLICATION_NOT_FOUND')
  const consumption = { paperId, sourceAssetVersion: rows[0].source_asset_version, publicationDigest: rows[0].publication_digest }
  const { report } = publishedProductReport({ db, consumption })
  if (!report?.pdfProducts?.revisionId) throw packError('当前版本没有已审 PDF 产品，先完成审核发布')
  return { ...consumption, versionName: rows[0].version_name, revisionId: report.pdfProducts.revisionId,
    ...(report.pdfPackFrom ? { packFrom: report.pdfPackFrom } : {}) }
}

const listeningGroups = html => (html.match(/<section class="question-group"[^>]*data-canonical-group-type="listening"/g) || []).length

// Plans and renders the products, stores every PDF and the manifest as blobs.
// studentHtml(includeListening) is the reviewed student print HTML of
// source.revisionId. Papers without listening get 无听力大字 only.
// BUB-542: the planner only needs the PDF and page count; skipping the serialized
// HTML (page.content() plus embedded fonts) saves the serialized copy. Each try
// still sends the ~30 MB print HTML through the DevTools protocol, and V8 left
// those large strings for later: one dry run of ~30 tries grew the main
// process by 1.4 GB and OOM'd eqb (12-18). A full GC after every try keeps the
// peak to one try's worth (local 2024 I listening8: peak RSS 1933 -> 867 MB,
// time +6%).
export const pdfOnlyRender = (render, { collect = collectGarbage } = {}) => async (html, options = {}) => {
  try {
    return await render(html, { ...options, serializeHtml: false })
  } finally {
    collect()
  }
}

let exposedGc = null
export function collectGarbage() {
  if (!exposedGc) {
    // Same call as node --expose-gc, without changing the service's command line.
    v8.setFlagsFromString('--expose-gc')
    exposedGc = vm.runInNewContext('gc')
  }
  exposedGc()
}

const asBytes = value => (Buffer.isBuffer(value) ? value : Buffer.from(String(value)))

// Plans the products in this process: [{ edition, pageCount, plan, pdfBytes }].
export async function planUpgradeProducts({ plain, full, render }) {
  plain = String(plain)
  full = String(full)
  const listening = listeningGroups(full)
  if (listening !== 0 && listening !== 2) throw packError('听力题组数不是 0 或 2')
  const results = []
  const keep = (edition, result) => results.push({ edition, pageCount: result.pageCount, plan: result.plan, pdfBytes: result.pdfBytes })
  const noListening = await planBlockStudentPdf(plain, { edition: 'noListening8', render })
  keep('noListening8', noListening)
  if (listening) {
    keep('listening8', await planBlockStudentPdf(full, { edition: 'listening8', render }))
    keep('listeningComfort', await planBlockStudentPdf(full, { edition: 'listeningComfort', render, noListeningPlan: noListening.plan, basePlan: noListening.basePlan, bodyHtml: plain }))
  }
  return results
}

// studentHtml(includeListening) is the reviewed student print HTML of
// source.revisionId (string or UTF-8 bytes). Papers without listening get
// 无听力大字 only. planProducts runs the planner: in this process (tests), or
// in a child process (BUB-553, see pdfUpgradePackChild.mjs).
// buildProducts (BUB-553): a builder that makes the two student print HTMLs
// itself (the upgrade-pack child) and returns the results with their input
// digests; otherwise this process makes them with studentHtml.
export async function buildUpgradePack({ source, studentHtml, render, blobStore, log = () => {}, planProducts = null, buildProducts = null }) {
  let results, inputSha256
  if (buildProducts) ({ results, inputSha256 } = await buildProducts())
  else {
    const plain = asBytes(await studentHtml(false))
    const full = asBytes(await studentHtml(true))
    inputSha256 = upgradeInputDigests(plain, full)
    results = await (planProducts ?? planUpgradeProducts)({ plain, full, render })
  }
  const files = []
  for (const result of results) {
    const blob = await blobStore.put(Buffer.from(result.pdfBytes), 'application/pdf')
    files.push({ edition: result.edition, path: `products/${result.edition}.pdf`, pageCount: result.pageCount, sha256: blob.sha256,
      byteLength: blob.byteLength, inputSha256: inputSha256[result.edition], plan: result.plan })
    log({ edition: result.edition, pageCount: result.pageCount, tier: result.plan.tier })
  }
  const manifest = {
    schemaVersion: UPGRADE_PACK_SCHEMA, planner: BLOCK_PLANNER_VERSION,
    paperId: source.paperId, sourceAssetVersion: source.sourceAssetVersion,
    publicationDigest: source.publicationDigest, revisionId: source.revisionId,
    pageCounts: Object.fromEntries(files.map(file => [file.edition, file.pageCount])),
    files,
  }
  validateUpgradePackManifest(manifest)
  const manifestBytes = Buffer.from(`${stableStringify(manifest)}\n`)
  const manifestFile = await blobStore.put(manifestBytes, 'application/json')
  return { manifest, manifestFile }
}

export function upgradeInputDigests(plain, full) {
  return { noListening8: sha256(plain), listening8: sha256(full), listeningComfort: sha256(full) }
}

export function validateUpgradePackManifest(manifest) {
  const bad = message => { throw packError(`清单无效：${message}`) }
  if (manifest?.schemaVersion !== UPGRADE_PACK_SCHEMA || manifest.planner !== BLOCK_PLANNER_VERSION) bad('版本')
  if (typeof manifest.paperId !== 'string' || !Number.isSafeInteger(manifest.sourceAssetVersion)
    || !/^sha256:[a-f0-9]{64}$/.test(manifest.publicationDigest || '') || typeof manifest.revisionId !== 'string') bad('身份')
  const editions = (manifest.files || []).map(file => file.edition)
  if (!['noListening8', 'noListening8,listening8,listeningComfort'].includes(editions.join())) bad('产品组合')
  for (const file of manifest.files) {
    if (file.path !== `products/${file.edition}.pdf` || !Number.isSafeInteger(file.pageCount) || file.pageCount < 1 || file.pageCount > (file.edition === 'listeningComfort' ? 16 : 12)
      || !/^sha256:[a-f0-9]{64}$/.test(file.sha256 || '') || !/^sha256:[a-f0-9]{64}$/.test(file.inputSha256 || '')
      || !Number.isSafeInteger(file.byteLength) || file.byteLength < 5
      || file.plan?.pageCount !== file.pageCount || manifest.pageCounts?.[file.edition] !== file.pageCount) bad(file.edition)
    try { validateBlockPlan(file.plan, file.edition) } catch { bad(`${file.edition} 分页计划`) }
  }
  if (Object.keys(manifest.pageCounts || {}).sort().join() !== [...editions].sort().join()) bad('页数表')
  return manifest
}

// Records the pack for its publication, active. Refuses when the paper's
// current publication moved on while the pack was being built.
export function recordUpgradePack(db, { manifest, manifestFile, store, acceptMorePages = false }) {
  if (!hasTable(db)) throw packError('数据库还没有升级包表，请先部署', 503)
  const current = upgradePackSource(db, manifest.paperId)
  if (current.publicationDigest !== manifest.publicationDigest || current.revisionId !== manifest.revisionId) {
    throw packError('制作期间这份卷发布了新版本，请重做')
  }
  // BUB-766: a pack that replaces a behind one may not quietly gain a page; the Owner says yes first.
  const borrowed = !acceptMorePages && borrowedPack(db, manifest.paperId, manifest.publicationDigest, current.packFrom)
  if (borrowed?.behind) {
    const more = manifest.files.filter(file => file.pageCount > (borrowed.pageCounts[file.edition] ?? Infinity))
    if (more.length) throw packError(`比眼前在用的多了页：${more.map(file => `${file.edition} ${borrowed.pageCounts[file.edition]} → ${file.pageCount}`).join('，')}`, 409, 'PDF_UPGRADE_PACK_MORE_PAGES')
  }
  db.prepare(`INSERT INTO paper_pdf_upgrade_packs
      (paper_id, publication_digest, status, manifest_sha256, manifest_byte_length, store, page_counts_json)
    VALUES (?, ?, 'active', ?, ?, ?, ?)
    ON CONFLICT (paper_id, publication_digest) DO UPDATE SET status = 'active',
      manifest_sha256 = excluded.manifest_sha256, manifest_byte_length = excluded.manifest_byte_length,
      store = excluded.store, page_counts_json = excluded.page_counts_json, updated_at = datetime('now')`)
    .run(manifest.paperId, manifest.publicationDigest, manifestFile.sha256, manifestFile.byteLength, store,
      JSON.stringify(manifest.pageCounts))
  return readUpgradePackRow(db, manifest.paperId, manifest.publicationDigest)
}

// Per-paper rollback: 'disabled' serves the reviewed products again.
export function setUpgradePackStatus(db, paperId, publicationDigest, status) {
  if (!UPGRADE_PACK_STATUSES.includes(status)) throw packError('状态无效', 400)
  if (!hasTable(db)) throw packError('数据库还没有升级包表，请先部署', 503)
  const changed = db.prepare(`UPDATE paper_pdf_upgrade_packs SET status = ?, updated_at = datetime('now')
    WHERE paper_id = ? AND publication_digest = ?`).run(status, paperId, publicationDigest).changes
  if (!changed) throw packError('这份卷的当前版本没有升级包', 404, 'PDF_UPGRADE_PACK_NOT_FOUND')
  return readUpgradePackRow(db, paperId, publicationDigest)
}

// A damaged page table must not break paper open: it just serves no block editions.
function parsePageCounts(text) {
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

export function readUpgradePackRow(db, paperId, publicationDigest) {
  if (!hasTable(db)) return null
  const row = db.prepare(`SELECT paper_id, publication_digest, status, manifest_sha256, manifest_byte_length, store,
      page_counts_json, created_at, updated_at
    FROM paper_pdf_upgrade_packs WHERE paper_id = ? AND publication_digest = ?`).get(paperId, publicationDigest)
  if (!row) return null
  return { paperId: row.paper_id, publicationDigest: row.publication_digest, status: row.status,
    manifestFile: { sha256: row.manifest_sha256, byteLength: row.manifest_byte_length }, store: row.store,
    pageCounts: parsePageCounts(row.page_counts_json), createdAt: row.created_at, updatedAt: row.updated_at }
}

// BUB-766: a new publication used to lose the pack until one was made for it. Its report may now name the publication
// whose pack stays in use: `behind` false when both print the same, true when only passage typos differ.
function borrowedPack(db, paperId, publicationDigest, from) {
  if (!from || readUpgradePackRow(db, paperId, publicationDigest)) return null
  const row = readUpgradePackRow(db, paperId, from.publicationDigest)
  return row && { ...row, behind: from.behind }
}

/** The pack to serve: the publication's own, also when it was disabled, then the one its report names. */
export function readPublicationPack(db, paperId, publicationDigest, report) {
  return readUpgradePackRow(db, paperId, publicationDigest) ?? borrowedPack(db, paperId, publicationDigest, report?.pdfPackFrom)
}

// Asked while the earlier publication is still the current one. Null keeps things as they were before BUB-766.
export function packFromForPublication(db, { paperId, revisionId, compare }) {
  if (!pdfFollowsEnabled() || !hasTable(db)) return null
  let current
  try { current = upgradePackSource(db, paperId) } catch (error) {
    if (['PUBLICATION_NOT_FOUND', 'PDF_UPGRADE_PACK_INVALID', 'FROZEN_PRODUCTS_INVALID'].includes(error.code)) return null
    throw error
  }
  const own = readUpgradePackRow(db, paperId, current.publicationDigest)
  const from = own ? { publicationDigest: current.publicationDigest, revisionId: current.revisionId } : current.packFrom
  if (!from || (own ?? readUpgradePackRow(db, paperId, from.publicationDigest))?.status !== 'active') return null
  const compared = compare(from.revisionId, revisionId)
  return compared?.same || compared?.later
    ? { publicationDigest: from.publicationDigest, revisionId: from.revisionId, behind: compared.later } : null
}

// Inventory entries for a served pack: [{ edition, label, pageCount }].
export function upgradePackEditions(row, env = process.env) {
  if (!blockPdfProductsEnabled(env) || row?.status !== 'active') return []
  return BLOCK_PDF_EDITIONS.filter(edition => Number.isSafeInteger(row.pageCounts?.[edition]))
    .map(edition => ({ edition, label: BLOCK_PDF_PRODUCTS[edition], pageCount: row.pageCounts[edition] }))
}

// Reads one served product's bytes; every byte is checked against the manifest.
export async function loadUpgradePackProduct({ row, edition, blobStore, signal, env = process.env }) {
  if (!blockPdfProductsEnabled(env)) throw packError('新三款 PDF 尚未开放', 404, 'PDF_UPGRADE_PACK_NOT_FOUND')
  if (row?.status !== 'active') throw packError('这份卷没有可用的新三款 PDF', 404, 'PDF_UPGRADE_PACK_NOT_FOUND')
  return readPackProduct({ row, edition, blobStore, signal })
}

// Agent/Owner check before the switch opens: any recorded pack, active or
// disabled, switch on or off, with the same byte checks as serving.
export async function loadUpgradePackProductForReview({ row, edition, blobStore, signal }) {
  if (!row) throw packError('这份卷的当前版本没有升级包', 404, 'PDF_UPGRADE_PACK_NOT_FOUND')
  if (!BLOCK_PDF_EDITIONS.includes(edition)) throw packError('edition 必须是新三款之一', 400)
  return readPackProduct({ row, edition, blobStore, signal })
}

export async function readUpgradePackManifest({ row, blobStore, signal }) {
  if (row.store !== blobStore.identity) throw packError('文件存储与登记不一致')
  const manifestBytes = await blobStore.get({ ...row.manifestFile, mediaType: 'application/json' }, { signal })
  const manifest = validateUpgradePackManifest(JSON.parse(manifestBytes.toString('utf8')))
  if (manifest.paperId !== row.paperId || manifest.publicationDigest !== row.publicationDigest) throw packError('清单身份不同')
  return manifest
}

// Per-edition summary of a manifest for the status read.
export function upgradePackPlanSummary(manifest) {
  return Object.fromEntries(manifest.files.map(({ edition, pageCount, plan }) => {
    const leading = plan.blocks.map(block => block.lineHeightPt)
    return [edition, { pageCount, tier: plan.tier, fontSizePt: plan.fontSizePt, blocks: plan.blocks.length,
      lineHeightPt: [Math.min(...leading), Math.max(...leading)], answerBoxHeightsMm: plan.answerBoxHeightsMm, figureScales: plan.figureScales ?? {},
      orphanAccepted: plan.orphanAccepted === true, lowStartAccepted: plan.lowStartAccepted === true, clozeStartInfeasible: plan.clozeStartInfeasible === true,
      applicationGivenTight: plan.applicationGivenTight === true, recovered: plan.recovered ?? [] }]
  }))
}

async function readPackProduct({ row, edition, blobStore, signal }) {
  const manifest = await readUpgradePackManifest({ row, blobStore, signal })
  const file = manifest.files.find(entry => entry.edition === edition)
  if (!file) throw packError('这份卷没有这一款', 404, 'PDF_UPGRADE_PACK_NOT_FOUND')
  const pdfBytes = await blobStore.get({ sha256: file.sha256, byteLength: file.byteLength, mediaType: 'application/pdf' }, { signal })
  if (pdfBytes.subarray(0, 5).toString() !== '%PDF-') throw packError('文件不是 PDF')
  return { pdfBytes, pageCount: file.pageCount, edition, manifest }
}
