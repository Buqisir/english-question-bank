#!/usr/bin/env node
// Refresh scripts/lib/frequentlyRedChecks.json from failed Verify runs (main and PRs).
// Each runner logs `VERIFY PROGRESS {"event":"settled","script":...,"status":...}` per
// check; a non-zero status in a failed job counts as one failure of that check for that
// run. Parts of a split check (verify-ci.mjs splitChecks) count toward their parent, and
// checks no longer registered are dropped, because ship-main rejects unknown names.
// Usage: node scripts/update-frequently-red-checks.mjs [--since 2026-10-15] [--min 3]
//        [--week-days 7] [--cache <file.json>] [--dry-run]
// Known-flaky checks that failed and then passed on verify-ci's single rerun
// (scripts/lib/retryOnceChecks.json) leave a green job, so they are counted from the
// "EQB retried check" annotations of every Verify run since the retry started (2026-12-08):
// a pass on retry counts as one failure, so retries never hide a check from this list.
// Needs `gh` signed in with read access to Actions logs. Weekly maintenance tool (Owner
// 2026-12-06, Monday scheduled task): not registered in verify-ci.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const repo = 'Buqisir/english-question-bank'
const root = path.resolve(import.meta.dirname, '..')
const output = path.join(root, 'scripts/lib/frequentlyRedChecks.json')
const args = process.argv.slice(2)
const flag = name => args.flatMap((value, index) => (value === name ? [args[index + 1]] : [])).at(-1)
const since = flag('--since') ?? '2026-10-15'
const minFailures = Number(flag('--min') ?? 3)
const weekDays = Number(flag('--week-days') ?? 7)
const cacheFile = flag('--cache')
const dryRun = args.includes('--dry-run')
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
// GitHub answers 502/503 now and then on long log sweeps: retry with backoff.
const gh = (...parts) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return execFileSync('gh', ['api', ...parts], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      if (attempt >= 4 || !/HTTP 5\d\d/u.test(String(error.stderr))) throw error
      pause(2000 * 2 ** attempt)
    }
  }
}

// cache: runId -> { createdAt, event, scripts: [failed script names] } for finished runs.
const cache = cacheFile && existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {}

// Checks with a non-zero settled status in one job's log; empty when the log expired.
function failedScriptsOfJob(jobId) {
  let log
  try {
    log = gh(`repos/${repo}/actions/jobs/${jobId}/logs`)
  } catch {
    return [] // expired or unavailable log
  }
  const failed = []
  for (const line of log.split('\n')) {
    const at = line.indexOf('VERIFY PROGRESS {"event":"settled"')
    if (at < 0) continue
    let event
    try {
      event = JSON.parse(line.slice(at + 'VERIFY PROGRESS '.length))
    } catch {
      continue
    }
    if (event.status !== 0) failed.push(event.script)
  }
  return failed
}

const runs = []
for (let page = 1; ; page += 1) {
  const { workflow_runs: batch } = JSON.parse(gh(
    `repos/${repo}/actions/workflows/verify.yml/runs?status=failure&created=%3E%3D${since}&per_page=100&page=${page}`))
  runs.push(...batch)
  if (batch.length < 100) break
}

let fetched = 0
for (const run of runs) {
  const key = String(run.id)
  if (cache[key]) continue
  const failed = new Set()
  for (let page = 1; ; page += 1) {
    const { jobs } = JSON.parse(gh(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100&page=${page}`))
    for (const job of jobs.filter(job => job.conclusion === 'failure')) {
      for (const script of failedScriptsOfJob(job.id)) failed.add(script)
    }
    if (jobs.length < 100) break
  }
  cache[key] = { createdAt: run.created_at, event: run.event, branch: run.head_branch, scripts: [...failed].sort() }
  fetched += 1
  // Save as we go so an interrupted sweep resumes where it stopped.
  if (cacheFile) writeFileSync(cacheFile, `${JSON.stringify(cache, null, 1)}\n`)
}

// Retries that passed: one count per run and check, from check-run annotations.
const RETRY_SINCE = '2026-12-08'
const retryTitle = 'EQB retried check'
const retryRuns = []
for (let page = 1; ; page += 1) {
  const { workflow_runs: batch } = JSON.parse(gh(
    `repos/${repo}/actions/workflows/verify.yml/runs?status=completed&created=%3E%3D${since > RETRY_SINCE ? since : RETRY_SINCE}&per_page=100&page=${page}`))
  retryRuns.push(...batch)
  if (batch.length < 100) break
}
for (const run of retryRuns) {
  const key = `retry:${run.id}`
  if (cache[key]) continue
  const retried = new Set()
  const checkRuns = []
  for (let page = 1; ; page += 1) {
    const { check_runs: batch } = JSON.parse(gh(`repos/${repo}/commits/${run.head_sha}/check-runs?filter=all&per_page=100&page=${page}`))
    checkRuns.push(...batch)
    if (batch.length < 100) break
  }
  for (const checkRun of checkRuns) {
    if (checkRun.check_suite?.id !== run.check_suite_id || !(checkRun.output?.annotations_count > 0)) continue
    for (const annotation of JSON.parse(gh(`repos/${repo}/check-runs/${checkRun.id}/annotations?per_page=100`))) {
      if (annotation.title !== retryTitle || !/ passed on retry$/u.test(annotation.message)) continue
      retried.add(annotation.message.split(' ')[0])
    }
  }
  cache[key] = { createdAt: run.created_at, event: run.event, branch: run.head_branch, retried: [...retried].sort() }
  fetched += 1
  if (cacheFile) writeFileSync(cacheFile, `${JSON.stringify(cache, null, 1)}\n`)
}

// Manual "re-run failed jobs": the run ends green (or red on its last attempt only), so the failures
// of its earlier attempts never reach the failed-run list above. Read every earlier attempt's failed
// jobs. (2026-12-14: review-compatibility-store went red on 12-09, was rerun green and went uncounted.)
const rerunRuns = []
for (let page = 1; ; page += 1) {
  const { workflow_runs: batch } = JSON.parse(gh(
    `repos/${repo}/actions/workflows/verify.yml/runs?status=completed&created=%3E%3D${since}&per_page=100&page=${page}`))
  rerunRuns.push(...batch.filter(run => run.run_attempt > 1))
  if (batch.length < 100) break
}
for (const run of rerunRuns) {
  const key = `rerun:${run.id}`
  if (cache[key]?.attempts === run.run_attempt) continue
  const failed = new Set()
  for (let attempt = 1; attempt < run.run_attempt; attempt += 1) {
    for (let page = 1; ; page += 1) {
      const { jobs } = JSON.parse(gh(`repos/${repo}/actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100&page=${page}`))
      for (const job of jobs.filter(job => job.conclusion === 'failure')) {
        for (const script of failedScriptsOfJob(job.id)) failed.add(script)
      }
      if (jobs.length < 100) break
    }
  }
  cache[key] = { createdAt: run.created_at, event: run.event, branch: run.head_branch, attempts: run.run_attempt, scripts: [...failed].sort() }
  fetched += 1
  if (cacheFile) writeFileSync(cacheFile, `${JSON.stringify(cache, null, 1)}\n`)
}

const listing = JSON.parse(execFileSync(process.execPath, ['scripts/verify-ci.mjs', '--list-json'],
  { cwd: root, encoding: 'utf8' }))
const registered = new Set(listing.scripts)
const parentOf = new Map()
for (const [parent, parts] of Object.entries(listing.splitChecks ?? {})) {
  for (const part of parts) parentOf.set(part, parent)
}
const canonical = script => parentOf.get(script) ?? script
const known = script => registered.has(script) || Object.hasOwn(listing.splitChecks ?? {}, script)

const weekStart = Date.now() - weekDays * 24 * 3600 * 1000
const total = new Map()
const week = new Map()
const dropped = new Set()
const bump = (map, script) => map.set(script, (map.get(script) ?? 0) + 1)
const retriedWeek = new Map()
// One count per run and check, whichever way it showed up: final failure, earlier attempt, or retry.
const perRun = new Map()
const runEntry = (id, createdAt) => {
  if (!perRun.has(id)) perRun.set(id, { createdAt, scripts: new Set(), retried: new Set() })
  return perRun.get(id)
}
const failedIds = new Set(runs.map(run => String(run.id)))
const retryIds = new Set(retryRuns.map(run => String(run.id)))
const rerunIds = new Set(rerunRuns.map(run => String(run.id)))
for (const [key, entry] of Object.entries(cache)) {
  if (entry.createdAt < since) continue
  const [kind, id] = key.includes(':') ? key.split(':') : ['failed', key]
  if (kind === 'failed' && failedIds.has(id)) entry.scripts.forEach(script => runEntry(id, entry.createdAt).scripts.add(script))
  if (kind === 'rerun' && rerunIds.has(id)) entry.scripts.forEach(script => runEntry(id, entry.createdAt).scripts.add(script))
  if (kind === 'retry' && retryIds.has(id)) entry.retried.forEach(script => runEntry(id, entry.createdAt).retried.add(script))
}
for (const entry of perRun.values()) {
  const thisWeek = Date.parse(entry.createdAt) >= weekStart
  // A passed retry is reported as a retry only when the logs did not already count that check.
  const retriedInRun = [...entry.retried].filter(script => !entry.scripts.has(script))
  for (const script of retriedInRun) {
    if (thisWeek) bump(retriedWeek, canonical(script))
  }
  const names = new Set([...entry.scripts, ...retriedInRun].map(canonical))
  for (const script of names) {
    if (!known(script)) {
      dropped.add(script)
      continue
    }
    bump(total, script)
    if (thisWeek) bump(week, script)
  }
}

const sortCounts = map => Object.fromEntries([...map.entries()]
  .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])))
const failures = sortCounts(new Map([...total].filter(([, count]) => count >= minFailures)))
const lastWeek = sortCounts(week)
const retriedLastWeek = sortCounts(retriedWeek)
const today = new Date().toISOString().slice(0, 10)
const previous = existsSync(output) ? JSON.parse(readFileSync(output, 'utf8')).failures ?? {} : {}
const next = {
  note: `Checks that failed at least ${minFailures} times in Verify (main and PR runs) ${since}..${today}, counted from job logs (every attempt of manually rerun runs too) and from passed-on-retry annotations by scripts/update-frequently-red-checks.mjs (split parts count toward their parent; unregistered checks dropped). ship-main.mjs runs the fast ones before every push. Refreshed weekly (Monday scheduled task).`,
  asOf: today,
  failures,
  lastWeek,
  // Passed only on verify-ci's rerun (retryOnceChecks.json). More than 3 in a week: fix the root cause.
  retriedLastWeek,
}
if (!dryRun) writeFileSync(output, `${JSON.stringify(next, null, 2)}\n`)

const added = Object.keys(failures).filter(script => !Object.hasOwn(previous, script))
const removed = Object.keys(previous).filter(script => !Object.hasOwn(failures, script))
const changed = Object.keys(failures)
  .filter(script => Object.hasOwn(previous, script) && previous[script] !== failures[script])
  .map(script => `${script} ${previous[script]}->${failures[script]}`)
console.log(JSON.stringify({
  failedRuns: runs.length,
  rerunRuns: rerunRuns.length,
  fetchedRuns: fetched,
  listed: Object.keys(failures).length,
  added,
  removed,
  changed,
  lastWeek,
  retriedLastWeek,
  retriedOver3: Object.keys(retriedLastWeek).filter(script => retriedLastWeek[script] > 3),
  droppedUnregistered: [...dropped].sort(),
}, null, 2))
