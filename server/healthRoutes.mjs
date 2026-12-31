// BUB-323 A6: a deep health check next to the light `/api/health` that deploy
// probes keep using. It opens both SQLite databases read-only and reports the
// shared Chromium's state without launching it or joining its render queue,
// so it answers in milliseconds even while a 35-second render is running.
//
// Public (no login) so it can be curled on the server. The body names only
// check states and counts; failure details go to the server log.

import { existsSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { defineRoute } from './router/index.mjs'
import { chromiumPoolStatus } from './draft-paper/chromiumPool.mjs'
import { logError } from './observability.mjs'
import { PRODUCT_MANIFEST } from './paper-import/frozenProducts.mjs'

function checkDatabase(name, open) {
  let db
  try {
    db = open({ readOnly: true })
    db.prepare('SELECT 1 AS ok').get()
    return { ok: true }
  } catch (error) {
    logError('health-check-failed', error, { check: name })
    return { ok: false }
  } finally {
    try { db?.close() } catch { /* already failed */ }
  }
}

export const DEEP_HEALTH_PATH = '/api/health/deep'
export const READY_HEALTH_PATH = '/api/health/ready'

// Health check O2/B2 (2026-12-09): readiness, not liveness. The deploy controller
// checks it before and after reopening traffic, and the external probe polls it.
// It proves what a student needs: login is enforced (the user database has users,
// so the auth gate is not in bootstrap-open mode), the three databases open, and
// the newest public paper's reviewed PDF manifest and listening audio are present
// in formal storage. Only metadata is read (stat/HEAD), never file bytes.
// Results are cached so frequent probes do not reopen databases; the whole check
// has a deadline and answers 503 when it runs out.
export const READY_CACHE_MS = 20_000
export const READY_DEADLINE_MS = 3_000

function withDeadline(promise, milliseconds) {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('Readiness check timed out'), { code: 'READY_TIMEOUT' })), milliseconds)
      timer.unref?.()
    }),
  ]).finally(() => clearTimeout(timer))
}

function readOnly(open, use) {
  const db = open({ readOnly: true })
  try {
    // A writer holding the lock briefly must not turn readiness red. The wait is
    // synchronous (at most ~0.5 s per database, at most once per cache window).
    db.exec('PRAGMA busy_timeout = 500')
    return use(db)
  } finally {
    db.close()
  }
}

// The newest current publication (public preferred) and the files its publish report
// commits. Staff-only (soft-published) papers still prove formal storage is readable;
// whether any paper is public is an editorial state, reported but not a readiness gate.
function samplePublication(db) {
  const row = db.prepare(`
    SELECT p.paper_id AS paperId, p.version_name AS versionName, p.visibility AS visibility,
      r.publish_report_json AS report
    FROM canonical_paper_publications p
    LEFT JOIN paper_import_runs r
      ON r.paper_id = p.paper_id AND r.asset_version = p.source_asset_version AND r.status = 'published'
    WHERE p.is_current = 1 AND p.visibility IN ('public', 'staff')
    ORDER BY p.visibility = 'public' DESC, p.created_at DESC, p.paper_id
    LIMIT 1
  `).get()
  if (!row) return null
  let report = null
  try { report = row.report ? JSON.parse(row.report) : null } catch { report = null }
  return {
    paperId: row.paperId,
    versionName: row.versionName,
    isPublic: row.visibility === 'public',
    // Frozen PDF products are optional for a publication; only a committed one is checked.
    productsCommitted: Boolean(report?.pdfProducts),
    storage: report?.fileStorage || null,
  }
}

// null = not applicable to this publication (no committed products / no audio).
async function sampleAssetsPresent(sample, { store, paperAssetsDir }) {
  const files = sample.storage?.files || null
  if (!files) {
    // Publications from before formal storage keep products beside the asset version.
    return {
      manifest: sample.productsCommitted
        ? existsSync(path.join(paperAssetsDir, sample.paperId, 'versions', sample.versionName, PRODUCT_MANIFEST))
        : null,
      audio: null,
    }
  }
  if (sample.storage.store !== store.identity || typeof store.has !== 'function') return { manifest: false, audio: null }
  const manifest = sample.productsCommitted || files[PRODUCT_MANIFEST]
    ? Boolean(files[PRODUCT_MANIFEST]) && await store.has(files[PRODUCT_MANIFEST])
    : null
  const audioFile = Object.values(files).find(file => file?.mediaType === 'audio/mpeg')
  return { manifest, audio: audioFile ? await store.has(audioFile) : null }
}

export async function runReadinessChecks({ openDatabase, openUserDatabase, importOpsDbPath, blobStore, paperAssetsDir }) {
  const checks = {}
  const attempt = async (name, run) => {
    try {
      checks[name] = await run()
    } catch (error) {
      logError('readiness-check-failed', error, { check: name })
      checks[name] = false
    }
  }
  await attempt('authEnforced', () => readOnly(openUserDatabase,
    db => db.prepare('SELECT COUNT(*) AS count FROM users').get().count > 0))
  let sample = null
  await attempt('questionBankDb', () => readOnly(openDatabase, db => {
    sample = samplePublication(db)
    return true
  }))
  await attempt('importOpsDb', () => {
    if (!importOpsDbPath) return true
    const db = new DatabaseSync(importOpsDbPath, { readOnly: true })
    try { return db.prepare('SELECT 1 AS ok').get().ok === 1 } finally { db.close() }
  })
  checks.publishedPaper = Boolean(sample)
  if (sample) {
    await attempt('paperFiles', async () => {
      const present = await sampleAssetsPresent(sample, { store: blobStore(), paperAssetsDir })
      if (present.audio !== null) checks.paperAudio = present.audio
      if (present.manifest === null) return 'not-applicable'
      return present.manifest
    })
    if (checks.paperFiles === 'not-applicable') delete checks.paperFiles
  }
  const ok = Object.values(checks).every(value => value === true)
  // Informational only (Owner decides hard publishing); never turns readiness red.
  checks.publicPaper = Boolean(sample?.isPublic)
  return { ok, checks }
}

export function createHealthRoutes({
  openDatabase, openUserDatabase, chromiumStatus = chromiumPoolStatus, authReadiness = () => ({ ok: true }),
  importOpsDbPath = null, blobStore = null, paperAssetsDir = null, now = () => Date.now(), onReady = () => {},
}) {
  let cached = null
  let pending = null
  let store = null
  const sharedBlobStore = () => (store ??= blobStore())
  const readiness = async () => {
    if (cached && now() - cached.at < READY_CACHE_MS) return cached.result
    // Concurrent probes share one run instead of each opening the databases.
    pending ??= withDeadline(runReadinessChecks({ openDatabase, openUserDatabase, importOpsDbPath, blobStore: sharedBlobStore, paperAssetsDir }),
      READY_DEADLINE_MS)
      .catch(error => {
        logError('readiness-check-failed', error, { check: 'deadline' })
        return { ok: false, checks: { deadline: false } }
      })
      .then(result => {
        cached = { at: now(), result }
        if (result.ok) onReady()
        return result
      })
      .finally(() => { pending = null })
    return pending
  }
  return [
    defineRoute('GET', /^\/api\/health\/deep$/, ({ response, context }) => {
      const checks = {
        questionBankDb: checkDatabase('questionBankDb', openDatabase),
        userDb: checkDatabase('userDb', openUserDatabase),
        chromium: chromiumStatus(),
        // Health check S1: in production an empty or unreadable user database is not ready.
        auth: authReadiness(),
      }
      const ok = Object.values(checks).every(check => check.ok)
      response.setHeader('cache-control', 'no-store')
      context.sendJson(response, ok ? 200 : 503, { ok, checks })
    }),
    defineRoute('GET', /^\/api\/health\/ready$/, async ({ response, context }) => {
      const { ok, checks } = await readiness()
      response.setHeader('cache-control', 'no-store')
      context.sendJson(response, ok ? 200 : 503, { ok, checks })
    }),
  ]
}
