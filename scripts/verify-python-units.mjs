#!/usr/bin/env node
// Python unit tests of the import, maintenance and dictionary tools: they need only the
// standard library and numpy, but verify-ci runs Node files (BUB-589).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const rootDir = path.resolve(import.meta.dirname, '..')
for (const file of [
  'scripts/import-pipeline/test-asr-slot.py',
  'scripts/maintenance/test_dedup_paper_storage.py',
  'scripts/paper-dictionary/sense-judge/neighbor_test.py',
]) {
  const run = spawnSync('python3', [path.join(rootDir, file)], { cwd: rootDir, encoding: 'utf8' })
  assert.equal(run.status, 0, `${file}\n${run.stdout ?? ''}${run.stderr || String(run.error)}`)
  console.log(`PASS ${file}`)
}
