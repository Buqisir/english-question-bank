#!/usr/bin/env node
// verify-resource: browser-render
// 共享 DockedSheet 的两个可选参数 snaps / onDismiss（草稿卷手机端「操作面板」，BUB-466，2026-12-10 规划线程同意）。
// 组件级：只渲染 DockedSheet 本身，手机尺寸、触屏。
//  1. 不传两个参数：把手还是按钮，点一下 收起 → 半屏，右上有「收起」键（和原来一样）。
//  2. snaps ['peek'] + onDismiss：把手不是按钮（aria-hidden、不进 Tab），点一下不变档；
//     往下轻拖 20 不关、弹回；往下拖 160 调 onDismiss；焦点在面板里按 Esc 也调 onDismiss；没有「收起」键。
//  3. snaps ['half','full']：点把手只在 半屏 ↔ 全屏 之间切，不会到收起。
//  4. 内容比面板长（讲评、完整词条）：半屏、全屏都能用手指划到最后一行，页面不跟着滚。
//     原来正文是 overflow: hidden，手机上只看得到第一屏（BUB-552）。每行自己是 overflow: hidden（讲评的选项卡就是），
//     手指落在上面也要划得动。
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { chromium, devices } from '../app/node_modules/playwright/index.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  root: path.join(root, 'app'),
  logLevel: 'error',
  server: { port: 0, host: '127.0.0.1', hmr: false },
  plugins: [{
    name: 'docked-sheet-snaps', enforce: 'pre',
    configureServer(vite) {
      vite.middlewares.use('/docked-sheet-snaps', async (req, res, next) => {
        const mode = new URL(req.url, 'http://x').searchParams.get('mode')
        if (!mode) return next()
        res.setHeader('content-type', 'text/html')
        res.end(await vite.transformIndexHtml('/docked-sheet-snaps', `<meta name="viewport" content="width=device-width, initial-scale=1">
        <div id="root"></div><script type="module">
          import React, { useState } from 'react';
          import { createRoot } from 'react-dom/client';
          import '/src/index.css';
          import { DockedSheet } from '/src/shared-ui/DockedSheet.tsx';
          const mode = ${JSON.stringify(mode)};
          window.__dismissed = 0;
          window.__snaps = [];
          function Demo() {
            const [snap, setSnap] = useState(mode === 'swap' ? 'half' : 'peek');
            const [open, setOpen] = useState(true);
            if (!open) return React.createElement('p', { id: 'closed' }, 'closed');
            const props = { label: '操作', snap, onSnapChange(next) { window.__snaps.push(next); setSnap(next) },
              peek: React.createElement('button', { id: 'peek-action', type: 'button', style: { height: 44 } }, '上移') };
            if (mode === 'panel') Object.assign(props, { snaps: ['peek'], onDismiss() { window.__dismissed += 1; setOpen(false) } });
            if (mode === 'swap') Object.assign(props, { snaps: ['half', 'full'] });
            return React.createElement(React.Fragment, null,
              React.createElement('div', { style: { height: 2000 } }, 'page'),
              React.createElement(DockedSheet, props, mode === 'long'
                ? React.createElement('section', null, Array.from({ length: 60 }, (_, i) => React.createElement('p', { key: i, className: 'line', style: { height: 32, overflow: 'hidden' } }, 'line ' + i)))
                : React.createElement('p', null, 'body')));
          }
          createRoot(document.getElementById('root')).render(React.createElement(Demo));
        </script>`))
      })
    },
  }],
})
await server.listen()
const base = `http://127.0.0.1:${server.httpServer.address().port}/docked-sheet-snaps`
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
const context = await browser.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 1 })
const page = await context.newPage()
page.setDefaultTimeout(8000)
page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
const errors = []
page.on('pageerror', e => errors.push(e.message))

let passed = 0
let failed = 0
function check(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) }
  else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}
const sheet = page.locator('.eqb-docked-sheet')
const handle = sheet.locator('.eqb-docked-sheet-handle')
const snapNow = () => sheet.getAttribute('data-snap')
async function open(mode) {
  await page.goto(`${base}?mode=${mode}`)
  await sheet.waitFor()
  await page.waitForTimeout(300)
}
async function drag(dy) {
  const box = await handle.boundingBox()
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let i = 1; i <= 8; i++) { await page.mouse.move(x, y + dy * i / 8); await page.waitForTimeout(16) }
  await page.waitForTimeout(150)
  await page.mouse.up()
  await page.waitForTimeout(600)
}

try {
  // 1
  await open('default')
  check('default: the handle is a button', await handle.evaluate(el => el.tagName === 'BUTTON' && !el.hasAttribute('aria-hidden')))
  await handle.tap()
  await page.waitForTimeout(400)
  check('default: tapping the handle goes peek → half, with a 收起 key', (await snapNow()) === 'half'
    && await sheet.locator('.eqb-docked-sheet-close').count() === 1)

  // 2
  await open('panel')
  check('one snap: the handle is not a button and is hidden from screen readers',
    await handle.evaluate(el => el.tagName !== 'BUTTON' && el.getAttribute('aria-hidden') === 'true' && el.hasAttribute('data-fixed')))
  check('one snap: no 收起 key', await sheet.locator('.eqb-docked-sheet-close').count() === 0)
  await handle.tap()
  await page.waitForTimeout(400)
  check('one snap: tapping the handle changes nothing', (await snapNow()) === 'peek'
    && await page.evaluate(() => window.__snaps.length === 0 && window.__dismissed === 0))
  const before = (await sheet.boundingBox()).y
  await drag(20)
  check('one snap: a short drag springs back without closing', await page.evaluate(() => window.__dismissed) === 0
    && Math.abs((await sheet.boundingBox()).y - before) < 2 && !(await sheet.getAttribute('data-dragging')))
  await drag(160)
  check('one snap: dragging it away calls onDismiss once', await page.evaluate(() => window.__dismissed) === 1
    && await page.locator('#closed').count() === 1)
  await open('panel')
  await page.locator('#peek-action').focus()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  check('one snap: Esc inside the sheet calls onDismiss', await page.evaluate(() => window.__dismissed) === 1)

  // 3
  await open('swap')
  await handle.tap()
  await page.waitForTimeout(400)
  const first = await snapNow()
  await handle.tap()
  await page.waitForTimeout(400)
  check('half/full: tapping the handle cycles half → full → half', first === 'full' && (await snapNow()) === 'half'
    && !(await page.evaluate(() => window.__snaps.includes('peek'))), JSON.stringify(await page.evaluate(() => window.__snaps)))

  // 4
  await open('long')
  const cdp = await context.newCDPSession(page)
  const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 180, y }] })
  for (const snap of ['half', 'full']) {
    await handle.tap()
    await page.waitForTimeout(500)
    await sheet.locator('.eqb-docked-sheet-body').evaluate(node => { node.scrollTop = 0 })
    const lastVisible = () => page.evaluate(() => {
      const last = [...document.querySelectorAll('.line')].at(-1).getBoundingClientRect()
      return last.bottom <= innerHeight && last.top >= document.querySelector('.eqb-docked-sheet-body').getBoundingClientRect().top
    })
    for (let swipe = 0; swipe < 25 && !(await lastVisible()); swipe += 1) {
      const bottom = page.viewportSize().height - 40
      await touch('touchStart', bottom)
      for (let step = 1; step <= 10; step += 1) { await touch('touchMove', bottom - step * 20); await page.waitForTimeout(8) }
      await touch('touchEnd')
      await page.waitForTimeout(80)
    }
    check(`long content: a finger can reach the last line at ${snap}`, (await snapNow()) === snap && await lastVisible())
  }
  check('long content: the page behind stays put', await page.evaluate(() => window.scrollY) === 0)

  check('no page errors', errors.length === 0, errors.join('\n'))
} catch (error) {
  failed += 1
  console.error(`FAIL unexpected: ${error.stack || error}`)
} finally {
  await browser.close()
  await server.close()
}
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
