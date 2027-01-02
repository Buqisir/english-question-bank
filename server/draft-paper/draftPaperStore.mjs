import { recordCommunityUsageSafely } from '../community/usageStore.mjs'
import { recordExportedGroupsSafely } from '../used-groups/usedGroups.mjs'
import { createPublicationReader, groupHidden, matchesReadablePublication, paperHidden, publicationNotFound, requestPublicationReader, requireReadablePublication, withBankPublicationSnapshot } from '../paper-canonical/visibility.mjs'
// draft-desk-b step4 (SW-5 retirement, plan.md "步4"): the Vivliostyle CLI
// export line that used to live in exportDraftPaperPdf below (execFileSync +
// mkdtempSync + copyFileSync + a scratch tempdir under `exportDir`) is gone —
// exportDraftPaperPdf now consumes getDraftPaperPagination's in-memory
// pdfBytes directly (see that function's own doc comment). readFileSync
// stays; it is still used by inlineFigureImages below.
import { existsSync, readFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { assertDraftPrintData, buildPrintHtml } from '../print-renderer.mjs'
import { buildAnswerOnlyHtml, buildAssembledAnswerOnlyHtml } from '../answer-renderer.mjs'
import { BLOCK_PDF_EDITIONS, requirePaperPdfEdition } from '../../shared/paperPdfProducts.mjs'
import { DRAFT_PAPER_PRODUCTS, requireDraftPaperProduct } from '../../shared/draftPaperProducts.mjs'
import { draftEditFingerprint } from '../../shared/draftEditFingerprint.mjs'
import {
  DRAFT_BLOCK_ANCHOR_PREFIX,
  DRAFT_BLOCK_ID_PATTERN,
  createDraftBlockKinds,
  draftOrderCount,
  newDraftBlockId,
  presentDraftBlock,
  readDraftBlockRows,
  readDraftOrderRows,
  renumberDraftOrder,
  shiftDraftOrderAfter,
} from './draftPaperBlocks.mjs'
import { canonicalSourceConsumptionForGroup, isActiveCanonicalItem } from '../paper-canonical/consumerRuntime.mjs'
import { projectCanonicalConsumerGroup, selectedFamilyContractIdForGroup } from '../../shared/paper-canonical/consumerProjection.mjs'
import { planSourceReferencePublication } from '../paper-import/sourceReferencePublication.mjs'
import { loadAnswerSource } from '../paper-import/runAnswerSourceWorker.mjs'
import { frozenProductInventory, frozenProductLabel } from '../paper-import/pdfProductSet.mjs'
import { pdfBehindInventory, pdfsCaughtUp } from '../paper-import/pdfBehind.mjs'
import { pdfBehindState } from '../import-review/pdfFollow.mjs'
import { frozenProductResult, loadStoredProductsFromReport, publishedProductReport } from '../paper-import/frozenProducts.mjs'
import { loadUpgradePackProduct, readPublicationPack, upgradePackEditions } from '../paper-import/pdfUpgradePack.mjs'
import { configuredBlobStore } from '../paper-import/blobStore.mjs'
import {
  loadCanonicalGrammarFillPrintChrome,
} from '../paper-canonical/grammarFillPrintSourceBinding.mjs'
import {
  loadPublicationBoundSourceAssetRepresentation,
} from '../paper-canonical/sourceAssetRepresentation.mjs'
import {
  immutablePublicationSourceForConsumption,
} from '../paper-canonical/publication.mjs'
import {
  loadGroupAnalysisTexts,
  loadGroupOfficialModelAnswers,
} from './analysisText.mjs'
import { createOnce } from '../user-data/createRequests.mjs'
import { renderPaginatedPaper } from './paginationRenderer.mjs'
import { recordServerPhase } from '../serverTiming.mjs'
import { rendererPaperFontCss, withEmbeddedPaperFonts, withRendererPaperFonts, withWebPaperFontsFromRenderer } from '../paper-fonts.mjs'
import { createDraftPreviewHistory } from './draftPreviewHistory.mjs'
// planStudentProductPdf / renderExplicitStudentProductPdf serve only
// getAssemblyPaperProduct (the standard-paper editions). Teacher drafts render
// once through renderDraftProduct below (draft-paper-v2 spec sections 2 and 5).
import { studentProductPolicy, planStudentProductPdf, renderExplicitStudentProductPdf } from './studentProductPdf.mjs'
import { applyDraftStudentLayout } from './draftStudentProduct.mjs'
import {
  loadBoundPaperPaginationPlan,
  paginationPlanEdition,
  paginationSlotBindings,
} from '../paper-import/paginationPlan.mjs'
import { ownsCompletePaperOpening } from '../../shared/paper-canonical/listeningPresentation.mjs'
import { applyPaginationDomContract } from './paginationDomContract.mjs'
import { CONTENT_BLOCK_ANSWER_CSS, contentBlockHeadingText, renderContentBlockAnswerSection } from './contentBlockPrint.mjs'
import { UNIT_PRACTICE_KIND } from '../unit-pack/practice.mjs'

// draft-desk-b step2 (SW-A, cr-step1-lite.md — "步2/4 必验"): confirmed empirically
// (this cut's dev probe against a real figure-bearing paper-asset group, not checked
// in) that renderPaginatedPaper's page.setContent() loads printHtml against an inert
// `about:blank` document — a root-relative <img src="/paper-assets/..."> (the
// imageMode:'web' default every OTHER buildDraftPrintHtml caller uses) never even
// generates a network request under that base (zero Playwright 'request' events
// fire; the <img> reports naturalWidth/naturalHeight 0 despite `complete: true`) —
// there is nothing for a path-absolute reference to resolve against. The existing
// Vivliostyle export line below (exportDraftPaperPdf) sidesteps the identical
// problem with imageMode:'file' (bare relative filename src) PLUS copying the real
// PNG into the SAME directory as a temp HTML FILE it then feeds to Vivliostyle via a
// real file:// load — that trick only works for an on-disk HTML file, not an
// in-memory string handed to page.setContent(). inlineFigureImages takes the SAME
// imageMode:'file' output (bare filename src + collected
// {relativeName, absoluteSourcePath} entries) and inlines each image as a base64
// data: URI directly into the HTML string instead — data: URIs resolve under ANY
// base (including about:blank), so the resulting HTML is fully self-contained and
// safe to hand to page.setContent() with no dependency on a live static file route
// or a temp directory on disk.
// 一次最多加入 / 移出几组。一套卷现在最多 11 组，留足余量。
export const DRAFT_BATCH_MAX = 40

const FIGURE_IMAGE_MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
}

// A manifest-referenced figure file that is absent on disk is a paper-assets
// DATA error, not a renderer-unavailable condition. An unguarded readFileSync
// throws a raw Node ENOENT (error.code === 'ENOENT', message starts with
// 'ENOENT:'), which sendDraftMutationError's `message.includes('ENOENT')` lane
// (the renderer-toolchain fallback added by 359b0bc6) would absorb into 503
// "精排 PDF 不可用" — the wrong status and envelope for a data-integrity
// condition. The existsSync gate below rethrows with a typed FIGURE_ASSET_MISSING
// code whose message carries the missing path but contains no 'ENOENT' token,
// so the routes classifier falls through to 400 (the classification the
// pagination route returned for this throw before
// 359b0bc6) while the renderer-toolchain ENOENT fallback keeps catching
// genuine polyfill/chromium filesystem ENOENTs as 503.
export function inlineFigureImages(html, images) {
  let result = html
  for (const image of images) {
    const ext = path.extname(image.relativeName).toLowerCase()
    const mime = FIGURE_IMAGE_MIME_TYPES[ext] || 'application/octet-stream'
    if (!existsSync(image.absoluteSourcePath)) {
      throw Object.assign(new Error(`Figure asset not found: ${image.absoluteSourcePath}`), { code: 'FIGURE_ASSET_MISSING' })
    }
    const dataUri = `data:${mime};base64,${readFileSync(image.absoluteSourcePath).toString('base64')}`
    // `images` entries come from figureImageSrc's sequential `fig-${n}${ext}` naming
    // (print-renderer.mjs) — unique per buildDraftPrintHtml call, so a plain
    // split/join (not a regex) is safe and avoids escaping the filename as a pattern.
    result = result.split(`src="${image.relativeName}"`).join(`src="${dataUri}"`)
  }
  return result
}

// draft-desk-b step2 (MF-4, plan.md "步2 — DOM 契约 + 缓存解耦"): a DECOUPLED
// signature for the new paged.js pagination cache (getDraftPaperPagination below).
// step2/3 deliberately kept this separate from `draftPaperPrintSignature` (the old
// Vivliostyle-line signature) rather than unifying them, because the two caches'
// invalidation rules briefly disagreed on `title` (DP-title, see below) — step4
// retired `draftPaperPrintSignature` and the 30s-TTL cache it served entirely
// (SW-5, owner ruling 2026-07-12: 退役不迁移) once exportDraftPaperPdf itself
// switched to consuming this cache via getDraftPaperPagination, so there is now
// only ONE pagination cache and ONE signature function in this module.
//
// Fields included are the plan.md step2 "布局编辑" set (group identity/order/
// page-break-before) PLUS `title` (draft-desk-b step3, DP-title owner ruling
// 2026-07-12, Option B — see cr-step2-lite.md "DP-title" and plan.md's step2 Must-Do
// revision note). `title` remains included because it is rendered in the document
// body and can change pagination. The standard page footer is independently owned
// by print-renderer.mjs and never embeds the product title. studentLabel and the
// item list view stay excluded — neither ever reaches the printed page.
export function draftPaperPaginationSignature(
  draftPaper,
  versionType,
  canonicalConsumptionSignature = null,
) {
  return JSON.stringify({
    id: draftPaper.id,
    title: draftPaper.title,
    versionType,
    canonicalConsumptionSignature,
    // BUB-368: no item id. Undo restores a group under a new item id, and
    // nothing rendered reads it (suggestions map groups to items per request),
    // so the same groups in the same order hit the same render.
    items: draftPaper.items.map((item) => ({
      groupId: item.groupId,
      orderIndex: item.orderIndex,
      pageBreakBefore: item.pageBreakBefore,
    })),
    // 内容块（草稿卷通用块）：没有块的草稿卷签名不变。
    ...(draftPaper.blocks?.length ? { blocks: draftPaper.blocks.map((block) => ({
      id: block.id,
      kind: block.kind,
      orderIndex: block.orderIndex,
      pageBreakBefore: block.pageBreakBefore,
      payload: block.payload,
      offline: block.view?.items?.map((entry) => entry.offline === true),
    })) } : {}),
  })
}

// print-form (plan.md Must Do 2, owner 必答题拍板 2026-07-12: 魔法数字整套删除
// — the word-count heuristic that used to live in this module
// (buildPageBreakSuggestions/estimateEnglishWords, retired) is replaced by a
// judgment derived from the ACTUAL rendered page layout instead of guessing
// ahead of time. Two pure, independently-testable pieces:
//
//   1. evaluatePageBreakAcrossPages(firstPage, printForm) — the judgment
//      function itself (owner-ratified semantics, 议题2 六裁点 +
//      prototype-print-form-v2.html): given the earlier of two pages a
//      question-group spans (`firstPage`), decide whether that specific
//      page boundary is a REAL break for the given print form.
//        - a4 (single-sided loose sheets): every page boundary is a break.
//        - a3 (folded, double-sided, 2-up — 面对 = 版(1,2)/(3,4)/…, i.e. every
//          physical A3 sheet holds 4 logical pages: 版(4k+1,4k+2) on its front
//          face, 版(4k+3,4k+4) on its back face): a boundary is a break only
//          when `firstPage` is even — odd->even (版1→版2, 版3→版4, …) is the
//          SAME face, side by side, never a break. firstPage%4===2 (版2→版3,
//          版6→版7, …) flips the same physical sheet over ("翻面");
//          firstPage%4===0 (版4→版5, 版8→版9, …) moves to a new physical
//          sheet ("换张").
//   2. derivePageBreakSuggestions(paginatedHtml, {...}) — parses the ALREADY
//      server-rendered, DOM-contract-tagged HTML (paginationDomContract.mjs's
//      frozen `.preview-page` / `data-group-id` output — this function only
//      ever consumes that finished contract, it never re-implements or
//      second-guesses it) to find which question-groups actually span a page
//      boundary, then applies (1) to each boundary.
//
// print_form deliberately never enters draftPaperPaginationSignature (plan.md
// 裁点2: "A4/A3 不改排版，只改判据与计数") — suggestions are cheaply re-derived
// from the cached paginatedHtml on every call, so a print-form toggle alone
// never invalidates the render cache.
export function evaluatePageBreakAcrossPages(firstPage, printForm) {
  if (printForm === 'a3') {
    if (firstPage % 4 === 2) {
      return { broken: true, reason: `跨页断篇（第${firstPage}/${firstPage + 1}版，翻面）` }
    }
    if (firstPage % 4 === 0) {
      return { broken: true, reason: `跨页断篇（第${firstPage}/${firstPage + 1}版，换张）` }
    }
    return { broken: false, reason: '' }
  }
  return { broken: true, reason: `跨页断篇（第${firstPage}/${firstPage + 1}页）` }
}

// Maps each `data-group-id` found in `paginatedHtml` to the ordered, unique
// list of 1-based page numbers it appears on. Page boundaries are found the
// same way paginationDomContract.mjs's own sanity check does (a plain
// `.preview-page` container match, not a full DOM parse — this module never
// re-parses the contract, only scans its already-frozen output), and content
// is chunked between consecutive container matches (page N's chunk runs from
// its own container's start to the next container's start, or end-of-string
// for the last page) — page containers are top-level siblings in document
// order, so this chunking is exact regardless of nested markup depth.
// `<template>` blocks (paged.js's own inert "master copy" of every group,
// tagged with the same data-group-id per paginationDomContract.mjs's own doc
// comment) are stripped first so they can never be mistaken for a real page.
function extractGroupPageSpans(paginatedHtml) {
  const withoutTemplates = paginatedHtml.replace(/<template[^>]*>[\s\S]*?<\/template>/gi, '')
  const pageStarts = []
  const pageContainerRegex = /<div class="[^"]*\bpreview-page\b[^"]*"/g
  let containerMatch
  while ((containerMatch = pageContainerRegex.exec(withoutTemplates))) {
    pageStarts.push(containerMatch.index)
  }
  const spans = new Map()
  pageStarts.forEach((start, index) => {
    const end = index + 1 < pageStarts.length ? pageStarts[index + 1] : withoutTemplates.length
    const chunk = withoutTemplates.slice(start, end)
    const pageNumber = index + 1
    const groupIdsOnPage = new Set()
    const groupIdRegex = /data-group-id="([^"]+)"/g
    let groupMatch
    while ((groupMatch = groupIdRegex.exec(chunk))) {
      groupIdsOnPage.add(groupMatch[1])
    }
    for (const groupId of groupIdsOnPage) {
      if (!spans.has(groupId)) spans.set(groupId, [])
      spans.get(groupId).push(pageNumber)
    }
  })
  return spans
}

// `itemsByGroupId` must be a Map<groupId, itemId> (non-groupMissing draft
// items — the same filtered set the contract HTML's `data-group-id`s are
// drawn from). Returns at most one suggestion per group (the first real
// break it spans), matching the retired heuristic's one-suggestion-per-item
// shape.
export function derivePageBreakSuggestions(paginatedHtml, options = {}) {
  if (typeof paginatedHtml !== 'string' || !paginatedHtml) return []
  return derivePageBreakSuggestionsFromSpans(extractGroupPageSpans(paginatedHtml), options)
}

// 草稿卷提速第 2 步 (BUB-361): a reused render keeps its page spans, so a cache
// hit no longer rescans the ~32 MB embedded-font HTML for every request.
export function draftPageSpans(paginatedHtml) {
  return typeof paginatedHtml === 'string' && paginatedHtml ? extractGroupPageSpans(paginatedHtml) : new Map()
}

export function derivePageBreakSuggestionsFromSpans(spans, { itemsByGroupId, printForm } = {}) {
  const suggestions = []
  for (const [groupId, pages] of spans) {
    for (let i = 0; i < pages.length - 1; i += 1) {
      if (pages[i + 1] !== pages[i] + 1) continue
      const judged = evaluatePageBreakAcrossPages(pages[i], printForm)
      if (judged.broken) {
        const itemId = itemsByGroupId?.get(groupId)
        if (itemId) suggestions.push({ itemId, groupId, reason: judged.reason })
        break
      }
    }
  }
  return suggestions
}

// M0-1 user-data split: draft_papers / draft_paper_items now live in the user database
// (userDb), while question groups / print-readiness live in the shared bank database
// (bankDb). Methods that touch both sides receive `{ userDb, bankDb }` from their caller
// (route layer for db-param methods; self-opened for the self-open methods below) — see
// docs/cuts/m0-1-user-db-split/plan.md "store 连接改造清单" for the per-method contract.
// No SQL statement may cross sides; cross-side assembly always happens in application code.
//
// M0-4 user data isolation (docs/cuts/m0-4-user-scope/plan.md decision 3): every method
// that touches draft_papers (directly, or draft_paper_items via the parent draft) now takes
// a required `userId` parameter — no default value, so a caller that forgets to pass it
// throws instead of silently falling back to LOCAL_USER_ID. draft_paper_items itself is NOT
// given a user_id column (ADR-0014 decision 3): any operation entering through a
// draftPaperId must first hit draft_papers on `(id, user_id)` — an unmatched row is treated
// exactly like "draft not found" (404 upstream), never a separate 403.
function requireUserId(userId) {
  if (typeof userId !== 'string' || !userId) {
    throw new Error('draftPaperStore: userId is required')
  }
  return userId
}

// Perf cut (docs/cuts/add-to-draft-feel/plan.md): getPrintReadyByGroupId is
// the batch counterpart of isGroupPrintReady used by getDraftPaperItems below
// so a draft with N items does one paper-asset scan instead of N. Optional —
// callers/tests that never exercise getDraftPaperItems may omit it.
// 草稿卷内容块表（draft_paper_blocks，规矩见 draftPaperBlocks.mjs）。建表放在这里：带 DDL 的模块要是部署的持久化路径。
export function ensureDraftPaperBlocksShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS draft_paper_blocks (
      id TEXT PRIMARY KEY,
      draft_paper_id TEXT NOT NULL REFERENCES draft_papers(id) ON DELETE CASCADE,
      order_index INTEGER NOT NULL DEFAULT 0,
      page_break_before INTEGER NOT NULL DEFAULT 0 CHECK (page_break_before IN (0, 1)),
      kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 64),
      payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
      removed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_draft_paper_blocks_draft ON draft_paper_blocks(draft_paper_id, order_index);
  `)
}

export function createDraftPaperStore({
  // 草稿卷内容块的种类（draftPaperBlocks.mjs）；api.mjs 注入带语法单空题库的那份。
  draftBlockKinds = createDraftBlockKinds(),
  getPrintReadyByGroupId,
  getQuestionGroupDetail,
  withQuestionGroupWorkset = (_db, action) => action(null),
  selectBoundedQuestionGroupCards,
  groupTypeLabels,
  isGroupPrintReady,
  openDatabase,
  openUserDatabase,
  paperAssetsDir,
  resolveCanonicalConsumption = null,
  loadCanonicalConsumption = null,
  selectQuestionGroupCards,
  // (bankDb, groupId) -> { year, region, paperName } straight from the group's
  // sources row. Cards carry a cleaned region (shared/paperRegion.mjs); the
  // stored source_paper_id key must keep the raw one.
  selectStoredSourceFields,
  // BUB-368: recent web-font previews (draftPreviewHistory.mjs). Tests pass a
  // small one to exercise eviction.
  previewHistory = createDraftPreviewHistory(),
}) {
  // draft-desk-b step4 (SW-5 retirement): `exportDir` and `rootDir` used to be
  // required here — the old exportDraftPaperPdf wrote a Vivliostyle-built PDF to a
  // scratch tempdir and copied it into `exportDir`, and located the vivliostyle CLI
  // binary under `rootDir`'s node_modules. Neither is needed anymore (pdfBytes now
  // come straight out of Playwright's page.pdf() as an in-memory Buffer — see
  // exportDraftPaperPdf below). Dropped from this destructure rather than left as
  // unused bindings; server/api.mjs and the verify scripts that construct this store
  // may keep passing them in their options object harmlessly (plain JS object
  // destructuring ignores extra properties) — no caller update required.
  //
  // draft-desk-b step3 SW-F (cr-step2-lite.md): entries hold pdfBytes + paginatedHtml
  // (~1MB+/draft) with no cap — a multi-draft, long-running server process would grow
  // this unbounded. Bounded to a simple LRU of DRAFT_PAGINATION_CACHE_MAX_ENTRIES
  // (8 — "保 8 卷即可" per plan.md, not a tuned figure) via Map's insertion-order
  // iteration: a hit re-inserts its key (moves it to most-recently-used), and a set
  // that pushes size past the cap evicts the map's first (least-recently-used) key.
  //
  // draft-desk-b step3 SW-G (cr-step2-lite.md): keyed by `${draftPaperId}::
  // ${versionType}`, not draftPaperId alone — the workbench's 学生版/教师版 preview
  // toggle (DraftPaperWorkbench.tsx) drives this cache, and step4 (SW-5) means
  // exportDraftPaperPdf now drives it too (see below) — draftPaperPaginationSignature
  // already includes versionType, so a single-keyed cache would have the two
  // versions evict each other on every toggle (wasteful re-render, never wrong —
  // same class of bug as SW-G originally described).
  const DRAFT_PAGINATION_CACHE_MAX_ENTRIES = 8
  const draftPaginationCache = new Map()
  const inFlightDraftProductRenders = new Map()
  // Page spans of one cached render object (see renderDraftProduct).
  const draftPageSpansByRender = new WeakMap()
  function draftPaginationCacheKey(draftPaperId, versionType) {
    return `${draftPaperId}::${versionType}`
  }
  function draftPaginationCacheGet(key) {
    const entry = draftPaginationCache.get(key)
    if (!entry) return undefined
    // Touch: re-insert so this key becomes the most-recently-used for eviction
    // ordering purposes (Map preserves insertion order; delete+set moves it to the
    // end without changing the stored value).
    draftPaginationCache.delete(key)
    draftPaginationCache.set(key, entry)
    return entry
  }
  function draftPaginationCacheSet(key, entry) {
    draftPaginationCache.delete(key)
    draftPaginationCache.set(key, entry)
    while (draftPaginationCache.size > DRAFT_PAGINATION_CACHE_MAX_ENTRIES) {
      const oldestKey = draftPaginationCache.keys().next().value
      draftPaginationCache.delete(oldestKey)
    }
  }

  // draft-student-field (E4): draft_papers.student_label is additive, nullable,
  // free-text metadata (one-on-one owner attribution — no student entity, no FK).
  // The shared schema-evolution mechanism for the user database lives in
  // server/api.mjs's ensureUserDatabaseShape, which this cut's Forbidden list
  // (mounting boundary shared with a parallel cut) does not permit touching, so
  // this store carries its own idempotent, PRAGMA-guarded ALTER instead — same
  // pattern (existence check before ALTER), just scoped to this one column and
  // this one store. Guarded by a module-level flag so the PRAGMA check only runs
  // once per process after the column is confirmed present outside a
  // transaction. A rolled-back lazy ALTER must not set the cache.
  let studentLabelColumnReady = false
  function ensureStudentLabelColumn(userDb) {
    if (studentLabelColumnReady) return
    const hasStudentLabelColumn = (db) =>
      db.prepare('PRAGMA table_info(draft_papers)').all().some((row) => row.name === 'student_label')
    if (hasStudentLabelColumn(userDb)) {
      studentLabelColumnReady = !userDb.isTransaction
      return
    }
    try {
      userDb.exec('ALTER TABLE draft_papers ADD COLUMN student_label TEXT')
    } catch (error) {
      // userDb may be a read-only connection (routes/list open readOnly for GET
      // paths) — ALTER requires a writable one. Fall back to a short-lived
      // writable connection just for the migration; the read-only caller's own
      // SELECT (which runs right after this call returns) sees the new column
      // because it is the same underlying sqlite file.
      if (!/readonly|read-only/i.test(String(error?.message || error))) throw error
      const migrationDb = openUserDatabase({ readOnly: false })
      try {
        if (!hasStudentLabelColumn(migrationDb)) {
          migrationDb.exec('ALTER TABLE draft_papers ADD COLUMN student_label TEXT')
        }
      } finally {
        migrationDb.close()
      }
    }
    studentLabelColumnReady = !userDb.isTransaction
  }

  // print-form (plan.md "Must Do 1"): same additive, lazy-ALTER pattern as
  // student_label above — NULL reads as 'a4' (rowToDraftPaperSummary below is
  // the single place that applies that default), and a new draft inherits the
  // creating user's most-recently-updated draft's print_form (mostRecentPrintForm
  // below), falling back to 'a4' when the user has no prior draft.
  let printFormColumnReady = false
  function ensurePrintFormColumn(userDb) {
    if (printFormColumnReady) return
    const hasPrintFormColumn = (db) =>
      db.prepare('PRAGMA table_info(draft_papers)').all().some((row) => row.name === 'print_form')
    if (hasPrintFormColumn(userDb)) {
      printFormColumnReady = !userDb.isTransaction
      return
    }
    try {
      userDb.exec('ALTER TABLE draft_papers ADD COLUMN print_form TEXT')
    } catch (error) {
      if (!/readonly|read-only/i.test(String(error?.message || error))) throw error
      const migrationDb = openUserDatabase({ readOnly: false })
      try {
        if (!hasPrintFormColumn(migrationDb)) {
          migrationDb.exec('ALTER TABLE draft_papers ADD COLUMN print_form TEXT')
        }
      } finally {
        migrationDb.close()
      }
    }
    printFormColumnReady = !userDb.isTransaction
  }

  function normalizePrintForm(value) {
    return value === 'a3' ? 'a3' : 'a4'
  }

  // "记住上次" (plan.md 裁点3): the newest-updated active draft belonging to
  // this user, if any, donates its print_form to a freshly created draft.
  function mostRecentPrintForm(userDb, userId) {
    const row = userDb
      .prepare(
        `SELECT print_form FROM draft_papers WHERE user_id = ? AND status = 'active' ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(userId)
    return row ? normalizePrintForm(row.print_form) : 'a4'
  }

  function getCurrentDraftPaperRow(userDb, userId) {
    requireUserId(userId)
    return userDb
      .prepare(
        `
        SELECT id, user_id, title, subject, status, current_marker, last_printed_at, created_at, updated_at
        FROM draft_papers
        WHERE status = 'active' AND current_marker = 1 AND user_id = ?
        ORDER BY updated_at DESC
        LIMIT 1
        `,
      )
      .get(userId) || null
  }

  function readCurrentDraftPaperRefs(userId) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: true })
    let current
    let itemRefs = []
    let blockCount = 0
    try {
      userDb.exec('BEGIN')
      try {
        current = getCurrentDraftPaperRow(userDb, userId)
        if (current) {
          itemRefs = userDb.prepare(
            'SELECT group_id, source_paper_id FROM draft_paper_items WHERE draft_paper_id = ?',
          ).all(current.id)
          // 内容块（单元练习、单句语法填空）也算一组，和工作台、列表同一个口径；只有块的当前卷不能显示 0。
          blockCount = readDraftBlockRows(userDb, current.id).length
        }
        userDb.exec('COMMIT')
      } catch (error) {
        userDb.exec('ROLLBACK')
        throw error
      }
    } finally {
      userDb.close()
    }
    return { current, itemRefs, blockCount }
  }

  function projectCurrentDraftPaper({ current, itemRefs, blockCount = 0 }, workset) {
    if (current && itemRefs.length) workset?.preloadSourceRefs(itemRefs.map(row => row.group_id))
    if (!current) return { summary: null, draftContext: { currentDraftPaperId: null, groupIds: new Set() } }
    // A withdrawn paper's groups stay in the draft, marked offline (Owner 2026-12-10, spec S7);
    // only readable groups say "already added".
    const readable = itemRefs.filter(row => !hasHiddenDraftItem([row], workset))
    return { summary: { id: current.id, count: itemRefs.length + blockCount },
      draftContext: { currentDraftPaperId: current.id, groupIds: new Set(readable.map(row => row.group_id)) } }
  }

  function getCurrentDraftPaperSummary(userId) {
    const refs = readCurrentDraftPaperRefs(userId)
    if (!refs.itemRefs.length) return projectCurrentDraftPaper(refs).summary
    const bankDb = openDatabase({ readOnly: true })
    try {
      return withQuestionGroupWorkset(bankDb, workset => projectCurrentDraftPaper(refs, workset).summary)
    } finally {
      bankDb.close()
    }
  }

  function makeDraftPaperTitle() {
    const now = new Date()
    const month = String(now.getMonth() + 1).padStart(2, '0')
    const day = String(now.getDate()).padStart(2, '0')
    return `${month}${day} 英语草稿卷`
  }

  // student_label is deliberately not a create-time parameter here (production
  // never sets it at creation — the workbench's optional "学生" field is set via
  // updateDraftPaper after the draft already exists, same as the title field's
  // own auto-save). New rows leave it column-default NULL.
  function createDraftPaper({ userDb, bankDb }, userId, title = makeDraftPaperTitle()) {
    requireUserId(userId)
    ensureStudentLabelColumn(userDb)
    ensurePrintFormColumn(userDb)
    const id = `draft-paper-${randomUUID()}`
    const printForm = mostRecentPrintForm(userDb, userId)
    userDb.prepare('UPDATE draft_papers SET current_marker = 0 WHERE current_marker = 1 AND user_id = ?').run(userId)
    userDb.prepare(
      `
      INSERT INTO draft_papers (id, user_id, title, subject, status, current_marker, print_form)
      VALUES (?, ?, ?, 'english', 'active', 1, ?)
      `,
    ).run(id, userId, String(title || '').trim() || makeDraftPaperTitle(), printForm)
    return getDraftPaper({ userDb, bankDb }, userId, id)
  }

  function touchDraftPaper(userDb, userId, draftPaperId) {
    requireUserId(userId)
    userDb.prepare('UPDATE draft_papers SET updated_at = datetime(\'now\') WHERE id = ? AND user_id = ?').run(draftPaperId, userId)
  }

  function markCurrentDraftPaper(userDb, userId, draftPaperId) {
    requireUserId(userId)
    userDb.prepare('UPDATE draft_papers SET current_marker = 0 WHERE current_marker = 1 AND user_id = ? AND id <> ?').run(userId, draftPaperId)
    userDb.prepare('UPDATE draft_papers SET current_marker = 1, updated_at = datetime(\'now\') WHERE id = ? AND user_id = ?').run(draftPaperId, userId)
  }

  function cnSectionNumber(index) {
    const numerals = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
    if (index <= 10) return numerals[index]
    if (index < 20) return `十${numerals[index - 10]}`
    return String(index)
  }

  // 草稿卷内容块（单句语法填空等）导出要用的样子：现取题面和答案，只留在线的题；没有能印的题的块不出。
  // 同一个 draftPaper 对象只取一次（一次导出里多处要用）。
  const resolvedContentBlocks = new WeakMap()
  function resolveDraftContentBlocks(draftPaper) {
    if (!draftPaper?.blocks?.length) return []
    const cached = resolvedContentBlocks.get(draftPaper)
    if (cached) return cached
    const result = []
    for (const block of draftPaper.blocks) {
      const kind = draftBlockKinds.kinds.get(block.kind)
      if (!kind) continue
      const view = kind.resolve(block.payload)
      const items = view.items.filter((entry) => !entry.offline).map((entry) => ({ itemId: entry.itemId, ...entry.item }))
      if (!items.length) continue
      const contentBlock = { blockId: block.id, groupId: `${DRAFT_BLOCK_ANCHOR_PREFIX}${block.id}`, kind: block.kind,
        orderIndex: block.orderIndex, pageBreakBefore: block.pageBreakBefore, payload: block.payload, items,
        offlineCount: view.offlineCount ?? 0, unit: view.unit ?? null }
      contentBlock.headingText = contentBlockHeadingText(contentBlock)
      result.push(contentBlock)
    }
    resolvedContentBlocks.set(draftPaper, result)
    return result
  }

  // 题组和内容块合起来按 order_index 排（两张表共用一个序号空间）。
  function mergedDraftEntries(items, contentBlocks) {
    return [
      ...items.map((item) => ({ item, orderIndex: Number(item.orderIndex || 0) })),
      ...contentBlocks.map((contentBlock) => ({ contentBlock, orderIndex: Number(contentBlock.orderIndex || 0) })),
    ].sort((a, b) => a.orderIndex - b.orderIndex)
  }

  // 卷面上的分页锚点顺序（applyPaginationDomContract 的 groupIds）：题组 id 和「block:<id>」按草稿卷顺序。
  function draftAnchorGroupIds(items, contentBlocks) {
    return mergedDraftEntries(items, contentBlocks).map((entry) => entry.item ? entry.item.groupId : entry.contentBlock.groupId)
  }

  // 分页建议：锚点 → 条目 id（块的条目 id 就是块 id，PATCH 草稿卷 items 两张表都认）。
  function draftItemsByAnchor(items, contentBlocks) {
    return new Map([...items.map((item) => [item.groupId, item.id]),
      ...contentBlocks.map((contentBlock) => [contentBlock.groupId, contentBlock.blockId])])
  }

  function buildDraftPaperBlocks(items, contentBlocks = []) {
    const blocks = []
    let previousType = ''
    let sectionIndex = 0
    const entries = mergedDraftEntries(items, contentBlocks)
    // 整张卷只有这一个块（规划线程 12-10）：卷名已经说了是什么，不再印部分标题，只留作答说明。
    const lonePrintable = entries.filter((entry) => entry.contentBlock || !entry.item.groupMissing)
    if (lonePrintable.length === 1 && lonePrintable[0].contentBlock) {
      return [{ type: 'content_block', contentBlock: { ...lonePrintable[0].contentBlock, heading: '' } }]
    }
    for (const [index, entry] of entries.entries()) {
      if (entry.contentBlock) {
        // 内容块自成一部分，部分序号和题组一起排；后面的题组再开新的一部分。
        const contentBlock = entry.contentBlock
        if (index > 0 && contentBlock.pageBreakBefore) blocks.push({ type: 'page_break' })
        sectionIndex += 1
        const title = `第${cnSectionNumber(sectionIndex)}部分 ${contentBlock.headingText}`
        blocks.push({ type: 'section_header', title })
        blocks.push({ type: 'content_block', contentBlock: { ...contentBlock, heading: title } })
        previousType = contentBlock.groupId
        continue
      }
      const item = entry.item
      if (item.groupMissing) continue
      const groupType = item.questionGroup?.groupType || item.groupType || ''
      if (index > 0 && item.pageBreakBefore) blocks.push({ type: 'page_break' })
      if (groupType !== previousType) {
        sectionIndex += 1
        blocks.push({
          type: 'section_header',
          title: `第${cnSectionNumber(sectionIndex)}部分 ${groupTypeLabels[groupType] || '综合练习'}`,
        })
        previousType = groupType
      }
      blocks.push({
        type: 'question_group',
        questionGroupId: item.groupId,
        score: Number(item.questionGroup?.defaultScore || item.defaultScore || 0),
      })
    }
    return blocks
  }

  function loadCanonicalPageBreakAfterGroupIds(
    exportItems,
    canonicalConsumption,
  ) {
    const applicationGroupIds = new Set(
      canonicalConsumption.selections.find(
        (selection) =>
          selection.familyContractId === 'application-writing'
          && selection.mode === 'canonical',
      )?.groupIds || [],
    )
    if (!exportItems.some(item => applicationGroupIds.has(item.detail.id))) return new Set()
    const reject = (message) => {
      const error = new Error(message)
      error.code = 'CANONICAL_CONSUMPTION_REJECTED'
      throw error
    }
    const sourcePaperIds = [
      ...new Set(exportItems.map((item) => item.detail.paperId).filter(Boolean)),
    ]
    const canonicalPaperId = canonicalConsumption?.paperId
    const sourcePaperId = typeof canonicalPaperId === 'string'
      ? canonicalPaperId
      : sourcePaperIds[0]
    const sourceAssetVersion = canonicalConsumption?.sourceAssetVersion
    const sourceAssetDigest = canonicalConsumption?.sourceAssetDigest
    const publicationSource = immutablePublicationSourceForConsumption(
      canonicalConsumption,
    )
    if (
      (typeof canonicalPaperId === 'string'
        && sourcePaperIds.some((paperId) => paperId !== canonicalPaperId))
      || (!canonicalPaperId && sourcePaperIds.length !== 1)
      || !paperAssetsDir
      || !Number.isInteger(sourceAssetVersion)
      || typeof sourceAssetDigest !== 'string'
      || !publicationSource
      || publicationSource.sha256 !== sourceAssetDigest
      || publicationSource.sourceAssetVersion !== sourceAssetVersion
    ) {
      reject('Canonical visible page-break source binding is unavailable')
    }
    const versionDir = path.join(
      paperAssetsDir,
      sourcePaperId,
      'versions',
      `v${sourceAssetVersion}`,
    )
    const source = loadPublicationBoundSourceAssetRepresentation({
      versionDir,
      publicationSource,
      reject,
      label: 'Canonical visible page-break source',
      allowMaterialization: true,
    })
    if (source.kind === 'source_materialization' || source.kind === 'docx_source') return new Set()
    return new Set(source.asset.content.blocks.flatMap((block, index, blocks) => {
      if (
        block.type !== 'group'
        || blocks[index + 1]?.type !== 'pageBreakHint'
      ) return []
      const nextGroup = blocks.slice(index + 2).find(
        (candidate) => candidate.type === 'group',
      )
      return nextGroup && applicationGroupIds.has(nextGroup.groupId)
        ? [block.groupId]
        : []
    }))
  }

  function buildCanonicalVisibleBlocks(
    exportItems,
    canonicalConsumption,
    pageBreakAfterGroupIds,
    teacherPageBreakGroupIds = new Set(),
  ) {
    if (canonicalConsumption?.composition?.kind === 'draft-paper') return null
    if (!Array.isArray(canonicalConsumption?.visibleStructure)) {
      if (
        Number(canonicalConsumption?.authorityRef?.manifestVersion) >= 30
      ) {
        const error = new Error(
          'Current canonical Consumption Plan lacks visible structure',
        )
        error.code = 'CANONICAL_CONSUMPTION_REJECTED'
        throw error
      }
      return null
    }
    const itemByGroupId = new Map(
      exportItems.map((item) => [item.detail.id, item]),
    )
    // Pass 1 walks the canonical visible structure exactly as before (same
    // validation, same chrome) but only records each selected Group's chrome
    // context; pass 2 below emits in the teacher's draft order.
    const entries = []
    let pendingPart = null
    let pendingSection = null
    let currentPartBlock = null
    let currentSectionBlock = null
    let groupInstructionBlocks = []
    const structuralGroupIds = new Set()
    const visibleGroupIds = new Set()
    for (const node of canonicalConsumption.visibleStructure) {
      if (node.kind === 'part') {
        if (pendingPart || pendingSection) {
          const error = new Error(
            'Canonical visible chrome contains an unresolved heading',
          )
          error.code = 'CANONICAL_CONSUMPTION_REJECTED'
          throw error
        }
        pendingPart = node
        pendingSection = null
        currentPartBlock = null
        currentSectionBlock = null
        groupInstructionBlocks = []
        continue
      }
      if (node.kind === 'section') {
        if (pendingPart || pendingSection) {
          const error = new Error(
            'Canonical visible chrome contains an unresolved heading',
          )
          error.code = 'CANONICAL_CONSUMPTION_REJECTED'
          throw error
        }
        pendingSection = node
        currentSectionBlock = null
        groupInstructionBlocks = []
        continue
      }
      if (node.kind === 'instruction') {
        if (
          node.placement === 'part_heading'
          && pendingPart?.instructionId === node.instructionId
        ) {
          currentPartBlock = {
            type: 'section_header',
            title: node.text,
            partId: pendingPart.partId,
          }
          pendingPart = null
          continue
        }
        if (
          node.placement === 'section_heading'
          && pendingSection?.instructionId === node.instructionId
        ) {
          currentSectionBlock = {
            type: 'section_header',
            title: node.text,
            sectionId: pendingSection.sectionId,
          }
          pendingSection = null
          continue
        }
        if (node.placement === 'group_instruction') {
          groupInstructionBlocks.push({
            type: 'instruction',
            instructionId: node.instructionId,
            text: node.text,
          })
          continue
        }
        const error = new Error(
          `Canonical visible instruction is structurally orphaned: ${node.instructionId}`,
        )
        error.code = 'CANONICAL_CONSUMPTION_REJECTED'
        throw error
      }
      if (node.kind === 'group') {
        const item = itemByGroupId.get(node.groupId)
        if (structuralGroupIds.has(node.groupId)) {
          const error = new Error(
            `Canonical visible Group is duplicated: ${node.groupId}`,
          )
          error.code = 'CANONICAL_CONSUMPTION_REJECTED'
          throw error
        }
        structuralGroupIds.add(node.groupId)
        if (!item) {
          groupInstructionBlocks = []
          continue
        }
        entries.push({
          groupId: node.groupId,
          partBlock: currentPartBlock,
          sectionBlock: currentSectionBlock,
          instructionBlocks: groupInstructionBlocks,
          groupBlock: {
            type: 'question_group',
            questionGroupId: node.groupId,
            score: Number(item.score || item.detail.defaultScore || 0),
          },
        })
        groupInstructionBlocks = []
        visibleGroupIds.add(node.groupId)
      }
    }
    if (
      pendingPart
      || pendingSection
      || groupInstructionBlocks.length > 0
      || visibleGroupIds.size !== itemByGroupId.size
    ) {
      const error = new Error(
        'Canonical visible structure does not close the rendered paper',
      )
      error.code = 'CANONICAL_CONSUMPTION_REJECTED'
      throw error
    }
    // Owner 2026-11-14（走查 find-compose-export 第四节第 1 条）：卷面顺序跟
    // 老师在草稿卷左栏排的顺序走。此前这里按源卷 visibleStructure 的顺序出块，
    // 同源草稿卷不管怎么上移下移，卷面都印回原卷 A、B、C、D 的顺序（而
    // paginationDomContract 又按草稿顺序逐位贴 data-group-id，题组身份会贴错）。
    // 现在按 exportItems（草稿 order_index 顺序）出块；部分/节标题和节首说明
    // 在所属部分/节变化时重新出现，其余题组说明跟着自己的题组走。草稿顺序
    // 与源卷相对顺序一致时，输出与旧实现逐块相同。
    const entryIndexByGroupId = new Map(
      entries.map((entry, index) => [entry.groupId, index]),
    )
    const orderedEntries = exportItems.map(
      (item) => entries[entryIndexByGroupId.get(item.detail.id)],
    )
    // Instructions in front of a section's first selected Group are that
    // section's lead (e.g. 「阅读下列短文…」 sits before 原卷 A). They stay at
    // the section start wherever the teacher moves that Group; other Groups'
    // instructions travel with their own Group.
    const chromeKey = (entry) => entry.sectionBlock ?? entry.partBlock ?? null
    const leadEntryByChromeKey = new Map()
    for (const entry of entries) {
      if (!leadEntryByChromeKey.has(chromeKey(entry))) {
        leadEntryByChromeKey.set(chromeKey(entry), entry)
      }
    }
    const blocks = []
    let emittedPartBlock = null
    let emittedSectionBlock = null
    let emittedChromeKey
    for (const [index, entry] of orderedEntries.entries()) {
      // The teacher's 「前置分页」 (item pageBreakBefore) starts this Group on a
      // new page. The break goes before the Group's own part/section heading
      // and instructions, never between them and the Group, so the heading
      // moves with it. Drafts carry no source page-break hints (see
      // prepareDraftPrintData), so this is the only break a draft gets.
      if (
        index > 0
        && teacherPageBreakGroupIds.has(entry.groupId)
        && blocks.at(-1)?.type !== 'page_break'
      ) {
        blocks.push({ type: 'page_break' })
      }
      if (entry.partBlock !== emittedPartBlock) {
        if (entry.partBlock) blocks.push({ ...entry.partBlock })
        emittedPartBlock = entry.partBlock
        emittedSectionBlock = null
      }
      if (entry.sectionBlock && entry.sectionBlock !== emittedSectionBlock) {
        blocks.push({ ...entry.sectionBlock })
        emittedSectionBlock = entry.sectionBlock
      }
      const leadEntry = leadEntryByChromeKey.get(chromeKey(entry))
      if (chromeKey(entry) !== emittedChromeKey) {
        blocks.push(...leadEntry.instructionBlocks.map((block) => ({ ...block })))
        emittedChromeKey = chromeKey(entry)
      }
      if (entry !== leadEntry) {
        blocks.push(...entry.instructionBlocks.map((block) => ({ ...block })))
      }
      blocks.push(entry.groupBlock)
      // The source page-break hint sits between this Group and its source
      // successor; keep it only while the draft keeps that adjacency.
      const sourceSuccessorGroupId =
        entries[entryIndexByGroupId.get(entry.groupId) + 1]?.groupId
      if (
        pageBreakAfterGroupIds.has(entry.groupId)
        && orderedEntries[index + 1]?.groupId === sourceSuccessorGroupId
      ) {
        blocks.push({ type: 'page_break' })
      }
    }
    return blocks
  }

  function buildDraftPaperExportInput(draftPaper, { versionType = 'student', printStyle = 'exam', questionNumberStart = 1, includeMissingCards = false } = {}) {
    return {
      title: draftPaper.title || '未命名英语练习卷',
      versionType: versionType === 'teacher' ? 'teacher' : 'student',
      printStyle: printStyle === 'handout' ? 'handout' : 'exam',
      questionNumberStart: Number.isInteger(Number(questionNumberStart)) && Number(questionNumberStart) >= 1 ? Number(questionNumberStart) : 1,
      items: draftPaper.items
        // An offline item (its paper was withdrawn, spec S7) has no readable detail: writes to the
        // rest of the draft go on without it, and print/export skip it like any missing card.
        .filter((item) => !item.groupWithdrawn && (includeMissingCards || !item.groupMissing))
        .map((item) => ({
          questionGroupId: item.groupId,
          sourcePaperId: item.sourcePaperId,
          score: Number(item.questionGroup?.defaultScore || 0),
          sectionTitle: '',
          note: '',
        })),
      blocks: buildDraftPaperBlocks(draftPaper.items, resolveDraftContentBlocks(draftPaper)),
    }
  }

  // figure-render cut (fig-token P0): `imageMode` defaults to 'web' — the
  // A4 preview + print-preview route are both browser-rendered, served
  // through the app's own origin (`/paper-assets/**` static route), so a
  // root-relative <img> src resolves correctly. `exportDraftPaperPdf`
  // below is the ONE caller that overrides to 'file' AND passes
  // `exportOptions.images` (an array it owns) — buildPrintHtml populates
  // it with `{ relativeName, absoluteSourcePath }` entries so the PDF
  // caller can copy the real PNGs into its scratch tempdir before
  // invoking Vivliostyle (same-directory file:// resource loading works
  // with headless Chromium; cross-directory does not — see
  // print-renderer.mjs's `figureImageSrc` doc comment for the browser-QA
  // finding that drove this design). Callers that don't pass
  // `exportOptions.images` (the other two call sites) get it collected
  // into a throwaway array internally — harmless, they never read it.
  function resolveBoundTeacherDetail(groupId, canonicalConsumption, sourcePaperId) {
    const source = canonicalSourceConsumptionForGroup(canonicalConsumption, groupId)
    if (!source?.selections?.some(selection => selection.groupIds?.includes(groupId))) {
      return null
    }
    if (!source.paperId || !Number.isInteger(source.sourceAssetVersion) || !source.publicationDigest || (sourcePaperId && source.paperId !== sourcePaperId)) throw publicationNotFound()
    const detail = getQuestionGroupDetail(groupId, source)
    if (!detail) throw new Error('无法读取已绑定的试卷版本，请重试导出')
    return detail
  }

  function resolveDraftExportItems(input, teacherConsumption = null, firstDetail = null) {
    return input.items.map((item) => {
      // getQuestionGroupDetail currently returns a fresh object. Teacher
      // Analysis below mutates its question explanations, so a future cache
      // must add a clone at this boundary.
      const detail = resolveBoundTeacherDetail(item.questionGroupId, teacherConsumption, item.sourcePaperId)
        || (firstDetail?.id === item.questionGroupId ? firstDetail : getQuestionGroupDetail(item.questionGroupId))
      if (!detail) throw new Error(`questionGroupId not found: ${item.questionGroupId}`)
      return {
        detail,
        sourcePaperId: item.sourcePaperId,
        note: '',
        score: Math.max(
          0,
          Number.isFinite(Number(item.score))
            ? Number(item.score)
            : detail.defaultScore,
        ),
        sectionTitle: '',
      }
    })
  }

  // Owner 2026-11-14（走查 find-compose-export 第四节第 1 条）：卷面上的篇目
  // 字母跟着老师排的顺序重排，卷面上第一篇阅读就是 A；原卷字母只留在草稿卷
  // 左栏那一行的小字里当来源（app DraftPaperRail.tsx 用同一条规则：按草稿
  // 顺序数阅读题组）。这里只按实际出块顺序给每个 Canonical 阅读题组排字母，
  // 作为数据交给 buildPrintHtml，不改 Canonical 投影本身。
  function draftReadingPassageLetters(blocks, exportItems, canonicalConsumption) {
    const canonicalReadingGroupIds = new Set(
      canonicalConsumption?.selections?.find(
        (selection) =>
          selection.familyContractId === 'reading'
          && selection.mode === 'canonical',
      )?.groupIds || [],
    )
    const exportedGroupIds = new Set(exportItems.map((item) => item.detail.id))
    const readingGroupIds = blocks
      .filter((block) =>
        block.type === 'question_group'
        && exportedGroupIds.has(block.questionGroupId)
        && canonicalReadingGroupIds.has(block.questionGroupId))
      .map((block) => block.questionGroupId)
    return new Map(readingGroupIds.map((groupId, index) => [
      groupId,
      String.fromCharCode(65 + index),
    ]))
  }

  function buildDraftPrintHtml(draftPaper, exportOptions = {}) {
    const hasContentBlocks = resolveDraftContentBlocks(draftPaper).length > 0
    if (!draftPaper.items.length && !hasContentBlocks) return ''
    const input = buildDraftPaperExportInput(draftPaper, { questionNumberStart: draftPaper.questionNumberStart ?? 1, ...exportOptions })
    if (!input.items.length && !hasContentBlocks) return ''
    const hasBoundConsumption = Object.hasOwn(exportOptions, 'canonicalConsumption')
    const resolvedExportItems = input.versionType === 'teacher'
      ? resolveDraftExportItems(input, exportOptions.canonicalConsumption)
      : (exportOptions.exportItems ?? resolveDraftExportItems(input))
    const exportItems = resolvedExportItems.filter((item) =>
      exportOptions.includeListening !== false || item.detail.groupType !== 'listening')
    if (!exportItems.length && !hasContentBlocks) return ''
    // 只有内容块、没有题组的草稿卷：没有 Canonical 来源可取。
    const canonicalConsumption =
      hasBoundConsumption
        ? exportOptions.canonicalConsumption
        : !exportItems.length ? null
        : resolveCanonicalConsumption
          ? resolveCanonicalConsumption({
              consumerId: 'print_pdf',
              items: exportItems,
            })
          : null
    if (input.versionType === 'teacher' && paperAssetsDir) {
      // Direct HTML callers discover the binding after the initial detail read.
      if (!hasBoundConsumption && canonicalConsumption) {
        for (const item of exportItems) {
          item.detail = resolveBoundTeacherDetail(item.detail.id, canonicalConsumption, item.sourcePaperId) || item.detail
        }
      }
      // Restart cut ③ — join teacher-version explanations from paper-assets
      // analysis files. Display-layer only: never writes questions.explanation.
      const requestReader = requestPublicationReader()
      const db = !requestReader && openDatabase ? openDatabase() : null
      const analysisSources = { paperAssetsDir, canonicalConsumption,
        reader: requestReader || (db && createPublicationReader(db)) }
      let analysisTextByQuestionId, officialModelAnswerByGroupId
      try {
        analysisTextByQuestionId = loadGroupAnalysisTexts(exportItems, analysisSources)
        officialModelAnswerByGroupId = loadGroupOfficialModelAnswers(exportItems, analysisSources)
      } finally { db?.close() }
      for (const item of exportItems) {
        const officialModelAnswer = officialModelAnswerByGroupId.get(item.detail.id)
        if (officialModelAnswer) item.detail.officialModelAnswer = officialModelAnswer
        for (const question of item.detail.questions) {
          if (question.explanation) continue
          const analysisText = analysisTextByQuestionId.get(question.id)
          if (analysisText) question.explanation = analysisText
        }
      }
    }
    const { blocks, grammarFillChrome } = prepareDraftPrintData(exportItems, canonicalConsumption, input.blocks, input.versionType,
      { sourcePageBreakHints: exportOptions.sourcePageBreakHints === true })
    return buildPrintHtml({
      title: input.title,
      versionType: input.versionType,
      printStyle: input.printStyle,
      items: exportItems,
      blocks,
      readingPassageLetterByGroupId: draftReadingPassageLetters(
        blocks,
        exportItems,
        canonicalConsumption,
      ),
      questionNumberStart: input.questionNumberStart,
      paperAssetsDir,
      imageMode: exportOptions.imageMode === 'file' ? 'file' : 'web',
      images: exportOptions.images ?? [],
      canonicalConsumption,
      grammarFillChrome,
      // DP2-SPEC-3: only renderDraftProduct's 学生卷 opts in (see buildPrintHtml).
      sequentialQuestionNumbers: exportOptions.sequentialQuestionNumbers === true,
      footerLabel: unitPracticeFooterLabel(blocks, exportItems),
      nameLine: unitPracticeNameLine(blocks),
      paperFontCss: exportOptions.paperFontCss ?? null,
    })
  }

  // 整份只有单元练习块（没有题组）时页脚换成单元名（BUB-386）：都是同一个单元印「必修第一册 Unit 1」，否则「单元词汇练习」。
  // 单元练习块要「班级 姓名」行（payload.nameLine，默认要）：卷名下印共享打印抬头。
  function unitPracticeNameLine(blocks) {
    return blocks.some((block) => block.type === 'content_block' && block.contentBlock?.kind === UNIT_PRACTICE_KIND
      && block.contentBlock.payload?.nameLine !== false)
  }

  function unitPracticeFooterLabel(blocks, exportItems) {
    if (exportItems.length) return null
    const contentBlocks = blocks.filter((block) => block.type === 'content_block')
    if (!contentBlocks.length || contentBlocks.some((block) => block.contentBlock?.kind !== UNIT_PRACTICE_KIND)) return null
    const names = [...new Set(contentBlocks.map((block) => {
      const unit = block.contentBlock.unit
      return unit?.book && unit?.unit ? `${unit.book} ${unit.unit}` : ''
    }))]
    return names.length === 1 && names[0] ? names[0] : '单元词汇练习'
  }

  // The source page-break hint is a fixed import template rule (packageBuilder
  // inserts it before application writing), not the original paper's layout.
  // Only the standard-paper path (renderPaperProduct) asks for it; teacher
  // drafts break only where the teacher set 前置分页.
  function prepareDraftPrintData(exportItems, canonicalConsumption, fallbackBlocks, versionType,
    { sourcePageBreakHints = false } = {}) {
    const grammarFillChrome = loadCanonicalGrammarFillPrintChrome({
      exportItems,
      canonicalConsumption,
      paperAssetsDir,
      versionType,
    })
    const canonicalPageBreakAfterGroupIds =
      sourcePageBreakHints && Array.isArray(canonicalConsumption?.visibleStructure)
        ? loadCanonicalPageBreakAfterGroupIds(
            exportItems,
            canonicalConsumption,
          )
        : new Set()
    const canonicalBlocks = buildCanonicalVisibleBlocks(
      exportItems,
      canonicalConsumption,
      canonicalPageBreakAfterGroupIds,
      teacherPageBreakGroupIds(fallbackBlocks),
    )
    return { blocks: canonicalBlocks ? spliceContentBlocks(canonicalBlocks, fallbackBlocks) : fallbackBlocks, grammarFillChrome }
  }

  // 单卷草稿卷走源卷的可见结构（照原卷的部分标题）：把内容块按草稿卷顺序插进去。
  // 源卷标题不重编号，所以块的部分标题这里不带「第X部分」，只印块名。
  // 每个题组连同它前面的标题、说明、分页算一段；块插在它后面那个题组那一段之前。
  function spliceContentBlocks(canonicalBlocks, fallbackBlocks) {
    if (!fallbackBlocks.some((block) => block.type === 'content_block')) return canonicalBlocks
    const segmentByGroupId = new Map()
    let pending = []
    for (const block of canonicalBlocks) {
      pending.push(block)
      if (block.type === 'question_group') {
        segmentByGroupId.set(block.questionGroupId, pending)
        pending = []
      }
    }
    const result = []
    let pageBreakPending = false
    for (const block of fallbackBlocks) {
      if (block.type === 'page_break') pageBreakPending = true
      else if (block.type === 'question_group') {
        const segment = segmentByGroupId.get(block.questionGroupId) || []
        // 老师给这个题组设了前置分页、源卷那一段里却没有（题组在源卷结构里排第一、前面只有块时）：补上。
        if (pageBreakPending && result.length && segment.length && !segment.some((entry) => entry.type === 'page_break')) {
          result.push({ type: 'page_break' })
        }
        result.push(...segment)
        segmentByGroupId.delete(block.questionGroupId)
        pageBreakPending = false
      } else if (block.type === 'content_block') {
        if (pageBreakPending && result.length) result.push({ type: 'page_break' })
        pageBreakPending = false
        const heading = block.contentBlock.headingText
        result.push({ type: 'section_header', title: heading })
        result.push({ type: 'content_block', contentBlock: { ...block.contentBlock, heading } })
      }
    }
    for (const segment of segmentByGroupId.values()) result.push(...segment)
    result.push(...pending)
    return result
  }

  // Groups the teacher flagged 「前置分页」: buildDraftPaperBlocks puts a
  // page_break block (and maybe a section header) in front of each of them.
  function teacherPageBreakGroupIds(fallbackBlocks) {
    const groupIds = new Set()
    let pending = false
    for (const block of fallbackBlocks || []) {
      if (block.type === 'page_break') pending = true
      else if (block.type === 'question_group') {
        if (pending) groupIds.add(block.questionGroupId)
        pending = false
      } else if (block.type === 'content_block') pending = false // 那个分页是块自己的
    }
    return groupIds
  }

  function validateDraftItems(draftPaper, { allowMissing = false, firstGroup = null } = {}) {
    if (!draftPaper?.items.length) return draftPaper
    // A historical item can lose its bank card while its published detail
    // remains readable. Writes still check that detail for admission. The
    // print projection continues to skip items without cards.
    const includeMissingCards = !allowMissing && Boolean(resolveCanonicalConsumption)
    const input = buildDraftPaperExportInput(draftPaper, { includeMissingCards })
    if (!input.items.length) return draftPaper
    const admissionItems = resolveDraftExportItems(input, null, firstGroup?.detail)
    const admission = firstGroup
      ? firstGroup.canonicalConsumption
      : resolveDraftCanonicalConsumption(draftPaper, admissionItems)
    const missingCardIds = new Set(draftPaper.items.filter(item => item.groupMissing).map(item => item.groupId))
    const exportItems = admissionItems.filter(({ detail }) => !missingCardIds.has(detail.id))
    if (!exportItems.length) return draftPaper
    const canonicalConsumption = exportItems.length === admissionItems.length
      ? admission
      : resolveDraftCanonicalConsumption(draftPaper, exportItems)
    const { blocks, grammarFillChrome } = prepareDraftPrintData(exportItems, canonicalConsumption, input.blocks, 'student')
    assertDraftPrintData({ items: exportItems, blocks, canonicalConsumption, grammarFillChrome, paperAssetsDir })
    return draftPaper
  }

  function openDraftPaper(databases, userId, draftPaperId) {
    return withQuestionGroupWorkset(databases.bankDb, () =>
      validateDraftItems(getDraftPaper(databases, userId, draftPaperId), { allowMissing: true }))
  }

  // BUB-495: the source papers whose canonical publications opening this draft
  // validates. Cheap bank reads only; routes prepare these off the serving thread.
  function canonicalSourcePaperIds(databases, userId, draftPaperId) {
    return withQuestionGroupWorkset(databases.bankDb, () => {
      const draftPaper = getDraftPaper(databases, userId, draftPaperId)
      if (!draftPaper?.items.length) return []
      const input = buildDraftPaperExportInput(draftPaper)
      if (!input.items.length) return []
      // Only the items resolveForItems loads (isActiveCanonicalItem).
      return [...new Set(resolveDraftExportItems(input).filter(isActiveCanonicalItem).map(item => item.detail?.paperId)
        .filter(paperId => typeof paperId === 'string'))]
    })
  }

  // The paper a group being added comes from, when opening the draft would validate it
  // (BUB-495): read from the bank only, so the route can prepare it before the edit.
  function groupCanonicalSourcePaperIds(groupId) {
    if (typeof groupId !== 'string' || !groupId.trim()) return []
    const bankDb = openDatabase({ readOnly: true })
    try {
      return withQuestionGroupWorkset(bankDb, () => {
        const detail = getQuestionGroupDetail(groupId.trim())
        return detail && isActiveCanonicalItem({ detail }) && typeof detail.paperId === 'string' ? [detail.paperId] : []
      })
    } finally {
      bankDb.close()
    }
  }

  function currentCanonicalSourcePaperIds(userId) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: true })
    const bankDb = openDatabase({ readOnly: true })
    try {
      const current = getCurrentDraftPaperRow(userDb, userId)
      return current ? canonicalSourcePaperIds({ userDb, bankDb }, userId, current.id) : []
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  function resolveDraftCanonicalConsumption(draftPaper, exportItems) {
    if (!resolveCanonicalConsumption) return null
    return resolveCanonicalConsumption({
      consumerId: 'print_pdf',
      items: exportItems ?? resolveDraftExportItems(buildDraftPaperExportInput(draftPaper)),
    })
  }

  function consumptionSignature(consumption) {
    if (!consumption) return null
    return createHash('sha256')
      .update(JSON.stringify(consumption))
      .digest('hex')
  }

  // draft-desk-b step2 (SW-A fix): same buildDraftPrintHtml output the old
  // Vivliostyle export line used to build directly, but self-contained (data: URI
  // images) instead of "copy real files into a tempdir" — see inlineFigureImages'
  // doc comment above for why renderPaginatedPaper's page.setContent() needs this.
  // Callers of getDraftPaperPagination below (which, as of step4, now includes
  // exportDraftPaperPdf) always go through this, never buildDraftPrintHtml directly.
  function buildDraftPaginationPrintHtml(draftPaper, exportOptions = {}) {
    const images = []
    // BUB-554: every caller renders this HTML (renderPaginatedPaper), so it is
    // built in renderer font form; exports embed fonts after the render.
    const html = buildDraftPrintHtml(draftPaper, { paperFontCss: rendererPaperFontCss(), ...exportOptions, imageMode: 'file', images })
    if (!html || images.length === 0) return html
    return inlineFigureImages(html, images)
  }

  function draftMetadataEditFields(row) {
    return {
      title: row.title,
      studentLabel: row.student_label || null,
      printForm: normalizePrintForm(row.print_form),
    }
  }

  function draftItemEditFields(row) {
    return {
      id: row.id,
      groupId: row.group_id,
      orderIndex: Number(row.order_index || 0),
      pageBreakBefore: Number(row.page_break_before || 0) === 1,
    }
  }

  // blockCount：内容块（单元练习、单句语法填空）也算一组，否则只有块的草稿卷在列表里显示「0 组」。
  function rowToDraftPaperSummary(row, itemRows = [], blockCount = 0) {
    return {
      id: row.id,
      ...draftMetadataEditFields(row),
      subject: row.subject,
      status: row.status,
      isCurrent: Number(row.current_marker || 0) === 1,
      itemCount: itemRows.length + blockCount,
      totalQuestions: itemRows.reduce((sum, item) => sum + Number(item.questionGroup?.questionCount || 0), 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastPrintedAt: row.last_printed_at || null,
    }
  }

  function readDraftItemRows(userDb, draftPaperId) {
    return userDb
      .prepare(
        `
        SELECT id, draft_paper_id, group_id, source_paper_id, order_index, page_break_before, created_at, updated_at
        FROM draft_paper_items
        WHERE draft_paper_id = ?
        ORDER BY order_index ASC, created_at ASC
        `,
      )
      .all(draftPaperId)

  }

  function hasHiddenDraftItem(rows, workset) {
    workset?.preloadPaperIds(rows.map(row => row.source_paper_id).filter(Boolean))
    return rows.some(row => paperHidden(row.source_paper_id)
      || (workset ? workset.hidden(row.group_id) : groupHidden(row.group_id)))
  }

  // Orphan tolerance (ADR-0011 / plan.md decision 4): a draft item whose question group
  // has disappeared from the bank (e.g. a bank-file replacement dropped it) is returned
  // with groupMissing: true and a null questionGroup, instead of crashing. This is the
  // single point where orphaned items are detected; print/export filtering downstream
  // (buildDraftPaperExportInput / buildDraftPaperBlocks) relies on this flag.
  // Perf cut (docs/cuts/add-to-draft-feel/plan.md): this used to call
  function getDraftPaperItems({ userDb, bankDb }, draftPaperId) {
    return withQuestionGroupWorkset(bankDb, workset => readDraftPaperItems({ userDb, bankDb }, draftPaperId, workset))
  }

  function readDraftPaperItems({ userDb, bankDb }, draftPaperId, workset) {
    const rows = readDraftItemRows(userDb, draftPaperId)
    if (rows.length === 0) return []
    const groupIds = Array.from(new Set(rows.map(row => row.group_id)))
    workset?.sources(groupIds)
    // Owner 2026-12-10 (spec S7): a group from a withdrawn (staff-only) paper no longer
    // fails the whole draft. It reads like a missing group, with no card, so nothing of it
    // leaks; print and export already skip groupMissing. It comes back when the paper does.
    const hidden = new Set(rows.filter(row => hasHiddenDraftItem([row], workset)).map(row => row.group_id))
    const readableIds = groupIds.filter(id => !hidden.has(id))
    const cards = !readableIds.length ? [] : selectBoundedQuestionGroupCards
      ? selectBoundedQuestionGroupCards(bankDb, readableIds)
      : selectQuestionGroupCards(bankDb, `WHERE id IN (${readableIds.map(() => '?').join(', ')})`, readableIds)
    const cardByGroupId = new Map(cards.map(card => [card.id, card]))
    const printReadyByGroupId = getPrintReadyByGroupId
      ? getPrintReadyByGroupId(bankDb, readableIds)
      : new Map(readableIds.map((groupId) => [groupId, isGroupPrintReady(bankDb, groupId)]))

    return rows.map((row) => {
      const withdrawn = hidden.has(row.group_id)
      const questionGroup = withdrawn ? null : cardByGroupId.get(row.group_id) || null
      const groupMissing = !questionGroup
      const printReady = withdrawn ? { ok: false, reason: '原卷已下线' } : groupMissing
        ? { ok: false, reason: '题组不存在' }
        : printReadyByGroupId.get(row.group_id) || { ok: false, reason: '题组不存在' }
      return {
        ...draftItemEditFields(row),
        draftPaperId: row.draft_paper_id,
        sourcePaperId: row.source_paper_id || '',
        printReady: printReady.ok,
        printUnavailableReason: printReady.reason,
        questionGroup,
        groupMissing,
        ...(withdrawn ? { groupWithdrawn: true } : {}),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }
    })
  }

  function getDraftPaper({ userDb, bankDb }, userId, draftPaperId) {
    requireUserId(userId)
    ensureStudentLabelColumn(userDb)
    ensurePrintFormColumn(userDb)
    const row = userDb
      .prepare(
        `
        SELECT id, title, subject, status, current_marker, last_printed_at, created_at, updated_at, student_label, print_form
        FROM draft_papers
        WHERE id = ? AND user_id = ? AND status = 'active'
        `,
      )
      .get(draftPaperId, userId)
    if (!row) return null
    // draft_paper_items has no user_id column (ADR-0014 decision 3): the SELECT above
    // already proved this draftPaperId belongs to userId, so the child-table query
    // below is safe to run unscoped (PA SW-2 — do not add user_id here, there is no
    // such column and it would be a no-op-shaped bug).
    const items = getDraftPaperItems({ userDb, bankDb }, draftPaperId)
    // 内容块（单句语法填空等）：和 items 共用 orderIndex，前端按它合成一个有序列表。
    const blocks = readDraftBlockRows(userDb, draftPaperId).map(blockRow => presentDraftBlock(blockRow, draftBlockKinds))
    // print-form (plan.md Must Do 2): the word-count heuristic that used to live
    // here (buildPageBreakSuggestions) is retired — pageBreakSuggestions is no
    // longer part of the draft GET response (it had zero front-end consumers;
    // see plan.md 侦察事实). The real, pagination-derived replacement is computed
    // in getDraftPaperPagination below, from the actual rendered page layout.
    return {
      ...rowToDraftPaperSummary(row, items, blocks.length),
      items,
      blocks,
      printHtml: '',
    }
  }

  function listDraftPapers(userId) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: true })
    const bankDb = openDatabase()
    try {
      ensureStudentLabelColumn(userDb)
      ensurePrintFormColumn(userDb)
      const rows = userDb
        .prepare(
          `
          SELECT id, title, subject, status, current_marker, last_printed_at, created_at, updated_at, student_label, print_form
          FROM draft_papers
          WHERE status = 'active' AND user_id = ?
          ORDER BY updated_at DESC, created_at DESC
          LIMIT 12
          `,
        )
        .all(userId)
      return withQuestionGroupWorkset(bankDb, () =>
        rows.map(row => rowToDraftPaperSummary(row, getDraftPaperItems({ userDb, bankDb }, row.id), readDraftBlockRows(userDb, row.id).length)))
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  function getOrCreateCurrentDraftPaper(userId, { createIfMissing = true } = {}) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    try {
      let current = getCurrentDraftPaperRow(userDb, userId)
      if (!current && createIfMissing) {
        userDb.exec('BEGIN')
        try {
          const draft = createDraftPaper({ userDb, bankDb }, userId)
          userDb.exec('COMMIT')
          return draft
        } catch (error) {
          userDb.exec('ROLLBACK')
          throw error
        }
      }
      return current ? openDraftPaper({ userDb, bankDb }, userId, current.id) : null
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  // source_paper_id is `year__region__paperName` from the raw sources row, the
  // same bytes as items saved before cards started showing a cleaned region.
  function storedSourcePaperId(bankDb, groupId) {
    if (typeof selectStoredSourceFields !== 'function') throw new Error('selectStoredSourceFields is required to add a draft item')
    const fields = selectStoredSourceFields(bankDb, groupId)
    if (!fields) throw new Error(`questionGroupId not found: ${groupId}`)
    return [fields.year, fields.region, fields.paperName].filter(Boolean).join('__')
  }

  // 题组和内容块共用一个序号空间（draftPaperBlocks.mjs）：两张表一起编号。
  function normalizeDraftItemOrder(userDb, draftPaperId) {
    renumberDraftOrder(userDb, draftPaperId)
  }

  function assertGroupAddableToDraft(bankDb, groupId, workset) {
    if (workset ? workset.hidden(groupId) : groupHidden(groupId)) throw publicationNotFound()
    const exists = workset ? workset.sources([groupId]).get(groupId)
      : selectQuestionGroupCards(bankDb, 'WHERE id = ?', [groupId])[0]
    if (!exists) throw new Error(`questionGroupId not found: ${groupId}`)
    const ready = isGroupPrintReady(bankDb, groupId)
    if (!ready.ok) throw new Error(ready.reason || '题组暂不可打印')
  }

  // The caller validates the resulting ordered draft before committing the
  // transaction. The candidate itself must still be present and print-ready.
  //
  // M0-4 (plan.md decision 3, "子表规则"): draft_paper_items has no user_id column, so
  // this is the entry point that must hit draft_papers on (id, user_id) BEFORE touching
  // draft_paper_items — previously this function trusted draftPaperId with no ownership
  // check at all. An unmatched (id, user_id) is treated the same as "draft not found".
  function addGroupToDraftPaper({ userDb, bankDb }, userId, draftPaperId, groupId, { insertIndex = null, pageBreakBefore = false, workset = null } = {}) {
    requireUserId(userId)
    const ownedDraft = userDb
      .prepare("SELECT id FROM draft_papers WHERE id = ? AND user_id = ? AND status = 'active'")
      .get(draftPaperId, userId)
    if (!ownedDraft) throw new Error('Draft paper not found')
    assertGroupAddableToDraft(bankDb, groupId, workset)
    const existing = userDb
      .prepare('SELECT id FROM draft_paper_items WHERE draft_paper_id = ? AND group_id = ?')
      .get(draftPaperId, groupId)
    if (existing) return null
    const count = draftOrderCount(userDb, draftPaperId)
    // Owner 2026-11-14（走查 find-compose-export 第四节第 3 条）：新加入的题组
    // 排在最后，和老师点的先后一致。此前不带位置的加入（默认 null）因
    // Number(null) === 0 被当成「插到第 0 位」，新题组总排最上面。只有调用方
    // 明确给出的位置（换篇/撤销）才插队，其余一律追加到末尾。
    const hasInsertIndex = insertIndex !== null && insertIndex !== undefined && insertIndex !== ''
    const targetIndex = hasInsertIndex && Number.isInteger(Number(insertIndex)) && Number(insertIndex) >= 0
      ? Math.min(Number(insertIndex), Number(count))
      : Number(count)
    shiftDraftOrderAfter(userDb, draftPaperId, targetIndex)
    const itemId = `draft-item-${randomUUID()}`
    userDb.prepare(
      `
      INSERT INTO draft_paper_items (id, draft_paper_id, group_id, source_paper_id, order_index, page_break_before)
      VALUES (?, ?, ?, ?, ?, ?)
      `,
    ).run(itemId, draftPaperId, groupId, storedSourcePaperId(bankDb, groupId), targetIndex + 1, pageBreakBefore ? 1 : 0)
    // 社区「N 人用过」（ADR-0029）：同一事务里记一笔本人的使用，事务回滚时一起撤掉。
    recordCommunityUsageSafely(userDb, { userId, entries: [{ groupId }], source: 'draft', bankDb })
    touchDraftPaper(userDb, userId, draftPaperId)
    normalizeDraftItemOrder(userDb, draftPaperId)
    return itemId
  }

  function addGroupToCurrentDraftPaper(userId, groupId, { includeReceipt = false } = {}) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    try {
      return withQuestionGroupWorkset(bankDb, workset => {
        userDb.exec('BEGIN')
        try {
          let current = getCurrentDraftPaperRow(userDb, userId)
          let firstGroup = null
          if (!current) {
            // Keep the first-group admission check before creating the draft, and
            // reuse that resolution in this transaction's final validation.
            if (resolveCanonicalConsumption) {
              if (workset ? workset.hidden(groupId) : groupHidden(groupId)) throw publicationNotFound()
              if (workset && !workset.sources([groupId]).get(groupId)) throw new Error(`questionGroupId not found: ${groupId}`)
              const detail = getQuestionGroupDetail(groupId)
              if (!detail) throw new Error(`questionGroupId not found: ${groupId}`)
              firstGroup = { detail, canonicalConsumption: resolveCanonicalConsumption({
                consumerId: 'print_pdf',
                items: [{ detail }],
              }) }
            }
            current = createDraftPaper({ userDb, bankDb }, userId)
          }
          const addedItemId = addGroupToDraftPaper({ userDb, bankDb }, userId, current.id, groupId, { workset })
          const draftPaper = finishDraftEdit({ userDb, bankDb }, userId, current.id, { firstGroup })
          userDb.exec('COMMIT')
          return includeReceipt ? { draftPaper, addedItemId } : draftPaper
        } catch (error) {
          userDb.exec('ROLLBACK')
          throw error
        }
      })
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  function requireIdList(value, label) {
    if (!Array.isArray(value) || !value.length || value.length > DRAFT_BATCH_MAX
      || value.some(id => typeof id !== 'string' || !id.trim()) || new Set(value).size !== value.length) {
      throw new Error(`${label} is invalid`)
    }
    return value
  }

  // 整卷加入草稿卷（BUB-326）：按给的先后加到当前草稿卷最后，已经在卷里的跳过；一个事务，
  // 有一组加不进去就全都不加。added 是这一次真正加进去的条目，撤销整批时按它删。
  function addGroupsToCurrentDraftPaper(userId, input) {
    requireUserId(userId)
    const groupIds = requireIdList(input?.groupIds, 'groupIds')
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    try {
      return withQuestionGroupWorkset(bankDb, workset => {
        userDb.exec('BEGIN')
        try {
          const current = getCurrentDraftPaperRow(userDb, userId) ?? createDraftPaper({ userDb, bankDb }, userId)
          const added = []
          const skippedGroupIds = []
          for (const groupId of groupIds) {
            const itemId = addGroupToDraftPaper({ userDb, bankDb }, userId, current.id, groupId, { workset })
            if (itemId) added.push({ groupId, itemId })
            else skippedGroupIds.push(groupId)
          }
          const draftPaper = finishDraftEdit({ userDb, bankDb }, userId, current.id)
          userDb.exec('COMMIT')
          return { draftPaper, added, skippedGroupIds }
        } catch (error) {
          userDb.exec('ROLLBACK')
          throw error
        }
      })
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  function finishDraftEdit({ userDb, bankDb }, userId, draftPaperId, options) {
    markCurrentDraftPaper(userDb, userId, draftPaperId)
    // Build the response from the same rows we validate, before COMMIT.
    return withQuestionGroupWorkset(bankDb, () => validateDraftItems(getDraftPaper({ userDb, bankDb }, userId, draftPaperId), options))
  }

  function insertDraftPaperItem(userId, draftPaperId, groupId, options) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    try {
      return withQuestionGroupWorkset(bankDb, workset => {
        userDb.exec('BEGIN')
        try {
          addGroupToDraftPaper({ userDb, bankDb }, userId, draftPaperId, groupId, { ...options, workset })
          const draftPaper = finishDraftEdit({ userDb, bankDb }, userId, draftPaperId)
          userDb.exec('COMMIT')
          return draftPaper
        } catch (error) {
          userDb.exec('ROLLBACK')
          throw error
        }
      })
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  function readOwnedDraftEditFields(userDb, userId, draftPaperId) {
    ensureStudentLabelColumn(userDb)
    ensurePrintFormColumn(userDb)
    const row = userDb.prepare(`
      SELECT title, student_label, print_form
      FROM draft_papers
      WHERE id = ? AND user_id = ? AND status = 'active'
    `).get(draftPaperId, userId)
    if (!row) throw new Error('Draft paper not found')
    return draftMetadataEditFields(row)
  }

  function draftEditConflict(message = '草稿卷已变动，请刷新后重试') {
    return Object.assign(new Error(message), { status: 409, code: 'DRAFT_EDIT_CONFLICT' })
  }

  // 指纹按题组 + 内容块合起来的条目算（块的 groupId 是「block:<id>」），和前端合并后的列表同形。
  function assertDraftFingerprint(expected, metadata, userDb, draftPaperId) {
    if (typeof expected !== 'string' || !expected.trim()) throw new Error('缺少有效的草稿卷编辑指纹')
    const current = draftEditFingerprint({ ...metadata, items: readDraftOrderRows(userDb, draftPaperId) })
    if (current !== expected) throw draftEditConflict()
  }

  function replaceDraftPaperItem(userId, draftPaperId, itemId, input) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: false })
    try {
      const bankDb = openDatabase()
      try {
        return withQuestionGroupWorkset(bankDb, workset => {
          userDb.exec('BEGIN IMMEDIATE')
          try {
            const metadata = readOwnedDraftEditFields(userDb, userId, draftPaperId)
            const rows = readDraftItemRows(userDb, draftPaperId)
            const { expectedFingerprint, targetGroupId, replacementItemId } = input ?? {}
            assertDraftFingerprint(expectedFingerprint, metadata, userDb, draftPaperId)
            const previous = rows.find(row => row.id === itemId)
            if (!previous) throw new Error('Draft item not found')
            // An offline item (withdrawn paper) may be replaced; the target is checked below.
            if (typeof targetGroupId !== 'string' || !targetGroupId.trim() || targetGroupId === previous.group_id) {
              throw new Error('替换目标题组无效')
            }
            if (typeof replacementItemId !== 'string'
              || !/^draft-item-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(replacementItemId)) {
              throw new Error('替换条目标识无效')
            }
            if (rows.some(row => row.group_id === targetGroupId)) throw draftEditConflict('替换目标已在草稿卷中')
            if (userDb.prepare('SELECT 1 FROM draft_paper_items WHERE id = ?').get(replacementItemId)) {
              throw draftEditConflict()
            }
            assertGroupAddableToDraft(bankDb, targetGroupId, workset)
            const sourcePaperId = storedSourcePaperId(bankDb, targetGroupId)
            const { orderIndex, pageBreakBefore } = draftItemEditFields(previous)
            userDb.prepare('DELETE FROM draft_paper_items WHERE id = ? AND draft_paper_id = ?').run(itemId, draftPaperId)
            userDb.prepare(`
              INSERT INTO draft_paper_items (id, draft_paper_id, group_id, source_paper_id, order_index, page_break_before)
              VALUES (?, ?, ?, ?, ?, ?)
            `).run(replacementItemId, draftPaperId, targetGroupId, sourcePaperId, orderIndex, pageBreakBefore ? 1 : 0)
            recordCommunityUsageSafely(userDb, { userId, entries: [{ groupId: targetGroupId }], source: 'draft', bankDb })
            const draftPaper = finishDraftEdit({ userDb, bankDb }, userId, draftPaperId)
            userDb.exec('COMMIT')
            return draftPaper
          } catch (error) {
            userDb.exec('ROLLBACK')
            throw error
          }
        })
      } finally {
        bankDb.close()
      }
    } finally {
      userDb.close()
    }
  }

  // 个人空间草稿卷列表（第一期 N3）：删除是软删除，status 改 'deleted'（表上 CHECK 早就允许），
  // 不删行、不删题目；已存的 PDF 照旧留在个人空间，只是「打开原草稿」不再可用。删的是当前那份时一并摘掉
  // current_marker，下次加题由 getOrCreateCurrentDraftPaper 新开一份。只认 (id, user_id)，别人的卷当不存在。
  function deleteDraftPaper(userId, draftPaperId) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: false })
    try {
      const result = userDb.prepare(
        "UPDATE draft_papers SET status = 'deleted', current_marker = 0, updated_at = datetime('now') WHERE id = ? AND user_id = ? AND status = 'active'",
      ).run(draftPaperId, userId)
      if (!result.changes) throw new Error('Draft paper not found')
      return { id: draftPaperId }
    } finally {
      userDb.close()
    }
  }

  function updateDraftPaper(userId, draftPaperId, input) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    try {
      const expectedFingerprint = input?.expectedFingerprint
      userDb.exec(expectedFingerprint === undefined ? 'BEGIN' : 'BEGIN IMMEDIATE')
      try {
        const metadata = readOwnedDraftEditFields(userDb, userId, draftPaperId)
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('草稿卷编辑参数无效')
        if (expectedFingerprint !== undefined) {
          assertDraftFingerprint(expectedFingerprint, metadata, userDb, draftPaperId)
        }
        if (Object.prototype.hasOwnProperty.call(input, 'title')) {
          const title = String(input.title || '').trim() || makeDraftPaperTitle()
          userDb.prepare('UPDATE draft_papers SET title = ?, updated_at = datetime(\'now\') WHERE id = ? AND user_id = ?').run(title, draftPaperId, userId)
        }
        // draft-student-field (E4): optional, free text, blur-save from the
        // workbench — empty string normalizes to NULL (space-only names must not
        // stick around and stringify as a chip).
        if (Object.prototype.hasOwnProperty.call(input, 'studentLabel')) {
          const studentLabel = String(input.studentLabel || '').trim() || null
          userDb.prepare('UPDATE draft_papers SET student_label = ?, updated_at = datetime(\'now\') WHERE id = ? AND user_id = ?').run(studentLabel, draftPaperId, userId)
        }
        // print-form (plan.md Must Do 1): 卷级 PATCH 白名单. Workbench header
        // toggle only ever sends 'a4'/'a3' — anything else is a caller bug, fail
        // loud rather than silently coercing (matches this store's other input
        // validation style, e.g. addGroupToDraftPaper's ready.ok check).
        if (Object.prototype.hasOwnProperty.call(input, 'printForm')) {
          if (input.printForm !== 'a4' && input.printForm !== 'a3') throw new Error('printForm is invalid')
          userDb.prepare('UPDATE draft_papers SET print_form = ?, updated_at = datetime(\'now\') WHERE id = ? AND user_id = ?').run(input.printForm, draftPaperId, userId)
        }
        if (Array.isArray(input.items)) {
          // 列表里可以混内容块的 id（题组和块共用一个序号空间）。
          const tableOf = new Map(readDraftOrderRows(userDb, draftPaperId).map((row) => [row.id, row.table]))
          const updateRow = {
            draft_paper_items: userDb.prepare(
              `
              UPDATE draft_paper_items
              SET order_index = ?, page_break_before = ?, updated_at = datetime('now')
              WHERE id = ? AND draft_paper_id = ?
              `,
            ),
            draft_paper_blocks: userDb.prepare(
              `
              UPDATE draft_paper_blocks
              SET order_index = ?, page_break_before = ?, updated_at = datetime('now')
              WHERE id = ? AND draft_paper_id = ? AND removed_at IS NULL
              `,
            ),
          }
          input.items.forEach((item, index) => {
            const table = tableOf.get(item?.id)
            if (!table) return
            updateRow[table].run(index + 1, item.pageBreakBefore ? 1 : 0, item.id, draftPaperId)
          })
          normalizeDraftItemOrder(userDb, draftPaperId)
          touchDraftPaper(userDb, userId, draftPaperId)
        }
        const draftPaper = finishDraftEdit({ userDb, bankDb }, userId, draftPaperId)
        userDb.exec('COMMIT')
        return draftPaper
      } catch (error) {
        userDb.exec('ROLLBACK')
        throw error
      }
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  // M0-4 (plan.md decision 3, "子表规则"): draft_paper_items has no user_id column, so
  // the parent draft_papers row must be hit on (id, user_id) BEFORE the item lookup —
  // previously this trusted draftPaperId with no ownership check at all.
  function patchDraftPaperItem(userId, draftPaperId, itemId, input) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    try {
      userDb.exec('BEGIN')
      try {
        const ownedDraft = userDb
          .prepare("SELECT id FROM draft_papers WHERE id = ? AND user_id = ? AND status = 'active'")
          .get(draftPaperId, userId)
        if (!ownedDraft) throw new Error('Draft paper not found')
        const existing = userDb
          .prepare('SELECT id FROM draft_paper_items WHERE id = ? AND draft_paper_id = ?')
          .get(itemId, draftPaperId)
        if (!existing) throw new Error('Draft item not found')
        if (Object.prototype.hasOwnProperty.call(input, 'pageBreakBefore')) {
          userDb.prepare(
            'UPDATE draft_paper_items SET page_break_before = ?, updated_at = datetime(\'now\') WHERE id = ? AND draft_paper_id = ?',
          ).run(input.pageBreakBefore ? 1 : 0, itemId, draftPaperId)
        }
        touchDraftPaper(userDb, userId, draftPaperId)
        const draftPaper = finishDraftEdit({ userDb, bankDb }, userId, draftPaperId)
        userDb.exec('COMMIT')
        return draftPaper
      } catch (error) {
        userDb.exec('ROLLBACK')
        throw error
      }
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  // JOIN rewritten to a single-table lookup (plan.md decision 5): the original JOIN
  // against question_groups was only an existence check on the item itself, and whether
  // the referenced group still exists in the bank is irrelevant to delete semantics
  // (orphaned items must remain deletable). userDb-only — no bank touch here at all.
  //
  // M0-4 (plan.md decision 3, "子表规则"): parent ownership must be checked on
  // (id, user_id) before the item lookup — previously this trusted draftPaperId with
  // no ownership check at all.
  function deleteDraftPaperItem(userId, draftPaperId, itemId) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    try {
      userDb.exec('BEGIN')
      try {
        const ownedDraft = userDb
          .prepare("SELECT id FROM draft_papers WHERE id = ? AND user_id = ? AND status = 'active'")
          .get(draftPaperId, userId)
        if (!ownedDraft) throw new Error('Draft paper not found')
        const row = userDb
          .prepare(
            `
            SELECT *
            FROM draft_paper_items
            WHERE id = ? AND draft_paper_id = ?
            `,
          )
          .get(itemId, draftPaperId)
        if (!row) throw new Error('Draft item not found')
        userDb.prepare('DELETE FROM draft_paper_items WHERE id = ? AND draft_paper_id = ?').run(itemId, draftPaperId)
        normalizeDraftItemOrder(userDb, draftPaperId)
        touchDraftPaper(userDb, userId, draftPaperId)
        const draftPaper = finishDraftEdit({ userDb, bankDb }, userId, draftPaperId)
        userDb.exec('COMMIT')
        return {
          draftPaper,
          removed: {
            itemId: row.id,
            groupId: row.group_id,
            orderIndex: Number(row.order_index || 1),
            pageBreakBefore: Number(row.page_break_before || 0) === 1,
          },
        }
      } catch (error) {
        userDb.exec('ROLLBACK')
        throw error
      }
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  // ── 内容块（draft_paper_blocks，见 draftPaperBlocks.mjs）──────────────
  // 都先在 draft_papers 上按 (id, user_id) 验归属，再碰块表（块表没有 user_id，同题组条目的子表规则）。
  function withOwnedDraftEdit(userId, draftPaperId, edit) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    try {
      userDb.exec('BEGIN')
      try {
        const ownedDraft = userDb
          .prepare("SELECT id FROM draft_papers WHERE id = ? AND user_id = ? AND status = 'active'")
          .get(draftPaperId, userId)
        if (!ownedDraft) throw new Error('Draft paper not found')
        const extra = edit(userDb)
        normalizeDraftItemOrder(userDb, draftPaperId)
        touchDraftPaper(userDb, userId, draftPaperId)
        const draftPaper = finishDraftEdit({ userDb, bankDb }, userId, draftPaperId)
        userDb.exec('COMMIT')
        return { draftPaper, ...extra }
      } catch (error) {
        userDb.exec('ROLLBACK')
        throw error
      }
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  /** 一次移出几组（撤销整卷加入）。已经不在卷里的跳过，老师可能先手动删过一两组。 */
  function removeDraftPaperItems(userId, draftPaperId, input) {
    const itemIds = requireIdList(input?.itemIds, 'itemIds')
    return withOwnedDraftEdit(userId, draftPaperId, userDb => {
      const find = userDb.prepare('SELECT group_id FROM draft_paper_items WHERE id = ? AND draft_paper_id = ?')
      const remove = userDb.prepare('DELETE FROM draft_paper_items WHERE id = ? AND draft_paper_id = ?')
      const removedGroupIds = []
      for (const itemId of itemIds) {
        const row = find.get(itemId, draftPaperId)
        if (!row) continue
        remove.run(itemId, draftPaperId)
        removedGroupIds.push(row.group_id)
      }
      return { removedGroupIds }
    })
  }

  function readOwnedBlockRow(userDb, draftPaperId, blockId, { removed = false } = {}) {
    if (typeof blockId !== 'string' || !DRAFT_BLOCK_ID_PATTERN.test(blockId)) throw new Error('Draft item not found')
    const row = userDb.prepare(`
      SELECT * FROM draft_paper_blocks
      WHERE id = ? AND draft_paper_id = ? AND removed_at IS ${removed ? 'NOT NULL' : 'NULL'}
    `).get(blockId, draftPaperId)
    if (!row) throw new Error('Draft item not found')
    return row
  }

  function insertBlockRow(userDb, draftPaperId, { kind, payload, insertIndex = null, pageBreakBefore = false }) {
    const normalized = draftBlockKinds.get(kind).normalizePayload(payload)
    const count = draftOrderCount(userDb, draftPaperId)
    const hasIndex = insertIndex !== null && insertIndex !== undefined && Number.isInteger(Number(insertIndex)) && Number(insertIndex) >= 0
    const targetIndex = hasIndex ? Math.min(Number(insertIndex), count) : count
    shiftDraftOrderAfter(userDb, draftPaperId, targetIndex)
    const blockId = newDraftBlockId()
    userDb.prepare(`
      INSERT INTO draft_paper_blocks (id, draft_paper_id, order_index, page_break_before, kind, payload_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(blockId, draftPaperId, targetIndex + 1, pageBreakBefore ? 1 : 0, kind, JSON.stringify(normalized))
    return blockId
  }

  /** 加一块到指定草稿卷（不给位置就追加到最后）。 */
  function addDraftPaperBlock(userId, draftPaperId, input) {
    return withOwnedDraftEdit(userId, draftPaperId, userDb => ({
      addedBlockId: insertBlockRow(userDb, draftPaperId, {
        kind: String(input?.kind || ''), payload: input?.payload,
        insertIndex: input?.insertIndex ?? null, pageBreakBefore: input?.pageBreakBefore === true,
      }),
    }))
  }

  /** 加一块到当前草稿卷；还没有当前草稿卷就新建一份（同「加入草稿卷」）。 */
  function addBlockToCurrentDraftPaper(userId, input) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    try {
      userDb.exec('BEGIN')
      try {
        const current = getCurrentDraftPaperRow(userDb, userId) ?? createDraftPaper({ userDb, bankDb }, userId)
        const addedBlockId = insertBlockRow(userDb, current.id, {
          kind: String(input?.kind || ''), payload: input?.payload, pageBreakBefore: input?.pageBreakBefore === true,
        })
        normalizeDraftItemOrder(userDb, current.id)
        touchDraftPaper(userDb, userId, current.id)
        const draftPaper = finishDraftEdit({ userDb, bankDb }, userId, current.id)
        userDb.exec('COMMIT')
        return { draftPaper, addedBlockId }
      } catch (error) {
        userDb.exec('ROLLBACK')
        throw error
      }
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  /** 新建一份草稿卷（成为当前草稿卷），里面只有这一块（单元包一键出纸，BUB-386）。 */
  function createDraftPaperWithBlock(userId, input) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    try {
      userDb.exec('BEGIN')
      try {
        const title = String(input?.title || '').trim().slice(0, 80)
        const created = createDraftPaper({ userDb, bankDb }, userId, title || undefined)
        const addedBlockId = insertBlockRow(userDb, created.id, { kind: String(input?.kind || ''), payload: input?.payload })
        normalizeDraftItemOrder(userDb, created.id)
        const draftPaper = finishDraftEdit({ userDb, bankDb }, userId, created.id)
        userDb.exec('COMMIT')
        return { draftPaper, addedBlockId }
      } catch (error) {
        userDb.exec('ROLLBACK')
        throw error
      }
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  /** 改一块：前置分页、内容（例如移除已下线的题；payload 照种类校验）。 */
  function patchDraftPaperBlock(userId, draftPaperId, blockId, input) {
    return withOwnedDraftEdit(userId, draftPaperId, userDb => {
      const row = readOwnedBlockRow(userDb, draftPaperId, blockId)
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('内容块编辑参数无效')
      if (Object.prototype.hasOwnProperty.call(input, 'pageBreakBefore')) {
        userDb.prepare("UPDATE draft_paper_blocks SET page_break_before = ?, updated_at = datetime('now') WHERE id = ?")
          .run(input.pageBreakBefore ? 1 : 0, row.id)
      }
      if (Object.prototype.hasOwnProperty.call(input, 'payload')) {
        const normalized = draftBlockKinds.get(row.kind).normalizePayload(input.payload)
        userDb.prepare("UPDATE draft_paper_blocks SET payload_json = ?, updated_at = datetime('now') WHERE id = ?")
          .run(JSON.stringify(normalized), row.id)
      }
      return {}
    })
  }

  /** 移除一块：软删，id 留着，撤销时原样恢复。 */
  function deleteDraftPaperBlock(userId, draftPaperId, blockId) {
    return withOwnedDraftEdit(userId, draftPaperId, userDb => {
      const row = readOwnedBlockRow(userDb, draftPaperId, blockId)
      userDb.prepare("UPDATE draft_paper_blocks SET removed_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(row.id)
      return {
        removed: { blockId: row.id, orderIndex: Number(row.order_index || 1), pageBreakBefore: Number(row.page_break_before || 0) === 1 },
      }
    })
  }

  /** 撤销移除：同一个 id 放回原来（或给定）的位置。 */
  function restoreDraftPaperBlock(userId, draftPaperId, blockId, input = {}) {
    return withOwnedDraftEdit(userId, draftPaperId, userDb => {
      const row = readOwnedBlockRow(userDb, draftPaperId, blockId, { removed: true })
      const wanted = Number.isInteger(Number(input?.orderIndex)) && Number(input.orderIndex) >= 1 ? Number(input.orderIndex) : Number(row.order_index || 1)
      const targetIndex = Math.min(wanted - 1, draftOrderCount(userDb, draftPaperId))
      shiftDraftOrderAfter(userDb, draftPaperId, targetIndex)
      userDb.prepare(`
        UPDATE draft_paper_blocks
        SET removed_at = NULL, order_index = ?, page_break_before = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(targetIndex + 1, input?.pageBreakBefore === undefined ? Number(row.page_break_before || 0) : (input.pageBreakBefore ? 1 : 0), row.id)
      return {}
    })
  }

  function restoreDraftPaperItem(userId, draftPaperId, input) {
    const groupId = String(input.groupId || '').trim()
    if (!groupId) throw new Error('groupId is required')
    const insertIndex = Number.isInteger(Number(input.orderIndex)) ? Number(input.orderIndex) - 1 : null
    return insertDraftPaperItem(userId, draftPaperId, groupId, {
      insertIndex,
      pageBreakBefore: input.pageBreakBefore === true,
    })
  }

  // 草稿卷第二轮线程 3（BUB-467）：卷名旁菜单「新建空白卷」。新卷成为当前草稿卷，纸型沿用最近一份。
  // requestId（BUB-630）：回信丢了重发时，同一个编号拿回第一次建的那份，不再建。
  function createBlankDraftPaper(userId, input = {}, { requestId = null } = {}) {
    requireUserId(userId)
    const title = typeof input.title === 'string' ? input.title.trim() : ''
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    try {
      return createOnce(userDb, { userId, requestId, kind: 'draft-blank' }, {
        create: () => createDraftPaper({ userDb, bankDb }, userId, uniqueTitle(userDb, userId, title || makeDraftPaperTitle())),
        load: id => openDraftPaper({ userDb, bankDb }, userId, id),
      }).result
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  // 自己名下还在用的卷里已有同名，就在后面加序号：「X 2」「X 3」……（卷名菜单里两条同名分不清，Fable 12-10 第一轮验收 4）。
  function uniqueTitle(userDb, userId, base) {
    const taken = new Set(userDb
      .prepare("SELECT title FROM draft_papers WHERE user_id = ? AND status = 'active' AND (title = ? OR title LIKE ?)")
      .all(userId, base, `${base} %`).map(row => row.title))
    if (!taken.has(base)) return base
    for (let n = 2; ; n += 1) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`
  }

  // 「新建空白卷」沿用默认卷名，重名加序号；「复制一份」的卷名：「X 副本」，已有同名就「X 副本 2」「X 副本 3」……
  function copyTitle(userDb, userId, title) {
    return uniqueTitle(userDb, userId, `${String(title || '').trim() || makeDraftPaperTitle()} 副本`)
  }

  // 「复制一份」（BUB-467）：卷子设置的列（科目、学生、纸型，见 COPY_COLUMNS）原样带过去，题组和内容块按原顺序、
  // 原分页复制，id 全新；已移除（软删）的内容块不带。新卷成为当前草稿卷。只复制自己名下、没删的卷。
  // 允许名单（审查 Nit）：只带卷面设置这几列；以后给卷加的列（分享令牌、缓存签名之类）默认不带，要带的在这里加。
  const COPY_COLUMNS = ['subject', 'student_label', 'print_form']
  function copyDraftPaper(userId, sourceDraftPaperId, { requestId = null } = {}) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    try {
      const makeCopy = () => {
        ensureStudentLabelColumn(userDb)
        ensurePrintFormColumn(userDb)
        const source = userDb
          .prepare("SELECT * FROM draft_papers WHERE id = ? AND user_id = ? AND status = 'active'")
          .get(sourceDraftPaperId, userId)
        if (!source) throw new Error('Draft paper not found')
        const id = `draft-paper-${randomUUID()}`
        const present = new Set(userDb.prepare('PRAGMA table_info(draft_papers)').all().map(column => column.name))
        const columns = COPY_COLUMNS.filter(name => present.has(name))
        userDb.prepare('UPDATE draft_papers SET current_marker = 0 WHERE current_marker = 1 AND user_id = ?').run(userId)
        const names = ['id', 'user_id', 'title', 'status', 'current_marker', ...columns]
        userDb.prepare(`INSERT INTO draft_papers (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
          .run(id, userId, copyTitle(userDb, userId, source.title), 'active', 1, ...columns.map(name => source[name]))
        for (const row of readDraftItemRows(userDb, sourceDraftPaperId)) {
          userDb.prepare(`
            INSERT INTO draft_paper_items (id, draft_paper_id, group_id, source_paper_id, order_index, page_break_before)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(`draft-item-${randomUUID()}`, id, row.group_id, row.source_paper_id || '', row.order_index, row.page_break_before)
        }
        const hasBlocks = userDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'draft_paper_blocks'").get()
        if (hasBlocks) {
          const blocks = userDb.prepare(`
            SELECT order_index, page_break_before, kind, payload_json FROM draft_paper_blocks
            WHERE draft_paper_id = ? AND removed_at IS NULL ORDER BY order_index ASC, created_at ASC
          `).all(sourceDraftPaperId)
          for (const block of blocks) {
            userDb.prepare(`
              INSERT INTO draft_paper_blocks (id, draft_paper_id, order_index, page_break_before, kind, payload_json)
              VALUES (?, ?, ?, ?, ?, ?)
            `).run(`draft-block-${randomUUID()}`, id, block.order_index, block.page_break_before, block.kind, block.payload_json)
          }
        }
        return openDraftPaper({ userDb, bankDb }, userId, id)
      }
      return createOnce(userDb, { userId, requestId, kind: 'draft-copy' }, {
        create: makeCopy,
        load: id => openDraftPaper({ userDb, bankDb }, userId, id),
      }).result
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  function migrateAssemblyBasketToDraftPaper(userId, input) {
    requireUserId(userId)
    const groupIds = Array.isArray(input?.groupIds) ? input.groupIds.map((id) => String(id || '').trim()).filter(Boolean) : []
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    try {
      return withQuestionGroupWorkset(bankDb, workset => {
        userDb.exec('BEGIN')
        try {
          const current = getCurrentDraftPaperRow(userDb, userId)
          if (current) {
            const draftPaper = openDraftPaper({ userDb, bankDb }, userId, current.id)
            userDb.exec('COMMIT')
            return { draftPaper, migratedCount: 0, skippedCount: groupIds.length }
          }
          let draftPaper = createDraftPaper({ userDb, bankDb }, userId)
          let migratedCount = 0
          let skippedCount = 0
          for (const groupId of groupIds) {
            userDb.exec('SAVEPOINT migrate_draft_item')
            try {
              addGroupToDraftPaper({ userDb, bankDb }, userId, draftPaper.id, groupId, { workset })
              const candidate = validateDraftItems(getDraftPaper({ userDb, bankDb }, userId, draftPaper.id))
              userDb.exec('RELEASE migrate_draft_item')
              draftPaper = candidate
              migratedCount += 1
            } catch (error) {
              userDb.exec('ROLLBACK TO migrate_draft_item; RELEASE migrate_draft_item')
              if (error.code === 'PAPER_GROUP_OWNERSHIP_UNAVAILABLE') throw error
              skippedCount += 1
            }
          }
          userDb.exec('COMMIT')
          return { draftPaper, migratedCount, skippedCount }
        } catch (error) {
          userDb.exec('ROLLBACK')
          throw error
        }
      })
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  // M0-4 (plan.md decision 3 + PA MF-3): getDraftPaper (called inside
  // getDraftPaperPagination below, via that function's own ownership-gated lookup)
  // already gates on (id, user_id) and throws before this function — or the
  // draftPaginationCache it shares with the preview route — ever gets touched. That
  // keeps "B borrows A's draftId through the export route" from being an
  // exfiltration vector (server/my-space/mySpaceRoutes.mjs POST /api/my-space/artifacts
  // calls this before saveMySpaceArtifact); draftPaginationCache keys stay unscoped
  // by user (plan.md decision 9 — upstream ownership check already runs before any
  // cache read/write, so there is no leak path through the shared cache).
  //
  // draft-desk-b step4 (MF-2/MF-7, plan.md "步4 — PDF 换引擎收口 + Vivliostyle
  // 草稿卷退役"): PDF export now consumes getDraftPaperPagination's pdfBytes
  // directly — the SAME paged.js render (renderPaginatedPaper, one Chromium page,
  // one page.pdf() call — see paginationRenderer.mjs's module-header contract) that
  // produced the on-screen paginated HTML, so preview/PDF parity is a construction
  // guarantee here, not something this function has to separately verify. This
  // retires the old Vivliostyle CLI pipeline that used to live in this function body
  // (execFileSync + a scratch tempdir + a real `vivliostyle build` subprocess — see
  // git history for that shape) and, with it, `recentDraftPdfExports` (the 30s-TTL
  // cache that line kept) and `draftPaperPrintSignature` (its signature function) —
  // WITHOUT migrating either (owner ruling 2026-07-12, "SW-5 由「迁移」改「退役」"):
  // draftPaginationCache (getDraftPaperPagination's own signature cache, no TTL)
  // already satisfies the real concern behind that old cache ("导出不重渲": a preview
  // fetched moments ago, or a just-completed export, hits this cache with zero
  // re-render) strictly better than a 30s TTL ever did — a TTL forces a re-render
  // after 30s even when nothing about the draft changed; a signature mismatch is the
  // only invalidation this cache needs. Running two independently-invalidated caches
  // side by side was flagged (SW-5, cr-step1-lite.md) as exactly the kind of silent-
  // staleness risk DP-title's cache-miss bug (cr-step2-lite.md) already proved this
  // cut needs to guard against — not repeated here.
  //
  // `preferRecent` is dropped from the option bag: it only ever governed
  // recentDraftPdfExports' 30s window (mySpaceRoutes.mjs's POST /api/my-space/
  // artifacts call site is updated in lockstep to stop passing it). `outputPath` on
  // the returned object is now always '' — the old value only ever pointed at a
  // scratch file THIS function wrote to `exportDir` (the Vivliostyle CLI needs a
  // real file to convert); pdfBytes now come straight out of Playwright's
  // page.pdf() as an in-memory Buffer, so there is no file for it to point at.
  // sendPdf's 'x-output-path' response header (outputPath's only consumer) has
  // always been purely informational — nothing in this repo's client code reads it
  // (confirmed by source search; see this cut's completion report) — and
  // saveMySpaceArtifact (server/my-space/mySpace.mjs) already prefers a Buffer
  // `pdfBody` over reading `sourcePdfPath` from disk, so it is unaffected by
  // outputPath going empty. `reusedRecent` on the return value now reflects
  // getDraftPaperPagination's own `reused` flag (a draftPaginationCache hit) instead
  // of a recentDraftPdfExports hit — same external meaning ("we didn't have to
  // re-render"), different (better) source.
  //
  // Async now (getDraftPaperPagination is async — it renders through Chromium) where
  // the old Vivliostyle line was synchronous (execFileSync). Both call sites
  // (draftPaperRoutes.mjs's POST .../print-pdf, mySpaceRoutes.mjs's POST
  // /api/my-space/artifacts) are updated in lockstep to await this.
  async function exportDraftPaperPdf(userId, draftPaperId, { product } = {}) {
    requireUserId(userId)
    requireDraftPaperProduct(product)
    // One render, shared with the workbench preview through the render cache.
    // The PDF alone: the standalone HTML (about 32 MB of embedded fonts) is not built for it.
    const { render, ...pagination } = await renderDraftProduct(prepareDraftProductInput(userId, draftPaperId, product), product, userId)
    const pdfBytes = await render.pdf
    const draftPaper = pagination.draftPaper
    const safeTitle = String(draftPaper.title || '英语草稿卷').replace(/[\\/:*?"<>|]/g, '-')
    const fileName = `${safeTitle}-${DRAFT_PAPER_PRODUCTS[product]}.pdf`
    // last_printed_at only ever bumps on an actual export (never on a bare preview
    // fetch) — kept as its own short-lived userDb connection here rather than folded
    // into getDraftPaperPagination, which the preview route also calls and which
    // must NOT bump this column.
    const userDb = openUserDatabase({ readOnly: false })
    try {
      userDb.prepare('UPDATE draft_papers SET last_printed_at = datetime(\'now\'), updated_at = datetime(\'now\') WHERE id = ? AND user_id = ?').run(draftPaperId, userId)
      // 找题「不看用过的」（BUB-807）：导出过才算用过。
      recordExportedGroupsSafely(userDb, { userId, groupIds: (draftPaper.items || []).map(item => item.groupId) })
    } finally {
      userDb.close()
    }
    return { body: pdfBytes, fileName, outputPath: '', draftPaper, reusedRecent: pagination.reused === true,
      sourcePublications: pagination.sourcePublications, pageCount: pagination.pageCount }
  }

  // The draft workbench preview, download, Print HTML and My Space reuse the
  // same exact render. The older versionType pagination API remains an
  // internal composition/historical seam.
  function prepareDraftProductInput(userId, draftPaperId, product) {
    requireUserId(userId)
    requireDraftPaperProduct(product)
    const userDb = openUserDatabase({ readOnly: true })
    let input
    try {
      const bankDb = openDatabase({ readOnly: true })
      try {
        input = withQuestionGroupWorkset(bankDb, () => {
          const draftPaper = getDraftPaper({ userDb, bankDb }, userId, draftPaperId)
          if (!draftPaper) throw new Error('Draft paper not found')
          const prepared = preparePaperProduct(draftPaper, bankDb, product)
          return { draftPaper, prepared, sourcePublications: bindProductSources(prepared, null) }
        })
      } finally {
        bankDb.close()
      }
    } finally {
      userDb.close()
    }
    return input
  }

  // Print HTML: standalone HTML (fonts embedded) and the PDF from the same render.
  // The preview and the PDF export skip the HTML (BUB-325, BUB-554).
  const embeddedHtmlByRender = new WeakMap()
  async function getDraftPaperProduct(userId, draftPaperId, product) {
    const { render, ...result } = await renderDraftProduct(prepareDraftProductInput(userId, draftPaperId, product), product, userId)
    const pdfBytes = await render.pdf
    let paginatedHtml = embeddedHtmlByRender.get(render)
    if (!paginatedHtml) {
      paginatedHtml = withEmbeddedPaperFonts(render.renderHtml)
      embeddedHtmlByRender.set(render, paginatedHtml)
    }
    return { ...result, paginatedHtml, pdfBytes }
  }

  // BUB-368: the workbench preview (?fonts=web). Returning to a layout already
  // shown comes from the preview history (draftPreviewHistory.mjs) without a
  // render. The lookup runs after the draft and its sources pass the same read
  // checks as a render. Exports, print HTML and My Space keep calling
  // getDraftPaperProduct, so after a history hit their next request may render
  // that layout again instead of reusing the preview's render.
  async function getDraftPaperProductPreview(userId, draftPaperId, product) {
    const input = prepareDraftProductInput(userId, draftPaperId, product)
    const { draftPaper, prepared } = input
    const key = draftPaginationCacheKey(draftPaper.id, `draft:${product}`)
    const withSuggestions = (entry, extra) => ({ ...extra, paginatedHtml: entry.html, pageCount: entry.pageCount,
      pageSpans: entry.pageSpans, draftPaper,
      pageBreakSuggestions: product === 'answerOnly' ? [] : derivePageBreakSuggestionsFromSpans(entry.pageSpans, {
        itemsByGroupId: draftItemsByAnchor(prepared.selected, prepared.contentBlocks ?? []), printForm: draftPaper.printForm }) })
    const hit = previewHistory.find(key, draftProductSignature(input, product))
    if (hit) return withSuggestions(hit, { reused: true, previewHistory: true })
    const result = await renderDraftProduct(input, product, userId)
    const started = performance.now()
    const entry = previewHistory.add(key, result, () => withWebPaperFontsFromRenderer(result.render.renderHtml))
    recordServerPhase('webfonts', performance.now() - started)
    return withSuggestions(entry, { reused: result.reused })
  }

  // Published products are immutable reviewed bytes, never a render-on-download.
  // Assemblies below still render because teachers can change their selection.
  async function loadPublishedPaperProducts(paperId, edition, column, value) {
    const db = openDatabase({ readOnly: true })
    let prepared
    try {
      prepared = withBankPublicationSnapshot(db, () => {
        requireReadablePublication(paperId)
        const version = db.prepare(`SELECT v.asset_version, c.version_name, c.publication_digest, c.is_current FROM canonical_paper_publications AS c
          JOIN paper_asset_versions AS v ON v.paper_id = c.paper_id AND c.version_name = v.version_name
            AND c.source_asset_version = v.asset_version
          WHERE c.paper_id = ? AND c.${column} = ? AND v.status = 'published'`).get(paperId, value)
        if (!version) throw new Error('此试卷版本尚未发布')
        requireReadablePublication(paperId, version.version_name)
        const consumption = { paperId, sourceAssetVersion: version.asset_version, publicationDigest: version.publication_digest }
        const { report } = publishedProductReport({ db, consumption })
        return { consumption, report, current: version.is_current === 1, pack: readPublicationPack(db, paperId, version.publication_digest, report) }
      })
    } finally {
      db.close()
    }
    const { pack, current, ...stored } = prepared
    return { ...await loadStoredProductsFromReport({ ...stored, edition }), pack, current }
  }
  async function getPublishedPaperProducts(paperId, expectedPublicationDigest, edition) {
    if (!/^sha256:[a-f0-9]{64}$/.test(expectedPublicationDigest || '')) throw new Error('缺少精确试卷版本')
    const products = await loadPublishedPaperProducts(paperId, edition, 'publication_digest', expectedPublicationDigest)
    if (!products.manifest.behind) return products
    // BUB-766: this page was opened while its PDFs were behind. The publication that caught up has the same text.
    // While it is itself the current one there is nothing newer to read.
    const current = products.current ? null : await loadPublishedPaperProducts(paperId, edition, 'is_current', 1).catch(() => null)
    return current && pdfsCaughtUp(products.manifest, current.manifest) ? current : products
  }
  async function getPublishedPaperProduct(paperId, edition, expectedPublicationDigest) {
    // BUB-524: the three A3-sheet products come from the publication's upgrade
    // pack, only while EQB_BLOCK_PDF_PRODUCTS=1 and the pack is active.
    if (BLOCK_PDF_EDITIONS.includes(edition)) {
      const products = await getPublishedPaperProducts(paperId, expectedPublicationDigest)
      const product = await loadUpgradePackProduct({ row: products.pack, edition, blobStore: configuredBlobStore() })
      return { pdfBytes: product.pdfBytes, pageCount: product.pageCount, edition, mode: 'frozen',
        draftPaper: { title: products.manifest.paperName }, paginatedHtml: null }
    }
    frozenProductLabel(edition)
    return frozenProductResult(await getPublishedPaperProducts(paperId, expectedPublicationDigest, edition), edition)
  }
  async function getPublishedPaperProductInventory(paperId, expectedPublicationDigest) {
    const { manifest, pack } = await getPublishedPaperProducts(paperId, expectedPublicationDigest)
    const blockEditions = upgradePackEditions(pack)
    return { paperId, publicationDigest: expectedPublicationDigest,
      ...frozenProductInventory(manifest.files), ...(blockEditions.length ? { blockEditions } : {}),
      ...pdfBehindInventory(manifest, { packBehind: pack?.behind, blockEditions,
        state: () => pdfBehindState(paperId, expectedPublicationDigest) }) }
  }

  async function getAssemblyPaperProduct(input, exactConsumption = null) {
    requirePaperPdfEdition(input.edition)
    if (input.versionType !== undefined || input.pageLayout !== undefined) throw new Error('当前产品只使用 edition')
    if (typeof input.title !== 'string' || !input.title.trim() || !Array.isArray(input.items) || !input.items.length) {
      throw new Error('卷名与选中的题组不能为空')
    }
    const ids = input.items.map(item => item?.questionGroupId)
    if (ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) {
      throw new Error('选中的题组必须有唯一身份')
    }
    const bankDb = openDatabase({ readOnly: true })
    let renderInput
    try {
      renderInput = withQuestionGroupWorkset(bankDb, workset => {
        const questionNumberStart = input.questionNumberStart ?? 1
        workset?.sources(ids)
        if (workset && ids.some(id => workset.hidden(id))) throw publicationNotFound()
        workset?.resolve(ids)
        const items = ids.map((groupId, index) => {
          if (!workset && groupHidden(groupId)) throw publicationNotFound()
          const questionGroup = getQuestionGroupDetail(groupId)
          if (!questionGroup) throw new Error(`questionGroupId not found: ${groupId}`)
          return { id: `assembly-item:${index}`, groupId, questionGroup, orderIndex: index + 1,
            pageBreakBefore: false, sourcePaperId: questionGroup.paperId, groupMissing: false }
        })
        if (!Number.isSafeInteger(questionNumberStart) || questionNumberStart < 1) throw new Error('起始题号必须是正整数')
        const draftPaper = { id: `assembly:${createHash('sha256').update(JSON.stringify(input)).digest('hex')}`,
          title: input.title.trim(), printForm: 'a4', questionNumberStart, items }
        const prepared = preparePaperProduct(draftPaper, bankDb, input.edition, { exactConsumption })
        return { draftPaper, prepared, sourcePublications: bindProductSources(prepared, exactConsumption) }
      })
    } finally {
      bankDb.close()
    }
    return renderPaperProduct(renderInput, input.edition)
  }

  // The checks each PDF product can decide before any render. `edition` is a
  // standard-paper edition (getAssemblyPaperProduct) or, for teacher drafts,
  // the draft product 'student' (every Group, listening included) or
  // 'answerOnly'. Messages are unchanged; `code` only names the branch.
  function preparePaperProduct(draftPaper, bankDb, edition, { exactConsumption = null } = {}) {
      const draftStudent = edition === 'student'
      if (!draftStudent) requirePaperPdfEdition(edition)
      // 草稿卷内容块只进草稿卷的两种产品（学生卷、答案）；标准卷和拼卷没有块。
      const contentBlocks = draftStudent || edition === 'answerOnly' ? resolveDraftContentBlocks(draftPaper) : []
      if (!draftPaper.items.length && !contentBlocks.length) throw Object.assign(new Error('请先添加题组'), { code: 'PRODUCT_EMPTY' })
      if (draftPaper.items.some(item => item.groupMissing)) {
        // An offline group (its paper was withdrawn, spec S7) is named so the teacher removes or replaces it.
        if (draftPaper.items.some(item => item.groupWithdrawn)) {
          throw Object.assign(new Error('有题组所在的原卷已下线，请先移除或替换这些题组再导出'), { code: 'PRODUCT_GROUP_WITHDRAWN' })
        }
        throw Object.assign(new Error('选中的题组已缺失，不能生成不完整产品'), { code: 'PRODUCT_GROUP_MISSING' })
      }
      if (!draftPaper.items.length) {
        return { canonicalConsumption: null, selected: [], exportItems: [], answerPlans: new Map(), contentBlocks }
      }
      const allExportItems = resolveDraftExportItems(buildDraftPaperExportInput(draftPaper))
      const canonicalConsumption = exactConsumption || resolveDraftCanonicalConsumption(draftPaper, allExportItems)
      if (!canonicalConsumption) throw Object.assign(new Error('选中的题组没有完整 Canonical 来源'), { code: 'PRODUCT_NO_CANONICAL' })
      const answerPlans = new Map()
      const exportItems = allExportItems.filter(({ detail }) => draftStudent || edition === 'answerOnly'
        || edition === 'largeComplete' || detail.groupType !== 'listening')
      if (!exportItems.length) throw Object.assign(new Error('此产品没有可导出的题组'), { code: 'PRODUCT_ONLY_LISTENING' })
      const selected = draftPaper.items.filter(item => exportItems.some(({ detail }) => detail.id === item.groupId))
      if (edition === 'answerOnly') {
        for (const item of exportItems) {
          const source = canonicalSourceConsumptionForGroup(canonicalConsumption, item.detail.id)
          if (!answerPlans.has(source.paperId)) answerPlans.set(source.paperId,
            planSourceReferencePublication({ db: bankDb, consumption: source }))
        }
      } else if (!draftStudent) {
        const listening = exportItems.filter(({ detail }) => detail.groupType === 'listening')
        studentProductPolicy(edition, listening.length)
        if (edition === 'largeComplete' && new Set(listening.map(item =>
          canonicalSourceConsumptionForGroup(canonicalConsumption, item.detail.id).paperId)).size !== 1) {
          throw Object.assign(new Error('大字完整版需要同一源卷完整的两个听力题组'), { code: 'LISTENING_PAIR_SAME_SOURCE' })
        }
      }
      return { canonicalConsumption, selected, exportItems, answerPlans, contentBlocks }
  }

  // BUB-554: reading and checking one paper's sealed answers hashes its whole stored
  // source (1.5 to 7 s in production), so a worker does it, one paper at a time and only
  // when a booklet is really built: a cached render was built from the same commitment.
  async function readAnswerSources({ answerPlans }) {
    const started = performance.now()
    const sourceByPaper = new Map()
    for (const [paperId, plan] of answerPlans) sourceByPaper.set(paperId, plan && await loadAnswerSource({ paperAssetsDir, plan }))
    recordServerPhase('answer-source', performance.now() - started)
    return sourceByPaper
  }

  // answerOnly's HTML is string assembly (no Chromium), and its per-group answer
  // source check lives in the answer renderer, so availability builds it too.
  // DP2-SPEC-3: a teacher draft (`teacherDraft`) never takes the whole-paper
  // source-number booklet; it always counts from 1 in draft order, the same
  // as its 学生卷. Standard papers and assembly editions keep the branch.
  async function buildAnswerOnlyProductHtml(draftPaper, prepared, { teacherDraft = false } = {}) {
        const { canonicalConsumption, selected, exportItems, contentBlocks = [] } = prepared
        const sourceByPaper = await readAnswerSources(prepared)
        const paperName = draftPaper.title || '未命名英语练习卷'
        const fullSource = sourceByPaper.size === 1 ? [...sourceByPaper.values()][0] : null
        const sourceGroupCount = fullSource ? fullSource.materialization.groups.length
          + (fullSource.materialization.listening.state === 'captured' ? 2 : 0) : 0
        const wholePaper = !teacherDraft && (draftPaper.questionNumberStart ?? 1) === 1
          && selected.length === sourceGroupCount
          && ownsCompletePaperOpening(canonicalConsumption, selected.map(item => item.groupId))
        const groupEntries = exportItems.map(item => {
          const consumption = canonicalSourceConsumptionForGroup(canonicalConsumption, item.detail.id)
          return { detail: item.detail, source: sourceByPaper.get(item.detail.paperId),
            canonicalGroup: item.detail.groupType === 'listening' ? projectCanonicalConsumerGroup({ consumption,
              groupId: item.detail.id, familyContractId: selectedFamilyContractIdForGroup({ consumption, groupId: item.detail.id }) }) : null }
        })
        if (wholePaper && fullSource && !contentBlocks.length) return buildAnswerOnlyHtml({ ...fullSource, paperName })
        // 内容块按草稿卷顺序插在题组之间，题号接着排（renderContentBlockAnswerSection 出这一节）。
        const entryByGroupId = new Map(groupEntries.map(entry => [entry.detail.id, entry]))
        const items = mergedDraftEntries(selected, contentBlocks).flatMap(entry => entry.contentBlock
          ? [{ contentBlock: entry.contentBlock, css: CONTENT_BLOCK_ANSWER_CSS, render: ({ startNumber, label }) =>
              renderContentBlockAnswerSection(entry.contentBlock, { startNumber, label }) }]
          : entryByGroupId.has(entry.item.groupId) ? [entryByGroupId.get(entry.item.groupId)] : [])
        return buildAssembledAnswerOnlyHtml({ paperName, questionNumberStart: draftPaper.questionNumberStart ?? 1, items })
  }

  // Product membership and source identity come from the inputs to a render.
  // In particular, a no-listening edition can omit an entire source paper.
  function bindProductSources({ canonicalConsumption, exportItems }, exactConsumption) {
      const sourceBindings = exportItems.map(({ detail }) => {
        const consumption = canonicalSourceConsumptionForGroup(canonicalConsumption, detail.id)
        const source = immutablePublicationSourceForConsumption(consumption)
        return source?.paperId === detail.paperId && selectedFamilyContractIdForGroup({ consumption, groupId: detail.id })
          ? source : null
      })
      const sources = [...new Set(sourceBindings.filter(Boolean))]
        .map(({ paperId, versionName, publicationDigest }) => ({ paperId, versionName, publicationDigest }))
      const sourcePublications = sourceBindings.includes(null) ? null : sources
      const reader = requestPublicationReader()
      if (reader && sources.some(source => !matchesReadablePublication(reader, source)
        || (!exactConsumption && reader.resolveReadablePublication(source.paperId)?.version_name !== source.versionName))) {
        throw publicationNotFound()
      }
      return sourcePublications
  }

  async function renderPaperProduct({ draftPaper, prepared, sourcePublications }, edition, { cache = true } = {}) {
      const { canonicalConsumption, selected, exportItems, answerPlans } = prepared
      const signature = draftPaperPaginationSignature(draftPaper, edition, JSON.stringify({
        canonical: consumptionSignature(canonicalConsumption),
        sourcePublications,
        references: [...answerPlans].map(([paperId, plan]) => [paperId, plan?.commitment]),
      }))
      const cacheKey = draftPaginationCacheKey(draftPaper.id, edition)
      const cached = cache ? draftPaginationCacheGet(cacheKey) : null
      const itemsByGroupId = new Map(selected.map(item => [item.groupId, item.id]))
      if (cached?.signature === signature) return { ...cached, draftPaper, reused: true,
        pageBreakSuggestions: edition === 'answerOnly' ? [] : derivePageBreakSuggestions(cached.paginatedHtml, { itemsByGroupId, printForm: draftPaper.printForm }) }
      let rendered
      if (edition === 'answerOnly') {
        rendered = await renderPaginatedPaper(await buildAnswerOnlyProductHtml(draftPaper, prepared))
      } else {
        const html = buildDraftPaginationPrintHtml(draftPaper, { versionType: 'student',
          includeListening: edition === 'largeComplete', canonicalConsumption, exportItems, sourcePageBreakHints: true })
        const groupIds = selected.map(item => item.groupId)
        let explicit = null
        if (ownsCompletePaperOpening(canonicalConsumption, groupIds)) {
          const slotBindings = paginationSlotBindings(canonicalConsumption)
          const versionDir = path.join(paperAssetsDir, canonicalConsumption.paperId, 'versions', `v${canonicalConsumption.sourceAssetVersion}`)
          const plan = loadBoundPaperPaginationPlan(versionDir, { paperId: canonicalConsumption.paperId,
            sourceAssetVersion: canonicalConsumption.sourceAssetVersion, sourceDigest: canonicalConsumption.sourceAssetDigest,
            slotBindings, sourceHasListening: slotBindings.some(slot => slot.familyContractId === 'listening') })
          explicit = paginationPlanEdition(plan?.plan, edition, slotBindings)
        }
        rendered = explicit
          ? await renderExplicitStudentProductPdf(html, { ...explicit, render: renderPaginatedPaper })
          : await planStudentProductPdf(html, { edition, render: renderPaginatedPaper })
      }
      const groupIds = selected.map(item => item.groupId)
      const paginatedHtml = applyPaginationDomContract(rendered.paginatedHtml, {
        groupIds: edition === 'answerOnly' ? null : groupIds, pageCount: rendered.pageCount,
      })
      const result = { ...rendered, paginatedHtml, signature, edition, sourcePublications }
      if (cache) draftPaginationCacheSet(cacheKey, result)
      return { ...result, draftPaper, reused: false, pageBreakSuggestions: edition === 'answerOnly' ? []
        : derivePageBreakSuggestions(paginatedHtml, { itemsByGroupId, printForm: draftPaper.printForm }) }
  }

  // draft-paper-v2 step 1 (spec sections 2, 3 and 5): a teacher draft renders
  // exactly once per content change. 学生卷 is every Group in the teacher's
  // order (listening included) at 小四 with standard answer boxes; 答案 is the
  // answerOnly booklet. No page-count target and no candidate layouts, so the
  // teacher's 「前置分页」 is never overridden by planned breaks. The preview
  // (GET /pagination?product=student), Print HTML, the PDF download and My
  // Space all read this same cached render. Since BUB-368 a preview of a layout
  // already shown may come from the preview history instead; the next export
  // of that layout then renders it again.
  // Renderer sub-phases worth reporting; the pool's own whole-task renderMs
  // would overlap them.
  const RENDER_TIMING_PHASES = ['chromiumLaunchMs', 'queueWaitMs', 'pageSetupMs', 'fontsMs', 'prepareMs',
    'pagedMs', 'checkMs', 'serializeMs', 'pdfMs']

  function draftProductSignature({ draftPaper, prepared, sourcePublications }, product) {
    const { canonicalConsumption, answerPlans, contentBlocks = [] } = prepared
    return draftPaperPaginationSignature(draftPaper, `draft:${product}`, JSON.stringify({
      canonical: consumptionSignature(canonicalConsumption),
      sourcePublications,
      references: [...answerPlans].map(([paperId, plan]) => [paperId, plan?.commitment]),
      // 内容块现取的题面和答案也进签名：题下线、改了题面或答案，都要重排。
      ...(contentBlocks.length ? { contentBlocks: createHash('sha256').update(JSON.stringify(contentBlocks)).digest('hex') } : {}),
    }))
  }

  async function renderDraftProduct({ draftPaper, prepared, sourcePublications }, product, userId) {
    const { canonicalConsumption, selected, exportItems, contentBlocks = [] } = prepared
    const signature = draftProductSignature({ draftPaper, prepared, sourcePublications }, product)
    const cacheKey = draftPaginationCacheKey(draftPaper.id, `draft:${product}`)
    const cached = draftPaginationCacheGet(cacheKey)
    const itemsByGroupId = draftItemsByAnchor(selected, contentBlocks)
    const spansFor = result => {
      let spans = draftPageSpansByRender.get(result)
      if (!spans) {
        spans = draftPageSpans(result.renderHtml)
        draftPageSpansByRender.set(result, spans)
      }
      return spans
    }
    const suggestionsFor = result => product === 'answerOnly' ? []
      : derivePageBreakSuggestionsFromSpans(spansFor(result), { itemsByGroupId, printForm: draftPaper.printForm })
    const pageSpansFor = result => product === 'answerOnly' ? undefined : spansFor(result)
    const answer = (render, reused) => ({ render, signature: render.signature, pageCount: render.pageCount, product,
      sourcePublications: render.sourcePublications, draftPaper, reused,
      pageBreakSuggestions: suggestionsFor(render), pageSpans: pageSpansFor(render) })
    if (cached?.signature === signature) return answer(cached, true)

    const inFlightKey = JSON.stringify([userId, draftPaper.id, product, signature])
    const inFlight = inFlightDraftProductRenders.get(inFlightKey)
    if (inFlight) return answer(await inFlight, true)

    // The browser may stop reading one response, but the render also serves
    // exports. Shared rendering consumes only the prepared product data.
    // DP2-SPEC-3: both products number every Question from 1 in draft order.
    // BUB-325: swap the ~32 MB embedded fonts for render-origin URLs before
    // any string work (the layout pass, DOM contract and page spans each
    // scanned or copied it). The renderer loads either form identically.
    const timing = {}
    const startRender = async () => {
      const html = withRendererPaperFonts(product === 'answerOnly'
        ? await buildAnswerOnlyProductHtml(draftPaper, prepared, { teacherDraft: true })
        : buildDraftPaginationPrintHtml(draftPaper, { versionType: 'student',
          includeListening: true, canonicalConsumption, exportItems, sequentialQuestionNumbers: true }))
      const productHtml = product === 'answerOnly' ? html : applyDraftStudentLayout(html)
      const groupIds = product === 'answerOnly' ? null : draftAnchorGroupIds(selected, contentBlocks)
      // The paginated HTML is ready before page.pdf() runs on the same page: the
      // preview answers then, exports await render.pdf (BUB-325, ~150 ms).
      let serialized
      const serializedReady = new Promise((resolve) => { serialized = resolve })
      // Joined requests await this same render, so the first caller's
      // disconnect must not withdraw its queued ticket (signal: null).
      const full = renderPaginatedPaper(productHtml, {
        timing, embedFonts: false, onSerialized: serialized, resident: true, signal: null })
      const rendered = await Promise.race([serializedReady, full])
      const renderHtml = applyPaginationDomContract(rendered.paginatedHtml, { groupIds, pageCount: rendered.pageCount })
      const pdf = full.then(done => done.pdfBytes)
      const result = { renderHtml, pdf, pageCount: rendered.pageCount, signature, product, sourcePublications }
      draftPaginationCacheSet(cacheKey, result)
      // A failed PDF must not leave a cached render whose export always fails.
      pdf.catch(() => {
        if (draftPaginationCache.get(cacheKey) === result) draftPaginationCache.delete(cacheKey)
      })
      return result
    }
    // In flight from the first step, so a second request joins while the answers are still being checked.
    const render = startRender()
    inFlightDraftProductRenders.set(inFlightKey, render)
    try {
      const result = await render
      // BUB-368: only the request that started the render reports its phases
      // (the PDF phase, if still running, is not part of this response).
      for (const name of RENDER_TIMING_PHASES) {
        if (Number.isFinite(timing[name])) recordServerPhase(`render-${name.replace(/Ms$/, '')}`, timing[name])
      }
      return answer(result, false)
    } finally {
      if (inFlightDraftProductRenders.get(inFlightKey) === render) inFlightDraftProductRenders.delete(inFlightKey)
    }
  }

  // draft-desk-b step2/3 (MF-3/MF-4/MF-3-step3, plan.md "步2 — DOM 契约 + 缓存解耦" /
  // "步3 — 前端吃分页 HTML + 常驻叠按钮"): renders (or reuses a cached render of)
  // draftPaper through the new paged.js pipeline (paginationRenderer.mjs) and applies
  // the DOM contract (paginationDomContract.mjs) before returning. Wired to
  // GET /api/draft-papers/:id/pagination (draftPaperRoutes.mjs) as of step3.
  //
  // No dedup lock across concurrent calls for the SAME draftPaperId+versionType: two
  // overlapping cache-miss calls will both render (chromiumPool.mjs's own internal
  // queue still serializes the actual Chromium work, so this is wasteful, not
  // unsafe — the second render simply overwrites the cache entry with an
  // identical-signature result). SW-H (cr-step2-lite.md): a single-flight lock is
  // still out of scope — revisit only if it shows up as a real cost now that step3
  // actually wires concurrent requests through the route.
  async function getDraftPaperPagination(userId, draftPaperId, { versionType = 'student' } = {}) {
    requireUserId(userId)
    const normalizedVersionType = versionType === 'teacher' ? 'teacher' : 'student'
    const cacheKey = draftPaginationCacheKey(draftPaperId, normalizedVersionType)
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    let input
    try {
      input = withQuestionGroupWorkset(bankDb, () => {
        const draftPaper = getDraftPaper({ userDb, bankDb }, userId, draftPaperId)
        if (!draftPaper) throw new Error('Draft paper not found')
        if (!draftPaper.items.length && !resolveDraftContentBlocks(draftPaper).length) throw new Error('请先添加题组')

        // print-form (plan.md 裁点2): itemsByGroupId is built fresh from this call's
        // own draftPaper read regardless of cache hit/miss — printForm never enters
        // the signature below, so a print-form toggle alone must never invalidate
        // (or need to invalidate) the render cache; suggestions are cheaply
        // re-derived from whatever paginatedHtml this call ends up using.
        const itemsByGroupId = draftItemsByAnchor(
          draftPaper.items.filter((item) => !item.groupMissing), resolveDraftContentBlocks(draftPaper),
        )

        const canonicalConsumption = draftPaper.items.some((item) => !item.groupMissing) ? resolveDraftCanonicalConsumption(draftPaper) : null
        const resolvedConsumptionSignature =
          consumptionSignature(canonicalConsumption)
        const signature = draftPaperPaginationSignature(
          draftPaper,
          normalizedVersionType,
          resolvedConsumptionSignature,
        )
        const renderInput = { versionType: normalizedVersionType, canonicalConsumption }
        // A current publication's reviewed sidecars can change without a new version.
        const teacherHtml = normalizedVersionType === 'teacher' ? buildDraftPaginationPrintHtml(draftPaper, renderInput) : null
        const teacherDigest = teacherHtml === null ? null : createHash('sha256').update(teacherHtml).digest('hex')
        const cached = draftPaginationCacheGet(cacheKey)
        if (cached && cached.signature === signature && cached.teacherDigest === teacherDigest) {
          const pageBreakSuggestions = derivePageBreakSuggestions(cached.paginatedHtml, { itemsByGroupId, printForm: draftPaper.printForm })
          return { cachedResult: { paginatedHtml: cached.paginatedHtml, pdfBytes: cached.pdfBytes,
            pageCount: cached.pageCount, draftPaper, pageBreakSuggestions, reused: true, consumptionSignature: resolvedConsumptionSignature } }
        }

        const html = teacherHtml ?? buildDraftPaginationPrintHtml(draftPaper, renderInput)
        if (!html) throw new Error('请先添加题组')
        return { draftPaper, itemsByGroupId, signature, teacherDigest, html, resolvedConsumptionSignature }
      })
    } finally {
      userDb.close()
      bankDb.close()
    }
    if (input.cachedResult) return input.cachedResult
    const { draftPaper, itemsByGroupId, signature, teacherDigest, html, resolvedConsumptionSignature } = input
    const rendered = await renderPaginatedPaper(html)
    // Same non-groupMissing, item-order group id list buildDraftPaperBlocks derives
    // its question_group blocks from (see buildDraftPaperBlocks above) — this is the
    // positional contract applyPaginationDomContract's header comment documents.
    const groupIds = draftAnchorGroupIds(draftPaper.items.filter((item) => !item.groupMissing), resolveDraftContentBlocks(draftPaper))
    const paginatedHtml = applyPaginationDomContract(rendered.paginatedHtml, { groupIds, pageCount: rendered.pageCount })

    draftPaginationCacheSet(cacheKey, { signature, teacherDigest, paginatedHtml, pdfBytes: rendered.pdfBytes, pageCount: rendered.pageCount })
    const pageBreakSuggestions = derivePageBreakSuggestions(paginatedHtml, { itemsByGroupId, printForm: draftPaper.printForm })
    return { paginatedHtml, pdfBytes: rendered.pdfBytes, pageCount: rendered.pageCount, draftPaper, pageBreakSuggestions, reused: false, consumptionSignature: resolvedConsumptionSignature }
  }

  return {
    addGroupToCurrentDraftPaper,
    addGroupsToCurrentDraftPaper,
    copyDraftPaper,
    createBlankDraftPaper,
    addBlockToCurrentDraftPaper,
    addDraftPaperBlock,
    createDraftPaperWithBlock,
    patchDraftPaperBlock,
    deleteDraftPaperBlock,
    restoreDraftPaperBlock,
    getDraftPaperProductPreview,
    insertDraftPaperItem,
    buildDraftPrintHtml,
    deleteDraftPaperItem,
    removeDraftPaperItems,
    exportDraftPaperPdf,
    getCurrentDraftPaperRow,
    getCurrentDraftPaperSummary,
    readCurrentDraftPaperRefs,
    projectCurrentDraftPaper,
    getDraftPaper,
    getDraftPaperPagination,
    getDraftPaperProduct,
    getAssemblyPaperProduct,
    getPublishedPaperProduct,
    getPublishedPaperProductInventory,
    getOrCreateCurrentDraftPaper,
    deleteDraftPaper,
    listDraftPapers,
    openDraftPaper,
    canonicalSourcePaperIds,
    currentCanonicalSourcePaperIds,
    groupCanonicalSourcePaperIds,
    migrateAssemblyBasketToDraftPaper,
    patchDraftPaperItem,
    replaceDraftPaperItem,
    restoreDraftPaperItem,
    updateDraftPaper,
  }
}
