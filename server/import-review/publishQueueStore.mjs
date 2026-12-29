// 发布队列的任务表（BUB-755 第 2 步）。放在 import-ops 旁边单独的小库里：发布进程写 import-ops
// 时不等锁，队列若也往里写，会把一次发布撞成「忙」。这里只记「要发什么、排第几、结果如何」，
// 发没发过一律以 import-ops 的发布操作记录为准，所以这个库丢了，重新排一遍就行。
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { changeSheetRows, ensureChangeSheetShape } from './changeSheetRows.mjs'

// waiting 等着发；running 正在发；unclear 结果没弄清，只等对账；done 发完；
// stale 底稿或版本被别人换了，要重备；failed 明确没发成；cancelled 撤下。
const OPEN = "('waiting','running','unclear')"

function ensurePublishQueueShape(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS publish_jobs (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      batch TEXT NOT NULL,
      target_kind TEXT NOT NULL,
      target_id TEXT NOT NULL,
      revision_id TEXT NOT NULL,
      bundle_digest TEXT NOT NULL,
      actor TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('waiting','running','unclear','done','stale','failed','cancelled')),
      attempts INTEGER NOT NULL DEFAULT 0,
      retries INTEGER NOT NULL DEFAULT 0,
      interrupted INTEGER NOT NULL DEFAULT 0,
      not_before INTEGER NOT NULL DEFAULT 0,
      operation_id TEXT,
      reason_code TEXT,
      reason TEXT,
      version_name TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT,
      followed_up_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_publish_jobs_open ON publish_jobs(target_kind, target_id) WHERE state IN ${OPEN};
    CREATE UNIQUE INDEX IF NOT EXISTS idx_publish_jobs_active ON publish_jobs((1)) WHERE state IN ('running','unclear');
    CREATE TABLE IF NOT EXISTS publish_queue_state (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      paused INTEGER NOT NULL,
      reason TEXT,
      changed_by TEXT NOT NULL,
      changed_at TEXT NOT NULL,
      failures INTEGER NOT NULL DEFAULT 0
    );`)
  ensureChangeSheetShape(db)
  // A new queue starts paused: nothing is published until someone turns it on.
  db.prepare("INSERT OR IGNORE INTO publish_queue_state VALUES (1, 1, '还没有打开过', 'system', ?, 0)").run(new Date().toISOString())
}

export function publishQueuePath(importOpsPath) {
  return path.join(path.dirname(importOpsPath), 'publish-queue.sqlite')
}

const jobOf = row => row && {
  id: row.id, seq: row.seq, batch: row.batch, target: { kind: row.target_kind, id: row.target_id },
  revisionId: row.revision_id, bundleDigest: row.bundle_digest, actor: row.actor, state: row.state,
  attempts: row.attempts, retries: row.retries, interrupted: row.interrupted, notBefore: row.not_before, operationId: row.operation_id, reasonCode: row.reason_code,
  reason: row.reason, versionName: row.version_name, createdAt: row.created_at, startedAt: row.started_at,
  finishedAt: row.finished_at, followedUpAt: row.followed_up_at,
}

export function createPublishQueueStore({ dbPath, now = () => Date.now() }) {
  mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA busy_timeout=2000')
  ensurePublishQueueShape(db)
  const iso = () => new Date(now()).toISOString()
  const get = id => jobOf(db.prepare('SELECT * FROM publish_jobs WHERE id = ?').get(id)) ?? null

  const failed = () => { db.exec('UPDATE publish_queue_state SET failures = failures + 1 WHERE id = 1') }
  const store = {
    get,
    state() {
      const row = db.prepare('SELECT * FROM publish_queue_state WHERE id = 1').get()
      return { paused: Boolean(row.paused), reason: row.reason, changedBy: row.changed_by, changedAt: row.changed_at, failures: row.failures }
    },
    counts() {
      return Object.fromEntries(db.prepare('SELECT state, COUNT(*) n FROM publish_jobs GROUP BY state').all().map(row => [row.state, row.n]))
    },
    list({ batch = null, state = null, needsFollowUp = false, limit = 200 } = {}) {
      return db.prepare(`SELECT * FROM publish_jobs WHERE (?1 IS NULL OR batch = ?1) AND (?2 IS NULL OR state = ?2)
        AND (?3 = 0 OR (state = 'done' AND followed_up_at IS NULL)) ORDER BY seq DESC LIMIT ?4`)
        .all(batch, state, needsFollowUp ? 1 : 0, limit).map(jobOf)
    },
    /** 同一个对象已有一件没发完的：同一版就回原来那件，不是同一版就报冲突，由提交的人先撤旧的。 */
    add({ batch, target, revisionId, bundleDigest, actor, createdAt = iso() }) {
      const open = jobOf(db.prepare(`SELECT * FROM publish_jobs WHERE target_kind = ? AND target_id = ? AND state IN ${OPEN}`)
        .get(target.kind, target.id))
      if (open) return { added: false, conflict: open.revisionId !== revisionId || open.bundleDigest !== bundleDigest, job: open }
      const id = randomUUID()
      db.prepare(`INSERT INTO publish_jobs (id, batch, target_kind, target_id, revision_id, bundle_digest, actor, state, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?)`).run(id, batch, target.kind, target.id, revisionId, bundleDigest, actor, createdAt)
      return { added: true, conflict: false, job: get(id) }
    },
    active: () => jobOf(db.prepare("SELECT * FROM publish_jobs WHERE state IN ('running','unclear')").get()) ?? null,
    next: () => jobOf(db.prepare("SELECT * FROM publish_jobs WHERE state = 'waiting' AND not_before <= ? ORDER BY created_at, seq LIMIT 1").get(now())) ?? null,
    start(id) {
      return db.prepare("UPDATE publish_jobs SET state = 'running', started_at = ?, attempts = attempts + 1 WHERE id = ? AND state = 'waiting'")
        .run(iso(), id).changes === 1
    },
    /** 没有开始发：放回原来的位置，过一会再试。`limited` 的（核对没做完等）和 `interrupted` 的（发到一半进程没了）各自计次，服务器忙和让路不计。 */
    putBack(id, { reasonCode, reason, delayMs, limited = false, interrupted = false }) {
      db.prepare(`UPDATE publish_jobs SET state = 'waiting', not_before = ?, reason_code = ?, reason = ?, retries = retries + ?, interrupted = interrupted + ?
        WHERE id = ? AND state IN ('running','unclear')`).run(now() + delayMs, reasonCode ?? null, reason ?? null, limited ? 1 : 0, interrupted ? 1 : 0, id)
    },
    unclear(id, { operationId, reasonCode, reason }) {
      db.prepare("UPDATE publish_jobs SET state = 'unclear', operation_id = ?, reason_code = ?, reason = ? WHERE id = ? AND state IN ('running','unclear')")
        .run(operationId ?? null, reasonCode ?? null, reason ?? null, id)
    },
    finish(id, state, { operationId = null, versionName = null, reasonCode = null, reason = null, interrupted = false } = {}) {
      if (!['done', 'stale', 'failed'].includes(state)) throw new Error(`publish queue: cannot finish as ${state}`)
      db.exec('BEGIN IMMEDIATE')
      try {
        const changed = db.prepare(`UPDATE publish_jobs SET state = ?, operation_id = ?, version_name = ?, reason_code = ?, reason = ?, finished_at = ?, interrupted = interrupted + ?
          WHERE id = ? AND state IN ('running','unclear')`).run(state, operationId, versionName, reasonCode, reason, iso(), interrupted ? 1 : 0, id).changes
        // A paper somebody else replaced says nothing about the server: it neither counts nor clears the count.
        if (changed && state !== 'stale') db.prepare('UPDATE publish_queue_state SET failures = CASE WHEN ? THEN failures + 1 ELSE 0 END WHERE id = 1').run(state === 'failed' ? 1 : 0)
        db.exec('COMMIT')
      } catch (error) { db.exec('ROLLBACK'); throw error }
      return get(id)
    },
    /** 上次打开队列以后，最近连着几份卷（被别人换掉的不算）发的时候进程没了。中间有一份顺顺当当发完，就从头数。 */
    interruptedInARow() {
      const ended = db.prepare(`SELECT interrupted FROM publish_jobs WHERE state IN ('done','failed') AND finished_at >=
        (SELECT changed_at FROM publish_queue_state WHERE id = 1) ORDER BY finished_at DESC, seq DESC LIMIT 20`).all()
      const clean = ended.findIndex(row => row.interrupted === 0)
      return clean < 0 ? ended.length : clean
    },
    cancel(id) {
      return db.prepare("UPDATE publish_jobs SET state = 'cancelled', finished_at = ? WHERE id = ? AND state = 'waiting'").run(iso(), id).changes === 1
    },
    followedUp(id) {
      return db.prepare("UPDATE publish_jobs SET followed_up_at = ? WHERE id = ? AND state = 'done' AND followed_up_at IS NULL").run(iso(), id).changes === 1
    },
    pause(by, reason) {
      db.prepare('UPDATE publish_queue_state SET paused = 1, reason = ?, changed_by = ?, changed_at = ? WHERE id = 1').run(reason, by, iso())
    },
    resume(by) {
      db.prepare('UPDATE publish_queue_state SET paused = 0, reason = NULL, changed_by = ?, changed_at = ?, failures = 0 WHERE id = 1').run(by, iso())
    },
    close: () => db.close(),
  }
  store.sheets = changeSheetRows({ db, now, iso, failed, addJob: store.add, jobOf })
  return store
}
