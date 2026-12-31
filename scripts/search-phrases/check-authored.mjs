#!/usr/bin/env node
// 只读检查写搜法 worker 的产出（BUB-382）：node scripts/search-phrases/check-authored.mjs <request.json> <authored.json>
// 合格输出「搜法合格：N 组」并退出 0；否则逐条列出要重写的组并退出 1。不写任何文件。
import { readFileSync } from 'node:fs'
import { searchPhrasesAuthoredProblems } from '../../shared/search-phrases/searchPhrases.mjs'

const [requestFile, authoredFile] = process.argv.slice(2)
if (!requestFile || !authoredFile) {
  console.error('用法：check-authored.mjs <search-phrases-request.json> <search-phrases-authored.json>')
  process.exit(2)
}
const request = JSON.parse(readFileSync(requestFile, 'utf8'))
let authored
try { authored = JSON.parse(readFileSync(authoredFile, 'utf8')) } catch (error) {
  console.log(`${authoredFile} 读不出来或不是合法 JSON：${error.message}`)
  process.exit(1)
}
const problems = searchPhrasesAuthoredProblems(request, authored)
if (!problems.length) {
  console.log(`搜法合格：${request.groups.length} 组`)
  process.exit(0)
}
console.log(`${problems.length} 处要改（只改这些组）：`)
for (const problem of problems) console.log(`- ${problem.message}`)
process.exit(1)
