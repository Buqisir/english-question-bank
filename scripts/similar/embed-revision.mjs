#!/usr/bin/env node
// S1 — similar passages v3: write similar-vectors-v1.json for one paper.
//
//   node scripts/similar/embed-revision.mjs <dir> [--out <file>] [--force]
//
// <dir> is a local import directory (scripts/import-pipeline/papers/<id>/), an
// import-ops revision directory or a published paper-asset version directory.
// Reads paragraph-summaries-v1.json + public-search-metadata-v1.json (and the
// English text for textHash). Groups without a Chinese summary are skipped.
// An existing output with the same embeddingVersion is reused per group when
// the profile is unchanged; --force recomputes everything.
// First run downloads the model (~600 MB) to ~/.cache/eqb-embeddings
// (override with EQB_EMBED_CACHE). Install once: npm ci --prefix scripts/similar
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { SIMILAR_VECTORS_FILE_NAME, buildSimilarVectors, readPaperInputs, writeJsonAtomic } from './lib.mjs'

function parseArgs(argv) {
  const args = { dir: null, out: null, force: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--out') args.out = argv[++i]
    else if (arg === '--force') args.force = true
    else if (arg === '--help' || arg === '-h') args.help = true
    else if (!args.dir) args.dir = arg
    else throw new Error(`多余的参数 ${arg}`)
  }
  return args
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || !args.dir) {
    console.error('用法：node scripts/similar/embed-revision.mjs <目录> [--out <文件>] [--force]')
    process.exit(args.help ? 0 : 2)
  }
  const dir = path.resolve(args.dir)
  const out = path.resolve(args.out || path.join(dir, SIMILAR_VECTORS_FILE_NAME))
  const previous = !args.force && existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null
  const started = Date.now()
  const { document, stats } = await buildSimilarVectors(readPaperInputs(dir), { previous })
  writeJsonAtomic(out, document)
  const missingText = Object.values(document.groups).filter(group => !group.textHash).length
  console.log(JSON.stringify({
    ok: true, paperId: document.paperId, out, embeddingVersion: document.embeddingVersion,
    groups: stats.profiles, embedded: stats.embedded, reused: stats.reused, missingTextHash: missingText,
    ms: Date.now() - started,
  }))
}

main().catch(error => {
  console.error(`[embed] 失败：${error.message}`)
  process.exit(1)
})
