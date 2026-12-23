// 教材单元包的存储与读取（单元包规格 https://claude.ai/artifact/EP29cVopCvSpShFxQKG2G6，格式 docs/cuts/unit-pack/pack-v1.md）。
// 单元包是预制好的只读文件：流水线在导题机器上算好，导题账号按单元上传到 <rootDir>/<edition>/<unitKey>.json（原子写）。
// 包里有真题原句、讲评译文和听力原文，仓库是公开的，所以包不进 git，只放服务器数据目录；
// 默认目录在听力推荐标签目录下（scripts/backup-to-r2.sh 整目录 rclone copy listening-rec，已含子目录）。
// 可见性两层（Fable 2026-12-10 定）：整包 visibility=staff 时只给 staff；另外每句、每篇按来源卷当前的发布可见性再滤一遍，
// 滤掉后为空的题不出——包按 public 重建以后，来源卷仍可能被撤卷或降回软发布。
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const UNIT_PACK_SCHEMA = 'unit-pack-v1'
export const UNIT_PACK_EDITIONS = Object.freeze(['pep-2019'])
export const UNIT_PACK_MAX_BYTES = 2_000_000
export const UNIT_KEY_PATTERN = /^[a-z][a-z0-9]{0,7}-(?:u[1-9][0-9]?|welcome)$/
const MAX_WORDS = 400

export class UnitPackError extends Error {
  constructor(message, status = 400, code = 'UNIT_PACK_INVALID') {
    super(message)
    this.status = status
    this.code = code
  }
}

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** 上传前的校验：只查页面和出纸要用的骨架，其余字段原样保留（格式约定「字段只加不改」）。 */
export function validateUnitPack(document, { edition, unitKey } = {}) {
  const fail = message => { throw new UnitPackError(`单元包无效：${message}`) }
  if (!isObject(document)) fail('不是 JSON 对象')
  if (document.schema !== UNIT_PACK_SCHEMA) fail(`schema 应为 ${UNIT_PACK_SCHEMA}`)
  if (!UNIT_PACK_EDITIONS.includes(document.edition)) fail(`edition 应为 ${UNIT_PACK_EDITIONS.join(' / ')}`)
  if (edition && document.edition !== edition) fail('edition 与地址不一致')
  if (!['staff', 'public'].includes(document.visibility)) fail('visibility 应为 staff 或 public')
  const unit = document.unit
  if (!isObject(unit) || typeof unit.unitKey !== 'string' || !UNIT_KEY_PATTERN.test(unit.unitKey)) fail('unit.unitKey 不对')
  if (unitKey && unit.unitKey !== unitKey) fail('unitKey 与地址不一致')
  for (const key of ['bookKey', 'book', 'unit', 'title']) if (typeof unit[key] !== 'string' || !unit[key] || unit[key].length > 120) fail(`unit.${key} 不对`)
  if (!Number.isSafeInteger(unit.order) || unit.order < 1 || unit.order > 999) fail('unit.order 不对')
  if (!isObject(document.summary)) fail('summary 应为对象')
  if (!Array.isArray(document.words) || document.words.length > MAX_WORDS) fail('words 应为数组')
  for (const word of document.words) {
    if (!isObject(word) || typeof word.key !== 'string' || typeof word.headword !== 'string') fail('words[] 缺 key 或 headword')
    if (!Array.isArray(word.contexts) || !isObject(word.exercises)) fail(`${word.headword} 缺 contexts 或 exercises`)
    for (const context of word.contexts) {
      if (!isObject(context) || typeof context.sid !== 'string' || typeof context.text !== 'string' || !isObject(context.source)
        || typeof context.source.paperId !== 'string') fail(`${word.headword} 的语境句缺 sid、text 或 source.paperId`)
    }
  }
  return document
}

/** 一个单元在目录里的样子：只取轻字段，不带句子。 */
export function unitCatalogEntry(pack) {
  const { unitKey, bookKey, book, unit, order, title, structure } = pack.unit
  const summary = pack.summary ?? {}
  return {
    unitKey, bookKey, book, unit, order, title, structure: structure ?? null,
    edition: pack.edition, visibility: pack.visibility,
    words: summary.words ?? pack.words.length,
    builtAt: pack.built?.at ?? null,
  }
}

/**
 * 按来源卷可见性滤一份包，返回新对象（不改缓存里的原包）。visible(paperId) 为 true 才留。
 * 语境句看 source.paperId；挖空和填形式自带句子的按自己的 source.paperId（要有 text），老包只有 sid 的按 sid 指向留下的语境句（指不到的没有题面，一并去掉）；
 * 给中文写英文看 source.paperId；听力句看 link.paper；话题配套看 paperId。filtered 记被滤掉多少。
 */
export function presentUnitPack(pack, visible) {
  const filtered = { contexts: 0, exercises: 0, listening: 0, topics: 0 }
  const words = pack.words.map(word => {
    // alsoIn（同一句还出现在别的卷里）也按卷滤；没有 paperId 的去掉（不明就不放）。
    const contexts = word.contexts.filter(context => visible(context.source.paperId))
      .map(context => Array.isArray(context.alsoIn)
        ? { ...context, alsoIn: context.alsoIn.filter(entry => typeof entry?.paperId === 'string' && visible(entry.paperId)) }
        : context)
    filtered.contexts += word.contexts.length - contexts.length
    const sids = new Set(contexts.map(context => context.sid))
    const exercises = {}
    for (const [kind, list] of Object.entries(word.exercises)) {
      // 不是数组的不认识，整项不给（出错时拦下，不放行）。
      if (!Array.isArray(list)) { exercises[kind] = []; continue }
      // 题自带句子（流水线 lr3tza @a982c73a 起，同 contexts 的形状）就按它自己的来源卷判，自带 text 却没有来源卷的去掉；
      // 老包的题只有 sid，按 sid 指向留下的语境句。
      const kept = list.filter(item => (kind === 'zh' || typeof item?.text === 'string' || item?.source !== undefined)
        ? typeof item?.source?.paperId === 'string' && visible(item.source.paperId) && typeof item.text === 'string'
        : sids.has(item?.sid))
      filtered.exercises += list.length - kept.length
      exercises[kind] = kept
    }
    return { ...word, contexts, exercises }
  })
  let listening = pack.listening
  if (isObject(listening) && Array.isArray(listening.items)) {
    const items = listening.items.filter(item => typeof item?.link?.paper === 'string' && visible(item.link.paper))
    filtered.listening += listening.items.length - items.length
    listening = { ...listening, items }
  }
  let topics = pack.topics
  if (isObject(topics) && isObject(topics.picks)) {
    const picks = { ...topics.picks }
    for (const [kind, pick] of Object.entries(picks)) {
      if (!isObject(pick)) continue
      // 没有 items 的（如听力 needs-labels）只留状态和说明，别的字段不放。
      if (!Array.isArray(pick.items)) { picks[kind] = { status: pick.status, ...(typeof pick.note === 'string' && { note: pick.note }) }; continue }
      const items = pick.items.filter(item => typeof item?.paperId === 'string' && visible(item.paperId))
      filtered.topics += pick.items.length - items.length
      picks[kind] = { ...pick, items }
    }
    topics = { ...topics, picks }
  }
  return { ...pack, words, listening, topics, filtered }
}

/** @param {{ rootDir: string, warn?: Function }} options */
export function createUnitPackStore({ rootDir, warn = console.warn, maxCachedPacks = 6 }) {
  // 整包一份约 0.2 MB JSON、解析后几 MB：只留最近读过的几份（Map 按插入顺序当 LRU）；目录项另存，很小。
  const cache = new Map()
  const catalog = new Map()

  function fileOf(edition, unitKey) {
    if (!UNIT_PACK_EDITIONS.includes(edition)) throw new UnitPackError('没有这个教材版本', 404, 'UNIT_PACK_NOT_FOUND')
    if (!UNIT_KEY_PATTERN.test(String(unitKey || ''))) throw new UnitPackError('没有这个单元', 404, 'UNIT_PACK_NOT_FOUND')
    return path.join(rootDir, edition, `${unitKey}.json`)
  }

  /** 读一份包，按文件 mtime 和大小缓存；文件坏了当没有并记一条警告。 */
  function signatureOf(file) {
    try {
      const stat = statSync(file)
      return `${stat.mtimeMs}:${stat.size}`
    } catch { return null }
  }

  function load(file, edition, unitKey) {
    try {
      return validateUnitPack(JSON.parse(readFileSync(file, 'utf8')), { edition, unitKey })
    } catch (error) {
      warn(`[unit-pack] 忽略 ${file}：${error.message}`)
      return null
    }
  }

  function read(edition, unitKey) {
    const file = fileOf(edition, unitKey)
    const signature = signatureOf(file)
    if (!signature) { cache.delete(file); return null }
    const cached = cache.get(file)
    if (cached?.signature === signature) {
      cache.delete(file)
      cache.set(file, cached)
      return cached.pack
    }
    const pack = load(file, edition, unitKey)
    cache.delete(file)
    cache.set(file, { signature, pack })
    while (cache.size > maxCachedPacks) cache.delete(cache.keys().next().value)
    return pack
  }

  function write(edition, unitKey, document) {
    const file = fileOf(edition, unitKey)
    const pack = validateUnitPack(document, { edition, unitKey })
    const body = `${JSON.stringify(pack)}\n`
    if (Buffer.byteLength(body) > UNIT_PACK_MAX_BYTES) throw new UnitPackError('单元包太大')
    mkdirSync(path.dirname(file), { recursive: true })
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`
    try {
      writeFileSync(temp, body)
      renameSync(temp, file)
    } catch (error) {
      rmSync(temp, { force: true })
      throw error
    }
    cache.delete(file)
    catalog.delete(file)
    return { edition, unitKey, visibility: pack.visibility, words: pack.words.length, bytes: Buffer.byteLength(body) }
  }

  /** 一个版本下全部单元的目录项（按 order 排），不管可见性；可见性由接口层判。 */
  function list(edition) {
    if (!UNIT_PACK_EDITIONS.includes(edition)) return []
    const dir = path.join(rootDir, edition)
    if (!existsSync(dir)) return []
    const entries = []
    for (const name of readdirSync(dir)) {
      const match = /^(.+)\.json$/.exec(name)
      if (!match || !UNIT_KEY_PATTERN.test(match[1])) continue
      const file = path.join(dir, name)
      const signature = signatureOf(file)
      if (!signature) continue
      let cached = catalog.get(file)
      if (cached?.signature !== signature) {
        const pack = load(file, edition, match[1])
        cached = { signature, entry: pack ? unitCatalogEntry(pack) : null }
        catalog.set(file, cached)
      }
      if (cached.entry) entries.push(cached.entry)
    }
    return entries.sort((a, b) => a.order - b.order || a.unitKey.localeCompare(b.unitKey))
  }

  /** 一个版本的单元包目录，给在 worker 线程里自己读包的调用方（词汇报告取课本释义）。 */
  const directoryOf = edition => UNIT_PACK_EDITIONS.includes(edition) ? path.join(rootDir, edition) : null

  return { read, write, list, directoryOf }
}
