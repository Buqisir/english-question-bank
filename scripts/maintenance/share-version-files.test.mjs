import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  appendFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { appendLog, applyPlan, backupWindow, clearStaging, contents, fingerprint, planPaper, undoPaper } from './share-version-files.mjs'

const paperId = 'gaokao-2099-test'
const audio = Buffer.alloc(70_000, 1)
const image = Buffer.alloc(80_000, 2)

function setup(context) {
  const root = mkdtempSync(path.join(tmpdir(), 'eqb-share-'))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  const assetsDir = path.join(root, 'assets')
  const staging = path.join(root, 'staging')
  const logFile = path.join(root, 'log.jsonl')
  mkdirSync(staging)
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, is_current INTEGER)')
  const reviewDb = new DatabaseSync(':memory:')
  reviewDb.exec('CREATE TABLE import_review_promotion_operations (state TEXT)')
  const at = (version, name) => path.join(assetsDir, paperId, 'versions', version, name)
  for (const [version, files] of Object.entries({
    v9: { 'a.mp3': audio, 'b.png': image }, v10: { 'a.mp3': audio, 'moved.png': image, 'small.json': Buffer.from('{}') },
    v11: { 'a.mp3': audio, 'b.png': Buffer.alloc(80_000, 3) }, v12: { 'a.mp3': audio, 'b.png': image },
  })) {
    mkdirSync(at(version, ''), { recursive: true })
    for (const [name, bytes] of Object.entries(files)) writeFileSync(at(version, name), bytes, { mode: 0o600 })
    db.prepare('INSERT INTO canonical_paper_publications VALUES (?, ?, ?)').run(paperId, version, version === 'v12' ? 1 : 0)
  }
  const locks = { taken: 0, released: 0 }
  const options = { db, reviewDb, staging, logFile, busy: () => false, blocked: () => null, log: entry => appendLog(logFile, entry),
    acquireLeader: () => { locks.taken += 1; return { release: () => { locks.released += 1 } } } }
  const all = () => Promise.all(['v9', 'v10', 'v11', 'v12'].map(version => contents(at(version, ''))))
  return { assetsDir, at, all, db, reviewDb, staging, options, locks, plan: () => planPaper({ db, assetsDir, paperId }), ino: (...name) => statSync(at(...name)).ino }
}

test('earlier versions share identical files; the current version keeps its own', async context => {
  const { at, all, plan, options, locks, ino, staging } = setup(context)
  const [before, current] = [await all(), fingerprint(at('v12', ''))]
  const planned = await plan()
  assert.deepEqual([planned.current, planned.earlier, planned.replacements.length], ['v12', ['v11', 'v10', 'v9'], 3])
  assert(planned.bytes >= 2 * audio.length + image.length)
  assert.equal(applyPlan(planned, options).replaced, 3)
  assert.equal(new Set([ino('v9', 'a.mp3'), ino('v10', 'a.mp3'), ino('v11', 'a.mp3')]).size, 1)
  assert.equal(ino('v9', 'b.png'), ino('v10', 'moved.png'))
  assert.equal(statSync(at('v9', 'a.mp3')).mode & 0o777, 0o400)
  assert.equal(fingerprint(at('v12', '')), current)
  assert.deepEqual(await all(), before)
  assert.deepEqual([locks, readdirSync(staging)], [{ taken: 1, released: 1 }, []])
  assert.equal((await plan()).replacements.length, 0, 'a second run finds nothing')

  const mtime = JSON.parse(readFileSync(options.logFile, 'utf8').split('\n')[0]).mtimeNs
  appendFileSync(options.logFile, '{"paperId":"cut off by a po')
  appendLog(options.logFile, { paperId: 'another-paper', path: 'v1/x' })
  assert.equal((await undoPaper(await plan(), options)).replaced, 3)
  assert.deepEqual(await all(), before)
  assert.equal(new Set([ino('v9', 'a.mp3'), ino('v10', 'a.mp3'), ino('v11', 'a.mp3')]).size, 3)
  assert.equal(fingerprint(at('v12', '')), current)
  const first = JSON.parse(readFileSync(options.logFile, 'utf8').split('\n')[0])
  const restored = lstatSync(path.join(at('v9', ''), '..', first.path), { bigint: true })
  assert(Math.abs(Number(restored.mtimeNs - BigInt(mtime))) < 2e6, 'the old time, within 2 ms')
  assert.equal(Number(restored.mode & 0o777n), 0o600)
})

test('a run killed half way leaves only staging and is finished by the next', async context => {
  const { at, all, plan, options, staging } = setup(context)
  const before = await all()
  let count = 0
  const planned = await plan()
  assert.throws(() => applyPlan(planned, { ...options, beforeReplace: () => { if (++count === 2) throw new Error('stop') } }), /stop/)
  linkSync(at('v9', 'b.png'), path.join(staging, 'share-00000000-0000-4000-8000-000000000000'))
  assert.deepEqual(await all(), before)
  assert.equal((await plan()).skippedLinked, 1)
  clearStaging(staging, await plan())
  assert.equal(applyPlan(await plan(), options).replaced, 2)
  assert.deepEqual(await all(), before)
})

test('refuses instead of guessing', async context => {
  const { assetsDir, at, plan, options, locks, db, reviewDb, staging } = setup(context)
  const planned = await plan()
  const refused = pattern => assert.throws(() => applyPlan(planned, options), pattern)
  assert.throws(() => applyPlan(planned, { ...options, acquireLeader: () => null }), /lock is taken/)
  assert.throws(() => applyPlan(planned, { ...options, busy: () => true }), /running/)
  assert.throws(() => applyPlan(planned, { ...options, blocked: () => 'the backup is running' }), /backup is running/)
  reviewDb.exec("INSERT INTO import_review_promotion_operations VALUES ('completed'), ('unknown')")
  refused(/no final result/)
  reviewDb.exec("DELETE FROM import_review_promotion_operations WHERE state = 'unknown'")
  const journal = path.join(assetsDir, paperId, '.latest-swap.json')
  writeFileSync(journal, '{}')
  refused(/unfinished publication/)
  rmSync(journal)
  db.exec("UPDATE canonical_paper_publications SET is_current = (version_name = 'v11')")
  refused(/versions changed/)
  db.exec("UPDATE canonical_paper_publications SET is_current = (version_name = 'v12')")
  writeFileSync(at('v9', 'a.mp3'), Buffer.alloc(70_000, 9))
  refused(/changed since the plan/)
  assert.equal(locks.taken, locks.released)
  assert.equal(existsSync(options.logFile), false, 'nothing was replaced')
  writeFileSync(path.join(staging, 'someone-else'), '')
  assert.throws(() => clearStaging(staging, planned), /not ours/)
})

test('a file the current version also holds is left alone', async context => {
  const { at, plan, options, ino } = setup(context)
  rmSync(at('v11', 'a.mp3'))
  linkSync(at('v12', 'a.mp3'), at('v11', 'a.mp3'))
  const current = fingerprint(at('v12', ''))
  const planned = await plan()
  assert.equal(planned.skippedLinked, 1)
  applyPlan(planned, options)
  assert.equal(fingerprint(at('v12', '')), current)
  assert.notEqual(ino('v9', 'a.mp3'), ino('v12', 'a.mp3'))
})

test('undo and clean-up leave a file alone once a newer current version holds it', async context => {
  const { assetsDir, at, all, plan, options, db, staging } = setup(context)
  applyPlan(await plan(), options)
  mkdirSync(at('v13', ''))
  mkdirSync(path.join(assetsDir, paperId, '.rollback-backups'))
  linkSync(at('v9', 'a.mp3'), at('v13', 'a.mp3'))
  db.exec("UPDATE canonical_paper_publications SET is_current = 0; INSERT INTO canonical_paper_publications VALUES ('gaokao-2099-test', 'v13', 1)")
  const [before, current] = [await all(), fingerprint(at('v13', ''))]
  assert.equal((await undoPaper(await plan(), options)).replaced, 1, 'only the picture')
  assert.deepEqual([await all(), fingerprint(at('v13', '')), readdirSync(staging)], [before, current, []])
  linkSync(at('v13', 'a.mp3'), path.join(staging, 'share-00000000-0000-4000-8000-000000000000'))
  assert.throws(() => clearStaging(staging, { versionsDir: path.join(assetsDir, paperId, 'versions'), current: 'v13' }), /current version holds/)
})

test('keeps clear of the daily backup', () => {
  const at = time => new Date(`2026-12-28T${time}-08:00`)
  assert.equal(backupWindow(at('21:40:00'), 'inactive'), null)
  assert.match(backupWindow(at('11:20:00'), 'inactive'), /about to start/)
  assert.match(backupWindow(at('21:40:00'), 'activating'), /activating/)
  assert.match(backupWindow(at('21:40:00'), ''), /not readable/)
})

// Production runs these as /opt/eqb/current/..., a link: they used to do nothing there and exit 0.
test('host tools run when started through a linked release directory', context => {
  const root = mkdtempSync(path.join(tmpdir(), 'eqb-link-'))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  symlinkSync(path.resolve(import.meta.dirname, '../..'), path.join(root, 'current'))
  const env = { PATH: process.env.PATH, HOME: root, QUESTION_BANK_PAPER_STORAGE_UUID: 'wrong', QUESTION_BANK_PAPER_STORAGE_MOUNT: root, EQB_APP_ENV_FILE: path.join(root, 'none') }
  const run = (command, tool, ...args) => spawnSync(command, [path.join(root, 'current', tool), ...args], { env, encoding: 'utf8', timeout: 30_000 })
  for (const tool of ['scripts/maintenance/share-version-files.mjs', 'scripts/backup-r2-content.mjs']) {
    const result = run(process.execPath, tool)
    assert.notEqual(result.status, 0, `${tool} must refuse, not skip`)
    assert.notEqual(result.stderr, '', tool)
  }
  const backup = run('bash', 'scripts/backup-to-r2.sh', '--dry-run')
  assert.notEqual(backup.status, 0)
  assert.match(backup.stderr, /PAPER_STORAGE_MOUNT_UNAVAILABLE/)
})
