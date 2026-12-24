#!/usr/bin/env node
// BUB-692: builds the index that lets the small cells of a stored review preview be read without its payload
// (server/import-review/previewCells.mjs). The code works without it, only as slowly as before.
//
//   node scripts/build-preview-cells-index.mjs            # says what it would do; reads only
//   node scripts/build-preview-cells-index.mjs --apply    # builds it (production: snapshot first, a quiet moment)
//   node scripts/build-preview-cells-index.mjs --drop     # takes it back
//
// Building holds the write lock. The service waits for that lock on its main thread, 5 s at most, and then its write
// fails. How long it takes is a question of the system's cache: on a copy of production (12-24) 3.9 s and more when
// part of the payloads (~1.2 GB) had to come from the disk again, 0.04-0.13 s when none had to. So they are read
// first, without a lock, until one whole pass is fast; if none gets fast, nothing is built. The building then maps
// the file instead of copying every page, and runs in a process of its own that kills itself 4.5 s after it took the
// lock, also when this one is gone: SQLite forgets the unfinished transaction, and the lock is free at once. It is
// never tried again by itself.
// It refuses what build-review-list-index.mjs refuses: a publication or an upload under way, or a database that is
// not in WAL mode (there the reading would block writers).
// Run from the release directory as the service user, with nice/ionice.
import { spawn } from 'node:child_process'
import { existsSync, writeSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { PREVIEW_CELLS_INDEX } from '../server/import-review/previewCells.mjs'
import { PREVIEW_CELLS_INDEX_SQL } from '../server/import-review/reviewCompatibilitySchema.mjs'
import { reviewWorkUnderWay } from './build-review-list-index.mjs'

export const LOCK_LIMIT_MS = 4500
const READ_PASSES = 8
const FAST_PASS_MS = 1500
const self = fileURLToPath(import.meta.url)
const CELLS = 'revision_id, sealed_publication_manifest_digest, payload_digest, bundle_digest, renderer_build_id'

const one = (db, sql) => Number(Object.values(db.prepare(sql).get())[0])
const exists = db => Boolean(one(db, `SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = '${PREVIEW_CELLS_INDEX}'`))
const usedPages = db => one(db, 'PRAGMA page_count') - one(db, 'PRAGMA freelist_count')
const open = (file, readOnly) => {
  const db = new DatabaseSync(file, { readOnly })
  db.exec('PRAGMA busy_timeout = 5000')
  return db
}

/** Kills this process unless done() comes within limitMs of locked(). A thread, because the building blocks this one. */
async function watchdog(limitMs) {
  const flags = new Int32Array(new SharedArrayBuffer(8)) // [locked, done]
  const thread = new Worker(`const { workerData: { flags, limitMs }, parentPort } = require('node:worker_threads')
    parentPort.postMessage('ready')
    Atomics.wait(flags, 0, 0)
    if (Atomics.wait(flags, 1, 0, limitMs) === 'timed-out') process.kill(process.pid, 'SIGKILL')`,
  { eval: true, workerData: { flags, limitMs } })
  await new Promise((resolve, reject) => { thread.once('message', resolve); thread.once('error', reject) })
  const raise = at => { Atomics.store(flags, at, 1); Atomics.notify(flags, at) }
  return { locked: () => raise(0), done: () => { raise(1); raise(0) } }
}

/** The child: takes the lock, says so, builds, says how long. Whatever it does not commit is gone when it dies. */
async function build(file, { limitMs, holdMs }) {
  const guard = await watchdog(limitMs)
  const db = open(file, false)
  const say = value => writeSync(1, `${JSON.stringify(value)}\n`)
  db.exec('PRAGMA mmap_size = 2147418112')
  db.exec('BEGIN IMMEDIATE')
  const started = performance.now()
  guard.locked()
  say({ locked: true })
  const refuse = reviewWorkUnderWay(db)
  if (refuse.length) { db.exec('ROLLBACK'); guard.done(); say({ refuse }); return }
  if (holdMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, holdMs) // the check's slow disk
  db.exec(PREVIEW_CELLS_INDEX_SQL)
  db.exec('COMMIT')
  guard.done()
  say({ lockedMs: Math.round(performance.now() - started) })
  db.close()
}

function buildInChild(file) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [self, '--build'], { stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, QUESTION_BANK_IMPORT_OPS_DB: file } })
    let text = ''
    child.stdout.on('data', bytes => { text += bytes })
    child.on('error', reject)
    child.on('close', (code, signal) => {
      resolve({ killed: signal === 'SIGKILL', code, ...Object.assign({}, ...text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))) })
    })
  })
}

async function main(option) {
  const file = process.env.QUESTION_BANK_IMPORT_OPS_DB || path.join(path.dirname(self), '../data/import-ops.sqlite')
  if (!existsSync(file)) { console.error(`No database at ${file}`); process.exitCode = 2; return }
  if (option === '--build') {
    await build(file, { limitMs: Number(process.env.EQB_INDEX_LOCK_LIMIT_MS_FOR_TEST || LOCK_LIMIT_MS),
      holdMs: Number(process.env.EQB_INDEX_HOLD_MS_FOR_TEST || 0) })
    return
  }
  if (option === '--drop') {
    const db = open(file, false)
    try { db.exec(`DROP INDEX IF EXISTS ${PREVIEW_CELLS_INDEX}`) } finally { db.close() }
  }
  const db = open(file, true)
  const report = { file, exists: exists(db), previews: one(db, 'SELECT count(*) FROM import_review_product_previews'), refuse: reviewWorkUnderWay(db) }
  try {
    if (db.prepare('PRAGMA journal_mode').get().journal_mode !== 'wal') report.refuse.push('the database is not in WAL mode')
    if (option === '--apply' && !report.exists) {
      if (!report.refuse.length) {
        const before = usedPages(db)
        report.readAheadMs = []
        while (report.readAheadMs.length < READ_PASSES && !(report.readAheadMs.at(-1) < FAST_PASS_MS)) {
          const started = performance.now()
          db.prepare('SELECT count(sealed_publication_manifest_digest) FROM import_review_product_previews').get()
          report.readAheadMs.push(Math.round(performance.now() - started))
        }
        if (!(report.readAheadMs.at(-1) < FAST_PASS_MS)) {
          console.error(`Not now: the payloads do not stay in the system's cache (${report.readAheadMs.join(', ')} ms); the lock would be long`)
          console.log(JSON.stringify(report, null, 2))
          process.exitCode = 3
          return
        }
        const { refuse = [], lockedMs = null, killed, code } = await buildInChild(file)
        report.refuse = refuse
        report.exists = exists(db)
        if (killed && !report.exists) { console.error('Stopped at the lock limit; nothing was built. Do not simply try again.'); process.exitCode = 4 }
        else if (!refuse.length && (code !== 0 || !report.exists)) { console.error(`The building failed (exit ${code})`); process.exitCode = 1 }
        Object.assign(report, { lockedMs, indexKb: (usedPages(db) - before) * one(db, 'PRAGMA page_size') / 1024 })
      }
      if (report.refuse.length) { console.error(`Not now: ${report.refuse.join('; ')}`); process.exitCode = 3 }
    }
    if (report.exists) {
      // The newest rows by the index and by the table itself.
      const rows = how => db.prepare(`SELECT ${CELLS} FROM import_review_product_previews ${how}
        WHERE revision_id IN (SELECT id FROM import_review_revisions ORDER BY created_at DESC LIMIT 40) ORDER BY revision_id`).all()
      const byIndex = rows(`INDEXED BY ${PREVIEW_CELLS_INDEX}`)
      report.compared = byIndex.length
      report.sameAsTable = JSON.stringify(byIndex) === JSON.stringify(rows('NOT INDEXED'))
      if (!report.sameAsTable) process.exitCode = 1
    }
    console.log(JSON.stringify(report, null, 2))
  } finally { db.close() }
}

if (process.argv[1] && path.resolve(process.argv[1]) === self) {
  const args = process.argv.slice(2)
  if (args.length > 1 || args.some(arg => !['--apply', '--drop', '--build'].includes(arg))) {
    console.error('Usage: build-preview-cells-index.mjs [--apply | --drop]')
    process.exitCode = 2
  } else await main(args[0])
}
