// Loaded into the finalize child with NODE_OPTIONS by scripts/verify-import-review-finalize-write.mjs. It stops the
// child at one point of its transaction; EQB_FINALIZE_WRITE_FAULT names the point.
import { DatabaseSync } from 'node:sqlite'
import { writeFileSync } from 'node:fs'

const fault = process.env.EQB_FINALIZE_WRITE_FAULT
if (fault && process.argv[1]?.endsWith('finalizeWorker.mjs')) {
  const { exec, prepare } = DatabaseSync.prototype
  const reached = () => writeFileSync(process.env.EQB_FINALIZE_WRITE_REACHED, String(process.pid))
  const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  const die = () => { reached(); process.kill(process.pid, 'SIGKILL'); pause(10_000) }
  DatabaseSync.prototype.exec = function (sql) {
    if (sql === 'COMMIT' && fault === 'before-commit') die()
    if (sql === 'COMMIT' && fault === 'grow') { reached(); globalThis.grown = Buffer.alloc(1200 * 1024 ** 2, 1); pause(60_000) }
    if (sql === 'COMMIT' && fault.startsWith('hold-')) { reached(); pause(Number(fault.slice(5))) }
    const result = exec.call(this, sql)
    if (sql === 'COMMIT' && fault === 'after-commit') die()
    return result
  }
  // The revision rows have changed by now, the preview row has not.
  DatabaseSync.prototype.prepare = function (sql) {
    if (fault === 'mid-write' && sql.includes('INSERT INTO import_review_product_previews')) die()
    return prepare.call(this, sql)
  }
}
