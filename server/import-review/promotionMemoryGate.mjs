// BUB-532 (2026-12-17 22:21 PT incident): a soft publish forked its ~0.7 GB
// promotion process while finalize had just pushed the API's anonymous memory
// up; together they held the eqb cgroup at MemoryHigh, the kernel throttled
// every task and the API hung. Sampling the next 19 publishes showed the same
// overlap each time, with the API's anonymous memory falling back 1–3 min after
// finalize.
//
// Before a publication reserves its slot (and before the admission lock, so
// nothing else waits behind it), wait until the cgroup's anonymous memory leaves
// room for one promotion process plus a page-cache floor. Page cache is
// reclaimable, so only "anon" from memory.stat counts. Outside a cgroup with a
// memory.high limit (development, CI) the gate is a no-op. If room never comes
// within the budget, the publication is refused with a retryable 503 instead of
// risking another stall.
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'

const MB = 1024 ** 2
const envNumber = (env, name, fallback, min, max) => {
  const value = Number(env[name])
  return Number.isFinite(value) && value >= min && value <= max ? value : fallback
}

export function promotionMemoryGateConfig(env = process.env) {
  if (String(env.EQB_PROMOTION_MEMORY_GATE ?? 'on').trim() === 'off') return null
  return {
    // Peak promotion process RSS measured 2026-12-17/18: 0.59–0.75 GB.
    reserveMb: envNumber(env, 'EQB_PROMOTION_MEMORY_RESERVE_MB', 800, 0, 8192),
    // Page cache the API needs to stay responsive (SQLite, otter index, assets).
    cacheFloorMb: envNumber(env, 'EQB_PROMOTION_MEMORY_CACHE_FLOOR_MB', 350, 0, 8192),
    waitMs: envNumber(env, 'EQB_PROMOTION_MEMORY_WAIT_MS', 150_000, 0, 600_000),
    pollMs: envNumber(env, 'EQB_PROMOTION_MEMORY_POLL_MS', 2_000, 10, 60_000),
  }
}

// BUB-553 C: with Delegate=memory + DelegateSubgroup=main the API runs in
// eqb.service/main (and PDF builds in eqb.service/pdf-pack), where memory.high
// is "max". The limit to protect is the first level up that sets one, and its
// anon counts every leaf under it.
export function readCgroupMemory({ read = path => readFileSync(path, 'utf8') } = {}) {
  try {
    const line = read('/proc/self/cgroup').split('\n').find(entry => entry.startsWith('0::'))
    if (!line) return null
    for (let cgroup = line.slice(3).trim(); cgroup && cgroup !== '/'; cgroup = posix.dirname(cgroup)) {
      const dir = `/sys/fs/cgroup${cgroup}`
      let high
      try { high = read(`${dir}/memory.high`).trim() } catch { return null }
      if (!/^\d+$/u.test(high)) continue // "max" here: look at the parent
      const anon = /^anon (\d+)$/mu.exec(read(`${dir}/memory.stat`))
      if (!anon) return null
      return { highBytes: Number(high), anonBytes: Number(anon[1]), cgroup }
    }
    return null // no limit to protect
  } catch { return null }
}

export function promotionMemoryHeadroom(sample, config, blockedBy = null) {
  // BUB-553: a publication and a PDF upgrade pack never start over each other.
  if (blockedBy) return { ok: false, blockedBy }
  if (!sample || !config) return { ok: true, skipped: true }
  const limitBytes = sample.highBytes - (config.reserveMb + config.cacheFloorMb) * MB
  return { ok: sample.anonBytes <= limitBytes, anonMb: Math.round(sample.anonBytes / MB),
    limitMb: Math.round(limitBytes / MB), highMb: Math.round(sample.highBytes / MB) }
}

export async function waitForPromotionMemoryHeadroom({
  config = promotionMemoryGateConfig(), sample = () => readCgroupMemory(),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = () => Date.now(), log = null,
  code = 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY', message = '服务器内存紧张，这次没有发布。请过几分钟再试。',
  blocked = () => null,
} = {}) {
  if (!config) return { ok: true, skipped: true, waitedMs: 0 }
  const started = now()
  const check = () => promotionMemoryHeadroom(sample(), config, blocked())
  let state = check()
  if (state.ok) return { ...state, waitedMs: 0 }
  log?.({ ev: 'promotion-memory-wait', anonMb: state.anonMb, limitMb: state.limitMb, blockedBy: state.blockedBy })
  while (now() - started < config.waitMs) {
    await sleep(Math.min(config.pollMs, Math.max(1, config.waitMs - (now() - started))))
    state = check()
    if (state.ok) {
      log?.({ ev: 'promotion-memory-ready', anonMb: state.anonMb, limitMb: state.limitMb, waitedMs: now() - started })
      return { ...state, waitedMs: now() - started }
    }
  }
  log?.({ ev: 'promotion-memory-refused', anonMb: state.anonMb, limitMb: state.limitMb, blockedBy: state.blockedBy, waitedMs: now() - started })
  throw Object.assign(new Error(message), {
    code, reasonCode: 'MEMORY_BUSY',
    status: 503, retryable: true, memory: state,
  })
}

// BUB-553: PDF upgrade packs in flight in this process (publications see them).
let pdfPacksInFlight = 0
export function beginPdfUpgradePack() {
  pdfPacksInFlight += 1
  let ended = false
  return () => { if (!ended) { ended = true; pdfPacksInFlight -= 1 } }
}
export function pdfUpgradePackInFlight() { return pdfPacksInFlight > 0 }
