#!/usr/bin/env node
// verify-resource: browser-render
//
// BUB-376 草稿卷工作台改版第一步「构件先行」：新加的共用构件在真浏览器里的行为。
// 构件都在 app/src/shared-ui/，规格见 BUB-376 的「规范补充：构件」一节。
//
// - Tooltip：第一次悬停 400ms 才出；开着时移到相邻目标立刻换、不淡入；键盘焦点到达立刻出；
//   role=tooltip + aria-describedby；Esc 关；点进去（鼠标焦点）不出。
// - Popover：非模态（role=dialog、aria-modal=false），开着时页面照常能滚；贴在触发键右边；
//   鼠标打开有出现动画、instant 打开没有；Esc 关并把焦点还给触发键；点外面关、焦点不抢；
//   里面开着菜单时 Esc 先关菜单。
// - 选中框：.eqb-selectable 的 ::after 只变透明度（平时 0，悬停和选中 1；悬停线 30%、选中线不透明），transition 只写 opacity。
// - ObjectToolbar：role=toolbar，←→ Home End 在键之间走；busy 时透明且点不了；出现用 transition 不用 animation。
// - Menu shortcut：项最右边显示提示、aria-keyshortcuts 写上，提示字 aria-hidden。
// - SortableList：指针拖动其他行让位、松手顺序变；键盘空格拎起、↓ 挪、空格放下；Esc 取消回原位；
//   Alt+↓ 直接移一格（拎起时不再另挪）；disabled 时拖不动，但按钮不念成不可用。
//   手指（2026-12-06 UI 名词调研「手势消歧」）：按下就划算滚动、不拖；按住 250ms 后再挪才拖。
// - ObjectToolbar 只占一个 Tab 停点；菜单里的 Home/End 不被工具条抢走。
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

const ENTRY_ID = '/@workbench-primitives-harness/entry.js'

// 不写 JSX，免得虚拟模块还要过 React 插件；构件本身照常由 Vite + React 插件编译。
const entrySource = `
import { createElement as h, StrictMode, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '/src/index.css'
import '/src/shared-ui/selection.css'
import { Tooltip } from '/src/shared-ui/Tooltip.tsx'
import { Popover } from '/src/shared-ui/Popover.tsx'
import { ObjectToolbar } from '/src/shared-ui/ObjectToolbar.tsx'
import { SortableList } from '/src/shared-ui/Sortable.tsx'
import { Menu } from '/src/shared-ui/Menu.tsx'

window.__moves = []

function App() {
  const [open, setOpen] = useState(false)
  const [instant, setInstant] = useState(false)
  const [order, setOrder] = useState(['a', 'b', 'c', 'd'])
  const [sortDisabled, setSortDisabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [sel, setSel] = useState(null)
  const anchorRef = useRef(null)
  const inputRef = useRef(null)
  window.__setSortDisabled = setSortDisabled
  window.__setBusy = setBusy
  window.__setSel = setSel
  window.__openPopover = (byKey) => { setInstant(!!byKey); setOpen(true) }
  const labels = { a: '阅读 A', b: '阅读 B', c: '七选五', d: '完形填空' }
  return h('main', { style: { padding: '24px 24px 2000px 24px', display: 'flex', gap: '48px' } },
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
      h(Tooltip, { content: '第 1 张 · 正面' }, h('button', { type: 'button', id: 'tip-a', style: { width: '60px', height: '40px' } }, '1 正')),
      h(Tooltip, { content: '第 1 张 · 反面' }, h('button', { type: 'button', id: 'tip-b', style: { width: '60px', height: '40px' } }, '1 反')),
      h('button', { type: 'button', id: 'pop-trigger', ref: anchorRef, onClick: () => { setInstant(false); setOpen((v) => !v) } }, '目录'),
      h(Popover, {
        open, instant, anchorRef, initialFocusRef: inputRef, label: '卷面目录', style: { width: '312px', padding: '12px' },
        onClose: () => setOpen(false),
      },
        h('input', { ref: inputRef, id: 'pop-input', placeholder: '筛选' }),
        h(Menu, { label: '浮层里的菜单', items: [{ key: 'x', label: '上移', shortcut: { label: 'Alt ↑', aria: 'Alt+ArrowUp' } }] }),
      ),
      h('div', { id: 'outside', style: { width: '200px', height: '40px', background: '#eee' } }, '外面'),
    ),
    h('div', { style: { width: '330px', background: '#fff', padding: '40px 32px' } },
      ['a', 'b'].map((id) => h('div', {
        key: id, id: 'sel-' + id, className: 'eqb-selectable', 'data-selected': sel === id ? 'true' : 'false',
        style: { height: '120px', marginBottom: '16px' },
      },
        sel === id && h(ObjectToolbar, { label: labels[id] + ' 的工具', busy },
          h('button', { type: 'button', id: 'tb-swap' }, '换篇'),
          h(Menu, { label: '更多', triggerText: '更多', items: [
            { key: 'up', label: '上移', shortcut: { label: 'Alt ↑', aria: 'Alt+ArrowUp' } },
            { key: 'brk', label: '前置分页', checked: true },
          ] }),
        ),
        labels[id],
      )),
    ),
    h('div', { style: { width: '260px' } },
      h(SortableList, {
        items: order,
        disabled: sortDisabled,
        getLabel: (id) => labels[id],
        onMove: (id, to, via) => {
          window.__moves.push(id + '>' + to + ':' + via)
          setOrder((prev) => { const next = prev.filter((x) => x !== id); next.splice(to, 0, id); return next })
        },
        renderItem: (id, { handleProps }) => h('button', { ...handleProps, type: 'button', 'data-row': id, style: { display: 'block', width: '100%', height: '40px' } }, labels[id]),
      }),
    ),
  )
}

createRoot(document.getElementById('root')).render(h(StrictMode, null, h(App)))
`

const html = `<!doctype html>
<html lang="zh-CN">
  <head><meta charset="utf-8" /><title>workbench primitives harness</title></head>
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
    name: 'workbench-primitives-harness',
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
const tooltip = () => page.evaluate(() => {
  const el = document.querySelector('.eqb-tooltip')
  return el ? { text: el.textContent, instant: el.hasAttribute('data-instant'), id: el.id } : null
})

try {
  await page.goto(`http://127.0.0.1:${port}/`)
  await page.waitForSelector('#tip-a')

  // ── Tooltip ──
  await page.hover('#tip-a')
  await sleep(150)
  check('tooltip: not shown 150ms after first hover', (await tooltip()) === null)
  await sleep(400)
  const first = await tooltip()
  check('tooltip: shown after the 400ms delay, with a fade', first?.text === '第 1 张 · 正面' && first.instant === false, JSON.stringify(first))
  const described = await page.getAttribute('#tip-a', 'aria-describedby')
  check('tooltip: role=tooltip linked by aria-describedby', !!first && described === first.id
    && await page.evaluate(() => document.querySelector('.eqb-tooltip').getAttribute('role')) === 'tooltip')
  await page.hover('#tip-b')
  await sleep(30)
  const second = await tooltip()
  check('tooltip: moving to a neighbour switches at once without a fade', second?.text === '第 1 张 · 反面' && second.instant === true, JSON.stringify(second))
  await page.keyboard.press('Escape')
  await sleep(30)
  check('tooltip: Escape closes it', (await tooltip()) === null)
  await page.mouse.move(700, 700)
  await sleep(500)
  await page.click('#tip-a')
  await sleep(450)
  // 鼠标点进去：悬停的提示照常出（是悬停出的），焦点本身不触发；移开就关。
  await page.mouse.move(700, 700)
  await sleep(50)
  check('tooltip: closes when the pointer leaves, mouse focus does not keep it open', (await tooltip()) === null)
  await sleep(400)
  await page.focus('#pop-trigger')
  await page.keyboard.press('Shift+Tab')
  await sleep(30)
  check('tooltip: keyboard focus shows it at once', (await tooltip())?.text === '第 1 张 · 反面')
  await page.keyboard.press('Tab')
  await sleep(30)

  // ── Popover ──
  await page.click('#pop-trigger')
  await sleep(30)
  const pop = await page.evaluate(() => {
    const el = document.querySelector('.eqb-popover')
    const t = document.querySelector('#pop-trigger').getBoundingClientRect()
    const r = el.getBoundingClientRect()
    return {
      role: el.getAttribute('role'), modal: el.getAttribute('aria-modal'), side: el.dataset.side,
      anim: getComputedStyle(el).animationName, left: r.left, triggerRight: t.right, top: r.top, triggerTop: t.top,
      focus: document.activeElement?.id,
    }
  })
  check('popover: non-modal dialog', pop.role === 'dialog' && pop.modal === 'false', JSON.stringify(pop))
  check('popover: placed to the right of its trigger, top-aligned', pop.side === 'right' && pop.left >= pop.triggerRight && Math.abs(pop.top - pop.triggerTop) < 2, JSON.stringify(pop))
  check('popover: mouse open animates in', pop.anim === 'eqb-popover-in', pop.anim)
  check('popover: focus moves to initialFocusRef', pop.focus === 'pop-input', pop.focus)
  await page.mouse.wheel(0, 300)
  await sleep(100)
  check('popover: page still scrolls while it is open (no scroll lock)', await page.evaluate(() => window.scrollY) > 0)
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.keyboard.press('Escape')
  await sleep(30)
  check('popover: Escape closes and returns focus to the trigger',
    await page.evaluate(() => !document.querySelector('.eqb-popover') && document.activeElement?.id === 'pop-trigger'))
  await page.evaluate(() => window.__openPopover(true))
  await sleep(30)
  check('popover: instant (keyboard) open has no animation',
    await page.evaluate(() => getComputedStyle(document.querySelector('.eqb-popover')).animationName) === 'none')
  await page.getByRole('button', { name: '浮层里的菜单' }).click()
  await sleep(50)
  await page.keyboard.press('Escape')
  await sleep(50)
  check('popover: Escape inside an open menu closes only the menu',
    await page.evaluate(() => !document.querySelector('.eqb-menu') && !!document.querySelector('.eqb-popover')))
  await page.click('#outside')
  await sleep(30)
  check('popover: clicking outside closes it without stealing focus',
    await page.evaluate(() => !document.querySelector('.eqb-popover') && document.activeElement?.id !== 'pop-trigger'))

  // ── 选中框 ──
  const ring = (id) => page.evaluate((sel) => {
    const cs = getComputedStyle(document.querySelector(sel), '::after')
    return { opacity: Number(cs.opacity), transition: cs.transitionProperty, border: cs.borderTopColor, shadow: cs.boxShadow, width: cs.borderTopWidth, token: cs.getPropertyValue('--eqb-select-width').trim() }
  }, '#sel-' + id)
  await page.mouse.move(1100, 700)
  check('selection: hidden at rest', (await ring('a')).opacity === 0)
  await page.hover('#sel-a')
  await sleep(250)
  // Owner 2026-12-10 定稿（草稿卷第二轮）：悬停是 1px 雾蓝 30% 的线；选中是雾蓝 #1F5A7A 1.5px 不透明实线，没有光圈，圆角 6。
  // 线用不模糊的内描边画（1 倍屏上 border 会被截成 1px）。
  const hov = await ring('a')
  check('selection: hover shows a 1px misty-blue line at 30%', hov.opacity === 1 && /^inset 0px 0px 0px 1px rgba\(31, 90, 122, 0\.3\)$|^rgba\(31, 90, 122, 0\.3\) 0px 0px 0px 1px inset$/.test(hov.shadow), JSON.stringify(hov))
  await page.evaluate(() => window.__setSel('a'))
  await page.mouse.move(1100, 700)
  await sleep(250)
  const r = await ring('a')
  check('selection: selected is an opaque 1.5px misty-blue line with no glow', r.opacity === 1 && /^rgb\(31, 90, 122\) 0px 0px 0px 1\.5px inset$/.test(r.shadow) && r.token === '1.5px', JSON.stringify(r))
  check('selection: only opacity transitions (no box-shadow animation)', r.transition === 'opacity', r.transition)

  // ── ObjectToolbar ──
  const tb = await page.evaluate(() => {
    const el = document.querySelector('.eqb-object-toolbar')
    return { role: el.getAttribute('role'), label: el.getAttribute('aria-label'), anim: getComputedStyle(el).animationName, trans: getComputedStyle(el).transitionProperty }
  })
  check('object toolbar: role=toolbar with its owner in the name', tb.role === 'toolbar' && tb.label === '阅读 A 的工具', JSON.stringify(tb))
  check('object toolbar: appears with a transition, not a keyframe animation', tb.anim === 'none' && tb.trans.includes('opacity'), JSON.stringify(tb))
  await page.focus('#tb-swap')
  await page.keyboard.press('ArrowRight')
  check('object toolbar: ArrowRight moves to the next control', await page.evaluate(() => document.activeElement?.textContent?.includes('更多')))
  await page.keyboard.press('Home')
  check('object toolbar: Home goes back to the first control', await page.evaluate(() => document.activeElement?.id === 'tb-swap'))
  const tabs = await page.evaluate(() => [...document.querySelectorAll('.eqb-object-toolbar button')].map((b) => b.tabIndex).join(','))
  check('object toolbar: one Tab stop (roving tabindex)', tabs === '0,-1', tabs)
  await page.evaluate(() => window.__setBusy(true))
  await sleep(250)
  const busy = await page.evaluate(() => { const cs = getComputedStyle(document.querySelector('.eqb-object-toolbar')); return { o: cs.opacity, pe: cs.pointerEvents } })
  check('object toolbar: busy fades out and ignores clicks', busy.o === '0' && busy.pe === 'none', JSON.stringify(busy))
  await page.evaluate(() => window.__setBusy(false))

  // ── Menu shortcut ──
  await page.getByRole('button', { name: '更多' }).click()
  await sleep(50)
  const item = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.eqb-menu-item')].find((x) => x.textContent.includes('上移'))
    const hint = el.querySelector('.eqb-menu-item-shortcut')
    const er = el.getBoundingClientRect(), hr = hint.getBoundingClientRect()
    return { aria: el.getAttribute('aria-keyshortcuts'), hidden: hint.getAttribute('aria-hidden'), text: hint.textContent, right: er.right - hr.right, size: getComputedStyle(hint).fontSize }
  })
  check('menu shortcut: aria-keyshortcuts set, visible hint hidden from screen readers', item.aria === 'Alt+ArrowUp' && item.hidden === 'true' && item.text === 'Alt ↑', JSON.stringify(item))
  check('menu shortcut: hint sits at the right edge in 12px', item.right < 12 && item.size === '12px', JSON.stringify(item))
  await page.keyboard.press('End')
  await sleep(30)
  check('object toolbar: Home/End inside its open menu stay in the menu',
    await page.evaluate(() => !!document.activeElement?.closest('.eqb-menu') && !!document.querySelector('.eqb-menu')))
  await page.keyboard.press('Escape')

  // ── SortableList ──
  const order = () => page.evaluate(() => [...document.querySelectorAll('[data-row]')].map((x) => x.dataset.row).join(''))
  const box = async (id) => page.locator(`[data-row="${id}"]`).boundingBox()
  const a = await box('a')
  const c = await box('c')
  await page.mouse.move(a.x + 20, a.y + 20)
  await page.mouse.down()
  await page.mouse.move(a.x + 20, a.y + 22)
  await page.mouse.move(a.x + 20, c.y + 30, { steps: 8 })
  await sleep(100)
  const bMid = await box('b')
  check('sortable: other rows make room while dragging', bMid.y < a.y + 4, `b.y=${bMid.y} a.y=${a.y}`)
  await page.mouse.up()
  await sleep(350)
  check('sortable: pointer drop changes the order', (await order()) === 'bcad', await order())

  await page.focus('[data-row="b"]')
  await page.keyboard.press('Space')
  await sleep(50)
  await page.keyboard.press('ArrowDown')
  await sleep(50)
  await page.keyboard.press('Space')
  await sleep(100)
  check('sortable: keyboard Space lift, ArrowDown, Space drop moves one place', (await order()) === 'cbad', await order())
  check('sortable: keyboard moves are reported as keyboard', (await page.evaluate(() => window.__moves.at(-1))).endsWith(':keyboard'))

  await page.focus('[data-row="b"]')
  await page.keyboard.press('Space')
  await sleep(50)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await sleep(50)
  await page.keyboard.press('Escape')
  await sleep(100)
  check('sortable: Escape cancels a keyboard lift and returns to the original place', (await order()) === 'cbad', await order())

  await page.focus('[data-row="a"]')
  await page.keyboard.press('Alt+ArrowUp')
  await sleep(50)
  check('sortable: Alt+ArrowUp moves one place without lifting', (await order()) === 'cabd', await order())

  const movesBefore = await page.evaluate(() => window.__moves.length)
  await page.focus('[data-row="b"]')
  await page.keyboard.press('Space')
  await sleep(50)
  await page.keyboard.press('Alt+ArrowUp')
  await sleep(50)
  await page.keyboard.press('Escape')
  await sleep(100)
  check('sortable: Alt+Arrow while lifted does not move twice; Escape still returns to the original place',
    (await order()) === 'cabd' && (await page.evaluate(() => window.__moves.length)) === movesBefore,
    `${await order()} moves=${await page.evaluate(() => window.__moves.slice(-2).join(' '))}`)

  await page.evaluate(() => window.__setSortDisabled(true))
  await sleep(50)
  const d = await box('d')
  await page.mouse.move(d.x + 20, d.y + 20)
  await page.mouse.down()
  await page.mouse.move(d.x + 20, d.y - 100, { steps: 8 })
  await page.mouse.up()
  await sleep(300)
  check('sortable: disabled list does not reorder', (await order()) === 'cabd', await order())
  const dis = await page.evaluate(() => { const b = document.querySelector('[data-row="d"]'); return { dis: b.getAttribute('aria-disabled'), rd: b.getAttribute('aria-roledescription') } })
  check('sortable: disabled rows are still announced as usable buttons', dis.dis === null && dis.rd === null, JSON.stringify(dis))

  // ── SortableList：手指 ──
  // 手指按下就划开是在滚页面，不能拖起一行；按住 250ms 不动再挪才拖。
  const touchContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const touchPage = await touchContext.newPage()
  touchPage.on('pageerror', (error) => pageErrors.push(error.message))
  await touchPage.goto(`http://127.0.0.1:${port}/`)
  await touchPage.waitForSelector('[data-row="a"]')
  const cdp = await touchContext.newCDPSession(touchPage)
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
  const touchOrder = () => touchPage.evaluate(() => [...document.querySelectorAll('[data-row]')].map((x) => x.dataset.row).join(''))
  const touchMoves = () => touchPage.evaluate(() => window.__moves.length)
  const ta = await touchPage.locator('[data-row="a"]').boundingBox()
  const tc = await touchPage.locator('[data-row="c"]').boundingBox()
  const tx = ta.x + 20
  await touch('touchStart', tx, ta.y + 20)
  for (let step = 1; step <= 8; step += 1) {
    await touch('touchMove', tx, ta.y + 20 + step * 10)
    await sleep(16)
  }
  await touch('touchEnd')
  await sleep(300)
  check('sortable touch: a quick swipe from a row does not drag it',
    (await touchOrder()) === 'abcd' && (await touchMoves()) === 0, `${await touchOrder()} moves=${await touchMoves()}`)
  await touch('touchStart', tx, ta.y + 20)
  await sleep(350)
  for (let step = 1; step <= 8; step += 1) {
    await touch('touchMove', tx, ta.y + 20 + ((tc.y + 30 - ta.y - 20) * step) / 8)
    await sleep(16)
  }
  await sleep(100)
  await touch('touchEnd')
  await sleep(350)
  check('sortable touch: press and hold 250ms, then move, reorders', (await touchOrder()) === 'bcad', await touchOrder())
  const handleStyle = await touchPage.evaluate(() => getComputedStyle(document.querySelector('[data-row="a"]')).touchAction)
  check('sortable touch: handle keeps scrolling but drops double-tap zoom', handleStyle === 'manipulation', handleStyle)
  await touchContext.close()

  check('no page errors', pageErrors.length === 0, pageErrors.join('\n'))
} finally {
  await browser.close()
  await vite.close()
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
