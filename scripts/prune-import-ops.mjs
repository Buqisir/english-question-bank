#!/usr/bin/env node
// BUB-378: reclaim disk from superseded Review revisions and unreferenced blobs.
// Default is a dry run: it prints what it would delete, why other revisions are
// kept, and the expected freed bytes (apparent and allocated) next to df.
//
//   node scripts/prune-import-ops.mjs                 # dry run, summary only
//   node scripts/prune-import-ops.mjs --list          # dry run with full lists
//   node scripts/prune-import-ops.mjs --apply         # delete (production: Owner authorization)
//   node scripts/prune-import-ops.mjs --enable-auto   # let the service's daily job delete too
//   node scripts/prune-import-ops.mjs --disable-auto  # daily job back to dry run
//   node scripts/prune-import-ops.mjs --auto          # what the service's daily job runs:
//                                                     # applies only when --enable-auto was set
// Options: --include-orphans (rev-* directories without a database row),
//          --no-blobs (skip the published-blobs sweep).
// Run from the release directory as the service user; paths follow the same
// environment variables and defaults as server/api.mjs.
import { writeFileSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  acquirePruneLock, applyImportOpsPrune, pruneFilesRoot, planImportOpsPrune, PRUNE_POLICY_FILE, readPrunePolicy, summarizePrunePlan,
} from '../server/import-review/importOpsPrune.mjs'
import { looseLeafBlobRoots } from './loose-leaf/ledger.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = new Set(process.argv.slice(2))
const known = new Set(['--auto', '--apply', '--list', '--include-orphans', '--no-blobs', '--enable-auto', '--disable-auto'])
for (const arg of args) if (!known.has(arg)) { console.error(`Unknown option ${arg}`); process.exit(2) }
if (args.has('--auto') && [...args].some(arg => arg !== '--auto')) { console.error('--auto takes no other option'); process.exit(2) }
if (args.has('--enable-auto') && args.has('--disable-auto')) { console.error('Choose one of --enable-auto / --disable-auto'); process.exit(2) }

const env = process.env
const options = {
  opsDbPath: env.QUESTION_BANK_IMPORT_OPS_DB || path.join(rootDir, 'data/import-ops.sqlite'),
  filesRoot: pruneFilesRoot(rootDir, env),
  blobRoot: (env.QUESTION_BANK_FILE_STORE || 'local') === 'local'
    ? env.QUESTION_BANK_BLOB_ROOT || path.join(rootDir, 'data/published-blobs') : null,
  mainDbPaths: [env.QUESTION_BANK_DB || path.join(rootDir, 'data/question-bank.sqlite')],
  includeOrphans: args.has('--include-orphans'),
  includeBlobs: !args.has('--no-blobs'),
}
const MiB = bytes => Math.round(bytes / 1048576 * 10) / 10

const apply = args.has('--apply') || (args.has('--auto') && readPrunePolicy(options.filesRoot) === 'apply')
// A dry run only reads, so it takes no lock and never touches one: it writes
// nothing at all. A run that deletes or changes the policy takes the lock and
// may take over a stale one (writer gone or older than 12 h).
const writes = apply || args.has('--enable-auto') || args.has('--disable-auto')
let release = () => {}
if (writes) {
  try {
    release = acquirePruneLock(options.filesRoot, { owner: args.has('--auto') ? 'service' : 'cli' })
  } catch (error) {
    console.error(`${error.code || 'ERROR'}: ${error.message}`)
    process.exit(3)
  }
}
let exitCode = 0
try {
  if (args.has('--enable-auto') || args.has('--disable-auto')) {
    const file = path.join(options.filesRoot, PRUNE_POLICY_FILE)
    if (args.has('--disable-auto')) rmSync(file, { force: true })
    else {
      const temporary = `${file}.${process.pid}.tmp`
      writeFileSync(temporary, `${JSON.stringify({ mode: 'apply', at: new Date().toISOString() })}\n`, { mode: 0o600 })
      renameSync(temporary, file)
    }
    console.log(JSON.stringify({ autoPrune: args.has('--enable-auto') ? 'apply' : 'dry-run' }))
  }
  // Pages of loose-leaf papers are named only by their own ledger (BUB-759). A lost ledger stops the run.
  options.mainDbPaths.push(...looseLeafBlobRoots(options))
  const plan = planImportOpsPrune(options)
  const summary = summarizePrunePlan(plan)
  const output = {
    mode: apply ? 'apply' : 'dry-run', paths: options, ...summary,
    estimateMiB: { apparent: MiB(plan.estimate.apparentBytes), allocated: MiB(plan.estimate.allocatedBytes),
      pinnedApparent: MiB(plan.estimate.pinnedApparentBytes) },
    diskMiB: plan.disk && { total: MiB(plan.disk.totalBytes), free: MiB(plan.disk.freeBytes) },
    ...(args.has('--list') ? {
      revisionList: plan.revisions.map(item => ({ id: item.id, paperId: item.paperId, updatedAt: item.updatedAt })),
      orphanList: plan.orphans.map(item => item.id),
      blobList: plan.blobs.map(item => ({ sha256: item.sha256, byteLength: item.byteLength })),
    } : {}),
  }
  if (apply) {
    const applied = applyImportOpsPrune(plan, { ...options, log: args.has('--list') ? entry => console.error(JSON.stringify(entry)) : () => {} })
    output.applied = { ...applied, freedMiB: applied.disk.freedBytes == null ? null : MiB(applied.disk.freedBytes) }
    if (applied.errors.length) exitCode = 1
  }
  console.log(JSON.stringify(output, null, args.has('--auto') ? 0 : 2))
} catch (error) {
  console.error(`${error.code || 'ERROR'}: ${error.message}`)
  exitCode = 1
} finally { release() }
process.exit(exitCode)
