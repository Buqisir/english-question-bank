#!/usr/bin/env node
// 游离词原文义侧表（BUB-518）：从卷子正文里挑「查词给不出整词义」的词，连原句一起出包，交预制代理按原文写意思。
// 存量用；每日增量见 daily.mjs。过滤口径见 candidates.mjs。
//
//   node scripts/paper-dictionary/stray-gloss/scan-candidates.mjs <export.json> <out.json> [--limit 100] [--batch sg-xxx]
//
// export.json：只读导出的题组数组（每组 { id, paperId, sourceType, materialText }，如 12-10 的 big-inv-338papers.json）。
// 不读生产接口。
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { collectWords, createCandidateFilter, exportSentences, tallySummary } from './candidates.mjs'

const args = process.argv.slice(2)
const [exportFile, outFile] = args.filter(arg => !arg.startsWith('--') && !/^\d+$/u.test(arg) && !/^sg-/u.test(arg))
if (!exportFile || !outFile) throw new Error('usage: scan-candidates.mjs <export.json> <out.json> [--limit 100] [--batch sg-xxx]')
const option = name => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : null }
const limit = Number(option('--limit') ?? 100)
const batchId = option('--batch') ?? 'sg-next'

const words = collectWords(exportSentences(JSON.parse(readFileSync(exportFile, 'utf8'))))
const { ranked, tally } = await createCandidateFilter().rank(words)
writeFileSync(outFile, `${JSON.stringify({ batchId, source: path.basename(exportFile), words: ranked.slice(0, limit) }, null, 1)}\n`)
console.log(JSON.stringify({ ...tallySummary(tally), candidates: ranked.length, written: Math.min(limit, ranked.length) }))
