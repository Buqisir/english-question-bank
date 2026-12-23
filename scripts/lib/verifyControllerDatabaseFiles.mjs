// Health check D8 (2026-12-09): the deploy controller snapshots and restores the
// three production SQLite files. These checks use real SQLite files (WAL mode, as
// planned for D1) through the controller's own snapshot/restore code:
// - snapshot digests are computed in chunks and equal a whole-file sha256;
// - a snapshot of a WAL-mode database is one self-contained file (no -wal/-shm);
// - restore removes a stale -journal/-wal/-shm left by an interrupted candidate,
//   which SQLite would otherwise replay onto the restored file.
// Shorter downtime (BUB-609): an unchanged database backs up to the same bytes, so its
// snapshot is not checked twice; WAL files are told apart by their header.
// Disk cleanup (2026-12-10): old snapshot directories are pruned to the newest three,
// never while a transaction state file is pending, and nothing else is touched.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DATABASE_FILE_OPERATIONS_FOR_VERIFICATION } from '../../deploy/eqb-deploy-controller.mjs'

const NAMES = ['question-bank.sqlite', 'user-data.sqlite', 'import-ops.sqlite']

export async function verifyControllerDatabaseFiles({ assert, section }) {
  section('D8 controller database files (real SQLite)')
  const { sha256File, snapshotDatabases, restoreDatabaseSnapshots, pruneDatabaseSnapshots, databaseUsesWal, verifySqliteDatabase } = DATABASE_FILE_OPERATIONS_FOR_VERIFICATION
  const root = mkdtempSync(path.join(tmpdir(), 'eqb-controller-db-'))
  try {
    const big = path.join(root, 'big.bin')
    const bytes = Buffer.alloc(8 * 1024 * 1024 * 2 + 12345)
    for (let index = 0; index < bytes.length; index += 4096) bytes[index] = index % 251
    writeFileSync(big, bytes)
    assert(sha256File(big) === createHash('sha256').update(bytes).digest('hex'),
      'chunked snapshot digest equals whole-file sha256 across chunk boundaries')
    const empty = path.join(root, 'empty.bin')
    writeFileSync(empty, '')
    assert(sha256File(empty) === createHash('sha256').update('').digest('hex'), 'chunked digest of an empty file')

    const data = path.join(root, 'shared', 'data')
    mkdirSync(data, { recursive: true })
    for (const name of NAMES) {
      const db = new DatabaseSync(path.join(data, name))
      db.exec(`PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('before:${name}')`)
      db.close()
    }
    const config = { root, controllerUid: process.getuid(), controllerGid: process.getgid() }
    const dependencies = {
      // Production snapshots with the system sqlite3 `.backup`; node:sqlite backup
      // gives the same WAL-flagged copy without depending on the runner's sqlite3.
      snapshotDatabase(source, destination) {
        execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', `
          import { DatabaseSync, backup } from 'node:sqlite'
          const db = new DatabaseSync(process.argv[1], { readOnly: true })
          await backup(db, process.argv[2])
          db.close()
        `, source, destination])
      },
      runSystem(command, args, options) {
        // The production check runs /usr/bin/node; use this Node so CI runners match.
        return execFileSync(command === '/usr/bin/node' ? process.execPath : command, args, options)
      },
    }
    const snapshotsDirectory = path.join(root, 'snapshots')
    const snapshots = snapshotDatabases(config, dependencies, snapshotsDirectory)
    const leftovers = NAMES.flatMap(name => ['-wal', '-shm', '-journal']
      .map(suffix => path.join(snapshotsDirectory, name + suffix))).filter(existsSync)
    assert(leftovers.length === 0, `WAL-mode snapshots leave no sidecar files (${leftovers.map(f => path.basename(f)).join(', ') || 'none'})`)
    assert(NAMES.every(name => snapshots[name].digest === createHash('sha256')
      .update(readFileSync(path.join(snapshotsDirectory, name))).digest('hex')), 'recorded digests match snapshot bytes')

    // BUB-609: a copy whose bytes were already checked is not checked again.
    const verified = Object.fromEntries(NAMES.map(name => [name, snapshots[name].digest]))
    const checked = []
    const recording = { ...dependencies, runSystem(command, args, options) {
      if (command === '/usr/bin/node') checked.push(path.basename(args.at(-2)))
      return dependencies.runSystem(command, args, options)
    } }
    const again = snapshotDatabases(config, recording, path.join(root, 'snapshots-again'), verified)
    assert(checked.length === 0 && NAMES.every(name => again[name].digest === verified[name]),
      `two backups of an unchanged database have the same bytes, so the second skips the check (checked: ${checked.join(', ') || 'none'})`)
    const writer = new DatabaseSync(path.join(data, 'import-ops.sqlite'))
    writer.exec("UPDATE t SET v = 'before:import-ops.sqlite' || ''; CREATE TABLE late (v TEXT); DROP TABLE late")
    writer.close()
    snapshotDatabases(config, recording, path.join(root, 'snapshots-late'), verified)
    assert(checked.join() === 'import-ops.sqlite', `only the database written since is checked again (${checked.join(', ')})`)
    assert(databaseUsesWal(path.join(data, 'import-ops.sqlite')), 'a WAL database is recognised by its file header')
    const rollbackMode = path.join(root, 'rollback-mode.sqlite')
    new DatabaseSync(rollbackMode).exec('CREATE TABLE t (v TEXT)')
    assert(!databaseUsesWal(rollbackMode) && !databaseUsesWal(empty), 'a rollback-journal database or an empty file is not')

    // A store that keeps opening, writing and closing must not make a healthy check fail.
    const live = path.join(data, 'import-ops.sqlite')
    const busy = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', `
      import { DatabaseSync } from 'node:sqlite'
      const end = Date.now() + 20000
      while (Date.now() < end) {
        const db = new DatabaseSync(process.argv[1])
        db.exec('PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS busy (v TEXT); DELETE FROM busy; INSERT INTO busy VALUES (1)')
        db.close()
        process.send?.('wrote')
      }`, live], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    await new Promise(resolve => busy.once('message', resolve))
    let busyFailures = 0
    for (let index = 0; index < 10; index += 1) {
      try { verifySqliteDatabase(dependencies, live) } catch { busyFailures += 1 }
    }
    busy.kill('SIGKILL')
    await new Promise(resolve => (busy.exitCode !== null || busy.signalCode !== null ? resolve() : busy.once('exit', resolve)))
    assert(busyFailures === 0, `the check waits for a store that is closing instead of failing (${busyFailures} of 10 failed)`)
    const broken = path.join(root, 'broken.sqlite')
    const orphan = new DatabaseSync(broken)
    orphan.exec('PRAGMA foreign_keys = OFF; CREATE TABLE p (id INTEGER PRIMARY KEY); CREATE TABLE c (p INTEGER REFERENCES p(id)); INSERT INTO c VALUES (7)')
    orphan.close()
    let verdict = null
    try { verifySqliteDatabase(dependencies, broken) } catch (error) { verdict = error.status }
    assert(verdict === 2, `a file that fails its check exits with the verdict code (${verdict})`)

    const verdicts = []
    for (const page of [1, 2, 3, 20]) {
      const damaged = path.join(root, `damaged-${page}.sqlite`)
      const db = new DatabaseSync(damaged)
      db.exec(`PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); CREATE INDEX i ON t (v);
        WITH RECURSIVE n (x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 2000) INSERT INTO t SELECT hex(randomblob(40)) FROM n`)
      db.close()
      const bytes = readFileSync(damaged)
      // Page 1 keeps its 100-byte file header, so the schema page is what is damaged.
      bytes.fill(0x5a, (page - 1) * 4096 + (page === 1 ? 100 : 0), page * 4096)
      writeFileSync(damaged, bytes)
      try { verifySqliteDatabase(dependencies, damaged); verdicts.push('passed') } catch (error) { verdicts.push(error.status) }
    }
    writeFileSync(path.join(root, 'not-a-database.sqlite'), 'x'.repeat(8192))
    try { verifySqliteDatabase(dependencies, path.join(root, 'not-a-database.sqlite')) } catch (error) { verdicts.push(error.status) }
    assert(verdicts.join() === '2,2,2,2,2', `damaged pages and a file that is no database give the verdict code (${verdicts.join()})`)

    // An interrupted candidate: the live file changed and stale sidecars remain.
    for (const name of NAMES) {
      const db = new DatabaseSync(path.join(data, name))
      db.exec(`PRAGMA wal_autocheckpoint = 0; UPDATE t SET v = 'migrated:${name}'`)
      // Keep the WAL bytes a crashed writer would leave (close checkpoints and deletes it).
      const copy = readFileSync(path.join(data, `${name}-wal`))
      db.close()
      writeFileSync(path.join(data, `${name}-wal`), copy)
      writeFileSync(path.join(data, `${name}-journal`), 'stale hot journal bytes')
    }
    let restoreError = null
    try {
      restoreDatabaseSnapshots(config, dependencies, snapshots)
    } catch (error) {
      restoreError = error
    }
    assert(restoreError === null, `restore over stale sidecars passes its own integrity check (${restoreError?.message || 'ok'})`)
    const staleSidecars = NAMES.flatMap(name => ['-wal', '-journal'].map(suffix => path.join(data, name + suffix)))
      .filter(file => existsSync(file) && readFileSync(file).length > 0)
    assert(staleSidecars.length === 0, 'restore removes stale -wal/-journal before the snapshot takes the path')
    const values = NAMES.map(name => {
      const db = new DatabaseSync(path.join(data, name), { readOnly: true })
      try { return db.prepare('SELECT v FROM t').get().v } finally { db.close() }
    })
    assert(values.every((value, index) => value === `before:${NAMES[index]}`),
      `restored databases read the snapshot rows, not the stale WAL (${values.join(', ')})`)

    const stateRoot = path.join(root, 'deployments', 'reviewed-persistence')
    mkdirSync(path.join(stateRoot, 'incidents'), { recursive: true })
    const snapshotNames = Array.from({ length: 5 }, (_, index) =>
      `snapshots-0000000${index}-0000-4000-8000-000000000000`)
    snapshotNames.forEach((name, index) => {
      mkdirSync(path.join(stateRoot, name))
      writeFileSync(path.join(stateRoot, name, 'import-ops.sqlite'), 'copy')
      const seconds = 1_700_000_000 + index * 60
      utimesSync(path.join(stateRoot, name), seconds, seconds)
    })
    mkdirSync(path.join(stateRoot, 'snapshots-not-a-uuid'))
    writeFileSync(path.join(stateRoot, 'active.json'), '{}')
    assert(pruneDatabaseSnapshots(stateRoot).length === 0
      && snapshotNames.every(name => existsSync(path.join(stateRoot, name))),
    'snapshot cleanup does nothing while a transaction state file is pending')
    rmSync(path.join(stateRoot, 'active.json'))
    const removed = pruneDatabaseSnapshots(stateRoot).sort()
    const remaining = readdirSync(stateRoot).sort()
    assert(removed.join() === snapshotNames.slice(0, 2).join()
      && remaining.join() === ['incidents', 'snapshots-not-a-uuid', ...snapshotNames.slice(2)].sort().join(),
    `snapshot cleanup keeps the newest three snapshot directories and nothing else (${remaining.join(', ')})`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
