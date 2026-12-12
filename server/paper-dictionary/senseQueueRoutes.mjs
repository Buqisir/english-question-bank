// 判义队列接口（獭獭词典第 4 期，只给 Owner 和导题账号）：
//   GET  /api/paper-dictionary/sense-queue            已建索引的卷及各自待判处数
//   GET  /api/paper-dictionary/sense-queue/:paperId   一份卷的待判清单（原句、候选词条和义项、是否在预算内）
//   POST /api/paper-dictionary/sense-annotations      写回义项 { source, ruleVersion, rows }
// 导题账号能看软发布卷和答案，所以这里按员工、能看答案的口径读库。
import { publicErrorMessage } from '../publicError.mjs'
import { defineRoute } from '../router/index.mjs'
import { listQueuePapers, pendingForPaper, readSenseEntries, readSensePriority, writeSenseRows } from './senseQueue.mjs'

const WRITE_MAX_BYTES = 4_000_000
const PAPER_ID_PATTERN = /^paper-[a-zA-Z0-9-]{1,160}$/

function allowed(context) {
  const session = context.session
  return context.authMode !== 'enforced'
    || (session?.role === 'owner' && session?.accountKind === 'human') || session?.accountKind === 'import_agent'
}

export function createSenseQueueRoutes({ rootDir }) {
  let ownEntries = null
  let priority = null
  // BUB-491: the entries come from the otter dictionary the server already loaded asynchronously; reading the
  // ~6,200 entry files here on the first request held the event loop ~0.5 s cold. Only with the dictionary
  // switched off does this route read them itself, as before.
  const load = context => {
    const dictionary = context.paperDictionary
    let entries = dictionary?.otter?.senseEntries
    if (!entries) {
      if (dictionary && dictionary.otterStatus?.() !== 'disabled') {
        throw Object.assign(new Error('词典还没准备好，请稍后重试'), { status: 503, code: 'DICTIONARY_UNAVAILABLE' })
      }
      entries = ownEntries ??= readSenseEntries(rootDir)
    }
    priority ??= readSensePriority(rootDir)
    return { entries, priority }
  }
  const guard = handler => async args => {
    const { response, context } = args
    response.setHeader('cache-control', 'private, no-store')
    if (!allowed(context)) {
      context.sendJson(response, 403, { error: 'forbidden' })
      return
    }
    const index = context.otterIndex
    if (!index?.ready || !index.db) {
      context.sendJson(response, 503, { error: '獭獭词典出现索引还没启用', code: 'OTTER_INDEX_NOT_READY' })
      return
    }
    try {
      await handler({ ...args, index })
    } catch (error) {
      const status = error.status || 500
      if (status === 503) response.setHeader('retry-after', '1')
      context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message })
    }
  }
  return [
    defineRoute('GET', /^\/api\/paper-dictionary\/sense-queue$/, guard(({ response, context, index }) => {
      context.sendJson(response, 200, { papers: listQueuePapers(index) })
    })),
    defineRoute('GET', /^\/api\/paper-dictionary\/sense-queue\/([^/]+)$/, guard(({ response, context, match, index }) => {
      let paperId = ''
      try { paperId = decodeURIComponent(match[1]) } catch { /* 坏的 URL 编码按格式不对处理 */ }
      if (!PAPER_ID_PATTERN.test(paperId)) {
        context.sendJson(response, 400, { error: 'paperId 格式不对' })
        return
      }
      const { entries: all, priority: first } = load(context)
      const result = pendingForPaper(index, all, paperId, { priority: first })
      if (!result) context.sendJson(response, 404, { error: '这份卷还没建索引' })
      else context.sendJson(response, 200, result)
    })),
    defineRoute('POST', /^\/api\/paper-dictionary\/sense-annotations$/, guard(async ({ request, response, context, index }) => {
      let body
      try {
        body = await context.readJsonBody(request, { maxBytes: WRITE_MAX_BYTES })
      } catch (error) {
        context.sendJson(response, 400, { error: error.message || '请求不对' })
        return
      }
      context.sendJson(response, 200, { ok: true, ...(await writeSenseRows(index, load(context).entries, body)) })
    })),
  ]
}
