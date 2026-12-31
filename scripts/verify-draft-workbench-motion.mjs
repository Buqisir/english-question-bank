#!/usr/bin/env node
// verify-resource: browser-render
// BUB-376 第 3 步「两拍」和「没排成，已恢复」（Owner 2026-12-06 定稿）。真 React DOM、真服务调用，API 是合成的，
// 卷面走 A4 打印面（iframe），和 verify-draft-workbench-selection 同一种搭法。
//
// 查的事：
//  1. 第一拍：从「更多」里下移，保存回来之前那一组在旧页上压到 60%，操作带标上 busy（带子留着、能点）。
//  2. 第二拍：新页换上时旧页盖在上面淡走（.draft-preview-leaving，随后卸掉）；挪过的那一组仍选中，落地不闪
//     （草稿卷第二轮 Owner 2026-12-10 去掉落地闪：框跟着那一组走，本身就说明它在这儿）。
//  3. 键盘 Alt+↓ 挪：落地不闪。
//  4. 删：第一拍删的那一组压到 30%；新页换上后，选中的下一组在屏幕上的位置不变（窗口跟着滚，旧页反着挪）；删不闪。
//  5. 撤销删：被撤回的那一组选中、在屏幕里，落地不闪。
//  6. 挪了以后排版失败：题组表退回原来的顺序（再发一次 PATCH），左栏回到原样，提示「没排成，已恢复」不自己消失、
//     带「重试」，卷面不写「卷面没刷新」；点「重试」再挪一次，排好后提示收起。
//  7. 删了以后排版失败：那一组放回原位（restore），提示同上；「重试」再删一次。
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
    name: 'draft-workbench-motion', enforce: 'pre',
    configureServer(vite) {
      vite.middlewares.use('/draft-workbench-motion-test', async (req, res, next) => {
        if (req.url.includes('?')) return next()
        res.setHeader('content-type', 'text/html')
        res.end(await vite.transformIndexHtml('/draft-workbench-motion-test', `<div id="root"></div><script type="module">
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
const url = `http://127.0.0.1:${server.httpServer.address().port}/draft-workbench-motion-test`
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
const draft = { id: 'A', title: 'Draft A', items: [1, 2, 3, 4, 5, 6, 7].map(item), itemCount: 7, totalQuestions: 7,
  printForm: 'a4', printHtml: '', studentLabel: null }
const writes = []
let restoreSeq = 10
let saveDelay = 0
let failNextPagination = false
let paginations = 0
let paginationDelay = 0
// 三组一页，每组 300 高。
function paginatedHtml() {
  const groups = draft.items.map(i => i.groupId)
  const pages = []
  for (let i = 0; i < groups.length; i += 3) pages.push(groups.slice(i, i + 3))
  return `<html><body style="margin:0;background:#eee">${pages.map(ids => `
    <div class="preview-page" style="width:794px;height:1123px;background:#fff;margin:0 0 24px;padding-top:30px;box-sizing:border-box">
      ${ids.map(id => `<section class="question-group" data-group-id="${id}" style="height:300px;margin:0 60px 24px">${id}</section>`).join('')}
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
    if (paginationDelay) await new Promise(resolve => setTimeout(resolve, paginationDelay))
    if (failNextPagination) {
      failNextPagination = false
      return route.fulfill({ status: 500, json: { error: 'Synthetic pagination failure' } })
    }
    return json({ paginatedHtml: paginatedHtml(), pageCount: Math.ceil(draft.items.length / 3), pageBreakSuggestions: [] })
  }
  return json({ draftPaper: structuredClone(draft) })
})

const shown = 'iframe[title="草稿卷 A4 预览"]'
const frame = () => page.frameLocator(shown)
const settle = (ms = 350) => page.waitForTimeout(ms)
const railOrder = () => page.evaluate(() => (document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').filter(Boolean))
const opacityIn = (groupId) => page.evaluate(([sel, id]) => {
  const doc = document.querySelector(sel)?.contentDocument
  const el = doc?.querySelector(`[data-group-id="${id}"]`)
  return el ? Number(doc.defaultView.getComputedStyle(el).opacity) : null
}, [shown, groupId])
// 落地闪 2026-12-10 去掉：框上不该再有 data-flash，也不该挂任何 CSS 动画。
const flashing = () => page.evaluate(() => [...new Set([...document.querySelectorAll('.draft-selection-ring')].filter(r => r.hasAttribute('data-flash') || getComputedStyle(r).animationName !== 'none').map(r => r.dataset.ringGroupId))])
const selected = () => page.evaluate(() => [...new Set([...document.querySelectorAll('.draft-selection-ring[data-state="selected"]')].map(r => r.dataset.ringGroupId))])
const screenTop = async (groupId) => (await frame().locator(`[data-group-id="${groupId}"]`).boundingBox())?.y ?? null
// 等第二拍：新页换上、量好、选中框回来。
const landed = async () => {
  await page.waitForFunction(() => !document.querySelector('.eqb-object-toolbar[data-busy]') && document.querySelectorAll('.draft-selection-ring').length > 0)
  await settle(80)
}
async function select(groupId) {
  await frame().locator(`[data-group-id="${groupId}"]`).click()
  await page.waitForFunction(id => document.querySelector(`.draft-object-toolbar-anchor[data-draft-tools-group-id="${id}"]`), groupId)
  await settle(200)
}
async function menu(label) {
  await page.locator('.draft-object-toolbar-anchor').getByRole('button', { name: label, exact: true }).click()
}

try {
  await page.goto(url)
  await frame().locator('[data-group-id="group-A-2"]').waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.draft-selection-ring').length >= 7)
  await settle()

  // 1. 第一拍
  await select('group-A-2')
  saveDelay = 500
  const sawLeaving = page.waitForFunction(() => document.querySelector('iframe.draft-preview-leaving'), null, { timeout: 4000, polling: 'raf' })
    .then(() => true, () => false)
  await menu('下移')
  await settle(150)
  // BUB-467「按下的不丢」：卷面等新版时组不变淡、操作带不上锁；「正在重排」过 400ms 才出。
  check('beat 1: the moved group keeps full strength on the old page (no dim)', await opacityIn('group-A-2') === 1, String(await opacityIn('group-A-2')))
  check('beat 1: the band toolbar is never locked while the paper catches up', await page.locator('.eqb-object-toolbar[data-busy]').count() === 0
    && await page.locator('.draft-object-toolbar-anchor .draft-group-up[aria-disabled="true"]').count() === 0)
  check('beat 1: 正在重排 is not shown in the first 400ms', await page.locator('.draft-band-wait').count() === 0)
  // 2. 第二拍
  check('beat 2: the old page stays on top and fades out as the new one swaps in', await sawLeaving)
  await landed()
  check('beat 2: the moved group lands without a flash', (await flashing()).length === 0, JSON.stringify(await flashing()))
  check('beat 2: it stays selected', JSON.stringify(await selected()) === '["group-A-2"]')
  check('beat 2: the old page is unmounted after its fade', await page.waitForFunction(() => !document.querySelector('iframe.draft-preview-leaving'), null, { timeout: 600 }).then(() => true, () => false))
  check('beat 2: the new layout is on the paper', JSON.stringify(await railOrder()) === JSON.stringify(['group-A-1', 'group-A-3', 'group-A-2', 'group-A-4', 'group-A-5', 'group-A-6', 'group-A-7']))
  await settle(1400)
  check('still no flash a moment later', (await flashing()).length === 0)

  // 3. 键盘挪不闪
  saveDelay = 200
  await frame().locator('[data-group-id="group-A-2"]').focus()
  await page.keyboard.press('Alt+ArrowUp')
  await page.waitForFunction(() => document.querySelector('.eqb-object-toolbar[data-busy]'), null, { timeout: 2000 }).catch(() => {})
  await landed()
  check('Alt+↑ moves the group back', JSON.stringify((await railOrder()).slice(0, 3)) === '["group-A-1","group-A-2","group-A-3"]', JSON.stringify(await railOrder()))
  check('a keyboard move lands without a flash', (await flashing()).length === 0)

  // 4. 删：下一组钉在原处
  await page.evaluate(() => window.scrollTo(0, 0))
  await frame().locator('[data-group-id="group-A-4"]').scrollIntoViewIfNeeded()
  await page.evaluate(() => window.scrollBy(0, 200))
  await settle()
  await select('group-A-4')
  const before = await screenTop('group-A-5')
  // 删除改成原地收拢（Owner 2026-12-06 12:12）：删的组淡出、高度收成 0，下一组跟着滑上来，选中框跟着走；
  // 新卷面哪怕 0.1 秒就回来，也等收拢走完（360ms）才换；换页那一下下一组不跳。每一帧记下一组的字和选中框在屏幕上的位置。
  saveDelay = 100
  await page.evaluate(() => {
    const samples = []
    window.__collapseSamples = samples
    const start = performance.now()
    const step = () => {
      const iframe = document.querySelector('iframe[title="草稿卷 A4 预览"]')
      const el = iframe?.contentDocument?.querySelector('[data-group-id="group-A-5"]')
      const ring = document.querySelector('.draft-selection-ring[data-ring-group-id="group-A-5"]')
      const box = iframe?.getBoundingClientRect()
      const scale = box && iframe.offsetHeight ? box.height / iframe.offsetHeight : 1
      samples.push({
        t: performance.now() - start,
        text: el && box ? box.top + el.getBoundingClientRect().top * scale : null,
        ring: ring ? ring.getBoundingClientRect().top : null,
        leaving: Boolean(document.querySelector('iframe.draft-preview-leaving')),
        removed: !iframe?.contentDocument?.querySelector('[data-group-id="group-A-4"]'),
      })
      if (performance.now() - start < 1600) requestAnimationFrame(step)
    }
    window.__collapseStart = () => requestAnimationFrame(step)
  })
  await page.evaluate(() => window.__collapseStart())
  await menu('移除')
  await settle(120)
  const midOpacity = await opacityIn('group-A-4')
  check('beat 1: the removed group fades out (not a fixed dim)', midOpacity !== null && midOpacity < 0.9 && midOpacity > 0, String(midOpacity))
  await page.waitForFunction(() => !document.querySelector('iframe[title="草稿卷 A4 预览"]')?.contentDocument?.querySelector('[data-group-id="group-A-4"]'))
  await landed()
  await settle(1300)
  const samples = await page.evaluate(() => window.__collapseSamples)
  const firstSwap = samples.find((sample) => sample.leaving || sample.removed)
  check('the new layout waits until the collapse has run (≥ 340ms)', firstSwap !== undefined && firstSwap.t >= 340, String(firstSwap?.t))
  const tops = samples.filter((sample) => sample.text !== null)
  const lowest = Math.min(...tops.map((sample) => sample.text))
  check('the next group slides up into the gap', before !== null && lowest < before - 20, JSON.stringify({ before, lowest }))
  const backJumps = tops.slice(1).filter((sample, i) => sample.text - tops[i].text > 2)
  check('the next group never jumps back down (collapse, swap and landing are one motion)', backJumps.length === 0, JSON.stringify(backJumps.slice(0, 3)))
  const ringGaps = samples.filter((sample) => sample.text !== null && sample.ring !== null).map((sample) => sample.ring - sample.text)
  // 框的上沿最多到和上一组之间空白的中线（selectionRingBox），收拢途中这段空白会变，差到上下留白 10px 都正常；慢一拍时差几十像素
  check('the selection ring follows the next group while it slides', ringGaps.length > 5 && Math.max(...ringGaps) - Math.min(...ringGaps) < 12, JSON.stringify([Math.min(...ringGaps), Math.max(...ringGaps)]))
  check('no whole-paper dark mask while waiting', await page.evaluate(() => !document.querySelector('.draft-a4-wait.is-slow') || getComputedStyle(document.querySelector('.draft-a4-wait')).backgroundColor === 'rgba(0, 0, 0, 0)'))
  const after = await screenTop('group-A-5')
  check('after a removal the next group is selected', JSON.stringify(await selected()) === '["group-A-5"]', JSON.stringify(await selected()))
  check('after a removal the next group stays where the collapse left it', after !== null && Math.abs(after - tops.at(-1).text) < 3, JSON.stringify({ after, last: tops.at(-1).text }))
  check('a removal does not flash', (await flashing()).length === 0)

  // 5. 撤销删：落地不闪
  saveDelay = 200
  await page.locator('.draft-undo-toast').getByRole('button', { name: '撤销' }).click()
  await frame().locator('[data-group-id="group-A-4"]').waitFor()
  await landed()
  check('undo puts the group back and selects it', JSON.stringify(await selected()) === '["group-A-4"]', JSON.stringify(await selected()))
  check('the restored group lands without a flash', (await flashing()).length === 0, JSON.stringify(await flashing()))
  const restoredTop = await screenTop('group-A-4')
  check('the restored group is on screen', restoredTop !== null && restoredTop > 0 && restoredTop < 900, String(restoredTop))
  await settle(1400)

  // 6. 挪了以后排版失败：退回
  saveDelay = 0
  const original = await railOrder()
  await select('group-A-2')
  failNextPagination = true
  let writesBefore = writes.length
  await menu('下移')
  await page.locator('.draft-rollback-toast').getByText('没排成，已恢复').waitFor()
  await page.locator('.draft-rollback-toast').getByRole('button', { name: '重试' }).waitFor()
  await settle(400)
  const patches = writes.slice(writesBefore).filter(w => w.method === 'PATCH')
  check('a failed repaginate after a move saves the old order back', patches.length === 2
    && JSON.stringify(patches[1].body.items.map(i => i.id)) === JSON.stringify(original.map(g => draft.items.find(i => i.groupId === g).id)),
  JSON.stringify(patches))
  check('the rail is back to the old order', JSON.stringify(await railOrder()) === JSON.stringify(original), JSON.stringify(await railOrder()))
  check('the paper does not say it is outdated', await page.locator('.draft-a4-wait.is-outdated').count() === 0)
  await settle(1500)
  check('the rollback toast stays until it is dealt with', await page.locator('.draft-rollback-toast').getByText('没排成，已恢复').count() === 1)
  writesBefore = writes.length
  await page.locator('.draft-rollback-toast').getByRole('button', { name: '重试' }).click()
  await page.waitForFunction(() => !document.querySelector('.draft-rollback-toast')?.textContent?.includes('没排成'))
  await landed()
  check('重试 makes the move again', JSON.stringify((await railOrder()).slice(0, 3)) === '["group-A-1","group-A-3","group-A-2"]', JSON.stringify(await railOrder()))
  check('重试 sends one order write', writes.slice(writesBefore).filter(w => w.method === 'PATCH').length === 1)

  // 7. 删了以后排版失败：放回
  await select('group-A-3')
  failNextPagination = true
  writesBefore = writes.length
  await menu('移除')
  await page.locator('.draft-rollback-toast').getByRole('button', { name: '重试' }).waitFor()
  await settle(300)
  const restores = writes.slice(writesBefore).filter(w => w.method === 'POST')
  check('a failed repaginate after a removal puts the group back', restores.length === 1 && restores[0].body.groupId === 'group-A-3', JSON.stringify(writes.slice(writesBefore)))
  check('the rail has the group again', (await railOrder()).includes('group-A-3'))
  writesBefore = writes.length
  await page.locator('.draft-rollback-toast').getByRole('button', { name: '重试' }).click()
  await page.waitForFunction(() => !(document.querySelector('.draft-page-rail')?.dataset.draftOrder ?? '').split(' ').includes('group-A-3'))
  await landed()
  check('重试 removes it again', writes.slice(writesBefore).filter(w => w.method === 'DELETE').length === 1 && !(await railOrder()).includes('group-A-3'))

  // 8. 按下的不丢（BUB-467，替换原来的「忙时不收、在原处说为什么」）：卷面在排时连点两下「下移」，两下都算，
  //    合成最多两次写（第一次 + 合并后的一次），结构栏立刻挪两格；过 400ms 操作带说「正在重排」。
  await select('group-A-1')
  paginationDelay = 1500
  writesBefore = writes.length
  const orderBeforeBurst = await railOrder()
  await page.locator('.draft-object-toolbar-anchor .draft-group-down').click()
  await page.locator('.draft-object-toolbar-anchor .draft-group-down').click()
  check('two presses while the paper is busy both move the rail at once', (await railOrder()).indexOf('group-A-1') === orderBeforeBurst.indexOf('group-A-1') + 2, JSON.stringify(await railOrder()))
  await page.locator('.draft-band-wait').getByText('正在重排').waitFor({ timeout: 3000 })
  check('正在重排 shows on the band once the wait passes 400ms', true)
  await landed()
  await settle(1800)
  const burstPatches = writes.slice(writesBefore).filter(w => w.method === 'PATCH')
  check('…and the presses coalesce into at most two order writes', burstPatches.length >= 1 && burstPatches.length <= 2, JSON.stringify(burstPatches.length))
  check('…ending two places down', JSON.stringify(burstPatches.at(-1)?.body.items.map(i => i.id).indexOf(draft.items.find(i => i.groupId === 'group-A-1').id)) === JSON.stringify(orderBeforeBurst.indexOf('group-A-1') + 2), JSON.stringify(burstPatches.at(-1)?.body))
  // 排版太久（过 8 秒上限）：当没排成，退回原样、给「重试」，不让工具条一直灰着。
  paginationDelay = 12000
  const orderBeforeSlow = JSON.stringify(await railOrder())
  await page.locator('.draft-object-toolbar-anchor .draft-group-down').click()
  await page.locator('.draft-rollback-toast').getByText('没排成，已恢复').waitFor({ timeout: 11000 })
  paginationDelay = 0
  await page.waitForFunction(() => !document.querySelector('.draft-band-wait'), null, { timeout: 15000 })
  check('a repaginate past the 8s cap turns into 没排成，已恢复 · 重试 and the order goes back', JSON.stringify(await railOrder()) === orderBeforeSlow, JSON.stringify({ before: orderBeforeSlow, after: await railOrder() }))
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
