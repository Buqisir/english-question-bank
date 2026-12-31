// The real hook, DOM mapper, service client, page cache and overlay are mounted.
// Only canonical-source loading and HTTP responses are fixture-controlled here.
export const selectionProjectionFixture = `export function buildSelectionSourceFromConsumption(consumption) {
  if (!consumption?.selectionSource) throw new Error('Missing selection test source')
  return consumption.selectionSource
}`

export function selectionControllerHarnessSource(rootDir) {
  return `
import React, { useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { usePaperSelectionTranslation } from '/@fs/${rootDir}/app/src/features/paper-browse/selection/usePaperSelectionTranslation.tsx'
import { usePaperMarks } from '/@fs/${rootDir}/app/src/features/paper-browse/usePaperMarks.ts'
import { mapDomRangeToSegments } from '/@fs/${rootDir}/app/src/features/paper-browse/selection/mapDomSelection.ts'

const requests = []
window.__lectureFocus = []
window.__statusRequests = 0
const originalFetch = window.fetch
window.fetch = (url, init) => {
  if (url === '/api/paper-translation/status') {
    window.__statusRequests += 1
    return Promise.resolve(new Response(JSON.stringify({
      enabled: true, keyAvailable: true, canRequestNew: true, reason: 'ok',
      promptVersion: 'selection-prompt-v3', contextPolicy: 'adjacent-v1',
      sourceProjectionVersion: 'paper-selection-source-v2', limits: {},
    }), { status: 200 }))
  }
  if (url === '/api/paper-translation/translate') {
    const body = JSON.parse(init.body)
    return new Promise((resolve) => {
      // Deliberately allow late responses AFTER abort: generation guards must work.
      requests.push({ body, signal: init.signal, complete(results, partial = false) {
        resolve(new Response(JSON.stringify({
          schemaVersion: 'paper-selection-response-v2', requestId: 'fixture',
          sourceRevision: body.sourceRevision, promptVersion: 'selection-prompt-v3',
          results, partial,
        }), { status: results.some((item) => item.status === 'ok') ? 200 : 502 }))
      } })
    })
  }
  return originalFetch(url, init)
}
const p1 = 'Alpha is first.'
const p2 = 'Beta is second.'
const c1 = 'First cell.'
const c2 = 'Second cell.'
const bankF = 'Think of questioning techniques.'
function source(paperId, revision) {
  return { paperId, sourceRevision: revision, streams: [
    { streamId: 'g/body/p1', text: p1 + '\\n' + p2, role: 'passage-body', groupId: 'g', leaves: [
      { kind: 'paragraph', id: 'p1', start: 0, end: p1.length },
      { kind: 'paragraph', id: 'p2', start: p1.length + 1, end: p1.length + 1 + p2.length },
    ] },
    ...[c1, c2].map((text, index) => ({
      streamId: 'g/c' + (index + 1), text, role: 'table-cell', groupId: 'g',
      leaves: [{ kind: 'table-cell', id: 'c' + (index + 1), start: 0, end: text.length }],
    })),
    { streamId: 'g/option-bank/F', text: bankF, role: 'option-bank', groupId: 'g',
      leaves: [{ kind: 'option-bank', id: 'F', start: 0, end: bankF.length }] },
  ] }
}
// 词汇报告（BUB-634）：p1 的 Alpha 红、p2 的 second 黄；第三篇没核完，不该有颜色。
const word = (block, text, colour) => ({ block, word: text, nth: 0, class: 'off', colour })
const vocabReport = { paper: { status: 'partial' }, passages: [
  { status: 'ready', blocks: [{ paragraphId: 'p1' }, { paragraphId: 'p2' }], tokens: [word(0, 'Alpha', 'red'), word(1, 'second', 'yellow')],
    senses: [{ block: 0, word: 'first', nth: 0, senseId: 'w:first#s2', by: 'dictionary', here: '首先', taught: '第一' }] },
  { status: 'partial', blocks: [{ paragraphId: 'p2' }], tokens: [word(0, 'Beta', 'red')], senses: [] },
] }
function Fixture({ paperId, consumption, lit = null, own = false, away = false, layout = 0 }) {
  const marks = window.__paperMarks = usePaperMarks()
  const hostRef = useRef(null)
  const selection = usePaperSelectionTranslation({ paperId, consumption, hostRef, vocabReport, vocabLit: own ? marks.painted : lit })
  // 和整卷页一样：点卷面先问一声，要等双击窗口就排队（BUB-622）。
  const onClick = () => {
    const apply = () => window.__lectureFocus.push(paperId)
    const decision = selection.lectureFocusGate.arbitrateLectureFocus({ source: selection.lastInputSource() })
    if (decision.action === 'apply') apply()
    else if (decision.action === 'defer') selection.lectureFocusGate.scheduleDeferred(apply)
  }
  return React.createElement(React.Fragment, null,
    away ? null : React.createElement('div', { ref: hostRef, onClick, id: 'controller-host', className: 'paper-browse-group-card', 'data-paper-browse-anchor': 'g' },
      React.createElement('p', { key: 'p1' + layout, id: 'controller-p1', 'data-paper-paragraph-id': 'p1' }, p1),
      React.createElement('p', { key: 'p2' + layout, id: 'controller-p2', 'data-paper-paragraph-id': 'p2' }, p2),
      React.createElement('table', null, React.createElement('tbody', null, React.createElement('tr', null,
        React.createElement('td', { id: 'controller-c1', 'data-canonical-cell-id': 'c1' }, c1),
        React.createElement('td', { id: 'controller-c2', 'data-canonical-cell-id': 'c2' }, c2)))),
      // 七选五共用选项库：和 PaperSurface 的 ps-option-bank-item 同一结构（字母在 ps-option-label，没有选项字母属性）。
      React.createElement('ol', { className: 'ps-option-bank' }, React.createElement('li', { className: 'ps-option-bank-item' },
        React.createElement('span', { className: 'ps-option-label' }, 'F.'),
        React.createElement('span', { id: 'controller-bank', className: 'ps-option-bank-text' }, bankF)))),
    React.createElement('button', { id: 'controller-outside' }, 'Outside'),
    selection.overlay)
}
let root = createRoot(document.getElementById('controller-root'))
let currentSource
function render(paperId = 'controller-paper', revision = 'revision-1', vocab = {}) {
  currentSource = source(paperId, revision)
  root.render(React.createElement(Fixture, {
    ...vocab, paperId, consumption: { disposition: 'ready', paperId, publicationDigest: revision, selectionSource: currentSource },
  }))
}
window.__selectionController = {
  requests, render,
  /** 词汇标色现在画在哪些词上；没挂在页面上的不算。 */
  vocabMarks: () => Object.fromEntries(['vocab-off', 'vocab-late', 'vocab-sense'].map((name) => [name,
    [...(CSS.highlights.get(name) ?? [])].filter((range) => range.startContainer.isConnected).map((range) => range.toString()).join()])),
  /** 手指按一下卷面（held 毫秒后抬起；end 传 pointercancel 就是滑动滚屏）：结束时旧选区还在，和真触屏一样。 */
  async press(id, held, end = 'pointerup') {
    const target = document.getElementById(id)
    const init = { bubbles: true, button: 0, clientX: 60, clientY: 60, pointerType: 'touch' }
    target.dispatchEvent(new PointerEvent('pointerdown', init))
    await new Promise((resolve) => setTimeout(resolve, held))
    target.dispatchEvent(new PointerEvent(end, init))
  },
  /** 亮着的（没亮就按字面找的）那个词正中间，给真鼠标点。 */
  wordAt(id, word) {
    const text = document.getElementById(id).firstChild
    const range = document.createRange()
    range.setStart(text, text.data.indexOf(word))
    range.setEnd(text, text.data.indexOf(word) + word.length)
    const box = range.getBoundingClientRect()
    return [box.left + box.width / 2, box.top + box.height / 2]
  },
  /** 点一下卷面，紧接着在同一拍里做 then：不靠计时抢在双击窗口前面。 */
  clickThen(id, then) {
    const target = document.getElementById(id)
    const init = { bubbles: true, button: 0, clientX: 60, clientY: 60, pointerType: 'mouse' }
    target.dispatchEvent(new PointerEvent('pointerdown', init))
    target.dispatchEvent(new PointerEvent('pointerup', init))
    target.dispatchEvent(new MouseEvent('click', init))
    then()
  },
  unmount() { root.unmount() },
  remount() { root = createRoot(document.getElementById('controller-root')); render() },
  select(startId, start, endId = startId, end) {
    const a = document.getElementById(startId).firstChild
    const b = document.getElementById(endId).firstChild
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.setBaseAndExtent(a, start, b, end ?? b.textContent.length)
    return mapDomRangeToSegments(selection.getRangeAt(0), currentSource, document.getElementById('controller-host'))
  },
  map: mapDomRangeToSegments,
}
render()
`
}

export const selectionControllerHtml = `<!doctype html><html><head><meta charset="utf-8">
<style>body { font: 16px/1.6 sans-serif; padding: 40px; --eqb-color-paper: white; --eqb-color-text: black; --eqb-font-size-sm: 14px; } #controller-host { width: 450px; } td { padding: 12px; } #controller-outside { margin-top: 30px; }</style>
</head><body><div id="controller-root"></div><script type="module" src="/__selection-controller-harness.js"></script></body></html>`

export function selectionControllerHarnessPlugin(rootDir) {
  return {
    name: 'paper-selection-controller-fixture',
    enforce: 'pre',
    resolveId(id, importer) {
      if (id === '/__selection-controller-harness.js') return '\0selection-controller-harness'
      if (id.endsWith('/sourceProjection.mjs') && importer?.endsWith('/selection/usePaperSelectionTranslation.tsx')) {
        return '\0selection-controller-source'
      }
    },
    load(id) {
      if (id === '\0selection-controller-harness') return selectionControllerHarnessSource(rootDir)
      if (id === '\0selection-controller-source') return selectionProjectionFixture
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url !== '/__selection-controller') return next()
        void server.transformIndexHtml(request.url, selectionControllerHtml).then((html) => {
          response.setHeader('content-type', 'text/html; charset=utf-8')
          response.end(html)
        }, next)
      })
    },
  }
}

export async function verifySelectionController(page, baseUrl, check) {
  const ok = (translation, segmentIndex = 0) => ({ segmentIndex, status: 'ok', translation, taskMode: 'contextual-fragment' })
  const bad = (segmentIndex = 0) => ({ segmentIndex, status: 'error', message: 'fixture retryable error', retryable: true })
  const select = async (id, start = 0, endId = id, end) => {
    const mapped = await page.evaluate((args) => window.__selectionController.select(...args), [id, start, endId, end])
    await page.waitForSelector('.paper-selection-translate')
    return mapped
  }
  const count = () => page.evaluate(() => window.__selectionController.requests.length)
  const clickTranslate = async () => {
    const index = await count()
    await page.locator('.paper-selection-translate').click()
    await page.waitForFunction((n) => window.__selectionController.requests.length === n + 1, index)
    return index
  }
  const respond = async (index, results, partial = false) => {
    await page.evaluate(({ index, results, partial }) => window.__selectionController.requests[index].complete(results, partial), { index, results, partial })
    await page.waitForTimeout(40)
  }
  const close = async () => { await page.keyboard.press('Escape'); await page.waitForSelector('.paper-selection-overlay', { state: 'detached' }) }
  await page.emulateMedia({ media: 'screen' })
  await page.goto(baseUrl + '/__selection-controller')
  await page.waitForSelector('#controller-p1')

  // BUB-634：标色只在开着时有，卷面重画（开合讲评、换布局）后要跟着重画，关掉就一处不剩，正文不变。
  const vocab = async (props) => {
    await page.evaluate((next) => window.__selectionController.render('controller-paper', 'revision-1', next), props)
    await page.waitForTimeout(120)
    return JSON.stringify(await page.evaluate(() => window.__selectionController.vocabMarks()))
  }
  const hostHtml = () => page.locator('#controller-host').innerHTML()
  const plain = await hostHtml()
  const marked = JSON.stringify({ 'vocab-off': 'Alpha', 'vocab-late': 'second', 'vocab-sense': '' })
  const sensed = JSON.stringify({ 'vocab-off': '', 'vocab-late': '', 'vocab-sense': 'first' })
  const none = JSON.stringify({ 'vocab-off': '', 'vocab-late': '', 'vocab-sense': '' })
  check('vocabulary marks are off by default', await vocab({}) === none)
  check('turning vocabulary marks on paints only judged passages', await vocab({ lit: 'off' }) === marked)
  check('vocabulary marks survive the paper being redrawn', await vocab({ lit: 'off', layout: 1 }) === marked)
  check('the two classes are never painted together', await vocab({ lit: 'sense', layout: 1 }) === sensed)
  await vocab({ lit: 'off', away: true })
  check('a paper that mounts after the report still gets its colours', await vocab({ lit: 'off' }) === marked)
  check('turning vocabulary marks off clears them and never touches the text', await vocab({ layout: 1 }) === none && await hostHtml() === plain)

  // BUB-622：第一次碰卷面才去取翻译状态，状态到了会重置划词，但不能连累正在等双击窗口的那次点题。
  const focused = () => page.evaluate(() => window.__lectureFocus.splice(0))
  const before = await page.evaluate(() => window.__statusRequests)
  await page.locator('#controller-p1').click()
  await page.waitForTimeout(700)
  check('the first click on the paper loads the translation status', before === 0 && await page.evaluate(() => window.__statusRequests) === 1)
  check('the translation status arriving does not drop the lecture click that is waiting', (await focused()).join() === 'controller-paper')
  // BUB-739：亮着的词单击就选中它、同一下不去点题；没亮的词单击照旧点题；拖着走、按着修饰键不插手。
  const tap = async (id, word, act = (x, y) => page.mouse.click(x, y)) => {
    await page.evaluate(() => { getSelection().removeAllRanges(); window.__lectureFocus.splice(0) })
    await act(...await page.evaluate((args) => window.__selectionController.wordAt(...args), [id, word]))
    await page.waitForTimeout(700)
    return page.evaluate(() => [getSelection().toString().trim(), window.__lectureFocus.length].join())
  }
  await vocab({ lit: 'off' })
  check('a click on a lit word selects it and does not also open the lecture', await tap('controller-p1', 'Alpha') === 'Alpha,0')
  await page.keyboard.press('Escape')
  check('a click on an unlit word still only opens the lecture', await tap('controller-p1', 'first') === ',1')
  check('a double click on an unlit word still selects it', (await tap('controller-p1', 'first', (x, y) => page.mouse.dblclick(x, y))).startsWith('first,'))
  await page.keyboard.press('Escape')
  check('a modifier click on a lit word is left alone', !(await tap('controller-p1', 'Alpha', async (x, y) => {
    await page.keyboard.down('Alt'); await page.mouse.click(x, y); await page.keyboard.up('Alt')
  })).startsWith('Alpha'))
  await vocab({ lit: 'sense' })
  check('after switching class the other class is no longer clickable', await tap('controller-p1', 'Alpha') === ',1' && await tap('controller-p1', 'first') === 'first,0')
  await page.keyboard.press('Escape')
  // 选句、分析卡占着卷面时先不画，放开自己回来；选了什么一直没变，别人占着的放不掉。
  const held = async (act) => {
    await page.evaluate(act)
    await page.waitForTimeout(120)
    return page.evaluate(() => [window.__selectionController.vocabMarks()['vocab-off'], window.__paperMarks.chosen, window.__paperMarks.kind].join())
  }
  await vocab({ own: true })
  check('choosing a class paints it', await held(() => window.__paperMarks.choose('off')) === 'Alpha,off,off')
  check('while something else holds the paper the choice stays but is not painted', await held(() => window.__paperMarks.hold('pick')) === ',off,off')
  check('a click on a word whose colour is on hold does not look it up', await tap('controller-p1', 'Alpha') === ',1')
  check('a holder cannot release for the one that took over', await held(() => { window.__paperMarks.hold('analysis'); window.__paperMarks.release('pick') }) === ',off,off')
  check('releasing the paper brings the colours back', await held(() => window.__paperMarks.release('analysis')) === 'Alpha,off,off')
  check('turning the colours off remembers the class', await held(() => { window.__paperMarks.choose('sense'); window.__paperMarks.choose(null) }) === ',,sense')
  await vocab({})
  await page.evaluate(() => { getSelection().removeAllRanges(); window.__lectureFocus.splice(0) })

  await page.evaluate(() => window.__selectionController.clickThen('controller-p1', () => {}))
  await page.waitForTimeout(700)
  check('a later click focuses the lecture after the double-click wait', (await focused()).length === 1)
  await page.evaluate(() => window.__selectionController.clickThen('controller-p1', () => window.__selectionController.render('controller-paper', 'revision-0')))
  await page.waitForTimeout(700)
  check('switching to another version of the paper drops a waiting lecture click', (await focused()).length === 0)
  await page.evaluate(() => window.__selectionController.clickThen('controller-p1', () => window.__selectionController.render('controller-paper-2')))
  await page.waitForTimeout(700)
  check('switching papers drops a waiting lecture click', (await focused()).length === 0)
  await page.evaluate(() => window.__selectionController.clickThen('controller-p1', () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  }))
  await page.waitForTimeout(700)
  check('Escape drops a waiting lecture click', (await focused()).length === 0)
  await page.evaluate(() => window.__selectionController.render())
  await page.waitForTimeout(40)

  const bank = await page.evaluate(() => window.__selectionController.select('controller-bank', 9, 'controller-bank', 20))
  check('a word in a shared option bank (七选五) maps to its option-bank stream',
    bank?.length === 1 && bank[0].streamId === 'g/option-bank/F' && bank[0].start === 9 && bank[0].selectedText === 'questioning')
  await page.evaluate(() => window.getSelection().removeAllRanges())

  await select('controller-p1', 0, 'controller-p1', 5)
  await page.evaluate(() => window.__selectionController.press('controller-p2', 0))
  await page.waitForTimeout(120)
  check('touch: tapping elsewhere closes the card and does not reopen it for the old selection', await page.locator('.paper-selection-overlay').count() === 0)
  await page.evaluate(() => window.__selectionController.press('controller-p2', 0, 'pointercancel'))
  await page.waitForTimeout(120)
  check('touch: swiping the page does not bring a closed card back', await page.locator('.paper-selection-overlay').count() === 0)
  await page.evaluate(() => window.__selectionController.press('controller-p1', 500))
  await page.waitForTimeout(120)
  check('touch: a long press on the same selection opens it again', await page.locator('.paper-selection-translate').count() === 1)
  await page.evaluate(() => window.__selectionController.press('controller-p2', 0, 'pointercancel'))
  await page.waitForTimeout(120)
  check('touch: swiping the page keeps an open card', await page.locator('.paper-selection-translate').count() === 1)
  await close()

  const joined = await select('controller-p1', 0, 'controller-p2')
  check('actual mapper joins adjacent paragraph leaves with the canonical newline', joined?.length === 1 && joined[0].selectedText === 'Alpha is first.\nBeta is second.')
  await close()
  const reversed = await select('controller-p2', 15, 'controller-p1', 0)
  check('reverse paragraph selection maps to the same source range', reversed?.[0]?.selectedText === joined[0].selectedText)
  check('native selection alone makes no translation calls', await count() === 0)
  await close()

  await select('controller-p1', 0, 'controller-p1', 5)
  const a = await clickTranslate()
  await select('controller-p2', 0, 'controller-p2', 4)
  check('new selection cancels loading A and offers a toolbar for B', await page.evaluate((n) => window.__selectionController.requests[n].signal.aborted, a))
  await respond(a, [ok('LATE A')])
  check('late aborted A does not replace B toolbar', await page.locator('.paper-selection-translate').count() === 1 && !((await page.locator('body').innerText()).includes('LATE A')))
  const b = await clickTranslate()
  await respond(b, [ok('B result')])
  await select('controller-p1', 6, 'controller-p1', 8)
  check('new selection replaces a completed result', await page.locator('.paper-selection-translate').count() === 1)
  const c = await clickTranslate()
  await respond(c, [bad()])
  await select('controller-p1', 9, 'controller-p1', 14)
  check('new selection replaces an error', await page.locator('.paper-selection-translate').count() === 1)
  const d = await clickTranslate()
  await page.locator('#controller-outside').click()
  check('outside click closes loading and aborts its request', await page.locator('.paper-selection-overlay').count() === 0 && await page.evaluate((n) => window.__selectionController.requests[n].signal.aborted, d))
  await respond(d, [ok('discarded')])

  await select('controller-c1', 0, 'controller-c2')
  const partialIndex = await clickTranslate()
  await respond(partialIndex, [ok('first translated'), bad(1)], true)
  check('partial result visibly retains the failed segment and retry control', (await page.locator('.paper-selection-card').innerText()).includes('部分内容未完成') && await page.locator('.paper-selection-retry').count() === 1)
  await close()
  await select('controller-c1', 0, 'controller-c2')
  const retryIndex = await clickTranslate()
  const retryBody = await page.evaluate((n) => window.__selectionController.requests[n].body, retryIndex)
  check('reopening partial selection requests only its missing segment', retryBody.segments.length === 1 && retryBody.segments[0].streamId === 'g/c2')
  await respond(retryIndex, [bad()])
  const retryAgain = await count()
  await page.locator('.paper-selection-retry').click()
  await page.waitForFunction((n) => window.__selectionController.requests.length === n + 1, retryAgain)
  check('manual retry also excludes the already successful segment', await page.evaluate((n) => window.__selectionController.requests[n].body.segments.length === 1, retryAgain))
  await respond(retryAgain, [ok('second translated')])
  const ordered = await page.locator('[data-selection-segment-index] .paper-selection-card-body').allTextContents()
  check('retry-local segment index is remapped to original display order', ordered.length === 2 && ordered[0] === 'first translated' && ordered[1] === 'second translated')
  await close()
  await select('controller-c1', 0, 'controller-c2')
  const beforeCache = await count()
  await page.locator('.paper-selection-translate').click()
  await page.waitForSelector('.paper-selection-card-body')
  check('complete segments reopen without another HTTP translation request', await count() === beforeCache)
  await page.locator('#controller-outside').click()
  check('outside click closes a completed result', await page.locator('.paper-selection-overlay').count() === 0)

  await select('controller-p1', 0, 'controller-p1', 14)
  const versionPending = await clickTranslate()
  await page.evaluate(() => window.__selectionController.render('controller-paper', 'revision-2'))
  await page.waitForSelector('.paper-selection-overlay', { state: 'detached' })
  await respond(versionPending, [ok('OLD VERSION')])
  check('source revision change aborts and discards an old response', await page.locator('.paper-selection-overlay').count() === 0 && await page.evaluate((n) => window.__selectionController.requests[n].signal.aborted, versionPending))
  await select('controller-p2', 0, 'controller-p2', 14)
  const unmountPending = await clickTranslate()
  await page.evaluate(() => window.__selectionController.unmount())
  await respond(unmountPending, [ok('OLD MOUNT')])
  check('unmount aborts the subscriber and removes the portal', await page.locator('.paper-selection-overlay').count() === 0 && await page.evaluate((n) => window.__selectionController.requests[n].signal.aborted, unmountPending))
}
