// BUB-712: while the finalize child process writes the review database, this server's own writes wait for it here.
// Its connections do not wait for a lock (busy_timeout 0, or a synchronous wait on this thread), so a write that did
// not come through here would answer "busy" or stop every request. Only this process's writes: the publication
// processes and the daily prune meet the child at SQLite's own lock, as they always met this server.
import { logEvent } from '../observability.mjs'

let held = null // { over: Promise } while the child may write

/** Runs `write` at once, or once the child has exited. It must BEGIN before it awaits anything. */
export async function whenReviewWritable(write) {
  const started = performance.now()
  // Look again after every wait: the next finalize may already hold it.
  while (held) await held.over
  const waitedMs = Math.round(performance.now() - started)
  if (waitedMs > 1000) logEvent('review-write-queued', { waitedMs })
  return write()
}

/** Closes the gate. Call it inside whenReviewWritable; the returned function opens it again. */
export function holdReviewWrites() {
  if (held) throw new Error('The review write gate is already held')
  let open
  held = { over: new Promise(resolve => { open = resolve }) }
  return () => { held = null; open() }
}

/** A write met the lock although it waited here; the log tells whether the finalize child was the one holding it. */
export function reviewWriteBusy() {
  if (held) logEvent('review-write-busy', { finalizeWriting: true })
}

/** Every write connection says so here. One that did not wait is a bug: a check fails on it, the server only logs it. */
export function reviewWriteStarts(where) {
  if (!held) return
  if (process.env.EQB_REVIEW_WRITE_GATE_STRICT === '1') throw new Error(`${where} writes the review database without whenReviewWritable`)
  logEvent('review-write-ungated', { where })
}
