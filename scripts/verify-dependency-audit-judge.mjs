#!/usr/bin/env node
// 体检 S5/B6: offline check of scripts/check-dependency-audit.mjs parsing and judging.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { judge, npmAdvisories, pnpmAdvisories } from './check-dependency-audit.mjs'

const npm = npmAdvisories({ vulnerabilities: {
  glob: { via: [{ name: 'glob', url: 'https://github.com/advisories/GHSA-aaaa', severity: 'moderate', title: 't' }] },
  'archiver-utils': { via: ['glob'] },
  ws: { via: [{ name: 'ws', url: 'https://github.com/advisories/GHSA-bbbb', severity: 'high', title: 'w' }] },
}, metadata: {} })
assert.deepEqual(npm.map(entry => `${entry.advisory} ${entry.package}`), ['GHSA-aaaa glob', 'GHSA-bbbb ws'])
const pnpm = pnpmAdvisories({ advisories: { 1: { github_advisory_id: 'GHSA-cccc', module_name: 'minimatch', severity: 'moderate', title: 'm' } }, metadata: {} })
// A registry failure must fail the check, never read as a clean report.
assert.throws(() => npmAdvisories({ message: 'request to registry failed, reason: connect ECONNREFUSED', error: { code: 'ECONNREFUSED' } }), /did not return a report/u)
assert.throws(() => npmAdvisories({}), /did not return a report/u)
assert.throws(() => pnpmAdvisories({ error: { code: 'ERR_PNPM_AUDIT_BAD_RESPONSE', message: 'bad' } }), /did not return a report/u)
assert.deepEqual(pnpm, [{ scope: 'app', advisory: 'GHSA-cccc', package: 'minimatch', severity: 'moderate', title: 'm' }])

const allowlist = { entries: [
  { scope: 'server', advisory: 'GHSA-aaaa', package: 'glob', reviewBy: '2027-01-01' },
  { scope: 'app', advisory: 'GHSA-cccc', package: 'minimatch', reviewBy: '2026-01-01' },
  { scope: 'server', advisory: 'GHSA-gone', package: 'old', reviewBy: '2027-01-01' },
] }
const result = judge([...npm, ...pnpm], allowlist, '2026-12-09')
assert.deepEqual(result.unexpected.map(entry => entry.advisory), ['GHSA-bbbb'], 'unlisted advisory is new')
assert.deepEqual(result.expired.map(entry => entry.advisory), ['GHSA-cccc'], 'listed past reviewBy is expired')
assert.deepEqual(result.fixed.map(entry => entry.advisory), ['GHSA-gone'], 'listed but no longer reported is fixed')
assert.equal(judge(npm.slice(0, 1), allowlist, '2026-12-09').unexpected.length, 0, 'a listed advisory passes')

const real = JSON.parse(readFileSync(new URL('../docs/ops/dependency-audit-allowlist.json', import.meta.url), 'utf8'))
for (const entry of real.entries) {
  assert.match(entry.advisory, /^GHSA-[a-z0-9-]+$/u, `${entry.advisory} id`)
  assert.ok(['server', 'app'].includes(entry.scope) && entry.package && entry.reason?.length > 20, `${entry.advisory} has scope, package and a reason`)
  assert.match(entry.reviewBy, /^\d{4}-\d{2}-\d{2}$/u, `${entry.advisory} reviewBy`)
}
console.log('Dependency audit judge: PASS')
