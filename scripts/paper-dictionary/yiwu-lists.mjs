#!/usr/bin/env node
// 义务教育词表标记：按 data/vocabulary/yiwu-2022-lists-v1.json 给獭獭词条写 yiwuLists。
//   三级 1,600 词 → ["yw2022-3"]；其中二级 505 词 → ["yw2022-3", "yw2022-2"]。
// 只加这一个字段（紧跟在 lists 后面），不改 lists 等现有字段；不在表里的词条去掉 yiwuLists。
//   node scripts/paper-dictionary/yiwu-lists.mjs           写入
//   node scripts/paper-dictionary/yiwu-lists.mjs --check   只核对，词条和表不一致时退出码 1
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
const entriesDir = path.join(root, 'server/paper-dictionary/otter-data/entries')
const table = JSON.parse(readFileSync(path.join(root, 'data/vocabulary/yiwu-2022-lists-v1.json'), 'utf8'))
const check = process.argv.includes('--check')

const YIWU_LEVEL3 = 'yw2022-3'
const YIWU_LEVEL2 = 'yw2022-2'

assert.equal(table.words.length, 1600, '三级词应为 1,600 个')
assert.equal(table.words.filter(word => word.level2).length, 505, '二级词应为 505 个')
const wanted = new Map()
for (const word of table.words) {
  assert(word.entryIds.length, `没有对应词条：${word.entry}`)
  for (const entryId of word.entryIds) {
    const lists = wanted.get(entryId) ?? new Set()
    lists.add(YIWU_LEVEL3)
    if (word.level2) lists.add(YIWU_LEVEL2)
    wanted.set(entryId, lists)
  }
}

const seen = new Set()
const stale = []
let changed = 0
for (const name of readdirSync(entriesDir).filter(name => name.endsWith('.json')).sort()) {
  const file = path.join(entriesDir, name)
  const text = readFileSync(file, 'utf8')
  const entry = JSON.parse(text)
  seen.add(entry.entryId)
  const lists = wanted.has(entry.entryId) ? [YIWU_LEVEL3, YIWU_LEVEL2].filter(list => wanted.get(entry.entryId).has(list)) : null
  if (JSON.stringify(entry.yiwuLists ?? null) === JSON.stringify(lists)) continue
  changed++
  if (check) { stale.push(entry.entryId); continue }
  const next = {}
  for (const [key, value] of Object.entries(entry)) {
    if (key === 'yiwuLists') continue
    next[key] = value
    if (key === 'lists' && lists) next.yiwuLists = lists
  }
  if (lists && !('lists' in entry)) next.yiwuLists = lists
  writeFileSync(file, JSON.stringify(next, null, 2) + '\n')
}
const missing = [...wanted.keys()].filter(entryId => !seen.has(entryId))
assert.deepEqual(missing, [], `表里的词条不存在：${missing.join(', ')}`)
if (check) {
  assert.deepEqual(stale, [], `yiwuLists 和义务教育词表不一致（${stale.length} 条）：${stale.slice(0, 10).join(', ')}；运行 node scripts/paper-dictionary/yiwu-lists.mjs`)
  console.log(`义务教育词表标记一致：${wanted.size} 个词条`)
} else {
  console.log(`写入 ${changed} 个词条；共 ${wanted.size} 个词条带 yiwuLists`)
}
