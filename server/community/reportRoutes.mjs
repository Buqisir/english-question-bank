// 成员纠错接口（社区共建 C3，T3，2026-12-10）：
//   POST /api/community/reports                 登录成员报告一道题的问题（只对 public 卷；每号 24 小时 20 条；同人同题同类型合并）
//   GET  /api/community/reports/mine            我报告过的（只自己的）
//   GET  /api/community/reports/echoes          给个人空间「今天」的回音：修好且已上线 / 核对后没改，还没看过的
//   POST /api/community/reports/echoes/seen     看过了
//   GET  /api/community/papers/:paperId/thanks  卷底「感谢 N 位成员纠错」：只出人数（全站要登录，所以也是成员接口）
//   GET  /api/import-agent-member-reports       收件箱（Owner 或 import_agent 账号）：按卷 → 题 → 类型归拢，带说明
//   POST /api/import-agent-member-reports/resolve  结案（Owner 或 import_agent）：fixed、changed 带修好的版本号 / declined / duplicate
// 说明（note）只有 Owner 和 import_agent 读得到（规划线程 2026-12-10），收件箱不带报告人账号。
import { bankQuestionId } from '../paper-import/publisher.mjs'
import { defineRoute } from '../router/index.mjs'
import { prepareBodyCanonicalTargets } from '../paper-canonical/routeCanonicalTargets.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import {
  countThankedReporters,
  listInbox,
  listMine,
  listMyEchoes,
  markEchoesSeen,
  memberReportError,
  normalizeReportInput,
  resolveMemberReports,
  submitMemberReport,
} from './reports.mjs'

import { grantKeepsakeWithContext, keepsakeEligible, requestTimeZone, scallopGrant } from '../my-space/keepsakes.mjs'
import { keepsakeDay } from '../../shared/keepsakes/keepsakes.mjs'

const BODY_LIMIT = 8_000
const PAPER_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/

function signedInMember(context) {
  return context.session?.accountKind === 'human' && ['owner', 'member'].includes(context.session?.role)
}

function reportStaff(context) {
  const session = context.session
  return (session?.role === 'owner' && session?.accountKind === 'human') || session?.accountKind === 'import_agent'
}

/** 当前 public 版本的 sourceAssetVersion；不是 public（staff 软发布、没发布）就是 null。 */
export function livePublicVersion(bankDb, paperId) {
  const rows = bankDb.prepare(`SELECT * FROM canonical_paper_publications WHERE paper_id = ? AND is_current = 1`).all(paperId)
  if (rows.length !== 1) return null
  const row = rows[0]
  if (Object.hasOwn(row, 'visibility') && row.visibility !== 'public') return null
  return Number.isSafeInteger(row.source_asset_version) ? row.source_asset_version : null
}

export function withBank(context, action) {
  const db = context.openDatabase({ readOnly: true })
  try { return action(db) } finally { db.close() }
}

export function withUserDb(context, readOnly, action) {
  const db = context.openUserDatabase({ readOnly })
  try { return action(db) } finally { db.close() }
}

const REPORT_WORDS = { prefix: 'MEMBER_REPORT', login: '登录后才能报告问题。' }
/** access：member 要登录的成员，staff 是 Owner 或导题 Agent。「想看某句的分析」（wishRoutes.mjs）也用它。 */
export function route(method, pattern, handle, { access, json = false, words = REPORT_WORDS } = {}) {
  return defineRoute(method, pattern, async ({ request, response, context, url, match }) => {
    response.setHeader('cache-control', 'private, no-store')
    const enforced = context.authMode === 'enforced'
    if (enforced && access === 'member' && !signedInMember(context)) {
      context.sendJson(response, 401, { error: words.login, code: `${words.prefix}_LOGIN_REQUIRED` })
      return
    }
    if (enforced && access === 'staff' && !reportStaff(context)) {
      context.sendJson(response, 403, { error: 'forbidden', code: `${words.prefix}_FORBIDDEN` })
      return
    }
    try {
      let input
      if (method !== 'GET') {
        // 导题 Agent 从命令行调用，不走页面同源检查；成员的写操作必须来自题库页面。
        if (access !== 'staff' || context.session?.accountKind !== 'import_agent') {
          assertSameOrigin(request, { publicOrigin: context.paperTranslation?.config?.publicOrigin })
        }
      }
      if (json) {
        assertJsonContentType(request)
        try { input = await context.readJsonBody(request, { maxBytes: BODY_LIMIT }) } catch (error) {
          if (error.message !== 'Invalid JSON body') throw error
          throw memberReportError(400, `${words.prefix}_INVALID`, '请求正文不是有效的 JSON。')
        }
      }
      context.sendJson(response, 200, await handle({ request, context, input, url, match }))
    } catch (error) {
      if (response.destroyed) return
      if (error.code === 'TRANSLATION_CSRF') {
        context.sendJson(response, 403, { error: '请求须来自题库页面。', code: 'same_origin_required' })
        return
      }
      if (!error.status) throw error
      context.sendJson(response, error.status, { error: error.message, code: error.code })
    }
  })
}

async function submit({ request, context, input }) {
  const report = normalizeReportInput(input)
  const sourceAssetVersion = withBank(context, db => livePublicVersion(db, report.paperId))
  if (!sourceAssetVersion) {
    throw memberReportError(404, 'MEMBER_REPORT_PAPER_UNAVAILABLE', '这份卷还没公开，暂时不能报告。')
  }
  // BUB-554: the paper comes from the body, so it is prepared here (worker), not by canonicalTargets.
  await prepareBodyCanonicalTargets(context, [{ paperId: report.paperId, consumerId: 'screen' }])
  // 题组必须在这份卷当前版本里。
  const consumption = context.loadCanonicalConsumption({ paperId: report.paperId, consumerId: 'screen' })
  const groups = new Set((consumption?.selections ?? []).flatMap(selection => selection.groupIds ?? []))
  if (!groups.has(report.groupId)) throw memberReportError(404, 'MEMBER_REPORT_GROUP_UNAVAILABLE', '这份卷里找不到这组题。')
  // 选了某一题时，这道题必须属于这组题。
  // 统一存卷面资产的题号：题库里听力题加了卷号（question:<paperId>:listening:N，见 publisher.mjs bankQuestionId），
  // 整卷页发的是资产题号（question:listening:N），两边报同一题要并成一条。查题库时两种写法都试（同 api.mjs 读详情）。
  if (report.questionId !== null) {
    const scopedPrefix = `question:${report.paperId}:listening:`
    if (report.questionId.startsWith(scopedPrefix)) {
      report.questionId = `question:listening:${report.questionId.slice(scopedPrefix.length)}`
    }
    const found = withBank(context, db => {
      const has = db.prepare('SELECT 1 AS ok FROM questions WHERE id = ? AND group_id = ?')
      if (has.get(bankQuestionId(report.paperId, report.questionId), report.groupId) || has.get(report.questionId, report.groupId)) return true
      // 老数据：这组题在题库里一行题都没有时没法核对，放行（题组已核对属于这份卷）。
      return !db.prepare('SELECT 1 AS ok FROM questions WHERE group_id = ? LIMIT 1').get(report.groupId)
    })
    if (!found) throw memberReportError(404, 'MEMBER_REPORT_QUESTION_UNAVAILABLE', '这组题里找不到这道题。')
  }
  const userId = context.resolveDataUserId(context)
  const result = withUserDb(context, false, db => submitMemberReport(db, userId, report, { sourceAssetVersion }))
  // 小海湾：新开的报告递一枚扇贝，同一本地日同一份卷只一枚；合并进已有报告的不递。
  // 发放失败不影响报告本身；响应里的 keepsake 只在真的发了时有，页面据此在致谢下加「收进小海湾了」。
  let keepsake = null
  if (!result.merged && keepsakeEligible(context)) {
    const timeZone = requestTimeZone(request)
    const now = new Date()
    const granted = grantKeepsakeWithContext(context, userId, scallopGrant({ ...report, paperTitle: input?.paperTitle }, keepsakeDay(now, timeZone)), { now, timeZone })
    if (granted.granted) keepsake = { kind: granted.kind }
  }
  return { ...result, keepsake }
}

/** 我报告过、有结果了、还没看过的。个人空间首页的汇总也用它。 */
export function myReportEchoes(context) {
  const userId = context.resolveDataUserId(context)
  return withBank(context, bank => {
    const cache = new Map()
    const live = paperId => {
      if (!cache.has(paperId)) cache.set(paperId, livePublicVersion(bank, paperId))
      return cache.get(paperId)
    }
    return withUserDb(context, true, db => listMyEchoes(db, userId, { livePublicVersion: live }))
  })
}

function thanks({ context, match }) {
  let paperId
  try {
    paperId = decodeURIComponent(match[1])
  } catch {
    throw memberReportError(400, 'MEMBER_REPORT_INVALID', '卷子编号不对。')
  }
  if (!PAPER_ID.test(paperId)) throw memberReportError(400, 'MEMBER_REPORT_INVALID', '卷子编号不对。')
  const live = withBank(context, db => livePublicVersion(db, paperId))
  if (!live) return { paperId, reporters: 0 }
  return { paperId, reporters: withUserDb(context, true, db => countThankedReporters(db, paperId, live)) }
}

function inbox({ context, url }) {
  const status = url.searchParams.get('status') || 'open'
  const paperId = url.searchParams.get('paperId') || null
  if (paperId !== null && !PAPER_ID.test(paperId)) throw memberReportError(400, 'MEMBER_REPORT_INVALID', '卷子编号不对。')
  const limit = Number(url.searchParams.get('limit') || 200)
  return { items: withUserDb(context, true, db => listInbox(db, { status, paperId, limit })) }
}

function resolve({ context, input }) {
  const { ids, outcome, fixedInSourceVersion = null, resolutionNote = '' } = input || {}
  const resolvedBy = context.session?.username || (context.authMode === 'enforced' ? 'unknown' : 'local')
  return withUserDb(context, false, db => resolveMemberReports(db, { ids, outcome, fixedInSourceVersion, resolutionNote, resolvedBy }))
}

export function createMemberReportRoutes() {
  return [
    route('POST', /^\/api\/community\/reports$/, submit, { access: 'member', json: true }),
    route('GET', /^\/api\/community\/reports\/mine$/, ({ context }) => {
      const userId = context.resolveDataUserId(context)
      return { items: withUserDb(context, true, db => listMine(db, userId)) }
    }, { access: 'member' }),
    route('GET', /^\/api\/community\/reports\/echoes$/, ({ context }) => ({ echoes: myReportEchoes(context) }), { access: 'member' }),
    route('POST', /^\/api\/community\/reports\/echoes\/seen$/, ({ context, input }) => {
      const userId = context.resolveDataUserId(context)
      return withUserDb(context, false, db => markEchoesSeen(db, userId, input?.ids))
    }, { access: 'member', json: true }),
    route('GET', /^\/api\/community\/papers\/([^/]+)\/thanks$/, thanks, { access: 'member' }),
    route('GET', /^\/api\/import-agent-member-reports$/, inbox, { access: 'staff' }),
    route('POST', /^\/api\/import-agent-member-reports\/resolve$/, resolve, { access: 'staff', json: true }),
  ]
}
