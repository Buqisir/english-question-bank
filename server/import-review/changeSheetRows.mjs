// 改动单的任务表（BUB-767），和发布队列同一个小库。一张单备好以后变成一件普通的发布任务。
// 同一张单（按文件内容认）只有一行：重复交回的是同一行，不会做两遍。
import { randomUUID } from 'node:crypto'

// waiting 等着备；building 正在备；ready 备好并排进了发布；returned 整张没套上，原因写给交单的人；
// failed 服务器自己没做成；cancelled 撤下。
export function ensureChangeSheetShape(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS change_sheets (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      sheet_digest TEXT NOT NULL UNIQUE,
      batch TEXT NOT NULL,
      paper_id TEXT NOT NULL,
      asked_revision_id TEXT NOT NULL,
      actor TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('waiting','building','ready','returned','failed','cancelled')),
      step TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      faults INTEGER NOT NULL DEFAULT 0,
      interrupted INTEGER NOT NULL DEFAULT 0,
      not_before INTEGER NOT NULL DEFAULT 0,
      base_revision_id TEXT,
      bundle_digest TEXT,
      revision_id TEXT,
      job_id TEXT,
      items_json TEXT,
      reason_code TEXT,
      reason TEXT,
      build_ms INTEGER,
      peak_mb INTEGER,
      created_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_change_sheets_building ON change_sheets((1)) WHERE state = 'building';`)
}

const sheetOf = row => row && {
  id: row.id, seq: row.seq, sheetDigest: row.sheet_digest, batch: row.batch, paperId: row.paper_id, askedRevisionId: row.asked_revision_id,
  actor: row.actor, state: row.state, step: row.step, attempts: row.attempts, faults: row.faults, interrupted: row.interrupted,
  baseRevisionId: row.base_revision_id, bundleDigest: row.bundle_digest, revisionId: row.revision_id, jobId: row.job_id,
  ...(row.items_json ? JSON.parse(row.items_json) : { applied: [], returned: [], pdfBehind: false }),
  reasonCode: row.reason_code, reason: row.reason, buildMs: row.build_ms, peakMb: row.peak_mb,
  createdAt: row.created_at, startedAt: row.started_at, finishedAt: row.finished_at,
}

/** `addJob` 把备好的一版排进发布，和 `jobOf` 都来自发布任务表；`failed()` 给「连着几份没做成」加一。 */
export function changeSheetRows({ db, now, iso, failed, addJob, jobOf }) {
  const one = (where, ...values) => sheetOf(db.prepare(`SELECT * FROM change_sheets WHERE ${where}`).get(...values)) ?? null
  const get = id => one('id = ?', id)
  const jobFor = sheet => sheet?.jobId ? jobOf(db.prepare('SELECT * FROM publish_jobs WHERE id = ?').get(sheet.jobId)) ?? null : null
  const end = (id, state, { reasonCode = null, reason = null, applied, returned, buildMs = null, peakMb = null }) => db.prepare(`UPDATE change_sheets
    SET state = ?, step = NULL, reason_code = ?, reason = ?, items_json = COALESCE(?, items_json), build_ms = ?, peak_mb = ?, finished_at = ? WHERE id = ? AND state = 'building'`)
    .run(state, reasonCode, reason, applied ? JSON.stringify({ applied, returned, pdfBehind: false }) : null, buildMs, peakMb, iso(), id).changes === 1
  function both(work) {
    db.exec('BEGIN IMMEDIATE')
    try { const result = work(); db.exec('COMMIT'); return result } catch (error) { db.exec('ROLLBACK'); throw error }
  }

  return {
    get,
    withJob: sheet => sheet && { ...sheet, job: jobFor(sheet) },
    list: ({ batch = null, limit = 200 } = {}) => db.prepare('SELECT * FROM change_sheets WHERE (?1 IS NULL OR batch = ?1) ORDER BY seq DESC LIMIT ?2')
      .all(batch, limit).map(sheetOf).map(sheet => ({ ...sheet, job: jobFor(sheet) })),
    counts: () => Object.fromEntries(db.prepare('SELECT state, COUNT(*) n FROM change_sheets GROUP BY state').all().map(row => [row.state, row.n])),
    /** 排着的、正在做的、已经发成的，再交一次还是原来那行。退回、没做成、撤下，或备好后没发成的，再交一次就重新排，内容摘要留着好找到上次做到哪。 */
    add({ sheetDigest, batch, paperId, askedRevisionId, actor }) {
      return both(() => {
        const old = one('sheet_digest = ?', sheetDigest)
        const again = old && (['returned', 'failed', 'cancelled'].includes(old.state) || (old.state === 'ready' && ['failed', 'stale', 'cancelled'].includes(jobFor(old)?.state)))
        if (old && !again) return { added: false, sheet: old }
        if (old) db.prepare(`UPDATE change_sheets SET state = 'waiting', batch = ?, actor = ?, created_at = ?, attempts = 0, faults = 0, interrupted = 0, not_before = 0,
          job_id = NULL, revision_id = NULL, reason_code = NULL, reason = NULL, started_at = NULL, finished_at = NULL WHERE id = ?`).run(batch, actor, iso(), old.id)
        else db.prepare("INSERT INTO change_sheets (id, sheet_digest, batch, paper_id, asked_revision_id, actor, state, created_at) VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?)")
          .run(randomUUID(), sheetDigest, batch, paperId, askedRevisionId, actor, iso())
        return { added: true, sheet: one('sheet_digest = ?', sheetDigest) }
      })
    },
    /** 盘上的单子和附件还要用的那几张。 */
    open: () => db.prepare("SELECT * FROM change_sheets WHERE state IN ('waiting','building')").all().map(sheetOf),
    isOpen: digest => ['waiting', 'building'].includes(one('sheet_digest = ?', digest)?.state),
    building: () => one("state = 'building'"),
    /** 同一份卷还有一版排着没发完，就先等它：底稿要用发完以后的那一版。 */
    next: () => one(`state = 'waiting' AND not_before <= ? AND NOT EXISTS (SELECT 1 FROM publish_jobs j
      WHERE j.target_kind = 'paper' AND j.target_id = change_sheets.paper_id AND j.state IN ('waiting','running','unclear')) ORDER BY created_at, seq LIMIT 1`, now()),
    start: id => db.prepare("UPDATE change_sheets SET state = 'building', step = 'base', started_at = ?, attempts = attempts + 1 WHERE id = ? AND state = 'waiting'")
      .run(iso(), id).changes === 1,
    step: (id, step) => { db.prepare("UPDATE change_sheets SET step = ? WHERE id = ? AND state = 'building'").run(step, id) },
    /** 登记上传之前先记下内容摘要：中途断了，凭它找到登记了一半的那一版。 */
    built: (id, { baseRevisionId, bundleDigest, applied, returned, pdfBehind, peakMb }) => {
      db.prepare("UPDATE change_sheets SET step = 'install', base_revision_id = ?, bundle_digest = ?, items_json = ?, peak_mb = ? WHERE id = ? AND state = 'building'")
        .run(baseRevisionId, bundleDigest, JSON.stringify({ applied, returned, pdfBehind }), peakMb, id)
    },
    forgetBuilt: id => { db.prepare('UPDATE change_sheets SET bundle_digest = NULL, items_json = NULL WHERE id = ?').run(id) },
    putBack(id, { reasonCode = null, reason = null, delayMs, interrupted = false, fault = false }) {
      db.prepare(`UPDATE change_sheets SET state = 'waiting', step = NULL, not_before = ?, reason_code = ?, reason = ?, interrupted = interrupted + ?, faults = faults + ?
        WHERE id = ? AND state = 'building'`).run(now() + delayMs, reasonCode, reason, interrupted ? 1 : 0, fault ? 1 : 0, id)
    },
    /** 备好的一版排进发布，和「这张单备好了」一起写：不会备好了却没排，也不会排两次。排在这张单交来的位置。 */
    ready: (id, { revisionId, bundleDigest, buildMs }) => both(() => {
      const sheet = get(id)
      const { conflict, job } = addJob({ batch: sheet.batch, target: { kind: 'paper', id: sheet.paperId }, revisionId, bundleDigest, actor: sheet.actor, createdAt: sheet.createdAt })
      if (conflict) return null
      db.prepare("UPDATE change_sheets SET state = 'ready', step = NULL, revision_id = ?, bundle_digest = ?, job_id = ?, build_ms = ?, reason_code = NULL, reason = NULL, finished_at = ? WHERE id = ? AND state = 'building'")
        .run(revisionId, bundleDigest, job.id, buildMs, iso(), id)
      return job
    }),
    returned: (id, detail) => end(id, 'returned', detail),
    failed: (id, detail) => both(() => { if (end(id, 'failed', detail)) failed() }),
    cancel: id => db.prepare("UPDATE change_sheets SET state = 'cancelled', finished_at = ? WHERE id = ? AND state = 'waiting'").run(iso(), id).changes === 1,
  }
}
