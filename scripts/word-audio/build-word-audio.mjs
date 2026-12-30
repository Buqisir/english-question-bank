// 登记 + 词典 → 挂接表 server/paper-dictionary/word-audio.json（BUB-785）。录音登记、词典音标、短语词头、accepted-ipa.json 改了就重跑。
//   node scripts/word-audio/build-word-audio.mjs [--check] [--list]
// 一起写过生词两本词表的 server/vocabulary/program-audio.json（见 programs.mjs）。
// 一张卡两个词的（actor / actress），把两条录音接成一条，写进 app/public/vocabulary-assets/word-pairs-v1/（见 pairs.mjs）。
// --check：表过期就报错，不写。--list：列出登记过、现在没挂上的录音和原因。
import { readFileSync, writeFileSync } from 'node:fs'
import { PROGRAM_FILE, buildProgramAudio, programWords } from './programs.mjs'
import { stalePairs, writePairs } from './pairs.mjs'
import { ACCEPTED_FILE, SIDES, TABLE_FILE, buildTable, readEntries, readJson, readLedger, tableText } from './ledger.mjs'

const rows = readLedger()
const entries = readEntries()
const { table, dropped } = buildTable({ rows, entries, accepted: readJson(ACCEPTED_FILE).items })
const programs = buildProgramAudio({ words: programWords(), entries, table, rows })
const outputs = [[TABLE_FILE, tableText(table)], [PROGRAM_FILE, tableText(programs.table)]]
if (process.argv.includes('--check')) {
  if (outputs.some(([file, text]) => readFileSync(file, 'utf8') !== text)) {
    throw new Error('word-audio.json 过期：重跑 node scripts/word-audio/build-word-audio.mjs --list，看看哪些录音不再挂得上；只是写法不同的登记到 accepted-ipa.json，真改了念法的要重录')
  }
  const stale = stalePairs(programs.table)
  if (stale.length) throw new Error(`两个词接成的录音和表对不上，重跑 node scripts/word-audio/build-word-audio.mjs：${stale.join('、')}`)
} else {
  await writePairs(programs.table)
  for (const [file, text] of outputs) writeFileSync(file, text)
}
const count = SIDES.map((_, at) => Object.values(table).filter(ids => ids[at]).length)
console.log(`登记 ${rows.length} 条录音；挂上 ${Object.keys(table).length} 个读音或短语，英 ${count[0]}、美 ${count[1]}；对不上没挂的 ${dropped.length} 处`)
if (process.argv.includes('--list')) for (const { item, text: said, side, key, why } of dropped) console.log(`  ${item} ${said} ${side} → ${key}：${why}`)
console.log(`过生词词表：换上新录音 ${Object.keys(programs.table).length} 个词，还有旧录音的 ${programs.missing.length} 个`)
if (process.argv.includes('--list')) for (const { id, text: said, key, why } of programs.missing) console.log(`  ${id} ${said} ${key ?? ''}：${why}`)
