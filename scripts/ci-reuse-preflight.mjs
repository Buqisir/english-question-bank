#!/usr/bin/env node
// verify.yml on main, first step of every worker: did this exact commit already pass the whole
// Verify on its preflight branch (BUB-676, Owner 2026-12-23「同一个提交不验两遍」)? Writes hit=true
// to GITHUB_OUTPUT only for a complete green run. Anything else, including an API error, leaves the
// full verification on: this step can skip work, it can never turn a red commit green.
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { reusablePreflight } from './lib/shipMainPreflight.mjs'

const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary } = process.env
const ghJson = (endpoint) => {
  const result = spawnSync('gh', ['api', `repos/${repo}/${endpoint}`], { encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024 })
  if (result.status !== 0) console.log(`gh: ${(result.stderr || String(result.error ?? 'no output')).trim().split('\n')[0]}`)
  try { return result.status === 0 ? JSON.parse(result.stdout) : null } catch { return null }
}
let found
try {
  if (!/^[a-f0-9]{40}$/u.test(sha ?? '')) throw new Error('GITHUB_SHA is not a commit')
  found = reusablePreflight(sha, { ghJson })
} catch (error) { found = { hit: false, why: error.message } }
const line = found.hit
  ? `Reused: ${sha} already passed the whole Verify in ${found.url}`
  : `Full verification: ${found.why}`
console.log(line)
if (output) appendFileSync(output, `hit=${found.hit}\n`)
if (summary) appendFileSync(summary, `${line}\n`)
