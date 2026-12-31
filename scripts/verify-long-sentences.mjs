#!/usr/bin/env node
// verify-resource: browser-render
// Verification: 预制的长难句分析 (BUB-723). Runs the store / route / matching tests, then mounts the real selection hook on a
// fixture paper in Chromium: the pen after each long sentence, the card it opens, the hold on the paper, answers never early.
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import { passageFingerprint } from '../shared/content-fingerprint/fingerprint.mjs'
import { buildCanonicalContinuationWritingConsumptionSurfaceData } from '../shared/paper-normalization/canonicalPaperGroupSurfaceAdapter.mjs'
import { buildSelectionSourceFromConsumption } from '../shared/paper-selection/sourceProjection.mjs'
import { compileFixture } from '../shared/sentence-analysis/compileFixture.mjs'
import { packAnalysis } from '../shared/sentence-analysis/premade.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const unit = spawnSync(process.execPath, ['--test', path.join(root, 'server/long-sentences/longSentences.test.mjs'),
  path.join(root, 'scripts/long-sentences/build.test.mjs')], { cwd: root, stdio: 'inherit' })
if (unit.status !== 0) process.exit(unit.status ?? 1)

const { chromium } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')
let passed = 0
let failed = 0
function check(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) } else { failed += 1; console.error(`FAIL ${name}${details === '' ? '' : `\n  ${JSON.stringify(details)}`}`) }
}

const paperId = 'paper-2022-ii'
const store = new URL('../test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store/', import.meta.url)
const db = new DatabaseSync(new URL('publication.sqlite', store).pathname, { readOnly: true })
const load = id => createCanonicalConsumerRuntime({ rootDir: store.pathname, db }).load({ paperId: id, consumerId: 'screen', version: 'v1' })
const consumption = load(paperId)
// 读后续写：两句段首印在答题框里。第一句按库里常见的写法带上「Paragraph 1:」，卷面上不印它。
const WRITING = 'group-2025-i-writing-continuation'
const OPENERS = ['I realized it was me who was at fault.', "With the biscuits my wife had made, I arrived at my brother's door."]
const writing = structuredClone(load('paper-2025-i'))
const opener = writing.selections.flatMap(item => item.projectedOccurrences).flatMap(item => item.content.blocks).find(block => block.inlines?.[0]?.text === OPENERS[0])
opener.inlines[0].text = `Paragraph 1: ${OPENERS[0]}`
const box = buildCanonicalContinuationWritingConsumptionSurfaceData({ consumption: writing, groupId: WRITING, renderedGroupIds: [WRITING] })
db.close()
const source = buildSelectionSourceFromConsumption(consumption)
const [READING, FILL] = ['group-2022-ii-reading-b', 'group-2022-ii-grammar-fill']
const paragraphs = source.streams.flatMap(stream => stream.leaves.filter(leaf => leaf.kind === 'paragraph' && [READING, FILL].includes(stream.groupId))
  .map(leaf => ({ groupId: stream.groupId, id: leaf.id, text: stream.text.slice(leaf.start, leaf.end) })))
const premade = (id, text, subject, predicate, shown, zh = '译文。') => ({ id, text, ...(shown ? { shown } : {}), analysis: packAnalysis(compileFixture({ id, sentenceText: text, roots: ['c0'], translationZh: zh, units: [
  { id: 'c0', quote: text, form: 'clause' },
  { id: 's', quote: subject, occurrence: 1, role: 'subject', form: 'phrase', layer: 'c0', parent: 'c0', zh: [zh.slice(0, 2)] },
  { id: 'p', quote: predicate, role: 'predicate', form: 'verb-group', layer: 'c0', parent: 'c0' },
], relations: [{ id: 'r1', kind: 'subject-predicate', from: 's', to: ['p'] }] }, { id })) })
const NEW = 'His father frequently amused the boy with a tablet computer which was loaded with colorful pictures that come alive when you poke them.'
const FACE = 'I’ve spent little time in front of a camera, since I have a face made for radio.'
const SLIPPED = 'When he looked down, he accidentally slipped and fell over the edge.'
// 录音稿里的一句：不在卷面上。
const SPOKEN = 'The man I met on the train last week lost the bag his sister had made him.'
// 录音稿里特别长的一句：讲评栏那么宽，开出来的卡比句子下面剩的地方高。
const LONG = 'The volunteers who had walked along the river since early morning, carrying bags that were heavier than any of them had expected, finally reached the old wooden bridge, where a man who had once repaired boats for a living told them stories about the floods that his grandfather had seen, and nobody who listened that afternoon wanted to leave before the sun went down behind the hills.'
const sentences = [
  // 引号改直：卷面返修只动标点时照样对得上。
  premade('a1', NEW, 'His father', 'amused'), premade('a2', FACE.replace('’', "'"), 'I', 'spent'),
  premade('b1', SLIPPED, 'he', 'slipped', SLIPPED.replace('accidentally', '__60__ (accidental)')),
  premade('t1', SPOKEN, 'The man', 'lost'),
  premade('t2', LONG, 'The volunteers', 'reached', undefined, '志愿者从清早就沿着河走，提的袋子比谁想的都重，最后终于走到那座旧木桥；桥上有个从前靠修船过活的人，给他们讲他祖父见过的几场洪水，那天下午听的人，没有一个愿意在太阳落到山后面以前离开。'),
  premade('gone', 'This sentence was edited after its analysis was written.', 'This sentence', 'was edited'),
]
const openerSentences = [premade('w1', OPENERS[0], 'I', 'realized'), premade('w2', OPENERS[1], 'I', 'arrived')]
const card = { id: 'c1', category: '百科', title: '平板电脑', concept: '说明', here: '说明', questionNo: null, testsThis: false, groupId: READING, leafKind: 'paragraph',
  textHash: passageFingerprint(paragraphs.find(item => item.text.includes(NEW)).text), anchor: 'tablet computer', nth: 0 }

// 一张小卡讲的词组正好收在段首句末尾：小卡标记和小笔挨在一起。
const openerCard = { ...card, id: 'c2', groupId: WRITING, textHash: passageFingerprint(`Paragraph 1: ${OPENERS[0]}`), anchor: 'at fault.' }

const src = file => JSON.stringify(`/@fs/${root}/app/src/${file}`)
const harness = `
import React, { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { usePaperSelectionTranslation } from ${src('features/paper-browse/selection/usePaperSelectionTranslation.tsx')}
import { useReadingCards } from ${src('features/paper-browse/reading-cards/useReadingCards.tsx')}
import { WritingPaperPage } from ${src('features/paper-intelligence/WritingPaperPage.tsx')}
import { ListeningSentenceFollow } from ${src('features/paper-browse/ListeningSentenceFollow.tsx')}
import ${src('shared-ui/tokens.css')}
import ${src('shared-ui/motion.css')}
const { paperId, consumption, paragraphs, groups, pageModel } = window.__fixture
const h = React.createElement
window.__log = []
const audio = new Audio()
const spoken = ['Good morning.', ${JSON.stringify(SPOKEN)}.replace('The man', 'the man'), 'What a pity!', 'Did he find it?'].map((en, index) => ({ id: 's' + index, en, zh: '译文。', utf16Start: 0, utf16End: en.length, passes: [{ start: index * 3, end: index * 3 + 3 }] }))
const longSpoken = [['l0', 'Good evening.'], ['l1', ${JSON.stringify(LONG)}]].map(([id, en]) => ({ ...spoken[0], id, en, utf16End: en.length }))
const holdPaper = who => window.__log.push('hold ' + who), releasePaper = who => window.__log.push('release ' + who)
function Fixture() {
  const hostRef = useRef(null)
  const [state, setState] = useState({ on: true, cards: true, answers: false, tick: '' })
  window.__set = patch => setState(current => ({ ...current, ...patch }))
  const answersShown = () => state.answers
  const selection = usePaperSelectionTranslation({ paperId, consumption, hostRef, longOn: state.on, answersShown, holdPaper, releasePaper })
  window.__selection = selection
  const cards = useReadingCards({ paperId, source: selection.source, hostRef, enabled: true, marksShown: state.cards, wordCardOpen: selection.cardOpen, projector: false,
    questionIdOf: () => null, answerState: () => 'closed', optionAnswersShown: () => false, onOpenLecture: () => {}, onOpen: selection.closeDictionaryPanel })
  return h(React.Fragment, null,
    h('button', { id: 'before' }, '前面的键'),
    h('div', { ref: hostRef, onClick: () => window.__log.push('paper click') }, groups.map(groupId =>
      h('div', { key: groupId, className: 'paper-browse-group-card', 'data-paper-browse-anchor': groupId }, paragraphs.filter(item => item.groupId === groupId).map(item =>
        h('p', { key: item.id, 'data-paper-paragraph-id': item.id }, state.tick && item.text.includes('His father') ? [item.text.slice(0, 40), h('b', { key: 'b' }, item.text.slice(40, 60)), item.text.slice(60)] : item.text))))),
    h('output', { id: 'counts' }, groups.map(selection.longSentenceCount).join()),
    state.transcript && h('div', { className: 'paper-browse-lecture-panel' }, h(ListeningSentenceFollow, { sentences: spoken, marks: state.marked ? spoken.map(({ en }) => [{ text: en, answer: false, clue: true, before: ['14'], after: [], kinds: [] }]) : undefined, audio, reviewedSentence: null, onQuestion: () => {},
      onActivate: () => window.__log.push('play'), longSentences: selection.transcriptLongSentences, transcriptCollapsed: state.collapsed })),
    // 讲评栏的样子：右边一条、自己滚、栏头钉在上面；投屏时字放大。
    state.lecture && h('div', { className: 'paper-browse-lecture-panel', style: { position: 'fixed', inset: state.lecture.inset, width: state.lecture.width, boxSizing: 'border-box', padding: 16, paddingTop: 0, overflowY: 'auto', background: '#fff' } },
      h('header', { className: 'paper-browse-lecture-head', style: { position: 'sticky', top: 0, height: 50, background: '#fff' } }, '听力第二节'),
      h('div', { style: { zoom: state.lecture.zoom } }, h('div', { style: { height: 180 } }), h(ListeningSentenceFollow, { sentences: longSpoken, audio, reviewedSentence: null, onQuestion: () => {},
        onActivate: () => {}, longSentences: selection.transcriptLongSentences, transcriptCollapsed: false }))),
    selection.overlay, cards.overlay)
}
function Writing() {
  const hostRef = useRef(null)
  const [essay, setEssay] = useState(null)
  const [marks, setMarks] = useState({ pens: true, cards: false })
  window.__essay = setEssay
  window.__marks = setMarks
  const selection = usePaperSelectionTranslation({ paperId, consumption, hostRef, longOn: marks.pens, answersShown: () => false, holdPaper, releasePaper })
  const cards = useReadingCards({ paperId, source: selection.source, hostRef, enabled: true, marksShown: marks.cards, wordCardOpen: selection.cardOpen, projector: false,
    questionIdOf: () => null, answerState: () => 'closed', optionAnswersShown: () => false, onOpenLecture: () => {}, onOpen: selection.closeDictionaryPanel })
  return h(React.Fragment, null, h('output', { id: 'counts' }, selection.longSentenceCount(groups[0])),
    h('div', { ref: hostRef }, h('div', { className: 'paper-browse-group-card', 'data-paper-browse-anchor': groups[0] },
      h(WritingPaperPage, { pageModel, lectureEssay: essay ? { essay } : undefined, onAnswerBoxActivate: () => window.__log.push('lecture') }))),
    selection.overlay, cards.overlay)
}
createRoot(document.getElementById('root')).render(h(pageModel ? Writing : Fixture))
`
const html = fixture => `<!doctype html><html lang="zh"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width" /><style>body{font:17px/1.7 serif;margin:40px;max-width:640px}</style></head><body><div id="root"></div>
<script>window.__fixture = ${JSON.stringify(fixture).replaceAll('<', '\\u003c')}</script><script type="module" src="/__long.js"></script></body></html>`
const pages = {
  '/__long': html({ paperId, consumption, paragraphs, groups: [READING, FILL] }),
  '/__long-writing': html({ paperId: 'paper-2025-i', consumption: writing, paragraphs: [], groups: [WRITING], pageModel: box.pageModel }),
}
const vite = await createServer({
  root: path.join(root, 'app'), logLevel: 'error', appType: 'custom', server: { host: '127.0.0.1', port: 0, fs: { allow: [root] } },
  plugins: [{
    name: 'long-sentences-harness', enforce: 'pre',
    resolveId: id => (id === '/__long.js' ? '\0long' : undefined),
    load: id => (id === '\0long' ? harness : undefined),
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (!Object.hasOwn(pages, request.url)) return next()
        void server.transformIndexHtml(request.url, pages[request.url]).then(page => {
          response.setHeader('content-type', 'text/html; charset=utf-8')
          response.end(page)
        }, next)
      })
    },
  }],
})
await vite.listen()
const url = `http://127.0.0.1:${vite.httpServer.address().port}/__long`
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
const shots = process.env.SHOTS
if (shots) mkdirSync(shots, { recursive: true })

const PEN = '.long-sentence-mark'
const CARD = '.paper-sentence-analysis'
async function openPage(options, { status = 200, at = url, items = sentences } = {}) {
  const page = await browser.newPage(options)
  page.on('pageerror', error => check('no page error', false, error.message))
  await page.route('**/api/**', route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/api/long-sentences') return route.fulfill(status === 200 ? { json: { paperId: new URL(route.request().url()).searchParams.get('paperId'), sentences: items } } : { status, body: '{}' })
    if (pathname === '/api/reading-cards') return route.fulfill({ json: { paperId: new URL(route.request().url()).searchParams.get('paperId'), cards: [at === url ? card : openerCard] } })
    return route.fulfill({ status: 404, json: {} })
  })
  // SLOW=4：CPU 放慢几倍，查时间差。
  if (process.env.SLOW) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.SLOW) })
  await page.goto(at)
  await page.waitForSelector('#counts')
  return page
}
// 画面停下来再数：字体到了、动画完了、接连几帧页面没再改动。机器慢时，固定等几十毫秒不够。
const settle = page => page.evaluate(async () => {
  let still = 0
  const watch = new MutationObserver(() => { still = 0 })
  watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
  const until = performance.now() + 10_000
  while (still < 6 && performance.now() < until) {
    await new Promise(done => requestAnimationFrame(() => setTimeout(done, 10)))
    const moving = document.fonts.status !== 'loaded' || document.getAnimations().some(({ playState, effect }) => playState === 'running' && effect.getComputedTiming().endTime !== Infinity)
    still = moving ? 0 : still + 1
  }
  watch.disconnect()
})
const paperText = page => page.evaluate(() => [...document.querySelectorAll('[data-paper-paragraph-id]')].map(el => el.textContent).join('\n'))
const before = page => page.evaluate(selector => [...document.querySelectorAll(selector)].map(mark => {
  const range = document.createRange()
  range.setStart(mark.closest('p'), 0)
  range.setEndBefore(mark)
  return range.toString().slice(-10)
}), PEN)
const lit = page => page.evaluate(() => [...(CSS.highlights.get('long-sentence') ?? [])].map(String).join('|'))
const log = page => page.evaluate(() => window.__log.splice(0).join(','))
const select = (page, quote) => page.evaluate(text => {
  const walker = document.createTreeWalker(document.querySelector('.paper-browse-group-card'), NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.data.indexOf(text)
    if (at < 0) continue
    getSelection().setBaseAndExtent(node, at, node, at + text.length)
    return true
  }
  return false
}, quote)
const whole = paragraphs.map(item => item.text).join('\n')

try {
  const page = await openPage({ viewport: { width: 1000, height: 1100 }, deviceScaleFactor: shots ? 2 : 1 })
  await page.waitForSelector(PEN)
  await settle(page)
  check('a pen after each long sentence, none for the edited one, none where the blank is not answered yet', (await before(page)).join('|') === 'poke them.|for radio.', await before(page))
  check('the paper text does not change', await paperText(page) === whole)
  check('the count is what can be opened now', await page.locator('#counts').innerText() === '2,0')
  const pens = page.locator(PEN)
  await pens.nth(0).click()
  await settle(page)
  await page.waitForSelector(CARD)
  await settle(page)
  if (shots) await page.screenshot({ path: `${shots}/card.png` })
  check('the pen opens the analysis at once, lights its sentence and holds the paper', await lit(page) === NEW && await log(page) === 'hold analysis'
    && (await page.locator(CARD).getAttribute('data-sa-status')) === 'ok' && await pens.nth(0).getAttribute('aria-expanded') === 'true', [await lit(page), await page.locator(CARD).getAttribute('data-sa-status')])
  check('the open pen is the solid one', await pens.nth(0).locator('.eqb-icon-face[opacity="1"] [fill="currentColor"]').count() > 0 && await pens.nth(1).locator('.eqb-icon-face[opacity="1"] [fill="currentColor"]').count() === 0)
  await page.waitForTimeout(600)
  check('late policies do not close it', await page.locator(CARD).count() === 1)
  await page.evaluate(() => window.__set({ tick: 'x' }))
  await settle(page)
  check('a React rewrite of that paragraph keeps text, pens and light', await paperText(page) === whole && (await before(page)).length === 2 && await lit(page) === NEW, await before(page))
  await page.evaluate(() => window.__set({ tick: '' }))
  await settle(page)
  check('and back', await paperText(page) === whole && (await before(page)).length === 2 && await lit(page) === NEW)
  await pens.nth(0).click()
  await settle(page)
  check('the same pen closes it and lets go of the paper', await page.locator(CARD).count() === 0 && await log(page) === 'release analysis' && await lit(page) === '')
  await pens.nth(0).click()
  await settle(page)
  await pens.nth(1).click()
  await settle(page)
  check('another pen moves the card over', await page.locator(CARD).count() === 1 && await lit(page) === FACE && await pens.nth(0).getAttribute('aria-expanded') === 'false')
  await page.mouse.click(900, 1000)
  await settle(page)
  check('a click elsewhere closes it, and the next click on its pen opens it again', await page.locator(CARD).count() === 0)
  await pens.nth(1).click()
  await settle(page)
  check('…opens it again', await page.locator(CARD).count() === 1)
  await page.keyboard.press('Escape')
  await settle(page)
  check('Escape closes it and gives the focus back to the pen', await page.locator(CARD).count() === 0 && await page.evaluate(() => document.activeElement?.matches('.long-sentence-mark')))

  // 键盘
  await page.locator('#before').focus()
  await pens.nth(0).focus()
  await settle(page)
  await page.keyboard.press('Enter')
  await settle(page)
  await page.waitForSelector(CARD)
  await settle(page)
  check('from the keyboard the focus goes into the card', await page.evaluate(selector => Boolean(document.activeElement?.closest(selector)), CARD))
  await page.keyboard.press('Escape')
  await settle(page)
  check('and comes back', await page.evaluate(() => document.activeElement?.matches('.long-sentence-mark')))
  await log(page)

  // 小卡和长难句落在同一句
  const both = async () => [await page.locator('.eqb-card-mark').count(), await paperText(page) === whole]
  check('a card mark and a pen in one sentence', (await both()).join() === '3,true', await both())
  for (const patch of [{ cards: false }, { cards: true }, { on: false }, { on: true }, { cards: false, on: false }, { cards: true, on: true }, { tick: 'x' }, { cards: false }, { tick: '' }, { cards: true }]) {
    await page.evaluate(next => window.__set(next), patch)
    await settle(page)
  }
  check('switched on and off in any order, the text stays whole', (await both()).join() === '3,true' && (await before(page)).join('|') === 'poke them.|for radio.', [await both(), await before(page)])
  await page.locator('.eqb-card-mark:not(.long-sentence-mark)').click()
  await page.waitForSelector('.reading-card')
  await settle(page)
  await pens.nth(0).click()
  await settle(page)
  check('one card at a time', await page.locator('.reading-card').count() === 0 && await page.locator(CARD).count() === 1)
  await page.keyboard.press('Escape')
  await settle(page)

  // 选中
  await page.evaluate(() => window.__set({ on: false }))
  await settle(page)
  check('switch off: pens go, the count stays', await pens.count() === 0 && await page.locator('#counts').innerText() === '2,0')
  await select(page, 'colorful pictures that come alive')
  const analyse = page.getByRole('button', { name: '分析此句' })
  await analyse.waitFor()
  await analyse.click()
  await page.waitForSelector(CARD)
  await settle(page)
  check('part of a long sentence selected: the toolbar opens the same card, pens off or not', await lit(page) === NEW)
  await page.keyboard.press('Escape')
  await settle(page)
  await select(page, 'We journalists live in a new age')
  await settle(page)
  check('nothing to offer on a sentence without an analysis', await analyse.count() === 0)
  await page.evaluate(() => getSelection().removeAllRanges())

  // 答案
  const at = quote => page.evaluate(text => {
    const p = [...document.querySelectorAll('[data-paper-paragraph-id]')].find(el => el.textContent.includes(text))
    const node = p.firstChild, index = node.data.indexOf(text), range = document.createRange()
    range.setStart(node, index); range.setEnd(node, index + text.length)
    return window.__selection.analysisAt(range)
  }, quote)
  check('a sentence with a blank is not there before the answers are', await at('slipped and fell') === null && !(await page.evaluate(() => window.__selection.openAnalysis('b1'))))
  await page.evaluate(() => window.__set({ answers: true, on: true }))
  await settle(page)
  check('and is there once they are', await at('slipped and fell') === 'b1' && await page.locator('#counts').innerText() === '2,1' && await pens.count() === 3)
  await page.evaluate(() => window.__selection.openAnalysis('b1'))
  await settle(page)
  await page.waitForSelector(CARD)
  await settle(page)
  check('its card shows the filled sentence', (await page.locator(CARD).innerText()).replace(/\s+/gu, ' ').includes('accidentally'))
  await page.evaluate(() => window.__set({ answers: false }))
  await settle(page)
  check('answers put away: the card goes with them', await page.locator(CARD).count() === 0 && await pens.count() === 2)
  await page.emulateMedia({ media: 'print' })
  check('nothing on paper', await pens.nth(0).evaluate(el => getComputedStyle(el).display) === 'none')
  await page.close()

  const phone = await openPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: shots ? 2 : 1 })
  await phone.waitForSelector(PEN)
  await settle(phone)
  await phone.locator(PEN).first().evaluate(el => el.scrollIntoView({ block: 'center' }))
  // 开卡会把卷面往上让一点，每次点之前重新量。
  const near = () => phone.locator(PEN).first().evaluate(el => {
    const box = el.firstElementChild.getBoundingClientRect()
    return [box.left + box.width / 2 + 6, box.top - 8]
  })
  await phone.touchscreen.tap(...await near())
  await settle(phone)
  await phone.waitForSelector(CARD)
  await settle(phone)
  if (shots) await phone.screenshot({ path: `${shots}/phone.png` })
  check('phone: a tap next to the pen opens it once', await phone.locator(CARD).count() === 1)
  await phone.touchscreen.tap(...await near())
  await settle(phone)
  check('phone: the same tap closes it', await phone.locator(CARD).count() === 0)
  await phone.close()

  // 续写答题框里的段首句（BUB-769）：整个框一点就打开讲评，小笔和查词要在它里面各管各的。
  for (const phone of [false, true]) {
    const name = phone ? 'opener on a phone' : 'opener'
    const page = await openPage(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1000, height: 900 } }, { at: `${url}-writing`, items: openerSentences })
    const pens = page.locator(PEN)
    const press = target => (phone ? target.tap() : target.click())
    const shown = () => page.evaluate(() => [...document.querySelectorAll('.pi-writing-starter-text')].map(el => el.textContent).join('|'))
    await pens.first().waitFor()
    await settle(page)
    check(`${name}: a pen after each opener, not inside a button`, (await before(page)).join('|') === OPENERS.map(text => text.slice(-10)).join('|')
      && await pens.evaluateAll(all => all.every(el => !el.parentElement.closest('button, [role="button"]'))), await before(page))
    check(`${name}: the openers read as before, without the source label`, await shown() === OPENERS.join('|'), await shown())
    // 段末的小笔：最后一行正好排满时也不能单独掉到下一行，开关小笔不多出一行。
    const alone = await page.evaluate(selector => {
      const out = []
      for (const mark of document.querySelectorAll(selector)) {
        const line = mark.closest('p'), text = mark.previousSibling, range = document.createRange()
        range.setStart(text, text.data.length - 1)
        range.setEnd(text, text.data.length)
        for (let width = 90; width < 420; width += 2) {
          line.style.width = `${width}px`
          const height = line.getBoundingClientRect().height, dropped = mark.firstElementChild.getBoundingClientRect().top >= range.getBoundingClientRect().bottom - 2
          mark.style.display = 'none'
          if (dropped || line.getBoundingClientRect().height !== height) out.push([width, text.data.slice(-8)])
          mark.style.display = ''
        }
        line.style.width = ''
      }
      return out
    }, PEN)
    check(`${name}: at the end of a paragraph the pen never takes a line of its own`, alone.length === 0, alone.slice(0, 6))
    await press(pens.first())
    await page.waitForSelector(CARD)
    await settle(page)
    check(`${name}: the pen opens the analysis and marks the sentence, the lecture stays shut`, await lit(page) === OPENERS[0] && await log(page) === 'hold analysis', await lit(page))
    if (shots) await page.screenshot({ path: `${shots}/opener-${phone ? 'phone' : 'desk'}.png` })
    // 手机上这张短卷滚不动，卡盖住小笔，用卡上的叉关。
    await press(phone ? page.locator(CARD).getByRole('button', { name: /关闭/ }) : pens.first())
    await settle(page)
    await log(page)
    await press(page.locator('.pi-writing-starter-text').first())
    await settle(page)
    check(`${name}: a click on the printed sentence does not open the lecture`, await log(page) === '')
    if (!phone) {
      await select(page, 'was me who')
      await page.getByRole('button', { name: '分析此句' }).click()
      await page.waitForSelector(CARD)
      await settle(page)
      check(`${name}: words picked in it are known to the toolbar, past the label that is not printed`, await lit(page) === OPENERS[0] && !(await log(page)).includes('lecture'))
      await page.keyboard.press('Escape')
      await settle(page)
      await log(page)
      await page.getByRole('button', { name: /点击打开讲评/ }).focus()
      await page.keyboard.press('Enter')
      check(`${name}: the keyboard still opens the lecture`, await log(page) === 'lecture')
    }
    const blank = { position: { x: 12, y: 12 } }
    await (phone ? page.locator('.pi-writing-answer-box').tap(blank) : page.locator('.pi-writing-answer-box').click(blank))
    check(`${name}: the blank part of the box still opens the lecture, once`, await log(page) === 'lecture')
    // 段末挨着两个标记：不叠、都点得到；收走一个，剩下的变回悬着，再开又恢复。
    const ending = () => page.evaluate(() => [...document.querySelector('.pi-writing-starter-text').querySelectorAll('.eqb-card-mark')].map(mark => {
      const { left, right, top, bottom } = mark.firstElementChild.getBoundingClientRect()
      return { left, right, hangs: mark.hasAttribute('data-paragraph-end'), hit: mark.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2)) }
    }))
    const marks = async next => {
      await page.evaluate(value => window.__marks(value), next)
      await settle(page)
      return ending()
    }
    const apart = found => found.length === 2 && found.every(({ hangs, hit }) => !hangs && hit) && Math.abs(found[0].left - found[1].left) >= (found[0].right - found[0].left) * 0.8
    const single = found => found.length === 1 && found[0].hangs && found[0].hit
    const two = await marks({ pens: true, cards: true })
    check(`${name}: a card mark and a pen side by side at the end do not cover each other`, apart(two), two)
    if (shots) await page.locator('.pi-writing-answer-box').screenshot({ path: `${shots}/two-${phone ? 'phone' : 'desk'}.png` })
    const steps = [await marks({ pens: true, cards: false }), await marks({ pens: true, cards: true }), await marks({ pens: false, cards: true }), await marks({ pens: true, cards: true })]
    check(`${name}: one switched off, the other hangs again, and back`, single(steps[0]) && apart(steps[1]) && single(steps[2]) && apart(steps[3]), steps)
    const cell = value => page.evaluate(on => document.querySelector('.pi-writing-starter-text').closest('p').toggleAttribute('data-canonical-cell-id', on), value)
    await cell(true)
    await marks({ pens: false, cards: false })
    const inCell = await marks({ pens: true, cards: false })
    check(`${name}: in a table cell it keeps its width, off the ruling`, inCell.length === 1 && !inCell[0].hangs, inCell)
    await cell(false)
    await marks({ pens: false, cards: false })
    await marks({ pens: true, cards: false })
    await page.evaluate(text => window.__essay(text), `${OPENERS[0]} I called him that night.\n\n${OPENERS[1]} He smiled.`)
    await settle(page)
    check(`${name}: with the model essay printed behind them the pens stay on the openers`, (await before(page)).length === 2 && await page.locator(`${PEN}[data-paragraph-end]`).count() === 0 && await shown() === OPENERS.join('|')
      && (await page.locator('.pi-writing-answer-box').innerText()).includes('that night'), await before(page))
    await page.close()
  }

  for (const phone of [false, true]) {
    const name = phone ? 'transcript on a phone' : 'transcript'
    const spoken = await openPage(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1000, height: 1100 } })
    const pens = spoken.locator(`.listening-follow-lines ${PEN}`)
    const press = () => (phone ? pens.first().tap() : pens.first().click())
    await spoken.evaluate(() => window.__set({ transcript: true }))
    await settle(spoken)
    await pens.first().waitFor()
    await settle(spoken)
    check(`${name}: one pen, on the sentence that was written, outside the play button`, await pens.count() === 1
      && await pens.evaluate(el => !el.closest('button') && el.closest('.listening-follow-line').textContent.includes('lost the bag')))
    check(`${name}: the play button reads the sentence out`, await spoken.locator('.long-sentence-play').getAttribute('aria-label') === SPOKEN.replace('The man', 'the man'))
    // 小笔排在字里，不量位置：换行、字体、字号、投屏放大，改完那一刻就得在最后一个词旁边、不伸出录音稿的框，等下一帧都不算。
    const strays = await spoken.evaluate(selector => {
      const list = document.querySelector('.listening-follow-lines'), row = list.querySelector(selector).closest('.listening-follow-line')
      const words = row.querySelector('.listening-follow-sentence'), text = words.querySelector('[aria-hidden]').firstChild, own = words.style.fontFamily, out = []
      const look = what => {
        const range = document.createRange()
        range.setStart(text, text.length - 1)
        range.setEnd(text, text.length)
        const end = range.getBoundingClientRect(), pen = row.querySelector(`${selector} > .eqb-icon`).getBoundingClientRect(), em = Number.parseFloat(getComputedStyle(words).fontSize) * (list.currentCSSZoom ?? 1)
        const box = list.getBoundingClientRect()
        // 上下按字号算：不同字体的字高不同，框的底边差得多一点。
        if (pen.left < end.right - .2 * em || pen.left > end.right + .5 * em || Math.abs(pen.bottom - end.bottom) > .3 * em || pen.right > box.left + list.clientWidth * (list.currentCSSZoom ?? 1)) out.push([what, pen.left - end.right, pen.bottom - end.bottom, pen.right - box.left])
      }
      look('as it is')
      for (const family of ['serif', 'sans-serif', 'monospace', 'cursive', 'Liberation Serif', 'DejaVu Serif', 'WenQuanYi Zen Hei']) {
        words.style.fontFamily = family
        look(family)
        for (let width = 260; width <= 420; width += 3) {
          list.style.width = `${width}px`
          look(`${family} ${width}`)
        }
        list.style.width = ''
      }
      words.style.fontFamily = own
      for (const zoom of [1.1, 1.5]) { list.style.zoom = zoom; look(`zoom ${zoom}`) }
      list.style.zoom = ''
      return out
    }, PEN)
    check(`${name}: right after the last word, on its line, at any width and in any font`, strays.length === 0, strays.slice(0, 5))
    const rows = () => spoken.evaluate(() => {
      const list = document.querySelector('.listening-follow-lines'), out = []
      for (let width = 260; width <= 420; width += 3) {
        list.style.width = `${width}px`
        out.push([...list.children].map(row => `${row.offsetTop}/${row.offsetHeight}`).join())
      }
      list.style.width = ''
      return out
    })
    const shown = await rows()
    await spoken.evaluate(() => window.__set({ on: false }))
    await pens.first().waitFor({ state: 'detached' })
    const hidden = await rows()
    check(`${name}: switching the pens on or off moves no line, at any width`, hidden.join() === shown.join(), hidden.map((row, index) => [260 + index * 3, row, shown[index]]).filter(([, one, other]) => one !== other).slice(0, 3))
    await spoken.evaluate(() => window.__set({ on: true, marked: true }))
    await pens.first().waitFor()
    const numbers = await spoken.evaluate(() => [...document.querySelectorAll('.listening-follow-lines .pi-objective-mark-no')].map(el => { const { fontFamily, fontSize, fontWeight } = getComputedStyle(el); return [fontFamily, fontSize, fontWeight].join() }))
    check(`${name}: question numbers look the same with and without a pen`, numbers.length === 4 && new Set(numbers).size === 1, numbers)
    await spoken.evaluate(() => window.__set({ marked: false }))
    await settle(spoken)
    if (!phone) {
      await spoken.locator('.listening-follow-lines').focus()
      while (!await spoken.evaluate(() => document.activeElement.matches('.long-sentence-play, .long-sentence-mark'))) await spoken.keyboard.press('Tab')
      const ring = await spoken.evaluate(() => {
        const el = document.activeElement, style = getComputedStyle(el), box = el.getBoundingClientRect(), text = el.nextElementSibling.getBoundingClientRect()
        return { play: el.matches('.long-sentence-play'), width: Number.parseFloat(style.outlineWidth), style: style.outlineStyle, around: box.left <= text.left && box.right >= text.right && box.top <= text.top + 1 && box.bottom >= text.bottom - 1 }
      })
      check(`${name}: the keyboard reaches the play button and the ring goes around the sentence`, ring.play && ring.width > 0 && ring.style !== 'none' && ring.around, ring)
      if (shots) await spoken.screenshot({ path: `${shots}/ring.png` })
      await spoken.evaluate(() => document.activeElement.blur())
    }
    await log(spoken)
    await press()
    await settle(spoken)
    await spoken.locator(CARD).waitFor()
    await settle(spoken)
    check(`${name}: opens the card, marks the sentence, does not play it`, (await spoken.locator(CARD).innerText()).includes('译文') && (await lit(spoken)).endsWith('made him.')
      && await log(spoken) === 'hold analysis')
    await settle(spoken)
    const [line, list, box] = await Promise.all([pens.first(), spoken.locator('.listening-follow-lines'), spoken.locator('.paper-selection-overlay')].map(item => item.boundingBox()))
    if (!phone) {
      const panel = await spoken.locator('.paper-browse-lecture-panel').boundingBox()
      check(`${name}: the card stays inside the lecture panel, off the paper`, box.x >= panel.x - 1 && box.x + box.width <= panel.x + panel.width + 1, { panel, box })
    }
    check(`${name}: the card leaves the sentence in sight`, line.y >= list.y && line.y + line.height <= box.y, { line, list, box })
    await press()
    await settle(spoken)
    check(`${name}: the same pen closes it`, await spoken.locator(CARD).count() === 0)
    await press()
    await settle(spoken)
    await spoken.evaluate(() => window.__set({ collapsed: true }))
    await settle(spoken)
    check(`${name}: hidden again, the card goes with it`, await spoken.locator(CARD).count() === 0 && await lit(spoken) === '')
    await spoken.evaluate(() => window.__set({ collapsed: false }))
    await settle(spoken)
    if (!phone) {
      await pens.first().focus()
      await settle(spoken)
      await spoken.keyboard.press('Enter')
      await settle(spoken)
      check(`${name}: Enter opens it and moves in`, await spoken.evaluate(selector => Boolean(document.activeElement?.closest(selector)), CARD))
      await spoken.keyboard.press('Escape')
      await settle(spoken)
      check(`${name}: Escape gives the focus back`, await spoken.evaluate(() => document.activeElement?.matches('.long-sentence-mark')))
      await spoken.locator('.long-sentence-play').click({ position: { x: 20, y: 10 } })
      check(`${name}: the sentence itself still plays`, (await log(spoken)).includes('play'))
    }
    await spoken.evaluate(() => window.__set({ on: false }))
    await settle(spoken)
    check(`${name}: switch off, no pen`, await pens.count() === 0)
    await spoken.close()
  }

  for (const [name, options, lecture] of [
    ['longest, desktop', { viewport: { width: 1470, height: 801 } }, { inset: '24px 24px 24px auto', zoom: 1, width: 410 }],
    ['longest, projector', { viewport: { width: 1470, height: 740 } }, { inset: '16px 24px 16px auto', zoom: 1.5, width: 500 }],
    ['longest, phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, { inset: '90px 0 0 0', zoom: 1 }],
  ]) {
    const spoken = await openPage(options)
    await spoken.evaluate(value => window.__set({ lecture: value }), lecture)
    await settle(spoken)
    const pen = spoken.locator(`.listening-follow-lines ${PEN}`)
    await pen.waitFor()
    await settle(spoken)
    await pen.focus()
    await settle(spoken)
    await spoken.keyboard.press('Enter')
    await settle(spoken)
    await spoken.locator(CARD).waitFor()
    await settle(spoken)
    const look = () => spoken.evaluate(selector => {
      const el = document.querySelector(selector)
      const end = part => { const range = document.createRange(); range.selectNodeContents(el.querySelector(part)); return range.getBoundingClientRect().bottom }
      const box = el.getBoundingClientRect()
      return { top: box.top, bottom: box.bottom, head: document.querySelector('.paper-browse-lecture-head').getBoundingClientRect().bottom, height: innerHeight, more: el.scrollHeight - el.clientHeight,
        close: el.querySelector('.sa-head').getBoundingClientRect().top, sentence: end('.sa-sentence'), translation: end('.sa-translation-body') }
    }, CARD)
    const first = await look()
    if (shots) await spoken.screenshot({ path: `${shots}/${name.replace(', ', '-')}.png` })
    check(`${name}: the card is under the panel head and inside the window`, first.top >= first.head && first.bottom <= first.height - 11, first)
    if (lecture.zoom > 1) check(`${name}: too tall even there, so it scrolls inside`, first.more > 4, first)
    await spoken.locator(CARD).evaluate(el => el.scrollTo(0, 0))
    const reach = async key => {
      const { [key]: end, bottom } = await look()
      if (end > bottom) await spoken.locator(CARD).evaluate((el, by) => el.scrollBy(0, by), end - bottom + 4)
      const now = await look()
      return now[key] <= now.bottom && now.close >= now.top - 1 && now.close < now.top + 2
    }
    check(`${name}: the end of the sentence can be read, the close button stays`, await reach('sentence'), await look())
    check(`${name}: the end of the translation can be read, the close button stays`, await reach('translation'), await look())
    await spoken.locator(CARD).evaluate(el => el.scrollTo(0, 0))
    for (const label of ['定位主句', '定位主句', '查看主语', '查看谓语']) {
      await spoken.locator(CARD).getByRole('button', { name: label }).first().click({ timeout: 3000 })
      await spoken.waitForTimeout(250)
    }
    await spoken.locator(CARD).evaluate(el => el.scrollTo(0, 0))
    const after = await look()
    check(`${name}: looking around in the card does not move it`, Math.abs(after.top - first.top) < 1 && after.bottom <= first.height - 11, { first, after })
    await spoken.locator(CARD).getByRole('button', { name: '关闭' }).first().focus()
    await spoken.keyboard.press('Enter')
    await settle(spoken)
    check(`${name}: closed from the keyboard, the focus is back on the pen`, await spoken.locator(CARD).count() === 0 && await pen.evaluate(el => el === document.activeElement || el.contains(document.activeElement)))
    await spoken.close()
  }

  const none = await openPage({ viewport: { width: 1000, height: 800 } }, { status: 500 })
  await none.waitForTimeout(300)
  check('nothing loaded: the paper is as before', await none.locator(PEN).count() === 0 && await none.locator('#counts').innerText() === '0,0')
  await none.close()
} finally {
  await browser.close()
  await vite.close()
}
console.log(`${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
