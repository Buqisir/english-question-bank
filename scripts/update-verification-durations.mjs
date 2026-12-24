#!/usr/bin/env node
// Refresh scripts/lib/verificationDurations.json from successful main Verify
// runs. Each runner logs `VERIFY PROGRESS {"event":"settled",...,"elapsedMs"}`
// per script; the median over the runs becomes that script's packing weight.
// A main run that reused its commit's preflight (BUB-676) measured nothing, so preflight runs count too.
// Usage: node scripts/update-verification-durations.mjs [--runs 5] [--run <id> ...]
// Needs `gh` signed in with read access to Actions logs. Manual maintenance
// tool: not registered in verify-ci.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const repo = 'Buqisir/english-question-bank'
const root = path.resolve(import.meta.dirname, '..')
const output = path.join(root, 'scripts/lib/verificationDurations.json')
const args = process.argv.slice(2)
const flag = name => args.flatMap((value, index) => (value === name ? [args[index + 1]] : []))
const gh = (...parts) => execFileSync('gh', ['api', ...parts], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })

let runIds = flag('--run')
if (runIds.length === 0) {
  const count = Number(flag('--runs').at(-1) ?? 5)
  // One run per commit, the oldest: that is the preflight when main reused it.
  const byCommit = new Map(JSON.parse(gh(`repos/${repo}/actions/workflows/verify.yml/runs?event=push&status=success&per_page=100`))
    .workflow_runs.map(run => [run.head_sha, String(run.id)]))
  runIds = [...byCommit.values()].slice(0, count)
}
const samples = new Map()
for (const runId of runIds) {
  const { jobs } = JSON.parse(gh(`repos/${repo}/actions/runs/${runId}/jobs?per_page=100`))
  for (const job of jobs.filter(job => /^(verify|e2e-render)-\d+$/u.test(job.name))) {
    for (const line of gh(`repos/${repo}/actions/jobs/${job.id}/logs`).split('\n')) {
      const at = line.indexOf('VERIFY PROGRESS {"event":"settled"')
      if (at < 0) continue
      const event = JSON.parse(line.slice(at + 'VERIFY PROGRESS '.length))
      if (event.status !== 0) continue
      samples.set(event.script, [...(samples.get(event.script) ?? []), event.elapsedMs / 1000])
    }
  }
}
const registered = new Set(JSON.parse(execFileSync(process.execPath, ['scripts/verify-ci.mjs', '--list-json'],
  { cwd: root, encoding: 'utf8' })).scripts)
const previous = JSON.parse(readFileSync(output, 'utf8'))
const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}
const next = {}
for (const script of [...registered].sort()) {
  const values = samples.get(script)
  if (values?.length) next[script] = Math.round(median(values) * 10) / 10
  else if (Object.hasOwn(previous, script)) next[script] = previous[script]
}
writeFileSync(output, `${JSON.stringify(next, null, 2)}\n`)
console.log(`runs=${runIds.join(',')} measured=${samples.size} written=${Object.keys(next).length}`)
