import { defineRoute } from '../router/index.mjs'
import { assertSameOrigin } from '../paper-translation/csrf.mjs'
import { DRAFT_PAPER_PRODUCTS, requireDraftPaperProduct } from '../../shared/draftPaperProducts.mjs'
import { paperFontUnavailableResponse, withWebPaperFonts } from '../paper-fonts.mjs'
import { DRAFT_BATCH_MAX, derivePageBreakSuggestions, derivePageBreakSuggestionsFromSpans } from './draftPaperStore.mjs'
import { recordServerPhase, timeServerPhase, withServerTiming } from '../serverTiming.mjs'
import { transientErrorCode, transientErrorResponse } from '../renderErrors.mjs'
import { CreateRequestError, createRequestId, createdTargetId } from '../user-data/createRequests.mjs'

// draft-paper-v2: drafts no longer take a PDF edition, a page-count check or a
// layout. An old open tab still sends them; say so instead of guessing.
const STALE_DRAFT_CLIENT_MESSAGE = '页面版本已更新，请刷新页面后再试'

// 草稿卷提速第 2 步 (BUB-361): the web-font form of a reused render is kept per
// draft, so a cached preview skips rewriting the ~32 MB embedded-font HTML.
// Since BUB-368 the ?product= preview keeps its own history in the store;
// this memo serves only the historical ?versionType= path. The source string is compared by identity (the store's
// cached render), and the bound matches the store's render cache so a source
// string is not kept alive after the store has dropped it.
const WEB_FONT_HTML_MAX_ENTRIES = 8
const webFontHtmlByProduct = new Map()

function webFontsHtmlFor(key, paginatedHtml) {
  const entry = webFontHtmlByProduct.get(key)
  webFontHtmlByProduct.delete(key)
  const web = entry && entry.source === paginatedHtml ? entry.web : withWebPaperFonts(paginatedHtml)
  webFontHtmlByProduct.set(key, { source: paginatedHtml, web })
  while (webFontHtmlByProduct.size > WEB_FONT_HTML_MAX_ENTRIES) webFontHtmlByProduct.delete(webFontHtmlByProduct.keys().next().value)
  return web
}

function routeError(error) {
  return error instanceof Error ? error.message : String(error)
}

// M0-4 (docs/cuts/m0-4-user-scope/plan.md verification 2): "B uses A's draftId/itemId"
// must 404, not 400 — the store now throws the same "not found" message for both
// "genuinely does not exist" and "exists but belongs to someone else" (never leaking
// which case it is). Routes that touch an existing draft/item via mutation
// (PATCH/DELETE/restore) previously funneled every store error into a flat 400;
// this helper carves out the not-found messages into 404 while everything else
// (validation errors like "groupId is required") still maps to 400.
const NOT_FOUND_MESSAGES = new Set(['Draft paper not found', 'Draft item not found'])

// Renderer/deploy-broken signal. resolvePagedjsPolyfillPath (paginationRenderer.mjs)
// and the chromium.launch wrapper (chromiumPool.mjs) set this code on the errors they
// throw so routes can classify "renderer unavailable" (503) by a typed code instead
// of substring-matching "not found" — which would also match the per-item data error
// "questionGroupId not found: <id>" thrown on the same export path by
// resolveDraftExportItems (draftPaperStore.mjs). ENOENT is kept as a fallback for
// unwrapped filesystem errors from the renderer toolchain (e.g. a polyfill file
// that existed at resolve time but vanished before page.addScriptTag read it),
// matched by `error.code === 'ENOENT'` (Node's native fs error code) and NEVER by
// substring — a substring test would also match that data error when the echoed
// user-supplied `groupId` happens to contain the literal "ENOENT".
const RENDERER_MISSING_CODE = 'RENDERER_MISSING'

// Shared classifier for every draft route that can throw on the export/render path
// (POST /:id/print-pdf, GET /:id/pagination, PATCH /:id, item mutations). Guarantees
// one throw yields one status across the route family:
//   404 — draft/item does not exist or is not owned by the caller (NOT_FOUND_MESSAGES)
//   503 — the paged.js/Chromium renderer is unavailable (error.code RENDERER_MISSING or
//         ENOENT), enveloped as "精排 PDF 不可用: <message>"
//   400 — everything else, incl. per-item data errors ("questionGroupId not found:
//         <id>") and validation errors ("请先添加题组", "groupId is required")
// Both 503 classifiers key off `error.code` (a typed property), never a message
// substring — `questionGroupId not found: <id>` is a plain Error with no `code`
// (thrown by addGroupToDraftPaper with a user-supplied `groupId` echoed verbatim),
// so it falls through to 400 even when `<id>` happens to contain the substring
// "ENOENT". The print-pdf route previously had its own inline
// `message.includes('not found')` 503 carve-out that over-matched "questionGroupId
// not found" (a data error) and diverged from this helper's 400 on the sibling
// pagination route for the same throw.
function sendDraftMutationError(response, context, error) {
  const message = routeError(error)
  if (NOT_FOUND_MESSAGES.has(message) || error?.code === 'PUBLICATION_NOT_FOUND') {
    context.sendJson(response, 404, { error: message })
    return
  }
  if (error instanceof CreateRequestError) {
    context.sendJson(response, error.status, { error: message, code: error.code })
    return
  }
  if (error?.code === 'DRAFT_EDIT_CONFLICT') {
    context.sendJson(response, 409, { error: message, code: error.code })
    return
  }
  if (error?.code === RENDERER_MISSING_CODE || error?.code === 'ENOENT') {
    context.sendJson(response, 503, { error: `精排 PDF 不可用: ${message}` })
    return
  }
  if (sendTransientDraftError(response, context, error)) return
  context.sendJson(response, 400, { error: message })
}

function sendTransientDraftError(response, context, error) {
  if (error?.code === 'PAPER_GROUP_OWNERSHIP_UNAVAILABLE') {
    context.sendJson(response, 503, { error: routeError(error), code: error.code })
    return true
  }
  // 试卷字体检查没过（paper-fonts.mjs）：固定中文；加载失败可重试，HTML 没声明字体则不可重试。
  const font = paperFontUnavailableResponse(error)
  if (font) {
    context.sendJson(response, font.status, font.body)
    return true
  }
  // 回给老师的是固定中文，原话由 transientErrorResponse 记进服务器日志（BUB-323 起各排版路由共用）。
  const transient = transientErrorResponse(error, { lane: 'draft-paper' })
  if (!transient) return false
  context.sendJson(response, transient.status, transient.body)
  return true
}

function requiredEnum(value, allowed, label) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new Error(`${label} is invalid`)
  }

  return value
}

function versionTypeFromQuery(url) {
  const raw = url.searchParams.get('versionType')
  if (raw === null) return 'student'
  if (raw === 'teacher') throw new Error('当前教师卷生成入口已退役，请导出学生卷或答案')
  return requiredEnum(raw, ['student'], 'versionType')
}

// BUB-495: opening a draft validates each source paper's canonical publication
// (print_pdf). Cold ones are validated in a worker first, so the synchronous open
// below hits the cache. Any failure here is ignored: the open validates as before.
async function prepareDraftSources(context, listPaperIds) {
  if (!context.prepareCanonicalPapers || !context.draftPaperStore.canonicalSourcePaperIds) return
  let paperIds
  try {
    paperIds = listPaperIds()
  } catch {
    return
  }
  try {
    await context.prepareCanonicalPapers(paperIds, 'print_pdf')
  } catch {
    // Preparing is only a head start: the route validates synchronously as before.
  }
}

// A draft's own source papers (BUB-495 follow-up): edits answer with the opened draft,
// which validates every source paper, so after a restart the first edit would validate
// cold on the main thread. Prepare them in the worker first, the same way GET does.
// An edit that brings in a group (insert, restore, replace) prepares that group's paper
// too: adding a question from another paper is the most common edit, and that paper is
// often cold.
// rawDraftPaperId is the path segment as matched: decoding happens inside the guarded listing,
// so a malformed one answers exactly as the route did before.
// The draft's own sources are prepared by canonicalTargets (BUB-554); a group the
// body brings in is known only after the body is read, so its paper is prepared here.
async function prepareAddedGroupPaper(context, addedGroupId) {
  const paperIds = addedGroupPaperIds(context, addedGroupId)
  if (paperIds.length) await prepareDraftSources(context, () => paperIds)
}

function draftSourcePaperIds(context, userId, rawDraftPaperId) {
  const draftPaperId = decodeURIComponent(rawDraftPaperId)
  const userDb = context.openUserDatabase({ readOnly: true })
  const bankDb = context.openDatabase({ readOnly: true })
  try {
    return context.draftPaperStore.canonicalSourcePaperIds({ userDb, bankDb }, userId, draftPaperId)
  } finally {
    userDb.close()
    bankDb.close()
  }
}

// BUB-554: every route on one draft (its id is the first path segment) opens that
// draft, which validates each source paper. The routes declare them
// (canonicalTargets), so the server prepares them in the worker before the handler;
// pagination, print-html and print-pdf did not, and a cold one validated on the
// main thread. A route that also brings in a group from its body (insert, restore,
// replace) still prepares that group's paper itself, after reading the body.
const DRAFT_BY_ID_SOURCE = String.raw`^\/api\/draft-papers\/([^/]+)`
function draftByIdTargets({ match, context }) {
  if (!context.draftPaperStore?.canonicalSourcePaperIds) return []
  const userId = context.resolveDataUserId(context)
  return draftSourcePaperIds(context, userId, match[1]).map(paperId => ({ paperId, consumerId: 'print_pdf' }))
}

// BUB-630: a create sent again answers with the draft made the first time, opened as it is
// now: questions may have been added to it since (another window), so its papers count too.
function replayedDraftTargets({ request, context }) {
  if (!context.draftPaperStore?.canonicalSourcePaperIds) return []
  const userId = context.resolveDataUserId(context)
  const userDb = context.openUserDatabase({ readOnly: true })
  let draftPaperId
  try {
    draftPaperId = createdTargetId(userDb, { userId, requestId: createRequestId(request) })
  } finally {
    userDb.close()
  }
  return draftPaperId === null ? []
    : draftSourcePaperIds(context, userId, encodeURIComponent(draftPaperId)).map(paperId => ({ paperId, consumerId: 'print_pdf' }))
}

function currentDraftTargets({ context }) {
  if (!context.draftPaperStore?.currentCanonicalSourcePaperIds) return []
  return context.draftPaperStore.currentCanonicalSourcePaperIds(context.resolveDataUserId(context))
    .map(paperId => ({ paperId, consumerId: 'print_pdf' }))
}

function addedGroupPaperIds(context, groupId) {
  if (!groupId || !context.draftPaperStore.groupCanonicalSourcePaperIds) return []
  try {
    return context.draftPaperStore.groupCanonicalSourcePaperIds(String(groupId))
  } catch {
    return []
  }
}

// BUB-554: a draft's canonical source papers, for a handler that knows the draft id
// only from its body (my-space artifacts). Never throws.
export async function prepareDraftPaperSources(context, userId, draftPaperId) {
  if (!draftPaperId) return
  await prepareDraftSources(context, () => draftSourcePaperIds(context, userId, encodeURIComponent(draftPaperId)))
}

export function createDraftPaperRoutes() {
  // 草稿卷提速第 2 步 (BUB-361): every draft route reports Server-Timing.
  return draftPaperRouteList().map(route => defineRoute(route.method, route.pattern,
    args => withServerTiming(args.response, () => route.handle(args)), {
      ownerOnly: route.ownerOnly,
      // DELETE /:id only removes the draft and opens no paper.
      canonicalTargets: route.canonicalTargets ?? (route.pattern.source.startsWith(DRAFT_BY_ID_SOURCE)
        && !(route.method === 'DELETE' && route.pattern.source === `${DRAFT_BY_ID_SOURCE}$`) ? draftByIdTargets : null),
    }))
}

function draftPaperRouteList() {
  return [
    defineRoute('GET', /^\/api\/draft-papers$/, ({ response, context }) => {
      const userId = context.resolveDataUserId(context)
      context.sendJson(response, 200, { draftPapers: context.draftPaperStore.listDraftPapers(userId) })
    }),

    // 草稿卷第二轮线程 3（BUB-467）：卷名旁菜单「新建空白卷」「复制一份」。新卷成为当前草稿卷。
    defineRoute('POST', /^\/api\/draft-papers$/, async ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request)
      try {
        const draftPaper = context.draftPaperStore.createBlankDraftPaper(userId, { title: input?.title },
          { requestId: createRequestId(request) })
        context.sendJson(response, 201, { draftPaper })
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }, { canonicalTargets: replayedDraftTargets }),

    defineRoute('POST', /^\/api\/draft-papers\/([^/]+)\/copy$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const draftPaper = context.draftPaperStore.copyDraftPaper(userId, decodeURIComponent(match[1]),
          { requestId: createRequestId(request) })
        context.sendJson(response, 201, { draftPaper })
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }, { canonicalTargets: input => [...draftByIdTargets(input), ...replayedDraftTargets(input)] }),

    defineRoute('GET', /^\/api\/draft-papers\/current$/, async ({ response, url, context }) => {
      const userId = context.resolveDataUserId(context)
      const summary = url.searchParams.getAll('summary')
      if (summary.length) {
        if (summary.length !== 1 || summary[0] !== '1' || url.searchParams.getAll('create').includes('1')) {
          context.sendJson(response, 400, { error: '草稿卷摘要参数无效' })
          return
        }
        try {
          const draftSummary = context.draftPaperStore.getCurrentDraftPaperSummary(userId)
          context.sendJson(response, 200, { draftSummary })
        } catch (error) {
          if (!sendTransientDraftError(response, context, error)) throw error
        }
        return
      }
      const createIfMissing = url.searchParams.get('create') === '1'
      await prepareDraftSources(context, () => context.draftPaperStore.currentCanonicalSourcePaperIds(userId))
      const draftPaper = context.draftPaperStore.getOrCreateCurrentDraftPaper(userId, { createIfMissing })
      if (!draftPaper) {
        context.sendJson(response, 404, { error: 'Current draft paper not found' })
        return
      }
      context.sendJson(response, 200, { draftPaper })
    }),

    defineRoute('POST', /^\/api\/draft-papers\/current\/items$/, async ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request)
      await prepareDraftSources(context, () => [...new Set([
        ...context.draftPaperStore.currentCanonicalSourcePaperIds(userId),
        ...addedGroupPaperIds(context, input?.groupId),
      ])])
      try {
        const result = context.draftPaperStore.addGroupToCurrentDraftPaper(userId, String(input.groupId || ''), { includeReceipt: true })
        context.sendJson(response, 201, result)
      } catch (error) {
        if (sendTransientDraftError(response, context, error)) return
        context.sendJson(response, error?.code === 'PUBLICATION_NOT_FOUND' ? 404 : 400, { error: routeError(error) })
      }
    }),

    // 整卷加入当前草稿卷（BUB-326）：一次请求加一套卷的各组，要么都加上，要么都不加。
    defineRoute('POST', /^\/api\/draft-papers\/current\/items\/batch$/, async ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 20_000 })
      const groupIds = Array.isArray(input?.groupIds) ? input.groupIds.slice(0, DRAFT_BATCH_MAX) : []
      await prepareDraftSources(context, () => [...new Set([
        ...context.draftPaperStore.currentCanonicalSourcePaperIds(userId),
        ...groupIds.flatMap(groupId => addedGroupPaperIds(context, groupId)),
      ])])
      try {
        context.sendJson(response, 201, context.draftPaperStore.addGroupsToCurrentDraftPaper(userId, input))
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }),

    // 先备好一套卷（BUB-326）：程序更新后每套卷第一次加进草稿卷要重新核对约 3 秒。首页展开一套卷、
    // 打开整卷页时前端先叫一声，等真点「加入」就不用等。只是抢跑，什么都不写；核对线程正忙（不管谁的活）
    // 就不排队，回 busy，由前端过一会儿再问，所以连着展开很多套也最多占一个位置。
    defineRoute('POST', /^\/api\/draft-papers\/prepare-paper$/, async ({ request, response, context }) => {
      context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 2_000 })
      const paperId = typeof input?.paperId === 'string' ? input.paperId : ''
      if (!paperId || paperId.length > 128) {
        context.sendJson(response, 400, { error: 'paperId is required' })
        return
      }
      if (context.canonicalPreparationBusy?.()) {
        context.sendJson(response, 200, { status: 'busy' })
        return
      }
      // 不等它备完就回：前端不用挂着一个几秒的请求。
      void prepareDraftSources(context, () => [paperId])
      context.sendJson(response, 202, { status: 'started' })
    }),

    // 草稿卷内容块（draftPaperBlocks.mjs）：加到当前草稿卷（没有就新建）。
    defineRoute('POST', /^\/api\/draft-papers\/current\/blocks$/, async ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 20_000 })
      try {
        context.sendJson(response, 201, context.draftPaperStore.addBlockToCurrentDraftPaper(userId, input))
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }, { canonicalTargets: currentDraftTargets }),

    defineRoute('POST', /^\/api\/draft-papers\/migrate-assembly-basket$/, async ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 1_000_000 })
      try {
        const result = context.draftPaperStore.migrateAssemblyBasketToDraftPaper(userId, input)
        context.sendJson(response, 201, result)
      } catch (error) {
        if (sendTransientDraftError(response, context, error)) return
        context.sendJson(response, error?.code === 'PUBLICATION_NOT_FOUND' ? 404 : 400, { error: routeError(error) })
      }
    }, { canonicalTargets: currentDraftTargets }),

    defineRoute('GET', /^\/api\/draft-papers\/([^/]+)$/, async ({ response, url, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        versionTypeFromQuery(url)
      } catch (error) {
        context.sendJson(response, 400, { error: routeError(error) })
        return
      }
      const userDb = context.openUserDatabase({ readOnly: true })
      const bankDb = context.openDatabase({ readOnly: true })
      try {
        const id = decodeURIComponent(match[1])
        const draftPaper = context.draftPaperStore.openDraftPaper({ userDb, bankDb }, userId, id)
        if (!draftPaper) {
          context.sendJson(response, 404, { error: 'Draft paper not found' })
          return
        }
        context.sendJson(response, 200, { draftPaper })
      } finally {
        userDb.close()
        bankDb.close()
      }
    }),

    defineRoute('PATCH', /^\/api\/draft-papers\/([^/]+)$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 1_000_000 })
      try {
        const draftPaper = context.draftPaperStore.updateDraftPaper(userId, decodeURIComponent(match[1]), input)
        context.sendJson(response, 200, { draftPaper })
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }),

    // 个人空间草稿卷列表的「删除」（第一期 N3）：软删除，见 draftPaperStore.deleteDraftPaper。
    defineRoute('DELETE', /^\/api\/draft-papers\/([^/]+)$/, ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        assertSameOrigin(request, { publicOrigin: context.paperTranslation?.config?.publicOrigin, allowMissingOrigin: true })
        context.sendJson(response, 200, context.draftPaperStore.deleteDraftPaper(userId, decodeURIComponent(match[1])))
      } catch (error) {
        if (error?.code === 'TRANSLATION_CSRF') {
          context.sendJson(response, 403, { error: '请求须来自题库页面。', code: 'same_origin_required' })
          return
        }
        sendDraftMutationError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/draft-papers\/([^/]+)\/items$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request)
      await prepareAddedGroupPaper(context, input?.groupId)
      try {
        const draftPaper = context.draftPaperStore.insertDraftPaperItem(
          userId, decodeURIComponent(match[1]), String(input.groupId || ''), {
            insertIndex: input.insertIndex,
            pageBreakBefore: input.pageBreakBefore === true,
          },
        )
        context.sendJson(response, 201, { draftPaper })
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }),

    // 撤销整卷加入：一次移出那一批。不记 improvementLog 的 removed：那是老师不要哪一篇，这里是整批反悔。
    defineRoute('POST', /^\/api\/draft-papers\/([^/]+)\/items\/remove$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 20_000 })
      try {
        const result = context.draftPaperStore.removeDraftPaperItems(userId, decodeURIComponent(match[1]), input)
        context.sendJson(response, 200, result)
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/draft-papers\/([^/]+)\/items\/restore$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request)
      await prepareAddedGroupPaper(context, input?.groupId)
      try {
        const draftPaper = context.draftPaperStore.restoreDraftPaperItem(userId, decodeURIComponent(match[1]), input)
        context.sendJson(response, 200, { draftPaper })
        void context.improvementLog?.draftItem(context, 'restored', String(input.groupId).trim())
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/draft-papers\/([^/]+)\/items\/([^/]+)\/replace$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request)
      await prepareAddedGroupPaper(context, input?.targetGroupId)
      try {
        const draftPaper = context.draftPaperStore.replaceDraftPaperItem(
          userId, decodeURIComponent(match[1]), decodeURIComponent(match[2]), input,
        )
        context.sendJson(response, 200, { draftPaper })
      } catch (error) {
        if (error?.code === 'ERR_SQLITE_ERROR' && !transientErrorCode(error)) {
          console.error('[draft-paper] DRAFT_STORAGE_ERROR:', error)
          context.sendJson(response, 500, { error: '草稿卷未能保存', code: 'DRAFT_STORAGE_ERROR' })
          return
        }
        sendDraftMutationError(response, context, error)
      }
    }),

    defineRoute('PATCH', /^\/api\/draft-papers\/([^/]+)\/items\/([^/]+)$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request)
      try {
        const draftPaper = context.draftPaperStore.patchDraftPaperItem(
          userId,
          decodeURIComponent(match[1]),
          decodeURIComponent(match[2]),
          input,
        )
        context.sendJson(response, 200, { draftPaper })
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }),

    defineRoute('DELETE', /^\/api\/draft-papers\/([^/]+)\/items\/([^/]+)$/, async ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const result = context.draftPaperStore.deleteDraftPaperItem(
          userId,
          decodeURIComponent(match[1]),
          decodeURIComponent(match[2]),
        )
        context.sendJson(response, 200, result)
        // BUB-639：老师删掉的是哪一篇（换篇在相似篇章日志里，内容块不记）。
        void context.improvementLog?.draftItem(context, 'removed', result.removed?.groupId)
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/draft-papers\/([^/]+)\/blocks$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 20_000 })
      try {
        context.sendJson(response, 201, context.draftPaperStore.addDraftPaperBlock(userId, decodeURIComponent(match[1]), input))
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }),

    defineRoute('PATCH', /^\/api\/draft-papers\/([^/]+)\/blocks\/([^/]+)$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 20_000 })
      try {
        context.sendJson(response, 200, context.draftPaperStore.patchDraftPaperBlock(
          userId, decodeURIComponent(match[1]), decodeURIComponent(match[2]), input))
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }),

    defineRoute('DELETE', /^\/api\/draft-papers\/([^/]+)\/blocks\/([^/]+)$/, ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        context.sendJson(response, 200, context.draftPaperStore.deleteDraftPaperBlock(
          userId, decodeURIComponent(match[1]), decodeURIComponent(match[2])))
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/draft-papers\/([^/]+)\/blocks\/([^/]+)\/restore$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request)
      try {
        context.sendJson(response, 200, context.draftPaperStore.restoreDraftPaperBlock(
          userId, decodeURIComponent(match[1]), decodeURIComponent(match[2]), input))
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }),

    // draft-desk-b step3 (MF-3, plan.md "步3 — 前端吃分页 HTML + 常驻叠按钮"):
    // exposes draftPaperStore.getDraftPaperPagination (added step2, unwired until
    // now) so the workbench's A4 preview iframe can consume server-rendered,
    // DOM-contract-tagged (`.preview-page` + `data-group-id`) paginated HTML instead
    // of building its own client-side pagination. Same read-then-render shape as the
    // print-html route below, but async (getDraftPaperPagination self-opens/closes
    // its own db connections — see draftPaperStore.mjs) and never returns pdfBytes
    // (that stays PDF-export-only, step4 scope) — only what the iframe needs.
    defineRoute('GET', /^\/api\/draft-papers\/([^/]+)\/pagination$/, async ({ response, url, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const draftPaperId = decodeURIComponent(match[1])
      let versionType
      try {
        versionType = versionTypeFromQuery(url)
      } catch (error) {
        context.sendJson(response, 400, { error: routeError(error) })
        return
      }
      try {
        if (url.searchParams.has('check') || url.searchParams.has('edition')) throw new Error(STALE_DRAFT_CLIENT_MESSAGE)
        if (url.searchParams.has('product') && url.searchParams.has('versionType')) throw new Error('product 不与 versionType 混用')
        // ?product=student is the workbench preview: the same single render the
        // 学生卷 download uses. Without it, the historical versionType path.
        const productStart = performance.now()
        const webFonts = url.searchParams.get('fonts') === 'web'
        // BUB-368: the web-font product preview comes from the store's recent
        // preview history, already in web-font form.
        const webProductPreview = webFonts && url.searchParams.has('product')
        const result = url.searchParams.has('product')
          ? webProductPreview
            ? await context.draftPaperStore.getDraftPaperProductPreview(userId, draftPaperId,
              requireDraftPaperProduct(url.searchParams.get('product')))
            : await context.draftPaperStore.getDraftPaperProduct(userId, draftPaperId,
              requireDraftPaperProduct(url.searchParams.get('product')))
          : await context.draftPaperStore.getDraftPaperPagination(userId, draftPaperId, { versionType })
        recordServerPhase(result.previewHistory ? 'product-history' : result.reused ? 'product-cached' : 'product-render',
          performance.now() - productStart)
        // 草稿卷提速第 1 步 (BUB-325): ?fonts=web is the workbench preview. Its
        // HTML names the website's cached font files instead of embedding
        // ~32 MB of base64 (layout identity: verify-paper-web-fonts-layout),
        // and it carries both forms' suggestions so an A4/A3 switch needs no
        // second request. Opt-in, so an older cached client keeps getting
        // standalone HTML. The cache, exports and print-html stay embedded.
        const paginatedHtml = webProductPreview ? result.paginatedHtml : webFonts
          ? timeServerPhase('webfonts', () => webFontsHtmlFor(`${draftPaperId}::${url.searchParams.get('product') ?? versionType}`, result.paginatedHtml)) : result.paginatedHtml
        const suggestionsByForm = webFonts && url.searchParams.get('product') === 'student' && result.draftPaper
          ? timeServerPhase('suggestions', () => {
            const itemsByGroupId = new Map(result.draftPaper.items.map(item => [item.groupId, item.id]))
            // Font CSS is the only difference between the two HTML forms, so
            // the render's page spans hold for both.
            return Object.fromEntries(['a4', 'a3'].map(printForm =>
              [printForm, result.pageSpans
                ? derivePageBreakSuggestionsFromSpans(result.pageSpans, { itemsByGroupId, printForm })
                : derivePageBreakSuggestions(paginatedHtml, { itemsByGroupId, printForm })]))
          })
          : undefined
        context.sendJson(response, 200, {
          paginatedHtml,
          pageCount: result.pageCount,
          reused: result.reused,
          // print-form (plan.md Must Do 2): additive — real, pagination-derived
          // replacement for the retired draftPaper.pageBreakSuggestions heuristic.
          pageBreakSuggestions: result.pageBreakSuggestions,
          ...(suggestionsByForm ? { pageBreakSuggestionsByForm: suggestionsByForm } : {}),
        })
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/draft-papers\/([^/]+)\/print-html$/, async ({ response, url, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        if (url.searchParams.has('versionType') || url.searchParams.has('pageLayout')) throw new Error('当前产品只使用 product')
        if (url.searchParams.has('edition')) throw new Error(STALE_DRAFT_CLIENT_MESSAGE)
        const product = requireDraftPaperProduct(url.searchParams.get('product'))
        const result = await context.draftPaperStore.getDraftPaperProduct(userId, decodeURIComponent(match[1]), product)
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'private, no-store',
          'x-file-name': encodeURIComponent(`${result.draftPaper.title}-${DRAFT_PAPER_PRODUCTS[product]}.html`),
        })
        response.end(result.paginatedHtml)
      } catch (error) {
        sendDraftMutationError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/draft-papers\/([^/]+)\/print-pdf$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const input = await context.readJsonBody(request)
        if (input.versionType !== undefined || input.pageLayout !== undefined) {
          throw new Error('当前 PDF 使用 product；旧学生／教师卷生成入口已退役')
        }
        if (input.edition !== undefined) throw new Error(STALE_DRAFT_CLIENT_MESSAGE)
        const product = requireDraftPaperProduct(input.product)
        // One render through the Chromium/paged.js pipeline, shared with the
        // workbench preview while the draft stays on the same layout
        // (draftPaperStore.getDraftPaperProduct; BUB-368 preview history aside).
        const result = await context.draftPaperStore.exportDraftPaperPdf(userId, decodeURIComponent(match[1]), { product })
        response.setHeader('x-paper-page-count', String(result.pageCount))
        context.sendPdf(response, result.body, result.fileName, result.outputPath)
        void context.improvementLog?.draftPrinted(context, result.draftPaper)
      } catch (error) {
        // Shared with the sibling pagination route (GET /:id/pagination) and every
        // item-mutation route: NOT_FOUND_MESSAGES → 404, RENDERER_MISSING/ENOENT →
        // 503 "精排 PDF 不可用", everything else (incl. the per-item data error
        // "questionGroupId not found: <id>") → 400. The previous inline classifier
        // used `message.includes('not found')` for the 503 lane, which over-matched
        // that data error and diverged from the sibling route's 400 for the same
        // throw — see sendDraftMutationError's doc comment.
        sendDraftMutationError(response, context, error)
      }
    }),

  ]
}
