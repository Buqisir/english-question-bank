// BUB-577: after a release whose validation code changed, every paper's first open validates in
// full again (~2.6 s of CPU on the largest paper). This validates the papers readers actually open
// ahead of them, into the on-disk cache (validatedConsumptionCache.mjs).
//
// Which papers: the entries another release left in that cache, most recently used first. An entry
// exists only because someone opened that paper, a hit touches its mtime, and the daily pass drops
// entries unused for 30 days. No separate list to maintain. A warmed entry keeps the old entry's
// mtime, so warming never counts as use.
//
// One paper per process (scripts/warm-canonical-validated-cache.mjs): its memory goes back to the
// host after each, and the service decides before each one whether the host is quiet enough.
import { cpus, loadavg, setPriority } from 'node:os'
import { spawn } from 'node:child_process'
import { utimesSync } from 'node:fs'
import path from 'node:path'
import { runNamed } from '../observability.mjs'
import {
  canonicalValidationCacheState, createCapturingValidationCache, createFileSystemCanonicalPublicationStore,
  canonicalVersionDirectory, immutablePublicationSourceForConsumption, loadPaperForConsumptionSync,
} from './publication.mjs'
import {
  readValidatedEntryFile, readValidatedEntryHeader, takeVersionFingerprint, validatedEntryPath, writeValidatedConsumption,
} from './validatedConsumptionCache.mjs'
import { listValidatedEntries } from './validatedCachePrune.mjs'
import { promotionMemoryHeadroom, readCgroupMemory } from '../import-review/promotionMemoryGate.mjs'

export const VALIDATED_CACHE_WARM = Object.freeze({
  papers: 20,
  firstDelayMs: 3 * 60 * 1000, // past the startup index builds
  gapMs: 20_000,
  busyRetryMs: 60_000,
  // Give up before the daily pass (90 min after start) deletes the entries this works from.
  giveUpMs: 75 * 60 * 1000,
  timeoutMs: 120_000,
  // One validation peaks at ~410 MB; the page-cache floor is the publication gate's.
  memory: Object.freeze({ reserveMb: 450, cacheFloorMb: 350 }),
  // One-minute load per core. PDF packs, dictionary writes and rebuilds each keep a core busy.
  maxLoadPerCore: 0.35,
  // One paper that throws, runs out of memory or time is passed over; this many in a row end the pass.
  maxFailures: 2,
})

/**
 * Validates the most recently used entry that this release has not validated yet. `skip` holds the
 * entries already tried; `onStart(entry)` runs before the work on one. Returns { entry, outcome },
 * also when that paper throws, or { entry: null } when nothing is left.
 */
export function warmNextValidatedEntry({ cacheDir, assetsDir, db, identity, skip = [], onStart = () => {} }) {
  const [entry] = listValidatedEntries(cacheDir).entries
    .filter(({ file, relative }) => {
      const header = !skip.includes(relative) && readValidatedEntryHeader(file)
      return header && header.identity !== identity
    })
    .sort((left, right) => right.mtimeMs - left.mtimeMs || (left.relative < right.relative ? -1 : 1))
  if (!entry) return { entry: null }
  onStart(entry.relative)
  try {
    return { entry: entry.relative, outcome: warmEntry(entry, { cacheDir, assetsDir, db, identity }) }
  } catch (error) {
    return { entry: entry.relative, outcome: 'error', reason: String(error?.code || error?.message || error).slice(0, 200) }
  }
}

function warmEntry(entry, { cacheDir, assetsDir, db, identity }) {
  const request = readValidatedEntryFile(entry.file)?.request
  if (!request || typeof request !== 'object' || request.paperId !== entry.paperId) return 'unreadable'
  const store = createFileSystemCanonicalPublicationStore({ rootDir: assetsDir, db })
  // The version readers get now, which is a newer one after a publish. The request for a staff
  // version names it: once a newer version exists, nobody is sent to that one.
  if (request.version && db.prepare(`SELECT 1 FROM canonical_paper_publications AS mine JOIN canonical_paper_publications AS newer
    ON newer.paper_id = mine.paper_id AND newer.source_asset_version > mine.source_asset_version
    WHERE mine.paper_id = ? AND mine.version_name = ? AND mine.visibility = 'staff'`).get(request.paperId, request.version)) return 'superseded'
  const state = canonicalValidationCacheState(request, store, createCapturingValidationCache())
  if (!state) return 'unpublished'
  const file = validatedEntryPath(cacheDir, state.ref, state.key)
  if (file && readValidatedEntryHeader(file)?.identity === identity) return 'already'
  const versionDir = canonicalVersionDirectory(assetsDir, state.ref)
  const before = versionDir ? takeVersionFingerprint(versionDir) : null
  if (!before) return 'unstorable'
  const cache = createCapturingValidationCache()
  const result = loadPaperForConsumptionSync(request, { ...store, readPublishedRefs: () => state.refs }, undefined, cache)
  const captured = result?.disposition === 'ready' ? cache.captured() : null
  if (!captured || captured.key !== state.key) return `rejected: ${result?.disposition ?? 'failed'}`
  const outcome = writeValidatedConsumption({
    cacheDir, identity, cacheKey: state.key, ref: state.ref, request, versionDir, before, consumption: captured.consumption,
    publicationSource: immutablePublicationSourceForConsumption(captured.consumption), sourceAssetDigest: captured.consumption.sourceAssetDigest ?? null,
  })
  if (outcome === 'written') {
    try { utimesSync(file, new Date(entry.mtimeMs), new Date(entry.mtimeMs)) } catch { /* only its place in the order */ }
  }
  return outcome
}

/** Why the host is not quiet enough for a background validation now, or null. */
export function warmBlockedBy({ busy = () => null, memory = readCgroupMemory, load = () => loadavg()[0] / cpus().length, limits = VALIDATED_CACHE_WARM } = {}) {
  const reason = busy()
  if (reason) return reason
  if (load() > limits.maxLoadPerCore) return 'load'
  return promotionMemoryHeadroom(memory(), limits.memory).ok ? null : 'memory'
}

/**
 * Starts the pass once after a service start. `busy()` names main-thread or publication work in
 * progress. Off with QUESTION_BANK_CANONICAL_CACHE_WARM=off, or when the cache itself is off.
 */
export function startValidatedCacheWarm({
  rootDir, env = process.env, busy = () => null, blockedBy = () => warmBlockedBy({ busy }), log = () => {},
  limits = VALIDATED_CACHE_WARM, spawnProcess = spawn, now = () => Date.now(),
} = {}) {
  if (env.QUESTION_BANK_CANONICAL_CACHE_WARM === 'off' || env.QUESTION_BANK_CANONICAL_VALIDATED_CACHE === 'off') return { stop() {} }
  const started = now()
  const tried = []
  const outcomes = {}
  const waited = {}
  let timer = null
  let child = null
  let stopped = false
  let failures = 0 // in a row
  const later = delay => {
    if (stopped) return
    timer = setTimeout(() => runNamed('validated-cache-warm', next), delay)
    timer.unref?.()
  }
  const finish = reason => {
    stopped = true
    log('canonical-validated-cache-warm', { reason, tried: tried.length, outcomes, waited, ms: now() - started })
  }
  function next() {
    if (stopped) return
    if (tried.length >= limits.papers) return finish('limit')
    if (now() - started > limits.giveUpMs) return finish('gave-up')
    // Runs from a timer: anything thrown here would end the service. A locked database throws.
    let reason
    try { reason = blockedBy() } catch { reason = 'check-failed' }
    if (reason) {
      waited[reason] = (waited[reason] ?? 0) + 1
      return later(limits.busyRetryMs)
    }
    try { runOne() } catch (error) { finish(`failed: ${String(error?.message ?? error).slice(0, 500)}`) }
  }
  function runOne() {
    let stdout = ''
    let stderr = ''
    const current = child = spawnProcess(process.execPath, ['--max-old-space-size=512', path.join(rootDir, 'scripts/warm-canonical-validated-cache.mjs'),
      '--skip', JSON.stringify(tried)], { cwd: rootDir, env, stdio: ['ignore', 'pipe', 'pipe'] })
    current.once('error', error => done(error)) // first: with no file handle left there are no pipes
    try { setPriority(current.pid, 19) } catch { /* best effort */ }
    const timeout = setTimeout(() => current.kill('SIGKILL'), limits.timeoutMs)
    timeout.unref?.()
    let closed = false
    const done = error => {
      if (closed) return
      closed = true
      clearTimeout(timeout)
      child = null
      if (stopped) return
      const lines = stdout.split('\n').flatMap(line => { try { return [JSON.parse(line)] } catch { return [] } })
      const result = lines.at(-1) ?? {}
      if (result.entry === null) return finish('done')
      // Only the start line, or nothing: the process died on that paper.
      const outcome = result.outcome ?? 'died'
      if (result.entry) tried.push(result.entry)
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1
      failures = ['died', 'error'].includes(outcome) ? failures + 1 : 0
      if (failures) log('canonical-validated-cache-warm-failed', { entry: result.entry, outcome, reason: (result.reason || error?.message || stderr).slice(-500) })
      if (failures >= limits.maxFailures) return finish('failed')
      later(limits.gapMs)
    }
    if (!current.stdout) return // the error event says why
    current.stdout.on('data', chunk => { stdout += chunk })
    current.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4096) })
    current.once('close', () => done())
  }
  later(limits.firstDelayMs)
  return {
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      if (child) child.kill('SIGTERM')
    },
  }
}
