#!/usr/bin/env node
// 词典第二档的 worker（12-11 生产事故的回归测试）。防住的错误：
// - 部署重启后第一个请求在主线程上同步读词条元数据（生产 169 MB，卡 7.6 s），或在主线程上按卷算全库分档；
// - 分档缓存只在内存里，每次重启全量重算；
// - 落盘的缓存文件坏了或版本不对时，退回主线程计算、或者直接报错；
// - worker 在算全库分档时，词条页的搭配请求要排几十秒。
// - 搭配、完形同组在请求时现算（高频词冷盘十几秒）：改成 worker 全库一遍预算、落盘，请求只查结果。
// - 重启后第一次「听里怎么读」(heard) 在主线程上查 occurrence、同步读几十份听力讲评文件（生产冷盘卡 3.2 s）。
// - worker 自己再读一遍词条目录（生产冷盘 19.9 s）：服务里改从主线程已载好的词典拿投影（规划线程定 C）。这里给 worker 的
//   rootDir 是一个没有词条的空目录，结果仍然对，说明它没读词条目录；之后换成自己读词条目录的 worker，分档缓存不重算，
//   说明两种来源的已知词口径一字不差。
// 合成库按生产规模：真实词条目录（worker 读的就是它），约 300 份卷、每卷 4 篇阅读、一段听力原文（60 句），每份卷一个
// listening-analysis-v1 讲评文件（和发布目录同样的路径和格式）。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { createIndexMatcher, indexPaper, readMatchEntries, sentenceTextSha } from '../server/paper-dictionary/otterIndexer.mjs'
import { openOtterDictionary } from '../server/paper-dictionary/otter.mjs'
import { BAND_CACHE_FILE, PRECOMPUTED_FILE, createInsightsWorkerClient } from '../server/paper-dictionary/otterInsightsClient.mjs'
import { createOtterInsightRoutes, scheduleInsightsWarm } from '../server/paper-dictionary/otterInsightRoutes.mjs'
import { heldNow, watchMainThread } from './lib/threadHeld.mjs'

const rootDir = path.resolve(import.meta.dirname, '..')
const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-otter-insights-worker-')))
const PAPERS = Number(process.env.OTTER_WORKER_TEST_PAPERS ?? 300)
const SEED_PAPERS = 6
const MAIN_LIMIT_MS = 50
const threadCpuMs = () => { const { user, system } = process.threadCpuUsage(); return (user + system) / 1000 }

// 主线程阻塞：每个请求处理函数交还控制之前的同步时间（从接口入口算起），加上整段时间里主线程自己用的 CPU。

function makeRoutes(logs) {
  return createOtterInsightRoutes({ logger: { info: line => logs.push(line), warn: line => logs.push(line) } })
}

async function call(routes, pathname, context, timings) {
  const route = routes.find(item => item.method === 'GET' && item.pattern.test(pathname))
  const out = { status: 0, headers: {}, body: null }
  const response = { destroyed: false, writableEnded: false,
    writeHead(status, headers = {}) { out.status = status; out.headers = headers },
    end(text) { out.body = JSON.parse(text); this.writableEnded = true } }
  const started = heldNow()
  const pending = route.handle({ request: { url: pathname }, response, url: new URL(`http://x${pathname}`), match: route.pattern.exec(pathname), context })
  timings.push({ pathname, ms: heldNow() - started })
  await pending
  return out
}

async function untilBands(routes, context, timings, { limitMs = 240_000 } = {}) {
  const started = Date.now()
  for (;;) {
    const out = await call(routes, '/api/paper-dictionary/group-difficulty', context, timings)
    if (out.status === 200) return out
    assert.equal(out.status, 503)
    assert.equal(out.headers['retry-after'], '4', 'still computing')
    assert(Date.now() - started < limitMs, 'bands finished')
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

const words = (() => {
  const all = [...readMatchEntries(rootDir).values()].filter(entry => entry.kind === 'word' && /^[a-z]{3,}$/u.test(entry.headword))
  return all.map(entry => entry.headword)
})()
let seed = 7
const pick = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return words[seed % words.length] }
const sentence = () => `${Array.from({ length: 14 }, pick).join(' ')}.`
const passage = () => Array.from({ length: 24 }, sentence).join(' ')
// 听力句子都带 time，heard 每份卷都有候选（最坏情况：读满 30 份卷的讲评）。
const spoken = n => `The ${pick()} ${pick()} took time to ${pick()} ${pick()} ${n}.`
const LISTENING_SENTENCES = 60
const listeningAnalysis = paperId => ({ schemaVersion: 'listening-analysis-v1', paperId, materials: {
  'segment-8': { questionIds: ['question:listening:8'], sentences: Array.from({ length: LISTENING_SENTENCES }, (_, k) => {
    const en = spoken(k)
    return { id: `s${k}`, en, zh: '（译文）'.repeat(8), passes: [{ start: k * 4.5, end: k * 4.5 + 4, words: en.split(' ').map((word, w) => ({ word, start: k * 4.5 + w * 0.3 })) }] }
  }) } } })

try {
  // ---- 合成库：先真索引几份卷，再按 SQL 复制到生产规模 ----
  const file = path.join(directory, 'otter.sqlite')
  const writer = openOtterIndex({ filePath: file })
  const seedAnalyses = new Map()
  const entries = readMatchEntries(rootDir)
  writer.syncEntries(entries)
  const match = createIndexMatcher(entries)
  for (let n = 0; n < SEED_PAPERS; n++) {
    const paperId = `paper-gaokao-20${10 + n}-i`
    const analysis = listeningAnalysis(paperId)
    seedAnalyses.set(paperId, analysis)
    indexPaper(writer, {
      paperId, title: paperId, versionName: 'v1', publicationDigest: `sha256:${paperId}`, visibility: n % 2 ? 'staff' : 'public',
      tier: 'gaokao', year: 2010 + n,
      groups: [...['a', 'b', 'c', 'd'].map(letter => ({ groupId: `group:${paperId}:reading-${letter}`, groupType: 'reading',
        passage: { paragraphs: [1, 2, 3].map(k => ({ paragraphId: `block:${paperId}:reading-${letter}:${k}`, text: passage() })) }, questions: [] })),
      { groupId: `group:${paperId}:listening.long-form`, groupType: 'listening', questions: [
        { questionId: 'question:listening:8', number: 8, stem: 'What?', options: [], answer: 'A' }] }],
      listeningAnalysis: analysis,
    }, { match, matcherVersion: 'test-1' })
  }
  writer.setMeta('index_enabled', '1')
  writer.close()
  const raw = new DatabaseSync(file)
  const tables = ['paper_index', 'block', 'occurrence', 'stray_word', 'sense_annotation']
  raw.exec('BEGIN')
  for (let copy = 1; SEED_PAPERS * (copy + 1) <= PAPERS; copy++) {
    for (const table of tables) {
      const columns = raw.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name).filter(name => !(table === 'occurrence' && name === 'id'))
      const select = columns.map(name => (/^(paper_id|group_id|block_key)$/u.test(name)
        ? `CASE WHEN ${name} IS NULL THEN NULL ELSE replace(${name}, 'paper-gaokao-', 'paper-gaokao-c${copy}-') END` : name)).join(', ')
      raw.exec(`INSERT INTO ${table} (${columns.join(', ')}) SELECT ${select} FROM ${table} WHERE paper_id NOT LIKE 'paper-gaokao-c%'`)
    }
  }
  raw.exec('COMMIT')
  const paperCount = raw.prepare("SELECT COUNT(*) AS n FROM paper_index WHERE status = 'indexed'").get().n
  raw.close()
  assert(paperCount >= PAPERS * 0.9, `synthetic library has ${paperCount} papers`)
  // 讲评文件：每份卷（含复制出的）写到发布目录 versions/v1/analyses/，内容按卷换 paperId。
  const paperAssetsDir = path.join(directory, 'paper-assets')
  const allPapers = new DatabaseSync(file, { readOnly: true }).prepare('SELECT paper_id FROM paper_index').all().map(row => row.paper_id)
  for (const paperId of allPapers) {
    const seed = paperId.replace(/^paper-gaokao-c\d+-/u, 'paper-gaokao-')
    const dir = path.join(paperAssetsDir, paperId, 'versions', 'v1', 'analyses')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'listening-analysis-v1.json'), JSON.stringify({ ...seedAnalyses.get(seed), paperId }))
  }
  // 连读标记：每份卷一个小文件，主线程只读选中句子所在的卷。
  const marksDir = path.join(directory, 'connected-speech')
  mkdirSync(marksDir)
  for (const paperId of allPapers) {
    writeFileSync(path.join(marksDir, `${paperId}.json`), JSON.stringify({ segments: { 'segment-8': { accent: 'us',
      sentences: Object.fromEntries(Array.from({ length: LISTENING_SENTENCES }, (_, k) => [`s${k}`, [{ type: 'linking', from: 0, to: 40, heard: 'x' }]])) } } }))
  }
  const connectedSpeechStore = { readForPaper: paperId => JSON.parse(readFileSync(path.join(marksDir, `${paperId}.json`), 'utf8')) }
  const index = openOtterIndex({ filePath: file, readOnly: true })
  assert(index.ready)
  // 服务里的样子：词典由运行时载好（BUB-491），worker 从它拿词条投影；worker 的 rootDir 下没有词条目录。
  const emptyRoot = path.join(directory, 'no-dictionary')
  mkdirSync(emptyRoot)
  const otter = openOtterDictionary(rootDir)
  const paperDictionary = { whenOtterReady: async () => 'ready', otterDictionary: () => otter }
  const context = { rootDir: emptyRoot, paperDictionary, paperAssetsDir, connectedSpeechStore, otterIndex: index, session: { role: 'owner', accountKind: 'human' } }
  const cachePath = path.join(directory, BAND_CACHE_FILE)

  // ---- 1. 冷启动、缓存为空：分档在 worker 里补算，主线程不卡；补算期间词条页的搭配照常回来 ----
  let logs = []
  let routes = makeRoutes(logs)
  let timings = []
  const cpuBefore = threadCpuMs()
  const main = watchMainThread()
  const first = await call(routes, '/api/paper-dictionary/group-difficulty', context, timings)
  assert.equal(first.status, 503, 'empty cache: computing')
  const colloc = await call(routes, '/api/paper-dictionary/entries/w:time/collocations', context, timings)
  assert.equal(colloc.status, 503, 'no precomputed collocations yet: the section is not shown')
  assert.equal(colloc.headers['retry-after'], undefined, 'no retry: the page does not keep asking')
  const bands = await untilBands(routes, context, timings)
  const scannedAt = Date.now()
  let precomputed
  for (;;) {
    precomputed = await call(routes, '/api/paper-dictionary/entries/w:time/collocations', context, timings)
    if (precomputed.status === 200) break
    assert(Date.now() - scannedAt < 240_000, 'the precompute scan finishes')
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  const scanLine = logs.find(line => line.includes('[otter-precompute] worker scanned'))
  assert(scanLine, 'the scan is logged with read bytes, time and heap')
  assert(existsSync(path.join(directory, PRECOMPUTED_FILE)), 'precomputed results written to disk')
  const coldCpu = threadCpuMs() - cpuBefore
  const coldHeld = main.stop()
  const coldWorst = Math.max(...timings.map(item => item.ms))
  assert(coldWorst < MAIN_LIMIT_MS, `cold start: every handler hands off within ${MAIN_LIMIT_MS} ms (worst ${coldWorst.toFixed(1)} ms)`)
  const computedLine = logs.find(line => line.includes('[otter-bands] worker computed'))
  assert(computedLine?.includes(`computed ${paperCount} papers`), `the worker computed every paper (${computedLine})`)
  assert(Object.keys(bands.body.groups).length > 0, 'staff see bands')
  assert(existsSync(cachePath), 'band cache written to disk')
  assert(!readdirSync(directory).some(name => name.endsWith('.tmp')), 'no temp file left behind')
  assert(!logs.some(line => line.includes('[otter-insights] main thread')), 'no slow main-thread warning')
  const projectionLine = logs.find(line => line.includes('[otter-insights] entry projection'))
  assert(projectionLine, 'entry metadata projected from the main-thread dictionary')
  assert(coldHeld < MAIN_LIMIT_MS, `cold start, projection included: no turn of the main thread takes ${MAIN_LIMIT_MS} ms (longest ${coldHeld.toFixed(1)} ms; ${projectionLine})`)
  assert.equal(logs.filter(line => line.includes('[otter-insights] entry projection')).length, 1, 'projected once per dictionary')
  console.log(`ok cold start: ${projectionLine}`)
  console.log(`ok cold start: ${paperCount} papers computed in the worker (${computedLine}); ${scanLine}; main thread worst ${coldWorst.toFixed(1)} ms, longest turn ${coldHeld.toFixed(1)} ms, CPU ${coldCpu.toFixed(0)} ms over the run`)
  const publicCount = Object.keys((await call(routes, '/api/paper-dictionary/group-difficulty', { ...context, session: null }, timings)).body.groups).length
  assert(publicCount > 0 && publicCount < Object.keys(bands.body.groups).length, 'the public map leaves staff papers out')

  // ---- 2. 重启：新 worker 读落盘缓存，不重算；重启后第一个词条页请求主线程也不卡 ----
  logs = []
  routes = makeRoutes(logs)
  timings = []
  const word = await call(routes, '/api/paper-dictionary/entries/w:time/co-options', context, timings)
  assert.equal(word.status, 200, 'first word-page request after a restart: precomputed results from the file')
  const warm = await untilBands(routes, context, timings, { limitMs: 60_000 })
  assert.deepEqual(warm.body.groups, bands.body.groups, 'restart serves the same bands')
  assert.deepEqual((await call(routes, '/api/paper-dictionary/entries/w:time/collocations', context, timings)).body, precomputed.body,
    'restart serves the same collocations')
  await new Promise(resolve => setTimeout(resolve, 500))
  assert(!logs.some(line => line.includes('[otter-bands] worker computed') || line.includes('[otter-precompute] worker scanned')),
    'nothing recomputed after a restart')
  const restartWorst = Math.max(...timings.map(item => item.ms))
  assert(restartWorst < MAIN_LIMIT_MS, `restart: worst handler ${restartWorst.toFixed(1)} ms`)
  console.log(`ok restart: bands from the disk cache, nothing recomputed; main thread worst ${restartWorst.toFixed(1)} ms`)

  // ---- 2b. 重启后第一个请求是「听里怎么读」：查询和读讲评都在 worker，主线程只补选中几句的连读标记 ----
  logs = []
  routes = makeRoutes(logs)
  timings = []
  const heard = await call(routes, '/api/paper-dictionary/entries/w:time/heard', context, timings)
  assert.equal(heard.status, 200, 'heard after a restart')
  assert.equal(heard.body.items.length, 5, 'five sentences found')
  assert(heard.body.items.every(item => item.audioUrl.endsWith('/versions/v1/listening/playback.mp3') && item.marks.length === 1 && item.accent === 'us'),
    'timing from the analysis file of the indexed version, marks added on the main thread')
  const heardWorst = Math.max(...timings.map(item => item.ms))
  assert(heardWorst < MAIN_LIMIT_MS, `heard: handler hands off within ${MAIN_LIMIT_MS} ms (${heardWorst.toFixed(1)} ms)`)
  assert(!logs.some(line => line.includes('[otter-insights] main thread')), `no slow main-thread warning (also after the worker answers): ${logs.join(' | ')}`)
  console.log(`ok heard after a restart: in the worker; main thread ${heardWorst.toFixed(1)} ms`)

  // ---- 2c. 重启后第一次打开词条页（几个请求同时发）：要元数据的请求在 worker 里等元数据加载，heard 不等它 ----
  logs = []
  routes = makeRoutes(logs)
  timings = []
  const timed = async pathname => {
    const started = performance.now()
    const out = await call(routes, pathname, context, timings)
    return { pathname, status: out.status, ms: performance.now() - started }
  }
  const page = await Promise.all(['/api/paper-dictionary/group-difficulty', '/api/paper-dictionary/entries/w:time/collocations',
    '/api/paper-dictionary/entries/w:time/co-options', '/api/paper-dictionary/entries/w:time/heard'].map(timed))
  const heardFirst = page.find(item => item.pathname.endsWith('/heard'))
  assert.equal(heardFirst.status, 200)
  assert(heardFirst.ms < 1000, `heard does not wait for the entry metadata load (${heardFirst.ms.toFixed(0)} ms)`)
  const pageWorst = Math.max(...timings.map(item => item.ms))
  assert(pageWorst < MAIN_LIMIT_MS, `word page after a restart: worst handler ${pageWorst.toFixed(1)} ms`)
  console.log(`ok word page after a restart: ${page.map(item => `${item.pathname.split('/').pop()} ${item.status} ${item.ms.toFixed(0)} ms`).join(', ')}; main thread worst ${pageWorst.toFixed(1)} ms`)

  // ---- 2d. 换成自己读词条目录的 worker（脚本、没有运行时的情况）：已知词口径和投影一样，分档缓存一份不重算 ----
  logs = []
  routes = makeRoutes(logs)
  const fromDir = await untilBands(routes, { ...context, rootDir, paperDictionary: undefined }, [], { limitMs: 60_000 })
  assert.deepEqual(fromDir.body.groups, bands.body.groups)
  assert(!logs.some(line => line.includes('[otter-bands] worker computed')), `entries-dir metadata keeps the same lexicon version: ${logs.join(' | ')}`)
  assert(!logs.some(line => line.includes('[otter-insights] entry projection')), 'no projection without a runtime')
  console.log('ok entries-dir worker: same lexicon version as the projection, band cache reused')

  // ---- 2e. 词典没载好（运行时 failed）：要元数据的请求回 503 不带 Retry-After，不在 worker 里读词条目录 ----
  logs = []
  routes = makeRoutes(logs)
  const notLoaded = await call(routes, '/api/paper-dictionary/papers/paper-gaokao-2010-i/difficulty',
    { ...context, paperDictionary: { whenOtterReady: async () => 'failed', otterDictionary: () => null } }, [])
  assert.equal(notLoaded.status, 503)
  assert.equal(notLoaded.headers['retry-after'], undefined)
  // 词典整个停用：分档也按停用回（不带 Retry-After，首页不反复重取）。
  const off = { ...context, paperDictionary: { whenOtterReady: async () => 'disabled', otterStatus: () => 'disabled', otterDictionary: () => null } }
  for (const pathname of ['/api/paper-dictionary/group-difficulty', '/api/paper-dictionary/entries/w:time/collocations']) {
    const out = await call(routes, pathname, off, [])
    assert.equal(out.status, 503, pathname)
    assert.equal(out.body.paused, true, pathname)
    assert.equal(out.headers['retry-after'], undefined, pathname)
  }
  console.log('ok dictionary not loaded or disabled: metadata routes answer 503 without Retry-After')

  // ---- 2f. worker 自己退出后重起：新 worker 要元数据的第一个请求前会重送投影，结果和之前一样 ----
  {
    let clock = 0
    let projected = 0
    const respawnLogs = []
    const { entryProjectionOf } = await import('../server/paper-dictionary/otterEntryProjection.mjs')
    const client = createInsightsWorkerClient({ rootDir: emptyRoot, paperAssetsDir, now: () => (clock += 120_000),
      logger: { info: line => respawnLogs.push(line), warn: line => respawnLogs.push(line) },
      entryProjection: () => { projected += 1; return entryProjectionOf(otter) } })
    const viewer = { staff: true, answers: false }
    const before = await client.call(index, 'paperDifficulty', { paperId: 'paper-gaokao-2010-i', viewer })
    assert(before?.passages?.length > 0, 'difficulty from the projection')
    // worker 自己退出（走 exit 回调，和崩溃、内存超限同一条路）。
    await assert.rejects(client.call(index, 'stop'), error => error.code === 'OTTER_INSIGHTS_DOWN')
    const after = await client.call(index, 'paperDifficulty', { paperId: 'paper-gaokao-2010-i', viewer }, { timeoutMs: 60_000 })
    assert.deepEqual(after, before, 'the respawned worker got the projection again and answers the same')
    assert.equal((await client.call(index, 'stats')).metaSource, 'main-thread projection')
    assert.equal(projected, 2, 'one projection send per worker')
    await client.stop()
    console.log('ok worker respawn: projection sent again, same answer')
  }

  // ---- 2e2. 慢请求的日志（BUB-653）：排队和执行分开记，写出排在前面的是谁；主线程已经不等的那次也记 ----
  {
    const slowLogs = []
    const client = createInsightsWorkerClient({ rootDir, paperAssetsDir, slowCallMs: 0, logger: { info: line => slowLogs.push(line), warn: line => slowLogs.push(line) } })
    await client.call(index, 'warm', {}, { timeoutMs: Infinity })
    const slow = () => slowLogs.filter(line => line.startsWith('[otter-insights] slow ')).map(line => JSON.parse(line.slice('[otter-insights] slow '.length)))
    const viewer = { staff: true, answers: false }
    const askHeard = () => client.call(index, 'heard', { entryId: 'w:time', viewer })
    // 排在谁后面用不插队的请求验（stats）：点词会插队，和前面那条同一轮收到时它前面就没人（预检里红过）。
    // 最前面垫一条「听里怎么读」，篇章一定还排着，stats 才发出去。
    const first = [askHeard(), client.call(index, 'otterPassages', { entryId: 'w:time', staff: true })]
    const late = client.call(index, 'stats', {}, { timeoutMs: 1 }).catch(error => error)
    await Promise.all(first)
    await late
    await client.call(index, 'stats')
    // 点词插队（BUB-765）：前面排着几个「听里怎么读」和一页篇章，点词只等手上那一片，不等它们答完。
    // 只看它赶在最后两条前面：主线程发到一半被系统切走时，头一两条可能已经答完。
    const order = []
    const ask = (name, op, args) => client.call(index, op, args).then(value => { order.push(name); return value })
    const heardAll = Array.from({ length: 6 }, (_, at) => ask(`heard-${at + 1}`, 'heard', { entryId: 'w:time', viewer }))
    await Promise.all([ask('passages', 'otterPassages', { entryId: 'w:time', staff: true }),
      ask('click', 'otterAt', { paperId: 'paper-gaokao-2010-i', spans: [], staff: true })])
    const [heardA, ...heardRest] = await Promise.all(heardAll)
    for (const queued of ['heard-6', 'passages']) assert(order.indexOf('click') < order.indexOf(queued), `a click goes before what is queued: ${order.join(', ')}`)
    assert.equal(heardA.items.length, 5)
    for (const heard of heardRest) assert.deepEqual(heard, heardA, 'reading in slices gives the same sentences')
    const lines = slow()
    const passages = lines.find(line => line.op === 'otterPassages')
    const behind = lines.find(line => line.op === 'stats')
    assert(passages && behind, `both requests are logged: ${JSON.stringify(lines)}`)
    for (const line of [passages, behind]) assert(line.queueMs >= 0 && line.runMs >= 0 && Number.isFinite(line.upS), JSON.stringify(line))
    assert(behind.ahead.some(item => item.startsWith('otterPassages ')), `names what it waited for: ${JSON.stringify(behind)}`)
    await client.stop()
    const quietLogs = []
    const quiet = createInsightsWorkerClient({ rootDir, paperAssetsDir, slowCallMs: 1e9, logger: { info: line => quietLogs.push(line), warn: line => quietLogs.push(line) } })
    await quiet.call(index, 'otterSummary', { entryIds: ['w:time'], staff: true }, { timeoutMs: Infinity })
    assert(!quietLogs.some(line => line.includes('[otter-insights] slow')), 'a fast request writes no line')
    await quiet.stop()
    console.log('ok slow log: queue and run time apart, the request ahead named, late answers logged too')
  }

  // ---- 2f. 缓存里的卷全都对不上键（换了已知词口径、整库重新匹配后重启）：不等人打开页面就开始补算（BUB-563），
  // 补算期间接口给旧结果，不回「还在计算」；补完和原来一样 ----
  {
    const stale = JSON.parse(readFileSync(cachePath, 'utf8'))
    writeFileSync(cachePath, JSON.stringify({ ...stale, papers: stale.papers.map(item => ({ ...item, key: item.key.replace(/^[^|]*/u, 'v0') })) }))
    logs = []
    routes = makeRoutes(logs)
    timings = []
    let writerBusy = true
    const warmContext = { ...context, otterIndex: Object.create(index, { writerState: { value: () => ({ reconciling: writerBusy }) } }) }
    const stop = scheduleInsightsWarm(warmContext, { delayMs: 5, retryMs: 50 })
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.equal(logs.length, 0, 'no warm-up while the writer reconciles')
    writerBusy = false
    await new Promise(resolve => setTimeout(resolve, 400))
    const during = await call(routes, '/api/paper-dictionary/group-difficulty', context, timings)
    assert(!logs.some(line => line.includes('[otter-bands] worker computed')), 'the warm-up run is still going')
    assert.equal(during.status, 200, 'the old results are served while every paper is computed again')
    assert.deepEqual(during.body.groups, bands.body.groups)
    const waitFrom = Date.now()
    while (!logs.some(line => line.includes(`computed ${paperCount} papers`))) {
      assert(Date.now() - waitFrom < 240_000, `the warm-up run finishes without a visitor: ${logs.join(' | ')}`)
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    stop()
    assert.deepEqual((await call(routes, '/api/paper-dictionary/group-difficulty', context, timings)).body.groups, bands.body.groups)
    console.log('ok warm-up: starts by itself once the writer is idle, old results served meanwhile')
  }

  // ---- 2g. 分档补算让出时答的小请求读到最新的数据（分档没读完的查询不把别的读取钉在旧快照上） ----
  {
    rmSync(cachePath, { force: true })
    process.env.QUESTION_BANK_OTTER_BANDS_SLICE_MS = '0'
    const slowLogs = []
    const client = createInsightsWorkerClient({ rootDir, paperAssetsDir, slowCallMs: 0, logger: { info: line => slowLogs.push(line), warn: console.warn } })
    await client.call(index, 'warm', {}, { timeoutMs: Infinity })
    delete process.env.QUESTION_BANK_OTTER_BANDS_SLICE_MS
    let running = true
    const run = client.call(index, 'bands', {}, { timeoutMs: Infinity }).finally(() => { running = false })
    const other = new DatabaseSync(file, { timeout: 5000 })
    const place = other.prepare(`SELECT o.id, o.paper_id, o.start_cp, b.group_id, b.locator FROM occurrence o
      JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key WHERE o.role = 'passage' AND o.sentence_start = 0 LIMIT 1`).get()
    // 主线程忙过了时限，回包早就到了：不算超时（BUB-587）。
    const probe = timeoutMs => client.call(index, 'otterAt', { paperId: place.paper_id, staff: true,
      spans: [{ groupId: place.group_id, locator: place.locator, from: place.start_cp, to: place.start_cp + 1 }] }, { timeoutMs })
    await probe(Infinity)
    const busyReply = probe(300)
    // 等请求发给 worker 之后再占住主线程。
    while (!client.inFlight().includes('otterAt')) await Promise.resolve()
    // 在 setImmediate 里占：下一轮事件循环先看定时器，再收消息。
    setImmediate(() => { const until = performance.now() + 500; while (performance.now() < until) { /* hold the event loop past the time limit */ } })
    assert.equal((await busyReply).state, 'ok', 'a reply that arrived while the main thread was busy is not a timeout')
    let during = 0
    for (let n = 1; n <= 40 && running; n++) {
      other.prepare('UPDATE occurrence SET sense_id = ? WHERE id = ?').run(`w:test#s${n}`, place.id)
      const at = await client.call(index, 'otterAt', { paperId: place.paper_id, staff: true,
        spans: [{ groupId: place.group_id, locator: place.locator, from: place.start_cp, to: place.start_cp + 1 }] })
      if (running) during++
      assert(at.spans[0].rows.some(row => row.senseId === `w:test#s${n}`), `lookup ${n} during the band run sees the row just written`)
      await new Promise(resolve => setTimeout(resolve, 7))
    }
    assert(during >= 10, `lookups answered while the bands run (${during})`)
    assert(slowLogs.some(line => line.includes('"op":"otterAt"') && /"bands running \d+"/.test(line)), 'the slow log names the long request that is still running')
    other.prepare('UPDATE occurrence SET sense_id = NULL WHERE id = ?').run(place.id)
    other.close()
    await run
    await client.stop()
    console.log(`ok fresh reads: ${during} lookups during a band run saw the row written just before`)
  }

  // ---- 3. 缓存文件坏了：当空缓存，在 worker 里重算 ----
  writeFileSync(cachePath, '{"version":"otter-band-cache-1","papers":[{"paperId":')
  logs = []
  routes = makeRoutes(logs)
  timings = []
  const rebuilt = await untilBands(routes, context, timings)
  assert.deepEqual(rebuilt.body.groups, bands.body.groups)
  assert(logs.some(line => line.includes(`computed ${paperCount} papers`)), 'a damaged cache is recomputed in the worker')
  const damagedWorst = Math.max(...timings.map(item => item.ms))
  assert(damagedWorst < MAIN_LIMIT_MS, `damaged cache: worst handler ${damagedWorst.toFixed(1)} ms`)
  writeFileSync(cachePath, JSON.stringify({ version: 'otter-band-cache-0', papers: [] }))
  logs = []
  routes = makeRoutes(logs)
  await untilBands(routes, context, [])
  assert(logs.some(line => line.includes(`computed ${paperCount} papers`)), 'a cache of another version is ignored')
  console.log('ok damaged or foreign cache file: recomputed in the worker')

  // ---- 4. worker 内存超限：每次单独记一条 ALERT；连续三次后不再自动起，接口回到停用（不无限循环） ----
  const hog = path.join(directory, 'hog-worker.mjs')
  writeFileSync(hog, "import { parentPort } from 'node:worker_threads'\nconst keep = []\nparentPort.on('message', () => { for (;;) keep.push(new Array(1e5).fill(Math.random())) })\n")
  logs = []
  let clock = 0
  const oomLogger = { info: line => logs.push(line), warn: line => logs.push(line) }
  const hogClient = createInsightsWorkerClient({ rootDir, workerUrl: new URL(`file://${hog}`), maxOldGenerationMb: 16, now: () => (clock += 120_000), logger: oomLogger })
  for (let n = 1; n <= 3; n++) {
    await assert.rejects(hogClient.call(index, 'bands', {}, { timeoutMs: 60_000 }), error => error.code === 'OTTER_INSIGHTS_DOWN', `run ${n} fails`)
    assert.equal(logs.filter(line => line.includes('ALERT worker out of memory')).length, n, `out-of-memory exit ${n} is counted`)
  }
  assert(hogClient.halted(), 'halted after three out-of-memory exits in a row')
  await assert.rejects(hogClient.call(index, 'bands'), error => error.code === 'OTTER_INSIGHTS_HALTED', 'no fourth start')
  const halted = createOtterInsightRoutes({ insights: hogClient, logger: oomLogger })
  const pausedOut = await call(halted, '/api/paper-dictionary/entries/w:time/collocations', context, [])
  assert.equal(pausedOut.status, 503)
  assert.equal(pausedOut.body.paused, true, 'routes fall back to the paused state')
  assert.equal(pausedOut.headers['retry-after'], undefined, 'no Retry-After: the page does not keep asking')
  console.log('ok worker out of memory: counted and alerted each time; after 3 in a row no restart, routes paused')
  index.close()
} finally {
  rmSync(directory, { recursive: true, force: true })
}
// worker 线程 unref 过，这里不用等它；直接退出。
process.exit(0)
