import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { getCurrentCanonicalPublication, recoverInterruptedPaperImportPublish, rollbackPaperImportPublication } from '../paper-import/publisher.mjs'
import { isRollbackBackupName } from '../paper-import/storage.mjs'
import { openPromotionBank } from './promotionBootstrap.mjs'
import { promotionOperationError } from './promotionOperationStore.mjs'
import { acquireReviewCompatibilityLeader, releasePromotionSlot, reservePromotionSlot,
  reviewCompatibilityBusy, reviewCompatibilityLockDiagnostics, rollbackSlotRecord } from './reviewCompatibilityScheduling.mjs'

function readRef(config, paperId, name) {
  const dir = path.join(config.paperAssetsDir, paperId, name)
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isDirectory()) throw new Error('Invalid latest directory')
  const ref = JSON.parse(readFileSync(path.join(dir, 'canonical-paper-publication-ref-v1.json')))
  const { paper } = JSON.parse(readFileSync(path.join(dir, 'paper-asset.json')))
  if (ref.paperId !== paperId || paper.paperId !== paperId || paper.assetVersion !== ref.sourceAssetVersion) {
    throw new Error('Latest asset and publication disagree')
  }
  return ref
}
function matches(ref, version) {
  return ref && version && ref.versionName === version.versionName &&
    ref.sourceAssetVersion === version.sourceAssetVersion && ref.publicationDigest === version.publicationDigest
}

function recordedVersion(db, paperId, versionName) {
  return db.prepare(`SELECT publication_digest AS publicationDigest, source_asset_version AS sourceAssetVersion,
    version_name AS versionName FROM canonical_paper_publications WHERE paper_id = ? AND version_name = ?`).get(paperId, versionName)
}

function evidence(db, config, { paperId, expectedVersion, targetVersion }, { admission = false } = {}) {
  const dir = path.join(config.paperAssetsDir, paperId)
  const json = file => JSON.parse(readFileSync(path.join(dir, file), 'utf8'))
  let current, latest, journal
  try {
    try { journal = json('.latest-swap.json') }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    if (db.prepare('SELECT COUNT(*) AS n FROM canonical_paper_publications WHERE paper_id = ? AND is_current = 1').get(paperId).n !== 1) {
      return { status: 'unknown', journal, reason: 'AMBIGUOUS_CURRENT_PUBLICATION' }
    }
    current = getCurrentCanonicalPublication(db, paperId)
    const target = db.prepare('SELECT * FROM canonical_paper_publications WHERE paper_id = ? AND version_name = ?')
      .get(paperId, targetVersion)
    const nonPublicRole = current?.visibility !== 'public' ? 'CURRENT'
      : target && Object.hasOwn(target, 'visibility') && target.visibility !== 'public' ? 'TARGET' : null
    if (nonPublicRole && !admission) {
      return { status: 'unknown', reason: `ROLLBACK_${nonPublicRole}_NOT_PUBLIC` }
    }
    latest = json('latest/canonical-paper-publication-ref-v1.json')
    const asset = json('latest/paper-asset.json')
    if (current && asset.paper?.paperId === paperId && latest.paperId === paperId && current.versionName === latest.versionName
      && current.publicationDigest === latest.publicationDigest && current.sourceAssetVersion === latest.sourceAssetVersion
      && Number(asset.paper?.assetVersion) === current.sourceAssetVersion) {
      if (current.versionName === expectedVersion && journal === undefined) {
        return { status: 'not_committed', current, latest, journal: null,
          ...(nonPublicRole && { reason: `CANONICAL_PUBLICATION_ROLLBACK_${nonPublicRole}_NOT_PUBLIC` }) }
      }
      if (!nonPublicRole && current.versionName === targetVersion && (journal === undefined ||
        (journal?.schemaVersion === 'paper-import-latest-swap-v1' && journal.operation === 'rollback'
          && journal.phase === 'latest_prepared' && journal.targetVersion === targetVersion && journal.hadLatest === true
          && isRollbackBackupName(journal.previousLatest)
          && matches(readRef(config, paperId, journal.previousLatest), recordedVersion(db, paperId, expectedVersion))))) {
        return { status: 'committed', current, latest, journal: journal ?? null }
      }
    }
  } catch (error) {
    return { status: 'unknown', current, latest, journal, reason: error.code || error.message }
  }
  return { status: 'unknown', current, latest, journal }
}

// The filesystem swap precedes SQLite COMMIT. Verify both sides before storage
// removes the uncommitted latest and renames the journal's backup into place.
function uncommittedSwap(db, config, request, { current, journal }) {
  if (current?.versionName !== request.expectedVersion || journal?.schemaVersion !== 'paper-import-latest-swap-v1'
    || journal.operation !== 'rollback' || journal.phase !== 'latest_prepared' || journal.targetVersion !== request.targetVersion
    || journal.hadLatest !== true || journal.tempVersion != null || (!isRollbackBackupName(journal.previousLatest) && !/^\.latest-prev-[a-f0-9-]+$/u.test(journal.previousLatest))) return false
  const target = recordedVersion(db, request.paperId, request.targetVersion)
  try {
    const previous = readRef(config, request.paperId, journal.previousLatest), latest = readRef(config, request.paperId, 'latest')
    // Recovery itself may have stopped between removing latest and restoring the backup, or just after the rename.
    return Boolean(target && (previous ? matches(previous, current) && (!latest || matches(latest, target)) : matches(latest, current)))
  } catch { return false }
}

export function createPaperRollbackService(config, { canStart, afterPublish }) {
  const busy = () => promotionOperationError('BUSY')
  return {
    rollback(paperId, operationId, input) {
      const { expectedVersion, targetVersion, confirm } = input || {}
      if (confirm !== true || !/^paper-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(paperId)
        || ![expectedVersion, targetVersion].every(v => typeof v === 'string' && /^v[1-9]\d*$/u.test(v))
        || expectedVersion === targetVersion) throw Object.assign(new Error('Invalid or unconfirmed rollback'), { status: 400 })
      const leader = acquireReviewCompatibilityLeader()
      if (!leader) throw busy()
      let db
      try {
        if (reviewCompatibilityBusy() || !canStart()) throw busy()
        db = openPromotionBank(config, { readOnly: false })
        const request = { paperId, expectedVersion, targetVersion }
        const before = evidence(db, config, request, { admission: true })
        if (before.status !== 'not_committed') throw Object.assign(new Error('Rollback precondition failed: check current, latest and journal'), { status: 409 })
        const slot = reservePromotionSlot(leader.lease, { operationId, dbIdentity: config.reviewDbPath,
          releaseIdentity: config.releaseIdentity, rollback: request })
        if (!slot) throw busy()
        let observed = before, failure
        // Record a proven admission refusal without starting the publisher.
        if (!before.reason) {
          try {
            rollbackPaperImportPublication({ db, paperId, paperAssetsDir: config.paperAssetsDir, versionName: targetVersion, expectedVersion })
          } catch (error) { failure = error }
          observed = evidence(db, config, request)
        }
        const result = { ...request, operationId, ...observed,
          ...(failure ? { reason: failure.code || failure.message } : {}) }
        // An exception can follow COMMIT. Invalidate even on ambiguous evidence.
        if (result.status !== 'not_committed') afterPublish()
        result.reservationRetained = result.status === 'unknown' || Boolean(result.journal)
          || (result.status === 'committed' && Boolean(failure))
        if (!result.reservationRetained) {
          if (!releasePromotionSlot(slot.token, result)) throw promotionOperationError('UNKNOWN', operationId)
        }
        return result
      } finally { try { db?.close() } finally { leader.release() } }
    },
    reconcileRollback(slot) {
      const { operationId, rollback: request } = slot
      const leader = acquireReviewCompatibilityLeader({ promotionToken: slot.token })
      if (!leader) return { pending: [operationId] }
      let db
      try {
        const active = rollbackSlotRecord(operationId)
        if (!active?.active || active.record.token !== slot.token || active.record.dbIdentity !== realpathSync(config.reviewDbPath)) {
          return { blocked: 'SLOT_CHANGED', operationId }
        }
        db = openPromotionBank(config, { readOnly: true })
        let observed = evidence(db, config, request)
        if (observed.journal && (observed.status === 'committed' || uncommittedSwap(db, config, request, observed))) {
          recoverInterruptedPaperImportPublish({ db, paperId: request.paperId, paperAssetsDir: config.paperAssetsDir })
          observed = evidence(db, config, request)
        }
        if (observed.status === 'unknown' || observed.journal) return { blocked: 'ROLLBACK_EVIDENCE_AMBIGUOUS', operationId }
        if (observed.status === 'committed') afterPublish()
        const result = { ...request, operationId, ...observed, reservationRetained: false }
        if (!releasePromotionSlot(slot.token, result)) return { blocked: 'SLOT_CHANGED', operationId }
        return { rollback: result }
      } finally { try { db?.close() } finally { leader.release() } }
    },
    rollbackStatus(paperId, operationId) {
      const unknown = { paperId, operationId, status: 'unknown' }
      let db
      try {
        const slot = rollbackSlotRecord(operationId)
        if (slot?.record.rollback?.paperId !== paperId || slot.record.dbIdentity !== realpathSync(config.reviewDbPath)) return unknown
        if (!slot.active) return slot.outcome
        // A live API may still commit. Only a stopped executor permits a final observation.
        if (!['missing', 'dead'].includes(reviewCompatibilityLockDiagnostics().leader.state)) return { ...unknown, reservationRetained: true }
        db = openPromotionBank(config, { readOnly: true })
        return { ...slot.record.rollback, operationId, ...evidence(db, config, slot.record.rollback), reservationRetained: true }
      } catch (error) { return { ...unknown, reason: error.code || error.message } }
      finally { db?.close() }
    },
  }
}
