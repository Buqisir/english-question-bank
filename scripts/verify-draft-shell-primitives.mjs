#!/usr/bin/env node
// verify-resource: browser-render
//
// 草稿卷第二轮（Owner 2026-12-10 同意新建）的共享构件，真浏览器真构件：
// - SidePanel：宽于 dockFrom 时钉住（dock，sticky，占一列），窄了变抽屉（overlay，fixed）；抽屉按 Esc 收起，钉住的 Esc 不收；
//   收起键写明收起什么；<aside aria-labelledby=标题>；关上后从页面卸掉；钉住的关上时立刻 display:none（不占一帧位置）。
// - ViewDock：role=toolbar；档位 aria-pressed；−、+ 写 aria-keyshortcuts，到头 aria-disabled 点了不动；写「第 n / N 页」。
// - BottomTabs：role=tablist / tab，aria-selected，只有当前项能 Tab 到；←→ Home End 换项并跟着焦点。
// - ObjectToolbar placement="band"：busy 时还看得见、点得到（操作带位置和高度永远不变）。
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

const ENTRY_ID = '/@draft-shell-primitives-harness/entry.js'

// 不写 JSX，免得虚拟模块还要过 React 插件；构件本身照常由 Vite + React 插件编译。
const entrySource = `
import { createElement as h, StrictMode, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import '/src/index.css'
import { SidePanel } from '/src/shared-ui/SidePanel.tsx'
import { ViewDock } from '/src/shared-ui/ViewDock.tsx'
import { BottomTabs } from '/src/shared-ui/BottomTabs.tsx'
import { ObjectToolbar } from '/src/shared-ui/ObjectToolbar.tsx'
import { List, Paper, Settings } from '/src/icons/index.ts'

window.__log = []

function App() {
  const [open, setOpen] = useState(true)
  const [preset, setPreset] = useState('fit')
  const [tab, setTab] = useState('structure')
  const [busy, setBusy] = useState(false)
  window.__setOpen = (value) => flushSync(() => setOpen(value))
  window.__setBusy = setBusy
  return h('div', { id: 'desk', style: { display: 'grid', gridTemplateColumns: open ? '248px 1fr' : '1fr', gap: '24px', padding: '24px' } },
    h(SidePanel, { side: 'left', open, title: '结构', onClose: () => setOpen(false), closeLabel: '收起结构栏', stickyTop: 12 },
      h('p', null, '题组列表')),
    h('div', { id: 'center', style: { minHeight: '1800px', position: 'relative' } },
      h('button', { type: 'button', id: 'open-panel', onClick: () => setOpen(true) }, '结构'),
      h(ObjectToolbar, { label: '阅读 B的工具', placement: 'band', busy },
        h('button', { type: 'button', id: 'band-btn', onClick: () => window.__log.push('band') }, '上移')),
      h(ViewDock, {
        presets: [{ value: 'fit', label: '适合页宽' }, { value: 'page', label: '整页' }, { value: '1', label: '100%' }],
        preset, onPreset: (v) => { setPreset(v); window.__log.push('preset:' + v) },
        onStep: (d) => window.__log.push('step:' + d), canZoomOut: false, canZoomIn: true, scale: 0.75, page: 2, pageCount: 9,
      }),
      h(BottomTabs, { label: '草稿卷', value: tab, onChange: (v) => { setTab(v); window.__log.push('tab:' + v) }, items: [
        { value: 'structure', label: '结构', icon: List, panelId: 'p-structure' },
        { value: 'paper', label: '卷面', icon: Paper, panelId: 'p-paper' },
        { value: 'settings', label: '设置', icon: Settings, panelId: 'p-settings' },
      ] }),
    ),
  )
}

createRoot(document.getElementById('root')).render(h(StrictMode, null, h(App)))
`

const html = `<!doctype html>
<html lang="zh-CN">
  <head><meta charset="utf-8" /><title>draft shell primitives harness</title></head>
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
    name: 'draft-shell-primitives-harness',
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
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
const pageErrors = []
page.on('pageerror', (error) => pageErrors.push(error.message))
page.on('console', (msg) => { if (msg.type() === 'error') pageErrors.push(msg.text()) })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const log = () => page.evaluate(() => window.__log.splice(0))
const panel = () => page.evaluate(() => {
  const el = document.querySelector('.eqb-side-panel')
  if (!el) return null
  const cs = getComputedStyle(el)
  const title = document.getElementById(el.getAttribute('aria-labelledby'))
  return { tag: el.tagName, mode: el.dataset.mode, visible: el.dataset.visible, open: el.dataset.open, position: cs.position, display: cs.display, width: el.getBoundingClientRect().width, title: title?.textContent ?? null }
})

try {
  await page.goto(`http://127.0.0.1:${port}/`)
  await page.waitForSelector('.eqb-side-panel')
  await sleep(300)

  // ── SidePanel ──
  let p = await panel()
  check('side panel: wide screen docks it (sticky, its own column, 248 wide)', p?.tag === 'ASIDE' && p.mode === 'dock' && p.position === 'sticky' && p.width === 248 && p.visible === 'true', JSON.stringify(p))
  check('side panel: labelled by its title', p?.title === '结构', JSON.stringify(p))
  await page.keyboard.press('Escape')
  await sleep(200)
  check('side panel: Esc does not close a docked panel', (await panel())?.visible === 'true')
  await page.getByRole('button', { name: '收起结构栏' }).click()
  await page.waitForFunction(() => !document.querySelector('.eqb-side-panel'))
  check('side panel: the close button says what it closes and unmounts the panel', (await panel()) === null)
  await page.setViewportSize({ width: 1000, height: 800 })
  await page.click('#open-panel')
  await sleep(300)
  p = await panel()
  check('side panel: below dockFrom it is an overlay drawer (fixed)', p?.mode === 'overlay' && p.position === 'fixed' && p.visible === 'true', JSON.stringify(p))
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.eqb-side-panel'), null, { timeout: 2000 }).catch(() => {})
  check('side panel: Esc closes the overlay drawer', (await panel()) === null)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.click('#open-panel')
  await sleep(300)
  // 钉住的栏关上那一刻：data-open=false 立刻 display:none，网格不被它多占一帧。
  // 真点击是当场提交的；脚本里直接改状态要等下一个任务，机器忙时会晚过这一帧，所以 __setOpen 用 flushSync。
  const closingDisplay = await page.evaluate(() => new Promise((resolve) => {
    window.__setOpen(false)
    requestAnimationFrame(() => {
      const el = document.querySelector('.eqb-side-panel')
      resolve(el ? getComputedStyle(el).display : 'gone')
    })
  }))
  check('side panel: a docked panel gives its column back on the very next frame', closingDisplay === 'none' || closingDisplay === 'gone', closingDisplay)

  // ── ViewDock ──
  const dock = await page.evaluate(() => {
    const el = document.querySelector('.eqb-view-dock')
    const buttons = [...el.querySelectorAll('button')]
    return { role: el.getAttribute('role'), pressed: buttons.map((b) => b.getAttribute('aria-pressed')), keys: buttons.map((b) => b.getAttribute('aria-keyshortcuts')), out: buttons[0].getAttribute('aria-label'), outDisabled: buttons[0].getAttribute('aria-disabled'), page: el.querySelector('.eqb-view-dock-page')?.textContent }
  })
  check('view dock: a toolbar whose current preset is aria-pressed', dock.role === 'toolbar' && JSON.stringify(dock.pressed) === '[null,"true","false","false",null]', JSON.stringify(dock))
  check('view dock: − and + carry their key shortcuts and the zoom level in the name', dock.keys[0] === '-' && dock.keys.at(-1) === '+' && dock.out === '缩小（现在 75%）', JSON.stringify(dock))
  check('view dock: shows 第 n / N 页', dock.page === '第 2 / 9 页', dock.page)
  await page.locator('.eqb-view-dock').getByRole('button', { name: '整页' }).click()
  await page.locator('.eqb-view-dock button').first().click({ force: true })
  await page.locator('.eqb-view-dock button').nth(4).click()
  const dockLog = await log()
  check('view dock: presets switch, a disabled − does nothing, + steps', JSON.stringify(dockLog) === '["preset:page","step:1"]', JSON.stringify(dockLog))
  check('view dock: the pressed state follows the preset', await page.locator('.eqb-view-dock').getByRole('button', { name: '整页' }).getAttribute('aria-pressed') === 'true')

  // ── BottomTabs ──
  const tabs = () => page.evaluate(() => [...document.querySelectorAll('.eqb-bottom-tabs [role="tab"]')].map((t) => ({ sel: t.getAttribute('aria-selected'), tab: t.tabIndex, ctl: t.getAttribute('aria-controls') })))
  let t = await tabs()
  check('bottom tabs: tablist with one selected tab and a roving tabindex', await page.locator('.eqb-bottom-tabs').getAttribute('role') === 'tablist'
    && JSON.stringify(t.map((x) => [x.sel, x.tab])) === '[["true",0],["false",-1],["false",-1]]' && t[0].ctl === 'p-structure', JSON.stringify(t))
  await page.locator('.eqb-bottom-tabs [role="tab"]').first().focus()
  await page.keyboard.press('ArrowRight')
  t = await tabs()
  check('bottom tabs: → selects the next tab and moves focus with it', t[1].sel === 'true' && await page.evaluate(() => document.activeElement?.textContent) === '卷面', JSON.stringify(t))
  await page.keyboard.press('End')
  check('bottom tabs: End goes to the last tab', (await tabs())[2].sel === 'true')
  await page.keyboard.press('ArrowRight')
  check('bottom tabs: → wraps around to the first', (await tabs())[0].sel === 'true')
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowLeft')
  check('bottom tabs: ← from the first wraps to the last', (await tabs())[2].sel === 'true')
  const pos = await page.evaluate(() => { const r = document.querySelector('.eqb-bottom-tabs').getBoundingClientRect(); return { bottom: Math.round(r.bottom), h: Math.round(r.height), tab: Math.round(document.querySelector('.eqb-bottom-tab').getBoundingClientRect().height) } })
  check('bottom tabs: pinned to the bottom edge, every tab at least 44 high', pos.bottom === 800 && pos.tab >= 44, JSON.stringify(pos))

  // ── ObjectToolbar band ──
  await page.evaluate(() => window.__setBusy(true))
  await sleep(250)
  const band = await page.evaluate(() => { const cs = getComputedStyle(document.querySelector('.eqb-object-toolbar[data-placement="band"]')); return { o: cs.opacity, pe: cs.pointerEvents } })
  check('object toolbar band: stays visible and clickable while busy', band.o === '1' && band.pe !== 'none', JSON.stringify(band))
  await log()
  await page.click('#band-btn')
  check('object toolbar band: a click while busy reaches the button', JSON.stringify(await log()) === '["band"]')

  check('no page errors', pageErrors.length === 0, pageErrors.join('\n'))
} finally {
  await browser.close()
  await vite.close()
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
