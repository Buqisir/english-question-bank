// 词典第二档里要读词条元数据的计算（单卷难度、全库分档、搭配和完形同组的全库预算），给 worker 线程用；测试也可在本线程直接用。
// 服务里只在 otterInsightsWorker.mjs 里跑：读整个词条目录（生产 169 MB）和按卷算分档都不能占主线程（12-11 事故：
// 部署后首个请求在主线程卡 7.6 s，之后 40 s 里 40 多次 100–150 ms）。
//
// 分档按卷缓存，并落盘成一个 JSON 文件（cachePath）：重启后直接读，只补算键变了的卷。键 = 发布版本、摘要、
// indexed_at、出现行数、已知词口径版本、分档版本、minTokens（见 groupDifficulties）。文件先写临时文件再改名；
// 读到坏文件或版本不对的文件当空缓存，在这里重算。
import { createHash } from 'node:crypto'
import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createListeningEdgeStore, listeningEdgesDir } from '../listening-edges/store.mjs'
import { resolvePaperAssetReadPaths } from '../paper-import/assetPaths.mjs'
import { readMatchEntriesAsync, sentenceTextSha } from './otterIndexer.mjs'
import { LONG_OPS, NO_META_OPS, wordPartsOf } from './otterEntryProjection.mjs'
import { runSteps } from './steps.mjs'
import { createVocabReports, vocabLexicon } from './vocabReport.mjs'
import { ENTRY_SCAN_PARAMS, INSIGHTS_VERSION, cachedGroupDifficulties, difficultyLexicon, frozenBandsOf, groupDifficulties, heardSteps, passageDifficulty, phraseSpans,
  scanEntryInsights } from './otterInsights.mjs'

export const FROZEN_BANDS_FILE = path.join(import.meta.dirname, 'otter-data/frozen-bands.json')
export const BAND_CACHE_VERSION = 'otter-band-cache-1'
// 搭配和完形同组的预算结果文件（<索引目录>/otter-insights-precomputed.json）。版本或参数对不上的文件当没有。
export const PRECOMPUTED_VERSION = 'otter-entry-insights-1'
// 预算扫描时 SQLite 页缓存（KiB）。环境变量 QUESTION_BANK_OTTER_SCAN_CACHE_KIB 可改（测量用）。
const SCAN_CACHE_KIB = Number(process.env.QUESTION_BANK_OTTER_SCAN_CACHE_KIB ?? 32768) || 0

// 词条元数据（课标词头、首义项词性、已有短语、已知词口径）从 git 里的词条文件读一次；词条更新随部署重启生效。
// 一遍读：用 otterIndexer 的 readMatchEntriesAsync（全站同一套读法），onEntry 在同一次解析里顺手取词性和义项里的短语。
// 分批读、分片解析，每批和每片之间调 pause（worker 在这里先答不需要元数据的请求，比如 heard）。
export async function loadEntryMetaAsync(rootDir, { pause = () => new Promise(resolve => setImmediate(resolve)) } = {}) {
  const pos = new Map()
  const senseText = []
  const wordParts = new Map()
  const onEntry = parsed => {
    const senses = Array.isArray(parsed?.senses) ? parsed.senses : []
    if (parsed?.entryId) pos.set(parsed.entryId, senses[0]?.pos ?? null)
    const parts = wordPartsOf(parsed)
    if (parts) wordParts.set(parsed.entryId, parts)
    // 单词词条里写成义项的短语（「短语 空调（air conditioning）」）也算已有短语，搭配不再重复列。
    for (const sense of senses) {
      for (const [, english] of String(sense?.glossZh ?? '').matchAll(/[（(]([A-Za-z][A-Za-z '’/-]+)[）)]/gu)) senseText.push(english)
    }
  }
  const entries = await readMatchEntriesAsync(rootDir, { pause, onEntry, pauseEachBatch: true })
  await pause()
  return metaFrom(entries, { pos, senseText, wordParts, lemmas: await readLemmas(), frozenText: await readFrozenBands() })
}

// 服务里的 worker：主线程已载好的词典投影过来的字节（otterEntryProjection.mjs entryProjectionOf）→ 和 loadEntryMetaAsync 一样的元数据，
// 不读词条目录（规划线程定 C）。投影里没有 textbookLists / pattern / version，已知词口径和搭配都不用它们。
export async function metaFromProjection(bytes, { pause = () => new Promise(resolve => setImmediate(resolve)) } = {}) {
  const view = ArrayBuffer.isView(bytes) ? bytes : new Uint8Array(bytes)
  const rows = JSON.parse(Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('utf8'))
  const entries = new Map()
  const pos = new Map()
  const senseText = []
  const wordParts = new Map()
  for (const [entryId, kind, headword, variants, lists, yiwuLists, forms, firstPos, english, curriculumRoot = false, indexTier = null, parts = null] of rows) {
    entries.set(entryId, { entryId, kind, headword, variants, lists, yiwuLists, curriculumRoot, ...indexTier ? { indexTier } : {}, textbookLists: [], pattern: null, version: 0,
      forms: forms.map(([form, tags]) => ({ form, tags })) })
    pos.set(entryId, firstPos)
    if (parts) wordParts.set(entryId, parts)
    senseText.push(...english)
  }
  await pause()
  return metaFrom(entries, { pos, senseText, wordParts, lemmas: await readLemmas(), frozenText: await readFrozenBands() })
}

async function readLemmas() {
  try {
    return JSON.parse(await readFile(path.join(import.meta.dirname, '../../shared/paper-dictionary/data/ecdict-lemmas.json'), 'utf8')).lemmas ?? {}
  } catch { return {} /* 没有词形表时只按规则还原（单测、本地缺数据） */ }
}

// 冻结的难度（见 otterInsights.mjs frozenBandsOf）。没有这个文件就是不冻结；文件坏了要报错，不能悄悄换档；
// 这份元数据搭配、完形同组的预算也用，那时它们会一起停，已有的分档缓存照给。
async function readFrozenBands() {
  try { return await readFile(FROZEN_BANDS_FILE, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function metaFrom(entries, { pos, senseText, wordParts, lemmas, frozenText = null }) {
  const lexicon = difficultyLexicon(entries, { lemmas, frozen: frozenText !== null ? frozenBandsOf(JSON.parse(frozenText)) : null })
  // 分档缓存跨部署落盘：口径版本之外再带上已知词和词形表的内容指纹，只换数据不升版本时也会重算。
  const digest = createHash('sha256')
  for (const id of [...lexicon.knownEntries].sort()) digest.update(`${id}\n`)
  for (const key of Object.keys(lemmas).sort()) digest.update(`${key}>${lemmas[key]}\n`)
  // 冻结文件换了、删了也要重算。
  if (frozenText !== null) digest.update(frozenText)
  lexicon.version = `${lexicon.version}:${digest.digest('hex').slice(0, 12)}`
  const phrases = phraseSpans([...entries.values()].filter(entry => entry.kind === 'phrase').map(entry => entry.headword).concat(senseText))
  // 词汇报告的词形表第一次有人要时才建（约 6,000 条，建一次留着）。
  let vocab = null
  const vocabWords = () => (vocab ??= vocabLexicon([...entries.values()].map(entry => ({ ...entry, forms: entry.forms.map(({ form }) => form), parts: wordParts.get(entry.entryId) }))))
  return { lexicon, phrases, vocabWords, headwordOf: id => entries.get(id)?.headword ?? null, posOf: id => pos.get(id) ?? null }
}

// 一份卷的听力原文句子时间和录音地址（讲评文件 listening-analysis-v1）；没有讲评时为 null。
// worker 里没有请求的发布读取器：按索引记下的发布版本读 versions/<版本>，没有这个目录时读 latest。可见范围已由 occurrence
// 查询按 viewer 过滤；句子文字指纹（source_text_sha）对不上的句子 heardSteps 会丢掉，读到别的版本也不会给错时间。
// 连读标记不在这里读：主线程只给选中的几句读（otterInsightRoutes.mjs withConnectedSpeech）。
// edgesOf：整卷录音算出来的起止（BUB-669，只读缓存）；还没算好的卷给存着的时间，记在 pending 里，主线程不久留这份结果。
export function listeningAnalysisReader(paperAssetsDir, { edgesOf = null } = {}) {
  return (paperId, versionName) => {
    if (!paperAssetsDir || !paperId) return null
    const versioned = versionName ? resolvePaperAssetReadPaths(paperAssetsDir, paperId, versionName) : null
    const paths = versioned && existsSync(versioned.baseDir) ? versioned : resolvePaperAssetReadPaths(paperAssetsDir, paperId, 'latest')
    const file = path.join(paths.baseDir, 'analyses', 'listening-analysis-v1.json')
    if (!existsSync(file)) return null
    let analysis
    try { analysis = JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
    if (analysis.schemaVersion !== 'listening-analysis-v1' || analysis.paperId !== paperId) return null
    const edges = edgesOf?.(paths.baseDir) ?? null
    const sentences = new Map()
    for (const material of Object.values(analysis.materials ?? {})) {
      for (const sentence of material.sentences ?? []) {
        const [start, end] = edges?.[sentence.id]?.[0] ?? []
        const pass = end > start ? { start, end } : sentence.passes?.[0]
        if (pass && Number.isFinite(pass.start) && Number.isFinite(pass.end)) {
          sentences.set(sentence.id, { start: pass.start, end: pass.end, textSha: sentenceTextSha(sentence.en) })
        }
      }
    }
    // 录音和讲评取自同一个发布目录（latest 或 versions/vN），时间才对得上。
    const dir = path.relative(paperAssetsDir, paths.baseDir).split(path.sep).join('/')
    return { sentences, audioUrl: `/paper-assets/${dir}/listening/playback.mp3`, ...(edgesOf && !edges && { pending: true }) }
  }
}

export function readBandCache(cachePath) {
  const cache = new Map()
  if (!cachePath) return cache
  try {
    const body = JSON.parse(readFileSync(cachePath, 'utf8'))
    if (body?.version !== BAND_CACHE_VERSION || !Array.isArray(body.papers)) return cache
    for (const item of body.papers) {
      if (typeof item?.paperId === 'string' && typeof item.key === 'string' && Array.isArray(item.groups)) {
        cache.set(item.paperId, { key: item.key, groups: item.groups })
      }
    }
  } catch { /* 没有文件、读坏了：当空缓存 */ }
  return cache
}

export function writeBandCache(cachePath, cache) {
  if (!cachePath) return
  const papers = [...cache].map(([paperId, { key, groups }]) => ({ paperId, key, groups }))
  const temporary = `${cachePath}.${process.pid}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify({ version: BAND_CACHE_VERSION, papers }))
    renameSync(temporary, cachePath)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

const sameParams = (params, expected) => Boolean(params) && Object.entries(expected).every(([key, value]) => params[key] === value)
  && Object.keys(params).length === Object.keys(expected).length
const VARIANTS = ['staff', 'public']
const KINDS = ['collocations', 'coOptions']
const emptyVariant = () => ({ collocations: new Map(), coOptions: new Map() })

// 文件格式：第一行是头（JSON：version、insightsVersion、generation、scannedAt、params），之后每行
// 「variant \t kind \t entryId \t 结果 JSON」。按行存、按行读：每个词条的结果在内存里是 UTF-8 Buffer（V8 堆外，
// 整个文件读进来就是这么大），查的时候只解析那一个词条。头不对、版本或参数对不上、行坏了都当没有这个文件。
export function readPrecomputed(file, params = ENTRY_SCAN_PARAMS) {
  if (!file) return null
  let bytes
  try { bytes = readFileSync(file) } catch { return null }
  try {
    let end = bytes.indexOf(10)
    if (end < 0) return null
    const header = JSON.parse(bytes.subarray(0, end).toString('utf8'))
    if (header?.version !== PRECOMPUTED_VERSION || header.insightsVersion !== INSIGHTS_VERSION || !sameParams(header.params, params)) return null
    const out = { header, staff: emptyVariant(), public: emptyVariant() }
    for (let start = end + 1; start < bytes.length; start = end + 1) {
      end = bytes.indexOf(10, start)
      if (end < 0) end = bytes.length
      if (end === start) continue
      const fields = []
      let at = start
      for (let n = 0; n < 3; n++) {
        const tab = bytes.indexOf(9, at)
        if (tab < 0 || tab > end) return null
        fields.push(bytes.subarray(at, tab).toString('utf8'))
        at = tab + 1
      }
      const [variant, kind, entryId] = fields
      if (!VARIANTS.includes(variant) || !KINDS.includes(kind) || at >= end) return null
      out[variant][kind].set(entryId, bytes.subarray(at, end))
    }
    return out
  } catch {
    return null
  }
}

export function writePrecomputed(file, { header, staff, public: open }) {
  if (!file) return
  const temporary = `${file}.${process.pid}.tmp`
  let fd = null
  try {
    fd = openSync(temporary, 'w')
    writeSync(fd, `${JSON.stringify(header)}\n`)
    for (const [variant, value] of [['staff', staff], ['public', open]]) {
      for (const kind of KINDS) {
        for (const [entryId, bytes] of value[kind]) {
          writeSync(fd, `${variant}\t${kind}\t${entryId}\t`)
          writeSync(fd, bytes)
          writeSync(fd, '\n')
        }
      }
    }
    closeSync(fd)
    fd = null
    renameSync(temporary, file)
  } catch (error) {
    if (fd !== null) closeSync(fd)
    rmSync(temporary, { force: true })
    throw error
  }
}

/**
 * pause：分档算完一卷后调一次（worker 里先把排队的小请求答掉）。
 * 方法都收 index（worker 自己的只读连接；测试里是测试库）。
 */
// 不需要词条元数据的方法（不调 metaOf）。worker 在元数据加载期间只先答这些；要元数据的方法放进来会在加载的让出点里
// 等同一次加载，转圈。给方法加上元数据依赖时，记得从这里拿掉。
// 搭配、完形同组只查预算结果（内存里，启动时读文件），也不要元数据。
// （定义在 otterEntryProjection.mjs：主线程客户端也要用，不必为此载整个计算模块。）
export { LONG_OPS, NO_META_OPS }

// scanParams：预算门槛（测试放低；文件里的参数和它对不上就当没有）。
export function createInsightsEngine({ rootDir, cachePath = null, precomputedPath = null, paperAssetsDir = null, scanParams = ENTRY_SCAN_PARAMS,
  pause = () => new Promise(resolve => setImmediate(resolve)), loadMeta = loadEntryMetaAsync, metaPause = pause } = {}) {
  // 元数据只加载一次（同时来的请求共用一个 Promise）；失败不留，下次再试。
  let meta = null
  const metaOf = () => (meta ??= Promise.resolve(loadMeta(rootDir, { pause: metaPause })).catch(error => { meta = null; throw error }))
  const bandCache = readBandCache(cachePath)
  const loadedPapers = bandCache.size
  let precomputed = readPrecomputed(precomputedPath, scanParams)
  const found = (viewer, kind, entryId) => {
    const bytes = precomputed?.[viewer?.staff ? 'staff' : 'public'][kind].get(entryId)
    return bytes ? JSON.parse(bytes.toString('utf8')) : null
  }
  let vocabReports = null
  const listeningEdges = createListeningEdgeStore({ paperAssetsDir, cacheDir: listeningEdgesDir(rootDir), readOnly: true })
  const edgesOf = listeningEdges.enabled ? listeningEdges.edgesOf : null
  return {
    loadedPapers,
    async warm() { await metaOf() },
    // 不要词条元数据：只查 occurrence 和读讲评文件（冷盘上曾在主线程卡 3.2 s，12-11 20:56 PT）。
    // 分步算（BUB-765）：每片让出给点词。
    heard(index, { entryId, viewer }, { pause: heardPause } = {}) {
      return runSteps(heardSteps(index, entryId, { viewer, listeningFor: listeningAnalysisReader(paperAssetsDir, { edgesOf }) }), { pause: heardPause })
    },
    async paperDifficulty(index, { paperId, viewer }) {
      const { lexicon } = await metaOf()
      return passageDifficulty(index, paperId, { viewer, lexicon })
    },
    // 词汇报告（BUB-634）：按当前正文现算，见 vocabReport.mjs。读行和归类分步，每片让出给点词。
    async vocabReport(index, args, { pause: reportPause } = {}) {
      const { vocabWords } = await metaOf()
      vocabReports ??= createVocabReports({ rootDir })
      return runSteps(vocabReports.steps(index, { ...args, lexicon: vocabWords() }), { pause: reportPause })
    },
    // 只读预算结果；还没有结果（首次预算没跑完、文件版本不对）时为 null，接口整节不出。请求时从不现算。
    collocations(_index, { entryId, viewer }) {
      if (!precomputed) return null
      const value = found(viewer, 'collocations', entryId)
      return { entryId, version: INSIGHTS_VERSION, generation: precomputed.header.generation, frequency: value?.frequency ?? null,
        before: value?.before ?? [], after: value?.after ?? [] }
    },
    coOptions(_index, { entryId, viewer }) {
      if (!precomputed) return null
      const value = found(viewer, 'coOptions', entryId)
      return { entryId, version: INSIGHTS_VERSION, generation: precomputed.header.generation, questions: value?.questions ?? 0, items: value?.items ?? [] }
    },
    precomputeStatus() {
      return precomputed && { generation: precomputed.header.generation, scannedAt: precomputed.header.scannedAt }
    },
    // 一遍顺序扫全库（两遍读，见 scanEntryInsights），员工、公开两份；扫完整体换上并落盘（临时文件改名）。
    // 每个词条的结果一算好就编码成 Buffer（堆外），堆里不同时留两份结果。generation：主线程看到的索引戳，随文件记下。
    async precompute(index, { generation = null } = {}) {
      const meta = await metaOf()
      const encode = value => Buffer.from(JSON.stringify(value), 'utf8')
      const options = { headwordOf: meta.headwordOf, posOf: meta.posOf, phrases: meta.phrases, pause, encode, params: scanParams }
      const started = performance.now()
      // 扫描期间把这条只读连接的页缓存放大（默认 2 MB；在 V8 堆外），扫完还原。
      const cacheSize = index.db.prepare('PRAGMA cache_size').get()?.cache_size ?? -2000
      if (SCAN_CACHE_KIB) index.db.exec(`PRAGMA cache_size = ${-SCAN_CACHE_KIB}`)
      const asVariant = scan => ({ collocations: new Map(Object.entries(scan.collocations)), coOptions: new Map(Object.entries(scan.coOptions)) })
      let staff
      let open
      let scannedRows = 0
      try {
        // 员工、公开两份同一遍读盘里算（生产 12-12 第一次分开扫：90 s、读盘 984 MB）。
        const scan = await scanEntryInsights(index, { ...options, viewers: { staff: { staff: true }, public: { staff: false } } })
        if (!scan) return null
        staff = asVariant(scan.staff)
        open = asVariant(scan.public)
        scannedRows = scan.staff.scanned
      } finally {
        index.db.exec(`PRAGMA cache_size = ${Number(cacheSize)}`)
      }
      const header = { version: PRECOMPUTED_VERSION, insightsVersion: INSIGHTS_VERSION, generation, scannedAt: new Date().toISOString(),
        params: scanParams }
      const next = { header, staff, public: open }
      const ms = Math.round(performance.now() - started)
      let writeError = null
      let bytes = null
      try {
        writePrecomputed(precomputedPath, next)
        bytes = precomputedPath ? statSync(precomputedPath).size : null
      } catch (error) { writeError = error.message }
      precomputed = next
      return { generation, scannedAt: header.scannedAt, ms, scannedRows, fileBytes: bytes, writeError,
        entries: { staff: staff.collocations.size, public: open.collocations.size },
        coOptionEntries: { staff: staff.coOptions.size, public: open.coOptions.size } }
    },
    // 手上已有的分档（缓存文件里的），不算、不要元数据：重启后全量补算没跑完时先给它。
    bandsCached(index) { return cachedGroupDifficulties(index, { viewer: { staff: true }, cache: bandCache }) },
    // 员工和公开两份一起出（共用按卷缓存）；有卷重算或清出缓存时落盘。
    async bands(index) {
      const { lexicon } = await metaOf()
      const before = new Set(bandCache.keys())
      const result = await groupDifficulties(index, { viewer: { staff: true }, lexicon, cache: bandCache, pause })
      if (!result) return null
      const changed = result.computed > 0 || [...before].some(paperId => !bandCache.has(paperId))
      if (changed) {
        // 写不了盘（只读、满了）只少了重启后的捷径，结果照给。
        try { writeBandCache(cachePath, bandCache) } catch (error) { result.cacheError = error.message }
      }
      return result
    },
  }
}
