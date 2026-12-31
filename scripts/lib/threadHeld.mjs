// How long this thread was held up by its own doing (BUB-763): the clock, less the time it was ready to run while a
// crowded machine gave the CPU to someone else (Linux counts that per thread). Computing, a slow synchronous read, a
// wait for a lock all still count, which CPU time alone would miss. Without the counter (macOS) it is the plain clock.
// Who took the CPU is not told apart: threads of our own that crowd this one out are not seen here.
import { readFileSync } from 'node:fs'

const SCHEDSTAT = '/proc/thread-self/schedstat'
let counted = true
function queuedMs() {
  if (!counted) return 0
  try { return Number(readFileSync(SCHEDSTAT, 'utf8').split(' ')[1]) / 1e6 } catch { counted = false; return 0 }
}

/** A clock that stands still while the thread waits for a CPU. Differences only. */
export const heldNow = () => performance.now() - queuedMs()

/** How long a synchronous call held the thread. */
export function heldBy(run) {
  const before = heldNow()
  const value = run()
  return { value, heldMs: heldNow() - before }
}

/**
 * Watches the event loop until `stop()`, which gives the longest stretch between two timer turns: about how long a
 * request could have waited for this thread. Short pieces in one turn of the loop count together.
 */
export function watchMainThread() {
  let last = heldNow()
  let longest = 0
  const turn = () => {
    const now = heldNow()
    longest = Math.max(longest, now - last)
    last = now
  }
  const timer = setInterval(turn, 1)
  return { stop() { clearInterval(timer); turn(); return longest } }
}

/**
 * The least of up to three measurements, stopping at the first under the limit (BUB-778). On a crowded machine the
 * thread also sleeps for reasons no clock here can take off: collecting garbage it waits for helper threads that are
 * themselves queued for a CPU, 30-40 ms where 10 is usual. That passes; work that is really too long is too long
 * every time. Only for work that does the same thing on each run, never for a stall that may come once.
 */
export async function leastHeld(limitMs, measure) {
  let least = Infinity
  for (let run = 0; run < 3 && least >= limitMs; run += 1) least = Math.min(least, await measure())
  return least
}
