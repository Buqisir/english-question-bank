// BUB-504: the daily pass over the on-disk validated-consumption cache.
//
// 1. Removes what can no longer be served: unreadable headers, another
//    validator identity (an older release), entries unused for maxAgeDays,
//    entries whose version directory is gone, and temp files older than an hour.
// 2. Keeps the whole cache under its byte budget, least recently used first
//    (a hit touches its entry's mtime).
// 3. Audits a few surviving entries in turn (nix-store --verify style): a full
//    validation of the same version with the current code. An entry whose
//    files are unchanged but whose full validation now fails or differs is
//    deleted and counted as a mismatch, which the scheduler reports as an alert.
// Every step only deletes cache files; it never touches paper assets.
import {
  existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import path from 'node:path'
import {
  canonicalVersionDirectory,
  createCapturingValidationCache,
  createFileSystemCanonicalPublicationStore,
  immutablePublicationSourceForConsumption,
  loadPaperForConsumptionSync,
} from './publication.mjs'
import { stableStringify } from '../../shared/paper-canonical/stable.mjs'
import {
  readValidatedEntryFile,
  readValidatedEntryHeader,
  removeValidatedEntry,
  VALIDATED_CACHE_LIMITS,
  versionStatFingerprint,
} from './validatedConsumptionCache.mjs'

const AUDIT_STATE_FILE = '.audit-state.json'
const TEMP_MAX_AGE_MS = 60 * 60 * 1000

export function listValidatedEntries(cacheDir) {
  const entries = []
  const temps = []
  let papers
  try { papers = readdirSync(cacheDir, { withFileTypes: true }) } catch { return { entries, temps } }
  for (const paper of papers) {
    if (!paper.isDirectory()) continue
    const paperDir = path.join(cacheDir, paper.name)
    // A directory removed during the pass (by hand or by another pass) is skipped.
    const list = directory => {
      try { return readdirSync(directory, { withFileTypes: true }) } catch { return [] }
    }
    for (const version of list(paperDir)) {
      if (!version.isDirectory()) continue
      const versionDir = path.join(paperDir, version.name)
      for (const file of list(versionDir)) {
        if (!file.isFile()) continue
        const full = path.join(versionDir, file.name)
        let stat
        try { stat = statSync(full) } catch { continue }
        const item = { file: full, relative: `${paper.name}/${version.name}/${file.name}`, paperId: paper.name,
          versionName: version.name, size: stat.size, mtimeMs: stat.mtimeMs }
        if (file.name.includes('.tmp-')) temps.push(item)
        else entries.push(item)
      }
    }
  }
  return { entries, temps }
}

function readAuditState(cacheDir) {
  try {
    const value = JSON.parse(readFileSync(path.join(cacheDir, AUDIT_STATE_FILE), 'utf8'))
    return value && typeof value.audited === 'object' && value.audited ? value : { audited: {} }
  } catch {
    return { audited: {} }
  }
}

function writeAuditState(cacheDir, state) {
  const file = path.join(cacheDir, AUDIT_STATE_FILE)
  const temp = `${file}.tmp-${process.pid}`
  writeFileSync(temp, JSON.stringify(state), { mode: 0o600 })
  renameSync(temp, file)
}

// The cached payload, in the same JSON form the entry stores.
function payloadText(consumption, publicationSource) {
  return stableStringify(JSON.parse(JSON.stringify({ consumption, publicationSource })))
}

/**
 * Full validation of one entry's version with the current code. Returns
 * 'match', 'stale' (files changed since the entry was written: delete, not an
 * alarm) or 'mismatch' (same files, different or failing validation).
 */
export function auditValidatedEntry({ file, assetsDir }) {
  const body = readValidatedEntryFile(file)
  if (!body) return { outcome: 'stale', reason: 'unreadable' }
  const versionDir = canonicalVersionDirectory(assetsDir, body.ref)
  if (!versionDir) return { outcome: 'stale', reason: 'ref' }
  const before = versionStatFingerprint(versionDir)
  if (!before || before.text !== body.fingerprint) return { outcome: 'stale', reason: 'files changed' }
  const store = {
    ...createFileSystemCanonicalPublicationStore({ rootDir: assetsDir, db: null }),
    readPublishedRefs: () => ({ current: body.ref, latest: body.ref }),
  }
  const request = body.request && typeof body.request === 'object' ? body.request : { paperId: body.ref.paperId, consumerId: 'screen' }
  const cache = createCapturingValidationCache()
  let result
  try {
    result = loadPaperForConsumptionSync(request, store, undefined, cache)
  } catch (error) {
    result = { disposition: 'error', diagnostics: [{ code: error?.code || 'ERROR' }] }
  }
  const after = versionStatFingerprint(versionDir)
  if (!after || after.text !== body.fingerprint) return { outcome: 'stale', reason: 'files changed during audit' }
  const captured = result?.disposition === 'ready' ? cache.captured() : null
  if (!captured) return { outcome: 'mismatch', reason: `full validation ${result?.disposition ?? 'failed'}` }
  if (captured.key !== body.cacheKey) return { outcome: 'mismatch', reason: 'key differs' }
  const fresh = payloadText(captured.consumption, immutablePublicationSourceForConsumption(captured.consumption))
  const cached = payloadText(body.consumption, body.publicationSource)
  return fresh === cached ? { outcome: 'match' } : { outcome: 'mismatch', reason: 'consumption differs' }
}

/**
 * Runs the daily pass. `identity` is the current validator identity. Returns a
 * summary with counts only (no paper ids leave the host through alerts; the
 * log keeps the mismatched entries' relative paths for diagnosis).
 */
export function pruneValidatedCache({
  cacheDir, assetsDir, identity, now = Date.now(), budgetBytes = VALIDATED_CACHE_LIMITS.budgetBytes,
  maxAgeDays = VALIDATED_CACHE_LIMITS.maxAgeDays, auditCount = 2, audit = auditValidatedEntry,
}) {
  const summary = { entries: 0, bytes: 0, removed: { header: 0, identity: 0, age: 0, version: 0, temp: 0, budget: 0 },
    audit: { checked: 0, matched: 0, stale: 0, mismatched: 0, mismatchedEntries: [] }, kept: 0, keptBytes: 0 }
  if (!existsSync(cacheDir)) return summary
  const { entries, temps } = listValidatedEntries(cacheDir)
  summary.entries = entries.length
  summary.bytes = entries.reduce((sum, entry) => sum + entry.size, 0)
  for (const temp of temps) {
    if (now - temp.mtimeMs > TEMP_MAX_AGE_MS && removeValidatedEntry(temp.file)) summary.removed.temp += 1
  }
  const survivors = []
  for (const entry of entries) {
    const header = readValidatedEntryHeader(entry.file)
    let reason = null
    if (!header) reason = 'header'
    else if (header.identity !== identity) reason = 'identity'
    else if (now - entry.mtimeMs > maxAgeDays * 24 * 60 * 60 * 1000) reason = 'age'
    else if (!existsSync(path.join(assetsDir, entry.paperId, 'versions', entry.versionName))) reason = 'version'
    if (reason) {
      if (removeValidatedEntry(entry.file)) summary.removed[reason] += 1
    } else {
      survivors.push(entry)
    }
  }
  // Least recently used first until the cache fits its budget.
  survivors.sort((left, right) => left.mtimeMs - right.mtimeMs)
  let total = survivors.reduce((sum, entry) => sum + entry.size, 0)
  while (total > budgetBytes && survivors.length) {
    const entry = survivors.shift()
    if (removeValidatedEntry(entry.file)) summary.removed.budget += 1
    total -= entry.size
  }
  // Audit the entries audited longest ago (never audited first).
  const state = readAuditState(cacheDir)
  const audited = {}
  for (const entry of survivors) audited[entry.relative] = Number(state.audited[entry.relative]) || 0
  const order = [...survivors].sort((left, right) => audited[left.relative] - audited[right.relative]
    || (left.relative < right.relative ? -1 : 1))
  const removedByAudit = new Set()
  for (const entry of order.slice(0, Math.max(0, auditCount))) {
    summary.audit.checked += 1
    let outcome
    try {
      outcome = audit({ file: entry.file, assetsDir })
    } catch (error) {
      outcome = { outcome: 'mismatch', reason: error?.message || 'audit failed' }
    }
    audited[entry.relative] = now
    if (outcome.outcome === 'match') {
      summary.audit.matched += 1
      continue
    }
    removeValidatedEntry(entry.file)
    removedByAudit.add(entry.relative)
    delete audited[entry.relative]
    if (outcome.outcome === 'stale') summary.audit.stale += 1
    else {
      summary.audit.mismatched += 1
      summary.audit.mismatchedEntries.push({ entry: entry.relative, reason: outcome.reason })
    }
  }
  try { writeAuditState(cacheDir, { audited }) } catch { /* next pass starts over */ }
  const kept = survivors.filter(entry => !removedByAudit.has(entry.relative))
  summary.kept = kept.length
  summary.keptBytes = kept.reduce((sum, entry) => sum + entry.size, 0)
  return summary
}

/** Removes the whole cache (for example by hand); paper assets are never touched. */
export function clearValidatedCache(cacheDir) {
  rmSync(cacheDir, { recursive: true, force: true })
}
