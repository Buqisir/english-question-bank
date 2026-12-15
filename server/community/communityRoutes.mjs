import { defineRoute } from '../router/index.mjs'
import { groupHidden, paperHidden } from '../paper-canonical/visibility.mjs'
import { communitySummaryEpoch, ratingPaperIdsForGroups, readRatingSummary } from './ratings.mjs'
import { isCommunityGroupId, isCommunityPaperId, readCommunityUsageSummary, usagePaperIdsForGroups } from './usageStore.mjs'

// 一次最多问这么多编号。编号放在查询串里，按最长约 60 字符算，120 个约 7 KB，
// 加上 Cookie 仍在 Node 默认 16 KB 请求头上限以内；前端每批 80 个。
export const COMMUNITY_SUMMARY_MAX_IDS = 120
const CACHE_TTL_MS = 5 * 60_000
const CACHE_MAX_ENTRIES = 500

function splitIds(url, name) {
  return [...new Set((url.searchParams.get(name) || '').split(',').map(value => value.trim()).filter(Boolean))]
}

function bad(response, context, message) {
  context.sendJson(response, 400, { error: message, code: 'COMMUNITY_SUMMARY_REQUEST_INVALID' })
}

// 调用者读得到的卷和题组：复用整卷可见性（公开卷人人可读，软发布卷只有 Owner 读得到）。
// 读不到的编号当作没有，不回人数。
const defaultVisibility = { paperHidden: id => Boolean(paperHidden(id)), groupHidden: id => Boolean(groupHidden(id)) }

// GET /api/community/summary?papers=a,b&groups=c,d
// 跨用户只读汇总（ADR-0029）。只给登录的人类成员；返回满门槛的人数，不返回任何个人记录。
// 缓存的是不分人的原始人数（进程内几分钟）；可见性每次请求按调用者现算，所以 Owner 查过的
// 软发布卷人数不会被成员从缓存里拿到。
export function createCommunityRoutes({ openUserDatabase, now = () => new Date(), visibility = defaultVisibility }) {
  const cache = new Map()

  function cached(key, compute) {
    const at = now().getTime()
    const hit = cache.get(key)
    if (hit && hit.expiresAt > at) return hit.value
    const value = compute()
    if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value)
    cache.set(key, { value, expiresAt: at + CACHE_TTL_MS })
    return value
  }

  return [
    defineRoute('GET', /^\/api\/community\/summary$/, ({ response, url, context }) => {
      response.setHeader('cache-control', 'private, no-store')
      if (context.authMode === 'enforced'
        && (context.session?.accountKind !== 'human' || !['owner', 'member'].includes(context.session?.role))) {
        context.sendJson(response, 401, { error: 'not_authenticated' })
        return
      }
      const paperIds = splitIds(url, 'papers')
      const groupIds = splitIds(url, 'groups')
      if (paperIds.length + groupIds.length > COMMUNITY_SUMMARY_MAX_IDS) {
        bad(response, context, `一次最多查询 ${COMMUNITY_SUMMARY_MAX_IDS} 个编号`)
        return
      }
      if (!paperIds.every(isCommunityPaperId) || !groupIds.every(isCommunityGroupId)) {
        bad(response, context, '卷或题组编号格式不对')
        return
      }
      const key = `${communitySummaryEpoch()}|${[...paperIds].sort().join(',')}|${[...groupIds].sort().join(',')}`
      const { summary, groupPapers, ratings, ratingGroupPapers } = cached(key, () => {
        const userDb = openUserDatabase({ readOnly: true })
        try {
          return {
            summary: readCommunityUsageSummary(userDb, { paperIds, groupIds, now: now() }),
            groupPapers: usagePaperIdsForGroups(userDb, groupIds),
            // 两维评价（C2）：满 5 人的对象才在里面；同一套可见性过滤。
            ratings: readRatingSummary(userDb, { paperIds, groupIds }),
            ratingGroupPapers: ratingPaperIdsForGroups(userDb, groupIds),
          }
        } finally {
          userDb.close()
        }
      })
      const hiddenPaper = new Map()
      const isPaperHidden = id => {
        if (!hiddenPaper.has(id)) hiddenPaper.set(id, visibility.paperHidden(id))
        return hiddenPaper.get(id)
      }
      const visiblePapers = map => Object.fromEntries(Object.entries(map).filter(([id]) => !isPaperHidden(id)))
      const visibleGroups = (map, owned) => Object.fromEntries(Object.entries(map).filter(([id]) => {
        if (visibility.groupHidden(id)) return false
        const owners = owned.get(id) ?? []
        return !owners.length || owners.some(paperId => !isPaperHidden(paperId))
      }))
      context.sendJson(response, 200, {
        ...summary,
        papers: visiblePapers(summary.papers),
        groups: visibleGroups(summary.groups, groupPapers),
        ratings: {
          threshold: ratings.threshold,
          papers: visiblePapers(ratings.papers),
          groups: visibleGroups(ratings.groups, ratingGroupPapers),
        },
      })
    }),
  ]
}
