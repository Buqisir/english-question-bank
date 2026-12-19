#!/usr/bin/env node
// 没判过能不能画的单词，排队时先按具体度粗估一个档（BUB-545，规划线程 12-19 方案调研：四万英语词具体度评分）。
// 构建期一次性生成，原始评分表不进仓库，只存粗分的档：
//   node scripts/sense-assets/build-concreteness-estimate.mjs <concreteness_ratings.csv>
// 评分表：Brysbaert, Warriner & Kuperman (2014), Concreteness ratings for 40 thousand generally known English word lemmas,
//   Behavior Research Methods 46, 904–911；取自 https://huggingface.co/datasets/StephanAkkerman/concreteness-ratings 。
// 分档（1–5 分）：≥4 估 A（具体物件或动作），3–4 估 B（要场景），<3 估 C（抽象）。评分不分义项，只当排序参考，
// 画之前批次线程逐条确认档（N 档估不出来）。
import { readFileSync, writeFileSync } from 'node:fs'
import { loadOtterEntries } from '../word-books/sources.mjs'

const csv = process.argv[2]
if (!csv) { console.error('用法：build-concreteness-estimate.mjs <concreteness_ratings.csv>'); process.exit(2) }
const ratings = new Map()
for (const line of readFileSync(csv, 'utf8').split('\n').slice(1)) {
  const [word, bigram, mean] = line.split(',')
  if (!word || bigram !== '0') continue
  ratings.set(word.toLowerCase(), Number(mean))
}
const words = {}
for (const entry of loadOtterEntries().values()) {
  if ((entry.kind || 'word') !== 'word') continue
  const score = ratings.get(entry.headword.toLowerCase())
  if (score === undefined) continue
  words[entry.headword.toLowerCase()] = score >= 4 ? 'A' : score >= 3 ? 'B' : 'C'
}
const sorted = Object.fromEntries(Object.entries(words).sort(([a], [b]) => a.localeCompare(b)))
const out = {
  schemaVersion: 'word-concreteness-estimate-v1',
  source: 'Brysbaert, Warriner & Kuperman (2014) concreteness ratings, via huggingface.co/datasets/StephanAkkerman/concreteness-ratings',
  note: '单词（不分义项）具体度粗分的档：A ≥4、B 3–4、C <3。只给没判过的义项排序用，画之前逐条确认。生成：node scripts/sense-assets/build-concreteness-estimate.mjs <csv>。',
  counts: Object.fromEntries(['A', 'B', 'C'].map((g) => [g, Object.values(sorted).filter((v) => v === g).length])),
  words: sorted,
}
writeFileSync(new URL('../../data/vocabulary/word-books/image-prompts/word-concreteness-estimate-v1.json', import.meta.url), `${JSON.stringify(out, null, 0).replace(/,"words":\{/, ',\n"words":{\n').replace(/","/g, '",\n"').replace(/\}\}$/, '\n}}\n')}`)
console.log(out.counts, Object.keys(sorted).length)
