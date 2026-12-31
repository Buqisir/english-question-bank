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
import { deployYield } from '../deployYield.mjs'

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

// BUB-767: a paper built on the server with its PDFs. One whose PDFs follow later held 0.44–0.57 GB there and waits
// at a publication's gate instead (changeSheetBuilder.mjs). Its Node processes and one Chromium held 1.3 GB on a real paper (measured
// away from the server, 2026-12-29); to be set again from what the server shows.
export function changeSheetMemoryGateConfig(env = process.env) {
  const config = promotionMemoryGateConfig(env)
  return config && { ...config, reserveMb: envNumber(env, 'EQB_CHANGE_SHEET_MEMORY_RESERVE_MB', 1_300, 0, 8192) }
}

// BUB-553 C: with Delegate=memory + DelegateSubgroup=main the API runs in
// eqb.service/main (and PDF builds in eqb.service/pdf-pack), where memory.high
// is "max". The limit to protect is the first level up that sets one, and its
// anon counts every leaf under it. Until eqb.service's subtree_control enables
// memory, main has no memory.high file at all: that level is skipped too, so the
// gate never goes quiet just because the controller is not on yet.
export function readCgroupMemory({ read = path => readFileSync(path, 'utf8') } = {}) {
  try {
    const line = read('/proc/self/cgroup').split('\n').find(entry => entry.startsWith('0::'))
    if (!line) return null
    for (let cgroup = line.slice(3).trim(); cgroup && cgroup !== '/'; cgroup = posix.dirname(cgroup)) {
      const dir = `/sys/fs/cgroup${cgroup}`
      let high
      try { high = read(`${dir}/memory.high`).trim() } catch (error) {
        if (error?.code === 'ENOENT') continue // controller not enabled at this level
        return null
      }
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
  blocked = () => null, heavy = null, heavyOnlyWaitMs = 150_000,
  busyMessage = '另一项发布或 PDF 制作正在进行，这次没有开始。请过一会再试。',
  // BUB-677: a job still waiting here when a deploy asks the server to yield has not started: refuse it.
  assertMayStart = deployYield.assertNotYielding,
} = {}) {
  assertMayStart()
  if (!config && !heavy) return { ok: true, skipped: true, waitedMs: 0 }
  // With the memory gate off, the heavy-work lock still holds.
  const { waitMs, pollMs } = config ?? { waitMs: heavyOnlyWaitMs, pollMs: 2_000 }
  const started = now()
  const check = () => promotionMemoryHeadroom(config ? sample() : null, config,
    blocked() ?? (heavy && heavyWork ? heavyWork : null))
  // Passing the check and taking the lock happen in the same synchronous step,
  // so nothing can start in between.
  const pass = state => heavy ? { ...state, release: acquireHeavyWork(heavy) } : state
  let state = check()
  if (state.ok) return pass({ ...state, waitedMs: 0 })
  log?.({ ev: 'promotion-memory-wait', anonMb: state.anonMb, limitMb: state.limitMb, blockedBy: state.blockedBy })
  gateWaiters++
  try {
    while (now() - started < waitMs) {
      await sleep(Math.min(pollMs, Math.max(1, waitMs - (now() - started))))
      assertMayStart()
      state = check()
      if (state.ok) {
        log?.({ ev: 'promotion-memory-ready', anonMb: state.anonMb, limitMb: state.limitMb, waitedMs: now() - started })
        return pass({ ...state, waitedMs: now() - started })
      }
    }
  } finally { gateWaiters-- }
  log?.({ ev: 'promotion-memory-refused', anonMb: state.anonMb, limitMb: state.limitMb, blockedBy: state.blockedBy, waitedMs: now() - started })
  throw Object.assign(new Error(state.blockedBy ? busyMessage : message), {
    code, reasonCode: 'MEMORY_BUSY',
    status: 503, retryable: true, memory: state,
  })
}

// BUB-553: one heavy job (a publication or a PDF upgrade pack) at a time in
// this process. The gate takes it in the same tick it passes; a publication
// keeps it until it ends or fails, a build until its finally.
let heavyWork = null
function acquireHeavyWork(kind) {
  if (heavyWork) throw new Error(`heavy work already held by ${heavyWork}`)
  heavyWork = kind
  let released = false
  return () => { if (!released) { released = true; heavyWork = null } }
}
export function heavyWorkHolder() { return heavyWork }
// BUB-677: how many are waiting for memory. Background validation (BUB-577) stands back for them:
// after a restart, the jobs a deploy held back arrive while it is still running.
let gateWaiters = 0
export function heavyWorkWaiting() { return gateWaiters > 0 }

// BUB-755, 2026-12-29: ten uploads finished while the queue was publishing. Side by side, a finalize and a
// publication each took twice as long, and the service held 2.33 GB. So a finalize takes the same lock: it waits
// for a publication in hand, and none starts under it. An upload sends this request once and must not lose it to a
// busy server: after `waitMs` it goes on without the lock, as it always did (a PDF build can hold it for longer).
// Registered with the deploy already, so a deploy lets it finish; the worker still gives way by itself.
// BUB-767: a paper built on the server holds the lock for longer than a publication and takes more memory, so
// behind one the upload waits longer. The uploading end gives up after 300 s without an answer, the finalize itself included.
export async function finalizeTurn({ waitMs = 120_000, behindBuildMs = 220_000, now = () => Date.now(), log = null, ...options } = {}) {
  const started = now(), first = heavyWork
  const done = (release, unlocked) => {
    if (first || unlocked) log?.({ ev: 'finalize-turn', waitedMs: now() - started, behind: first, heldBy: unlocked, unlocked: Boolean(unlocked) })
    return release
  }
  for (;;) {
    const left = (heavyWork === 'change-sheet' ? behindBuildMs : waitMs) - (now() - started)
    try {
      return done((await waitForPromotionMemoryHeadroom({ config: null, heavy: 'finalize', heavyOnlyWaitMs: Math.max(0, left),
        assertMayStart() {}, now, ...options })).release, null)
    } catch (error) {
      if (error.reasonCode !== 'MEMORY_BUSY') throw error
      const holder = error.memory.blockedBy
      if (holder !== 'change-sheet' || now() - started >= behindBuildMs) return done(() => {}, holder)
    }
  }
}
