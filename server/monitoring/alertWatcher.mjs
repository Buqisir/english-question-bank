// 体检 B2 / S7 / D7 (2026-12-09): in-process alert rules for the single EQB host.
//
// Three layers (see the plan doc linked from docs/ops/monitoring-alerts.md):
//   1. An external SaaS probe (Better Stack) hits /api/health/ready from outside.
//   2. This watcher pings a Better Stack heartbeat once a minute while all rules
//      are quiet. If the process hangs, crash-loops or the host drops off the
//      network, the pings stop and Better Stack raises the alarm by itself.
//   3. Every minute the watcher evaluates the rules below over sliding windows.
//      A breach reports `/fail` to the heartbeat (opens a Better Stack incident)
//      and pushes a short note to an ntfy topic; once every rule is quiet again
//      it sends a recovery note and resumes the success pings (closes the incident).
//
// What leaves the host: aggregate counts, percentages and rule names only.
// Never an account, token, cookie, paper id, path or request id (S7).
// The heartbeat URL and ntfy topic are secrets: they come from the environment
// and are never logged.

import { statSync, statfsSync } from 'node:fs'
import { healthConditions, logError, logEvent, onLoopStall, onRequestFinished, runNamed } from '../observability.mjs'

const MINUTE_MS = 60_000
const BUCKETS = 60 // one per minute, the longest window is 15 min
const DISK_SAMPLE_EVERY_MS = 5 * MINUTE_MS
const DISK_HISTORY_MS = 26 * 60 * MINUTE_MS
const GROWTH_MIN_SPAN_MS = 3 * 60 * MINUTE_MS
const RENOTIFY_MS = 2 * 60 * MINUTE_MS
const DELIVERY_TIMEOUT_MS = 5_000

export const DEFAULT_THRESHOLDS = Object.freeze({
  diskWarnPct: 80,
  diskCritPct: 90,
  diskFullWithinDays: 7,
  conflicts15m: 5,
  stallTotal5mMs: 60_000,
  stallSingleMs: 10_000,
  // One stall this long within 5 minutes is reported on its own (not urgent): the loop-stall log line names the
  // request or background stage that held the loop.
  stallLongMs: 1_000,
  serverErrors5m: 10,
  loginFailures15m: 30,
  authDenied15m: 200,
  rateLimited15m: 50,
})

const LOGIN_ROUTE = '/api/auth/login'

function emptyBucket() {
  return { conflicts: 0, serverErrors: 0, loginFailures: 0, authDenied: 0, rateLimited: 0, stallMs: 0, stallMaxMs: 0 }
}

function numberFromEnv(env, name, fallback) {
  const value = Number(env[name])
  return Number.isFinite(value) && env[name] !== '' && env[name] != null ? value : fallback
}

/** Thresholds with optional `EQB_ALERT_*` overrides (used by the preview-environment drill). */
export function thresholdsFromEnv(env = process.env) {
  return {
    ...DEFAULT_THRESHOLDS,
    diskWarnPct: numberFromEnv(env, 'EQB_ALERT_DISK_WARN_PCT', DEFAULT_THRESHOLDS.diskWarnPct),
    diskCritPct: numberFromEnv(env, 'EQB_ALERT_DISK_CRIT_PCT', DEFAULT_THRESHOLDS.diskCritPct),
  }
}

/** Delivery targets from the environment; null when alerting is not configured. */
export function alertTargetsFromEnv(env = process.env) {
  const heartbeatUrl = String(env.EQB_ALERT_HEARTBEAT_URL || '').trim()
  const ntfyTopic = String(env.EQB_ALERT_NTFY_TOPIC || '').trim()
  const ntfyServer = String(env.EQB_ALERT_NTFY_SERVER || 'https://ntfy.sh').trim().replace(/\/+$/u, '')
  const validHeartbeat = /^https:\/\/[^\s]+$/u.test(heartbeatUrl) ? heartbeatUrl.replace(/\/+$/u, '') : ''
  const validTopic = /^[A-Za-z0-9_-]{1,64}$/u.test(ntfyTopic) ? ntfyTopic : ''
  if (!validHeartbeat && !validTopic) return null
  return { heartbeatUrl: validHeartbeat, ntfyServer: validTopic ? ntfyServer : '', ntfyTopic: validTopic }
}

async function post(fetchImpl, url, { body = '', contentType = 'text/plain; charset=utf-8' } = {}) {
  const response = await fetchImpl(url, {
    method: 'POST',
    body,
    headers: { 'content-type': contentType },
    signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
  })
  // Release the connection now instead of at GC.
  try { await response.body?.cancel() } catch { /* nothing to release */ }
  if (!response.ok) throw Object.assign(new Error(`delivery answered HTTP ${response.status}`), { code: `HTTP_${response.status}` })
}

/** Sends one note to every configured target. Used by the watcher and by scripts/send-test-alert.mjs. */
export function createAlertDelivery(targets, { fetchImpl = globalThis.fetch } = {}) {
  // ntfy's JSON publishing keeps a Chinese title intact (plain headers are ASCII-only).
  const ntfy = (title, message, priority, tag) => attempt('ntfy', targets.ntfyTopic && targets.ntfyServer, {
    contentType: 'application/json',
    body: JSON.stringify({ topic: targets.ntfyTopic, title, message, priority, tags: [tag] }),
  })
  async function attempt(target, url, options) {
    if (!url) return false
    try {
      await post(fetchImpl, url, options)
      return true
    } catch (error) {
      // The URL carries the secret: log the target name and error code only.
      logError('alert-delivery-failed', Object.assign(new Error('alert delivery failed'), { code: error?.code || error?.name || 'ERROR' }), { target })
      return false
    }
  }
  return {
    /** All quiet: keep the heartbeat green. */
    ok: () => attempt('heartbeat', targets.heartbeatUrl, { body: '' }),
    /** Rules breached: open an incident and push the summary. */
    async fail({ title, text, urgent }) {
      const [heartbeatSent, ntfySent] = await Promise.all([
        attempt('heartbeat', targets.heartbeatUrl && `${targets.heartbeatUrl}/fail`, { body: `${title}\n${text}` }),
        ntfy(title, text, urgent ? 5 : 4, 'warning'),
      ])
      return { heartbeat: heartbeatSent, ntfy: ntfySent }
    },
    /** Rules quiet again: push a recovery note (the next ok() closes the incident). */
    recovered: ({ title, text }) => ntfy(title, text, 3, 'white_check_mark'),
    /** A daily-report note (vector health, BUB-384): ntfy only, never opens an incident. */
    notify: ({ title, text }) => ntfy(title, text, 3, 'mag'),
  }
}

/**
 * Disks to watch, de-duplicated by device: the three databases' directory
 * (system disk on the production host) and the paper / import storage roots
 * (the separate paper-storage disk). `dirs` is [{ label, dir }].
 */
export function diskTargets(dirs, statImpl = statSync) {
  const seen = new Set()
  const targets = []
  for (const { label, dir } of dirs) {
    if (!dir) continue
    let dev
    try { dev = statImpl(dir).dev } catch { continue }
    if (seen.has(dev)) continue
    seen.add(dev)
    targets.push({ label, dir })
  }
  return targets
}

function sumWindow(buckets, minutes, field) {
  let total = 0
  for (const bucket of buckets.slice(-minutes)) total += bucket[field]
  return total
}

function maxWindow(buckets, minutes, field) {
  let max = 0
  for (const bucket of buckets.slice(-minutes)) max = Math.max(max, bucket[field])
  return max
}

/**
 * Pure rule evaluation, exported for verification. Returns breaches sorted by key. `conditions` are problems a
 * component reported itself (observability setHealthCondition), e.g. the dictionary index's WAL: each is a breach
 * for as long as the component keeps it set.
 */
export function evaluateRules({ buckets, disks, thresholds, conditions = [] }) {
  const breaches = []
  const add = (key, urgent, text, notice = false) => breaches.push({ key, urgent, text, ...(notice ? { notice: true } : {}) })
  for (const disk of disks) {
    if (disk.usedPct >= thresholds.diskCritPct) add(`disk:${disk.label}`, true, `${disk.label}已用 ${disk.usedPct}%（紧急线 ${thresholds.diskCritPct}%），剩 ${disk.freeGb} GB`)
    else if (disk.usedPct >= thresholds.diskWarnPct) add(`disk:${disk.label}`, false, `${disk.label}已用 ${disk.usedPct}%（提醒线 ${thresholds.diskWarnPct}%），剩 ${disk.freeGb} GB`)
    if (disk.daysToFull != null && disk.daysToFull < thresholds.diskFullWithinDays) {
      add(`disk-growth:${disk.label}`, disk.daysToFull < 2, `${disk.label}按近 ${disk.growthSpanH} 小时增速${disk.daysToFull < 1 ? '不到 1 天' : `约 ${disk.daysToFull} 天`}写满（每天 +${disk.growthGbPerDay} GB）`)
    }
  }
  const conflicts = sumWindow(buckets, 15, 'conflicts')
  if (conflicts >= thresholds.conflicts15m) add('conflicts', false, `15 分钟内 ${conflicts} 次 409 写冲突（线 ${thresholds.conflicts15m}）`)
  const stallTotal = sumWindow(buckets, 5, 'stallMs')
  const stallMax = maxWindow(buckets, 5, 'stallMaxMs')
  if (stallTotal >= thresholds.stallTotal5mMs || stallMax >= thresholds.stallSingleMs) {
    add('stalls', stallMax >= 3 * thresholds.stallSingleMs, `5 分钟内主线程卡顿共 ${Math.round(stallTotal / 1000)} 秒，最长一次 ${Math.round(stallMax / 1000)} 秒`)
  } else if (stallMax >= thresholds.stallLongMs) {
    // A notice: one ntfy note at most every 2 hours, no Better Stack incident.
    add('stall-long', false, `5 分钟内主线程有一次卡了 ${(stallMax / 1000).toFixed(1)} 秒（线 ${thresholds.stallLongMs / 1000} 秒，日志 loop-stall 写明当时在跑什么）`, true)
  }
  for (const condition of conditions) add(`component:${condition.key}`, Boolean(condition.urgent), condition.text)
  const serverErrors = sumWindow(buckets, 5, 'serverErrors')
  if (serverErrors >= thresholds.serverErrors5m) add('server-errors', serverErrors >= 5 * thresholds.serverErrors5m, `5 分钟内 ${serverErrors} 个 5xx 响应（线 ${thresholds.serverErrors5m}）`)
  const loginFailures = sumWindow(buckets, 15, 'loginFailures')
  if (loginFailures >= thresholds.loginFailures15m) add('login-failures', false, `15 分钟内登录失败 ${loginFailures} 次（线 ${thresholds.loginFailures15m}）`)
  const authDenied = sumWindow(buckets, 15, 'authDenied')
  if (authDenied >= thresholds.authDenied15m) add('auth-denied', false, `15 分钟内 401/403 共 ${authDenied} 次（线 ${thresholds.authDenied15m}）`)
  const rateLimited = sumWindow(buckets, 15, 'rateLimited')
  if (rateLimited >= thresholds.rateLimited15m) add('rate-limited', false, `15 分钟内限流 429 共 ${rateLimited} 次（线 ${thresholds.rateLimited15m}）`)
  return breaches.sort((a, b) => a.key.localeCompare(b.key))
}

/** Usage and growth for one disk from its sample history ([{ at, usedBytes, totalBytes, freeBytes }]). */
export function diskStatus(label, history) {
  const latest = history[history.length - 1]
  // Same as df: reserved blocks count as neither used nor available.
  const usedPct = Math.round((latest.usedBytes / (latest.usedBytes + latest.freeBytes)) * 100)
  const status = { label, usedPct, freeGb: Math.round(latest.freeBytes / 1e9) }
  const oldest = history[0]
  const span = latest.at - oldest.at
  if (span >= GROWTH_MIN_SPAN_MS) {
    const perDay = ((latest.usedBytes - oldest.usedBytes) / span) * 24 * 60 * MINUTE_MS
    if (perDay > 0) {
      status.daysToFull = Math.round((latest.freeBytes / perDay) * 10) / 10
      status.growthGbPerDay = Math.round((perDay / 1e9) * 10) / 10
      status.growthSpanH = Math.round(span / (60 * MINUTE_MS))
    }
  }
  return status
}

/**
 * Starts the watcher. Returns { stop, snapshot } — snapshot() is for tests.
 * Does nothing (and says so once) when no delivery target is configured.
 */
export function startAlertWatcher({
  env = process.env,
  dirs = [],
  fetchImpl = globalThis.fetch,
  statfsImpl = statfsSync,
  statImpl = statSync,
  now = () => Date.now(),
  tickMs = MINUTE_MS,
  autoStart = true,
} = {}) {
  const targets = alertTargetsFromEnv(env)
  if (!targets) {
    logEvent('alert-watcher', { state: 'disabled', reason: 'EQB_ALERT_HEARTBEAT_URL / EQB_ALERT_NTFY_TOPIC not set' })
    return { stop() {}, snapshot: () => null, tick: async () => {} }
  }
  const thresholds = thresholdsFromEnv(env)
  const delivery = createAlertDelivery(targets, { fetchImpl })
  const disks = diskTargets(dirs, statImpl)
  const diskHistory = new Map(disks.map(disk => [disk.label, []]))
  const buckets = [emptyBucket()]
  let lastDiskSampleAt = -Infinity
  let active = new Map() // key -> { urgent, text, notifiedAt }
  const noticedAt = new Map() // notice rule key -> last note sent
  let running = false

  const current = () => buckets[buckets.length - 1]
  const unsubscribeRequests = onRequestFinished(({ route, status }) => {
    const bucket = current()
    if (status === 409) bucket.conflicts += 1
    else if (status >= 500) bucket.serverErrors += 1
    else if (status === 429) bucket.rateLimited += 1
    else if (route === LOGIN_ROUTE && (status === 400 || status === 401 || status === 403)) bucket.loginFailures += 1
    else if (status === 401 || status === 403) bucket.authDenied += 1
  })
  const unsubscribeStalls = onLoopStall(({ ms }) => {
    const bucket = current()
    bucket.stallMs += ms
    bucket.stallMaxMs = Math.max(bucket.stallMaxMs, ms)
  })

  function sampleDisks(at) {
    for (const disk of disks) {
      try {
        const fs = statfsImpl(disk.dir)
        const totalBytes = fs.blocks * fs.bsize
        const freeBytes = fs.bavail * fs.bsize
        const history = diskHistory.get(disk.label)
        history.push({ at, totalBytes, freeBytes, usedBytes: totalBytes - fs.bfree * fs.bsize })
        while (history.length > 1 && at - history[0].at > DISK_HISTORY_MS) history.shift()
      } catch (error) {
        logError('alert-disk-sample-failed', error, { disk: disk.label })
      }
    }
  }

  async function tick() {
    if (running) return
    running = true
    try {
      const at = now()
      if (at - lastDiskSampleAt >= DISK_SAMPLE_EVERY_MS) {
        sampleDisks(at)
        lastDiskSampleAt = at
      }
      const diskStatuses = [...diskHistory].filter(([, history]) => history.length).map(([label, history]) => diskStatus(label, history))
      const evaluated = evaluateRules({ buckets, disks: diskStatuses, thresholds, conditions: healthConditions() })
      buckets.push(emptyBucket())
      while (buckets.length > BUCKETS) buckets.shift()
      // Notices go to ntfy only, at most once per RENOTIFY_MS per rule, and never open an incident.
      for (const notice of evaluated.filter(breach => breach.notice)) {
        if (at - (noticedAt.get(notice.key) ?? -Infinity) < RENOTIFY_MS) continue
        // Counted as sent even if ntfy is missing or fails: a notice is not worth a retry every minute.
        noticedAt.set(notice.key, at)
        logEvent('alert', { rule: notice.key, state: 'notice' })
        await delivery.notify({ title: 'EQB 提醒', text: `• ${notice.text}` })
      }
      const breaches = evaluated.filter(breach => !breach.notice)

      const next = new Map()
      const fresh = []
      for (const breach of breaches) {
        const previous = active.get(breach.key)
        const due = !previous || (breach.urgent && !previous.urgent) || at - previous.notifiedAt >= RENOTIFY_MS
        next.set(breach.key, { ...breach, notifiedAt: previous?.notifiedAt ?? -Infinity, wasUrgent: previous?.urgent })
        if (due) fresh.push(breach)
      }
      const resolved = [...active.keys()].filter(key => !next.has(key))
      active = next

      for (const key of resolved) logEvent('alert', { rule: key, state: 'resolved' })
      for (const breach of fresh) logEvent('alert', { rule: breach.key, state: 'firing', urgent: breach.urgent })

      if (fresh.length) {
        const urgent = fresh.some(breach => breach.urgent)
        const sent = await delivery.fail({
          title: `EQB ${urgent ? '紧急' : '告警'}：${active.size} 条规则越线`,
          text: [...active.values()].map(breach => `• ${breach.text}`).join('\n'),
          urgent,
        })
        // Only a note that reached somewhere counts; otherwise retry next minute.
        if (sent.heartbeat || sent.ntfy) for (const breach of fresh) active.get(breach.key).notifiedAt = at
        else for (const breach of fresh) active.get(breach.key).urgent = active.get(breach.key).wasUrgent ?? false
      } else if (active.size === 0) {
        if (resolved.length) await delivery.recovered({ title: 'EQB 已恢复', text: `已恢复：${resolved.join('、')}` })
        await delivery.ok()
      }
    } catch (error) {
      logError('alert-watcher-tick-failed', error)
    } finally {
      running = false
    }
  }

  let timer = null
  if (autoStart) {
    timer = setInterval(() => { void runNamed('alert-watcher', tick) }, tickMs)
    timer.unref()
    logEvent('alert-watcher', {
      state: 'enabled', heartbeat: Boolean(targets.heartbeatUrl), ntfy: Boolean(targets.ntfyTopic), disks: disks.map(disk => disk.label),
    })
  }

  return {
    stop() {
      if (timer) clearInterval(timer)
      unsubscribeRequests()
      unsubscribeStalls()
    },
    tick,
    snapshot: () => ({ buckets: buckets.map(bucket => ({ ...bucket })), active: [...active.keys()], disks: disks.map(disk => disk.label) }),
  }
}
