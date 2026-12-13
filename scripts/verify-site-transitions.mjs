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
// 18. 常显滚动条（不藏滚动条的 Chromium 1470×801）：先留好槽；首页展开收起卷行、首页 → 浏览全部时顶栏/正文/右下浮件横向不动；讲评栏同步。
// 19. 共享 Dialog 锁滚动（常显滚动条）：短页/长页开关对话框，背后每帧不动、滚轮翻页键滚不动背后、对话框正文能滚、关后位置不变。
// 30. 草稿卷换缩放档（BUB-508，常显滚动条 1470×801，A4/A3；减少动态效果；手机 390 双击）：第一帧起步、最快一帧 ≤ 全程 15%、单调；
//     定点每帧 ≤ 1px；落定后不动、落定画面和 300ms 后逐像素相同；视图条/页轨/操作带/两边面板/底部标签每帧不动；来回滚动回原处；
//     连点 + 落最后一档；半路滚轮马上落定；键盘一帧到；新露出的页随纸淡入。只跑这组：SITE_TRANSITIONS_ONLY=draft-zoom。
// 帧间隔只打印不判（CI 机器忙闲不定）；4× 降速下的帧长在交付记录里手测。
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { rebuildGroupOwnershipFixture } from './lib/groupOwnershipFixture.mjs'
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
    const snap = () => {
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


// ---- 二期：卷行逐帧。每一帧记下每张卷行的上沿、每个折叠块露出来的下沿（外层的下沿减去 clip-path 裁掉的部分）。----
async function armRows(page) {
  await page.evaluate(() => {
    const P = (window.__rowProbe = { frames: [], inputAt: null, stop: false })
    for (const type of ['pointerdown', 'keydown']) {
      addEventListener(type, () => { if (P.inputAt == null) P.inputAt = performance.now() }, { capture: true, once: true })
    }
    const snap = () => {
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
      P.frames.push({ t: performance.now(), sy: scrollY, rows })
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
  // 最快一帧占全程的比例（全程不到 8px 的不算）。
  const steepest = (key) => {
    const s = series(key)
    const total = Math.abs(s.at(-1) - s[0])
    let step = 0
    for (let i = 1; i < s.length; i += 1) step = Math.max(step, Math.abs(s[i] - s[i - 1]))
    return { total, step, share: total < 8 ? 0 : step / total }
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
    const tracks = { topbar: 'header.topbar', stage: '.concierge-stage', chip: '.basket-chip' }
    const xOnly = (run, name) => run.after.every(f => !f.o[name] || !run.base.o[name] || (f.o[name].x === run.base.o[name].x && f.o[name].w === run.base.o[name].w))
    for (const step of ['展开', '收起']) {
      await arm(page, tracks)
      const box = await page.locator('[data-paper-row-key] button.eqb-row-hit').first().boundingBox()
      await page.mouse.click(box.x + 160, box.y + box.height / 2)
      const run = await collect(page, 1300)
      const crossed = await page.evaluate(() => document.documentElement.scrollHeight > innerHeight)
      if (step === '展开') check(label('首页展开卷行：页面从不满一屏变成超过一屏'), crossed)
      for (const name of ['topbar', 'stage', 'chip']) {
        check(label(`首页${step}卷行：${name} 横向每一帧不动`), xOnly(run, name), describe(run, name))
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
    await page.locator('.concierge-open-paper').first().click()
    await page.locator('.paper-browse-content').waitFor()
    await page.waitForTimeout(1500)
    await arm(page, { sheet: '.paper-browse-zoom', panel: '.paper-browse-lecture-panel' })
    await page.evaluate(() => document.querySelector('.paper-browse-lecture-toggle').click())
    run = await collect(page, 1200)
    const sheetAt = run.after.find(f => f.o.sheet && run.base.o.sheet && f.o.sheet.x !== run.base.o.sheet.x)?.t ?? null
    const panelAt = run.after.find(f => f.o.panel && f.o.panel.op > 0)?.t ?? null
    check(label('讲评栏打开：纸和讲评栏同一帧起步'), sheetAt !== null && panelAt !== null && Math.abs(sheetAt - panelAt) <= 20, `sheet ${sheetAt}ms, panel ${panelAt}ms`)
    const xs = run.after.map(f => f.o.sheet?.x).filter(v => v !== undefined)
    let stepMax = 0
    for (let i = 1; i < xs.length; i += 1) stepMax = Math.max(stepMax, Math.abs(xs[i] - xs[i - 1]))
    const total = Math.abs(xs.at(-1) - run.base.o.sheet.x)
    check(label('讲评栏打开：纸连续让位（最快一帧 ≤ 全程 15%）'), total > 8 && stepMax <= total * 0.15, `step ${stepMax} of ${total}`)
    check(label('没有页面错误'), errors.length === 0, errors.join(' | '))
    await ctx.close()
  } finally {
    await browser.close()
  }
}

// 30. 草稿卷换缩放档（BUB-508「让草稿卷换缩放档不跳」）：真 React 草稿卷 + 合成接口（和 verify-draft-form-flip 一样的搭法），
// 6 页卷面。不藏滚动条的 Chromium 1470×801（Owner 的窗口）、A4 和 A3 各一遍，再加手机 390 双击和减少动态效果。
// 每一帧（rAF）记纸（预览 iframe）的框、定点（屏幕上纵 1/3、纸栏横中间那一点下面的卷面内容）、视图条/页轨/操作带/两边面板。
async function checkDraftZoom() {
  const { createServer: createVite } = await import('../app/node_modules/vite/dist/node/index.js')
  const vite = await createVite({
    root: path.join(rootDir, 'app'), logLevel: 'error', server: { port: 0, host: '127.0.0.1' },
    plugins: [{
      name: 'site-transitions-draft-zoom', enforce: 'pre',
      configureServer(server) {
        server.middlewares.use('/site-transitions-draft-zoom', async (req, res, next) => {
          if (req.url.includes('?')) return next()
          res.setHeader('content-type', 'text/html')
          res.end(await server.transformIndexHtml('/site-transitions-draft-zoom', `<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module">
            import React from 'react';
            import { createRoot } from 'react-dom/client';
            import '/src/index.css';
            import '/src/App.css';
            import { DraftPaperWorkbench } from '/src/features/draft-paper/DraftPaperWorkbench.tsx';
            history.replaceState(null, '', location.pathname + '?surface=print');
            createRoot(document.getElementById('root')).render(React.createElement(DraftPaperWorkbench, {
              draftPaperId: 'Z', onBackToWorkbench() {}, shellNav: { user: null, onLogout() {} }, questionGroupById: new Map() }));
          </script>`))
        })
      },
    }],
  })
  await vite.listen()
  const url = `http://127.0.0.1:${vite.httpServer.address().port}/site-transitions-draft-zoom`
  const browser = await chromium.launch({ headless: true, channel: 'chromium', ignoreDefaultArgs: ['--hide-scrollbars'] })
  const shown = 'iframe[title="草稿卷 A4 预览"]'
  const open = async ({ form = 'a4', phone = false, reduced = false }) => {
    const ctx = await browser.newContext(phone
      ? { viewport: { width: 390, height: 664 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, reducedMotion: reduced ? 'reduce' : 'no-preference' }
      : { viewport: { width: 1470, height: 801 }, reducedMotion: reduced ? 'reduce' : 'no-preference' })
    const page = await ctx.newPage()
    page.setDefaultTimeout(15_000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    const item = (i) => ({ id: `Z-${i}`, draftPaperId: 'Z', groupId: `group-Z-${i}`, orderIndex: i, pageBreakBefore: false, printReady: true, groupMissing: false,
      questionGroup: { id: `group-Z-${i}`, title: `Group Z ${i}`, groupType: 'reading', questionCount: 1 } })
    const draft = { id: 'Z', title: 'Draft Z', items: Array.from({ length: 12 }, (_, i) => item(i + 1)), itemCount: 12, totalQuestions: 12, printForm: form, printHtml: '', studentLabel: null }
    const html = () => {
      const ids = draft.items.map((i) => i.groupId)
      const pages = []
      for (let i = 0; i < ids.length; i += 2) pages.push(ids.slice(i, i + 2))
      return `<!DOCTYPE html><html><head><style>.question-group{font:16px/1.5 serif;color:#222}</style></head><body><div class="pages">${pages.map((g, p) => `
        <div class="preview-page" style="width:794px;height:1123px;padding-top:60px;box-sizing:border-box">
          ${g.map((id) => `<section class="question-group" data-group-id="${id}" style="height:420px;margin:0 72px 40px"><b>${id} · p${p + 1}</b> ${'The quick brown fox jumps over the lazy dog. '.repeat(22)}</section>`).join('')}
        </div>`).join('')}</div></body></html>`
    }
    await page.route('**/api/**', async (route) => {
      const request = route.request()
      const pathname = new URL(request.url()).pathname
      const method = request.method()
      const json = (value) => route.fulfill({ json: value })
      if (method === 'PATCH' && pathname === '/api/draft-papers/Z') {
        const body = request.postDataJSON()
        if (body.printForm) draft.printForm = body.printForm
        return json({ draftPaper: structuredClone(draft) })
      }
      if (method !== 'GET') return route.fulfill({ status: 500, json: { error: `unexpected ${method} ${pathname}` } })
      if (pathname === '/api/draft-papers') return json({ draftPapers: [draft] })
      if (pathname.endsWith('/pagination')) return json({ paginatedHtml: html(), pageCount: 6, pageBreakSuggestions: [] })
      return json({ draftPaper: structuredClone(draft) })
    })
    await page.goto(url)
    await page.frameLocator(shown).locator('[data-group-id="group-Z-2"]').waitFor()
    await page.waitForTimeout(1200)
    if (phone) {
      await page.evaluate(() => [...document.querySelectorAll('[role="tab"]')].find((b) => b.textContent.includes('卷面'))?.click())
      await page.waitForTimeout(800)
    }
    return { page, ctx, errors }
  }
  // 量一次换档：动作前装 rAF 采样器，定点记成卷面里的坐标（iframe 自己的 px），每帧换回屏幕坐标看偏了多少。
  const measure = async (page, action, ms = 1000, focus = null) => {
    await page.evaluate(({ sel, focus }) => {
      const frame = () => document.querySelector(sel)
      const f = frame()
      const box = f.getBoundingClientRect()
      const unit = box.width / f.offsetWidth
      const col = document.querySelector('.draft-paper-col').getBoundingClientRect()
      const fx = focus?.x ?? (Math.max(col.left, 0) + Math.min(col.right, innerWidth)) / 2
      const fy = focus?.y ?? Math.max(12 + 44 + 24, Math.round(innerHeight / 3))
      const z = (window.__zoomProbe = { frames: [], stop: false, fx, fy, nx: (fx - box.left) / unit, ny: (fy - box.top) / unit, t0: performance.now() })
      const r = (q) => { const el = document.querySelector(q); if (!el) return null; const b = el.getBoundingClientRect(); return [b.x, b.y, b.width, b.height] }
      const snap = () => {
        if (z.stop) return
        const g = frame()
        const b = g.getBoundingClientRect()
        const u = b.width / g.offsetWidth
        z.frames.push({ t: performance.now() - z.t0, sy: scrollY, sh: document.documentElement.scrollHeight,
          current: document.querySelector('.draft-page-rail-face.is-current')?.textContent ?? null,
          pageText: document.querySelector('.eqb-view-dock-page')?.textContent ?? null, frame: [b.left, b.top, b.width, b.height], fp: [b.left + z.nx * u, b.top + z.ny * u],
          travelling: Boolean(document.querySelector('.draft-preview-desk.is-zoom-travelling')),
          opacity: [...g.contentDocument.querySelectorAll('.a3-face, .preview-page:not(.a3-face .preview-page)')].map((e) => e.style.opacity),
          chrome: { dock: r('.eqb-view-dock'), rail: r('.draft-page-rail'), band: r('.draft-band'), tools: r('.draft-object-toolbar'), side: r('.draft-side-panel'), structure: r('.draft-structure-panel'), tabs: r('.eqb-bottom-tabs') } })
        requestAnimationFrame(snap)
      }
      requestAnimationFrame(snap)
    }, { sel: shown, focus })
    await page.waitForTimeout(60)
    const t = await page.evaluate(() => performance.now() - window.__zoomProbe.t0)
    await action()
    await page.waitForTimeout(ms)
    const probe = await page.evaluate(() => { window.__zoomProbe.stop = true; return window.__zoomProbe })
    const before = probe.frames.filter((f) => f.t <= t).at(-1)
    // 动作从脚本发到页面要一点时间：开头和动作前一模一样的帧是还没点下的，不算。
    const same = (f) => f.sy === before.sy && f.sh === before.sh && JSON.stringify(f.frame) === JSON.stringify(before.frame) && f.current === before.current && f.pageText === before.pageText
    const firstChange = probe.frames.findIndex((f) => f.t > t && !same(f))
    const after = probe.frames.filter((f, i) => f.t > t && (firstChange < 0 || i >= firstChange))
    const end = after.at(-1)
    const widths = [before.frame[2], ...after.map((f) => f.frame[2])]
    const total = Math.abs(end.frame[2] - before.frame[2])
    let step = 0
    let monotonic = true
    for (let i = 1; i < widths.length; i += 1) {
      const d = widths[i] - widths[i - 1]
      step = Math.max(step, Math.abs(d))
      if (Math.abs(d) > 0.05 && Math.sign(d) !== Math.sign(end.frame[2] - before.frame[2])) monotonic = false
    }
    const moved = after.find((f) => JSON.stringify(f.frame) !== JSON.stringify(before.frame))
    // 起步：动作后第一帧画的是起点（走位进度 0），之后每帧都在走；看第一次挪动离动作多久。
    const firstMs = moved ? Math.round(moved.t - t) : Infinity
    const lastMove = after.findLastIndex((f, i) => i > 0 && JSON.stringify(f.frame) !== JSON.stringify(after[i - 1].frame))
    const landed = after.slice(Math.max(lastMove, 0))
    const still = landed.every((f) => f.frame.every((v, i) => Math.abs(v - end.frame[i]) < 0.01) && f.sy === end.sy)
    const deviation = Math.max(...after.map((f) => Math.hypot(f.fp[0] - probe.fx, f.fp[1] - probe.fy)))
    const chrome = {}
    for (const key of Object.keys(before.chrome)) {
      let m = 0
      for (const f of after) if (before.chrome[key] && f.chrome[key]) m = Math.max(m, ...f.chrome[key].map((v, i) => Math.abs(v - before.chrome[key][i])))
      chrome[key] = Math.round(m * 100) / 100
    }
    // 工具条横着挪的最快一帧占它全程的比例（A3 纸中线要挪时用）；没挪是 null。
    const toolsX = [before, ...after].map((f) => f.chrome.tools?.[0]).filter((v) => v !== undefined)
    const toolsTotal = toolsX.length ? Math.abs(toolsX.at(-1) - toolsX[0]) : 0
    let toolsMax = 0
    for (let i = 1; i < toolsX.length; i += 1) toolsMax = Math.max(toolsMax, Math.abs(toolsX[i] - toolsX[i - 1]))
    const toolsStep = toolsTotal > 0.5 ? toolsMax / toolsTotal : null
    return { toolsStep, before, after, end, total, stepShare: total ? step / total : 0, monotonic, firstMs, moves: after.filter((f, i) => JSON.stringify(f.frame) !== JSON.stringify((after[i - 1] ?? before).frame)).length,
      still, landedMs: lastMove >= 0 ? Math.round(after[lastMove].t - t) : 0, deviation, chrome, ms: Math.round(after.at(-1).t - landed[0].t) }
  }
  const button = (page, name) => page.evaluate((name) => [...document.querySelectorAll('.eqb-view-dock button')]
    .find((b) => b.textContent.trim() === name || b.getAttribute('aria-label')?.startsWith(name)).click(), name)
  // 落定以后才知道的东西从点下那帧就是终值：文档可滚高度（滚动条滑块只变一次）、页轨的当前面、视图条「第 n 页」。
  const finalFromStart = (m) => m.after.every((f) => f.sh === m.end.sh && f.current === m.end.current && f.pageText === m.end.pageText)
  const finalBrief = (m) => JSON.stringify([...new Set(m.after.map((f) => `${f.sh}|${f.current}|${f.pageText}`))].slice(0, 4))
  const chromeStill = (m, except = []) => Object.entries(m.chrome).every(([key, v]) => except.includes(key) || v <= 0.5)
  const brief = (m) => JSON.stringify({ first: m.firstMs, moves: m.moves, step: Math.round(m.stepShare * 100), monotonic: m.monotonic, dev: Math.round(m.deviation * 100) / 100, still: m.still, landed: m.landedMs, chrome: m.chrome, sy: [m.before.sy, m.end.sy] })
  try {
    for (const form of ['a4', 'a3']) {
      const { page, ctx, errors } = await open({ form })
      const label = (name) => `草稿卷换缩放档 ${form.toUpperCase()}（常显滚动条 1470×801）：${name}`
      await page.evaluate(() => scrollTo(0, 1500))
      await page.waitForTimeout(400)
      // 选中一组：操作带里那条工具（看得见的那条，不是外层带子）也要每帧不动（Fable 12-13 第一轮：A4 第一帧横跳 120–200px）。
      await page.evaluate((sel) => document.querySelector(sel).contentDocument.querySelector('[data-group-id="group-Z-4"]').click(), shown)
      await page.waitForTimeout(600)
      check(label('选中一组，操作带出现工具条'), await page.locator('.draft-object-toolbar').count() === 1)
      for (const [from, to] of [['适合页宽', '整页'], ['整页', '适合页宽'], ['适合页宽', '放大'], ['放大', '适合页宽']]) {
        const m = await measure(page, () => button(page, to))
        const name = `${from} → ${to === '放大' ? '+' : to}`
        check(label(`${name} 100ms 内起步、连续走（最快一帧 ≤ 全程 15%）、单调`), m.firstMs <= 100 && m.moves >= 8 && m.stepShare <= 0.15 && m.monotonic, brief(m))
        check(label(`${name} 定点每一帧偏差 ≤ 1px`), m.deviation <= 1, brief(m))
        check(label(`${name} 落定后不再动（≥ 300ms）`), m.still && m.ms >= 300, brief(m))
        check(label(`${name} 视图条、页轨、操作带（含工具条）、两边面板每一帧不动`), chromeStill(m), brief(m))
        check(label(`${name} 文档高度、页轨当前面、视图条页码从点下那帧就是落定值`), finalFromStart(m), finalBrief(m))
        check(label(`${name} 走大位移档（≥ 450ms 才落定）`), m.landedMs >= 450, brief(m))
        // A4 六页：适合页宽时屏幕上一两页，整页时多露出来的页随纸淡入（A3 三面这里本来就都看得见，不量）。
        if (to === '整页' && from === '适合页宽' && form === 'a4') {
          const faded = m.after.some((f) => f.opacity.some((o) => o !== '' && Number(o) < 1)) && m.end.opacity.every((o) => o === '')
          check(label(`${name} 新露出来的页随纸淡入，落定后不留透明度`), faded, JSON.stringify(m.after.slice(0, 3).map((f) => f.opacity)))
        }
      }
      // 来回一次（适合页宽 → 整页 → 适合页宽），没滚过：滚动回到出发处 ≤ 1px。
      const start = await page.evaluate(() => scrollY)
      await button(page, '整页')
      await page.waitForTimeout(900)
      await button(page, '适合页宽')
      await page.waitForTimeout(900)
      check(label('来回一次滚动回到出发处 ≤ 1px'), Math.abs(await page.evaluate(() => scrollY) - start) <= 1, `${start} → ${await page.evaluate(() => scrollY)}`)
      // 连点三下 +：落在最后一档，落定后不动、定点不丢。
      const zoomOf = () => page.evaluate(() => document.querySelector('.eqb-view-dock button[aria-label^="放大"]').getAttribute('aria-label'))
      const labels = []
      const triple = await measure(page, async () => {
        for (let i = 0; i < 3; i += 1) {
          if (i) await page.waitForTimeout(120)
          await button(page, '放大')
          labels.push(await zoomOf())
        }
      }, 1400)
      const zoomLabel = await zoomOf()
      check(label('连点三下 + 落在最后一档、连续走、落定不动'), new Set(labels).size === 3 && zoomLabel === labels[2] && triple.monotonic && triple.still && triple.deviation <= 1 && chromeStill(triple), `${labels.join(' / ')} → ${zoomLabel} ${brief(triple)}`)
      // 走到一半滚轮：走位马上收尾（落到终点），滚动交还给人。
      const wheel = await measure(page, async () => {
        await button(page, '适合页宽')
        await page.waitForTimeout(150)
        await page.mouse.move(700, 400)
        await page.mouse.wheel(0, 40)
      }, 900)
      const stopAt = wheel.after.findIndex((f) => f.t > wheel.after[0].t + 150 && !f.travelling)
      check(label('走到一半滚轮：马上落到终点、不再走'), stopAt >= 0 && wheel.after[stopAt].t - wheel.after[0].t < 300 && wheel.end.sy !== wheel.before.sy, brief(wheel))
      // 键盘 + −：直接到，一帧。
      const key = await measure(page, () => page.keyboard.press('Equal'), 700)
      check(label('键盘 + 直接到（一帧）、定点不丢'), key.moves === 1 && key.deviation <= 1, brief(key))
      await page.keyboard.press('Minus')
      await page.waitForTimeout(400)
      if (form === 'a3') {
        // 纸比纸栏宽（横着能滚）→ 适合页宽：纸栏外原来看不见的那截纸不冒出来盖住页轨，操作带不跳。
        await button(page, '放大')
        await page.waitForTimeout(900)
        const wide = await measure(page, () => button(page, '适合页宽'))
        check(label('纸比纸栏宽 → 适合页宽：页轨、操作带每一帧不动，定点不丢'), chromeStill(wide) && wide.deviation <= 1 && wide.still, brief(wide))
      }
      // 页面顶上（刚打开草稿卷就换档，最常见的起点）：操作带、页轨还没吸顶，滚动纠正会带着它们挪 → 不滚，以纸的上边为定点。
      await page.evaluate(() => scrollTo(0, 0))
      await page.waitForTimeout(400)
      // A3 这里每一对都跨「纸比纸栏宽」⇄「不宽」（is-wide）：纸栏横滚和走位起点要对上，第一帧不横跳。
      for (const to of ['整页', '100%', '整页', '放大', '适合页宽', '100%', '适合页宽']) {
        const m = await measure(page, () => button(page, to))
        const topStill = m.after.every((f) => Math.abs(f.frame[1] - m.before.frame[1]) < 0.5 && f.sy === m.before.sy)
        // A3 纸中线真要挪时（纸比纸栏宽 ⇄ 不宽），工具条横着跟纸同一段走位过去（Fable 12-13 允许），只要求连续。
        const shifts = (form === 'a3' && m.toolsStep !== null) ? m.toolsStep <= 0.15 : m.chrome.tools <= 0.5
        check(label(`页面顶上换到「${to}」：不滚、纸的上边每帧不动、纸以外每帧不动、连续走完`), topStill && chromeStill(m, ['tools']) && shifts && m.monotonic && m.still, `${brief(m)} toolsStep ${m.toolsStep} ${JSON.stringify([m.before.chrome.tools, ...m.after.filter((f, i) => i % 6 === 0).map((f) => f.chrome.tools)])}`)
      }
      // 页面底部（滚到底）：缩小、放大、来回。纸变矮时滚动落在落定范围里，视图条、页轨不挪；走位期间文档高度就是落定的高度。
      await page.evaluate(() => scrollTo(0, 1e6))
      await page.waitForTimeout(400)
      const bottomStart = await page.evaluate(() => scrollY)
      for (const to of ['整页', '适合页宽', '放大', '适合页宽']) {
        const m = await measure(page, () => button(page, to))
        check(label(`页面底部换到「${to}」：纸以外每帧不动、文档高度和页码从点下那帧就是落定值、连续走完、落定不动`),
          chromeStill(m, ['tools']) && finalFromStart(m) && m.monotonic && m.still && m.stepShare <= 0.15, `${brief(m)} ${finalBrief(m)}`)
      }
      check(label('页面底部来回（整页、放大各一次）滚动回到出发处 ≤ 1px'), Math.abs(await page.evaluate(() => scrollY) - bottomStart) <= 1, `${bottomStart} → ${await page.evaluate(() => scrollY)}`)
      await page.evaluate(() => scrollTo(0, 1500))
      await page.waitForTimeout(400)
      // 落定以后 80ms 和 500ms 的整屏画面一样（纸是终态，不是半路换上来的）。选中框落定后按 --motion-state 淡回（Fable 允许），遮掉。
      await page.evaluate(() => document.activeElement?.blur())
      await button(page, '整页')
      await page.waitForFunction(() => !document.querySelector('.draft-preview-desk.is-zoom-travelling'), null, { polling: 'raf' })
      const mask = [page.locator('.draft-selection-ring')]
      await page.waitForTimeout(80)
      const a = await page.screenshot({ mask })
      await page.waitForTimeout(420)
      const b = await page.screenshot({ mask })
      check(label('落定后 80ms 和 500ms 的整屏画面逐像素相同'), a.equals(b))
      await button(page, '适合页宽')
      await page.waitForTimeout(900)
      check(label('没有页面错误'), errors.length === 0, errors.join(' | '))
      await ctx.close()
    }
    {
      // 减少动态效果：一帧到，定点不丢。
      const { page, ctx } = await open({ reduced: true })
      await page.evaluate(() => scrollTo(0, 1500))
      await page.waitForTimeout(400)
      const m = await measure(page, () => button(page, '整页'), 600)
      check('草稿卷换缩放档（减少动态效果）：一帧到、定点不丢、视图条不动', m.moves === 1 && m.deviation <= 1 && chromeStill(m), brief(m))
      await ctx.close()
    }
    {
      // 手机 390：双击放大、再双击回来都走位，以双击处为定点；底部标签不动。双指缩放是跟手，不演（这里不量）。
      const { page, ctx, errors } = await open({ phone: true })
      await page.evaluate(() => scrollTo(0, 600))
      await page.waitForTimeout(400)
      const tap = async () => { await page.touchscreen.tap(195, 300); await page.waitForTimeout(80); await page.touchscreen.tap(195, 300) }
      for (const step of ['放大', '回来']) {
        const m = await measure(page, tap, 1100, { x: 195, y: 300 })
        check(`草稿卷换缩放档（手机 390）：双击${step}连续走、定点 ≤ 1px、底部标签不动`, m.moves >= 8 && m.monotonic && m.stepShare <= 0.15 && m.deviation <= 1 && m.still && chromeStill(m), brief(m))
      }
      check('草稿卷换缩放档（手机 390）：没有页面错误', errors.length === 0, errors.join(' | '))
      await ctx.close()
    }
  } finally {
    await browser.close()
    await vite.close()
  }
}

async function main() {
  // 只跑草稿卷换缩放档这一组（本地改缩放时用）：SITE_TRANSITIONS_ONLY=draft-zoom。
  if (process.env.SITE_TRANSITIONS_ONLY === 'draft-zoom') return checkDraftZoom()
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
      check(label('展开卷行：下面一行连续走（最快一帧 ≤ 全程 15%）'), steep.total > 8 && steep.share <= 0.15, JSON.stringify(steep))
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
      check(label('收起卷行：下面一行连续走（最快一帧 ≤ 全程 15%）'), steep.total > 8 && steep.share <= 0.15, JSON.stringify(steep))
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
      let midStep = 0
      for (let i = 1; i < midSeries.length; i += 1) midStep = Math.max(midStep, Math.abs(midSeries[i] - midSeries[i - 1]))
      check(label('展开到一半再点：下一行没有一帧跳（≤ 折叠块高 15%）'), midStep <= foldHeight * 0.15 && Math.abs(midSeries.at(-1) - midSeries[0]) < 1,
        `max step ${midStep.toFixed(1)} of ${foldHeight.toFixed(0)}, ${midSeries[0]} → ${midSeries.at(-1)}`)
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
      check(label('一收一开：被点的行不动或连续走'), steep.share <= 0.15, JSON.stringify(steep))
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
        await page.setViewportSize({ width: 1470, height: 801 })
        await fresh('/')
        await page.locator('.concierge-open-paper').first().click()
        await page.locator('.paper-browse-content').waitFor()
        await page.waitForTimeout(1500)
        const toggle = page.locator('button[aria-pressed]', { hasText: '讲评' }).first()
        const tracks = { sheet: '.paper-browse-zoom', panel: '.paper-browse-lecture-panel', dock: '.paper-browse-group-dock' }
        await arm(page, tracks)
        await toggle.click()
        run = await collect(page, 1200)
        const moved = (name) => run.after.find(f => f.o[name] && (!run.base.o[name] || f.o[name].x !== run.base.o[name].x || f.o[name].op !== run.base.o[name].op))?.t ?? null
        const sheetAt = moved('sheet')
        const panelAt = run.after.find(f => f.o.panel && f.o.panel.op > 0)?.t ?? null
        check(label('讲评栏打开：纸和讲评栏同一帧起步'), sheetAt !== null && panelAt !== null && Math.abs(sheetAt - panelAt) <= 20, `sheet ${sheetAt}ms, panel ${panelAt}ms`)
        check(label('讲评栏打开：100ms 内有回应'), sheetAt !== null && sheetAt < 100, `sheet ${sheetAt}ms`)
        const sheetX = run.after.map(f => f.o.sheet?.x).filter(v => v !== undefined)
        let sheetStep = 0
        for (let i = 1; i < sheetX.length; i += 1) sheetStep = Math.max(sheetStep, Math.abs(sheetX[i] - sheetX[i - 1]))
        const sheetTotal = Math.abs(sheetX.at(-1) - (run.base.o.sheet?.x ?? sheetX[0]))
        check(label('讲评栏打开：纸连续让位（最快一帧 ≤ 全程 15%）'), sheetTotal > 8 && sheetStep <= sheetTotal * 0.15, `step ${sheetStep} of ${sheetTotal}`)
        const dockGone = run.after.find(f => !f.o.dock || f.o.dock.op === 0)?.t ?? null
        check(label('讲评栏打开：题组操作条淡出（不一帧消失）'), dockGone === null || run.after.some(f => f.o.dock && f.o.dock.op > 0 && f.o.dock.op < 1), `gone at ${dockGone}ms`)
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
      }
      check(label('没有页面错误'), errors.length === 0, errors.join(' | '))
      await ctx.close()
    }
    await checkDraftRail(browser)
    await checkClassicScrollbars(origin)
    await checkDraftZoom()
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
