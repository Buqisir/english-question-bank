// 每份卷「每句从哪放到哪」（规则见 rule.mjs）：后台用 ffmpeg 把整卷录音解一遍算好，落盘缓存，请求里只读。
//
// 为什么不改讲评里存着的时间：讲评封存在发布版本里，重新送审时还要和当初的对齐逐字节对得上，连读标注也按存着的时间认句子。
// 所以存着的不动，读出时换（和合并印刷折行、去掉印着的题号同一个做法）。换了录音、改了讲评、重新发布，文件变了就自动重算。
// 缓存在 data/cache 下，删了会重建，不进备份。关掉：QUESTION_BANK_LISTENING_EDGES=off，回到讲评原来的时间。
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { runNamed } from '../observability.mjs'
import { runSliced } from '../search/libraryScan.mjs'
import { analysisEdgeSteps, createEnvelope, EDGE_RULE_VERSION, HEAD_WINDOW, listeningAudioWithEdges, quietAfter, segmentHeads, segmentLimit, segmentTails, startAfterSound, TAIL_WINDOW, unreachedSegments } from './rule.mjs'

/** 主线程上的活（翻卷库、算起止）都用这个名字排队，一小段一小段做（server/search/backgroundTurns.mjs）。 */
const TASK = 'listening-edges'

const SAMPLE_RATE = 16_000
const DECODE_TIMEOUT_MS = 120_000
const KEPT_IN_MEMORY = 24
/** 两份卷之间歇一会儿：首次要算三百多份，不和请求抢 CPU。 */
const REST_MS = 2_000
const RESCAN_MS = 15 * 60_000
const RETRY_MS = 60 * 60_000
/** 机器忙（发卷、出 PDF、重建词典、内存紧、正在部署）时停下来，隔这么久再看。 */
const BUSY_RETRY_MS = 60_000

export function listeningEdgesDir(rootDir, env = process.env) {
  return env.QUESTION_BANK_LISTENING_EDGES_CACHE || path.join(rootDir, 'data/cache/listening-edges')
}

export function listeningEdgesEnabled(env = process.env) {
  return env.QUESTION_BANK_LISTENING_EDGES !== 'off'
}

/** 「止点后哪里静下来」单独存一份：改它的规则只换这个号，每句起止不用全库重算。 */
const QUIET_RULE_VERSION = 'segment-quiet-1'
/** 「起点后漏进的声音在哪停」也单独存一份。 */
const HEAD_RULE_VERSION = 'segment-head-2'
/** 换规则后还没重算到的卷先照上一版的放，不退回没挪的样子。 */
const HEAD_RULE_BEFORE = 'segment-head-1'

/** 录音 → 每 10 毫秒的响度，默认整卷，给了 { from, seconds } 就只解那一小截。最低优先级、单线程。 */
export function decodeEnvelope(file, { from = 0, seconds = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('nice', ['-n', '19', 'ffmpeg', '-nostdin', '-loglevel', 'error', '-threads', '1', '-protocol_whitelist', 'file,pipe',
      ...(seconds === null ? [] : ['-ss', String(from), '-t', String(seconds)]), '-i', file, '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1'], { shell: false, stdio: ['ignore', 'pipe', 'ignore'] })
    const envelope = createEnvelope(SAMPLE_RATE)
    const timer = setTimeout(() => child.kill('SIGKILL'), DECODE_TIMEOUT_MS)
    child.unref()
    child.stdout.unref?.()
    child.stdout.on('data', chunk => runNamed(TASK, () => envelope.push(chunk)))
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => {
      clearTimeout(timer)
      if (code === 0) resolve(Object.assign(envelope.values(), { crossings: envelope.crossings() }))
      else reject(new Error(`ffmpeg 退出码 ${code}`))
    })
  })
}

/** 一份卷版本号最高的发布目录，没有就是 null。 */
function newestVersionDir(paperDir) {
  const versions = path.join(paperDir, 'versions')
  if (!existsSync(versions)) return null
  const newest = Math.max(0, ...readdirSync(versions).map(name => Number(/^v([1-9]\d*)$/.exec(name)?.[1] ?? 0)))
  return newest ? path.join(versions, `v${newest}`) : null
}

/**
 * baseDir 是一个发布目录（<卷>/latest 或 <卷>/versions/vN）。
 * edgesOf(baseDir)：算好了给 { 句 id: [[起, 止], …] }；没算好给 null，并排到最前面去算（readOnly 只读缓存，词典 worker 用）。
 */
export function createListeningEdgeStore({ paperAssetsDir, cacheDir, enabled = listeningEdgesEnabled(), decode = decodeEnvelope,
  readOnly = false, restMs = REST_MS,
  blockedBy = () => null, busyRetryMs = BUSY_RETRY_MS, logger = console } = {}) {
  const memory = new Map()
  const keys = new Map()
  /** 每份 edges 对应的 { ends, starts, whole }，跟着 memory 里那一份一起淘汰；whole：「止点后哪里静下来」「起点后的声音在哪停」都算进去了。 */
  const cuts = new WeakMap()
  const queue = []
  /** 失败的隔一阵再试：可能只是超时或磁盘一时写不进。 */
  const failed = new Map()
  const hasFailed = key => Date.now() - (failed.get(key) ?? -Infinity) < RETRY_MS
  let running = false
  let waitingFor = null
  let timer = null

  function filesOf(baseDir) {
    const analysis = path.join(baseDir, 'analyses', 'listening-analysis-v1.json')
    const playback = path.join(baseDir, 'listening', 'playback.mp3')
    try {
      const stamps = [analysis, playback].map(file => { const { size, mtimeMs } = statSync(file); return `${size}-${Math.round(mtimeMs)}` })
      const stamp = stamps.join('/')
      // 讲评里写着发布版本号和逐句时间，录音或切点一改它就变；latest 和 versions/vN 是同一份内容，合用一份结果。
      if (keys.get(baseDir)?.stamp !== stamp) {
        const digest = sha256(readFileSync(analysis))
        keys.set(baseDir, { stamp, key: sha256(`${EDGE_RULE_VERSION}\n${digest}\n${statSync(playback).size}`).replace(/^sha256:/, '').slice(0, 32) })
      }
      const { key } = keys.get(baseDir)
      return { analysis, playback, key, cached: path.join(cacheDir, `${key}.json`), quiet: path.join(cacheDir, `${key}.${QUIET_RULE_VERSION}.json`), head: path.join(cacheDir, `${key}.${HEAD_RULE_VERSION}.json`), headBefore: path.join(cacheDir, `${key}.${HEAD_RULE_BEFORE}.json`) }
    } catch { return null }
  }

  const done = files => existsSync(files.cached) && existsSync(files.quiet) && existsSync(files.head)

  function remember(key, edges) {
    memory.delete(key)
    memory.set(key, edges)
    if (memory.size > KEPT_IN_MEMORY) memory.delete(memory.keys().next().value)
    return edges
  }

  function fromDisk({ key, cached }) {
    if (!existsSync(cached)) return null
    try { return remember(key, JSON.parse(readFileSync(cached, 'utf8')).edges ?? null) } catch { return null }
  }

  function* computeSteps(baseDir, files, envelope) {
    const analysis = JSON.parse(readFileSync(files.analysis, 'utf8'))
    yield 'read-analysis'
    const edges = yield* analysisEdgeSteps(envelope, analysis)
    // 算的时候文件换了：这份不要，下次按新的算。
    if (filesOf(baseDir)?.key !== files.key) return
    save(files.cached, { rule: EDGE_RULE_VERSION, dir: path.relative(paperAssetsDir, baseDir), edges })
  }

  function save(file, value) {
    mkdirSync(cacheDir, { recursive: true })
    const temp = `${file}.tmp-${process.pid}`
    try {
      writeFileSync(temp, JSON.stringify(value))
      renameSync(temp, file)
    } catch (error) { rmSync(temp, { force: true }); throw error }
  }

  /** 末句时间到不了止点的段（没有逐句时间、只记了第一遍），一段解两三秒，看止点压没压在声音上。没挪的写明原因。 */
  async function computeQuiet(baseDir, files) {
    const edges = JSON.parse(readFileSync(files.cached, 'utf8')).edges
    const layout = path.join(baseDir, 'listening', 'playback-ui-v1.json')
    const audio = existsSync(layout) ? JSON.parse(readFileSync(layout, 'utf8')) : null
    const ends = {}
    const kept = {}
    for (const segment of unreachedSegments(audio, segmentTails(JSON.parse(readFileSync(files.analysis, 'utf8')), edges))) {
      const { segmentId, endSeconds } = segment
      const envelope = await decode(files.playback, { from: Math.max(0, endSeconds - TAIL_WINDOW.before), seconds: TAIL_WINDOW.before + TAIL_WINDOW.after })
      const found = quietAfter(envelope, endSeconds, segmentLimit(audio, segment))
      if (found.end) ends[segmentId] = found.end
      else kept[segmentId] = found.kept
    }
    if (filesOf(baseDir)?.key === files.key) save(files.quiet, { rule: QUIET_RULE_VERSION, dir: path.relative(paperAssetsDir, baseDir), ends, kept })
  }

  /** 每段解起点附近几秒，漏进报题、提示音的就从后面的静音放起。没挪的写明原因。 */
  async function computeHead(baseDir, files) {
    const edges = JSON.parse(readFileSync(files.cached, 'utf8')).edges
    const layout = path.join(baseDir, 'listening', 'playback-ui-v1.json')
    const segments = existsSync(layout) ? JSON.parse(readFileSync(layout, 'utf8')).segments ?? [] : []
    const heads = segmentHeads(JSON.parse(readFileSync(files.analysis, 'utf8')), edges)
    const starts = {}
    const kept = {}
    for (const { segmentId, startSeconds } of segments) {
      const head = heads[segmentId] ?? null
      const from = Math.max(0, startSeconds - HEAD_WINDOW.before)
      const envelope = await decode(files.playback, { from, seconds: Math.max(startSeconds + HEAD_WINDOW.blind, (Number.isFinite(head?.start) ? head.start : 0) + HEAD_WINDOW.after) - from })
      const found = startAfterSound(envelope, startSeconds, head, envelope.crossings)
      if (found.start) starts[segmentId] = found.start
      else kept[segmentId] = found.kept
    }
    if (filesOf(baseDir)?.key === files.key) save(files.head, { rule: HEAD_RULE_VERSION, dir: path.relative(paperAssetsDir, baseDir), starts, kept })
  }

  async function compute(baseDir) {
    const files = filesOf(baseDir)
    if (!files || hasFailed(files.key) || done(files)) return
    try {
      if (!existsSync(files.cached)) {
        const envelope = await decode(files.playback) // 解码在 ffmpeg 进程里，等的时候不占位
        await runSliced(computeSteps(baseDir, files, envelope), { task: TASK, lastStep: 'write' })
      }
      if (existsSync(files.cached) && !existsSync(files.quiet)) await computeQuiet(baseDir, files)
      if (existsSync(files.cached) && !existsSync(files.head)) await computeHead(baseDir, files)
    } catch (error) {
      failed.set(files.key, Date.now())
      logger.warn(`[listening-edges] ${path.relative(paperAssetsDir, baseDir)}：${error.message}`)
    }
  }

  function rest(ms) { return new Promise(resolve => { setTimeout(resolve, ms).unref() }) }

  async function run() {
    if (running) return
    running = true
    try {
      while (queue.length) {
        // 整份算一次约 5 秒，不在中途打断；下一份开始前再看忙不忙。检查本身出错也当忙。
        let blocked
        try { blocked = blockedBy() || null } catch { blocked = 'check-failed' }
        if (blocked !== waitingFor) {
          waitingFor = blocked
          logger.info(`[listening-edges] ${blocked ? `等一等（${blocked}）` : '接着算'}，还剩 ${queue.length} 份`)
        }
        if (blocked) { await rest(busyRetryMs); continue }
        await compute(queue.shift())
        if (queue.length) await rest(restMs)
      }
    } finally { running = false }
  }

  function edgesOf(baseDir) {
    if (!enabled || !baseDir) return null
    const files = filesOf(baseDir)
    if (!files) return null
    const edges = memory.get(files.key) ?? fromDisk(files)
    if (edges) return remember(files.key, edges)
    if (!readOnly && !hasFailed(files.key)) {
      const at = queue.indexOf(baseDir)
      if (at >= 0) queue.splice(at, 1)
      queue.unshift(baseDir)
      void run()
    }
    return null
  }

  /**
   * 这一版的 listeningAudio 换上单段播放用的起点和止点（BUB-740）；没挪、没算好、关着，都原样还回同一个对象。
   * 整卷页、题本、伴听、分享、听写的起止都从这里来，别处不另算。
   */
  function playedAudio(baseDir, listeningAudio) {
    if (!listeningAudio?.segments?.length) return listeningAudio
    const edges = edgesOf(baseDir)
    const files = edges && filesOf(baseDir)
    if (!files) return listeningAudio
    let known = cuts.get(edges)
    if (!known?.whole) {
      try {
        const read = file => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
        const quiet = read(files.quiet)
        const head = read(files.head)
        known = { whole: Boolean(quiet && head), starts: (head ?? read(files.headBefore))?.starts ?? {},
          ends: { ...known?.ends ?? segmentTails(JSON.parse(readFileSync(files.analysis, 'utf8')), edges), ...quiet?.ends } }
        cuts.set(edges, known)
      } catch { return known ? listeningAudioWithEdges(listeningAudio, known) : listeningAudio }
    }
    return listeningAudioWithEdges(listeningAudio, known)
  }

  /** 把现在发布着的卷里还没算过的排上，返回排了几份。算过的只看两个文件的大小和时间。 */
  function* queueSteps() {
    let added = 0
    if (!existsSync(paperAssetsDir)) return added
    for (const paperId of readdirSync(paperAssetsDir)) {
      const baseDir = newestVersionDir(path.join(paperAssetsDir, paperId))
      const files = baseDir && filesOf(baseDir)
      if (files && !hasFailed(files.key) && !queue.includes(baseDir) && !done(files)) { queue.push(baseDir); added += 1 }
      yield 'paper'
    }
    return added
  }

  async function warm() {
    if (!enabled) return
    const started = Date.now()
    const added = await runSliced(queueSteps(), { task: TASK })
    if (!added) return
    await run()
    if (!queue.length) logger.info(`[listening-edges] 补算 ${added} 份，${Math.round((Date.now() - started) / 1000)} 秒`)
  }

  /** 服务起来后先补算一遍，之后隔一阵看有没有新发布的。 */
  function start(delayMs = 90_000) {
    if (!enabled || timer) return
    const tick = () => {
      warm().catch(error => logger.warn(`[listening-edges] ${error.message}`)).finally(() => {
        timer = setTimeout(tick, RESCAN_MS)
        timer.unref()
      })
    }
    timer = setTimeout(tick, delayMs)
    timer.unref()
  }

  return { edgesOf, playedAudio, warm, start, enabled }
}
