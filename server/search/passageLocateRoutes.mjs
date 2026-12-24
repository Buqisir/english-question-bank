import { requestPublicationReader } from '../paper-canonical/visibility.mjs'
import { defineRoute } from '../router/index.mjs'
import { PASSAGE_LOCATE_MAX_CHARS } from '../../shared/passage-locate/fingerprint.mjs'

// GET /api/passage-locate?q=<一段英文>（F1 贴一段英文找原卷）。登录后可用，每人每分钟 30 次。
// 只返回这位读者能打开的当前发布版本；会员只见公开卷，Owner 还能看到软发布卷（visibility: 'staff'）。
export const PASSAGE_LOCATE_RPM = 30

function send(response, status, body, extra = {}) {
  if (response.destroyed || response.writableEnded) return
  response.writeHead(status, { 'cache-control': 'private, no-store', 'content-type': 'application/json; charset=utf-8', ...extra })
  response.end(JSON.stringify(body))
}

export function createPassageLocateRoutes({ getService, sharedState, now = () => Date.now() }) {
  return [
    defineRoute('GET', /^\/api\/passage-locate$/, async ({ response, url, context }) => {
      const service = getService()
      if (!service?.enabled) return send(response, 200, { state: 'disabled', results: [] })
      const userId = context.resolveDataUserId(context)
      const { allowed, retryAfterMs } = sharedState.admit('passage-locate', userId || 'anonymous',
        { limit: PASSAGE_LOCATE_RPM, windowMs: 60_000, at: now() })
      if (!allowed) {
        return send(response, 429, { error: '查得太快了，请稍后再试', code: 'PASSAGE_LOCATE_RATE_LIMITED' },
          { 'retry-after': String(Math.ceil(retryAfterMs / 1000)) })
      }
      const text = (url.searchParams.get('q') ?? '').slice(0, PASSAGE_LOCATE_MAX_CHARS)
      const reader = requestPublicationReader()
      // 只认这位读者此刻能读到的「当前」发布版本；侧库还没跟上新版本时宁可先不出。
      const canRead = ref => {
        const row = reader?.resolveReadablePublication(ref.paperId)
        return row && row.version_name === ref.versionName && row.publication_digest === ref.publicationDigest
          ? { visibility: row.visibility ?? 'public' } : false
      }
      try {
        send(response, 200, await service.locate(text, { canRead }))
      } catch (error) {
        // 线程在重启、排满或 3 秒没答：前端照旧走原来的找题。
        if (error.status !== 503) throw error
        send(response, 503, { error: '找原卷暂时不可用', code: 'PASSAGE_LOCATE_UNAVAILABLE', retryable: true }, { 'retry-after': '2' })
      }
    }),
  ]
}
