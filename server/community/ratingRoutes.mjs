// 卷子和题组的两维评价接口（社区共建 C2，T2）：
//   GET /api/community/ratings?kind=paper|group&id=…&paperId=…   本人能不能评、本人那一票、人数；评过且满 5 人才带分布
//   PUT /api/community/ratings  { kind, id, paperId, quality, difficulty, reasons[], paperTitle?, label? }  评或改评
// 只对 public 卷（软发布卷不参与，规划约束）；题组要属于这份卷（题库归属索引）。用过才能评（community_usage）。
// 列表行要的「12 人评 · 值得做 83% · 比高考略难」走批量的 GET /api/community/summary（communityRoutes.mjs）。
import { defineRoute } from '../router/index.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import { grantKeepsakeWithContext, keepsakeEligible, requestTimeZone } from '../my-space/keepsakes.mjs'
import { livePublicVersion } from './reportRoutes.mjs'
import {
  normalizeRatingInput, ratingError, readMyRating, readRatingTarget, submitRating, RATING_DISPLAY_MIN, RATING_KINDS,
} from './ratings.mjs'
import { hasUsedGroup, hasUsedPaper, isCommunityGroupId, isCommunityPaperId, resolveGroupPaperIds } from './usageStore.mjs'

const BODY_LIMIT = 4_000

function signedInMember(context) {
  return context.session?.accountKind === 'human' && ['owner', 'member'].includes(context.session?.role)
}

function withBank(context, action) {
  const db = context.openDatabase({ readOnly: true })
  try { return action(db) } finally { db.close() }
}

function withUserDb(context, readOnly, action) {
  const db = context.openUserDatabase({ readOnly })
  try { return action(db) } finally { db.close() }
}

/** 这份卷是公开的、（题组时）这个题组属于这份卷；不是就 404，不说为什么（不泄露软发布卷是否存在）。 */
function assertRatable(context, { kind, id, paperId }) {
  const ok = withBank(context, db => {
    if (!livePublicVersion(db, paperId)) return false
    if (kind === 'paper') return true
    return (resolveGroupPaperIds(db, [id]).get(id) ?? []).includes(paperId)
  })
  if (!ok) throw ratingError(404, 'COMMUNITY_RATING_UNAVAILABLE', '这份卷还没公开，暂时不能评价。')
}

function view(db, userId, target) {
  const eligible = target.kind === 'paper' ? hasUsedPaper(db, userId, target.id) : hasUsedGroup(db, userId, target.id)
  const mine = readMyRating(db, userId, target.kind, target.id)
  const { ratedBy, summary, distribution } = readRatingTarget(db, target.kind, target.id)
  return {
    kind: target.kind,
    id: target.id,
    threshold: RATING_DISPLAY_MIN,
    eligible,
    mine,
    ratedBy,
    summary,
    // 评完才看得到大家怎么看。
    distribution: mine ? distribution : null,
  }
}

function readTarget(url) {
  const kind = url.searchParams.get('kind')
  const id = url.searchParams.get('id') || ''
  const paperId = kind === 'paper' ? id : url.searchParams.get('paperId') || ''
  if (!RATING_KINDS.includes(kind) || !(kind === 'paper' ? isCommunityPaperId(id) : isCommunityGroupId(id)) || !isCommunityPaperId(paperId)) {
    throw ratingError(400, 'COMMUNITY_RATING_INVALID', '卷或题组编号格式不对。')
  }
  return { kind, id, paperId }
}

function route(method, pattern, handle, { json = false } = {}) {
  return defineRoute(method, pattern, async ({ request, response, context, url }) => {
    response.setHeader('cache-control', 'private, no-store')
    if (context.authMode === 'enforced' && !signedInMember(context)) {
      context.sendJson(response, 401, { error: '登录后才能评价。', code: 'COMMUNITY_RATING_LOGIN_REQUIRED' })
      return
    }
    try {
      let input
      if (method !== 'GET') assertSameOrigin(request, { publicOrigin: context.paperTranslation?.config?.publicOrigin })
      if (json) {
        assertJsonContentType(request)
        try { input = await context.readJsonBody(request, { maxBytes: BODY_LIMIT }) } catch (error) {
          if (error.message !== 'Invalid JSON body') throw error
          throw ratingError(400, 'COMMUNITY_RATING_INVALID', '请求正文不是有效的 JSON。')
        }
      }
      context.sendJson(response, 200, await handle({ request, context, input, url }))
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

function read({ context, url }) {
  const target = readTarget(url)
  assertRatable(context, target)
  const userId = context.resolveDataUserId(context)
  return withUserDb(context, true, db => view(db, userId, target))
}

function cleanText(value, max) {
  return typeof value === 'string' ? [...value.replace(/[\u0000-\u001f\u007f]/g, '').trim()].slice(0, max).join('') : ''
}

function write({ request, context, input }) {
  const rating = normalizeRatingInput(input)
  assertRatable(context, rating)
  const userId = context.resolveDataUserId(context)
  const result = withUserDb(context, false, db => {
    const used = rating.kind === 'paper' ? hasUsedPaper(db, userId, rating.id) : hasUsedGroup(db, userId, rating.id)
    if (!used) {
      throw ratingError(403, 'COMMUNITY_RATING_NOT_USED',
        rating.kind === 'paper' ? '把这份卷的题组进草稿卷、收进题本或下载过整卷 PDF 以后才能评。' : '把这篇组进草稿卷或收进题本以后才能评。')
    }
    const outcome = submitRating(db, userId, rating)
    return { ...view(db, userId, rating), created: outcome.created, changed: outcome.changed }
  })
  // 小海湾：第一次评一个对象种一朵小花，一天最多一朵（同一种 12 小时内不再发）；改评不发。发放失败不影响评价。
  let keepsake = null
  if (result.created && keepsakeEligible(context)) {
    const timeZone = requestTimeZone(request)
    const granted = grantKeepsakeWithContext(context, userId, {
      kind: 'flower',
      sourceKey: `flower:${rating.kind}:${rating.id}`,
      paperId: rating.paperId,
      groupId: rating.kind === 'group' ? rating.id : null,
      detail: { paperTitle: cleanText(input?.paperTitle, 80), label: cleanText(input?.label, 80) },
      dailyLimit: 1,
    }, { now: new Date(), timeZone })
    if (granted.granted) keepsake = { kind: granted.kind }
  }
  return { ...result, keepsake }
}

export function createCommunityRatingRoutes() {
  return [
    route('GET', /^\/api\/community\/ratings$/, read),
    route('PUT', /^\/api\/community\/ratings$/, write, { json: true }),
  ]
}
