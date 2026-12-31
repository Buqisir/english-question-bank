#!/usr/bin/env node
// Paper-open benchmark (measurement only; changes no product code).
//
// Starts what production runs, locally: a Vite production build served by a
// Caddy-like static server (same Cache-Control/ETag rules as deploy/Caddyfile.release,
// gzip for text, HTTPS + HTTP/2 by default) in front of server/api.mjs seeded with the
// real Canonical store (scripts/lib/canonicalFullSeed.mjs, as the component-inventory rig
// does) and one logged-in owner. Chromium (/opt/pw-browsers/chromium) opens paper pages
// under CDP network throttling, cold (fresh context) and warm (same context: reload, and
// a second navigation), and records:
//   - gate visible / paper visible times (requestAnimationFrame poll of the DOM);
//   - resource timing, CDP cache events and actual front-server access records;
//   - an inferred serial critical chain of network hops ending at paper visible;
//   - long main-thread tasks (PerformanceObserver longtask);
//   - with --cpu-profile, a V8 CPU profile aligned to CDP network timestamps, attributed
//     by bundle module region (use with --no-minify so module comments survive).
//
// Usage (repository root):
//   node scripts/bench-paper-open.mjs [--paper paper-2020-i] [--pages paper-browse]
//     [--profiles fast,slow4g,none] [--runs 3] [--http1] [--dist DIR] [--no-minify]
//     [--cpu-profile] [--save-profile OUT.json] [--font-report] [--census-all | --census-ticket32] [--lm-age-hours N]
//     [--list] [--cross-paper A,B] [--redeploy-dist DIR] [--legacy-dist OLD_DIR --legacy-font-manifest OLD_JSON] [--store DIR] [--assert-targets] [--verify-glyphs]
//     [--verify-accounting] [--verify-open-media] [--census-motion normal] [--expect-app-revision VALUE]
//     [--screenshot DIR] [--json OUT.json]      (--profiles skip runs no timed pages)
import assert from 'node:assert/strict'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import http2 from 'node:http2'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import zlib from 'node:zlib'
import { assertPaperFonts } from './lib/assert-paper-fonts.mjs'
import { collectPaperText } from './lib/collect-paper-text.mjs'
import { paperOpenCriticalChain, readPaperOpenBootstrap } from './lib/paper-open-critical-chain.mjs'
import { installPaperOrderObserver, TargetDocumentChangedError } from './lib/paper-open-order.mjs'
import { planPaperCensus, ticket32PaperCensus } from './lib/paper-open-census.mjs'
import { migrateGroupOwnershipFixture } from './lib/groupOwnershipFixture.mjs'
import { decodePaperBrowseOpen } from '../shared/paper-browse/mediaTransport.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const APP = path.join(ROOT, 'app')
const requireFromApp = createRequire(path.join(APP, 'package.json'))

const args = process.argv.slice(2)
const flag = (name) => args.includes(`--${name}`)
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}
const PAPER = option('paper', 'paper-2020-i')
const TARGETS = PAPER.split(',')
const PAGES = option('pages', 'paper-browse').split(',')
const RUNS = Number(option('runs', '3'))
const HTTP1 = flag('http1')
const PROFILES = {
  // Fixed profile requested by the Owner's brief.
  fast: { label: 'RTT 50 ms, 20 Mbps', latency: 50, down: 20e6 / 8, up: 10e6 / 8 },
  // Lighthouse "Slow 4G" shape.
  slow4g: { label: 'RTT 150 ms, 1.6 Mbps', latency: 150, down: 1.6e6 / 8, up: 0.75e6 / 8 },
  none: { label: 'unthrottled loopback', latency: 0, down: -1, up: -1 },
}
const profileNames = option('profiles', 'fast').split(',').filter(name => name !== 'skip')
if (profileNames.some(name => !Object.hasOwn(PROFILES, name))) throw new Error('Unknown network profile')
if (!Number.isSafeInteger(RUNS) || RUNS < 1) throw new Error('--runs requires a positive integer')
const OWNER = { username: 'bench-owner', password: 'bench-owner-password-1' }
const API_PORT = Number(option('api-port', '9941'))
const WEB_PORT = Number(option('web-port', '9443'))
const CHROMIUM = process.env.EQB_CHROMIUM || (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined)
const VERIFY_OPEN_MEDIA = flag('verify-open-media')
const MEDIA_PAPER_ID = 'paper-2026-i'

const work = mkdtempSync(path.join(os.tmpdir(), 'eqb-bench-'))
process.on('exit', () => rmSync(work, { recursive: true, force: true }))
const log = (...parts) => console.error('[bench]', ...parts)

// ---------- data + API ----------
async function startApi() {
  const db = path.join(work, 'qb.sqlite')
  const udb = path.join(work, 'ud.sqlite')
  const assets = path.join(work, 'assets')
  const fixture = { repositoryRoot: ROOT, bankDbPath: db, paperAssetsDir: assets }
  let seeded
  if (VERIFY_OPEN_MEDIA) {
    const { seedConfirmedCanonicalDraftFixture } = await import('./lib/canonicalDraftE2eFixture.mjs')
    seeded = { papers: [seedConfirmedCanonicalDraftFixture({ ...fixture, paperId: MEDIA_PAPER_ID })] }
  } else {
    const { seedFullCanonicalStore } = await import('./lib/canonicalFullSeed.mjs')
    seeded = seedFullCanonicalStore({ ...fixture, storeDir: option('store') })
  }
  const paperCount = seeded.papers.filter(paper => !paper.skipped).length
  log(`seeded ${paperCount} papers`)
  const bank = new DatabaseSync(db)
  let mediaPublications
  try {
    const { ready, bindings, claims } = migrateGroupOwnershipFixture(bank, assets)
    if (!ready || bindings < paperCount) {
      throw new Error(`Benchmark ownership coverage is unverified: ${bindings} bindings for ${paperCount} papers`)
    }
    log('verified benchmark ownership coverage', { papers: paperCount, bindings, claims })
    if (VERIFY_OPEN_MEDIA) {
      mediaPublications = new Map(bank.prepare(`SELECT version_name, publication_digest FROM canonical_paper_publications
        WHERE paper_id = ?`).all(MEDIA_PAPER_ID).map(row => [row.version_name, row.publication_digest]))
    }
  } finally {
    bank.close()
  }
  const user = spawnSync('node', ['scripts/create-user.mjs', '--username', OWNER.username, '--password', OWNER.password, '--role', 'owner'],
    { cwd: ROOT, env: { ...process.env, USER_DATA_DB: udb }, encoding: 'utf8' })
  if (user.status !== 0) throw new Error(`create-user failed: ${user.stderr}`)
  const env = { ...process.env, QUESTION_BANK_DB: db, USER_DATA_DB: udb, QUESTION_BANK_PAPER_ASSET_ROOT: assets,
    QUESTION_BANK_API_PORT: String(API_PORT), QUESTION_BANK_PUBLIC_ORIGIN: `https://127.0.0.1:${WEB_PORT}` }
  const api = spawn('node', ['server/api.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'ignore', 'inherit'], detached: true })
  process.on('exit', () => { try { process.kill(-api.pid, 'SIGKILL') } catch {} })
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130))
  for (let i = 0; i < 120; i++) {
    if (api.exitCode != null) throw new Error(`Benchmark API exited (${api.exitCode})`)
    try {
      const response = await fetch(`http://127.0.0.1:${API_PORT}/api/health`)
      if (response.ok) return { api, assets, seedReports: seeded.papers, mediaPublications }
    } catch {}
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error('Benchmark API did not become healthy')
}

// ---------- production build ----------
async function buildDist() {
  const given = option('dist')
  if (given) return path.resolve(given)
  const outDir = option('out-dist') ? path.resolve(option('out-dist')) : path.join(work, 'dist')
  const vite = await import(pathToFileURL(requireFromApp.resolve('vite')).href)
  await vite.build({ root: APP, configFile: path.join(APP, 'vite.config.ts'), logLevel: 'warn',
    build: { outDir, emptyOutDir: true, ...(flag('no-minify') ? { minify: false } : {}) } })
  return outDir
}

// ---------- Caddy-like front server ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.otf': 'font/otf', '.mp3': 'audio/mpeg', '.txt': 'text/plain; charset=utf-8' }
const compressible = (type) => /^(text\/|application\/json|application\/javascript|image\/svg|font\/otf)/.test(type || '')
const gzipCache = new Map()
const LM_AGE_HOURS = option('lm-age-hours') == null ? null : Number(option('lm-age-hours'))
const SERVER_START = Date.now()
const ACCESS_HEADER = 'x-eqb-bench-access-id'
const EXTENSIONLESS_FONT_TEST_URL = '/paper-assets/resource?id=font'

function startFront(dist) {
  const access = []
  let bootstrap = readPaperOpenBootstrap(dist)
  const setDist = next => {
    if (dist !== next) bootstrap = readPaperOpenBootstrap(next)
    dist = next
  }
  const getBootstrap = () => bootstrap
  let legacyLectureFixture
  const setLegacyLectureFixture = next => { legacyLectureFixture = next }

  // Caddy: encode zstd gzip; /assets/* immutable; everything else file_server with ETag +
  // Last-Modified and no Cache-Control; /api, /paper-assets, /user-space reverse-proxied.
  const handler = (req, res) => {
    const url = new URL(req.url, 'https://local')
    const entry = {
      id: String(access.length + 1), url: url.pathname + url.search, method: req.method,
      started: performance.timeOrigin + performance.now(),
    }
    access.push(entry)
    if (isBusinessAccess(entry) || isFontResource(url.href)) res.setHeader(ACCESS_HEADER, entry.id)
    res.once('finish', () => {
      entry.status = res.statusCode
      entry.bodyBytes = Number(res.getHeader('content-length') ?? 0)
    })
    if (flag('verify-accounting') && url.pathname + url.search === EXTENSIONLESS_FONT_TEST_URL) {
      const asset = crossFontCandidates().termes.find(face => face.weight === '400' && face.style === 'normal')
      const file = path.join(dist, asset.path)
      res.writeHead(200, { 'content-type': TYPES['.woff2'], 'cache-control': 'no-store', 'content-length': statSync(file).size })
      createReadStream(file).pipe(res)
      return
    }
    if (flag('verify-accounting') && serveAccountingFixture(url, req, res)) return
    if (legacyLectureFixture?.path === url.pathname) {
      res.writeHead(200, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' })
      res.end(legacyLectureFixture.body)
      return
    }
    const gzipOk = /\bgzip\b/.test(req.headers['accept-encoding'] || '')
    if (/^\/(api|paper-assets|user-space)\//.test(url.pathname)) {
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !k.startsWith(':') && !['connection', 'host'].includes(k)))
      headers.host = `127.0.0.1:${WEB_PORT}`
      headers['x-forwarded-proto'] = 'https'
      const upstream = http.request({ host: '127.0.0.1', port: API_PORT, method: req.method, path: req.url, headers }, (up) => {
        const out = Object.fromEntries(Object.entries(up.headers).filter(([k]) => !['connection', 'keep-alive', 'transfer-encoding', ACCESS_HEADER].includes(k)))
        if (url.pathname !== '/api/paper-browse/open'
          && gzipOk && up.statusCode === 200 && !out['content-encoding'] && compressible(out['content-type'])) {
          delete out['content-length']; out['content-encoding'] = 'gzip'; out.vary = 'Accept-Encoding'
          res.writeHead(up.statusCode, out); up.pipe(zlib.createGzip({ level: 5 })).pipe(res)
        } else { res.writeHead(up.statusCode, out); up.pipe(res) }
      })
      upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
      req.pipe(upstream)
      return
    }
    let file = path.join(dist, decodeURIComponent(url.pathname))
    if (!file.startsWith(dist)) { res.writeHead(403); res.end(); return }
    const isAsset = url.pathname.startsWith('/assets/')
    if (!existsSync(file) || statSync(file).isDirectory()) {
      if (isAsset) { res.writeHead(404); res.end(); return }
      file = path.join(dist, 'index.html') // try_files {path} /index.html
    }
    const st = statSync(file)
    const type = TYPES[path.extname(file)] || 'application/octet-stream'
    // --lm-age-hours N pretends every file was deployed N hours ago (Chrome's heuristic
    // freshness is 10% of the Last-Modified age when no Cache-Control is sent).
    const mtime = LM_AGE_HOURS == null ? st.mtime : new Date(SERVER_START - LM_AGE_HOURS * 3600e3)
    const etag = `"${(BigInt(mtime.getTime()) * 1000000n).toString(36)}${st.size.toString(36)}"`
    const headers = { 'content-type': type, etag, 'last-modified': mtime.toUTCString(), vary: 'Accept-Encoding' }
    if (isAsset) headers['cache-control'] = 'public, max-age=31536000, immutable'
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return }
    if (gzipOk && compressible(type) && st.size > 512) {
      let body = gzipCache.get(file)
      if (!body) { body = zlib.gzipSync(readFileSync(file), { level: 5 }); gzipCache.set(file, body) }
      res.writeHead(200, { ...headers, 'content-encoding': 'gzip', 'content-length': body.length }); res.end(body); return
    }
    res.writeHead(200, { ...headers, 'content-length': st.size })
    createReadStream(file).pipe(res)
  }
  if (HTTP1) {
    const server = http.createServer(handler)
    return new Promise(resolve => server.listen(WEB_PORT, '127.0.0.1', () => resolve({ server, access, setDist, getBootstrap, setLegacyLectureFixture, base: `http://127.0.0.1:${WEB_PORT}`, spki: null })))
  }
  const key = path.join(work, 'key.pem'); const cert = path.join(work, 'cert.pem')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' })
  const spki = execFileSync('sh', ['-c', `openssl x509 -in ${cert} -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`]).toString().trim()
  const server = http2.createSecureServer({ key: readFileSync(key), cert: readFileSync(cert), allowHTTP1: true }, handler)
  return new Promise(resolve => server.listen(WEB_PORT, '127.0.0.1', () => resolve({ server, access, setDist, getBootstrap, setLegacyLectureFixture, base: `https://127.0.0.1:${WEB_PORT}`, spki })))
}

function serveAccountingFixture(url, request, response) {
  if (url.pathname === '/__bench-accounting') {
    response.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-store' })
    response.end('<!doctype html><button id="open">打开</button><script src="/__bench-accounting.js"></script>')
  } else if (url.pathname === '/__bench-accounting.js') {
    response.writeHead(200, { 'content-type': TYPES['.js'], 'cache-control': 'no-store' })
    response.end(`
      const mode = new URLSearchParams(location.search).get('mode')
      const mark = (name, detail) => performance.mark('eqb-paper-open:' + name, { detail })
      const step = n => '/__bench-accounting-step?n=' + n
      const cached = n => step('cache' + n) + '&cache=1'
      async function waitFor(url, after) {
        if (after) mark('request', { url, after })
        await (await fetch(url)).text()
      }
      if (mode === 'prime') {
        Promise.all(Array.from({ length: 4 }, (_, i) => waitFor(cached(i + 1))))
          .then(() => { window.accountingReady = true })
      } else if (mode === 'partition') {
        const button = document.querySelector('#open')
        window.fetchBusiness = (probe, options) => fetch('/api/paper-browse/open?probe=' + probe, options).then(response => response.text())
        window.nextAccountingFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        button.onpointerenter = () => { window.prefetch = window.fetchBusiness('same-url', { cache: 'no-store' }) }
        button.onclick = () => {
          window.clickAt = performance.timeOrigin + performance.now()
          window.opened = window.nextAccountingFrame()
            .then(() => window.fetchBusiness('same-url', { cache: 'no-store' }))
        }
      } else if (mode === 'business') {
        document.querySelector('#open').onclick = async () => {
          await Promise.all([
            waitFor('/api/paper-browse/open?probe=1'),
            waitFor('/paper-assets/probe/versions/v1/analyses/writing-analysis-v1.json'),
          ])
          window.accountingReady = true
        }
      } else {
        mark('bootstrap-start')
        mark('bootstrap-ready')
        ;(async () => {
          if (mode === 'weighted') {
            await Promise.all([
              (async () => {
                await waitFor(step(1))
                await waitFor(step(2), [step(1)])
                await waitFor(step(3), [step(2)])
              })(),
              (async () => {
                for (let i = 1; i <= 4; i++) await waitFor(cached(i), i > 1 ? [cached(i - 1)] : undefined)
              })(),
            ])
            mark('ready-dependencies', { after: [step(3), cached(4)] })
            window.accountingReady = true
            return
          }
          await waitFor(step(1))
          if (mode === 'serial') {
            await waitFor(step(2), [step(1)])
            await waitFor(step(3), [step(2)])
          } else {
            await Promise.all([waitFor(step(2), [step(1)]), waitFor(step(3), [step(1)])])
          }
          mark('ready-dependencies', { after: [step(2), step(3)] })
          window.accountingReady = true
        })()
      }
    `)
  } else if (url.pathname === '/__bench-accounting-step'
      || (url.pathname === '/api/paper-browse/open' && url.searchParams.has('probe'))
      || url.pathname === '/paper-assets/probe/versions/v1/analyses/writing-analysis-v1.json') {
    if (url.searchParams.get('probe') === 'redirect-first') {
      response.writeHead(302, { location: '/api/paper-browse/open?probe=redirect-final', 'cache-control': 'no-store' })
      response.end()
      return true
    }
    // Cancellation fixture holds headers until Chromium cancels its own fetch.
    if (url.searchParams.get('probe')?.startsWith('abort-')) return true
    const revalidates = url.searchParams.get('probe') === 'revalidate'
    const fresh = url.searchParams.has('cache') || url.searchParams.get('probe') === 'fresh'
    const headers = {
      'content-type': TYPES['.json'],
      'cache-control': fresh ? 'public, max-age=3600, immutable' : revalidates ? 'public, max-age=0' : 'no-store',
      ...(revalidates ? { etag: '"benchmark-v1"' } : {}),
    }
    const unchanged = revalidates && request.headers['if-none-match'] === headers.etag
    response.writeHead(unchanged ? 304 : 200, headers)
    response.end(unchanged ? undefined : '{}')
  } else return false
  return true
}

async function expectHeldRequests(held, expected) {
  const deadline = performance.now() + 5000
  while (held.length < expected) {
    if (performance.now() >= deadline) throw new Error(`Only ${held.length} of ${expected} browser requests held`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

async function armAccounting(page, front, events, order, mode = 'click') {
  await page.goto(`${front.base}/__bench-accounting?mode=partition`)
  await page.mouse.move(0, 0)
  const cursor = listCursor(front, events)
  cursor.order = order
  Object.assign(cursor, await order.arm(page, '#open', mode))
  return cursor
}

async function expectUnresolved(operation, pattern) {
  try {
    await operation()
  } catch (error) {
    if (pattern.test(error.message)) return error
    throw error
  }
  throw new Error('An unresolved browser request was incorrectly settled')
}

async function verifyLateReceipts(page, front, events, order) {
  const cursor = await armAccounting(page, front, events, order, 'hover')
  const sameUrl = '**/api/paper-browse/open?probe=same-url'
  const held = []
  await page.route(sameUrl, route => new Promise((resolve, reject) => {
    held.push(() => route.continue().then(resolve, reject))
  }))
  try {
    const trigger = page.locator('#open')
    await trigger.hover()
    await expectHeldRequests(held, 1)
    await trigger.evaluate(button => button.click())
    await expectHeldRequests(held, 2)
    await page.evaluate(() => {
      window.__eqbPaperOpenOrder.markVisible()
      window.excluded = window.fetchBusiness('after-visible')
    })
    const ordered = await order.collect(page, events, cursor)
    if (front.access.slice(cursor.accessStart).some(row => row.url.includes('probe=same-url'))) {
      throw new Error('Held browser fetch reached the proxy before release')
    }
    await expectUnresolved(() => splitListBusinessAccess(front.access, ordered, cursor, front.base), /unmatched wire request/)
    held.splice(0).forEach(release => release())
    await page.evaluate(() => Promise.all([window.prefetch, window.opened, window.excluded]))
    const split = await settleListAccess(front, events, cursor, page)
    const [prefetch] = split.prefetchAccess
    const [click] = split.clickAccess
    if (split.prefetchRequests !== 1 || split.clickRequests !== 1 || prefetch.url !== click.url
        || prefetch.id === click.id || prefetch.requestId === click.requestId
        || !front.access.slice(cursor.accessStart).some(row => row.url.includes('probe=after-visible'))) {
      throw new Error(`Late and same-task browser requests: ${JSON.stringify(split)}`)
    }
    log('real delayed receipts and same-task exclusion', JSON.stringify(split))
  } finally {
    held.forEach(release => release())
    await page.unroute(sameUrl)
  }
}

async function verifyWindowEdges(page, front, events, order) {
  // Both calls use the same URL. The first starts after the collection cursor
  // and before the actual target click; the second starts inside the handler.
  const leftEdge = '**/api/paper-browse/open?probe=left-edge'
  const held = []
  const cursor = await armAccounting(page, front, events, order)
  await page.route(leftEdge, route => new Promise((resolve, reject) => {
    held.push(() => route.continue().then(resolve, reject))
  }), { times: 1 })
  try {
    await page.evaluate(() => {
      window.beforeIntent = window.fetchBusiness('left-edge', { cache: 'no-store' })
      document.querySelector('#open').onclick = () => {
        window.afterClick = window.fetchBusiness('left-edge', { cache: 'no-store' })
      }
    })
    await expectHeldRequests(held, 1)
    await page.locator('#open').evaluate(button => button.click())
    held.splice(0).forEach(release => release())
    await page.evaluate(async () => {
      await Promise.all([window.beforeIntent, window.afterClick])
      window.__eqbPaperOpenOrder.markVisible()
    })
    const split = await settleListAccess(front, events, cursor, page)
    const arrived = front.access.slice(cursor.accessStart).filter(row => row.url.includes('probe=left-edge'))
    if (arrived.length !== 2 || split.prefetchRequests !== 0 || split.clickRequests !== 1) {
      throw new Error(`Prepared but pre-intent request miscount: ${JSON.stringify({ arrived, split })}`)
    }
    log('real pre-intent wire receipt excluded', JSON.stringify({ arrived, split }))
  } finally {
    held.forEach(release => release())
    await page.unroute(leftEdge)
  }

  for (const [probe, preIntent, fromClick] of [
    ['abort-unique', 0, 1], ['abort-ambiguous', 0, 2], ['abort-cross-intent', 1, 1],
  ]) {
    const attempt = await armAccounting(page, front, events, order)
    const count = preIntent + fromClick
    const priorRequest = '**/api/paper-browse/open?probe=abort-cross-intent'
    const pendingPrior = []
    if (preIntent) {
      await page.route(priorRequest, route => new Promise((resolve, reject) => {
        pendingPrior.push(() => route.continue().then(resolve, reject))
      }), { times: 1 })
    }
    try {
      await page.evaluate(({ probe, preIntent, fromClick }) => {
        window.aborts = []
        window.abortedFetches = []
        function startAborts(count) {
          for (let index = 0; index < count; index++) {
            const controller = new AbortController()
            window.aborts.push(controller)
            window.abortedFetches.push(window.fetchBusiness(probe, {
              cache: 'no-store', signal: controller.signal,
            }).catch(error => error.name))
          }
        }
        startAborts(preIntent)
        document.querySelector('#open').onclick = () => startAborts(fromClick)
      }, { probe, preIntent, fromClick })
      if (preIntent) await expectHeldRequests(pendingPrior, preIntent)
      await page.locator('#open').evaluate(button => button.click())
      pendingPrior.splice(0).forEach(release => release())
      const deadline = performance.now() + 5000
      while (front.access.slice(attempt.accessStart).filter(row => row.url.endsWith(probe)).length < count) {
        if (performance.now() >= deadline) throw new Error(`Canceled fixture did not reach the server ${count} times`)
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      await page.evaluate(async () => {
        window.aborts.forEach(controller => controller.abort())
        const names = await Promise.all(window.abortedFetches)
        if (!names.every(name => name === 'AbortError')) throw new Error('Expected Chromium AbortError')
      })
      if (probe === 'abort-ambiguous') await page.evaluate(() => window.fetchBusiness('verified-independent'))
      await page.evaluate(() => window.__eqbPaperOpenOrder.markVisible())
      if (count === 1) {
        const split = await settleListAccess(front, events, attempt, page)
        if (split.clickRequests !== 1 || split.clickAccess[0]?.matchedBy !== 'unique-failure') {
          throw new Error(`Canceled server receipt miscount: ${JSON.stringify(split)}`)
        }
        log('unique loadingFailed receipt', JSON.stringify(split))
      } else {
        const error = await expectUnresolved(() => settleListAccess(front, events, attempt, page), /unresolved loadingFailed \(2 candidate receipts\)/)
        log('ambiguous loadingFailed receipts rejected', error.message)
        if (probe === 'abort-ambiguous') {
          const ordered = await order.collect(page, events, attempt)
          const actual = front.access.slice(attempt.accessStart).filter(row => row.url.endsWith(probe))
          const [first, second] = ordered.filter(row => row.failed && row.url.endsWith(probe))
          if (!first || !second || actual.length !== 2) throw new Error('Missing actual canceled calls and server receipts')
          // Use the actual receipts and one actual failed hop. Inject only the
          // mismatched wire association from the originally reviewed example.
          const evidence = ordered.filter(row => row !== second)
          evidence.push({ ...second, url: front.base + '/api/paper-browse/open?probe=controlled-mismatch', accessId: actual[0].id })
          const failure = await expectUnresolved(() => splitListBusinessAccess(front.access, evidence, attempt, front.base),
            /loadingFailed \(2 candidate receipts\)/)
          const row = failure.accounting
          if (row.listBusinessRequests !== null || row.confirmedBusinessRequestsLowerBound !== 1
              || evaluateTargets([{ ...row, kind: 'list-click', profile: 'fast', protocol: 'h2' }]).length) {
            throw new Error('A disputed receipt inflated the lower bound', { cause: failure })
          }
          log('real canceled receipts with controlled wire mismatch', JSON.stringify(row))
        }
      }
    } finally {
      pendingPrior.forEach(release => release())
      if (preIntent) await page.unroute(priorRequest)
    }
  }
}

async function browserNativeBehavior(page) {
  return page.evaluate(async () => {
    const url = new URL('/api/paper-browse/open?probe=native-contract', location.href).href
    let urlConversions = 0
    let methodReads = 0
    const input = { toString() { urlConversions++; return url } }
    const options = { get method() { methodReads++; return 'GET' } }
    const promise = fetch(input, options)
    const response = await promise
    const rejected = await fetch('http://[').then(() => 'fulfilled', error => error.name)
    let invalidSend
    try { new XMLHttpRequest().send() } catch (error) { invalidSend = error.name }
    const xhr = new XMLHttpRequest()
    xhr.open('GET', url)
    const loaded = new Promise(resolve => {
      xhr.onload = () => resolve([xhr.status, xhr.responseText])
      xhr.onerror = () => resolve('error')
    })
    const sent = xhr.send()
    function construct(operation, args) {
      try { Reflect.construct(operation, args); return 'constructed' }
      catch (error) { return error.name }
    }
    const receivers = await Promise.all([null, undefined].map(async receiver => {
      let request
      let fetchResult
      try { request = fetch.call(receiver, url) }
      catch (error) { fetchResult = ['throw', error.name] }
      if (request) fetchResult = await request.then(value => ['response', value.status], error => ['reject', error.name])
      let sendResult
      try { sendResult = XMLHttpRequest.prototype.send.call(receiver) }
      catch (error) { sendResult = ['throw', error.name] }
      return { fetch: fetchResult, send: sendResult }
    }))
    return { urlConversions, methodReads, rejected, invalidSend, nativePromise: promise instanceof Promise,
      fetch: [response.status, await response.text()], xhr: await loaded, sendReturnedUndefined: sent === undefined,
      receivers, constructors: [construct(fetch, [url]), construct(XMLHttpRequest.prototype.send, [])] }
  })
}

async function verifyPhaseEvidence(browser, contextOptions, page, front, events, order) {
  const nativeContext = await browser.newContext(contextOptions)
  try {
    const native = await nativeContext.newPage()
    await native.goto(`${front.base}/__bench-accounting?mode=partition`)
    await page.goto(`${front.base}/__bench-accounting?mode=partition`)
    const expected = await browserNativeBehavior(native)
    const wrapped = await browserNativeBehavior(page)
    if (JSON.stringify(expected) !== JSON.stringify(wrapped)
        || wrapped.urlConversions !== 1 || wrapped.methodReads !== 1 || !wrapped.nativePromise
        || wrapped.invalidSend !== 'InvalidStateError' || wrapped.rejected !== 'TypeError'
        || wrapped.fetch[0] !== 200 || wrapped.xhr[0] !== 200 || !wrapped.sendReturnedUndefined) {
      throw new Error(`Wrapped browser behavior changed: ${JSON.stringify({ expected, wrapped })}`)
    }
    log('native fetch/XHR forwarding equivalence', JSON.stringify(wrapped))
  } finally { await nativeContext.close() }

  for (const mode of ['hover', 'focus']) {
    const cursor = await armAccounting(page, front, events, order, mode)
    await page.evaluate(mode => {
      const button = document.querySelector('#open')
      button.onpointerenter = null
      button[mode === 'hover' ? 'onpointerenter' : 'onfocus'] = () => {
        window.prefetch = window.fetchBusiness('phase-evidence', { cache: 'no-store' })
      }
      button.onclick = () => {
        window.opened = Promise.all([window.fetchBusiness('phase-evidence', { cache: 'no-store' }),
          new Promise(resolve => {
            const xhr = new XMLHttpRequest()
            xhr.open('GET', '/api/paper-browse/open?probe=phase-evidence')
            xhr.onload = resolve
            xhr.send()
          })])
      }
    }, mode)
    const button = page.locator('#open')
    if (mode === 'hover') await button.hover()
    else await button.focus()
    await button.evaluate(element => element.click())
    await page.evaluate(async () => {
      await Promise.all([window.prefetch, window.opened])
      window.__eqbPaperOpenOrder.markVisible()
      await window.fetchBusiness('phase-after-visible', { cache: 'no-store' })
    })
    const split = await settleListAccess(front, events, cursor, page)
    if (split.prefetchRequests !== 1 || split.clickRequests !== 2) {
      throw new Error(`Same-URL fetch/XHR phase evidence lost: ${JSON.stringify(split)}`)
    }
    log(`same-URL ${mode} phases and same-click concurrent hops`, JSON.stringify(split))
  }

  const matrixRows = []
  const matrixFailures = []
  const matrix = createPaperScenarioLedger(['unwrapped', 'ancestor', 'redirect', 'continued'].map(kind => ({
    kind, paperId: 'accounting-fixture', run: 0,
  })), matrixRows, matrixFailures)
  for (const probe of ['unwrapped', 'ancestor', 'redirect']) await matrix.run(probe, async () => {
    const cursor = await armAccounting(page, front, events, order, probe === 'redirect' ? 'hover' : 'click')
    const redirect = '**/api/paper-browse/open?probe=redirect-first'
    const held = []
    if (probe === 'redirect') await page.route(redirect, route => new Promise((resolve, reject) => {
      held.push(() => route.continue().then(resolve, reject))
    }), { times: 1 })
    try {
      await page.evaluate(probe => {
        const button = document.querySelector('#open')
        button.onpointerenter = probe === 'redirect'
          ? () => { window.evidence = window.fetchBusiness('redirect-first') } : null
        if (probe === 'unwrapped') button.onclick = () => {
          window.evidence = Promise.all([
            new Promise(resolve => {
              const image = new Image()
              image.onload = resolve
              image.onerror = resolve
              image.src = '/api/paper-browse/open?probe=unwrapped'
            }),
            window.fetchBusiness('confirmed-one'),
            window.fetchBusiness('confirmed-two'),
          ])
        }
        else if (probe === 'ancestor') button.onclick = () => {
          window.evidence = window.fetchBusiness('outer-fetch', {
            get method() {
              if (!navigator.sendBeacon('/api/paper-browse/open?probe=ancestor-ping')) throw new Error('beacon not queued')
              return 'GET'
            },
          })
        }
        else button.onclick = null
      }, probe)
      const button = page.locator('#open')
      if (probe === 'redirect') {
        await button.hover()
        await expectHeldRequests(held, 1)
      }
      await button.evaluate(element => element.click())
      held.splice(0).forEach(release => release())
      await page.evaluate(async () => {
        await window.evidence
        window.__eqbPaperOpenOrder.markVisible()
      })
      if (probe === 'ancestor') {
        const deadline = performance.now() + 5000
        while (!front.access.slice(cursor.accessStart).some(row => row.url.includes('probe=ancestor-ping'))) {
          if (performance.now() >= deadline) throw new Error('Independent getter beacon did not reach the proxy')
          await new Promise(resolve => setTimeout(resolve, 10))
        }
      }
      const pattern = probe === 'redirect' ? /no page phase for hop .*\/1 .*redirect-final/
        : probe === 'ancestor' ? /no page phase for hop .*ancestor-ping/ : /no page phase for hop .*unwrapped/
      const error = await expectUnresolved(() => settleListAccess(front, events, cursor, page), pattern)
      if (probe === 'redirect' && error.accounting?.prefetchRequests !== 1) throw error
      if (probe === 'unwrapped') {
        const { accounting } = error
        const misses = evaluateTargets([{ ...accounting, protocol: 'h2', profile: 'fast', kind: 'list-click' }])
        if (accounting?.listBusinessRequests !== null || accounting?.confirmedBusinessRequestsLowerBound !== 2
            || !misses.some(miss => miss.metric === 'business requests including prefetch (confirmed lower bound)' && miss.value === 2)) {
          throw new Error('Browser scenario lost its proven lower-bound failure', { cause: error })
        }
        log('real unresolved total and proven lower bound', JSON.stringify({
          total: accounting.listBusinessRequests, confirmedLowerBound: accounting.confirmedBusinessRequestsLowerBound, misses,
        }))
      }
      log(`real ${probe} lacking phase evidence rejected`, error.message)
      return error.accounting
    } finally {
      held.forEach(release => release())
      if (probe === 'redirect') await page.unroute(redirect)
    }
  })
  await matrix.run('continued', async () => {
    const cursor = await armAccounting(page, front, events, order)
    await page.evaluate(() => {
      document.querySelector('#open').onclick = () => {
        window.evidence = window.fetchBusiness('continued', { cache: 'no-store' })
      }
    })
    await page.locator('#open').evaluate(element => element.click())
    await page.evaluate(async () => {
      await window.evidence
      window.__eqbPaperOpenOrder.markVisible()
    })
    return settleListAccess(front, events, cursor, page)
  })
  const statuses = matrix.close('unexecuted browser accounting case')
  if (statuses.map(row => row.status).join(',') !== 'unresolved,unresolved,unresolved,measured'
      || matrixRows.at(-1)?.clickRequests !== 1 || matrixFailures.length !== 3) {
    throw new Error(`Browser scenario matrix did not preserve later execution: ${JSON.stringify({ statuses, matrixRows })}`)
  }
  log('real unresolved browser scenarios preserve next case', JSON.stringify(statuses))

}

async function verifyBindinglessPaperOpen(browser, front, contextOptions, storageState, target) {
  const context = await browser.newContext({ ...contextOptions, storageState })
  try {
    await addPaperProbe(context, target)
    const page = await context.newPage()
    const { cdp, events } = await observeNetwork(context, page, PROFILES.fast)
    const order = await installPaperOrderObserver({
      send: (method, args) => cdp.send(method, args),
      on(event, receive) {
        if (event !== 'Runtime.bindingCalled') cdp.on(event, receive)
      },
    })
    await page.goto(front.base + '/?view=browse', { waitUntil: 'commit' })
    const row = await openFromList(page, front, target, events, order)
    if (row.listBusinessRequests !== null || !row.unresolved.some(reason => reason.includes('cannot bind target arm'))
        || row.target.paperId !== target.paperId || row.visible <= 0 || row.fontTransferBytes <= 0) {
      throw new Error('Missing document binding did not retain actual paper-open metrics')
    }
    log('real missing-binding open retains timing and fonts', JSON.stringify({
      visible: row.visible, fontTransferBytes: row.fontTransferBytes, unresolved: row.unresolved,
    }))
  } finally { await context.close() }
}

async function verifyReplacedPaperDocument(browser, front, contextOptions, storageState, target) {
  for (const boundary of ['scroll', 'signed']) {
    const context = await browser.newContext({ ...contextOptions, storageState })
    try {
      await addPaperProbe(context, target)
      const page = await context.newPage()
      const { cdp, events, order } = await observeNetwork(context, page, PROFILES.fast, undefined, true)
      await page.goto(front.base + '/?view=browse', { waitUntil: 'commit' })
      const replacement = async () => {
        const loader = async () => (await cdp.send('Page.getFrameTree')).frameTree.frame.loaderId
        const before = await loader()
        await page.goto(front.base + (boundary === 'scroll' ? '/?view=browse&replacement=1' : paperUrl(target)))
        if (boundary === 'signed') await page.waitForFunction(() => window.__bench.visible !== null)
        else await page.locator(`[data-open-paper-id="${target.paperId}"]`).first().waitFor()
        const after = await loader()
        if (before === after) throw new Error('Fixture failed to replace the actual top-level loader')
        log('real replacement loader', { boundary, before, after })
      }
      const observedPage = new Proxy(page, {
        get(actual, key) {
          if (key === 'waitForTimeout' && boundary === 'signed') return replacement
          if (key === 'locator' && boundary === 'scroll') return selector => ({ first() {
            const button = actual.locator(selector).first()
            return {
              waitFor: (...args) => button.waitFor(...args),
              async scrollIntoViewIfNeeded() { await button.scrollIntoViewIfNeeded(); await replacement() },
              evaluate: (...args) => button.evaluate(...args),
            }
          } })
          const value = actual[key]
          return typeof value === 'function' ? value.bind(actual) : value
        },
      })
      const rows = []
      const failures = []
      const ledger = createPaperScenarioLedger([{ kind: 'list-click' }], rows, failures)
      await ledger.run('list-click', () => openFromList(observedPage, front, target, events, order))
      if (rows.length || ledger.close()[0].status !== 'failed' || !failures[0].error.includes('Target document changed')) {
        throw new Error(`Replacement ${boundary} document entered original measurements: ${JSON.stringify({ rows, failures })}`)
      }
    } finally { await context.close() }
  }
}

async function verifyReplacementWhileSettling(browser, front, contextOptions, storageState, source, target) {
  for (const category of ['business', 'font']) {
    const context = await browser.newContext({ ...contextOptions, storageState })
    let navigation
    try {
      await addPaperProbe(context, source)
      const page = await context.newPage()
      const font = crossFontCandidates().termes.find(face => face.weight === '400' && face.style === 'normal')
      const held = []
      let hold = false
      const { cdp, events, order } = await observeNetwork(context, page, PROFILES.fast, (event, receive) => {
        const hop = events.findLast(row => row.id === event.requestId)
        if (hold && (category === 'font' ? hop?.url === front.base + font.path
          : hop?.url.startsWith(front.base + '/api/paper-browse/open?'))) {
          held.push({ event, receive })
        } else receive(event)
      }, true)
      const historyStart = front.access.length
      const cold = await measure(page, front, events, 'cold', () => page.goto(front.base + paperUrl(source)),
        undefined, undefined, category === 'font')
      const complete = category === 'font' && await completeCrossFontSource(page, cold)
      await page.goto(front.base + '/?view=browse')
      if (category === 'font') {
        await page.locator(`[data-open-paper-id="${target.paperId}"]`).first().evaluate((button, fontPath) => {
          button.addEventListener('click', () => {
            const gate = document.createElement('div')
            gate.dataset.pendingLecturePaperFont = ''
            document.body.append(gate)
            void fetch(fontPath, { cache: 'no-cache' }).then(response => response.arrayBuffer()).finally(() => gate.remove())
          }, { once: true })
        }, font.path)
      }
      let collections = 0
      let collectsAfterNavigation = 0
      let firstLoader
      let change
      let pendingReason
      let businessSettled = false
      cdp.on('Page.frameNavigated', ({ frame }) => {
        if (!frame.parentId && firstLoader && frame.loaderId !== firstLoader) {
          change ??= { loaderId: frame.loaderId, at: performance.now() }
        }
      })
      const observedOrder = {
        ...order,
        async collect(page, events, cursor) {
          collections++
          if (change) collectsAfterNavigation++
          const ordered = await order.collect(page, events, cursor)
          if (navigation) return ordered
          const include = category === 'font' && businessSettled ? includeFontAccess : undefined
          try {
            splitListBusinessAccess(front.access, ordered, cursor, front.base, include)
            if (category === 'font' && !include) businessSettled = true
          } catch (error) {
            if ((category === 'business' || include) && held.length && error.message.includes('wire response pending')) {
              pendingReason = error.message
              firstLoader = cursor.loaderId
              navigation = page.goto(front.base + '/?view=browse&replacement=settlement', { waitUntil: 'commit' })
              void navigation.catch(() => {})
            }
          }
          return ordered
        },
      }
      hold = true
      const kind = category === 'font' ? 'cross-paper' : 'list-click'
      const rows = []
      const failures = []
      const ledger = createPaperScenarioLedger([{ kind }, { kind: 'warm-reload' }], rows, failures)
      await ledger.run(kind, () => openFromList(page, front, target, events, observedOrder, undefined,
        complete && { historyStart, source: complete.census }))
      const ended = performance.now()
      await navigation
      await ledger.run('warm-reload', async () => ({ visible: 212 }))
      if (!change || !pendingReason || collectsAfterNavigation !== 0 || rows.length !== 1
          || ledger.close().map(row => row.status).join(',') !== 'failed,measured'
          || !failures[0]?.error.includes('Target document changed')) {
        throw new Error(`Replacement during ${category} settlement was not stopped: ${JSON.stringify({ change, pendingReason,
          collectsAfterNavigation, failures, rows: rows.map(({ kind, visible }) => ({ kind, visible })) })}`)
      }
      log('real replacement during settlement with held ExtraInfo', { category, firstLoader, replacement: change.loaderId,
        collections, collectsAfterNavigation, afterChangeMs: ended - change.at, pendingReason })
    } finally { await context.close() }
  }
}

async function remountPaperWithDelayedEntrance(page) {
  const remount = await page.locator('.paper-browse-zoom').evaluate(async zoom => {
    const replacement = zoom.cloneNode(true)
    zoom.replaceWith(replacement)
    const row = replacement.querySelector('[data-paper-group-status="rendered"]')
    const entrance = row.animate([{ opacity: 0 }, { opacity: 1 }], { delay: 5000, duration: 300, fill: 'backwards' })
    await entrance.ready
    const { width, height } = row.getBoundingClientRect()
    return { replaced: replacement.isConnected && !zoom.isConnected, group: row.dataset.paperBrowseAnchor,
      positiveArea: width > 0 && height > 0, opacity: getComputedStyle(row).opacity,
      playState: entrance.playState, endTime: entrance.effect.getComputedTiming().endTime }
  })
  if (!remount.replaced || !remount.group || !remount.positiveArea || remount.opacity !== '0'
      || remount.playState !== 'running' || !Number.isFinite(remount.endTime)) {
    throw new Error(`Same-publication remount did not reproduce a delayed row: ${JSON.stringify(remount)}`)
  }
  return remount
}

function pausePaperAncestor(page) {
  return page.locator('.paper-browse-zoom').evaluate(async zoom => {
    const animation = zoom.parentElement.animate([{ opacity: 1 }, { opacity: 0.5 }], { duration: 3000 })
    animation.pause()
    await animation.ready
    return animation.playState
  })
}

async function completeMutatedSource(page, cold, mutation, sourceUrl) {
  let remount
  let entranceWaitObserved = false
  const instrumented = {
    async evaluate(code) {
      const value = await page.evaluate(code)
      if (!entranceWaitObserved) {
        entranceWaitObserved = true
        if (mutation === 'new-document') {
          await page.goto(sourceUrl)
          await page.waitForFunction(() => window.__bench?.visible != null)
        } else if (mutation === 'entrance-remount') {
          remount = await remountPaperWithDelayedEntrance(page)
        } else {
          await page.locator('.paper-browse-shell').evaluate((shell, mutation) => {
            const zoom = shell.querySelector('.paper-browse-zoom')
            if (mutation === 'replace') {
              const replacement = zoom.cloneNode(false)
              replacement.textContent = '乙'
              zoom.replaceWith(replacement)
              shell.dataset.paperId += '-replacement'
            } else if (mutation === 'unmount') shell.remove()
            else if (mutation === 'group') zoom.querySelector('[data-paper-group-status="rendered"]').remove()
            else if (mutation === 'version') shell.dataset.sourceAssetVersion += '0'
            else if (mutation === 'digest') delete shell.dataset.publicationDigest
          }, mutation)
        }
      }
      return value
    },
  }
  const result = await completeCrossFontSource(instrumented, cold)
  if (result.census || !result.error) throw new Error(`Changed source ${mutation} was accepted`)
  if (mutation === 'entrance-remount' && (!remount || !/unfinished entrance animations/.test(result.error))) {
    throw new Error(`Same-publication remount did not reproduce a delayed row: ${JSON.stringify({ remount, error: result.error })}`)
  }
  log('real source changed after entrance wait (controlled)', { mutation, error: result.error, collectionMs: result.collectionMs, remount })
  return result
}

async function verifyOtherSourceChanges(browser, front, contextOptions, storageState, source) {
  for (const mutation of ['group', 'version', 'digest', 'new-document', 'paused-ancestor']) {
    const context = await browser.newContext({ ...contextOptions, storageState })
    try {
      await addPaperProbe(context, source)
      const page = await context.newPage()
      const { events } = await observeNetwork(context, page, PROFILES.fast)
      const sourceUrl = front.base + paperUrl(source)
      const cold = await measure(page, front, events, 'cold', () => page.goto(sourceUrl), undefined, undefined, true)
      if (mutation === 'paused-ancestor') {
        const state = await pausePaperAncestor(page)
        const result = await completeCrossFontSource(page, cold)
        if (state !== 'paused' || result.census || !/cannot finish while waiting/.test(result.error)) {
          throw new Error(`Real paused ancestor did not fail the source wait: ${JSON.stringify({ state, result })}`)
        }
        log('real paused ancestor fails source wait', { state, collectionMs: result.collectionMs, error: result.error })
        continue
      }
      const result = await completeMutatedSource(page, cold, mutation, sourceUrl)
      const reason = mutation === 'group' ? /Incomplete paper groups/
        : mutation === 'new-document' ? /document or signed frame changed/ : /shell or publication changed/
      if (!reason.test(result.error)) throw new Error(`Unexpected source ${mutation} failure: ${result.error}`)
    } finally { await context.close() }
  }
}

async function verifyCensusRemount(browser, front, contextOptions, storageState, source, target) {
  let remount
  let contexts = 0
  const instrumented = {
    async newContext(options) {
      const context = await browser.newContext(options)
      if (contexts++ > 0) return context
      const newPage = context.newPage.bind(context)
      context.newPage = async () => {
        const page = await newPage()
        const evaluate = page.evaluate.bind(page)
        page.evaluate = async (...args) => {
          const value = await evaluate(...args)
          // Normal census first evaluates its entrance wait after reading the signed frame.
          if (!remount && typeof args[0] === 'string') remount = await remountPaperWithDelayedEntrance(page)
          return value
        }
        return page
      }
      return context
    },
  }
  const targets = new Map([[source.paperId, source], [target.paperId, target]])
  const plan = { paperIds: [...targets.keys()], unavailable: new Map() }
  const { scenarios, failures, papers } = await renderedCensus(instrumented, front, plan, targets, new Map(), storageState)
  if (!remount || scenarios.length !== 2 || failures.length !== 1 || failures[0].paperId !== source.paperId
      || !/unfinished entrance animations/.test(failures[0].error)
      || scenarios[1].status !== 'measured' || papers.length !== 1 || papers[0].paperId !== target.paperId
      || !papers[0].regular || !papers[0].bold || !papers[0].groups) {
    throw new Error(`Formal census remount did not fail one paper and continue: ${JSON.stringify({ remount, scenarios })}`)
  }
  log('real formal census rejects remount and continues', { remount, scenarios,
    nextPaper: { paperId: papers[0].paperId, regular: papers[0].regular, bold: papers[0].bold } })

  const context = await browser.newContext({ ...contextOptions, storageState, reducedMotion: 'no-preference' })
  try {
    await addPaperProbe(context, source)
    const page = await context.newPage()
    const { events } = await observeNetwork(context, page, PROFILES.none)
    const waitForFunction = page.waitForFunction.bind(page)
    let state
    page.waitForFunction = async (...args) => {
      const signed = await waitForFunction(...args)
      state = await pausePaperAncestor(page)
      return signed
    }
    try {
      await measure(page, front, events, 'census', () => page.goto(front.base + paperUrl(source), { waitUntil: 'commit' }))
    } catch (error) {
      if (state !== 'paused' || !/cannot finish while waiting/.test(error.message)) throw error
      log('real formal census rejects paused ancestor', { state, error: error.message })
      return
    }
    throw new Error('Formal census accepted a paused ancestor')
  } finally { await context.close() }
}

async function verifyExtensionlessFontReceipt(page, front, events, order) {
  const cursor = await armAccounting(page, front, events, order)
  await page.locator('#open').evaluate((button, resource) => {
    button.onclick = () => { window.extensionlessFontLoad = new FontFace('Bench Extensionless', `url(${resource})`).load() }
    button.click()
  }, EXTENSIONLESS_FONT_TEST_URL)
  await page.evaluate(async () => {
    await window.extensionlessFontLoad
    window.__eqbPaperOpenOrder.markVisible()
  })
  const ordered = await order.collect(page, events, cursor)
  const request = ordered.find(item => item.url === front.base + EXTENSIONLESS_FONT_TEST_URL && item.accessId)
  if (request?.type !== 'Font' || request.wireStatus !== 200 || request.order) {
    throw new Error('Extensionless response did not produce an actual Font hop with a wire receipt and no page phase')
  }
  const receipts = front.access.slice(cursor.accessStart)
  if (receipts.filter(item => item.url === EXTENSIONLESS_FONT_TEST_URL && item.status === 200).length !== 1) {
    throw new Error('The extensionless Font must reach the local proxy once')
  }
  for (const include of [undefined, includeFontAccess]) {
    const unresolved = await expectUnresolved(() => splitListBusinessAccess(front.access, ordered, cursor, front.base, include),
      /no page phase.*resource\?id=font/)
    if (unresolved.accounting.listBusinessRequests !== null || unresolved.accounting.confirmedBusinessRequestsLowerBound !== 0) throw unresolved
    const inWindow = ordered.map(item => item === request ? { ...item, order: { token: cursor.token, phase: 'click' } } : item)
    if (splitListBusinessAccess(front.access, inWindow, cursor, front.base, include).clickRequests !== 1) {
      throw new Error('Extensionless Font disappeared from the controlled in-window projection')
    }
  }
  log('real extensionless CDP Font receipt and controlled phase', { accessId: request.accessId, status: request.wireStatus, type: request.type })
}

async function verifyCrossFontProbeRecheck(page, asset) {
  const token = await page.evaluate(() => window.__bench.visibleToken)
  const unexpectedFont = { isCustomFont: false, postScriptName: 'fixture-system-font', glyphCount: 1 }
  for (const { mode, reads, reason, providerCheck } of [
    { mode: 'first-empty', reads: 2, providerCheck: 'empty-recheck' },
    { mode: 'still-empty', reads: 2, reason: 'font probe returned no glyphs after one recheck', providerCheck: 'empty-recheck' },
    { mode: 'wrong-provider', reads: 1, reason: 'font probe used an unexpected provider', providerCheck: 'initial' },
    { mode: 'replace-original-node', reads: 1, reason: 'signed font witness node or text changed', providerCheck: 'empty-recheck' },
  ]) {
    let calls = 0
    const result = await confirmCrossFontWitness(page, token, asset, async read => {
      calls++
      if (mode === 'wrong-provider') return [...await read(), unexpectedFont]
      if (mode === 'replace-original-node') {
        await page.locator('[data-cross-font-fixture]').evaluate(element => {
          const original = element.firstChild
          original.replaceWith(document.createTextNode(original.data))
        })
      }
      // Return a controlled empty CDP result. The recovery reads real CDP glyphs.
      return mode === 'first-empty' && calls === 2 ? read() : []
    })
    assert.equal(calls, reads, mode)
    assert.equal(result.reason, reason, mode)
    assert.equal(result.providerCheck, providerCheck, mode)
    assert.equal(result.witness?.provider, reason ? undefined : asset.provider, mode)
    assert.equal(await page.locator('[data-cross-font-witness]').count(), 0, mode)
    log('controlled cross-paper probe result', { mode, calls, result })
  }
}

async function verifyCrossPaperFontReceipts(browser, front, contextOptions, storageState, source, target) {
  let fixture
  const layouts = {
    present: { style: '', eligible: true },
    late: { style: '', late: true },
    hidden: { style: 'height:0;overflow:hidden', zero: true },
    auto: { style: 'height:0;overflow:auto', zero: true },
    scroll: { style: 'height:0;overflow:scroll', zero: true },
    paint: { style: 'height:0;overflow:visible;contain:paint', zero: true },
    nested: { style: 'height:25px;overflow:auto', spanStyle: 'display:block;margin-top:120px' },
    outside: { style: 'margin-top:1600px;height:45px;overflow:auto', eligible: true },
  }
  const sourceFailureCases = [
    { mode: 'none', mutation: 'unmount' }, { mode: 'present', mutation: 'replace' }, { mode: '304', mutation: 'unmount' },
    { mode: 'present', mutation: 'entrance-remount' },
  ]
  for (const { mode, mutation } of [...[...Object.keys(layouts), '304', 'unresolved', '304-and-unresolved'].map(mode => ({ mode })),
    ...sourceFailureCases]) {
    const layout = layouts[mode]
    const context = await browser.newContext({ ...contextOptions, storageState })
    try {
      await addPaperProbe(context, source)
      const page = await context.newPage()
      const { cdp, events, order } = await observeNetwork(context, page, PROFILES.fast, undefined, true)
      const historyStart = front.access.length
      const sourceUrl = front.base + paperUrl(source)
      const cold = await measure(page, front, events, 'cold', () => page.goto(sourceUrl),
        undefined, undefined, true)
      const completeSource = mutation ? await completeMutatedSource(page, cold, mutation, sourceUrl)
        : await completeCrossFontSource(page, cold)
      if (!mutation && !completeSource.census) throw new Error(completeSource.error)
      if (!fixture) log('real complete cold cross-paper source', {
        firstRegular: cold.census.regular, firstBold: cold.census.bold,
        regular: completeSource.census.regular, bold: completeSource.census.bold,
        collectionMs: completeSource.collectionMs, animationCheckMs: completeSource.animationCheckMs,
      })
      if (!fixture) {
        for (const asset of crossFontCandidates().assets) {
          if (asset.weight !== 400 || events.some(row => row.url === front.base + asset.path)) continue
          const [first, last] = asset.ranges.find(([start, end]) => end >= 0x9F00 && start <= 0x9FFF) ?? []
          for (let code = Math.max(first, 0x9F00); code <= Math.min(last, 0x9FFF); code++) {
            if (completeSource.census.regularChars.includes(String.fromCodePoint(code))) continue
            fixture = { path: asset.path, char: String.fromCodePoint(code), code, provider: asset.provider }
            break
          }
          if (fixture) break
        }
      }
      if (!fixture || events.some(row => row.url === front.base + fixture.path)) throw new Error('Cross-font fixture requires an unseen fallback shard')
      await page.goto(front.base + '/?view=browse')
      const termes = crossFontCandidates().termes.find(font => font.weight === '400' && font.style === 'normal')
      if (!events.some(row => row.url === front.base + termes.path && row.status === 200)) throw new Error('The source must load the common Termes font')
      await page.locator(`[data-open-paper-id="${target.paperId}"]`).first().evaluate((button, { fixture, layout, mode, termes, paperId }) => {
        button.addEventListener('click', () => {
          const gate = document.createElement('div')
          gate.dataset.pendingLecturePaperFont = ''
          document.body.append(gate)
          const fontFixture = async () => {
            if (mode.includes('304')) await fetch(termes, { cache: 'no-cache' }).then(response => response.arrayBuffer())
            if (mode.includes('unresolved')) {
              await new Promise(resolve => {
                const image = new Image()
                image.onload = image.onerror = resolve
                image.src = fixture.path
              })
            }
            if (mode.includes('304') || mode.includes('unresolved') || mode === 'none') return
            const bytes = await fetch(fixture.path).then(response => {
              if (!response.ok) throw new Error(`Fixture font returned ${response.status}`)
              return response.arrayBuffer()
            })
            const face = new FontFace('EQB Source Han Serif', bytes, { weight: '400', unicodeRange: `U+${fixture.code.toString(16)}` })
            document.fonts.add(await face.load())
            const surface = await new Promise(resolve => {
              function find() {
                const node = document.querySelector(`[data-paper-id="${paperId}"] .paper-browse-zoom`)
                if (node) resolve(node)
                else requestAnimationFrame(find)
              }
              find()
            })
            const clip = document.createElement('div')
            const span = document.createElement('span')
            span.dataset.crossFontFixture = ''
            span.style.cssText = 'font-family:"EQB Source Han Serif";font-weight:400;font-style:normal;' + (layout.spanStyle ?? '')
            span.textContent = fixture.char
            clip.append(span)
            clip.style.cssText = layout.style
            if (!layout.late) surface.prepend(clip)
            window.__crossFixtureTiming = { beforeFrame: clip.isConnected, initialClipHeight: clip.getBoundingClientRect().height,
              clipBottom: clip.getBoundingClientRect().bottom, textTop: span.getBoundingClientRect().top, viewportBottom: innerHeight }
            if (!layout.eligible) {
              function waitForSignedFrame() {
                if (window.__bench.visible === null) return requestAnimationFrame(waitForSignedFrame)
                setTimeout(() => {
                  clip.style.cssText = ''
                  if (layout.spanStyle) span.style.marginTop = ''
                  if (!clip.isConnected) surface.prepend(clip)
                  window.__crossFixtureTiming.afterVisibleMs = performance.now() - window.__bench.visible
                }, 300)
              }
              requestAnimationFrame(waitForSignedFrame)
            }
          }
          void fontFixture().catch(error => { window.__crossFixtureError = error.message })
            .finally(() => gate.remove())
        }, { once: true })
      }, { fixture, layout, mode, termes: termes.path, paperId: target.paperId })
      const failures = []
      const rows = []
      let capturedWire
      const observedOrder = mode === '304' && !mutation ? {
        ...order,
        async collect(page, events, identity) {
          const ordered = await order.collect(page, events, identity)
          capturedWire = { ordered, identity }
          return ordered
        },
      } : order
      const cases = [{ kind: 'cross-paper', profile: 'fast' }, { kind: 'warm-reload' }]
      if (mutation) cases.unshift({ kind: 'cold', profile: 'fast' })
      const ledger = createPaperScenarioLedger(cases, rows, failures)
      if (mutation) await ledger.run('cold', async () => ({ ...cold, crossFontSource: null, crossFontSourceError: completeSource.error }))
      await ledger.run('cross-paper', () => openFromList(page, front, target, events, observedOrder, undefined,
        { historyStart, source: completeSource.census, sourceError: completeSource.error }))
      await ledger.run('warm-reload', async () => ({ visible: 812 }))
      const row = rows.find(result => result.kind === 'cross-paper')
      const statuses = ledger.close()
      const pageError = await page.evaluate(() => window.__crossFixtureError)
      if (!row || pageError || statuses.at(-1).status !== 'measured') {
        throw new Error(`Cross font ${mode} failed: ${JSON.stringify({ failures, pageError })}`)
      }
      const hits = front.access.slice(historyStart).filter(receipt => receipt.url === fixture.path)
      if (mode.includes('304')) {
        if (!row.crossFontViolations.some(receipt => receipt.url === termes.path && receipt.status === 304)) {
          throw new Error(`Did not observe the actual Termes 304 in the cross-paper window: ${JSON.stringify(row.crossFontViolations)}`)
        }
      }
      if (mode === '304' && !mutation) {
        const { ordered, identity } = capturedWire
        const term = ordered.find(hop => hop.accessId === row.crossFontViolations[0].id)
        const business = ordered.find(hop => hop.accessId === row.clickAccess[0].id)
        for (const [receipt, claimant] of [[term, business], [business, term]]) {
          const projection = [...ordered, { ...claimant, accessId: receipt.accessId, id: claimant.id + '-controlled' }]
          for (const [include, lower] of [[undefined, row.clickRequests - Number(receipt === business)], [includeFontAccess, Number(receipt !== term)]]) {
            const error = await expectUnresolved(() => splitListBusinessAccess(front.access, projection, identity, front.base, include),
              /mismatched or duplicate wire/)
            if (error.accounting.listBusinessRequests !== null || error.accounting.confirmedBusinessRequestsLowerBound !== lower) {
              throw new Error('Cross-category wire conflict lost an independent receipt', { cause: error })
            }
          }
        }
        log('controlled cross-category wire conflicts on real requests', { font: term.accessId, business: business.accessId })
      }
      if (mutation) {
        const known = Number(mode !== 'none')
        const targetMisses = evaluateTargets([{ ...row, listBusinessRequests: 1 }])
        if (!row.crossFontUnresolved.some(reason => reason.includes(completeSource.error))
            || row.crossFontRequests !== known || row.crossFontViolations.length !== known || row.crossFontExceptions.length
            || targetMisses.filter(miss => miss.metric.startsWith('cross-paper font')).length !== known
            || statuses.map(row => row.status).join(',') !== 'unresolved,unresolved,measured'
            || rows[0].visible !== cold.visible || rows[0].fontTransferBytes !== cold.fontTransferBytes) {
          throw new Error(`Cross font source failure did not keep measurements: ${JSON.stringify({ mode, statuses, targetMisses })}`)
        }
        log('real source failure keeps cold/target metrics and known font violations', { mutation, mode, known, coldMs: cold.visible,
          coldFontBytes: cold.fontTransferBytes, crossMs: row.visible, reasons: row.crossFontUnresolved, statuses })
      } else if (mode.includes('unresolved')) {
        if (hits.length !== 1 || row.crossFontRequests !== null || statuses[0].status !== 'unresolved') {
          throw new Error(`A real without-phase font request was not retained as unresolved: ${JSON.stringify({ hits, statuses })}`)
        }
      } else if (!mode.includes('304')) {
        const locator = page.locator('[data-cross-font-fixture]')
        await locator.waitFor({ state: 'visible' })
        await cdp.send('DOM.enable')
        await cdp.send('CSS.enable')
        const { root } = await cdp.send('DOM.getDocument')
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-cross-font-fixture]' })
        const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
        const provider = fonts.some(font => font.isCustomFont && font.glyphCount > 0 && font.postScriptName === fixture.provider)
        const included = row.crossFontExceptions.some(receipt => receipt.url === fixture.path && receipt.codepoint === fixture.code)
        const rejected = row.crossFontViolations.some(receipt => receipt.url === fixture.path)
        const timing = await page.evaluate(() => window.__crossFixtureTiming)
        if (hits.length !== 1 || hits[0].status !== 200 || !provider || included !== Boolean(layout.eligible) || rejected === Boolean(layout.eligible)
            || timing.beforeFrame === Boolean(layout.late) || (layout.zero && timing.initialClipHeight !== 0)
            || (!layout.eligible && !(timing.afterVisibleMs >= 300))
            || (mode === 'nested' && !(timing.textTop >= timing.clipBottom))
            || (mode === 'outside' && !(timing.textTop > timing.viewportBottom && timing.textTop < timing.clipBottom))) {
          throw new Error(`Cross font signed layout mismatch ${mode}: ${JSON.stringify({ hits, fonts, captured: row.crossFontEvidenceCost,
            included, rejected, timing, violations: row.crossFontViolations, unresolved: row.crossFontUnresolved })}`)
        }
        log('real cross-paper original node layout control', JSON.stringify({ mode, timing, laterProvider: fonts }))
      }
      const oneBusiness = { ...row, listBusinessRequests: 1 }
      log('real cross-paper font acceptance', JSON.stringify({ mode, codepoint: fixture.code,
        business: row.listBusinessRequests, businessOneControl: evaluateTargets([oneBusiness]), exactFonts: row.crossFontRequests,
        violations: row.crossFontViolations, exceptions: row.crossFontExceptions, unresolved: row.crossFontUnresolved,
        capture: row.crossFontEvidenceCost, statuses: statuses.map(row => row.status) }))
      if (mode === 'present' && !mutation) {
        await verifyCrossFontProbeRecheck(page, crossFontCandidates().assets.find(asset => asset.path === fixture.path))
      }
    } finally { await context.close() }
  }
}

async function verifyAccounting(browser, front, contextOptions, storageState, target, crossTarget) {
  if (crossTarget) {
    await verifyCrossPaperFontReceipts(browser, front, contextOptions, storageState, target, crossTarget)
    await verifyOtherSourceChanges(browser, front, contextOptions, storageState, target)
    if (option('census-motion') === 'normal') await verifyCensusRemount(browser, front, contextOptions, storageState, target, crossTarget)
    await verifyReplacementWhileSettling(browser, front, contextOptions, storageState, target, crossTarget)
  }
  const context = await browser.newContext({ ...contextOptions, storageState })
  try {
    const page = await context.newPage()
    const { events, order } = await observeNetwork(context, page, PROFILES.fast, undefined, true)
    await page.goto(`${front.base}/__bench-accounting?mode=prime`)
    await page.waitForFunction(() => window.accountingReady)
    for (const [mode, rounds] of [['parallel', 4], ['serial', 5], ['weighted', 5]]) {
      const start = events.length
      const accessStart = front.access.length
      await page.goto(`${front.base}/__bench-accounting?mode=${mode}`)
      await page.waitForFunction(() => window.accountingReady)
      const { marks, timeOrigin } = await page.evaluate(() => ({
        marks: performance.getEntriesByType('mark').map(({ name, detail, startTime }) => ({ name, detail, startTime })),
        timeOrigin: performance.timeOrigin,
      }))
      const causal = paperOpenCriticalChain({ requests: events.slice(start), marks, timeOrigin })
      if (mode === 'weighted' && (
        front.access.slice(accessStart).some(row => row.url.includes('cache=1'))
        || events.slice(start).filter(row => row.url.includes('cache=1') && row.cache).length !== 4
      )) throw new Error('Weighted fixture did not reuse all four native cache entries')
      if (causal.rounds !== rounds) throw new Error(`Accounting fixture ${mode}: ${JSON.stringify(causal)}`)
      const misses = evaluateTargets([{ profile: 'fast', protocol: 'h2', kind: 'cold', visible: 1300, fontTransferBytes: 400000, fontAccess: [], causal }])
      if (misses.length !== Number(rounds > 4)) throw new Error(`Critical round was misclassified: ${JSON.stringify(misses)}`)
    }
    await page.goto(`${front.base}/__bench-accounting?mode=partition`)
    await verifyExtensionlessFontReceipt(page, front, events, order)
    await page.goto(`${front.base}/__bench-accounting?mode=business`)
    const start = front.access.length
    await page.locator('#open').click()
    await page.waitForFunction(() => window.accountingReady)
    const count = front.access.slice(start).filter(isBusinessAccess).length
    const misses = evaluateTargets([{
      profile: 'fast', protocol: 'h2', kind: 'list-click', visible: 400, fontTransferBytes: 0, fontAccess: [],
      clickRequests: count, prefetchRequests: 0,
    }])
    if (count !== 2 || misses[0]?.value !== 2) throw new Error(`Sidecar undercount: ${JSON.stringify(misses)}`)
    await verifyLateReceipts(page, front, events, order)
    await verifyPhaseEvidence(browser, contextOptions, page, front, events, order)
    await verifyWindowEdges(page, front, events, order)
    await verifyBindinglessPaperOpen(browser, front, contextOptions, storageState, target)
    await verifyReplacedPaperDocument(browser, front, contextOptions, storageState, target)

    // No Playwright routes: observe native immutable hits and revalidation.
    const cacheContext = await browser.newContext(contextOptions)
    try {
      const cachePage = await cacheContext.newPage()
      let holdRevalidation = false
      const heldRevalidations = []
      const { events: cacheEvents, order: cacheOrder } = await observeNetwork(cacheContext, cachePage, PROFILES.fast, (event, receive) => {
        if (holdRevalidation && event.statusCode === 304) heldRevalidations.push(() => receive(event))
        else receive(event)
      }, true)
      await cachePage.goto(`${front.base}/__bench-accounting?mode=partition`)
      await cachePage.evaluate(() => Promise.all([window.fetchBusiness('fresh'), window.fetchBusiness('revalidate')]))
      for (const delayed of [false, true]) {
        const cursor = await armAccounting(cachePage, front, cacheEvents, cacheOrder)
        holdRevalidation = delayed
        await cachePage.evaluate(delayed => {
          document.querySelector('#open').onclick = () => {
            window.cacheClicks = Promise.all([
              window.fetchBusiness('fresh', { cache: 'force-cache' }),
              window.fetchBusiness('revalidate', { cache: 'no-cache' }),
              fetch('/api/auth/me?accounting=excluded'),
              ...(delayed ? [window.fetchBusiness('second-business', { cache: 'no-store' })] : []),
            ])
          }
        }, delayed)
        await cachePage.locator('#open').evaluate(button => button.click())
        await cachePage.evaluate(async () => {
          await window.cacheClicks
          window.__eqbPaperOpenOrder.markVisible()
        })
        if (delayed) {
          await expectHeldRequests(heldRevalidations, 1)
          const ordered = await cacheOrder.collect(cachePage, cacheEvents, cursor)
          await expectUnresolved(() => splitListBusinessAccess(front.access, ordered, cursor, front.base), /wire response pending/)
          holdRevalidation = false
          heldRevalidations.splice(0).forEach(release => release())
        }
        const cached = await settleListAccess(front, cacheEvents, cursor, cachePage)
        if (cached.clickRequests !== (delayed ? 2 : 1)
            || cached.clickAccess.filter(row => row.wireStatus === 304).length !== 1
            || front.access.slice(cursor.accessStart).some(row => row.url.includes('probe=fresh'))) {
          throw new Error(`Native cache or 304 miscount: ${JSON.stringify(cached)}`)
        }
        log(delayed ? 'native 304 with test-delayed ExtraInfo' : 'natural cache and 304', JSON.stringify(cached))
      }
    } finally {
      await cacheContext.close()
    }
    await addPaperProbe(context, target)
    await context.addInitScript(() => {
      const mutation = new URLSearchParams(location.search).get('bench-group-mutation')
      if (!mutation) return
      const observer = new MutationObserver(() => {
        const groups = document.querySelectorAll('.paper-browse-zoom [data-paper-group-status="rendered"]')
        if (groups.length < 2) return
        observer.disconnect()
        const [first, second] = groups
        if (mutation === 'delayed' || mutation === 'zero-height') {
          const surface = second.querySelector('.ps-surface, .pi-writing-page, .canonical-error-correction')
          if (!surface) return
          const marker = document.createComment('delayed paper surface')
          const original = surface.getAttribute('style')
          if (mutation === 'zero-height') {
            for (const [name, value] of [
              ['height', '0'], ['min-height', '0'], ['max-height', '0'],
              ['padding-block', '0'], ['border-block-width', '0'], ['overflow', 'hidden'],
            ]) surface.style.setProperty(name, value, 'important')
          } else surface.replaceWith(marker)
          requestAnimationFrame(() => requestAnimationFrame(async () => {
            const trace = window.fixtureDelay = {
              firstReady: performance.now(),
              earlyVisible: window.__bench.visible,
              firstHasLayout: Boolean(first.querySelector('.ps-surface, .pi-writing-page, .canonical-error-correction')?.getClientRects().length),
              secondConnected: surface.isConnected,
              secondRects: [...surface.getClientRects()].map(({ width, height }) => ({ width, height })),
            }
            await (await fetch('/api/paper-browse/open?probe=delayed-group')).text()
            trace.secondReady = performance.now()
            if (mutation === 'zero-height') {
              if (original === null) surface.removeAttribute('style')
              else surface.setAttribute('style', original)
            } else marker.replaceWith(surface)
          }))
        } else if (mutation === 'missing') {
          const placeholder = document.createElement('div')
          placeholder.className = 'paper-browse-placeholder'
          placeholder.textContent = '受支持题组渲染失败'
          second.replaceChildren(placeholder)
        } else if (mutation === 'unsupported') {
          second.dataset.paperGroupStatus = 'unsupported'
        } else {
          const copy = first.cloneNode(true)
          if (mutation === 'extra') copy.dataset.paperBrowseAnchor = 'unexpected-fixture-group'
          if (mutation === 'failed-copy') {
            copy.dataset.paperGroupStatus = 'failed'
            copy.replaceChildren()
          }
          first.after(copy)
        }
      })
      observer.observe(document, { subtree: true, childList: true })
    })
    for (const mutation of ['delayed', 'zero-height']) {
      const delayedUrl = front.base + paperUrl(target, `&bench-group-mutation=${mutation}`)
      const delayed = await measure(page, front, events, 'cold', () => page.goto(delayedUrl, { waitUntil: 'commit' }))
      const trace = await page.evaluate(() => ({ ...window.fixtureDelay, visible: window.__bench.visible }))
      if (!trace.firstHasLayout || trace.earlyVisible != null || trace.visible < trace.secondReady
          || !delayed.businessAccess.some(row => row.url.includes('probe=delayed-group'))) {
        throw new Error(`Paper opened before its ${mutation} group: ${JSON.stringify(trace)}`)
      }
      if (mutation === 'zero-height' && (!trace.secondConnected
          || !trace.secondRects.some(rect => rect.width > 0 && rect.height === 0)
          || trace.secondRects.some(rect => rect.width > 0 && rect.height > 0))) {
        throw new Error(`Expected a mounted zero-height Paper surface: ${JSON.stringify(trace)}`)
      }
      log(`timing waited for ${mutation} Paper surface`, JSON.stringify(trace))
    }
    for (const kind of ['cold', 'census']) {
      for (const [mutation, reason] of [
        ['missing', /failed /], ['unsupported', /failed /], ['extra', /unexpected-fixture-group expected 0, got 1/],
        ['duplicate', /expected 1, got 2/], ['failed-copy', /failed /],
      ]) {
        try {
          const url = front.base + paperUrl(target, `&bench-group-mutation=${mutation}`)
          await measure(page, front, events, kind, () => page.goto(url, { waitUntil: 'commit' }), undefined, 4500)
        } catch (error) {
          if (!error.message.startsWith('Incomplete paper groups:') || !reason.test(error.message)) throw error
          continue
        }
        throw new Error(`${kind} incorrectly accepted paper group mutation ${mutation}`)
      }
    }
    log('PASS accounting: weighted network rounds, late same-URL requests, real cache and 304, all group mutations rejected in timing and census')
  } finally {
    await context.close()
  }
}

// ---------- in-page probe ----------
// Runs before any page script on every navigation.
function paperFrame(shell) {
  const hasArea = element => Boolean(element && [...element.getClientRects()]
    .some(rect => rect.width > 0 && rect.height > 0))
  return {
    firstPageHasArea: hasArea(shell.querySelector('.paper-browse-zoom :is(.ps-page, .wp-page)')),
    groups: [...shell.querySelectorAll('.paper-browse-zoom [data-paper-group-status]')].map(card => {
      const surfaces = [...card.querySelectorAll('.ps-surface, .pi-writing-page, .canonical-error-correction')]
      return {
        id: card.dataset.paperBrowseAnchor,
        status: card.dataset.paperGroupStatus,
        hasSurface: surfaces.length > 0 && surfaces.every(hasArea),
      }
    }),
  }
}

export function addPaperProbe(context, target) {
  return context.addInitScript({ content: `(${PROBE})(${JSON.stringify(target)}, ${assertCompletePaperGroups}, ${paperFrame}, ${captureCrossFontWitnesses})` })
}

const PROBE = (expected, assertGroups, readFrame, captureFontWitnesses) => {
  const b = window.__bench = { longtasks: [], gateFirst: null, gateLast: null, skeletonLast: null, visible: null, visibleGroups: null, groupCheckMs: null, groupError: null, started: 0, expected }
  try { performance.setResourceTimingBufferSize(2000) } catch {}
  try {
    new PerformanceObserver(list => { for (const e of list.getEntries()) b.longtasks.push([Math.round(e.startTime), Math.round(e.duration)]) })
      .observe({ type: 'longtask', buffered: true })
  } catch {}
  const tick = () => {
    if (b.visible != null) { requestAnimationFrame(tick); return }
    const now = performance.now()
    const gate = document.querySelector('[data-pending-lecture-paper-font]')
      || [...document.querySelectorAll('[role=status]')].some(n => n.textContent.includes('正在加载试卷字体'))
    if (gate) { b.gateFirst ??= now; b.gateLast = now }
    // Page-level waits only (a busy button elsewhere is not the paper).
    const busy = document.querySelector('.paper-browse-skeleton-shell, .auth-gate-loading')
    if (busy) b.skeletonLast = now
    const shell = document.querySelector('.paper-browse-shell')
    const target = b.expected
    if (target && !gate && !busy && shell
      && shell.dataset.paperId === target.paperId
      && shell.dataset.sourceAssetVersion === String(target.version)
      && (!target.digest || shell.dataset.publicationDigest === target.digest)
      && document.fonts.status === 'loaded'
      && [...document.fonts].some(face => face.family === 'EQB Termes' && face.status === 'loaded')
      && [...document.fonts].some(face => face.family === 'EQB Source Han Serif' && face.status === 'loaded')) {
      const groupCheckStarted = performance.now()
      const { firstPageHasArea, groups } = readFrame(shell)
      try {
        if (!firstPageHasArea) throw new Error('Incomplete paper groups: first page has no positive area')
        assertGroups(target.expectedGroupIds, groups, target.unsupportedGroupIds)
        b.visibleGroups = groups
        b.visible = performance.now()
        window.__eqbPaperOpenOrder?.markVisible()
        b.visibleToken = window.__eqbPaperOpenOrder?.snapshot().token
        b.groupCheckMs = b.visible - groupCheckStarted
        b.groupError = null
        if (b.crossFontCandidates) {
          const started = performance.now()
          b.crossFontWitnesses = captureFontWitnesses(shell, b.crossFontCandidates, b.started, b.visible)
          b.crossFontCaptureMs = performance.now() - started
        }
      } catch (error) {
        b.groupError = error.message
      }
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

function classify(name, cdpType) {
  const u = new URL(name)
  if (u.pathname.startsWith('/fonts/paper/web/') || /\/paper-fonts\/han-/.test(u.pathname)) return 'font-han'
  if (cdpType === 'Font' || /\.(otf|woff2)$/.test(u.pathname)) return 'font-termes'
  if (u.pathname.startsWith('/api/')) return 'api'
  if (u.pathname.startsWith('/paper-assets/')) return 'paper-asset'
  if (u.pathname.endsWith('.js')) return 'js'
  if (u.pathname.endsWith('.css')) return 'css'
  return 'other'
}
const short = (name) => { const u = new URL(name); return (u.pathname + u.search).replace(/\?v=[0-9a-f]{64}/, '').replace(/-[A-Za-z0-9_-]{8}\.(js|css)$/, '.$1') }

// Requests that cannot gate the paper (icons, post-render sidecars).
const SIDE_REQUEST = /\/(favicon|brand)\/?|favicon-|\/product-review|writing-analysis|listening-analysis|\/api\/ai\/status/
// Walk back from paper visible: latest resource that finished before the current point,
// then the latest one that finished before that one started. Timing causality only.
function criticalChain(resources, navEnd, visible) {
  const chain = []
  const selected = new Set()
  let point = visible
  for (;;) {
    const candidates = resources.filter(r => !selected.has(r) && r.responseEnd <= point + 1 && r.transferSize > 0 && !SIDE_REQUEST.test(r.name))
    if (!candidates.length) break
    const pick = candidates.reduce((a, b) => (b.responseEnd > a.responseEnd ? b : a))
    selected.add(pick)
    if (pick.startTime < navEnd) { chain.unshift({ ...pick, gapAfter: Math.round(point - pick.responseEnd) }); break }
    chain.unshift({ ...pick, gapAfter: Math.round(point - pick.responseEnd) })
    point = pick.startTime
  }
  return chain
}

function isBusinessAccess(row) {
  return /^\/(api|paper-assets|user-space)\//.test(row.url) && !/^\/api\/auth\//.test(row.url)
}

function isFontResource(url, type) {
  return classify(url, type).startsWith('font-')
}

export const includeFontAccess = (row, origin) => isFontResource(new URL(row.url, origin).href, row.type)

let crossFontAssets
function crossFontCandidates() {
  if (!crossFontAssets) {
    const read = file => JSON.parse(readFileSync(path.join(ROOT, file)))
    const directory = 'app/src/shared-ui/papersurface'
    const han = read(`${directory}/paperWebFonts.json`)
    // BUB-372: the Termes superscript/subscript faces draw those characters
    // (⁴ is also in a Han fallback shard), so they never witness a Han shard.
    const subSup = read(`${directory}/paperTermesSubSupFonts.json`)
    const termes = read(`${directory}/paperTermesFonts.json`).map(face => ({ ...face, ranges: [...face.ranges,
      ...subSup.filter(extra => extra.weight === face.weight && extra.style === face.style).flatMap(extra => extra.ranges)] }))
    const partition = read('scripts/paper-font-fallback-partition.json')
    const assets = han.flatMap(face => {
      const pinned = new Map(partition[face.weight].shards.map(shard => [shard.path, shard.sha256]))
      return face.shards.filter(shard => pinned.get(shard.path) === shard.sha256).map(shard => ({
        ...shard, weight: Number(face.weight),
        provider: `EQBWebHanSerif-${face.weight === '700' ? 'Bold' : 'Regular'}-${shard.path.match(/fallback-\d+/)[0]}`,
      }))
    })
    crossFontAssets = { assets, termes }
  }
  return crossFontAssets
}

export function captureCrossFontWitnesses(shell, { assets, termes, source }, started, visible) {
  const seen = new Set(performance.getEntriesByType('resource')
    .filter(row => row.startTime >= started && row.responseEnd <= visible && new URL(row.name).origin === location.origin)
    .map(row => new URL(row.name).pathname))
  const candidates = assets.filter(asset => seen.has(asset.path))
  const witnesses = new Map()
  window.__benchCrossFontWitnesses = witnesses
  if (!candidates.length) return { paths: [], candidates: 0 }

  const covers = (ranges, code) => ranges.some(([first, last]) => code >= first && code <= last)
  const positive = value => Number.isFinite(value) && value > 0
  const rootStyle = getComputedStyle(document.documentElement)
  const bodyStyle = getComputedStyle(document.body)
  // In standards mode the body's overflow propagates only when the root's
  // overflow is visible and containment does not stop propagation.
  const bodyOverflowIsViewport = document.scrollingElement === document.documentElement
    && document.body.parentElement === document.documentElement
    && rootStyle.overflowX === 'visible' && rootStyle.overflowY === 'visible'
    && rootStyle.contain === 'none' && bodyStyle.contain === 'none'
  const properties = ['font-family', 'font-style', 'font-weight', 'font-stretch', 'font-size', 'font-variant',
    'font-kerning', 'font-feature-settings', 'font-variation-settings', 'font-optical-sizing',
    'font-synthesis', 'letter-spacing', 'word-spacing', 'direction', 'unicode-bidi', 'text-transform']
  const old = { 400: new Set(source.regularChars), 700: new Set(source.boldChars) }
  const range = document.createRange()
  const root = shell.querySelector('.paper-browse-zoom')
  if (!root) return { paths: [], candidates: candidates.length }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node && witnesses.size < candidates.length; node = walker.nextNode()) {
    const element = node.parentElement
    if (element.closest('style, script, .visually-hidden, [data-paper-ui], .paper-browse-placeholder')) continue
    const style = getComputedStyle(element)
    const weight = Number(style.fontWeight) >= 600 ? 700 : 400
    const italic = /^(italic|oblique)/.test(style.fontStyle)
    const primary = termes.find(face => Number(face.weight) === weight && face.style === (italic ? 'italic' : 'normal'))
    for (const { 0: char, index } of node.data.matchAll(/[^\s\p{Cf}\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu)) {
      const code = char.codePointAt(0)
      if (old[weight].has(char) || covers(primary.ranges, code)) continue
      const asset = candidates.find(item => item.weight === weight && !witnesses.has(item.path) && covers(item.ranges, code))
      if (!asset) continue
      range.setStart(node, index)
      range.setEnd(node, index + char.length)
      let rects = [...range.getClientRects()].filter(rect => positive(rect.width) && positive(rect.height))
        .map(({ left, top, right, bottom }) => ({ left, top, right, bottom }))
      for (let parent = element; parent && rects.length; parent = parent.parentElement) {
        const computed = getComputedStyle(parent)
        const matrix = computed.transform === 'none' ? [1, 0, 0, 1, 0, 0]
          : computed.transform.match(/^matrix\(([^)]+)\)$/)?.[1].split(',').map(Number)
        const scale = computed.scale === 'none' ? [1] : computed.scale.split(/\s+/).map(Number)
        if (computed.display === 'none' || computed.visibility !== 'visible' || Number(computed.opacity) === 0
            || computed.contentVisibility !== 'visible' || computed.clipPath !== 'none' || computed.clip !== 'auto'
            || computed.maskImage !== 'none' || computed.rotate !== 'none' || computed.perspective !== 'none'
            || matrix?.length !== 6 || !matrix.every(Number.isFinite) || matrix[1] !== 0 || matrix[2] !== 0
            || !positive(matrix[0]) || !positive(matrix[3]) || scale.length > 2 || !scale.every(positive)) {
          rects = []
          break
        }
        const viewport = parent === document.scrollingElement || (parent === document.body && bodyOverflowIsViewport)
        const paint = /(?:^|\s)(?:paint|content|strict)(?:\s|$)/.test(computed.contain)
        const clipX = paint || (!viewport && computed.overflowX !== 'visible')
        const clipY = paint || (!viewport && computed.overflowY !== 'visible')
        if (!clipX && !clipY) continue
        const box = parent.getBoundingClientRect()
        const scaleX = clipX ? box.width / parent.offsetWidth : 1
        const scaleY = clipY ? box.height / parent.offsetHeight : 1
        if ((clipX && (!positive(scaleX) || !positive(parent.clientWidth)))
            || (clipY && (!positive(scaleY) || !positive(parent.clientHeight)))
            || [computed.borderTopLeftRadius, computed.borderTopRightRadius, computed.borderBottomLeftRadius,
              computed.borderBottomRightRadius].some(radius => radius !== '0px')
            || computed.overflowClipMargin !== '0px') {
          rects = []
          break
        }
        const left = box.left + parent.clientLeft * scaleX
        const top = box.top + parent.clientTop * scaleY
        rects = rects.map(rect => ({
          left: clipX ? Math.max(rect.left, left) : rect.left,
          right: clipX ? Math.min(rect.right, left + parent.clientWidth * scaleX) : rect.right,
          top: clipY ? Math.max(rect.top, top) : rect.top,
          bottom: clipY ? Math.min(rect.bottom, top + parent.clientHeight * scaleY) : rect.bottom,
        })).filter(rect => rect.right > rect.left && rect.bottom > rect.top)
      }
      if (!rects.length) continue
      witnesses.set(asset.path, { node, element, index, char, rects, weight, italic,
        css: properties.map(key => [key, style.getPropertyValue(key)]),
        lang: element.closest('[lang]')?.lang || document.documentElement.lang })
    }
  }
  return { paths: [...witnesses.keys()], candidates: candidates.length }
}

async function confirmCrossFontWitness(page, token, asset, readProbeFonts = read => read()) {
  const checkWitness = async retry => page.evaluate(async ({ token, assetPath, retry }) => {
    if (retry) {
      const nextFrame = await new Promise(resolve => {
        const frame = requestAnimationFrame(() => {
          clearTimeout(timer)
          resolve(true)
        })
        const timer = setTimeout(() => {
          cancelAnimationFrame(frame)
          resolve(false)
        }, 100)
      })
      if (!nextFrame) return { reason: 'font probe frame timed out' }
    }
    if (window.__bench?.visibleToken !== token) return { documentChanged: true }
    const witness = window.__benchCrossFontWitnesses?.get(assetPath)
    if (!witness?.node.isConnected || witness.node.parentElement !== witness.element
        || witness.node.data.slice(witness.index, witness.index + witness.char.length) !== witness.char) {
      return { reason: 'signed font witness node or text changed' }
    }
    const style = getComputedStyle(witness.element)
    if (witness.css.some(([key, value]) => style.getPropertyValue(key) !== value)) {
      return { reason: 'signed font witness computed style changed' }
    }
    if (!retry) {
      const probe = document.createElement('div')
      probe.dataset.crossFontWitness = ''
      probe.style.cssText = 'position:fixed;left:-10000px;top:0;width:max-content;pointer-events:none'
      for (const [key, value] of witness.css) probe.style.setProperty(key, value)
      probe.lang = witness.lang
      probe.textContent = witness.char
      document.body.append(probe)
      witness.probe = probe
    }
    if (!witness.probe?.isConnected || witness.probe.textContent !== witness.char) {
      return { reason: 'font probe node or text changed' }
    }
    // Materialize the offscreen probe's layout before asking CDP for its used glyphs.
    witness.probe.getBoundingClientRect()
    return { witness: { codepoint: witness.char.codePointAt(0), weight: witness.weight, italic: witness.italic, rects: witness.rects } }
  }, { token, assetPath: asset.path, retry })

  let cdp
  try {
    for (const providerCheck of ['initial', 'empty-recheck']) {
      const prepared = await checkWitness(providerCheck === 'empty-recheck')
      if (prepared.documentChanged) throw new TargetDocumentChangedError('Target document changed while checking the signed font witness')
      if (prepared.reason) return { reason: prepared.reason, providerCheck }
      if (!cdp) {
        cdp = await page.context().newCDPSession(page)
        await cdp.send('DOM.enable')
        await cdp.send('CSS.enable')
      }
      const { root } = await cdp.send('DOM.getDocument')
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-cross-font-witness]' })
      if (!nodeId) return { reason: 'font probe missing from CDP', providerCheck }
      const fonts = await readProbeFonts(async () => (await cdp.send('CSS.getPlatformFontsForNode', { nodeId })).fonts)
      const active = fonts.filter(font => font.glyphCount > 0)
      if (active.length) {
        if (active.every(font => font.isCustomFont && font.postScriptName === asset.provider)) {
          return { witness: { ...prepared.witness, provider: asset.provider, sha256: asset.sha256 }, providerCheck }
        }
        return { reason: 'font probe used an unexpected provider', providerCheck, fonts: active }
      }
    }
    return { reason: 'font probe returned no glyphs after one recheck', providerCheck: 'empty-recheck' }
  } finally {
    try { await cdp?.detach() } finally {
      await page.locator('[data-cross-font-witness]').evaluateAll(elements => elements.forEach(element => element.remove()))
    }
  }
}

export async function settleCrossFonts(front, events, cursor, page, bench) {
  const fontSettlementCost = {}
  let split
  try {
    split = await settleListAccess(front, events, cursor, page, includeFontAccess, fontSettlementCost)
  } catch (error) {
    if (error instanceof TargetDocumentChangedError) throw error
    split = error.accounting ?? { listBusinessRequests: null, unresolved: [error.message], clickAccess: [], prefetchAccess: [] }
  }
  const violations = []
  const exceptions = []
  const sourceError = cursor.crossFonts.source ? undefined : (cursor.crossFonts.sourceError ?? 'missing source paper census')
  const checked = performance.now()
  for (const receipt of [...split.prefetchAccess, ...split.clickAccess]) {
    const asset = crossFontCandidates().assets.find(item => receipt.url === item.path)
    const eventIndex = events.findIndex(row => row.id === receipt.requestId && row.accessId === receipt.id)
    const previousAccess = front.access.slice(cursor.crossFonts.historyStart, Number(receipt.id) - 1)
      .some(row => new URL(row.url, front.base).pathname === asset?.path)
    const previousEvent = events.slice(0, eventIndex)
      .some(row => new URL(row.url).pathname === asset?.path)
    const reason = sourceError ? 'missing source paper census'
      : !asset ? 'not a pinned fallback shard'
      : eventIndex < cursor.eventStart || receipt.wireStatus !== 200 || receipt.status !== 200 ? 'no uniquely matched network 200'
      : previousAccess || previousEvent ? 'font already observed in this context'
      : !bench.crossFontWitnesses?.paths.includes(asset.path) ? 'no original-frame layout witness' : null
    if (reason) {
      violations.push({ ...receipt, reason })
      continue
    }
    const { witness, ...check } = await confirmCrossFontWitness(page, cursor.token, asset)
    if (witness) {
      exceptions.push({ ...receipt, ...witness, ...check })
    } else {
      violations.push({ ...receipt, ...check })
    }
  }
  return {
    crossFontRequests: split.listBusinessRequests,
    crossFontUnresolved: sourceError ? [...split.unresolved ?? [], `source paper census unavailable: ${sourceError}`] : split.unresolved,
    crossFontViolations: violations,
    crossFontExceptions: exceptions,
    fontSettlementCost,
    crossFontEvidenceCost: { captureMs: bench.crossFontCaptureMs, candidates: bench.crossFontWitnesses?.candidates,
      providerMs: performance.now() - checked },
  }
}

function listCursor(front, events) {
  return {
    started: performance.timeOrigin + performance.now(),
    accessStart: front.access.length,
    eventStart: events.length,
  }
}

function consumedPreIntentOpen(access, events, cursor, origin) {
  if (cursor.renderedOpen !== cursor.expectedOpen) return null
  const candidates = events.filter(request => request.url === origin + cursor.expectedOpen
    && request.frameId === cursor.frameId && request.loaderId === cursor.loaderId
    && request.method === 'GET' && request.hop === 0 && request.status === 200)
  if (candidates.length !== 1) return null
  const [request] = candidates
  if (request.order?.token !== cursor.token || request.order.phase !== 'before'
    || !request.wireObserved || request.wireStatus !== 200 || !request.accessId) return null
  const receipts = access.filter(row => row.id === request.accessId)
  if (receipts.length !== 1) return null
  const [receipt] = receipts
  if (receipt.url !== cursor.expectedOpen || receipt.method !== request.method || receipt.status !== 200) return null
  return { ...receipt, requestId: request.id, initiated: request.wall, wireStatus: request.wireStatus,
    matchedBy: 'wire', beforeIntent: true }
}

export function splitListBusinessAccess(access, events, cursor, origin, include = isBusinessAccess) {
  const allServerRows = access.slice(cursor.accessStart)
  const byId = new Map()
  const claims = new Map()
  const disputed = new Map()
  const relevantIds = new Set()
  function dispute(id, reason) {
    if (!disputed.has(id)) disputed.set(id, [])
    disputed.get(id).push(reason)
  }
  const categoryIds = new Set()
  for (const row of allServerRows) {
    if (byId.has(row.id)) dispute(row.id, `duplicate server access ID ${row.id}`)
    else byId.set(row.id, row)
    if (include(row, origin)) {
      categoryIds.add(row.id)
      relevantIds.add(row.id)
    }
  }

  const requests = []
  for (const [index, request] of events.entries()) {
    const url = new URL(request.url)
    if (url.origin !== origin) continue
    const resource = url.pathname + url.search
    const inCategory = include({ url: resource, type: request.type }, origin)
    const phase = !request.order ? undefined : request.order.token === cursor.token ? request.order.phase : 'before'
    const arrival = byId.get(request.accessId)
    if (arrival) {
      if (inCategory) relevantIds.add(arrival.id)
      if (claims.has(arrival.id) || arrival.url !== resource || arrival.method !== request.method) {
        dispute(arrival.id, `mismatched or duplicate wire request ${request.id}/${request.hop ?? '?'} ${resource} (access ${arrival.id})`)
        continue
      }
      claims.set(arrival.id, { request, phase, inCategory, source: 'wire' })
    } else if ((request.expectedWire && !request.wireObserved)
        || !(request.cache && request.wireStatus !== 304 && !request.accessId)) {
      requests.push({ request, phase, resource, inCategory, collected: index >= cursor.eventStart })
    }
  }

  // No-wire receipts are usable only after loadingFailed, and only if both
  // sides prove a unique match across categories, including pending hops.
  const byResource = new Map()
  for (const row of allServerRows) {
    if (!disputed.has(row.id) && claims.has(row.id)) continue
    if (!byResource.has(row.url)) byResource.set(row.url, [])
    byResource.get(row.url).push(row)
  }
  const candidates = new Map()
  const competing = new Map()
  for (const entry of requests) {
    const { request, resource, inCategory } = entry
    if (request.accessId || request.wireObserved) continue
    const matchingIds = new Set()
    for (const row of byResource.get(resource) ?? []) {
      if (row.method !== request.method || row.started < request.wall
          || (request.failed && row.started > request.failed.wall)) continue
      matchingIds.add(row.id)
      if (inCategory && disputed.has(row.id)) relevantIds.add(row.id)
    }
    candidates.set(entry, [...matchingIds])
    for (const id of matchingIds) {
      competing.set(id, (competing.get(id) ?? 0) + 1)
    }
  }
  const errors = [...disputed].flatMap(([id, reasons]) => relevantIds.has(id) ? reasons : [])
  for (const entry of requests) {
    const { request, phase, resource, collected, inCategory } = entry
    const possible = candidates.get(entry) ?? []
    if (request.failed && !request.expectedWire && possible.length === 1
        && !disputed.has(possible[0]) && competing.get(possible[0]) === 1) {
      claims.set(possible[0], { request, phase, inCategory, source: 'unique-failure' })
      continue
    }
    if (inCategory && (phase === 'prefetch' || phase === 'click' || (!phase && collected))) {
      const reason = request.expectedWire && !request.wireObserved ? 'wire response pending'
        : request.failed ? `unresolved loadingFailed (${possible.length} candidate receipts)`
        : 'unmatched wire request'
      errors.push(`${reason} for ${request.id} ${resource}`)
    }
  }

  const prefetchAccess = []
  const clickAccess = []
  for (const row of allServerRows) {
    if (disputed.has(row.id)) continue
    const claim = claims.get(row.id)
    if (!categoryIds.has(row.id) && !claim?.inCategory) continue
    if (!claim) {
      errors.push(`unclaimed server access ${row.id} ${row.url}`)
      continue
    }
    const { request, phase, source } = claim
    if (!phase) {
      errors.push(`no page phase for hop ${request.id}/${request.hop ?? '?'} (access ${row.id} ${row.url})`)
      continue
    }
    if (phase === 'before' || phase === 'after') continue
    const partition = phase === 'prefetch' ? prefetchAccess : clickAccess
    partition.push({ ...row, requestId: request.id, initiated: request.wall, wireStatus: request.wireStatus,
      matchedBy: source, ...(request.failed ? { loadingFailed: request.failed } : {}) })
  }
  if (include === isBusinessAccess && cursor.expectedOpen
    && ![...prefetchAccess, ...clickAccess].some(row => row.url === cursor.expectedOpen)) {
    // A same-document response used by the signed Screen counts even if the
    // browser issued it before the armed intent or before the receipt cursor.
    const consumed = consumedPreIntentOpen(access, events, cursor, origin)
    if (consumed) prefetchAccess.push(consumed)
    else errors.push(`unverified consumed open ${cursor.expectedOpen}`)
  }
  const result = { prefetchAccess, clickAccess, prefetchRequests: prefetchAccess.length, clickRequests: clickAccess.length,
    listBusinessRequests: prefetchAccess.length + clickAccess.length }
  if (errors.length) {
    const error = new Error(`Unresolved paper opening network: ${errors.join('; ')}`)
    error.accounting = { ...result, listBusinessRequests: null,
      confirmedBusinessRequestsLowerBound: result.listBusinessRequests, unresolved: errors }
    throw error
  }
  return result
}

async function settleListAccessMeasured(front, events, cursor, page, include, cost, started) {
  cursor.order.assertObservedDocument(cursor)
  if (cursor.bindingIssue) throw new Error(`Unresolved paper opening network: ${cursor.bindingIssue}`)
  // The browser-visible timestamp is already fixed. Await wire receipts for
  // this opening only, including requests that reach the proxy after visible.
  const deadline = started + 5000
  for (;;) {
    try {
      cursor.order.assertObservedDocument(cursor)
      let ordered
      let step = performance.now()
      cost.polls++
      cost.collectSessionEvents = events.length
      cost.collectProxyRows = front.access.length - cursor.accessStart
      try {
        ordered = await cursor.order.collect(page, events, cursor)
      } finally {
        cost.collectMs += performance.now() - step
      }
      cursor.order.assertObservedDocument(cursor)
      step = performance.now()
      cost.splits++
      cost.sessionEvents = ordered.length
      cost.eventsSinceCursor = ordered.length - cursor.eventStart
      cost.proxyRows = front.access.length - cursor.accessStart
      cost.scannedEvents += cost.sessionEvents
      cost.scannedProxyRows += cost.proxyRows
      try {
        return splitListBusinessAccess(front.access, ordered, cursor, front.base, include)
      } finally {
        cost.splitMs += performance.now() - step
      }
    } catch (error) {
      if (error instanceof TargetDocumentChangedError) throw error
      cursor.order.assertObservedDocument(cursor)
      if (performance.now() >= deadline) throw error
      await new Promise(resolve => setTimeout(resolve, 40))
    }
  }
}

export async function settleListAccess(front, events, cursor, page, include, cost = {}) {
  Object.assign(cost, { polls: 0, splits: 0, sessionEvents: events.length, eventsSinceCursor: events.length - cursor.eventStart,
    proxyRows: front.access.length - cursor.accessStart, scannedEvents: 0, scannedProxyRows: 0, collectMs: 0, splitMs: 0 })
  const started = performance.now()
  try {
    return await settleListAccessMeasured(front, events, cursor, page, include, cost, started)
  } finally {
    cost.totalMs = performance.now() - started
  }
}

function sourcePaperRoot(frame) {
  if (performance.timeOrigin !== frame.timeOrigin || window.__bench?.visible !== frame.visible) {
    throw new Error('Source paper document or signed frame changed')
  }
  const shells = document.querySelectorAll('.paper-browse-shell')
  const shell = shells[0]
  const target = frame.target
  if (shells.length !== 1 || shell.dataset.paperId !== target.paperId
      || shell.dataset.sourceAssetVersion !== String(target.version)
      || !target.digest || shell.dataset.publicationDigest !== target.digest) {
    throw new Error('Source paper shell or publication changed')
  }
  const zooms = shell.querySelectorAll('.paper-browse-zoom')
  if (zooms.length !== 1) throw new Error('Source paper has no unique Paper surface')
  return { shell, zoom: zooms[0] }
}

function unfinishedFiniteAnimations(zoom) {
  const animations = new Set(zoom.getAnimations({ subtree: true }))
  for (let parent = zoom.parentElement; parent; parent = parent.parentElement) {
    for (const animation of parent.getAnimations()) animations.add(animation)
  }
  return [...animations].filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime)
    && (animation.pending || !['finished', 'idle'].includes(animation.playState)))
}

async function waitForPaperEntrances(page, frame, timeoutMs = Number(option('timeout-ms', '30000'))) {
  await page.evaluate(`(async (frame, sourcePaperRoot, unfinishedFiniteAnimations, timeoutMs) => {
    const paper = sourcePaperRoot(frame).zoom
    const entrances = unfinishedFiniteAnimations(paper)
    if (!entrances.length) return
    if (entrances.some(animation => animation.playState === 'paused' || animation.playbackRate === 0
      || !['running', 'idle', 'finished'].includes(animation.playState))) {
      throw new Error('Paper entrance animations cannot finish while waiting')
    }
    const remaining = (window.__bench?.started ?? 0) + timeoutMs - performance.now()
    if (remaining <= 0) throw new Error('Paper entrance animations exceeded the scenario timeout')
    let timer
    try {
      await Promise.race([
        Promise.allSettled(entrances.map(animation => animation.finished)),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Paper entrance animations exceeded the scenario timeout')), remaining)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  })(${JSON.stringify(frame)}, ${sourcePaperRoot}, ${unfinishedFiniteAnimations}, ${timeoutMs})`)
}

async function captureSignedPaperCensus(page, frame) {
  return page.evaluate(`((frame, sourcePaperRoot, paperFrame, assertCompletePaperGroups, collectPaperText, unfinishedFiniteAnimations) => {
    const { shell, zoom } = sourcePaperRoot(frame)
    const gate = document.querySelector('[data-pending-lecture-paper-font], .paper-browse-skeleton-shell, .auth-gate-loading')
      || [...document.querySelectorAll('[role=status]')].some(node => node.textContent.includes('正在加载试卷字体'))
    if (gate || document.fonts.status !== 'loaded') throw new Error('Source paper or fonts are still loading')
    const { firstPageHasArea, groups } = paperFrame(shell)
    if (!firstPageHasArea) throw new Error('Incomplete paper groups: first page has no positive area')
    assertCompletePaperGroups(frame.target.expectedGroupIds, groups, frame.target.unsupportedGroupIds)
    const animationCheckStarted = performance.now()
    if (unfinishedFiniteAnimations(zoom).length) throw new Error('Source paper has unfinished entrance animations')
    const animationCheckMs = performance.now() - animationCheckStarted
    const census = collectPaperText([zoom])
    if (!census.groups || !census.union) throw new Error('Source paper has no rendered character census')
    return { census, animationCheckMs }
  })(${JSON.stringify(frame)}, ${sourcePaperRoot}, ${paperFrame}, ${assertCompletePaperGroups}, ${collectPaperText}, ${unfinishedFiniteAnimations})`)
}

export async function completeCrossFontSource(page, cold) {
  const started = performance.now()
  try {
    await waitForPaperEntrances(page, cold.sourceFrame)
    const { census, animationCheckMs } = await captureSignedPaperCensus(page, cold.sourceFrame)
    return { census, animationCheckMs, collectionMs: performance.now() - started }
  } catch (error) {
    return { census: null, error: error.message, collectionMs: performance.now() - started }
  }
}

async function measure(page, front, events, kind, navigate, listIntent, readyTimeout = Number(option('timeout-ms', '30000')), needsCrossSource = false) {
  const accessStart = listIntent?.accessStart ?? front.access.length
  const eventStart = listIntent?.eventStart ?? events.length
  const t0 = Date.now()
  await navigate()
  await listIntent?.order.assertDocument(listIntent)
  const captureFrame = needsCrossSource || kind === 'census'
  let signed
  try {
    signed = await page.waitForFunction(captureFrame => {
      const bench = window.__bench
      if (bench?.visible == null) return false
      return captureFrame ? { timeOrigin: performance.timeOrigin, visible: bench.visible, target: bench.expected } : true
    }, captureFrame, { timeout: readyTimeout, polling: 100 })
  } catch (error) {
    const evidence = await page.evaluate(() => ({
      bench: window.__bench,
      shell: { ...document.querySelector('.paper-browse-shell')?.dataset },
      views: document.querySelectorAll('.paper-browse-zoom :is(.ps-page, .wp-page)').length,
      fontCount: document.fonts.size,
      fontFamilies: [...new Set([...document.fonts].map(f => f.family))],
      text: document.body.innerText.slice(0, 250),
    })).catch(() => null)
    log('timeout evidence', evidence, events.slice(eventStart).filter(row => row.wireStatus >= 400)
      .map(({ url, wireStatus }) => [url, wireStatus]))
    if (evidence?.bench?.groupError) throw new Error(evidence.bench.groupError, { cause: error })
    throw error
  }
  const elapsedAtReady = Date.now() - t0
  const signedFrame = captureFrame ? await signed.jsonValue() : undefined
  await page.waitForTimeout(300)
  if (kind === 'census' && option('census-motion') === 'normal') {
    await waitForPaperEntrances(page, signedFrame, readyTimeout)
  }
  const data = await page.evaluate(({ token }) => {
    if (token && (window.__eqbPaperOpenOrder?.snapshot().token !== token || window.__bench.visibleToken !== token)) {
      return null
    }
    const nav = performance.getEntriesByType('navigation')[0]
    return {
      bench: window.__bench, timeOrigin: performance.timeOrigin,
      marks: performance.getEntriesByType('mark').filter(mark => mark.name.startsWith('eqb-paper-open:'))
        .map(({ name, detail, startTime }) => ({ name, detail, startTime })),
      nav: { responseEnd: nav.responseEnd, transferSize: nav.transferSize, protocol: nav.nextHopProtocol },
      resources: performance.getEntriesByType('resource').map(r => ({ name: r.name, initiatorType: r.initiatorType,
        startTime: r.startTime, responseStart: r.responseStart, responseEnd: r.responseEnd,
        transferSize: r.transferSize, encodedBodySize: r.encodedBodySize, decodedBodySize: r.decodedBodySize, protocol: r.nextHopProtocol })),
    }
  }, { token: listIntent?.token })
  if (!data) throw new TargetDocumentChangedError('Target document changed before collecting the signed frame')
  if (signedFrame && (data.timeOrigin !== signedFrame.timeOrigin || data.bench.visible !== signedFrame.visible)) {
    throw new TargetDocumentChangedError('Target document changed before measuring the signed frame')
  }
  const visible = data.bench.visible
  const started = data.bench.started
  const requests = events.slice(eventStart).filter(event => event.wall >= data.timeOrigin + started - 1 && event.wall <= data.timeOrigin + visible)
  const accessed = front.access.slice(accessStart).filter(row => row.started >= data.timeOrigin + started - 1 && row.started <= data.timeOrigin + visible)
  const fontAccess = accessed.filter(row => classify(front.base + row.url, requests.find(r => r.url === front.base + row.url)?.type).startsWith('font-'))
  const apiAccess = accessed.filter(row => /^\/(api|paper-assets|user-space)\//.test(row.url))
  const businessAccess = apiAccess.filter(isBusinessAccess)
  const byUrl = new Map(requests.map(request => [request.url, request]))
  // Which non-ASCII characters the mounted page actually renders, and in which weight.
  let listBusiness = {}
  const businessSettlementCost = listIntent && {}
  if (listIntent) {
    try {
      const ready = data.marks.findLast(mark => mark.name === 'eqb-paper-open:ready-dependencies' && mark.startTime <= visible)
      if (ready?.detail?.after?.includes(listIntent.expectedOpen)) listIntent.renderedOpen = listIntent.expectedOpen
      listBusiness = await settleListAccess(front, events, listIntent, page, undefined, businessSettlementCost)
    } catch (error) {
      if (error instanceof TargetDocumentChangedError) throw error
      listBusiness = error.accounting ?? { listBusinessRequests: null, confirmedBusinessRequestsLowerBound: 0, unresolved: [error.message] }
    }
  }
  const crossFonts = listIntent?.crossFonts && await settleCrossFonts(front, events, listIntent, page, data.bench)
  const groups = data.bench.visibleGroups
  let censusAnimationCheckMs
  if (kind === 'census') {
    const captured = await captureSignedPaperCensus(page, signedFrame)
    data.census = captured.census
    censusAnimationCheckMs = captured.animationCheckMs
  } else {
    data.census = await page.locator('.paper-browse-zoom').evaluateAll(collectPaperText)
  }
  await listIntent?.order.assertDocument(listIntent)
  const before = data.resources.filter(r => r.startTime >= started && r.startTime <= visible)
  const byType = {}
  for (const r of before) {
    const event = byUrl.get(r.name)
    const t = classify(r.name, event?.type)
    const row = byType[t] ??= { requests: 0, network: 0, revalidated: 0, cached: 0, unknown: 0, transfer: 0, decoded: 0 }
    row.requests++
    row.transfer += r.transferSize
    row.decoded += r.decodedBodySize
    const server = accessed.find(entry => front.base + entry.url === r.name)
    if (server?.status === 304) row.revalidated++
    else if (server) row.network++
    else if (event?.cache) row.cached++
    else row.unknown++
  }
  const diagnosticChain = criticalChain(before, data.nav.responseEnd, visible)
  const html = requests.find(request => request.type === 'Document')
  if (html && started === 0) diagnosticChain.unshift({
    name: html.url, startTime: 0, responseEnd: data.nav.responseEnd, transferSize: data.nav.transferSize,
  })
  const longtasks = data.bench.longtasks.filter(([s]) => s <= visible)
  return {
    kind, wallMs: elapsedAtReady,
    gateFirst: data.bench.gateFirst && Math.round(data.bench.gateFirst), gateLast: data.bench.gateLast && Math.round(data.bench.gateLast),
    ...listBusiness, paperGroups: groups, groupCheckMs: data.bench.groupCheckMs,
    ...(businessSettlementCost && { businessSettlementCost }),
    ...crossFonts,
    visible: Math.round(visible - started), target: data.bench.expected, census: data.census, navTransfer: data.nav.transferSize, protocol: data.nav.protocol,
    ...(needsCrossSource && { sourceFrame: signedFrame }),
    ...(kind === 'census' && { censusAnimationCheckMs }),
    byType, requestsBefore: before.length, bytesBefore: before.reduce((s, r) => s + r.transferSize, 0),
    fontAccess, fontBodyBytes: fontAccess.reduce((total, row) => total + (row.status === 200 ? row.bodyBytes : 0), 0),
    fontTransferBytes: before.filter(row => classify(row.name, byUrl.get(row.name)?.type).startsWith('font-')).reduce((total, row) => total + row.transferSize, 0),
    businessAccess, apiAccess, network: requests, serverAccess: accessed,
    ...(kind === 'cold' ? { causal: paperOpenCriticalChain({
      requests, marks: data.marks, timeOrigin: data.timeOrigin, bootstrap: front.getBootstrap(),
    }) } : {}),
    followingApiAccess: front.access.slice(accessStart).filter(row => row.started > data.timeOrigin + visible
      && /^\/(api|paper-assets|user-space)\//.test(row.url)),
    chain: diagnosticChain.map(r => ({ url: short(r.name), start: Math.round(r.startTime), end: Math.round(r.responseEnd), bytes: r.transferSize, gapAfter: r.gapAfter })),
    longtaskCount: longtasks.length, longtaskMs: longtasks.reduce((s, [, d]) => s + d, 0),
    longtasks,
    timeline: data.resources.map(r => ({ url: short(r.name), type: classify(r.name, byUrl.get(r.name)?.type), start: Math.round(r.startTime), end: Math.round(r.responseEnd), bytes: r.transferSize })),
  }
}

// ---------- CPU profile attribution ----------
function moduleRegions(dist) {
  const regions = new Map()
  for (const file of readdirSync(path.join(dist, 'assets')).filter(f => f.endsWith('.js'))) {
    const lines = readFileSync(path.join(dist, 'assets', file), 'utf8').split('\n')
    const marks = []
    lines.forEach((line, i) => { const m = /^\/\/ ((?:src|\.\.|node_modules)\/\S+)$/.exec(line); if (m) marks.push([i, m[1].replace(/^.*node_modules\/\.pnpm\/[^/]+\/node_modules\//, '')]) })
    regions.set(file, marks)
  }
  return (url, line) => {
    const file = url.split('/').pop().split('?')[0]
    const marks = regions.get(file)
    if (!marks) return url ? file : '(native)'
    let name = file
    for (const [start, mod] of marks) { if (start <= line) name = mod; else break }
    return name
  }
}

function attributeProfile(profile, regionOf, windows) {
  const nodes = new Map(profile.nodes.map(n => [n.id, n]))
  const parent = new Map()
  for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id)
  const results = windows.map(w => ({ ...w, total: 0, byModule: {}, byFunction: {}, inclusive: {} }))
  let t = profile.startTime
  const watched = ['requiredPaperFonts', 'ensurePaperFonts', 'loadFont', 'JSON.parse', 'parse', 'json', 'digest',
    'projectAssetBlocksToCanonicalConsumption', 'loadScreenConsumption', 'performWorkUntilDeadline', 'renderRootSync', 'commitRoot']
  for (let i = 0; i < profile.samples.length; i++) {
    t += profile.timeDeltas[i]
    const dt = (profile.timeDeltas[i + 1] ?? 0) / 1000
    const node = nodes.get(profile.samples[i])
    const cf = node.callFrame
    for (const r of results) {
      if (t < r.fromUs || t > r.toUs) continue
      r.total += dt
      const special = ['(idle)', '(program)', '(garbage collector)'].includes(cf.functionName)
      const mod = special ? cf.functionName : regionOf(cf.url, cf.lineNumber)
      r.byModule[mod] = (r.byModule[mod] || 0) + dt
      const fn = `${cf.functionName || '(anonymous)'} @${special ? '' : mod}`
      r.byFunction[fn] = (r.byFunction[fn] || 0) + dt
      const seen = new Set()
      for (let id = node.id; id != null; id = parent.get(id)) {
        const name = nodes.get(id).callFrame.functionName
        if (watched.includes(name) && !seen.has(name)) { seen.add(name); r.inclusive[name] = (r.inclusive[name] || 0) + dt }
      }
    }
  }
  const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [k, Math.round(v)])
  return results.map(r => ({ label: r.label, fromMs: Math.round((r.fromUs - windows[0].fromUs) / 1000), toMs: Math.round((r.toUs - windows[0].fromUs) / 1000),
    sampledMs: Math.round(r.total), byModule: top(r.byModule, 12), byFunction: top(r.byFunction, 15),
    inclusive: Object.fromEntries(Object.entries(r.inclusive).map(([k, v]) => [k, Math.round(v)])) }))
}

async function login(context, front) {
  const start = performance.now()
  const response = await context.request.post(`${front.base}/api/auth/login`, { data: OWNER, headers: { origin: front.base } })
  if (!response.ok()) throw new Error(`Login failed (${response.status()})`)
  return Math.round(performance.now() - start)
}

async function verifyOpenMediaScreen(browser, front, contextOptions, storageState, mediaPublications) {
  for (const version of ['v4', 'v1']) {
    const context = await browser.newContext({ ...contextOptions, storageState })
    try {
      const page = await context.newPage()
      const mediaRequests = []
      page.on('request', request => {
        const url = new URL(request.url())
        const paperFile = url.pathname.startsWith('/paper-assets/') || url.pathname.startsWith('/api/')
        if (url.origin === front.base && paperFile && (['image', 'media'].includes(request.resourceType())
          || /\/(?:figures|media)\/|\.(?:mp3|ogg|wav|m4a)$/iu.test(url.pathname))) mediaRequests.push(url.pathname)
      })
      if (version === 'v1') {
        // Exercise the real historic endpoint in the existing page without
        // adding a route or a version picker to the application.
        await page.route('**/api/paper-browse/open?*', route => {
          const url = new URL(route.request().url())
          url.searchParams.set('version', version)
          return route.continue({ url: url.href })
        })
      }
      const openResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/paper-browse/open')
      await page.goto(`${front.base}${paperUrl({ paperId: MEDIA_PAPER_ID })}`)
      const response = await openResponse
      assert.equal(response.status(), 200)
      const contentType = response.headers()['content-type']
      assert.match(contentType, /^multipart\/form-data;/u)
      const { payload: { consumption } } = await decodePaperBrowseOpen(new Response(await response.body(), {
        headers: { 'content-type': contentType },
      }), { paperId: MEDIA_PAPER_ID, version })
      assert.equal(consumption.publicationDigest, mediaPublications.get(version))
      const figure = consumption.mediaArtifacts.find(item => item.mediaId === 'fig-paper-2026-i-reading-a-table-1')
      assert(figure)
      const shell = `.paper-browse-shell[data-publication-digest="${consumption.publicationDigest}"][data-source-asset-version="${version.slice(1)}"]`
      const image = `${shell} [data-canonical-media-id="${figure.mediaId}"] img`
      const rendered = await page.waitForFunction(selector => {
        const img = document.querySelector(selector)
        if (!img?.naturalWidth || !img.getClientRects().length) return false
        const box = img.getBoundingClientRect()
        return box.width > 0 && box.height > 0 && { src: img.currentSrc, width: img.naturalWidth, height: img.naturalHeight }
      }, image)
      const { src, width, height } = await rendered.jsonValue()
      assert.match(src, /^data:image\/png;base64,/u)
      const digest = createHash('sha256').update(Buffer.from(src.split(',')[1], 'base64')).digest('hex')
      assert.equal(`sha256:${digest}`, figure.sha256)
      assert.deepEqual(mediaRequests, [], 'First render sent a standalone image or audio request')
      const noGzip = await context.request.get(`${front.base}/api/paper-browse/open?${new URLSearchParams({ paperId: MEDIA_PAPER_ID, version })}`,
        { headers: { 'Accept-Encoding': 'gzip;q=0, *;q=1' } })
      assert.equal(noGzip.status(), 200)
      assert.equal(noGzip.headers()['content-encoding'], undefined)
      log('PASS live /open figure', { version, digest, width, height, mediaRequests, audioElements: await page.locator(`${shell} audio`).count() })
    } finally { await context.close() }
  }
}

function paperUrl(target, suffix = '') {
  return `/?view=paper-browse&paperId=${encodeURIComponent(target.paperId)}${suffix}`
}

const SCREEN_FAMILIES = new Set([
  'listening', 'reading', 'seven-choices', 'cloze', 'grammar-fill',
  'application-writing', 'continuation-writing', 'error-correction',
])

export function assertCompletePaperGroups(expectedGroupIds, groups, unsupportedGroupIds = []) {
  const expected = new Map()
  for (const id of expectedGroupIds) expected.set(id, (expected.get(id) ?? 0) + 1)
  const unsupported = new Set(unsupportedGroupIds)
  const actual = new Map()
  const issues = []
  for (const { id, status, hasSurface } of groups) {
    if (id && status === 'unsupported' && unsupported.has(id) && !expected.has(id)) continue
    if (!id || status !== 'rendered' || !hasSurface) {
      issues.push(`failed ${id || '(no ID)'}`)
      continue
    }
    actual.set(id, (actual.get(id) ?? 0) + 1)
  }
  for (const id of new Set([...expected.keys(), ...actual.keys()])) {
    const wanted = expected.get(id) ?? 0
    const found = actual.get(id) ?? 0
    if (found !== wanted) issues.push(`${id} expected ${wanted}, got ${found}`)
  }
  if (issues.length) throw new Error(`Incomplete paper groups: ${issues.join('; ')}`)
}

async function resolveTarget(context, front, paperId) {
  const response = await context.request.get(`${front.base}/api/paper-canonical/consumption?paperId=${encodeURIComponent(paperId)}`)
  if (!response.ok()) throw new Error(`Cannot resolve publication for ${paperId} (${response.status()})`)
  const { sourceAssetVersion: version, publicationDigest: digest, selections } = await response.json()
  if (!Number.isSafeInteger(version) || !digest) throw new Error(`Missing exact publication for ${paperId}`)
  const expectedGroupIds = selections.filter(selection => SCREEN_FAMILIES.has(selection.familyContractId))
    .flatMap(selection => selection.groupIds)
  const unsupportedGroupIds = selections.filter(selection => !SCREEN_FAMILIES.has(selection.familyContractId))
    .flatMap(selection => selection.groupIds)
  return { paperId, version, digest, expectedGroupIds, unsupportedGroupIds, families: selections.map(({ mode, familyContractId }) => ({ mode, familyContractId })) }
}

export async function observeNetwork(context, page, net, deliverExtraInfo = (event, receive) => receive(event), trackOrder = false) {
  const cdp = await context.newCDPSession(page)
  const events = []
  const byId = new Map()
  const byWireId = new Map()
  function wireState(id) {
    if (!byWireId.has(id)) byWireId.set(id, { responses: [], extras: [] })
    return byWireId.get(id)
  }
  function pairWireEvents(id) {
    const { responses, extras } = wireState(id)
    const latest = byId.get(id)
    if (!responses.length && extras.length === 1 && latest?.failed && !latest.wireObserved && !latest.responseSeen) {
      responses.push(latest)
    }
    while (responses.length && extras.length) {
      const row = responses.shift()
      const { statusCode, headers } = extras.shift()
      row.wireStatus = statusCode
      row.wireObserved = true
      row.accessId = Object.entries(headers).find(([name]) => name.toLowerCase() === ACCESS_HEADER)?.[1]
    }
  }
  function expectWire(id, row, expected) {
    if (!expected) return
    row.expectedWire = true
    wireState(id).responses.push(row)
    pairWireEvents(id)
  }
  cdp.on('Network.requestWillBeSent', event => {
    const { type, request, wallTime, timestamp, initiator } = event
    const row = {
      id: event.requestId, hop: event.redirectResponse ? (byId.get(event.requestId)?.hop ?? 0) + 1 : 0,
      loaderId: event.loaderId, frameId: event.frameId, url: request.url, method: request.method, type, wall: wallTime * 1000, sent: timestamp,
      initiator: { type: initiator.type, url: initiator.url, parentRequestId: initiator.requestId, stack: initiator.stack?.callFrames.slice(0, trackOrder ? 24 : 6) },
    }
    const redirected = event.redirectResponse && byId.get(event.requestId)
    if (redirected) {
      Object.assign(redirected, { done: timestamp, status: event.redirectResponse.status })
      expectWire(event.requestId, redirected, event.redirectHasExtraInfo)
    }
    events.push(row)
    byId.set(event.requestId, row)
  })
  cdp.on('Network.requestServedFromCache', ({ requestId }) => {
    const row = byId.get(requestId)
    if (row) row.cache = 'memory'
  })
  cdp.on('Network.responseReceived', ({ requestId, response, type, hasExtraInfo }) => {
    const row = byId.get(requestId)
    if (!row) return
    row.responseSeen = true
    row.type = type
    row.status = response.status
    row.mime = response.mimeType
    if (response.fromDiskCache) row.cache = 'disk'
    if (response.fromServiceWorker) row.cache = 'service-worker'
    expectWire(requestId, row, hasExtraInfo)
  })
  cdp.on('Network.responseReceivedExtraInfo', event => deliverExtraInfo(event, ({ requestId, statusCode, headers }) => {
    wireState(requestId).extras.push({ statusCode, headers })
    pairWireEvents(requestId)
  }))
  cdp.on('Network.loadingFinished', ({ requestId, timestamp, encodedDataLength }) => {
    const row = byId.get(requestId)
    if (row) Object.assign(row, { done: timestamp, encodedDataLength })
  })
  cdp.on('Network.loadingFailed', ({ requestId, timestamp, errorText, canceled, blockedReason }) => {
    const row = byId.get(requestId)
    if (!row) return
    row.done = timestamp
    row.failed = { wall: row.wall + (timestamp - row.sent) * 1000, errorText, canceled, blockedReason }
    pairWireEvents(requestId)
  })
  await cdp.send('Network.enable')
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: net.latency, downloadThroughput: net.down, uploadThroughput: net.up,
  })
  const order = trackOrder ? await installPaperOrderObserver(cdp) : undefined
  return { cdp, events, order }
}

export async function openFromList(page, front, target, events, order, prefetch, crossFonts) {
  const button = page.locator(`[data-open-paper-id="${target.paperId}"]`).first()
  // The no-prefetch scenario clicks without sending pointerenter or focus first.
  // Dispatch click on the actual route button once actionability has been checked.
  await button.waitFor({ state: 'visible' })
  const intent = listCursor(front, events)
  intent.order = order
  intent.crossFonts = crossFonts
  intent.expectedOpen = '/api/paper-browse/open?' + new URLSearchParams({ paperId: target.paperId })
  Object.assign(intent, await order.arm(page, `[data-open-paper-id="${target.paperId}"]`, prefetch ?? 'click'))
  await button.scrollIntoViewIfNeeded()
  await order.assertDocument(intent)
  if (prefetch === 'hover') {
    await button.hover()
    await order.assertDocument(intent)
    await page.waitForTimeout(350)
  } else if (prefetch === 'focus') {
    await button.focus()
    await order.assertDocument(intent)
    await page.waitForTimeout(350)
  }
  await order.assertDocument(intent)
  return measure(page, front, events, crossFonts ? 'cross-paper' : prefetch ? `list-${prefetch}` : 'list-click', () =>
    button.evaluate((element, { expected, token, crossFontCandidates }) => {
      if (window.__eqbPaperOpenOrder?.snapshot().token !== token) return false
      Object.assign(window.__bench, { expected, started: performance.now(), visible: null, visibleToken: null, visibleGroups: null, groupCheckMs: null, groupError: null, crossFontCandidates })
      element.click()
      return true
    }, { expected: target, token: intent.token,
      crossFontCandidates: crossFonts?.source && { ...crossFontCandidates(), source: crossFonts.source } }).then(clicked => {
      if (!clicked) throw new TargetDocumentChangedError('Target document changed before clicking')
    }), intent)
}

export function evaluateTargets(results) {
  const misses = []
  for (const row of results.filter(result => result.profile === 'fast')) {
    const { paperId, kind, run, visible, fontAccess, fontTransferBytes } = row
    const add = (metric, value, limit) => misses.push({ paperId, kind, run, metric, value, limit })
    if (row.protocol !== 'h2') add('protocol', row.protocol, 'h2')
    if (kind === 'cold' && visible > 1500) add('visible ms', visible, 1500)
    if (kind === 'cold' && (row.causal?.rounds == null || row.causal.rounds > 4)) {
      add('cold causal network rounds', row.causal?.rounds ?? 'unverified', 4)
    }
    if ((kind.startsWith('warm-') || kind === 'redeploy') && visible > 1000) add('visible ms', visible, 1000)
    if (fontTransferBytes > 700_000) add('font transfer bytes', fontTransferBytes, 700_000)
    if ((kind.startsWith('warm-') || kind === 'redeploy') && fontAccess.length) {
      add('font requests on server', fontAccess.length, 0)
    }
    if (kind === 'cross-paper') {
      const violations = row.crossFontViolations?.length ?? fontAccess.length
      if (violations) {
        add(row.crossFontRequests === null ? 'cross-paper font requests on server (confirmed lower bound)'
          : 'cross-paper font requests on server', violations, 0)
      }
    }
    if (kind.startsWith('list-') || kind === 'cross-paper') {
      const requests = row.listBusinessRequests === null ? null : (row.listBusinessRequests ?? row.clickRequests + row.prefetchRequests)
      if (requests === null) {
        if (row.confirmedBusinessRequestsLowerBound > 1) {
          add('business requests including prefetch (confirmed lower bound)', row.confirmedBusinessRequestsLowerBound, 1)
        }
      } else if (requests !== 1) add('business requests including prefetch', requests, 1)
    }
  }
  return misses
}

async function verifyLegacyTab(browser, front, storageState, contextOptions, legacyDist, dist, target) {
  const manifestPath = option('legacy-font-manifest')
  if (!manifestPath) throw new Error('--legacy-dist requires the old font manifest from the same build')
  const legacyFonts = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const context = await browser.newContext({ ...contextOptions, storageState })
  await context.addInitScript(() => {
    const known = new WeakMap()
    window.__benchLegacyFaces = new Map()
    window.FontFace = new Proxy(window.FontFace, {
      construct(target, args, newTarget) {
        const face = Reflect.construct(target, args, newTarget)
        if (args[1] instanceof ArrayBuffer) known.set(face, crypto.subtle.digest('SHA-256', args[1]))
        return face
      },
    })
    const add = document.fonts.add.bind(document.fonts)
    document.fonts.add = face => {
      const result = add(face)
      void known.get(face)?.then(bytes => {
        const sha = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
        window.__benchLegacyFaces.set(sha, face)
      })
      return result
    }
  })
  const page = await context.newPage()
  const seen = new Set()
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname.startsWith('/fonts/paper/web/')) seen.add(url.pathname)
  })
  try {
    front.setDist(legacyDist)
    await page.goto(front.base + paperUrl(target))
    await page.locator('.paper-browse-zoom .ps-page').first().waitFor()
    if (!seen.size) throw new Error('Legacy-tab fixture did not boot the original client')
    // Seed a char owned by a shard the warm tab has never fetched. Change a
    // lecture-only JSON response in the local proxy, preserving both dist trees
    // and allowing the browser to use its natural cache.
    const oldFace = legacyFonts.find(face => face.weight === '400')
    const shard = oldFace.shards.find(asset => !seen.has('/fonts/paper/' + asset.path)
      && asset.ranges.some(([from, to]) => to >= 0x4E00 && from <= 0x9FFF))
    if (!shard) throw new Error('The old tab had already requested every eligible Han shard')
    const range = shard.ranges.find(([from, to]) => to >= 0x4E00 && from <= 0x9FFF)
    const char = String.fromCodePoint(Math.max(0x4E00, range[0]))
    const sidecarPath = `/paper-assets/${target.paperId}/versions/v${target.version}/analyses/cloze-analysis-v1.json`
    const originalSidecar = await context.request.get(front.base + sidecarPath)
    const retiredSidecar = path.join(ROOT, 'test-fixtures/retired-paper-assets', target.paperId, 'latest/analyses/cloze-analysis-v1.json')
    if (!originalSidecar.ok() && (originalSidecar.status() !== 404 || !existsSync(retiredSidecar))) {
      throw new Error(`Legacy-test paper needs a writing-analysis fixture: ${originalSidecar.status()}`)
    }
    const payload = originalSidecar.ok() ? await originalSidecar.json() : JSON.parse(readFileSync(retiredSidecar, 'utf8'))
    const cloze = Object.values(payload.groups ?? {}).find(group => typeof group.overview === 'string')
    if (!cloze) throw new Error('Legacy-test paper has no cloze lecture overview')
    cloze.overview += ' ' + char
    const expectedPath = '/fonts/paper/' + shard.path
    if (seen.has(expectedPath)) throw new Error('Expected font is already cached in the old tab')
    await page.evaluate(() => { window.__benchLegacyTab = true })
    front.setLegacyLectureFixture({ path: sidecarPath, body: JSON.stringify(payload) })
    front.setDist(dist)
    const fresh = page.waitForResponse(response => new URL(response.url()).pathname === expectedPath && response.status() === 200)
    await page.locator('.paper-browse-lecture-toggle, .paper-browse-group-dock-slot:not([hidden]) .paper-browse-group-dock-lecture').first().click()
    const response = await fresh
    const url = new URL(response.url())
    const oldBytes = readFileSync(path.join(legacyDist, url.pathname))
    const newBytes = await response.body()
    const digest = createHash('sha256').update(newBytes).digest('hex')
    if (url.searchParams.get('v') !== digest || digest !== shard.sha256 || !oldBytes.equals(newBytes)) throw new Error(`Legacy font bytes changed: ${url.pathname}`)
    await page.waitForFunction(hash => {
      const face = window.__benchLegacyFaces.get(hash)
      return face?.status === 'loaded' && document.fonts.has(face)
    }, digest)
    if (!await page.evaluate(() => window.__benchLegacyTab)) throw new Error('Legacy-tab test unexpectedly reloaded the document')
    await page.getByRole('complementary', { name: '讲评' }).waitFor()
    if (await page.getByRole('alert').filter({ hasText: '试卷字体加载失败' }).count()) throw new Error('Legacy tab reported a font load failure')
    log('PASS legacy live tab', { paperId: target.paperId, font: url.pathname, digest, codepoint: char.codePointAt(0), registered: true, sidecar: originalSidecar.ok() ? 'published' : 'retired fixture' })
  } finally {
    front.setLegacyLectureFixture(undefined)
    front.setDist(dist)
    await context.close()
  }
}

export function createPaperScenarioLedger(cases, results, failures) {
  const remaining = new Map(cases.map(scenario => [scenario.kind, scenario]))
  const statuses = []
  function finish(kind, status, detail) {
    const scenario = remaining.get(kind)
    if (!scenario) throw new Error(`Unknown or duplicate paper scenario ${kind}`)
    remaining.delete(kind)
    statuses.push({ ...scenario, status, ...(detail && { error: detail }) })
    if (status !== 'measured') failures.push({ ...scenario, status, error: detail })
    return scenario
  }
  return {
    async run(kind, measureCase, blocked) {
      if (blocked) {
        finish(kind, 'missing', blocked)
        return false
      }
      try {
        const row = await measureCase()
        const reasons = [...row.unresolved ?? [], ...row.crossFontUnresolved ?? []]
        if (row.crossFontSourceError) reasons.push(`source paper census unavailable: ${row.crossFontSourceError}`)
        const unresolved = row.listBusinessRequests === null || row.crossFontRequests === null || reasons.length > 0
        const scenario = finish(kind, unresolved ? 'unresolved' : 'measured', reasons.join('; '))
        results.push({ ...row, ...scenario, status: unresolved ? 'unresolved' : 'measured' })
        return true
      } catch (error) {
        finish(kind, 'failed', error.message)
        return false
      }
    },
    close(reason) {
      for (const kind of remaining.keys()) finish(kind, 'missing', reason)
      return statuses
    },
  }
}

async function main() {
  const formalCensus = flag('census-ticket32')
  if (VERIFY_OPEN_MEDIA && (profileNames.length || formalCensus || flag('census-all') || flag('verify-accounting'))) {
    throw new Error('--verify-open-media requires --profiles skip and runs separately from benchmark matrices')
  }
  if (formalCensus && flag('census-all')) throw new Error('Choose either --census-ticket32 or --census-all')
  const fixedIds = formalCensus ? ticket32PaperCensus(ROOT) : undefined
  const { api, seedReports, mediaPublications } = await startApi()
  const papers = planPaperCensus(seedReports).paperIds
  const censusPlan = formalCensus || flag('census-all') ? planPaperCensus(seedReports, fixedIds) : undefined
  const dist = await buildDist()
  const [previous, next] = (option('cross-paper', '')).split(',')
  const redeployDist = option('redeploy-dist') && path.resolve(option('redeploy-dist'))
  if (redeployDist && readFileSync(path.join(dist, 'index.html')).equals(readFileSync(path.join(redeployDist, 'index.html')))) {
    throw new Error('--redeploy-dist must serve changed application HTML')
  }
  const front = await startFront(dist)
  log('front', front.base, 'dist', dist)
  const { chromium, request } = requireFromApp('playwright')
  const launchArgs = front.spki ? [`--ignore-certificate-errors-spki-list=${front.spki}`] : []
  const executablePath = CHROMIUM ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : undefined)
  const browserOptions = { channel: 'chromium', executablePath, args: launchArgs }
  const contextOptions = { ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 } }
  const results = []
  const failures = []
  const scenarioStatuses = []
  let fonts = null
  try {
    // Authenticate outside the timed browser processes. Reuse only cookie/storage state.
    const probe = await request.newContext({ ignoreHTTPSErrors: true })
    const loginMs = await login({ request: probe }, front)
    const storageState = await probe.storageState()
    const targets = new Map()
    const targetErrors = new Map()
    const requested = VERIFY_OPEN_MEDIA ? [] : [...TARGETS, ...[previous, next].filter(Boolean)]
    for (const paperId of new Set([...(censusPlan?.paperIds ?? []), ...requested])) {
      const unavailable = censusPlan?.unavailable.get(paperId)
      if (unavailable) {
        targetErrors.set(paperId, unavailable.error)
        continue
      }
      try {
        targets.set(paperId, await resolveTarget({ request: probe }, front, paperId))
      } catch (error) {
        targetErrors.set(paperId, error.message)
      }
    }
    await probe.dispose()

    if (VERIFY_OPEN_MEDIA) {
      const browser = await chromium.launch(browserOptions)
      try { await verifyOpenMediaScreen(browser, front, contextOptions, storageState, mediaPublications) }
      finally { await browser.close() }
    }

    if (flag('verify-accounting')) {
      const browser = await chromium.launch(browserOptions)
      try { await verifyAccounting(browser, front, contextOptions, storageState, targets.get(TARGETS[0]), targets.get(next)) }
      finally { await browser.close() }
    }

    if (option('legacy-dist')) {
      const browser = await chromium.launch(browserOptions)
      try {
        await verifyLegacyTab(browser, front, storageState, contextOptions,
          path.resolve(option('legacy-dist')), dist, targets.get(TARGETS[0]))
      } finally {
        await browser.close()
      }
    }

    if (flag('font-report')) fonts = await fontReport(papers)
    if (censusPlan) {
      let browser
      const mode = formalCensus ? 'ticket32-fixed' : 'seeded-store'
      try {
        browser = await chromium.launch(browserOptions)
        fonts = { ...(fonts || {}), rendered: {
          mode, ...await renderedCensus(browser, front, censusPlan, targets, targetErrors, storageState),
        } }
      } catch (error) {
        const missing = censusPlan.paperIds.map(paperId => ({ paperId, kind: 'census',
          ...(censusPlan.unavailable.get(paperId) ?? { status: 'missing', error: error.message }),
        }))
        fonts = { ...(fonts || {}), rendered: { mode, papers: [], scenarios: missing, failures: missing } }
      } finally { if (browser) await browser.close().catch(error => log('census browser close failed', error.message)) }
    }

    const profiling = flag('cpu-profile')
    for (const profileName of profileNames) {
      for (const pageName of PAGES) {
        if (!['paper-browse', 'lecture'].includes(pageName)) throw new Error(`Unsupported benchmark page: ${pageName}`)
        for (const paperId of TARGETS) {
          const target = targets.get(paperId)
          for (let run = 0; run < RUNS; run++) {
            const keys = { profile: profileName, page: pageName, run, paperId, loginMs }
            const crossTarget = previous === paperId && next && pageName === 'paper-browse' ? next : undefined
            const list = flag('list') && pageName === 'paper-browse'
            const cases = [{ ...keys, kind: 'cold' }]
            if (!profiling) {
              cases.push({ ...keys, kind: 'warm-reload' }, { ...keys, kind: 'warm-revisit' })
              if (redeployDist) cases.push({ ...keys, kind: 'redeploy' })
              if (crossTarget) cases.push({ ...keys, kind: 'cross-paper', sourcePaperId: paperId, paperId: crossTarget })
              if (list) for (const kind of ['list-click', 'list-hover', 'list-focus']) cases.push({ ...keys, kind })
            }
            const ledger = createPaperScenarioLedger(cases, results, failures)
            let blocked = targetErrors.get(paperId)
            let browser
            try {
              if (blocked) continue
              browser = await chromium.launch(browserOptions)
              const context = await browser.newContext({ ...contextOptions, storageState })
              await addPaperProbe(context, target)
              const page = await context.newPage()
              const pageErrors = []
              page.on('pageerror', error => {
                pageErrors.push(error.message)
                log('pageerror', error.message)
              })
              page.on('console', message => {
                if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
                  log('browser error', message.text().slice(0, 600))
                }
              })
              const { cdp, events, order } = await observeNetwork(context, page, PROFILES[profileName], undefined, Boolean(list || crossTarget))
              const historyStart = front.access.length
              const url = front.base + paperUrl(target, pageName === 'lecture' ? '&lecture=1' : '')
              let hasWarmVisit = false
              let crossFontSource
              let crossFontSourceError
              await ledger.run('cold', async () => {
                if (profiling) {
                  await cdp.send('Profiler.enable')
                  await cdp.send('Profiler.setSamplingInterval', { interval: 250 })
                  await cdp.send('Profiler.start')
                }
                const cold = await measure(page, front, events, 'cold', () => page.goto(url, { waitUntil: 'commit' }),
                  undefined, undefined, Boolean(crossTarget))
                if (profiling) {
                  const { profile } = await cdp.send('Profiler.stop')
                  cold.cpu = analyzeProfile(profile, events, dist)
                  if (option('save-profile')) writeFileSync(option('save-profile'), JSON.stringify({ profile, netEvents: events }))
                }
                if (crossTarget) {
                  const complete = await completeCrossFontSource(page, cold)
                  crossFontSource = cold.crossFontSource = complete.census
                  cold.crossFontSourceCollectionMs = complete.collectionMs
                  cold.crossFontSourceAnimationCheckMs = complete.animationCheckMs
                  if (complete.error) crossFontSourceError = cold.crossFontSourceError = complete.error
                  delete cold.sourceFrame
                }
                hasWarmVisit = true
                if (flag('verify-glyphs') && !cold.crossFontSourceError) {
                  cold.glyphProviders = await assertPaperFonts(page, '.paper-browse-zoom', { paperLaneOnly: true })
                }
                if (option('screenshot') && run === 0 && !cold.crossFontSourceError) {
                  mkdirSync(option('screenshot'), { recursive: true })
                  await page.screenshot({ path: path.join(option('screenshot'), `${profileName}-${paperId}-${pageName}.png`) })
                }
                return cold
              })
              if (profiling) continue
              const warmBlocked = hasWarmVisit ? undefined : 'the initial paper visit did not reach visible'
              await ledger.run('warm-reload', () => measure(page, front, events, 'warm-reload', () => page.reload({ waitUntil: 'commit' })), warmBlocked)
              const revisited = await ledger.run('warm-revisit', async () => {
                await page.goto('about:blank')
                return measure(page, front, events, 'warm-revisit', () => page.goto(url, { waitUntil: 'commit' }))
              }, warmBlocked)
              if (redeployDist) await ledger.run('redeploy', async () => {
                front.setDist(path.resolve(redeployDist))
                try {
                  const priorErrors = pageErrors.length
                  const row = await measure(page, front, events, 'redeploy', () => page.reload({ waitUntil: 'commit' }))
                  if (pageErrors.length > priorErrors) throw new Error(`Updated app raised: ${pageErrors.slice(priorErrors).join('; ')}`)
                  const expectedRevision = option('expect-app-revision')
                  if (expectedRevision && await page.evaluate(() => globalThis.__benchApplicationRevision) !== expectedRevision) {
                    throw new Error('Redeploy did not execute the updated application entry')
                  }
                  for (const resource of row.network.filter(request => classify(request.url, request.type).startsWith('font-'))) {
                    const pathname = new URL(resource.url).pathname
                    if (!readFileSync(path.join(dist, pathname)).equals(readFileSync(path.join(redeployDist, pathname)))) {
                      throw new Error(`Font bytes changed during application redeploy: ${pathname}`)
                    }
                  }
                  return row
                } finally { front.setDist(dist) }
              }, revisited ? undefined : 'the warm revisit did not establish the same-paper deployment state')
              if (crossTarget) await ledger.run('cross-paper', async () => {
                await page.goto(front.base + '/?view=browse', { waitUntil: 'commit' })
                return openFromList(page, front, targets.get(crossTarget), events, order, undefined,
                  { historyStart, source: crossFontSource, sourceError: crossFontSourceError })
              }, targetErrors.get(crossTarget) ?? warmBlocked)
              if (list) {
                for (const prefetch of [undefined, 'hover', 'focus']) {
                  await ledger.run(`list-${prefetch ?? 'click'}`, async () => {
                    if (prefetch === 'focus') await page.mouse.move(1, 1)
                    await page.goto(front.base + '/?view=browse', { waitUntil: 'commit' })
                    return openFromList(page, front, target, events, order, prefetch)
                  })
                }
              }
            } catch (error) {
              blocked = error.message
            } finally {
              if (browser) await browser.close().catch(error => log('browser close failed', error.message))
              const statuses = ledger.close(blocked ?? 'scenario did not execute')
              scenarioStatuses.push(...statuses)
              for (const scenario of statuses) log('scenario', scenario)
            }
          }
        }
      }
    }
  } finally {
    front.server.close()
    try { process.kill(-api.pid, 'SIGKILL') } catch {}
  }
  const targetMisses = flag('cpu-profile') ? [] : evaluateTargets(results)
  const coverage = {
    timed: scenarioStatuses.length,
    station: scenarioStatuses.filter(row => row.kind === 'cross-paper' || row.kind.startsWith('list-')).length,
    census: fonts?.rendered?.scenarios.length ?? 0,
  }
  const out = { paper: PAPER, papers, protocol: HTTP1 ? 'http/1.1' : 'h2',
    node: process.version, chromium: executablePath, profiling: flag('cpu-profile'), results, failures, scenarioStatuses, coverage, fonts, targetMisses }
  log('coverage denominators', coverage)
  if (option('json')) writeFileSync(option('json'), JSON.stringify(out, null, 1))
  printSummary(out)
  if (failures.length || fonts?.rendered?.failures.length || (flag('assert-targets') && targetMisses.length)) process.exitCode = 1
}

function analyzeProfile(profile, netEvents, dist) {
  const regionOf = moduleRegions(dist)
  const us = (s) => s * 1e6
  const nav = netEvents.find(e => /view=/.test(e.url))
  const data = netEvents.filter(e => /\/api\/|\/paper-assets\//.test(e.url) && e.done)
  const fonts = netEvents.filter(e => /\/assets\/paper-fonts\/han-\d+-(?:supplement|fallback-\d+)\./.test(e.url))
  const lastDataBeforeFonts = data.filter(e => !fonts.length || e.done <= fonts[0].sent).sort((a, b) => b.done - a.done)[0]
  const end = profile.endTime
  const windows = [{ label: 'navigation -> profile end', fromUs: nav ? us(nav.sent) : profile.startTime, toUs: end }]
  if (nav && data.length) {
    windows.push({ label: 'navigation -> first API request', fromUs: us(nav.sent), toUs: us(data[0].sent) })
  }
  if (lastDataBeforeFonts && fonts.length) {
    windows.push({ label: `gap: ${short(lastDataBeforeFonts.url)} done -> first content shard requested`, fromUs: us(lastDataBeforeFonts.done), toUs: us(fonts[0].sent) })
    const lastFont = fonts.filter(f => f.done).sort((a, b) => b.done - a.done)[0]
    if (lastFont) windows.push({ label: 'last content shard done -> profile end (render)', fromUs: us(lastFont.done), toUs: end })
  }
  return attributeProfile(profile, regionOf, windows)
}

// ---------- rendered-character census over every seeded paper ----------
// Opens each paper once (unthrottled) and records the non-ASCII characters the mounted
// paper-browse page actually renders, then sizes shard layouts against that need.
async function renderedCensus(browser, front, censusPlan, targets, targetErrors, storageState) {
  const papers = []
  const failures = []
  const scenarios = []
  for (const paperId of censusPlan.paperIds) {
    const target = targets.get(paperId)
    if (!target) {
      const status = { paperId, kind: 'census',
        ...(censusPlan.unavailable.get(paperId) ?? { status: 'missing', error: targetErrors.get(paperId) }),
      }
      scenarios.push(status)
      failures.push(status)
      continue
    }
    let context
    try {
      context = await browser.newContext({
        ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 }, storageState,
        reducedMotion: option('census-motion') === 'normal' ? 'no-preference' : 'reduce',
      })
      await addPaperProbe(context, target)
      const page = await context.newPage()
      page.on('pageerror', error => log('census pageerror', target.paperId, error.message))
      const { events } = await observeNetwork(context, page, PROFILES.none)
      const row = await measure(page, front, events, 'census', () => page.goto(front.base + paperUrl(target), { waitUntil: 'commit' }))
      const glyphProviders = flag('verify-glyphs')
        ? await assertPaperFonts(page, '.paper-browse-zoom', { paperLaneOnly: true }) : undefined
      papers.push({ ...target, ...row.census, fontBodyBytes: row.fontBodyBytes,
        fontTransferBytes: row.fontTransferBytes, fontAccess: row.fontAccess, glyphProviders,
        animationCheckMs: row.censusAnimationCheckMs })
      scenarios.push({ paperId, kind: 'census', status: 'measured' })
      log('census', target.paperId, row.fontTransferBytes, row.visible)
    } catch (error) {
      const status = { paperId, kind: 'census', status: 'failed', error: error.message }
      scenarios.push(status)
      failures.push(status)
      log('census failed', status)
    } finally { if (context) await context.close().catch(error => log('census context close failed', error.message)) }
  }
  return { motion: option('census-motion', 'reduced'), papers, scenarios, failures }
}

// ---------- font corpus report ----------
// Reads, per seeded paper, the same top-level data PaperBrowsePage hands to ensurePaperFonts
// (consumption + projected paper asset + source references) through the API, and maps every
// code point to the shipped shards. Bold use is approximated by strings that sit under keys
// the renderers style bold (headings/titles/emphasis markers) — reported as a separate count.
async function fontReport(papers) {
  const manifest = JSON.parse(readFileSync(path.join(APP, 'src/shared-ui/papersurface/paperWebFonts.json'), 'utf8'))
  const shardOf = new Map()
  const shardBytes = {}
  for (const face of manifest) face.shards.forEach((shard, index) => {
    shardBytes[`${face.weight}-${index}`] = shard.byteLength
    if (face.weight === '400') for (const [a, b] of shard.ranges) for (let c = a; c <= b; c++) shardOf.set(c, index)
  })
  const login = await fetch(`http://127.0.0.1:${API_PORT}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: `https://127.0.0.1:${WEB_PORT}` }, body: JSON.stringify(OWNER) })
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0]
  const get = async (p) => { const r = await fetch(`http://127.0.0.1:${API_PORT}${p}`, { headers: { cookie } }); return r.ok ? r.json() : null }
  const perPaper = []
  const paperCount = new Map()
  const han = (c) => (c >= 0x3400 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) || c >= 0x20000
  for (const paperId of papers) {
    const consumption = await get(`/api/paper-canonical/consumption?paperId=${paperId}`)
    if (!consumption) continue
    const base = `/paper-assets/${paperId}/versions/v${consumption.sourceAssetVersion}`
    const asset = await get(`${base}/paper-asset.json`)
    const refs = await get(`${base}/source-references-v1.json`)
    const chars = new Set()
    const bySource = {}
    const walk = (value, into) => {
      if (typeof value === 'string') { for (const ch of value) { const c = ch.codePointAt(0); if (c > 127) { chars.add(c); into.add(c) } } }
      else if (value && typeof value === 'object') for (const v of Object.values(value)) walk(v, into)
    }
    for (const [name, value] of Object.entries({ consumption, asset, refs })) { const s = new Set(); walk(value, s); bySource[name] = s.size }
    const shards = new Set([...chars].map(c => shardOf.get(c)).filter(i => i != null && i !== 0))
    const hanChars = [...chars].filter(han)
    for (const c of chars) paperCount.set(c, (paperCount.get(c) || 0) + 1)
    perPaper.push({ paperId, nonAscii: chars.size, han: hanChars.length, inCommonShard: [...chars].filter(c => shardOf.get(c) === 0).length, bySource,
      contentShardsPerWeight: shards.size, contentBytesBothWeights: [...shards].reduce((s, i) => s + shardBytes[`400-${i}`] + shardBytes[`700-${i}`], 0), chars })
  }
  // Frequency-ordered hypothetical: rank corpus characters by number of papers using them,
  // pack in 256-char shards (same size as today); bytes/char estimated from today's shards.
  const ranked = [...paperCount.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c)
  const rankOf = new Map(ranked.map((c, i) => [c, i]))
  const contentShards = manifest[0].shards.slice(1)
  const bytesPerChar = (w) => manifest.find(f => f.weight === w).shards.slice(1).reduce((s, x) => s + x.byteLength, 0) /
    manifest.find(f => f.weight === w).shards.slice(1).reduce((s, x) => s + x.ranges.reduce((n, [a, b]) => n + b - a + 1, 0), 0)
  const perCharBoth = bytesPerChar('400') + bytesPerChar('700')
  const freqShardCount = (p) => new Set([...p.chars].filter(c => shardOf.get(c) !== 0).map(c => Math.floor(rankOf.get(c) / 256))).size
  const histogram = {}
  for (const n of paperCount.values()) histogram[n] = (histogram[n] || 0) + 1
  const corpusOutsideCommon = ranked.filter(c => shardOf.get(c) !== 0)
  return {
    shards: manifest.map(f => ({ weight: f.weight, count: f.shards.length, bytes: f.shards.reduce((s, x) => s + x.byteLength, 0), commonBytes: f.shards[0].byteLength,
      commonChars: f.shards[0].ranges.reduce((n, [a, b]) => n + b - a + 1, 0), medianShardBytes: [...f.shards.slice(1)].map(x => x.byteLength).sort((a, b) => a - b)[58] })),
    contentShardCount: contentShards.length,
    estimatedBytesPerCharBothWeights: Math.round(perCharBoth),
    papers: perPaper.map(({ chars, ...rest }) => ({ ...rest, freqOrderedShardsPerWeight: freqShardCount({ chars }),
      freqOrderedBytesBothWeights: Math.round(freqShardCount({ chars }) * 256 * perCharBoth),
      exactSubsetBytesBothWeights: Math.round([...chars].filter(c => shardOf.get(c) !== 0).length * perCharBoth) })),
    corpus: { distinctNonAscii: ranked.length, distinctHan: ranked.filter(han).length, outsideCommonShard: corpusOutsideCommon.length,
      oneCommonSubsetBytesBothWeights: Math.round(corpusOutsideCommon.length * perCharBoth),
      oneCommonSubsetBytesRegularOnly: Math.round(corpusOutsideCommon.length * bytesPerChar('400')),
      papersUsingCharHistogram: histogram,
      top2000CoverageOfUses: (() => { const total = [...paperCount.values()].reduce((s, n) => s + n, 0); return +(ranked.slice(0, 2000).reduce((s, c) => s + paperCount.get(c), 0) / total).toFixed(4) })() },
  }
}

function printSummary(out) {
  if (out.fonts?.papers) {
    const f = out.fonts
    console.log('\nfont shards:', JSON.stringify(f.shards), 'bytes/char (400+700):', f.estimatedBytesPerCharBothWeights)
    console.log('paper | non-ASCII | Han | in common shard | by source | content shards/weight | content KB (both) | freq-ordered shards | freq-ordered KB | exact subset KB')
    for (const p of f.papers) console.log([p.paperId, p.nonAscii, p.han, p.inCommonShard, JSON.stringify(p.bySource), p.contentShardsPerWeight,
      Math.round(p.contentBytesBothWeights / 1024), p.freqOrderedShardsPerWeight, Math.round(p.freqOrderedBytesBothWeights / 1024), Math.round(p.exactSubsetBytesBothWeights / 1024)].join(' | '))
    console.log('corpus:', JSON.stringify(f.corpus))
  }
  if (out.fonts?.rendered) {
    const r = out.fonts.rendered
    console.log('\nrendered census:', JSON.stringify({ ...r, papers: undefined }))
    for (const p of r.papers) console.log(JSON.stringify(p))
  }
  const groups = new Map()
  for (const r of out.results) {
    const key = `${r.profile}|${r.paperId}|${r.page}|${r.kind}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(r)
  }
  const med = (xs) => { const s = xs.filter(x => x != null).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null }
  console.log(`\nprotocol ${out.protocol}, paper ${out.paper}; medians over runs (ms from navigation start)`)
  console.log('profile | paper | page | scenario | median ms | worst ms | max font B | max font network | business req | timing hops | longtask max ms')
  for (const [key, rs] of groups) {
    const max = f => Math.max(...rs.map(f))
    console.log([key, med(rs.map(r => r.visible)), max(r => r.visible), max(r => r.fontTransferBytes),
      max(r => r.fontAccess.length), rs.some(r => r.listBusinessRequests === null) ? 'unresolved' : max(r => r.listBusinessRequests ?? r.businessAccess.length), max(r => r.chain.length),
      max(r => Math.max(0, ...r.longtasks.map(([, duration]) => duration)))].join(' | '))

  }
  for (const r of out.results.filter(x => x.run === 0)) {
    console.log(`\n== ${r.profile} ${r.page} ${r.kind}: visible ${r.visible} ms`)
    for (const [type, row] of Object.entries(r.byType)) console.log(`  ${type.padEnd(12)} req ${row.requests} (net ${row.network}, reval ${row.revalidated}, cache ${row.cached}) transfer ${Math.round(row.transfer / 1024)} KB, decoded ${Math.round(row.decoded / 1024)} KB`)
    if (r.causal) console.log('  measured causal chain:', JSON.stringify(r.causal))
    console.log('  critical chain (inferred):')
    for (const h of r.chain) console.log(`    ${String(h.start).padStart(6)} -> ${String(h.end).padStart(6)}  ${String(Math.round(h.bytes / 1024)).padStart(5)} KB  ${h.url}  (then ${h.gapAfter} ms until next hop)`)
    if (r.census) {
      const { chars, regularChars, boldChars, ...summary } = r.census
      console.log('  rendered paper census:', JSON.stringify(summary))
    }
    if (r.longtasks.length) console.log('  long tasks [start, duration]:', JSON.stringify(r.longtasks))
    if (r.cpu) for (const w of r.cpu) {
      console.log(`  CPU ${w.label}: ${w.fromMs}..${w.toMs} ms, sampled ${w.sampledMs} ms`)
      console.log('    modules:', w.byModule.map(([k, v]) => `${k} ${v}`).join('; '))
      console.log('    functions:', w.byFunction.map(([k, v]) => `${k} ${v}`).join('; '))
      console.log('    inclusive:', JSON.stringify(w.inclusive))
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
