#!/usr/bin/env node
// Verification: retry-once for known-flaky browser checks (scripts/lib/verificationRetry.mjs,
// scripts/lib/retryOnceChecks.json). Guards the 2026-12-08 reds that passed on a rerun
// (af154c75: draft-workbench-motion, shared-menu-scroll; e24eaa82: draft-workbench-selection)
// and the limits the Owner set: only listed checks, once, alone at the end, never silent.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RETRY_ANNOTATION_TITLE, RETRY_ONCE_CHECKS, retryAnnotation, retryFlakyFailures } from './lib/verificationRetry.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
const check = async (name, fn) => {
  await fn()
  passed += 1
  console.log(`PASS ${name}`)
}

const list = JSON.parse(readFileSync(path.join(rootDir, 'scripts/lib/retryOnceChecks.json'), 'utf8'))
const registered = new Set(JSON.parse(execFileSync(process.execPath, ['scripts/verify-ci.mjs', '--list-json'],
  { cwd: rootDir, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })).scripts)

await check('the retry list is small, registered and explained', () => {
  assert.deepEqual(RETRY_ONCE_CHECKS, [
    'scripts/verify-shared-menu-scroll.mjs',
    'scripts/verify-draft-workbench-motion.mjs',
    'scripts/verify-draft-workbench-selection.mjs',
  ], 'adding a retried check needs the Owner (2026-12-08); update this list with the decision')
  for (const [script, entry] of Object.entries(list.checks)) {
    assert(registered.has(script), `${script} is a registered check`)
    assert.match(entry.since, /^\d{4}-\d{2}-\d{2}$/u)
    assert(entry.reason?.length > 20, `${script} has a reason`)
    assert(entry.seen?.length > 0, `${script} records the failures that put it on the list`)
  }
})

const runner = (outcomes) => {
  const calls = []
  let running = 0
  let maxRunning = 0
  return {
    calls,
    maxRunning: () => maxRunning,
    async runOnce(script) {
      running += 1
      maxRunning = Math.max(maxRunning, running)
      calls.push(script)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running -= 1
      return outcomes[script]
    },
  }
}
const [menu, motion, selection] = RETRY_ONCE_CHECKS

await check('a listed check that passes on its rerun turns green and is recorded', async () => {
  const fake = runner({ [motion]: 0 })
  const events = []
  const out = await retryFlakyFailures([{ script: motion, status: 1 }, { script: 'scripts/verify-ok.mjs', status: 0 }],
    { runOnce: fake.runOnce, log: (event) => events.push(event) })
  assert.deepEqual(out.results.map((r) => r.status), [0, 0])
  assert.deepEqual(out.results[0].retry, { firstStatus: 1 })
  assert.deepEqual(out.retries.map(({ script, firstStatus, status }) => ({ script, firstStatus, status })),
    [{ script: motion, firstStatus: 1, status: 0 }])
  assert.deepEqual(events.map((event) => event.event), ['retry', 'retried'])
})
await check('a listed check that fails again stays red', async () => {
  const fake = runner({ [selection]: 1 })
  const out = await retryFlakyFailures([{ script: selection, status: 1 }], { runOnce: fake.runOnce })
  assert.equal(out.results[0].status, 1)
  assert.equal(fake.calls.length, 1, 'only one rerun')
})
await check('unlisted failures, skips and passes are never rerun', async () => {
  const fake = runner({})
  const input = [{ script: 'scripts/verify-real-bug.mjs', status: 1 }, { script: menu, status: 2 }, { script: motion, status: 0 }]
  const out = await retryFlakyFailures(input, { runOnce: fake.runOnce })
  assert.deepEqual(out.results.map((r) => r.status), [1, 2, 0])
  assert.deepEqual(fake.calls, [])
  assert.equal(input[0].retry, undefined, 'input results are not mutated')
})
await check('reruns happen one at a time, and stop when the run is aborted', async () => {
  const fake = runner({ [menu]: 0, [motion]: 0, [selection]: 0 })
  await retryFlakyFailures(RETRY_ONCE_CHECKS.map((script) => ({ script, status: 1 })), { runOnce: fake.runOnce })
  assert.equal(fake.maxRunning(), 1)
  const stopped = runner({ [menu]: 0 })
  const out = await retryFlakyFailures([{ script: menu, status: 1 }], { runOnce: stopped.runOnce, aborted: () => true })
  assert.deepEqual(stopped.calls, [])
  assert.equal(out.results[0].status, 1)
})
await check('every retry leaves a GitHub annotation the weekly refresh can count', () => {
  assert.equal(retryAnnotation({ script: menu, firstStatus: 1, status: 0 }),
    `::warning title=${RETRY_ANNOTATION_TITLE}::${menu} failed (exit 1) and passed on retry`)
  assert.match(retryAnnotation({ script: menu, firstStatus: 1, status: 1 }), /failed again \(exit 1\)$/u)
})
await check('verify-ci reruns after the schedule and reports retries', () => {
  const source = readFileSync(path.join(rootDir, 'scripts/verify-ci.mjs'), 'utf8')
  const schedule = source.indexOf('results = await runVerificationSchedule(')
  const retry = source.indexOf('await retryFlakyFailures(results')
  const verdict = source.indexOf('const failed = results.filter(')
  assert(schedule > 0 && retry > schedule && verdict > retry, 'schedule, then retry, then the pass/fail verdict')
  assert(source.includes('console.log(retryAnnotation(retry))'))
  assert(source.includes('## Retried checks'))
})
console.log(`verification retry: ${passed} passed`)
