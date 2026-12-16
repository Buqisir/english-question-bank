// Short-lived coordination state that every API process on the host must see
// the same way (B4: prepare for more than one process). Caches stay per process;
// what lives here is state whose meaning breaks when a second process keeps its
// own copy:
// - vocabulary print jobs: created by one request, read by the Chromium page's
//   own request, which a load balancer may send to another process;
// - fixed-window request budgets (dictionary lookups): N processes with
//   private windows would allow N times the budget.
//
// SQLite in WAL mode is enough for several processes on one host. Moving to
// several hosts means swapping this module's backend (Redis, Postgres) behind
// the same small interface; callers do not change.
//
// The file holds nothing worth backing up: rows expire within minutes.
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const DEFAULT_FILE = path.join(import.meta.dirname, '..', 'data', 'runtime-state.sqlite')
const SWEEP_EVERY_MS = 60_000
const BUSY_RETRIES = 100 // x 20 ms, start-up only

function withBusyRetry(task) {
  for (let attempt = 0; ; attempt++) {
    try { return task() } catch (error) {
      if (error?.errcode !== 5 || attempt >= BUSY_RETRIES) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
}

export function createRuntimeState({ filePath, now = () => Date.now() } = {}) {
  const file = filePath === ':memory:' ? filePath : path.resolve(filePath)
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA busy_timeout = 2000')
  // Switching to WAL needs a moment of exclusive access, which busy_timeout
  // does not wait for: processes starting together retry briefly instead of
  // falling back to memory. Once one has switched, the mode is persistent.
  withBusyRetry(() => {
    if (file !== ':memory:' && db.prepare('PRAGMA journal_mode').get().journal_mode !== 'wal') {
      db.exec('PRAGMA journal_mode = WAL')
    }
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec(`CREATE TABLE IF NOT EXISTS rate_windows (
      scope TEXT NOT NULL, key TEXT NOT NULL, window_start INTEGER NOT NULL, count INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, PRIMARY KEY (scope, key)) WITHOUT ROWID`)
    db.exec(`CREATE TABLE IF NOT EXISTS ephemeral_records (
      kind TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL, payload TEXT NOT NULL,
      expires_at INTEGER NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID`)
    db.exec('CREATE INDEX IF NOT EXISTS rate_windows_expiry ON rate_windows (expires_at)')
    db.exec('CREATE INDEX IF NOT EXISTS ephemeral_records_expiry ON ephemeral_records (expires_at)')
  })

  // One statement per admission keeps the read-modify-write atomic across
  // processes: a window that has run out restarts at this request.
  const admitStatement = db.prepare(`INSERT INTO rate_windows (scope, key, window_start, count, expires_at)
    VALUES (:scope, :key, :now, 1, :now + :windowMs)
    ON CONFLICT (scope, key) DO UPDATE SET
      window_start = CASE WHEN :now - window_start >= :windowMs THEN :now ELSE window_start END,
      count = CASE WHEN :now - window_start >= :windowMs THEN 1 ELSE count + 1 END,
      expires_at = CASE WHEN :now - window_start >= :windowMs THEN :now + :windowMs ELSE expires_at END
    RETURNING window_start AS windowStart, count`)
  const putRecord = db.prepare(`INSERT OR REPLACE INTO ephemeral_records (kind, id, owner, payload, expires_at)
    VALUES (?, ?, ?, ?, ?)`)
  const getRecord = db.prepare('SELECT owner, payload FROM ephemeral_records WHERE kind = ? AND id = ? AND expires_at > ?')
  const deleteRecord = db.prepare('DELETE FROM ephemeral_records WHERE kind = ? AND id = ?')
  // A lease is a record that only a missing or expired holder gives up, in one
  // statement, so two processes can never both hold it.
  const takeLease = db.prepare(`INSERT INTO ephemeral_records (kind, id, owner, payload, expires_at)
    VALUES (:kind, :id, :owner, '{}', :expiresAt)
    ON CONFLICT (kind, id) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at
      WHERE ephemeral_records.expires_at <= :now
    RETURNING owner`)
  const releaseLease = db.prepare('DELETE FROM ephemeral_records WHERE kind = ? AND id = ? AND owner = ?')
  const sweepWindows = db.prepare('DELETE FROM rate_windows WHERE expires_at <= ?')
  const sweepRecords = db.prepare('DELETE FROM ephemeral_records WHERE expires_at <= ?')
  let lastSweep = 0

  function sweep(at) {
    if (at - lastSweep < SWEEP_EVERY_MS) return
    lastSweep = at
    sweepWindows.run(at)
    sweepRecords.run(at)
  }

  return {
    // Counts this request and says whether it is within `limit` for the
    // current fixed window of `windowMs`.
    admit(scope, key, { limit, windowMs, at = now() }) {
      sweep(at)
      const { windowStart, count } = admitStatement.get({ scope, key: String(key), now: at, windowMs })
      return { allowed: count <= limit, count, retryAfterMs: Math.max(0, windowStart + windowMs - at) }
    },
    putRecord(kind, id, owner, payload, ttlMs) {
      const at = now()
      sweep(at)
      putRecord.run(kind, id, String(owner), JSON.stringify(payload), at + ttlMs)
    },
    // Returns a fresh copy of the payload, or null when missing, expired or
    // owned by someone else.
    readRecord(kind, id, owner) {
      const row = getRecord.get(kind, String(id), now())
      if (!row || row.owner !== String(owner)) return null
      return JSON.parse(row.payload)
    },
    deleteRecord(kind, id) {
      deleteRecord.run(kind, String(id))
    },
    // Returns a release function when (kind, id) was free or its holder's
    // lease ran out, or null while another holder has it.
    tryLease(kind, id, ttlMs) {
      const at = now()
      sweep(at)
      const owner = randomUUID()
      const row = takeLease.get({ kind, id: String(id), owner, expiresAt: at + ttlMs, now: at })
      if (row?.owner !== owner) return null
      return () => { releaseLease.run(kind, String(id), owner) }
    },
    close() { db.close() },
  }
}

let shared = null
// The process-wide store. QUESTION_BANK_RUNTIME_STATE_DB names the file every
// process of one deployment shares; production (NODE_ENV=production, set by
// the systemd unit) defaults to runtime-state.sqlite beside the user-data
// database. Development and verification runs default to a private in-memory
// store, so parallel test processes never see each other's budgets (the old
// per-process behaviour). A file that cannot open falls back to memory: one
// process keeps working exactly as before B4.
export function runtimeState() {
  if (!shared) {
    const dataFile = process.env.USER_DATA_DB || process.env.QUESTION_BANK_DB
    const filePath = process.env.QUESTION_BANK_RUNTIME_STATE_DB
      || (process.env.NODE_ENV === 'production'
        ? (dataFile ? path.join(path.dirname(dataFile), 'runtime-state.sqlite') : DEFAULT_FILE)
        : ':memory:')
    try {
      shared = createRuntimeState({ filePath })
    } catch (error) {
      console.error(JSON.stringify({ t: new Date().toISOString(), ev: 'runtime-state-fallback', filePath, error: error.message }))
      shared = createRuntimeState({ filePath: ':memory:' })
    }
  }
  return shared
}
