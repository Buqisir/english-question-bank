// 獭獭词典第二档的只读接口（方案 https://claude.ai/artifact/DTp31GLMv9yP9pRnr3cy79）：
//   GET /api/paper-dictionary/papers/:paperId/difficulty   每篇正文的词汇覆盖率、档位、超纲词
//   GET /api/paper-dictionary/entries/:id/collocations     真题正文里前后常见的词（logDice）
//   GET /api/paper-dictionary/entries/:id/heard            听力原文里含这个词的句子（时间、录音、连读标记）
//   GET /api/paper-dictionary/entries/:id/co-options       完形里常和它同组做选项的词
// 全部只读 otter.sqlite；索引没启用时返回 503，前端整节不出。
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { defineRoute } from '../router/index.mjs'
import { publishedAssetPaths } from '../paper-canonical/visibility.mjs'
import { readMatchEntries, sentenceTextSha } from './otterIndexer.mjs'
import { clozeCoOptions, collocations, difficultyLexicon, groupDifficulties, heardSentences, passageDifficulty, phraseSpans } from './otterInsights.mjs'
import { otterViewerFromRequest } from './otterViewer.mjs'

const ID = /^[a-z0-9][a-z0-9._:-]{0,127}$/u
const ENTRY = /^[wp]:[a-z0-9'’._-]{1,120}$/u

function send(response, status, body, headers = {}) {
  if (response.destroyed || response.writableEnded) return
  response.writeHead(status, { 'cache-control': 'private, no-store', 'content-type': 'application/json; charset=utf-8', ...headers })
  response.end(JSON.stringify(body))
}

// 词条元数据（课标词头、首义项词性）从 git 里的词条文件读一次；词条更新随部署重启生效。
function createEntryMeta(rootDir) {
  let cached = null
  return () => {
    if (cached) return cached
    const entries = readMatchEntries(rootDir)
    const dir = path.join(rootDir, 'server', 'paper-dictionary', 'otter-data', 'entries')
    const pos = new Map()
    const senseText = []
    for (const entry of entries.values()) {
      const file = path.join(dir, `${entry.entryId.replace(/^([wp]):/u, '$1-')}.json`)
      try {
        const senses = JSON.parse(readFileSync(file, 'utf8')).senses ?? []
        pos.set(entry.entryId, senses[0]?.pos ?? null)
        // 单词词条里写成义项的短语（「短语 空调（air conditioning）」）也算已有短语，搭配不再重复列。
        for (const sense of senses) {
          for (const [, english] of String(sense.glossZh ?? '').matchAll(/[（(]([A-Za-z][A-Za-z '’/-]+)[）)]/gu)) senseText.push(english)
        }
      } catch { /* 缺文件当无词性 */ }
    }
    let lemmas = {}
    try {
      lemmas = JSON.parse(readFileSync(path.join(import.meta.dirname, '../../shared/paper-dictionary/data/ecdict-lemmas.json'), 'utf8')).lemmas ?? {}
    } catch { /* 没有词形表时只按规则还原（单测、本地缺数据） */ }
    const lexicon = difficultyLexicon(entries, { lemmas })
    const phrases = phraseSpans([...entries.values()].filter(entry => entry.kind === 'phrase').map(entry => entry.headword).concat(senseText))
    cached = { entries, lexicon, phrases, headwordOf: id => entries.get(id)?.headword ?? null, posOf: id => pos.get(id) ?? null }
    return cached
  }
}

function brief(meta, item) {
  return { ...item, headword: meta.headwordOf(item.entryId) }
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

// 分档按卷缓存（paperBands），索引戳变了也只重算换了版本的卷。索引戳每批判义都会变，
// 有旧结果时至少隔这么久才再走一遍（只是兜底，一遍通常只读卷表）。
export const GROUP_BANDS_MIN_INTERVAL_MS = 60 * 1000

// 止血（规划线程 12-11）：要读词条元数据的接口（分档、单卷难度、搭配、完形同组）第一次调用时在主线程上同步读
// 整个词条目录（生产读盘 169 MB、卡 7.6 s），分档还在主线程按卷算。挪进 worker 之前默认停用：直接回 503、
// 不带 Retry-After，不读元数据也不计算，前端当这一维没有。测试或本地要用时传 metaRoutes: true。
export function createOtterInsightRoutes({ now = () => Date.now(), bandsMinIntervalMs = GROUP_BANDS_MIN_INTERVAL_MS,
  computeBands = groupDifficulties, logger = console, metaRoutes = false } = {}) {
  let entryMeta = null
  const metaFor = context => (entryMeta ??= createEntryMeta(context.rootDir))()
  const ready = (context, response) => {
    if (context.otterIndex?.ready) return true
    send(response, 503, { error: '词典索引还没启用' })
    return false
  }
  // 词条级统计按「词条 + 可见范围 + 索引戳」缓存，索引一变就失效。
  const cache = new Map()
  const cached = (context, key, compute) => {
    const stamp = indexStamp(context.otterIndex)
    const full = `${key}\u0000${stamp}`
    if (cache.has(full)) return cache.get(full)
    const value = compute()
    if (cache.size >= 2000) cache.delete(cache.keys().next().value)
    cache.set(full, value)
    return value
  }
  // 全库每篇难度：后台分批算（卷间让出事件循环），算完整体换上。索引戳变了照旧先给旧值；从没算完过时回 503，
  // 前端按「这个维度不出现」处理。并发请求共用同一个进行中的计算。
  const bands = new Map()
  const paperBands = new Map()
  const groupBands = (context, viewer, meta) => {
    const key = viewer.staff ? 'staff' : 'public'
    const stamp = indexStamp(context.otterIndex)
    const slot = bands.get(key) ?? { stamp: null, value: null, running: null, startedAt: -Infinity }
    bands.set(key, slot)
    const due = slot.value === null || now() - slot.startedAt >= bandsMinIntervalMs
    if (slot.stamp !== stamp && !slot.running && due) {
      slot.startedAt = now()
      slot.running = computeBands(context.otterIndex, { viewer, lexicon: meta.lexicon, cache: paperBands })
        .then(value => {
          if (!value) return
          // 只记真算了卷的那几次：首次全量和新发布的卷（规划线程要上线后看单次最长阻塞和首次全量耗时）。
          if (value.computed) logger.info?.(`[otter-bands] ${key} computed ${value.computed} papers in ${value.timing.ms} ms, worst slice ${value.timing.worstSliceMs} ms`)
          const body = { ...value }
          delete body.timing
          Object.assign(slot, { stamp, value: body })
        })
        .catch(error => logger.warn?.(`[otter-bands] ${error.message}`))
        .finally(() => { slot.running = null })
    }
    return slot.value
  }
  const guard = (handler, { needsMeta = true } = {}) => ({ response, match, url, context }) => {
    try {
      if (!ready(context, response)) return
      if (needsMeta && !metaRoutes) return send(response, 503, { error: '这一项暂时停用', paused: true })
      handler({ response, match, url, context, viewer: otterViewerFromRequest(context), meta: needsMeta ? metaFor(context) : null, cached })
    } catch (error) {
      send(response, error.status || 500, { error: error.status ? error.message : '词典暂不可用' })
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
    defineRoute('GET', /^\/api\/paper-dictionary\/papers\/([^/]+)\/difficulty$/, guard(({ response, match, context, viewer, meta }) => {
      const paperId = decode(match[1])
      if (!ID.test(paperId)) return send(response, 400, { error: 'paperId 格式不对' })
      const result = passageDifficulty(context.otterIndex, paperId, { viewer, lexicon: meta.lexicon })
      send(response, result ? 200 : 404, result ?? { error: '没有这份卷的索引' })
    })),
    defineRoute('GET', /^\/api\/paper-dictionary\/group-difficulty$/, guard(({ response, context, viewer, meta }) => {
      const result = groupBands(context, viewer, meta)
      // 只有「正在后台算」才带 Retry-After，前端据此重取；索引没启用的 503 不带，前端不再重试。
      if (result) send(response, 200, result)
      else send(response, 503, { error: '难度还在计算', pending: true }, { 'retry-after': '4' })
    })),
    defineRoute('GET', /^\/api\/paper-dictionary\/entries\/([^/]+)\/collocations$/, guard(({ response, match, context, viewer, meta, cached }) => {
      const id = entryParam(match)
      const result = cached(context, `colloc:${id}:${viewer.staff}`,
        () => collocations(context.otterIndex, id, { viewer, headwordOf: meta.headwordOf, phrases: meta.phrases }))
      send(response, 200, { ...result, before: result.before.map(item => brief(meta, item)), after: result.after.map(item => brief(meta, item)) })
    })),
    defineRoute('GET', /^\/api\/paper-dictionary\/entries\/([^/]+)\/co-options$/, guard(({ response, match, context, viewer, meta, cached }) => {
      const id = entryParam(match)
      const result = cached(context, `co:${id}:${viewer.staff}`,
        () => clozeCoOptions(context.otterIndex, id, { viewer, posOf: meta.posOf }))
      send(response, 200, { ...result, items: result.items.map(item => brief(meta, item)) })
    })),
    defineRoute('GET', /^\/api\/paper-dictionary\/entries\/([^/]+)\/heard$/, guard(({ response, match, context, viewer }) => {
      const listeningFor = listeningReader(context)
      send(response, 200, heardSentences(context.otterIndex, entryParam(match), { viewer, listeningFor }))
    }, { needsMeta: false })),
  ]
}
