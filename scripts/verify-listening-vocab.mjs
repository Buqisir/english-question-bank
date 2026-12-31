// 听力的词汇显色（BUB-776）：题干、选项标在卷面上，录音稿标在讲评栏里。用编的短句子，在真浏览器里看：
//  1. 左边每一节同一个词只标第一处，选项里的也标得到；右边按段重新算；
//  2. 录音稿里亮着的词点一下出词卡、不播放，句子别处点了照旧播放；
//  3. 夹着题号的句子照样对得上；录音稿收着时不标；换一类、关掉，颜色跟着换；
//  4. 手机上点到靠下的词，词露在词卡上面；
//  5. 卡片上的数加得上：题里几个、录音稿另有几个；没判完不出开关。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(root, 'app/package.json'))
const { chromium } = require('playwright')
const { createServer } = await import(path.join(path.dirname(require.resolve('vite/package.json')), 'dist/node/index.js'))

const GROUP = 'group:paper-x:listening.long-form'
const leaf = (id, kind, text) => ({ streamId: `${GROUP}/${id}`, text, role: 'question', groupId: GROUP, leaves: [{ kind, id, start: 0, end: text.length }] })
const paper = [
  leaf('question:listening:6', 'question-stem', 'What does the man say about the luggage?'),
  leaf('question:listening:6:A', 'option', 'It is on the balcony.'),
  leaf('question:listening:6:B', 'option', 'The luggage is lost.'),
]
const lines = [['m1', 's1', 'Your luggage is on the balcony.'], ['m1', 's2', 'The balcony is small, and the balcony is wet.'], ['m2', 's1', 'He left the balcony at a run.']]
const blocks = [{ groupId: GROUP, question: 6 }, { groupId: GROUP, question: 6, option: 'A' }, { groupId: GROUP, question: 6, option: 'B' },
  ...lines.map(([segmentId, sentenceId]) => ({ groupId: GROUP, segmentId, sentenceId }))]
const texts = [...paper.map(item => item.text), ...lines.map(([, , text]) => text)]
const spots = (word, extra) => texts.flatMap((text, block) => [...text.matchAll(new RegExp(`\\b${word}\\b`, 'gu'))].map((hit, nth) => ({ block, word, nth, start: hit.index, end: hit.index + word.length, form: word, ...extra })))
const listening = { status: 'ready', blocks,
  tokens: [...spots('luggage', { class: 'off', why: '', colour: 'red', senseId: 'w:luggage#s2' }), ...spots('balcony', { class: 'off', why: '', colour: 'red' }), ...spots('wet', { class: 'only-3100', why: '', colour: 'yellow' })],
  senses: spots('run', { senseId: 'w:run#s2', by: 'dictionary', here: '跑步的样子', taught: '跑' }) }
const fixture = { report: { paperId: 'paper-x', versionName: 'v1', passages: [], compare: null, listening }, source: { paperId: 'paper-x', sourceRevision: 'r', streams: paper }, group: GROUP, lines }

const entry = { entryId: 'w:luggage', headword: 'luggage', kind: 'word', lists: [], yiwuLists: [], variants: [], ipa: { uk: null, us: null }, audio: { uk: null, us: null },
  pronunciations: [], forms: [], counts: { gaokao: 0, mock: 0 }, unassignedCounts: { gaokao: 0, mock: 0 }, version: 1, origin: 'gaokao', folded: false, relatedPhrases: [],
  senses: [['s1', '头一个意思'], ['s2', '这句里的意思']].map(([id, glossZh]) => ({ senseId: `w:luggage#${id}`, pos: 'n.', glossZh, pronunciationId: null, origin: 'gaokao', counts: { gaokao: 0, mock: 0 }, folded: false, examples: [] })) }
const src = file => JSON.stringify(`/@fs/${root}/app/src/${file}`)
const harness = `
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { vocabMarksOf } from ${src('features/paper-browse/selection/vocabMarks.ts')}
import { paintVocabMarks } from ${src('features/paper-browse/selection/focusWord.ts')}
import { transcriptVocabSpots } from ${src('features/paper-browse/listeningVocab.ts')}
import { dockVocabCounts, vocabMenuItems } from ${src('features/paper-browse/dockVocab.ts')}
import { TranscriptVocabMarks } from ${src('features/paper-browse/TranscriptVocabMarks.tsx')}
import { ListeningSentenceFollow } from ${src('features/paper-browse/ListeningSentenceFollow.tsx')}
import { AuthLeaseContext } from ${src('auth/AuthGate.tsx')}
import ${src('shared-ui/tokens.css')}
const { report, source, group, lines } = window.__fixture
const h = React.createElement
window.__plays = 0
window.__counts = [dockVocabCounts({ ...report, listening: { ...report.listening, tokens: report.listening.tokens.filter(({ block, word }) => block > 2 || word === 'luggage') } }, group), dockVocabCounts(report, group), dockVocabCounts({ ...report, listening: { status: 'partial', blocks: [], tokens: [], senses: [] } }, group)]
const audio = new Audio()
function Fixture() {
  const paperRef = useRef(null)
  const [state, setState] = useState({ lit: 'off', segment: 'm1', collapsed: false })
  window.__set = patch => setState(now => ({ ...now, ...patch }))
  const marks = useMemo(() => vocabMarksOf(report, source), [])
  useEffect(() => state.lit ? paintVocabMarks(marks, state.lit, source, paperRef.current) : undefined, [marks, state.lit])
  const vocab = useMemo(() => ({ lit: state.lit, paperId: report.paperId, spotsOf: id => transcriptVocabSpots(report.listening, id) }), [state.lit])
  const sentences = useMemo(() => lines.filter(([segment]) => segment === state.segment).map(([, id, en], index) => ({ id, en, zh: '译文。', utf16Start: 0, utf16End: en.length, passes: [{ start: index * 3, end: index * 3 + 3 }] })), [state.segment])
  const evidence = useMemo(() => sentences.map(({ en }) => [{ text: en, answer: false, clue: true, before: ['6'], after: [], kinds: [] }]), [sentences])
  return h(React.Fragment, null,
    h('div', { ref: paperRef, className: 'paper-browse-group-card', 'data-paper-browse-anchor': group }, h('div', { 'data-paper-question-id': 'question:listening:6' },
      h('span', { className: 'ps-question-no' }, '6.'), h('span', { className: 'ps-question-stem' }, source.streams[0].text),
      source.streams.slice(1).map((item, index) => h('div', { key: index, 'data-paper-option-label': 'AB'[index] }, h('span', { className: 'ps-option-label' }, 'AB'[index] + '.'), h('span', { className: 'ps-option-text' }, item.text))))),
    h('div', { className: 'paper-browse-lecture-panel' }, h(ListeningSentenceFollow, { key: state.segment, sentences, marks: evidence, audio, reviewedSentence: null, onQuestion() {}, onActivate() { window.__plays += 1 }, transcriptCollapsed: state.collapsed,
      renderLookup: state.collapsed ? undefined : host => h(TranscriptVocabMarks, { hostRef: host, sentences, vocab, segmentId: state.segment, groupId: group }) })))
}
createRoot(document.getElementById('root')).render(h(AuthLeaseContext.Provider, { value: {} }, h(Fixture)))
`
const page0 = `<!doctype html><html lang="zh"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width" /><style>body{font:18px/1.8 serif;margin:32px;max-width:600px;padding-bottom:900px}</style></head><body><div id="root"></div>
<script>window.__fixture = ${JSON.stringify(fixture).replaceAll('<', '\\u003c')}</script><script type="module" src="/__listening-vocab.js"></script></body></html>`
const vite = await createServer({
  root: path.join(root, 'app'), logLevel: 'error', appType: 'custom', server: { host: '127.0.0.1', port: 0, fs: { allow: [root] } },
  plugins: [{
    name: 'listening-vocab-harness', enforce: 'pre',
    resolveId: id => (id === '/__listening-vocab.js' ? '\0listening-vocab' : undefined),
    load: id => (id === '\0listening-vocab' ? harness : undefined),
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url !== '/__listening-vocab') return next()
        void server.transformIndexHtml(request.url, page0).then(html => { response.setHeader('content-type', 'text/html; charset=utf-8'); response.end(html) }, next)
      })
    },
  }],
})
await vite.listen()
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
try {
  for (const phone of [false, true]) {
    const name = phone ? '手机' : '桌面'
    const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1000, height: 800 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/api/**', route => {
      const url = new URL(route.request().url())
      return url.pathname === '/api/paper-dictionary/entry' && url.searchParams.get('id') === 'w:luggage' ? route.fulfill({ json: entry }) : route.fulfill({ status: 404, json: {} })
    })
    await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/__listening-vocab`)
    await page.locator('.listening-follow-line').first().waitFor({ timeout: 60_000 })
    const lit = async () => {
      await page.waitForTimeout(250)
      return page.evaluate(() => ['vocab-off', 'vocab-late', 'vocab-sense'].flatMap(id => [id, `transcript-${id}`]).map(id => [...(CSS.highlights.get(id) ?? [])].map(range => {
        const home = range.startContainer.parentElement.closest('[data-sentence-id], [data-paper-option-label], [data-paper-question-id]')
        return `${home.dataset.sentenceId ?? home.dataset.paperOptionLabel ?? '题'}:${range}`
      }).sort().join('+')).join('|'))
    }
    const set = patch => page.evaluate(value => window.__set(value), patch)
    // 顺序：红左|红右|黄左|黄右|蓝左|蓝右
    assert.equal(await lit(), 'A:balcony+题:luggage|s1:balcony+s1:luggage||s2:wet||', `${name}：左边一节标第一处，右边一段标第一处`)
    const center = word => page.evaluate(text => {
      const range = [...CSS.highlights.get('transcript-vocab-off')].find(item => String(item) === text), box = range.getBoundingClientRect()
      return [box.x + box.width / 2, box.y + box.height / 2]
    }, word)
    const press = async ([x, y]) => { if (phone) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y); await page.waitForTimeout(500) }
    const card = page.locator('.paper-selection-overlay, .otter-sheet')
    if (phone) await page.evaluate(() => {
      const line = document.querySelector('.listening-follow-line[data-sentence-id="s1"]').getBoundingClientRect()
      window.scrollBy(0, line.bottom - window.innerHeight + 20)
    })
    await page.waitForTimeout(200)
    await press(await center('luggage'))
    assert.equal(await card.count() > 0, true, `${name}：点亮着的词出词卡`)
    assert.equal(await page.evaluate(() => window.__plays), 0, `${name}：点亮着的词不播放`)
    await card.getByText('这句里的意思').first().waitFor()
    assert.match((await card.first().innerText()).replace(/\s+/gu, ' '), /本文.*这句里的意思/u, `${name}：判过义的先给这句里的意思`)
    if (phone) {
      await page.waitForTimeout(900)
      const [, y] = await center('luggage')
      const top = (await page.locator('.otter-sheet').boundingBox()).y
      assert(y > 0 && y + 8 < top, `${name}：点到靠下的词，词露在词卡上面 ${y} ${top}`)
    }
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    assert.equal(await card.count(), 0, `${name}：Esc 关词卡`)
    const plain = await page.locator('.listening-follow-line[data-sentence-id="s2"] .listening-follow-sentence').evaluate(el => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.data.indexOf('small')
        if (at < 0) continue
        const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + 5)
        const box = range.getBoundingClientRect()
        return [box.x + box.width / 2, box.y + box.height / 2]
      }
      return null
    })
    await press(plain)
    assert.equal(await page.evaluate(() => window.__plays) > 0 && await card.count() === 0, true, `${name}：点句子别处照旧播放，不出卡`)
    await set({ segment: 'm2' })
    assert.equal(await lit(), 'A:balcony+题:luggage|s1:balcony||||', `${name}：换一段重新算第一处`)
    await set({ lit: 'sense' })
    assert.equal(await lit(), '|||||s1:run', `${name}：换到生义，超纲的颜色全收`)
    await set({ lit: 'off', segment: 'm1', collapsed: true })
    assert.equal(await lit(), 'A:balcony+题:luggage|||||', `${name}：录音稿收着时右边不标，左边照标`)
    await set({ lit: null, collapsed: false })
    assert.equal(await lit(), '|||||', `${name}：关掉全收`)
    const [mixed, ready, partial] = await page.evaluate(() => window.__counts)
    assert.deepEqual([ready.off, ready.late, ready.sense, ready.among, ready.where], [2, 1, 1, null, { off: '都在题里', sense: '都在录音稿里' }])
    assert.equal(mixed.where.off, '题 1，录音稿另有 1')
    assert.equal(partial, null, '没判完不出开关')
    assert.deepEqual(errors, [])
    await context.close()
    console.log(`ok ${name}：左右各标第一处、点词出卡、点别处播放、换段换类、收着不标、个数`)
  }
} finally {
  await browser.close()
  await vite.close()
}
