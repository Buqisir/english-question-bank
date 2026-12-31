import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { cleanupDraftBrowserFixture } from './lib/cleanupDraftBrowserFixture.mjs'

// Exercises the actual cleanup seam with a late writer, not a claimed
// reproduction of the original CI ENOTEMPTY interleaving.
const root = mkdtempSync(path.join(tmpdir(), 'a3-cleanup-regression-'))
const child = spawn(process.execPath, ['-e', `
  const fs = require('node:fs');
  process.on('SIGTERM', () => setTimeout(() => {
    try { fs.writeFileSync(process.argv[1] + '/last-write', 'done'); process.exit(0) }
    catch { process.exit(2) }
  }, 100));
  setInterval(() => {}, 1000);
  console.log('ready');
`, root], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
const closed = once(child, 'close')
try {
  await once(child.stdout, 'data')
  await cleanupDraftBrowserFixture([{ child, closed }], root)
  assert.notEqual(child.exitCode, null, 'cleanup must wait for the delayed writer to close before deleting its fixture')
  assert.equal(child.exitCode, 0, 'fixture must remain present for the final shutdown write')
  assert.equal(existsSync(root), false)
  console.log('PASS A3 cleanup waits for the real delayed writer before removing its fixture')
} finally {
  try { process.kill(-child.pid, 'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error }
  await closed
  rmSync(root, { recursive: true, force: true })
}

const groupRoot = mkdtempSync(path.join(tmpdir(), 'a3-cleanup-grandchild-'))
const leader = spawn(process.execPath, ['-e', `
  require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(`
    process.on('SIGTERM', () => {});
    setInterval(() => require('node:fs').writeFileSync(process.argv[1] + '/heartbeat', 'live'), 10);
    console.log('ready');
  `)}, process.argv[1]], { stdio: ['ignore', 1, 2] });
  process.on('SIGTERM', () => process.exit(0));
  setInterval(() => {}, 1000);
`, groupRoot], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
const groupClosed = once(leader, 'close')
try {
  await once(leader.stdout, 'data')
  const started = Date.now()
  await cleanupDraftBrowserFixture([{ child: leader, closed: groupClosed }], groupRoot)
  assert.equal(leader.exitCode, 0)
  assert.ok(Date.now() - started >= 900, 'stubborn grandchild receives the bounded grace period')
  assert.ok(Date.now() - started < 5000, 'cleanup is bounded despite a SIGTERM-ignoring grandchild')
  assert.equal(existsSync(groupRoot), false)
  console.log('PASS A3 cleanup reaps the SIGTERM-ignoring grandchild after its leader exits')
} finally {
  try { process.kill(-leader.pid, 'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error }
  await groupClosed
  rmSync(groupRoot, { recursive: true, force: true })
}

// An exhausted filesystem removal failure must still fail the verifier.
const fs = await import('node:fs')
const { syncBuiltinESMExports } = await import('node:module')
const originalRm = fs.default.rmSync
const failedRoot = mkdtempSync(path.join(tmpdir(), 'a3-cleanup-failure-'))
try {
  fs.default.rmSync = (_root, options) => {
    assert.equal(options.maxRetries, 5)
    assert.equal(options.retryDelay, 100)
    throw Object.assign(new Error('persistent cleanup failure'), { code: 'ENOTEMPTY' })
  }
  syncBuiltinESMExports()
  await assert.rejects(cleanupDraftBrowserFixture([], failedRoot), { code: 'ENOTEMPTY' })
  console.log('PASS A3 cleanup requests bounded filesystem retries and propagates persistent failure')
} finally {
  fs.default.rmSync = originalRm
  syncBuiltinESMExports()
  rmSync(failedRoot, { recursive: true, force: true })
}

const deniedRoot = mkdtempSync(path.join(tmpdir(), 'a3-cleanup-denied-'))
const originalKill = process.kill
try {
  const leader = { pid: 424242, exitCode: null, signalCode: null, kill() { this.exitCode = 0 } }
  process.kill = pid => {
    assert.equal(pid, -leader.pid)
    throw Object.assign(new Error('fixture denies signals to the process group'), { code: 'EPERM' })
  }
  const started = Date.now()
  await assert.rejects(cleanupDraftBrowserFixture([{ child: leader, closed: new Promise(() => {}) }], deniedRoot), error => {
    assert.match(error.message, /cleanup failed; preserved/)
    assert.match(error.errors[0].message, /did not close its pipes.*unverified/)
    return true
  })
  assert.equal(leader.exitCode, 0)
  assert.ok(Date.now() - started < 5000)
  assert.ok(existsSync(deniedRoot), 'leave diagnostic fixture when group and inherited pipes cannot be reaped')
  console.log('PASS A3 cleanup reports bounded EPERM with exited leader and open inherited pipes')
  await assert.rejects(cleanupDraftBrowserFixture([{ child: leader, closed: Promise.resolve() }], deniedRoot), error => {
    assert.match(error.errors[0].message, /could not verify process group/)
    return true
  })
  assert.ok(existsSync(deniedRoot), 'closed pipes cannot prove that an unobservable process group exited')
  console.log('PASS A3 cleanup preserves evidence if group exit cannot be verified even after its pipes close')
} finally {
  process.kill = originalKill
  rmSync(deniedRoot, { recursive: true, force: true })
}

for (const finalProbe of ['unverified', 'present', 'gone']) {
  const fixture = mkdtempSync(path.join(tmpdir(), 'draft-cleanup-last-signal-'))
  let killDenied = false
  const child = { pid: 424243, exitCode: 0, signalCode: null }
  try {
    process.kill = (pid, signal) => {
      assert.equal(pid, -child.pid)
      if (signal === 'SIGKILL') {
        killDenied = true
        throw Object.assign(new Error('group denied final signal'), { code: 'EPERM' })
      }
      if (!killDenied || finalProbe === 'present') return true
      throw Object.assign(new Error('group state after final signal'), {
        code: finalProbe === 'gone' ? 'ESRCH' : 'EPERM',
      })
    }
    const cleanup = cleanupDraftBrowserFixture([{ child, closed: Promise.resolve() }], fixture)
    if (finalProbe === 'gone') {
      await cleanup
      assert.equal(existsSync(fixture), false)
    } else {
      await assert.rejects(cleanup, error => {
        assert.match(error.errors[0].message, new RegExp(`SIGKILL unverified, probe ${finalProbe}`))
        return true
      })
      assert.ok(existsSync(fixture), 'retain the fixture if there is no proof that the group exited')
    }
    assert.equal(killDenied, true, 'the final denied signal must be exercised')
    console.log(`PASS A3 cleanup handles final SIGKILL denial followed by ${finalProbe}`)
  } finally {
    process.kill = originalKill
    rmSync(fixture, { recursive: true, force: true })
  }
}
