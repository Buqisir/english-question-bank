// 獭獭词典第二档的只读接口（方案 https://claude.ai/artifact/DTp31GLMv9yP9pRnr3cy79）：
//   GET /api/paper-dictionary/papers/:paperId/difficulty   每篇正文的词汇覆盖率、档位、超纲词
//   GET /api/paper-dictionary/papers/:paperId/vocab-report 词汇报告：归类比例、标色、句长、熟词生义（BUB-634）
//   GET /api/paper-dictionary/entries/:id/collocations     真题正文里前后常见的词（logDice）
//   GET /api/paper-dictionary/entries/:id/heard            听力原文里含这个词的句子（时间、录音、连读标记）
//   GET /api/paper-dictionary/entries/:id/co-options       完形里常和它同组做选项的词
//   GET /api/paper-dictionary/name-near                    听力原文里点的词是不是人名、地名（BUB-564），在不在这里判过的短语里（BUB-765）
// 全部只读 otter.sqlite；索引没启用时返回 503，前端整节不出。搭配和完形同组请求时不算，只读 worker 全库预算的结果。
// 都在 worker 线程里算（otterInsightsWorker.mjs），主线程只转发（heard 另缓存结果）：12-11 生产事故里，元数据在主线程同步读
// （169 MB，卡 7.6 s）、分档在主线程按卷算（52 s 里 40 多次 100–150 ms）；heard 不读元数据，但冷盘上查 occurrence 加读讲评
// 文件也在主线程卡过 3.2 s（12-11 20:56 PT）。主线程上只剩 heard 的连读标记（选中的几句）。
import { createHash } from 'node:crypto'
import { runNamed } from '../observability.mjs'
import { defineRoute } from '../router/index.mjs'
import { paperHidden, requestPublicationReader } from '../paper-canonical/visibility.mjs'
import { marksNear } from './otterInsights.mjs'
import { entryProjectionOf } from './otterEntryProjection.mjs'
import { createInsightsWorkerClient, shareInsightsClient } from './otterInsightsClient.mjs'
import { PLACE_RETRY_WAIT_MS, PLACE_WAIT_MS, isPlaceRetry, logPlaceRetry } from './sideLookup.mjs'
import { otterViewerFromRequest } from './otterViewer.mjs'
import { withSenseGlosses } from './vocabReport.mjs'

const ID = /^[a-z0-9][a-z0-9._:-]{0,127}$/u
const ENTRY = /^[wp]:[a-z0-9'’._-]{1,120}$/u

function send(response, status, body, headers = {}) {
  if (response.destroyed || response.writableEnded) return
  response.writeHead(status, { 'cache-control': 'private, no-store', 'content-type': 'application/json; charset=utf-8', ...headers })
  response.end(JSON.stringify(body))
}

// heard 的结果（worker 里算，不带连读标记）在主线程补上连读标记和口音：只读选中的几句所在卷（最多 limit 份小文件），
// 这段同步时间也算在 guard 的主线程计时里。不改缓存里的对象。
// worker 没有请求的发布读取器，只按索引里的可见范围过滤；撤卷后、写入线程对账完之前索引还留着这份卷。
// 主线程上按当前读者再查一次（每次最多 limit 份卷），和其他词典接口的 paperHidden 同口径。
function visibleItems(result, isHidden) {
  if (!result?.items?.length) return result
  const items = result.items.filter(item => !isHidden(item.paperId))
  return items.length === result.items.length ? result : { ...result, items, shown: items.length }
}

export function withConnectedSpeech(result, connectedSpeechStore) {
  if (!result?.items?.length) return result
  const bound = new Map()
  const boundFor = paperId => {
    if (!bound.has(paperId)) {
      let value = null
      // 索引里的句子还带着原文印的题号（BUB-638），标注也要按带题号的句子给。
      try { value = connectedSpeechStore?.readForPaper(paperId, { printedMarks: true }) ?? null } catch { value = null }
      const marks = new Map()
      const accent = new Map()
      for (const segment of Object.values(value?.segments ?? {})) {
        for (const [id, list] of Object.entries(segment.sentences ?? {})) {
          marks.set(id, list)
          accent.set(id, segment.accent)
        }
      }
      bound.set(paperId, { marks, accent })
    }
    return bound.get(paperId)
  }
  return { ...result, items: result.items.map(item => {
    const { marks, accent } = boundFor(item.paperId)
    return { ...item, marks: marksNear(marks.get(item.sentenceId), item.target), accent: accent.get(item.sentenceId) ?? item.accent ?? null }
  }) }
}

// 匹配戳：分档、搭配和完形同组、听里怎么读，看的都是「哪处命中哪个词条」，不看义项。generation 每写一批判义就加 1，
// 拿它当戳会白算（BUB-563：集中判义时难度每分钟整批重算、听里怎么读的缓存每 20 秒全丢）。所以用卷表逐份的内容当戳：
// 发布版本、建索引时间、可见范围、出现行数；歧义组定下、标误配会删行，行数跟着变，普通判义不变。
// 卷表三百来行，一个 generation 只算一次。
const matchStamps = new WeakMap()
export function matchStampOf(index) {
  const db = index?.db
  if (!db) return ''
  const generation = Number.isInteger(index.generation) ? index.generation : null
  const kept = matchStamps.get(db)
  if (generation !== null && kept?.generation === generation) return kept.stamp
  const hash = createHash('sha256')
  // 行数还在补（写入线程启动时逐卷补，不加 generation）：这个戳不记住，补完后下一次重新算。
  let counting = false
  for (const row of db.prepare(`SELECT paper_id, version_name, publication_digest, visibility, tier, year, indexed_at, status, occurrence_count
      FROM paper_index ORDER BY paper_id`).iterate()) {
    counting ||= row.status === 'indexed' && row.occurrence_count === null
    hash.update(`${JSON.stringify(Object.values(row))}\n`)
  }
  const stamp = `m${hash.digest('hex').slice(0, 16)}`
  if (!counting) matchStamps.set(db, { generation, stamp })
  return stamp
}

// 分档按卷缓存（worker 里，落盘），匹配戳变了也只重算命中变了的卷。发布、定歧义组都会变，
// 有旧结果时至少隔这么久才再走一遍（只是兜底，一遍通常只读卷表）。
export const GROUP_BANDS_MIN_INTERVAL_MS = 60 * 1000

// 搭配和完形同组的全库预算（worker 里一遍顺序扫，规划线程 12-12 定）：匹配戳变了以后等这么久没有新变化再扫
// （批量发布时一会儿变一次），两次全量扫至少隔 PRECOMPUTE_MIN_INTERVAL_MS；还没有结果文件时不等，马上扫。
// 写入线程对账时不扫。失败了至少隔 PRECOMPUTE_RETRY_MS 再试。
export const PRECOMPUTE_QUIET_MS = 10 * 60 * 1000
// 一次全扫冷读约 1 GB，相当于把页缓存换一遍（生产 12-12）；搭配不需要小时级新鲜度，规划线程定至少隔 6 小时。
export const PRECOMPUTE_MIN_INTERVAL_MS = 6 * 60 * 60 * 1000
export const PRECOMPUTE_RETRY_MS = 10 * 60 * 1000
const PRECOMPUTE_CHECK_MS = 60 * 1000

// 「听里怎么读」里有句子的起止还没算好时，结果只留这么久（BUB-669）。
const EDGES_PENDING_KEEP_MS = 60_000

// 主线程每个请求里的同步部分超过这么久就记一条日志（从接口入口包到交给 worker / 返回）。
const MAIN_THREAD_WARN_MS = 50
// 投影前等词典载好最多这么久（接口已经在 api.mjs 等过 OTTER_WAIT_MS；这里主要是定时补扫在启动后不久就要它）。
const OTTER_META_WAIT_MS = 30_000

// 服务启动后调一次：每 retryMs 看一眼，条件够了就起第一轮，之后不再看。返回停止函数。
let warmInsights = null
export function scheduleInsightsWarm(context, { delayMs = 20_000, retryMs = 15_000, logger = console } = {}) {
  let timer = null
  const attempt = () => {
    let done = true
    try { done = warmInsights ? runNamed('otter-insights-warm', () => warmInsights(context)) : true } catch (error) { logger.warn?.(`[otter-insights] warm: ${error.message}`) }
    if (!done) { timer = setTimeout(attempt, retryMs); timer.unref?.() }
  }
  timer = setTimeout(attempt, delayMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}

// insights：{ call(index, op, args, options) → Promise }，默认是 worker 客户端（第一次用时起 worker）。测试可传本线程实现。
// metaRoutes：false 时这四个接口回 503 不带 Retry-After（应急开关，环境变量 QUESTION_BANK_OTTER_INSIGHTS=off）。
// writerBusy(context)：词典写入线程正在对账时为真，这时不起新的分档计算（照旧给旧值），等对账完再算。
// isHidden(paperId)：当前读者看不到这份卷（撤下、换了可见范围）时为真；默认按请求的发布读取器。
// precompute：{ quietMs, minIntervalMs, retryMs, checkMs }（测试改小）；checkMs 为 0 时不起定时器，只在请求里检查。
export function createOtterInsightRoutes({ now = () => Date.now(), bandsMinIntervalMs = GROUP_BANDS_MIN_INTERVAL_MS,
  precompute: precomputeTiming = {},
  insights = null, logger = console, metaRoutes = process.env.QUESTION_BANK_OTTER_INSIGHTS !== 'off',
  writerBusy = context => Boolean(context.otterIndex?.writerState?.()?.reconciling),
  isHidden = paperId => Boolean(paperHidden(paperId)) } = {}) {
  let client = insights
  // 词条元数据从主线程已载好的词典投影给 worker（规划线程定 C）：同一份词典只投影一次；没有运行时（脚本、部分测试）时 worker 自己读词条目录。
  const projections = new WeakMap()
  const projectionFrom = runtime => async () => {
    if (await runtime.whenOtterReady?.(OTTER_META_WAIT_MS) !== 'ready') return null
    const otter = runtime.otterDictionary?.()
    if (!otter) return null
    if (!projections.has(otter)) {
      const stats = {}
      const made = entryProjectionOf(otter, { stats }).then(bytes => {
        logger.info?.(`[otter-insights] entry projection ${stats.entries} entries, ${stats.bytes} bytes in ${stats.ms} ms on the main thread (worst slice ${stats.worstSliceMs} ms)`)
        return bytes
      })
      made.catch(() => projections.delete(otter))
      projections.set(otter, made)
    }
    return projections.get(otter)
  }
  const insightsFor = context => (client ??= createInsightsWorkerClient({ rootDir: context.rootDir, paperAssetsDir: context.paperAssetsDir, logger,
    entryProjection: typeof context.paperDictionary?.otterDictionary === 'function' ? projectionFrom(context.paperDictionary) : null }))
  // 判义队列接口合用这个 worker（同一个客户端）。测试注入的假客户端不登记。
  if (!insights) shareInsightsClient(insightsFor)
  const ready = (context, response) => {
    if (context.otterIndex?.ready) return true
    send(response, 503, { error: '词典索引还没启用' })
    return false
  }
  // 词条级结果按「词条 + 可见范围 + 匹配戳」缓存，命中一变就失效。存的是 Promise，同一词条并发只算一次；失败不留。
  const cache = new Map()
  const cached = (context, key, compute) => {
    const stamp = matchStampOf(context.otterIndex)
    const full = `${key}\u0000${stamp}`
    if (cache.has(full)) return cache.get(full)
    const value = compute()
    const drop = () => { if (cache.get(full) === value) cache.delete(full) }
    // 句子的起止还没算好（edgesPending）：只留一会儿，算好了能换上。
    value.then(result => { if (result?.edgesPending) setTimeout(drop, EDGES_PENDING_KEEP_MS).unref() }, drop)
    if (cache.size >= 2000) cache.delete(cache.keys().next().value)
    cache.set(full, value)
    return value
  }
  // 全库每篇难度：worker 里按卷算（结果落盘，重启只补算变了的卷），算完整体换上。员工、公开两份一次算出。
  // 匹配戳变了照旧先给旧值。重启后还没算过时，先要 worker 手上的旧结果（缓存文件），同时补算；连旧结果也没有才回
  // 503 带 Retry-After，前端过几秒再取。
  const bands = { stamp: null, value: null, running: null, startedAt: -Infinity, askedCached: false }
  const keepBands = (stamp, { groups, publicGroups, timing, computed, cacheError, heap, ...rest }) => {
    Object.assign(bands, { stamp, value: { ...rest, staff: groups, public: publicGroups } })
  }
  const groupBands = (context, viewer) => {
    if (!bands.value && !bands.askedCached) {
      bands.askedCached = true
      insightsFor(context).call(context.otterIndex, 'bandsCached')
        .then(value => { if (value?.groups && !bands.value) keepBands(null, value) })
        .catch(() => { bands.askedCached = false })
    }
    const stamp = matchStampOf(context.otterIndex)
    const due = bands.value === null || now() - bands.startedAt >= bandsMinIntervalMs
    if (bands.stamp !== stamp && !bands.running && due && !writerBusy(context)) {
      bands.startedAt = now()
      bands.running = insightsFor(context).call(context.otterIndex, 'bands', {}, { timeoutMs: Infinity })
        .then(value => {
          if (!value) return
          // 只记真算了卷的那几次：首次补算和新发布的卷（计时在 worker 里，不占主线程）。
          if (value.cacheError) logger.warn?.(`[otter-bands] cache not written: ${value.cacheError}`)
          if (value.computed) logger.info?.(`[otter-bands] worker computed ${value.computed} papers in ${value.timing.ms} ms, worst slice ${value.timing.worstSliceMs} ms, worker heap ${value.heap?.heapUsedMb ?? '?'}/${value.heap?.heapTotalMb ?? '?'} MB (peak ${value.heap?.peakUsedMb ?? '?'}/${value.heap?.peakTotalMb ?? '?'} MB incl. garbage; after major GC: last ${value.heap?.afterMajorGcMb ?? 'none yet'} MB, peak ${value.heap?.peakAfterMajorGcMb ?? '?'} MB), process rss ${value.heap?.processRssMb ?? '?'} MB`)
          keepBands(stamp, value)
        })
        .catch(error => logger.warn?.(`[otter-bands] ${error.message}`))
        .finally(() => { bands.running = null })
    }
    if (!bands.value) return null
    const { staff, public: open, ...rest } = bands.value
    return { ...rest, groups: viewer.staff ? staff : open }
  }
  // ---- 搭配、完形同组的预算调度 ----
  const timing = { quietMs: PRECOMPUTE_QUIET_MS, minIntervalMs: PRECOMPUTE_MIN_INTERVAL_MS, retryMs: PRECOMPUTE_RETRY_MS,
    checkMs: PRECOMPUTE_CHECK_MS, ...precomputeTiming }
  // status：worker 里现有结果的 { generation, scannedAt }（undefined = 还没问过）；seen / changedAt：最近看到的匹配戳和它变的时间；
  // startedAt / failedAt：上次开扫、上次失败的时间。
  const pre = { status: undefined, asking: null, seen: null, changedAt: now(), startedAt: -Infinity, failedAt: -Infinity, running: null, timer: null }
  const precomputeDue = context => {
    const stamp = matchStampOf(context.otterIndex)
    if (stamp !== pre.seen) { pre.seen = stamp; pre.changedAt = now() }
    if (pre.running || !metaRoutes || writerBusy(context)) return false
    if (now() - pre.failedAt < timing.retryMs) return false
    if (!pre.status) return true
    if (pre.status.generation === stamp) return false
    const lastScan = Math.max(pre.startedAt, Date.parse(pre.status.scannedAt) || -Infinity)
    return now() - pre.changedAt >= timing.quietMs && now() - lastScan >= timing.minIntervalMs
  }
  const precomputeCheck = context => {
    if (!context.otterIndex?.ready || insightsFor(context).halted?.()) return
    if (pre.status === undefined) {
      // 先问 worker 里有没有上次落盘的结果（重启后直接用，不重扫）。
      pre.asking ??= insightsFor(context).call(context.otterIndex, 'precomputeStatus')
        .then(status => { pre.status = status ?? null; precomputeCheck(context) })
        .catch(error => logger.warn?.(`[otter-precompute] status: ${error.message}`))
        .finally(() => { pre.asking = null })
      return
    }
    if (!precomputeDue(context)) return
    const generation = pre.seen
    pre.startedAt = now()
    pre.running = insightsFor(context).call(context.otterIndex, 'precompute', { generation }, { timeoutMs: Infinity })
      .then(value => {
        if (!value) return
        if (value.writeError) logger.warn?.(`[otter-precompute] file not written: ${value.writeError}`)
        logger.info?.(`[otter-precompute] worker scanned ${value.scannedRows} rows in ${value.ms} ms (generation ${generation}), entries staff ${value.entries.staff} / public ${value.entries.public}, co-options staff ${value.coOptionEntries.staff} / public ${value.coOptionEntries.public}, file ${value.fileBytes ?? '?'} bytes, disk read ${value.io?.readMb ?? '?'} MB (rchar ${value.io?.rcharMb ?? '?'} MB), worker heap peak ${value.heap?.peakUsedMb ?? '?'}/${value.heap?.peakTotalMb ?? '?'} MB incl. garbage, after major GC peak ${value.heap?.peakAfterMajorGcMb ?? '?'} MB, last ${value.heap?.afterMajorGcMb ?? 'none yet'} MB, results resident off-heap (external) ${value.heap?.externalMb ?? '?'} MB, process rss ${value.heap?.processRssMb ?? '?'} MB`)
        pre.status = { generation: value.generation, scannedAt: value.scannedAt }
      })
      .catch(error => {
        pre.failedAt = now()
        logger.warn?.(`[otter-precompute] ${error.message}`)
      })
      .finally(() => { pre.running = null })
  }
  // worker 说没有结果，主线程却记着有（结果没写成文件、worker 又重起了）：忘掉，下次检查重新问、没有就马上扫。
  const forgetStatus = () => { if (pre.status && !pre.running) pre.status = undefined }
  // 请求里检查一次，并起一个不挡退出的定时器（没人打开词条页时，发布后也会按时补扫）。
  const schedulePrecompute = context => {
    precomputeCheck(context)
    if (!pre.timer && timing.checkMs > 0) {
      // 定时器只留这四项（不留第一个请求的 session）。
      const kept = { rootDir: context.rootDir, paperAssetsDir: context.paperAssetsDir, otterIndex: context.otterIndex, paperDictionary: context.paperDictionary }
      pre.timer = setInterval(() => runNamed('otter-insights-check', () => {
        try {
          // 分档也跟着看：新发布的卷不用等有人打开页面才算。
          if (kept.otterIndex?.ready && metaRoutes && !insightsFor(kept).halted?.()) groupBands(kept, { staff: true })
          precomputeCheck(kept)
        } catch (error) { logger.warn?.(`[otter-precompute] ${error.message}`) }
      }), timing.checkMs)
      pre.timer.unref?.()
    }
  }
  // 服务启动后不等第一个人打开页面：索引就绪、写入线程没在对账，就先算一轮分档，并起上面的定时器。
  if (!insights) {
    warmInsights = context => {
      if (!metaRoutes || context.paperDictionary?.otterStatus?.() === 'disabled') return true
      if (!context.otterIndex?.ready || writerBusy(context)) return false
      groupBands(context, { staff: true })
      schedulePrecompute(context)
      return true
    }
  }
  // 预算结果的例句可能来自后来撤下或换了可见范围的卷（下次扫之前）：主线程按当前读者再滤一遍，没有可显示例句的搭配不出。
  const visibleCollocations = result => {
    if (!result) return result
    const side = list => list.flatMap(item => {
      const examples = (item.examples ?? []).filter(example => !isHidden(example.paperId))
      return examples.length ? [examples.length === item.examples.length ? item : { ...item, examples }] : []
    })
    return { ...result, before: side(result.before ?? []), after: side(result.after ?? []) }
  }
  const visibleCoOptions = result => result && { ...result, items: (result.items ?? []).filter(item => item.example && !isHidden(item.example.paperId)) }

  // worker 回来以后主线程上还要做的同步部分（heard 读连读标记）也计时，超过 50 ms 同样记日志。
  const timedSync = (label, work) => {
    const started = performance.now()
    try {
      return work()
    } finally {
      const spent = performance.now() - started
      if (spent > MAIN_THREAD_WARN_MS) logger.warn?.(`[otter-insights] main thread ${Math.round(spent)} ms on ${label} (after worker)`)
    }
  }
  // needsMeta：要读词条元数据，或读的是用元数据预算的结果（应急开关关掉时停用）；needsWorker：在 worker 里算（worker 多次内存超限停用后也停用）。
  const guard = (handler, { needsMeta = true, needsWorker = true } = {}) => async ({ request, response, match, url, context }) => {
    const started = performance.now()
    let work = null
    try {
      if (!ready(context, response)) return
      // 词典整个停用（QUESTION_BANK_PAPER_DICTIONARY_ENABLED=off）：worker 拿不到词条投影，要元数据的几项按停用回。
      const dictionaryOff = context.paperDictionary?.otterStatus?.() === 'disabled'
      if ((needsMeta && (!metaRoutes || dictionaryOff)) || (needsWorker && insightsFor(context).halted?.())) {
        return send(response, 503, { error: '这一项暂时停用', paused: true })
      }
      work = handler({ request, response, match, url, context, viewer: otterViewerFromRequest(context), insights: needsWorker ? insightsFor(context) : null, cached })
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
    // 词汇报告（BUB-634）：每篇、整卷的归类比例、标色、句长、熟词生义。要登录；软发布卷只给员工。
    defineRoute('GET', /^\/api\/paper-dictionary\/papers\/([^/]+)\/vocab-report$/, guard(({ response, match, url, context, viewer, insights }) => {
      if (context.authMode === 'enforced' && !context.session?.userId) return send(response, 401, { error: '请先登录后再看词汇报告', code: 'not_authenticated' })
      const paperId = decode(match[1])
      const version = url.searchParams.get('version')
      if (!ID.test(paperId) || (version !== null && !/^v[1-9]\d*$/u.test(version))) return send(response, 400, { error: '试卷编号不对' })
      const missing = () => send(response, 404, { error: '没有这份卷的词汇报告' })
      if (runNamed('vocab-report:before', () => isHidden(paperId))) return missing() // 可能是第一次打开发布读取器
      const textbookDir = context.unitPackStore?.directoryOf?.('pep-2019') ?? null
      const asked = performance.now()
      return insights.call(context.otterIndex, 'vocabReport', { paperId, version, viewer, textbookDir }).then(report => timedSync(url.pathname, () => {
        // 算的时候卷子可能刚撤下或换了可见范围：发布读取器会记住第一次读到的，先换新的再查。
        if (runNamed('vocab-report:visibility', () => {
          requestPublicationReader({ refresh: true })
          return !report || isHidden(paperId)
        })) return missing()
        const senses = context.paperDictionary?.otterDictionary?.()?.senseEntries
        const glossOf = senseId => senses?.get(senseId.split('#')[0])?.senses.find(sense => sense.senseId === senseId)?.glossZh ?? null
        const body = runNamed('vocab-report:glosses', () => withSenseGlosses(report, glossOf))
        runNamed('vocab-report:send', () => send(response, 200, body, { 'server-timing': `worker;dur=${(performance.now() - asked).toFixed(1)}` }))
      }))
    })),
    // 听力原文里点的词是不是人名、地名（BUB-564）：没有卷面坐标，拿词和前后文在这个题组的录音稿里找。要登录；看不到的卷当没有。
    defineRoute('GET', /^\/api\/paper-dictionary\/name-near$/, guard(({ request, response, url, context, viewer, insights }) => {
      if (context.authMode === 'enforced' && !context.session?.userId) return send(response, 401, { error: '请先登录后再查词', code: 'not_authenticated' })
      const [paperId, groupId, word, before, after] = ['paper', 'group', 'w', 'before', 'after'].map(name => url.searchParams.get(name) ?? '')
      if (!ID.test(paperId) || !groupId || groupId.length > 300 || !word || word.length > 60 || before.length > 200 || after.length > 200) {
        return send(response, 400, { error: '参数不对' })
      }
      if (isHidden(paperId)) return send(response, 200, { nameMark: null, phrase: null })
      const again = isPlaceRetry(request)
      const asked = performance.now()
      const retried = ok => { if (again) logPlaceRetry('transcript', { ok, waitedMs: Math.round(performance.now() - asked) }) }
      return insights.call(context.otterIndex, 'nameNear', { paperId, groupId, word, before, after, staff: viewer.staff },
        { timeoutMs: again ? PLACE_RETRY_WAIT_MS : PLACE_WAIT_MS })
        .then(near => {
          retried(true)
          // 单词自己没判过：第二行列它平常的义，按它在短语里的词性挑（BUB-765）。
          const otter = near.phrase && !near.sense ? context.paperDictionary?.otterDictionary?.() : null
          const own = otter?.wordInPhrase?.(near.phrase, otter.entryById(otter.findId(word)), word)
          send(response, 200, own ? { ...near, word: { entryId: own.entry.entryId, senseId: own.senseId, known: own.known } } : near)
        }, error => {
          if (error.code !== 'OTTER_INSIGHTS_TIMEOUT') throw error
          // 没查完（BUB-765）：和卷面点词同一个记号，前端再查一次。
          retried(false)
          logger.warn?.(`[paper-dictionary] name-near timeout ${JSON.stringify({ paperId, waitedMs: Math.round(performance.now() - asked), inFlight: insights.inFlight?.() ?? null })}`)
          send(response, 200, { nameMark: null, phrase: null, placePending: true })
        })
    }, { needsMeta: false })),
    defineRoute('GET', /^\/api\/paper-dictionary\/group-difficulty$/, guard(({ response, context, viewer }) => {
      const result = groupBands(context, viewer)
      // 首页也会来（比词条页早）：顺带把预算调度起起来。
      schedulePrecompute(context)
      // 只有「正在后台算」才带 Retry-After，前端据此重取；索引没启用的 503 不带，前端不再重试。
      if (result) send(response, 200, result)
      else send(response, 503, { error: '难度还在计算', pending: true }, { 'retry-after': '4' })
    })),
    // 搭配、完形同组：只读预算结果（worker 内存里，查一下就回）；还没有结果时 503 不带 Retry-After，这一节不出。
    defineRoute('GET', /^\/api\/paper-dictionary\/entries\/([^/]+)\/collocations$/, guard(({ response, match, url, context, viewer, insights }) => {
      const entryId = entryParam(match)
      schedulePrecompute(context)
      return insights.call(context.otterIndex, 'collocations', { entryId, viewer })
        .then(result => timedSync(url.pathname, () => (result ? send(response, 200, visibleCollocations(result))
          : (forgetStatus(), send(response, 503, { error: '搭配还没算好' })))))
    })),
    defineRoute('GET', /^\/api\/paper-dictionary\/entries\/([^/]+)\/co-options$/, guard(({ response, match, url, context, viewer, insights }) => {
      const entryId = entryParam(match)
      schedulePrecompute(context)
      return insights.call(context.otterIndex, 'coOptions', { entryId, viewer })
        .then(result => timedSync(url.pathname, () => (result ? send(response, 200, visibleCoOptions(result))
          : (forgetStatus(), send(response, 503, { error: '完形同组还没算好' })))))
    })),
    defineRoute('GET', /^\/api\/paper-dictionary\/entries\/([^/]+)\/heard$/, guard(({ response, match, url, context, viewer, insights, cached }) => {
      const entryId = entryParam(match)
      return cached(context, `heard:${entryId}:${viewer.staff}`, () => insights.call(context.otterIndex, 'heard', { entryId, viewer }))
        .then(result => timedSync(url.pathname, () => (result
          ? send(response, 200, { ...withConnectedSpeech(visibleItems(result, isHidden), context.connectedSpeechStore), edgesPending: undefined })
          : send(response, 503, { error: '词典索引还没启用' }))))
    }, { needsMeta: false })),
  ]
}
