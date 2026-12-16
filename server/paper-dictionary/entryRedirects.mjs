import { readFileSync } from 'node:fs'
import path from 'node:path'

const DATA_DIR = path.join(import.meta.dirname, 'otter-data')

// 词条合并（BUB-512）：otter-data/entry-redirects.json 是「被并的旧词条 → 保留词条」，sense-moves.json 的
// rehome 表是旧词条每个义项的去向（null = 保留词条里没有对应义项）。两张表无链无环（verify-otter-index 查）。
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
  const senses = new Map(Object.entries(read('sense-moves.json').rehome ?? {}))
  const entryOfSense = senseId => String(senseId).split('#')[0]
  return {
    size: entries.size,
    /** 原表（旧 id → 保留 id），给词典自己建查词、看板用。 */
    entries,
    /** 被并的旧词条 id → 保留词条 id；别的 id 原样返回。 */
    entry: entryId => entries.get(entryId) ?? entryId,
    isRedirected: entryId => entries.has(entryId),
    /**
     * 旧义项 id → { senseId, moved }。旧词条的义项按 rehome 改挂；rehome 为 null 时 senseId 为 null（按词条显示）。
     * 不是被并词条的义项原样返回。
     */
    sense(senseId) {
      if (typeof senseId !== 'string' || !entries.has(entryOfSense(senseId))) return { senseId: senseId ?? null, moved: false }
      return { senseId: senses.has(senseId) ? senses.get(senseId) : null, moved: true }
    },
  }
}

let shared
/** 进程里共用一份（表随发版变，不在运行中变）。 */
export function entryRedirects() {
  shared ??= createEntryRedirects()
  return shared
}
