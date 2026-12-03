#!/usr/bin/env node
// verify-resource: browser-render
//
// 共用菜单（app/src/shared-ui/Menu.tsx）的位置和遇到滚动时的行为，真浏览器、真构件。
//
// 根因（2026-12-03 线上查实）：.fluid-hover-list { position: relative }（App.css）和 .eqb-menu { position: fixed }
// （menu.css）一样的特异度，后插进来的样式表赢；草稿卷页 PaperBrowsePage-*.css 晚于 OptionField-*.css，面板变成
// relative 挂在 body 末尾、视口外，所有菜单「点了打不开」。App.css 的底子规则改成 :where(.fluid-hover-list) 后，
// 这里按最坏顺序加载样式（App.css、paperBrowsePage.css 最后），查面板是 fixed、在视口里、贴着触发键。
//
// 2026-12-03 线上：Owner 在 Mac 的 Chrome 上用触控板，草稿卷题组「⋯」（A4、A3 都一样）点了打不开。
// 原因是菜单开着时见到外面任何一次 scroll 就关；触控板手指离开后还会连着发小幅惯性滚动，菜单一开就被关上。
// 现在改成：外面滚动、改窗口大小时面板跟着触发键走，触发键整个滚出滚动容器或视口才关。
//
// 这里复现惯性滚动：一边每 16ms 发一次 0.5px 的滚轮，一边点开菜单，菜单要一直开着；
// 再查面板滚动后仍贴着触发键、触发键滚出视口 / 滚出容器时关上、面板自己里面滚动不关，
// 以及点外面关、Esc 关并把焦点还给触发键、一次只开一个这几条老规矩没变。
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

const ENTRY_ID = '/@menu-scroll-harness/entry.js'

// 不写 JSX，免得虚拟模块还要过 React 插件；Menu.tsx 本身照常由 Vite + React 插件编译。
const entrySource = `
import { createElement as h, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '/src/index.css'
import { Menu } from '/src/shared-ui/Menu.tsx'
import { FluidHoverList } from '/src/components/FluidHoverList.tsx'
import '/src/features/vocabulary-dictation-workbench/vocabularyDictationWorkbench.css'
// 最坏的样式表顺序：App.css（.fluid-hover-list 的底子规则）和 PaperBrowsePage 的样式排在构件样式后面，
// 和线上草稿卷页一样（PaperBrowsePage-*.css 晚于 OptionField-*.css 插进来）。
import '/src/App.css'
import '/src/features/paper-browse/paperBrowsePage.css'

const items = (prefix, count = 4) => Array.from({ length: count }, (_, i) => ({
  key: prefix + i,
  label: prefix + ' 项 ' + (i + 1),
  onSelect: () => window.__picked.push(prefix + i),
}))
window.__picked = []

function App() {
  return h('main', { style: { padding: '0 0 0 300px' } },
    h('div', { style: { height: '300px' } }),
    h('div', { id: 'page-menu', style: { display: 'flex' } }, h(Menu, { label: '页面菜单', items: items('页面') })),
    // 触发键在一个绝对定位的块里，跳出了中间一层 overflow: hidden、高 0 的盒子（包含块在外面那层相对定位上），
    // 看得见、没被裁。只按祖先 overflow 自己算裁切会把它误判成看不见。
    h('div', { style: { position: 'relative', height: '40px', marginTop: '20px' } },
      h('div', { style: { overflow: 'hidden', height: 0 } },
        h('div', { id: 'escape-menu', style: { position: 'absolute', top: 0, left: '240px', display: 'flex' } },
          h(Menu, { label: '跳出裁切菜单', items: items('跳出') })))),
    h('div', { style: { height: '20px' } }),
    h('div', {
      id: 'box',
      style: { height: '160px', width: '420px', overflowY: 'auto', outline: '1px solid #ccc' },
    },
      h('div', { style: { height: '20px' } }),
      h('div', { id: 'box-menu', style: { display: 'flex' } }, h(Menu, { label: '容器菜单', items: items('容器') })),
      h('div', { style: { height: '1200px' } }),
    ),
    h('div', { style: { height: '20px' } }),
    h('div', { id: 'long-menu', style: { display: 'flex' } }, h(Menu, { label: '长菜单', items: items('长', 40) })),
    // 听写工作台的「下载」下拉（<details> 里绝对定位的 FluidHoverList），和工作台里的结构一样。
    h('div', { style: { height: '40px' } }),
    h('details', { id: 'dictation-download', className: 'dictation-download-menu', style: { marginTop: '420px', width: 'max-content' } },
      h('summary', null, '下载'),
      h(FluidHoverList, { as: 'div', className: 'dictation-download-items', axis: 'y', itemSelector: '.dictation-download-option' },
        h('div', { className: 'dictation-download-option' }, h('button', { type: 'button' }, '下载听写纸')),
        h('div', { className: 'dictation-download-option' }, h('button', { type: 'button' }, '下载答案')))),
    h('div', { id: 'filler', style: { height: '3000px' } }),
  )
}

createRoot(document.getElementById('root')).render(h(StrictMode, null, h(App)))
`

const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>menu scroll harness</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="${ENTRY_ID}"></script>
  </body>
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
    name: 'menu-scroll-harness',
    resolveId(id) {
      return id === ENTRY_ID ? ENTRY_ID : null
    },
    load(id) {
      return id === ENTRY_ID ? entrySource : null
    },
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
const page = await browser.newPage({ viewport: { width: 1000, height: 720 } })
const pageErrors = []
page.on('pageerror', (error) => pageErrors.push(error.message))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const trigger = (name) => page.getByRole('button', { name, exact: true })
const panelCount = () => page.locator('.eqb-menu').count()
const expanded = async (name) => (await trigger(name).getAttribute('aria-expanded')) === 'true'

// 滚动停下来（连着几帧位置不动），再多等两帧，让菜单的 rAF 重放跑完、出现动画走完。
async function settle() {
  await page.evaluate(() => new Promise((resolve) => {
    const read = () => `${window.scrollY}:${document.getElementById('box')?.scrollTop}`
    let last = read()
    let still = 0
    const tick = () => {
      const now = read()
      if (now === last) still += 1
      else { last = now; still = 0 }
      if (still >= 4) resolve()
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }))
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => null))))
}

async function geometry(name) {
  return page.evaluate((label) => {
    const triggerEl = [...document.querySelectorAll('button')].find((el) => el.getAttribute('aria-label') === label)
    const panel = document.querySelector('.eqb-menu')
    const box = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }
    }
    return { trigger: box(triggerEl), panel: box(panel), side: panel?.dataset.side ?? null }
  }, name)
}

// 默认 align="end"、下面放得下：面板顶 = 触发键底 + 4，右边和触发键右边对齐。
function anchoredBelow(g) {
  return Boolean(g.trigger && g.panel && g.side === 'below'
    && Math.abs(g.panel.top - (g.trigger.bottom + 4)) <= 1
    && Math.abs(g.panel.right - g.trigger.right) <= 1)
}

async function panelLayout(selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { position: getComputedStyle(el).position, top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width }
  }, selector)
}

const inViewport = (box) => Boolean(box && box.top >= 0 && box.left >= 0 && box.bottom <= 720 && box.right <= 1000 && box.width > 0)

async function center(name) {
  const box = await trigger(name).boundingBox()
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

try {
  await page.goto(`http://127.0.0.1:${port}/`)
  await trigger('页面菜单').waitFor()

  // ── 0. 样式表最坏顺序下，面板真的浮在触发键旁边、在视口里（线上 2026-12-03 的根因：
  //    .fluid-hover-list { position: relative } 排在 .eqb-menu { position: fixed } 后面，面板落到 body 末尾、视口外）──
  const order = await page.evaluate(() => {
    const sheets = [...document.querySelectorAll('style[data-vite-dev-id]')].map((el) => el.getAttribute('data-vite-dev-id'))
    const at = (suffix) => sheets.findIndex((id) => id.endsWith(suffix))
    return { menu: at('/shared-ui/menu.css'), app: at('/src/App.css'), browse: at('/paper-browse/paperBrowsePage.css') }
  })
  check('the harness loads App.css and paperBrowsePage.css after menu.css (worst order)',
    order.menu >= 0 && order.app > order.menu && order.browse > order.menu, JSON.stringify(order))
  // 不让 Playwright 自己去滚：按坐标点，量面板，不点项。
  {
    const at0 = await center('页面菜单')
    await page.mouse.click(at0.x, at0.y)
    await page.locator('.eqb-menu').waitFor({ state: 'attached' })
    await settle()
    const layout = await panelLayout('.eqb-menu')
    const g = await geometry('页面菜单')
    check('menu panel computed position is fixed', layout?.position === 'fixed', JSON.stringify(layout))
    check('menu panel is inside the viewport', inViewport(layout), JSON.stringify(layout))
    check('menu panel sits right next to its trigger', anchoredBelow(g), JSON.stringify(g))
    check('menu panel is not stretched to the page width (< 400px)', Boolean(layout) && layout.width < 400, JSON.stringify(layout))
    check('opening the menu did not scroll the page', await page.evaluate(() => window.scrollY === 0))
    const first = await page.evaluate(() => {
      const item = document.querySelector('.eqb-menu .eqb-menu-item')
      if (!item) return null
      const r = item.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return { visible: r.top >= 0 && r.bottom <= window.innerHeight, hitsItem: Boolean(hit && item.contains(hit)) }
    })
    check('the first menu item is on screen and is what a click there would hit', Boolean(first?.visible && first?.hitsItem), JSON.stringify(first))
    await page.keyboard.press('Escape')
    await settle()
  }
  {
    await page.evaluate(() => document.getElementById('dictation-download').scrollIntoView({ block: 'center', behavior: 'instant' }))
    await settle()
    await page.locator('#dictation-download > summary').click()
    await settle()
    const layout = await panelLayout('#dictation-download .dictation-download-items')
    const summary = await panelLayout('#dictation-download > summary')
    check('dictation download dropdown keeps its own position: absolute', layout?.position === 'absolute', JSON.stringify(layout))
    check('dictation download dropdown opens inside the viewport, just above its summary',
      inViewport(layout) && Math.abs(layout.bottom - (summary.top - 6)) <= 2, JSON.stringify({ layout, summary }))
    await page.locator('#dictation-download > summary').click()
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await settle()
  }

  // ── 1. 触控板惯性滚动：点开的同时每 16ms 来一次 0.5px 滚轮，菜单要开着 ──
  await page.evaluate(() => {
    window.__openedAt = null
    window.__scrollAfterOpen = 0
    new MutationObserver(() => {
      if (window.__openedAt === null && document.querySelector('.eqb-menu')) window.__openedAt = performance.now()
    }).observe(document.body, { childList: true, subtree: true })
    window.addEventListener('scroll', (event) => {
      if (window.__openedAt !== null && event.timeStamp > window.__openedAt) window.__scrollAfterOpen += 1
    }, true)
  })
  await page.mouse.move(700, 200)
  let wheeling = true
  const tail = (async () => {
    while (wheeling) {
      await page.mouse.wheel(0, 0.5)
      await sleep(16)
    }
  })()
  await sleep(120)
  // 页面在滚，按钮一直在动；locator.click 会等它「稳定」，所以按当下的坐标直接点。
  const at = await center('页面菜单')
  await page.mouse.click(at.x, at.y)
  await sleep(500)
  wheeling = false
  await tail
  const scrollAfterOpen = await page.evaluate(() => window.__scrollAfterOpen)
  check('the momentum tail really scrolled the page after the menu opened (the check is not vacuous)', scrollAfterOpen > 0, `scroll events after open: ${scrollAfterOpen}`)
  check('a menu opened during a 0.5px / 16ms wheel tail stays open (aria-expanded=true)', await expanded('页面菜单'))
  check('its panel is still on the page', (await panelCount()) === 1)
  await settle()
  const afterTail = await geometry('页面菜单')
  check('after the momentum tail the panel sits right under its trigger', anchoredBelow(afterTail), JSON.stringify(afterTail))

  // ── 1b. 点击本身带出的滚动：和打开的那一下同一帧、以及紧接着的几帧都来 scroll（真位移 + 裸事件），菜单要开着 ──
  // （Owner 2026-12-03：不挪手、原地点也打不开，导出菜单也一样；触控板点按时手指的轻微抖动也会出滚动。）
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  await settle()
  for (const name of ['页面菜单', '跳出裁切菜单']) {
    await page.evaluate((label) => {
      window.__jitterScrolls = 0
      const jitter = () => {
        window.scrollBy({ top: 0.5, behavior: 'instant' })
        document.dispatchEvent(new Event('scroll'))
        window.dispatchEvent(new Event('scroll'))
        window.__jitterScrolls += 1
      }
      const onTrigger = (event) => {
        if (event.target.closest?.('button')?.getAttribute('aria-label') !== label) return
        jitter()
        if (event.type !== 'click') return
        // 打开的那一下之后再连着 6 帧。
        let frames = 6
        const tick = () => {
          jitter()
          if (--frames > 0) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
        // 同一帧里、React 提交之后（微任务里）再来一次。
        queueMicrotask(jitter)
        window.removeEventListener('pointerdown', onTrigger, true)
        window.removeEventListener('click', onTrigger, true)
      }
      window.addEventListener('pointerdown', onTrigger, true)
      window.addEventListener('click', onTrigger, true)
    }, name)
    await trigger(name).click()
    await settle()
    const jitterScrolls = await page.evaluate(() => window.__jitterScrolls)
    check(`${name}: scroll events in the opening click's frame and the frames after it do not close the menu`,
      jitterScrolls >= 8 && (await expanded(name)) && (await panelCount()) === 1, `jitter scrolls ${jitterScrolls}`)
    check(`${name}: the panel is anchored to its trigger after the jitter`, anchoredBelow(await geometry(name)), JSON.stringify(await geometry(name)))
    await page.mouse.move(700, 600)
    await page.mouse.wheel(0, 40)
    await settle()
    check(`${name}: a real page scroll while its trigger stays visible keeps it open and anchored`,
      (await expanded(name)) && anchoredBelow(await geometry(name)), JSON.stringify(await geometry(name)))
    await page.keyboard.press('Escape')
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await settle()
  }
  await trigger('页面菜单').click()
  await page.locator('.eqb-menu').waitFor()
  await settle()

  // ── 2. 再滚一段：面板跟着触发键走 ──
  const beforeScroll = await geometry('页面菜单')
  await page.mouse.move(700, 600)
  await page.mouse.wheel(0, 120)
  await settle()
  const afterScroll = await geometry('页面菜单')
  check('a real scroll moved the trigger', Math.abs(afterScroll.trigger.top - beforeScroll.trigger.top) >= 60, `${beforeScroll.trigger.top} -> ${afterScroll.trigger.top}`)
  check('after a scroll the menu is still open and follows its trigger', (await expanded('页面菜单')) && anchoredBelow(afterScroll), JSON.stringify(afterScroll))

  // 一次不带位移的 scroll 事件（老 preview 脚本「外面滚动关菜单」那一条的做法）也不关。
  await page.evaluate(() => document.dispatchEvent(new Event('scroll')))
  await settle()
  check('a bare document scroll event no longer closes the menu', (await expanded('页面菜单')) && (await panelCount()) === 1)

  // ── 3. 改窗口大小：照旧跟着 ──
  await page.setViewportSize({ width: 900, height: 700 })
  await settle()
  check('after a resize the menu is still open and anchored', (await expanded('页面菜单')) && anchoredBelow(await geometry('页面菜单')))
  await page.setViewportSize({ width: 1000, height: 720 })
  await settle()

  // ── 4. 触发键整个滚出视口：关上，焦点不抢回触发键 ──
  await page.evaluate(() => {
    const el = document.getElementById('page-menu')
    window.scrollTo({ top: el.getBoundingClientRect().bottom + window.scrollY + 40, behavior: 'instant' })
  })
  await settle()
  check('scrolling the trigger fully out of the viewport closes the menu', !(await expanded('页面菜单')) && (await panelCount()) === 0)
  check('closing on scroll-out does not pull focus back to the trigger',
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label') !== '页面菜单'))

  // ── 5. 滚动容器里的菜单 ──
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  await settle()
  await trigger('容器菜单').click()
  await page.locator('.eqb-menu').waitFor()
  await settle()
  const boxBefore = await geometry('容器菜单')
  await page.evaluate(() => { document.getElementById('box').scrollTop = 12 })
  await settle()
  const boxAfter = await geometry('容器菜单')
  check('scrolling the trigger\'s own container a little keeps the menu open', await expanded('容器菜单'))
  check('the panel follows the trigger inside a scroll container',
    anchoredBelow(boxAfter) && Math.abs((boxBefore.trigger.top - boxAfter.trigger.top) - 12) <= 1, JSON.stringify({ boxBefore, boxAfter }))
  await page.evaluate(() => { document.getElementById('box').scrollTop = 200 })
  await settle()
  const clipped = await geometry('容器菜单')
  check('the harness trigger is still inside the viewport but outside its container',
    clipped.trigger.bottom > 0 && clipped.trigger.top < 720, JSON.stringify(clipped.trigger))
  check('scrolling the trigger fully out of its scroll container closes the menu', !(await expanded('容器菜单')) && (await panelCount()) === 0)
  await page.evaluate(() => { document.getElementById('box').scrollTop = 0 })

  // ── 6. 面板自己里面滚动：不关 ──
  await page.evaluate(() => {
    const el = document.getElementById('long-menu')
    window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 40, behavior: 'instant' })
  })
  await settle()
  await trigger('长菜单').click()
  await page.locator('.eqb-menu').waitFor()
  await settle()
  const scrollable = await page.evaluate(() => {
    const panel = document.querySelector('.eqb-menu')
    return panel.scrollHeight > panel.clientHeight
  })
  check('the long menu panel overflows (so in-panel scrolling is real)', scrollable)
  const panelBox = await page.locator('.eqb-menu').boundingBox()
  await page.mouse.move(panelBox.x + panelBox.width / 2, panelBox.y + panelBox.height / 2)
  for (let step = 0; step < 6; step += 1) {
    await page.mouse.wheel(0, 60)
    await sleep(16)
  }
  await settle()
  const panelScrollTop = await page.evaluate(() => document.querySelector('.eqb-menu')?.scrollTop ?? 0)
  check('wheeling inside the panel scrolls the panel and keeps the menu open',
    panelScrollTop > 0 && (await expanded('长菜单')) && (await panelCount()) === 1, `panel scrollTop ${panelScrollTop}`)
  await page.keyboard.press('Escape')
  await settle()

  // ── 7. 老规矩不变 ──
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  await settle()
  await trigger('页面菜单').click()
  await page.locator('.eqb-menu').waitFor()
  await page.keyboard.press('Escape')
  await settle()
  check('Escape closes the menu and restores focus to the trigger',
    (await panelCount()) === 0 && await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === '页面菜单'))

  await trigger('页面菜单').click()
  await page.locator('.eqb-menu').waitFor()
  await page.mouse.click(900, 650)
  await settle()
  check('an outside pointerdown closes the menu without pulling focus back',
    (await panelCount()) === 0 && await page.evaluate(() => document.activeElement?.getAttribute('aria-label') !== '页面菜单'))

  await trigger('页面菜单').click()
  await page.locator('.eqb-menu').waitFor()
  await trigger('容器菜单').click()
  await settle()
  check('opening a second menu closes the first (one open menu at a time)',
    (await panelCount()) === 1 && !(await expanded('页面菜单')) && (await expanded('容器菜单')))
  await page.keyboard.press('Escape')

  check('no page errors', pageErrors.length === 0, pageErrors.join('\n'))
} catch (error) {
  failed += 1
  console.error(`FAIL harness threw\n  ${error?.stack || error}`)
} finally {
  await browser.close()
  await vite.close()
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
