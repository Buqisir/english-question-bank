#!/usr/bin/env node
// verify-resource: browser-render
//
// 两个共享构件（本卷词汇线程，Owner 2026-12-10 同意）在真浏览器里的行为：
// - Checkbox：半选写到 DOM（indeterminate），读屏能拿到 mixed；不带字时点击区铺到 44×44，
//   框外 13px 处点一下也能勾上；带字时点字能勾；禁用时点不动。
// - StickyActionBar：always 任何宽度都吸底；narrow 只在 ≤640px 吸底，宽屏是普通的一行；
//   底色跟 surface 走（desk 桌色、paper 白）；打印时不吸底。
import { createServer as createNetServer } from 'node:net'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const requireFromApp = createRequire(new URL('../app/package.json', import.meta.url))
const { chromium } = requireFromApp('playwright')

let passed = 0
let failed = 0
function check(name, condition, details = '') {
  if (condition) {
    passed += 1
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`)
  }
}

const ENTRY_ID = '/@checkbox-bar-harness/entry.js'

const entrySource = `
import { createElement as h, StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '/src/index.css'
import { Checkbox } from '/src/shared-ui/Checkbox.tsx'
import { StickyActionBar } from '/src/shared-ui/StickyActionBar.tsx'

function App() {
  const [a, setA] = useState(false)
  const [b, setB] = useState(false)
  const [mixed, setMixed] = useState(true)
  window.__setMixed = setMixed
  return h('main', { style: { padding: '40px' } },
    h(Checkbox, { id: 'bare', checked: a, onChange: () => setA((v) => !v), 'aria-label': '选中 between' }),
    h('div', { style: { height: '24px' } }),
    h(Checkbox, { id: 'all', checked: false, indeterminate: mixed, onChange: () => {} }, h('span', { id: 'all-text' }, '已选 3 / 5')),
    h('div', { style: { height: '24px' } }),
    h(Checkbox, { id: 'text', checked: b, onChange: () => setB((v) => !v) }, h('span', { id: 'text-label' }, '打乱词序')),
    h(Checkbox, { id: 'off', checked: false, disabled: true, onChange: () => {}, 'aria-label': '不可用' }),
    h('div', { style: { height: '2000px' } }),
    h(StickyActionBar, { id: 'bar-always', style: { padding: '8px' } }, '确认'),
    h(StickyActionBar, { id: 'bar-narrow', stick: 'narrow', surface: 'paper', style: { padding: '8px' } }, '打印'),
    h('div', { style: { height: '2000px' } }),
  )
}

createRoot(document.getElementById('root')).render(h(StrictMode, null, h(App)))
`

const html = `<!doctype html>
<html lang="zh-CN">
  <head><meta charset="utf-8" /><title>checkbox bar harness</title></head>
  <body><div id="root"></div><script type="module" src="${ENTRY_ID}"></script></body>
</html>`

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolve(address.port))
    })
    server.on('error', reject)
  })
}

const vite = await createServer({
  root: path.join(rootDir, 'app'),
  logLevel: 'error',
  server: { host: '127.0.0.1' },
  appType: 'custom',
  plugins: [{
    name: 'checkbox-bar-harness',
    resolveId(id) { return id === ENTRY_ID ? id : null },
    load(id) { return id === ENTRY_ID ? entrySource : null },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.url === '/' || req.url === '/index.html') {
          res.setHeader('content-type', 'text/html')
          res.end(await server.transformIndexHtml('/index.html', html))
          return
        }
        next()
      })
    },
  }],
})

const port = await freePort()
await vite.listen(port)
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
const pageErrors = []
page.on('pageerror', (error) => pageErrors.push(error.message))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

try {
  await page.goto(`http://127.0.0.1:${port}/`)
  await page.waitForSelector('#bare')

  // ── Checkbox ──
  const allState = () => page.evaluate(() => document.querySelector('#all').indeterminate)
  check('checkbox: indeterminate is set on the DOM input', (await allState()) === true)
  const aria = await page.locator('#all').ariaSnapshot()
  check('checkbox: accessibility tree reports mixed', aria.includes('checked=mixed'), aria)
  await page.evaluate(() => window.__setMixed(false))
  await sleep(50)
  check('checkbox: clearing indeterminate takes it off the DOM', (await allState()) === false)

  const box = await page.locator('#bare').boundingBox()
  check('checkbox: the visible box is 18×18', Math.round(box.width) === 18 && Math.round(box.height) === 18, JSON.stringify(box))
  await page.mouse.click(box.x - 11, box.y + box.height / 2)
  await sleep(30)
  check('checkbox: a tap 11px outside the bare box still toggles it', await page.isChecked('#bare'))
  await page.mouse.click(box.x + box.width / 2, box.y + box.height + 11)
  await sleep(30)
  check('checkbox: a tap 11px below toggles it back', !(await page.isChecked('#bare')))

  await page.click('#text-label')
  check('checkbox: clicking the text toggles a labelled box', await page.isChecked('#text'))
  const textHitArea = await page.evaluate(() => getComputedStyle(document.querySelector('#text').parentElement, '::after').content)
  check('checkbox: a labelled box does not grow an invisible hit area', textHitArea === 'none' || textHitArea === 'normal', textHitArea)
  await page.click('#off', { force: true })
  check('checkbox: disabled cannot be toggled', !(await page.isChecked('#off')))
  const accent = await page.evaluate(() => getComputedStyle(document.querySelector('#bare')).accentColor)
  check('checkbox: tinted with the action colour', accent !== 'auto', accent)

  // ── StickyActionBar ──
  const barInfo = (id) => page.evaluate((barId) => {
    const el = document.getElementById(barId)
    const s = getComputedStyle(el)
    return { position: s.position, bottom: Math.round(el.getBoundingClientRect().bottom), bg: s.backgroundColor, border: s.borderTopWidth }
  }, id)
  await page.evaluate(() => window.scrollTo(0, 0))
  await sleep(50)
  const wideAlways = await barInfo('bar-always')
  const wideNarrow = await barInfo('bar-narrow')
  check('sticky bar: always sticks to the bottom on a wide screen', wideAlways.position === 'sticky' && wideAlways.bottom === 800, JSON.stringify(wideAlways))
  check('sticky bar: always uses the desk colour with a 1px top line', wideAlways.bg === 'rgb(241, 245, 247)' && wideAlways.border === '1px', JSON.stringify(wideAlways))
  check('sticky bar: narrow is a plain row on a wide screen', wideNarrow.position === 'static' && wideNarrow.border === '0px', JSON.stringify(wideNarrow))
  await page.setViewportSize({ width: 390, height: 700 })
  await sleep(100)
  const phoneNarrow = await barInfo('bar-narrow')
  check('sticky bar: narrow sticks on a phone, on paper white', phoneNarrow.position === 'sticky' && phoneNarrow.bg === 'rgb(255, 255, 255)', JSON.stringify(phoneNarrow))
  const lift = await page.evaluate(() => ({
    value: document.documentElement.style.getPropertyValue('--eqb-sticky-bar-height'),
    heights: [...document.querySelectorAll('.eqb-sticky-action-bar')].map(el => Math.ceil(el.getBoundingClientRect().height)),
  }))
  check('sticky bar: a stuck bar lifts the toast region by its height', lift.value === `${Math.max(...lift.heights)}px`, JSON.stringify(lift))
  await page.emulateMedia({ media: 'print' })
  check('sticky bar: print does not stick', (await barInfo('bar-always')).position === 'static')
  await page.emulateMedia({ media: 'screen' })

  check('no page errors', pageErrors.length === 0, pageErrors.join('\n'))
} finally {
  await browser.close()
  await vite.close()
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
