// 听力连读标注接口：
//   GET /api/listening-connected-speech?paperId=&segmentId=  当前请求能看到的那一版卷子的连读标注（segmentId 可省）
//   PUT /api/listening-connected-speech/:paperId              导题机器送审后上传一卷（Owner 或导题 Agent 账号）
// 标注不含原文文字，只有句 id、在原文里的位置、类型、实际读音和时间；卷子不可见时当没有。
import { publicErrorMessage } from '../publicError.mjs'
import { defineRoute } from '../router/index.mjs'

const UPLOAD_MAX_BYTES = 2_000_000
const SEGMENT_ID_PATTERN = /^[a-z0-9][a-z0-9:_-]{0,127}$/

async function readMarks({ response, context, url }) {
  response.setHeader('cache-control', 'private, no-store')
  if (!context.connectedSpeechStore) {
    context.sendJson(response, 503, { error: '连读标注存储未启用' })
    return
  }
  const paperId = url.searchParams.get('paperId') || ''
  const segmentId = url.searchParams.get('segmentId') || null
  if (segmentId !== null && !SEGMENT_ID_PATTERN.test(segmentId)) {
    context.sendJson(response, 400, { error: 'segmentId 格式不对' })
    return
  }
  try {
    const result = context.connectedSpeechStore.readForPaper(paperId, { segmentId })
    context.sendJson(response, 200, result ?? { paperId, segments: {}, matched: 0, dropped: 0 })
  } catch (error) {
    const status = error.status || 500
    context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message })
  }
}

async function upload({ request, response, match, context }) {
  const session = context.session
  const allowed = (session?.role === 'owner' && session?.accountKind === 'human') || session?.accountKind === 'import_agent'
  if (context.authMode === 'enforced' && !allowed) {
    context.sendJson(response, 403, { error: 'forbidden' })
    return
  }
  if (!context.connectedSpeechStore) {
    context.sendJson(response, 503, { error: '连读标注存储未启用' })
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
    context.sendJson(response, 200, { ok: true, ...context.connectedSpeechStore.writePaper(paperId, body) })
  } catch (error) {
    const status = error.status || 500
    context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message })
  }
}

export function createConnectedSpeechRoutes() {
  return [
    defineRoute('GET', /^\/api\/listening-connected-speech$/, readMarks),
    defineRoute('PUT', /^\/api\/listening-connected-speech\/([^/]+)$/, upload),
  ]
}
