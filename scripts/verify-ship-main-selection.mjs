#!/usr/bin/env node
// Verification: ship-main pre-push check selection (scripts/lib/shipMainSelection.mjs).
// Guards the failure that prompted it: 6d92b8c4 changed DraftPaperWorkbench.tsx, the
// paper pack did not include verify-similar-workbench-swap (which reads that file),
// and main went red on a check that runs locally in under a second.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { needsAppBuild, referencedChanges, selectShipChecks, splitGroupOf } from './lib/shipMainSelection.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
const check = (name, fn) => {
  fn()
  passed += 1
  console.log(`PASS ${name}`)
}

const splitChecks = {
  'scripts/verify-big.mjs': ['scripts/verify-big-a.mjs', 'scripts/verify-big-b.mjs'],
}
const sources = {
  'scripts/verify-fast.mjs': 'static',
  'scripts/verify-reads-panel.mjs': "readFileSync(path.join(root, 'app/src/features/x/WorkbenchPanel.tsx'))",
  'scripts/verify-reads-index.mjs': "readFileSync('app/src/features/x/index.ts')",
  'scripts/verify-slow-related.mjs': 'app/src/features/x/WorkbenchPanel.tsx',
  'scripts/verify-big-a.mjs': 'server/big/store.mjs',
  'scripts/verify-big-b.mjs': 'other',
  'scripts/verify-often-red.mjs': 'x',
  'scripts/verify-often-red-slow.mjs': 'x',
  'scripts/verify-new.mjs': 'app/src/features/x/WorkbenchPanel.tsx',
}
const base = {
  registered: Object.keys(sources),
  splitChecks,
  durations: {
    'scripts/verify-fast.mjs': 0.4,
    'scripts/verify-reads-panel.mjs': 30,
    'scripts/verify-reads-index.mjs': 9,
    'scripts/verify-slow-related.mjs': 400,
    'scripts/verify-big-a.mjs': 20,
    'scripts/verify-big-b.mjs': 300,
    'scripts/verify-often-red.mjs': 12,
    'scripts/verify-often-red-slow.mjs': 60,
  },
  frequentlyRed: { 'scripts/verify-often-red.mjs': 4, 'scripts/verify-often-red-slow.mjs': 9, 'scripts/verify-retired.mjs': 3 },
  readSource: (script) => sources[script] ?? null,
}

check('quick checks always run; unrelated slower checks do not', () => {
  const result = selectShipChecks({ ...base, changedFiles: ['docs/readme.md'] })
  assert.deepEqual(result.selected, ['scripts/verify-fast.mjs', 'scripts/verify-often-red.mjs'])
  assert.deepEqual(result.deferred, [])
})

check('a check that names the changed file by full path or distinctive file name is selected', () => {
  const result = selectShipChecks({ ...base, changedFiles: ['app/src/features/x/WorkbenchPanel.tsx'] })
  assert.deepEqual(result.reasons['scripts/verify-reads-panel.mjs'], ['related'])
  assert.deepEqual(result.reasons['scripts/verify-new.mjs'], ['related+new'])
  assert.equal(result.selected.includes('scripts/verify-reads-index.mjs'), false)
})

check('short generic file names do not match by name alone', () => {
  assert.deepEqual(referencedChanges("import './index.ts'", ['app/src/other/index.ts']), [])
  assert.deepEqual(referencedChanges("'app/src/other/index.ts'", ['app/src/other/index.ts']), ['app/src/other/index.ts'])
})

check('a slow related check is deferred to CI and listed, not dropped silently', () => {
  const result = selectShipChecks({ ...base, changedFiles: ['app/src/features/x/WorkbenchPanel.tsx'] })
  assert.equal(result.selected.includes('scripts/verify-slow-related.mjs'), false)
  assert.deepEqual(result.deferred.map((item) => item.script), ['scripts/verify-slow-related.mjs'])
})

check('a split check is chosen or deferred as a whole group', () => {
  const result = selectShipChecks({ ...base, changedFiles: ['server/big/store.mjs'] })
  assert.equal(result.selected.includes('scripts/verify-big-a.mjs'), false)
  assert.deepEqual(result.deferred, [{ script: 'scripts/verify-big.mjs', seconds: 300, reasons: ['related'] }])
  const fast = selectShipChecks({ ...base, durations: { ...base.durations, 'scripts/verify-big-b.mjs': 50 }, changedFiles: ['server/big/store.mjs'] })
  assert.deepEqual(fast.selected.filter((script) => script.startsWith('scripts/verify-big')), ['scripts/verify-big-a.mjs', 'scripts/verify-big-b.mjs'])
  assert.deepEqual(splitGroupOf('scripts/verify-big-b.mjs', splitChecks).parent, 'scripts/verify-big.mjs')
})

check('slow frequently-red checks stay with CI quietly; unregistered ones are ignored', () => {
  const result = selectShipChecks({ ...base, changedFiles: [] })
  assert.equal(result.selected.includes('scripts/verify-often-red-slow.mjs'), false)
  assert.deepEqual(result.deferred, [])
})

check('a changed check runs itself', () => {
  const result = selectShipChecks({ ...base, changedFiles: ['scripts/verify-reads-index.mjs'] })
  assert.deepEqual(result.reasons['scripts/verify-reads-index.mjs'], ['related'])
})

check('app build runs only for app/ or shared/ changes', () => {
  assert.equal(needsAppBuild(['server/api.mjs', 'docs/a.md']), false)
  assert.equal(needsAppBuild(['shared/paper-canonical/x.mjs']), true)
})

check('real registry: the 6d92b8c4 change selects verify-similar-workbench-swap', () => {
  const listing = JSON.parse(execFileSync(process.execPath, ['scripts/verify-ci.mjs', '--list-json'],
    { cwd: rootDir, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
  const durations = JSON.parse(readFileSync(path.join(rootDir, 'scripts/lib/verificationDurations.json'), 'utf8'))
  const frequentlyRed = JSON.parse(readFileSync(path.join(rootDir, 'scripts/lib/frequentlyRedChecks.json'), 'utf8')).failures
  const result = selectShipChecks({
    changedFiles: ['app/src/features/draft-paper/DraftPaperWorkbench.tsx'],
    registered: listing.scripts,
    splitChecks: listing.splitChecks,
    durations,
    frequentlyRed,
    readSource: (script) => {
      const file = path.join(rootDir, script)
      return existsSync(file) ? readFileSync(file, 'utf8') : null
    },
  })
  assert.ok(result.selected.includes('scripts/verify-similar-workbench-swap.mjs'))
  assert.ok(result.selected.includes('scripts/verify-architecture-housekeeping.mjs'))
  for (const script of Object.keys(frequentlyRed)) {
    const known = listing.scripts.includes(script) || Object.hasOwn(listing.splitChecks, script)
    assert.ok(known, `frequentlyRedChecks.json lists an unregistered check: ${script}`)
  }
})

console.log(`\n${passed} passed, 0 failed`)
