// BUB-677: a deploy waits for the long job in hand and refuses new ones meanwhile (server/deployYield.mjs).
// The refusal comes before anything starts, so sending the same request again is safe: every 15 s until
// the new version is up. 25 min covers the longest wait (a publication, 16 min) plus the restart.
export const YIELD_WAIT_MS = 25 * 60_000
const NOTHING_STARTED = new Set(['SERVER_YIELDING', 'SERVER_RESTARTING'])

/** `send` makes a fresh request on each call. Anything but these two refusals is returned as it came. */
export async function fetchThroughDeploy(send, {
  waitMs = YIELD_WAIT_MS, everyMs = 15_000, now = () => Date.now(),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), log = line => console.error(line),
} = {}) {
  const started = now()
  let told = false
  while (true) {
    const response = await send()
    if (response.status !== 503) return response
    const body = await response.clone().json().catch(() => null)
    if (!NOTHING_STARTED.has(body?.code) || now() - started + everyMs > waitMs) return response
    if (!told) log(`网站正在更新，这一步还没开始；每 ${Math.round(everyMs / 1000)} 秒再试，最多等 ${Math.round(waitMs / 60_000)} 分钟`)
    told = true
    await sleep(everyMs)
  }
}
