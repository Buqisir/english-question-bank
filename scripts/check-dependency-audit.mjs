#!/usr/bin/env node
// 体检 S5/B6 (2026-12-09): weekly dependency audit for server/ (npm) and app/ (pnpm).
//
// Fails when an advisory appears that is not in docs/ops/dependency-audit-allowlist.json,
// or when a listed one is past its reviewBy date. Each allowlist entry records why the
// advisory cannot be reached. Reads the lockfiles only; installs nothing.
//
// Run: node scripts/check-dependency-audit.mjs [--json]
// Weekly in .github/workflows/dependency-audit.yml (also runnable by hand).

import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const allowlistPath = path.join(root, 'docs/ops/dependency-audit-allowlist.json')

function runAudit(command, args, cwd) {
  try {
    return execFileSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], timeout: 180_000 })
  } catch (error) {
    // Both tools exit non-zero when they find something; the JSON is still on stdout.
    if (error.stdout) return error.stdout
    throw error
  }
}

const advisoryId = url => String(url || '').split('/').pop()

/** npm audit --json -> [{ scope, advisory, package, severity, title }] */
export function npmAdvisories(json, scope = 'server') {
  // A registry failure still prints JSON ({ message, error }) and must not read as "0 advisories".
  if (json.error || !json.vulnerabilities || !json.metadata) throw new Error(`npm audit did not return a report: ${json.error?.summary || json.message || 'no vulnerabilities/metadata'}`)
  const seen = new Map()
  for (const vulnerability of Object.values(json.vulnerabilities || {})) {
    for (const via of vulnerability.via || []) {
      if (typeof via === 'string') continue
      const advisory = advisoryId(via.url)
      seen.set(`${advisory} ${via.name}`, { scope, advisory, package: via.name, severity: via.severity, title: via.title })
    }
  }
  return [...seen.values()]
}

/** pnpm audit --json -> same shape */
export function pnpmAdvisories(json, scope = 'app') {
  if (json.error || !json.advisories || !json.metadata) throw new Error(`pnpm audit did not return a report: ${json.error?.message || json.message || 'no advisories/metadata'}`)
  return Object.values(json.advisories || {}).map(advisory => ({
    scope,
    advisory: advisory.github_advisory_id || advisoryId(advisory.url),
    package: advisory.module_name,
    severity: advisory.severity,
    title: advisory.title,
  }))
}

/** Splits found advisories into allowed / unexpected, and lists stale allowlist entries. */
export function judge(found, allowlist, today = new Date().toISOString().slice(0, 10)) {
  const key = entry => `${entry.scope} ${entry.advisory} ${entry.package}`
  const allowed = new Map(allowlist.entries.map(entry => [key(entry), entry]))
  const unexpected = found.filter(entry => !allowed.has(key(entry)))
  const expired = found.filter(entry => allowed.has(key(entry)) && allowed.get(key(entry)).reviewBy < today)
  const foundKeys = new Set(found.map(key))
  const fixed = allowlist.entries.filter(entry => !foundKeys.has(key(entry)))
  return { unexpected, expired, fixed, allowedCount: found.length - unexpected.length }
}

async function main() {
  const allowlist = JSON.parse(readFileSync(allowlistPath, 'utf8'))
  const server = npmAdvisories(JSON.parse(runAudit('npm', ['audit', '--json'], path.join(root, 'server'))))
  const app = pnpmAdvisories(JSON.parse(runAudit('pnpm', ['audit', '--json'], path.join(root, 'app'))))
  const found = [...server, ...app]
  const result = judge(found, allowlist)

  const lines = [
    '## Dependency audit',
    '',
    `server ${server.length} advisories, app ${app.length}; allowlisted ${result.allowedCount}.`,
    '',
  ]
  const row = entry => `| ${entry.scope} | ${entry.severity || ''} | ${entry.package} | ${entry.advisory} | ${entry.title || entry.reason || ''} |`
  if (result.unexpected.length) lines.push('### New (not allowlisted)', '', '| scope | severity | package | advisory | title |', '| --- | --- | --- | --- | --- |', ...result.unexpected.map(row), '')
  if (result.expired.length) lines.push('### Allowlisted but past reviewBy', '', '| scope | severity | package | advisory | title |', '| --- | --- | --- | --- | --- |', ...result.expired.map(row), '')
  if (result.fixed.length) lines.push('### Allowlist entries no longer reported (remove them)', '', ...result.fixed.map(entry => `- ${entry.scope} ${entry.package} ${entry.advisory}`), '')
  const report = lines.join('\n')

  if (process.argv.includes('--json')) console.log(JSON.stringify({ found, ...result }, null, 2))
  else console.log(report)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`)
  process.exit(result.unexpected.length || result.expired.length ? 1 : 0)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
