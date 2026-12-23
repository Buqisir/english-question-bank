#!/usr/bin/env node
// 草稿卷「存上了却说没成功」和「连按丢一步」（BUB-628 第 2、3 次）：真浏览器、真 services/draftPapers.ts、假接口自编数据。
// 七种改动：前置分页、纸张、学生姓名、卷名、移动、移除、撤销移除。每种查：
//   回信丢了但服务器存上了：不报错，屏幕留着新的，和服务器一样；
//   没送到、被服务器拒绝：报没成功，屏幕退回服务器的样子（输入框里的字留着，方便再试）；
//   回信丢了、重新读也读不到：写「待核实」和「核实保存结果」，不说没成功；点一下核实完恢复正常。
// 另查：前置分页连点两下回到原样、两组连着点都存上；学生姓名没存完就改回原样也会存；改了别的「撤销替换」就收起；
// 移除还在路上时接着移除、上移、撤销，每一下都算数；改完卷名马上返回、换草稿、关网页，改名不丢；手机宽度走同一条路。
// 用法：node scripts/verify-draft-save-reconcile.mjs [--shots <目录>] [--only <名字里的字>]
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

// 关网页那一下发出去的请求 Playwright 的 route 拦不到，由服务器这边收。
const afterClose = []
const server = await createServer({
  root: path.join(rootDir, 'app'), logLevel: 'error', server: { port: 0, host: '127.0.0.1' },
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
            questionGroupById: new Map([['candidate', { id: 'candidate' }]]),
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

// fate：下一次写的命运 ok / lost（存上了没回信）/ undelivered（没送到）/ refused（400）；readable=false 时重新读也读不到。
async function open(viewport, stored = {}) {
  const renumber = (items) => items.map((entry, index) => ({ ...entry, orderIndex: index + 1 }))
  const page = await browser.newPage({ viewport, deviceScaleFactor: shotsDir ? 2 : 1, hasTouch: viewport.width < 700, isMobile: viewport.width < 700 })
  page.setDefaultTimeout(8000)
  const s = {
    page, writes: [], fate: 'ok', readable: true, delay: 0,
    d: { id: 'A', title: 'Draft A', items: [1, 2, 3, 4].map(item), itemCount: 4, totalQuestions: 4, printForm: 'a4', printHtml: '', studentLabel: null, ...stored },
  }
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    const json = (value) => route.fulfill({ json: value })
    if (pathname.includes('similar')) {
      return json({ seedProfile: { groupType: 'reading' }, results: [{ groupId: 'candidate', title: 'reading.b', reasons: [] }], poolStats: { totalInPool: 1, returned: 1 } })
    }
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
        Object.assign(entry, { id: body.replacementItemId, groupId: body.targetGroupId })
      } else if (request.method() === 'DELETE') {
        const entry = s.d.items.find((candidate) => candidate.id === pathname.split('/').at(-1))
        s.d.items = renumber(s.d.items.filter((candidate) => candidate !== entry))
        if (fate === 'ok') return json({ draftPaper: structuredClone(s.d), removed: { itemId: entry.id, groupId: entry.groupId, orderIndex: entry.orderIndex, pageBreakBefore: entry.pageBreakBefore } })
      } else if (pathname.endsWith('/items/restore')) {
        const items = [...s.d.items]
        items.splice(body.orderIndex - 1, 0, { ...item(Number(body.groupId.slice(1))), id: `restored-${s.writes.length}`, pageBreakBefore: body.pageBreakBefore })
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
  s.order = () => page.evaluate(() => {
    const rail = document.querySelector('.draft-page-rail')?.dataset.draftOrder
    return rail ? rail.split(' ').join(' ') : [...document.querySelectorAll('.draft-phone-structure [data-draft-group-id]')].map((row) => row.dataset.draftGroupId).join(' ')
  }).then((order) => order.replace('candidate', 'g1'))
  s.serverOrder = () => s.d.items.map((entry) => entry.groupId).join(' ').replace('candidate', 'g1')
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
}

const DESKTOP = { width: 1470, height: 801 }
const PHONE = { width: 390, height: 844 }
let failed = 0
async function check(name, run, viewport = DESKTOP, stored = {}) {
  if (only && !name.includes(only)) return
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
  } else if (readable) {
    await s.waitStatus('保存失败')
    assert.ok((await s.failures()).length > 0, '要说没成功')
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
    assert.deepEqual([await s.status(), await edit.screen(s), await s.failures()], ['待核实', edit.after, []], '说不准时不说没成功')
    if (shotsDir) await s.page.screenshot({ path: path.join(shotsDir, `待核实-${name}-${s.page.viewportSize().width}.png`) })
    s.readable = true
    s.fate = 'ok'
    await s.verifyButton.click()
    await s.waitStatus('已保存')
    assert.deepEqual([await edit.screen(s), edit.server(s), await s.failures(), await s.verifyButton.count()], [edit.after, edit.after, [], 0])
  }
  assert.equal(s.writes.length, 1, '只发一次，不重复发')
}

for (const [name, edit] of Object.entries(EDITS)) {
  await check(`${name}：回信丢了但存上了`, (s) => reconcile(s, name, 'lost', true))
  await check(`${name}：没送到`, (s) => reconcile(s, name, 'undelivered', true))
  await check(`${name}：被拒绝`, (s) => reconcile(s, name, 'refused', true))
  await check(`${name}：回信丢了又读不到`, (s) => reconcile(s, name, 'lost', false))
}
for (const name of ['前置分页', '移动', '移除', '撤销移除']) {
  await check(`手机 ${name}：回信丢了但存上了`, (s) => reconcile(s, name, 'lost', true), PHONE)
  await check(`手机 ${name}：回信丢了又读不到`, (s) => reconcile(s, name, 'lost', false), PHONE)
}

// 每一下都要马上看得见，最后服务器和屏幕一样。
async function pressed(s, act, order) {
  await act()
  await s.page.waitForTimeout(60)
  assert.equal(await s.order(), order, '按下就看得见')
}
async function landed(s, writes) {
  await s.wrote(writes.length)
  await s.waitStatus('已保存')
  assert.deepEqual([s.serverOrder(), s.writes.map(({ method, pathname }) => `${method} ${pathname.replace(/^.*draft-papers\/A\/?/, '')}`)], [await s.order(), writes])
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
for (const [name, edit] of Object.entries(EDITS).filter(([kind]) => kind !== '撤销移除')) {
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
