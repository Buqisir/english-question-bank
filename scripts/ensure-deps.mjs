#!/usr/bin/env node
// Reinstall server/app dependencies whose lock files changed since the last install.
//
//   node scripts/ensure-deps.mjs            install what is stale, then restart a running local Review
//   node scripts/ensure-deps.mjs --check    only report; exit 1 when something is stale
//   --no-restart                            do not restart local Review (local-review.mjs up uses this)
//
// Runs from the SessionStart hook in cloud sessions (.claude/hooks/session-start.sh) and from
// `local-review.mjs up`. Owner 2026-12-10 (缺口 #7): an environment snapshot kept
// server/node_modules from an older lock file, so local Review answered 500 until someone ran
// npm ci and then local-review down/up by hand.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { dependencyStatus, writeStamp } from './lib/dependencyStamp.mjs'

const root = path.resolve(import.meta.dirname, '..')
const args = new Set(process.argv.slice(2))
for (const arg of args) {
  if (!['--check', '--no-restart'].includes(arg)) {
    console.error(`[ensure-deps] unknown option ${arg}`)
    process.exit(2)
  }
}

const status = dependencyStatus(root)
const stale = status.filter((entry) => entry.stale)
for (const entry of status) {
  console.log(`[ensure-deps] ${entry.tree.name}: ${entry.reason}`)
}
if (args.has('--check')) process.exit(stale.length ? 1 : 0)
if (!stale.length) process.exit(0)

for (const entry of stale) {
  const [command, commandArgs] = entry.tree.install
  console.log(`[ensure-deps] ${entry.tree.name}: ${command} ${commandArgs.join(' ')}`)
  const result = spawnSync(command, commandArgs, {
    cwd: root, stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, CI: 'true' },
  })
  if (result.status !== 0) {
    console.error(`[ensure-deps] ${entry.tree.name} install failed (${result.error?.message ?? `exit ${result.status}`})`)
    process.exit(1)
  }
  writeStamp(root, entry.tree, entry.expected)
}

// A local Review started before the reinstall still runs the old modules: restart it.
if (!args.has('--no-restart')) {
  const localReview = path.join(root, 'scripts/import-pipeline/local-review.mjs')
  const probe = spawnSync(process.execPath, [localReview, 'status'], { cwd: root, encoding: 'utf8' })
  if (probe.status === 0 && /"apiAlive":\s*true/u.test(probe.stdout)) {
    console.log('[ensure-deps] restarting local Review on the new dependencies')
    for (const step of ['down', 'up']) {
      const result = spawnSync(process.execPath, [localReview, step], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] })
      if (result.status !== 0) {
        console.error(`[ensure-deps] local-review ${step} failed; run it by hand`)
        process.exit(1)
      }
    }
  }
}
console.log('[ensure-deps] ready')
