#!/usr/bin/env node
// 草稿卷「存上了却说没成功」（BUB-628 第 2 次）：真浏览器、真 services/draftPapers.ts、假接口自编数据。
// 四种改动：前置分页、纸张、学生姓名、卷名。每种查：
//   回信丢了但服务器存上了：不报错，屏幕留着新的，和服务器一样；
//   没送到、被服务器拒绝：报没成功，屏幕退回服务器的样子（输入框里的字留着，方便再试）；
//   回信丢了、重新读也读不到：写「待核实」和「核实保存结果」，不说没成功；点一下核实完恢复正常。
// 另查：前置分页连点两下回到原样、两组连着点都存上；学生姓名没存完就改回原样也会存；改了别的「撤销替换」就收起；
// 手机宽度的前置分页走同一条路。
// 用法：node scripts/verify-draft-save-reconcile.mjs [--shots <目录>] [--only <名字里的字>]
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { chromium } from '../app/node_modules/playwright/index.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const flag = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null)
const shotsDir = flag('--shots')
const only = flag('--only')

const server = await createServer({
  root: path.join(rootDir, 'app'), logLevel: 'error', server: { port: 0, host: '127.0.0.1' },
  plugins: [{
    name: 'draft-save-reconcile', enforce: 'pre',
    configureServer(vite) {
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
          createRoot(document.getElementById('root')).render(React.createElement(DraftPaperWorkbench, {
            draftPaperId: 'A', onBackToWorkbench() {}, shellNav: { user: null, onLogout() {} },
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
        paginatedHtml: `<html><body><div class="preview-page" style="height:1100px">${s.d.items.map((entry) => `<section class="question-group" data-group-id="${entry.groupId}" style="height:200px">${entry.groupId}</section>`).join('')}</div></body></html>`,
        pageCount: 1, pageBreakSuggestions: [],
      })
    }
    if (request.method() !== 'GET') {
      const body = request.postDataJSON()
      const { fate } = s
      s.writes.push({ pathname, body })
      if (s.delay) await new Promise((resolve) => setTimeout(resolve, s.delay))
      if (fate === 'undelivered') return route.abort('connectionreset')
      if (fate === 'refused') return route.fulfill({ status: 400, json: { error: '服务器没收下' } })
      if (pathname.endsWith('/replace')) {
        const entry = s.d.items.find((candidate) => pathname.includes(`/${candidate.id}/`))
        Object.assign(entry, { id: body.replacementItemId, groupId: body.targetGroupId })
      } else if (pathname.includes('/items/')) {
        Object.assign(s.d.items.find((entry) => entry.id === pathname.split('/').at(-1)), body)
      } else {
        for (const key of ['title', 'printForm', 'studentLabel']) if (key in body) s.d[key] = body[key] || null
      }
      return fate === 'lost' ? route.abort('connectionreset') : json({ draftPaper: structuredClone(s.d) })
    }
    if (pathname === '/api/draft-papers') return json({ draftPapers: [s.d] })
    return s.readable ? json({ draftPaper: structuredClone(s.d) }) : route.abort('connectionreset')
  })
  await page.goto(url)
  await page.locator('.draft-save-status').first().waitFor({ state: 'attached' })
  await page.frameLocator('iframe[title^="草稿卷"]').first().locator('[data-group-id="g1"]').waitFor()
  s.status = () => page.locator('.draft-save-status').first().innerText().then((text) => text.replace(/[.\s]+$/, ''))
  s.waitStatus = (text) => page.waitForFunction((want) => document.querySelector('.draft-save-status')?.textContent.startsWith(want), text)
  // 页面上所有「没成功」的话（顶栏下那行、底部提示）。
  s.failures = async () => (await page.locator('.eqb-notice, .eqb-toast[data-visible="true"]').allInnerTexts()).filter((text) => text.includes('没成功'))
  // 选中一组。保存途中卷面盖着「正在重排」，照样能选，所以直接把点击送到那一组。
  s.select = async (groupId) => {
    await page.frameLocator('iframe[title^="草稿卷"]').first().locator(`[data-group-id="${groupId}"]`).first().dispatchEvent('click')
    await page.getByRole('button', { name: '移除', exact: true }).first().waitFor()
  }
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
  await edit.act(s)
  if (fate === 'lost' && readable) {
    await s.waitStatus('已保存')
    assert.deepEqual([await edit.screen(s), edit.server(s), await s.failures()], [edit.after, edit.after, []], '服务器已经存上')
  } else if (readable) {
    await s.waitStatus('保存失败')
    assert.ok((await s.failures()).length > 0, '要说没成功')
    assert.deepEqual([await edit.screen(s), edit.server(s)], [edit.keepsText ? edit.after : edit.before, edit.before], '屏幕退回服务器的样子')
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
await check('手机 前置分页：回信丢了但存上了', (s) => reconcile(s, '前置分页', 'lost', true), PHONE)
await check('手机 前置分页：回信丢了又读不到', (s) => reconcile(s, '前置分页', 'lost', false), PHONE)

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
for (const [name, edit] of Object.entries(EDITS)) {
  await check(`改了${name}，「撤销替换」就收起`, async (s) => {
    const undo = s.page.locator('.draft-undo-toast[data-visible="true"] button').filter({ hasText: '撤销' })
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
