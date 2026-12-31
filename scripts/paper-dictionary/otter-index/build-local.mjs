#!/usr/bin/env node
// 开发用：从仓库里的样卷（paper-asset.json）造一个 otter.sqlite，给词典相关线程本地开发。
// 用法：node scripts/paper-dictionary/otter-index/build-local.mjs [--out data/paper-dictionary/otter.sqlite] [目录…]
// 不碰生产，不读生产接口。生产补录用 backfill.mjs，要 Owner 授权。
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { localPaper } from '../dict-update/source.mjs'
import { openOtterIndex } from '../../../server/paper-dictionary/otterIndex.mjs'
import { createIndexMatcher, indexPaper, matcherVersionFor, readMatchEntries } from '../../../server/paper-dictionary/otterIndexer.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const { values, positionals } = parseArgs({ options: { out: { type: 'string' } }, allowPositionals: true })
const out = path.resolve(values.out ?? path.join(rootDir, 'data/paper-dictionary/otter.sqlite'))
const roots = positionals.length ? positionals : ['app/public/paper-assets', 'test-fixtures/paper-assets', 'test-fixtures/retired-paper-assets']

function* assetDirs(dir) {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    const child = path.join(dir, name)
    if (!statSync(child).isDirectory()) continue
    if (existsSync(path.join(child, 'paper-asset.json'))) yield child
    else yield* assetDirs(child)
  }
}

const readOptional = file => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
for (const suffix of ['', '-wal', '-shm']) rmSync(out + suffix, { force: true })
const index = openOtterIndex({ filePath: out })
const entries = readMatchEntries(rootDir)
const match = createIndexMatcher(entries)
const matcherVersion = matcherVersionFor(entries)
index.syncEntries(entries)
const seen = new Set()
let indexed = 0
for (const root of roots) {
  for (const dir of assetDirs(path.resolve(rootDir, root))) {
    let paper
    try { paper = localPaper(dir) } catch (error) { console.warn(`跳过 ${dir}: ${error.message}`); continue }
    if (seen.has(paper.paperId)) continue
    seen.add(paper.paperId)
    const answers = readOptional(path.join(dir, 'answer-key.json'))?.answers ?? {}
    for (const group of paper.groups) for (const question of group.questions) question.answer = answers[question.questionId]?.answer ?? null
    const meta = readOptional(path.join(dir, 'import-meta.json'))?.paper
    try {
      const result = indexPaper(index, {
        ...paper, versionName: 'local', publicationDigest: paper.revisionId, visibility: 'public',
        tier: paper.type === 'real' ? 'gaokao' : 'mock', year: meta?.year ?? null,
        listeningAnalysis: readOptional(path.join(dir, 'analyses/listening-analysis-v1.json')),
      }, { match, matcherVersion, recompute: false })
      indexed++
      console.log(`${paper.paperId}\t${result.occurrences}`)
    } catch (error) { console.warn(`失败 ${paper.paperId}: ${error.message}`) }
  }
}
index.recomputeAllStats()
index.setMeta('matcher_version', matcherVersion)
index.setMeta('index_enabled', '1')
console.log(JSON.stringify({ out, indexed, ...index.status() }))
index.close()
