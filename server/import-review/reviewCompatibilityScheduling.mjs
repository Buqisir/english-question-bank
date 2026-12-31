import {
  closeSync, constants, cpSync, fsyncSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { setTimeout as yieldFor } from 'node:timers/promises'
import { assertNoOwnershipJournal, observePublicationJson, observePublicationJournal, writePublicationJournal } from '../paper-canonical/groupOwnershipAssets.mjs'
import { importOwnershipJournal } from '../paper-import/assetPaths.mjs'
import { isPromotionBootstrapConfig } from './promotionBootstrap.mjs'
import { matchingReviewProcess, reviewProcessGroupMembers } from './reviewProcessTree.mjs'

// Production keeps one host-wide slot. Only verifiers set the inherited test
// override; TMPDIR, DB path and release root never partition production locks.
const leases = new WeakSet()
const leaseRecords = new WeakMap()
const leaseRoots = new WeakMap()
const rollbackAuthorities = new WeakMap()
const processToken = randomUUID()
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const conflicts = new Set(['EEXIST', 'ENOTEMPTY', 'ENOENT'])
function safeDirectory(file) {
  const stat = lstatSync(file)
  return stat.isDirectory() && !stat.isSymbolicLink()
    && stat.uid === process.getuid() && !(stat.mode & 0o077)
}
function initialize() {
  const productionRoot = path.join(realpathSync('/tmp'), 'eqb-review-content-v1')
  const override = process.env.EQB_REVIEW_COMPATIBILITY_TEST_LOCK_ROOT
  if (override !== undefined && (!path.isAbsolute(override) || path.resolve(override) === productionRoot)) {
    throw new Error('Invalid isolated Review test lock root')
  }
  const root = override === undefined ? productionRoot : path.resolve(override)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  if (!safeDirectory(root) || (override !== undefined && realpathSync(root) === productionRoot)) {
    throw new Error('Review content leader ownership is ambiguous')
  }
  return root
}
// Health check D6 (2026-12-09): the promotion slot (promotion/, its stages and every
// .promotion-closed-* tombstone with rollback-result.json) is the only record of a
// rollback's outcome and fences publication, so it must survive a host reboot that
// clears /tmp. The persistent state root holds exactly those entries; leader,
// activity, recovery and compatibility records stay in the boot-scoped /tmp root,
// because they are PID evidence that means nothing after a reboot. Slot process
// records carry their boot ID, and a previous-boot identity is never live.
// Production uses the fixed host path below once an operator has created it (one
// host-wide slot for every process, with or without any environment variable);
// EQB_REVIEW_STATE_ROOT overrides it. While it is absent everything stays in /tmp.
export const PRODUCTION_REVIEW_STATE_ROOT = '/opt/eqb/shared/state/review-content-v1'
let stateRootCache = null
function stateRoot() {
  const runtime = initialize()
  let configured
  if (process.env.EQB_REVIEW_COMPATIBILITY_TEST_LOCK_ROOT !== undefined) configured = process.env.EQB_REVIEW_COMPATIBILITY_TEST_STATE_ROOT
  else if (process.env.EQB_REVIEW_STATE_ROOT) configured = process.env.EQB_REVIEW_STATE_ROOT
  else if (lstatSync(PRODUCTION_REVIEW_STATE_ROOT, { throwIfNoEntry: false })) configured = PRODUCTION_REVIEW_STATE_ROOT
  if (!configured) return runtime
  if (!path.isAbsolute(configured)) throw new Error('Invalid Review state root')
  const root = path.resolve(configured)
  if (stateRootCache?.runtime !== runtime || stateRootCache.root !== root) {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    if (!safeDirectory(root) || realpathSync(root) === runtime) throw new Error('Review state root ownership is ambiguous')
    stateRootCache = { runtime, root }
  }
  // Checked on every access: a slot that an older release (or a process without
  // the state root) created in /tmp must fence, never be silently ignored.
  migrateRuntimeSlotState(runtime, root)
  return root
}
// Closed tombstones written to /tmp before the state root existed are immutable
// and copied (the /tmp originals vanish at reboot). A live or staged slot in /tmp
// is never moved implicitly: it fences until an operator resolves it.
function migrateRuntimeSlotState(runtime, root) {
  const names = readdirSync(runtime)
  if (names.some(name => name === 'promotion' || name.startsWith('.promotion-stage-'))) {
    throw new Error('Review promotion slot is in the runtime root while the state root is in use; resolve it first')
  }
  let moved = false
  for (const name of names.filter(entry => /^\.promotion-closed-[a-f0-9-]{36}$/i.test(entry))) {
    const source = path.join(runtime, name)
    if (!safeDirectory(source) || lstatSync(path.join(root, name), { throwIfNoEntry: false })) continue
    const stage = path.join(root, `.migrate-${randomUUID()}`)
    try {
      cpSync(source, stage, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, errorOnExist: true })
      for (const file of readdirSync(stage)) {
        const fd = openSync(path.join(stage, file), constants.O_RDONLY | constants.O_NOFOLLOW)
        try { fsyncSync(fd) } finally { closeSync(fd) }
      }
      syncDirectory(stage)
      try { renameSync(stage, path.join(root, name)); moved = true }
      catch (error) { if (!conflicts.has(error.code)) throw error } // another process copied it first
    } finally { rmSync(stage, { recursive: true, force: true }) }
  }
  if (moved) syncDirectory(root)
}
function owner(kind) {
  return { version: 1, kind, pid: process.pid, uid: process.getuid(), processToken,
    token: randomUUID(), createdAt: new Date().toISOString() }
}
function alive(pid) {
  try { process.kill(pid, 0); return true }
  catch (error) { return error.code === 'ESRCH' ? false : null }
}
function inspect(file, kind) {
  const result = { file, kind, pid: null, uid: null, alive: null }
  let fd
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    result.uid = stat.uid
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
      return { ...result, state: 'unsafe', reason: 'FILE_OWNERSHIP_OR_MODE' }
    }
    if (stat.size > 4096) return { ...result, state: 'malformed', reason: 'RECORD_TOO_LARGE' }
    let record
    try { record = JSON.parse(readFileSync(fd, 'utf8')) }
    catch { return { ...result, state: 'malformed', reason: 'INVALID_JSON' } }
    if (record && Number.isInteger(record.pid) && record.pid > 0 && record.pid <= 0x7fffffff) {
      result.pid = record.pid
      result.alive = alive(record.pid)
    }
    if (!record || record.version !== 1 || record.kind !== kind || result.pid === null
      || !uuid.test(record.processToken) || !uuid.test(record.token)
      || typeof record.createdAt !== 'string' || !Number.isFinite(Date.parse(record.createdAt))) {
      return { ...result, state: 'malformed', reason: 'INCOMPLETE_RECORD' }
    }
    if (record.uid !== stat.uid) return { ...result, state: 'unsafe', reason: 'RECORD_UID_MISMATCH' }
    return { ...result, token: record.token, processToken: record.processToken,
      state: result.alive === true ? 'live' : result.alive === false ? 'dead' : 'unknown' }
  } catch (error) {
    return { ...result, state: error.code === 'ENOENT' ? 'missing' : 'unknown', reason: error.code }
  } finally { if (fd !== undefined) closeSync(fd) }
}
function inspectRecovery(root) {
  const file = path.join(root, '.recovery')
  try {
    if (!safeDirectory(file)) return { file, kind: 'recovery', state: 'unsafe', pid: null, alive: null }
    const record = inspect(path.join(file, 'owner.json'), 'recovery')
    // A directory with missing/truncated metadata is ambiguous, never vacant.
    return { ...record, state: record.state === 'missing' ? 'malformed' : record.state }
  } catch (error) {
    return { file, kind: 'recovery', state: error.code === 'ENOENT' ? 'missing' : 'unknown',
      pid: null, alive: null, reason: error.code }
  }
}
function writeExclusive(file, record) {
  try { writeFileSync(file, JSON.stringify(record), { flag: 'wx', mode: 0o600 }); return true }
  catch (error) { if (error.code === 'EEXIST') return false; throw error }
}

// Serialize only reclamation. Publish a COMPLETE nonempty directory by rename:
// rename cannot replace an existing nonempty directory. Keep a nonempty tomb
// keyed by the old owner's unique token, including on release. A delayed reader
// of that owner can then never rename a later live gate (ENOTEMPTY). Unlike a
// plain stale-file rename, this supplies an atomic contender barrier. The gate
// itself is recoverable by the same rule after a proven-dead owner.
function acquireRecovery(root) {
  const record = owner('recovery')
  const stage = path.join(root, `.recovery-stage-${record.token}`)
  const gate = path.join(root, '.recovery')
  const tomb = token => path.join(root, `.recovery-tomb-${token}`)
  mkdirSync(stage, { mode: 0o700 })
  try {
    writeExclusive(path.join(stage, 'owner.json'), record)
    for (let attempt = 0; attempt < 2; attempt++) {
      const previous = inspectRecovery(root)
      if (previous.state !== 'missing') {
        if (previous.state !== 'dead') return null
        try { renameSync(gate, tomb(previous.token)) }
        catch (error) { if (conflicts.has(error.code)) return null; throw error }
      }
      try {
        renameSync(stage, gate)
        return () => {
          if (inspectRecovery(root).token === record.token) renameSync(gate, tomb(record.token))
        }
      } catch (error) { if (!conflicts.has(error.code)) throw error }
    }
    return null
  } finally { rmSync(stage, { recursive: true, force: true }) }
}
function reap(root, file, kind) {
  const release = acquireRecovery(root)
  if (!release) return false
  try {
    // Re-read and re-probe PID under the gate; never act on an old observation.
    const current = inspect(file, kind)
    if (current.state !== 'dead') return false
    if (kind === 'leader' && activeCompatibilityWork(root, current.token).length) return false
    renameSync(file, path.join(root, `.reaped-${path.basename(file)}-${current.token}-${randomUUID()}`))
    return true
  } finally { release() }
}
function releaseOwned(file, record) {
  const current = inspect(file, record.kind)
  if (current.token === record.token && current.processToken === processToken && current.pid === process.pid) {
    if (record.kind === 'leader' && activeCompatibilityWork(path.dirname(file), record.token).length) return
    unlinkSync(file)
  }
}
export function reviewCompatibilityLockDiagnostics() {
  const root = initialize()
  return { root, stateRoot: stateRoot(), leader: inspect(path.join(root, 'leader'), 'leader'), recovery: inspectRecovery(root),
    promotion: inspectPromotionReservation(),
    activities: readdirSync(root).filter(name => name.startsWith('activity-'))
      .map(name => inspect(path.join(root, name), 'activity')) }
}
export function reviewCompatibilityBusy({ promotionToken = null } = {}) {
  const root = initialize()
  const reservation = inspectPromotionReservationAt(stateRoot())
  if (reservation.state !== 'missing'
    && !(reservation.state === 'reserved' && promotionToken === reservation.token)) return true
  let busy = false
  for (const name of readdirSync(root).filter(name => name.startsWith('activity-'))) {
    const file = path.join(root, name)
    const current = inspect(file, 'activity')
    if (current.state === 'missing') continue
    if (current.state === 'dead' && reap(root, file, 'activity')) continue
    if (inspect(file, 'activity').state !== 'missing') busy = true
  }
  return busy
}
export function beginReviewActivity(kind) {
  if (!/^[a-z0-9-]+$/i.test(kind)) throw new Error('Invalid Review activity kind')
  const root = initialize()
  const record = owner('activity')
  const file = path.join(root, `activity-${kind}-${record.token}`)
  writeExclusive(file, record)
  let active = true
  return () => { if (active) { releaseOwned(file, record); active = false } }
}
export function acquireReviewCompatibilityLeader({ promotionToken = null } = {}) {
  const root = initialize()
  const file = path.join(root, 'leader')
  const record = owner('leader')
  if (!writeExclusive(file, record)) {
    if (inspect(file, 'leader').state === 'dead') reap(root, file, 'leader')
    // O_EXCL remains the admission authority, even when another reaper won.
    if (!writeExclusive(file, record)) return null
  }
  const lease = Object.freeze({})
  leases.add(lease)
  leaseRecords.set(lease, record)
  leaseRoots.set(lease, root)
  // All callers (scanner, one-shot compatibility, automatic/manual backfill)
  // acquire this same leader BEFORE checking reservation. Never reap a
  // promotion based on its original API PID; the executor can outlive it.
  const reservation = inspectPromotionReservation()
  if (reservation.state !== 'missing' && !(reservation.state === 'reserved' && promotionToken === reservation.token)) {
    leases.delete(lease)
    releaseOwned(file, record)
    return null
  }
  return { lease, release() { if (leases.delete(lease)) releaseOwned(file, record) } }
}
export function validReviewCompatibilityLease(lease) { return leases.has(lease) }

function activeCompatibilityWork(root, token) {
  return readdirSync(root).filter(name => name.startsWith(`.compatibility-work-${token}-`))
    .sort().map(name => path.join(root, name))
}
function readCompatibilityWorker(directory) {
  if (!safeDirectory(directory)) throw new Error('Unsafe compatibility work evidence')
  const fd = openSync(path.join(directory, 'worker.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > 4096 || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw new Error('Unsafe compatibility worker')
    const identity = JSON.parse(readFileSync(fd, 'utf8'))
    if (!Number.isInteger(identity?.pid) || identity.pid <= 0 || identity.pid > 0x7fffffff
      || typeof identity.bootId !== 'string' || !identity.bootId
      || typeof identity.startId !== 'string' || !identity.startId) throw new Error('Invalid compatibility worker')
    return identity
  } finally { closeSync(fd) }
}
async function waitForCompatibilityGroupExit(pid) {
  // SIGKILL delivery and the direct child's exit do not prove its descendants
  // have exited. Keep custody while observing the same group drain. This is a
  // bounded disposal grace, not a retry of comparison or lock admission.
  const deadline = performance.now() + 5000
  while ((await reviewProcessGroupMembers(pid)).length) {
    if (performance.now() >= deadline) return false
    await yieldFor(20)
  }
  return true
}
// Reserve BEFORE fork. A parent-PID reap must never hide an independent
// scanner/backfill executor. Missing worker metadata is a blocked spawn window.
export function beginReviewCompatibilityWork(lease) {
  if (!validReviewCompatibilityLease(lease)) throw new Error('Invalid compatibility lease')
  const record = leaseRecords.get(lease)
  const root = initialize()
  if (activeCompatibilityWork(root, record.token).length) return null
  const id = randomUUID()
  const directory = path.join(root, `.compatibility-work-${record.token}-${id}`)
  mkdirSync(directory, { mode: 0o700 })
  durableRecord(path.join(directory, 'launch.json'), { version: 1, leaderToken: record.token, createdAt: new Date().toISOString() })
  syncDirectory(root)
  return {
    record(identity) {
      durableRecord(path.join(directory, 'worker.json'), identity)
      syncDirectory(directory)
    },
    async finish({ notStarted = false, pid } = {}) {
      if (notStarted) {
        // The live parent knows it never sent business input and has reaped
        // its own child. Still require the detached group to be empty.
        if (pid && !await waitForCompatibilityGroupExit(pid)) return false
      } else {
        const identity = readCompatibilityWorker(directory)
        if (await matchingReviewProcess(identity) !== 'dead'
          || !await waitForCompatibilityGroupExit(identity.pid)) return false
      }
      renameSync(directory, path.join(root, `.compatibility-closed-${id}`))
      syncDirectory(root)
      return true
    },
  }
}
// Reclaim only a proven-dead owner AND every recorded worker/group. Never kill
// a live compatibility job to admit publishing, and never guess across fork.
export async function reconcileDeadReviewCompatibilityLeader() {
  const root = initialize()
  const file = path.join(root, 'leader')
  const before = inspect(file, 'leader')
  if (before.state !== 'dead') return false
  const jobs = activeCompatibilityWork(root, before.token)
  if (!jobs.length) return false
  let identities
  try {
    identities = jobs.map(readCompatibilityWorker)
    for (const identity of identities) {
      if (await matchingReviewProcess(identity) !== 'dead'
        || (await reviewProcessGroupMembers(identity.pid)).length) return false
    }
  } catch { return false }
  const release = acquireRecovery(root)
  if (!release) return false
  try {
    const current = inspect(file, 'leader')
    if (current.state !== 'dead' || current.token !== before.token
      || JSON.stringify(activeCompatibilityWork(root, before.token)) !== JSON.stringify(jobs)) return false
    for (let i = 0; i < jobs.length; i++) {
      if (JSON.stringify(readCompatibilityWorker(jobs[i])) !== JSON.stringify(identities[i])) return false
    }
    for (const job of jobs) renameSync(job, path.join(root, `.compatibility-orphan-closed-${randomUUID()}`))
    renameSync(file, path.join(root, `.reaped-leader-${current.token}-${randomUUID()}`))
    syncDirectory(root)
    return true
  } finally { release() }
}

function syncDirectory(directory) {
  const fd = openSync(directory, constants.O_RDONLY)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}
function durableRecord(file, record) {
  const fd = openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600)
  try { writeFileSync(fd, JSON.stringify(record)); fsyncSync(fd) } finally { closeSync(fd) }
}
export function inspectPromotionReservation() {
  return inspectPromotionReservationAt(stateRoot())
}

function inspectPromotionReservationAt(root, { ordinaryOnly = false } = {}) {
  const directory = path.join(root, 'promotion')
  try {
    if (!safeDirectory(directory)) return { state: 'unsafe' }
    const file = path.join(directory, 'reservation.json')
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    let record
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 4096) return { state: 'unsafe' }
      record = JSON.parse(readFileSync(fd, 'utf8'))
    } finally { closeSync(fd) }
    if (!record || Object.hasOwn(record, 'state') || record.version !== 1 || !uuid.test(record.token) || !uuid.test(record.operationId)
      || typeof record.dbIdentity !== 'string' || !path.isAbsolute(record.dbIdentity)
      || typeof record.releaseIdentity !== 'string' || typeof record.createdAt !== 'string'
      || !Number.isFinite(Date.parse(record.createdAt))) return { state: 'malformed' }
    if (ordinaryOnly && Object.hasOwn(record, 'rollback')) return { state: 'rollback' }
    // Active pointer replacements are atomic; the original record and each
    // handoff remain append-only evidence. Only explicit retry changes it.
    let active
    let activeExists = false
    try {
      const fd = openSync(path.join(directory, 'active.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        activeExists = true
        const stat = fstatSync(fd)
        if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 4096) return { state: 'unsafe' }
        active = JSON.parse(readFileSync(fd, 'utf8'))
      } finally { closeSync(fd) }
    }
    catch (error) { if (error.code !== 'ENOENT') return { state: 'malformed' } }
    if (activeExists) {
      if (!active || Object.hasOwn(active, 'state') || active.token !== record.token || !uuid.test(active.operationId)
        || active.dbIdentity !== record.dbIdentity || active.releaseIdentity !== record.releaseIdentity
        || typeof active.createdAt !== 'string' || !Number.isFinite(Date.parse(active.createdAt))) return { state: 'malformed' }
      if (ordinaryOnly && Object.hasOwn(active, 'rollback')) return { state: 'rollback' }
      record = active
    }
    return { ...record, state: 'reserved' }
  } catch (error) {
    // A published reservation directory with missing metadata is ambiguous.
    if (error.code === 'ENOENT') {
      try { lstatSync(directory); return { state: 'malformed' } }
      catch (missing) { if (missing.code === 'ENOENT') return { state: 'missing' } }
    }
    return { state: 'unknown', reasonCode: error.code || 'INVALID_JSON' }
  }
}
function reservationUnderLeader(lease) {
  const root = leaseRoots.get(lease)
  const owner = leaseRecords.get(lease)
  if (!validReviewCompatibilityLease(lease) || !root || !owner) {
    throw new Error('Rollback recovery requires the current Review leader lease')
  }
  const leader = inspect(path.join(root, 'leader'), 'leader')
  if (leader.state !== 'live' || leader.token !== owner.token || leader.processToken !== owner.processToken) {
    throw new Error('Rollback recovery lost the Review leader lease')
  }
  return inspectPromotionReservationAt(stateRoot())
}

export function assertUnreservedRollbackRecovery(lease) {
  if (reservationUnderLeader(lease).state !== 'missing') {
    throw new Error('Rollback recovery requires a vacant Review reservation')
  }
}

function entryIdentity(file, strong = true) {
  const entry = lstatSync(file, { bigint: true, throwIfNoEntry: false })
  if (!entry) return null
  const identity = `${entry.dev}:${entry.ino}`
  return strong ? `${identity}:${entry.size}:${entry.mtimeNs}:${entry.ctimeNs}` : identity
}

function rollbackSlotStamp(directory) {
  return JSON.stringify([
    entryIdentity(directory, false),
    entryIdentity(path.join(directory, 'reservation.json')),
    entryIdentity(path.join(directory, 'active.json')),
  ])
}

function slotChanged(cause) {
  return Object.assign(new Error('Rollback reservation changed', { cause }), { code: 'SLOT_CHANGED' })
}

export function bindRollbackReservation(lease, config, slot) {
  if (!validReviewCompatibilityLease(lease) || !isPromotionBootstrapConfig(config)) {
    throw new Error('Rollback recovery requires a real leader lease and trusted service configuration')
  }
  if (!leaseRoots.get(lease)) throw new Error('Rollback recovery requires a real leader lease')
  const directory = path.join(stateRoot(), 'promotion')
  const authority = Object.freeze({})
  rollbackAuthorities.set(authority, {
    directory,
    stamp: rollbackSlotStamp(directory),
    bankPath: config.dbPath,
    assetsPath: config.paperAssetsDir,
    lease,
    bank: realpathSync(config.dbPath),
    assets: realpathSync(config.paperAssetsDir),
    reviewPath: config.reviewDbPath,
    review: realpathSync(config.reviewDbPath),
    release: config.releaseIdentity,
    slot: { ...slot, rollback: { ...slot.rollback } },
  })
  assertRollbackReservation(authority, config.dbPath, config.paperAssetsDir, slot.rollback.paperId, slot.rollback.targetVersion)
  return authority
}

function validRollbackRequest(request) {
  return request && /^paper-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(request.paperId)
    && [request.expectedVersion, request.targetVersion].every(version => typeof version === 'string' && /^v[1-9]\d*$/u.test(version))
    && request.expectedVersion !== request.targetVersion
}

export function assertRollbackReservation(authority, bankPath, assetsPath, paperId, targetVersion, expectedVersion) {
  const context = rollbackAuthorities.get(authority)
  if (!context || !bankPath || context.bank !== realpathSync(bankPath)
    || context.assets !== realpathSync(assetsPath) || context.review !== realpathSync(context.reviewPath)) {
    throw Object.assign(new Error('Rollback recovery authority does not match the bank'), { code: 'SLOT_CHANGED' })
  }
  let active
  try {
    if (rollbackSlotStamp(context.directory) !== context.stamp) throw slotChanged()
    active = reservationUnderLeader(context.lease)
    if (rollbackSlotStamp(context.directory) !== context.stamp) throw slotChanged()
  } catch (cause) { throw slotChanged(cause) }
  const { slot } = context
  if (active.state !== 'reserved' || active.token !== slot.token || active.operationId !== slot.operationId
    || active.createdAt !== slot.createdAt || active.dbIdentity !== context.review || active.dbIdentity !== slot.dbIdentity
    || active.releaseIdentity !== context.release || active.releaseIdentity !== slot.releaseIdentity
    || !validRollbackRequest(active.rollback) || active.rollback.paperId !== paperId || active.rollback.paperId !== slot.rollback.paperId
    || active.rollback.targetVersion !== targetVersion || active.rollback.targetVersion !== slot.rollback.targetVersion
    || active.rollback.expectedVersion !== slot.rollback.expectedVersion
    || (expectedVersion !== undefined && active.rollback.expectedVersion !== expectedVersion)) {
    throw Object.assign(new Error('Rollback reservation changed'), { code: 'SLOT_CHANGED' })
  }
  return active.rollback
}

export function reservePromotionSlot(lease, { operationId, dbIdentity, releaseIdentity, rollback = null }) {
  if (!validReviewCompatibilityLease(lease) || inspectPromotionReservation().state !== 'missing') return null
  const root = stateRoot()
  // A rollback's client-generated ID also locates its archived reservation after a lost response.
  if (rollback && !uuid.test(operationId)) throw new Error('Invalid rollback operation ID')
  const token = rollback ? operationId : randomUUID()
  if (rollback && rollbackSlotRecord(operationId)) throw new Error('Rollback operation already exists')
  const stage = path.join(root, `.promotion-stage-${token}`)
  // A stage is never authoritative; one left by a crash (it now survives reboots) is discarded.
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(stage, { mode: 0o700 })
  const record = { version: 1, token, operationId, dbIdentity: realpathSync(dbIdentity),
    releaseIdentity, createdAt: new Date().toISOString(), ...(rollback ? { rollback } : {}) }
  try {
    durableRecord(path.join(stage, 'reservation.json'), record)
    syncDirectory(stage)
    renameSync(stage, path.join(root, 'promotion'))
    syncDirectory(root)
    return record
  } finally { rmSync(stage, { recursive: true, force: true }) }
}
// A host reboot clears /tmp, and with it the slot of an operation that every
// process of the previous boot held. Without its slot that operation can never
// be reconciled, and it fences every later publication (2026-12-08 incident:
// one Owner staff publication failed on 12-06, the host rebooted on 12-07, and
// all publications answered BUSY). Restore that exact slot, same token, with a
// restoration record as evidence, so the normal explicit retry can hand it off.
// The caller proves the boot changed; a closed slot of the same token stays closed.
export function restoreRebootedPromotionSlot(lease, { token, operationId, dbIdentity, releaseIdentity, ownerBootId, currentBootId }) {
  if (!validReviewCompatibilityLease(lease) || inspectPromotionReservation().state !== 'missing') return null
  if (!uuid.test(token) || !uuid.test(operationId) || typeof releaseIdentity !== 'string'
    || typeof ownerBootId !== 'string' || !ownerBootId || typeof currentBootId !== 'string' || !currentBootId
    || ownerBootId === currentBootId) throw new Error('Invalid rebooted promotion slot restoration')
  const root = stateRoot()
  if (lstatSync(path.join(root, `.promotion-closed-${token}`), { throwIfNoEntry: false })) return null
  const stage = path.join(root, `.promotion-stage-${token}`)
  // A crash between mkdir and cleanup must not make every later restore fail.
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(stage, { mode: 0o700 })
  const createdAt = new Date().toISOString()
  const record = { version: 1, token, operationId, dbIdentity: realpathSync(dbIdentity), releaseIdentity, createdAt }
  try {
    durableRecord(path.join(stage, 'reservation.json'), record)
    durableRecord(path.join(stage, rebootRestorationName), { operationId, token, ownerBootId, currentBootId, restoredAt: createdAt })
    syncDirectory(stage)
    renameSync(stage, path.join(root, 'promotion'))
    syncDirectory(root)
    return record
  } finally { rmSync(stage, { recursive: true, force: true }) }
}
const rebootRestorationName = 'reboot-restoration.json'
// The restoration record of the active slot, or null when it was not restored.
export function promotionSlotRebootRestoration(token) {
  const reservation = inspectPromotionReservation()
  if (reservation.state !== 'reserved' || reservation.token !== token) return null
  const file = path.join(stateRoot(), 'promotion', rebootRestorationName)
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > 4096 || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw new Error('Unsafe reboot restoration record')
      const record = JSON.parse(readFileSync(fd, 'utf8'))
      if (record?.token !== token || typeof record.ownerBootId !== 'string' || typeof record.currentBootId !== 'string') {
        throw new Error('Malformed reboot restoration record')
      }
      return record
    } finally { closeSync(fd) }
  } catch (error) { if (error.code === 'ENOENT') return null; throw error }
}
// Append-only process evidence. No truncation window in the sole slot record.
export function recordPromotionSlotProcess(token, role, identity) {
  if (!/^(supervisor|executor)(?:-inspect-[a-f0-9-]{36})?$/.test(role)) throw new Error('Invalid promotion process role')
  const reservation = inspectPromotionReservation()
  if (reservation.state !== 'reserved' || reservation.token !== token) throw new Error('Promotion reservation mismatch')
  const directory = path.join(stateRoot(), 'promotion')
  durableRecord(path.join(directory, `${reservation.operationId}-${role}.json`), identity)
  syncDirectory(directory)
}
export function readPromotionSlotProcess(token, role) {
  const reservation = inspectPromotionReservation()
  if (reservation.state !== 'reserved' || reservation.token !== token) return null
  if (!/^(supervisor|executor)(?:-inspect-[a-f0-9-]{36})?$/.test(role)) throw new Error('Invalid promotion process role')
  const file = path.join(stateRoot(), 'promotion', `${reservation.operationId}-${role}.json`)
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > 4096 || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw new Error('Unsafe process evidence')
      const record = JSON.parse(readFileSync(fd, 'utf8'))
      if (!record || !Number.isInteger(record.pid) || record.pid < 1 || record.pid > 0x7fffffff
        || typeof record.bootId !== 'string' || !record.bootId
        || typeof record.startId !== 'string' || !record.startId) throw new Error('Malformed process evidence')
      return record
    } finally { closeSync(fd) }
  } catch (error) { if (error.code === 'ENOENT') return null; throw error }
}
export function promotionSlotProcessRecords(token) {
  const reservation = inspectPromotionReservation()
  if (reservation.state !== 'reserved' || reservation.token !== token) throw new Error('Promotion reservation mismatch')
  const directory = path.join(stateRoot(), 'promotion')
  return readdirSync(directory).filter(name => name.startsWith(`${reservation.operationId}-`))
    .map(name => readPromotionSlotProcess(token, name.slice(37, -5)))
}
export function handoffPromotionSlot(lease, token, operationId) {
  const current = inspectPromotionReservation()
  if (!validReviewCompatibilityLease(lease) || current.state !== 'reserved'
    || current.token !== token || !uuid.test(operationId)) throw new Error('Invalid promotion slot handoff')
  const directory = path.join(stateRoot(), 'promotion')
  const record = { version: 1, token, operationId, dbIdentity: current.dbIdentity,
    releaseIdentity: current.releaseIdentity, createdAt: new Date().toISOString() }
  durableRecord(path.join(directory, `handoff-${operationId}.json`), { ...record, previousOperationId: current.operationId })
  const stage = path.join(directory, `.active-${operationId}`)
  durableRecord(stage, record)
  renameSync(stage, path.join(directory, 'active.json'))
  syncDirectory(directory)
  return {
    ...record,
    rollback() {
      const active = inspectPromotionReservation()
      if (!validReviewCompatibilityLease(lease) || active.state !== 'reserved'
        || active.token !== token || active.operationId !== operationId) throw new Error('Invalid promotion handoff rollback')
      // Only the live admission stack, before any fork and with no new DB row,
      // may undo its pointer. A crashed stack leaves the ambiguous gap fenced.
      const previous = { ...record, operationId: current.operationId, createdAt: current.createdAt }
      durableRecord(path.join(directory, `rollback-${operationId}.json`), previous)
      const restore = path.join(directory, `.rollback-${operationId}`)
      durableRecord(restore, previous)
      renameSync(restore, path.join(directory, 'active.json'))
      syncDirectory(directory)
    },
  }
}
// Only terminal durable reconciliation plus proven process-tree exit can call
// this seam. Preserve the complete directory as a nonempty audit tombstone.
export function rollbackSlotRecord(operationId) {
  if (!uuid.test(operationId)) throw new Error('Invalid rollback operation ID')
  const active = inspectPromotionReservation()
  if (active.state === 'reserved' && active.operationId === operationId) {
    const receiptInstalled = Boolean(lstatSync(path.join(stateRoot(), 'promotion', 'rollback-result.json'),
      { throwIfNoEntry: false }))
    return { active: true, record: active, receiptInstalled }
  }
  const directory = path.join(stateRoot(), `.promotion-closed-${operationId}`)
  try {
    if (!safeDirectory(directory)) throw new Error('Unsafe closed rollback reservation')
  } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  const record = JSON.parse(readFileSync(path.join(directory, 'reservation.json'), 'utf8'))
  if (record.operationId !== operationId || record.token !== operationId) throw new Error('Rollback identity mismatch')
  return { active: false, record, outcome: JSON.parse(readFileSync(path.join(directory, 'rollback-result.json'), 'utf8')) }
}

export function releasePromotionSlot(token) {
  const root = stateRoot()
  const current = inspectPromotionReservationAt(root, { ordinaryOnly: true })
  if (current.state !== 'reserved' || current.token !== token) return false
  renameSync(path.join(root, 'promotion'), path.join(root, `.promotion-closed-${token}`))
  syncDirectory(root)
  return true
}

const rollbackWitnessName = 'retained-tree-witness.json'

function rollbackEvidenceChanged(cause) {
  return Object.assign(new Error('Rollback retained tree evidence changed', { cause }), {
    code: 'ROLLBACK_EVIDENCE_AMBIGUOUS',
  })
}

function rollbackWitnessContext(authority) {
  const context = rollbackAuthorities.get(authority)
  if (!context) throw slotChanged()
  const { directory, slot, bankPath, assetsPath } = context
  const { paperId, expectedVersion, targetVersion } = slot.rollback
  const assertActive = () => assertRollbackReservation(authority, bankPath, assetsPath, paperId, targetVersion, expectedVersion)
  assertActive()
  return { file: path.join(directory, rollbackWitnessName), directory, slot, assertActive }
}

export function observeRollbackWitness(authority) {
  const { file, slot, assertActive } = rollbackWitnessContext(authority)
  try {
    const observation = observePublicationJson(file, { role: 'rollback witness', privateFileLimit: 4096 })
    const value = observation.value
    if (!value) return null
    const { paperId, expectedVersion, targetVersion } = slot.rollback
    const validRef = (ref, versionName) => ref?.paperId === paperId && ref.versionName === versionName
      && Number.isSafeInteger(ref.sourceAssetVersion) && ref.sourceAssetVersion > 0
      && /^sha256:[a-f0-9]{64}$/u.test(ref.publicationDigest)
    const committed = value.outcomeStatus === 'committed'
    if (value.schemaVersion !== 'rollback-retained-tree-witness-v1' || value.operationId !== slot.operationId
      || value.token !== slot.token || value.paperId !== paperId || value.expectedVersion !== expectedVersion
      || value.targetVersion !== targetVersion || !/^\d+:\d+$/u.test(value.rootIdentity)
      || !/^[a-f0-9]{64}$/u.test(value.treeDigest) || !/^[a-f0-9]{64}$/u.test(value.metadataDigest)
      || !validRef(value.retainedRef, expectedVersion)
      || !validRef(value.targetRef, targetVersion)
      || !validRef(value.currentRef, committed ? targetVersion : expectedVersion)
      || (committed ? value.role !== 'persistent_backup' || !/^\.rollback-backups\/[a-f0-9-]+$/u.test(value.relativePath)
        : value.outcomeStatus !== 'not_committed' || value.role !== 'restored_latest' || value.relativePath !== 'latest')) {
      throw rollbackEvidenceChanged()
    }
    return {
      ...observation,
      assertUnchanged() {
        assertActive()
        try { observation.assertUnchanged() } catch (cause) { throw rollbackEvidenceChanged(cause) }
      },
    }
  } catch (cause) {
    if (cause.code === 'ROLLBACK_EVIDENCE_AMBIGUOUS') throw cause
    throw rollbackEvidenceChanged(cause)
  }
}

export function writeRollbackWitness(authority, { relativePath, outcomeStatus, currentRef, targetRef, tree }) {
  const { file, directory, slot, assertActive } = rollbackWitnessContext(authority)
  const refFields = ({ paperId, versionName, sourceAssetVersion, publicationDigest }) =>
    ({ paperId, versionName, sourceAssetVersion, publicationDigest })
  const value = {
    schemaVersion: 'rollback-retained-tree-witness-v1',
    operationId: slot.operationId, token: slot.token, ...slot.rollback,
    outcomeStatus, role: outcomeStatus === 'committed' ? 'persistent_backup' : 'restored_latest', relativePath,
    retainedRef: refFields(tree.ref), currentRef: refFields(currentRef), targetRef: refFields(targetRef),
    rootIdentity: tree.rootIdentity, treeDigest: tree.digest, metadataDigest: tree.metadataDigest,
  }
  try {
    const previous = observeRollbackWitness(authority)
    if (previous) {
      if (!previous.bytes.equals(Buffer.from(`${JSON.stringify(value, null, 2)}\n`))) throw rollbackEvidenceChanged()
      const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stat = fstatSync(fd, { bigint: true })
        if (`${stat.dev}:${stat.ino}` !== previous.inode) throw rollbackEvidenceChanged()
        fsyncSync(fd)
      } finally { closeSync(fd) }
      syncDirectory(directory)
      previous.assertUnchanged()
      return previous
    }
    const installed = writePublicationJournal(file, value)
    const observed = observeRollbackWitness(authority)
    if (!observed || observed.identity !== installed.identity) throw rollbackEvidenceChanged()
    assertActive()
    return observed
  } catch (cause) {
    if (['ROLLBACK_EVIDENCE_AMBIGUOUS', 'SLOT_CHANGED'].includes(cause.code)) throw cause
    throw rollbackEvidenceChanged(cause)
  }
}

export function releaseRollbackSlot(authority, outcome, { beforeReceipt } = {}) {
  if (typeof beforeReceipt !== 'function') throw rollbackEvidenceChanged()
  const context = rollbackAuthorities.get(authority)
  if (!context) throw slotChanged()
  const { directory, slot, bankPath, assetsPath } = context
  const { paperId, expectedVersion, targetVersion } = slot.rollback
  const assertReady = () => {
    assertRollbackReservation(authority, bankPath, assetsPath, paperId, targetVersion, expectedVersion)
    try { assertNoOwnershipJournal(assetsPath, paperId) }
    catch (cause) { throw rollbackEvidenceChanged(cause) }
    beforeReceipt()
  }
  const receipt = path.join(directory, 'rollback-result.json')
  const staged = path.join(directory, `.rollback-result-${randomUUID()}`)
  const payload = Buffer.from(JSON.stringify(outcome))
  let stagedInode
  let installed = false
  let installing = false
  try {
    assertReady()
    if (entryIdentity(receipt)) {
      installed = true
      throw slotChanged()
    }
    const fd = openSync(staged, 'wx', 0o600)
    let stagedStamp
    try {
      const stat = fstatSync(fd, { bigint: true })
      stagedInode = `${stat.dev}:${stat.ino}`
      writeFileSync(fd, payload)
      stagedStamp = entryIdentity(staged)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    assertReady()
    if (entryIdentity(staged, false) !== stagedInode || entryIdentity(staged) !== stagedStamp
      || entryIdentity(receipt)) throw slotChanged()
    installing = true
    renameSync(staged, receipt)
    installed = true
    const installedObservation = observePublicationJournal(receipt, { expectedBytes: payload })
    if (installedObservation.inode !== stagedInode) throw slotChanged()
    syncDirectory(directory)
    assertReady()
    installedObservation.assertUnchanged()
    const root = path.dirname(directory)
    const closed = path.join(root, `.promotion-closed-${slot.token}`)
    try { renameSync(directory, closed) }
    catch (error) {
      // Names can change even when rename returns an error. The receipt
      // remains authoritative and must never be installed again.
      try {
        const archived = observePublicationJson(path.join(closed, 'rollback-result.json'), { expectedBytes: payload })
        if (archived.inode === installedObservation.inode && !entryIdentity(directory, false)) {
          error.rollbackArchiveInstalled = true
        }
      } catch {}
      throw error
    }
    syncDirectory(root)
    return true
  } catch (error) {
    if (!installed && installing) {
      try { installed = Boolean(entryIdentity(receipt)) }
      catch { installed = true }
    }
    if (installed) error.rollbackReceiptInstalled = true
    else if (stagedInode) {
      try {
        if (entryIdentity(staged, false) === stagedInode) unlinkSync(staged)
      } catch {}
    }
    throw error
  }
}
export function closedPromotionSlot(token, operationId, dbIdentity, { sync = false } = {}) {
  if (!uuid.test(token) || !uuid.test(operationId)) return false
  const directory = path.join(stateRoot(), `.promotion-closed-${token}`)
  const read = name => {
    const fd = openSync(path.join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > 4096 || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw new Error('Unsafe closed receipt')
      return JSON.parse(readFileSync(fd, 'utf8'))
    } finally { closeSync(fd) }
  }
  try {
    if (!safeDirectory(directory)) return false
    const original = read('reservation.json')
    let active
    try { active = read('active.json') } catch (error) { if (error.code !== 'ENOENT') return false }
    const current = active || original
    const matches = original.token === token && current.token === token
      && current.operationId === operationId && current.dbIdentity === dbIdentity
    // The supervisor could have exited between the slot rename and fsync.
    if (matches && sync) syncDirectory(path.dirname(directory))
    return matches
  } catch { return false }
}
