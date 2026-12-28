#!/usr/bin/env node
// verify-resource: browser-render
//
// 课件台一期 A（BUB-473）：清华编辑器适配层和生成页在真浏览器里的行为（Chromium；装了 WebKit 时也跑 WebKit）。
// - 生成页用 @openmaic/renderer 画出来，文本框和表格的文字都不溢出框（文字测量用浏览器 canvas）。
// - 编辑画布：元素 id 带冒号（g:answer-bg:1、u:…）时，点选后浮动工具条锚在该元素上；藏答案生效；
//   复制粘贴出来的新元素 id 是 u:；点进文本框打字改字，撤销、重做（改到换行也行）；改过的字导出到 pptx 里。
// - 全程没有站外请求。
import { createServer as createNetServer } from 'node:net'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const requireFromApp = createRequire(new URL('../app/package.json', import.meta.url))
const playwright = requireFromApp('playwright')

let passed = 0
let failed = 0
function check(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) } else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}

const ENTRY_ID = '/@deck-harness/entry.js'
const FIXTURE = '/@deck-harness/fixture/'
const fixtureDir = path.join(rootDir, 'test-fixtures/retired-paper-assets/paper-zj-2024-jan/latest')

// 不写 JSX，免得虚拟模块还要过 React 插件；适配层本身照常由 Vite + React 插件编译。
const entrySource = `
import { createElement as h, useState, useCallback } from 'react'
import { createRoot } from 'react-dom/client'
import DeckEditorCanvas, { DECK_EDITOR_ELEMENT_ID_PREFIX } from '/src/features/deck/openmaic/DeckEditorCanvas.tsx'
import DeckSlideView from '/src/features/deck/openmaic/DeckSlideView.tsx'
import { createDeckPageHistory, applyDeckTransaction, undoDeck, redoDeck, currentDeckSlide, DECK_EMPTY_SELECTION } from '/src/features/deck/openmaic/history.ts'
import { loadDeckExportDeps, loadDeckQrImage } from '/src/features/deck/openmaic/exportDeps.ts'
import { deckSourceFromPaper } from '/@fs${rootDir}/shared/deck/source.mjs'
import { deckPageKindOptions, generateDeckRecipe } from '/@fs${rootDir}/shared/deck/generate.mjs'
import { createCanvasTextMeasurer } from '/@fs${rootDir}/shared/deck/measure.mjs'
import { exportDeckPptx } from '/@fs${rootDir}/shared/deck/export.mjs'

const read = file => fetch('${FIXTURE}' + file).then(response => response.json())
const [asset, readingAnalysis, grammarFillAnalysis] = await Promise.all([read('paper-asset.json'), read('analyses/reading-choice-analysis-v1.json'), read('analyses/grammar-fill-analysis-v1.json')])
const measure = createCanvasTextMeasurer()
// 样张和检查用同一份配方：浏览器 canvas 量字、真二维码（指向这组题的页面）；测试元素只加在编辑器的副本上。
const recipes = await Promise.all(['group-zj-2024-jan-reading-b', 'group-zj-2024-jan-grammar-fill'].map(async groupId => {
  const qrUrl = 'https://eqbank.cc/?view=detail&groupId=' + encodeURIComponent(groupId)
  const source = deckSourceFromPaper({ asset, groupId, paperTitle: '2024 年 1 月浙江卷', readingAnalysis, grammarFillAnalysis, qrUrl })
  const options = { measure, qrImage: await loadDeckQrImage(qrUrl) }
  return generateDeckRecipe(source, deckPageKindOptions(source, options).map(option => option.kind), options)
}))
window.__recipeKinds = recipes.map(recipe => recipe.pages.map(page => page.kind))
window.__exportSample = async index => {
  const deps = await loadDeckExportDeps()
  const result = await exportDeckPptx(recipes[index], deps)
  const bytes = new Uint8Array(await result.data.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return { name: result.fileName, base64: btoa(binary) }
}
const editPage = structuredClone(recipes[0].pages.find(page => page.kind === 'question'))
editPage.slide.elements.push({ id: 'u:teacher01', type: 'text', left: 520, top: 470, width: 200, height: 40, rotate: 0, content: '<p style="font-size: 14px;">teacher note</p>', defaultFontName: 'Microsoft YaHei', defaultColor: '#2C2820', lineHeight: 1.4, paragraphSpace: 0 })
window.__answerId = editPage.slide.elements.find(element => element.id.startsWith('g:answer-bg:')).id
window.__evidenceId = editPage.slide.elements.find(element => element.id.startsWith('g:hl-ev')).id
window.__prefix = DECK_EDITOR_ELEMENT_ID_PREFIX

function Editor() {
  const [history, setHistory] = useState(() => createDeckPageHistory(editPage.slide))
  const [selection, setSelection] = useState(DECK_EMPTY_SELECTION)
  const [hideAnswers, setHideAnswers] = useState(true)
  const onTransaction = useCallback(tx => setHistory(current => applyDeckTransaction(current, tx)), [])
  // 和编辑器自己补的自动调高同一种写法（system、neutral）。60.5 不会是量出来的整数高度，所以一定算改动。
  window.__autoSizeThenRedo = elementId => {
    onTransaction({ origin: 'system', history: 'neutral', operations: [{ type: 'element.update', elementId, patch: { height: 60.5 } }] })
    setHistory(redoDeck)
  }
  window.__slide = () => currentDeckSlide(history)
  window.__selection = () => selection
  window.__setHide = setHideAnswers
  window.__deselect = () => setSelection(DECK_EMPTY_SELECTION)
  window.__undo = () => setHistory(undoDeck)
  window.__redo = () => setHistory(redoDeck)
  window.__export = async () => {
    const deps = await loadDeckExportDeps()
    const page = { ...editPage, slide: currentDeckSlide(history) }
    const result = await exportDeckPptx({ ...recipes[0], pages: [page] }, deps)
    const zip = await deps.JSZip.loadAsync(result.data)
    return { bytes: result.bytes, xml: await zip.file('ppt/slides/slide1.xml').async('string') }
  }
  return h('div', { id: 'editor', style: { width: 1000, height: 562.5, position: 'relative' } },
    h(DeckEditorCanvas, { slide: currentDeckSlide(history), selection, onSelectionChange: setSelection, onTransaction, hiddenElementIds: hideAnswers ? editPage.answerElementIds : [] }))
}

function App() {
  return h('div', null,
    h('div', { style: { height: 60, padding: 10 } }, h('div', { id: 'thumb', style: { width: 240, height: 135 } }, h(DeckSlideView, { slide: editPage.slide }))),
    h(Editor),
    ...recipes.flatMap((recipe, deck) => recipe.pages.map((page, index) => h('div', { key: deck + '-' + index, 'data-page': page.kind, style: { width: 1000, height: 562.5, marginTop: 10, position: 'relative' } }, h(DeckSlideView, { slide: page.slide })))))
}
createRoot(document.getElementById('root')).render(h(App))
window.__ready = true
`

const html = `<!doctype html>
<html lang="zh-CN">
  <head><meta charset="utf-8" /><title>deck harness</title></head>
  <body style="margin:0"><div id="root"></div><script type="module" src="${ENTRY_ID}"></script></body>
</html>`

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer()
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)) })
    server.on('error', reject)
  })
}

const { readFile } = await import('node:fs/promises')
const vite = await createServer({
  root: path.join(rootDir, 'app'),
  logLevel: 'error',
  server: { host: '127.0.0.1', fs: { allow: [path.join(rootDir, 'app'), path.join(rootDir, 'shared')] } },
  appType: 'custom',
  plugins: [{
    name: 'deck-harness',
    resolveId(id) { return id === ENTRY_ID ? id : null },
    load(id) { return id === ENTRY_ID ? entrySource : null },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.url === '/' || req.url === '/index.html') {
          res.setHeader('content-type', 'text/html')
          res.end(await server.transformIndexHtml('/index.html', html))
          return
        }
        if (req.url?.startsWith(FIXTURE)) {
          const file = path.join(fixtureDir, path.normalize(req.url.slice(FIXTURE.length)).replace(/^(\.\.[/\\])+/u, ''))
          res.setHeader('content-type', 'application/json')
          res.end(await readFile(file))
          return
        }
        next()
      })
    },
  }],
})
const port = await freePort()
await vite.listen(port)

async function run(browserType, { optional = false, launch = {} } = {}) {
  const label = browserType.name()
  let browser
  try {
    browser = await browserType.launch({ headless: true, ...launch })
  } catch (error) {
    // CI 只装了 Chromium：WebKit 没装时记为跳过；Chromium 起不来算失败。
    if (!optional) throw error
    console.log(`SKIP ${label}：这台机器没装（${String(error.message).split('\n')[0]}）`)
    return
  }
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } })
  const errors = []
  const external = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => { if (!/^(?:http:\/\/127\.0\.0\.1:|data:|blob:)/u.test(request.url())) external.push(request.url()) })
  try {
    await page.goto(`http://127.0.0.1:${port}/`)
    await page.waitForFunction(() => window.__ready && document.querySelectorAll('[data-page]').length > 0, null, { timeout: 60000 })
    // 答案出现在第几下看这题有没有题干定位，id 里的序号不固定。
    const { answerId, evidenceId } = await page.evaluate(() => ({ answerId: window.__answerId, evidenceId: window.__evidenceId }))
    // 不用固定毫秒等待（CI 慢机器上会偶发失败）：一律等条件成立，等不到就让后面的检查带着现场报错。
    const until = (condition, arg, timeout = 15000) => page.waitForFunction(condition, arg, { timeout, polling: 50 }).then(() => true, () => false)
    // 每页都画出了元素、字体加载完，再量溢出。
    await until(async () => {
      await document.fonts.ready
      return [...document.querySelectorAll('[data-page]')].every(pageEl => pageEl.querySelector('[class*="base-element-"]'))
        && document.querySelector('#editor [class*="base-element-"]') !== null
    }, null, 60000)

    // 生成页：文字不溢出。
    const overflow = await page.evaluate(() => [...document.querySelectorAll('[data-page]')].flatMap((pageEl, index) => {
      const out = []
      pageEl.querySelectorAll('.base-element-text').forEach(box => {
        const content = box.querySelector('.element-content')
        if (content && content.scrollHeight > box.clientHeight + 1) out.push(`${index}:${pageEl.dataset.page} text ${content.scrollHeight}>${box.clientHeight}`)
      })
      pageEl.querySelectorAll('table').forEach(table => {
        const box = table.closest('.base-element-table')
        const height = parseFloat(box?.style.height ?? '0')
        if (table.offsetHeight > height + 1) out.push(`${index}:${pageEl.dataset.page} table ${table.offsetHeight}>${height}`)
      })
      return out
    }))
    const pages = await page.locator('[data-page]').count()
    check(`${label}：生成的 ${pages} 页文字都不溢出框`, overflow.length === 0, overflow.slice(0, 5).join('; '))

    // 每题一页：错因标签放在选项行尾的空处，真字体下不能压到选项的字。
    const collisions = await page.evaluate(() => {
      const textRects = node => {
        const rects = []
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
          if (!walker.currentNode.textContent.trim()) continue
          const range = document.createRange()
          range.selectNodeContents(walker.currentNode)
          rects.push(...range.getClientRects())
        }
        return rects.filter(rect => rect.width > 1 && rect.height > 1)
      }
      const hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 4 && b.top < a.bottom - 4
      const out = []
      let tagCount = 0
      for (const [index, node] of [...document.querySelectorAll('[data-page="question"]')].entries()) {
        const parts = role => [...node.querySelectorAll('.slide-element')].filter(element => new RegExp(`g:${role}:\\d+$`, 'u').test(element.id))
        const words = parts('option').flatMap(textRects)
        for (const tag of parts('tag-[a-d]')) { tagCount += 1; if (textRects(tag).some(rect => words.some(word => hit(rect, word)))) out.push(`${index + 1}/${tag.id}`) }
      }
      return { tagCount, out }
    })
    // 标色块（依据、出处、选项里的词）的上下居中要和它底下那行字一致：差半行就算错开（正好错一整行这里看不出来）。
    const drift = await page.evaluate(() => {
      const out = []
      let count = 0
      for (const [index, node] of [...document.querySelectorAll('[data-page="question"]')].entries()) {
        const all = [...node.querySelectorAll('.slide-element')]
        const lines = all.filter(element => /g:(?:excerpt|stem|option):\d+$/u.test(element.id)).flatMap(element => {
          const rects = []
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
          while (walker.nextNode()) {
            const range = document.createRange()
            range.selectNodeContents(walker.currentNode)
            rects.push(...range.getClientRects())
          }
          return rects.filter(rect => rect.width > 1)
        })
        for (const mark of all.filter(element => /g:hl-[a-z0-9-]+:\d+$/u.test(element.id))) {
          const box = (mark.querySelector('svg') ?? mark).getBoundingClientRect()
          const middle = box.top + box.height / 2
          const under = lines.filter(line => line.left < box.right - 4 && line.right > box.left + 4).map(line => Math.abs(line.top + line.height / 2 - middle))
          count += 1
          if (!(Math.min(...under) <= 4)) out.push(`${index + 1}/${mark.id} ${Math.min(...under).toFixed(1)}`)
        }
      }
      return { count, out }
    })
    check(`${label}：每题一页的标色块和底下那行字对齐`, drift.count >= 20 && drift.out.length === 0, JSON.stringify(drift))
    check(`${label}：每题一页的错因标签不压选项的字`, collisions.tagCount >= 16 && collisions.out.length === 0, JSON.stringify(collisions))

    const prefix = await page.evaluate(() => window.__prefix)
    const domId = id => `#${prefix}${id}`.replace(/:/gu, '\\:')
    // 编辑器里带 id 的是 0×0 的定位壳，真正的框是里面的 .base-element-*。
    const boxOf = id => page.evaluate(([fullId]) => {
      const el = document.querySelector('#editor')?.querySelector(`[id="${fullId}"]`)?.querySelector('[class*="base-element-"]')
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    }, [`${prefix}${id}`])
    check(`${label}：藏答案时答案底色和依据标色不画`, await page.locator(`#editor ${domId(answerId)}`).count() === 0
      && await page.locator(`#editor ${domId(evidenceId)}`).count() === 0 && await page.locator(`#editor ${domId('g:stem:1')}`).count() === 1)
    await page.evaluate(() => window.__setHide(false))
    await until(([selector]) => document.querySelector(selector) !== null, [`#editor ${domId(answerId)}`])
    check(`${label}：显示答案后答案底色和依据标色出来`, await page.locator(`#editor ${domId(answerId)}`).count() === 1 && await page.locator(`#editor ${domId(evidenceId)}`).count() === 1)

    // 点选带冒号 id 的元素：工具条锚在它上面（不锚到缩略图里同 id 的元素）。
    for (const id of [answerId, 'u:teacher01']) {
      const box = await boxOf(id)
      await page.mouse.click(box.x + 3, box.y + box.height / 2)
      await until(([wanted]) => JSON.stringify(window.__selection()).includes(wanted)
        && [...document.querySelectorAll('[role="toolbar"]')].some(el => el.getBoundingClientRect().width > 0), [id])
      const selected = await page.evaluate(() => JSON.stringify(window.__selection()))
      const toolbar = await page.evaluate(() => {
        const candidates = [...document.querySelectorAll('[role="toolbar"]')].filter(el => el.getBoundingClientRect().width > 0)
        return candidates.map(el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })
      })
      const near = toolbar.some(bar => bar.x < box.x + box.width && bar.x + bar.w > box.x && Math.abs((bar.y + bar.h / 2) - (box.y + box.height / 2)) < box.height / 2 + bar.h + 40)
      check(`${label}：点选 ${id} 后选中它，浮动工具条锚在它旁边`, selected.includes(id) && near, `selection=${selected} toolbar=${JSON.stringify(toolbar)} box=${JSON.stringify(box)}`)
    }

    // 复制粘贴：新元素 id 是 u:。
    const before = await page.evaluate(() => window.__slide().elements.map(element => element.id))
    // 选中元素（不进文字编辑）再按 Ctrl+C、Ctrl+V：编辑器先写系统剪贴板，没权限时用页内剪贴板。
    const teacher = await boxOf('u:teacher01')
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    // 复制是异步写系统剪贴板（WebKit 慢机器上偶尔没接住按键）：贴不上就从选中开始整套再做一次，最多 3 次；
    // 每步都等条件，不用固定等待。贴上一个就停，下面照样要求只多出一个。
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await page.mouse.click(teacher.x + teacher.width / 2, teacher.y + teacher.height / 2)
      await page.keyboard.press('Escape')
      // 选中着老师的框、没有在改字。
      await until(() => JSON.stringify(window.__selection()).includes('u:teacher01') && !document.activeElement?.isContentEditable)
      await page.keyboard.press(`${mod}+c`)
      await page.keyboard.press(`${mod}+v`)
      if (await until(([count]) => window.__slide().elements.length > count, [before.length], 4000)) break
      if (attempt === 0) console.log(`  （${label}：第一次复制粘贴没贴上，activeElement=${await page.evaluate(() => document.activeElement?.tagName + '.' + document.activeElement?.className)}）`)
    }
    const after = await page.evaluate(() => window.__slide().elements.map(element => element.id))
    const added = after.filter(id => !before.includes(id))
    check(`${label}：复制粘贴出来的元素 id 是 u:`, added.length === 1 && /^u:[a-z0-9]{12}$/u.test(added[0]), `新增 ${JSON.stringify(added)}`)

    // 改字、撤销、重做、导出。
    const titleBox = await boxOf('g:stem:1')
    await page.mouse.click(titleBox.x + titleBox.width / 2, titleBox.y + titleBox.height / 2)
    await until(() => JSON.stringify(window.__selection()).includes('g:stem:1'))
    await page.mouse.click(titleBox.x + titleBox.width / 2, titleBox.y + titleBox.height / 2)
    await until(() => document.activeElement?.isContentEditable === true)
    await page.keyboard.press('End')
    await page.keyboard.type(' ZZQ')
    await page.mouse.click(1050, 880)
    const titleHas = text => until(([wanted, present]) => window.__slide().elements.find(element => element.id === 'g:stem:1').content.includes(wanted) === present, [text, true])
    await titleHas('ZZQ')
    const edited = await page.evaluate(() => window.__slide().elements.find(element => element.id === 'g:stem:1').content)
    check(`${label}：点进文本框能改字`, edited.includes('ZZQ'), edited.slice(0, 200))
    await page.evaluate(() => window.__undo())
    await until(() => !window.__slide().elements.find(element => element.id === 'g:stem:1').content.includes('ZZQ'))
    const undone = await page.evaluate(() => window.__slide().elements.find(element => element.id === 'g:stem:1').content)
    await page.evaluate(() => window.__redo())
    await titleHas('ZZQ')
    const redone = await page.evaluate(() => window.__slide().elements.find(element => element.id === 'g:stem:1').content)
    check(`${label}：撤销、重做`, !undone.includes('ZZQ') && redone.includes('ZZQ'))
    const exported = await page.evaluate(() => window.__export())
    check(`${label}：改过的字导出到 pptx，答案带点击出现`, exported.bytes > 1000 && exported.xml.includes('ZZQ') && exported.xml.includes('<p:timing>'))

    // 标题改到换行，撤销后编辑器可能补一笔自动调高，重做不能因此没了（BUB-473）。先退回没改过的标题。
    // 编辑器补不补要看时机：框高本来就对时它不补，等它会偶发超时（BUB-742）。所以撤销后由检查补一笔。
    await page.evaluate(() => window.__undo())
    await until(() => !window.__slide().elements.find(element => element.id === 'g:stem:1').content.includes('ZZQ'))
    const title = await boxOf('g:stem:1')
    await page.mouse.click(title.x + title.width / 2, title.y + title.height / 2)
    await until(() => JSON.stringify(window.__selection()).includes('g:stem:1'))
    await page.mouse.click(title.x + title.width / 2, title.y + title.height / 2)
    await until(() => document.activeElement?.isContentEditable === true)
    await page.keyboard.press('End')
    const titleHeight = () => page.evaluate(() => window.__slide().elements.find(element => element.id === 'g:stem:1').height)
    const heightBeforeTyping = await titleHeight()
    // 一次写入，编辑器只存一步，撤销一次就退回原来的标题。
    await page.keyboard.insertText(' with more words so that this title wraps onto another line and then one more WRAPPED')
    await page.mouse.click(1050, 880)
    const wrapped = present => until(([wanted]) => window.__slide().elements.find(element => element.id === 'g:stem:1').content.includes('WRAPPED') === wanted, [present])
    const grew = await wrapped(true) && await until(([before]) => window.__slide().elements.find(element => element.id === 'g:stem:1').height > before, [heightBeforeTyping])
    await page.evaluate(() => window.__undo())
    const undoneWrap = await wrapped(false)
    // 补一笔和重做连着做，中间不等：编辑器自己那笔来不来、早来晚来都不影响结果。
    await page.evaluate(() => window.__autoSizeThenRedo('g:stem:1'))
    const redoneWrap = await wrapped(true)
    check(`${label}：改到换行，撤销后框的高度调过，仍能重做`, grew && undoneWrap && redoneWrap, JSON.stringify({ grew, undoneWrap, redoneWrap }))

    // 同一个框连改几步，每步都换行：撤销、重做到哪一步，框高都要和那一步的字配得上（BUB-742）。
    const titleNow = () => page.evaluate(() => {
      const { content, height } = window.__slide().elements.find(element => element.id === 'g:stem:1')
      return { text: new DOMParser().parseFromString(content, 'text/html').body.textContent, height }
    })
    const titleIs = wanted => until(([text, height]) => {
      const now = window.__slide().elements.find(element => element.id === 'g:stem:1')
      return new DOMParser().parseFromString(now.content, 'text/html').body.textContent === text && (typeof height === 'number' ? now.height === height : now.height < height.below)
    }, [wanted.text, wanted.height], 5000)
    const editTitle = async () => {
      await page.mouse.click(title.x + 30, title.y + 20)
      await until(() => JSON.stringify(window.__selection()).includes('g:stem:1'))
      await page.mouse.click(title.x + 30, title.y + 20)
      await until(() => document.activeElement?.isContentEditable === true)
      await page.keyboard.press('Control+End')
    }
    // 打一段字，等字和框高都记好（框高 = 画出来的字高 + 上下边距 20，见编辑器 TextAutoSize）。
    // 光标在题干的中文那段末尾，字小、一行长，同一句打两遍才够换一行。
    const typeStep = async text => {
      await page.keyboard.insertText(text.repeat(2))
      await until(([wanted]) => {
        const now = window.__slide().elements.find(element => element.id === 'g:stem:1')
        const live = document.querySelector('[data-text-auto-size="g:stem:1"]')
        return now.content.includes(wanted) && live !== null && now.height === Math.ceil(parseFloat(getComputedStyle(live).height) + 20)
      }, [text.trim()])
      return titleNow()
    }
    await page.evaluate(() => window.__undo())
    await wrapped(false)
    await editTitle()
    const steps = [await titleNow()]
    const unwrapped = steps[0].height
    for (const text of [' and more words so that this title wraps onto another line ONE', ' and then even more words so that it takes one more whole line TWO', ' and yet another run of words that pushes the title down once more THREE']) steps.push(await typeStep(text))
    // 没改过的那一步，框高是生成时量的，编辑器可能随时改成自己量的，两个都是一行：只要求比换行后矮。
    steps[0].height = { below: steps[1].height }
    // 点到画布外，不再编辑这个框：之后编辑器不会再来量高，历史里记错的高度就会露出来。
    await page.evaluate(() => window.__deselect())
    await until(() => document.querySelector('[data-text-auto-size]') === null)
    const wrong = []
    const walk = async (action, wanted) => {
      await page.evaluate(name => window[name](), action)
      if (!await titleIs(wanted)) wrong.push({ action, wanted: [wanted.text.slice(-6), wanted.height], got: await titleNow().then(now => [now.text.slice(-6), now.height]) })
    }
    for (const step of [2, 1, 0]) await walk('__undo', steps[step])
    for (const step of [1, 2, 3]) await walk('__redo', steps[step])
    check(`${label}：连改三步，撤销、重做每一步框高都配得上字`, steps[3].height > steps[2].height && steps[2].height > steps[1].height && steps[1].height > unwrapped && wrong.length === 0, JSON.stringify({ heights: steps.map(step => step.height), wrong }))
    // 在框里按 Ctrl+Z 退掉一行，离开后从外面重做。
    await editTitle()
    const four = await typeStep(' and a last run of words that also needs a whole line of its own at the end FOUR')
    await page.keyboard.press(`${mod}+z`)
    const inBoxUndo = await titleIs(steps[3])
    await page.evaluate(() => window.__deselect())
    await until(() => document.querySelector('[data-text-auto-size]') === null)
    await page.evaluate(() => window.__redo())
    const inBoxRedo = await titleIs(four)
    check(`${label}：框里 Ctrl+Z 再重做，框高配得上字`, four.height > steps[3].height && inBoxUndo && inBoxRedo, JSON.stringify({ inBoxUndo, inBoxRedo, wanted: four.height, got: (await titleNow()).height }))

    // 交验收用：DECK_SHOTS=<目录> 时存每一页的截图和同一份配方导出的 pptx。
    if (process.env.DECK_SHOTS && label === 'chromium') {
      // 编辑画布上有检查加的测试元素，不出截图；样张只出生成页和同一份配方的 pptx。
      const all = page.locator('[data-page]')
      for (let index = 0; index < await all.count(); index += 1) {
        await all.nth(index).screenshot({ path: path.join(process.env.DECK_SHOTS, `page-${String(index + 1).padStart(2, '0')}.png`) })
      }
      // 和截图同一份配方导出的 pptx（默认宽屏、答案点击出现）。
      const { writeFile } = await import('node:fs/promises')
      for (const index of [0, 1]) {
        const sample = await page.evaluate(i => window.__exportSample(i), index)
        await writeFile(path.join(process.env.DECK_SHOTS, `sample-${index + 1}.pptx`), Buffer.from(sample.base64, 'base64'))
      }
      console.log(`样张：${JSON.stringify(await page.evaluate(() => window.__recipeKinds))}`)
    }
    check(`${label}：全程没有站外请求`, external.length === 0, external.slice(0, 5).join(', '))
    check(`${label}：没有页面报错`, errors.length === 0, errors.slice(0, 3).join(' | '))
  } finally {
    await browser.close()
  }
}

try {
  await run(playwright.chromium, { launch: { channel: 'chromium' } })
  await run(playwright.webkit, { optional: true })
} finally {
  await vite.close()
}
console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
