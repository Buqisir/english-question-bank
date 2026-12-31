// Preload for scripts/verify-startup-turns.mjs (node --import): counts, per server file, how often the
// main thread is handed back with setImmediate, and writes the counts to EQB_YIELD_LOG twice a second.
import { syncBuiltinESMExports } from 'node:module'
import { renameSync, writeFileSync } from 'node:fs'
import timers from 'node:timers'
import timersPromises from 'node:timers/promises'
import { isMainThread } from 'node:worker_threads'

if (isMainThread && process.env.EQB_YIELD_LOG) {
  const counts = {}
  const note = () => {
    const file = /\/(server\/(?!node_modules\/)[^\s():]+\.mjs)/u.exec(new Error().stack)?.[1]
    if (file) counts[file] = (counts[file] ?? 0) + 1
  }
  const wrap = original => function setImmediate(...args) { note(); return original(...args) }
  globalThis.setImmediate = wrap(timers.setImmediate)
  timers.setImmediate = globalThis.setImmediate
  timersPromises.setImmediate = wrap(timersPromises.setImmediate)
  syncBuiltinESMExports()
  const log = process.env.EQB_YIELD_LOG
  setInterval(() => { writeFileSync(`${log}.tmp`, JSON.stringify(counts)); renameSync(`${log}.tmp`, log) }, 500).unref()
}
