import { createPublicationReader, groupHidden, matchesReadablePublication, paperHidden, publicationNotFound, requestPublicationReader, requireReadablePublication } from '../paper-canonical/visibility.mjs'
// draft-desk-b step4 (SW-5 retirement, plan.md "步4"): the Vivliostyle CLI
// export line that used to live in exportDraftPaperPdf below (execFileSync +
// mkdtempSync + copyFileSync + a scratch tempdir under `exportDir`) is gone —
// exportDraftPaperPdf now consumes getDraftPaperPagination's in-memory
// pdfBytes directly (see that function's own doc comment). readFileSync
// stays; it is still used by inlineFigureImages below.
import { existsSync, readFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { buildPrintHtml } from '../print-renderer.mjs'
import { buildAnswerOnlyHtml, buildAssembledAnswerOnlyHtml } from '../answer-renderer.mjs'
import { PAPER_PDF_EDITIONS, PAPER_PDF_PRODUCTS, requirePaperPdfEdition } from '../../shared/paperPdfProducts.mjs'
import { canonicalSourceConsumptionForGroup } from '../paper-canonical/consumerRuntime.mjs'
import { projectCanonicalConsumerGroup, selectedFamilyContractIdForGroup } from '../../shared/paper-canonical/consumerProjection.mjs'
import { readSourceReferencePublication } from '../paper-import/sourceReferencePublication.mjs'
import { frozenProductInventory, frozenProductLabel } from '../paper-import/pdfProductSet.mjs'
import { frozenProductResult, loadStoredProducts } from '../paper-import/frozenProducts.mjs'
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
import { renderPaginatedPaper } from './paginationRenderer.mjs'
import { STUDENT_PRODUCT_EDITIONS, studentProductPolicy, planStudentProductPdf, renderExplicitStudentProductPdf } from './studentProductPdf.mjs'
import {
  fixedPageLayoutPolicy,
  planFixedPagePdf,
  planLongPaperPdf,
  renderExplicitFixedPagePdf,
} from './fixedPagePdfPlanner.mjs'
import {
  FIXED_PAGINATION_EDITIONS,
  loadBoundPaperPaginationPlan,
  paginationPlanEdition,
  paginationSlotBindings,
} from '../paper-import/paginationPlan.mjs'
import { ownsCompletePaperOpening } from '../../shared/paper-canonical/listeningPresentation.mjs'
import { applyPaginationDomContract } from './paginationDomContract.mjs'
import { proposeReorder } from './reorderSuggestion.mjs'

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
// pagination / reorder-suggestion routes returned for this throw before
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
// Fields included are the plan.md step2 "布局编辑" set (item identity/order/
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
    items: draftPaper.items.map((item) => ({
      id: item.id,
      groupId: item.groupId,
      orderIndex: item.orderIndex,
      pageBreakBefore: item.pageBreakBefore,
    })),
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
export function derivePageBreakSuggestions(paginatedHtml, { itemsByGroupId, printForm } = {}) {
  if (typeof paginatedHtml !== 'string' || !paginatedHtml) return []
  const spans = extractGroupPageSpans(paginatedHtml)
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
export function createDraftPaperStore({
  getPrintReadyByGroupId,
  getQuestionGroupDetail,
  groupTypeLabels,
  isGroupPrintReady,
  openDatabase,
  openUserDatabase,
  paperAssetsDir,
  resolveCanonicalConsumption = null,
  loadCanonicalConsumption = null,
  selectQuestionGroupCards,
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

  // reorder-suggest (plan.md 施工契约 1 "proposeReorder(...) 编排"): a SEPARATE
  // LRU from draftPaginationCache above — different value shape (a
  // `{ order, move, brokenGroupId } | null` verdict, not paginatedHtml/pdfBytes)
  // and a different key (includes printForm — draftPaginationCache deliberately
  // excludes it, plan.md 裁点2, because printForm never changes the render;
  // this cache's verdict DOES depend on printForm, since evaluateCandidateOrder
  // dry-runs derivePageBreakSuggestions under the current print form). Keyed by
  // `${draftPaperId}::${printForm}::${分页签名}` (plan.md) so any layout edit
  // (which already changes draftPaperPaginationSignature) or a print-form
  // toggle invalidates it — same bounded-to-8 LRU shape as draftPaginationCache.
  const REORDER_SUGGESTION_CACHE_MAX_ENTRIES = 8
  const reorderSuggestionCache = new Map()
  // pagination-determinism-diag (2026-07-16): the layout signature covers every
  // live-editable field that reaches the printed page, and renderPaginatedPaper
  // was measured byte-deterministic (8× identical, cold+warm) — but the key
  // additionally pins the ACTUAL break set the verdict was computed against, so
  // if a same-signature render ever yields different breaks (engine bump, font
  // environment change), the stale verdict self-heals by recompute instead of
  // being served forever.
  function reorderSuggestionCacheKey(draftPaperId, printForm, signature, pageBreakSuggestions) {
    const breaksHash = createHash('md5').update(JSON.stringify(pageBreakSuggestions)).digest('hex').slice(0, 12)
    return `${draftPaperId}::${printForm}::${signature}::${breaksHash}`
  }
  function reorderSuggestionCacheGet(key) {
    // has() 判存在性：null 是合法裁决（无候选可消断），必须命中缓存，
    // 否则 A4 常见路径每次调用都重跑最多 6 次 Chromium dry-run（CR MF-1）。
    if (!reorderSuggestionCache.has(key)) return undefined
    const entry = reorderSuggestionCache.get(key)
    reorderSuggestionCache.delete(key)
    reorderSuggestionCache.set(key, entry)
    return entry
  }
  function reorderSuggestionCacheSet(key, entry) {
    reorderSuggestionCache.delete(key)
    reorderSuggestionCache.set(key, entry)
    while (reorderSuggestionCache.size > REORDER_SUGGESTION_CACHE_MAX_ENTRIES) {
      const oldestKey = reorderSuggestionCache.keys().next().value
      reorderSuggestionCache.delete(oldestKey)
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
  // once per process after the column is confirmed present.
  let studentLabelColumnReady = false
  function ensureStudentLabelColumn(userDb) {
    if (studentLabelColumnReady) return
    const hasStudentLabelColumn = (db) =>
      db.prepare('PRAGMA table_info(draft_papers)').all().some((row) => row.name === 'student_label')
    if (hasStudentLabelColumn(userDb)) {
      studentLabelColumnReady = true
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
    studentLabelColumnReady = true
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
      printFormColumnReady = true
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
    printFormColumnReady = true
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

  function buildDraftPaperBlocks(items) {
    const blocks = []
    let previousType = ''
    let sectionIndex = 0
    for (const [index, item] of items.entries()) {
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

  function buildDraftPaperExportInput(draftPaper, { versionType = 'student', printStyle = 'exam', questionNumberStart = 1 } = {}) {
    return {
      title: draftPaper.title || '未命名英语练习卷',
      versionType: versionType === 'teacher' ? 'teacher' : 'student',
      printStyle: printStyle === 'handout' ? 'handout' : 'exam',
      questionNumberStart: Number.isInteger(Number(questionNumberStart)) && Number(questionNumberStart) >= 1 ? Number(questionNumberStart) : 1,
      items: draftPaper.items
        .filter((item) => !item.groupMissing)
        .map((item) => ({
          questionGroupId: item.groupId,
          sourcePaperId: item.sourcePaperId,
          score: Number(item.questionGroup?.defaultScore || 0),
          sectionTitle: '',
          note: '',
        })),
      blocks: buildDraftPaperBlocks(draftPaper.items),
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

  function resolveDraftExportItems(input, teacherConsumption = null) {
    return input.items.map((item) => {
      // getQuestionGroupDetail currently returns a fresh object. Teacher
      // Analysis below mutates its question explanations, so a future cache
      // must add a clone at this boundary.
      const detail = resolveBoundTeacherDetail(item.questionGroupId, teacherConsumption, item.sourcePaperId)
        || getQuestionGroupDetail(item.questionGroupId)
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
    if (!draftPaper.items.length) return ''
    const input = buildDraftPaperExportInput(draftPaper, { questionNumberStart: draftPaper.questionNumberStart ?? 1, ...exportOptions })
    if (!input.items.length) return ''
    const hasBoundConsumption = Object.hasOwn(exportOptions, 'canonicalConsumption')
    const resolvedExportItems = input.versionType === 'teacher'
      ? resolveDraftExportItems(input, exportOptions.canonicalConsumption)
      : (exportOptions.exportItems ?? resolveDraftExportItems(input))
    const exportItems = resolvedExportItems.filter((item) =>
      exportOptions.includeListening !== false || item.detail.groupType !== 'listening')
    if (!exportItems.length) return ''
    const canonicalConsumption =
      hasBoundConsumption
        ? exportOptions.canonicalConsumption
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
    const grammarFillChrome = loadCanonicalGrammarFillPrintChrome({
      exportItems,
      canonicalConsumption,
      paperAssetsDir,
      versionType: input.versionType,
    })
    const canonicalPageBreakAfterGroupIds =
      Array.isArray(canonicalConsumption?.visibleStructure)
        ? loadCanonicalPageBreakAfterGroupIds(
            exportItems,
            canonicalConsumption,
          )
        : new Set()
    const canonicalBlocks = buildCanonicalVisibleBlocks(
      exportItems,
      canonicalConsumption,
      canonicalPageBreakAfterGroupIds,
    )
    const blocks = canonicalBlocks || input.blocks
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
    })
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
    const html = buildDraftPrintHtml(draftPaper, { ...exportOptions, imageMode: 'file', images })
    if (!html || images.length === 0) return html
    return inlineFigureImages(html, images)
  }

  function rowToDraftPaperSummary(row, itemRows = []) {
    return {
      id: row.id,
      title: row.title,
      subject: row.subject,
      status: row.status,
      isCurrent: Number(row.current_marker || 0) === 1,
      itemCount: itemRows.length,
      totalQuestions: itemRows.reduce((sum, item) => sum + Number(item.questionGroup?.questionCount || 0), 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastPrintedAt: row.last_printed_at || null,
      // draft-student-field (E4): owner-facing "whose one-on-one session is this
      // draft for" metadata. Free text, nullable, never joins into print/export
      // (buildDraftPaperExportInput below never reads it) — see plan.md's hard
      // boundary: this field must never render onto the paper face.
      studentLabel: row.student_label || null,
      // print-form (plan.md Must Do 1): 'a4' | 'a3', NULL (pre-migration rows,
      // or a row inserted before this cut's default logic ever ran) reads as 'a4'.
      printForm: normalizePrintForm(row.print_form),
    }
  }

  // Orphan tolerance (ADR-0011 / plan.md decision 4): a draft item whose question group
  // has disappeared from the bank (e.g. a bank-file replacement dropped it) is returned
  // with groupMissing: true and a null questionGroup, instead of crashing. This is the
  // single point where orphaned items are detected; print/export filtering downstream
  // (buildDraftPaperExportInput / buildDraftPaperBlocks) relies on this flag.
  // Perf cut (docs/cuts/add-to-draft-feel/plan.md): this used to call
  // selectQuestionGroupCards(...WHERE id = ?...) + isGroupPrintReady(...) once
  // PER ROW — each call re-scans the full paper-asset directory (34 dirs,
  // ~11MB JSON) from scratch, so an N-item draft did 2N full scans. Batched to
  // one selectQuestionGroupCards(...WHERE id IN (...)...) call + one
  // getPrintReadyByGroupId call for the whole draft (2 scans total, regardless
  // of N). Per-row judgment semantics are unchanged — only the fetch shape
  // changed from N+1 to batch.
  function getDraftPaperItems({ userDb, bankDb }, draftPaperId) {
    const rows = userDb
      .prepare(
        `
        SELECT id, draft_paper_id, group_id, source_paper_id, order_index, page_break_before, created_at, updated_at
        FROM draft_paper_items
        WHERE draft_paper_id = ?
        ORDER BY order_index ASC, created_at ASC
        `,
      )
      .all(draftPaperId)

    if (rows.some(row => paperHidden(row.source_paper_id) || groupHidden(row.group_id))) throw publicationNotFound()
    if (rows.length === 0) return []

    const groupIds = Array.from(new Set(rows.map((row) => row.group_id)))
    const placeholders = groupIds.map(() => '?').join(', ')
    const cardByGroupId = new Map(
      selectQuestionGroupCards(bankDb, `WHERE id IN (${placeholders})`, groupIds).map((card) => [card.id, card]),
    )
    const printReadyByGroupId = getPrintReadyByGroupId
      ? getPrintReadyByGroupId(bankDb, groupIds)
      : new Map(groupIds.map((groupId) => [groupId, isGroupPrintReady(bankDb, groupId)]))

    return rows.map((row) => {
      const questionGroup = cardByGroupId.get(row.group_id) || null
      const groupMissing = !questionGroup
      const printReady = groupMissing
        ? { ok: false, reason: '题组不存在' }
        : printReadyByGroupId.get(row.group_id) || { ok: false, reason: '题组不存在' }
      return {
        id: row.id,
        draftPaperId: row.draft_paper_id,
        groupId: row.group_id,
        sourcePaperId: row.source_paper_id || '',
        orderIndex: Number(row.order_index || 0),
        pageBreakBefore: Number(row.page_break_before || 0) === 1,
        printReady: printReady.ok,
        printUnavailableReason: printReady.reason,
        questionGroup,
        groupMissing,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }
    })
  }

  function getDraftPaper({ userDb, bankDb }, userId, draftPaperId, { includePrintHtml = true, versionType = 'student' } = {}) {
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
    // print-form (plan.md Must Do 2): the word-count heuristic that used to live
    // here (buildPageBreakSuggestions) is retired — pageBreakSuggestions is no
    // longer part of the draft GET response (it had zero front-end consumers;
    // see plan.md 侦察事实). The real, pagination-derived replacement is computed
    // in getDraftPaperPagination below, from the actual rendered page layout.
    const draftPaper = {
      ...rowToDraftPaperSummary(row, items),
      items,
    }
    return {
      ...draftPaper,
      printHtml: includePrintHtml && items.length > 0 ? buildDraftPrintHtml(draftPaper, { versionType }) : '',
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
      return rows.map((row) => rowToDraftPaperSummary(row, getDraftPaperItems({ userDb, bankDb }, row.id)))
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
      return current ? getDraftPaper({ userDb, bankDb }, userId, current.id) : null
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  function sourcePaperIdFromCard(card) {
    return [card?.year, card?.region, card?.paperName].filter(Boolean).join('__')
  }

  function normalizeDraftItemOrder(userDb, draftPaperId) {
    const rows = userDb
      .prepare('SELECT id FROM draft_paper_items WHERE draft_paper_id = ? ORDER BY order_index ASC, created_at ASC')
      .all(draftPaperId)
    const update = userDb.prepare('UPDATE draft_paper_items SET order_index = ?, updated_at = datetime(\'now\') WHERE id = ?')
    rows.forEach((row, index) => update.run(index + 1, row.id))
  }

  // Canonical Paper is the only active source for printable families. Resolve
  // the whole prospective draft before its first write so an unavailable,
  // corrupt, wrong-family, or legacy-only group cannot leave a draft mutation
  // behind when the public route rejects it.
  function assertCanonicalProspectiveDraft(userDb, draftPaperId, {
    addGroupId = null,
    removeItemId = null,
  } = {}) {
    if (!resolveCanonicalConsumption) return
    const existingItems = draftPaperId
      ? userDb
        .prepare('SELECT id, group_id FROM draft_paper_items WHERE draft_paper_id = ? ORDER BY order_index ASC, created_at ASC')
        .all(draftPaperId)
      : []
    const groupIds = existingItems
      .filter((item) => item.id !== removeItemId)
      .map((item) => item.group_id)
    if (addGroupId) groupIds.push(addGroupId)
    const items = groupIds.map((candidateGroupId) => {
      if (groupHidden(candidateGroupId)) throw publicationNotFound()
      const detail = getQuestionGroupDetail(candidateGroupId)
      if (!detail) throw new Error(`questionGroupId not found: ${candidateGroupId}`)
      return { detail }
    })
    resolveCanonicalConsumption({ consumerId: 'print_pdf', items })
  }

  // Write-side guard preserved (plan.md decision 8): adding a group that no longer
  // exists in the bank still throws. Orphan tolerance only applies to the read side
  // (a group already in a draft that later disappears from the bank).
  //
  // M0-4 (plan.md decision 3, "子表规则"): draft_paper_items has no user_id column, so
  // this is the entry point that must hit draft_papers on (id, user_id) BEFORE touching
  // draft_paper_items — previously this function trusted draftPaperId with no ownership
  // check at all. An unmatched (id, user_id) is treated the same as "draft not found".
  function addGroupToDraftPaper({ userDb, bankDb }, userId, draftPaperId, groupId, { insertIndex = null, pageBreakBefore = false } = {}) {
    requireUserId(userId)
    const ownedDraft = userDb
      .prepare("SELECT id FROM draft_papers WHERE id = ? AND user_id = ? AND status = 'active'")
      .get(draftPaperId, userId)
    if (!ownedDraft) throw new Error('Draft paper not found')
    if (groupHidden(groupId)) throw publicationNotFound()
    const [card] = selectQuestionGroupCards(bankDb, 'WHERE id = ?', [groupId])
    if (!card) throw new Error(`questionGroupId not found: ${groupId}`)
    const ready = isGroupPrintReady(bankDb, groupId)
    if (!ready.ok) throw new Error(ready.reason || '题组暂不可打印')
    const existing = userDb
      .prepare('SELECT id FROM draft_paper_items WHERE draft_paper_id = ? AND group_id = ?')
      .get(draftPaperId, groupId)
    if (existing) return existing.id
    assertCanonicalProspectiveDraft(userDb, draftPaperId, { addGroupId: groupId })
    const count = userDb
      .prepare('SELECT COUNT(*) AS count FROM draft_paper_items WHERE draft_paper_id = ?')
      .get(draftPaperId)?.count || 0
    // Owner 2026-11-14（走查 find-compose-export 第四节第 3 条）：新加入的题组
    // 排在最后，和老师点的先后一致。此前不带位置的加入（默认 null）因
    // Number(null) === 0 被当成「插到第 0 位」，新题组总排最上面。只有调用方
    // 明确给出的位置（换篇/撤销）才插队，其余一律追加到末尾。
    const hasInsertIndex = insertIndex !== null && insertIndex !== undefined && insertIndex !== ''
    const targetIndex = hasInsertIndex && Number.isInteger(Number(insertIndex)) && Number(insertIndex) >= 0
      ? Math.min(Number(insertIndex), Number(count))
      : Number(count)
    userDb.prepare(
      `
      UPDATE draft_paper_items
      SET order_index = order_index + 1, updated_at = datetime('now')
      WHERE draft_paper_id = ? AND order_index > ?
      `,
    ).run(draftPaperId, targetIndex)
    const itemId = `draft-item-${randomUUID()}`
    userDb.prepare(
      `
      INSERT INTO draft_paper_items (id, draft_paper_id, group_id, source_paper_id, order_index, page_break_before)
      VALUES (?, ?, ?, ?, ?, ?)
      `,
    ).run(itemId, draftPaperId, groupId, sourcePaperIdFromCard(card), targetIndex + 1, pageBreakBefore ? 1 : 0)
    touchDraftPaper(userDb, userId, draftPaperId)
    normalizeDraftItemOrder(userDb, draftPaperId)
    return itemId
  }

  // Render before COMMIT so a rejected response cannot persist a broken draft.
  function addGroupToCurrentDraftPaper(userId, groupId) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    try {
      let current = getCurrentDraftPaperRow(userDb, userId)
      // `createDraftPaper` may add old-shape SQLite columns. Reject a raw
      // active-family input before that transaction begins, so a rollback
      // cannot leave its schema-presence cache out of sync with the database.
      if (!current) assertCanonicalProspectiveDraft(userDb, null, { addGroupId: groupId })
      userDb.exec('BEGIN')
      try {
        current = getCurrentDraftPaperRow(userDb, userId)
        if (!current) {
          createDraftPaper({ userDb, bankDb }, userId)
          current = getCurrentDraftPaperRow(userDb, userId)
        }
        addGroupToDraftPaper({ userDb, bankDb }, userId, current.id, groupId)
        markCurrentDraftPaper(userDb, userId, current.id)
        const draftPaper = getDraftPaper({ userDb, bankDb }, userId, current.id)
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

  function updateDraftPaper(userId, draftPaperId, input) {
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
        assertCanonicalProspectiveDraft(userDb, draftPaperId)
        const existing = getDraftPaper({ userDb, bankDb }, userId, draftPaperId, { includePrintHtml: false })
        if (!existing) throw new Error('Draft paper not found')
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
          const knownItems = new Set(
            userDb.prepare('SELECT id FROM draft_paper_items WHERE draft_paper_id = ?').all(draftPaperId).map((row) => row.id),
          )
          const updateItem = userDb.prepare(
            `
            UPDATE draft_paper_items
            SET order_index = ?, page_break_before = ?, updated_at = datetime('now')
            WHERE id = ? AND draft_paper_id = ?
            `,
          )
          input.items.forEach((item, index) => {
            if (!knownItems.has(item.id)) return
            updateItem.run(index + 1, item.pageBreakBefore ? 1 : 0, item.id, draftPaperId)
          })
          normalizeDraftItemOrder(userDb, draftPaperId)
          touchDraftPaper(userDb, userId, draftPaperId)
        }
        markCurrentDraftPaper(userDb, userId, draftPaperId)
        userDb.exec('COMMIT')
      } catch (error) {
        userDb.exec('ROLLBACK')
        throw error
      }
      // Post-COMMIT render call moved outside the try/catch above — see the
      // doc comment on addGroupToCurrentDraftPaper for why (no rollback
      // attempted after a successful commit, no swallowed render error).
      return getDraftPaper({ userDb, bankDb }, userId, draftPaperId)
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
        assertCanonicalProspectiveDraft(userDb, draftPaperId)
        if (Object.prototype.hasOwnProperty.call(input, 'pageBreakBefore')) {
          userDb.prepare(
            'UPDATE draft_paper_items SET page_break_before = ?, updated_at = datetime(\'now\') WHERE id = ? AND draft_paper_id = ?',
          ).run(input.pageBreakBefore ? 1 : 0, itemId, draftPaperId)
        }
        touchDraftPaper(userDb, userId, draftPaperId)
        markCurrentDraftPaper(userDb, userId, draftPaperId)
        userDb.exec('COMMIT')
      } catch (error) {
        userDb.exec('ROLLBACK')
        throw error
      }
      // Post-COMMIT render call moved outside the try/catch above — see the
      // doc comment on addGroupToCurrentDraftPaper for why (no rollback
      // attempted after a successful commit, no swallowed render error).
      return getDraftPaper({ userDb, bankDb }, userId, draftPaperId)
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
    let row
    try {
      userDb.exec('BEGIN')
      try {
        const ownedDraft = userDb
          .prepare("SELECT id FROM draft_papers WHERE id = ? AND user_id = ? AND status = 'active'")
          .get(draftPaperId, userId)
        if (!ownedDraft) throw new Error('Draft paper not found')
        row = userDb
          .prepare(
            `
            SELECT *
            FROM draft_paper_items
            WHERE id = ? AND draft_paper_id = ?
            `,
          )
          .get(itemId, draftPaperId)
        if (!row) throw new Error('Draft item not found')
        assertCanonicalProspectiveDraft(userDb, draftPaperId, {
          removeItemId: itemId,
        })
        userDb.prepare('DELETE FROM draft_paper_items WHERE id = ? AND draft_paper_id = ?').run(itemId, draftPaperId)
        normalizeDraftItemOrder(userDb, draftPaperId)
        touchDraftPaper(userDb, userId, draftPaperId)
        markCurrentDraftPaper(userDb, userId, draftPaperId)
        userDb.exec('COMMIT')
      } catch (error) {
        userDb.exec('ROLLBACK')
        throw error
      }
      // Post-COMMIT render call moved outside the try/catch above — see the
      // doc comment on addGroupToCurrentDraftPaper for why (no rollback
      // attempted after a successful commit, no swallowed render error).
      return {
        draftPaper: getDraftPaper({ userDb, bankDb }, userId, draftPaperId),
        removed: {
          itemId: row.id,
          groupId: row.group_id,
          orderIndex: Number(row.order_index || 1),
          pageBreakBefore: Number(row.page_break_before || 0) === 1,
        },
      }
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  function restoreDraftPaperItem(userId, draftPaperId, input) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: false })
    const bankDb = openDatabase()
    try {
      userDb.exec('BEGIN')
      try {
        const groupId = String(input.groupId || '').trim()
        if (!groupId) throw new Error('groupId is required')
        const insertIndex = Number.isInteger(Number(input.orderIndex)) ? Number(input.orderIndex) - 1 : null
        addGroupToDraftPaper({ userDb, bankDb }, userId, draftPaperId, groupId, {
          insertIndex,
          pageBreakBefore: input.pageBreakBefore === true,
        })
        markCurrentDraftPaper(userDb, userId, draftPaperId)
        userDb.exec('COMMIT')
      } catch (error) {
        userDb.exec('ROLLBACK')
        throw error
      }
      // Post-COMMIT render call moved outside the try/catch above — see the
      // doc comment on addGroupToCurrentDraftPaper for why (no rollback
      // attempted after a successful commit, no swallowed render error).
      return getDraftPaper({ userDb, bankDb }, userId, draftPaperId)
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
      // ROLLBACK-after-COMMIT fix (draft-numbering-style, same pattern as
      // d51eab2's fix to this file's five sibling functions): both
      // post-COMMIT getDraftPaper calls below (which re-render print HTML,
      // and can throw — e.g. the print-renderer consistency assertion) must
      // sit OUTSIDE the BEGIN/COMMIT try-block, or a render failure there
      // would be caught by this try-block's own catch and attempt a SECOND
      // ROLLBACK on an already-committed transaction ("cannot rollback - no
      // transaction is active"), masking the real error. `outcome` captures
      // which branch committed so the deferred getDraftPaper call can run
      // against the right draft id with the right counts.
      let outcome
      userDb.exec('BEGIN')
      try {
        let current = getCurrentDraftPaperRow(userDb, userId)
        if (current) {
          userDb.exec('COMMIT')
          outcome = { draftPaperId: current.id, migratedCount: 0, skippedCount: groupIds.length }
        } else {
          const draft = createDraftPaper({ userDb, bankDb }, userId)
          let migratedCount = 0
          let skippedCount = 0
          for (const groupId of groupIds) {
            try {
              addGroupToDraftPaper({ userDb, bankDb }, userId, draft.id, groupId)
              migratedCount += 1
            } catch {
              skippedCount += 1
            }
          }
          userDb.exec('COMMIT')
          outcome = { draftPaperId: draft.id, migratedCount, skippedCount }
        }
      } catch (error) {
        userDb.exec('ROLLBACK')
        throw error
      }
      return {
        draftPaper: getDraftPaper({ userDb, bankDb }, userId, outcome.draftPaperId),
        migratedCount: outcome.migratedCount,
        skippedCount: outcome.skippedCount,
      }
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
  async function exportDraftPaperPdf(userId, draftPaperId, { edition = null, versionType = 'student', pageLayout = 'natural' } = {}) {
    requireUserId(userId)
    const normalizedVersionType = versionType === 'teacher' ? 'teacher' : 'student'
    if (pageLayout !== 'natural' && !FIXED_PAGINATION_EDITIONS.includes(pageLayout)) throw new Error('pageLayout is invalid')
    if (pageLayout !== 'natural' && normalizedVersionType !== 'student') throw new Error('友好定页导出仅支持学生卷')
    let pagination
    if (edition !== null) {
      pagination = await getDraftPaperProductPagination(userId, draftPaperId, edition)
    } else if (pageLayout === 'natural') {
      pagination = await getDraftPaperPagination(userId, draftPaperId, { versionType: normalizedVersionType })
    } else {
      const userDb = openUserDatabase({ readOnly: false })
      const bankDb = openDatabase()
      try {
        const draftPaper = getDraftPaper({ userDb, bankDb }, userId, draftPaperId, { includePrintHtml: false })
        if (!draftPaper?.items.length) throw new Error(draftPaper ? '请先添加题组' : 'Draft paper not found')
        const listeningCount = draftPaper.items.filter((item) => !item.groupMissing && item.questionGroup?.groupType === 'listening').length
        const canonicalConsumption = resolveDraftCanonicalConsumption(draftPaper)
        const sourceHasListening = canonicalConsumption?.selections?.some((selection) =>
          selection.mode === 'canonical' && selection.familyContractId === 'listening' && selection.groupIds?.length === 2) ?? false
        const product = STUDENT_PRODUCT_EDITIONS.includes(pageLayout)
        const { includeListening, targetPages, omitCover } = (product ? studentProductPolicy : fixedPageLayoutPolicy)(pageLayout, listeningCount, sourceHasListening)
        const renderedGroupIds = draftPaper.items
          .filter((item) => includeListening || item.questionGroup?.groupType !== 'listening')
          .map((item) => item.groupId)
        if (draftPaper.items.some((item) => item.groupMissing)
          || !ownsCompletePaperOpening(canonicalConsumption, draftPaper.items.map((item) => item.groupId))
          || !ownsCompletePaperOpening(canonicalConsumption, renderedGroupIds)) {
          throw new Error('定页版需要按原顺序排列的同源完整试卷；部分题组或混编练习请使用普通 PDF 导出')
        }
        const html = buildDraftPaginationPrintHtml(draftPaper, { versionType: 'student', includeListening, canonicalConsumption })
        const slotBindings = paginationSlotBindings(canonicalConsumption)
        const versionDir = path.join(
          paperAssetsDir,
          canonicalConsumption.paperId,
          'versions',
          `v${canonicalConsumption.sourceAssetVersion}`,
        )
        const loadedPlan = loadBoundPaperPaginationPlan(versionDir, {
          paperId: canonicalConsumption.paperId,
          sourceAssetVersion: canonicalConsumption.sourceAssetVersion,
          sourceDigest: canonicalConsumption.sourceAssetDigest,
          slotBindings,
          sourceHasListening,
        })
        const explicit = paginationPlanEdition(loadedPlan?.plan, pageLayout, slotBindings)
        const fixed = explicit
          ? await (product ? renderExplicitStudentProductPdf : renderExplicitFixedPagePdf)(html, { ...explicit, render: renderPaginatedPaper })
          : await (product ? planStudentProductPdf : pageLayout === 'long10' || pageLayout === 'long12' ? planLongPaperPdf : planFixedPagePdf)(html, {
            targetPages, omitCover, edition: pageLayout, render: renderPaginatedPaper,
          })
        pagination = { ...fixed, draftPaper, reused: false }
      } finally {
        userDb.close()
        bankDb.close()
      }
    }
    const draftPaper = pagination.draftPaper
    const safeTitle = String(draftPaper.title || '英语草稿卷').replace(/[\\/:*?"<>|]/g, '-')
    const versionLabel = normalizedVersionType === 'teacher' ? '教师卷' : '学生卷'
    const layoutLabel = pageLayout === 'natural' ? ''
      : STUDENT_PRODUCT_EDITIONS.includes(pageLayout)
        ? `-${pageLayout === 'economy8' ? '省纸版' : pageLayout === 'largeComplete' ? '大字完整版' : '大字无听力版'}-${pagination.fontSizePt === 12 ? '小四' : '五号'}-${pagination.pageCount}页`
        : pageLayout === 'friendly10' ? '-10页含听力'
        : pageLayout === 'friendly8' ? '-8页无听力'
          : `-长卷${pageLayout === 'long12' ? '含听力' : '无听力'}-实${pagination.pageCount}页`
    const fileName = edition === null ? `${safeTitle}-${versionLabel}${layoutLabel}.pdf`
      : `${safeTitle}-${PAPER_PDF_PRODUCTS[edition]}.pdf`
    // last_printed_at only ever bumps on an actual export (never on a bare preview
    // fetch) — kept as its own short-lived userDb connection here rather than folded
    // into getDraftPaperPagination, which the preview route also calls and which
    // must NOT bump this column.
    const userDb = openUserDatabase({ readOnly: false })
    try {
      userDb.prepare('UPDATE draft_papers SET last_printed_at = datetime(\'now\'), updated_at = datetime(\'now\') WHERE id = ? AND user_id = ?').run(draftPaperId, userId)
    } finally {
      userDb.close()
    }
    return { body: pagination.pdfBytes, fileName, outputPath: '', draftPaper, reusedRecent: pagination.reused === true,
      sourcePublications: pagination.sourcePublications,
      fontSizePt: pagination.fontSizePt,
      crossingGroupCount: pagination.crossingGroupIds?.length ?? 0,
      splitOptionBankCount: pagination.splitOptionBankCount ?? 0 }
  }

  // Current product preview, download and My Space reuse the same exact render.
  // The older pagination API remains an internal composition/historical seam.
  async function getDraftPaperProductPagination(userId, draftPaperId, edition) {
    requireUserId(userId)
    requirePaperPdfEdition(edition)
    const userDb = openUserDatabase({ readOnly: true })
    const bankDb = openDatabase({ readOnly: true })
    try {
      const draftPaper = getDraftPaper({ userDb, bankDb }, userId, draftPaperId, { includePrintHtml: false })
      if (!draftPaper) throw new Error('Draft paper not found')
      return await renderPaperProduct(draftPaper, bankDb, edition)
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  // Published products are immutable reviewed bytes, never a render-on-download.
  // Assemblies below still render because teachers can change their selection.
  async function getPublishedPaperProducts(paperId, expectedPublicationDigest, edition) {
    if (!/^sha256:[a-f0-9]{64}$/.test(expectedPublicationDigest || '')) throw new Error('缺少精确试卷版本')
    requireReadablePublication(paperId)
    const db = openDatabase({ readOnly: true })
    try {
      const version = db.prepare(`SELECT v.asset_version FROM canonical_paper_publications AS c
        JOIN paper_asset_versions AS v ON v.paper_id = c.paper_id AND c.version_name = 'v' || v.asset_version
        WHERE c.paper_id = ? AND c.publication_digest = ? AND v.status = 'published'`).get(paperId, expectedPublicationDigest)
      if (!version) throw new Error('此试卷版本尚未发布')
      requireReadablePublication(paperId, `v${version.asset_version}`)
      return await loadStoredProducts({ db, edition, consumption: {
        paperId, sourceAssetVersion: version.asset_version, publicationDigest: expectedPublicationDigest,
      } })
    } finally {
      db.close()
    }
  }
  async function getPublishedPaperProduct(paperId, edition, expectedPublicationDigest) {
    frozenProductLabel(edition)
    return frozenProductResult(await getPublishedPaperProducts(paperId, expectedPublicationDigest, edition), edition)
  }
  async function getPublishedPaperProductInventory(paperId, expectedPublicationDigest) {
    const { manifest } = await getPublishedPaperProducts(paperId, expectedPublicationDigest)
    return { paperId, publicationDigest: expectedPublicationDigest,
      ...frozenProductInventory(manifest.files) }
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
    const draftPaper = { id: `assembly:${createHash('sha256').update(JSON.stringify(input)).digest('hex')}`,
      title: input.title.trim(), printForm: 'a4', questionNumberStart: input.questionNumberStart ?? 1,
      items: ids.map((groupId, index) => {
        if (groupHidden(groupId)) throw publicationNotFound()
        const questionGroup = getQuestionGroupDetail(groupId)
        if (!questionGroup) throw new Error(`questionGroupId not found: ${groupId}`)
        return { id: `assembly-item:${index}`, groupId, questionGroup, orderIndex: index + 1,
          pageBreakBefore: false, sourcePaperId: questionGroup.paperId, groupMissing: false }
      }) }
    if (!Number.isSafeInteger(draftPaper.questionNumberStart) || draftPaper.questionNumberStart < 1) throw new Error('起始题号必须是正整数')
    const bankDb = openDatabase({ readOnly: true })
    try {
      return await renderPaperProduct(draftPaper, bankDb, input.edition, { exactConsumption })
    } finally {
      bankDb.close()
    }
  }

  // The checks each PDF product can decide before any render. renderPaperProduct
  // and getDraftPaperProductAvailability both run exactly these, so the
  // workbench's 「PDF 版本」 menu shows the same verdict and message a download
  // would hit (走查卡点 4, Owner 2026-11-14). Messages are unchanged; `code`
  // only names the branch so the UI can say it in teacher words.
  function preparePaperProduct(draftPaper, bankDb, edition, { exactConsumption = null } = {}) {
      requirePaperPdfEdition(edition)
      if (!draftPaper.items.length) throw Object.assign(new Error('请先添加题组'), { code: 'PRODUCT_EMPTY' })
      if (draftPaper.items.some(item => item.groupMissing)) {
        throw Object.assign(new Error('选中的题组已缺失，不能生成不完整产品'), { code: 'PRODUCT_GROUP_MISSING' })
      }
      const allExportItems = resolveDraftExportItems(buildDraftPaperExportInput(draftPaper))
      const canonicalConsumption = exactConsumption || resolveDraftCanonicalConsumption(draftPaper, allExportItems)
      if (!canonicalConsumption) throw Object.assign(new Error('选中的题组没有完整 Canonical 来源'), { code: 'PRODUCT_NO_CANONICAL' })
      const sourceByPaper = new Map()
      const exportItems = allExportItems.filter(({ detail }) => edition === 'answerOnly' || edition === 'largeComplete'
        || detail.groupType !== 'listening')
      if (!exportItems.length) throw Object.assign(new Error('此产品没有可导出的题组'), { code: 'PRODUCT_ONLY_LISTENING' })
      const selected = draftPaper.items.filter(item => exportItems.some(({ detail }) => detail.id === item.groupId))
      if (edition === 'answerOnly') {
        for (const item of exportItems) {
          const source = canonicalSourceConsumptionForGroup(canonicalConsumption, item.detail.id)
          if (!sourceByPaper.has(source.paperId)) sourceByPaper.set(source.paperId,
            readSourceReferencePublication({ db: bankDb, paperAssetsDir, consumption: source }))
        }
      } else {
        const listening = exportItems.filter(({ detail }) => detail.groupType === 'listening')
        studentProductPolicy(edition, listening.length)
        if (edition === 'largeComplete' && new Set(listening.map(item =>
          canonicalSourceConsumptionForGroup(canonicalConsumption, item.detail.id).paperId)).size !== 1) {
          throw Object.assign(new Error('大字完整版需要同一源卷完整的两个听力题组'), { code: 'LISTENING_PAIR_SAME_SOURCE' })
        }
      }
      return { canonicalConsumption, selected, exportItems, sourceByPaper }
  }

  // answerOnly's HTML is string assembly (no Chromium), and its per-group answer
  // source check lives in the answer renderer, so availability builds it too.
  function buildAnswerOnlyProductHtml(draftPaper, { canonicalConsumption, selected, exportItems, sourceByPaper }) {
        const paperName = draftPaper.title || '未命名英语练习卷'
        const fullSource = sourceByPaper.size === 1 ? [...sourceByPaper.values()][0] : null
        const sourceGroupCount = fullSource ? fullSource.materialization.groups.length
          + (fullSource.materialization.listening.state === 'captured' ? 2 : 0) : 0
        const wholePaper = (draftPaper.questionNumberStart ?? 1) === 1
          && selected.length === sourceGroupCount
          && ownsCompletePaperOpening(canonicalConsumption, selected.map(item => item.groupId))
        return wholePaper && fullSource
          ? buildAnswerOnlyHtml({ ...fullSource, paperName })
          : buildAssembledAnswerOnlyHtml({ paperName, questionNumberStart: draftPaper.questionNumberStart ?? 1,
            items: exportItems.map(item => {
              const consumption = canonicalSourceConsumptionForGroup(canonicalConsumption, item.detail.id)
              return { detail: item.detail, source: sourceByPaper.get(item.detail.paperId),
                canonicalGroup: item.detail.groupType === 'listening' ? projectCanonicalConsumerGroup({ consumption,
                  groupId: item.detail.id, familyContractId: selectedFamilyContractIdForGroup({ consumption, groupId: item.detail.id }) }) : null }
            }) })
  }

  // Read-only verdict for every product of one draft, without rendering. Layout
  // failures that only a render can find (no fitting candidate) are not covered.
  function getDraftPaperProductAvailability(userId, draftPaperId) {
    requireUserId(userId)
    const userDb = openUserDatabase({ readOnly: true })
    const bankDb = openDatabase({ readOnly: true })
    try {
      const draftPaper = getDraftPaper({ userDb, bankDb }, userId, draftPaperId, { includePrintHtml: false })
      if (!draftPaper) throw new Error('Draft paper not found')
      return { editions: PAPER_PDF_EDITIONS.map(edition => {
        try {
          const prepared = preparePaperProduct(draftPaper, bankDb, edition)
          if (edition === 'answerOnly') buildAnswerOnlyProductHtml(draftPaper, prepared)
          return { edition, available: true, code: null, reason: null }
        } catch (error) {
          return { edition, available: false, code: typeof error?.code === 'string' ? error.code : null,
            reason: error instanceof Error ? error.message : String(error) }
        }
      }) }
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  async function renderPaperProduct(draftPaper, bankDb, edition, { exactConsumption = null, cache = true } = {}) {
      const prepared = preparePaperProduct(draftPaper, bankDb, edition, { exactConsumption })
      const { canonicalConsumption, selected, exportItems, sourceByPaper } = prepared
      // Product membership and source identity come from the inputs to this render.
      // In particular, a no-listening edition can omit an entire source paper.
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
      const signature = draftPaperPaginationSignature(draftPaper, edition, JSON.stringify({
        canonical: consumptionSignature(canonicalConsumption),
        sourcePublications,
        references: [...sourceByPaper].map(([paperId, source]) => [paperId, source?.commitment]),
      }))
      const cacheKey = draftPaginationCacheKey(draftPaper.id, edition)
      const cached = cache ? draftPaginationCacheGet(cacheKey) : null
      const itemsByGroupId = new Map(selected.map(item => [item.groupId, item.id]))
      if (cached?.signature === signature) return { ...cached, draftPaper, reused: true,
        pageBreakSuggestions: edition === 'answerOnly' ? [] : derivePageBreakSuggestions(cached.paginatedHtml, { itemsByGroupId, printForm: draftPaper.printForm }) }
      let rendered
      if (edition === 'answerOnly') {
        rendered = await renderPaginatedPaper(buildAnswerOnlyProductHtml(draftPaper, prepared))
      } else {
        const html = buildDraftPaginationPrintHtml(draftPaper, { versionType: 'student',
          includeListening: edition === 'largeComplete', canonicalConsumption, exportItems })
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
    try {
      const draftPaper = getDraftPaper({ userDb, bankDb }, userId, draftPaperId, { includePrintHtml: false })
      if (!draftPaper) throw new Error('Draft paper not found')
      if (!draftPaper.items.length) throw new Error('请先添加题组')

      // print-form (plan.md 裁点2): itemsByGroupId is built fresh from this call's
      // own draftPaper read regardless of cache hit/miss — printForm never enters
      // the signature below, so a print-form toggle alone must never invalidate
      // (or need to invalidate) the render cache; suggestions are cheaply
      // re-derived from whatever paginatedHtml this call ends up using.
      const itemsByGroupId = new Map(
        draftPaper.items.filter((item) => !item.groupMissing).map((item) => [item.groupId, item.id]),
      )

      const canonicalConsumption = resolveDraftCanonicalConsumption(draftPaper)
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
        return { paginatedHtml: cached.paginatedHtml, pdfBytes: cached.pdfBytes, pageCount: cached.pageCount, draftPaper, pageBreakSuggestions, reused: true, consumptionSignature: resolvedConsumptionSignature }
      }

      const html = teacherHtml ?? buildDraftPaginationPrintHtml(draftPaper, renderInput)
      if (!html) throw new Error('请先添加题组')
      const rendered = await renderPaginatedPaper(html)
      // Same non-groupMissing, item-order group id list buildDraftPaperBlocks derives
      // its question_group blocks from (see buildDraftPaperBlocks above) — this is the
      // positional contract applyPaginationDomContract's header comment documents.
      const groupIds = draftPaper.items.filter((item) => !item.groupMissing).map((item) => item.groupId)
      const paginatedHtml = applyPaginationDomContract(rendered.paginatedHtml, { groupIds, pageCount: rendered.pageCount })

      draftPaginationCacheSet(cacheKey, { signature, teacherDigest, paginatedHtml, pdfBytes: rendered.pdfBytes, pageCount: rendered.pageCount })
      const pageBreakSuggestions = derivePageBreakSuggestions(paginatedHtml, { itemsByGroupId, printForm: draftPaper.printForm })
      return { paginatedHtml, pdfBytes: rendered.pdfBytes, pageCount: rendered.pageCount, draftPaper, pageBreakSuggestions, reused: false, consumptionSignature: resolvedConsumptionSignature }
    } finally {
      userDb.close()
      bankDb.close()
    }
  }

  // reorder-suggest (plan.md 施工契约 1/2): `GET /:id/reorder-suggestion`'s
  // store entry point. Deliberately reuses getDraftPaperPagination's own
  // cached pageBreakSuggestions for "当前分页(走现有缓存路径)" instead of
  // re-deriving them here — this call never triggers a second real render for
  // the CURRENT order, only (on a cache miss) for the bounded candidate set a
  // broken current order produces. Zero-breakage or a cache hit both return
  // fast with no dry-run at all.
  async function getReorderSuggestion(userId, draftPaperId, { edition = null, versionType = 'student' } = {}) {
    requireUserId(userId)
    const normalizedVersionType = versionType === 'teacher' ? 'teacher' : 'student'
    const pagination = edition ? await getDraftPaperProductPagination(userId, draftPaperId, edition)
      : await getDraftPaperPagination(userId, draftPaperId, { versionType: normalizedVersionType })
    if (!pagination.pageBreakSuggestions || pagination.pageBreakSuggestions.length === 0) {
      return { suggestion: null, reused: false }
    }
    const { draftPaper } = pagination
    const signature = draftPaperPaginationSignature(
      draftPaper,
      edition || normalizedVersionType,
      pagination.signature || pagination.consumptionSignature,
    )
    const cacheKey = reorderSuggestionCacheKey(draftPaperId, draftPaper.printForm, signature, pagination.pageBreakSuggestions)
    // reused 与分页端点同款语义（CR MF-1 的可断言面）：null 裁决同样必须命中。
    const cached = reorderSuggestionCacheGet(cacheKey)
    if (cached !== undefined) return { suggestion: cached, reused: true }

    const suggestion = await proposeReorder(draftPaper, pagination.pageBreakSuggestions, draftPaper.printForm, {
      evaluateCandidate: edition ? async candidateDraft => {
        const db = openDatabase({ readOnly: true })
        try {
          return (await renderPaperProduct(candidateDraft, db, edition, { cache: false })).pageBreakSuggestions
        } catch (error) {
          if (['PAPER_FIXED_PAGE_IMPOSSIBLE', 'PAPER_LAYOUT_OVERFLOW'].includes(error.code)) return null
          throw error
        } finally { db.close() }
      } : null,
      buildDraftPaginationPrintHtml,
      renderPaginatedPaper,
      applyPaginationDomContract,
      derivePageBreakSuggestions,
      versionType: normalizedVersionType,
    })
    reorderSuggestionCacheSet(cacheKey, suggestion)
    return { suggestion, reused: false }
  }

  return {
    addGroupToCurrentDraftPaper,
    addGroupToDraftPaper,
    buildDraftPrintHtml,
    deleteDraftPaperItem,
    exportDraftPaperPdf,
    getCurrentDraftPaperRow,
    getDraftPaper,
    getDraftPaperPagination,
    getDraftPaperProductPagination,
    getDraftPaperProductAvailability,
    getAssemblyPaperProduct,
    getPublishedPaperProduct,
    getPublishedPaperProductInventory,
    getOrCreateCurrentDraftPaper,
    getReorderSuggestion,
    listDraftPapers,
    markCurrentDraftPaper,
    migrateAssemblyBasketToDraftPaper,
    patchDraftPaperItem,
    restoreDraftPaperItem,
    updateDraftPaper,
  }
}
