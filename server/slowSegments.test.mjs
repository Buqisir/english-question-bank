import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { parseMemoryFiles, pressureBetween } from './memoryPressure.mjs'
import { captureLogLines, runNamed, startNamed } from './observability.mjs'
import { timeTransactions, useConnection, withConnection } from './sqliteSegments.mjs'
import { runSliced } from './search/libraryScan.mjs'
import { createBackgroundTurns } from './search/backgroundTurns.mjs'

const hold = ms => { const until = performance.now() + ms; while (performance.now() < until) { /* hold the event loop */ } }

async function slowSegments(run) {
  const lines = []
  const restore = captureLogLines(line => lines.push(JSON.parse(line)))
  try { await run() } finally { restore() }
  return lines.filter(line => line.ev === 'slow-segment')
}

test('only a segment of 100 ms or more is logged, with its database and parts', async () => {
  const logged = await slowSegments(() => {
    runNamed('quick', () => hold(40))
    const end = startNamed('slow', { db: 'question-bank' })
    hold(120)
    end({ parts: { rows: 7, readMs: 80.4, tinyMs: 0.2 } })
  })
  assert.deepEqual(logged.map(line => line.stage), ['slow'])
  const [line] = logged
  assert.equal(line.db, 'question-bank')
  assert.ok(line.ms >= 120)
  assert.deepEqual(line.parts, { rows: 7, readMs: 80 })
  assert.ok('memory' in line)
})

test('a slow background slice names its longest step, without the paper id', async () => {
  const steps = (function* () { hold(5); yield 'paper-mock-a:read'; hold(130); yield 'paper-mock-b:parse'; hold(5) })()
  const [line] = await slowSegments(() => runSliced(steps, { task: 'listening-rec', sliceMs: 50, turns: createBackgroundTurns() }))
  assert.equal(line.stage, 'listening-rec')
  assert.equal(line.parts.step, 'paper:parse')
  assert.ok(line.parts.longestStepMs >= 125)
})

test('a connection logs lock wait, commit and checkpoint apart, and works as before', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'slow-segments-'))
  const file = path.join(dir, 'a.sqlite')
  try {
    const setup = new DatabaseSync(file)
    setup.exec('PRAGMA journal_mode = WAL; CREATE TABLE t (id INTEGER PRIMARY KEY, body TEXT)')
    // `setup` stays open, so closing the timed connection does not checkpoint; only COMMIT past the threshold does.
    const open = () => {
      const db = new DatabaseSync(file)
      db.exec('PRAGMA wal_autocheckpoint = 50')
      return timeTransactions(db, file)
    }
    const write = rows => db => {
      db.exec('BEGIN IMMEDIATE')
      const insert = db.prepare('INSERT INTO t (body) VALUES (?)')
      for (let at = 0; at < rows; at += 1) insert.run('x'.repeat(4000))
      db.exec('COMMIT')
      hold(110)
      return rows
    }
    const logged = await slowSegments(() => {
      assert.equal(withConnection('small', { db: 'a', file, write: true }, open, write(1)), 1)
      withConnection('large', { db: 'a', file, write: true }, open, write(400))
      const kept = open()
      useConnection('kept', 'a', kept, () => write(400)(kept))
      useConnection('kept-read', 'a', kept, () => hold(110))
      kept.close()
      assert.throws(() => withConnection('refused', { db: 'a', file, write: true }, open, () => { throw new Error('as is') }), /as is/)
      assert.throws(() => withConnection('unopened', { db: 'a', file }, () => { throw new Error('no file') }, () => {}), /no file/)
    })
    const parts = Object.fromEntries(logged.map(line => [line.stage, line.parts ?? {}]))
    assert.deepEqual(Object.keys(parts), ['small', 'large', 'kept', 'kept-read'])
    assert.equal(parts.small.checkpoint, undefined)
    assert.equal(parts.large.checkpoint, true)
    assert.equal(parts.kept.checkpoint, true)
    assert.deepEqual(parts['kept-read'], {}, 'an earlier transaction on the connection is not counted again')
    assert.equal(setup.prepare('SELECT count(*) AS n FROM t').get().n, 801)
    setup.close()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('without WAL every commit writes the main file: that is not a checkpoint', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'slow-segments-'))
  const file = path.join(dir, 'a.sqlite')
  try {
    const [line] = await slowSegments(() => withConnection('rollback-journal', { db: 'a', file, write: true }, () => timeTransactions(new DatabaseSync(file), file), db => {
      db.exec('BEGIN IMMEDIATE')
      db.exec('CREATE TABLE t (id INTEGER)')
      db.exec('COMMIT')
      hold(110)
    }))
    assert.equal(line.parts?.checkpoint, undefined)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('cgroup figures: the change since the reading before the segment', () => {
  const files = (refault, high, some) => parseMemoryFiles({
    stat: `anon 5\nfile 1048576000\nworkingset_refault_file ${refault}\npgmajfault 40\n`, events: `low 0\nhigh ${high}\nmax 0\n`,
    io: `some avg10=1.50 avg60=0.00 avg300=0.00 total=${some}\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=2000\n`,
  })
  const before = { at: 1000, ...files(100, 3, 5000) }
  const after = { at: 61_000, ...files(900, 5, 305_000) }
  assert.deepEqual(pressureBetween(before, after), {
    fileMb: 1000, ioSomeAvg10: 1.5, sinceMs: 60_000, refaultFile: 800, majorFaults: 0, high: 2, ioSomeMs: 300, ioFullMs: 0,
  })
  assert.equal(pressureBetween(null, after).refaultFile, null)
  assert.equal(parseMemoryFiles({}).high, null)
})
