// 词典第二档里要读词条元数据的计算（单卷难度、全库分档、搭配、完形同组），给 worker 线程用；测试也可在本线程直接用。
// 服务里只在 otterInsightsWorker.mjs 里跑：读整个词条目录（生产 169 MB）和按卷算分档都不能占主线程（12-11 事故：
// 部署后首个请求在主线程卡 7.6 s，之后 40 s 里 40 多次 100–150 ms）。
//
// 分档按卷缓存，并落盘成一个 JSON 文件（cachePath）：重启后直接读，只补算键变了的卷。键 = 发布版本、摘要、
// indexed_at、最近判义时间、已知词口径版本、分档版本、minTokens（见 groupDifficulties）。文件先写临时文件再改名；
// 读到坏文件或版本不对的文件当空缓存，在这里重算。
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { resolvePaperAssetReadPaths } from '../paper-import/assetPaths.mjs'
import { readMatchEntriesAsync, sentenceTextSha } from './otterIndexer.mjs'
import { clozeCoOptions, collocations, difficultyLexicon, groupDifficulties, heardSentences, passageDifficulty, phraseSpans } from './otterInsights.mjs'

export const BAND_CACHE_VERSION = 'otter-band-cache-1'

// 词条元数据（课标词头、首义项词性、已有短语、已知词口径）从 git 里的词条文件读一次；词条更新随部署重启生效。
// 一遍读：用 otterIndexer 的 readMatchEntriesAsync（全站同一套读法），onEntry 在同一次解析里顺手取词性和义项里的短语。
// 分批读、分片解析，每批和每片之间调 pause（worker 在这里先答不需要元数据的请求，比如 heard）。
export async function loadEntryMetaAsync(rootDir, { pause = () => new Promise(resolve => setImmediate(resolve)) } = {}) {
  const pos = new Map()
  const senseText = []
  const onEntry = parsed => {
    const senses = Array.isArray(parsed?.senses) ? parsed.senses : []
    if (parsed?.entryId) pos.set(parsed.entryId, senses[0]?.pos ?? null)
    // 单词词条里写成义项的短语（「短语 空调（air conditioning）」）也算已有短语，搭配不再重复列。
    for (const sense of senses) {
      for (const [, english] of String(sense?.glossZh ?? '').matchAll(/[（(]([A-Za-z][A-Za-z '’/-]+)[）)]/gu)) senseText.push(english)
    }
  }
  const entries = await readMatchEntriesAsync(rootDir, { pause, onEntry, pauseEachBatch: true })
  let lemmas = {}
  try {
    lemmas = JSON.parse(await readFile(path.join(import.meta.dirname, '../../shared/paper-dictionary/data/ecdict-lemmas.json'), 'utf8')).lemmas ?? {}
  } catch { /* 没有词形表时只按规则还原（单测、本地缺数据） */ }
  await pause()
  return metaFrom(entries, { pos, senseText, lemmas })
}

function metaFrom(entries, { pos, senseText, lemmas }) {
  const lexicon = difficultyLexicon(entries, { lemmas })
  // 分档缓存跨部署落盘：口径版本之外再带上已知词和词形表的内容指纹，只换数据不升版本时也会重算。
  const digest = createHash('sha256')
  for (const id of [...lexicon.knownEntries].sort()) digest.update(`${id}\n`)
  for (const key of Object.keys(lemmas).sort()) digest.update(`${key}>${lemmas[key]}\n`)
  lexicon.version = `${lexicon.version}:${digest.digest('hex').slice(0, 12)}`
  const phrases = phraseSpans([...entries.values()].filter(entry => entry.kind === 'phrase').map(entry => entry.headword).concat(senseText))
  return { lexicon, phrases, headwordOf: id => entries.get(id)?.headword ?? null, posOf: id => pos.get(id) ?? null }
}

// 一份卷的听力原文句子时间和录音地址（讲评文件 listening-analysis-v1）；没有讲评时为 null。
// worker 里没有请求的发布读取器：按索引记下的发布版本读 versions/<版本>，没有这个目录时读 latest。可见范围已由 occurrence
// 查询按 viewer 过滤；句子文字指纹（source_text_sha）对不上的句子 heardSentences 会丢掉，读到别的版本也不会给错时间。
// 连读标记不在这里读：主线程只给选中的几句读（otterInsightRoutes.mjs withConnectedSpeech）。
export function listeningAnalysisReader(paperAssetsDir) {
  return (paperId, versionName) => {
    if (!paperAssetsDir || !paperId) return null
    const versioned = versionName ? resolvePaperAssetReadPaths(paperAssetsDir, paperId, versionName) : null
    const paths = versioned && existsSync(versioned.baseDir) ? versioned : resolvePaperAssetReadPaths(paperAssetsDir, paperId, 'latest')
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
    // 录音和讲评取自同一个发布目录（latest 或 versions/vN），时间才对得上。
    const dir = path.relative(paperAssetsDir, paths.baseDir).split(path.sep).join('/')
    return { sentences, audioUrl: `/paper-assets/${dir}/listening/playback.mp3` }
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

/**
 * pause：分档算完一卷后调一次（worker 里先把排队的小请求答掉）。
 * 方法都收 index（worker 自己的只读连接；测试里是测试库）。
 */
// 不需要词条元数据的方法（不调 metaOf）。worker 在元数据加载期间只先答这些；要元数据的方法放进来会在加载的让出点里
// 等同一次加载，转圈。给方法加上元数据依赖时，记得从这里拿掉。
export const NO_META_OPS = new Set(['heard', 'stats'])

export function createInsightsEngine({ rootDir, cachePath = null, paperAssetsDir = null, pause = () => new Promise(resolve => setImmediate(resolve)),
  loadMeta = loadEntryMetaAsync, metaPause = pause } = {}) {
  // 元数据只加载一次（同时来的请求共用一个 Promise）；失败不留，下次再试。
  let meta = null
  const metaOf = () => (meta ??= Promise.resolve(loadMeta(rootDir, { pause: metaPause })).catch(error => { meta = null; throw error }))
  const bandCache = readBandCache(cachePath)
  const loadedPapers = bandCache.size
  const brief = (meta, item) => ({ ...item, headword: meta.headwordOf(item.entryId) })
  return {
    loadedPapers,
    async warm() { await metaOf() },
    // 不要词条元数据：只查 occurrence 和读讲评文件（冷盘上曾在主线程卡 3.2 s，12-11 20:56 PT）。
    heard(index, { entryId, viewer }) {
      return heardSentences(index, entryId, { viewer, listeningFor: listeningAnalysisReader(paperAssetsDir) })
    },
    async paperDifficulty(index, { paperId, viewer }) {
      const { lexicon } = await metaOf()
      return passageDifficulty(index, paperId, { viewer, lexicon })
    },
    async collocations(index, { entryId, viewer }) {
      const meta = await metaOf()
      const result = collocations(index, entryId, { viewer, headwordOf: meta.headwordOf, phrases: meta.phrases })
      return result && { ...result, before: result.before.map(item => brief(meta, item)), after: result.after.map(item => brief(meta, item)) }
    },
    async coOptions(index, { entryId, viewer }) {
      const meta = await metaOf()
      const result = clozeCoOptions(index, entryId, { viewer, posOf: meta.posOf })
      return result && { ...result, items: result.items.map(item => brief(meta, item)) }
    },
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
