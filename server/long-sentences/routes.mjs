// 预制的长难句分析接口（BUB-723）：
//   GET /api/long-sentences?paperId=   当前请求看得到的那份卷的长难句和分析；看不到、没有都是空数组
//   PUT /api/long-sentences/:paperId   整份写入一卷（Owner 或导题 Agent 账号），见 store.mjs 的 validateLongSentences
//   GET /api/long-sentences/papers     哪些卷有、各几句（同上）
//   GET /api/long-sentences/:paperId   存着的原样，形状同 PUT 的内容（同上）
import { publicErrorMessage } from '../publicError.mjs'
import { runNamed } from '../observability.mjs'
import { defineRoute } from '../router/index.mjs'

const UPLOAD_MAX_BYTES = 4_000_000

function sendError(context, response, error) {
  const status = error.status || (error instanceof URIError ? 400 : 500)
  context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message })
}

function readSentences({ response, context, url }) {
  response.setHeader('cache-control', 'private, no-store')
  if (!context.longSentencesStore) {
    context.sendJson(response, 503, { error: '长难句分析存储未启用' })
    return
  }
  const paperId = url.searchParams.get('paperId') || ''
  try {
    context.sendJson(response, 200, { paperId, sentences: runNamed('long-sentences:read', () => context.longSentencesStore.readForPaper(paperId)) })
  } catch (error) {
    sendError(context, response, error)
  }
}

/** 管稿子的接口：不是 Owner 或导题 Agent 账号、存储没开，都在这里回掉。 */
function refused({ response, context }) {
  const session = context.session
  const allowed = (session?.role === 'owner' && session?.accountKind === 'human') || session?.accountKind === 'import_agent'
  if (context.authMode === 'enforced' && !allowed) context.sendJson(response, 403, { error: 'forbidden' })
  else if (!context.longSentencesStore) context.sendJson(response, 503, { error: '长难句分析存储未启用' })
  else return false
  return true
}

function listPapers({ response, context }) {
  if (refused({ response, context })) return
  try {
    context.sendJson(response, 200, { papers: runNamed('long-sentences:papers', () => context.longSentencesStore.listPapers()) })
  } catch (error) {
    sendError(context, response, error)
  }
}

function readStored({ response, match, context }) {
  if (refused({ response, context })) return
  try {
    const stored = context.longSentencesStore.readStored(decodeURIComponent(match[1]))
    if (stored) context.sendJson(response, 200, stored)
    else context.sendJson(response, 404, { error: '这份卷没有长难句分析' })
  } catch (error) {
    sendError(context, response, error)
  }
}

async function upload({ request, response, match, context }) {
  if (refused({ response, context })) return
  let body
  try {
    body = await context.readJsonBody(request, { maxBytes: UPLOAD_MAX_BYTES })
  } catch (error) {
    context.sendJson(response, 400, { error: error.message || '请求不对' })
    return
  }
  try {
    context.sendJson(response, 200, { ok: true, ...runNamed('long-sentences:write-paper', () => context.longSentencesStore.writePaper(decodeURIComponent(match[1]), body)) })
  } catch (error) {
    sendError(context, response, error)
  }
}

export function createLongSentencesRoutes() {
  return [
    defineRoute('GET', /^\/api\/long-sentences$/, readSentences),
    defineRoute('GET', /^\/api\/long-sentences\/papers$/, listPapers),
    defineRoute('GET', /^\/api\/long-sentences\/([^/]+)$/, readStored),
    defineRoute('PUT', /^\/api\/long-sentences\/([^/]+)$/, upload),
  ]
}
