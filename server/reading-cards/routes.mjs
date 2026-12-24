// 阅读小卡接口（BUB-647）：
//   GET /api/reading-cards?paperId=   当前请求看得到的那份卷的小卡；看不到、没有卡都是空数组。出处只留给审稿，不发。
//   PUT /api/reading-cards/:paperId   整份写入一卷（Owner 或导题 Agent 账号），见 store.mjs 的 writePaper
import { publicErrorMessage } from '../publicError.mjs'
import { defineRoute } from '../router/index.mjs'

const UPLOAD_MAX_BYTES = 2_000_000

function sendError(context, response, error) {
  const status = error.status || 500
  context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message })
}

async function readCards({ response, context, url }) {
  response.setHeader('cache-control', 'private, no-store')
  if (!context.readingCardsStore) {
    context.sendJson(response, 503, { error: '阅读小卡存储未启用' })
    return
  }
  const paperId = url.searchParams.get('paperId') || ''
  try {
    context.sendJson(response, 200, { paperId, cards: context.readingCardsStore.readForPaper(paperId) })
  } catch (error) {
    sendError(context, response, error)
  }
}

async function upload({ request, response, match, context }) {
  const session = context.session
  const allowed = (session?.role === 'owner' && session?.accountKind === 'human') || session?.accountKind === 'import_agent'
  if (context.authMode === 'enforced' && !allowed) {
    context.sendJson(response, 403, { error: 'forbidden' })
    return
  }
  if (!context.readingCardsStore) {
    context.sendJson(response, 503, { error: '阅读小卡存储未启用' })
    return
  }
  let paperId
  let body
  try {
    paperId = decodeURIComponent(match[1])
    body = await context.readJsonBody(request, { maxBytes: UPLOAD_MAX_BYTES })
  } catch (error) {
    context.sendJson(response, 400, { error: error.message || '请求不对' })
    return
  }
  try {
    context.sendJson(response, 200, { ok: true, ...context.readingCardsStore.writePaper(paperId, body) })
  } catch (error) {
    sendError(context, response, error)
  }
}

export function createReadingCardsRoutes() {
  return [
    defineRoute('GET', /^\/api\/reading-cards$/, readCards),
    defineRoute('PUT', /^\/api\/reading-cards\/([^/]+)$/, upload),
  ]
}
