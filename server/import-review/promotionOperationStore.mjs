import { DatabaseSync } from 'node:sqlite'
import { realpathSync } from 'node:fs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { closedPromotionSlot, inspectPromotionReservation, releasePromotionSlot } from './reviewCompatibilityScheduling.mjs'
import { reviewWriteStarts } from './reviewWriteGate.mjs'

export const PROMOTION_PROTOCOL = 1
export function promotionOperationError(reasonCode, operationId = null) {
  return Object.assign(new Error(reasonCode === 'BUSY'
    ? '发布计算槽位正忙，请核实当前操作后重试。'
    : '发布结果待核实，请保留 operationId，不要重复发布。'), {
    code: `IMPORT_REVIEW_PROMOTION_${reasonCode}`, reasonCode, operationId,
    status: 409, retryable: reasonCode === 'BUSY',
  })
}
export function ensurePromotionOperationShape(db) {
  // An already initialized store must remain read-only during another writer.
  // All three objects are committed together by the migration below.
  if (db.prepare(`SELECT COUNT(*) n FROM sqlite_schema WHERE
    (type = 'table' AND name = 'import_review_promotion_operations') OR
    (type = 'index' AND name IN ('idx_review_promotion_unresolved', 'idx_review_promotion_request'))`)
    .get().n === 3) return
  // Additive, atomic and idempotent; never infer completion for legacy rows.
  try { db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS import_review_promotion_operations (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL REFERENCES import_review_papers(paper_id),
      revision_id TEXT NOT NULL REFERENCES import_review_revisions(id),
      mode TEXT NOT NULL CHECK(mode IN ('ship','retry_ship','owner_publish','scoped')),
      actor TEXT NOT NULL CHECK(length(actor) BETWEEN 1 AND 200),
      request_id TEXT REFERENCES import_review_publication_requests(id),
      expected_json TEXT NOT NULL CHECK(length(CAST(expected_json AS BLOB)) <= 20000),
      request_digest TEXT NOT NULL,
      promotion_id TEXT REFERENCES import_review_promotions(id),
      state TEXT NOT NULL CHECK(state IN ('reserved','running','unknown','completed','rejected')),
      launch_nonce_hash TEXT NOT NULL,
      host_slot_token TEXT NOT NULL,
      owner_boot_id TEXT NOT NULL, owner_pid INTEGER NOT NULL, owner_start_id TEXT NOT NULL,
      supervisor_pid INTEGER, supervisor_start_id TEXT,
      worker_pid INTEGER, worker_start_id TEXT, process_group_id INTEGER,
      release_identity TEXT NOT NULL,
      created_at TEXT NOT NULL, started_at TEXT, deadline_at TEXT NOT NULL, finished_at TEXT,
      outcome_json TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_review_promotion_unresolved
      ON import_review_promotion_operations((1))
      WHERE state IN ('reserved','running','unknown');
    CREATE INDEX IF NOT EXISTS idx_review_promotion_request
      ON import_review_promotion_operations(request_digest, created_at DESC);
    COMMIT;`) } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}
export function promotionRequestDigest(mode, actor, expected) {
  return digestJson({ mode, actor, expected })
}
export function readPromotionOperation(db, id) {
  const row = db.prepare('SELECT * FROM import_review_promotion_operations WHERE id = ?').get(id)
  return row ? { ...row, expected: JSON.parse(row.expected_json),
    outcome: row.outcome_json ? JSON.parse(row.outcome_json) : null } : null
}
export function samePublicPromotion(left, right) {
  return left?.expected?.intent === 'promote_public' && right?.expected?.intent === 'promote_public'
    && left.paper_id === right.paper_id && left.revision_id === right.revision_id
    && digestJson(left.expected) === digestJson(right.expected)
}

function verifiedHandoff(previous, next) {
  return samePublicPromotion(previous, next) && next.mode === 'retry_ship'
    && previous.state === 'rejected' && previous.outcome?.reasonCode === 'EXPLICIT_RECOVERY_HANDOFF'
    && previous.outcome.nextOperationId === next.id && previous.host_slot_token === next.host_slot_token
    && (previous.promotion_id === null || previous.promotion_id === next.expected.sourcePromotionId)
    && (next.promotion_id === null || next.promotion_id === next.expected.sourcePromotionId)
    && previous.request_digest === promotionRequestDigest(previous.mode, previous.actor, previous.expected)
    && next.request_digest === promotionRequestDigest(next.mode, next.actor, next.expected)
}

export function publicPromotionAncestors(db, row) {
  if (row?.expected?.intent !== 'promote_public'
    || row.request_digest !== promotionRequestDigest(row.mode, row.actor, row.expected)) {
    throw promotionOperationError('UNKNOWN', row?.id)
  }
  const ids = [row.id]
  while (row.mode === 'retry_ship') {
    const prior = db.prepare(`SELECT id FROM import_review_promotion_operations
      WHERE host_slot_token=? AND state='rejected' AND json_extract(outcome_json,'$.nextOperationId')=?`)
      .all(row.host_slot_token, row.id)
    const previous = prior.length === 1 ? readPromotionOperation(db, prior[0].id) : null
    if (!verifiedHandoff(previous, row) || ids.includes(previous.id)) throw promotionOperationError('UNKNOWN', ids[0])
    ids.push(previous.id)
    row = previous
  }
  if (row.mode !== 'owner_publish') throw promotionOperationError('UNKNOWN', ids[0])
  return ids
}

export function matchesPublicPromotionSource(promotion, expected) {
  return promotion?.state === 'published' && promotion.targetVisibility === 'staff'
    && promotion.promotionId === expected.sourcePromotionId
    && ['approvalId', 'revisionId', 'bundleDigest', 'versionName', 'assetVersion', 'canonicalPublicationDigest']
      .every(key => promotion[key] === expected[key])
}

export function publicPromotionGuardId(operationId) {
  return `promote-guard-${operationId}`
}

export function matchesPublicPromotionGuard(guard, row) {
  return guard?.id === publicPromotionGuardId(row.id) && row.promotion_id === row.expected.sourcePromotionId
    && guard.revision_id === row.revision_id && guard.approval_id === row.expected.approvalId
    && guard.acquired_by === row.actor
}

export function publicPromotionOutcome(row) {
  return { status: 'published', promotion: {
    ...row.expected, promotionId: row.id, paperId: row.paper_id, state: 'published',
  } }
}
function executableOperation(row) {
  return row && (row.state === 'reserved' || (row.state === 'unknown'
    && ['API_IPC_LOST', 'HTTP_WAIT_TIMEOUT'].includes(row.outcome?.reasonCode)))
    && row.request_digest === promotionRequestDigest(row.mode, row.actor, row.expected)
}
export function operationForExecution(db, context, paperId, actor) {
  if (!context) return null
  const row = readPromotionOperation(db, context.id)
  if (!executableOperation(row) || !row.started_at || row.promotion_id
    || row.worker_pid !== process.pid || row.launch_nonce_hash !== sha256(context.nonce)
    || row.paper_id !== paperId || row.actor !== actor) throw promotionOperationError('UNKNOWN', context.id)
  return row
}
// Called only inside the SAME transaction as begin/consume. The operation is
// audit identity; content capabilities still come from the existing store.
export function linkPromotionOperation(db, context, promotion) {
  if (!context) return
  const row = readPromotionOperation(db, context.id)
  if (!executableOperation(row) || !row.started_at || row.promotion_id
    || row.worker_pid !== process.pid || row.launch_nonce_hash !== sha256(context.nonce)
    || row.paper_id !== promotion.paperId || row.revision_id !== promotion.revisionId
    || (row.expected.intent === 'promote_public'
      ? !matchesPublicPromotionSource(promotion, row.expected)
      : (row.expected.targetVisibility ?? 'public') !== promotion.targetVisibility)) {
    throw promotionOperationError('UNKNOWN', context.id)
  }
  const changed = db.prepare(`UPDATE import_review_promotion_operations
    SET promotion_id = ?, state = CASE WHEN state='unknown' THEN 'unknown' ELSE 'running' END
    WHERE id = ? AND state IN ('reserved','unknown') AND promotion_id IS NULL`)
    .run(promotion.promotionId, context.id)
  if (changed.changes !== 1) throw promotionOperationError('UNKNOWN', context.id)
}

export function createPromotionOperationStore({ dbPath, busyTimeoutMs = 0 }) {
  function withDb(write, callback) {
    if (write) reviewWriteStarts('promotion operation')
    const db = new DatabaseSync(dbPath, { readOnly: !write })
    try {
      db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=${busyTimeoutMs}`)
      return callback(db)
    } catch (error) {
      if (error.errcode === 5 || error.code === 'SQLITE_BUSY'
        || /database is locked|database is busy/.test(error.message)) throw promotionOperationError('BUSY')
      throw error
    } finally { db.close() }
  }
  return {
    legacyPublishing() {
      return withDb(false, db => !!db.prepare("SELECT 1 FROM import_review_promotions WHERE state='publishing' LIMIT 1").get())
    },
    get(id) { return withDb(false, db => readPromotionOperation(db, id)) },
    latestForRevision(paperId, revisionId) {
      return withDb(false, db => {
        const row = db.prepare(`SELECT id FROM import_review_promotion_operations
          WHERE paper_id = ? AND revision_id = ? ORDER BY rowid DESC LIMIT 1`).get(paperId, revisionId)
        return row ? readPromotionOperation(db, row.id) : null
      })
    },
    findStaffPublication(promotion) {
      return withDb(false, db => {
        const rows = db.prepare(`SELECT id FROM import_review_promotion_operations
          WHERE promotion_id=? AND paper_id=? AND revision_id=? AND state!='rejected'
            AND json_extract(expected_json,'$.targetVisibility')='staff'
            AND json_extract(expected_json,'$.intent') IN ('publish','retry_ship')
          LIMIT 2`).all(promotion.promotionId, promotion.paperId, promotion.revisionId)
        return rows.length === 1 ? readPromotionOperation(db, rows[0].id) : null
      })
    },
    publicPromotionAncestors(id) {
      return withDb(false, db => publicPromotionAncestors(db, readPromotionOperation(db, id)))
    },
    assertPublicPromotionRecoveryGuard(row, ancestors) {
      return withDb(false, db => {
        const guard = db.prepare('SELECT * FROM import_review_shipping_guards WHERE paper_id=?').get(row.paper_id)
        const lineage = ancestors.map(id => readPromotionOperation(db, id))
        if ((guard || lineage.some(prior => prior.promotion_id))
          && !lineage.some(prior => matchesPublicPromotionGuard(guard, prior))) {
          throw promotionOperationError('UNKNOWN', row.id)
        }
      })
    },
    publicPromotionSuccessor(id) {
      return withDb(false, db => {
        let row = readPromotionOperation(db, id)
        const seen = new Set()
        while (row?.outcome?.reasonCode === 'EXPLICIT_RECOVERY_HANDOFF') {
          const next = readPromotionOperation(db, row.outcome.nextOperationId)
          if (!verifiedHandoff(row, next) || seen.has(next.id)) throw promotionOperationError('UNKNOWN', id)
          seen.add(row.id)
          row = next
        }
        return row
      })
    },
    // Whether this exact staff version was once promoted public (spec S7 withdrawal audit).
    completedPublicPromotionOf(paperId, versionName, digest) {
      return withDb(false, db => Boolean(db.prepare(`SELECT 1 FROM import_review_promotion_operations
        WHERE paper_id=? AND state='completed' AND json_extract(expected_json,'$.intent')='promote_public'
          AND json_extract(expected_json,'$.versionName')=? AND json_extract(expected_json,'$.canonicalPublicationDigest')=?
        LIMIT 1`).get(paperId, versionName, digest)))
    },
    findPublicPromotion(paperId, expected) {
      return withDb(false, db => {
        const rows = db.prepare(`SELECT id FROM import_review_promotion_operations
          WHERE paper_id=? AND revision_id=? AND json_extract(expected_json,'$.intent')='promote_public'
            AND (state!='rejected' OR json_extract(outcome_json,'$.reasonCode')='EXPLICIT_RECOVERY_HANDOFF')
          ORDER BY rowid DESC`).all(paperId, expected.revisionId)
        return rows.map(({ id }) => readPromotionOperation(db, id))
          .find(row => samePublicPromotion(row, { paper_id: paperId, revision_id: expected.revisionId, expected })) || null
      })
    },
    rejectUnbegun(snapshot) {
      if (snapshot.promotion_id || !['reserved', 'unknown'].includes(snapshot.state)) return false
      return withDb(true, db => db.prepare(`UPDATE import_review_promotion_operations
        SET state='rejected',finished_at=?,outcome_json=?
        WHERE id=? AND state=? AND promotion_id IS NULL AND started_at IS ?
          AND supervisor_pid IS ? AND worker_pid IS ? AND host_slot_token=?
          AND launch_nonce_hash=? AND request_digest=?`)
        .run(new Date().toISOString(), JSON.stringify({
          reasonCode: 'NOT_BEGUN', error: '发布未开始，可重新发起。', status: 409,
        }), snapshot.id, snapshot.state, snapshot.started_at, snapshot.supervisor_pid,
        snapshot.worker_pid, snapshot.host_slot_token, snapshot.launch_nonce_hash,
        snapshot.request_digest).changes === 1)
    },
    unresolved() { return withDb(false, db => db.prepare(`SELECT id FROM import_review_promotion_operations
      WHERE state IN ('reserved','running','unknown')`).all().map(row => readPromotionOperation(db, row.id))) },
    find(mode, actor, expected) {
      return withDb(false, db => {
        const { targetVisibility, ...legacyExpected } = expected
        const digest = promotionRequestDigest(mode, actor, expected)
        const legacyDigest = targetVisibility === 'public' ? promotionRequestDigest(mode, actor, legacyExpected) : digest
        const row = db.prepare(`SELECT id FROM import_review_promotion_operations
          WHERE request_digest IN (?, ?) ORDER BY created_at DESC LIMIT 1`).get(digest, legacyDigest)
        return row ? readPromotionOperation(db, row.id) : null
      })
    },
    reserve(input) {
      return withDb(true, db => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const unresolved = db.prepare(`SELECT id FROM import_review_promotion_operations
            WHERE state IN ('reserved','running','unknown')`).get()
          if (input.replacesOperationId && !unresolved) throw promotionOperationError('UNKNOWN', input.replacesOperationId)
          if (unresolved) {
            const previous = readPromotionOperation(db, unresolved.id)
            const isPublicPromotion = input.expected.intent === 'promote_public'
            if (input.mode !== 'retry_ship' || previous.id !== input.replacesOperationId
              || previous.state !== 'unknown'
              || (isPublicPromotion
                ? !samePublicPromotion(previous, { paper_id: input.paperId, revision_id: input.revisionId, expected: input.expected })
                  || (previous.promotion_id !== null && previous.promotion_id !== input.expected.sourcePromotionId)
                : previous.expected.intent === 'promote_public' || previous.promotion_id !== input.legacyPromotionId)
              || previous.paper_id !== input.paperId || previous.revision_id !== input.revisionId
              || previous.host_slot_token !== input.slotToken
              || (previous.expected.targetVisibility ?? 'public') !== (input.expected.targetVisibility ?? 'public')) {
              throw promotionOperationError('BUSY', unresolved.id)
            }
            db.prepare(`UPDATE import_review_promotion_operations SET state='rejected',finished_at=?,outcome_json=?
              WHERE id=? AND state='unknown'`).run(new Date().toISOString(),
              JSON.stringify({ reasonCode: 'EXPLICIT_RECOVERY_HANDOFF', promotionId: previous.promotion_id,
                nextOperationId: input.id, previousOutcome: previous.outcome }), previous.id)
          }
          // Old publishing rows must be explicitly reconciled, never hidden by
          // the new empty operation table. Exact retry retains their target.
          const legacy = db.prepare("SELECT id FROM import_review_promotions WHERE state = 'publishing'").all()
          if (legacy.length && !(input.mode === 'retry_ship' && legacy.length === 1
            && legacy[0].id === input.legacyPromotionId)) throw promotionOperationError('BUSY')
          db.prepare(`INSERT INTO import_review_promotion_operations
            (id,paper_id,revision_id,mode,actor,request_id,expected_json,request_digest,
             state,launch_nonce_hash,host_slot_token,owner_boot_id,owner_pid,owner_start_id,
             release_identity,created_at,deadline_at)
            VALUES (?,?,?,?,?,?,?,?,'reserved',?,?,?,?,?,?,?,?)`)
            .run(input.id, input.paperId, input.revisionId, input.mode, input.actor,
              input.requestId || null, JSON.stringify(input.expected),
              promotionRequestDigest(input.mode, input.actor, input.expected), sha256(input.nonce),
              input.slotToken, input.owner.bootId, input.owner.pid, input.owner.startId,
              input.releaseIdentity, new Date().toISOString(), input.deadlineAt)
          db.exec('COMMIT')
          return readPromotionOperation(db, input.id)
        } catch (error) { db.exec('ROLLBACK'); throw error }
      })
    },
    registerSupervisor(id, nonce, identity) {
      return withDb(true, db => {
        const result = db.prepare(`UPDATE import_review_promotion_operations
          SET supervisor_pid=?, supervisor_start_id=?
          WHERE id=? AND state='reserved' AND launch_nonce_hash=? AND supervisor_pid IS NULL`)
          .run(identity.pid, identity.startId, id, sha256(nonce))
        if (result.changes !== 1) throw promotionOperationError('UNKNOWN', id)
      })
    },
    registerWorker(id, nonce, identity) {
      return withDb(true, db => {
        const result = db.prepare(`UPDATE import_review_promotion_operations
          SET worker_pid=?, worker_start_id=?, process_group_id=?
          WHERE id=? AND state='reserved' AND launch_nonce_hash=? AND worker_pid IS NULL`)
          .run(identity.pid, identity.startId, identity.pid, id, sha256(nonce))
        if (result.changes !== 1) throw promotionOperationError('UNKNOWN', id)
      })
    },
    claim(id, nonce, releaseIdentity) {
      return withDb(true, db => {
        if (!executableOperation(readPromotionOperation(db, id))) throw promotionOperationError('UNKNOWN', id)
        const result = db.prepare(`UPDATE import_review_promotion_operations SET started_at=?
          WHERE id=? AND state IN ('reserved','unknown') AND launch_nonce_hash=? AND release_identity=?
          AND started_at IS NULL AND worker_pid=? AND deadline_at > ?`)
          .run(new Date().toISOString(), id, sha256(nonce), releaseIdentity, process.pid, new Date().toISOString())
        if (result.changes !== 1) throw promotionOperationError('UNKNOWN', id)
        return readPromotionOperation(db, id)
      })
    },
    unknown(id, reasonCode, executionError = null) {
      return withDb(true, db => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const current = readPromotionOperation(db, id)
          // Serialize with acknowledge: no stale API/SUP callback can reopen
          // a terminal row whose exact reservation was durably closed.
          if (current?.state !== 'completed'
            || !closedPromotionSlot(current.host_slot_token, id, realpathSync(dbPath))) {
            db.prepare(`UPDATE import_review_promotion_operations SET state='unknown',outcome_json=?,finished_at=NULL
              WHERE id=? AND state NOT IN ('rejected','unknown')`).run(JSON.stringify({ reasonCode }), id)
            if (executionError) db.prepare(`UPDATE import_review_promotion_operations
              SET outcome_json=json_set(outcome_json,'$.executionError',?) WHERE id=? AND state='unknown'`)
              .run(String(executionError).slice(0, 1000), id)
          }
          db.exec('COMMIT')
        } catch (error) {
          if (db.isTransaction) db.exec('ROLLBACK')
          throw error
        }
      })
    },
    finish(id, state, outcome, { reconciled = false } = {}) {
      if (!['completed', 'rejected'].includes(state) || Buffer.byteLength(JSON.stringify(outcome)) > 16_384) {
        throw new Error('Invalid promotion outcome')
      }
      return withDb(true, db => {
        const result = db.prepare(`UPDATE import_review_promotion_operations SET state=?,outcome_json=?,finished_at=?
          WHERE id=? AND state IN (${reconciled ? "'unknown','reserved','running'" : "'reserved','running'"})`)
          .run(state, JSON.stringify(outcome), new Date().toISOString(), id)
        if (result.changes !== 1) throw promotionOperationError('UNKNOWN', id)
      })
    },
    finishPublicPromotion(id, outcome, { inspected = false } = {}) {
      return withDb(true, db => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const row = readPromotionOperation(db, id)
          if (row.expected.intent !== 'promote_public'
            || JSON.stringify(publicPromotionOutcome(row)) !== JSON.stringify(outcome)) {
            throw promotionOperationError('UNKNOWN', id)
          }
          const guard = db.prepare('SELECT id FROM import_review_shipping_guards WHERE paper_id=?').get(row.paper_id)
          const changed = db.prepare(`UPDATE import_review_promotion_operations
            SET state='completed',outcome_json=?,finished_at=?
            WHERE id=? AND state IN ('running','unknown') AND promotion_id=?`)
            .run(JSON.stringify(outcome), new Date().toISOString(), id, row.expected.sourcePromotionId)
          const removed = db.prepare(`DELETE FROM import_review_shipping_guards
            WHERE id=? AND paper_id=? AND revision_id=? AND approval_id=? AND acquired_by=?`)
            .run(publicPromotionGuardId(id), row.paper_id, row.revision_id, row.expected.approvalId, row.actor)
          if (changed.changes !== 1 || (removed.changes !== 1 && !(inspected && !guard))) {
            throw promotionOperationError('UNKNOWN', id)
          }
          db.exec('COMMIT')
        } catch (error) { db.exec('ROLLBACK'); throw error }
      })
    },
    acknowledge(id, outcome) {
      return withDb(true, db => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const current = readPromotionOperation(db, id)
          if (['completed', 'rejected'].includes(current?.state)
            && JSON.stringify(current.outcome) === JSON.stringify(outcome)) {
            // Hold the same writer lock as unknown across rename + fsync.
            // The slot cannot close between another process's check/update.
            if (current.expected.intent === 'promote_public') {
              const slot = inspectPromotionReservation()
              if (slot.state !== 'reserved' || slot.operationId !== id || slot.token !== current.host_slot_token
                || slot.dbIdentity !== realpathSync(dbPath)) throw promotionOperationError('UNKNOWN', id)
            }
            releasePromotionSlot(current.host_slot_token)
          }
          db.exec('COMMIT')
        } catch (error) {
          if (db.isTransaction) db.exec('ROLLBACK')
          throw error
        }
      })
    },
  }
}
