import { monitorEventLoopDelay } from 'node:perf_hooks'
import { existsSync, renameSync, writeFileSync } from 'node:fs'
import { Server } from 'node:net'
import path from 'node:path'

// Renamed into place: a reader never sees the file empty or half written.
const replaceFile = (file, value) => {
  writeFileSync(`${file}.next`, JSON.stringify(value))
  renameSync(`${file}.next`, file)
}

// Preloaded only in the real API process, never in the HTTP probe process.
if (process.argv[1]?.endsWith('/server/api.mjs')) {
  const listen = Server.prototype.listen
  Server.prototype.listen = function (...args) {
    this.once('listening', () => {
      replaceFile(path.join(path.dirname(process.env.EQB_PROMOTION_API_DELAY), 'api-address.json'), this.address())
    })
    return listen.apply(this, args)
  }
  const delay = monitorEventLoopDelay({ resolution: 10 })
  delay.enable()
  let reset = false
  setInterval(() => {
    if (!reset && existsSync(`${process.env.EQB_PROMOTION_API_DELAY}.reset`)) {
      delay.reset()
      reset = true
    }
    replaceFile(process.env.EQB_PROMOTION_API_DELAY, {
      pid: process.pid, reset, maxMs: delay.max / 1e6, p99Ms: delay.percentile(99) / 1e6,
    })
  }, 50).unref()
}
