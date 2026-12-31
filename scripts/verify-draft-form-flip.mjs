#!/usr/bin/env node
// verify-resource: browser-render
// BUB-496 草稿卷 A4 ⇄ A3「原页归位」（Owner 2026-12-12 真机定稿「好了已经」）。真 React DOM、合成的 API，
// 和 verify-draft-workbench-motion 同一种搭法；卷面走 A4 打印面，A3 拼版是前端真的 applyA3Imposition。
//
// 教训（Owner 12-12 真机录屏）：只量 .preview-page 的几何量不出「走到一半终点冒出一整块 A3 白底」。
// 所以第一条断言看真截图像素：走位放慢到 1600ms，中段每张 2 倍屏截图里，桌面区域中所有页（和跟着页走的中缝白边
// .eqb-flip-seam）当前位置以外的像素都不能比桌面亮（白底、白边）。另外逐帧（rAF）查：没有一帧屏幕上一张不透明的页都没有（空一下），半透明的页
// 不和任何页叠（重影）。中缝（Owner 12-12）：宽灰缝在走位里连续收窄成对折线，落定那一帧就是终态——落定那一刻的
// 真截图和 500ms 后的中缝区域逐像素相同；对折纸自己的白底和对折线留到下一次滚动/点击才换上。
//
// 场景：
//  1. 进页面就是 A3，A3→A4、再 A4→A3（Owner 的真实起点，来回）。
//  2. 连切：A4 后隔 0.3 秒再点 A3（上一次走位还没落定）。
//  3. 三页同屏：A4 滚到两页交界在屏幕中间，再换 A3。
//  落定后投影和面签按 --motion-state 回来；中缝不动，下一次滚动时才换成纸自己的白底和对折线。
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { chromium } from '../app/node_modules/playwright/index.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  root: path.join(root, 'app'),
  logLevel: 'error',
  server: { port: 0, host: '127.0.0.1' },
  plugins: [{
    name: 'draft-form-flip', enforce: 'pre',
    configureServer(vite) {
      vite.middlewares.use('/draft-form-flip-test', async (req, res, next) => {
        if (req.url.includes('?')) return next()
        res.setHeader('content-type', 'text/html')
        res.end(await vite.transformIndexHtml('/draft-form-flip-test', `<div id="root"></div><script type="module">
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import '/src/index.css';
          import '/src/App.css';
          import { DraftPaperWorkbench } from '/src/features/draft-paper/DraftPaperWorkbench.tsx';
          history.replaceState(null, '', location.pathname + '?surface=print');
          createRoot(document.getElementById('root')).render(React.createElement(DraftPaperWorkbench, {
            draftPaperId: 'A', onBackToWorkbench() {}, shellNav: {user: null, onLogout() {}},
            questionGroupById: new Map()
          }));
        </script>`))
      })
    },
  }],
})
await server.listen()
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
const url = `http://127.0.0.1:${server.httpServer.address().port}/draft-form-flip-test`
const item = (n) => ({ id: `A-${n}`, draftPaperId: 'A', groupId: `group-A-${n}`, orderIndex: n, pageBreakBefore: false,
  printReady: true, groupMissing: false,
  questionGroup: { id: `group-A-${n}`, title: `Group A ${n}`, groupType: 'reading', questionCount: 1 } })

let passed = 0
let failed = 0
function check(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) }
  else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}

const page = await browser.newPage({ viewport: { width: 1470, height: 801 }, deviceScaleFactor: 2 })
page.setDefaultTimeout(10000)
page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
const errors = []
page.on('pageerror', e => errors.push(e.message))
const draft = { id: 'A', title: 'Draft A', items: Array.from({ length: 12 }, (_, i) => item(i + 1)), itemCount: 12, totalQuestions: 12,
  printForm: 'a3', printHtml: '', studentLabel: null }
// 两组一页、六页。页上有字（不是空白页），页本身是白的，桌面底透明。
function paginatedHtml() {
  const groups = draft.items.map(i => i.groupId)
  const pages = []
  for (let i = 0; i < groups.length; i += 2) pages.push(groups.slice(i, i + 2))
  return `<!DOCTYPE html><html><head><style>.question-group{font:16px/1.5 serif;color:#222}</style></head><body><div class="pages">${pages.map(ids => `
    <div class="preview-page" style="width:794px;height:1123px;padding-top:60px;box-sizing:border-box">
      ${ids.map(id => `<section class="question-group" data-group-id="${id}" style="height:420px;margin:0 72px 40px">${id} ${'Lorem ipsum dolor sit amet. '.repeat(30)}</section>`).join('')}
    </div>`).join('')}</div></body></html>`
}
await page.route('**/api/**', async route => {
  const request = route.request(), pathname = new URL(request.url()).pathname, method = request.method()
  const json = value => route.fulfill({ json: value })
  if (method === 'PATCH' && pathname === '/api/draft-papers/A') {
    const body = request.postDataJSON()
    if (body.printForm) draft.printForm = body.printForm
    return json({ draftPaper: structuredClone(draft) })
  }
  if (method !== 'GET') return route.fulfill({ status: 500, json: { error: `unexpected ${method} ${pathname}` } })
  if (pathname === '/api/draft-papers') return json({ draftPapers: [draft] })
  if (pathname.endsWith('/pagination')) return json({ paginatedHtml: paginatedHtml(), pageCount: 6, pageBreakSuggestions: [] })
  return json({ draftPaper: structuredClone(draft) })
})

const shown = 'iframe[title="草稿卷 A4 预览"]'
const settle = (ms = 350) => page.waitForTimeout(ms)
const radio = (name) => page.getByRole('radio', { name })
const flipping = () => page.evaluate(() => !!document.querySelector('.draft-preview-desk.is-form-flipping'))

// 桌面区域的取样点（每 8 CSS px）：最上面是预览框或它在桌面里的祖先（不是工具条、侧栏、视图条）。
const deskPoints = () => page.evaluate(() => {
  const frame = document.querySelector('iframe[title="草稿卷 A4 预览"]')
  const desk = document.querySelector('.draft-preview-desk')
  const points = []
  for (let y = 4; y < innerHeight; y += 8) for (let x = 4; x < innerWidth; x += 8) {
    const el = document.elementFromPoint(x, y)
    if (el && (el === frame || (desk.contains(el) && el.contains(frame)))) points.push(`${x},${y}`)
  }
  return points
})
// 屏幕上所有看得见的预览框里的页（垫在纸下的备用框、预画的载入框透明度 0.01，不算）。
const pageRects = () => page.evaluate(() => {
  const out = []
  for (const frame of document.querySelectorAll('.draft-a4-sheet iframe')) {
    if (Number(getComputedStyle(frame).opacity) < 0.05) continue
    const box = frame.getBoundingClientRect(), scale = box.width / frame.offsetWidth
    // 页，和跟着页走的中缝白边（只在两半之间；Owner 12-12「大变小要有衔接」）。
    for (const p of frame.contentDocument?.querySelectorAll('.preview-page, .eqb-flip-seam') ?? []) {
      if (Number(getComputedStyle(p).opacity) <= 0.02) continue
      const r = p.getBoundingClientRect()
      out.push([box.left + r.left * scale, box.top + r.top * scale, r.width * scale, r.height * scale])
    }
  }
  return out
})
// 领头那张对折纸两半之间的中缝（屏幕坐标，左右各放 30px，上下取两页在视口里的部分）。
const seamRect = () => page.evaluate(sel => {
  const frame = document.querySelector(sel)
  const box = frame.getBoundingClientRect(), scale = box.width / frame.offsetWidth
  const pages = [...frame.contentDocument.querySelectorAll('.preview-page')]
  const lead = pages.findIndex(p => p.style.zIndex === '3')
  if (lead < 0 || !pages[(lead & ~1) + 1]) return null
  const l = pages[lead & ~1].getBoundingClientRect(), r = pages[(lead & ~1) + 1].getBoundingClientRect()
  if (Math.abs(l.top - r.top) > 2) return null
  const x = box.left + (l.right * scale) - 30, w = (r.left - l.right) * scale + 60
  // 上下各让 2px：纸外投影（落定后按 --motion-state 淡入，Fable 允许）的 1px 浅唇贴着页的下沿，不算中缝。
  const y = Math.max(0, box.top + l.top * scale + 2), bottom = Math.min(innerHeight, box.top + l.bottom * scale - 2)
  return bottom - y > 20 ? { x, y, w, h: bottom - y } : null
}, shown)
// 两张截图在一块区域里逐像素比，返回不同的像素数和最大差。
const samePixels = (a, b, rect) => page.evaluate(async ({ a, b, rect }) => {
  const read = async (b64) => {
    const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob())
    const canvas = new OffscreenCanvas(img.width, img.height)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const k = img.width / innerWidth
    return ctx.getImageData(Math.round(rect.x * k), Math.round(rect.y * k), Math.round(rect.w * k), Math.round(rect.h * k)).data
  }
  const [A, B] = [await read(a), await read(b)]
  let changed = 0, max = 0
  for (let i = 0; i < A.length; i += 4) {
    const d = Math.max(Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]), Math.abs(A[i + 2] - B[i + 2]))
    if (d) changed += 1
    if (d > max) max = d
  }
  return { changed, max }
}, { a: a.toString('base64'), b: b.toString('base64'), rect })
// 中缝（两页之间）里还露着桌面色的列数：落定那一刻应为 0（灰缝已收成对折线）。
const deskColumns = (png, rect, desk) => page.evaluate(async ({ b64, rect, desk }) => {
  const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob())
  const canvas = new OffscreenCanvas(img.width, img.height)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0)
  const k = img.width / innerWidth
  const row = ctx.getImageData(Math.round((rect.x + 30) * k), Math.round((rect.y + rect.h / 2) * k), Math.max(1, Math.round((rect.w - 60) * k)), 1).data
  let count = 0
  for (let i = 0; i < row.length; i += 4) if (Math.abs(row[i] - desk[0]) <= 2 && Math.abs(row[i + 1] - desk[1]) <= 2 && Math.abs(row[i + 2] - desk[2]) <= 2) count += 1
  return count
}, { b64: png.toString('base64'), rect, desk })
// 一张截图里，取样点中不在任何页上（页四周留 14px）的、比桌面亮的点数。
const lightPixels = (png, points, rects, desk) => page.evaluate(async ({ b64, points, rects, desk }) => {
  const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob())
  const canvas = new OffscreenCanvas(img.width, img.height)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0)
  const data = ctx.getImageData(0, 0, img.width, img.height).data
  const k = img.width / innerWidth
  const pad = 14
  const hits = []
  for (const point of points) {
    const [x, y] = point.split(',').map(Number)
    if (rects.some(([l, t, w, h]) => x > l - pad && x < l + w + pad && y > t - pad && y < t + h + pad)) continue
    const i = (Math.round(y * k) * img.width + Math.round(x * k)) * 4
    if ((data[i] + data[i + 1] + data[i + 2]) / 3 - (desk[0] + desk[1] + desk[2]) / 3 > 4) hits.push([x, y, data[i], data[i + 1], data[i + 2]])
  }
  return hits
}, { b64: png.toString('base64'), points, rects, desk })
const deskColor = () => page.evaluate(() => {
  const c = getComputedStyle(document.querySelector('.draft-preview-desk')).backgroundColor.match(/\d+/g).map(Number)
  return c.slice(0, 3)
})

// 逐帧记：没有一张不透明的页在屏幕上（空一下）的帧数；半透明页和别的页叠着的最大面积。
async function startSampler() {
  await page.evaluate(() => {
    const log = { frames: 0, blank: 0, blankAt: null, semi: 0, semiAt: null }
    window.__flipLog = log
    const t0 = performance.now()
    const tick = () => {
      const pages = []
      for (const frame of document.querySelectorAll('.draft-a4-sheet iframe')) {
        const frameOpacity = Number(getComputedStyle(frame).opacity)
        if (frameOpacity < 0.05) continue
        const box = frame.getBoundingClientRect(), scale = box.width / frame.offsetWidth
        for (const p of frame.contentDocument?.querySelectorAll('.preview-page') ?? []) {
          const o = frameOpacity * Number(getComputedStyle(p).opacity)
          if (o <= 0.02) continue
          const r = p.getBoundingClientRect()
          const rect = { l: box.left + r.left * scale, t: box.top + r.top * scale, w: r.width * scale, h: r.height * scale, o }
          if (rect.t + rect.h > 0 && rect.t < innerHeight && rect.l + rect.w > 0 && rect.l < innerWidth) pages.push(rect)
        }
      }
      const t = Math.round(performance.now() - t0)
      if (!pages.some(p => p.o >= 0.98)) { log.blank += 1; log.blankAt ??= t }
      for (let a = 0; a < pages.length; a++) for (let b = a + 1; b < pages.length; b++) {
        const A = pages[a], B = pages[b]
        if (A.o >= 0.98 && B.o >= 0.98) continue
        const ox = Math.min(A.l + A.w, B.l + B.w) - Math.max(A.l, B.l), oy = Math.min(A.t + A.h, B.t + B.h) - Math.max(A.t, B.t)
        if (ox > 1 && oy > 1 && ox * oy > log.semi) { log.semi = Math.round(ox * oy); log.semiAt = t }
      }
      log.frames += 1
      if (performance.now() - t0 < 3500) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}
const samplerResult = async () => { await settle(3600); return page.evaluate(() => window.__flipLog) }

// 点一下纸型，走位期间连拍；返回截到的走位中段张数和最多的亮点。
async function flipAndShoot(label, target) {
  const desk = await deskColor()
  const before = await deskPoints()
  await startSampler()
  await radio(target).click()
  const shots = []
  let sawSeam = false
  let landShot = null
  const t0 = Date.now()
  while (Date.now() - t0 < 2200) {
    const r1 = await pageRects()
    sawSeam ||= await page.evaluate(sel => (document.querySelector(sel)?.contentDocument?.querySelectorAll('.eqb-flip-seam').length ?? 0) > 0, shown)
    const midBefore = await flipping()
    if (!midBefore && sawSeam && !landShot) { landShot = { png: await page.screenshot(), rect: await seamRect() }; continue }
    const png = await page.screenshot()
    const r2 = await pageRects()
    if (midBefore && await flipping()) shots.push({ png, rects: [...r1, ...r2, ...r1.map((a, i) => (r2[i] ? [Math.min(a[0], r2[i][0]), Math.min(a[1], r2[i][1]), Math.max(a[0] + a[2], r2[i][0] + r2[i][2]) - Math.min(a[0], r2[i][0]), Math.max(a[1] + a[3], r2[i][1] + r2[i][3]) - Math.min(a[1], r2[i][1])] : a))] })
  }
  let landDiff = null
  if (landShot?.rect) {
    await settle(500)
    landDiff = { ...await samePixels(landShot.png, await page.screenshot(), landShot.rect), deskColumnsAtLanding: await deskColumns(landShot.png, landShot.rect, desk) }
  }
  const after = new Set(await deskPoints())
  const points = before.filter(p => after.has(p))
  let worst = []
  for (const shot of shots) {
    const hits = await lightPixels(shot.png, points, shot.rects, desk)
    if (hits.length > worst.length) worst = hits
  }
  check(`${label}: took real 2x screenshots mid-flip`, shots.length >= 3, `shots ${shots.length}`)
  // 中缝落定后一个像素都不变（落定那一刻 vs 500ms 后，两半之间 ±30px）。
  // 「缝里不剩桌面色」只对落在 A3 的成立（终态是对折线）；落在 A4 散页时终态本来就是散页之间的灰缝，只要求落定后不变。
  // （BUB-500 全站给根滚动留槽后页面窄 8px，A3→A4 落定那一刻有时量得到一对页，原来的写法就把散页的正常缝当成错。）
  const landsOnA3 = target.startsWith('A3')
  if (landShot?.rect) check(`${label}: the seam is already the fold line when it lands and does not change after`, landDiff?.changed === 0 && (!landsOnA3 || landDiff.deskColumnsAtLanding === 0), JSON.stringify(landDiff))
  check(`${label}: no paper-white pixels on the desk where no page is yet (A3 sheet base, seam)`, worst.length === 0, `${worst.length} light points, e.g. ${JSON.stringify(worst.slice(0, 3))}`)
  if (target === 'A3 对折' || label.startsWith('A3→A4')) check(`${label}: seam margins ride with the pair of halves while they travel`, sawSeam)
  const log = await samplerResult()
  check(`${label}: never a frame without an opaque page on screen`, log.blank === 0, JSON.stringify(log))
  check(`${label}: a semi-transparent page never overlaps another page`, log.semi === 0, JSON.stringify(log))
}

try {
  await page.goto(url)
  await page.frameLocator(shown).locator('[data-group-id="group-A-2"]').waitFor()
  await page.waitForFunction(sel => document.querySelector(sel)?.contentDocument?.querySelector('.a3-imposition-wrap'), shown)
  await page.evaluate(() => document.querySelector('.draft-settings-toggle')?.click())
  await settle(800)
  // 放慢走位，好在中段截几张。
  await page.evaluate(() => document.documentElement.style.setProperty('--motion-travel-large', '1600ms cubic-bezier(0.25, 0, 0.5, 1)'))
  check('starts as A3', await radio('A3 对折').isChecked())

  // 1. 进页面是 A3，来回
  await flipAndShoot('A3→A4 (entered as A3)', 'A4 散页')
  check('…lands on A4', await page.evaluate(sel => !document.querySelector(sel)?.contentDocument?.querySelector('.a3-imposition-wrap'), shown))
  await page.mouse.wheel(0, 1)
  await settle(600)
  await flipAndShoot('A4→A3 (round trip)', 'A3 对折')
  const seamsLanded = await page.evaluate(sel => document.querySelector(sel).contentDocument.querySelectorAll('.eqb-flip-seam').length, shown)
  check('…after landing the seam margins stay until the next scroll or click', seamsLanded > 0, String(seamsLanded))
  await page.mouse.wheel(0, 1)
  await settle(600)
  const chrome = await page.evaluate(sel => {
    const doc = document.querySelector(sel).contentDocument
    return { paper: getComputedStyle(doc.querySelector('.a3-face-paper')).backgroundColor, label: getComputedStyle(doc.querySelector('.a3-face-label')).opacity, fold: getComputedStyle(doc.querySelector('.a3-foldtag')).opacity, seams: doc.querySelectorAll('.eqb-flip-seam').length }
  }, shown)
  check('…after the next scroll the A3 sheet base, fold line and face label are back and the seam margins are gone', chrome.paper === 'rgb(255, 255, 255)' && chrome.label === '1' && chrome.fold === '1' && chrome.seams === 0, JSON.stringify(chrome))

  // 2. 连切 0.3 秒
  await page.mouse.wheel(0, 1)
  await settle(600)
  await startSampler()
  await radio('A4 散页').click()
  await settle(300)
  await radio('A3 对折').click()
  const rapid = await samplerResult()
  check('rapid A4 then A3 after 0.3s: never a blank frame', rapid.blank === 0, JSON.stringify(rapid))
  check('rapid A4 then A3 after 0.3s: no ghosting', rapid.semi === 0, JSON.stringify(rapid))
  check('rapid A4 then A3 after 0.3s: ends on A3', await radio('A3 对折').isChecked()
    && await page.evaluate(sel => !!document.querySelector(sel)?.contentDocument?.querySelector('.a3-imposition-wrap'), shown))

  // 3. 三页同屏：A4 里第 2、3 页交界放在屏幕中间，再换 A3
  await page.mouse.wheel(0, 1)
  await settle(400)
  await radio('A4 散页').click()
  await settle(2500)
  await page.mouse.wheel(0, 1)
  await page.evaluate(sel => {
    const frame = document.querySelector(sel)
    const box = frame.getBoundingClientRect(), scale = box.width / frame.offsetWidth
    const third = frame.contentDocument.querySelectorAll('.preview-page')[2].getBoundingClientRect()
    window.scrollBy(0, box.top + third.top * scale - innerHeight / 2)
  }, shown)
  await settle(800)
  const onScreen = (await pageRects()).filter(([, t, , h]) => t + h > 0 && t < 801).length
  check('three-page case: two A4 pages share the screen before the switch', onScreen >= 2, String(onScreen))
  await flipAndShoot('A4→A3 with a page boundary mid-screen', 'A3 对折')
  check('no page errors', errors.length === 0, errors.join('\n'))
} catch (error) {
  failed += 1
  console.error(`FAIL unexpected error: ${error?.stack ?? error}`)
} finally {
  await browser.close()
  await server.close()
}
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
