#!/usr/bin/env node
// ADR-0028 step 3: rest legacy listening rule evidence gzip compressed (see
// server/import-review/reviewFileCompression.mjs). Default is a dry run that
// only reads and prints what would change and the bytes it would give back.
//
//   node scripts/compress-legacy-listening-rules.mjs            # dry run, summary
//   node scripts/compress-legacy-listening-rules.mjs --list     # dry run, one line per file
//   node scripts/compress-legacy-listening-rules.mjs --apply    # change files (production: Owner authorization)
//
// Run from the release directory as the service user, at a quiet time (no
// promotion running; a reader that races the swap fails once and can retry,
// it never sees wrong bytes). --apply holds the BUB-378 prune lock so the daily prune
// cannot run at the same time. Paths follow server/api.mjs.
import { statfsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { acquirePruneLock, pruneFilesRoot } from '../server/import-review/importOpsPrune.mjs'
import { compressLegacyListeningRules } from '../server/import-review/reviewFileCompression.mjs'
import { looseLeafBlobRoots } from './loose-leaf/ledger.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = new Set(process.argv.slice(2))
for (const arg of args) if (!['--apply', '--list'].includes(arg)) { console.error(`Unknown option ${arg}`); process.exit(2) }
const env = process.env
const apply = args.has('--apply')
const options = {
  opsDbPath: env.QUESTION_BANK_IMPORT_OPS_DB || path.join(rootDir, 'data/import-ops.sqlite'),
  mainDbPaths: [env.QUESTION_BANK_DB || path.join(rootDir, 'data/question-bank.sqlite')],
  filesRoot: pruneFilesRoot(rootDir, env),
  blobRoot: (env.QUESTION_BANK_FILE_STORE || 'local') === 'local'
    ? env.QUESTION_BANK_BLOB_ROOT || path.join(rootDir, 'data/published-blobs') : null,
}
const MiB = bytes => Math.round(bytes / 1048576 * 10) / 10
const free = () => { const s = statfsSync(options.filesRoot); return MiB(s.bavail * s.bsize) }

let release = () => {}
if (apply) {
  try { release = acquirePruneLock(options.filesRoot, { owner: 'cli' }) } catch (error) {
    console.error(`${error.code || 'ERROR'}: ${error.message}`)
    process.exit(3)
  }
}
let exitCode = 0
try {
  // Pages of loose-leaf papers are named only by their own ledger (BUB-759). A lost ledger stops the run.
  options.mainDbPaths.push(...looseLeafBlobRoots(options))
  const freeBefore = free()
  const lines = []
  const summary = compressLegacyListeningRules({ ...options, apply,
    onResult: result => { if (args.has('--list')) lines.push(result) } })
  const totals = Object.fromEntries(Object.entries(summary).map(([key, value]) => [key,
    { files: value.files, wholeMiB: MiB(value.wholeBytes), compressedMiB: MiB(value.compressedBytes),
      savedMiB: MiB(value.savedBytes), staleTemporaries: value.staleTemporaries }]))
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', paths: options, totals,
    freeMiB: { before: freeBefore, after: free() }, ...(lines.length ? { files: lines } : {}) }, null, 2))
} catch (error) {
  console.error(`${error.code || 'ERROR'}: ${error.message}`)
  exitCode = 1
} finally { release() }
process.exit(exitCode)
