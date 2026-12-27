import { statSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { startNamed } from './observability.mjs'

// BUB-712: one short-lived SQLite connection as a named segment. A slow one is logged with how long opening, taking the
// write lock (BEGIN), COMMIT and closing took; what is left of `ms` is its statements and the code between them.
// An automatic checkpoint runs inside COMMIT (or the last close) and copies pages into the main file, which nothing else
// writes in WAL mode: `checkpoint` is true when that file changed meanwhile. It is checked with stat, never by
// opening the file: closing a second descriptor of a SQLite file drops this process's locks on it.
const FILE_WORK = { 'BEGIN IMMEDIATE': 'beginMs', COMMIT: 'commitMs' }

const changedAt = file => { try { return statSync(file, { bigint: true }).mtimeNs } catch { return null } }

function measure(parts, key, work, file = null) {
  const before = file && changedAt(`${file}-wal`) && changedAt(file) // no -wal file: not in WAL mode
  const started = performance.now()
  try { return work() } finally {
    parts[key] = (parts[key] ?? 0) + performance.now() - started
    if (before && changedAt(file) !== before) parts.checkpoint = true
  }
}

const timings = new WeakMap() // connection -> parts of the segment it is in

/** Makes a write connection time its own BEGIN IMMEDIATE and COMMIT; what they do does not change. */
export function timeTransactions(db, file) {
  const parts = {}
  timings.set(db, parts)
  const exec = db.exec.bind(db)
  db.exec = sql => {
    const key = FILE_WORK[sql]
    return key ? measure(parts, key, () => exec(sql), key === 'commitMs' ? file : null) : exec(sql)
  }
  return db
}

/** Runs `use(db)` as the segment `stage` on an open connection. */
export function useConnection(stage, dbName, db, use) {
  const parts = timings.get(db) ?? {}
  for (const key of Object.keys(parts)) delete parts[key]
  const end = startNamed(stage, { db: dbName })
  try { return use(db) } finally { end({ parts }) }
}

/** Opens, uses and closes a connection as the segment `stage`. `write`: `open` returned it through timeTransactions. */
export function withConnection(stage, { db: dbName, file, write = false }, open, use) {
  const own = {}
  let db = null
  const end = startNamed(stage, { db: dbName })
  try {
    db = measure(own, 'openMs', open)
    return use(db)
  } finally {
    try { if (db) measure(own, 'closeMs', () => db.close(), write ? file : null) } finally {
      end({ parts: { ...timings.get(db), ...own, ...(own.checkpoint || timings.get(db)?.checkpoint ? { checkpoint: true } : {}) } })
    }
  }
}
