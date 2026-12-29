// BUB-764: starting the server while something else writes the databases. The start brings both files to the
// current shape; it has to wait for the other writer, not give up on the first locked moment.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { checkDataRoots } from '../scripts/lib/checkDataRoots.mjs'

const root = path.resolve(import.meta.dirname, '..')
const HOLD_MS = 2_000

// Preloaded into the server: it says when it reaches its first transaction, and once that one, on the question bank, is through, it stops until the
// other writer has the files, so the steps after it always meet the lock.
const meetTheWriter = `data:text/javascript,${encodeURIComponent(`
import { existsSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { isMainThread } from 'node:worker_threads'
const asked = process.env.STARTUP_LOCKS_FILE
const { exec } = DatabaseSync.prototype
if (isMainThread) DatabaseSync.prototype.exec = function (sql) {
  if (sql.includes('BEGIN IMMEDIATE') && !existsSync(asked + '.first')) writeFileSync(asked + '.first', '')
  const result = exec.call(this, sql)
  if (sql === 'COMMIT' && !existsSync(asked)) {
    writeFileSync(asked, '')
    while (!existsSync(asked + '.held')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
  }
  return result
}`)}`

test('the server starts while the question bank, the reviews and the user data are being written', { timeout: 120_000 }, async () => {
  const temp = mkdtempSync(path.join(tmpdir(), 'eqb-startup-locks-'))
  mkdirSync(path.join(temp, 'assets'))
  // In the order the start changes them.
  const files = [path.join(temp, 'bank.sqlite'), checkDataRoots(temp).QUESTION_BANK_IMPORT_OPS_DB, path.join(temp, 'user.sqlite')]
  const bank = new DatabaseSync(files[0])
  bank.exec(readFileSync(path.join(root, 'data/sql/schema.sql'), 'utf8'))
  bank.close()
  const port = await new Promise(resolve => {
    const probe = createServer().listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => resolve(free)) })
  })
  const env = { ...process.env, ...checkDataRoots(temp), QUESTION_BANK_API_PORT: String(port), QUESTION_BANK_DB: files[0],
    USER_DATA_DB: files[2], QUESTION_BANK_PAPER_ASSET_ROOT: path.join(temp, 'assets'),
    QUESTION_BANK_CANONICAL_VALIDATED_CACHE: 'off', QUESTION_BANK_PAPER_DICTIONARY_ENABLED: 'off' }
  let output = ''
  const asked = path.join(temp, 'writer-wanted')
  const start = (...preload) => {
    const child = spawn(process.execPath, [...preload, 'server/api.mjs'],
      { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, STARTUP_LOCKS_FILE: asked } })
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk })
    child.closed = new Promise(resolve => child.once('close', resolve))
    return child
  }
  const healthy = async child => {
    for (const deadline = Date.now() + 50_000; child.exitCode === null && Date.now() < deadline; await sleep(100)) {
      if (await fetch(`http://127.0.0.1:${port}/api/health`).then(response => response.ok, () => false)) return true
    }
    return false
  }
  const stop = async child => {
    child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), 5_000)
    await child.closed
    clearTimeout(timer)
  }
  let child
  let writers = []
  try {
    child = start() // makes the user database
    assert.ok(await healthy(child), `the first start failed\n${output.slice(-3000)}`)
    await stop(child)

    writers = files.map(file => new DatabaseSync(file, { timeout: 5_000 }))
    // As after an update that changes the shape: the start writes these two as well.
    writers[1].exec('DROP INDEX idx_import_review_revisions_paper')
    writers[2].exec('PRAGMA user_version = 3')
    output = ''
    const appears = async file => {
      for (const deadline = Date.now() + 30_000; !existsSync(file) && child.exitCode === null && Date.now() < deadline;) await sleep(5)
      return existsSync(file)
    }
    writers[0].exec('BEGIN IMMEDIATE')
    child = start('--import', meetTheWriter)
    assert.ok(await appears(`${asked}.first`), `the start made no transaction\n${output.slice(-3000)}`)
    await sleep(HOLD_MS)
    assert.equal(child.exitCode, null, `the start gave up on its first transaction\n${output.slice(-3000)}`)
    writers[0].exec('COMMIT')
    assert.ok(await appears(asked), `the start never wrote the question bank\n${output.slice(-3000)}`)
    for (const db of writers) db.exec('BEGIN IMMEDIATE')
    writeFileSync(`${asked}.held`, '')
    // One after the other: the start reaches the next file only once the one before is free.
    for (const [index, db] of writers.entries()) {
      await sleep(HOLD_MS)
      assert.equal(child.exitCode, null, `the start gave up on the locked ${path.basename(files[index])}\n${output.slice(-3000)}`)
      db.exec('COMMIT')
    }
    assert.ok(await healthy(child), `the start did not finish\n${output.slice(-3000)}`)
  } finally {
    for (const db of writers) db.close()
    if (child && child.exitCode === null) await stop(child)
    rmSync(temp, { recursive: true, force: true })
  }
})
