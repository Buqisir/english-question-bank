#!/usr/bin/env node
// node scripts/loose-leaf/cli.mjs split <bundle-dir> <manifest.json> <book-dir>   writes objects/ and catalog.json
// node scripts/loose-leaf/cli.mjs bind <book-dir>/catalog.json <objects-dir> <out-dir> <manifest-out.json>
// Local files only; it never talks to a server.
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const [command, ...args] = process.argv.slice(2)
const usage = () => { console.error('用法：cli.mjs split <整包目录> <清单.json> <活页目录> | bind <目录.json> <objects 目录> <输出目录> <清单输出.json>'); process.exit(2) }
if (!['split', 'bind'].includes(command) || args.length !== (command === 'split' ? 3 : 4)) usage()
const { ObjectStore } = await import('./store.mjs')
const { bindPaper, catalogBytes } = await import('./bind.mjs')
const started = performance.now()
const report = extra => console.log(JSON.stringify({ command, ms: Math.round(performance.now() - started), peakMemoryMb: Math.round(process.resourceUsage().maxRSS / 1024), ...extra }))
try {
  if (command === 'split') {
    const { splitPaper } = await import('./split.mjs')
    const [dir, manifestFile, book] = args
    const { catalog } = splitPaper({ dir, manifest: JSON.parse(readFileSync(manifestFile)), objects: new ObjectStore(path.join(book, 'objects')), verify: process.env.LOOSE_LEAF_SKIP_VERIFY !== '1' })
    writeFileSync(path.join(book, 'catalog.json'), catalogBytes(catalog))
    report({ paperId: catalog.paperId, pages: catalog.pages.length })
  } else {
    const [catalogFile, objects, out, manifestOut] = args
    const { manifest } = bindPaper({ catalogBytes: readFileSync(catalogFile), objects: new ObjectStore(objects), out })
    writeFileSync(manifestOut, `${JSON.stringify(manifest, null, 2)}\n`)
    report({ paperId: manifest.paperId, files: manifest.files.length })
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
