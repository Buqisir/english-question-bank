// Health check D8 (2026-12-09): the deploy controller snapshots and restores the
// three production SQLite files. These checks use real SQLite files (WAL mode, as
// planned for D1) through the controller's own snapshot/restore code:
// - snapshot digests are computed in chunks and equal a whole-file sha256;
// - a snapshot of a WAL-mode database is one self-contained file (no -wal/-shm);
// - restore removes a stale -journal/-wal/-shm left by an interrupted candidate,
//   which SQLite would otherwise replay onto the restored file.
// Disk cleanup (2026-12-10): old snapshot directories are pruned to the newest three,
// never while a transaction state file is pending, and nothing else is touched.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DATABASE_FILE_OPERATIONS_FOR_VERIFICATION } from '../../deploy/eqb-deploy-controller.mjs'

const NAMES = ['question-bank.sqlite', 'user-data.sqlite', 'import-ops.sqlite']

export async function verifyControllerDatabaseFiles({ assert, section }) {
  section('D8 controller database files (real SQLite)')
  const { sha256File, snapshotDatabases, restoreDatabaseSnapshots, pruneDatabaseSnapshots } = DATABASE_FILE_OPERATIONS_FOR_VERIFICATION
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
