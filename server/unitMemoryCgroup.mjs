// BUB-553: eqb.service's delegated cgroup (Delegate=memory, DelegateSubgroup=main).
// The API runs in <unit>/main and a PDF build in the sibling leaf <unit>/pdf-pack.
// This module only imports node:fs and node:path: api.mjs evaluates it before any
// other module. Node has read and compiled the whole import graph by then, so
// ~70 MB of the API's memory still stays on the unit (measured 2026-12-23).
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const readText = file => readFileSync(file, 'utf8')
const writeText = (file, text) => writeFileSync(file, text)

export function budget(env, name, fallback, min, max) {
  const value = Number(env[name] ?? fallback)
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`Invalid ${name}`)
  return value
}

// Defaults (production, 2026-12-22, 3 large papers): one build peaked at 0.80–0.85 GB
// anon (node 0.65, Chromium 0.22), about 0.95 GB with page cache; high is that x 1.2 and more.
// max is also what a build waits to have free, so spare room here keeps builds waiting: 1536
// left the API 1,075 MB and builds were refused at 1,105-1,112 (2027-01-02). The largest leaf
// peak recorded is 1,193 MB with page cache, and high was never reached, so 1408 still covers it.
export function upgradePackCgroupLimits(env = process.env) {
  if (String(env.EQB_PDF_PACK_CGROUP ?? 'on').trim() === 'off') return null
  const highMb = budget(env, 'EQB_PDF_PACK_CGROUP_HIGH_MB', 1280, 256, 8192)
  const maxMb = budget(env, 'EQB_PDF_PACK_CGROUP_MAX_MB', 1408, 256, 8192)
  if (highMb >= maxMb) throw new Error('Invalid EQB_PDF_PACK_CGROUP_HIGH_MB: must be below EQB_PDF_PACK_CGROUP_MAX_MB')
  return Object.freeze({ highMb, maxMb })
}

// <unit>'s directory, or null when this process is not in a delegated <unit>/main.
export function delegatedUnitDir({ root = '/sys/fs/cgroup', read = readText } = {}) {
  const line = read('/proc/self/cgroup').split('\n').find(entry => entry.startsWith('0::'))
  const own = line?.slice(3).trim()
  if (!own || path.posix.basename(own) !== 'main') return null
  return `${root}${path.posix.dirname(own)}`
}

// Idempotent: from here on main and pdf-pack are charged separately.
export function enableUnitMemoryController(unit, { read = readText, write = writeText } = {}) {
  const file = `${unit}/cgroup.subtree_control`
  if (!read(file).split(/\s+/).includes('memory')) write(file, '+memory')
}

// Memory charged before the controller is on stays on <unit> itself for good:
// on 2026-12-23, with it turned on by the first build, ~480 MB of the API's anon
// never showed up in main, and a memory.low on main could not protect it. So the
// API turns it on while starting. memory.low is off (0) unless
// EQB_MAIN_MEMORY_LOW_MB is set, and is refused when it plus a full leaf would
// not fit under the unit's memory.high. Never throws: a process that is not
// delegated (CI, a laptop, the unit before C) starts exactly as before, and a
// failed write leaves the first build to turn the controller on, as it did.
// EQB_PDF_PACK_CGROUP=off turns all of this off too.
export function startMainMemoryAccounting({ env = process.env, root = '/sys/fs/cgroup', read = readText, write = writeText } = {}) {
  let unit = null
  let enabled = false
  try {
    if (String(env.EQB_PDF_PACK_CGROUP ?? 'on').trim() === 'off') return null
    unit = delegatedUnitDir({ root, read })
    if (!unit) return null
    enableUnitMemoryController(unit, { read, write })
    enabled = true
    const lowMb = budget(env, 'EQB_MAIN_MEMORY_LOW_MB', 0, 0, 8192)
    if (lowMb) {
      const high = read(`${unit}/memory.high`).trim()
      const highMb = high === 'max' ? Infinity : Number(high) / 2 ** 20
      const { maxMb } = upgradePackCgroupLimits(env)
      if (!(lowMb + maxMb <= highMb)) throw new Error(`Invalid EQB_MAIN_MEMORY_LOW_MB: ${lowMb} + leaf ${maxMb} is over the unit's ${highMb}`)
    }
    write(`${unit}/main/memory.low`, String(lowMb * 2 ** 20)) // 0 clears a leftover
    return { enabled, lowMb }
  } catch (error) {
    if (!unit) return null // no cgroup v2 to read here (macOS, containers)
    return { enabled, lowMb: 0, error: error.message, code: error.code }
  }
}
