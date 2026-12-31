#!/usr/bin/env node
// S2 — similar passages v3 backfill from a READ-ONLY server export.
//
//   node scripts/similar/backfill-export.mjs <exportRoot> <outDir> [--shard i/n] [--list]
//
// <exportRoot> is an unpacked JSON-only export of the server (the 2026-12-07
// export lives in Drive 中转/eqb-search-experiment). It never calls a
// production API (project rule 2026-12-07 after the bulk-GET incident).
// Per paper the source is the newest published paper-asset version when there
// is one, otherwise the newest import-ops revision by file mtime. Writes
// <outDir>/<paperId>.json (similar-vectors-v1). Existing outputs are reused per
// group when the profile is unchanged, so a rerun only embeds what changed.
// Run shards in parallel processes (each ONNX session is single-threaded).
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildSimilarVectors, readPaperInputs, writeJsonAtomic } from './lib.mjs'

function findDirs(root, predicate, depth = 6, out = []) {
  if (depth < 0 || !existsSync(root)) return out
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const full = path.join(root, entry.name)
    if (predicate(full)) out.push(full)
    else findDirs(full, predicate, depth - 1, out)
  }
  return out
}

const hasInputs = dir => existsSync(path.join(dir, 'paragraph-summaries-v1.json'))
  && existsSync(path.join(dir, 'public-search-metadata-v1.json'))

export function selectSources(exportRoot) {
  const byPaper = new Map()
  for (const dir of findDirs(exportRoot, hasInputs)) {
    const metadataPath = path.join(dir, 'public-search-metadata-v1.json')
    let paperId
    try { paperId = JSON.parse(readFileSync(metadataPath, 'utf8')).paperId } catch { continue }
    if (!paperId) continue
    const versionMatch = /[/\\]versions[/\\]v(\d+)$/.exec(dir)
    const candidate = {
      dir, paperId,
      published: Boolean(versionMatch),
      version: versionMatch ? Number(versionMatch[1]) : 0,
      mtime: statSync(metadataPath).mtimeMs,
    }
    const current = byPaper.get(paperId)
    const better = !current
      || (candidate.published && !current.published)
      || (candidate.published === current.published
        && (candidate.published ? candidate.version > current.version : candidate.mtime > current.mtime))
    if (better) byPaper.set(paperId, candidate)
  }
  return [...byPaper.values()].sort((a, b) => a.paperId.localeCompare(b.paperId))
}

async function main() {
  const argv = process.argv.slice(2)
  const shardArg = argv.includes('--shard') ? argv[argv.indexOf('--shard') + 1] : '0/1'
  const list = argv.includes('--list')
  const [exportRoot, outDir] = argv.filter((arg, i) => !arg.startsWith('--') && argv[i - 1] !== '--shard')
  if (!exportRoot || (!outDir && !list)) {
    console.error('用法：node scripts/similar/backfill-export.mjs <导出根目录> <输出目录> [--shard i/n] [--list]')
    process.exit(2)
  }
  const [shard, shards] = shardArg.split('/').map(Number)
  const sources = selectSources(path.resolve(exportRoot))
  if (list) {
    for (const source of sources) console.log(`${source.paperId}\t${source.published ? `published v${source.version}` : 'revision'}\t${source.dir}`)
    console.error(`[backfill] ${sources.length} 套卷`)
    return
  }
  mkdirSync(outDir, { recursive: true })
  const mine = sources.filter((_, index) => index % shards === shard)
  let groups = 0
  let embedded = 0
  const started = Date.now()
  for (const [index, source] of mine.entries()) {
    const out = path.join(outDir, `${source.paperId}.json`)
    const previous = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null
    try {
      const { document, stats } = await buildSimilarVectors(readPaperInputs(source.dir), { previous })
      writeJsonAtomic(out, document)
      groups += stats.profiles
      embedded += stats.embedded
      console.error(`[backfill ${shard}/${shards}] ${index + 1}/${mine.length} ${source.paperId} 组 ${stats.profiles} 新算 ${stats.embedded}`)
    } catch (error) {
      console.error(`[backfill ${shard}/${shards}] 跳过 ${source.paperId}：${error.message}`)
    }
  }
  console.log(JSON.stringify({ ok: true, shard, shards, papers: mine.length, groups, embedded, ms: Date.now() - started }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(`[backfill] 失败：${error.message}`)
    process.exit(1)
  })
}
