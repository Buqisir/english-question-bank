#!/usr/bin/env node
// verify-resource: browser-render
// Verification: 阅读小卡 (BUB-647). Runs the store / route tests, then mounts the real page hook on a small synthetic
// paper in Chromium: marks never change the paper's text, survive React rewrites, and never show an answer early.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { passageFingerprint } from '../shared/content-fingerprint/fingerprint.mjs'
import { titleFontBytes, titleFontId } from '../server/reading-cards/titleFont.mjs'
import { buildPaperCards, sharedConceptIds } from './reading-cards/build.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const unit = spawnSync(process.execPath, ['--test', path.join(root, 'server/reading-cards/readingCards.test.mjs'), path.join(root, 'server/reading-cards/pictures.test.mjs'),
  path.join(root, 'scripts/reading-cards/check-online.test.mjs'), path.join(root, 'scripts/reading-cards/fill-sentences.test.mjs'),
  path.join(root, 'scripts/reading-cards/import-cards.test.mjs')], { cwd: root, stdio: 'inherit' })
if (unit.status !== 0) process.exit(unit.status ?? 1)

const { chromium } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')
let passed = 0
let failed = 0
function check(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) } else { failed += 1; console.error(`FAIL ${name}${details === '' ? '' : `\n  ${JSON.stringify(details)}`}`) }
}

const GROUP = 'group:paper-x:reading-d'
const P1 = 'Boiling hard water made a difference, and hard water is common. The control group drank “soft” water.'
const P2 = 'They are on the same page today.'
const OPTION = 'Usually more is better.'
const STEM = 'What does the control group drink?'
const CHOICE = 'plain water'
const [PICTURE, GONE] = ['a'.repeat(32), 'b'.repeat(32)]
const DRAWING = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 512"><path d="M100 100h800v300h-800z"/></svg>'
const base = { groupId: GROUP, leafKind: 'paragraph', nth: 0, here: '在这篇里的意思。', concept: '通常的意思。', questionNo: null, testsThis: false }
const cards = [
  { ...base, id: 'c1', category: '跨学科 · 化学', title: 'hard water', textHash: passageFingerprint(P1), anchor: 'hard water', questionNo: 33, questionLine: '所以选 A。', picture: PICTURE },
  { ...base, id: 'c2', category: '跨学科 · 心理学', title: 'control group', textHash: passageFingerprint(P1), anchor: 'control group', picture: GONE },
  { ...base, id: 'c3', category: '俗语', title: 'on the same page', textHash: passageFingerprint(P2), anchor: 'on the same page', questionNo: 34, questionLine: '所以选 B。', testsThis: true, picture: PICTURE },
  { ...base, id: 'c4', category: '百科', title: 'more', textHash: passageFingerprint(OPTION), anchor: 'more', leafKind: 'option-bank' },
  { ...base, id: 'c6', category: '百科', title: 'stem', textHash: passageFingerprint(STEM), anchor: 'control group', leafKind: 'question-stem' },
  { ...base, id: 'c7', category: '百科', title: 'choice', textHash: passageFingerprint(CHOICE), anchor: 'plain', leafKind: 'option' },
  { ...base, id: 'c5', category: '百科', title: 'gone', textHash: passageFingerprint('Edited after the card was written.'), anchor: 'Edited' },
]
const leaf = (kind, id, text) => ({ streamId: `${kind}/${id}`, groupId: GROUP, role: kind, text, leaves: [{ kind, id, start: 0, end: text.length }] })
const source = { paperId: 'paper-x', sourceRevision: 'r1', sourceProjectionVersion: 'v', streams: [leaf('paragraph', 'p1', P1), leaf('paragraph', 'p2', P2), leaf('option-bank', 'F', OPTION), leaf('question-stem', 'q33', STEM), leaf('option', 'q33:A', CHOICE), leaf('option', 'q41:A', 'cloze word')] }

// 小卡表 → 上传内容。
const row = (overrides) => ({ id: 'r1', passage: '阅读 D', anchor: 'hard water', category: '跨学科 · 化学', title: 'hard water', concept: 'x', here: 'y', question: 33, questionLine: 'z', flag: '', ...overrides })
const built = buildPaperCards({ paperId: 'paper-x', source, rows: [row(), row({ id: 'r2', anchor: 'more', question: null, questionLine: '' }), row({ id: 'r3', anchor: 'nowhere' }), row({ id: 'r4', passage: '阅读 A' })] })
check('build: places paragraph and option anchors, explains the ones it cannot', built.body.cards.map(card => card.leafKind).join() === 'paragraph,option-bank'
  && built.problems.map(item => item.id).join() === 'r3,r4' && built.notes.length === 1, built)
const inButton = buildPaperCards({ paperId: 'paper-x', source, rows: [row({ id: 's', anchor: 'the control group drink?' }), row({ id: 'z', anchor: 'cloze word' }), row({ id: 'o', anchor: 'plain' })] })
check('build: a stem or a stemless option is one big button, so no mark goes there; a reading option is fine', inButton.problems.map(item => item.id).join() === 's,z' && inButton.body.cards.map(card => card.id).join() === 'o', inButton)
check('build: two cards share an entry only when the title matches too', JSON.stringify(sharedConceptIds([row(), row({ id: 'r2' }), row({ id: 'r3', title: 'soft water' })])) === JSON.stringify({ r1: 'r1', r2: 'r1', r3: 'r3' }))

const src = file => JSON.stringify(`/@fs/${root}/app/src/${file}`)
const harness = `
import React, { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useReadingCards } from ${src('features/paper-browse/reading-cards/useReadingCards.tsx')}
import { markTextRange, textNodesOf } from ${src('shared-ui/papersurface/markTextRange.ts')}
import ${src('shared-ui/tokens.css')}
import ${src('shared-ui/motion.css')}
const { P1, P2, OPTION, GROUP, source } = window.__fixture
const { STEM, CHOICE } = window.__fixture
const h = React.createElement
window.__log = []
window.__markQuote = (root, quote) => { const nodes = textNodesOf(root), at = root.textContent.indexOf(quote); return markTextRange(nodes, at, at + quote.length, 'e', 'support') }
function Fixture() {
  const hostRef = useRef(null)
  const [state, setState] = useState({ lecture: false, hidden: false, clue: false, word: false, clock: '' })
  window.__set = patch => setState(current => ({ ...current, ...patch }))
  const reading = useReadingCards({
    paperId: 'paper-x', source, hostRef, enabled: true, marksShown: true, wordCardOpen: state.word, projector: state.hidden,
    questionIdOf: (_group, no) => 'q' + no,
    answerState: () => !state.lecture ? 'closed' : state.hidden ? 'hidden' : 'shown',
    optionAnswersShown: () => state.lecture && !state.hidden,
    onOpenLecture: (_group, id) => { window.__log.push('lecture ' + id); setState(current => ({ ...current, lecture: true })) },
    onOpen: () => window.__log.push('open'),
  })
  // 和 PaperSurface 换线索高亮一样：同一段在「一整个文字节点」和「前 + 高亮 + 后」之间换，React 会改写第一个文字节点。
  const at = P1.indexOf('is common')
  return h(React.Fragment, null,
    h('div', { ref: hostRef, onClick: () => window.__log.push('paper click'), onDoubleClick: () => window.__log.push('paper dblclick') },
      h('div', { className: 'paper-browse-group-card', 'data-paper-browse-anchor': GROUP },
        h('p', { id: 'p1', 'data-paper-paragraph-id': 'p1' }, state.clue ? P1.slice(0, at) : P1, state.clue ? h('b', null, 'is common') : null, state.clue ? P1.slice(at + 9) : null),
        h('p', { id: 'p2', 'data-paper-paragraph-id': 'p2' }, P2, state.clock ? h('i', null, state.clock) : null),
        h('ol', null, h('li', { className: 'ps-option-bank-item' }, h('span', { className: 'ps-option-label' }, 'F.'), h('span', { id: 'bank', className: 'ps-option-bank-text' }, OPTION))),
        h('ol', null, h('li', { id: 'q33', 'data-paper-question-id': 'q33' }, h('div', { role: 'button', tabIndex: 0 }, h('span', null, '33.'), h('span', null, STEM)), h('span', { 'data-paper-option-label': 'A' }, h('span', { id: 'choice', className: 'ps-option-text' }, CHOICE)))))),
    h('div', { id: 'lecture' }, state.lecture ? reading.lectureEntries(GROUP, 'q33') : null),
    reading.overlay)
}
createRoot(document.getElementById('root')).render(h(Fixture))
`
const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width" /><style>body{font:17px/1.7 serif;margin:40px;max-width:420px}p{margin:0 0 400px}</style></head><body><div id="root"></div>
<script>window.__fixture = ${JSON.stringify({ P1, P2, OPTION, GROUP, STEM, CHOICE, source })}</script><script type="module" src="/__reading-cards.js"></script></body></html>`
const vite = await createServer({
  root: path.join(root, 'app'), logLevel: 'error', appType: 'custom', server: { host: '127.0.0.1', port: 0, fs: { allow: [root] } },
  plugins: [{
    name: 'reading-cards-harness', enforce: 'pre',
    resolveId: id => (id === '/__reading-cards.js' ? '\0reading-cards' : undefined),
    load: id => (id === '\0reading-cards' ? harness : undefined),
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url !== '/__reading-cards') return next()
        void server.transformIndexHtml(request.url, html).then(page => {
          response.setHeader('content-type', 'text/html; charset=utf-8')
          response.end(page)
        }, next)
      })
    },
  }],
})
await vite.listen()
const url = `http://127.0.0.1:${vite.httpServer.address().port}/__reading-cards`
const browser = await chromium.launch({ headless: true, channel: 'chromium' })

const servePicture = route => (route.request().url().endsWith(`${PICTURE}.svg`) ? route.fulfill({ contentType: 'image/svg+xml', body: DRAWING }) : route.fulfill({ status: 404, body: '{}' }))
async function openPage(options, reply = { json: { paperId: 'paper-x', cards } }) {
  const page = await browser.newPage(options)
  page.on('pageerror', error => check('no page error', false, error.message))
  await page.route('**/api/reading-cards*', route => route.fulfill(reply))
  await page.route('**/api/reading-cards/pictures/*', servePicture)
  await page.goto(url)
  await page.waitForSelector('#p1')
  return page
}
const MARK = '[data-card-mark]'
const card = page => page.locator('.reading-card')

try {
  const page = await openPage({ viewport: { width: 1000, height: 1100 } })
  await page.waitForSelector(MARK)
  const texts = () => page.evaluate(() => ['p1', 'p2', 'bank'].map(id => document.getElementById(id).textContent))
  const before = () => page.evaluate(selector => [...document.querySelectorAll(selector)].map(mark => {
    const range = document.createRange()
    range.setStart(mark.closest('p, span:not([data-card-mark])'), 0)
    range.setEndBefore(mark)
    return range.toString().slice(-6)
  }), MARK)
  const expected = [P1, P2, OPTION]
  const spots = [' water', ' group', 'e page']
  const withOptions = [...spots, 'y more', 'plain']
  check('marks sit right after their phrases; an edited paragraph gets none', JSON.stringify(await before()) === JSON.stringify(spots), await before())
  await page.locator(MARK).nth(1).focus()
  await page.evaluate(() => window.__set({ lecture: true }))
  await page.waitForTimeout(80)
  check('open lecture: marks in options appear, and the focused mark in the text keeps focus', JSON.stringify(await before()) === JSON.stringify(withOptions)
    && await page.evaluate(() => document.activeElement?.getAttribute('aria-label')) === '跨学科 · 心理学：control group', await before())
  check('no mark is ever a button inside a button: the stem keeps its own, the option next to it has one', await page.evaluate(selector => [document.querySelectorAll(`[role=button] ${selector}`).length, document.querySelectorAll(`#choice ${selector}`).length, document.querySelector('#q33 [role=button]').textContent].join('|'), MARK) === `0|1|33.${STEM}`)
  await page.evaluate(() => window.__set({ hidden: true }))
  await page.waitForTimeout(80)
  check('projector with answers still hidden: no marks in options', JSON.stringify(await before()) === JSON.stringify(spots), await before())
  await page.evaluate(() => window.__set({ lecture: false, hidden: false }))
  await page.waitForTimeout(80)
  check('closed again: the option marks are gone and the options are whole', JSON.stringify([await before(), await texts()]) === JSON.stringify([spots, expected]), await before())
  check('the paper text is unchanged character by character', JSON.stringify(await texts()) === JSON.stringify(expected), await texts())
  check('a mark holds no text and carries a screen-reader name', await page.locator(MARK).first().evaluate(mark => mark.textContent === '' && mark.getAttribute('aria-label') === '跨学科 · 化学：hard water' && mark.getAttribute('role') === 'button'))

  const reach = await page.locator(MARK).first().evaluate(mark => {
    const em = parseFloat(getComputedStyle(mark).fontSize)
    const box = mark.getBoundingClientRect()
    const hits = Array.from({ length: 200 }, (_, i) => box.left + i * em / 100).filter(x => document.elementFromPoint(x, box.top + box.height / 2)?.closest('[data-card-mark]') === mark)
    return { icon: mark.firstElementChild.getBoundingClientRect().width / em, taken: box.width / em, clickable: hits.length / 100 }
  })
  check('the smaller icon takes 1em of the line and keeps 1.2em to click', Math.abs(reach.taken - 1) < 0.02 && reach.clickable >= 1.18, reach)

  await page.evaluate(() => window.__set({ clue: true }))
  await page.waitForTimeout(80)
  check('React splits the paragraph for a clue: text whole, marks back', JSON.stringify([await texts(), await before()]) === JSON.stringify([expected, spots]), [await texts(), await before()])
  await page.evaluate(() => window.__set({ clue: false }))
  await page.waitForTimeout(80)
  check('React joins it again: text whole, marks back', JSON.stringify([await texts(), await before()]) === JSON.stringify([expected, spots]), [await texts(), await before()])

  for (const clock of ['0:01', '0:02', '']) {
    await page.evaluate(value => window.__set({ clock: value }), clock)
    await page.waitForTimeout(50)
    const now = [await texts(), await before()]
    check(`other text in the paragraph changes (${clock || 'gone'}): nothing lost`, JSON.stringify(now) === JSON.stringify([[P1, P2 + clock, OPTION], spots]), now)
  }

  await page.locator(MARK).nth(0).click()
  check('closed lecture: explanation shown, answer line withheld', /通常的意思/.test(await card(page).innerText()) && /第 33 题会用到，打开讲评/.test(await card(page).innerText()) && !/选 A/.test(await page.content()), await card(page).innerText())
  const picture = page.locator('.reading-card-picture')
  const place = () => page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect()
    const [title, drawn, text, whole] = [box('.reading-card-title'), box('.reading-card-picture'), box('.reading-card-text'), box('.reading-card')]
    return { size: [drawn.width, drawn.height].map(Math.round), above: Math.round(drawn.top - title.bottom), below: Math.round(text.top - drawn.bottom), off: Math.round(Math.abs(drawn.left + drawn.right - whole.left - whole.right)) }
  })
  await picture.evaluate(image => image.decode())
  const placed = await place()
  check('the picture sits between the title and the explanation: 240 by 120, centred, 10px above and below', JSON.stringify(placed) === JSON.stringify({ size: [240, 120], above: 10, below: 10, off: 0 }), placed)
  check('the picture is decoration: empty alt, nothing for a screen reader', await picture.getAttribute('alt') === '')
  const shownOn = () => page.evaluate(selector => [
    [...document.querySelectorAll(selector)].map(mark => mark.querySelectorAll('.eqb-icon-face[opacity="1"] path[fill="currentColor"]').length).join(''),
    [...(CSS.highlights.get('reading-card') ?? [])].map(String).join('|'),
  ].join(' '), MARK)
  check('open: only that mark turns solid, and its phrase is tinted', await shownOn() === '200 hard water', await shownOn())
  const during = []
  for (const clue of [true, false]) {
    await page.evaluate(value => window.__set({ clue: value }), clue)
    await page.waitForTimeout(80)
    during.push(await shownOn())
  }
  for (const quote of ['hard water made', 'water']) {
    await page.evaluate(value => { window.__undo = window.__markQuote(document.getElementById('p1'), value) }, quote)
    await page.waitForTimeout(80)
    during.push(await shownOn())
    await page.evaluate(() => window.__undo())
    await page.waitForTimeout(80)
    during.push(await shownOn())
  }
  check('open while the paragraph is rewritten or highlighted: the tint stays on the phrase', during.every(now => now === '200 hard water'), during)
  check('opening a card closes the word card and never clicks the paper', (await page.evaluate(() => window.__log.join())) === 'open')
  await page.locator(MARK).nth(2).click()
  check('only one card; when the question asks this phrase nothing is explained', await card(page).count() === 1 && !/意思/.test(await card(page).innerText()) && /第 34 题考的就是它，打开讲评/.test(await card(page).innerText()) && await picture.count() === 0, await card(page).innerText())
  await page.keyboard.press('Escape')
  await page.locator(MARK).nth(1).click()
  await page.waitForTimeout(100)
  check('a picture that cannot be read leaves no gap', await picture.count() === 0 && /通常的意思/.test(await card(page).innerText()))
  await page.locator(MARK).nth(2).click()
  await page.keyboard.press('Escape')
  check('closed: every mark is back to lines, no tint left', await shownOn() === '000 ', await shownOn())
  check('Escape closes and returns focus to the mark', await card(page).count() === 0 && await page.evaluate(() => document.activeElement?.getAttribute('aria-label')) === '俗语：on the same page')
  await page.keyboard.press('Enter')
  check('Enter opens it from the keyboard without motion', await page.locator('.eqb-popover[data-instant]').count() === 1)
  await page.evaluate(() => window.__set({ word: true }))
  await page.waitForTimeout(50)
  check('a word card opening closes the card', await card(page).count() === 0)
  await page.evaluate(() => window.__set({ word: false }))
  await page.locator(MARK).nth(0).click()
  await page.locator('.reading-card-lecture').click()
  check('the question row opens that lecture', (await page.evaluate(() => window.__log.at(-1))) === 'lecture q33' && await card(page).count() === 0)
  await page.locator('#lecture button').click()
  check('opened from the lecture: that entry is solid, the phrase in the text is tinted', await page.locator('#lecture button .eqb-icon-face[opacity="1"] path[fill="currentColor"]').count() === 2 && await shownOn() === '00000 hard water', await shownOn())
  check('the lecture entry opens the same card with the answer line', /选 A/.test(await card(page).innerText()))
  await page.evaluate(() => window.__set({ hidden: true }))
  await page.locator(MARK).nth(2).click()
  check('projector with the answer still hidden: no explanation, no answer line', !/意思|选 B/.test(await card(page).innerText()) && await picture.count() === 0 && /显示答案后再看/.test(await card(page).innerText()), await card(page).innerText())
  const grown = await page.locator('.reading-card-title').evaluate(node => ({ zoom: node.currentCSSZoom, box: node.closest('.reading-card-popover').getBoundingClientRect().toJSON() }))
  check('projector: the card grows with the lecture column and stays on screen', Math.abs(grown.zoom - 1.6) < 0.001 && grown.box.left >= 0 && grown.box.right <= 1000 && grown.box.bottom <= 1100, grown)
  await page.mouse.click(900, 700)
  await page.setViewportSize({ width: 1000, height: 420 })
  await page.evaluate(() => window.__set({ hidden: false }))
  await page.evaluate(() => window.__set({ hidden: true }))
  await page.locator(MARK).nth(0).evaluate(mark => mark.scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(100)
  await page.locator(MARK).nth(0).click()
  await page.waitForTimeout(300)
  const squeezed = await page.locator('.reading-card-popover').evaluate(node => node.getBoundingClientRect().toJSON())
  check('a card with no room above or below is still whole on screen', squeezed.top >= 0 && squeezed.bottom <= 420 && squeezed.left >= 0 && squeezed.right <= 1000, squeezed)
  await page.setViewportSize({ width: 1000, height: 1100 })
  await page.mouse.click(980, 1080)
  check('a click outside closes it', await card(page).count() === 0)

  const evidence = await page.evaluate(({ p1 }) => {
    const root = document.getElementById('p1')
    const html = root.innerHTML
    const out = []
    for (const quote of ['made a difference', 'Boiling hard water made', 'hard water', p1, ' made a difference, and hard water is common. The control group']) {
      const undo = window.__markQuote(root, quote)
      const marks = [...root.querySelectorAll('mark')]
      out.push([marks.length === 1 && marks[0].textContent === quote, root.querySelectorAll('mark [data-card-mark]').length, root.textContent === p1])
      undo?.()
      out.push(root.innerHTML === html && root.textContent === p1)
    }
    return out
  }, { p1: P1 })
  check('evidence highlight covers exactly the quote across marks, and undoes cleanly', JSON.stringify(evidence) === JSON.stringify([[true, 0, true], true, [true, 1, true], true, [true, 0, true], true, [true, 2, true], true, [true, 0, true], true]), evidence)
  await page.waitForTimeout(50)
  check('marks are still in place after highlighting', JSON.stringify(await before()) === JSON.stringify(spots), await before())

  const focus = await page.evaluate(() => {
    const root = document.getElementById('p1')
    const mark = root.querySelector('[data-card-mark]')
    mark.focus({ preventScroll: true })
    const top = scrollY
    const undo = window.__markQuote(root, 'hard water made')
    const during = document.activeElement === mark
    undo()
    return [during, document.activeElement === mark, scrollY === top]
  })
  check('keyboard focus stays on a mark while a highlight crosses it and after it goes (BUB-666)', focus.every(Boolean), focus)

  const stacked = await page.evaluate(() => {
    const root = document.createElement('p')
    const mark = () => Object.assign(document.createElement('span'), { className: 'x' })
    const [a, b] = [mark(), mark()]
    for (const host of [a, b]) host.setAttribute('data-card-mark', '')
    root.append('We drink hard water', a, b, ' every day.')
    document.body.append(root)
    const html = root.innerHTML
    const undo = window.__markQuote(root, 'hard water every')
    const got = [root.querySelector('mark')?.textContent, root.querySelectorAll('mark [data-card-mark]').length]
    undo?.()
    const same = root.innerHTML === html
    root.remove()
    return [...got, same]
  })
  check('evidence highlight crosses two marks at the same spot', JSON.stringify(stacked) === JSON.stringify(['hard water every', 2, true]), stacked)

  const late = await page.evaluate(() => {
    const root = document.body.appendChild(document.createElement('p'))
    root.append('We drink hard water every day.')
    const undo = window.__markQuote(root, 'hard water')
    const host = document.createElement('span')
    host.setAttribute('data-card-mark', '')
    root.querySelector('mark').append(host)
    undo?.()
    const pieces = [...root.childNodes].map(node => node.data ?? node.outerHTML)
    root.remove()
    return pieces
  })
  check('a mark that arrived during the highlight does not leave the text in pieces', JSON.stringify(late) === JSON.stringify(['We drink hard water every day.']), late)

  const lines = []
  for (let width = 250; width <= 420; width += 1) {
    lines.push(...await page.evaluate(({ width, selector }) => {
      document.body.style.maxWidth = `${width}px`
      return [...document.querySelectorAll(selector)].filter(mark => {
        const range = document.createRange()
        range.setStart(mark.previousSibling, mark.previousSibling.data.length - 1)
        range.setEnd(mark.previousSibling, mark.previousSibling.data.length)
        const char = range.getBoundingClientRect()
        const icon = mark.firstElementChild.getBoundingClientRect()
        return icon.top > char.bottom || icon.bottom < char.top || icon.left < char.right - 1
      }).map(mark => `${width}: ${mark.getAttribute('aria-label')}`)
    }, { width, selector: MARK }))
  }
  check('at every width from 250 to 420 a mark stays on the line of its phrase', lines.length === 0, lines.slice(0, 5))
  await page.emulateMedia({ media: 'print' })
  check('print hides the marks', await page.locator(MARK).evaluateAll(marks => marks.every(mark => getComputedStyle(mark).display === 'none')))
  await page.close()

  for (const [name, reply] of [['no cards', { json: { paperId: 'paper-x', cards: [] } }], ['API failure', { status: 500, body: '{}' }]]) {
    const plain = await openPage({}, reply)
    await plain.waitForTimeout(150)
    check(`${name}: the paper is as usual`, await plain.locator(MARK).count() === 0 && await plain.locator('#p1').evaluate(node => node.childNodes.length) === 1 && await plain.locator('[role=alert]').count() === 0)
    await plain.close()
  }

  // 标题里的字卷面都没用过：字体跟小卡一起到，开卡第一眼就是粗体宋体，不再为一两个字各取一片 90 KB 的分片。
  const hanCards = [{ ...cards[0], title: 'football 美式橄榄球' }, { ...cards[1], title: '高尔顿的猜牛重' }, { ...cards[2], title: 'CO₂ 二氧化碳与 10⁴ 倍' }]
  for (const works of [true, false]) {
    const page = await browser.newPage()
    const shards = []
    page.on('request', request => { if (/paper-fonts\/han-700/.test(request.url())) shards.push(request.url()) })
    await page.route('**/api/reading-cards*', route => route.fulfill({ json: { paperId: 'paper-x', cards: hanCards, titleFont: titleFontId(hanCards) } }))
    await page.route('**/api/reading-cards/pictures/*', servePicture)
    await page.route('**/api/reading-cards/title-font/*', async route => (works ? route.fulfill({ contentType: 'font/otf', body: await titleFontBytes(hanCards) }) : route.fulfill({ status: 404, body: '{}' })))
    const answered = page.waitForResponse(/title-font/)
    await page.goto(url)
    await page.waitForSelector(MARK)
    await (await answered).finished()
    await page.waitForTimeout(200)
    const session = await page.context().newCDPSession(page)
    await session.send('DOM.enable')
    await session.send('CSS.enable')
    // 画每个字真正用的字体；customFont 是网页自己带的，不是系统的后备字体。
    const drawnWith = async () => {
      const { root: { nodeId } } = await session.send('DOM.getDocument')
      const { nodeId: title } = await session.send('DOM.querySelector', { nodeId, selector: '.reading-card-title' })
      return (await session.send('CSS.getPlatformFontsForNode', { nodeId: title })).fonts.map(font => `${font.familyName}${font.isCustomFont ? '' : '（系统）'} ${font.glyphCount}`).sort()
    }
    for (const [index, { title }] of hanCards.entries()) {
      await page.locator(MARK).nth(index).click()
      if (!works) await page.waitForFunction(() => document.fonts.status === 'loaded' && [...document.fonts].some(face => face.weight === '700' && face.family.includes('Source Han')), null, { timeout: 20_000 }).then(() => page.waitForTimeout(500))
      // 上下标那一小片照旧开卡才取，等它到。
      if (title.includes('₂')) await page.waitForFunction(() => [...document.fonts].some(face => face.weight === '700' && /U\+2074/i.test(face.unicodeRange)), null, { timeout: 5_000 }).then(() => page.waitForTimeout(100), () => {})
      const fonts = await drawnWith()
      const han = [...title].filter(char => char > '\u2e7f').length
      const right = fonts.filter(font => /^EQB ?Web ?Han/.test(font) && !font.includes('系统')).reduce((sum, font) => sum + Number(font.split(' ').at(-1)), 0)
      if (title.includes('₂')) check(`title font ${works ? 'arrives' : 'cannot be read'}: ₂ and ⁴ are drawn by the paper's own subscript face, nothing by a system font`, fonts.every(font => !font.includes('系统')) && fonts.some(font => /termes/i.test(font)), fonts)
      check(`title font ${works ? 'arrives with the cards' : 'cannot be read, shards fill in'}: every Han character of「${title}」is the paper's bold serif`, right === han, fonts)
    }
    check(works ? 'no 90 KB shard is fetched for a title' : 'without the title font the shards are fetched', works === (shards.length === 0), shards)
    await page.close()
  }

  // 配图先取：只取停下来看的这一屏和上下各半屏的，省流量时一张不取。（拦请求会关掉浏览器缓存，「点开不再取第二遍」这里验不了。）
  for (const saver of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } })
    const asked = []
    const pictured = cards.map((item, index) => ({ ...item, picture: String(index).repeat(32) }))
    await page.addInitScript(on => localStorage.setItem('eqb-listening-save-data-v1', on ? 'on' : 'off'), saver)
    // 手机上刚开关过小卡，requestIdleCallback 会拖到下一次点按才来：取图不能靠它。
    await page.addInitScript(() => { window.requestIdleCallback = () => 0 })
    await page.route('**/api/reading-cards*', route => route.fulfill({ json: { paperId: 'paper-x', cards: pictured } }))
    await page.route('**/api/reading-cards/pictures/*', route => { asked.push(route.request().url().at(-5)); return route.fulfill({ contentType: 'image/svg+xml', headers: { 'cache-control': 'max-age=3600' }, body: DRAWING }) })
    await page.goto(url)
    await page.addStyleTag({ content: '#p2 { margin-top: 3000px } body { padding-bottom: 3000px }' })
    await page.waitForSelector(MARK)
    await page.waitForTimeout(900)
    const first = asked.join('')
    // 一路滚过去再滚回来，中间不停。
    const far = await page.locator('#p2').evaluate(node => node.getBoundingClientRect().top + scrollY - 300)
    await page.evaluate(async y => { scrollTo(0, y); await new Promise(resolve => setTimeout(resolve, 80)); scrollTo(0, 0) }, far)
    await page.waitForTimeout(900)
    const passed = asked.join('')
    await page.evaluate(y => scrollTo(0, y), far)
    await page.waitForTimeout(900)
    const stopped = asked.join('')
    if (saver) check('data saver on: no picture is fetched ahead', stopped === '', stopped)
    else check('pictures near the screen are fetched before a card is opened, the far one only once the reader stops there', [...first].sort().join('') === '01' && passed === first && stopped === `${first}2`, [first, passed, stopped])
    await page.close()
  }

  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const phone = await context.newPage()
  await phone.route('**/api/reading-cards*', route => route.fulfill({ json: { paperId: 'paper-x', cards } }))
  let release
  const held = new Promise(resolve => { release = resolve })
  await phone.route('**/api/reading-cards/pictures/*', async route => { await held; await servePicture(route) })
  await phone.goto(url)
  await phone.waitForSelector(MARK)
  const icon = await phone.locator(`${MARK} svg`).nth(2).boundingBox()
  await phone.touchscreen.tap(icon.x + icon.width / 2, icon.y + icon.height / 2 + 18)
  await phone.waitForTimeout(400)
  check('phone: a tap 18px off the icon still opens the bottom sheet', await phone.locator('.reading-card-sheet .reading-card').count() === 1)
  check('phone: the paper click behind that tap is swallowed', !(await phone.evaluate(() => window.__log.join())).includes('paper click'))
  await phone.locator('.reading-card-close').tap()
  await phone.waitForTimeout(400)
  await phone.locator(MARK).nth(0).tap()
  await phone.waitForTimeout(400)
  const height = () => phone.locator('.reading-card-sheet .reading-card').evaluate(node => node.getBoundingClientRect().height)
  const waiting = await height()
  release()
  await phone.locator('.reading-card-picture').evaluate(image => image.decode())
  const box = await phone.locator('.reading-card-picture').boundingBox()
  check('phone: same size, and the card does not move when the picture arrives', await height() === waiting && box.width === 240 && box.height === 120, [waiting, await height(), box])
  const ring = () => phone.evaluate(() => getComputedStyle(document.activeElement.matches('[data-card-mark]') ? document.activeElement.firstElementChild : document.activeElement).outlineStyle)
  await phone.locator('.reading-card-close').tap()
  await phone.waitForTimeout(400)
  check('phone: closing by touch returns focus to the mark without a ring', await ring() === 'none' && await phone.evaluate(() => document.activeElement.hasAttribute('data-card-mark')), await ring())
  await phone.keyboard.press('Shift')
  check('phone: a key press brings the ring back', await ring() === 'solid', await ring())
  await phone.evaluate(() => { document.body.style.padding = '600px 0 900px' })
  await phone.locator(MARK).nth(2).evaluate(mark => window.scrollBy(0, mark.getBoundingClientRect().bottom - (innerHeight - 100)))
  await phone.waitForTimeout(100)
  const low = await phone.locator(`${MARK} svg`).nth(2).boundingBox()
  await phone.touchscreen.tap(low.x + low.width / 2, low.y + low.height / 2)
  await phone.waitForTimeout(900)
  const lifted = await phone.evaluate(selector => [document.querySelectorAll(selector)[2].firstElementChild.getBoundingClientRect().bottom, document.querySelector('.reading-card-sheet').getBoundingClientRect().top], MARK)
  check('phone: a mark near the bottom is lifted clear of the sheet', lifted[0] <= lifted[1] && lifted[1] - lifted[0] < 40, lifted)
  await phone.touchscreen.tap(200, 20)
  await phone.waitForTimeout(400)
  check('phone: a tap outside closes it', await card(phone).count() === 0)
  const covered = await phone.evaluate(selector => [...document.querySelectorAll(selector)].filter(mark => {
    mark.scrollIntoView({ block: 'center' })
    const text = mark.previousSibling
    const range = document.createRange()
    range.setStart(text, text.data.length - 1)
    range.setEnd(text, text.data.length)
    const box = range.getBoundingClientRect()
    return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest(selector)
  }).length, MARK)
  check('phone: the letter next to a mark is still text, so a long press looks the word up', covered === 0, covered)
} finally {
  await browser.close()
  await vite.close()
}
if (failed) { console.error(`FAILED ${failed}  passed ${passed}`); process.exit(1) }
console.log(`OK ${passed}`)
