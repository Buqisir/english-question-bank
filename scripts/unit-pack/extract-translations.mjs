#!/usr/bin/env node
// 单元包：从各卷当前发布版本的讲评文件里取句级译文，压成一份小 JSON（translations.mjs 的格式）。
// 用法：node scripts/unit-pack/extract-translations.mjs --index <otter.sqlite> --assets <paper-assets 根> --out <文件>
// 只读：出现索引只读打开（readOnly + query_only），只用来列卷和版本；讲评文件逐卷读、取完即丢，不一次全载进内存。
// 唯一写的是 --out。在生产上跑属于生产只读操作，要先有 Owner 授权。
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { ANALYSIS_FILES, LISTENING_FILE, extractPaperTranslations } from './translations.mjs'

const { values } = parseArgs({ options: { index: { type: 'string' }, assets: { type: 'string' }, out: { type: 'string' } } })
if (!values.index || !values.assets || !values.out) throw new Error('需要 --index、--assets、--out')

const db = new DatabaseSync(values.index, { readOnly: true })
db.exec('PRAGMA query_only = ON')
const papers = db.prepare("SELECT paper_id AS paperId, version_name AS versionName FROM paper_index WHERE status = 'indexed' ORDER BY paper_id").all()
db.close()

const readJson = file => { try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null } catch { return null } }
const out = []
const stats = { papers: papers.length, missingDir: 0, withPairs: 0, withParagraphs: 0, withListening: 0, pairs: 0, paragraphs: 0, listening: 0 }
for (const { paperId, versionName } of papers) {
  const versionDir = path.join(values.assets, paperId, 'versions', String(versionName ?? ''), 'analyses')
  const latestDir = path.join(values.assets, paperId, 'latest', 'analyses')
  const dir = versionName && existsSync(versionDir) ? versionDir : existsSync(latestDir) ? latestDir : null
  if (!dir) { stats.missingDir++; continue }
  const analyses = {}
  for (const file of [...ANALYSIS_FILES, LISTENING_FILE]) analyses[file] = readJson(path.join(dir, file))
  const t = extractPaperTranslations(paperId, analyses)
  const n = Object.keys(t.listening).length
  if (t.pairs.length) stats.withPairs++
  if (t.paragraphs.length) stats.withParagraphs++
  if (n) stats.withListening++
  stats.pairs += t.pairs.length
  stats.paragraphs += t.paragraphs.length
  stats.listening += n
  if (t.pairs.length || t.paragraphs.length || n) out.push(t)
}
writeFileSync(values.out, JSON.stringify({ schemaVersion: 'unit-pack-translations-v1', at: new Date().toISOString(), stats, papers: out }) + '\n')
console.log(JSON.stringify(stats))
