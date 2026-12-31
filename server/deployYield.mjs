// BUB-677: before a deploy restarts the service, the deploy controller lets the long jobs in hand
// finish. (2026-12-17: a restart in the middle of a publication left it "unknown" and its publish
// slot held, which blocked publishing for the whole bank. Owner 2026-12-23 22:42 PT: yield first.)
//
// The controller writes a root-owned file. While it is there and valid, no new long job starts
// (503 SERVER_YIELDING, nothing begun, safe to send again); every other request is answered as usual.
// The controller reads GET /api/health/long-jobs until nothing is left, restarts, removes the file.
//
// The file is read on each decision instead of polled, so once the controller has written it no job
// can slip in. It lapses by itself: `expiresAt` is a short lease the controller renews while it waits, so
// a deploy that dies lets go within minutes; and the new process ignores a request made before it started. No file (development, tests, switched off) means never yielding.
import { readFileSync } from 'node:fs'
import { defineRoute } from './router/index.mjs'

export const DEPLOY_YIELD_FILE = '/run/eqb-deploy/yield.json'
export const LONG_JOBS_PATH = '/api/health/long-jobs'
export const SERVER_YIELDING = 'SERVER_YIELDING'
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const MESSAGE = '网站正在更新，这次没有开始。请过几分钟再试。'
const MAX_LEASE_MS = 10 * 60_000

export function createDeployYield({
  file = process.env.EQB_DEPLOY_YIELD_FILE || DEPLOY_YIELD_FILE,
  now = () => Date.now(), startedAt = Date.now() - process.uptime() * 1000, read = path => readFileSync(path, 'utf8'),
} = {}) {
  const jobs = new Map()

  /** The request now in force ({ id, requestedAt, expiresAt }), or null. */
  function current() {
    let request
    try { request = JSON.parse(read(file)) } catch { return null }
    const { id, requestedAt, expiresAt } = request ?? {}
    if (typeof id !== 'string' || !id || !Number.isFinite(requestedAt) || !Number.isFinite(expiresAt)) return null
    const at = now()
    return requestedAt >= startedAt && at < expiresAt && expiresAt - at <= MAX_LEASE_MS ? { id, requestedAt, expiresAt } : null
  }
  /** Registers a job until the returned function is called; null while yielding. */
  function begin(kind) {
    if (current()) return null
    const token = Symbol(kind)
    jobs.set(token, { kind, startedAt: now() })
    return () => { jobs.delete(token) }
  }
  /** For a job that waits in a queue or at a gate before its real work. */
  function assertNotYielding() {
    if (current()) throw yieldingError()
  }
  const list = () => [...jobs.values()].map(job => ({ kind: job.kind, ageMs: now() - job.startedAt }))
  return { current, begin, assertNotYielding, list }
}

export const yieldingBody = () => ({ error: MESSAGE, code: SERVER_YIELDING, retryable: true })
export function yieldingError() {
  return Object.assign(new Error(MESSAGE), { code: SERVER_YIELDING, status: 503, retryable: true })
}

/** The one instance of this process. */
export const deployYield = createDeployYield()

/**
 * Read only, for the controller on this host. The server listens on loopback only and Caddy adds
 * X-Forwarded-For to everything it passes on, so a request that carries it came from outside: 404.
 */
export function createLongJobsRoute({ yielding = deployYield, publicationRunning = async () => false } = {}) {
  return defineRoute('GET', /^\/api\/health\/long-jobs$/, async ({ request, response, context }) => {
    response.setHeader('cache-control', 'no-store')
    if (request.headers['x-forwarded-for'] !== undefined || !LOOPBACK.has(request.socket?.remoteAddress)) return context.sendJson(response, 404, { error: 'Not found' })
    const jobs = yielding.list()
    // A publication outlives its request when the HTTP wait (300 s) ends first.
    if (!jobs.some(job => job.kind === 'publication') && await publicationRunning()) jobs.push({ kind: 'publication', ageMs: null })
    context.sendJson(response, 200, { yieldId: yielding.current()?.id ?? null, jobs })
  })
}
