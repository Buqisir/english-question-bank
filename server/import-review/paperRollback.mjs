import { isDeepStrictEqual } from 'node:util'
import { closeSync, constants, fsyncSync, lstatSync, openSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { getCurrentCanonicalPublication, recoverInterruptedPaperImportPublish, rollbackPaperImportPublication } from '../paper-import/publisher.mjs'
import { isRollbackBackupName, observeLatestSwapJournal, proveRollbackTree, readLatestSwapJournal } from '../paper-import/storage.mjs'
import { isPromotionBootstrapConfig, openPromotionBank } from './promotionBootstrap.mjs'
import { assertNoOwnershipJournal, observePublicationJson, withPublicationJournalLock } from '../paper-canonical/groupOwnershipAssets.mjs'
import { promotionOperationError } from './promotionOperationStore.mjs'
import { acquireReviewCompatibilityLeader, bindRollbackReservation, releaseRollbackSlot, reservePromotionSlot,
  observeRollbackWitness, reviewCompatibilityBusy, reviewCompatibilityLockDiagnostics, rollbackSlotRecord } from './reviewCompatibilityScheduling.mjs'

function readRef(config, paperId, name) {
  const dir = path.join(config.paperAssetsDir, paperId, name)
  const stat = lstatSync(dir, { bigint: true, throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isDirectory()) throw new Error('Invalid latest directory')
  const ref = observePublicationJson(path.join(dir, 'canonical-paper-publication-ref-v1.json'))
  const asset = observePublicationJson(path.join(dir, 'paper-asset.json'))
  const paper = asset.value?.paper
  const current = lstatSync(dir, { bigint: true, throwIfNoEntry: false })
  if (!current?.isDirectory() || current.dev !== stat.dev || current.ino !== stat.ino
    || ref.value?.paperId !== paperId || paper?.paperId !== paperId || paper.assetVersion !== ref.value.sourceAssetVersion) {
    throw new Error('Latest asset and publication disagree')
  }
  ref.assertUnchanged()
  asset.assertUnchanged()
  return ref.value
}
function matches(ref, version) {
  return ref && version && ref.paperId === version.paperId && ref.versionName === version.versionName &&
    ref.sourceAssetVersion === version.sourceAssetVersion && ref.publicationDigest === version.publicationDigest
}

function recordedVersion(db, paperId, versionName) {
  const row = db.prepare('SELECT * FROM canonical_paper_publications WHERE paper_id = ? AND version_name = ?')
    .get(paperId, versionName)
  return row && {
    paperId: row.paper_id, versionName: row.version_name, sourceAssetVersion: row.source_asset_version,
    publicationDigest: row.publication_digest, visibility: Object.hasOwn(row, 'visibility') ? row.visibility : 'public',
  }
}

function evidence(db, config, { paperId, expectedVersion, targetVersion }, { admission = false, observation = null } = {}) {
  let current, latest, journal
  try {
    journal = observation ? observation.journal : readLatestSwapJournal(config.paperAssetsDir, paperId)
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
    latest = readRef(config, paperId, 'latest')
    if (matches(latest, current)) {
      if (current.versionName === expectedVersion && journal === null) {
        return { status: 'not_committed', current, latest, journal: null,
          ...(nonPublicRole && { reason: `CANONICAL_PUBLICATION_ROLLBACK_${nonPublicRole}_NOT_PUBLIC` }) }
      }
      if (!nonPublicRole && current.versionName === targetVersion && (journal === null ||
        (journal?.schemaVersion === 'paper-import-latest-swap-v1' && journal.operation === 'rollback'
          && journal.phase === 'latest_prepared' && journal.targetVersion === targetVersion && journal.hadLatest === true
          && isRollbackBackupName(journal.previousLatest)
          && (observation || matches(readRef(config, paperId, journal.previousLatest), recordedVersion(db, paperId, expectedVersion)))))) {
        return { status: 'committed', current, latest, journal: journal ?? null }
      }
    }
  } catch (error) {
    return { status: 'unknown', current, latest, journal, reason: error.code || error.message }
  }
  return { status: 'unknown', current, latest, journal }
}

function recoveryEvidence(db, config, request, suppliedObservation) {
  const { paperId, expectedVersion, targetVersion } = request
  try {
    const observation = suppliedObservation ?? observeLatestSwapJournal(config.paperAssetsDir, paperId)
    const observed = evidence(db, config, request, { observation })
    const { current, journal } = observed
    if (!journal || !current) {
      observation.assertUnchanged()
      return observed
    }
    if (journal.operation !== 'rollback' || journal.phase !== 'latest_prepared'
      || journal.targetVersion !== targetVersion || journal.hadLatest !== true) return observed

    const paperDir = path.join(config.paperAssetsDir, paperId)
    let relative
    let expected
    if (observed.status === 'committed') {
      relative = journal.previousLatest
      expected = recordedVersion(db, paperId, expectedVersion)
    } else if (current.versionName === expectedVersion && current.visibility === 'public') {
      const target = recordedVersion(db, paperId, targetVersion)
      if (!target) return observed
      const backup = lstatSync(path.join(paperDir, journal.previousLatest), { throwIfNoEntry: false })
      // Recovery can have stopped just after putting the original tree back.
      if (backup) {
        const latest = readRef(config, paperId, 'latest')
        if (latest && !matches(latest, target)) return observed
      }
      relative = backup ? journal.previousLatest : 'latest'
      expected = current
    } else return observed
    if (!expected) return observed
    const { tree, assertUnchanged } = proveRollbackTree(paperDir, relative, paperId, { backupName: journal.previousLatest, baseline: journal.rollbackTree })
    if (!matches(tree.ref, expected)) return { ...observed, status: 'unknown' }
    const proven = { ...observed, tree, journalIdentity: observation.identity }
    if (suppliedObservation) return { ...proven, assertUnchanged }
    assertUnchanged()
    observation.assertUnchanged()
    return proven
  } catch (error) {
    return { status: 'unknown', reason: error.code || error.message }
  }
}

function retainedTreeChanged(cause) {
  return Object.assign(new Error('Rollback evidence changed', { cause }), {
    code: 'ROLLBACK_EVIDENCE_AMBIGUOUS',
  })
}

function proofFromWitness(config, request, witness) {
  const { value } = witness
  try {
    const proof = proveRollbackTree(path.join(config.paperAssetsDir, request.paperId), value.relativePath, request.paperId, {
      baseline: { rootIdentity: value.rootIdentity, digest: value.treeDigest, metadataDigest: value.metadataDigest, ref: value.retainedRef },
    })
    witness.assertUnchanged()
    return { witness, assertUnchanged: proof.assertUnchanged }
  } catch (cause) { throw retainedTreeChanged(cause) }
}

function closeRollbackReservation(db, config, request, authority, outcome, retained, { preflight = false, syncBankDirectory = false } = {}) {
  const { paperId, expectedVersion, targetVersion } = request
  let initialAbsence
  try {
    assertNoOwnershipJournal(config.paperAssetsDir, paperId)
    initialAbsence = observeLatestSwapJournal(config.paperAssetsDir, paperId)
  }
  catch (cause) { throw retainedTreeChanged(cause) }
  if (initialAbsence.journal) throw retainedTreeChanged()
  return withPublicationJournalLock(db, config.paperAssetsDir, paperId, null, () => {
    const assertReady = () => {
      try { initialAbsence.assertUnchanged() } catch (cause) { throw retainedTreeChanged(cause) }
      const actual = evidence(db, config, request, { admission: preflight, observation: initialAbsence })
      if (actual.status !== outcome.status || !matches(actual.current, outcome.current)
        || !matches(actual.latest, outcome.latest) || actual.current.visibility !== outcome.current.visibility) {
        throw retainedTreeChanged()
      }
      if (retained) {
        const { value } = retained.witness
        const expected = recordedVersion(db, paperId, expectedVersion)
        const target = recordedVersion(db, paperId, targetVersion)
        if (value.outcomeStatus !== actual.status || !matches(actual.current, value.currentRef)
          || !matches(expected, value.retainedRef) || expected.visibility !== 'public' || target?.visibility !== 'public'
          || (actual.status === 'committed' && !matches(target, value.currentRef))) throw retainedTreeChanged()
        try {
          retained.witness.assertUnchanged()
          retained.assertUnchanged()
        } catch (cause) {
          if (cause.code === 'SLOT_CHANGED') throw cause
          throw retainedTreeChanged(cause)
        }
      } else if (!preflight) throw retainedTreeChanged()
    }
    if (syncBankDirectory) {
      assertReady()
      const paperDir = path.join(config.paperAssetsDir, paperId)
      const fd = openSync(paperDir, constants.O_RDONLY | constants.O_NOFOLLOW)
      try { fsyncSync(fd) } finally { closeSync(fd) }
    }
    return releaseRollbackSlot(authority, outcome, { beforeReceipt: assertReady })
  })
}

export function createPaperRollbackService(config, { canStart, afterPublish }) {
  const busy = () => promotionOperationError('BUSY')
  return {
    rollback(paperId, operationId, input) {
      if (!isPromotionBootstrapConfig(config)) throw new Error('Rollback requires trusted service configuration')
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
        let observed = before, failure, rollbackAuthority, retained
        try { rollbackAuthority = bindRollbackReservation(leader.lease, config, slot) }
        catch (cause) { failure = Object.assign(new Error('Rollback reservation changed', { cause }), { code: 'SLOT_CHANGED' }) }
        // Bind the same reservation even when admission already proved a refusal.
        if (!failure && !before.reason) {
          try {
            rollbackPaperImportPublication({ db, paperId, paperAssetsDir: config.paperAssetsDir,
              versionName: targetVersion, expectedVersion, rollbackAuthority,
              onRetainedEvidence(evidence) { retained = evidence },
            })
          } catch (error) { failure = error }
          observed = evidence(db, config, request)
        }
        if (failure?.code === 'ROLLBACK_EVIDENCE_AMBIGUOUS') observed = { ...observed, status: 'unknown' }
        const preflight = !retained && (Boolean(before.reason) || failure?.rollbackBeforeMutation === true
          || failure?.code === 'CANONICAL_PUBLICATION_ROLLBACK_TARGET_MISSING')
        const result = { ...request, operationId, ...observed,
          ...(failure ? { reason: failure.code || failure.message } : {}) }
        // An exception can follow COMMIT. Invalidate even on ambiguous evidence.
        if (result.status !== 'not_committed') afterPublish()
        result.reservationRetained = result.status === 'unknown' || Boolean(result.journal)
          || failure?.code === 'SLOT_CHANGED' || (result.status === 'committed' && Boolean(failure))
          || (!retained && !preflight)
        if (!result.reservationRetained) {
          try { closeRollbackReservation(db, config, request, rollbackAuthority, result, retained, { preflight }) }
          catch (cause) {
            if (result.status === 'committed' || cause.rollbackReceiptInstalled
              || !['SLOT_CHANGED', 'ROLLBACK_EVIDENCE_AMBIGUOUS'].includes(cause.code)) {
              throw Object.assign(promotionOperationError('UNKNOWN', operationId), { cause })
            }
            result.reservationRetained = true
            result.reason = cause.code
          }
        }
        return result
      } finally { try { db?.close() } finally { leader.release() } }
    },
    reconcileRollback(slot) {
      const { operationId, rollback: request } = slot
      if (!isPromotionBootstrapConfig(config)) return { blocked: 'SLOT_CHANGED', operationId }
      const leader = acquireReviewCompatibilityLeader({ promotionToken: slot.token })
      if (!leader) return { pending: [operationId] }
      let db
      try {
        let rollbackAuthority
        try { rollbackAuthority = bindRollbackReservation(leader.lease, config, slot) }
        catch { return { blocked: 'SLOT_CHANGED', operationId } }
        if (rollbackSlotRecord(operationId)?.receiptInstalled) throw promotionOperationError('UNKNOWN', operationId)
        db = openPromotionBank(config, { readOnly: true })
        let observed = recoveryEvidence(db, config, request)
        let retained
        let syncBankDirectory = false
        if (observed.tree) {
          db.close()
          db = null
          db = openPromotionBank(config, { readOnly: false })
          try {
            recoverInterruptedPaperImportPublish({
              db, paperId: request.paperId, paperAssetsDir: config.paperAssetsDir, rollbackAuthority,
              expectedJournalIdentity: observed.journalIdentity,
              beforeRecovery(observation) {
                const { assertUnchanged, ...locked } = recoveryEvidence(db, config, request, observation)
                if (!locked.tree || !isDeepStrictEqual(locked, observed)) throw retainedTreeChanged()
                return { tree: locked.tree, assertUnchanged }
              },
              onRetainedEvidence(proof) {
                retained = proof
              },
            })
          } catch (error) {
            if (['SLOT_CHANGED', 'ROLLBACK_EVIDENCE_AMBIGUOUS'].includes(error.code)) {
              return { blocked: error.code, operationId }
            }
            if (error.errcode === 5) return { pending: [operationId] }
            throw error
          }
          observed = evidence(db, config, request)
        } else if (observed.status !== 'unknown' && observed.journal === null) {
          syncBankDirectory = true
          try {
            const witness = observeRollbackWitness(rollbackAuthority)
            if (!witness) throw retainedTreeChanged()
            retained = proofFromWitness(config, request, witness)
          } catch (cause) {
            return { blocked: cause.code === 'SLOT_CHANGED' ? cause.code : 'ROLLBACK_EVIDENCE_AMBIGUOUS', operationId }
          }
          db.close()
          db = null
          db = openPromotionBank(config, { readOnly: false })
        }
        if (observed.status === 'unknown' || observed.journal) return { blocked: 'ROLLBACK_EVIDENCE_AMBIGUOUS', operationId }
        if (observed.status === 'committed') afterPublish()
        const result = { ...request, operationId, ...observed, reservationRetained: false }
        try {
          closeRollbackReservation(db, config, request, rollbackAuthority, result, retained, { syncBankDirectory })
        } catch (cause) {
          if (!cause.rollbackReceiptInstalled && cause.errcode === 5) return { pending: [operationId] }
          if (cause.rollbackReceiptInstalled || !['SLOT_CHANGED', 'ROLLBACK_EVIDENCE_AMBIGUOUS'].includes(cause.code)) {
            throw Object.assign(promotionOperationError('UNKNOWN', operationId), { cause })
          }
          return { blocked: cause.code, operationId }
        }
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
        if (slot.receiptInstalled) {
          return { ...unknown, reason: 'ROLLBACK_RECEIPT_PENDING', receiptInstalled: true, reservationRetained: true }
        }
        // A live API may still commit. Only a stopped executor permits a final observation.
        if (!['missing', 'dead'].includes(reviewCompatibilityLockDiagnostics().leader.state)) return { ...unknown, reservationRetained: true }
        db = openPromotionBank(config, { readOnly: true })
        return { ...slot.record.rollback, operationId, ...evidence(db, config, slot.record.rollback), reservationRetained: true }
      } catch (error) { return { ...unknown, reason: error.code || error.message } }
      finally { db?.close() }
    },
  }
}
