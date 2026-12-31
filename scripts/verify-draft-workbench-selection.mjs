#!/usr/bin/env node
// verify-resource: browser-render
// BUB-376 第 2 步「选中一组 + 对象工具条」（Owner 2026-12-06 定稿）。真 React DOM、真服务调用，API 是合成的，
// 卷面走 A4 打印面（iframe），和 verify-draft-optimistic-remove 同一种搭法。
//
// 查的事：
//  1. 打开时没有工具条（操作带只写概况），也没有「建议前置分页」小签；结构栏里不再有「跨页」小字签和「第 n 页」头，
//     跨页的组在行尾写页码范围（草稿卷第二轮，Owner 2026-12-10）。
//  2. 点卷面上的一组：这一组的选中框亮（data-state=selected），其余不亮；只有一条工具条，在卷面上方正中（Owner 2026-12-06
//     上手后从「贴那一页右上角」改来），写出组名，读屏名字带组名；直接摆着换篇、上移、下移、前置分页（开关）、移除、取消选中，
//     不写快捷键提示；选中框左右离内容 12px。
//  3. 悬停另一组：那一组的框是悬停态；跨页的组每一块都有框；选中时每一截都有框，骑线小签只挂第一截。
//  4. 选第一组：「上移」点不了、没有「前置分页」；滚下去工具条停在窗口顶上。
//  5. 点纸上空白处取消选中；再选中后按 Esc 也取消。
//  6. 焦点在卷面里按 Alt+↓：这一组往下挪一格（发出新顺序），仍选中；不带动效（工具条不重新淡入）。
//  7. 按 Delete：移除这一组，选中下一组，「撤销」出来；⌘Z（Ctrl+Z）撤销，被撤回的那一组回到原位并选中。
//  8. Tab 进卷面：第一组拿到焦点就被选中。
//  9. 左栏点一项：卷面上选中那一组。
// 11. 键盘走法：组块 Tab 进它的工具条，再 Tab 到下一组的组块（选中它）；工具条里 Esc 取消选中、焦点回到组块。
// 12. 连删两组后撤销，第一次恢复失败：两组都还能再撤销，重试后都放回。
// 13. 移出一组后再移出一组失败：提示回到第一组，撤销能放回它。
// 10. 连着移出两组：最后一组删完选中上一组；提示写「已移出 2 组」；撤销一次两组都按原位放回。
import assert from 'node:assert/strict'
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
    name: 'draft-workbench-selection', enforce: 'pre',
    configureServer(vite) {
      vite.middlewares.use('/draft-workbench-selection-test', async (req, res, next) => {
        if (req.url.includes('?')) return next()
        res.setHeader('content-type', 'text/html')
        res.end(await vite.transformIndexHtml('/draft-workbench-selection-test', `<div id="root"></div><script type="module">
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
const url = `http://127.0.0.1:${server.httpServer.address().port}/draft-workbench-selection-test`
const TYPES = { 1: 'reading', 2: 'reading', 3: 'cloze', 4: 'grammar_cloze' }
const item = (n, orderIndex = n) => ({ id: `A-${n}`, draftPaperId: 'A', groupId: `group-A-${n}`, orderIndex, pageBreakBefore: false,
  printReady: true, groupMissing: false,
  questionGroup: { id: `group-A-${n}`, title: `Group A ${n}`, groupType: TYPES[n], questionCount: 1 } })

let passed = 0
let failed = 0
function check(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) }
  else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}

const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
page.setDefaultTimeout(8000)
page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
const errors = []
page.on('pageerror', e => errors.push(e.message))
const draft = { id: 'A', title: 'Draft A', items: [1, 2, 3, 4].map(n => item(n)), itemCount: 4, totalQuestions: 4,
  printForm: 'a4', printHtml: '', studentLabel: null }
const writes = []
let restoreSeq = 10
let failNextRestore = false
let failNextDelete = false
// 第 3 组跨两页（paged.js 给两块写同一个 data-group-id）。
function paginatedHtml() {
  const groups = draft.items.map(i => i.groupId)
  const block = (id, height, extra = '') => `<section class="question-group" data-group-id="${id}" style="height:${height}px;margin:0 60px 24px${extra}">${id}</section>`
  const first = groups.slice(0, 3)
  const rest = groups.slice(3)
  return `<html><body style="margin:0;background:#eee">
    <div class="preview-page" style="width:794px;height:1123px;background:#fff;margin:0 0 24px;padding-top:30px;box-sizing:border-box">
      <header class="paper-header" style="text-align:center;margin:0 60px 24px"><h1 style="margin:0;font-size:24px">${draft.title}</h1></header>
      ${first.map((id, i) => block(id, i === 2 ? 420 : 260)).join('')}
    </div>
    <div class="preview-page" style="width:794px;height:1123px;background:#fff;padding-top:30px;box-sizing:border-box">
      ${block(first[2], 120)}${rest.map(id => block(id, 260)).join('')}
    </div></body></html>`
}
await page.route('**/api/**', async route => {
  const request = route.request(), pathname = new URL(request.url()).pathname, method = request.method()
  const json = value => route.fulfill({ json: value })
  if (method === 'DELETE') {
    writes.push({ method, pathname })
    if (failNextDelete) {
      failNextDelete = false
      return route.fulfill({ status: 500, json: { error: 'Synthetic delete failure' } })
    }
    const removed = draft.items.find(i => i.id === pathname.split('/').at(-1))
    draft.items = draft.items.filter(i => i.id !== removed.id).map((entry, index) => ({ ...entry, orderIndex: index + 1 }))
    return json({ draftPaper: structuredClone(draft), removed: { itemId: removed.id, groupId: removed.groupId,
      orderIndex: removed.orderIndex, pageBreakBefore: removed.pageBreakBefore } })
  }
  if (method === 'POST' && pathname.endsWith('/restore')) {
    const body = request.postDataJSON()
    writes.push({ method, pathname, body })
    if (failNextRestore) {
      failNextRestore = false
      return route.fulfill({ status: 500, json: { error: 'Synthetic restore failure' } })
    }
    const n = Number(body.groupId.split('-').at(-1))
    draft.items.splice(body.orderIndex - 1, 0, { ...item(n), id: `A-r${restoreSeq++}`, groupId: body.groupId })
    draft.items = draft.items.map((entry, index) => ({ ...entry, orderIndex: index + 1 }))
    return json({ draftPaper: structuredClone(draft) })
  }
  if (method === 'PATCH' && pathname === '/api/draft-papers/A') {
    const body = request.postDataJSON()
    writes.push({ method, pathname, body })
    if (typeof body.title === 'string') draft.title = body.title.trim() || draft.title
    if (body.items) {
      draft.items = body.items.map((entry, index) => ({ ...draft.items.find(i => i.id === entry.id), pageBreakBefore: entry.pageBreakBefore, orderIndex: index + 1 }))
    }
    return json({ draftPaper: structuredClone(draft) })
  }
  if (method !== 'GET') return route.fulfill({ status: 500, json: { error: `unexpected ${method} ${pathname}` } })
  if (pathname === '/api/draft-papers') return json({ draftPapers: [draft] })
  if (pathname.endsWith('/pagination')) {
    const crossing = draft.items.find(i => i.groupId === 'group-A-3')
    return json({ paginatedHtml: paginatedHtml(), pageCount: 2,
      pageBreakSuggestions: crossing ? [{ groupId: 'group-A-3', reason: '第 1→2 页之间断开' }] : [] })
  }
  return json({ draftPaper: structuredClone(draft) })
})

const frame = () => page.frameLocator('iframe[title="草稿卷 A4 预览"]')
const rings = () => page.evaluate(() => [...document.querySelectorAll('.draft-selection-ring')]
  .map(r => ({ id: r.dataset.ringGroupId, state: r.dataset.state, top: parseFloat(r.style.top), left: parseFloat(r.style.left), width: parseFloat(r.style.width) })))
const selectedIds = async () => [...new Set((await rings()).filter(r => r.state === 'selected').map(r => r.id))]
const toolbar = () => page.evaluate(() => {
  const anchor = document.querySelector('.draft-object-toolbar-anchor[data-draft-tools-group-id]')
  const bar = anchor?.querySelector('.eqb-object-toolbar')
  if (!anchor || !bar) return null
  const r = bar.getBoundingClientRect()
  return { group: anchor.dataset.draftToolsGroupId, label: bar.getAttribute('aria-label'), placement: bar.dataset.placement,
    left: r.left, right: r.right, top: r.top, bottom: r.bottom, count: document.querySelectorAll('.eqb-object-toolbar').length }
})
const settle = () => page.waitForTimeout(350)
// 左栏是页轨，题组列表在可钉住的「结构」栏里（草稿卷第二轮）；顺序从页轨的 data-draft-order 读，不用每次打开结构栏。
const railOrder = () => page.evaluate(() => (document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean))
async function openToc() {
  if (!(await page.locator('.draft-structure-panel[data-visible="true"]').count())) await page.locator('.draft-page-rail-structure').click()
  await page.locator('.draft-structure-panel[data-visible="true"] .draft-toc-row').first().waitFor()
}
const tocClosed = () => page.waitForFunction(() => !document.querySelector('.draft-structure-panel'))
async function closeToc() {
  await page.getByRole('button', { name: '收起结构栏' }).click()
  await tocClosed()
}

try {
  await page.goto(url)
  await frame().locator('[data-group-id="group-A-2"]').first().waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.draft-selection-ring').length >= 5)
  await settle()

  // 1
  check('opens with no toolbar', (await toolbar()) === null)
  check('no 建议前置分页 badges on A4', await page.locator('.draft-group-suggestion, .draft-seam-suggestion').count() === 0)
  await openToc()
  // BUB-467：空闲操作带在概况后面放「加题」「按题型排」两个键，别的不放。
  check('the idle band shows the paper summary plus only 加题 / 按题型排',
    await page.locator('.draft-band .draft-band-summary-text').count() === 1
      && JSON.stringify(await page.locator('.draft-band button').allTextContents()) === JSON.stringify(['加题', '按题型排']),
    JSON.stringify(await page.locator('.draft-band button').allTextContents()))
  const panel = page.locator('.draft-structure-panel')
  check('the structure panel has no 跨页 tags and no page headings',
    await panel.locator('.draft-paper-rail-tag, .draft-toc-heading').count() === 0 && !(await panel.textContent()).includes('跨页'))
  const crossPages = await panel.locator('.draft-toc-row[data-draft-group-id="group-A-3"] .draft-toc-pages').textContent().catch(() => null)
  check('a group split across pages ends its row with the page range', crossPages === '1–2 页', String(crossPages))
  await closeToc()

  // 2
  await frame().locator('[data-group-id="group-A-2"]').first().click()
  await settle()
  check('clicking a group selects only that group', JSON.stringify(await selectedIds()) === '["group-A-2"]', JSON.stringify(await rings()))
  let bar = await toolbar()
  const iframeBox = await page.locator('iframe[title="草稿卷 A4 预览"]').boundingBox()
  const groupBox = await frame().locator('[data-group-id="group-A-2"]').first().boundingBox()
  check('one toolbar, named after its group', bar?.count === 1 && bar.group === 'group-A-2' && /的工具$/.test(bar.label), JSON.stringify(bar))
  const colBox = await page.locator('.draft-paper-col').boundingBox()
  // 工具条对着纸的中线（A4 页面中线、A3 中缝；Owner 2026-12-06），不是纸栏中线，也不跟着组。
  const pageBox = await frame().locator('.preview-page').first().boundingBox()
  check('toolbar is one bar centred on the paper midline, not on the group',
    bar?.placement === 'band' && Math.abs((bar.left + bar.right) / 2 - (pageBox.x + pageBox.width / 2)) < 2 && bar.bottom <= colBox.y + 1 && bar.bottom > colBox.y - 60,
    JSON.stringify({ bar, pageBox }))
  const buttons = await page.evaluate(() => [...document.querySelectorAll('.draft-object-toolbar-anchor button')].map(b => ({ text: b.textContent.trim(), label: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed'), disabled: b.disabled, keys: b.getAttribute('aria-keyshortcuts') })))
  // 名字后面跟一行小字「n 题 · 第 2–3 页」（草稿卷第二轮）；卷面选中框上不写字（Owner 2026-12-11 去掉小签）。
  const name = await page.locator('.draft-object-toolbar-name').evaluate(el => el.firstChild?.textContent ?? '')
  const meta = await page.locator('.draft-object-toolbar-meta').textContent().catch(() => null)
  const ringText = await page.evaluate(() => [...document.querySelectorAll('.draft-selection-ring')].map(el => el.childElementCount + el.textContent.trim().length).reduce((a, b) => a + b, 0))
  check('the band shows the group meta; no ring carries any text (no label, no chip)',
    meta === '1 题 · 第 1 页' && ringText === 0, JSON.stringify({ name, meta, ringText }))
  // 框线落在上一行字和本组之间的空白里，离上一行（邻组、大题标题、说明）至少 3px（Owner 2026-12-11 截图：框线穿过大题标题字脚）。
  const clearance = async () => page.evaluate(() => {
    const ring = document.querySelector('.draft-selection-ring[data-state="selected"]')
    const rr = ring.getBoundingClientRect()
    const f = document.querySelector('iframe:not(.draft-preview-loader):not(.draft-preview-spare):not(.draft-preview-leaving)')
    const fr = f.getBoundingClientRect(); const scale = fr.width / f.offsetWidth
    const doc = f.contentDocument; const range = doc.createRange(); const gid = ring.dataset.ringGroupId
    let nearest = Infinity
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim() || n.parentElement.closest('[data-group-id]')?.dataset.groupId === gid) continue
      range.selectNodeContents(n)
      for (const r of range.getClientRects()) {
        const left = fr.left + r.left * scale, right = fr.left + r.right * scale, top = fr.top + r.top * scale, bottom = fr.top + r.bottom * scale
        if (right <= rr.left || left >= rr.right || top >= rr.top) continue
        nearest = Math.min(nearest, rr.top - bottom)
      }
    }
    return Math.round(nearest * 10) / 10
  })
  const gapA2 = await clearance()
  check('the ring top sits in the gap, at least 3px below the line above', gapA2 >= 2.9, String(gapA2))
  check('the bar names the group and lays out 换篇 / 上移 / 下移 / 前置分页 (toggle) / 移除 / 取消选中, without key hints',
    name === '阅读' && /^阅读的工具$/.test(bar.label) && JSON.stringify(buttons.map(b => b.text || b.label)) === '["换篇","上移","下移","前置分页","移除","取消选中"]'
      && buttons[3].pressed === 'false' && buttons.every(b => !b.keys), JSON.stringify({ name, buttons }))
  const ringBox = await page.locator('.draft-selection-ring[data-state="selected"]').first().boundingBox()
  check('the selection ring leaves 16px either side of the group', Math.abs((groupBox.x - ringBox.x) - 16) <= 1 && Math.abs((ringBox.x + ringBox.width) - (groupBox.x + groupBox.width) - 16) <= 1,
    JSON.stringify({ ringBox, groupBox }))

  // 3
  await frame().locator('[data-group-id="group-A-3"]').first().hover()
  await settle()
  const hover = (await rings()).filter(r => r.id === 'group-A-3')
  check('hovering another group shows its ring in the hover state, one per block', hover.length === 2 && hover.every(r => r.state === 'hover'), JSON.stringify(hover))
  // 跨页的组选中后：每一截都有框；线按屏幕像素（1.5px 不透明雾蓝，没有光圈）。
  await frame().locator('[data-group-id="group-A-3"]').first().click()
  await settle()
  const split = await page.evaluate(() => [...document.querySelectorAll('.draft-selection-ring[data-ring-group-id="group-A-3"]')]
    .map(r => ({ state: r.dataset.state, text: r.textContent, line: getComputedStyle(r).boxShadow })))
  check('a split group gets a frame on every part, none with text',
    split.length === 2 && split.every(r => r.state === 'selected' && r.text === ''), JSON.stringify(split))
  const gapA3 = await clearance()
  check('a split group\'s first ring also keeps 3px from the line above', gapA3 >= 2.9, String(gapA3))
  check('the selected line is opaque misty blue 1.5px with no glow', split.every(r => r.line === 'rgb(31, 90, 122) 0px 0px 0px 1.5px inset'), JSON.stringify(split))
  await page.keyboard.press('Escape')
  await settle()

  // 4
  await frame().locator('[data-group-id="group-A-1"]').click()
  await settle()
  bar = await toolbar()
  const first = await page.evaluate(() => ({ up: document.querySelector('.draft-object-toolbar-anchor .draft-group-up')?.getAttribute('aria-disabled') === 'true', pageBreak: Boolean(document.querySelector('.draft-object-toolbar-anchor .draft-group-page-break')) }))
  check('the first group: 上移 disabled, no 前置分页', bar?.group === 'group-A-1' && first.up === true && first.pageBreak === false, JSON.stringify({ bar, first }))
  // 按了一定有回应（DESIGN §5）：做了也不变的键不禁死，悬停说为什么，点了不做。
  const orderBeforeUp = JSON.stringify(await railOrder())
  await page.locator('.draft-object-toolbar-anchor .draft-group-up').hover()
  await page.waitForSelector('.eqb-tooltip', { timeout: 2000 }).catch(() => null)
  const upTip = await page.locator('.eqb-tooltip').textContent().catch(() => null)
  // aria-disabled 在 Playwright 眼里算不可用，force 照真人那样点下去。
  await page.locator('.draft-object-toolbar-anchor .draft-group-up').click({ force: true })
  await settle()
  check('a no-op 上移 says why on hover (已经是第一组) and clicking it changes nothing', upTip === '已经是第一组' && JSON.stringify(await railOrder()) === orderBeforeUp, JSON.stringify({ upTip }))
  await page.mouse.move(5, 5)
  await page.mouse.wheel(0, 900)
  await settle()
  bar = await toolbar()
  check('scrolled down, the bar stays at the top of the window', bar && bar.top >= 0 && bar.top <= 24, JSON.stringify(bar))
  await page.mouse.wheel(0, -900)
  await settle()

  // 5
  await frame().locator('.preview-page').nth(1).click({ position: { x: 400, y: 1100 } })
  await settle()
  check('clicking blank paper deselects', (await selectedIds()).length === 0 && (await toolbar()) === null)
  await frame().locator('[data-group-id="group-A-2"]').first().click()
  await page.keyboard.press('Escape')
  await settle()
  check('Escape deselects', (await selectedIds()).length === 0)

  // 6
  await frame().locator('[data-group-id="group-A-2"]').first().click()
  await settle()
  const writesBefore = writes.length
  await page.keyboard.press('Alt+ArrowDown')
  await page.waitForFunction(() => (document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean)[2] === 'group-A-2')
  const orderWrite = writes.slice(writesBefore).find(w => w.method === 'PATCH' && w.body?.items)
  check('Alt+ArrowDown on the paper moves the selected group one place down',
    JSON.stringify(await railOrder()) === '["group-A-1","group-A-3","group-A-2","group-A-4"]' && Boolean(orderWrite), JSON.stringify(await railOrder()))
  await frame().locator('[data-group-id="group-A-2"]').first().waitFor()
  await settle()
  check('the moved group stays selected', JSON.stringify(await selectedIds()) === '["group-A-2"]')

  // 7
  await frame().locator('[data-group-id="group-A-2"]').first().click()
  await page.keyboard.press('Delete')
  await page.waitForFunction(() => !(document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean).includes('group-A-2'))
  await page.locator('.draft-undo-toast[data-visible="true"]').waitFor()
  await page.waitForFunction(() => [...document.querySelectorAll('.draft-selection-ring[data-state="selected"]')].some(r => r.dataset.ringGroupId === 'group-A-4'))
  check('Delete removes the group and selects the next one', JSON.stringify(await selectedIds()) === '["group-A-4"]', JSON.stringify(await selectedIds()))
  await page.keyboard.press('ControlOrMeta+z')
  await page.waitForFunction(() => (document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean).includes('group-A-2'))
  await page.waitForFunction(() => [...document.querySelectorAll('.draft-selection-ring[data-state="selected"]')].some(r => r.dataset.ringGroupId === 'group-A-2'))
  check('Ctrl/⌘+Z brings it back to its place and selects it',
    JSON.stringify(await railOrder()) === '["group-A-1","group-A-3","group-A-2","group-A-4"]' && JSON.stringify(await selectedIds()) === '["group-A-2"]',
    JSON.stringify({ order: await railOrder(), sel: await selectedIds() }))

  // 8
  await page.keyboard.press('Escape')
  await page.evaluate(() => document.activeElement?.blur())
  await frame().locator('[data-group-id="group-A-1"]').focus()
  await settle()
  check('focusing a group on the paper (Tab) selects it', JSON.stringify(await selectedIds()) === '["group-A-1"]')

  // 9
  await openToc()
  await page.locator('.draft-structure-panel .draft-toc-row[data-draft-group-id="group-A-4"] .draft-toc-row-main').click()
  await settle()
  // 宽屏上结构栏是钉住的一栏：点一行选中那一组，栏留着（窄屏抽屉才收）。
  check('clicking a structure row selects that group on the paper; the pinned panel stays',
    JSON.stringify(await selectedIds()) === '["group-A-4"]' && await page.locator('.draft-structure-panel[data-mode="dock"]').count() === 1)
  await closeToc()
  await page.locator('.draft-page-rail-block[data-rail-group-id="group-A-1"]').first().evaluate((block) => {
    const thumb = block.closest('.draft-page-rail-thumb')
    const box = block.getBoundingClientRect()
    thumb.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }))
  })
  await settle()
  check('clicking a block on the page rail selects that group (two-way link)', JSON.stringify(await selectedIds()) === '["group-A-1"]')
  const railState = await page.evaluate(() => [...document.querySelectorAll('.draft-page-rail-block[data-state="selected"]')].map(b => b.dataset.railGroupId))
  check('the selected group\'s block on the rail turns mist', railState.length > 0 && railState.every(id => id === 'group-A-1'), JSON.stringify(railState))
  await frame().locator('[data-group-id="group-A-4"]').first().click()
  await settle()

  // 10
  await page.keyboard.press('Delete')
  await page.waitForFunction(() => !(document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean).includes('group-A-4'))
  await page.waitForFunction(() => [...document.querySelectorAll('.draft-selection-ring[data-state="selected"]')].some(r => r.dataset.ringGroupId === 'group-A-2'))
  check('removing the last group selects the one before it', JSON.stringify(await selectedIds()) === '["group-A-2"]')
  await frame().locator('[data-group-id="group-A-2"]').first().focus()
  await page.keyboard.press('Delete')
  await page.waitForFunction(() => !(document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean).includes('group-A-2'))
  const toastText = await page.locator('.draft-undo-toast[data-visible="true"]').textContent()
  check('the toast counts both removals', toastText.includes('已移出 2 组'), toastText)
  await page.locator('.draft-undo-toast[data-visible="true"] button').filter({ hasText: '撤销' }).click()
  await page.waitForFunction(() => (document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean).length === 4)
  check('one undo puts both back in their places',
    JSON.stringify(await railOrder()) === '["group-A-1","group-A-3","group-A-2","group-A-4"]', JSON.stringify(await railOrder()))

  // 11
  const focusInfo = () => page.evaluate(() => {
    const active = document.activeElement
    if (active?.tagName === 'IFRAME') return { where: 'paper', group: active.contentDocument.activeElement?.dataset?.groupId ?? null }
    return { where: active?.closest('.draft-object-toolbar') ? 'toolbar' : 'page', group: active?.closest('[data-draft-tools-group-id]')?.dataset.draftToolsGroupId ?? null, text: active?.textContent?.trim() }
  })
  // The toolbar mounts once the restored layout has measured the group, which
  // can take longer than a fixed settle on a loaded runner; wait for it.
  const toolbarFor = groupId => page.waitForFunction(id => {
    const bar = document.querySelector(`.draft-object-toolbar-anchor[data-draft-tools-group-id="${CSS.escape(id)}"] .eqb-object-toolbar`)
    return Boolean(bar && bar.getClientRects().length > 0)
  }, groupId, { timeout: 5000 })
  // 撤销后的新卷面换上、旧页淡走完再把焦点放进卷面：焦点放在还要被换下的那一页里会跟着它一起没了。
  await page.waitForFunction(() => document.querySelectorAll('.draft-a4-sheet iframe:not(.draft-preview-spare)').length === 1 && !document.querySelector('.eqb-object-toolbar[data-busy]'))
  await frame().locator('[data-group-id="group-A-1"]').focus()
  await settle()
  await toolbarFor('group-A-1')
  await page.keyboard.press('Tab')
  let at = await focusInfo()
  check('Tab from a selected group block goes into its toolbar', at.where === 'toolbar' && at.group === 'group-A-1', JSON.stringify(at))
  await page.keyboard.press('Tab')
  await settle()
  await toolbarFor('group-A-3')
  at = await focusInfo()
  check('Tab out of the toolbar lands on the next group block and selects it',
    at.where === 'paper' && at.group === 'group-A-3' && JSON.stringify(await selectedIds()) === '["group-A-3"]', JSON.stringify({ at, sel: await selectedIds() }))
  await page.keyboard.press('Tab')
  at = await focusInfo()
  check('…and Tab again reaches that group\'s toolbar', at.where === 'toolbar' && at.group === 'group-A-3', JSON.stringify(at))
  await page.keyboard.press('Escape')
  await settle()
  at = await focusInfo()
  check('Escape in the toolbar deselects and gives focus back to the group block',
    (await selectedIds()).length === 0 && at.where === 'paper' && at.group === 'group-A-3', JSON.stringify({ at, sel: await selectedIds() }))

  // 12
  await frame().locator('[data-group-id="group-A-4"]').first().click()
  await page.keyboard.press('Delete')
  await page.waitForFunction(() => !(document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean).includes('group-A-4'))
  await page.waitForFunction(() => [...document.querySelectorAll('.draft-selection-ring[data-state="selected"]')].some(r => r.dataset.ringGroupId === 'group-A-2'))
  // 删后原地收拢时下一组的选中框立刻就在（不等新卷面）；BUB-467 起工具条不再上锁，第二下马上按：
  // 第一笔还在路上就排着，落定后接着删（按下的不丢）。
  check('the band is never locked after a removal', await page.locator('.eqb-object-toolbar[data-busy]').count() === 0)
  await page.keyboard.press('Delete')
  await page.waitForFunction(() => !(document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean).includes('group-A-2'))
  failNextRestore = true
  await page.locator('.draft-undo-toast[data-visible="true"] button').filter({ hasText: '撤销' }).click()
  await page.waitForFunction(() => document.querySelector('.draft-undo-toast[data-visible="true"]')?.textContent.includes('撤销移除没成功'))
  check('a failed batch undo keeps both groups undoable', true)
  await page.locator('.draft-undo-toast[data-visible="true"] button').filter({ hasText: '重试' }).click()
  await page.waitForFunction(() => (document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean).length === 4)
  check('retrying the undo puts both back in their places',
    JSON.stringify(await railOrder()) === '["group-A-1","group-A-3","group-A-2","group-A-4"]', JSON.stringify(await railOrder()))

  // 13
  await frame().locator('[data-group-id="group-A-4"]').first().click()
  await page.keyboard.press('Delete')
  await page.waitForFunction(() => !(document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean).includes('group-A-4'))
  await page.waitForFunction(() => [...document.querySelectorAll('.draft-selection-ring[data-state="selected"]')].some(r => r.dataset.ringGroupId === 'group-A-2'))
  failNextDelete = true
  await page.keyboard.press('Delete')
  await page.waitForFunction(() => (document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean).includes('group-A-2')
    && document.querySelector('.draft-undo-toast[data-visible="true"]')?.textContent.includes('移除题组没成功'))
  await page.waitForFunction(() => document.querySelector('.draft-undo-toast[data-visible="true"]')?.textContent.includes('题组已移出'))
  check('a failed second removal hands the toast back to the first one', true)
  await page.locator('.draft-undo-toast[data-visible="true"] button').filter({ hasText: '撤销' }).click()
  await page.waitForFunction(() => (document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean).length === 4)
  check('…and its undo still puts the first group back',
    JSON.stringify(await railOrder()) === '["group-A-1","group-A-3","group-A-2","group-A-4"]', JSON.stringify(await railOrder()))

  // 14 卷名改名（Owner 2026-12-06）：顶栏和卷面大标题两个入口，点了全选、回车存、Esc 退、清空提示，不碰题组。
  const titleWrites = () => writes.filter(w => w.method === 'PATCH' && typeof w.body?.title === 'string').map(w => w.body.title)
  const paperTitle = () => frame().locator('[data-draft-title]').textContent()
  const topTitle = () => page.locator('.topbar-page-title-text').textContent()
  await page.keyboard.press('Escape')
  const textBox = await page.locator('.topbar-page-title-text').boundingBox()
  await page.locator('.topbar-page-title-editable').click()
  const topEdit = await page.evaluate(() => { const i = document.activeElement; return { input: i?.classList.contains('topbar-page-title-input'), all: i?.selectionStart === 0 && i?.selectionEnd === i?.value.length } })
  const inputBox = await page.locator('.topbar-page-title-input').boundingBox()
  check('clicking the top-bar title edits it in place, all selected, text not moved',
    topEdit.input && topEdit.all && Math.abs(inputBox.x - textBox.x) <= 1, JSON.stringify({ topEdit, textBox, inputBox }))
  await page.keyboard.type('Draft Z')
  await page.keyboard.press('Enter')
  check('Enter in the top bar saves and the paper title follows at once', (await paperTitle()) === 'Draft Z', await paperTitle())
  await page.waitForFunction(() => document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-leaving):not(.draft-preview-loader):not(.draft-preview-spare)')?.contentDocument?.querySelector('[data-draft-title][data-ready]')?.textContent === 'Draft Z')
  await page.waitForTimeout(600)
  check('…as one title write', JSON.stringify(titleWrites()) === '["Draft Z"]', JSON.stringify(titleWrites()))
  const orderBefore = JSON.stringify(await railOrder())
  const selectedBefore = JSON.stringify(await selectedIds())
  // 悬停提示用全站 Tooltip（字号、样子归 DESIGN 管），不用浏览器的 title（Owner 2026-12-06「不符合规范」）。
  await frame().locator('[data-draft-title]').hover()
  await page.waitForSelector('.eqb-tooltip', { timeout: 2000 }).catch(() => null)
  const tip = await page.locator('.eqb-tooltip').textContent().catch(() => null)
  const nativeTitle = await frame().locator('[data-draft-title]').getAttribute('title')
  check('hovering the paper title shows the shared tooltip 点击改卷名, no native title', tip === '点击改卷名' && nativeTitle === null, JSON.stringify({ tip, nativeTitle }))
  await frame().locator('[data-draft-title]').click()
  const paperEdit = await page.evaluate(() => {
    const doc = document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-leaving):not(.draft-preview-loader):not(.draft-preview-spare)').contentDocument
    const span = doc.querySelector('[data-draft-title]')
    const selection = doc.getSelection()
    return { editing: span.isContentEditable, focused: doc.activeElement === span, caret: selection.isCollapsed && span.contains(selection.anchorNode),
      box: getComputedStyle(span, '::before').borderTopStyle === 'none' && getComputedStyle(span).outlineStyle === 'none' }
  })
  // 鼠标点进来光标落在点的地方、不画框（Outline / Excalidraw 的做法，Owner 2026-12-06：框廉价、高亮难看）。
  check('clicking the paper title edits it in place: caret where clicked, no box drawn', paperEdit.editing && paperEdit.focused && paperEdit.caret && paperEdit.box, JSON.stringify(paperEdit))
  check('…and does not change the group selection', JSON.stringify(await selectedIds()) === selectedBefore, JSON.stringify(await selectedIds()))
  // 光标自己画，从看得见的字顶到字底（浏览器的光标按字体整个上下伸展画，英文下面拖一截，Owner 2026-12-06「光标不对齐」）。
  await page.waitForFunction(() => !document.querySelector('.eqb-tooltip')
    && document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-leaving):not(.draft-preview-loader):not(.draft-preview-spare)')?.contentDocument?.querySelector('.draft-title-caret')?.hidden === false, null, { timeout: 2000 }).catch(() => null)
  const drawnCaret = await page.evaluate(() => {
    const doc = document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-leaving):not(.draft-preview-loader):not(.draft-preview-spare)').contentDocument
    const span = doc.querySelector('[data-draft-title]')
    const caret = doc.querySelector('.draft-title-caret')
    const s = span.getBoundingClientRect(); const c = caret.getBoundingClientRect()
    const inkTop = s.top + (parseFloat(span.style.getPropertyValue('--ink-top')) || 0)
    const inkBottom = s.bottom - (parseFloat(span.style.getPropertyValue('--ink-bottom')) || 0)
    return { hidden: caret.hidden, native: getComputedStyle(span).caretColor, top: c.top - inkTop, bottom: c.bottom - inkBottom, tip: document.querySelectorAll('.eqb-tooltip').length }
  })
  check('the caret is drawn from the ink top to the ink bottom, the browser caret hidden, the tooltip gone',
    !drawnCaret.hidden && /rgba\(0, 0, 0, 0\)|transparent/.test(drawnCaret.native) && Math.abs(drawnCaret.top) <= 1 && Math.abs(drawnCaret.bottom) <= 1 && drawnCaret.tip === 0, JSON.stringify(drawnCaret))
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Draft P')
  // 顶栏不逐键跟（逐键重画工作台打字发涩），停手 150ms 跟一次。
  await page.waitForFunction(() => document.querySelector('.topbar-page-title-text')?.textContent === 'Draft P', undefined, { timeout: 2_000 }).catch(() => {})
  check('typing on the paper updates the top-bar title once you pause', (await topTitle()) === 'Draft P', await topTitle())
  await page.keyboard.press('Delete')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(600)
  check('Enter on the paper saves the new name', titleWrites().at(-1) === 'Draft P' && (await paperTitle()) === 'Draft P', JSON.stringify(titleWrites()))
  check('Delete while editing the title removes no group', JSON.stringify(await railOrder()) === orderBefore, JSON.stringify(await railOrder()))
  await page.waitForFunction(() => document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-leaving):not(.draft-preview-loader):not(.draft-preview-spare)')?.contentDocument?.querySelector('[data-draft-title][data-ready]')?.textContent === 'Draft P')
  const writesBeforeEsc = titleWrites().length
  await frame().locator('[data-draft-title]').click()
  await page.keyboard.type('Oops')
  await page.keyboard.press('Escape')
  check('Escape on the paper puts the name back in both places without saving',
    (await paperTitle()) === 'Draft P' && (await topTitle()) === 'Draft P' && titleWrites().length === writesBeforeEsc,
    JSON.stringify({ paper: await paperTitle(), top: await topTitle(), writes: titleWrites() }))
  // 键盘进来（Tab 到标题再按 Enter）是全选：直接退格就清空。
  await frame().locator('[data-draft-title]').focus()
  await page.keyboard.press('Enter')
  const keyboardAll = await page.evaluate(() => {
    const doc = document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-leaving):not(.draft-preview-loader):not(.draft-preview-spare)').contentDocument
    return doc.getSelection().toString() === doc.querySelector('[data-draft-title]').textContent
  })
  check('entering the paper title from the keyboard selects the whole name', keyboardAll)
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Enter')
  const hint = await page.locator('.topbar-page-title-hint').textContent().catch(() => '')
  check('an empty name keeps the old one and says 卷名不能空',
    (await paperTitle()) === 'Draft P' && hint === '卷名不能空' && titleWrites().length === writesBeforeEsc,
    JSON.stringify({ paper: await paperTitle(), hint, writes: titleWrites() }))

  // 改名改到一半新卷面换上来（这里是挪了一组触发重排）：编辑搬到新页上接着改，字不丢，回车照常存（eqb-reviewer 2026-12-06）。
  await frame().locator('[data-group-id="group-A-2"]').first().click()
  await settle()
  await frame().locator('[data-draft-title]').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Q')
  const writesBeforeSwap = titleWrites().length
  await page.evaluate(() => document.querySelector('.draft-object-toolbar-anchor .draft-group-down')?.click())
  await page.waitForFunction(() => document.querySelectorAll('.draft-a4-sheet iframe:not(.draft-preview-spare)').length === 1 && !document.querySelector('.eqb-object-toolbar[data-busy]'), null, { timeout: 15000 })
  await settle()
  const carried = await page.evaluate(() => {
    const doc = document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-leaving):not(.draft-preview-loader):not(.draft-preview-spare)').contentDocument
    const span = doc.querySelector('[data-draft-title]')
    return { editing: span.isContentEditable, text: span.textContent, focused: doc.activeElement === span }
  })
  await page.keyboard.type('R')
  const afterR = await frame().locator('[data-draft-title]').textContent()
  await page.keyboard.press('Enter')
  const afterEnter = await page.evaluate(() => {
    const doc = document.querySelector('.draft-a4-sheet iframe:not(.draft-preview-leaving):not(.draft-preview-loader):not(.draft-preview-spare)').contentDocument
    const span = doc.querySelector('[data-draft-title]')
    return { editing: span.isContentEditable, text: span.textContent, top: document.querySelector('.topbar-page-title-text')?.textContent, status: document.querySelector('.draft-save-status')?.textContent }
  })
  await page.waitForTimeout(1200)
  check('a new layout arriving mid-rename carries the edit over: still editing, typed text kept, Enter saves it',
    carried.editing && carried.text === 'Draft P Q' && titleWrites().slice(writesBeforeSwap).join() === 'Draft P QR',
    JSON.stringify({ carried, afterR, afterEnter, writes: titleWrites().slice(writesBeforeSwap) }))

  check('no page errors', errors.length === 0, errors.join('\n'))
} catch (error) {
  failed += 1
  console.error('FAIL harness', error)
} finally {
  await browser.close()
  await server.close()
}
console.log(`${passed} passed, ${failed} failed`)
assert.equal(failed, 0)
