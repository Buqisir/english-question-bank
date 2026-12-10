import { defineRoute } from '../router/index.mjs'
import { isCommunityGroupId, isCommunityPaperId, readCommunityUsageSummary } from './usageStore.mjs'

// 一次最多问这么多编号：找题列表一页的卷和题组都放得下，又挡住一次拉全库。
export const COMMUNITY_SUMMARY_MAX_IDS = 300
const CACHE_TTL_MS = 5 * 60_000
const CACHE_MAX_ENTRIES = 500

function splitIds(url, name) {
  return [...new Set((url.searchParams.get(name) || '').split(',').map(value => value.trim()).filter(Boolean))]
}

function bad(response, context, message) {
  context.sendJson(response, 400, { error: message, code: 'COMMUNITY_SUMMARY_REQUEST_INVALID' })
}

// GET /api/community/summary?papers=a,b&groups=c,d
// 跨用户只读汇总（ADR-0029）。只给登录的人类成员；返回满门槛的人数，不返回任何个人记录。
// 进程内缓存几分钟：同一组编号在缓存期内不重复数，人数晚几分钟更新可以接受。
export function createCommunityRoutes({ openUserDatabase, now = () => new Date() }) {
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
      const key = `${[...paperIds].sort().join(',')}|${[...groupIds].sort().join(',')}`
      const summary = cached(key, () => {
        const userDb = openUserDatabase({ readOnly: true })
        try {
          return readCommunityUsageSummary(userDb, { paperIds, groupIds, now: now() })
        } finally {
          userDb.close()
        }
      })
      context.sendJson(response, 200, summary)
    }),
  ]
}
