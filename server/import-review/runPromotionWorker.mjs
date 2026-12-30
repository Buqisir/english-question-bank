import { randomUUID } from 'node:crypto'
import { recordServerPhase, timeServerPhase } from '../serverTiming.mjs'
import { agentSoftPublishInput, assertShippableApproval } from './agentSoftPublish.mjs'
import { prepareAgentHardPublication } from './agentHardPublish.mjs'
import { setTimeout as yieldFor } from 'node:timers/promises'
import { realpathSync } from 'node:fs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { createPaperRollbackService } from './paperRollback.mjs'
import { assertPaperImportVisibility, exactPublicPromotionCurrent, getCurrentCanonicalPublication,
  promoteStaffPaperToPublic, takeStaffPaperOffline, withdrawPublicPaperToStaff } from '../paper-import/publisher.mjs'
import { readLatestSwapJournal } from '../paper-import/storage.mjs'
import { openPromotionBank, promotionBootstrap, forkPromotionProcess, rendererBuildId } from './promotionBootstrap.mjs'
import { createReviewCompatibilityStore } from './reviewCompatibilityStore.mjs'
import { createPromotionOperationStore, promotionOperationError, PROMOTION_PROTOCOL,
  promotionRequestDigest, publicPromotionOutcome, samePublicPromotion } from './promotionOperationStore.mjs'
import { acquireReviewCompatibilityLeader, inspectPromotionReservation, reservePromotionSlot,
  releasePromotionSlot, reviewCompatibilityBusy, readPromotionSlotProcess,
  promotionSlotProcessRecords, handoffPromotionSlot, reconcileDeadReviewCompatibilityLeader,
  closedPromotionSlot, restoreRebootedPromotionSlot, promotionSlotRebootRestoration } from './reviewCompatibilityScheduling.mjs'
import { reviewProcessIdentity, matchingReviewProcess, recordedProcessGroupMembers,
  killReviewProcessTree, reviewProcessesForOperation } from './reviewProcessTree.mjs'

import { whenReviewWritable } from './reviewWriteGate.mjs'
import { waitForPromotionMemoryHeadroom } from './promotionMemoryGate.mjs'
import { logEvent, processMemoryMb, runNamed } from '../observability.mjs'
import { yieldingError } from '../deployYield.mjs'

// BUB-477: publish route phases for the request log (no-ops outside a timed request).
async function timedPhase(name, action) {
  const started = performance.now()
  try { return await action() } finally { recordServerPhase(name, performance.now() - started) }
}

// BUB-755: where one publication spent its time, from the timestamps it leaves anyway: fork until the process claims
// the operation, checks until the promotion is on record, writing until it is live, closing. For the log only: a
// review database that is locked just then must not turn the answer of the publication into "busy".
export function publicationStageMs(operations, operationId) {
  let row
  try { row = operationId ? operations.get(operationId) : null } catch { return undefined }
  const { requestedAt, publishedAt } = row?.outcome?.promotion ?? {}
  const marks = [row?.created_at, row?.started_at, requestedAt, publishedAt, row?.finished_at].map(Date.parse)
  if (marks.some(Number.isNaN)) return undefined
  const [start, check, write, close] = marks.slice(1).map((mark, index) => mark - marks[index])
  return { start, check, write, close }
}

export function createPromotionWorkerService({ getStore, afterPublish, waitForMemory = waitForPromotionMemoryHeadroom }) {
  const config = promotionBootstrap()
  const operations = createPromotionOperationStore({ dbPath: config.reviewDbPath })
  const compatibilityStore = createReviewCompatibilityStore({ dbPath: config.reviewDbPath, filesRoot: config.filesRoot })
  const rollbackService = createPaperRollbackService(config, { afterPublish,
    canStart: () => !operations.unresolved().length && !operations.legacyPublishing() })
  const invalidated = new Set()
  let recovery, recoveryTimer
  function invalidate(outcome, row) {
    if (!['published', 'idempotent'].includes(outcome?.status)) return
    const key = row.expected.intent === 'promote_public' ? row.id
      : `${outcome.promotion.promotionId}:${outcome.promotion.canonicalPublicationDigest}`
    if (!invalidated.has(key)) {
      afterPublish?.()
      invalidated.add(key)
    }
  }
  function currentPublicationMatch(promotion) {
    const db = openPromotionBank(config, { readOnly: true })
    try {
      const current = getCurrentCanonicalPublication(db, promotion.paperId)
      return {
        versionName: current?.versionName,
        matches: current?.versionName === promotion.versionName
          && current?.publicationDigest === promotion.canonicalPublicationDigest
          && current?.visibility === (promotion.targetVisibility ?? 'public'),
      }
    } finally { db.close() }
  }
  function checkPublished(promotion) {
    if (promotion?.state !== 'published') return
    const { matches, versionName } = currentPublicationMatch(promotion)
    if (!matches) {
      throw Object.assign(new Error(`发布回执对应 ${promotion.versionName}，当前生效版本为 ${versionName ?? '无'}，版本或摘要不一致。`),
        { status: 409, code: 'IMPORT_REVIEW_PROMOTION_STALE' })
    }
  }
  function checkPublicPromotion(row) {
    if (JSON.stringify(publicPromotionOutcome(row)) !== JSON.stringify(row.outcome)
      || row.promotion_id !== row.expected.sourcePromotionId) throw promotionOperationError('UNKNOWN', row.id)
    const db = openPromotionBank(config, { readOnly: true })
    try {
      if (exactPublicPromotionCurrent(db, row.paper_id, row.expected).visibility !== 'public') {
        throw promotionOperationError('UNKNOWN', row.id)
      }
    } finally { db.close() }
  }
  function checkStaffPublication(row) {
    const promotion = row.promotion_id && getStore().operationPromotion(row.promotion_id)
    const { expected } = row
    if (promotion?.state !== 'published' || promotion.targetVisibility !== 'staff'
      || promotion.paperId !== row.paper_id || promotion.revisionId !== row.revision_id
      || expected.revisionId !== row.revision_id || expected.bundleDigest !== promotion.bundleDigest
      || (expected.approvalId && expected.approvalId !== promotion.approvalId)
      || !['published', 'idempotent'].includes(row.outcome?.status)
      || !row.outcome.promotion || digestJson(promotion) !== digestJson(row.outcome.promotion)
      || row.request_digest !== promotionRequestDigest(row.mode, row.actor, expected)
      || !closedPromotionSlot(row.host_slot_token, row.id, realpathSync(config.reviewDbPath), { sync: true })) {
      throw promotionOperationError('UNKNOWN', row.id)
    }
  }
  function staffPublicationResult(promotion, previousOperationId) {
    const row = operations.findStaffPublication(promotion)
    if (!row) throw promotionOperationError('UNKNOWN', previousOperationId)
    return currentResult(row)
  }
  function cleanupPublicPromotion(row) {
    if (row.state !== 'completed'
      || !closedPromotionSlot(row.host_slot_token, row.id, realpathSync(config.reviewDbPath), { sync: true })) {
      throw promotionOperationError('UNKNOWN', row.id)
    }
    checkPublicPromotion(row)
    const operationIds = operations.publicPromotionAncestors(row.id)
    const db = openPromotionBank(config)
    try {
      promoteStaffPaperToPublic({ db, paperAssetsDir: config.paperAssetsDir, paperId: row.paper_id,
        expected: row.expected, operationIds, action: 'cleanup' })
    } catch {
      throw promotionOperationError('UNKNOWN', row.id)
    } finally { db.close() }
  }
  function cleanupPriorPublicPromotion(paperId) {
    let operationId
    try {
      const journal = readLatestSwapJournal(config.paperAssetsDir, paperId)
      if (!journal || (['publish', 'rollback', 'version_only'].includes(journal.operation ?? 'publish')
        && !Object.hasOwn(journal, 'operationId'))) return
      const source = operations.get(journal.operationId)
      if (journal.operation !== 'promote_public' || source?.paper_id !== paperId
        || source.expected.intent !== 'promote_public') throw promotionOperationError('UNKNOWN')
      operationId = source.id
      cleanupPublicPromotion(operations.publicPromotionSuccessor(source.id))
    } catch {
      throw promotionOperationError('UNKNOWN', operationId)
    }
  }
  function currentResult(row) {
    if (row.state === 'completed') {
      if (row.expected.intent === 'promote_public') {
        cleanupPublicPromotion(row)
      } else {
        if (row.expected.targetVisibility === 'staff') checkStaffPublication(row)
        checkPublished(row.outcome.promotion)
      }
      invalidate(row.outcome, row)
      return { ...row.outcome, operationId: row.id }
    }
    if (row.state === 'rejected') {
      if (row.outcome?.promotion) return { ...row.outcome, operationId: row.id }
      throw Object.assign(new Error(row.outcome?.error || '发布请求已拒绝'), {
        code: row.outcome?.reasonCode || 'IMPORT_REVIEW_PROMOTION_REJECTED',
        status: row.outcome?.status || 409, operationId: row.id,
        compatibility: row.outcome?.compatibility, retryable: row.outcome?.retryable,
      })
    }
    throw promotionOperationError('UNKNOWN', row.id)
  }
  async function supervise(row, nonce, { inspecting = false } = {}) {
    const child = forkPromotionProcess('supervisor', [row.id, inspecting ? 'inspect' : 'execute'], 64)
    child.unref()
    let stderr = ''
    child.stderr.on('data', bytes => { stderr = (stderr + bytes.toString()).slice(-4096) })
    const base = { version: PROMOTION_PROTOCOL, operationId: row.id, nonce }
    return new Promise((resolve, reject) => {
      let phase = 'ready', settled = false, result = null, metrics = null
      const timer = setTimeout(() => unknown('HTTP_WAIT_TIMEOUT'), Math.min(config.deadlineMs + 10_000, 300_000))
      function settle(callback) {
        if (settled) return
        settled = true; clearTimeout(timer); callback()
      }
      function unknown(reason) {
        if (settled) return
        // Another API may have reconciled and closed this exact operation
        // while this caller missed the original outcome message.
        try {
          const current = operations.get(row.id)
          if (['completed', 'rejected'].includes(current?.state)
            && closedPromotionSlot(row.host_slot_token, row.id, realpathSync(config.reviewDbPath))) {
            return settle(() => {
              try { resolve({ ...currentResult(current), metrics: metrics ?? undefined }) }
              catch (error) { reject(error) }
            })
          }
        } catch {}
        // After receipt verification/cache invalidation, an ACK can already be
        // releasing the slot. Transport failure must not reopen that terminal
        // row. Keep the HTTP bound; the supervisor owns ACK failure/recovery.
        if (phase !== 'ack') {
          // At once, or right after a finalize being written; the row's own state decides either way.
          void whenReviewWritable(() => operations.unknown(row.id, reason, stderr || null)).catch(() => {})
        }
        // The supervisor retains its deadline and reservation. No cancellation.
        const error = promotionOperationError('UNKNOWN', row.id)
        // For the log line only; the HTTP answer to an unknown result stays unchanged.
        Object.defineProperty(error, 'promotionEvidence', { value: { reason, metrics } })
        if (inspecting) error.reconciliationReason = reason
        settle(() => reject(error))
      }
      function send(type) {
        if (child.connected) child.send({ ...base, type }, error => { if (error) unknown('SUPERVISOR_IPC_LOST') })
        else unknown('SUPERVISOR_IPC_LOST')
      }
      child.on('message', message => {
        if (!message || message.version !== PROMOTION_PROTOCOL || message.operationId !== row.id
          || message.nonce !== nonce || Buffer.byteLength(JSON.stringify(message)) > 20_000) return unknown('INVALID_SUPERVISOR_IPC')
        if (message.metrics) metrics = message.metrics
        if (message.type === 'unknown') return unknown(message.reasonCode)
        if (phase === 'ready' && message.type === 'ready' && Object.keys(message).length === 4) {
          phase = 'armed'; send('launch')
        } else if (phase === 'armed' && message.type === 'armed' && Object.keys(message).length === 4) {
          phase = 'running'; send('go')
        } else if (phase === 'running' && ['outcome', 'unknown'].includes(message.type) && !result) {
          result = message
          if (message.type === 'unknown') unknown(message.reasonCode)
          else {
            try {
              const current = operations.get(row.id)
              if (!['completed', 'rejected'].includes(current?.state)
                || JSON.stringify(current.outcome) !== JSON.stringify(message.outcome)) return unknown('RECEIPT_MISMATCH')
              // All three API caches invalidate BEFORE acknowledging/releasing
              // the host slot and before the successful HTTP response.
              if (current.expected.intent === 'promote_public' && current.state === 'completed') checkPublicPromotion(current)
              invalidate(current.outcome, current)
              phase = 'ack'
              send('ack')
            } catch { unknown('RECEIPT_MISMATCH') }
          }
        } else unknown('INVALID_SUPERVISOR_IPC')
      })
      child.once('error', () => unknown('SUPERVISOR_EXIT'))
      child.once('close', (code, signal) => {
        if (code !== 0 || signal || result?.type !== 'outcome') return unknown('SUPERVISOR_EXIT')
        if (settled) return
        try {
          const current = operations.get(row.id)
          if (!['completed', 'rejected'].includes(current?.state)
            || JSON.stringify(current.outcome) !== JSON.stringify(result.outcome)) return unknown('RECEIPT_MISMATCH')
          if (!closedPromotionSlot(row.host_slot_token, row.id, realpathSync(config.reviewDbPath))) return unknown('SLOT_CLOSE_UNCONFIRMED')
          const answer = currentResult(current)
          settle(() => resolve({ ...answer, metrics: result.metrics }))
        } catch (error) { settle(() => reject(error)) }
      })
      send('prepare')
    })
  }
  // Restore the slot of the sole unresolved operation when the host has rebooted
  // since it started (its boot ID differs) and /tmp lost the slot. Anything less
  // exact stays fenced for an operator.
  function restoreRebootedSlot(pending, currentBootId) {
    if (pending.length !== 1 || !currentBootId) return false
    const [row] = pending
    if (!['running', 'unknown'].includes(row.state) || !row.host_slot_token || !row.owner_boot_id
      || row.owner_boot_id === currentBootId) return false
    const leader = acquireReviewCompatibilityLeader()
    if (!leader) return false
    try {
      return Boolean(restoreRebootedPromotionSlot(leader.lease, {
        token: row.host_slot_token, operationId: row.id, dbIdentity: config.reviewDbPath,
        releaseIdentity: row.release_identity, ownerBootId: row.owner_boot_id, currentBootId,
      }))
    } finally { leader.release() }
  }
  // Startup is reconciliation only: never begin/retry a publication. A live
  // independent supervisor keeps ownership after API restart.
  async function reconcileOnce() {
    await reconcileDeadReviewCompatibilityLeader()
    getStore()
    let slot = inspectPromotionReservation()
    const pending = operations.unresolved()
    const currentBootId = (await reviewProcessIdentity())?.bootId
    if (slot.state === 'missing') {
      if (!restoreRebootedSlot(pending, currentBootId)) return { pending: pending.map(row => row.id) }
      slot = inspectPromotionReservation()
    }
    if (slot.state !== 'reserved' || slot.dbIdentity !== realpathSync(config.reviewDbPath)) return { blocked: 'AMBIGUOUS_RESERVATION' }
    if (slot.rollback) return rollbackService.reconcileRollback(slot)
    let row = operations.get(slot.operationId)
    if (!row || row.host_slot_token !== slot.token) return { blocked: 'FILE_WITHOUT_OPERATION', operationId: slot.operationId }
    // Every process of a restored slot belonged to the previous boot, so none
    // is alive; its process evidence was in the cleared /tmp with the slot.
    const restoration = promotionSlotRebootRestoration(slot.token)
    const rebooted = Boolean(restoration && restoration.operationId === row.id
      && restoration.ownerBootId === row.owner_boot_id && currentBootId && restoration.ownerBootId !== currentBootId)
    // After an explicit retry hands the restored slot off, the successor is an
    // ordinary current-boot operation and takes the ordinary checks below.
    if (restoration?.operationId === row.id && !rebooted) return { blocked: 'REBOOT_RESTORATION_MISMATCH', operationId: row.id }
    const supervisor = readPromotionSlotProcess(slot.token, 'supervisor')
    // Health check D6: with a persistent state root the slot itself survives a
    // reboot, so no restoration record exists. When the operation's owner and every
    // recorded process belong to another boot, none can still be running: a missing
    // executor record is the start window of a dead boot, not a live launch.
    // Only the operation's own supervisor/executor records decide this: inspection
    // records written by this boot's recovery are checked individually below.
    const executorRecord = readPromotionSlotProcess(slot.token, 'executor')
    const previousBoot = rebooted || Boolean(process.platform === 'linux' && !restoration && currentBootId
      && row.owner_boot_id && row.owner_boot_id !== currentBootId
      && [supervisor, executorRecord].every(identity => !identity || (identity.bootId && identity.bootId !== currentBootId)))
    if (rebooted) {
      if (supervisor || readPromotionSlotProcess(slot.token, 'executor')) {
        return { blocked: 'PROCESS_EVIDENCE_CHANGED', operationId: row.id }
      }
    } else if (!supervisor && !row.supervisor_pid) {
      // A live API may be between COMMIT and supervisor registration. Its
      // periodic recovery (or another API) must never reject that launch.
      const owner = await matchingReviewProcess({
        bootId: row.owner_boot_id, pid: row.owner_pid, startId: row.owner_start_id,
      })
      if (owner === 'live') return { pending: [row.id] }
      if (owner !== 'dead') return { blocked: 'PROCESS_IDENTITY_AMBIGUOUS', operationId: row.id }
    }
    if (rebooted) { /* no live process can hold a previous-boot slot */ } else if (supervisor) {
      const state = await matchingReviewProcess(supervisor)
      if (state === 'live') return { pending: [row.id] }
      if (state !== 'dead') return { blocked: 'PROCESS_IDENTITY_AMBIGUOUS', operationId: row.id }
    } else if (row.supervisor_pid && !previousBoot) return { blocked: 'PROCESS_EVIDENCE_MISSING', operationId: row.id }
    const executor = readPromotionSlotProcess(slot.token, 'executor')
    if (executor) {
      const state = await matchingReviewProcess(executor)
      if (state === 'different' || state === 'unknown') return { blocked: 'PROCESS_IDENTITY_AMBIGUOUS', operationId: row.id }
      if (state === 'live') {
        try { process.kill(-executor.pid, 'SIGTERM') }
        catch (error) { if (error.code !== 'ESRCH') throw error }
        await yieldFor(200)
        if (!['live', 'dead'].includes(await matchingReviewProcess(executor))) {
          return { blocked: 'PROCESS_IDENTITY_AMBIGUOUS', operationId: row.id }
        }
        await killReviewProcessTree({ pid: executor.pid })
      }
      // A previous-boot executor's process group died with that boot (D6).
      if ((await recordedProcessGroupMembers(executor)).length) return { blocked: 'PROCESS_TREE_REMAINS', operationId: row.id }
    } else if (!previousBoot && (row.worker_pid || supervisor)) {
      // BUB-651: the executor can die before it reports ready (a failed start, a kill),
      // so it was never recorded. It touches the database only after GO, which only its
      // supervisor sends. With that supervisor dead, nothing registered or started, and
      // no process carrying this operation left, the launch is over; anything less stays fenced.
      const over = supervisor && !row.worker_pid && !row.started_at
        && await reviewProcessesForOperation(row.id).then(pids => pids.length === 0, () => false)
      if (!over) return { blocked: 'EXECUTOR_START_WINDOW', operationId: row.id }
    }
    for (const identity of promotionSlotProcessRecords(slot.token)) {
      const state = await matchingReviewProcess(identity)
      if (state !== 'dead') return { blocked: state === 'live' ? 'RECOVERY_IN_PROGRESS' : 'PROCESS_IDENTITY_AMBIGUOUS', operationId: row.id }
      if ((await recordedProcessGroupMembers(identity)).length) return { blocked: 'PROCESS_TREE_REMAINS', operationId: row.id }
    }
    const leader = acquireReviewCompatibilityLeader({ promotionToken: slot.token })
    if (!leader) return { pending: [row.id] }
    try {
      if (inspectPromotionReservation().operationId !== row.id) return { blocked: 'SLOT_CHANGED' }
      const fresh = operations.get(row.id)
      if (!fresh || fresh.supervisor_pid !== row.supervisor_pid || fresh.worker_pid !== row.worker_pid
        || fresh.started_at !== row.started_at
        || JSON.stringify(readPromotionSlotProcess(slot.token, 'supervisor')) !== JSON.stringify(supervisor)
        || JSON.stringify(readPromotionSlotProcess(slot.token, 'executor')) !== JSON.stringify(executor)) {
        return { blocked: 'PROCESS_EVIDENCE_CHANGED', operationId: row.id }
      }
      row = fresh
      // Guard against claim/link racing the old snapshot. This CAS cannot
      // overwrite a running/linked promotion or newly registered executor.
      const promotingPublic = row.expected.intent === 'promote_public'
      if (!row.promotion_id && !(promotingPublic && row.mode === 'retry_ship')) {
        if (row.state !== 'rejected' && !await whenReviewWritable(() => operations.rejectUnbegun(row))) return { pending: [row.id] }
        releasePromotionSlot(slot.token)
        return { rejected: row.id }
      }
      try { await whenReviewWritable(() => operations.unknown(row.id, 'API_RESTART_RECONCILIATION')) } catch {}
      if (promotingPublic) {
        try {
          await supervise(operations.get(row.id), randomUUID(), { inspecting: true })
          return { completed: row.id }
        } catch (error) {
          if (['PUBLIC_PROMOTION_STAFF_CURRENT', 'PUBLIC_PROMOTION_UNLINKED_COMMIT'].includes(error.reconciliationReason)) {
            return { pending: [row.id], recoverable: row.id }
          }
          return { pending: [row.id], reasonCode: 'PUBLIC_PROMOTION_EVIDENCE_UNCERTAIN' }
        }
      }
      if (storePromotionPublished(row)) {
        try {
          await supervise(operations.get(row.id), randomUUID(), { inspecting: true })
          return { completed: row.id }
        } catch { /* Retain unknown + original target; never replay publisher. */ }
      }
      return { pending: [row.id], reasonCode: 'EXPLICIT_RETRY_REQUIRED', recoverable: row.id }
    } finally { leader.release() }
  }
  function storePromotionPublished(row) {
    return getStore().operationPromotion(row.promotion_id)?.state === 'published'
  }
  // A slot held for an operator refuses every publication; say so once, not every 5 seconds.
  let blockedLogged = null
  function logBlocked({ blocked, operationId } = {}) {
    const key = blocked ? `${blocked}:${operationId ?? ''}` : null
    if (key && key !== blockedLogged) logEvent('promotion-reconcile-blocked', { blocked, operationId })
    blockedLogged = key
  }
  function reconcile() {
    return recovery ||= reconcileOnce().finally(() => { recovery = null })
  }
  async function start(paperId, mode, input, actor, secretHash = null, { precondition, onStart } = {}) {
    const store = getStore()
    const expected = timeServerPhase('prepare', () => store.preparePromotionOperation(paperId, mode, input, actor, secretHash))
    const { targetVisibility } = expected
    const promotingPublic = expected.intent === 'promote_public'
    const findPublic = () => operations.findPublicPromotion(paperId, expected)
    const requestedPublic = promotingPublic && input.operationId != null ? operations.get(input.operationId) : null
    if (promotingPublic && mode === 'retry_ship'
      && !samePublicPromotion(requestedPublic, { paper_id: paperId, revision_id: expected.revisionId, expected })) {
      throw promotionOperationError('UNKNOWN', input.operationId)
    }
    // A version the Owner withdrew (spec S7) comes back only as a new repaired version.
    // Its earlier public promotion would otherwise replay as a stale, alarming UNKNOWN.
    if (promotingPublic && store.paperWithdrawal?.(paperId, expected.versionName, expected.canonicalPublicationDigest)) {
      throw Object.assign(new Error('这一版已撤回。请让 Agent 返修后软发布新版，再转正。'),
        { status: 409, code: 'IMPORT_REVIEW_PROMOTION_WITHDRAWN' })
    }
    if (promotingPublic) {
      const previous = requestedPublic || findPublic()
      if (previous) {
        const current = operations.publicPromotionSuccessor(previous.id)
        if (current.state === 'completed'
          && closedPromotionSlot(current.host_slot_token, current.id, realpathSync(config.reviewDbPath))) return currentResult(current)
        if (!requestedPublic || current.state === 'rejected') throw promotionOperationError('UNKNOWN', current.id)
      }
    }
    const duplicate = promotingPublic ? null : operations.find(mode, actor, expected)
    if (mode === 'scoped' && duplicate?.state === 'completed') {
      // The executor persists completion before the API ACK closes the slot.
      const slot = inspectPromotionReservation()
      if (slot.state !== 'missing'
        && (slot.state !== 'reserved' || slot.operationId === duplicate.id || slot.token === duplicate.host_slot_token)) {
        throw promotionOperationError('UNKNOWN', duplicate.id)
      }
      // Only a receipt for the current publication can refresh API caches.
      if (currentPublicationMatch(duplicate.outcome.promotion).matches) invalidate(duplicate.outcome, duplicate)
      return { ...duplicate.outcome, operationId: duplicate.id }
    }
    const request = mode === 'scoped' ? store.publicationRequest(expected.requestId, actor) : null
    const prior = store.latestPromotion(paperId)
    if (!promotingPublic && request?.state !== 'consumed'
      && prior?.revisionId === expected.revisionId && prior.targetVisibility !== targetVisibility) {
      throw Object.assign(new Error('发布目标与原回执不同。仅管理可见版本需要同版晋级。'),
        { status: 409, code: 'IMPORT_REVIEW_PROMOTION_VISIBILITY_CONFLICT' })
    }
    const resubmitRejected = duplicate?.state === 'rejected'
      && (mode === 'retry_ship' || duplicate.outcome?.reasonCode === 'NOT_BEGUN'
        || (duplicate.outcome?.compatibility && !duplicate.promotion_id)
        || (mode === 'owner_publish' && (!duplicate.promotion_id
          || (duplicate.outcome?.reasonCode === 'EXPLICIT_RECOVERY_HANDOFF' && duplicate.promotion_id === prior?.promotionId))))
    if (duplicate && duplicate.state !== 'unknown' && !resubmitRejected) return currentResult(duplicate)
    if (duplicate?.state === 'unknown' && mode !== 'retry_ship') return currentResult(duplicate)
    if (request?.state === 'consumed') {
      return { status: request.promotion?.state || 'consumed', promotion: request.promotion }
    }
    if (!promotingPublic && mode === 'owner_publish' && prior?.revisionId === expected.revisionId) {
      if (targetVisibility === 'staff' && prior.state === 'published') return staffPublicationResult(prior, duplicate?.id)
      checkPublished(prior)
      return { status: prior?.state || 'consumed', promotion: prior }
    }
    let replacesOperationId = null
    if (mode === 'retry_ship') {
      const reconciliation = await reconcile()
      if (promotingPublic) {
        const current = operations.publicPromotionSuccessor(requestedPublic.id)
        if (current.id === reconciliation.completed || (current.state === 'completed'
          && closedPromotionSlot(current.host_slot_token, current.id, realpathSync(config.reviewDbPath)))) {
          return currentResult(current)
        }
        if (current.id !== reconciliation.recoverable) throw promotionOperationError('UNKNOWN', current.id)
        replacesOperationId = current.id
      }
      if (!promotingPublic && reconciliation.completed) {
        const completed = operations.get(reconciliation.completed)
        if (completed.expected.intent !== 'promote_public'
          && completed.paper_id === paperId && completed.revision_id === expected.revisionId
          && completed.promotion_id === prior?.promotionId
          && (completed.expected.targetVisibility ?? 'public') === targetVisibility
          && completed.outcome?.promotion?.approvalId === expected.approvalId) return currentResult(completed)
      }
      if (!promotingPublic && reconciliation.recoverable) {
        const previous = operations.get(reconciliation.recoverable)
        if (previous.expected.intent === 'promote_public' || previous.paper_id !== paperId || previous.promotion_id !== prior?.promotionId
          || previous.revision_id !== expected.revisionId
          || (previous.expected.targetVisibility ?? 'public') !== targetVisibility) throw promotionOperationError('BUSY', previous.id)
        replacesOperationId = previous.id
      }
    }
    // A held slot answers BUSY at once (with its operation) instead of waiting for memory first.
    if (!replacesOperationId) {
      const held = inspectPromotionReservation()
      if (held.state === 'reserved') throw promotionOperationError('BUSY', held.operationId)
    }
    // BUB-755: just after a restart the renderer id may still be on its way. Wait before anything is reserved, so the
    // publication process is handed the value. If it cannot be had, that process works it out alone, as it used to.
    await timedPhase('renderer_identity', () => rendererBuildId.ready?.().catch(() => {}))
    // BUB-532: let finalize's memory settle before forking a promotion process.
    // BUB-553: nor while a PDF upgrade pack is being built.
    // The gate hands back the heavy-work lock (held until this publication ends or fails).
    const memory = await timedPhase('memory_headroom', () => waitForMemory({ heavy: 'publication',
      log: ({ ev, ...fields }) => logEvent(ev, { paperId, revisionId: expected.revisionId, ...fields }) }))
    // The publish queue (BUB-755) has no request that keeps a deploy waiting: it registers here, once
    // the wait for memory is over. Refused means a deploy came first and nothing has begun.
    let endJob = null
    if (onStart) {
      try { endJob = onStart() } catch (error) { memory?.release?.(); throw error }
      if (!endJob) { memory?.release?.(); throw yieldingError() }
    }
    // BUB-651: one line per publication; the memory limit of its own cgroup (BUB-649) is
    // chosen from this distribution. RSS counts the supervisor and shared pages too.
    const publishStarted = performance.now()
    const logPublication = (status, { operationId, metrics } = {}, reasonCode) => logEvent('promotion-finished', {
      paperId, revisionId: expected.revisionId, operationId, status, ...(reasonCode ? { reasonCode } : {}),
      peakTreeRssMb: metrics?.peakTreeRssBytes ? Math.round(metrics.peakTreeRssBytes / 1024 ** 2) : null,
      memoryWaitMs: Math.round(memory?.waitedMs ?? 0), publishMs: Math.round(performance.now() - publishStarted),
      stageMs: publicationStageMs(operations, operationId), writeSteps: metrics?.steps,
      apiMemory: processMemoryMb(), reviewCaches: store.cacheStats?.() })
    try {
      const published = await reservedPublication()
      logPublication(published.status, published)
      return published
    } catch (error) {
      // An unknown outcome may still turn out published: keep it apart from a real failure.
      logPublication(error.code === 'IMPORT_REVIEW_PROMOTION_UNKNOWN' ? 'unknown' : 'failed', { operationId: error.operationId, metrics: error.promotionEvidence?.metrics },
        error.promotionEvidence?.reason ?? error.reasonCode ?? error.code)
      throw error
    } finally { memory?.release?.(); endJob?.() }
    async function reservedPublication() {
      const owner = await timedPhase('process_identity', async () => {
        await reconcileDeadReviewCompatibilityLeader()
        return reviewProcessIdentity()
      })
      const recoverySlot = replacesOperationId ? inspectPromotionReservation() : null
      const leader = acquireReviewCompatibilityLeader({ promotionToken: recoverySlot?.token })
      if (!leader) throw promotionOperationError('BUSY', inspectPromotionReservation().operationId || operations.unresolved()[0]?.id)
      let row, slot
      const nonce = randomUUID(), id = randomUUID()
      try {
        if (!replacesOperationId && reviewCompatibilityBusy()) throw promotionOperationError('BUSY')
        if (!promotingPublic && mode === 'owner_publish' && targetVisibility === 'staff') {
          const latest = store.latestPromotion(paperId)
          if (latest?.revisionId === expected.revisionId && latest.targetVisibility === 'staff'
            && latest.state === 'published') return staffPublicationResult(latest, duplicate?.id)
        }
        if (promotingPublic && !replacesOperationId) {
          const previous = findPublic()
          if (previous) return currentResult(operations.publicPromotionSuccessor(previous.id))
        }
        // A closed promotion may still own the latest swap after an API crash.
        // Resolve it under the leader before a new publication can reserve a slot.
        if (!promotingPublic && !replacesOperationId && mode !== 'retry_ship') timeServerPhase('cleanup_prior', () => cleanupPriorPublicPromotion(paperId))
        const bank = openPromotionBank(config, { readOnly: true })
        try {
          if (promotingPublic) {
            const current = exactPublicPromotionCurrent(bank, paperId, expected)
            if (!replacesOperationId && current.visibility !== 'staff') throw promotionOperationError('UNKNOWN')
          } else assertPaperImportVisibility(bank, paperId, targetVisibility)
          precondition?.(bank)
        } finally { bank.close() }
        // Match the exact approval the executor could link, under the same
        // admission lock as rollback and before creating an operation or slot.
        const approvalId = expected.approvalId || request?.approvalId || store.getRevision(expected.revisionId)?.approval?.approvalId
        if (approvalId && !promotingPublic) {
          const promotion = store.promotionForApproval(paperId, approvalId)
          if (mode === 'retry_ship' && !replacesOperationId && targetVisibility === 'staff'
            && promotion?.state === 'published' && promotion.targetVisibility === 'staff'
            && promotion.revisionId === expected.revisionId && promotion.bundleDigest === expected.bundleDigest) {
            return staffPublicationResult(promotion, duplicate?.id)
          }
          checkPublished(promotion)
        }
        if (replacesOperationId) {
          const current = inspectPromotionReservation()
          if (current.state !== 'reserved' || current.token !== recoverySlot.token
            || current.operationId !== replacesOperationId) throw promotionOperationError('BUSY', replacesOperationId)
          // Recheck dead trees under the same leader before the audited handoff.
          for (const identity of promotionSlotProcessRecords(recoverySlot.token)) {
            if (await matchingReviewProcess(identity) !== 'dead'
              || (await recordedProcessGroupMembers(identity)).length) throw promotionOperationError('BUSY', replacesOperationId)
          }
        }
        // The slot and its row in one turn: a server that dies between them leaves a slot nothing may release.
        row = await whenReviewWritable(() => {
          if (replacesOperationId) {
            slot = handoffPromotionSlot(leader.lease, recoverySlot.token, id)
          } else slot = reservePromotionSlot(leader.lease, { operationId: id,
            dbIdentity: config.reviewDbPath, releaseIdentity: config.releaseIdentity })
          if (!slot) throw promotionOperationError('BUSY', inspectPromotionReservation().operationId)
          return operations.reserve({ id, paperId, revisionId: expected.revisionId,
            mode, actor, expected, requestId: mode === 'scoped' ? expected.requestId : null,
            nonce, slotToken: slot.token, owner, releaseIdentity: config.releaseIdentity,
            deadlineAt: new Date(Date.now() + config.deadlineMs).toISOString(),
            legacyPromotionId: mode === 'retry_ship' && !promotingPublic ? prior?.promotionId : null, replacesOperationId })
        })
        // Keep the host reservation through comparison and supervisor handoff.
        // Interrupted publishing, including legacy rows without an operation,
        // first reconciles its exact target. The publisher guards any new write.
        const recoveringPublishing = mode === 'retry_ship' && prior?.state === 'publishing'
          && prior.revisionId === expected.revisionId && prior.approvalId === expected.approvalId
        if (!replacesOperationId && !recoveringPublishing
          && !store.sealedPublicationCommitmentForRevision(expected.revisionId)) {
          let compatibility
          const compatibilityStarted = performance.now()
          try {
            await compatibilityStore.ready()
            compatibility = compatibilityStore.get(expected.revisionId)
            if (compatibility.result !== 'equal' || compatibility.pending) {
              const checked = await compatibilityStore.checkRevision(expected.revisionId, {
                leaderLease: leader.lease, promotionToken: slot.token,
              })
              compatibility = checked.committed ? compatibilityStore.get(expected.revisionId)
                : { result: 'unknown', reasonCode: checked.reasonCode || 'NOT_CHECKED' }
            }
          } catch (failure) {
            compatibility = { result: 'unknown', reasonCode: failure.code || 'COMPUTATION_FAILED' }
          }
          recordServerPhase('compatibility', performance.now() - compatibilityStarted)
          if (compatibility.result !== 'equal' || compatibility.pending) {
            const different = compatibility.result === 'different'
            // Keep bounded IPC/operation receipts; full evidence stays in SQLite.
            let size = 0
            const differences = (compatibility.differences || []).filter(pointer => {
              size += Buffer.byteLength(JSON.stringify(pointer)) + 1
              return size <= 10_000
            })
            const outcome = { reasonCode: 'IMPORT_REVIEW_PUBLICATION_COMPATIBILITY_REJECTED',
              status: different ? 409 : 503, retryable: !different,
              error: different ? '预览内容有变化，未发布。请核对差异后重新送审。'
                : '本次核验未完成，未发布。请稍后重试。',
              compatibility: { ...compatibility, differences,
                differencesTruncated: differences.length < (compatibility.differences || []).length } }
            await whenReviewWritable(() => operations.finish(row.id, 'rejected', outcome))
            releasePromotionSlot(slot.token)
            return currentResult(operations.get(row.id))
          }
        }
      } catch (error) {
        // This live stack proves no fork was attempted. A crash before this
        // cleanup instead preserves file-without-DB evidence for recovery.
        if (slot && !operations.get(id)) {
          if (replacesOperationId) slot.rollback()
          else releasePromotionSlot(slot.token)
        }
        throw error
      } finally { leader.release() }
      // Supervise time = route phase 'promote' minus the phases above (the fault-hook anchor stays exact).
      return supervise(row, nonce)
    }
  }
  // Spec S7 (Owner 2026-12-10): withdraw a public paper to staff-only. One bank
  // transaction under the same admission lock as publication and rollback; no slot.
  async function withdraw(paperId, input, actor) {
    const { expectedVersion, confirm } = input || {}
    if (confirm !== true || !/^paper-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(paperId)
      || typeof expectedVersion !== 'string' || !/^v[1-9]\d*$/u.test(expectedVersion)) {
      throw Object.assign(new Error('Invalid or unconfirmed withdrawal'), { status: 400 })
    }
    const leader = acquireReviewCompatibilityLeader()
    if (!leader) throw promotionOperationError('BUSY', inspectPromotionReservation().operationId || operations.unresolved()[0]?.id)
    let result
    try {
      if (reviewCompatibilityBusy() || operations.unresolved().length || operations.legacyPublishing()) {
        throw promotionOperationError('BUSY', inspectPromotionReservation().operationId || operations.unresolved()[0]?.id)
      }
      cleanupPriorPublicPromotion(paperId)
      const bank = openPromotionBank(config, { readOnly: false })
      try { result = withdrawPublicPaperToStaff({ db: bank, paperAssetsDir: config.paperAssetsDir, paperId, expectedVersion }) }
      finally { bank.close() }
    } finally { leader.release() }
    // Also after a crash between COMMIT and this line: an unchanged retry refreshes caches.
    afterPublish?.()
    if (result.status === 'withdrawn' || (result.status === 'unchanged'
      && (operations.completedPublicPromotionOf(paperId, result.versionName, result.publicationDigest)
        || (getStore().latestPromotion?.(paperId)?.versionName === result.versionName
          && getStore().latestPromotion(paperId).targetVisibility === 'public')))) {
      await whenReviewWritable(() => getStore().recordPaperWithdrawal?.({ paperId, versionName: result.versionName,
        publicationDigest: result.publicationDigest, actor }))
    }
    return { paperId, ...result }
  }
  // Owner 2026-12-10: take a never-public soft publication offline (a paper imported twice).
  // Same admission as the withdrawal: the review-compatibility leader and no open operation.
  function takeOffline(paperId, input) {
    const { expectedVersion, confirm } = input || {}
    if (confirm !== true || !/^paper-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(paperId)
      || typeof expectedVersion !== 'string' || !/^v[1-9]\d*$/u.test(expectedVersion)) {
      throw Object.assign(new Error('Invalid or unconfirmed take-offline'), { status: 400 })
    }
    const leader = acquireReviewCompatibilityLeader()
    if (!leader) throw promotionOperationError('BUSY', inspectPromotionReservation().operationId || operations.unresolved()[0]?.id)
    let result
    try {
      if (reviewCompatibilityBusy() || operations.unresolved().length || operations.legacyPublishing()) {
        throw promotionOperationError('BUSY', inspectPromotionReservation().operationId || operations.unresolved()[0]?.id)
      }
      if (getStore().paperWasEverPublic?.(paperId) !== false) {
        throw Object.assign(new Error('这张卷公开过，不能撤下，请用回滚或撤回。'),
          { code: 'IMPORT_REVIEW_OFFLINE_WAS_PUBLIC', status: 409 })
      }
      const bank = openPromotionBank(config, { readOnly: false })
      try { result = takeStaffPaperOffline({ db: bank, paperAssetsDir: config.paperAssetsDir, paperId, expectedVersion }) }
      finally { bank.close() }
    } finally { leader.release() }
    afterPublish?.()
    return { paperId, ...result }
  }
  return {
    withdraw,
    takeOffline,
    rollback: rollbackService.rollback,
    rollbackStatus: rollbackService.rollbackStatus,
    async promote(paperId, input, actor) {
      if (input?.targetVisibility !== undefined && input.targetVisibility !== 'public') {
        throw Object.assign(new Error('Shipping token only supports public publication'), { status: 403 })
      }
      assertShippableApproval(getStore(), input)
      return start(paperId, input?.intent, input, actor)
    },
    promoteOwner(paperId, revisionId, input, actor) {
      if (input?.intent === 'promote_public') {
        if (input.operationId !== undefined && (typeof input.operationId !== 'string'
          || !/^[a-f0-9-]{36}$/.test(input.operationId))) {
          throw Object.assign(new Error('恢复晋级需要原 operationId。'), { status: 400 })
        }
        return start(paperId, input.operationId ? 'retry_ship' : 'owner_publish', { ...input, revisionId }, actor)
      }
      if (input?.intent !== 'retry_ship') return start(paperId, 'owner_publish', { ...input, revisionId }, actor)
      const store = getStore()
      const expected = store.preparePromotionOperation(paperId, 'owner_publish',
        { ...input, intent: 'publish', revisionId }, actor)
      const approval = store.getRevision(revisionId)?.approval
      if (!approval) throw Object.assign(new Error('Retry requires the original approved Candidate'), { status: 409 })
      return start(paperId, 'retry_ship', { ...approval, intent: 'retry_ship', targetVisibility: expected.targetVisibility }, actor)
    },
    promoteScoped: (paperId, requestId, secretHash, actor) => start(paperId, 'scoped', { requestId }, actor, secretHash),
    // Spec S1: same durable owner_publish operation, staff forced, actor = import account.
    promoteAgentSoft(paperId, revisionId, input, actor, { onStart } = {}) {
      return start(paperId, 'owner_publish', { ...agentSoftPublishInput(input), revisionId }, actor, null, { onStart })
    },
    /**
     * What the durable records say about soft-publishing this exact revision; read only, never starts anything.
     * unknown: under way or unresolved. published. refused: an attempt since `since` ended without publishing.
     * not-begun: such an attempt was proven never to have started. none: no attempt since `since`.
     */
    softPublicationRecord(paperId, revisionId, { since }) {
      const row = operations.latestForRevision(paperId, revisionId)
      const operationId = row?.id ?? null
      if (['reserved', 'running', 'unknown'].includes(row?.state)) return { state: 'unknown', operationId }
      // Completed is written only for a published receipt, and stays true when another version follows.
      if (row?.state === 'completed') return { state: 'published', operationId, versionName: row.outcome?.promotion?.versionName }
      const promotion = getStore().latestPromotion(paperId)
      if (promotion?.revisionId === revisionId) {
        if (promotion.state === 'published') return { state: 'published', operationId, versionName: promotion.versionName }
        if (promotion.state === 'publishing') return { state: 'unknown', operationId }
      }
      if (!row || row.created_at < since) return { state: 'none' }
      const { reasonCode, error, retryable, failure, promotion: failed } = row.outcome ?? {}
      if (reasonCode === 'NOT_BEGUN') return { state: 'not-begun', operationId, reasonCode, reason: error }
      return { state: 'refused', operationId, retryable: retryable === true,
        reasonCode: failure?.failureCode ?? failed?.failureCode ?? reasonCode ?? null, reason: error ?? null }
    },
    // Spec S8 / D8: the server decides the category; public publication then runs the
    // Owner publication path under the import account's name.
    async promoteAgentHard(paperId, revisionId, input, actor) {
      const prepared = await prepareAgentHardPublication({ store: getStore(), paperId, revisionId, input, actor,
        openDatabase: options => openPromotionBank(config, options) })
      let result
      try { result = await start(paperId, 'owner_publish', { ...prepared.publish, revisionId }, actor, null,
        { precondition: prepared.precondition }) }
      catch (error) { await prepared.settle({ status: error.code || 'failed', operationId: error.operationId }); throw error }
      await prepared.settle(result)
      return { ...result, classification: prepared.classification }
    },
    reconcile,
    // BUB-677: is a publication process alive right now? Unlike busy(), an operation left "unknown" by a
    // dead process does not count, or it would hold back every later deploy.
    async running() {
      const slot = inspectPromotionReservation()
      if (slot.state !== 'reserved') return false
      for (const identity of promotionSlotProcessRecords(slot.token)) {
        if (identity && await matchingReviewProcess(identity) === 'live') return true
      }
      return false
    },
    /** A publication is under way (or left unresolved): background work waits. */
    busy: () => operations.unresolved().length > 0 || Boolean(operations.legacyPublishing()),
    ready() {
      recoveryTimer ||= setInterval(() => { void runNamed('promotion-reconcile', reconcile).then(logBlocked, () => {}) }, 5000)
      recoveryTimer.unref()
      return reconcile().then(result => { logBlocked(result); return result })
    },
    stop() { clearInterval(recoveryTimer) },
  }
}
