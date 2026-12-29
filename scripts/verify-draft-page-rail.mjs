#!/usr/bin/env node
// verify-resource: browser-render
// BUB-376 第 4/5 步：72px 页缩略栏；草稿卷第二轮（Owner 2026-12-10）起「目录」浮层换成可钉住的 248 结构栏（SidePanel）。真 React DOM、真服务调用，API 是合成的，
// 卷面走 A4 打印面（iframe），和 verify-draft-workbench-motion 同一种搭法：7 组、三组一页，共 3 页。
//
// 查的事：
//  1. 页轨：一页一个缩略图（A4 标「1」「2」「3」），每组在它那页上一块；第一页是「正在看」。
//  2. 点缩略图下半截：选中那一面最下面的组（卷面上选中框、页轨上那一块 data-state=selected），「正在看」跟到那一面。
//  3. 键盘在缩略图上按 Enter：滚到那一面、选中它的第一组。
//  4. 悬停缩略图：提示里只写字，列出这一面的组。
//  5. 卷面上按 /：结构栏直接打开（不带动效，宽屏钉住、缩略栏让位），焦点在筛选框；不再按面分段（没有「第 1 页」头），
//     每行尾写页码；行里有一小段辨认信息（话题，没有就用开头几个词）；当前选中的行 aria-current。
//  6. 筛选：只剩对得上的行、写「清空筛选后可拖动」；Enter 跳到第一条（选中；钉住的栏留着）。
//  7. 对不上时写「没有对得上的题组。」；Esc 先清空（栏还开着），再按 Esc 收起、焦点回「结构」按钮，滚动位置不丢。
//  9. 点了缩略图（卷面滚过去、5 秒里还会校正位置）以后，鼠标停在纸上往下滚：页面不被拽回去（滚轮事件进的是 iframe，
//     父窗口听不到；Owner 2026-12-06 上手「阻尼重、框跟不上」）。
//  8. 筛选框按 ↓ 进列表，↓ 到下一行；Alt+↓ 把这一行挪下一格（顺序变）；Delete 移出这一行，焦点留在结构栏里。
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
    name: 'draft-page-rail', enforce: 'pre',
    configureServer(vite) {
      vite.middlewares.use('/draft-page-rail-test', async (req, res, next) => {
        if (req.url.includes('?')) return next()
        res.setHeader('content-type', 'text/html')
        res.end(await vite.transformIndexHtml('/draft-page-rail-test', `<div id="root"></div><script type="module">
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
const url = `http://127.0.0.1:${server.httpServer.address().port}/draft-page-rail-test`
const item = (n) => ({ id: `A-${n}`, draftPaperId: 'A', groupId: `group-A-${n}`, orderIndex: n, pageBreakBefore: false,
  printReady: true, groupMissing: false,
  questionGroup: { id: `group-A-${n}`, title: `Group A ${n}`, groupType: 'reading', questionCount: 1 } })

let passed = 0
let failed = 0
function check(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) }
  else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}

const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
page.setDefaultTimeout(8000)
page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
const errors = []
page.on('pageerror', e => errors.push(e.message))
const consoleErrors = []
page.on('console', m => { if (m.type() === 'error' && /same key|unique "key"/.test(m.text())) consoleErrors.push(m.text().slice(0, 160)) })
const draft = { id: 'A', title: 'Draft A', items: [1, 2, 3, 4, 5, 6, 7].map(item), itemCount: 7, totalQuestions: 7,
  printForm: 'a4', printHtml: '', studentLabel: null }
const writes = []
let restoreSeq = 10
let saveDelay = 0
let failNextPagination = false
let paginations = 0
// 三组一页，每组 300 高。
function paginatedHtml() {
  const groups = draft.items.map(i => i.groupId)
  const pages = []
  for (let i = 0; i < groups.length; i += 3) pages.push(groups.slice(i, i + 3))
  return `<html><body style="margin:0;background:#eee">${pages.map(ids => `
    <div class="preview-page" style="width:794px;height:1123px;background:#fff;margin:0 0 24px;padding-top:30px;box-sizing:border-box">
      ${ids.map(id => `<section class="question-group" data-group-id="${id}" style="height:300px;margin:0 60px 24px">${id}<p>Opening words of ${id.replace(/-/g, ' ')} passage.</p></section>`).join('')}
    </div>`).join('')}</body></html>`
}
const delay = () => (saveDelay ? new Promise(resolve => setTimeout(resolve, saveDelay)) : null)
await page.route('**/api/**', async route => {
  const request = route.request(), pathname = new URL(request.url()).pathname, method = request.method()
  const json = value => route.fulfill({ json: value })
  if (method === 'DELETE') {
    writes.push({ method, pathname })
    await delay()
    const removed = draft.items.find(i => i.id === pathname.split('/').at(-1))
    draft.items = draft.items.filter(i => i.id !== removed.id).map((entry, index) => ({ ...entry, orderIndex: index + 1 }))
    return json({ draftPaper: structuredClone(draft), removed: { itemId: removed.id, groupId: removed.groupId,
      orderIndex: removed.orderIndex, pageBreakBefore: removed.pageBreakBefore } })
  }
  if (method === 'POST' && pathname.endsWith('/restore')) {
    const body = request.postDataJSON()
    writes.push({ method, pathname, body })
    await delay()
    const n = Number(body.groupId.split('-').at(-1))
    draft.items.splice(body.orderIndex - 1, 0, { ...item(n), id: `A-r${restoreSeq++}`, groupId: body.groupId })
    draft.items = draft.items.map((entry, index) => ({ ...entry, orderIndex: index + 1 }))
    return json({ draftPaper: structuredClone(draft) })
  }
  if (method === 'PATCH' && pathname === '/api/draft-papers/A') {
    const body = request.postDataJSON()
    writes.push({ method, pathname, body })
    await delay()
    if (body.items) {
      draft.items = body.items.map((entry, index) => ({ ...draft.items.find(i => i.id === entry.id), pageBreakBefore: entry.pageBreakBefore, orderIndex: index + 1 }))
    }
    return json({ draftPaper: structuredClone(draft) })
  }
  if (method !== 'GET') return route.fulfill({ status: 500, json: { error: `unexpected ${method} ${pathname}` } })
  if (pathname === '/api/draft-papers') return json({ draftPapers: [draft] })
  if (pathname.endsWith('/pagination')) {
    paginations += 1
    if (failNextPagination) {
      failNextPagination = false
      return route.fulfill({ status: 500, json: { error: 'Synthetic pagination failure' } })
    }
    return json({ paginatedHtml: paginatedHtml(), pageCount: Math.ceil(draft.items.length / 3), pageBreakSuggestions: [] })
  }
  return json({ draftPaper: structuredClone(draft) })
})

const shown = 'iframe[title="草稿卷 A4 预览"]'
const settle = (ms = 350) => page.waitForTimeout(ms)
// 结构栏钉住时缩略栏让位不在页面上，顺序从结构栏的行读。
const order = () => page.evaluate(() => {
  const rail = document.querySelector('.draft-page-rail')
  if (rail) return (rail.dataset.draftOrder ?? '').split(' ').filter(Boolean)
  return [...document.querySelectorAll('.draft-structure-panel .draft-toc-row')].map(r => r.dataset.draftGroupId)
})
const dockPage = () => page.evaluate(() => document.querySelector('.eqb-view-dock-page')?.textContent?.replace(/\s+/g, ' ').trim() ?? null)
const selected = () => page.evaluate(() => [...new Set([...document.querySelectorAll('.draft-selection-ring[data-state="selected"]')].map(r => r.dataset.ringGroupId))])
const railSelected = () => page.evaluate(() => [...new Set([...document.querySelectorAll('.draft-page-rail-block[data-state="selected"]')].map(b => b.dataset.railGroupId))])
const currentFace = () => page.evaluate(() => document.querySelector('.draft-page-rail-face.is-current .draft-page-rail-label')?.textContent ?? null)
const tocOpen = () => page.evaluate(() => Boolean(document.querySelector('.draft-structure-panel[data-visible="true"]')))
const focusInfo = () => page.evaluate(() => {
  const el = document.activeElement
  return { cls: el?.className ?? '', row: el?.closest('.draft-toc-row')?.dataset.draftGroupId ?? null, inToc: Boolean(el?.closest('.draft-structure-panel')) }
})
const ready = async () => {
  await page.waitForFunction(() => document.querySelectorAll('iframe[title="草稿卷 A4 预览"]').length === 1
    && (document.querySelectorAll('.draft-page-rail-face').length > 0 || document.querySelectorAll('.draft-structure-panel .draft-toc-row').length > 0) && !document.querySelector('.eqb-object-toolbar[data-busy]'))
  await settle(150)
}

try {
  await page.goto(url)
  await page.waitForSelector(shown)
  await ready()

  // 1. 页轨
  const faces = await page.evaluate(() => [...document.querySelectorAll('.draft-page-rail-face')].map(f => ({
    label: f.querySelector('.draft-page-rail-label')?.textContent ?? '',
    blocks: [...f.querySelectorAll('.draft-page-rail-block')].map(b => b.dataset.railGroupId),
  })))
  check('one thumbnail per A4 page, labelled 1 2 3', JSON.stringify(faces.map(f => f.label)) === '["1","2","3"]', JSON.stringify(faces))
  check('each group is a block on its own page', JSON.stringify(faces.map(f => f.blocks.length)) === '[3,3,1]' && faces[1].blocks.at(-1) === 'group-A-6', JSON.stringify(faces))
  check('page 1 is the current face at start', (await currentFace()) === '1', String(await currentFace()))

  // 2. 点缩略图下半截
  const thumb2 = page.locator('.draft-page-rail-face').nth(1).locator('.draft-page-rail-thumb')
  const box2 = await thumb2.boundingBox()
  await page.mouse.click(box2.x + box2.width / 2, box2.y + box2.height * 0.78)
  await page.waitForFunction(() => document.querySelector('.draft-selection-ring[data-state="selected"]')?.dataset.ringGroupId === 'group-A-6')
  await settle(450)
  check('clicking low on page 2 selects its lowest group on the paper', JSON.stringify(await selected()) === '["group-A-6"]', JSON.stringify(await selected()))
  check('the rail block of the selected group turns selected', JSON.stringify(await railSelected()) === '["group-A-6"]', JSON.stringify(await railSelected()))
  check('the current face follows to page 2', (await currentFace()) === '2', String(await currentFace()))

  // 9. 点了缩略图以后在纸上滚
  {
    const startY = await page.evaluate(() => scrollY)
    await page.mouse.move(900, 500)
    const ys = []
    for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, 80); await page.waitForTimeout(60); ys.push(await page.evaluate(() => Math.round(scrollY))) }
    await settle(900)
    ys.push(await page.evaluate(() => Math.round(scrollY)))
    const yanked = ys.some((y, i) => i > 0 && y < ys[i - 1] - 4)
    check('after a thumbnail jump, scrolling over the paper is not pulled back', !yanked && ys.at(-1) > startY, JSON.stringify({ startY, ys }))
    await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), startY)
    await settle(200)
  }

  // 3. 键盘 Enter
  await page.locator('.draft-page-rail-face').nth(2).locator('.draft-page-rail-thumb').focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.draft-selection-ring[data-state="selected"]')?.dataset.ringGroupId === 'group-A-7')
  await settle(450)
  check('Enter on page 3 thumbnail selects its first group', JSON.stringify(await selected()) === '["group-A-7"]', JSON.stringify(await selected()))
  check('the current face follows to page 3', (await currentFace()) === '3', String(await currentFace()))

  // 4. 悬停提示
  await page.locator('.draft-page-rail-face').nth(0).locator('.draft-page-rail-thumb').hover()
  await page.waitForSelector('.eqb-tooltip .draft-page-rail-tip', { timeout: 3000 }).catch(() => null)
  const tip = await page.evaluate(() => {
    const t = document.querySelector('.eqb-tooltip')
    return t ? { text: t.textContent, groups: [...t.querySelectorAll('[data-tip-group-id]')].map(s => s.dataset.tipGroupId), buttons: t.querySelectorAll('button, a, input').length } : null
  })
  // 七组都是没有字母的阅读、同名「阅读」：提示也要一组一行（同名不吞行）。
  check('hovering a thumbnail shows a text-only tip listing that page\'s groups, one line each even with the same name',
    Boolean(tip) && tip.text.includes('第 1 页') && JSON.stringify(tip.groups) === '["group-A-1","group-A-2","group-A-3"]' && tip.buttons === 0, JSON.stringify(tip))
  await page.mouse.move(700, 300)

  // 5. / 打开结构栏
  await page.frameLocator(shown).locator('body').click({ position: { x: 5, y: 5 } })
  await settle(150)
  await page.keyboard.press('/')
  await page.waitForSelector('.draft-structure-panel .draft-toc-row')
  await settle(60)
  check('/ on the paper opens the structure panel, pinned beside the paper', await tocOpen() && await page.locator('.draft-structure-panel[data-mode="dock"]').count() === 1 && await page.locator('.draft-page-rail').count() === 0)
  const f5 = await focusInfo()
  check('focus lands in the filter box', f5.cls.includes('eqb-search-input') && f5.inToc, JSON.stringify(f5))
  const headings = await page.locator('.draft-structure-panel .draft-toc-heading').count()
  const pages = await page.locator('.draft-structure-panel .draft-toc-pages').allTextContents()
  check('no 第 n 页 headings; each row ends with its page', headings === 0 && JSON.stringify(pages) === '["1 页","1 页","1 页","2 页","2 页","2 页","3 页"]', JSON.stringify({ headings, pages }))
  const hints = await page.locator('.draft-structure-panel .draft-toc-row-hint').allTextContents()
  check('each row carries a short hint (topic or lead words)', hints.length === 7 && hints.every(h => h.trim().length > 0), JSON.stringify(hints))
  const rows = await page.locator('.draft-toc-row').count()
  check('the panel lists every group', rows === 7, String(rows))

  // 6. 筛选 + Enter
  await page.keyboard.type('Group A 5')
  await settle(120)
  const filtered = await page.evaluate(() => [...document.querySelectorAll('.draft-toc-row')].map(r => r.dataset.draftGroupId))
  check('filtering leaves only the matching row', JSON.stringify(filtered) === '["group-A-5"]', JSON.stringify(filtered))
  check('while filtering, the panel says drag needs a clear filter', (await page.locator('.draft-structure-panel').textContent()).includes('清空筛选后可拖动'))
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.draft-selection-ring[data-state="selected"]')?.dataset.ringGroupId === 'group-A-5')
  await settle(450)
  check('Enter jumps to the first match and selects it', JSON.stringify(await selected()) === '["group-A-5"]', JSON.stringify(await selected()))
  check('Enter keeps the pinned panel open', await tocOpen())
  check('the view dock now says page 2', (await dockPage())?.includes('2 / 3') === true, String(await dockPage()))

  // 7. 对不上 + Esc 两段
  await page.locator('.draft-structure-panel .eqb-search-input').focus()
  await settle(100)
  const current = await page.evaluate(() => document.querySelector('.draft-toc-row-main[aria-current="true"]')?.closest('.draft-toc-row')?.dataset.draftGroupId ?? null)
  check('the selected group\'s row is marked current', current === 'group-A-5', String(current))
  await page.keyboard.type('zzz')
  await settle(120)
  check('no match says 没有对得上的题组。', (await page.locator('.draft-structure-panel').textContent()).includes('没有对得上的题组。'))
  await page.keyboard.press('Escape')
  await settle(120)
  const q7 = await page.locator('.draft-structure-panel .eqb-search-input').inputValue().catch(() => null)
  check('first Esc clears the filter and keeps the panel open', (await tocOpen()) && q7 === '', JSON.stringify({ q7 }))
  const yBeforeClose = await page.evaluate(() => Math.round(scrollY))
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.draft-structure-panel'))
  await settle(400)
  check('closing the pinned panel keeps the reading position (the grid does not collapse for a frame)', Math.abs(await page.evaluate(() => Math.round(scrollY)) - yBeforeClose) < 4, String(yBeforeClose))
  await settle(60)
  const f7 = await focusInfo()
  check('second Esc closes and returns focus to the 结构 button', f7.cls.includes('draft-page-rail-structure'), JSON.stringify(f7))
  check('with the panel closed the page rail is back and page 2 is current', (await currentFace()) === '2', String(await currentFace()))

  // 8. ↓ 进列表、Alt+↓ 挪、Delete 移出
  await page.keyboard.press('/')
  await page.waitForSelector('.draft-structure-panel .draft-toc-row')
  await settle(60)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  const f8 = await focusInfo()
  check('↓ from the filter enters the list, ↓ again goes to the next row', f8.cls.includes('draft-toc-row-main') && f8.row === 'group-A-2', JSON.stringify(f8))
  await page.keyboard.press('Alt+ArrowDown')
  await page.waitForFunction(() => [...document.querySelectorAll('.draft-structure-panel .draft-toc-row')].map(r => r.dataset.draftGroupId).join(' ').startsWith('group-A-1 group-A-3 group-A-2'))
  check('Alt+↓ moves the focused row down one place', (await order()).slice(0, 3).join(' ') === 'group-A-1 group-A-3 group-A-2', (await order()).join(' '))
  await ready()
  if (!(await tocOpen())) { await page.keyboard.press('/'); await page.waitForSelector('.draft-structure-panel .draft-toc-row'); await settle(60) }
  const rowMain = page.locator('.draft-toc-row[data-draft-group-id="group-A-2"] .draft-toc-row-main')
  await rowMain.focus()
  await page.keyboard.press('Delete')
  await page.waitForFunction(() => ![...document.querySelectorAll('.draft-structure-panel .draft-toc-row')].some(r => r.dataset.draftGroupId === 'group-A-2'))
  await settle(150)
  check('Delete on a row removes that group', !(await order()).includes('group-A-2'), (await order()).join(' '))
  const f8b = await focusInfo()
  check('after Delete, focus stays in the structure panel', f8b.inToc, JSON.stringify(f8b))
  check('no page errors or React key warnings', errors.length === 0 && consoleErrors.length === 0, [...errors, ...consoleErrors].join(' | '))
} catch (error) {
  failed += 1
  console.error(`FAIL scenario threw: ${error?.stack ?? error}`)
} finally {
  await browser.close()
  await server.close()
}

console.log(`\nDraft page rail verify: ${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
