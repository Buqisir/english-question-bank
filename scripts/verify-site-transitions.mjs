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
//  5b. 特色分类第二排（BUB-570）：选「模拟」出现，点开一类、点到城市、逐层退回、换到「真题」，卷行和列表上沿都不动，筛选结果对；
//      1024、900、820 宽也不折行，右缘淡出；竖线每一步都看得见；只带 f.series 的链接看得见条件，搜索后列在结果上方、能去掉。
//  6. 首页展开卷行：被点的那一行不动，页面不自己滚。
//  7. 连点：点「个人空间」后马上点「獭獭词典」，只算最后一下，停在词典。
//  8. 后退：首页滚下去，开整卷，再后退，回到原来的滚动位置。
//  9. 新页的壳出来以后后退：壳马上撤掉、停在首页；换页结束后薄纱和光标都撤掉。
//  9b. 浏览 → 整卷冷开：壳的等待点之后直接是整卷灰块或纸，中间没有空帧（最多 1 帧）。
// 二期第一批（BUB-500「让卷行展开和讲评栏开合不跳」，浏览页把题库乘成 10 套卷）：
// 10. 展开卷行：被点的行每一帧不动；下面一行连续走（最快一帧不超过全程 15%）；任何一帧折叠块露出的下沿都不压到下一行；
//     落定后不再动；页面不自己滚。
// 11. 收起：同上，比展开先落定（快一档）。
// 12. 展开到一半再点：从当前位置收回，下一行没有一帧跳（一帧不超过折叠块高度的 15%）。
// 13. 开着一行再点另一行（一收一开）：被点的行不动或连续走，任何一帧收起的内容不压到下面的行。
// 14. 键盘开合（Enter）：不走位，直接到。
// 15. 整卷讲评栏开合（只电脑 1470×801，≥1440 停靠）：纸和讲评栏同一帧起步；题组操作条淡出；合上时一起回去、走完才卸；
//     卷子中段开合时正在读的那段纵向不动、窗口不滚。
// 16. 草稿卷左栏重排（共享走位钩子，只跑一遍）：挪动的行从原处连续走到新位置，在「移动」档的时长内落定；当前格的底板跟着那一行走。
// 17. 折叠块页内查找：收着时 hidden=until-found、不占地方；搜中直接展开不演；再收起回到 until-found（只 Chromium）。
// 15b. 讲评栏换题（只电脑）：点卷面另一道题 100ms 内有回应；讲解区旧的淡出、新的淡入（共享 ContentSwap），落定后替身卸掉。
// 18. 常显滚动条（不藏滚动条的 Chromium 1470×801）：先留好槽；首页展开收起卷行、首页 → 浏览全部时顶栏/正文/右下浮件横向不动；讲评栏同步。
// 19. 共享 Dialog 锁滚动（常显滚动条）：短页/长页开关对话框，背后每帧不动、滚轮翻页键滚不动背后、对话框正文能滚、关后位置不变。
// 帧间隔只打印不判（CI 机器忙闲不定）；4× 降速下的帧长在交付记录里手测。所以「最快一帧」的上限随帧长放宽（steepestStep），
// 「100ms 内有回应」最多量 3 次取达标的一次（quickest），
// 讲评栏打开空闲时就贴着 100ms，三次都过时再看帧数和 CPU 开销分清是机器忙还是页面变慢（mainThreadCpu）；「出来了」只等结果、不限时长。
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { PAPER_SERIES } from '../shared/paper-series/paperSeries.mjs'
import { rebuildGroupOwnershipFixture } from './lib/groupOwnershipFixture.mjs'
import { checkDataRoots } from './lib/checkDataRoots.mjs'
import { seedBankDatabaseWithConfirmedCanonicalGroups } from '../test-fixtures/paper-canonical/confirmedBankFixture.mjs'

const rootDir = fileURLToPath(new URL('..', import.meta.url))
const { chromium, webkit, devices } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')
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
    const snap = (ft) => {
      if (P.stop) return
      const o = {}
      for (const [name, selector] of Object.entries(tracks)) {
        const el = document.querySelector(selector)
        if (!el) { o[name] = null; continue }
        const r = el.getBoundingClientRect()
        const cs = getComputedStyle(el)
        o[name] = { x: Math.round(r.x * 10) / 10, y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), op: Math.round(Number(cs.opacity) * 10000) / 10000 }
      }
      // 换页在等时旧页上盖的薄纱（pageShell.css 的 html::after）：它变得不透明就算有回应。
      const veil = Number(getComputedStyle(document.documentElement, '::after').opacity) || 0
      P.frames.push({ t: performance.now(), ft, sy: Math.round(scrollY), veil, o })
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

// 连续走 = 每一帧走的都不超过全程（whole）的 15%。机器忙时会掉帧，两帧之间本来就该走得更远（12-15、12-19、12-20
// 三次误红，一帧走了 16%–43%），所以长帧按每 16.7ms 8% 放宽（最快的曲线每 16.7ms 走约 7.2%），最多放到 45%。
const FRAME_MS = 1000 / 60
function steepestStep(points, whole = Math.abs(points.at(-1).v - points[0].v)) {
  let worst = { step: 0, whole: Math.round(whole * 10) / 10, frames: 0, limit: 0.15, over: 0 }
  for (let i = 1; i < points.length; i += 1) {
    const step = Math.abs(points[i].v - points[i - 1].v)
    const frames = Math.round((points[i].ft - points[i - 1].ft) / FRAME_MS * 10) / 10
    const limit = Math.min(0.45, Math.max(0.15, 0.08 * frames))
    const over = step / (whole * limit)
    if (over > worst.over) worst = { ...worst, step: Math.round(step * 10) / 10, frames, limit, over }
  }
  return { ...worst, smooth: worst.over <= 1 }
}
// 同一帧起步；机器忙时允许差一帧，但那一帧不能长（多出来的时间是纸先走、讲评栏在后面等）。
function startsTogether(run, a, b) {
  return a >= 0 && b >= 0 && Math.abs(a - b) <= 1 && Math.abs(run.after[a].ft - run.after[b].ft) <= 34
}
// 「100ms 内有回应」最多量 3 次，有一次做到就算：机器忙会让某一次慢几十毫秒（12-16、12-16、12-19 三次误红，
// 101–136ms），产品真的慢则次次都慢。每次都要从同一个起点重来。
async function quickest(name, measure) {
  const tries = []
  const runs = []
  let last
  for (let i = 0; i < 3; i += 1) {
    last = await measure(i)
    tries.push(last.respond)
    runs.push(last.run)
    if (last.respond !== null && last.respond < 100) break
  }
  const shown = tries.map(t => `${t}ms`).join('、')
  if (tries.length > 1) console.log(`  重量过：${name} ${shown}`)
  return { ...last, runs, tries: shown }
}

// 主线程的 CPU 时间（不是钟表时间）：别的进程占着机器时不涨，页面自己多算了才涨。除以同一页里一段固定计算的
// CPU 时间，抵掉机器本身的快慢。
async function mainThreadCpu(page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable', { timeDomain: 'threadTicks' })
  const read = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'TaskDuration').value
  let unit = Infinity
  for (let i = 0; i < 3; i += 1) {
    const from = await read()
    await page.evaluate(() => {
      let n = 0
      for (let r = 0; r < 60; r += 1) {
        const list = Array.from({ length: 4000 }, (_, i) => ({ k: (i * 7919) % 4001, s: 'x' + i }))
        list.sort((a, b) => a.k - b.k)
        n += JSON.stringify(list).length
      }
      return n
    })
    unit = Math.min(unit, await read() - from)
  }
  return { read, unit }
}

const same = (a, b, keys = ['x', 'y', 'w', 'h']) => Boolean(a && b) && keys.every(k => a[k] === b[k])
// 顶栏「不动」= 一直在、左上角和宽度不变。高度不比：新页顶栏的内容本来就不同（返回键文字、页名），
// 窄手机上换了字体会折成两行（CI 的 Chromium 字形比本机宽，个人空间 → 词典 48 → 84，main 4f7e4312 红灯），那是页面自己的顶栏，不是换页的跳动。
const sameTopbar = (a, b) => same(a, b, ['x', 'y', 'w'])
// 有回应：旧页上的薄纱开始变不透明，或者正文本身变了（同一块里的切换直接换内容）。
const firstResponse = (run, name) => run.after.find(f => f.veil > 0 || JSON.stringify(f.o[name]) !== JSON.stringify(run.base.o[name]))?.t ?? null
const describe = (run, name) => run.after.filter((f, i, all) => i === 0 || JSON.stringify(f.o[name]) !== JSON.stringify(all[i - 1].o[name]))
  .slice(0, 6).map(f => `${f.t}ms ${JSON.stringify(f.o[name])}`).join(' | ')


// ---- 二期：卷行逐帧。每一帧记下每张卷行的上沿、每个折叠块露出来的下沿（外层的下沿减去 clip-path 裁掉的部分）。----
async function armRows(page) {
  await page.evaluate(() => {
    const P = (window.__rowProbe = { frames: [], inputAt: null, stop: false })
    for (const type of ['pointerdown', 'keydown']) {
      addEventListener(type, () => { if (P.inputAt == null) P.inputAt = performance.now() }, { capture: true, once: true })
    }
    const snap = (ft) => {
      if (P.stop) return
      const rows = [...document.querySelectorAll('[data-paper-row-key]')].map((row) => {
        const head = row.querySelector('.concierge-paper-row-head').getBoundingClientRect()
        const fold = row.querySelector('.eqb-fold')
        let visibleBottom = null
        if (fold && !fold.hidden) {
          const box = fold.getBoundingClientRect()
          const clip = /^inset\(([^)]*)\)/.exec(getComputedStyle(fold).clipPath)
          const parts = clip ? clip[1].trim().split(/\s+/).map(Number.parseFloat) : []
          const inset = clip ? (parts.length >= 3 ? parts[2] : parts[0]) : 0
          visibleBottom = box.bottom - Math.min(inset, box.height)
        }
        return { key: row.dataset.paperRowKey, top: head.top, visibleBottom }
      })
      P.frames.push({ t: performance.now(), ft, sy: scrollY, rows })
      requestAnimationFrame(snap)
    }
    requestAnimationFrame(snap)
  })
  await page.waitForTimeout(120)
}

async function collectRows(page, ms) {
  await page.waitForTimeout(ms)
  const P = await page.evaluate(() => { const P = window.__rowProbe; P.stop = true; return { frames: P.frames, inputAt: P.inputAt } })
  const t0 = P.inputAt ?? P.frames[0].t
  const base = P.frames.filter(f => f.t <= t0).at(-1) ?? P.frames[0]
  const after = P.frames.filter(f => f.t > t0).map(f => ({ ...f, t: Math.round(f.t - t0) }))
  const top = (frame, key) => frame.rows.find(r => r.key === key)?.top
  const series = (key) => [base, ...after].map(f => top(f, key)).filter(v => v !== undefined)
  const steepest = (key, whole) => {
    const s = [base, ...after].map(f => ({ v: top(f, key), ft: f.ft })).filter(p => p.v !== undefined)
    const total = Math.abs(s.at(-1).v - s[0].v)
    // 全程不到 8px 的不算走位。
    return { total, ...(total < 8 && whole === undefined ? { smooth: true } : steepestStep(s, whole)) }
  }
  // 折叠块露出来的下沿压过下一张卷行上沿的帧（容 1px 取整）。
  const overlaps = after.filter(f => f.rows.some((row, i) => row.visibleBottom !== null && f.rows[i + 1] && row.visibleBottom > f.rows[i + 1].top + 1))
  const final = JSON.stringify(after.at(-1)?.rows)
  const settledAt = after.findIndex((f, i) => after.slice(i).every(g => JSON.stringify(g.rows) === final))
  return { base, after, series, steepest, overlaps, settledAt: settledAt < 0 ? null : after[settledAt].t, top }
}

// 浏览页的卷行列表乘成 n 套卷（只在本检查里，路由层改返回）。
async function multiplyPapers(ctx, n) {
  await ctx.route('**/api/question-groups*', async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    const groups = []
    for (let copy = 0; copy < n; copy += 1) {
      for (const group of body.questionGroups) {
        groups.push(copy === 0 ? group : { ...group, id: `${group.id}-copy${copy}`, paperName: `${group.paperName} 第${copy}套`,
          year: group.year - (copy % 4), source: `${group.source} 第${copy}套`, canonicalPaperId: null })
      }
    }
    await route.fulfill({ response, json: { ...body, questionGroups: groups } })
  })
}

// 每个特色系列造一套模拟卷，另加一套真题（只在本检查里，路由层改返回）。
async function seriesPapers(page) {
  await page.route('**/api/question-groups*', async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    const template = body.questionGroups[0]
    const paper = (id, name, sourceType) => ({ ...template, id: `series-${id}`, canonicalPaperId: id, paperName: name, source: name, sourceType, year: 2026, month: 3 })
    const mocks = PAPER_SERIES.flatMap(series => (series.children ?? [series]).map(leaf => paper(leaf.paperIds[0], `${leaf.label}高三模拟`, 'mock_exam')))
    await route.fulfill({ response, json: { ...body, questionGroups: [...mocks, paper('paper-series-real', '真题一套', 'real_exam')] } })
  })
}

// 16. 草稿卷左栏重排：共享走位钩子（useFlipRows = shared-ui/useFlipItems）。不用起整个草稿卷：开一个 vite 开发服，
// 挂一个只有左栏行和当前格底板的小页面（类名和草稿卷一样，带草稿卷的 CSS），量挪动那一行每一帧的位置。
async function checkDraftRail(browser) {
  const { createServer: createVite } = await import('../app/node_modules/vite/dist/node/index.js')
  const vite = await createVite({
    root: path.join(rootDir, 'app'), logLevel: 'error', server: { port: 0, host: '127.0.0.1' },
    plugins: [{
      name: 'site-transitions-rail', enforce: 'pre',
      configureServer(server) {
        // 17. 折叠块的页内查找：一段收着的 FoldSection，下面一段正文。
        server.middlewares.use('/site-transitions-fold', async (req, res, next) => {
          if (req.url.includes('?')) return next()
          res.setHeader('content-type', 'text/html')
          res.end(await server.transformIndexHtml('/site-transitions-fold', `<div id="root"></div><script type="module">
            import React from 'react';
            import { createRoot } from 'react-dom/client';
            import '/src/shared-ui/motion.css';
            import { FoldSection } from '/src/shared-ui/FoldSection.tsx';
            const h = React.createElement;
            createRoot(document.getElementById('root')).render(h('div', { style: { width: 480 } },
              h('div', { style: { height: 900 } }, 'top'),
              h(FoldSection, { summary: '讲评要点', bodyClassName: 'fold-body' }, h('p', { style: { margin: 0, padding: '12px 0' } }, 'The quietharbour clue sits here.')),
              h('p', null, 'Below the fold.')));
          </script>`))
        })
        // 19. 共享 Dialog 锁滚动：固定顶栏 + 固定浮件 + 正文，#short 不满一屏、#long 长页；对话框正文很长，自己能滚。
        server.middlewares.use('/site-transitions-dialog', async (req, res, next) => {
          if (req.url.includes('?')) return next()
          res.setHeader('content-type', 'text/html')
          res.end(await server.transformIndexHtml('/site-transitions-dialog', `<div id="root"></div><script type="module">
            import React, { useState } from 'react';
            import { createRoot } from 'react-dom/client';
            import '/src/index.css';
            import '/src/shared-ui/motion.css';
            import { Dialog } from '/src/shared-ui/Dialog.tsx';
            const h = React.createElement;
            function Page() {
              const [open, setOpen] = useState(false);
              window.__dialog = setOpen;
              const long = location.hash === '#long';
              return h('div', null,
                h('header', { className: 'probe-topbar', style: { position: 'sticky', top: 0, height: 48, background: '#eef' } }, 'topbar'),
                h('main', { className: 'probe-main', style: { maxWidth: 800, margin: '0 auto', height: long ? 3000 : 300, background: '#fff' } }, 'main'),
                h('button', { className: 'probe-chip', style: { position: 'fixed', right: 24, bottom: 24 } }, 'chip'),
                h(Dialog, { open, onClose: () => setOpen(false), title: '对话框', cancel: { label: '取消' } },
                  h('input', { className: 'probe-dialog-input', 'aria-label': 'probe' }), h('div', { className: 'probe-dialog-long', style: { height: 2000 } }, 'long body')));
            }
            createRoot(document.getElementById('root')).render(h(Page));
          </script>`))
        })
        server.middlewares.use('/site-transitions-rail', async (req, res, next) => {
          if (req.url.includes('?')) return next()
          res.setHeader('content-type', 'text/html')
          res.end(await server.transformIndexHtml('/site-transitions-rail', `<div id="root"></div><script type="module">
            import React, { useState } from 'react';
            import { createRoot } from 'react-dom/client';
            import '/src/shared-ui/motion.css';
            import '/src/features/draft-paper/DraftPaperWorkbench.css';
            import { useFlipRows } from '/src/features/draft-paper/useFlipRows.ts';
            const h = React.createElement;
            function Rail() {
              const [items, setItems] = useState(['a', 'b', 'c', 'd', 'e', 'f']);
              const flip = useFlipRows(items, { itemSelector: '.draft-paper-rail-item', keyAttribute: 'data-flip-key',
                leaderSelector: '[aria-current="location"]', followerSelector: '.draft-paper-rail-current' });
              window.__move = (from, to) => { flip.arm(); setItems((list) => { const next = [...list]; const [x] = next.splice(from, 1); next.splice(to, 0, x); return next; }); };
              return h('div', { style: { position: 'relative', width: 280 } },
                h('div', { className: 'draft-paper-rail-current', style: { position: 'absolute', left: 0, right: 0, height: 40, transform: 'translateY(' + items.indexOf('b') * 40 + 'px)' } }),
                h('ul', { ref: flip.containerRef, style: { listStyle: 'none', margin: 0, padding: 0, position: 'relative' } },
                  items.map((id) => h('li', { key: id, className: 'draft-paper-rail-item', 'data-flip-key': id, 'aria-current': id === 'b' ? 'location' : undefined, style: { height: 40 } }, id))));
            }
            createRoot(document.getElementById('root')).render(h(Rail));
          </script>`))
        })
      },
    }],
  })
  await vite.listen()
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/site-transitions-rail`)
    await page.locator('[data-flip-key="f"]').waitFor()
    await page.waitForTimeout(300)
    const travelMs = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--motion-travel')))
    const frames = await page.evaluate(() => new Promise((resolve) => {
      const out = []
      const t0 = performance.now()
      const snap = () => {
        const b = document.querySelector('[data-flip-key="b"]').getBoundingClientRect().top
        const plate = document.querySelector('.draft-paper-rail-current').getBoundingClientRect().top
        out.push({ t: performance.now() - t0, b, plate })
        if (performance.now() - t0 < 600) requestAnimationFrame(snap)
        else resolve(out)
      }
      window.__move(1, 5)
      requestAnimationFrame(snap)
    }))
    // b 原来是第二行：页面 8px 边距 + 一行 40px。
    const from = 48
    const series = frames.map(f => f.b)
    let step = 0
    for (let i = 1; i < series.length; i += 1) step = Math.max(step, Math.abs(series[i] - series[i - 1]))
    const total = Math.abs(series.at(-1) - series[0])
    const settled = frames.find((f, i) => frames.slice(i).every(g => Math.abs(g.b - frames.at(-1).b) < 0.5))?.t ?? Infinity
    check('草稿卷左栏重排：挪动的行从原处起步、连续走（最快一帧 ≤ 全程 40%）', Math.abs(series[0] - from) < 2 && total > 100 && step <= total * 0.4,
      `start ${series[0].toFixed(1)} (from ${from}), step ${step.toFixed(1)} of ${total.toFixed(1)}`)
    check('草稿卷左栏重排：在「移动」档的时长内落定', Number.isFinite(travelMs) && settled <= travelMs + 60, `settled ${Math.round(settled)}ms, --motion-travel ${travelMs}ms`)
    check('草稿卷左栏重排：当前格底板每一帧跟着那一行', frames.every(f => Math.abs(f.plate - f.b) < 1), frames.slice(0, 5).map(f => `${f.b.toFixed(0)}/${f.plate.toFixed(0)}`).join(' '))
    await page.close()

    // 17. 折叠块收着时用 hidden="until-found"：内容在页面里但不占地方；页内查找搜中（这里用文字片段链接，
    // 和 Ctrl+F 走同一条 beforematch）时直接展开、不演。只 Chromium（Safari 26.2 起才有，这里不量）。
    const base = `http://127.0.0.1:${vite.httpServer.address().port}/site-transitions-fold`
    const foldPage = await browser.newPage({ viewport: { width: 800, height: 600 } })
    await foldPage.goto(base)
    await foldPage.locator('.eqb-fold-summary').waitFor()
    await foldPage.waitForTimeout(200)
    const closed = await foldPage.evaluate(() => {
      const fold = document.querySelector('.eqb-fold')
      return { hidden: fold.getAttribute('hidden'), height: fold.getBoundingClientRect().height, text: fold.textContent.includes('quietharbour'),
        expanded: document.querySelector('.eqb-fold-summary').getAttribute('aria-expanded') }
    })
    check('折叠块收着：内容在页面里、hidden=until-found、不占地方', closed.hidden === 'until-found' && closed.height === 0 && closed.text && closed.expanded === 'false', JSON.stringify(closed))
    await foldPage.goto(`${base}#:~:text=quietharbour`)
    await foldPage.locator('.eqb-fold-summary[aria-expanded="true"]').waitFor({ timeout: 3000 }).catch(() => {})
    const found = await foldPage.evaluate(() => {
      const fold = document.querySelector('.eqb-fold')
      return { expanded: document.querySelector('.eqb-fold-summary').getAttribute('aria-expanded'), hidden: fold.getAttribute('hidden'),
        height: Math.round(fold.getBoundingClientRect().height), animating: document.getAnimations().length }
    })
    check('折叠块页内查找：搜中就展开，不演', found.expanded === 'true' && found.hidden === null && found.height > 0 && found.animating === 0, JSON.stringify(found))
    await foldPage.locator('.eqb-fold-summary').click()
    await foldPage.waitForTimeout(900)
    const reclosed = await foldPage.evaluate(() => document.querySelector('.eqb-fold').getAttribute('hidden'))
    check('折叠块页内查找：再收起又回到 until-found', reclosed === 'until-found', String(reclosed))
    await foldPage.close()

    // 19. 共享 Dialog 锁滚动（常显滚动条的浏览器）：开、关时背后的顶栏、正文、浮件每帧 0 位移，滚动条不出现也不消失；
    // 开着时滚轮、翻页键滚不动背后，对话框里自己的长正文照样能滚；关掉后滚动位置不变。
    // WebKit 也跑一遍（Safari 内核上拦截成立；它的无头版没有常显滚动条）。
    // CI 只装 chromium（verify.yml），没装 WebKit 的机器上跳过 WebKit 这一遍（本机和云端装了照跑）。
    for (const engine of ['chromium', 'webkit']) {
    if (engine === 'webkit' && !existsSync(webkit.executablePath())) { console.log('SKIP 对话框锁滚动 webkit：这台机器没装 WebKit'); continue }
    const classic = engine === 'chromium'
      ? await chromium.launch({ headless: true, channel: 'chromium', ignoreDefaultArgs: ['--hide-scrollbars'] })
      : await webkit.launch({ headless: true })
    try {
      for (const [kind, y] of [['short', 0], ['long', 900]]) {
        const dialogPage = await classic.newPage({ viewport: { width: 1470, height: 801 } })
        await dialogPage.goto(`http://127.0.0.1:${vite.httpServer.address().port}/site-transitions-dialog#${kind}`)
        await dialogPage.locator('.probe-main').waitFor()
        await dialogPage.evaluate((y) => scrollTo(0, y), y)
        // 先等版面稳住（WebKit 偶尔第一两帧还没把滚动条那条槽算进去，CI 忙时更明显）：连续 10 帧 html 宽和正文位置都不变。
        await dialogPage.evaluate(() => new Promise((done) => {
          let last = ''
          let same = 0
          const tick = () => {
            const now = document.documentElement.getBoundingClientRect().width + ',' + document.querySelector('.probe-main').getBoundingClientRect().x
            same = now === last ? same + 1 : 0
            last = now
            if (same >= 10) done()
            else requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        }))
        const watch = () => dialogPage.evaluate(() => {
          window.__dlgFrames = []
          const snap = () => {
            const r = (sel) => { const b = document.querySelector(sel).getBoundingClientRect(); return [Math.round(b.x * 10) / 10, Math.round(b.y * 10) / 10] }
            window.__dlgFrames.push({ top: r('.probe-topbar'), main: r('.probe-main'), chip: r('.probe-chip'), sy: scrollY, w: document.documentElement.getBoundingClientRect().width })
            if (window.__dlgFrames.length < 40) requestAnimationFrame(snap)
          }
          requestAnimationFrame(snap)
        })
        const frames = () => dialogPage.evaluate(() => window.__dlgFrames)
        const still = (list) => list.every(f => JSON.stringify(f) === JSON.stringify(list[0]))
        const label = (name) => `对话框锁滚动 ${engine}（${kind === 'short' ? '短页 scrollY 0' : '长页 scrollY 900'}）：${name}`
        await watch()
        await dialogPage.evaluate(() => window.__dialog(true))
        await dialogPage.waitForTimeout(800)
        const opening = await frames()
        check(label('打开时背后每帧不动、滚动条宽不变'), opening.length > 10 && still(opening), JSON.stringify([opening[0], opening.findIndex(f => JSON.stringify(f) !== JSON.stringify(opening[0])), opening.find(f => JSON.stringify(f) !== JSON.stringify(opening[0]))]))
        // 初始焦点落在对话框里的输入框上（输入框自己用这些键）：先挪开焦点，量的是按键拦截本身（审查 Nit）。
        await dialogPage.evaluate(() => document.activeElement?.blur())
        await dialogPage.mouse.move(60, 400)
        await dialogPage.mouse.wheel(0, 600)
        await dialogPage.keyboard.press('PageDown')
        await dialogPage.keyboard.press('End')
        await dialogPage.waitForTimeout(300)
        check(label('开着时滚轮和翻页键滚不动背后'), await dialogPage.evaluate(() => scrollY) === y, String(await dialogPage.evaluate(() => scrollY)))
        const inner = await dialogPage.locator('.eqb-dialog-body').boundingBox()
        await dialogPage.mouse.move(inner.x + inner.width / 2, inner.y + inner.height / 2)
        await dialogPage.mouse.wheel(0, 300)
        await dialogPage.waitForTimeout(300)
        const innerScroll = await dialogPage.evaluate(() => document.querySelector('.eqb-dialog-body').scrollTop)
        check(label('对话框自己的长正文照样能滚，背后不跟着滚'), innerScroll > 0 && await dialogPage.evaluate(() => scrollY) === y, `inner ${innerScroll}`)
        await dialogPage.locator('.probe-dialog-input').fill('')
        await dialogPage.locator('.probe-dialog-input').focus()
        await dialogPage.keyboard.type('x y')
        await dialogPage.keyboard.press('Home')
        await dialogPage.keyboard.type('z')
        check(label('对话框里的输入框照常用空格和 Home'), await dialogPage.locator('.probe-dialog-input').inputValue() === 'zx y', await dialogPage.locator('.probe-dialog-input').inputValue())
        await watch()
        await dialogPage.evaluate(() => window.__dialog(false))
        await dialogPage.waitForTimeout(800)
        const closing = await frames()
        check(label('关上时背后每帧不动、滚动位置回到原处'), closing.length > 10 && still(closing) && closing[0].sy === y && JSON.stringify(closing[0]) === JSON.stringify(opening[0]),
          JSON.stringify([opening[0], closing.find(f => JSON.stringify(f) !== JSON.stringify(opening[0])) ?? closing[0]]))
        if (kind === 'long') {
          // 关上那一下就解锁：退场动画期间程序回位（删题组后回列表的 scrollTo）不被拉回（审查 Must Fix）。
          await dialogPage.evaluate(() => window.__dialog(true))
          await dialogPage.waitForTimeout(400)
          await dialogPage.evaluate((y) => { window.__dialog(false); requestAnimationFrame(() => scrollTo(0, y + 200)) }, y)
          // 先等滚到，再留一会儿看有没有被拉回（忙的机器上 400ms 内可能还没滚）。
          await dialogPage.waitForFunction((to) => scrollY === to, y + 200, { polling: 'raf', timeout: 10_000 }).catch(() => {})
          await dialogPage.waitForTimeout(400)
          check(label('关上后程序滚动不被拉回'), await dialogPage.evaluate(() => scrollY) === y + 200, String(await dialogPage.evaluate(() => scrollY)))
        }
        await dialogPage.close()
      }
    } finally {
      await classic.close()
    }
    }
  } finally {
    await vite.close()
  }
}

// 18. 常显滚动条（Owner 的 Mac Chrome 设成「始终显示」、Windows 也是）：无头 Chromium 默认藏滚动条，前面的用例都量不到。
// 这里另起一个不藏滚动条的浏览器（1470×801）：页面高度跨过一屏时（首页展开卷行、短页换长页）顶栏、正文、右下角浮件横向一帧都不动；
// 讲评栏开合照样同一帧起步、连续让位。靠 html { scrollbar-gutter: stable }（index.css）。
async function checkClassicScrollbars(origin) {
  const browser = await chromium.launch({ headless: true, channel: 'chromium', ignoreDefaultArgs: ['--hide-scrollbars'] })
  try {
    const ctx = await browser.newContext({ viewport: { width: 1470, height: 801 } })
    const login = await ctx.request.post(`${origin}/api/auth/login`, { data: { username: USERNAME, password: PASSWORD } })
    if (!login.ok()) throw new Error(`login failed: ${login.status()}`)
    const page = await ctx.newPage()
    page.setDefaultTimeout(10_000)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    const label = (name) => `常显滚动条 · ${name}`
    await page.goto(`${origin}/`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(600)
    // 量 html 盒子宽：没有滚动条时 Chrome 的 clientWidth 不扣留出的槽。
    const gutter = await page.evaluate(() => ({ gutter: innerWidth - document.documentElement.getBoundingClientRect().width, overflow: document.documentElement.scrollHeight > innerHeight }))
    check(label('不满一屏时也先留好滚动条的槽'), !gutter.overflow && gutter.gutter > 0, JSON.stringify(gutter))
    // 首页三段的行只跳转、不展开（2026-12-23）；展开卷行在浏览页量。
    await page.goto(`${origin}/?view=browse`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(600)
    const tracks = { topbar: 'header.topbar', stage: '.concierge-stage', chip: '.basket-chip' }
    const xOnly = (run, name) => run.after.every(f => !f.o[name] || !run.base.o[name] || (f.o[name].x === run.base.o[name].x && f.o[name].w === run.base.o[name].w))
    for (const step of ['展开', '收起']) {
      await arm(page, tracks)
      const box = await page.locator('[data-paper-row-key] button.eqb-row-hit').first().boundingBox()
      await page.mouse.click(box.x + 160, box.y + box.height / 2)
      const run = await collect(page, 1300)
      const crossed = await page.evaluate(() => document.documentElement.scrollHeight > innerHeight)
      if (step === '展开') check(label('浏览页展开卷行：页面从不满一屏变成超过一屏'), crossed, await page.evaluate(() => `page ${document.documentElement.scrollHeight}px, window ${innerHeight}px`))
      for (const name of ['topbar', 'stage', 'chip']) {
        check(label(`浏览页${step}卷行：${name} 横向每一帧不动`), xOnly(run, name), describe(run, name))
      }
      await page.waitForTimeout(300)
    }
    await multiplyPapers(ctx, 10)
    await page.goto(`${origin}/`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(600)
    await arm(page, { topbar: 'header.topbar' })
    await page.locator('.concierge-browse-entry').click()
    let run = await collect(page, 1500)
    const long = await page.evaluate(() => document.documentElement.scrollHeight > innerHeight)
    check(label('短页 → 长页（首页 → 浏览全部）：顶栏横向每一帧不动'), long && xOnly(run, 'topbar'), `long ${long} ${describe(run, 'topbar')}`)

    await page.goto(`${origin}/`, { waitUntil: 'networkidle' })
    await page.locator('[data-home-section="recent"] .eqb-row-hit').first().click()
    await page.locator('.paper-browse-content').waitFor()
    await page.waitForTimeout(1500)
    await arm(page, { sheet: '.paper-browse-zoom', panel: '.paper-browse-lecture-panel' })
    await page.evaluate(() => document.querySelector('.paper-browse-lecture-toggle').click())
    run = await collect(page, 1200)
    const sheetAt = run.after.findIndex(f => f.o.sheet && run.base.o.sheet && f.o.sheet.x !== run.base.o.sheet.x)
    const panelAt = run.after.findIndex(f => f.o.panel && f.o.panel.op > 0)
    check(label('讲评栏打开：纸和讲评栏同一帧起步'), startsTogether(run, sheetAt, panelAt), `sheet 第 ${sheetAt} 帧 ${run.after[sheetAt]?.t}ms, panel 第 ${panelAt} 帧 ${run.after[panelAt]?.t}ms`)
    const xs = [run.base, ...run.after].filter(f => f.o.sheet).map(f => ({ v: f.o.sheet.x, ft: f.ft }))
    const pace = steepestStep(xs)
    check(label('讲评栏打开：纸连续让位（最快一帧 ≤ 全程 15%）'), pace.whole > 8 && pace.smooth, JSON.stringify(pace))
    check(label('没有页面错误'), errors.length === 0, errors.join(' | '))
    await ctx.close()
  } finally {
    await browser.close()
  }
}

async function main() {
  const { dbPath, assets } = seed()
  const distDir = path.join(tempRoot, 'dist')
  const build = spawnSync('node', ['node_modules/vite/bin/vite.js', 'build', '--outDir', distDir, '--emptyOutDir', '--logLevel', 'error'], { cwd: path.join(rootDir, 'app'), stdio: 'inherit' })
  if (build.status !== 0) throw new Error('vite build failed')
  const [apiPort, webPort] = await Promise.all([freePort(), freePort()])
  const origin = `http://127.0.0.1:${webPort}`
  const env = {
    ...process.env, ...checkDataRoots(tempRoot),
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
      let { run, runs, respond, tries } = await quickest(label('首页 → 个人空间'), async () => {
        await fresh('/')
        await arm(page, { topbar: 'header.topbar', main: 'main:not([data-page-shell-placeholder])' })
        await page.getByRole('button', { name: '个人空间' }).first().click()
        const run = await collect(page, 1800)
        return { run, respond: firstResponse(run, 'main') }
      })
      check(label('首页 → 个人空间：顶栏每一帧都在、不动'), runs.every(run => run.after.every(f => sameTopbar(f.o.topbar, run.base.o.topbar))), runs.map(run => describe(run, 'topbar')).join(' || '))
      check(label('首页 → 个人空间：100ms 内有回应'), respond !== null && respond < 100, `first response at ${tries}`)
      check(label('首页 → 个人空间：到了个人空间'), new URL(page.url()).searchParams.get('view') === 'my-space', page.url())
      console.log(`  ${label('首页 → 个人空间')} max frame gap ${run.maxGap}ms`)

      // 2. 个人空间 → 獭獭词典
      await arm(page, { topbar: 'header.topbar' })
      await page.getByRole('button', { name: '獭獭词典' }).first().click()
      run = await collect(page, 1500)
      check(label('个人空间 → 獭獭词典：顶栏每一帧不动'), run.after.every(f => sameTopbar(f.o.topbar, run.base.o.topbar)), describe(run, 'topbar'))

      // 3. 首页 → 整卷（第一次）
      ;({ run, runs, respond, tries } = await quickest(label('首页 → 整卷'), async () => {
        await fresh('/')
        await arm(page, { topbar: 'header.topbar', main: 'main:not([data-page-shell-placeholder])' })
        await page.locator('[data-home-section="recent"] .eqb-row-hit').first().click()
        const run = await collect(page, 2500)
        return { run, respond: firstResponse(run, 'main') }
      }))
      check(label('首页 → 整卷：顶栏每一帧都在，上沿不动'), runs.every(run => run.after.every(f => f.o.topbar && f.o.topbar.y === run.base.o.topbar.y)), runs.map(run => describe(run, 'topbar')).join(' || '))
      check(label('首页 → 整卷：100ms 内有回应'), respond !== null && respond < 100, `first response at ${tries}`)
      // 只查最后有没有出来，不限时长：第一次冷开整卷在忙的 CI 上会超过上面采样的 2.5 秒（12-12、12-21 误红）。
      const paperFrom = Date.now()
      check(label('首页 → 整卷：卷面出来了'), await page.locator('.paper-browse-content').first().waitFor({ timeout: 30_000 }).then(() => true, () => false), `30s 内没有卷面，停在 ${page.url()}`)
      if (Date.now() - paperFrom > 100) console.log(`  ${label('首页 → 整卷')}：采样 2.5 秒后又等了 ${Date.now() - paperFrom}ms`)

      // 手机往下读时顶栏收起、往上一划再出来；收多高靠根上的 --paper-chrome-h，只在手机宽写（BUB-588）。
      if (mode === 'phone') {
        const drag = (by) => page.evaluate(async (by) => {
          const shell = document.querySelector('.paper-browse-shell')
          for (let i = 0; i < 15; i += 1) {
            shell.scrollBy(0, by)
            scrollBy(0, by)
            await new Promise(done => setTimeout(done, 30))
          }
          await new Promise(done => setTimeout(done, 500))
          return {
            height: document.querySelector('.paper-browse-page').style.getPropertyValue('--paper-chrome-h'),
            topbarBottom: Math.round(document.querySelector('header.topbar').getBoundingClientRect().bottom),
          }
        }, by)
        const down = await drag(60)
        const up = await drag(-20)
        check(label('整卷往下读顶栏收起、往上一划又出来'), parseFloat(down.height) > 0 && down.topbarBottom <= 0 && up.topbarBottom > 0, JSON.stringify({ down, up }))
      }

      // 4. 首页 → 浏览全部
      ;({ run, respond, tries } = await quickest(label('首页 → 浏览全部'), async () => {
        await fresh('/')
        await arm(page, { stage: '.concierge-stage', main: 'main.workbench' })
        await page.locator('.concierge-browse-entry').click()
        const run = await collect(page, 1200)
        return { run, respond: Math.min(...['stage', 'main'].map(n => firstResponse(run, n) ?? Infinity)) }
      }))
      check(label('首页 → 浏览全部：100ms 内有回应'), respond < 100, `first change at ${tries}`)

      // 5. 浏览页点筛选胶囊
      await fresh('/?view=browse')
      await arm(page, { row: '.concierge-paper-row', list: '.concierge-list-surface' })
      await page.locator('.concierge-browse-chip').nth(1).click()
      run = await collect(page, 1200)
      check(label('浏览页点筛选：第一张卷行上沿不动'), run.after.every(f => f.o.row && f.o.row.y === run.base.o.row.y), describe(run, 'row'))
      check(label('浏览页点筛选：列表上沿不动'), run.after.every(f => f.o.list && f.o.list.y === run.base.o.list.y), describe(run, 'list'))

      // 5b. 特色分类第二排（BUB-570）：选「模拟」后出现，逐层点开、收起，卷行和列表上沿都不动
      await fresh('/?view=browse')
      await seriesPapers(page)
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForTimeout(600)
      const seriesRow = page.getByRole('group', { name: '特色分类' })
      const chip = (name) => seriesRow.getByRole('button', { name, exact: true })
      const rowCount = () => page.locator('.concierge-paper-row').count()
      check(label('特色分类：没选「模拟」时不出现'), await seriesRow.count() === 0)
      const allMocks = PAPER_SERIES.reduce((n, item) => n + (item.children?.length ?? 1), 0)
      const step = async (name, act, verify) => {
        await arm(page, { row: '.concierge-paper-row', list: '.concierge-list-surface' })
        await act()
        const frames = await collect(page, 500)
        check(label(`特色分类 · ${name}：卷行和列表上沿不动`), ['row', 'list'].every(k => frames.after.every(f => f.o[k] && f.o[k].y === frames.base.o[k].y)), describe(frames, 'row'))
        const dividers = await page.locator('.concierge-browse-chip-divider').evaluateAll(els => els.map(el => { const r = el.getBoundingClientRect(); return [r.width, r.height] }))
        check(label(`特色分类 · ${name}：竖线看得见`), dividers.length > 0 && dividers.every(([w, h]) => w >= 1 && h >= 16), JSON.stringify(dividers))
        check(label(`特色分类 · ${name}：结果对`), await verify(), `${await rowCount()} rows, ${page.url()}`)
      }
      const series = () => new URL(page.url()).searchParams.get('f.series')
      const leafCount = (id) => PAPER_SERIES.find(item => item.id === id).children.length
      await step('选「模拟」', () => page.getByRole('button', { name: '模拟', exact: true }).first().click(),
        async () => await seriesRow.count() === 1 && await chip('大市精选').isVisible() && await chip('康德').isVisible() && await rowCount() === allMocks)
      await step('点开「大市精选」', () => chip('大市精选').click(),
        async () => series() === 'city' && !await chip('康德').isVisible() && await chip('温州').isVisible() && await rowCount() === leafCount('city'))
      await step('点「温州」', () => chip('温州').click(), async () => series() === 'city.wenzhou' && await rowCount() === 1)
      await step('再点「温州」退回大市', () => chip('温州').click(), async () => series() === 'city' && await rowCount() === leafCount('city'))
      await step('再点「大市精选」收起', () => chip('大市精选').click(),
        async () => series() === null && await chip('康德').isVisible() && await chip('温州').count() === 0 && await rowCount() === allMocks)
      await step('点开「名校卷」', () => chip('名校卷').click(), async () => await chip('巴蜀').isVisible() && await rowCount() === leafCount('school'))
      await step('回到「真题」', () => page.getByRole('button', { name: '真题', exact: true }).first().click(),
        async () => series() === null && await seriesRow.count() === 0)
      if (mode === 'desk') {
        // 平板和半屏窗口放不下 11 个城市：那一排横滑，不折行。
        for (const width of [1024, 900, 820]) {
          await page.setViewportSize({ width, height: 900 })
          await page.goto(`${origin}/?view=browse&f.sourceType=mock_exam`, { waitUntil: 'networkidle' })
          await page.waitForTimeout(600)
          await step(`${width} 宽点开「大市精选」`, () => chip('大市精选').click(), async () => series() === 'city' && await rowCount() === leafCount('city'))
          // 右缘淡出 32px 提示还有；滚到头时最后一枚停在淡出之外。
          const edge = await seriesRow.evaluate((el) => {
            const gap = () => el.getBoundingClientRect().right - el.lastElementChild.getBoundingClientRect().right
            const start = gap()
            el.scrollLeft = el.scrollWidth
            return { start, end: gap(), mask: getComputedStyle(el).maskImage }
          })
          check(label(`特色分类 · ${width} 宽：右缘淡出，滚到头最后一枚不被盖住`), edge.start < 0 && edge.end >= 32 && edge.mask.includes('linear-gradient'), JSON.stringify(edge))
        }
        await page.setViewportSize({ width: 1440, height: 900 })
      }
      // 系列的下一层占着月份那一排：链接里带的月份列在列表上方，能去掉。
      await page.goto(`${origin}/?view=browse&f.sourceType=mock_exam&f.series=city&f.month=3`, { waitUntil: 'networkidle' })
      await page.waitForTimeout(600)
      const monthEntry = page.getByRole('button', { name: /^月份：.*移除这个筛选$/ })
      const monthListed = await monthEntry.count() === 1
      if (monthListed) await monthEntry.click()
      await page.waitForTimeout(300)
      check(label('特色分类：没有月份胶囊时，选着的月份看得见、去得掉'), monthListed && !page.url().includes('f.month') && series() === 'city', page.url())
      // 只带 f.series 的链接：第二排看得见；搜索以后这个条件列在结果上方，点一下就去掉。
      await page.goto(`${origin}/?view=browse&f.series=city.wenzhou`, { waitUntil: 'networkidle' })
      await page.waitForTimeout(600)
      check(label('特色分类：只带 f.series 的链接按「模拟」打开'), await chip('温州').getAttribute('aria-pressed') === 'true' && await rowCount() === 1, page.url())
      await page.locator('.concierge-desk form input').first().fill('the')
      await page.keyboard.press('Enter')
      const seriesEntry = page.getByRole('button', { name: '特色分类：大市精选 · 温州，移除这个筛选' })
      await seriesEntry.waitFor({ timeout: 8000 }).catch(() => {})
      const listed = await seriesEntry.count() === 1
      check(label('特色分类：搜索后条件列在结果上方'), listed, page.url())
      // 搜索的筛选面板里，月份能和系列一起选。
      await page.getByRole('button', { name: /^筛选/ }).first().click()
      await page.getByRole('button', { name: /^3月/ }).first().click()
      await page.waitForTimeout(300)
      check(label('特色分类：搜索后还能再选月份'), new URL(page.url()).searchParams.get('f.month') === '3' && series() === 'city.wenzhou', page.url())
      await page.getByRole('button', { name: /^筛选/ }).first().click()
      await seriesEntry.waitFor({ timeout: 8000 }).catch(() => {})
      if (listed) await seriesEntry.click()
      await page.waitForTimeout(300)
      check(label('特色分类：点一下去掉这个条件'), listed && series() === null && await seriesEntry.count() === 0, page.url())

      // 6. 浏览页展开卷行
      await fresh('/?view=browse')
      await arm(page, { row: '.concierge-paper-row' })
      await page.locator('.concierge-paper-row button.eqb-row-hit[aria-expanded]').first().click()
      run = await collect(page, 1200)
      check(label('浏览页展开卷行：被点的行上沿不动'), run.after.every(f => f.o.row && f.o.row.y === run.base.o.row.y), describe(run, 'row'))
      check(label('浏览页展开卷行：页面不自己滚'), run.after.every(f => f.sy === run.base.sy), `scrollY ${run.base.sy} → ${run.after.at(-1)?.sy}`)

      // 7. 连点只算最后一下
      await fresh('/')
      await page.getByRole('button', { name: '个人空间' }).first().click()
      await page.waitForTimeout(60)
      await page.getByRole('button', { name: '獭獭词典' }).first().click()
      await page.waitForTimeout(2500)
      await page.locator('main:not([data-page-shell-placeholder])').first().waitFor({ timeout: 30_000 }).catch(() => {})
      check(label('连点：停在最后点的獭獭词典'), new URL(page.url()).searchParams.get('view') === 'word'
        && await page.locator('main:not([data-page-shell-placeholder])').count() > 0, page.url())

      // 8. 后退回到原来的滚动位置（卷行展开后页面才够长；电脑上演示题库只有一套卷，换矮窗口才滚得动）
      await fresh('/?view=browse')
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
      // 每帧看一次：壳只露面约 300ms，locator.waitFor 的轮询最慢隔 500ms，会错过。
      const shellShown = await page.waitForFunction(() => document.querySelector('main[data-page-shell-placeholder]') !== null, null, { polling: 'raf' }).then(() => true, () => false)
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
        && !document.documentElement.hasAttribute('data-page-veil')),
        await page.evaluate(() => `html 上的属性 ${document.documentElement.getAttributeNames().join(' ')}`))

      // 9b. 浏览 → 整卷（冷开）：壳的等待点消失以后直接是整卷灰块或纸，中间正文没有空帧（最多 1 帧）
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


      // ---- 二期第一批 ----
      await multiplyPapers(ctx, 10)
      const rowHit = (i) => page.locator('[data-paper-row-key] button.eqb-row-hit').nth(i)
      const rowKey = (i) => page.locator('[data-paper-row-key]').nth(i).getAttribute('data-paper-row-key')
      // 按坐标点：Playwright 自己的 click 会先把目标滚进视口，那一下滚动不是产品行为。
      const clickRow = async (i) => {
        const box = await rowHit(i).boundingBox()
        await page.mouse.click(box.x + Math.min(160, box.width / 2), box.y + Math.min(box.height / 2, page.viewportSize().height - box.y - 4))
      }
      await fresh('/?view=browse')
      const [first, second, third] = [await rowKey(0), await rowKey(1), await rowKey(2)]

      // 10. 展开
      await armRows(page)
      await clickRow(1)
      let rows = await collectRows(page, 1300)
      const expandBase = rows.series(second)[0]
      check(label('展开卷行：被点的行每一帧不动'), rows.series(second).every(y => Math.abs(y - expandBase) < 0.5), rows.series(second).slice(0, 8).join(','))
      let steep = rows.steepest(third)
      check(label('展开卷行：下面一行连续走（最快一帧 ≤ 全程 15%）'), steep.total > 8 && steep.smooth, JSON.stringify(steep))
      check(label('展开卷行：内容不压到下一行'), rows.overlaps.length === 0, JSON.stringify(rows.overlaps[0]?.rows.slice(1, 3)))
      check(label('展开卷行：落定后不再动、页面不自己滚'), rows.settledAt !== null && rows.after.every(f => f.sy === rows.base.sy), `settled ${rows.settledAt}ms`)
      const expandSettled = rows.settledAt
      const foldHeight = steep.total

      // 11. 收起
      await page.waitForTimeout(300)
      await armRows(page)
      await clickRow(1)
      rows = await collectRows(page, 1300)
      steep = rows.steepest(third)
      check(label('收起卷行：被点的行每一帧不动'), rows.series(second).every(y => Math.abs(y - expandBase) < 0.5), rows.series(second).slice(0, 8).join(','))
      check(label('收起卷行：下面一行连续走（最快一帧 ≤ 全程 15%）'), steep.total > 8 && steep.smooth, JSON.stringify(steep))
      check(label('收起卷行：收着的内容不压到下一行'), rows.overlaps.length === 0, JSON.stringify(rows.overlaps[0]?.rows.slice(1, 3)))
      check(label('收起卷行：比展开先落定（快一档）'), rows.settledAt !== null && rows.settledAt < expandSettled, `collapse ${rows.settledAt}ms, expand ${expandSettled}ms`)

      // 12. 展开到一半再点
      await page.waitForTimeout(300)
      await armRows(page)
      await clickRow(1)
      await page.waitForTimeout(180)
      // 收回路上折叠块里的内容一帧都不跑到被点那一行的行头上面（量外层被挪着的时候内容在哪）。
      await page.evaluate(() => {
        const row = document.querySelectorAll('[data-paper-row-key]')[1]
        const head = row.querySelector('button.eqb-row-hit')
        const fold = row.querySelector('.eqb-fold')
        window.__midContent = []
        const end = performance.now() + 1000
        const tick = () => {
          const first = fold?.firstElementChild
          if (first && head) window.__midContent.push(first.getBoundingClientRect().top - head.getBoundingClientRect().bottom)
          if (performance.now() < end) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
      await clickRow(1)
      rows = await collectRows(page, 1300)
      const midContent = await page.evaluate(() => window.__midContent)
      check(label('展开到一半再点：收回路上内容不跑到行头上面'), midContent.length > 0 && Math.min(...midContent) >= -1,
        `min content−head ${Math.min(...midContent).toFixed(1)}px over ${midContent.length} frames`)
      const midSeries = rows.series(third)
      const midPace = rows.steepest(third, foldHeight)
      check(label('展开到一半再点：下一行没有一帧跳（≤ 折叠块高 15%）'), midPace.smooth && Math.abs(midSeries.at(-1) - midSeries[0]) < 1,
        `${JSON.stringify(midPace)}, ${midSeries[0]} → ${midSeries.at(-1)}`)
      check(label('展开到一半再点：不压到下一行'), rows.overlaps.length === 0, JSON.stringify(rows.overlaps[0]?.rows.slice(1, 3)))

      // 13. 开着第一行再点第二行（一收一开）：先把第二行滚到视口中间（手机上第一行展开后第二行在屏外），
      // 上面那行收起要同一帧补滚动，被点的行不动；补不够时连续走。
      await page.waitForTimeout(300)
      await clickRow(0)
      await page.waitForTimeout(1200)
      await page.locator('[data-paper-row-key]').nth(1).evaluate((row) => row.scrollIntoView({ block: 'center' }))
      await page.waitForTimeout(300)
      await armRows(page)
      await clickRow(1)
      rows = await collectRows(page, 1300)
      steep = rows.steepest(second)
      check(label('一收一开：被点的行不动或连续走'), steep.smooth, JSON.stringify(steep))
      check(label('一收一开：收起的内容不压到下面的行'), rows.overlaps.length === 0, JSON.stringify(rows.overlaps[0]?.rows.slice(0, 3)))

      // 14. 键盘开合不演
      await fresh('/?view=browse')
      await rowHit(1).focus()
      await armRows(page)
      await page.keyboard.press('Enter')
      rows = await collectRows(page, 600)
      const keyboardMoves = rows.series(third)
      check(label('键盘展开：不走位，一帧到'), keyboardMoves.length > 2 && new Set(keyboardMoves.slice(1)).size === 1, keyboardMoves.slice(0, 6).join(','))
      void first

      // 15. 讲评栏开合（只电脑：≥1440 停靠）
      if (mode === 'desk') {
        const tracks = { sheet: '.paper-browse-zoom', panel: '.paper-browse-lecture-panel', dock: '.paper-browse-group-dock' }
        const movedAt = (run) => run.after.findIndex(f => f.o.sheet && (!run.base.o.sheet || f.o.sheet.x !== run.base.o.sheet.x || f.o.sheet.op !== run.base.o.sheet.op))
        const panelFrom = (run) => run.after.findIndex(f => f.o.panel && f.o.panel.op > 0)
        // 每次都重开卷：讲评数据只在每张卷第一次打开讲评栏时取，合上再开量不到第一次的慢。
        ;({ run, runs, respond, tries } = await quickest(label('讲评栏打开'), async () => {
          await fresh('/')
          await page.setViewportSize({ width: 1470, height: 801 })
          await page.locator('[data-home-section="recent"] .eqb-row-hit').first().click()
          await page.locator('.paper-browse-content').waitFor()
          await page.waitForTimeout(1500)
          const cpu = await mainThreadCpu(page)
          await arm(page, tracks)
          const cpuFrom = await cpu.read()
          await page.locator('button[aria-pressed]', { hasText: '讲评' }).first().click()
          const run = await collect(page, 1200)
          run.cost = Math.round((await cpu.read() - cpuFrom) / cpu.unit * 100) / 100
          return { run, respond: run.after[movedAt(run)]?.t ?? null }
        }))
        // 点「讲评」要重画、重排整卷，空闲时也要 80–100ms（BUB-588 提速后，2026-12-22 在 4 核容器上量），机器一忙照样会过 100ms。
        // 三次都过 100ms 时，要同时满足三条才算是机器忙、不算红：5 帧以内纸就动（实测 3–4 帧；多等定时器或请求会多出帧）、
        // 不到 200ms、CPU 开销的中位数没变大（单次有噪声；实测平时和满载时中位 2.8–3.8，点击时多算 90ms 是 5.5–6.4）。
        const promptly = (run) => { const at = movedAt(run); return at >= 0 && at < 5 && run.after[at].t < 200 }
        const cost = runs.map(run => run.cost).sort((a, b) => a - b)[Math.floor(runs.length / 2)]
        console.log(`  ${label('讲评栏打开')} CPU 开销 ${runs.map(run => run.cost).join('、')}`)
        const toggle = page.locator('button[aria-pressed]', { hasText: '讲评' }).first()
        check(label('讲评栏打开：纸和讲评栏同一帧起步'), runs.every(run => startsTogether(run, movedAt(run), panelFrom(run))),
          runs.map(run => `sheet 第 ${movedAt(run)} 帧 ${run.after[movedAt(run)]?.t}ms, panel 第 ${panelFrom(run)} 帧 ${run.after[panelFrom(run)]?.t}ms`).join(' || '))
        check(label('讲评栏打开：100ms 内有回应'), respond !== null && (respond < 100 || (cost <= 4.5 && runs.some(promptly))), `sheet ${tries}；帧数 ${runs.map(run => movedAt(run) + 1).join('、')}；CPU 开销 ${runs.map(run => run.cost).join('、')}`)
        const paces = runs.map(run => steepestStep([run.base, ...run.after].filter(f => f.o.sheet).map(f => ({ v: f.o.sheet.x, ft: f.ft }))))
        check(label('讲评栏打开：纸连续让位（最快一帧 ≤ 全程 15%）'), paces.every(pace => pace.whole > 8 && pace.smooth), JSON.stringify(paces))
        // 根上的变量一写，整页都要重算样式（约 20ms）；手机顶栏收放用的高度电脑上不写（BUB-588）。
        check(label('讲评栏打开：不写只有手机用的顶栏高度'), await page.evaluate(() => document.querySelector('.paper-browse-page').style.getPropertyValue('--paper-chrome-h')) === '')
        const dockGone = (run) => run.after.find(f => !f.o.dock || f.o.dock.op === 0)?.t ?? null
        check(label('讲评栏打开：题组操作条淡出（不一帧消失）'), runs.every(run => dockGone(run) === null || run.after.some(f => f.o.dock && f.o.dock.op > 0 && f.o.dock.op < 1)), `gone at ${runs.map(dockGone).join('、')}ms`)
        await arm(page, tracks)
        await toggle.click()
        run = await collect(page, 1200)
        const panelLeft = run.after.filter(f => f.o.panel)
        check(label('讲评栏合上：讲评栏和纸一起回去、走完才卸'), panelLeft.length > 3 && run.after.at(-1).o.panel === null
          && (run.after.at(-1).o.sheet?.x ?? 0) !== (run.base.o.sheet?.x ?? 0), `panel frames ${panelLeft.length}`)

        // 卷子中段开、合讲评栏：正在读的那一段纵向一帧都不动、窗口不滚（R6）。顶栏在这页跟着卷面滚走，
        // 用户点「讲评」前得先滚回去；这里直接触发按钮（不让 Playwright 先把按钮滚进视口），量产品自己有没有滚。
        await page.mouse.move(700, 400)
        await page.mouse.wheel(0, 900)
        await page.waitForTimeout(800)
        for (const step of ['打开', '合上']) {
          const reading = await page.evaluate((ms) => new Promise(done => {
            const anchor = [...document.querySelectorAll('.paper-browse-content :is(p, li, td, h2, h3)')].find(e => e.getBoundingClientRect().top > 120)
            const tops = []
            const scrolls = []
            const t0 = performance.now()
            const tick = () => {
              tops.push(anchor.getBoundingClientRect().top)
              scrolls.push(scrollY)
              if (performance.now() - t0 < ms) requestAnimationFrame(tick)
              else done({ drift: Math.max(...tops) - Math.min(...tops), scrolled: Math.max(...scrolls) - Math.min(...scrolls), start: scrolls[0] })
            }
            requestAnimationFrame(tick)
            document.querySelector('.paper-browse-lecture-toggle').click()
          }), 1000)
          check(label(`卷子中段${step}讲评栏：正在读的那段纵向不动、不滚`), reading.start > 300 && reading.drift <= 1 && reading.scrolled === 0, JSON.stringify(reading))
          await page.waitForTimeout(400)
        }

        // 讲评栏换题（BUB-522 跟进，Owner 2026-12-17「点题比较跳」）：点卷面上的另一道题，100ms 内讲评栏有回应（不再等 500ms 双击窗口）；
        // 讲解区走共享 ContentSwap：旧内容的替身淡出、新内容淡入，不一帧硬切；落定后替身卸掉。
        await page.locator('.paper-browse-lecture-toggle').click()
        await page.waitForTimeout(900)
        const stems = page.locator('.paper-browse-content .ps-question-stem-button')
        await stems.nth(0).evaluate(el => el.scrollIntoView({ block: 'center' }))
        await page.waitForTimeout(600)
        await stems.nth(0).click({ position: { x: 4, y: 4 } })
        await page.waitForTimeout(900)
        const { run: swap, tries: swapTries, respond: ghostAt } = await quickest(label('讲评栏换题'), async (i) => {
        // 每次都换到一道没看过的题。
        const run = await stems.nth(i + 1).evaluate((stem, ms) => new Promise(done => {
          const frames = []
          let clickedAt = 0
          const t0 = performance.now()
          const tick = () => {
            const live = document.querySelector('.paper-browse-lecture-panel .eqb-content-swap__live')
            const ghost = document.querySelector('.paper-browse-lecture-panel .eqb-content-swap__ghost')
            frames.push({ t: Math.round(performance.now() - clickedAt), live: live ? Number(getComputedStyle(live).opacity) : null, ghost: ghost ? Number(getComputedStyle(ghost).opacity) : null })
            if (performance.now() - t0 < ms) requestAnimationFrame(tick)
            else done(frames)
          }
          requestAnimationFrame(() => {
            clickedAt = performance.now()
            const r = stem.getBoundingClientRect()
            const at = { bubbles: true, clientX: r.left + 4, clientY: r.top + 4, button: 0, pointerType: 'mouse' }
            stem.dispatchEvent(new PointerEvent('pointerdown', at))
            stem.dispatchEvent(new PointerEvent('pointerup', at))
            stem.dispatchEvent(new MouseEvent('click', { ...at, detail: 1 }))
            tick()
          })
        }), 900)
        return { run, respond: run.find(f => f.ghost !== null)?.t ?? null }
        })
        check(label('讲评栏换题：100ms 内有回应（单击不等双击窗口）'), ghostAt !== null && ghostAt < 100, `ghost at ${swapTries}`)
        check(label('讲评栏换题：旧讲解淡出（不一帧消失）'), swap.some(f => f.ghost !== null && f.ghost > 0.05 && f.ghost < 0.95), JSON.stringify(swap.slice(0, 8)))
        check(label('讲评栏换题：新讲解淡入（不一帧硬切）'), swap.some(f => f.live !== null && f.live > 0.05 && f.live < 0.95), JSON.stringify(swap.slice(0, 8)))
        check(label('讲评栏换题：落定后替身卸掉、新讲解不透明'), swap.at(-1).ghost === null && swap.at(-1).live === 1, JSON.stringify(swap.at(-1)))
        // 上面正好量了两次时已停在第 3 题，先换开，下面第一下才真的换题。
        if (swapTries.split('、').length === 2) { await stems.nth(1).click({ position: { x: 4, y: 4 } }); await page.waitForTimeout(900) }
        // 连点（演到一半又换）：只落最后一题，替身卸掉，新讲解不透明。
        const burst = await page.evaluate(() => new Promise(done => {
          const all = [...document.querySelectorAll('.paper-browse-content .ps-question-stem-button')]
          const tap = (stem) => {
            const r = stem.getBoundingClientRect()
            const at = { bubbles: true, clientX: r.left + 4, clientY: r.top + 4, button: 0, pointerType: 'mouse' }
            stem.dispatchEvent(new PointerEvent('pointerdown', at))
            stem.dispatchEvent(new PointerEvent('pointerup', at))
            stem.dispatchEvent(new MouseEvent('click', { ...at, detail: 1 }))
          }
          // 两下隔 60ms、点在离得远的两道题上：闸门不当双击，第二下照样换题。
          tap(all[2])
          setTimeout(() => tap(all[0]), 60)
          setTimeout(() => {
            const live = document.querySelector('.paper-browse-lecture-panel .eqb-content-swap__live')
            done({
              ghosts: document.querySelectorAll('.eqb-content-swap__ghost').length,
              live: live ? Number(getComputedStyle(live).opacity) : null,
              active: all[0].closest('.ps-question')?.classList.contains('ps-question--active') ?? null,
            })
          }, 1000)
        }))
        check(label('讲评栏连点换题：只落最后一题、替身卸掉、新讲解不透明'), burst.ghosts === 0 && burst.live === 1 && burst.active === true, JSON.stringify(burst))
      }
      check(label('没有页面错误'), errors.length === 0, errors.join(' | '))
      await ctx.close()
    }
    await checkDraftRail(browser)
    await checkClassicScrollbars(origin)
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
