#!/usr/bin/env node
// Verification: similar passages v3 (vector recall + rule rerank). Runs the
// node:test suites in server/search/similarVectors.test.mjs and (BUB-384 pending list,
// merge upload, filler, daily health) similarVectorsPending.test.mjs; lives under
// scripts/ so the CI planner can classify it like every other check.
// Also runs the import-time search phrases side store (BUB-382), which shares
// the profile text and the side-store layout with the vectors.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const result = spawnSync(process.execPath, ['--test', path.join(root, 'server/search/similarVectors.test.mjs'),
  path.join(root, 'server/search/similarVectorsPending.test.mjs'),
  path.join(root, 'server/search/searchPhrases.test.mjs'),
  path.join(root, 'scripts/search-phrases/backfill.test.mjs')], { cwd: root, stdio: 'inherit' })
process.exit(result.status ?? 1)
