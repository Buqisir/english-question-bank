// 判义队列接口（獭獭词典第 4 期，只给 Owner 和导题账号）：
//   GET  /api/paper-dictionary/sense-queue            已建索引的卷及各自待判处数
//        可选 ?include=stale：另数每卷要重判的处（BUB-604）；不带时不数，stale 为 null，总表不等 worker
//   GET  /api/paper-dictionary/sense-queue/:paperId   一份卷的待判清单（原句、候选词条和义项、是否在预算内）
//        可选 ?kind=phrase|word&limit=N&cursor=C：筛短语/单词处、按位置分页（返回带 nextCursor；kind=word 每处带 inPhrase）。
//        查库、拼装、序列化都在词典第二档 worker 里（和词条接口合用一个 worker，主线程只转发字节）；
//        词典停用时（脚本）照旧在本线程算。
//   POST /api/paper-dictionary/sense-annotations      写回义项 { source, ruleVersion, rows }
// 导题账号能看软发布卷和答案，所以这里按员工、能看答案的口径读库。
import { publicErrorMessage } from '../publicError.mjs'
import { defineRoute } from '../router/index.mjs'
import { senseProjectionOf } from './otterEntryProjection.mjs'
import { createInsightsWorkerClient, otterIndexFilePath, sharedInsightsClient } from './otterInsightsClient.mjs'
import { listQueuePapers, pendingForPaper, queuePage, queuePageOptions, readGaokaoSingleSenseAllow, readSenseEntries, readSensePriority, writeSenseRows } from './senseQueue.mjs'

const WRITE_MAX_BYTES = 4_000_000
const STALE_WAIT_MS = 5000
// 进程启动时间（ISO）：只放在这些员工/导题账号接口的响应头里，不进公开的 /api/health。
// 集中判义据此分辨「刚重启、页缓存是冷的」和「站点真的变慢」（重启后 5 分钟内的超时线先等 2 分钟重试一次）。
export const PROCESS_STARTED_AT = new Date(Date.now() - process.uptime() * 1000).toISOString()
export const STARTED_AT_HEADER = 'x-eqb-started-at'
const PAPER_ID_PATTERN = /^paper-[a-zA-Z0-9-]{1,160}$/

function allowed(context) {
  const session = context.session
  return context.authMode !== 'enforced'
    || (session?.role === 'owner' && session?.accountKind === 'human') || session?.accountKind === 'import_agent'
}

const sendBody = (response, status, body) => {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  response.end(Buffer.from(body))
}
// worker 这边可重试的失败回 503 + retry-after；别的（SQL 错误、代码问题）照旧 500。
const RETRYABLE = new Set(['OTTER_INSIGHTS_DOWN', 'OTTER_INSIGHTS_TIMEOUT', 'OTTER_INDEX_NOT_READY', 'OTTER_META_UNAVAILABLE'])

export function createSenseQueueRoutes({ rootDir, logger = console, insights = null }) {
  let ownEntries = null
  let priority = null
  let gaokaoSingle = null
  let ownClient = null
  // 义项投影按词典对象（senseEntries）做一次；词典重载了就重做。
  const projections = new WeakMap()
  const projectionOf = senseEntries => {
    if (!projections.has(senseEntries)) {
      const stats = {}
      const made = senseProjectionOf(senseEntries, { stats }).then(bytes => {
        logger.info?.(`[sense-queue] sense projection ${stats.entries} entries, ${stats.bytes} bytes in ${stats.ms} ms on the main thread (worst slice ${stats.worstSliceMs} ms)`)
        return bytes
      })
      made.catch(() => projections.delete(senseEntries))
      projections.set(senseEntries, made)
    }
    return projections.get(senseEntries)
  }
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
    gaokaoSingle ??= readGaokaoSingleSenseAllow(rootDir)
    return { entries, priority, gaokaoSingle }
  }
  // 服务里用词条接口建好的那个 worker；没有登记时（测试、只开判义接口）自己起一个同样的。
  const clientOf = (context, index) => otterIndexFilePath(index)
    ? insights ?? sharedInsightsClient(context) ?? (ownClient ??= createInsightsWorkerClient({ rootDir, logger })) : null
  // 总表的 stale（BUB-604）：数不出来（worker 忙、索引还没建好）就给 null，总表照常出。
  async function staleCounts(context, index) {
    const loaded = context.paperDictionary?.otter?.senseEntries
    const client = loaded ? clientOf(context, index) : null
    if (!client) return null
    try {
      return (await client.call(index, 'senseQueueStale', {}, { senses: projectionOf(loaded), timeoutMs: STALE_WAIT_MS })).counts
    } catch (error) {
      logger.warn?.(`[sense-queue] stale counts unavailable: ${error.message}`)
      return null
    }
  }
  const guard = handler => async args => {
    const { response, context } = args
    response.setHeader('cache-control', 'private, no-store')
    if (!allowed(context)) {
      context.sendJson(response, 403, { error: 'forbidden' })
      return
    }
    response.setHeader(STARTED_AT_HEADER, PROCESS_STARTED_AT)
    const index = context.otterIndex
    if (!index?.ready || !index.db) {
      context.sendJson(response, 503, { error: '獭獭词典出现索引还没启用', code: 'OTTER_INDEX_NOT_READY' })
      return
    }
    try {
      await handler({ ...args, index })
    } catch (error) {
      const status = error.status || 500
      if (status === 503 && !error.noRetry) response.setHeader('retry-after', '1')
      context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message })
    }
  }
  return [
    defineRoute('GET', /^\/api\/paper-dictionary\/sense-queue$/, guard(async ({ response, context, url, index }) => {
      context.sendJson(response, 200, { papers: listQueuePapers(index, url?.searchParams.get('include') === 'stale' ? await staleCounts(context, index) : null) })
    })),
    defineRoute('GET', /^\/api\/paper-dictionary\/sense-queue\/([^/]+)$/, guard(async ({ response, context, match, url, index }) => {
      let paperId = ''
      try { paperId = decodeURIComponent(match[1]) } catch { /* 坏的 URL 编码按格式不对处理 */ }
      if (!PAPER_ID_PATTERN.test(paperId)) {
        context.sendJson(response, 400, { error: 'paperId 格式不对' })
        return
      }
      let page
      try { page = queuePageOptions(url?.searchParams) } catch (error) {
        context.sendJson(response, 400, { error: error.message })
        return
      }
      const loaded = context.paperDictionary?.otter?.senseEntries
      const client = loaded ? clientOf(context, index) : null
      if (client) {
        let value
        const started = performance.now()
        try {
          value = await client.call(index, 'senseQueuePaper', { paperId, ...page }, { senses: projectionOf(loaded) })
        } catch (error) {
          if (RETRYABLE.has(error.code)) throw Object.assign(new Error(error.message), { status: 503, code: error.code })
          // 多次内存超限停用：要等服务重启，503 但不带 Retry-After（和词条接口一致）。
          if (error.code === 'OTTER_INSIGHTS_HALTED') throw Object.assign(new Error(error.message), { status: 503, code: error.code, noRetry: true })
          throw error
        }
        // 服务端用时（毫秒）：total 含在 worker 里排队，worker 是算这份清单用的，slice 是最长一次没让出。判义客户端按它分清是服务慢还是网络慢。
        const { ms = 0, worstSliceMs = 0 } = value.timing ?? {}
        response.setHeader('server-timing', `total;dur=${Math.round(performance.now() - started)}, worker;dur=${Math.round(ms)}, slice;dur=${Math.round(worstSliceMs)}`)
        if (value.status === 404) context.sendJson(response, 404, { error: '这份卷还没建索引' })
        else sendBody(response, 200, value.body)
        return
      }
      const { entries: all, priority: first, gaokaoSingle } = load(context)
      const result = queuePage(pendingForPaper(index, all, paperId, { priority: first, strays: page.strays, gaokaoSingle }), page)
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
    }), { longJob: 'sense-write' }),
  ]
}
