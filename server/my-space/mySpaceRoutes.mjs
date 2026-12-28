import { prepareDraftPaperSources } from '../draft-paper/draftPaperRoutes.mjs'
import {
  createMySpaceFolder,
  deleteMySpaceArtifact,
  deleteMySpaceFolder,
  listMySpace,
  renameMySpaceFolder,
  resolveMySpaceArtifactForDownload,
  savedMySpaceArtifact,
  saveMySpaceArtifact,
  updateMySpaceArtifact,
} from './mySpace.mjs'
import { buildMySpaceOverview, isoTime, listDraftShelf, resolveLearner } from './overview.mjs'
import { ensureFreshState } from '../listening-rec/state.mjs'
import { todayListeningSummary } from '../listening-today/routes.mjs'
import { timeServerPhase, withServerTiming } from '../serverTiming.mjs'
import {
  FIRST_VISIT_STONE,
  coveOverview,
  grantKeepsakeWithContext,
  grantReturn,
  grantStudyDay,
  hasFirstVisitStone,
  keepsakeEligible,
  listKeepsakes,
  markKeepsakesSeen,
  requestTimeZone,
  scallopFollowUps,
} from './keepsakes.mjs'
import { readSession, readSessionTokenFromRequest } from '../auth/auth.mjs'
import { assertSameOrigin } from '../paper-translation/csrf.mjs'
import { myWishEchoes } from '../community/wishRoutes.mjs'
import { myReportEchoes } from '../community/reportRoutes.mjs'
import { defineRoute } from '../router/index.mjs'
import { paperFontUnavailableResponse } from '../paper-fonts.mjs'
import { transientErrorResponse } from '../renderErrors.mjs'
import { requireDraftPaperProduct } from '../../shared/draftPaperProducts.mjs'
import { CreateRequestError, createRequestId } from '../user-data/createRequests.mjs'
import { viewerFromContext } from '../vocabulary-notebook/runtime.mjs'

function routeError(error) {
  return error instanceof Error ? error.message : String(error)
}

function allowMySpaceWrite(request, response, context) {
  try {
    assertSameOrigin(request, { publicOrigin: context.paperTranslation?.config?.publicOrigin, allowMissingOrigin: true })
    return true
  } catch (error) {
    context.sendJson(response, error.status, { error: routeError(error), code: error.code })
    return false
  }
}

function sendMySpaceArtifactStatic(response, urlPath, context) {
  response.setHeader('cache-control', 'private, no-store')
  const match = urlPath.match(/^\/user-space\/files\/([^/]+)\.pdf$/)
  if (!match) {
    context.sendJson(response, 400, { error: 'Invalid user-space path' })
    return
  }
  let artifactId
  try {
    artifactId = decodeURIComponent(match[1])
  } catch {
    context.sendJson(response, 400, { error: 'Invalid artifact id' })
    return
  }
  if (!/^artifact-[a-z0-9-]+$/i.test(artifactId)) {
    context.sendJson(response, 400, { error: 'Invalid artifact id' })
    return
  }
  // M0-4 (docs/cuts/m0-4-user-scope/plan.md decision 8): this route previously only
  // validated the artifactId's shape (any syntactically valid id could be
  // downloaded by anyone who guessed/observed it). resolveMySpaceArtifactForDownload
  // now scopes the row lookup to userId — an unmatched (id, user_id) returns null,
  // which this route reports as the same 404 as "does not exist" (no existence leak).
  const userId = context.resolveDataUserId(context)
  const db = context.openUserDatabase({ readOnly: true })
  try {
    const artifact = resolveMySpaceArtifactForDownload(db, userId, context.userSpaceFilesDir, artifactId)
    if (!artifact) {
      context.sendJson(response, 404, { error: 'PDF file not found' })
      return
    }
    response.writeHead(200, {
      'content-disposition': `inline; filename="${encodeURIComponent(artifact.fileName)}"; filename*=UTF-8''${encodeURIComponent(artifact.fileName)}`,
      'content-type': 'application/pdf',
      'x-file-name': encodeURIComponent(artifact.fileName),
    })
    response.end(artifact.body)
  } finally {
    db.close()
  }
}

function openBankSafely(context) {
  try { return context.openDatabase({ readOnly: true }) } catch { return null }
}

/** 这份卷的 version 版（或更新的）已经是 public 当前版本时，给它最早成为公开的时间；否则 null。 */
function livePublicationAt(bank, paperId, version) {
  const current = bank.prepare(`SELECT * FROM canonical_paper_publications WHERE paper_id = ? AND is_current = 1`).all(paperId)
  if (current.length !== 1) return null
  const row = current[0]
  if (Object.hasOwn(row, 'visibility') && row.visibility !== 'public') return null
  if (!Number.isSafeInteger(row.source_asset_version) || row.source_asset_version < version) return null
  const first = bank.prepare(`SELECT MIN(created_at) AS at FROM canonical_paper_publications
    WHERE paper_id = ? AND source_asset_version >= ?${Object.hasOwn(row, 'visibility') ? " AND visibility = 'public'" : ''}`).get(paperId, version)
  return { at: isoTime(first?.at) ?? null }
}

export function createMySpaceRoutes() {
  return [
    defineRoute('GET', /^\/user-space\/files\/[^/]+\.pdf$/, ({ response, url, context }) => {
      sendMySpaceArtifactStatic(response, url.pathname, context)
    }),

    defineRoute('GET', /^\/api\/my-space$/, ({ response, url, context }) => {
      response.setHeader('cache-control', 'private, no-store')
      const userId = context.resolveDataUserId(context)
      const db = context.openUserDatabase({ readOnly: true })
      try {
        context.sendJson(response, 200, listMySpace(db, userId, { folderId: url.searchParams.get('folderId') }))
      } finally {
        db.close()
      }
    }),

    // 个人空间首页汇总（第一期）：一个请求拿齐「今天」「我的东西」两层要的数。learner 现在只认 self。
    // BUB-506: the first overview after each restart blocks the serving thread for 3–4.5 s; the
    // phases in the request log name the part that pays it.
    defineRoute('GET', /^\/api\/my-space\/overview$/, ({ request, response, url, context }) => withServerTiming(response, () => {
      response.setHeader('cache-control', 'private, no-store')
      let learnerId
      try {
        learnerId = resolveLearner(context.resolveDataUserId(context), url.searchParams.get('learner') ?? 'self')
      } catch (error) {
        context.sendJson(response, error.status || 400, { error: routeError(error), code: error.code })
        return
      }
      const timeZone = requestTimeZone(request)
      // 小海湾：第一次进个人空间给一块石头。服务端判、幂等（来源键唯一），失败不影响首页（规划线程 2026-12-10）。
      if (keepsakeEligible(context)) timeServerPhase('overview_keepsake', () => {
        let has = true
        try {
          const probe = context.openUserDatabase({ readOnly: true })
          try { has = hasFirstVisitStone(probe, learnerId) } finally { probe.close() }
        } catch (error) {
          console.warn(`[keepsakes] first-visit probe skipped: ${error?.message ?? error}`)
        }
        if (!has) grantKeepsakeWithContext(context, learnerId, FIRST_VISIT_STONE, { timeZone })
        else grantReturn(context, request, learnerId)
      })
      const listening = context.session?.accountKind !== 'import_agent'
      const labelSnapshot = timeServerPhase('overview_labels', () => context.listeningRecLabelStore?.getSnapshot() ?? null)
      // 听力那一行用今日听力的数（还剩几项）；读不出来就退回原来的临时逻辑，不挡首页。
      let listeningToday
      let wordsSynced = false
      if (listening) {
        try {
          listeningToday = timeServerPhase('overview_today', () => todayListeningSummary(context, { timeZone: url.searchParams.get('tz') || undefined }))
          wordsSynced = true
        } catch { listeningToday = undefined }
      }
      // 该复习的词：复习引擎自己数（先把新收的生词同步成卡）；读不出来就没有这一行，不挡首页。
      let reviewToday = 0
      if (context.wordReview && context.session?.accountKind !== 'import_agent') {
        try {
          reviewToday = timeServerPhase('overview_review', () => context.wordReview.summary(learnerId, { learner: 'self', timeZone: url.searchParams.get('tz') || undefined, sync: !wordsSynced, viewer: viewerFromContext(context) }).today)
        } catch (error) {
          console.warn(`[my-space] word review count skipped: ${error?.message ?? error}`)
        }
      }
      const db = timeServerPhase('overview_open_db', () => context.openUserDatabase({ readOnly: true }))
      const bank = openBankSafely(context)
      try {
        // 我的进展读听力派生状态：标签或规则变了、这个人还没按新的重算过时，先重算（只在要算时才开可写库）。
        if (listening && db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'practice_state_meta'").get()) timeServerPhase('overview_fresh_state', () => ensureFreshState(db, learnerId, labelSnapshot, () => context.openUserDatabase({ readOnly: false })))
        const overview = timeServerPhase('overview_build', () => buildMySpaceOverview({
          db,
          learnerId,
          // 导题账号没有听力题本（前端 notebookUserId 同一条件）。
          listening,
          listeningToday,
          labelSnapshot,
          reviewToday,
          bankDb: bank,
          sourceNames: context.sourceNames,
          timeZone,
        }))
        let cove = null
        try { cove = timeServerPhase('overview_cove', () => coveOverview(db, learnerId, { timeZone })) } catch (error) {
          console.warn(`[keepsakes] overview cove skipped: ${error?.message ?? error}`)
        }
        // 他提过的事有回音了：没有就没有这个键，读不出来也不挡首页。
        const echoes = {}
        for (const [key, read] of [['wishes', myWishEchoes], ['reports', myReportEchoes]]) {
          try {
            const rows = timeServerPhase(`overview_${key}`, () => read(context))
            if (rows.length) echoes[key] = rows
          } catch (error) {
            console.warn(`[my-space] ${key} echoes skipped: ${error?.message ?? error}`)
          }
        }
        context.sendJson(response, 200, { ...overview, ...(Object.keys(echoes).length && { echoes }), ...(cove && { cove }) })
      } finally {
        bank?.close()
        db.close()
      }
    })),

    // 小海湾整页：自己的全部纪念物。只认自己，没有 learner 参数，老师和管理台也看不到别人的（八条底线：不比较）。
    defineRoute('GET', /^\/api\/my-space\/keepsakes$/, ({ request, response, context }) => {
      response.setHeader('cache-control', 'private, no-store')
      const userId = context.resolveDataUserId(context)
      const timeZone = requestTimeZone(request)
      grantReturn(context, request, userId)
      const bank = openBankSafely(context)
      const db = context.openUserDatabase({ readOnly: true })
      try {
        // 题库查不了（表缺、出错）时扇贝的后续给 null，整页照常返回（eqb-reviewer 12-10 Nit 2）。
        const livePublication = (paperId, version) => {
          try { return livePublicationAt(bank, paperId, version) } catch (error) {
            console.warn(`[keepsakes] follow-up lookup skipped: ${error?.message ?? error}`)
            return null
          }
        }
        let followUp = null
        if (bank) {
          try { followUp = scallopFollowUps(db, userId, { livePublication }) } catch (error) {
            console.warn(`[keepsakes] follow-ups skipped: ${error?.message ?? error}`)
          }
        }
        context.sendJson(response, 200, listKeepsakes(db, userId, { timeZone, followUp }))
      } finally {
        db.close()
        bank?.close()
      }
    }),

    // 进海湾看过了（新物件只淡入一次）。
    defineRoute('POST', /^\/api\/my-space\/keepsakes\/seen$/, async ({ request, response, context }) => {
      response.setHeader('cache-control', 'private, no-store')
      if (!allowMySpaceWrite(request, response, context)) return
      const userId = context.resolveDataUserId(context)
      let input
      try { input = await context.readJsonBody(request, { maxBytes: 4_000 }) } catch {
        context.sendJson(response, 400, { error: '请求正文不是有效的 JSON。', code: 'KEEPSAKE_INVALID' })
        return
      }
      const db = context.openUserDatabase({ readOnly: false })
      try {
        context.sendJson(response, 200, markKeepsakesSeen(db, userId, input?.ids))
      } catch (error) {
        if (!error.status) throw error
        context.sendJson(response, error.status, { error: error.message, code: error.code })
      } finally {
        db.close()
      }
    }),

    // 草稿卷列表（N3）：全部在用的草稿卷和题数，不读题目内容（GET /api/draft-papers 只给最近 12 份且带全部题目）。
    defineRoute('GET', /^\/api\/my-space\/drafts$/, ({ response, context }) => {
      response.setHeader('cache-control', 'private, no-store')
      const userId = context.resolveDataUserId(context)
      const db = context.openUserDatabase({ readOnly: true })
      try {
        context.sendJson(response, 200, listDraftShelf(db, userId))
      } finally {
        db.close()
      }
    }),

    defineRoute('GET', /^\/api\/my-space\/folders$/, ({ response, context }) => {
      response.setHeader('cache-control', 'private, no-store')
      const userId = context.resolveDataUserId(context)
      const db = context.openUserDatabase({ readOnly: true })
      try {
        const snapshot = listMySpace(db, userId)
        context.sendJson(response, 200, { folders: snapshot.folders })
      } finally {
        db.close()
      }
    }),

    defineRoute('GET', /^\/api\/my-space\/artifacts$/, ({ response, url, context }) => {
      response.setHeader('cache-control', 'private, no-store')
      const userId = context.resolveDataUserId(context)
      const db = context.openUserDatabase({ readOnly: true })
      try {
        const snapshot = listMySpace(db, userId, { folderId: url.searchParams.get('folderId') })
        context.sendJson(response, 200, { artifacts: snapshot.artifacts })
      } finally {
        db.close()
      }
    }),

    defineRoute('POST', /^\/api\/my-space\/folders$/, async ({ request, response, context }) => {
      if (!allowMySpaceWrite(request, response, context)) return
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 100_000 })
      const db = context.openUserDatabase({ readOnly: false })
      try {
        const folder = createMySpaceFolder(db, userId, input)
        context.sendJson(response, 201, { folder })
      } catch (error) {
        context.sendJson(response, 400, { error: routeError(error) })
      } finally {
        db.close()
      }
    }),

    defineRoute('PATCH', /^\/api\/my-space\/folders\/([^/]+)$/, async ({ request, response, match, context }) => {
      if (!allowMySpaceWrite(request, response, context)) return
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 100_000 })
      const db = context.openUserDatabase({ readOnly: false })
      try {
        const folder = renameMySpaceFolder(db, userId, decodeURIComponent(match[1]), input)
        context.sendJson(response, 200, { folder })
      } catch (error) {
        const message = routeError(error)
        context.sendJson(response, message === '文件夹不存在' ? 404 : 400, { error: message })
      } finally {
        db.close()
      }
    }),

    defineRoute('DELETE', /^\/api\/my-space\/folders\/([^/]+)$/, ({ request, response, match, context }) => {
      if (!allowMySpaceWrite(request, response, context)) return
      const userId = context.resolveDataUserId(context)
      const db = context.openUserDatabase({ readOnly: false })
      try {
        context.sendJson(response, 200, deleteMySpaceFolder(db, userId, decodeURIComponent(match[1])))
      } catch (error) {
        const message = routeError(error)
        if (message === '文件夹不存在') context.sendJson(response, 404, { error: message })
        else if (error instanceof URIError) context.sendJson(response, 400, { error: message })
        else throw error
      } finally {
        db.close()
      }
    }),

    defineRoute('POST', /^\/api\/my-space\/artifacts$/, async ({ request, response, context }) => {
      // M0-4 (docs/cuts/m0-4-user-scope/plan.md decision 3, PA MF-3): this route
      // exports a draft to PDF and then saves it as an artifact — a two-store
      // collaboration where the folderId-ownership check lives inside
      // saveMySpaceArtifact, and the exportDraftPaperPdf call is the "borrow
      // someone else's draftId through the export path" vector PA flagged. Both
      // must receive the SAME resolved userId; B supplying A's draftPaperId must
      // 404 out of exportDraftPaperPdf before saveMySpaceArtifact is ever reached.
      if (!allowMySpaceWrite(request, response, context)) return
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 500_000 })
      const draftPaperId = String(input.draftPaperId || '').trim()
      // BUB-630: a resend whose first reply was lost gets the saved file back without rendering again.
      let requestId
      try {
        requestId = createRequestId(request)
        if (requestId) {
          const db = context.openUserDatabase({ readOnly: false })
          try {
            const artifact = savedMySpaceArtifact(db, userId, requestId)
            if (artifact) return context.sendJson(response, 201, { artifact, reusedRecentPdf: false, pageCount: artifact.pageCount })
          } finally {
            db.close()
          }
        }
      } catch (error) {
        const transient = transientErrorResponse(error, { lane: 'my-space' })
        if (transient) return context.sendJson(response, transient.status, transient.body)
        if (!(error instanceof CreateRequestError)) throw error
        return context.sendJson(response, error.status, { error: error.message, code: error.code })
      }
      // BUB-554: the draft comes from the body; its source papers are validated in the worker first.
      await prepareDraftPaperSources(context, userId, draftPaperId)
      try {
        // draft-desk-b step4 (SW-5 retirement, plan.md "步4"): exportDraftPaperPdf no
        // longer takes `preferRecent` (the option only ever governed the retired
        // recentDraftPdfExports 30s-TTL cache) and is now async — see
        // draftPaperStore.mjs's doc comment on exportDraftPaperPdf for the full
        // writeup. Its real intent ("a PDF just rendered for export/preview
        // shouldn't force a second render when saved to My Space moments later") is
        // now satisfied by getDraftPaperPagination's own signature cache (no TTL)
        // that exportDraftPaperPdf itself goes through. There is also no more
        // clearRecentDraftPdfExport cleanup call here — that function existed only
        // to delete the old cache's scratch PDF file from `exportDir` after
        // saveMySpaceArtifact copied its bytes elsewhere; the new pipeline never
        // writes a staging file to begin with (pdfBytes come straight out of
        // Playwright's page.pdf() as an in-memory Buffer), so there is nothing to
        // clean up. `result` no longer needs to be declared outside this try block
        // either — the old catch block's cleanup call was its only outside-try use.
        if (input.versionType !== undefined || input.pageLayout !== undefined) {
          throw new Error('当前 PDF 使用 product；旧学生／教师卷生成入口已退役')
        }
        if (input.edition !== undefined) throw new Error('页面版本已更新，请刷新页面后再试')
        const product = requireDraftPaperProduct(input.product)
        const result = await context.draftPaperStore.exportDraftPaperPdf(userId, draftPaperId, { product })
        let session
        if (context.authMode === 'enforced') {
          const readDb = context.openUserDatabase({ readOnly: true })
          try {
            session = readSession(readDb, readSessionTokenFromRequest(request))
          } finally {
            readDb.close()
          }
          if (!session || session.userId !== userId) {
            context.sendJson(response, 401, { error: 'not_authenticated' })
            return
          }
          if (session.accountKind === 'import_agent') {
            context.sendJson(response, 403, { error: 'agent_account_scope_forbidden' })
            return
          }
        }
        const db = context.openUserDatabase({ readOnly: false })
        try {
          const artifact = saveMySpaceArtifact(db, userId, {
            filesRoot: context.userSpaceFilesDir,
            draftPaper: result.draftPaper,
            pdfBody: result.body,
            sourcePublications: result.sourcePublications,
            session,
            sourcePdfPath: result.outputPath,
            folderId: input.folderId,
            fileName: input.fileName || result.fileName,
            requestId,
          })
          context.sendJson(response, 201, { artifact, reusedRecentPdf: result.reusedRecent === true, pageCount: result.pageCount })
        } finally {
          db.close()
        }
        // 小海湾花田：今天把题目做成了纸。
        grantStudyDay(context, request, userId, 'flatstone')
      } catch (error) {
        if (error instanceof CreateRequestError) {
          return context.sendJson(response, error.status, { error: error.message, code: error.code })
        }
        if (error?.code === 'PAPER_GROUP_OWNERSHIP_UNAVAILABLE') {
          return context.sendJson(response, 503, { error: routeError(error), code: error.code })
        }
        const font = paperFontUnavailableResponse(error)
        if (font) return context.sendJson(response, font.status, font.body)
        // BUB-323 B2: 排版超时、Chromium 断开、数据库正忙 -> 503 + 中文 + 可重试，和草稿路由同一套。
        const transient = transientErrorResponse(error, { lane: 'my-space' })
        if (transient) return context.sendJson(response, transient.status, transient.body)
        const message = routeError(error)
        // M0-4 (PA MF-3 / plan.md verification 2): check draft-not-found/not-owned
        // BEFORE the generic 'not found' substring match — otherwise B borrowing A's
        // draftPaperId here would incorrectly get 503 "精排 PDF 不可用" instead of the
        // 404 the plan requires for this exact exfiltration vector.
        if (message === 'Draft paper not found' || error?.code === 'PUBLICATION_NOT_FOUND') {
          context.sendJson(response, 404, { error: message })
        } else if (error?.code === 'RENDERER_MISSING' || error?.code === 'ENOENT') {
          // 只认带类型的「排版器不可用」，和 draftPaperRoutes 一致。原来按 'not found' 子串判，
          // 会把数据错误「questionGroupId not found: <id>」误判成 503。
          context.sendJson(response, 503, { error: `精排 PDF 不可用: ${message}` })
        } else {
          context.sendJson(response, 400, { error: message })
        }
      }
    }),

    defineRoute('PATCH', /^\/api\/my-space\/artifacts\/([^/]+)$/, async ({ request, response, match, context }) => {
      if (!allowMySpaceWrite(request, response, context)) return
      const userId = context.resolveDataUserId(context)
      let input
      try {
        input = await context.readJsonBody(request, { maxBytes: 100_000 })
      } catch (error) {
        context.sendJson(response, 400, { error: routeError(error) })
        return
      }
      const db = context.openUserDatabase({ readOnly: false })
      try {
        const artifact = updateMySpaceArtifact(db, userId, decodeURIComponent(match[1]), input)
        context.sendJson(response, 200, { artifact })
      } catch (error) {
        const message = routeError(error)
        if (message === '文件不存在' || message === '文件夹不存在') {
          context.sendJson(response, 404, { error: message })
        } else if (error.code === 'MY_SPACE_INPUT_INVALID' || error instanceof URIError) {
          context.sendJson(response, 400, { error: message })
        } else {
          throw error
        }
      } finally {
        db.close()
      }
    }),

    defineRoute('DELETE', /^\/api\/my-space\/artifacts\/([^/]+)$/, ({ request, response, match, context }) => {
      // M0-4 (docs/cuts/m0-4-user-scope/plan.md verification 2): "B uses A's
      // artifactId" must 404 here, matching the download route's 404 for the same
      // case — deleteMySpaceArtifact throws the same '文件不存在' message whether
      // the id is genuinely unknown or just not owned by this userId.
      if (!allowMySpaceWrite(request, response, context)) return
      const userId = context.resolveDataUserId(context)
      const db = context.openUserDatabase({ readOnly: false })
      try {
        context.sendJson(response, 200, deleteMySpaceArtifact(db, userId, context.userSpaceFilesDir, decodeURIComponent(match[1])))
      } catch (error) {
        const message = routeError(error)
        if (message === '文件不存在') {
          context.sendJson(response, 404, { error: message })
        } else if (error instanceof URIError) {
          context.sendJson(response, 400, { error: message })
        } else {
          throw error
        }
      } finally {
        db.close()
      }
    }),
  ]
}
