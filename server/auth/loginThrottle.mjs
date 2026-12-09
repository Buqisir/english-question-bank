// Health check S2 (Owner 2026-12-09): login budgets, in three layers as the
// OWASP Authentication Cheat Sheet recommends — per source address, per account
// and site-wide — plus a cap on concurrent password hashes, so a burst of logins
// cannot pin both CPU cores on argon2.
//
// No budget may let a stranger lock someone else out (independent review
// 2026-12-09): failures against an account are counted per account AND source,
// so wrong passwords from elsewhere never block the owner's own network; and
// the site-wide budget only tightens the per-source allowance instead of
// refusing everyone. Successful logins never count, so a class logging in at
// once behind one school NAT is not throttled.
//
// State is in process memory. The site runs one Node process behind Caddy, and
// a restart only resets the counters, so a shared store is not worth it yet.
// When the Web tier runs more than one process, swap `createMemoryCounterStore`
// for a shared store with the same `hit/count/retryAfterMs/reset` shape.

const MINUTE_MS = 60_000

export const LOGIN_THROTTLE_DEFAULTS = Object.freeze({
  windowMs: 15 * MINUTE_MS,
  // Failed attempts from one source address per window.
  perSourceFailures: 30,
  // Failed attempts against one username from one source per window.
  perAccountFailures: 10,
  // Failed attempts across the whole site per window; once exceeded, every
  // source drops to `perSourceFailuresUnderAttack`.
  globalFailures: 300,
  perSourceFailuresUnderAttack: 5,
  // Password hashes running at once, and how many may wait for a slot.
  maxConcurrentHashes: 2,
  maxQueuedHashes: 32,
  // Hard cap on tracked counters; the oldest are dropped first.
  maxBuckets: 20_000,
})

// protectAtCount: counters at or above it are kept when the cap forces
// eviction, so flooding new sources cannot reset an already-blocked one.
function createMemoryCounterStore({ now, maxBuckets, protectAtCount = Infinity }) {
  const buckets = new Map()
  let lastSweep = 0
  function live(key, windowMs) {
    const bucket = buckets.get(key)
    if (!bucket || now() - bucket.startedAt >= windowMs) return null
    return bucket
  }
  function sweep(windowMs) {
    // At most one full pass per minute, then evict oldest-first to the cap.
    if (now() - lastSweep >= MINUTE_MS) {
      lastSweep = now()
      for (const [key, entry] of buckets) if (now() - entry.startedAt >= windowMs) buckets.delete(key)
    }
    if (buckets.size <= maxBuckets) return
    for (const [key, entry] of buckets) {
      if (buckets.size <= maxBuckets) return
      if (entry.count < protectAtCount) buckets.delete(key)
    }
    // Everything left is a blocked counter: drop the oldest as a last resort.
    while (buckets.size > maxBuckets) buckets.delete(buckets.keys().next().value)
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
      else {
        buckets.delete(key)
        buckets.set(key, { startedAt: now(), count: 1 })
      }
      if (buckets.size > maxBuckets / 2) sweep(windowMs)
    },
    reset(key) {
      buckets.delete(key)
    },
  }
}

// IPv6 clients usually hold a whole /64; count them as one source.
function sourceBucket(address) {
  if (!address.includes(':') || address.startsWith('::ffff:')) return address.replace(/^::ffff:/, '')
  const [head] = address.split('%')
  const halves = head.split('::')
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length > 1 && halves[1] ? halves[1].split(':') : []
  const groups = halves.length > 1 ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left
  return `${groups.slice(0, 4).map(group => group.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`
}

// Caddy is the only outside client of the Node server (it listens on
// 127.0.0.1) and sets X-Forwarded-For to the address it saw, ignoring what an
// untrusted client sent. Take the right-most entry, which is Caddy's own
// observation. A loopback request without the header did not come through
// Caddy (local tooling, verify scripts on the same host): it has no source
// budget, but the account and site budgets still apply. Returns null then.
export function loginSourceAddress(request) {
  const socketAddress = request.socket?.remoteAddress || ''
  const loopback = socketAddress === '127.0.0.1' || socketAddress === '::1' || socketAddress === '::ffff:127.0.0.1'
  const forwarded = String(request.headers?.['x-forwarded-for'] || '')
  const hops = forwarded.split(',').map(hop => hop.trim()).filter(Boolean)
  if (loopback) return hops.length ? sourceBucket(hops.at(-1)) : null
  return socketAddress ? sourceBucket(socketAddress) : 'unknown'
}

export function createLoginThrottle(options = {}) {
  const config = { ...LOGIN_THROTTLE_DEFAULTS, ...options }
  const now = options.now || Date.now
  const store = options.store || createMemoryCounterStore({
    now,
    maxBuckets: config.maxBuckets,
    protectAtCount: Math.min(config.perSourceFailuresUnderAttack, config.perAccountFailures),
  })
  const { windowMs } = config
  let runningHashes = 0
  const waiting = []

  const sourceKey = source => `source:${source ?? 'local'}`
  const accountKey = (username, source) => `account:${String(username).toLowerCase()}|${source ?? 'local'}`
  // The site-wide count lives outside the evictable store on purpose.
  let globalWindow = { startedAt: now(), count: 0 }
  function globalCount() {
    if (now() - globalWindow.startedAt >= windowMs) globalWindow = { startedAt: now(), count: 0 }
    return globalWindow.count
  }

  // Returns null when the attempt may proceed, else { reason, retryAfterMs }.
  function admit({ source, username }) {
    const underAttack = globalCount() >= config.globalFailures
    const sourceLimit = underAttack ? config.perSourceFailuresUnderAttack : config.perSourceFailures
    if (source && store.count(sourceKey(source), windowMs) >= sourceLimit) {
      return { reason: underAttack ? 'global' : 'source', retryAfterMs: store.retryAfterMs(sourceKey(source), windowMs) }
    }
    if (username && store.count(accountKey(username, source), windowMs) >= config.perAccountFailures) {
      return { reason: 'account', retryAfterMs: store.retryAfterMs(accountKey(username, source), windowMs) }
    }
    return null
  }

  function recordFailure({ source, username }) {
    if (source) store.hit(sourceKey(source), windowMs)
    if (username) store.hit(accountKey(username, source), windowMs)
    globalCount()
    globalWindow.count += 1
  }

  // A success clears that account's failures from this source only.
  function recordSuccess({ source, username }) {
    if (username) store.reset(accountKey(username, source))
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
