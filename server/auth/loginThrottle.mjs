// Health check S2 (Owner 2026-12-09): login budgets, in three layers as the
// OWASP Authentication Cheat Sheet recommends — per source address, per account
// and global — plus a cap on concurrent password hashes, so a burst of logins
// cannot pin both CPU cores on argon2.
//
// State is in process memory. The site runs one Node process behind Caddy, and
// a restart only resets the counters (a few minutes of extra attempts), so a
// shared store is not worth it yet. When the Web tier runs more than one
// process, swap `createMemoryCounterStore` for a shared store with the same
// `hit/count/reset` shape; callers do not change.

const MINUTE_MS = 60_000

export const LOGIN_THROTTLE_DEFAULTS = Object.freeze({
  windowMs: 15 * MINUTE_MS,
  // Attempts (successful or not) from one source address per window. A class
  // behind one school NAT logs in at once, so this is generous.
  perSourceAttempts: 60,
  // Failed attempts against one username per window, from any source.
  perAccountFailures: 10,
  // Failed attempts across the whole site per window (credential stuffing).
  globalFailures: 300,
  // Password hashes running at once, and how many may wait for a slot.
  maxConcurrentHashes: 2,
  maxQueuedHashes: 32,
})

function createMemoryCounterStore({ now }) {
  const buckets = new Map()
  function live(key, windowMs) {
    const bucket = buckets.get(key)
    if (!bucket || now() - bucket.startedAt >= windowMs) return null
    return bucket
  }
  return {
    count(key, windowMs) {
      return live(key, windowMs)?.count || 0
    },
    retryAfterMs(key, windowMs) {
      const bucket = live(key, windowMs)
      return bucket ? Math.max(0, bucket.startedAt + windowMs - now()) : 0
    },
    hit(key, windowMs) {
      const bucket = live(key, windowMs)
      if (bucket) bucket.count += 1
      else buckets.set(key, { startedAt: now(), count: 1 })
      // Keep the map bounded: drop expired buckets once it grows.
      if (buckets.size > 10_000) {
        for (const [entryKey, entry] of buckets) {
          if (now() - entry.startedAt >= windowMs) buckets.delete(entryKey)
        }
      }
    },
    reset(key) {
      buckets.delete(key)
    },
  }
}

// Caddy is the only outside client of the Node server (it listens on
// 127.0.0.1) and sets X-Forwarded-For to the address it saw, ignoring what an
// untrusted client sent. Take the right-most entry, which is Caddy's own
// observation. A loopback request without the header did not come through
// Caddy (local tooling, verify scripts on the same host): it has no source
// budget, but the account and global budgets still apply. Returns null then.
export function loginSourceAddress(request) {
  const socketAddress = request.socket?.remoteAddress || ''
  const loopback = socketAddress === '127.0.0.1' || socketAddress === '::1' || socketAddress === '::ffff:127.0.0.1'
  const forwarded = String(request.headers?.['x-forwarded-for'] || '')
  const hops = forwarded.split(',').map(hop => hop.trim()).filter(Boolean)
  if (loopback) return hops.length ? hops.at(-1) : null
  return socketAddress || 'unknown'
}

export function createLoginThrottle(options = {}) {
  const config = { ...LOGIN_THROTTLE_DEFAULTS, ...options }
  const now = options.now || Date.now
  const store = options.store || createMemoryCounterStore({ now })
  const { windowMs } = config
  let runningHashes = 0
  const waiting = []

  const sourceKey = source => `source:${source}`
  const accountKey = username => `account:${String(username).toLowerCase()}`
  const GLOBAL_KEY = 'global:failures'

  // Returns null when the attempt may proceed, else { reason, retryAfterMs }.
  // Counts the attempt against the source budget when it proceeds.
  function admit({ source, username }) {
    if (source && store.count(sourceKey(source), windowMs) >= config.perSourceAttempts) {
      return { reason: 'source', retryAfterMs: store.retryAfterMs(sourceKey(source), windowMs) }
    }
    if (username && store.count(accountKey(username), windowMs) >= config.perAccountFailures) {
      return { reason: 'account', retryAfterMs: store.retryAfterMs(accountKey(username), windowMs) }
    }
    if (store.count(GLOBAL_KEY, windowMs) >= config.globalFailures) {
      return { reason: 'global', retryAfterMs: store.retryAfterMs(GLOBAL_KEY, windowMs) }
    }
    if (source) store.hit(sourceKey(source), windowMs)
    return null
  }

  function recordFailure({ username }) {
    if (username) store.hit(accountKey(username), windowMs)
    store.hit(GLOBAL_KEY, windowMs)
  }

  // A success clears the account's failure count; the source budget stays, so
  // one valid account cannot be used to reset a spraying source.
  function recordSuccess({ username }) {
    if (username) store.reset(accountKey(username))
  }

  // Runs `task` once a hash slot is free. Rejects with code LOGIN_BUSY when
  // the wait line is full, so overload answers fast instead of queueing.
  function withHashSlot(task) {
    if (runningHashes < config.maxConcurrentHashes) return run(task)
    if (waiting.length >= config.maxQueuedHashes) {
      const error = new Error('Too many logins in progress')
      error.code = 'LOGIN_BUSY'
      return Promise.reject(error)
    }
    return new Promise((resolve, reject) => {
      waiting.push(() => run(task).then(resolve, reject))
    })
  }

  async function run(task) {
    runningHashes += 1
    try {
      return await task()
    } finally {
      runningHashes -= 1
      waiting.shift()?.()
    }
  }

  return { admit, recordFailure, recordSuccess, withHashSlot, config }
}
