#!/usr/bin/env node
// BUB-577: validates one paper that readers open into the on-disk validated-consumption cache, if
// this release has not validated it yet. The API starts it in a low-priority child process, one
// paper at a time (server/paper-canonical/validatedCacheWarm.mjs); by hand:
//   node scripts/warm-canonical-validated-cache.mjs [--skip '["paper/v1/entry.json"]']
// It prints { entry } before it validates one, so the service knows which paper a killed run was
// on, then { entry, outcome }; or { entry: null } when nothing is left. It writes cache files only, never paper assets or the database.
import { writeSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { computeValidatorIdentity, validatedCacheDirFromEnv } from '../server/paper-canonical/validatedConsumptionCache.mjs'
import { warmNextValidatedEntry } from '../server/paper-canonical/validatedCacheWarm.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skipAt = process.argv.indexOf('--skip')
const skip = skipAt >= 0 ? JSON.parse(process.argv[skipAt + 1]) : []
const cacheDir = validatedCacheDirFromEnv(rootDir)
let result = { entry: null }
if (cacheDir) {
  // Resolved as server/api.mjs does: the cache key holds this path.
  const assetsDir = process.env.QUESTION_BANK_PAPER_ASSET_ROOT ? path.resolve(process.env.QUESTION_BANK_PAPER_ASSET_ROOT) : path.join(rootDir, 'app/public/paper-assets')
  const db = new DatabaseSync(process.env.QUESTION_BANK_DB || path.join(rootDir, 'data/question-bank.sqlite'), { readOnly: true })
  try {
    result = warmNextValidatedEntry({ cacheDir, assetsDir, db, identity: computeValidatorIdentity({ root: rootDir }).identity, skip,
      onStart: entry => writeSync(1, `${JSON.stringify({ entry })}\n`) })
  } finally { db.close() }
}
console.log(JSON.stringify(result))
