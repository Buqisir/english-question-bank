#!/usr/bin/env node
// verify-resource: browser-render
// 草稿卷手机端（宽 ≤ 640，草稿卷第二轮线程 2，BUB-466，2026-12-10）。真 React DOM、真服务调用，API 是合成的，
// 卷面走 A4 打印面（iframe），和 verify-draft-workbench-selection 同一种搭法；手机尺寸，触屏点按。
//
// 查的事：
//  1. 390 宽进来：底部三个标签 结构 / 卷面 / 设置，默认「结构」；没有页轨、操作带、视图条；整页不横着滚；
//     顶栏一行（导出在，卷面设置不在）；结构每行至少 56 高。
//  2. 点结构里一行：选中这一组，底部升起操作面板（标题是组名和页码），面板落在标签上面、标签还点得到；
//     第一组的「上移」点不了；中间一组有 在卷面上看 / 上移 / 下移 / 换篇 / 前置分页 / 移除。
//  3. 下移：发出新顺序，面板不关、仍选着这一组。
//  4. 点 × 取消选中，面板收起；把手往下拖走也是取消选中，轻拖一点不关。
//  5. 移除：发出 DELETE，面板收起，不自动选下一组，出「撤销」提示。
//  6. 在卷面上看：切到卷面标签，卷面看得见，选中框只有线、不挂名字；角上小页码「n / N」。
//     卷面上只认干净点按：拖过 10px、双击缩放都不选中；单击选中框马上出，操作面板过了双击窗口（300ms）才升。
//  7. 设置标签：纸型 A4/A3 和学生姓名；刷新后还停在上次的标签（本次会话记住）。
//  8. 每个点按目标至少 44 高（标签、面板按钮、×）。
//  9. 641 宽：回到电脑骨架（没有底部标签，有页轨和操作带）。
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { chromium, devices } from '../app/node_modules/playwright/index.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 加题（BUB-822）和整卷加入（BUB-326）用的题库：一套上线的卷三组（其中一组没法组卷），一套没上线的卷一组。
const bankCard = (id, paperName, section, canonicalPaperId, extra = {}) => ({
  id, title: `${paperName} ${section}`, source: '样例', sourceType: 'mock_exam', year: 2025, region: '山东', paperName, section,
  passageTitle: `海洋 ${section}`, summary: '海洋保护', groupType: 'reading', questionCount: 4, difficulty: 'medium', tags: ['海洋'],
  topicLabels: [], hit: 'The ocean is changing.', answerPreview: '', defaultScore: 2.5, canonicalPaperId,
  canAddToDraftPaper: true, draftPaperButtonState: 'add', currentDraftPaperId: null, printUnavailableReason: null, ...extra })
const BANK = [
  bankCard('bank-C', '海洋联考', '阅读理解 C', 'paper-online', { canAddToDraftPaper: false, draftPaperButtonState: 'disabled', printUnavailableReason: '存在空选项' }),
  bankCard('bank-B', '海洋联考', '阅读理解 B', 'paper-online'),
  bankCard('bank-A', '海洋联考', '阅读理解 A', 'paper-online'),
  bankCard('bank-off', '海洋散题', '阅读理解 A', null),
]
const server = await createServer({
  root: path.join(root, 'app'),
  logLevel: 'error',
  server: { port: 0, host: '127.0.0.1' },
  plugins: [{
    name: 'draft-phone', enforce: 'pre',
    configureServer(vite) {
      vite.middlewares.use('/draft-phone-test', async (req, res, next) => {
        if (req.url.includes('?') && !req.url.includes('surface=')) return next()
        res.setHeader('content-type', 'text/html')
        res.end(await vite.transformIndexHtml('/draft-phone-test', `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><div id="root"></div><script type="module">
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import '/src/index.css';
          import '/src/App.css';
          import { DraftPaperWorkbench } from '/src/features/draft-paper/DraftPaperWorkbench.tsx';
          history.replaceState(null, '', location.pathname + '?surface=print');
          createRoot(document.getElementById('root')).render(React.createElement(DraftPaperWorkbench, {
            draftPaperId: 'A', onBackToWorkbench() {}, shellNav: {user: null, onLogout() {}},
            questionGroupById: new Map(${JSON.stringify(BANK)}.map(group => [group.id, group]))
          }));
        </script>`))
      })
    },
  }],
})
await server.listen()
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
const url = `http://127.0.0.1:${server.httpServer.address().port}/draft-phone-test`
const TYPES = { 1: 'reading', 2: 'reading', 3: 'cloze', 4: 'grammar_cloze' }
const item = (n) => ({ id: `A-${n}`, draftPaperId: 'A', groupId: `group-A-${n}`, orderIndex: n, pageBreakBefore: false,
  printReady: true, groupMissing: false,
  questionGroup: { id: `group-A-${n}`, title: `Group A ${n}`, groupType: TYPES[n], questionCount: 4 } })

/** 展开一套卷时请服务器先备好的卷号（BUB-326）。 */
const prepared = []
let passed = 0
let failed = 0
function check(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) }
  else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}

const context = await browser.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 1 })
const page = await context.newPage()
page.setDefaultTimeout(8000)
page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
const errors = []
page.on('pageerror', e => errors.push(e.message))
const draft = { id: 'A', title: 'Draft A', items: [1, 2, 3, 4].map(item), itemCount: 4, totalQuestions: 16,
  printForm: 'a4', printHtml: '', studentLabel: null }
const writes = []
let failBatch = false
let loseBatchReply = false
function paginatedHtml() {
  const block = (id) => `<section class="question-group" data-group-id="${id}" style="height:300px;margin:0 60px 24px">${id}</section>`
  const ids = draft.items.map(i => i.groupId)
  return `<html><body style="margin:0;background:#eee">
    <div class="preview-page" style="width:794px;height:1123px;background:#fff;margin:0 0 24px;padding-top:30px;box-sizing:border-box">
      ${ids.slice(0, 3).map(block).join('')}</div>
    <div class="preview-page" style="width:794px;height:1123px;background:#fff;padding-top:30px;box-sizing:border-box">
      ${ids.slice(3).map(block).join('')}</div></body></html>`
}
await page.route('**/api/**', async route => {
  const request = route.request(), pathname = new URL(request.url()).pathname, method = request.method()
  const json = value => route.fulfill({ json: value })
  if (method === 'DELETE') {
    writes.push({ method, pathname })
    const removed = draft.items.find(i => i.id === pathname.split('/').at(-1))
    draft.items = draft.items.filter(i => i.id !== removed.id).map((entry, index) => ({ ...entry, orderIndex: index + 1 }))
    return json({ draftPaper: structuredClone(draft), removed: { itemId: removed.id, groupId: removed.groupId,
      orderIndex: removed.orderIndex, pageBreakBefore: removed.pageBreakBefore } })
  }
  if (method === 'PATCH' && pathname === '/api/draft-papers/A') {
    const body = request.postDataJSON()
    writes.push({ method, pathname, body })
    if (body.items) draft.items = body.items.map((entry, index) => ({ ...draft.items.find(i => i.id === entry.id), pageBreakBefore: entry.pageBreakBefore, orderIndex: index + 1 }))
    return json({ draftPaper: structuredClone(draft) })
  }
  if (method === 'PATCH' && pathname.startsWith('/api/draft-papers/A/items/')) {
    const body = request.postDataJSON()
    writes.push({ method, pathname, body })
    draft.items = draft.items.map(i => i.id === pathname.split('/').at(-1) ? { ...i, ...body } : i)
    return json({ draftPaper: structuredClone(draft) })
  }
  if (pathname === '/api/draft-papers/prepare-paper') {
    prepared.push(request.postDataJSON().paperId)
    return route.fulfill({ status: 202, json: { status: 'started' } })
  }
  if (pathname === '/api/draft-papers/current/items/batch') {
    const body = request.postDataJSON()
    writes.push({ method, pathname, body })
    if (failBatch) return route.fulfill({ status: 400, json: { error: 'refused' } })
    const added = body.groupIds.filter(id => !draft.items.some(i => i.groupId === id)).map(groupId => ({ groupId, itemId: `whole-${groupId}` }))
    draft.items = [...draft.items, ...added.map(({ groupId, itemId }, n) => ({ ...item(9), id: itemId, groupId, orderIndex: draft.items.length + n + 1,
      questionGroup: BANK.find(group => group.id === groupId) }))]
    if (loseBatchReply) return route.abort('connectionreset') // 存上了，回信丢了
    return route.fulfill({ status: 201, json: { draftPaper: structuredClone(draft), added, skippedGroupIds: [] } })
  }
  if (pathname === '/api/draft-papers/A/items/remove') {
    const body = request.postDataJSON()
    writes.push({ method, pathname, body })
    const gone = draft.items.filter(i => body.itemIds.includes(i.id))
    draft.items = draft.items.filter(i => !gone.includes(i))
    return json({ draftPaper: structuredClone(draft), removedGroupIds: gone.map(i => i.groupId) })
  }
  if (pathname === '/api/question-groups') return json({ questionGroups: BANK.map(group => draft.items.some(i => i.groupId === group.id)
    ? { ...group, currentDraftPaperId: 'A', draftPaperButtonState: 'in_current_draft', canAddToDraftPaper: false } : group) })
  if (pathname === '/api/draft-papers/current' && !request.url().includes('summary')) return json({ draftPaper: structuredClone(draft) })
  if (pathname === '/api/draft-papers/current' && request.url().includes('summary')) return json({ draftSummary: { id: 'A', count: draft.items.length } })
  if (method === 'POST' && /^\/api\/draft-papers\/(A|current)\/items$/.test(pathname)) {
    const body = request.postDataJSON()
    writes.push({ method, pathname, body })
    draft.items = [...draft.items, { ...item(9), id: `added-${body.groupId}`, groupId: body.groupId, orderIndex: draft.items.length + 1,
      questionGroup: { ...BANK.find(group => group.id === body.groupId) } }]
    return json({ draftPaper: structuredClone(draft) })
  }
  if (method !== 'GET') return route.fulfill({ status: 500, json: { error: `unexpected ${method} ${pathname}` } })
  if (pathname === '/api/draft-papers') return json({ draftPapers: [draft] })
  if (pathname.endsWith('/pagination')) return json({ paginatedHtml: paginatedHtml(), pageCount: 2, pageBreakSuggestions: [] })
  return json({ draftPaper: structuredClone(draft) })
})

const settle = () => page.waitForTimeout(400)
const tab = (name) => page.getByRole('tab', { name })
const selectedTab = () => page.locator('.eqb-bottom-tab[aria-selected="true"]').textContent()
const sheet = page.locator('.draft-phone-sheet')
const row = (groupId) => page.locator(`.draft-structure-body.is-phone .draft-toc-row[data-draft-group-id="${groupId}"] .draft-toc-row-main`)
const selected = () => page.evaluate(() => [...new Set([...document.querySelectorAll('.draft-selection-ring[data-state="selected"]')].map(r => r.dataset.ringGroupId))])
const box = (locator) => locator.boundingBox()

try {
  await page.goto(url)
  await page.evaluate(() => sessionStorage.clear())
  await page.reload()
  await page.locator('.draft-structure-body.is-phone .draft-toc-row').first().waitFor()
  await page.frameLocator('iframe[title="草稿卷 A4 预览"]').locator('[data-group-id="group-A-2"]').first().waitFor({ state: 'attached' })
  await settle()

  // 1
  check('three bottom tabs, 结构 selected by default',
    JSON.stringify(await page.locator('.eqb-bottom-tab').allTextContents()) === '["结构","卷面","设置"]' && (await selectedTab()) === '结构')
  check('no page rail, band or view dock on a phone',
    await page.locator('.draft-page-rail, .draft-band, .eqb-view-dock, .draft-structure-panel').count() === 0)
  check('the page does not scroll sideways', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const exportBox = await box(page.getByRole('button', { name: '导出', exact: true }))
  const backBox = await box(page.locator('.topbar-back'))
  check('topbar is one row: back and 导出 on the same line, no 卷面设置',
    exportBox && backBox && Math.abs((exportBox.y + exportBox.height / 2) - (backBox.y + backBox.height / 2)) < 4
      && !(await page.locator('.draft-settings-toggle').isVisible()), JSON.stringify({ exportBox, backBox }))
  const rowHeights = await page.locator('.draft-structure-body.is-phone .draft-toc-row-main').evaluateAll(rows => rows.map(r => r.getBoundingClientRect().height))
  check('structure rows are at least 56 tall', rowHeights.length === 4 && rowHeights.every(h => h >= 56), JSON.stringify(rowHeights))
  check('the paper is laid out but hidden while on 结构',
    !(await page.locator('iframe[title="草稿卷 A4 预览"]').isVisible()) && await page.locator('.draft-selection-ring').count() >= 4)

  // 2
  await row('group-A-1').tap()
  await sheet.waitFor()
  await settle()
  check('tapping the first row selects it and raises the sheet', JSON.stringify(await selected()) === '["group-A-1"]'
    && (await sheet.locator('.draft-phone-sheet-name').textContent()).trim().length > 0)
  check('first group: 上移 is unavailable', await sheet.locator('.draft-group-up').getAttribute('aria-disabled') === 'true')
  await row('group-A-2').tap()
  await settle()
  const labels = await sheet.locator('.draft-phone-action').allTextContents()
  check('middle group actions', JSON.stringify(labels) === '["在卷面上看","上移","下移","换篇","前置分页","移除"]', JSON.stringify(labels))
  const meta = await sheet.locator('.draft-phone-sheet-meta').textContent()
  check('sheet title carries the question count and page', /4 题 · 第 \d/.test(meta), meta)
  const sheetBox = await box(sheet)
  const tabsBox = await box(page.locator('.eqb-bottom-tabs'))
  check('the sheet sits above the tabs', sheetBox.y + sheetBox.height <= tabsBox.y + 1, JSON.stringify({ sheetBox, tabsBox }))
  const targets = await page.evaluate(() => [...document.querySelectorAll('.draft-phone-action, .draft-phone-sheet-close, .eqb-bottom-tab')].map(b => b.getBoundingClientRect().height))
  check('touch targets are at least 44 tall', targets.every(h => h >= 44), JSON.stringify(targets))

  // 3
  const before = writes.length
  await sheet.locator('.draft-group-down').tap()
  await page.waitForFunction((n) => window.__writes?.length !== n, before).catch(() => {})
  await page.waitForTimeout(800)
  const patch = writes.slice(before).find(w => w.method === 'PATCH' && w.body.items)
  check('下移 sends the new order', patch && patch.body.items.map(i => i.id).join(',') === 'A-1,A-3,A-2,A-4', JSON.stringify(writes.slice(before)))
  check('the sheet stays open on the same group after 下移', await sheet.count() === 1 && JSON.stringify(await selected()) === '["group-A-2"]')

  check('phone undo / redo sit in the 结构 summary row (44 tall), not in the topbar',
    await page.locator('.draft-phone-undo').isEnabled() && !(await page.locator('.topbar .draft-history-buttons').isVisible().catch(() => false))
      && (await page.locator('.draft-phone-undo').boundingBox()).height >= 44)

  // 前置分页是开关：开着的样子要和没开的键分得清，而且不只靠灰（BUB-642）
  const pageBreak = sheet.locator('.draft-group-page-break')
  const look = () => pageBreak.evaluate(el => ({ pressed: el.getAttribute('aria-pressed'), background: getComputedStyle(el).backgroundColor, mark: Boolean(el.querySelector('svg')) }))
  const off = await look()
  await pageBreak.tap()
  await page.waitForFunction(() => document.querySelector('.draft-group-page-break')?.getAttribute('aria-pressed') === 'true')
  await settle()
  const on = await look()
  check('前置分页 looks different once it is on: a check mark and a deeper fill',
    off.pressed === 'false' && !off.mark && on.mark && on.background !== off.background, JSON.stringify({ off, on }))

  // 4
  await sheet.locator('.draft-phone-sheet-close').tap()
  await settle()
  check('× deselects and closes the sheet', await sheet.count() === 0 && (await selected()).length === 0)
  await row('group-A-3').tap()
  await sheet.waitFor()
  await settle()
  const grip = await box(sheet.locator('.eqb-docked-sheet-handle'))
  check('the one-snap handle is not a button', await sheet.locator('.eqb-docked-sheet-handle').evaluate(el => el.tagName !== 'BUTTON' && el.getAttribute('aria-hidden') === 'true'))
  const drag = async (dy) => {
    const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2
    await page.mouse.move(x, y); await page.mouse.down()
    for (let i = 1; i <= 8; i++) { await page.mouse.move(x, y + dy * i / 8); await page.waitForTimeout(16) }
    await page.waitForTimeout(150)
    await page.mouse.up()
    await page.waitForTimeout(500)
  }
  await drag(20)
  check('a short drag does not close the sheet', await sheet.count() === 1 && JSON.stringify(await selected()) === '["group-A-3"]')
  await drag(160)
  check('dragging the sheet away deselects', await sheet.count() === 0 && (await selected()).length === 0)

  // 5
  await row('group-A-4').tap()
  await sheet.waitFor()
  const beforeRemove = writes.length
  await sheet.locator('.draft-group-remove').tap()
  await page.locator('.draft-undo-toast[data-visible="true"]').filter({ hasText: '撤销' }).first().waitFor()
  await settle()
  const tabUnderToast = await page.evaluate(() => {
    const tab = [...document.querySelectorAll('.eqb-bottom-tab')].find(t => t.textContent.includes('卷面'))
    const r = tab.getBoundingClientRect()
    const toast = document.querySelector('.draft-undo-toast[data-visible="true"]')?.getBoundingClientRect()
    return { hit: tab.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)), toastBottom: toast?.bottom, tabsTop: document.querySelector('.eqb-bottom-tabs').getBoundingClientRect().top }
  })
  check('the undo toast sits above the tabs and the tabs stay tappable', tabUnderToast.hit && tabUnderToast.toastBottom <= tabUnderToast.tabsTop, JSON.stringify(tabUnderToast))
  check('移除 sends DELETE, closes the sheet and selects nothing', writes.slice(beforeRemove).some(w => w.method === 'DELETE' && w.pathname.endsWith('/A-4'))
    && await sheet.count() === 0 && (await selected()).length === 0)

  // 6
  await row('group-A-2').tap()
  await sheet.waitFor()
  await sheet.locator('.draft-group-show').tap()
  await settle()
  check('在卷面上看 switches to 卷面 and shows the paper', (await selectedTab()) === '卷面' && await page.locator('iframe[title="草稿卷 A4 预览"]').isVisible())
  check('on the paper the selection ring has no text', await page.locator('.draft-selection-ring[data-state="selected"]').count() > 0
    && (await page.locator('.draft-selection-ring[data-state="selected"]').first().textContent()) === '')
  check('the sheet on 卷面 has no 在卷面上看', await sheet.locator('.draft-group-show').count() === 0)
  await sheet.locator('.draft-phone-sheet-close').tap()
  const badge = (await page.locator('.draft-phone-page-badge').textContent())?.replace(/\s/g, '')
  check('corner page badge reads n / N', /^\d\/2$/.test(badge ?? ''), badge)
  // 合成卷面的纸从 iframe 左边起排（真卷面左右各留阴影边），所以量纸栏：适合页宽时纸栏不横滚、不出视口。
  const fit = await page.evaluate(() => {
    const col = document.querySelector('.draft-paper-col'), r = col.getBoundingClientRect()
    return { left: r.left, right: r.right, wide: col.classList.contains('is-wide'), scrollLeft: col.scrollLeft,
      docWidth: document.documentElement.scrollWidth, innerWidth }
  })
  check('the paper fits the width (no sideways scroll)', fit.docWidth <= fit.innerWidth && fit.left >= 0 && fit.right <= fit.innerWidth
    && !fit.wide && fit.scrollLeft === 0, JSON.stringify(fit))

  // 6b 卷面上只有干净的点按才选中（12-10 规划线程验收）：拖过 10px、双击缩放都不选中、不升面板。
  const cdp = await context.newCDPSession(page)
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) })
  const groupPoint = (groupId) => page.evaluate((id) => {
    const frame = document.querySelector('iframe[title="草稿卷 A4 预览"]')
    const r = frame.getBoundingClientRect(), k = r.width / frame.offsetWidth
    const b = frame.contentDocument.querySelector(`[data-group-id="${id}"]`).getBoundingClientRect()
    return [Math.round(r.left + (b.left + b.width / 2) * k), Math.round(r.top + (b.top + 40) * k)]
  }, groupId)
  const isZoomed = () => page.locator('.draft-paper-col').evaluate(el => el.classList.contains('is-zoomed'))
  await page.evaluate(() => scrollTo(0, 0))
  await settle()
  let [tx, ty] = await groupPoint('group-A-1')
  await touch('touchStart', [[tx, ty]])
  for (let i = 1; i <= 5; i++) { await touch('touchMove', [[tx, ty - i * 6]]); await page.waitForTimeout(16) }
  await touch('touchEnd', [])
  await page.waitForTimeout(700)
  check('a 30px finger drag on the paper selects nothing', (await selected()).length === 0 && await sheet.count() === 0)
  await page.evaluate(() => scrollTo(0, 0))
  await settle();
  [tx, ty] = await groupPoint('group-A-1')
  const doubleTap = async () => {
    for (let i = 0; i < 2; i++) { await touch('touchStart', [[tx, ty]]); await touch('touchEnd', []); await page.waitForTimeout(90) }
    await page.waitForTimeout(800)
  }
  await doubleTap()
  check('double-tap zooms in and selects nothing', await isZoomed() && (await selected()).length === 0 && await sheet.count() === 0)
  await page.evaluate(() => scrollTo(0, 0))
  await settle();
  [tx, ty] = await groupPoint('group-A-1')
  await doubleTap()
  check('double-tap again goes back to fit and selects nothing', !(await isZoomed()) && (await selected()).length === 0 && await sheet.count() === 0)
  await page.evaluate(() => scrollTo(0, 0))
  await settle();
  [tx, ty] = await groupPoint('group-A-1')
  await touch('touchStart', [[tx, ty]])
  await touch('touchEnd', [])
  await page.waitForTimeout(80)
  check('a clean tap shows the selection ring at once, the sheet waits for the double-tap window',
    JSON.stringify(await selected()) === '["group-A-1"]' && await sheet.count() === 0)
  await page.waitForTimeout(600)
  check('then the sheet rises', JSON.stringify(await selected()) === '["group-A-1"]' && await sheet.count() === 1)
  await sheet.locator('.draft-phone-sheet-close').tap()
  await settle()

  // 加题（BUB-822）：结构页有键，从底部升起，搜、加都不离开草稿卷。
  await tab('结构').tap()
  await settle()
  const addButton = page.locator('.draft-phone-add')
  const addSheet = page.locator('.draft-phone-add-sheet')
  check('结构 has 加题, 44 tall', (await box(addButton)).height >= 44)
  await addButton.tap()
  await addSheet.getByPlaceholder('篇名、话题、年份、地区').fill('海洋')
  await addSheet.getByPlaceholder('篇名、话题、年份、地区').press('Enter')
  await addSheet.locator('.concierge-paper-row').nth(1).waitFor()
  await settle()
  const offlineMarks = root => root.locator('.concierge-paper-row').evaluateAll(rows => rows.map(row => [row.textContent.includes('海洋联考') ? 'online' : 'offline', row.textContent.includes('整卷未上线')]).sort())
  const panelMarks = JSON.stringify(await offlineMarks(addSheet))
  check('加题 says 整卷未上线 only on the paper that is not online', panelMarks === '[["offline",true],["online",false]]', panelMarks)
  check('加题 has no whole-paper button', await addSheet.locator('.whole-paper-draft-add').count() === 0)
  const beforeAdd = writes.length
  await addSheet.locator('.concierge-group-row-add').first().tap()
  await page.waitForFunction(() => document.querySelector('.draft-phone-add-sheet')?.textContent.includes('已加入'))
  check('adding sends one POST and keeps the sheet open', writes.slice(beforeAdd).filter(w => w.method === 'POST').length === 1 && await addSheet.count() === 1, JSON.stringify(writes.slice(beforeAdd)))
  await page.keyboard.press('Escape')
  await settle()
  check('Esc closes 加题, focus goes back to the button, the new group is in 结构',
    await addSheet.count() === 0 && await addButton.evaluate(el => el === document.activeElement)
      && await page.locator('.draft-structure-body.is-phone .draft-toc-row[data-draft-group-id^="bank-"]').count() === 1)

  // 7
  await tab('设置').tap()
  await settle()
  check('设置 shows paper type and student name', await page.getByRole('radio', { name: 'A3 对折' }).isVisible() && await page.getByLabel('学生（可选）').isVisible())
  await page.reload()
  await page.locator('.eqb-bottom-tabs').waitFor()
  check('the last tab is remembered for the session', (await selectedTab()) === '设置')

  // 9
  await page.setViewportSize({ width: 641, height: 900 })
  await settle()
  check('641 wide is the desktop skeleton (no tabs, page rail and band back)',
    await page.locator('.eqb-bottom-tabs').count() === 0 && await page.locator('.draft-page-rail').count() === 1 && await page.locator('.draft-band').count() === 1)

  // 首页（真 App，接口是假的，BUB-822、BUB-326）：和加题面板说法一致；整卷加入取整套、按卷面先后、一次请求，撤销一次移出。
  draft.items = [item(1)]
  await page.setViewportSize({ width: 390, height: 664 })
  await page.goto(new URL('/?view=browse', url).href)
  const homeRow = name => page.locator('.concierge-paper-row').filter({ hasText: name })
  const whole = page.locator('.whole-paper-draft-add')
  const toast = page.locator('.whole-paper-draft-toast')
  const pill = count => page.waitForFunction(n => document.querySelector('.basket-chip')?.textContent.includes(n), String(count))
  const openOnline = async () => {
    await homeRow('海洋联考').waitFor()
    if (!await whole.count()) await homeRow('海洋联考').locator('[aria-controls]').first().tap()
    await whole.waitFor()
  }
  await openOnline()
  check('home describes the same papers the same way as 加题', JSON.stringify(await offlineMarks(page)) === panelMarks, JSON.stringify(await offlineMarks(page)))
  check('the whole-paper button is 44 tall on a phone', (await box(whole)).height >= 44)
  await page.waitForTimeout(600)
  check('opening a paper on home asks the server to prepare that paper, once', prepared.length === 1 && prepared[0] === BANK.find(g => g.id === 'bank-A').canonicalPaperId, JSON.stringify(prepared))
  const sent = () => writes.slice(homeWrites).map(w => `${w.pathname.split('/').slice(3).join('/')} ${(w.body.groupIds ?? w.body.itemIds).join(',')}`)
  const homeWrites = writes.length
  failBatch = true
  await whole.tap()
  await toast.filter({ hasText: '没成功' }).waitFor()
  check('a refused batch says so and adds nothing', draft.items.length === 1 && await toast.getByRole('button', { name: '撤销' }).count() === 0, await toast.textContent())
  failBatch = false
  await whole.tap()
  await toast.filter({ hasText: '已加入 2 组' }).waitFor()
  await pill(3)
  check('the whole paper goes in paper order in one request, the unprintable group is named',
    sent()[1] === 'current/items/batch bank-A,bank-B' && sent().length === 2 && /暂不可组卷/.test(await toast.textContent()), JSON.stringify([sent(), await toast.textContent()]))
  await toast.getByRole('button', { name: '撤销' }).tap()
  await toast.filter({ hasText: '已移出 2 组' }).waitFor()
  await pill(1)
  check('undo takes the whole batch out in one request and leaves the rest', sent().length === 3 && sent()[2] === 'A/items/remove whole-bank-A,whole-bank-B'
    && draft.items.map(i => i.id).join() === 'A-1', JSON.stringify(sent()))
  await whole.tap()
  await toast.filter({ hasText: '已加入 2 组' }).waitFor()
  await whole.tap()
  await toast.filter({ hasText: '都已在草稿卷' }).waitFor()
  check('a second tap sends nothing and says so', sent().length === 4, JSON.stringify(sent()))
  draft.items = [item(1)]
  loseBatchReply = true
  await page.reload()
  await openOnline()
  await whole.tap()
  await toast.filter({ hasText: '整卷已在草稿卷' }).waitFor()
  await pill(3)
  check('a lost reply that did land is read back: no count, no undo, never sent twice', sent().length === 5
    && await toast.getByRole('button', { name: '撤销' }).count() === 0, JSON.stringify([sent(), await toast.textContent()]))

  check('no page errors', errors.length === 0, errors.join('\n'))
} catch (error) {
  failed += 1
  console.error(`FAIL unexpected: ${error.stack || error}`)
  if (errors.length) console.error(errors.join('\n'))
  if (process.env.DRAFT_PHONE_SHOT) await page.screenshot({ path: process.env.DRAFT_PHONE_SHOT }).catch(() => {})
} finally {
  await browser.close()
  await server.close()
}
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
