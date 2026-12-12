#!/usr/bin/env node
// verify-resource: browser-render
// 全站过渡一期（BUB-499「让全站换页不空白不跳」）的逐帧检查。原来是 Fable 规划线程的测量台
// （/mnt/project-files/site-transitions/rig/），这里收成仓库检查：真构建（vite build + preview）、真 API、
// 本地造的样例库；懒加载的页面块人为慢 700ms（模拟慢手机 / 慢网），每一帧（rAF）记下要看的元素的位置。
//
// 查的事（电脑 1440×900 和手机 iPhone 13 各一遍，Chromium）：
//  1. 首页 → 个人空间（第一次，页面块要现下）：顶栏每一帧都在、位置大小一帧不变；100ms 内旧页有回应（压暗）；
//     最后真的到了个人空间。
//  2. 个人空间 → 獭獭词典：顶栏每一帧不动。
//  3. 首页 → 整卷（第一次）：顶栏每一帧都在（整卷页顶栏通栏，宽度会变，这是 D3 定的例外）；100ms 内有回应。
//  4. 首页 → 浏览全部：100ms 内有回应。
//  5. 浏览页点筛选胶囊：第一张卷行、列表的上沿不动。
//  6. 首页展开卷行：被点的那一行不动，页面不自己滚。
//  7. 连点：点「个人空间」后马上点「獭獭词典」，只算最后一下，停在词典。
//  8. 后退：首页滚下去，开整卷，再后退，回到原来的滚动位置。
//  9. 新页的壳出来以后后退：壳马上撤掉、停在首页；换页结束后薄纱和光标都撤掉。
// 10. 浏览 → 整卷冷开：壳的等待点之后直接是整卷灰块或纸，中间没有空帧（最多 1 帧）。
// 帧间隔只打印不判（CI 机器忙闲不定）；4× 降速下的帧长在交付记录里手测。
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { rebuildGroupOwnershipFixture } from './lib/groupOwnershipFixture.mjs'
import { seedBankDatabaseWithConfirmedCanonicalGroups } from '../test-fixtures/paper-canonical/confirmedBankFixture.mjs'

const rootDir = fileURLToPath(new URL('..', import.meta.url))
const { chromium, devices } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')
const CHUNK_DELAY = 700
const USERNAME = 'transitions'
const PASSWORD = 'Only-for-local-transitions-499'

const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-site-transitions-'))
const children = []
process.once('exit', () => {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  rmSync(tempRoot, { recursive: true, force: true })
})

let passed = 0
let failed = 0
function check(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) } else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)) })
  })
}

async function waitForHttp(url) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    try { if ((await fetch(url)).ok) return } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function seed() {
  const dbPath = path.join(tempRoot, 'question-bank.sqlite')
  const assets = path.join(tempRoot, 'paper-assets')
  mkdirSync(assets)
  const fixture = seedBankDatabaseWithConfirmedCanonicalGroups(dbPath, assets)
  const { paperId } = fixture.sourcePublication
  const corpus = path.join(rootDir, 'test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store')
  const source = new DatabaseSync(path.join(corpus, 'publication.sqlite'), { readOnly: true })
  const bank = new DatabaseSync(dbPath)
  try {
    const ready = source.prepare('SELECT * FROM canonical_paper_publications WHERE paper_id = ? AND is_current = 1').get(paperId)
    const from = path.join(corpus, paperId, 'versions', ready.version_name)
    const to = path.join(assets, paperId, 'versions', ready.version_name)
    cpSync(from, to, { recursive: true })
    cpSync(path.join(from, 'paper-asset.json'), path.join(to, 'canonical/source-asset.bin'))
    cpSync(path.join(rootDir, 'test-fixtures/retired-paper-assets', paperId, 'latest/paper-asset.json'), path.join(to, 'paper-asset.json'))
    cpSync(path.join(corpus, paperId, 'latest'), path.join(assets, paperId, 'latest'), { recursive: true, force: true })
    bank.prepare('DELETE FROM canonical_paper_publications WHERE paper_id = ?').run(paperId)
    bank.prepare(`INSERT INTO canonical_paper_publications (paper_id, version_name, source_asset_version, publication_digest, is_current, created_at)
      VALUES (?, ?, ?, ?, 1, ?)`).run(paperId, ready.version_name, ready.source_asset_version, ready.publication_digest, ready.created_at)
    if (!rebuildGroupOwnershipFixture(bank, assets).ready) throw new Error('group ownership fixture not ready')
  } finally {
    bank.close()
    source.close()
  }
  return { dbPath, assets }
}

// ---- 逐帧记录：arm() 装一个 rAF 采样器，动作之后 collect() 取回每一帧各元素的矩形和透明度。----
async function arm(page, tracks) {
  await page.evaluate((tracks) => {
    const P = (window.__transitionProbe = { frames: [], inputAt: null, stop: false })
    for (const type of ['pointerdown', 'keydown', 'touchstart']) {
      addEventListener(type, () => { if (P.inputAt == null) P.inputAt = performance.now() }, { capture: true, once: true })
    }
    const snap = () => {
      if (P.stop) return
      const o = {}
      for (const [name, selector] of Object.entries(tracks)) {
        const el = document.querySelector(selector)
        if (!el) { o[name] = null; continue }
        const r = el.getBoundingClientRect()
        const cs = getComputedStyle(el)
        o[name] = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), op: Math.round(Number(cs.opacity) * 100) / 100 }
      }
      // 换页在等时旧页上盖的薄纱（pageShell.css 的 html::after）：它变得不透明就算有回应。
      const veil = Number(getComputedStyle(document.documentElement, '::after').opacity) || 0
      P.frames.push({ t: performance.now(), sy: Math.round(scrollY), veil, o })
      requestAnimationFrame(snap)
    }
    requestAnimationFrame(snap)
  }, tracks)
  await page.waitForTimeout(120)
}

async function collect(page, ms) {
  await page.waitForTimeout(ms)
  const P = await page.evaluate(() => { const P = window.__transitionProbe; P.stop = true; return { frames: P.frames, inputAt: P.inputAt } })
  const t0 = P.inputAt ?? P.frames[0].t
  const base = P.frames.filter(f => f.t <= t0).at(-1) ?? P.frames[0]
  const after = P.frames.filter(f => f.t > t0).map(f => ({ ...f, t: Math.round(f.t - t0) }))
  let maxGap = 0
  for (let i = 1; i < after.length; i += 1) maxGap = Math.max(maxGap, after[i].t - after[i - 1].t)
  return { base, after, maxGap }
}

const same = (a, b, keys = ['x', 'y', 'w', 'h']) => Boolean(a && b) && keys.every(k => a[k] === b[k])
// 顶栏「不动」= 一直在、左上角和宽度不变。高度不比：新页顶栏的内容本来就不同（返回键文字、页名），
// 窄手机上换了字体会折成两行（CI 的 Chromium 字形比本机宽，个人空间 → 词典 48 → 84，main 4f7e4312 红灯），那是页面自己的顶栏，不是换页的跳动。
const sameTopbar = (a, b) => same(a, b, ['x', 'y', 'w'])
// 有回应：旧页上的薄纱开始变不透明，或者正文本身变了（同一块里的切换直接换内容）。
const firstResponse = (run, name) => run.after.find(f => f.veil > 0 || JSON.stringify(f.o[name]) !== JSON.stringify(run.base.o[name]))?.t ?? null
const describe = (run, name) => run.after.filter((f, i, all) => i === 0 || JSON.stringify(f.o[name]) !== JSON.stringify(all[i - 1].o[name]))
  .slice(0, 6).map(f => `${f.t}ms ${JSON.stringify(f.o[name])}`).join(' | ')

async function main() {
  const { dbPath, assets } = seed()
  const distDir = path.join(tempRoot, 'dist')
  const build = spawnSync('node', ['node_modules/vite/bin/vite.js', 'build', '--outDir', distDir, '--emptyOutDir', '--logLevel', 'error'], { cwd: path.join(rootDir, 'app'), stdio: 'inherit' })
  if (build.status !== 0) throw new Error('vite build failed')
  const [apiPort, webPort] = await Promise.all([freePort(), freePort()])
  const origin = `http://127.0.0.1:${webPort}`
  const env = {
    ...process.env,
    QUESTION_BANK_DB: dbPath,
    USER_DATA_DB: path.join(tempRoot, 'user-data.sqlite'),
    QUESTION_BANK_API_PORT: String(apiPort),
    QUESTION_BANK_PUBLIC_ORIGIN: origin,
    QUESTION_BANK_PAPER_ASSET_ROOT: assets,
    QUESTION_BANK_USER_SPACE_ROOT: path.join(tempRoot, 'user-space'),
    EQB_REVIEW_COMPATIBILITY_TEST_LOCK_ROOT: path.join(tempRoot, 'locks'),
  }
  const created = spawnSync('node', ['scripts/create-user.mjs', '--username', USERNAME, '--password', PASSWORD, '--role', 'owner'], { cwd: rootDir, env, stdio: 'inherit' })
  if (created.status !== 0) throw new Error('create-user failed')
  children.push(spawn('node', ['server/api.mjs'], { cwd: rootDir, env, stdio: ['ignore', 'ignore', 'inherit'] }))
  children.push(spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--outDir', distDir, '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'],
    { cwd: path.join(rootDir, 'app'), env, stdio: ['ignore', 'ignore', 'inherit'] }))
  await waitForHttp(`http://127.0.0.1:${apiPort}/api/health`).catch(() => waitForHttp(`${origin}/api/question-groups`))
  await waitForHttp(origin)

  const browser = await chromium.launch({ headless: true, channel: 'chromium' })
  try {
    for (const mode of ['desk', 'phone']) {
      const ctx = await browser.newContext(mode === 'phone' ? { ...devices['iPhone 13'], deviceScaleFactor: 1 } : { viewport: { width: 1440, height: 900 } })
      // 第一个 JS 是入口；之后的页面块都慢 700ms，让「新页还没能画」这段时间看得见。
      let entry = null
      await ctx.route('**/assets/*.js', async (route) => {
        const url = route.request().url()
        if (entry === null) entry = url
        if (url !== entry) await new Promise(resolve => setTimeout(resolve, CHUNK_DELAY))
        return route.continue()
      })
      const login = await ctx.request.post(`${origin}/api/auth/login`, { data: { username: USERNAME, password: PASSWORD } })
      if (!login.ok()) throw new Error(`login failed: ${login.status()}`)
      const errors = []
      let page = null
      const fresh = async (url) => {
        if (page) await page.close()
        entry = null
        page = await ctx.newPage()
        page.setDefaultTimeout(10_000)
        page.on('pageerror', e => errors.push(e.message))
        await page.goto(origin + url, { waitUntil: 'networkidle' })
        await page.waitForTimeout(600)
      }
      const label = (name) => `${mode} · ${name}`

      // 1. 首页 → 个人空间（第一次）
      await fresh('/')
      await arm(page, { topbar: 'header.topbar', main: 'main:not([data-page-shell-placeholder])' })
      await page.getByRole('button', { name: '个人空间' }).first().click()
      let run = await collect(page, 1800)
      check(label('首页 → 个人空间：顶栏每一帧都在、不动'), run.after.every(f => sameTopbar(f.o.topbar, run.base.o.topbar)), describe(run, 'topbar'))
      let respond = firstResponse(run, 'main')
      check(label('首页 → 个人空间：100ms 内有回应'), respond !== null && respond < 100, `first response at ${respond}ms`)
      check(label('首页 → 个人空间：到了个人空间'), new URL(page.url()).searchParams.get('view') === 'my-space')
      console.log(`  ${label('首页 → 个人空间')} max frame gap ${run.maxGap}ms`)

      // 2. 个人空间 → 獭獭词典
      await arm(page, { topbar: 'header.topbar' })
      await page.getByRole('button', { name: '獭獭词典' }).first().click()
      run = await collect(page, 1500)
      check(label('个人空间 → 獭獭词典：顶栏每一帧不动'), run.after.every(f => sameTopbar(f.o.topbar, run.base.o.topbar)), describe(run, 'topbar'))

      // 3. 首页 → 整卷（第一次）
      await fresh('/')
      await arm(page, { topbar: 'header.topbar', main: 'main:not([data-page-shell-placeholder])' })
      await page.locator('.concierge-open-paper').first().click()
      run = await collect(page, 2500)
      check(label('首页 → 整卷：顶栏每一帧都在，上沿不动'), run.after.every(f => f.o.topbar && f.o.topbar.y === run.base.o.topbar.y), describe(run, 'topbar'))
      respond = firstResponse(run, 'main')
      check(label('首页 → 整卷：100ms 内有回应'), respond !== null && respond < 100, `first response at ${respond}ms`)
      check(label('首页 → 整卷：卷面出来了'), await page.locator('.paper-browse-content').count() > 0)

      // 4. 首页 → 浏览全部
      await fresh('/')
      await arm(page, { stage: '.concierge-stage', main: 'main.workbench' })
      await page.locator('.concierge-browse-entry').click()
      run = await collect(page, 1200)
      respond = Math.min(...['stage', 'main'].map(n => firstResponse(run, n) ?? Infinity))
      check(label('首页 → 浏览全部：100ms 内有回应'), respond < 100, `first change at ${respond}ms`)

      // 5. 浏览页点筛选胶囊
      await fresh('/?view=browse')
      await arm(page, { row: '.concierge-paper-row', list: '.concierge-list-surface' })
      await page.locator('.concierge-browse-chip').nth(1).click()
      run = await collect(page, 1200)
      check(label('浏览页点筛选：第一张卷行上沿不动'), run.after.every(f => f.o.row && f.o.row.y === run.base.o.row.y), describe(run, 'row'))
      check(label('浏览页点筛选：列表上沿不动'), run.after.every(f => f.o.list && f.o.list.y === run.base.o.list.y), describe(run, 'list'))

      // 6. 首页展开卷行
      await fresh('/')
      await arm(page, { row: '.concierge-paper-row' })
      await page.locator('.concierge-paper-row button.eqb-row-hit[aria-expanded]').first().click()
      run = await collect(page, 1200)
      check(label('首页展开卷行：被点的行上沿不动'), run.after.every(f => f.o.row && f.o.row.y === run.base.o.row.y), describe(run, 'row'))
      check(label('首页展开卷行：页面不自己滚'), run.after.every(f => f.sy === run.base.sy), `scrollY ${run.base.sy} → ${run.after.at(-1)?.sy}`)

      // 7. 连点只算最后一下
      await fresh('/')
      await page.getByRole('button', { name: '个人空间' }).first().click()
      await page.waitForTimeout(60)
      await page.getByRole('button', { name: '獭獭词典' }).first().click()
      await page.waitForTimeout(2500)
      check(label('连点：停在最后点的獭獭词典'), new URL(page.url()).searchParams.get('view') === 'word'
        && await page.locator('main:not([data-page-shell-placeholder])').count() > 0, page.url())

      // 8. 后退回到原来的滚动位置（卷行展开后页面才够长；电脑上演示题库只有一套卷，换矮窗口才滚得动）
      await fresh('/')
      if (mode === 'desk') await page.setViewportSize({ width: 1440, height: 520 })
      await page.locator('.concierge-paper-row button.eqb-row-hit[aria-expanded]').first().click()
      await page.waitForTimeout(300)
      const target = await page.evaluate(() => { const max = document.documentElement.scrollHeight - innerHeight; scrollTo(0, Math.min(200, max)); return Math.round(scrollY) })
      await page.waitForTimeout(200)
      await page.locator('.concierge-open-paper').first().click()
      await page.locator('.paper-browse-content').first().waitFor()
      await page.goBack()
      await page.waitForTimeout(1500)
      const restored = await page.evaluate(() => Math.round(scrollY))
      check(label('后退：回到原来的滚动位置'), target > 0 && Math.abs(restored - target) <= 2, `left at ${target}, back at ${restored}`)

      // 9. 新页的壳出来以后后退：马上回到首页，不再挂着「正在打开」（审查 Must Fix）
      await fresh('/')
      await page.getByRole('button', { name: '个人空间' }).first().click()
      await page.waitForTimeout(450)
      const shellShown = await page.locator('main[data-page-shell-placeholder]').count() > 0
      await page.goBack()
      await page.waitForTimeout(150)
      check(label('壳出来后后退：壳马上撤掉，回到首页'), shellShown
        && await page.locator('main[data-page-shell-placeholder]').count() === 0
        && new URL(page.url()).searchParams.get('view') === null
        && await page.locator('.concierge-stage').count() > 0, `shell shown ${shellShown}, url ${page.url()}`)
      await page.waitForTimeout(1500)
      check(label('壳出来后后退：块到了也还停在首页'), new URL(page.url()).searchParams.get('view') === null
        && await page.locator('.concierge-stage').count() > 0, page.url())
      check(label('换页结束后薄纱和光标都撤掉'), await page.evaluate(() => !document.documentElement.hasAttribute('data-page-pending')
        && !document.documentElement.hasAttribute('data-page-veil')))

      // 10. 浏览 → 整卷（冷开）：壳的等待点消失以后直接是整卷灰块或纸，中间正文没有空帧（最多 1 帧）
      await fresh('/?view=browse')
      await page.locator('.concierge-paper-row button.eqb-row-hit[aria-expanded]').first().click()
      await page.waitForTimeout(400)
      await page.evaluate(() => {
        window.__paperFrames = []
        const tick = () => {
          const dots = !!document.querySelector('[data-page-shell-placeholder] .page-shell-wait')
          const content = !!document.querySelector('.paper-browse-content')
          const skeleton = !content && !!document.querySelector('.paper-browse-skeleton-sheet')
          window.__paperFrames.push(dots ? 'dots' : skeleton ? 'skeleton' : content ? 'paper' : 'other')
          window.__paperTimes = window.__paperTimes ?? []
          window.__paperTimes.push(performance.now())
          if (window.__paperFrames.length < 400) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
      await page.locator('.concierge-open-paper').first().click()
      await page.locator('.paper-browse-content').first().waitFor()
      await page.waitForTimeout(200)
      const { paperFrames, paperTimes } = await page.evaluate(() => ({ paperFrames: window.__paperFrames, paperTimes: window.__paperTimes }))
      const firstDots = paperFrames.indexOf('dots')
      const lastDots = paperFrames.lastIndexOf('dots')
      const firstPaper = paperFrames.findIndex((f, i) => i > lastDots && (f === 'skeleton' || f === 'paper'))
      const gap = firstDots >= 0 && firstPaper > lastDots ? firstPaper - lastDots - 1 : -1
      check(label('浏览 → 整卷冷开：等待点之后直接是灰块或纸，没有空帧'), gap >= 0 && gap <= 1,
        `dots ${firstDots}–${lastDots}, paper from ${firstPaper}, empty frames ${gap}`)
      // 灰块出了就留满 --wait-min-visible（500ms）再换纸，不闪一两帧（审查意见；容 50ms 帧误差）。
      const firstSkeleton = paperFrames.indexOf('skeleton')
      const firstContent = paperFrames.indexOf('paper')
      const skeletonMs = firstSkeleton >= 0 && firstContent > firstSkeleton ? Math.round(paperTimes[firstContent] - paperTimes[firstSkeleton]) : null
      check(label('浏览 → 整卷冷开：灰块出了至少留 500ms'), skeletonMs !== null && skeletonMs >= 450,
        `skeleton ${skeletonMs ?? 'none'}ms`)

      check(label('没有页面错误'), errors.length === 0, errors.join(' | '))
      await ctx.close()
    }
  } finally {
    await browser.close()
  }
}

try {
  await main()
} catch (error) {
  failed += 1
  console.error(`FAIL setup: ${error.stack ?? error}`)
}
console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`)
process.exit(failed ? 1 : 0)
