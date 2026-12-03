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
//   - requests and bytes by type from performance resource entries (transferSize 0 = cache);
//   - an inferred serial critical chain of network hops ending at paper visible;
//   - long main-thread tasks (PerformanceObserver longtask);
//   - with --cpu-profile, a V8 CPU profile aligned to CDP network timestamps, attributed
//     by bundle module region (use with --no-minify so module comments survive).
//
// Usage (repository root):
//   node scripts/bench-paper-open.mjs [--paper paper-2020-i] [--pages paper-browse]
//     [--profiles fast,slow4g,none] [--runs 3] [--http1] [--dist DIR] [--no-minify]
//     [--cpu-profile] [--save-profile OUT.json] [--font-report] [--census-all] [--lm-age-hours N]
//     [--screenshot DIR] [--json OUT.json]      (--profiles skip runs no timed pages)
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import http2 from 'node:http2'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import zlib from 'node:zlib'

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
const profileNames = option('profiles', 'fast,slow4g').split(',').filter(name => PROFILES[name])
const OWNER = { username: 'bench-owner', password: 'bench-owner-password-1' }
const API_PORT = Number(option('api-port', '9941'))
const WEB_PORT = Number(option('web-port', '9443'))
const CHROMIUM = process.env.EQB_CHROMIUM || '/opt/pw-browsers/chromium'

const work = mkdtempSync(path.join(os.tmpdir(), 'eqb-bench-'))
const log = (...parts) => console.error('[bench]', ...parts)

// ---------- data + API ----------
async function startApi() {
  const db = path.join(work, 'qb.sqlite')
  const udb = path.join(work, 'ud.sqlite')
  const assets = path.join(work, 'assets')
  const { seedFullCanonicalStore } = await import(pathToFileURL(path.join(ROOT, 'scripts/lib/canonicalFullSeed.mjs')).href)
  const seeded = seedFullCanonicalStore({ repositoryRoot: ROOT, bankDbPath: db, paperAssetsDir: assets })
  log(`seeded ${seeded.papers.filter(p => !p.skipped).length} papers`)
  const user = spawnSync('node', ['scripts/create-user.mjs', '--username', OWNER.username, '--password', OWNER.password, '--role', 'owner'],
    { cwd: ROOT, env: { ...process.env, USER_DATA_DB: udb }, encoding: 'utf8' })
  if (user.status !== 0) throw new Error(`create-user failed: ${user.stderr}`)
  const env = { ...process.env, QUESTION_BANK_DB: db, USER_DATA_DB: udb, QUESTION_BANK_PAPER_ASSET_ROOT: assets,
    QUESTION_BANK_API_PORT: String(API_PORT), QUESTION_BANK_PUBLIC_ORIGIN: `https://127.0.0.1:${WEB_PORT}` }
  const api = spawn('node', ['server/api.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'ignore', 'inherit'], detached: true })
  process.on('exit', () => { try { process.kill(-api.pid, 'SIGKILL') } catch {} rmSync(work, { recursive: true, force: true }) })
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130))
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(`http://127.0.0.1:${API_PORT}/api/health`); if (r.status < 500) break } catch {}
    await new Promise(r => setTimeout(r, 250))
  }
  return { api, assets, papers: seeded.papers.filter(p => !p.skipped).map(p => p.paperId) }
}

// ---------- production build ----------
async function buildDist() {
  const given = option('dist')
  if (given) return path.resolve(given)
  const outDir = path.join(work, 'dist')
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

function startFront(dist) {
  // Caddy: encode zstd gzip; /assets/* immutable; everything else file_server with ETag +
  // Last-Modified and no Cache-Control; /api, /paper-assets, /user-space reverse-proxied.
  const handler = (req, res) => {
    const url = new URL(req.url, 'https://local')
    const gzipOk = /\bgzip\b/.test(req.headers['accept-encoding'] || '')
    if (/^\/(api|paper-assets|user-space)\//.test(url.pathname)) {
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !k.startsWith(':') && !['connection', 'host'].includes(k)))
      headers.host = `127.0.0.1:${WEB_PORT}`
      headers['x-forwarded-proto'] = 'https'
      const upstream = http.request({ host: '127.0.0.1', port: API_PORT, method: req.method, path: req.url, headers }, (up) => {
        const out = Object.fromEntries(Object.entries(up.headers).filter(([k]) => !['connection', 'keep-alive', 'transfer-encoding'].includes(k)))
        if (gzipOk && up.statusCode === 200 && !out['content-encoding'] && compressible(out['content-type'])) {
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
    return new Promise(resolve => server.listen(WEB_PORT, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${WEB_PORT}`, spki: null })))
  }
  const key = path.join(work, 'key.pem'); const cert = path.join(work, 'cert.pem')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' })
  const spki = execFileSync('sh', ['-c', `openssl x509 -in ${cert} -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`]).toString().trim()
  const server = http2.createSecureServer({ key: readFileSync(key), cert: readFileSync(cert), allowHTTP1: true }, handler)
  return new Promise(resolve => server.listen(WEB_PORT, '127.0.0.1', () => resolve({ server, base: `https://127.0.0.1:${WEB_PORT}`, spki })))
}

// ---------- in-page probe ----------
// Runs before any page script on every navigation.
const PROBE = () => {
  const b = window.__bench = { longtasks: [], gateFirst: null, gateLast: null, skeletonLast: null, visible: null }
  try { performance.setResourceTimingBufferSize(2000) } catch {}
  try {
    new PerformanceObserver(list => { for (const e of list.getEntries()) b.longtasks.push([Math.round(e.startTime), Math.round(e.duration)]) })
      .observe({ type: 'longtask', buffered: true })
  } catch {}
  const tick = () => {
    const now = performance.now()
    const gate = [...document.querySelectorAll('[role=status]')].some(n => n.textContent.includes('正在加载试卷字体'))
    if (gate) { b.gateFirst ??= now; b.gateLast = now }
    // Page-level waits only (a busy button elsewhere is not the paper).
    const busy = document.querySelector('.paper-browse-skeleton-shell, .auth-gate-loading, .eqb-skeleton-region')
    if (busy) b.skeletonLast = now
    const content = document.querySelector('.ps-page, .paper-browse-sheet, .wp-page, [class*="paper-browse-group"]')
    const text = (document.querySelector('main') || document.body).innerText || ''
    if (!gate && !busy && content && text.length > 800) { b.visible = now; return }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

function classify(name) {
  const u = new URL(name)
  if (u.pathname.startsWith('/fonts/paper/web/')) return 'font-han'
  if (u.pathname.startsWith('/fonts/')) return 'font-termes'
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
  let point = visible
  for (;;) {
    const candidates = resources.filter(r => r.responseEnd <= point + 1 && r.transferSize > 0 && !SIDE_REQUEST.test(r.name))
    if (!candidates.length) break
    const pick = candidates.reduce((a, b) => (b.responseEnd > a.responseEnd ? b : a))
    if (pick.startTime < navEnd) { chain.unshift({ ...pick, gapAfter: Math.round(point - pick.responseEnd) }); break }
    chain.unshift({ ...pick, gapAfter: Math.round(point - pick.responseEnd) })
    point = pick.startTime
  }
  return chain
}

async function measure(page, cdp, kind, navigate) {
  const t0 = Date.now()
  await navigate()
  try {
    await page.waitForFunction(() => window.__bench?.visible != null, null, { timeout: 180_000, polling: 100 })
  } catch (error) {
    log('timeout; page text:', (await page.evaluate(() => document.body.innerText.slice(0, 400)).catch(() => '')))
    throw error
  }
  await page.waitForTimeout(300)
  const data = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0]
    return {
      bench: window.__bench,
      nav: { responseEnd: nav.responseEnd, transferSize: nav.transferSize, protocol: nav.nextHopProtocol },
      resources: performance.getEntriesByType('resource').map(r => ({ name: r.name, initiatorType: r.initiatorType,
        startTime: r.startTime, responseStart: r.responseStart, responseEnd: r.responseEnd,
        transferSize: r.transferSize, encodedBodySize: r.encodedBodySize, decodedBodySize: r.decodedBodySize, protocol: r.nextHopProtocol })),
    }
  })
  const visible = data.bench.visible
  // Which non-ASCII characters the mounted page actually renders, and in which weight.
  data.census = await page.evaluate(() => {
    const regular = new Set(); const bold = new Set(); const boldNodes = {}
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement
      if (!el || !node.data.trim()) continue
      const style = getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden') continue
      const isBold = Number(style.fontWeight) >= 600
      for (const ch of node.data) {
        const c = ch.codePointAt(0)
        if (c <= 127) continue
        ;(isBold ? bold : regular).add(c)
        if (isBold) { const key = `${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 2).join('.')}`; boldNodes[key] = (boldNodes[key] || 0) + 1 }
      }
    }
    return { placeholders: document.querySelectorAll('.paper-browse-placeholder').length,
      alerts: [...document.querySelectorAll('[role=alert]')].map(n => n.textContent.slice(0, 60)),
      groups: document.querySelectorAll('.ps-page, .wp-page').length, regular: regular.size, bold: bold.size, boldOnly: [...bold].filter(c => !regular.has(c)).length,
      union: new Set([...regular, ...bold]).size, chars: String.fromCodePoint(...new Set([...regular, ...bold])), boldChars: String.fromCodePoint(...bold), boldSources: Object.entries(boldNodes).sort((a, b) => b[1] - a[1]).slice(0, 8) }
  })
  const before = data.resources.filter(r => r.startTime <= visible)
  const byType = {}
  for (const r of before) {
    const t = classify(r.name)
    const row = byType[t] ??= { requests: 0, network: 0, revalidated: 0, cached: 0, transfer: 0, decoded: 0 }
    row.requests++
    row.transfer += r.transferSize
    row.decoded += r.decodedBodySize
    if (r.transferSize === 0) row.cached++
    else if (r.transferSize < 1000 && r.encodedBodySize > 2000) row.revalidated++
    else row.network++
  }
  const chain = criticalChain(before, data.nav.responseEnd, visible)
  const longtasks = data.bench.longtasks.filter(([s]) => s <= visible)
  return {
    kind, wallMs: Date.now() - t0,
    gateFirst: data.bench.gateFirst && Math.round(data.bench.gateFirst), gateLast: data.bench.gateLast && Math.round(data.bench.gateLast),
    visible: Math.round(visible), census: data.census, navTransfer: data.nav.transferSize, protocol: data.nav.protocol,
    byType, requestsBefore: before.length, bytesBefore: before.reduce((s, r) => s + r.transferSize, 0),
    chain: chain.map(r => ({ url: short(r.name), start: Math.round(r.startTime), end: Math.round(r.responseEnd), bytes: r.transferSize, gapAfter: r.gapAfter })),
    longtaskCount: longtasks.length, longtaskMs: longtasks.reduce((s, [, d]) => s + d, 0),
    longtasks: longtasks.filter(([, d]) => d >= 100),
    timeline: data.resources.map(r => ({ url: short(r.name), type: classify(r.name), start: Math.round(r.startTime), end: Math.round(r.responseEnd), bytes: r.transferSize })),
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

// ---------- main ----------
async function main() {
  const { api, papers } = await startApi()
  const dist = await buildDist()
  const front = await startFront(dist)
  log('front', front.base, 'dist', dist)
  const { chromium } = requireFromApp('playwright')
  const launchArgs = front.spki ? [`--ignore-certificate-errors-spki-list=${front.spki}`] : []
  const browser = await chromium.launch({ executablePath: CHROMIUM, args: launchArgs })
  const results = []
  const urls = {}
  let fonts = null
  try {
    if (flag('font-report')) fonts = await fontReport(papers)
    // Resolve page URLs.
    const probeContext = await browser.newContext({ ignoreHTTPSErrors: true })
    await probeContext.request.post(`${front.base}/api/auth/login`, { data: OWNER, headers: { origin: front.base } })
    urls['paper-browse'] = `/?view=paper-browse&paperId=${PAPER}`
    await probeContext.close()

    if (flag('census-all')) fonts = { ...(fonts || {}), rendered: await renderedCensus(browser, front, papers) }
    for (const profileName of profileNames) {
      const net = PROFILES[profileName]
      for (const pageName of PAGES.filter(p => urls[p])) {
        for (let run = 0; run < RUNS; run++) {
          const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 } })
          await context.request.post(`${front.base}/api/auth/login`, { data: OWNER, headers: { origin: front.base } })
          await context.addInitScript(PROBE)
          const page = await context.newPage()
          page.on('pageerror', e => log('pageerror', e.message))
          page.on('console', m => { if (m.type() === 'error') log('console', m.text().slice(0, 300)) })
          const cdp = await context.newCDPSession(page)
          await cdp.send('Network.enable')
          if (net.latency || net.down > 0) {
            await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: net.latency, downloadThroughput: net.down, uploadThroughput: net.up })
          }
          const netEvents = []
          const profiling = flag('cpu-profile') && run === 0
          if (profiling) {
            cdp.on('Network.requestWillBeSent', e => netEvents.push({ id: e.requestId, url: e.request.url, sent: e.timestamp }))
            cdp.on('Network.loadingFinished', e => { const x = netEvents.find(n => n.id === e.requestId); if (x) x.done = e.timestamp })
            await cdp.send('Profiler.enable')
            await cdp.send('Profiler.setSamplingInterval', { interval: 250 })
            await cdp.send('Profiler.start')
          }
          const url = front.base + urls[pageName]
          try {
          const cold = await measure(page, cdp, 'cold', () => page.goto(url, { waitUntil: 'commit' }))
          if (option('screenshot') && run === 0) await page.screenshot({ path: path.join(option('screenshot'), `${profileName}-${pageName}.png`), fullPage: false })
          if (profiling) {
            const { profile } = await cdp.send('Profiler.stop')
            cold.cpu = analyzeProfile(profile, netEvents, dist)
            if (option('save-profile')) writeFileSync(option('save-profile'), JSON.stringify({ profile, netEvents }))
          }
          const reload = await measure(page, cdp, 'warm-reload', () => page.reload({ waitUntil: 'commit' }))
          const blank = await measure(page, cdp, 'warm-revisit', async () => {
            await page.goto('about:blank'); await page.goto(url, { waitUntil: 'commit' })
          })
          for (const r of [cold, reload, blank]) results.push({ profile: profileName, page: pageName, run, ...r })
          log(profileName, pageName, run, [cold, reload, blank].map(r => `${r.kind} gate ${r.gateFirst ?? '-'} visible ${r.visible} req ${r.requestsBefore} ${Math.round(r.bytesBefore / 1024)}KB`).join(' | '))
          } catch (error) { log('run failed', profileName, pageName, run, error.message.split('\n')[0]) }
          await context.close()
        }
      }
    }
  } finally {
    await browser.close()
    front.server.close()
    try { process.kill(-api.pid, 'SIGKILL') } catch {}
  }
  const out = { paper: PAPER, papers, protocol: HTTP1 ? 'http/1.1' : 'h2', results, fonts }
  const jsonPath = option('json')
  if (jsonPath) writeFileSync(jsonPath, JSON.stringify(out, null, 1))
  printSummary(out)
  rmSync(work, { recursive: true, force: true })
}

function analyzeProfile(profile, netEvents, dist) {
  const regionOf = moduleRegions(dist)
  const us = (s) => s * 1e6
  const nav = netEvents.find(e => /view=/.test(e.url))
  const data = netEvents.filter(e => /\/api\/|\/paper-assets\//.test(e.url) && e.done)
  const fonts = netEvents.filter(e => /\/fonts\/paper\/web\/han-\d+-(?!0\.)/.test(e.url))
  const lastDataBeforeFonts = data.filter(e => !fonts.length || e.done <= fonts[0].sent).sort((a, b) => b.done - a.done)[0]
  const end = profile.endTime
  const windows = [{ label: 'navigation -> profile end', fromUs: nav ? us(nav.sent) : profile.startTime, toUs: end }]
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
async function renderedCensus(browser, front, papers) {
  const manifest = JSON.parse(readFileSync(path.join(APP, 'src/shared-ui/papersurface/paperWebFonts.json'), 'utf8'))
  const shardOf = new Map()
  manifest[0].shards.forEach((shard, i) => { for (const [a, b] of shard.ranges) for (let c = a; c <= b; c++) shardOf.set(c, i) })
  const perChar = (w) => { const f = manifest.find(x => x.weight === w).shards.slice(1)
    return f.reduce((s, x) => s + x.byteLength, 0) / f.reduce((s, x) => s + x.ranges.reduce((n, [a, b]) => n + b - a + 1, 0), 0) }
  const rows = []
  const count = new Map()
  for (const paperId of papers) {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 } })
    await context.request.post(`${front.base}/api/auth/login`, { data: OWNER, headers: { origin: front.base } })
    await context.addInitScript(PROBE)
    const page = await context.newPage()
    try {
      const r = await measure(page, null, 'census', () => page.goto(`${front.base}/?view=paper-browse&paperId=${paperId}`, { waitUntil: 'commit' }))
      const chars = new Set([...r.census.chars].map(c => c.codePointAt(0)))
      const bold = new Set([...r.census.boldChars].map(c => c.codePointAt(0)))
      const outside = [...chars].filter(c => shardOf.get(c) !== 0)
      for (const c of outside) count.set(c, (count.get(c) || 0) + 1)
      const loaded = r.timeline.filter(t => t.type === 'font-han' && !/han-\d+-0\./.test(t.url))
      rows.push({ paperId, rendered: chars.size, renderedBold: bold.size, boldOutsideCommon: [...bold].filter(c => shardOf.get(c) !== 0).length,
        outsideCommon: outside.length, loadedContentShards: loaded.length, loadedContentKB: Math.round(loaded.reduce((s, t) => s + t.bytes, 0) / 1024),
        neededShardsPerWeight: new Set(outside.map(c => shardOf.get(c))).size, outsideSet: outside })
    } catch (error) { log('census failed', paperId, error.message.split('\n')[0]) }
    await context.close()
  }
  const ranked = [...count.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c)
  const rank = new Map(ranked.map((c, i) => [c, i]))
  const both = perChar('400') + perChar('700')
  return {
    bytesPerCharRegular: Math.round(perChar('400')), bytesPerCharBold: Math.round(perChar('700')),
    corpusOutsideCommon: ranked.length,
    oneSubsetKB: { regular: Math.round(ranked.length * perChar('400') / 1024), both: Math.round(ranked.length * both / 1024) },
    papers: rows.map(({ outsideSet, ...row }) => ({ ...row, freqOrdered256ShardsPerWeight: new Set(outsideSet.map(c => Math.floor(rank.get(c) / 256))).size,
      exactSubsetKBRegular: Math.round(outsideSet.length * perChar('400') / 1024) })),
  }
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
    const key = `${r.profile}|${r.page}|${r.kind}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(r)
  }
  const med = (xs) => { const s = xs.filter(x => x != null).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null }
  console.log(`\nprotocol ${out.protocol}, paper ${out.paper}; medians over runs (ms from navigation start)`)
  console.log('profile | page | run | gate first | gate last | paper visible | req | net/reval/cache | KB transferred | hops | longtasks (n / ms)')
  for (const [key, rs] of groups) {
    const [profile, page, kind] = key.split('|')
    const sum = (f) => med(rs.map(f))
    const counts = (r) => Object.values(r.byType).reduce((a, x) => [a[0] + x.network, a[1] + x.revalidated, a[2] + x.cached], [0, 0, 0])
    console.log([profile, page, kind, sum(r => r.gateFirst), sum(r => r.gateLast), sum(r => r.visible), sum(r => r.requestsBefore),
      counts(rs[0]).join('/'), Math.round(sum(r => r.bytesBefore) / 1024), sum(r => r.chain.length), `${sum(r => r.longtaskCount)} / ${sum(r => r.longtaskMs)}`].join(' | '))
  }
  for (const r of out.results.filter(x => x.run === 0)) {
    console.log(`\n== ${r.profile} ${r.page} ${r.kind}: visible ${r.visible} ms`)
    for (const [type, row] of Object.entries(r.byType)) console.log(`  ${type.padEnd(12)} req ${row.requests} (net ${row.network}, reval ${row.revalidated}, cache ${row.cached}) transfer ${Math.round(row.transfer / 1024)} KB, decoded ${Math.round(row.decoded / 1024)} KB`)
    console.log('  critical chain (inferred):')
    for (const h of r.chain) console.log(`    ${String(h.start).padStart(6)} -> ${String(h.end).padStart(6)}  ${String(Math.round(h.bytes / 1024)).padStart(5)} KB  ${h.url}  (then ${h.gapAfter} ms until next hop)`)
    if (r.census) { const { chars, boldChars, ...c } = r.census; console.log('  rendered non-ASCII chars:', JSON.stringify(c)) }
    if (r.longtasks.length) console.log('  long tasks >=100ms [start, dur]:', JSON.stringify(r.longtasks))
    if (r.cpu) for (const w of r.cpu) {
      console.log(`  CPU ${w.label}: ${w.fromMs}..${w.toMs} ms, sampled ${w.sampledMs} ms`)
      console.log('    modules:', w.byModule.map(([k, v]) => `${k} ${v}`).join('; '))
      console.log('    functions:', w.byFunction.map(([k, v]) => `${k} ${v}`).join('; '))
      console.log('    inclusive:', JSON.stringify(w.inclusive))
    }
  }
}

await main()
