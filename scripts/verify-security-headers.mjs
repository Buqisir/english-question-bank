#!/usr/bin/env node
// Health check S3 / S4 (2026-12-09): security headers on Node responses, no
// CORS grant, CSP reports counted, /api/health without storage paths, and 500
// bodies without raw errors. Spawns the real server against temp databases.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

import { GENERIC_SERVER_ERROR, publicErrorMessage } from '../server/publicError.mjs'
import { SECURITY_HEADERS } from '../server/securityHeaders.mjs'
import { checkDataRoots } from './lib/checkDataRoots.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
let failed = 0
function assert(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) } else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}

// --- 500 message filter (pure)
assert('500: a short Chinese handler message passes through', publicErrorMessage(new Error('题组未找到。')) === '题组未找到。')
assert('500: SQLite errors are replaced', publicErrorMessage(new Error('SQLITE_CONSTRAINT: CHECK constraint failed: group_type')) === GENERIC_SERVER_ERROR)
assert('500: file paths are replaced', publicErrorMessage(new Error("ENOENT: no such file or directory, open '/srv/eqb/x.sqlite'")) === GENERIC_SERVER_ERROR)
assert('500: Chinese text with a path is replaced', publicErrorMessage(new Error('读取 /opt/eqb/shared/data 失败')) === GENERIC_SERVER_ERROR)
assert('500: explicit expose wins', publicErrorMessage(Object.assign(new Error('Bad input'), { expose: true })) === 'Bad input')

// --- real server
const port = await new Promise((resolve) => {
  const probe = createServer().listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => resolve(free)) })
})
const temp = mkdtempSync(path.join(tmpdir(), 'eqb-security-headers-'))
const bankPath = path.join(temp, 'question-bank.sqlite')
new DatabaseSync(bankPath).exec('CREATE TABLE IF NOT EXISTS question_groups (id TEXT PRIMARY KEY)')
const child = spawn(process.execPath, ['server/api.mjs'], {
  cwd: root,
  env: {
    ...process.env, ...checkDataRoots(temp),
    QUESTION_BANK_DB: bankPath,
    USER_DATA_DB: path.join(temp, 'user-data.sqlite'),
    QUESTION_BANK_API_PORT: String(port),
    QUESTION_BANK_IMPORT_OPS_DB: path.join(temp, 'import-ops.sqlite'),
    QUESTION_BANK_IMPORT_OPS_ROOT: path.join(temp, 'import-ops'),
    QUESTION_BANK_USER_SPACE_ROOT: path.join(temp, 'space'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let log = ''
child.stdout.on('data', chunk => { log += chunk })
child.stderr.on('data', chunk => { log += chunk })
const base = `http://127.0.0.1:${port}`
try {
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  const health = await fetch(`${base}/api/health`)
  const healthBody = await health.json()
  assert('S4: /api/health has no database path', healthBody.ok === true && !('dbPath' in healthBody) && !JSON.stringify(healthBody).includes('/'), JSON.stringify(healthBody))
  assert('S4: /api/health reports a release field (null outside a release dir)', 'release' in healthBody && healthBody.release === null)

  for (const [label, url, init] of [
    ['health', `${base}/api/health`, {}],
    ['404', `${base}/api/does-not-exist`, {}],
    ['login', `${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' }],
    ['preflight', `${base}/api/draft-papers`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } }],
  ]) {
    const response = await fetch(url, init)
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      assert(`S3: ${label} carries ${name}`, response.headers.get(name) === value, String(response.headers.get(name)))
    }
    assert(`S4: ${label} grants no CORS`, response.headers.get('access-control-allow-origin') === null
      && response.headers.get('access-control-allow-credentials') === null)
  }

  const report = await fetch(`${base}/api/csp-report`, {
    method: 'POST', headers: { 'content-type': 'application/csp-report' },
    body: JSON.stringify({ 'csp-report': { 'blocked-uri': 'https://evil.example/x.js', 'document-uri': 'https://eqbank.cc/' } }),
  })
  assert('S3: CSP report endpoint answers 204', report.status === 204, String(report.status))
} finally {
  child.kill('SIGTERM')
  await new Promise(resolve => child.once('close', resolve))
  rmSync(temp, { recursive: true, force: true })
}
const countsLine = log.split('\n').find(line => line.includes('"ev":"security-counts"'))
assert('S7: shutdown flushes a count-only security-counts line', Boolean(countsLine) && /"csp-violation":1/.test(countsLine) && !countsLine.includes('evil.example'), countsLine || log.slice(-500))

console.log(`\nSecurity headers verify ${failed ? 'FAILED' : 'passed'}: ${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
