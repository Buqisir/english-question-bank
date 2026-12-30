// 登记 + 词典 → 挂接表 server/paper-dictionary/word-audio.json（BUB-785）。录音登记、词典音标、短语词头、accepted-ipa.json 改了就重跑。
//   node scripts/word-audio/build-word-audio.mjs [--check] [--list]
// --check：表过期就报错，不写。--list：列出登记过、现在没挂上的录音和原因。
import { readFileSync, writeFileSync } from 'node:fs'
import { ACCEPTED_FILE, SIDES, TABLE_FILE, buildTable, readEntries, readJson, readLedger, tableText } from './ledger.mjs'

const rows = readLedger()
const { table, dropped } = buildTable({ rows, entries: readEntries(), accepted: readJson(ACCEPTED_FILE).items })
const text = tableText(table)
if (process.argv.includes('--check')) {
  if (readFileSync(TABLE_FILE, 'utf8') !== text) {
    throw new Error('word-audio.json 过期：重跑 node scripts/word-audio/build-word-audio.mjs --list，看看哪些录音不再挂得上；只是写法不同的登记到 accepted-ipa.json，真改了念法的要重录')
  }
} else writeFileSync(TABLE_FILE, text)
const count = SIDES.map((_, at) => Object.values(table).filter(ids => ids[at]).length)
console.log(`登记 ${rows.length} 条录音；挂上 ${Object.keys(table).length} 个读音或短语，英 ${count[0]}、美 ${count[1]}；对不上没挂的 ${dropped.length} 处`)
if (process.argv.includes('--list')) for (const { item, text: said, side, key, why } of dropped) console.log(`  ${item} ${said} ${side} → ${key}：${why}`)
