#!/usr/bin/env node
// BUB-504: daily pass over the on-disk validated canonical consumption cache
// (expiry, 1 GiB budget, rotating full-validation audit). The API starts it in
// a low-priority child process once a day; it can also be run by hand:
//   node scripts/prune-canonical-validated-cache.mjs [--audit N] [--clear]
// It prints one JSON summary. It deletes cache files only, never paper assets.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { computeValidatorIdentity, validatedCacheDirFromEnv } from '../server/paper-canonical/validatedConsumptionCache.mjs'
import { clearValidatedCache, pruneValidatedCache } from '../server/paper-canonical/validatedCachePrune.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const option = name => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const cacheDir = validatedCacheDirFromEnv(rootDir)
if (!cacheDir) {
  console.log(JSON.stringify({ event: 'canonical-validated-cache-pass', disabled: true }))
  process.exit(0)
}
if (args.includes('--clear')) {
  clearValidatedCache(cacheDir)
  console.log(JSON.stringify({ event: 'canonical-validated-cache-cleared' }))
  process.exit(0)
}
const assetsDir = process.env.QUESTION_BANK_PAPER_ASSET_ROOT || path.join(rootDir, 'app/public/paper-assets')
const auditValue = Number(option('--audit') ?? 2)
const started = performance.now()
const { identity } = computeValidatorIdentity({ root: rootDir })
const summary = pruneValidatedCache({ cacheDir, assetsDir, identity, auditCount: Number.isInteger(auditValue) && auditValue >= 0 ? auditValue : 2 })
console.log(JSON.stringify({ event: 'canonical-validated-cache-pass', ms: Math.round(performance.now() - started), ...summary }))
