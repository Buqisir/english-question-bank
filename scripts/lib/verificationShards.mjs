import durations from './verificationDurations.json' with { type: 'json' }
import { VERIFY_SHARD_COUNTS } from './verifyWorkflowJobs.mjs'

// Owner 2026-12-06: spread Verify over up to 20 Actions jobs. Shards are packed
// from measured wall time (verificationDurations.json, refreshed with
// scripts/update-verification-durations.mjs) instead of fixed override lists.
// Unmeasured scripts count as DEFAULT_SCRIPT_SECONDS until the next refresh.
export const verificationShardCounts = VERIFY_SHARD_COUNTS
export const verificationDurations = Object.freeze({ ...durations })
export const DEFAULT_SCRIPT_SECONDS = 30
// Each runner executes its shard with --jobs 2.
const RUNNER_SLOTS = 2

const scriptSeconds = script => (Object.hasOwn(verificationDurations, script)
  ? verificationDurations[script] : DEFAULT_SCRIPT_SECONDS)

function assertShardCount(count) {
  if (!Number.isInteger(count) || count < 1 || count > 32) {
    throw new Error(`Invalid verify shard count: ${count}`)
  }
}

function shardKeys(count) {
  return Array.from({ length: count }, (_, index) => String(index + 1))
}

// A shard finishes no sooner than its longest script, its serialized scripts
// (browser-render run one at a time) or its total over two slots. An exclusive
// script runs with nothing beside it, so its time adds to the rest instead of
// overlapping it (2026-12-21 weekly shard check: verify-8 spent 225 s on
// review-compatibility-store alone before its other checks began, and the old
// model counted that time as shared, so the job ran 40% over the median).
function shardCost({ total, serial, longest, exclusive = 0 }) {
  return exclusive + Math.max((total - exclusive) / RUNNER_SLOTS, serial - exclusive, longest)
}

// Longest-processing-time-first packing. Deterministic for a given script set:
// ties break by path and then by the lower shard number. Within a shard,
// exclusive scripts run first, then longer scripts before shorter ones.
export function createVerificationShards(scripts, {
  count,
  seconds = scriptSeconds,
  policyOf = () => ({ serial: false, exclusive: false }),
} = {}) {
  assertShardCount(count)
  if (new Set(scripts).size !== scripts.length) {
    throw new Error('Invalid verify shard allocation: duplicate registered script')
  }
  const entries = scripts.map(script => ({ script, seconds: seconds(script), ...policyOf(script) }))
  for (const entry of entries) {
    if (!Number.isFinite(entry.seconds) || entry.seconds < 0) {
      throw new Error(`Invalid verify duration for ${entry.script}`)
    }
  }
  const ordered = [...entries].sort((a, b) => b.seconds - a.seconds || (a.script < b.script ? -1 : 1))
  const bins = shardKeys(count).map(key => ({ key, total: 0, serial: 0, exclusive: 0, longest: 0, entries: [] }))
  for (const entry of ordered) {
    let best = null
    let bestCost = Infinity
    for (const bin of bins) {
      const cost = shardCost({
        total: bin.total + entry.seconds,
        serial: bin.serial + (entry.serial || entry.exclusive ? entry.seconds : 0),
        exclusive: bin.exclusive + (entry.exclusive ? entry.seconds : 0),
        longest: Math.max(bin.longest, entry.exclusive ? 0 : entry.seconds),
      })
      if (cost < bestCost) { best = bin; bestCost = cost }
    }
    best.total += entry.seconds
    if (entry.serial || entry.exclusive) best.serial += entry.seconds
    if (entry.exclusive) best.exclusive += entry.seconds
    else best.longest = Math.max(best.longest, entry.seconds)
    best.entries.push(entry)
  }
  const shards = Object.fromEntries(bins.map(bin => [bin.key, Object.freeze(
    [...bin.entries]
      .sort((a, b) => Number(Boolean(b.exclusive)) - Number(Boolean(a.exclusive))
        || b.seconds - a.seconds || (a.script < b.script ? -1 : 1))
      .map(entry => entry.script),
  )]))
  assertVerificationShardCoverage(scripts, shards, count)
  return Object.freeze(shards)
}

export function estimateVerificationShards(shards, {
  seconds = scriptSeconds,
  policyOf = () => ({ serial: false, exclusive: false }),
} = {}) {
  return Object.fromEntries(Object.entries(shards).map(([key, list]) => {
    const total = list.reduce((sum, script) => sum + seconds(script), 0)
    const serial = list.reduce((sum, script) => {
      const policy = policyOf(script)
      return sum + (policy.serial || policy.exclusive ? seconds(script) : 0)
    }, 0)
    const exclusive = list.reduce((sum, script) => sum + (policyOf(script).exclusive ? seconds(script) : 0), 0)
    const longest = Math.max(0, ...list.filter(script => !policyOf(script).exclusive).map(seconds))
    return [key, { scripts: list.length, total, estimate: shardCost({ total, serial, longest, exclusive }) }]
  }))
}

export function assertVerificationShardCoverage(scripts, shards, count = Object.keys(shards).length) {
  assertShardCount(count)
  const keys = Reflect.ownKeys(shards)
  const expected = shardKeys(count)
  if (keys.length !== expected.length || expected.some(key => !keys.includes(key))
    || expected.some(key => !Array.isArray(shards[key]))) {
    throw new Error(`Invalid verify shard keys: expected exactly 1 through ${count}`)
  }
  const assigned = Object.values(shards).flat()
  const registered = new Set(scripts)
  const duplicates = assigned.filter((script, index) => assigned.indexOf(script) !== index)
  const missing = scripts.filter(script => !assigned.includes(script))
  const stale = assigned.filter(script => !registered.has(script))
  if (registered.size !== scripts.length || duplicates.length || missing.length || stale.length) {
    throw new Error(`Invalid verify shard allocation: ${JSON.stringify({ duplicates, missing, stale })}`)
  }
}

// Returns the selected scripts of one shard in that shard's run order.
export function verificationShardScripts(scripts, shard = 'all', shards) {
  if (shard === 'all') return scripts
  if (!Object.hasOwn(shards, shard)) throw new Error(`Unknown verification shard: ${shard}`)
  const selected = new Set(scripts)
  return shards[shard].filter(script => selected.has(script))
}
