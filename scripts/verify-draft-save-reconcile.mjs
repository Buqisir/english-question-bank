#!/usr/bin/env node
// 草稿卷「存上了却说没成功」和「连按丢一步」（BUB-628 第 2–4 次）：真浏览器、真 services/draftPapers.ts、假接口自编数据。
// 十一种改动：前置分页、纸张、学生姓名、卷名、移动、移除、撤销移除、换篇、撤销换篇、换篇栏加入、右栏加题。每种查：
//   回信丢了但服务器存上了：不报错，屏幕留着新的，和服务器一样；
//   没送到、被服务器拒绝：报没成功，屏幕退回服务器的样子（输入框里的字留着，方便再试）；
//   回信丢了、重新读也读不到：写「待核实」和「核实保存结果」，不说没成功；点一下核实完恢复正常。
// 另查：前置分页连点两下回到原样、两组连着点都存上；学生姓名没存完就改回原样也会存；改了别的「撤销替换」就收起；
// 移除、换篇、加入还在路上时接着按别的，每一下都算数；一笔没存上、后一笔存上了，没成功的话和「重试」还在；
// 换篇、加入没成时，紧接着对新那篇按的一起作废；没存上的那一步从撤销栈和「已……」提示里收回，前面的照样撤得到；改完卷名马上返回、换草稿、关网页，改名不丢；手机宽度走同一条路。
// 用法：node scripts/verify-draft-save-reconcile.mjs [--shots <目录>] [--only <名字里的字，几个用 | 隔开>] [--part 1/3]（几份同时跑）
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { draftEditFingerprint } from '../shared/draftEditFingerprint.mjs'
import { chromium } from '../app/node_modules/playwright/index.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const flag = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null)
const shotsDir = flag('--shots')
const only = flag('--only')
const [part, parts] = (flag('--part') ?? '1/1').split('/').map(Number)

// 关网页那一下发出去的请求 Playwright 的 route 拦不到，由服务器这边收。
const afterClose = []
const server = await createServer({
  root: path.join(rootDir, 'app'), logLevel: 'error', server: { port: 0, host: '127.0.0.1', watch: null },
  plugins: [{
    name: 'draft-save-reconcile', enforce: 'pre',
    configureServer(vite) {
      vite.middlewares.use('/api/draft-papers/A', async (req, res, next) => {
        if (req.method !== 'PATCH') return next()
        let body = ''
        for await (const chunk of req) body += chunk
        afterClose.push(JSON.parse(body))
        res.end('{}')
      })
      vite.middlewares.use('/draft-save-test', async (req, res, next) => {
        if (req.url.includes('?')) return next()
        res.setHeader('content-type', 'text/html')
        res.end(await vite.transformIndexHtml('/draft-save-test', `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module">
          import React from 'react'
          import { createRoot } from 'react-dom/client'
          import '/src/index.css'
          import '/src/App.css'
          import { DraftPaperWorkbench } from '/src/features/draft-paper/DraftPaperWorkbench.tsx'
          history.replaceState(null, '', location.pathname + '?surface=print')
          const root = createRoot(document.getElementById('root'))
          root.render(React.createElement(DraftPaperWorkbench, {
            draftPaperId: 'A', onBackToWorkbench() { root.unmount() }, shellNav: { user: null, onLogout() {} },
            questionGroupById: new Map([['candidate', { id: 'candidate', title: 'Passage candidate', groupType: 'reading', questionCount: 1 }]]),
          }))
        </script>`))
      })
    },
  }],
})
await server.listen()
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
const url = `http://127.0.0.1:${server.httpServer.address().port}/draft-save-test`

const item = (n) => ({
  id: `A-${n}`, draftPaperId: 'A', groupId: `g${n}`, orderIndex: n, pageBreakBefore: false, printReady: true, groupMissing: false,
  questionGroup: { id: `g${n}`, title: `Group ${n}`, groupType: 'reading', questionCount: 1 },
})
const candidate = (id) => ({
  id, title: `Passage ${id}`, passageTitle: `Passage ${id}`, source: 'Paper Z', paperName: 'Paper Z', sourceType: 'mock', year: 2026, region: '全国', section: '',
  summary: '', groupType: 'reading', questionCount: 1, difficulty: 'medium', tags: [], topicLabels: [], hit: '', answerPreview: '', defaultScore: 5,
  canAddToDraftPaper: true, draftPaperButtonState: 'add', currentDraftPaperId: 'A', printUnavailableReason: null,
})
const groupOf = (id) => (id.startsWith('g') ? item(Number(id.slice(1))).questionGroup : candidate(id))

// fate：下一次写的命运 ok / lost（存上了没回信）/ undelivered（没送到）/ refused（400）；readable=false 时重新读也读不到。
async function open(viewport, stored = {}) {
  const renumber = (items) => items.map((entry, index) => ({ ...entry, orderIndex: index + 1 }))
  const page = await browser.newPage({ viewport, deviceScaleFactor: shotsDir ? 2 : 1, hasTouch: viewport.width < 700, isMobile: viewport.width < 700 })
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  const s = {
    page, writes: [], candidates: ['candidate'], fate: 'ok', readable: true, delay: 0,
    d: { id: 'A', title: 'Draft A', items: [1, 2, 3, 4].map(item), itemCount: 4, totalQuestions: 4, printForm: 'a4', printHtml: '', studentLabel: null, ...stored },
  }
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    const json = (value) => route.fulfill({ json: value })
    if (pathname.includes('similar')) {
      return json({ seedProfile: { groupType: 'reading' }, results: s.candidates.map((groupId) => ({ groupId, title: 'reading.b', reasons: [] })), groupCards: s.candidates.map(candidate), poolStats: { totalInPool: s.candidates.length, returned: s.candidates.length } })
    }
    if (pathname === '/api/question-groups') return json({ questionGroups: [candidate('candidate')] })
    if (pathname.endsWith('/pagination')) {
      return json({
        paginatedHtml: `<html><head><style>.question-group{height:200px}</style></head><body><div class="preview-page" style="height:1100px">${s.d.items.map((entry) => `<section class="question-group" data-group-id="${entry.groupId}">${entry.groupId}</section>`).join('')}</div></body></html>`,
        pageCount: 1, pageBreakSuggestions: [],
      })
    }
    if (request.method() !== 'GET') {
      const body = request.postDataJSON()
      const { fate } = s
      s.writes.push({ method: request.method(), pathname, body })
      if (s.delay) await new Promise((resolve) => setTimeout(resolve, s.delay))
      if (fate === 'undelivered') return route.abort('connectionreset')
      if (fate === 'refused') return route.fulfill({ status: 400, json: { error: '服务器没收下' } })
      if (pathname.endsWith('/replace')) {
        const entry = s.d.items.find((candidate) => pathname.includes(`/${candidate.id}/`))
        if (body.expectedFingerprint !== draftEditFingerprint(s.d)) return route.fulfill({ status: 409, json: { error: 'changed' } })
        Object.assign(entry, { id: body.replacementItemId, groupId: body.targetGroupId, questionGroup: groupOf(body.targetGroupId) })
      } else if (request.method() === 'POST' && pathname.endsWith('/A/items')) {
        const items = [...s.d.items]
        items.splice(body.insertIndex ?? items.length, 0, { ...item(9), id: `added-${body.groupId}`, groupId: body.groupId, questionGroup: groupOf(body.groupId) })
        s.d.items = renumber(items)
      } else if (request.method() === 'DELETE') {
        const entry = s.d.items.find((candidate) => candidate.id === pathname.split('/').at(-1))
        s.d.items = renumber(s.d.items.filter((candidate) => candidate !== entry))
        if (fate === 'ok') return json({ draftPaper: structuredClone(s.d), removed: { itemId: entry.id, groupId: entry.groupId, orderIndex: entry.orderIndex, pageBreakBefore: entry.pageBreakBefore } })
      } else if (pathname.endsWith('/items/restore')) {
        const items = [...s.d.items]
        items.splice(body.orderIndex - 1, 0, { ...item(9), groupId: body.groupId, questionGroup: groupOf(body.groupId), id: `restored-${s.writes.length}`, pageBreakBefore: body.pageBreakBefore })
        s.d.items = renumber(items)
      } else if (body.items) {
        assert.equal(body.expectedFingerprint, draftEditFingerprint(s.d), '移动要带上当时的编辑指纹')
        s.d.items = renumber(body.items.map((wanted) => ({ ...s.d.items.find((entry) => entry.id === wanted.id), pageBreakBefore: wanted.pageBreakBefore })))
      } else if (pathname.includes('/items/')) {
        Object.assign(s.d.items.find((entry) => entry.id === pathname.split('/').at(-1)), body)
      } else {
        for (const key of ['title', 'printForm', 'studentLabel']) if (key in body) s.d[key] = body[key] || null
      }
      return fate === 'lost' ? route.abort('connectionreset') : json({ draftPaper: structuredClone(s.d) })
    }
    if (pathname === '/api/draft-papers') return json({ draftPapers: [s.d, { ...s.d, id: 'B', title: 'Draft B' }] })
    if (pathname === '/api/draft-papers/B') return json({ draftPaper: { ...structuredClone(s.d), id: 'B', title: 'Draft B' } })
    return s.readable ? json({ draftPaper: structuredClone(s.d) }) : route.abort('connectionreset')
  })
  await page.goto(url)
  await page.locator('.draft-save-status').first().waitFor({ state: 'attached' })
  await page.frameLocator('iframe[title^="草稿卷"]').first().locator('[data-group-id="g1"]').waitFor()
  s.status = () => page.locator('.draft-save-status').first().innerText().then((text) => text.replace(/[.\s]+$/, ''))
  s.waitStatus = (text) => page.waitForFunction((want) => document.querySelector('.draft-save-status')?.textContent.startsWith(want), text)
  // 页面上所有「没成功」的话（顶栏下那行、底部提示）。
  s.failures = async () => (await page.locator('.eqb-notice, .eqb-toast[data-visible="true"]').allInnerTexts()).filter((text) => /没成功|没排成/.test(text))
  // 选中一组。保存途中卷面盖着「正在重排」，照样能选，所以直接把点击送到那一组。
  s.select = async (groupId) => {
    await page.frameLocator('iframe[title^="草稿卷"]').first().locator(`[data-group-id="${groupId}"]`).first().dispatchEvent('click')
    await page.getByRole('button', { name: '移除', exact: true }).first().waitFor()
  }
  // 眼前的顺序：电脑读页轨，手机读「结构」里的行。
  s.shownOrder = () => page.evaluate(() => {
    const rail = document.querySelector('.draft-page-rail')?.dataset.draftOrder
    return rail ? rail.split(' ').join(' ') : [...document.querySelectorAll('.draft-phone-structure [data-draft-group-id]')].map((row) => row.dataset.draftGroupId).join(' ')
  })
  // 查「撤销替换」收起时 g1 已经换成 candidate，照原来的写法比。
  s.order = () => s.shownOrder().then((order) => order.replace('candidate', 'g1'))
  s.storedOrder = () => s.d.items.map((entry) => entry.groupId).join(' ')
  s.serverOrder = () => s.storedOrder().replace('candidate', 'g1')
  // [选中的组, 框的中线落在哪一组上]。
  s.framed = () => page.evaluate(() => {
    const ring = document.querySelector('.draft-selection-ring[data-state="selected"]')
    const box = ring.getBoundingClientRect()
    const frame = document.querySelector('iframe[title^="草稿卷"]')
    const at = frame.getBoundingClientRect()
    const middle = (box.top + box.height / 2 - at.top) * (frame.offsetHeight / at.height)
    const under = [...frame.contentDocument.querySelectorAll('[data-group-id]')].find((el) => { const r = el.getBoundingClientRect(); return r.top <= middle && middle <= r.bottom })
    return [ring.dataset.ringGroupId, under?.dataset.groupId ?? null]
  })
  s.press = (name) => page.getByRole('button', { name, exact: true }).first().click()
  // 选中一组，打开换篇栏。
  s.openSwap = async (groupId) => {
    await s.select(groupId)
    await page.getByRole('button', { name: viewport.width < 700 ? '换篇' : '换篇：换一篇相似篇章', exact: true }).first().click()
    await s.replaceButton.first().waitFor()
  }
  s.replaceButton = page.getByRole('button', { name: '⇄ 替换这篇', exact: true })
  s.addButton = page.getByRole('button', { name: '＋ 加入', exact: true })
  s.undoReplace = page.locator('.draft-undo-toast[data-visible="true"]').filter({ hasText: '已替换这篇' }).getByRole('button', { name: /撤销/ })
  s.undo = page.locator('.draft-undo-toast[data-visible="true"]').getByRole('button', { name: '撤销', exact: true })
  s.wrote = async (count) => { for (let tries = 0; tries < 60 && s.writes.length < count; tries += 1) await page.waitForTimeout(50) }
  s.verifyButton = page.getByRole('button', { name: '核实保存结果', exact: true })
  return s
}

const settings = (s) => s.page.locator('.draft-settings-toggle').first().click()
const EDITS = {
  前置分页: {
    prepare: (s) => s.select('g3'),
    act: (s) => s.page.getByRole('button', { name: '前置分页', exact: true }).first().click(),
    screen: async (s) => (await s.page.getByRole('button', { name: '前置分页', exact: true }).first().getAttribute('aria-pressed')) === 'true',
    server: (s) => s.d.items.find((entry) => entry.groupId === 'g3').pageBreakBefore,
    before: false, after: true,
  },
  纸张: {
    prepare: settings,
    act: (s) => s.page.getByText('A3 对折').first().click(),
    screen: async (s) => ((await s.page.getByRole('radio', { name: 'A3 对折' }).first().isChecked()) ? 'a3' : 'a4'),
    server: (s) => s.d.printForm,
    before: 'a4', after: 'a3',
  },
  学生姓名: {
    prepare: settings,
    act: async (s) => { const input = s.page.locator('.draft-student-field input'); await input.fill('Lee'); await input.blur() },
    screen: (s) => s.page.locator('.draft-student-field input').inputValue(),
    server: (s) => s.d.studentLabel ?? '',
    before: '', after: 'Lee', keepsText: true,
  },
  卷名: {
    prepare: async () => {},
    act: async (s) => {
      await s.page.locator('.topbar-page-title-editable').first().click()
      await s.page.keyboard.press('ControlOrMeta+a')
      await s.page.keyboard.type('New name')
      await s.page.keyboard.press('Enter')
      await s.page.waitForTimeout(500)
    },
    screen: async (s) => (await s.page.locator('.topbar-page-title').first().textContent()).trim(),
    server: (s) => s.d.title,
    before: 'Draft A', after: 'New name', keepsText: true,
  },
  移动: {
    prepare: (s) => s.select('g2'),
    act: (s) => s.press('下移'),
    screen: (s) => s.order(),
    server: (s) => s.serverOrder(),
    before: 'g1 g2 g3 g4', after: 'g1 g3 g2 g4',
  },
  移除: {
    prepare: (s) => s.select('g2'),
    act: (s) => s.press('移除'),
    screen: (s) => s.order(),
    server: (s) => s.serverOrder(),
    before: 'g1 g2 g3 g4', after: 'g1 g3 g4',
  },
  撤销移除: {
    prepare: async (s) => {
      await s.select('g2')
      await s.press('移除')
      await s.waitStatus('已保存')
      s.writes.length = 0
    },
    act: (s) => s.undo.click(),
    screen: (s) => s.order(),
    server: (s) => s.serverOrder(),
    before: 'g1 g3 g4', after: 'g1 g2 g3 g4',
  },
  换篇: {
    prepare: (s) => s.openSwap('g2'),
    act: (s) => s.replaceButton.click(),
    screen: (s) => s.shownOrder(),
    server: (s) => s.storedOrder(),
    before: 'g1 g2 g3 g4', after: 'g1 candidate g3 g4',
    // 存上了才有「撤销替换」，不管回信丢没丢。
    stored: (s) => s.undoReplace.waitFor(),
  },
  撤销换篇: {
    prepare: async (s) => {
      await s.openSwap('g2')
      await s.replaceButton.click()
      await s.undoReplace.waitFor()
      s.writes.length = 0
    },
    act: (s) => s.undoReplace.click(),
    screen: (s) => s.shownOrder(),
    server: (s) => s.storedOrder(),
    before: 'g1 candidate g3 g4', after: 'g1 g2 g3 g4',
  },
  换篇栏加入: {
    prepare: (s) => s.openSwap('g2'),
    act: (s) => s.addButton.click(),
    screen: (s) => s.shownOrder(),
    server: (s) => s.storedOrder(),
    before: 'g1 g2 g3 g4', after: 'g1 g2 candidate g3 g4',
    stored: (s) => s.page.locator('.eqb-toast[data-visible="true"]').filter({ hasText: '已加入草稿卷' }).waitFor(),
  },
  右栏加题: {
    prepare: async (s) => {
      await s.page.locator('.draft-band').getByRole('button', { name: '加题', exact: true }).click()
      await s.page.getByRole('searchbox', { name: '找题' }).or(s.page.getByRole('textbox', { name: '找题' })).first().fill('Passage candidate')
      await s.page.keyboard.press('Enter')
      await s.page.locator('.draft-add-results').getByRole('button', { name: /^加入草稿卷/ }).first().waitFor()
    },
    act: (s) => s.page.locator('.draft-add-results').getByRole('button', { name: /^加入草稿卷/ }).first().click(),
    screen: (s) => s.shownOrder(),
    server: (s) => s.storedOrder(),
    before: 'g1 g2 g3 g4', after: 'g1 g2 g3 g4 candidate',
    stored: (s) => s.page.locator('.draft-add-results').getByRole('button', { name: /撤回/ }).waitFor(),
    // 没成功由加入键自己说，顶栏不再报一遍。
    failed: async (s) => {
      await s.page.locator('.draft-add-results').getByText(/加入草稿卷没成功/).first().waitFor()
      assert.notEqual(await s.status(), '保存失败')
    },
  },
}
const MOVED_IN = ['换篇', '撤销换篇', '换篇栏加入', '右栏加题'] // 第 4 次搬的

const DESKTOP = { width: 1470, height: 801 }
const PHONE = { width: 390, height: 844 }
let failed = 0
let turn = 0
async function check(name, run, viewport = DESKTOP, stored = {}) {
  if (only && !only.split('|').some((part) => name.includes(part))) return
  turn += 1
  if (turn % parts !== part % parts) return
  let s
  try {
    s = await open(viewport, stored)
    await run(s)
    if (shotsDir) await s.page.screenshot({ path: path.join(shotsDir, `${name.replace(/[^\p{L}\p{N}]+/gu, '-')}.png`) })
    console.log(`PASS ${name}`)
  } catch (error) {
    failed += 1
    console.error(`FAIL ${name}: ${error.message.split('\n').slice(0, 6).join(' ')}`)
    if (shotsDir) await s?.page.screenshot({ path: path.join(shotsDir, `${name.replace(/[^\p{L}\p{N}]+/gu, '-')}-FAIL.png`) }).catch(() => {})
  } finally {
    await s?.page.close()
  }
}

async function reconcile(s, name, fate, readable) {
  const edit = EDITS[name]
  await edit.prepare(s)
  assert.equal(await edit.screen(s), edit.before)
  s.fate = fate
  s.readable = readable
  if (name === '移除') s.delay = 400 // 卷面收拢走完才知道结果
  await edit.act(s)
  if (fate === 'lost' && readable) {
    await s.waitStatus('已保存')
    assert.deepEqual([await edit.screen(s), edit.server(s), await s.failures()], [edit.after, edit.after, []], '服务器已经存上')
    await edit.stored?.(s)
  } else if (readable) {
    if (edit.failed) await edit.failed(s)
    else {
      await s.waitStatus('保存失败')
      assert.ok((await s.failures()).length > 0, '要说没成功')
    }
    // 「删除题组」是详情页从题库永久删掉的说法，这里只是移出本卷。
    assert.ok(!(await s.failures()).join().includes('删除'), '移出本卷不写「删除」')
    assert.deepEqual([await edit.screen(s), edit.server(s)], [edit.keepsText ? edit.after : edit.before, edit.before], '屏幕退回服务器的样子')
    if (name === '移除' && s.page.viewportSize().width > 700) {
      // 框圈着的就是操作带说的那一组，不然接着按「移除」会删错。
      await s.page.waitForTimeout(500)
      assert.deepEqual(await s.framed(), ['g3', 'g3'], '没移除成，选中框还圈着选中的那一组')
    }
  } else {
    await s.verifyButton.waitFor()
    // 底部那条不许被操作面板顶到顶栏上去。
    const toast = s.page.locator('.draft-fail-toast[data-visible="true"]')
    await toast.waitFor()
    await s.page.waitForTimeout(400)
    const box = await toast.boundingBox()
    assert.ok(box.y > 120 && box.y + box.height <= s.page.viewportSize().height, `底部提示在 ${Math.round(box.y)}`)
    assert.deepEqual([await s.status(), await edit.screen(s), await s.failures()], ['待核实', edit.after, []], '说不准时不说没成功')
    if (shotsDir) await s.page.screenshot({ path: path.join(shotsDir, `待核实-${name}-${s.page.viewportSize().width}.png`) })
    s.readable = true
    s.fate = 'ok'
    await s.verifyButton.click()
    await s.waitStatus('已保存')
    assert.deepEqual([await edit.screen(s), edit.server(s), await s.failures(), await s.verifyButton.count()], [edit.after, edit.after, [], 0])
    await edit.stored?.(s)
  }
  assert.equal(s.writes.length, 1, '只发一次，不重复发')
}

// 头一次打开要等 Vite 现编译整个工作台，机器忙时超过 8 秒：先开一次，不算进任何一项。
{
  const warm = await browser.newPage()
  await warm.goto(url, { timeout: 60000 })
  await warm.close()
}

for (const [name, edit] of Object.entries(EDITS)) {
  await check(`${name}：回信丢了但存上了`, (s) => reconcile(s, name, 'lost', true))
  await check(`${name}：没送到`, (s) => reconcile(s, name, 'undelivered', true))
  await check(`${name}：被拒绝`, (s) => reconcile(s, name, 'refused', true))
  await check(`${name}：回信丢了又读不到`, (s) => reconcile(s, name, 'lost', false))
}
for (const name of ['前置分页', '移动', '移除', '撤销移除', '换篇', '撤销换篇', '换篇栏加入']) {
  await check(`手机 ${name}：回信丢了但存上了`, (s) => reconcile(s, name, 'lost', true), PHONE)
  await check(`手机 ${name}：回信丢了又读不到`, (s) => reconcile(s, name, 'lost', false), PHONE)
}

// 每一下都要马上看得见，最后服务器和屏幕一样。
async function pressed(s, act, order) {
  await act()
  await s.page.waitForTimeout(60)
  assert.equal(await s.shownOrder(), order, '按下就看得见')
}
async function landed(s, writes) {
  await s.wrote(writes.length)
  await s.waitStatus('已保存')
  assert.deepEqual([s.storedOrder(), s.writes.map(({ method, pathname }) => `${method} ${pathname.replace(/^.*draft-papers\/A\/?/, '')}`)], [await s.shownOrder(), writes])
  assert.deepEqual(await s.failures(), [])
}
for (const viewport of [DESKTOP, PHONE]) {
  const on = viewport === PHONE ? '手机 ' : ''
  await check(`${on}连着移除两组，马上上移：三下都算数`, async (s) => {
    s.delay = 400
    await s.select('g1')
    await pressed(s, () => s.press('移除'), 'g2 g3 g4')
    await s.select('g2')
    await pressed(s, () => s.press('移除'), 'g3 g4')
    await s.select('g4')
    await pressed(s, () => s.press('上移'), 'g4 g3')
    await landed(s, ['DELETE items/A-1', 'DELETE items/A-2', 'PATCH '])
  }, viewport)
}
await check('上移、移除、再上移：都算数，顺序不乱', async (s) => {
  s.delay = 300
  await s.select('g4')
  await pressed(s, () => s.press('上移'), 'g1 g2 g4 g3')
  await s.select('g1')
  await pressed(s, () => s.press('移除'), 'g2 g4 g3')
  await s.select('g4')
  await pressed(s, () => s.press('上移'), 'g4 g2 g3')
  await landed(s, ['PATCH ', 'DELETE items/A-1', 'PATCH '])
})
await check('连按三下上移：第一下在路上，后两下合成一次请求', async (s) => {
  s.delay = 500
  await s.select('g4')
  await pressed(s, () => s.press('上移'), 'g1 g2 g4 g3')
  await pressed(s, () => s.press('上移'), 'g1 g4 g2 g3')
  await pressed(s, () => s.press('上移'), 'g4 g1 g2 g3')
  await landed(s, ['PATCH ', 'PATCH '])
})
// 前一笔被拒绝，后面排着的一笔存上了：「保存失败」和那句话留着（右栏加题由加入键自己说），老师下一次按下才清。
async function refusedThenSaved(s, name) {
  const edit = EDITS[name]
  await edit.prepare(s)
  s.fate = 'refused'
  s.delay = name === '纸张' ? 1500 : 700
  await edit.act(s)
  await s.wrote(1)
  if (name === '纸张') await s.page.waitForTimeout(700) // 换纸型的走位演完，操作带不再挪
  s.fate = 'ok'
  if (s.page.viewportSize().width < 700) await s.page.keyboard.press('Escape') // 换篇栏盖着卷面
  await s.select('g4')
  const next = name === '前置分页' ? '上移' : '前置分页' // 接着排序的话，后面那次排序会跟着作废
  await s.press(next)
  await s.wrote(2)
  // 后一笔已经发出去、还没回来：前一笔的结果刚知道。
  const kept = async (when) => {
    if (edit.failed) return edit.failed(s)
    assert.equal(await s.status(), '保存失败', when)
    assert.ok((await s.failures()).length > 0, `${when}，那句没成功还在`)
  }
  await s.page.waitForTimeout(200)
  await kept('后一笔正在发')
  await s.page.waitForTimeout(s.delay + 400)
  await kept('后一笔存上以后')
  assert.equal(s.writes.length, 2)
  assert.equal(await s.shownOrder(), s.storedOrder())
  if (next === '前置分页') assert.equal(s.d.items.find((entry) => entry.groupId === 'g4').pageBreakBefore, true, '后一笔存上了')
}
for (const name of Object.keys(EDITS)) await check(`${name}被拒绝，后一笔存上：没成功的话还在`, (s) => refusedThenSaved(s, name))
for (const name of ['移除', '换篇', '移动']) await check(`手机 ${name}被拒绝，后一笔存上：没成功的话还在`, (s) => refusedThenSaved(s, name), PHONE)
await check('两笔都被拒绝：两句都在；老师再按一下就清掉', async (s) => {
  s.fate = 'refused'
  s.delay = 500
  await s.select('g2')
  await s.press('移除')
  await s.wrote(1)
  await s.select('g4')
  await s.press('前置分页')
  await s.wrote(2)
  await s.page.waitForTimeout(900)
  const line = (await s.failures()).join()
  if (shotsDir) await s.page.screenshot({ path: path.join(shotsDir, '两句都在.png') })
  assert.match(line, /移除题组/)
  assert.match(line, /分页/)
  s.fate = 'ok'
  await s.press('前置分页')
  await s.page.waitForTimeout(60)
  assert.deepEqual([await s.status(), await s.failures()], ['保存中', []])
  await s.waitStatus('已保存')
})
await check('排序没排成，后一笔存上了：底部的「重试」还能把它排好', async (s) => {
  s.fate = 'refused'
  s.delay = 500
  await s.select('g2')
  await s.press('下移')
  await s.wrote(1)
  s.fate = 'ok'
  await s.select('g4')
  await s.press('前置分页')
  await s.wrote(2)
  await s.page.waitForTimeout(900)
  await s.press('重试')
  await s.wrote(3)
  await s.waitStatus('已保存')
  assert.deepEqual([await s.shownOrder(), s.storedOrder(), await s.failures()], ['g1 g3 g2 g4', 'g1 g3 g2 g4', []])
})
await check('换篇没送到，后一笔存上了：「重试」还能换上', async (s) => {
  await s.openSwap('g2')
  s.fate = 'undelivered'
  s.delay = 500
  await s.replaceButton.click()
  await s.wrote(1)
  s.fate = 'ok'
  await s.select('g4')
  await s.press('前置分页')
  await s.wrote(2)
  await s.page.waitForTimeout(900)
  await s.press('重试')
  await s.wrote(3)
  await s.undoReplace.waitFor()
  assert.deepEqual([await s.shownOrder(), s.storedOrder(), await s.failures()], ['g1 candidate g3 g4', 'g1 candidate g3 g4', []])
})
// 换篇没换成：紧接着对新那篇按的移除、前置分页没有对象了，撤销也不能把它带进卷里。
// （加入的那一组要等卷面排好才选得中，这时已经存上了；模块那边在 verify-draft-session 里查。）
for (const [name, viewport] of [['移除', DESKTOP], ['前置分页', DESKTOP], ['移除', PHONE]]) {
  await check(`${viewport === PHONE ? '手机 ' : ''}换篇被拒绝，紧接着对新那篇按${name}：一起作废，撤销也收回`, async (s) => {
    await s.openSwap('g2')
    s.fate = 'refused'
    s.delay = 1500
    await s.replaceButton.click()
    await s.page.waitForTimeout(100)
    if (viewport === PHONE) await s.page.keyboard.press('Escape')
    await s.press(name)
    await s.waitStatus('保存失败')
    s.fate = 'ok'
    await s.page.waitForTimeout(500)
    assert.deepEqual([await s.shownOrder(), s.storedOrder(), s.writes.length, await s.undo.count()], ['g1 g2 g3 g4', 'g1 g2 g3 g4', 1, 0])
    await s.page.keyboard.press('ControlOrMeta+z')
    await s.page.waitForTimeout(500)
    assert.deepEqual([s.storedOrder(), s.writes.length], ['g1 g2 g3 g4', 1], '没有可撤销的')
  }, viewport)
}
// 没存上的那一步从撤销栈里收回，前面存上的照样撤得到；没存上的撤销 / 重做回到原来的栈，可以再按一次。
const undoKey = (s) => s.page.keyboard.press('ControlOrMeta+z')
const redoKey = (s) => s.page.keyboard.press('ControlOrMeta+Shift+z')
const claims = async (s) => (await s.page.locator('.eqb-toast[data-visible="true"]').allInnerTexts()).filter((text) => /^\s*已/.test(text))
async function settledAt(s, order, status) {
  const now = async () => [await s.shownOrder(), s.storedOrder(), await s.status()]
  await s.page.waitForTimeout(400)
  for (let tries = 0; tries < 60 && String(await now()) !== String([order, order, status]); tries += 1) await s.page.waitForTimeout(50)
  assert.deepEqual(await now(), [order, order, status])
}
for (const [name, act] of [['移动', (s) => s.press('上移')], ['移动连按', async (s) => { await s.press('上移'); await s.press('上移'); await s.press('上移') }], ['移除', (s) => s.press('移除')], ['前置分页', (s) => s.press('前置分页')]]) {
  await check(`存上一次移动，再${name}被拒绝：撤销撤到前面那次移动`, async (s) => {
    await s.select('g1')
    await s.press('下移')
    await s.waitStatus('已保存')
    s.fate = 'refused'
    s.delay = 200
    await s.select('g4')
    await act(s)
    await settledAt(s, 'g2 g1 g3 g4', '保存失败')
    s.fate = 'ok'
    await undoKey(s)
    await settledAt(s, 'g1 g2 g3 g4', '已保存')
  })
}
await check('连按三下没排成，按「重试」排好了：撤销回到原来的顺序，再没有别的可撤', async (s) => {
  s.fate = 'refused'
  s.delay = 200
  await s.select('g4')
  for (let n = 0; n < 3; n += 1) await s.press('上移')
  await settledAt(s, 'g1 g2 g3 g4', '保存失败')
  s.fate = 'ok'
  await s.press('重试')
  await settledAt(s, 'g4 g1 g2 g3', '已保存')
  await undoKey(s)
  await settledAt(s, 'g1 g2 g3 g4', '已保存')
  assert.equal(await s.page.getByRole('button', { name: /^撤销/ }).first().isDisabled(), true)
})
for (const [name, act, after] of [
  ['移动', (s) => s.press('下移'), 'g1 g3 g2 g4'], ['移除', (s) => s.press('移除'), 'g1 g3 g4'],
  ['换篇', async (s) => { await s.openSwap('g2'); await s.replaceButton.click() }, 'g1 candidate g3 g4'],
]) {
  await check(`撤销${name}、重做${name}被拒绝：不说「已撤销」，再按一次就成`, async (s) => {
    s.delay = 200
    await s.select('g2')
    await act(s)
    await settledAt(s, after, '已保存')
    for (const [key, from, to] of [[undoKey, after, 'g1 g2 g3 g4'], [redoKey, 'g1 g2 g3 g4', after]]) {
      s.fate = 'refused'
      await key(s)
      await settledAt(s, from, '保存失败')
      assert.deepEqual((await claims(s)).filter((text) => /已撤销|已重做/.test(text)), [])
      s.fate = 'ok'
      await key(s)
      await settledAt(s, to, '已保存')
    }
  })
}
await check('点提示条撤销移除被拒绝，提示条收了以后，键盘照样撤得到', async (s) => {
  s.delay = 200
  await s.select('g2')
  await s.press('移除')
  await s.waitStatus('已保存')
  s.fate = 'refused'
  await s.undo.click()
  await settledAt(s, 'g1 g3 g4', '保存失败')
  await s.page.locator('.draft-undo-toast[data-visible="true"]').filter({ hasText: '撤销移除没成功' }).getByRole('button', { name: '重试', exact: true }).waitFor()
  s.fate = 'ok'
  await undoKey(s)
  await settledAt(s, 'g1 g2 g3 g4', '已保存')
})
await check('「撤销替换」没送到：「重试」撤成了，还能重做', async (s) => {
  await EDITS.撤销换篇.prepare(s)
  s.fate = 'undelivered'
  s.delay = 200
  await s.undoReplace.click()
  await settledAt(s, 'g1 candidate g3 g4', '保存失败')
  s.fate = 'ok'
  await s.press('重试')
  await settledAt(s, 'g1 g2 g3 g4', '已保存')
  await redoKey(s)
  await settledAt(s, 'g1 candidate g3 g4', '已保存')
})
// 拒绝回来得快、那一组还在收拢：放回来以后不能接着收，不然它没了高度，字和后一组叠在一起。
await check('移除被拒绝时那一组还在收拢：放回来的高度和原来一样', async (s) => {
  const height = () => s.page.locator('iframe:not(.draft-preview-loader):not(.draft-preview-leaving)').first().contentFrame()
    .locator('section.question-group[data-group-id="g3"]').first().evaluate((el) => el.getBoundingClientRect().height)
  const before = await height()
  assert.ok(before > 0)
  for (const delay of [40, 120, 200]) {
    s.fate = 'refused'
    s.delay = delay
    await s.select('g3')
    await s.press('移除')
    await settledAt(s, 'g1 g2 g3 g4', '保存失败')
    await s.page.waitForTimeout(700)
    assert.equal(await height(), before, `${delay} 毫秒时被拒绝`)
  }
})
// 底部那条停多久：没有键的 8 秒后收（没有关闭键），带「重试」「核实」的等着老师按。
const failToast = (s) => s.page.locator('.draft-fail-toast[data-visible="true"]')
await check('没有键的失败提示 8 秒后收，顶栏那句还在', async (s) => {
  s.fate = 'refused'
  await s.select('g2')
  await s.press('移除')
  await failToast(s).filter({ hasText: '移除题组没成功' }).waitFor()
  assert.equal(await failToast(s).getByRole('button').count(), 0)
  await s.page.waitForTimeout(6500)
  assert.equal(await failToast(s).count(), 1, '6.5 秒时还在')
  await s.page.waitForTimeout(3000)
  assert.equal(await failToast(s).count(), 0, '9.5 秒时已经收了')
  await s.waitStatus('保存失败')
  assert.ok((await s.failures()).some((text) => text.includes('移除题组没成功')), '顶栏那句还在')
}, PHONE)
await check('带「重试」的失败提示 10 秒后还在', async (s) => {
  await EDITS.换篇.prepare(s)
  s.fate = 'undelivered'
  await EDITS.换篇.act(s)
  const retry = failToast(s).getByRole('button', { name: '重试', exact: true })
  await retry.waitFor()
  await s.page.waitForTimeout(10000)
  assert.equal(await retry.count(), 1)
})
await check('前面移出的还等着撤销：「待核实」10 秒后还在，核实完「撤销」回来', async (s) => {
  await s.select('g2')
  await s.press('移除')
  await s.waitStatus('已保存')
  await s.undo.waitFor()
  s.fate = 'lost'
  s.readable = false
  await s.select('g3')
  await s.press('移除')
  const verify = failToast(s).getByRole('button', { name: '核实', exact: true })
  await verify.waitFor()
  await s.page.waitForTimeout(10000)
  assert.equal(await verify.count(), 1)
  s.fate = 'ok'
  s.readable = true
  await verify.click()
  await s.undo.waitFor()
  await settledAt(s, 'g1 g4', '已保存')
  await s.undo.click()
  await settledAt(s, 'g1 g2 g3 g4', '已保存')
})
// 「重试」只管没放回的那一组；别的移出的留在「撤销」里。
const retryUndo = (s) => s.page.locator('.draft-undo-toast[data-visible="true"]').filter({ hasText: '撤销移除没成功' }).getByRole('button', { name: '重试', exact: true })
await check('撤销移除还在路上又移除另一组：撤销没成，「重试」只放回撤销的那一组', async (s) => {
  await s.select('g2')
  await s.press('移除')
  await s.waitStatus('已保存')
  s.fate = 'refused'
  s.delay = 900
  await s.undo.click()
  await s.wrote(2)
  s.fate = 'ok'
  s.delay = 200
  await s.select('g4')
  await s.press('移除')
  await settledAt(s, 'g1 g3', '保存失败')
  await retryUndo(s).click()
  await settledAt(s, 'g1 g2 g3', '已保存')
  await s.undo.click()
  await settledAt(s, 'g1 g2 g3 g4', '已保存')
})
await check('卷子又变动过，底部的「重试」按下去说一声，不是没反应', async (s) => {
  s.fate = 'undelivered'
  s.delay = 900
  await s.select('g2')
  await s.press('下移')
  await s.wrote(1)
  s.fate = 'lost'
  await s.select('g4')
  await s.press('前置分页')
  // 等前置分页也有了结果：回信丢了，重新读卷才知道存上了。
  await s.wrote(2)
  await s.page.waitForTimeout(1500)
  await settledAt(s, 'g1 g2 g3 g4', '保存失败')
  s.fate = 'ok'
  const sent = s.writes.length
  // 焦点原来在页面下方：键没了以后焦点还回去，页面不跟着跳。
  await s.page.evaluate(() => {
    const low = document.createElement('button')
    low.id = 'low'
    low.style.cssText = 'display:block;margin-top:3000px'
    document.body.append(low)
    low.focus()
    window.scrollTo({ top: 0, behavior: 'instant' })
  })
  await failToast(s).getByRole('button', { name: '重试', exact: true }).click()
  await failToast(s).filter({ hasText: '草稿卷已变动，没有重试。' }).waitFor()
  await s.page.waitForTimeout(300)
  assert.deepEqual(await s.page.evaluate(() => [document.activeElement.id, scrollY]), ['low', 0])
  assert.deepEqual([s.writes.length - sent, await failToast(s).getByRole('button').count()], [0, 0])
  await s.page.mouse.move(5, 5)
  await s.page.waitForTimeout(9000)
  assert.equal(await failToast(s).count(), 0, '说完就收')
})
// 点过的键没了，焦点跟着没了：提示照样按时收，不能当成老师还停在上面。
await check('核实后知道没存上：没有键的提示照样收，前面移出的「撤销」回来', async (s) => {
  await s.select('g2')
  await s.press('移除')
  await s.waitStatus('已保存')
  await s.undo.waitFor()
  s.fate = 'undelivered'
  s.readable = false
  await s.select('g3')
  await s.press('移除')
  const verify = failToast(s).getByRole('button', { name: '核实', exact: true })
  await verify.waitFor()
  s.readable = true
  await verify.click()
  await s.page.mouse.move(5, 5)
  await failToast(s).filter({ hasText: '移除题组没成功' }).waitFor()
  await s.page.waitForTimeout(7500)
  assert.equal(await failToast(s).count(), 0)
  await s.undo.waitFor()
})
await check('点完「撤销」鼠标还在动：下一条提示照样按时收', async (s) => {
  await s.select('g2')
  await s.press('移除')
  await s.waitStatus('已保存')
  await s.undo.waitFor()
  await s.page.waitForTimeout(400)
  const box = await s.undo.boundingBox()
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await s.page.mouse.move(x, y)
  await s.page.mouse.down()
  await s.page.mouse.up()
  for (let i = 1; i <= 5; i += 1) await s.page.mouse.move(x - i, y)
  await settledAt(s, 'g1 g2 g3 g4', '已保存')
  await s.select('g2')
  await s.press('移除')
  await s.undo.waitFor()
  await s.page.mouse.move(5, 5)
  await s.page.waitForTimeout(9500)
  assert.equal(await s.undo.count(), 0)
})
// 滚到下面时顶栏在屏幕外：没存上、待核实，底部都要说一句，而且整条在屏幕里。
for (const [name, edit] of Object.entries(EDITS)) {
  if (edit.failed) continue
  await check(`滚到下面，${name}没存上、待核实：底部看得见`, async (s) => {
    await edit.prepare(s)
    const down = () => s.page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
    const seen = async (pattern) => {
      const toast = s.page.locator('.eqb-toast[data-visible="true"]').filter({ hasText: pattern })
      await toast.waitFor()
      await s.page.waitForTimeout(400)
      assert.equal(await toast.count(), 1, '底部只有一条')
      const { y, height } = await toast.boundingBox()
      assert.ok(y > 0 && y + height <= s.page.viewportSize().height, '整条在屏幕里')
      return toast
    }
    s.fate = 'refused'
    await edit.act(s)
    await down()
    await seen(/没成功|没排成/)
    if (edit.keepsText) return
    // 再按一下：清掉旧的。撤销移除、撤销换篇的入口在上一次里用掉了，只查没存上。
    if (name.startsWith('撤销') || name.startsWith('换篇')) return
    s.fate = 'lost'
    s.readable = false
    s.delay = 300
    if (name === '移动' || name === '移除' || name === '前置分页') await s.select(name === '前置分页' ? 'g3' : 'g2')
    await s.page.waitForTimeout(name === '纸张' ? 900 : 100)
    await edit.act(s)
    const toast = await seen(/待核实/)
    s.readable = true
    await down()
    await toast.getByRole('button', { name: '核实', exact: true }).click()
    await s.waitStatus('已保存')
    await s.page.waitForTimeout(400)
    assert.equal(await s.page.locator('.eqb-toast[data-visible="true"]').filter({ hasText: /没成功|没排成|待核实/ }).count(), 0)
  })
}
// 手机每做一步底部出「已…… · 撤销」：没存上就收回，不和「没成功」对着说。
for (const [name, act] of [['前置分页', (s) => s.press('前置分页')], ['移动', (s) => s.press('下移')], ['移除', (s) => s.press('移除')]]) {
  await check(`手机 ${name}被拒绝：底部不留「已……」`, async (s) => {
    s.delay = 500
    s.fate = 'refused'
    await s.select('g2')
    await act(s)
    await s.page.waitForTimeout(200)
    assert.equal((await s.page.locator('.eqb-toast[data-visible="true"]').allInnerTexts()).length, 1, '按下先说已经做了')
    await settledAt(s, 'g1 g2 g3 g4', '保存失败')
    await s.page.waitForTimeout(300)
    assert.deepEqual([await claims(s), await s.undo.count(), (await s.failures()).length > 0], [[], 0, true])
  }, PHONE)
}
await check('移除三组都还在路上，一次撤销全部放回原位', async (s) => {
  s.delay = 300
  await s.select('g1')
  await s.press('移除')
  await s.select('g3')
  await s.press('移除')
  await s.select('g4')
  await pressed(s, () => s.press('移除'), 'g2')
  assert.match(await s.page.locator('.draft-undo-toast[data-visible="true"]').innerText(), /已移出 3 组/)
  await pressed(s, () => s.undo.click(), 'g1 g2 g3 g4')
  await landed(s, ['DELETE items/A-1', 'DELETE items/A-3', 'DELETE items/A-4', 'POST items/restore', 'POST items/restore', 'POST items/restore'])
})
await check('移除还在路上，键盘撤销、重做、再撤销都算数', async (s) => {
  s.delay = 300
  await s.select('g2')
  await pressed(s, () => s.press('移除'), 'g1 g3 g4')
  await pressed(s, () => s.page.keyboard.press('ControlOrMeta+z'), 'g1 g2 g3 g4')
  await pressed(s, () => s.page.keyboard.press('ControlOrMeta+Shift+z'), 'g1 g3 g4')
  await pressed(s, () => s.page.keyboard.press('ControlOrMeta+z'), 'g1 g2 g3 g4')
  await landed(s, ['DELETE items/A-2', 'POST items/restore', 'DELETE items/restored-2', 'POST items/restore'])
})
for (const viewport of [DESKTOP, PHONE]) {
  const on = viewport === PHONE ? '手机 ' : ''
  await check(`${on}换篇还在路上：上移换上来的那篇、移除别的，都算数`, async (s) => {
    s.delay = 500
    await s.openSwap('g2')
    await pressed(s, () => s.replaceButton.click(), 'g1 candidate g3 g4')
    if (viewport === DESKTOP) assert.deepEqual(await s.framed(), ['g2', 'g2'], '卷面还没换，框还圈着原来那一篇')
    if (viewport === DESKTOP) await pressed(s, () => s.press('上移'), 'candidate g1 g3 g4')
    await s.select('g4')
    await pressed(s, () => s.press('移除'), viewport === DESKTOP ? 'candidate g1 g3' : 'g1 candidate g3')
    await landed(s, ['POST items/A-2/replace', ...(viewport === DESKTOP ? ['PATCH '] : []), 'DELETE items/A-4'])
  }, viewport)
}
await check('移动还在路上就换篇、加入：排在后面，不丢', async (s) => {
  s.candidates = ['candidate', 'other']
  s.delay = 500
  await s.openSwap('g2')
  await pressed(s, () => s.press('下移'), 'g1 g3 g2 g4')
  await pressed(s, () => s.addButton.nth(1).click(), 'g1 g3 g2 other g4')
  await pressed(s, () => s.replaceButton.first().click(), 'g1 g3 candidate other g4')
  await landed(s, ['PATCH ', 'POST items', 'POST items/A-2/replace'])
  assert.equal(s.storedOrder(), 'g1 g3 candidate other g4')
})
await check('换篇还在路上，键盘撤销、重做都算数', async (s) => {
  s.delay = 400
  await s.openSwap('g2')
  await pressed(s, () => s.replaceButton.click(), 'g1 candidate g3 g4')
  await s.page.evaluate(() => document.activeElement?.blur())
  await pressed(s, () => s.page.keyboard.press('ControlOrMeta+z'), 'g1 g2 g3 g4')
  await pressed(s, () => s.page.keyboard.press('ControlOrMeta+Shift+z'), 'g1 candidate g3 g4')
  await s.wrote(3)
  await s.waitStatus('已保存')
  assert.deepEqual([s.writes.map(({ pathname }) => pathname.endsWith('/replace')), s.storedOrder(), await s.failures()], [[true, true, true], 'g1 candidate g3 g4', []])
})
await check('换篇没存上：选中和框回到原来那一篇，撤销栈里不留这一步', async (s) => {
  await s.openSwap('g2')
  s.fate = 'refused'
  await s.replaceButton.click()
  await s.waitStatus('保存失败')
  await s.page.waitForTimeout(300)
  assert.deepEqual([await s.shownOrder(), await s.framed(), await s.undoReplace.count()], ['g1 g2 g3 g4', ['g2', 'g2'], 0])
  s.fate = 'ok'
  await s.page.evaluate(() => document.activeElement?.blur())
  await s.page.keyboard.press('ControlOrMeta+z')
  await s.page.waitForTimeout(200)
  assert.equal(s.writes.length, 1, '没有可撤销的')
})
await check('撤销换篇前卷子在别处改过：不硬撤', async (s) => {
  await EDITS.撤销换篇.prepare(s)
  s.d.items[3].pageBreakBefore = true
  await s.undoReplace.click()
  await s.page.getByText('草稿卷已变动，无法撤销这次替换。').first().waitFor()
  assert.deepEqual([await s.shownOrder(), s.storedOrder()], ['g1 candidate g3 g4', 'g1 candidate g3 g4'])
})
await check('换篇只发一次请求，带当时的编辑指纹；撤销用换完那一刻的指纹和新的条目编号', async (s) => {
  const before = draftEditFingerprint(s.d)
  await s.openSwap('g2')
  await s.replaceButton.click()
  await s.undoReplace.waitFor()
  const after = draftEditFingerprint(s.d)
  await s.undoReplace.click()
  await s.wrote(2)
  await s.waitStatus('已保存')
  const [replace, undo] = s.writes
  assert.deepEqual([replace.pathname, replace.body.targetGroupId, replace.body.expectedFingerprint], ['/api/draft-papers/A/items/A-2/replace', 'candidate', before])
  assert.deepEqual([undo.pathname, undo.body.targetGroupId, undo.body.expectedFingerprint], [`/api/draft-papers/A/items/${replace.body.replacementItemId}/replace`, 'g2', after])
  assert.notEqual(undo.body.replacementItemId, replace.body.replacementItemId)
  assert.equal(s.writes.length, 2)
})
for (const [name, act] of [['再换一篇', (s) => s.replaceButton.first().click()], ['换篇栏加入', (s) => s.addButton.first().click()]]) {
  await check(`${name}，上一次的「撤销替换」就收起`, async (s) => {
    s.candidates = ['candidate']
    await EDITS.撤销换篇.prepare(s)
    s.candidates = ['other']
    await s.openSwap('g3')
    await s.undoReplace.waitFor()
    s.delay = 600
    await act(s)
    await s.page.waitForTimeout(200)
    assert.equal(await s.undoReplace.count(), 0)
    await s.waitStatus('已保存')
    assert.equal(s.storedOrder(), name === '再换一篇' ? 'g1 candidate other g4' : 'g1 candidate g3 other g4')
  })
}
await check('加题没送到再点一次：加进去了，只加一份', async (s) => {
  await EDITS.右栏加题.prepare(s)
  s.fate = 'undelivered'
  await EDITS.右栏加题.act(s)
  await EDITS.右栏加题.failed(s)
  s.fate = 'ok'
  await EDITS.右栏加题.act(s)
  await EDITS.右栏加题.stored(s)
  assert.equal(s.storedOrder(), 'g1 g2 g3 g4 candidate')
  await s.page.locator('.draft-add-results').getByRole('button', { name: /撤回/ }).click()
  await s.wrote(3)
  await s.waitStatus('已保存')
  assert.deepEqual([await s.shownOrder(), s.storedOrder()], ['g1 g2 g3 g4', 'g1 g2 g3 g4'])
})
await check('移动时卷子在别处改过：按服务器的显示，不硬套，也不给「重试」', async (s) => {
  await s.select('g2')
  await s.page.route('**/api/draft-papers/A', (route) => (route.request().method() === 'PATCH'
    ? route.fulfill({ status: 409, json: { error: 'changed' } }) : route.fallback()))
  s.d.title = 'Elsewhere'
  s.d.items = [s.d.items[3], ...s.d.items.slice(0, 3)].map((entry, index) => ({ ...entry, orderIndex: index + 1 }))
  await s.press('下移')
  await s.waitStatus('保存失败')
  assert.equal(await s.order(), 'g4 g1 g2 g3')
  assert.match((await s.page.locator('.draft-save-error').allInnerTexts()).join(''), /草稿卷已变动/)
  assert.equal(await s.page.getByRole('button', { name: '重试', exact: true }).count(), 0)
})
// 卷名停下 450 毫秒才发。没到时间就走的，也要存上。
const typeTitle = async (s) => {
  await s.page.locator('.topbar-page-title-editable').first().click()
  await s.page.keyboard.press('ControlOrMeta+a')
  await s.page.keyboard.type('New name')
  await s.page.keyboard.press('Enter')
}
for (const [name, leave] of [
  ['返回', (s) => s.page.locator('.topbar-back, [aria-label^="返回"]').first().click()],
  ['换草稿', async (s) => { await s.page.locator('.draft-recent-menu-trigger').click(); await s.page.locator('.eqb-menu-item', { hasText: 'Draft B' }).click() }],
]) {
  await check(`改完卷名马上${name}，改名不丢`, async (s) => {
    await s.page.evaluate(() => { const later = window.setTimeout; window.setTimeout = (run, ms, ...rest) => later(run, ms === 450 ? 60000 : ms, ...rest) })
    await typeTitle(s)
    assert.equal(s.writes.length, 0)
    await leave(s)
    await s.wrote(1)
    assert.deepEqual([s.writes.length, s.d.title], [1, 'New name'])
  })
}

await check('前置分页连点两下回到原样', async (s) => {
  await s.select('g3')
  s.delay = 250
  const button = s.page.getByRole('button', { name: '前置分页', exact: true }).first()
  await button.click()
  assert.equal(await button.getAttribute('aria-pressed'), 'true', '点下就变，不等服务器')
  await button.click()
  assert.equal(await button.getAttribute('aria-pressed'), 'false')
  await s.waitStatus('已保存')
  assert.deepEqual([s.writes.map(({ body }) => body.pageBreakBefore), EDITS.前置分页.server(s)], [[true, false], false])
})
await check('两组连着点前置分页都存上', async (s) => {
  s.delay = 600
  await s.select('g3')
  await s.page.getByRole('button', { name: '前置分页', exact: true }).first().click()
  await s.select('g2')
  await s.page.waitForTimeout(100)
  await s.page.getByRole('button', { name: '前置分页', exact: true }).first().click()
  await s.page.waitForFunction(() => document.querySelector('.draft-save-status')?.textContent.startsWith('保存中'))
  for (let tries = 0; tries < 40 && s.writes.length < 2; tries += 1) await s.page.waitForTimeout(100)
  await s.waitStatus('已保存')
  assert.deepEqual(s.d.items.map((entry) => entry.pageBreakBefore), [false, true, true, false])
})
await check('学生姓名没存完就改回原样，也会存', async (s) => {
  await settings(s)
  const input = s.page.locator('.draft-student-field input')
  s.delay = 400
  await input.fill('Lee')
  await input.blur()
  await input.fill('Ann')
  await input.blur()
  for (let tries = 0; tries < 40 && s.writes.length < 2; tries += 1) await s.page.waitForTimeout(100)
  await s.waitStatus('已保存')
  assert.deepEqual([await input.inputValue(), s.d.studentLabel], ['Ann', 'Ann'])
}, DESKTOP, { studentLabel: 'Ann' })
await check('改完卷名马上关网页，改名不丢', async (s) => {
  await s.page.evaluate(() => { const later = window.setTimeout; window.setTimeout = (run, ms, ...rest) => later(run, ms === 450 ? 60000 : ms, ...rest) })
  await typeTitle(s)
  await s.page.unrouteAll()
  await s.page.goto('about:blank')
  for (let tries = 0; tries < 40 && !afterClose.length; tries += 1) await s.page.waitForTimeout(50)
  assert.deepEqual([s.writes.length, afterClose], [0, [{ title: 'New name' }]])
})
for (const [name, edit] of Object.entries(EDITS).filter(([kind]) => kind !== '撤销移除' && !MOVED_IN.includes(kind))) {
  await check(`改了${name}，「撤销替换」就收起`, async (s) => {
    const undo = s.page.locator('.draft-undo-toast[data-visible="true"]').filter({ hasText: '已替换这篇' })
    await s.select('g1')
    await s.page.getByRole('button', { name: '换篇：换一篇相似篇章', exact: true }).first().click()
    await s.page.getByRole('button', { name: '⇄ 替换这篇', exact: true }).click()
    await undo.waitFor()
    await edit.prepare(s)
    await undo.waitFor()
    await edit.act(s)
    await undo.waitFor({ state: 'detached', timeout: 1500 }).catch(async () => assert.equal(await undo.count(), 0))
    await s.waitStatus('已保存')
    assert.equal(edit.server(s), edit.after)
  })
}

await browser.close()
await server.close()
if (failed) {
  console.error(`\n${failed} 项没过`)
  process.exit(1)
}
console.log('\n全部通过')
