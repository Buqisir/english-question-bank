// 獭獭词典第二档的只读接口（方案 https://claude.ai/artifact/DTp31GLMv9yP9pRnr3cy79）：
//   GET /api/paper-dictionary/papers/:paperId/difficulty   每篇正文的词汇覆盖率、档位、超纲词
//   GET /api/paper-dictionary/entries/:id/collocations     真题正文里前后常见的词（logDice）
//   GET /api/paper-dictionary/entries/:id/heard            听力原文里含这个词的句子（时间、录音、连读标记）
//   GET /api/paper-dictionary/entries/:id/co-options       完形里常和它同组做选项的词
// 全部只读 otter.sqlite；索引没启用时返回 503，前端整节不出。
// 要词条元数据的四个（难度、分档、搭配、完形同组）只在 worker 线程里算（otterInsightsWorker.mjs），主线程只转发、缓存结果：
// 12-11 生产事故里，元数据在主线程同步读（169 MB，卡 7.6 s）、分档在主线程按卷算（52 s 里 40 多次 100–150 ms）。
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { defineRoute } from '../router/index.mjs'
import { publishedAssetPaths } from '../paper-canonical/visibility.mjs'
import { sentenceTextSha } from './otterIndexer.mjs'
import { heardSentences } from './otterInsights.mjs'
import { createInsightsWorkerClient } from './otterInsightsClient.mjs'
import { otterViewerFromRequest } from './otterViewer.mjs'

const ID = /^[a-z0-9][a-z0-9._:-]{0,127}$/u
const ENTRY = /^[wp]:[a-z0-9'’._-]{1,120}$/u

function send(response, status, body, headers = {}) {
  if (response.destroyed || response.writableEnded) return
  response.writeHead(status, { 'cache-control': 'private, no-store', 'content-type': 'application/json; charset=utf-8', ...headers })
  response.end(JSON.stringify(body))
}

// 一份卷的听力原文句子时间、录音地址和连读标记；看不到这份卷或没有讲评时为 null。
export function listeningReader({ paperAssetsDir, connectedSpeechStore }) {
  return paperId => {
    const paths = publishedAssetPaths(paperAssetsDir, paperId)
    if (!paths) return null
    const file = path.join(paths.baseDir, 'analyses', 'listening-analysis-v1.json')
    if (!existsSync(file)) return null
    let analysis
    try { analysis = JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
    if (analysis.schemaVersion !== 'listening-analysis-v1' || analysis.paperId !== paperId) return null
    const sentences = new Map()
    for (const material of Object.values(analysis.materials ?? {})) {
      for (const sentence of material.sentences ?? []) {
        const pass = sentence.passes?.[0]
        if (pass && Number.isFinite(pass.start) && Number.isFinite(pass.end)) {
          sentences.set(sentence.id, { start: pass.start, end: pass.end, textSha: sentenceTextSha(sentence.en) })
        }
      }
    }
    const marks = new Map()
    const accent = new Map()
    let bound = null
    try { bound = connectedSpeechStore?.readForPaper(paperId) ?? null } catch { bound = null }
    for (const segment of Object.values(bound?.segments ?? {})) {
      for (const [id, list] of Object.entries(segment.sentences ?? {})) {
        marks.set(id, list)
        accent.set(id, segment.accent)
      }
    }
    // 录音和讲评取自同一个发布目录（latest 或 versions/vN），时间才对得上。
    const dir = path.relative(paperAssetsDir, paths.baseDir).split(path.sep).join('/')
    return { sentences, marks, accent, audioUrl: `/paper-assets/${dir}/listening/playback.mp3` }
  }
}

// 缓存戳：优先用索引的 generation（建卷、撤卷、失败、写判义、重算都加 1）；没有该字段的旧索引退回内容指纹。
// 内容指纹：卷数、卷编号总长、最新建索引时间、判义行数和最新判义时间。撤卷（removePaper 不更新
// last_indexed_at）、换可见范围、写判义都会改变它，缓存随之失效。
function indexStamp(index) {
  if (Number.isInteger(index?.generation)) return `g${index.generation}`
  return indexFingerprint(index?.db)
}

function indexFingerprint(db) {
  if (!db) return ''
  const papers = db.prepare('SELECT COUNT(*) AS n, TOTAL(LENGTH(paper_id)) AS len, MAX(indexed_at) AS at FROM paper_index').get()
  const senses = db.prepare('SELECT COUNT(*) AS n, MAX(annotated_at) AS at FROM sense_annotation').get()
  return [papers.n, papers.len, papers.at, senses.n, senses.at].join('|')
}

// 分档按卷缓存（worker 里，落盘），索引戳变了也只重算换了版本的卷。索引戳每批判义都会变，
// 有旧结果时至少隔这么久才再走一遍（只是兜底，一遍通常只读卷表）。
export const GROUP_BANDS_MIN_INTERVAL_MS = 60 * 1000

// 主线程每个请求里的同步部分超过这么久就记一条日志（从接口入口包到交给 worker / 返回）。
const MAIN_THREAD_WARN_MS = 50

// insights：{ call(index, op, args, options) → Promise }，默认是 worker 客户端（第一次用时起 worker）。测试可传本线程实现。
// metaRoutes：false 时这四个接口回 503 不带 Retry-After（应急开关，环境变量 QUESTION_BANK_OTTER_INSIGHTS=off）。
// writerBusy(context)：词典写入线程正在对账时为真，这时不起新的分档计算（照旧给旧值），等对账完再算。
export function createOtterInsightRoutes({ now = () => Date.now(), bandsMinIntervalMs = GROUP_BANDS_MIN_INTERVAL_MS,
  insights = null, logger = console, metaRoutes = process.env.QUESTION_BANK_OTTER_INSIGHTS !== 'off',
  writerBusy = context => Boolean(context.otterIndex?.writerState?.()?.reconciling) } = {}) {
  let client = insights
  const insightsFor = context => (client ??= createInsightsWorkerClient({ rootDir: context.rootDir, logger }))
  const ready = (context, response) => {
    if (context.otterIndex?.ready) return true
    send(response, 503, { error: '词典索引还没启用' })
    return false
  }
  // 词条级结果按「词条 + 可见范围 + 索引戳」缓存，索引一变就失效。存的是 Promise，同一词条并发只算一次；失败不留。
  const cache = new Map()
  const cached = (context, key, compute) => {
    const stamp = indexStamp(context.otterIndex)
    const full = `${key}\u0000${stamp}`
    if (cache.has(full)) return cache.get(full)
    const value = compute()
    value.catch(() => { if (cache.get(full) === value) cache.delete(full) })
    if (cache.size >= 2000) cache.delete(cache.keys().next().value)
    cache.set(full, value)
    return value
  }
  // 全库每篇难度：worker 里按卷算（结果落盘，重启只补算变了的卷），算完整体换上。员工、公开两份一次算出。
  // 索引戳变了照旧先给旧值；从没算完过时回 503 带 Retry-After，前端过几秒再取。
  const bands = { stamp: null, value: null, running: null, startedAt: -Infinity }
  const groupBands = (context, viewer) => {
    const stamp = indexStamp(context.otterIndex)
    const due = bands.value === null || now() - bands.startedAt >= bandsMinIntervalMs
    if (bands.stamp !== stamp && !bands.running && due && !writerBusy(context)) {
      bands.startedAt = now()
      bands.running = insightsFor(context).call(context.otterIndex, 'bands', {}, { timeoutMs: Infinity })
        .then(value => {
          if (!value) return
          // 只记真算了卷的那几次：首次补算和新发布的卷（计时在 worker 里，不占主线程）。
          if (value.cacheError) logger.warn?.(`[otter-bands] cache not written: ${value.cacheError}`)
          if (value.computed) logger.info?.(`[otter-bands] worker computed ${value.computed} papers in ${value.timing.ms} ms, worst slice ${value.timing.worstSliceMs} ms, worker heap ${value.heap?.heapUsedMb ?? '?'}/${value.heap?.heapTotalMb ?? '?'} MB, process rss ${value.heap?.processRssMb ?? '?'} MB`)
          const { groups, publicGroups, timing, computed, cacheError, heap, ...rest } = value
          Object.assign(bands, { stamp, value: { ...rest, staff: groups, public: publicGroups } })
        })
        .catch(error => logger.warn?.(`[otter-bands] ${error.message}`))
        .finally(() => { bands.running = null })
    }
    if (!bands.value) return null
    const { staff, public: open, ...rest } = bands.value
    return { ...rest, groups: viewer.staff ? staff : open }
  }
  const guard = (handler, { needsMeta = true } = {}) => async ({ request, response, match, url, context }) => {
    const started = performance.now()
    let work = null
    try {
      if (!ready(context, response)) return
      if (needsMeta && (!metaRoutes || insightsFor(context).halted?.())) return send(response, 503, { error: '这一项暂时停用', paused: true })
      work = handler({ response, match, url, context, viewer: otterViewerFromRequest(context), insights: needsMeta ? insightsFor(context) : null, cached })
    } catch (error) {
      return send(response, error.status || 500, { error: error.status ? error.message : '词典暂不可用' })
    } finally {
      const spent = performance.now() - started
      if (spent > MAIN_THREAD_WARN_MS) logger.warn?.(`[otter-insights] main thread ${Math.round(spent)} ms on ${url?.pathname ?? request?.url}`)
    }
    try {
      await work
    } catch (error) {
      if (error.status) send(response, error.status, { error: error.message })
      // worker 还在起、刚退出或超时：当这一维暂时没有（不带 Retry-After，前端不反复重试）。
      else send(response, 503, { error: '词典暂不可用' })
    }
  }
  const decode = value => {
    try { return decodeURIComponent(value) } catch { throw Object.assign(new Error('地址编码不对'), { status: 400 }) }
  }
  const entryParam = match => {
    const id = decode(match[1])
    if (!ENTRY.test(id)) throw Object.assign(new Error('词条编号不对'), { status: 400 })
    return id
  }
  return [
    defineRoute('GET', /^\/api\/paper-dictionary\/papers\/([^/]+)\/difficulty$/, guard(({ response, match, context, viewer, insights }) => {
      const paperId = decode(match[1])
      if (!ID.test(paperId)) return send(response, 400, { error: 'paperId 格式不对' })
      return insights.call(context.otterIndex, 'paperDifficulty', { paperId, viewer })
        .then(result => send(response, result ? 200 : 404, result ?? { error: '没有这份卷的索引' }))
    })),
    defineRoute('GET', /^\/api\/paper-dictionary\/group-difficulty$/, guard(({ response, context, viewer }) => {
      const result = groupBands(context, viewer)
      // 只有「正在后台算」才带 Retry-After，前端据此重取；索引没启用的 503 不带，前端不再重试。
      if (result) send(response, 200, result)
      else send(response, 503, { error: '难度还在计算', pending: true }, { 'retry-after': '4' })
    })),
    defineRoute('GET', /^\/api\/paper-dictionary\/entries\/([^/]+)\/collocations$/, guard(({ response, match, context, viewer, insights, cached }) => {
      const entryId = entryParam(match)
      return cached(context, `colloc:${entryId}:${viewer.staff}`, () => insights.call(context.otterIndex, 'collocations', { entryId, viewer }))
        .then(result => (result ? send(response, 200, result) : send(response, 503, { error: '词典索引还没启用' })))
    })),
    defineRoute('GET', /^\/api\/paper-dictionary\/entries\/([^/]+)\/co-options$/, guard(({ response, match, context, viewer, insights, cached }) => {
      const entryId = entryParam(match)
      return cached(context, `co:${entryId}:${viewer.staff}`, () => insights.call(context.otterIndex, 'coOptions', { entryId, viewer }))
        .then(result => (result ? send(response, 200, result) : send(response, 503, { error: '词典索引还没启用' })))
    })),
    defineRoute('GET', /^\/api\/paper-dictionary\/entries\/([^/]+)\/heard$/, guard(({ response, match, context, viewer }) => {
      const listeningFor = listeningReader(context)
      send(response, 200, heardSentences(context.otterIndex, entryParam(match), { viewer, listeningFor }))
    }, { needsMeta: false })),
  ]
}
