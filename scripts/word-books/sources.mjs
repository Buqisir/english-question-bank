// 词书构建的数据读取：3000 词源表 + 已审教学内容 + 獭獭词条（git 里的快照）。
import { readFileSync, readdirSync } from 'node:fs'
import { gaokaoHeadwordVariants } from '../../server/paper-dictionary/gaokao.mjs'

export const ROOT = new URL('../../', import.meta.url)
export const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, ROOT), 'utf8'))

export function loadOtterEntries() {
  const dir = new URL('server/paper-dictionary/otter-data/entries/', ROOT)
  const entries = new Map()
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.json')) continue
    const entry = JSON.parse(readFileSync(new URL(name, dir), 'utf8'))
    if (entry.entryId) entries.set(entry.entryId, entry)
  }
  return entries
}

// 词头比较口径：小写、弯撇号变直、去掉缩写点和断词空格（liv ely、X- ray、B.C.）。
export function foldHeadword(text) {
  return String(text).toLowerCase().replace(/[’‘]/g, "'").replace(/\.(?=\S|$)/g, '').replace(/\s*-\s*/g, '-').trim()
}

export function buildHeadwordIndex(otter) {
  const index = new Map()
  for (const entry of otter.values()) {
    for (const form of [entry.headword, ...(entry.variants || []).filter((v) => typeof v === 'string')]) {
      const key = foldHeadword(form)
      const prev = index.get(key)
      // 同一写法有多条时，优先课标表里的那条（May/may 这类）。
      if (!prev || (!prev.lists?.includes('3000') && entry.lists?.includes('3000'))) index.set(key, entry)
      // 词典短语词头带占位（ought to do sth）；源表写的是 ought to，也要找得到。
      for (const tail of [/\s+(sth|sb|sb\/sth|oneself)$/, /\s+(do|doing)\s+(sth|sb)$/, /\s+to do\s+(sth|sb)$/]) {
        const bare = key.replace(tail, '')
        if (bare !== key && !index.has(bare)) index.set(bare, entry)
      }
    }
  }
  return index
}

export function loadGaokao() {
  const source = readJson('server/vocabulary-data/gaokao-frequency-source-content-v1.json')
  const reviewed = new Map(readJson('server/vocabulary-data/gaokao-frequency-learning-reviewed-v1.json').entries.map((e) => [e.entryId, e]))
  const overrides = new Map(readJson('server/vocabulary-data/gaokao-frequency-headword-overrides-v1.json').entries.map((e) => [e.sourceOrder, e.headword]))
  return source.entries
    .slice()
    .sort((a, b) => a.sourceOrder - b.sourceOrder)
    .map((entry) => ({ ...entry, headword: overrides.get(entry.sourceOrder) || entry.headword, reviewed: reviewed.get(entry.entryId) }))
}

// 3000 词一条 → 獭獭词条。先按源表写法的各变体找，再试把断词空格整个去掉。
export function matchOtterEntry(gaokaoEntry, index) {
  const tried = []
  for (const variant of gaokaoHeadwordVariants(gaokaoEntry.headword)) tried.push(variant.cased)
  tried.push(gaokaoEntry.headword.replace(/\s+/g, ''))
  if (gaokaoEntry.reviewed?.headword) tried.push(gaokaoEntry.reviewed.headword)
  for (const form of tried) {
    const hit = index.get(foldHeadword(form))
    if (hit) return hit
  }
  return null
}
