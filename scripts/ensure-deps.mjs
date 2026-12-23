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
import { lstatSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { dependencyStatus, reexecUnderPreferredNode, writeStamp } from './lib/dependencyStamp.mjs'

reexecUnderPreferredNode(fileURLToPath(import.meta.url), process.argv.slice(2))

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
  console.error(`[ensure-deps] ${entry.tree.name}: ${entry.reason}`)
}
if (args.has('--check')) process.exit(stale.length ? 1 : 0)
if (!stale.length) process.exit(0)

let failed = false
let reinstalled = false
for (const entry of stale) {
  const install = ([command, commandArgs]) => {
    console.error(`[ensure-deps] ${entry.tree.name}: ${command} ${commandArgs.join(' ')}`)
    return spawnSync(command, commandArgs, {
      // Progress goes to stderr: stdout of a SessionStart hook lands in the session's context.
      cwd: root, stdio: ['ignore', 2, 2], env: { ...process.env, CI: 'true', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' },
    })
  }
  // A worktree may link node_modules to another checkout's. npm ci empties the directory the link
  // points at, so that checkout would lose its dependencies: drop the link, install here.
  const modules = path.join(root, entry.tree.dir, 'node_modules')
  if (lstatSync(modules, { throwIfNoEntry: false })?.isSymbolicLink()) {
    console.error(`[ensure-deps] ${entry.tree.name}: node_modules is a link to another checkout; installing here instead`)
    unlinkSync(modules)
  }
  let result = install(entry.tree.install)
  if (result.error?.code === 'ENOENT' && entry.tree.fallback) result = install(entry.tree.fallback)
  if (result.status !== 0) {
    console.error(`[ensure-deps] ${entry.tree.name} install failed (${result.error?.message ?? `exit ${result.status}`})`)
    failed = true
    break
  }
  writeStamp(root, entry.tree, entry.expected)
  reinstalled = true
}

// A local Review started before the reinstall still runs the old modules: restart it, also when a
// later tree failed after an earlier one was already replaced under it.
if (reinstalled && !args.has('--no-restart')) {
  const localReview = path.join(root, 'scripts/import-pipeline/local-review.mjs')
  const probe = spawnSync(process.execPath, [localReview, 'status'], { cwd: root, encoding: 'utf8' })
  if (probe.status === 0 && /"apiAlive":\s*true/u.test(probe.stdout)) {
    console.error('[ensure-deps] restarting local Review on the new dependencies')
    for (const step of ['down', 'up']) {
      const result = spawnSync(process.execPath, [localReview, step], { cwd: root, stdio: ['ignore', 2, 2] })
      if (result.status !== 0) {
        console.error(`[ensure-deps] local-review ${step} failed; run it by hand`)
        process.exit(1)
      }
    }
  }
}
if (failed) process.exit(1)
console.error('[ensure-deps] ready')
