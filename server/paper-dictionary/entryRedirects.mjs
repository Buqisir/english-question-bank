import { readFileSync } from 'node:fs'
import path from 'node:path'

const DATA_DIR = path.join(import.meta.dirname, 'otter-data')

// 词条合并（BUB-512）：otter-data/entry-redirects.json 是「被并的旧词条 → 保留词条」，sense-moves.json 的
// rehome 表是旧词条每个义项的去向（null = 保留词条里没有对应义项）。moves 表是从同形词条里撤下的义项的去向
// （BUB-561：found 里 find 的义项 → w:find 的义项；null = 没有对应义项）。各表无链无环（verify-otter-index 查）。
// 用户库里存的旧 id 不在这里改写：读的时候解析；生词本的词由 runtime 走 relinkWord 改挂。
export function createEntryRedirects({ dataDir = DATA_DIR } = {}) {
  const read = name => {
    try {
      return JSON.parse(readFileSync(path.join(dataDir, name), 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return {}
      throw error
    }
  }
  const entries = new Map(Object.entries(read('entry-redirects.json').redirects ?? {}).map(([from, { to }]) => [from, to]))
  const { rehome = {}, moves = {} } = read('sense-moves.json')
  const senses = new Map(Object.entries(rehome))
  const withdrawn = new Map(Object.entries(moves))
  // inflected-senses.json（BUB-789）：从原形分出来的词条（leading）有哪些写法；原形自己也有那个意思的，另立在哪条（lead#s4 → lead 的新义项）。
  const { written = {}, own = {} } = read('inflected-senses.json')
  const spellings = new Map(Object.entries(written).map(([entryId, forms]) => [entryId, new Set(forms)]))
  const plain = surface => surface.normalize('NFC').toLowerCase().replaceAll('’', '\'').replace(/(?:'s|(?<=s)')$/u, '')
  const entryOfSense = senseId => String(senseId).split('#')[0]
  return {
    size: entries.size,
    /** 原表（旧 id → 保留 id），给词典自己建查词、看板用。 */
    entries,
    /** 被并的旧词条 id → 保留词条 id；别的 id 原样返回。 */
    entry: entryId => entries.get(entryId) ?? entryId,
    isRedirected: entryId => entries.has(entryId),
    /**
     * 旧义项 id → { senseId, entryId, moved }。撤下的义项按 moves、被并词条的义项按 rehome 给去处；去处可能在另一个
     * 词条里，entryId 就是去处词条。去处为 null 时 senseId 为 null、entryId 是原词条（被并的给保留词条）：
     * 调用方按词条显示，不能拿第一个义项顶上。别的义项原样返回。
     * surface：那一处写的是什么（知道就要传）。去处是变形的词条（leading）、那一处写的却是原形（lead role）时不能跟过去：
     * 给原形自己的那条；原形没有这个意思的给 null，并标 misfit（等 sense-moves 退回重判）。
     */
    sense(senseId, surface = null) {
      if (typeof senseId !== 'string') return { senseId: null, entryId: null, moved: false }
      const from = entryOfSense(senseId)
      const kept = entries.get(from) ?? from
      const target = withdrawn.has(senseId) ? withdrawn.get(senseId)
        : entries.has(from) ? senses.get(senseId) ?? null : undefined
      if (target === undefined) return { senseId, entryId: from, moved: false }
      const forms = target === null ? undefined : spellings.get(entryOfSense(target))
      if (forms && surface && entryOfSense(target) !== from && !forms.has(plain(surface))) return { senseId: own[senseId] ?? null, entryId: kept, moved: true, misfit: true }
      return { senseId: target, entryId: target === null ? kept : entryOfSense(target), moved: true }
    },
  }
}

let shared
/** 进程里共用一份（表随发版变，不在运行中变）。 */
export function entryRedirects() {
  shared ??= createEntryRedirects()
  return shared
}
