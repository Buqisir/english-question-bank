#!/usr/bin/env node
// verify-resource: browser-render
// 词汇报告页（BUB-634）和它的两个共享组件（RangeStrip 真题区间条、SegmentBar 分段色条）。防住的错误：
// 读屏念不出「多少词、真题从几到几、超出几词」；从「本篇词汇」进来没展开那一篇；点词的链接跳不回原句；
// 没核完的篇出了占比；手机横向滚动、出界太多时没收起；打印超过一张 A4，或放不下时没写「还有 N 处见网页」。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const app = fileURLToPath(new URL('../app/', import.meta.url))
const { chromium } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')

const FAMILIES = ['reading-a', 'reading-b', 'reading-c', 'reading-d', 'seven-choices', 'cloze', 'grammar-fill', 'writing-continuation']
const pct = { junior: 85, senior: 7.5, derived: 5, explained: 1.5, off: 1, pending: 0 }
const range = { min: 267, p10: 280, p90: 330, max: 344, papers: 20 }
const at = (value, place) => ({ value, ...range, ...place })
const over = (value, gap, clear) => at(value, { side: 'over', gap, clear })
const PEERS = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 4, 4, 7]
const passages = FAMILIES.map(family => ({
  groupId: `group:p:${family}`, family, status: family === 'cloze' ? 'partial' : 'ready',
  stat: { counted: 300, pct, offWords: 3, pendingWords: family === 'cloze' ? 14 : 0, pendingSenses: 0, avgSentence: 18.2, fk: 9.6, unfamiliar: 30, words: 417, choices: family.startsWith('reading') ? { count: 16, words: 80, average: 5 } : null },
  blocks: [{ paragraphId: `${family}-1`, blockHash: 'x' }],
  tokens: [{ block: 0, start: 40, end: 46, word: 'rotted', nth: 0, sentence: 2, sentenceStart: 30, class: 'off', colour: 'red', why: 'judged', kin: 'rotted' }, { block: 0, start: 50, end: 57, word: 'rotting', nth: 0, sentence: 2, sentenceStart: 30, class: 'off', colour: 'red', why: 'judged', kin: 'rotted' }],
  senses: Array.from({ length: 30 }, (_, n) => ({ block: 0, start: 4, end: 7, word: `word${n}`, nth: 0, sentence: 1, sentenceStart: 0, senseId: `w:${family}${n}#s1`, by: 'pep-junior-old', here: '某个比较长的意思，占一行还多一点', taught: '课本里的意思', quote: ['…the ', ' was…'] })),
  ...(family === 'reading-c' ? { questions: [{ number: 28, lengths: [4, 5, 6, 19] }] } : {}),
}))
const slots = Object.fromEntries(FAMILIES.map(family => [family, { words: at(300, { side: 'in' }) }]))
slots['reading-c'] = { words: over(417, 73, true), choices: over(9, 1, false), sentence: over(30, 9, true), derived: at(5, { side: 'in' }), offWords: { ...over(9, 2, true), above: 100, values: PEERS } }
for (const family of ['reading-a', 'reading-b', 'reading-d', 'cloze']) slots[family].words = over(350, 6, false)
delete slots['writing-continuation'].words
const report = {
  schema: 'x', rulesVersion: 1, paperId: 'paper-fixture', versionName: 'v1',
  paper: { status: 'ready', reviewed: true, stat: { ...passages[0].stat, unfamiliar: 240, readingLoad: 1880 } }, passages,
  compare: { basis: { from: 2021, to: 2026, papers: 24, self: false }, total: 33, inside: 25, peers: { low: 20, high: 21, least: 18, papers: 20 }, paper: { load: over(1880, 205, true), offWords: { value: 3, side: 'in', min: 1, p10: 1, p90: 9, max: 15, papers: 24, above: 25, values: [1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 5, 6, 6, 7, 7, 7, 7, 8, 8, 8, 9, 9, 14, 15] } }, slots, incomplete: ['writing-continuation'], senses: 27.5 },
}

const vite = await createServer({ root: app, configFile: `${app}vite.config.ts`, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } })
let browser
try {
  await vite.listen()
  const origin = `http://127.0.0.1:${vite.httpServer.address().port}`
  browser = await chromium.launch({ channel: 'chromium' })
  const pageErrors = []
  let paperName = null
  const open = async (viewport, query, data = report) => {
    const page = await (await browser.newContext({ viewport })).newPage()
    page.on('pageerror', error => pageErrors.push(String(error)))
    await page.route('**/api/**', route => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/api/auth/me') return route.fulfill({ json: { authRequired: true, user: { id: 'student', username: '演示学生', role: 'member' } } })
      if (pathname.endsWith('/vocab-report')) return route.fulfill({ json: data })
      if (paperName && pathname.endsWith('/vocabulary')) return paperName.then(json => route.fulfill({ json }))
      return route.fulfill({ status: 404, json: {} })
    })
    await page.goto(`${origin}/?view=paper-vocabulary&paperId=paper-fixture&version=v1&tab=report${query}`)
    await page.locator('.paper-report').waitFor()
    return page
  }

  // 1. 从「本篇词汇」进来：那一篇开着、别的收着；读屏念得出完整的一句。
  const page = await open({ width: 1470, height: 801 }, '&passage=reading-c')
  const row = page.locator('[data-family="reading-c"]')
  assert.equal(await page.locator('.paper-report-toggle[aria-expanded="true"]').count(), 1, 'only the asked passage is open')
  assert.equal(await row.locator('.paper-report-toggle').getAttribute('aria-expanded'), 'true')
  const spoken = await row.locator('.eqb-range > .visually-hidden').allTextContents()
  assert.ok(spoken.includes('原文词数 417 词，真题 267 到 344，超出 73 词'), `spoken range: ${spoken.join(' | ')}`)
  assert.equal(await row.locator('.paper-report-row .eqb-range-mark[data-side="over"][data-clear]').count(), 2, 'clear marks are triangles')
  assert.match(await row.locator('.eqb-segment-bar').first().getAttribute('aria-label') ?? '', /初中 85.*超纲 1/)
  const lead = await page.locator('.paper-report-conclusion').innerText()
  assert.match(lead, /33 项里 25 项在真题区间内/)
  assert.match(lead, /通常 33 项里 20–21 项在区间内，最少的一份 18 项/)
  assert.match(lead, /2021–2026 年 24 份真题/)

  // 1b. 超纲词写个数和「多于多少真题」，不写占比、不写最多；真题一份一点；小 i 里有口径。
  const band = page.locator('.paper-report-off')
  assert.match((await band.innerText()).replace(/\s+/gu, ''), /^整卷超纲词3个，多于25%的真题24份真题，一份一点这份卷3个$/)
  assert.equal(await band.locator('.eqb-peers-plot .eqb-peers-dot').count(), 24)
  assert.match(lead, /阅读 C 超纲词 9 个，多于所有真题/)
  assert.match((await row.locator('.paper-report-off-cell').innerText()).replace(/\s+/gu, ''), /^3个多于所有真题$/)
  await band.getByRole('button', { name: '关于超纲词的数法的说明' }).click()
  const rule = page.getByRole('dialog', { name: '超纲词怎么数？' })
  await rule.waitFor()
  assert.match(await rule.innerText(), /只在 3100 里的不算[\s\S]*同一家的派生词算 1 个[\s\S]*2021–2026 年 24 份真题的整卷/)
  await page.keyboard.press('Escape')
  await rule.waitFor({ state: 'detached' })
  // 同一家的两种写法并成一条，两种都点得开。
  assert.deepEqual(await row.locator('.paper-report-words[data-kind="off"] li').first().locator('a').allTextContents(), ['rotted', 'rotting'])

  // 2. 点词的链接带齐「哪一段、第几句、句内从几到几」。
  const link = new URL(await row.locator('.paper-report-words[data-kind="off"] a').first().getAttribute('href'), origin).searchParams
  assert.deepEqual(['view', 'paperId', 'version', 'focusGroupId', 'focusParagraphId', 'focusSentence', 'focusStart', 'focusEnd', 'focusWord'].map(key => link.get(key)),
    ['paper-browse', 'paper-fixture', 'v1', 'group:p:reading-c', 'reading-c-1', '2', '10', '16', 'rotted'])

  // 3. 没核完的篇不出占比；没录全正文的篇给数、不比。
  assert.match(await page.locator('[data-family="cloze"]').innerText(), /还有 14 个词没核，先不出占比/)
  assert.doesNotMatch(await page.locator('[data-family="cloze"]').innerText(), /%/)
  assert.match(await page.locator('[data-family="writing-continuation"]').innerText(), /正文没录全，先不比/)

  // 4. 开合写进地址，刷新、返回都还在。
  await row.locator('.paper-report-toggle').click()
  assert.equal(new URL(page.url()).searchParams.get('passage'), null)
  await page.locator('[data-family="cloze"] .paper-report-toggle').click()
  assert.equal(new URL(page.url()).searchParams.get('passage'), 'cloze')

  // 5. 打印：一张 A4；熟词生义放不下就省尾巴，并写明还有几处。
  await page.getByRole('button', { name: '打印 A4' }).waitFor()
  await page.emulateMedia({ media: 'print' })
  const pdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1')
  assert.equal(pdf.match(/\/Type\s*\/Page\b/gu)?.length, 1, 'prints on one page')
  const sheet = await page.locator('.paper-report-sheet').evaluate(node => ({
    fits: node.scrollHeight <= node.clientHeight, wide: node.getBoundingClientRect().width <= 188 * 96 / 25.4 + 1,
    shown: node.querySelectorAll('[data-drop="senses"]:not([hidden])').length, more: node.querySelector('[data-drop-note="senses"]').textContent }))
  assert.ok(sheet.fits && sheet.wide && sheet.shown > 0, `sheet: ${JSON.stringify(sheet)}`)
  assert.equal(sheet.more, `还有 ${240 - sheet.shown} 处见网页`)

  const marks = await page.locator('.paper-report-sheet .paper-report-outs .eqb-range-mark').evaluateAll(all => all.map(node => getComputedStyle(node).printColorAdjust))
  assert.ok(marks.length && marks.every(value => value === 'exact'), '名单前的三角印得出来')

  // 5b. 出界和超纲词都多的卷：熟词生义和超纲词全省了还放不下，接着省略微出界，各写还有几个；还是一张。
  const hard = structuredClone(report)
  hard.compare.incomplete = []
  for (const [n, family] of FAMILIES.entries()) {
    hard.compare.slots[family] = { words: over(350, 6, false), choices: over(9, 1, false), sentence: over(30, 9, true), derived: over(9, 0.4, false), offWords: { ...over(30, 23, true), above: 100, values: PEERS } }
    hard.passages[n].tokens = Array.from({ length: 40 }, (_, at) => ({ ...hard.passages[n].tokens[0], kin: undefined, word: `offlist${'abcdefgh'[n]}${at}` }))
  }
  const crowded = await open({ width: 1470, height: 801 }, '', hard)
  await crowded.getByRole('button', { name: '打印 A4' }).waitFor()
  assert.equal((await crowded.pdf({ preferCSSPageSize: true })).toString('latin1').match(/\/Type\s*\/Page\b/gu)?.length, 1, 'a crowded report still prints on one page')
  const kept = await crowded.locator('.paper-report-sheet').evaluate(node => ({ fits: node.scrollHeight <= node.clientHeight, words: node.querySelectorAll('[data-drop="off"]:not([hidden])').length,
    notes: ['off', 'senses'].map(group => node.querySelector(`[data-drop-note="${group}"]`)).map(note => note.hidden ? '' : note.textContent) }))
  assert.ok(kept.fits && kept.words < 280, JSON.stringify(kept))
  assert.deepEqual(kept.notes, [`还有 ${280 - kept.words} 个见网页`, '还有 240 处见网页'])

  // 5c. 超纲词特别多、别的不多：超纲词省尾巴，熟词生义也留得下 6 条。
  const wordy = structuredClone(report)
  for (const [n] of FAMILIES.entries()) wordy.passages[n].tokens = structuredClone(hard.passages[n].tokens)
  const listed = await open({ width: 1470, height: 801 }, '', wordy)
  await listed.getByRole('button', { name: '打印 A4' }).waitFor()
  await listed.waitForTimeout(300)
  const both = await listed.locator('.paper-report-sheet').evaluate(node => ({ fits: node.scrollHeight <= node.clientHeight, ...Object.fromEntries(['off', 'senses'].map(group => [group, node.querySelectorAll(`[data-drop="${group}"]:not([hidden])`).length])) }))
  assert.ok(both.fits && both.off > 0 && both.off < 280 && both.senses === 6, JSON.stringify(both))

  // 6. 手机：不横向滚动；出界超过 6 条，略微出界的先收成一行，点得开。
  const phone = await open({ width: 390, height: 844 }, '')
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll')
  const fold = phone.getByRole('button', { name: '略微出界 5 项' })
  assert.equal(await fold.getAttribute('aria-expanded'), 'false')
  await fold.click()
  await phone.getByText('原文词数 350 词，超出真题区间 6 词').first().waitFor()

  // 7. 从卷面整页跳进来没有来处：返回键说的就是去哪；卷名没到之前留骨架，不先写「本卷」。
  let arrive
  paperName = new Promise(resolve => { arrive = resolve })
  const fresh = await open({ width: 1470, height: 801 }, '')
  await fresh.getByRole('button', { name: '返回整卷' }).waitFor()
  const heading = fresh.locator('.paper-vocabulary-title h1')
  assert.equal(await heading.innerText(), '本卷词汇')
  assert.equal(await heading.locator('.eqb-skeleton').count(), 1)
  assert.doesNotMatch(await fresh.title(), /本卷/)
  arrive({ paper: { paperId: 'paper-fixture', shortTitle: '2022 新 I', title: null }, items: [], counts: {}, answersIncluded: true })
  await heading.getByText('2022 新 I').waitFor()
  assert.equal(await fresh.title(), '2022 新 I · 本卷词汇 · 獭石')
  // 报告先到、词表还没到：卷名用报告带来的，打印那张也是，不留骨架、不写「本卷」。
  paperName = new Promise(resolve => { arrive = resolve })
  const early = await open({ width: 1470, height: 801 }, '', { ...report, shortTitle: '2023 新 II' })
  await early.getByRole('button', { name: '打印 A4' }).waitFor()
  assert.match(await early.locator('.paper-vocabulary-title h1').innerText(), /2023 新 II/)
  assert.equal(await early.locator('.paper-vocabulary-title h1 .eqb-skeleton').count(), 0)
  assert.equal(await early.locator('.paper-report-sheet header strong').textContent(), '2023 新 II')
  arrive({ paper: { paperId: 'paper-fixture', shortTitle: '2023 新 II', title: null }, items: [], counts: {}, answersIncluded: true })
  // 8. 卷名比报告晚到、长到表头折成两行：重新量一遍，还是放得下，不裁最下面的。
  paperName = new Promise(resolve => { arrive = resolve })
  const late = await open({ width: 1470, height: 801 }, '')
  await late.getByRole('button', { name: '打印 A4' }).waitFor()
  await late.waitForTimeout(300)
  arrive({ paper: { paperId: 'paper-fixture', shortTitle: '2026 某某名校大联考某某省第二次学业水平联合检测', title: null }, items: [], counts: {}, answersIncluded: true })
  await late.locator('.paper-vocabulary-title h1').getByText('联合检测').waitFor()
  await late.waitForTimeout(300)
  const folded = await late.locator('.paper-report-sheet').evaluate(node => ({ head: node.querySelector('header').offsetHeight, tall: node.scrollHeight, room: node.clientHeight }))
  assert.ok(folded.head > 45 && folded.tall <= folded.room, JSON.stringify(folded))
  // 9. 不收词汇的卷两个标签都说不收，不说「稍后再来看」；只是还没整理到的照旧（BUB-712）。
  for (const [code, words, report] of [
    ['PAPER_VOCABULARY_OUT_OF_SCOPE', '这份卷不在词汇整理范围', '这份卷不在词汇整理范围'],
    ['PAPER_VOCABULARY_NOT_INDEXED', '这份卷还没整理词汇，稍后再来看', '这份卷还没核过词汇，稍后再来看'],
  ]) {
    const none = await (await browser.newContext({ viewport: { width: 1470, height: 801 } })).newPage()
    none.on('pageerror', error => pageErrors.push(String(error)))
    let answer
    const answered = new Promise(resolve => { answer = resolve })
    await none.route('**/api/**', async route => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/api/auth/me') return route.fulfill({ json: { authRequired: true, user: { id: 'student', username: '演示学生', role: 'member' } } })
      if (pathname.endsWith('/vocabulary')) { await answered; return route.fulfill({ status: 404, json: { error: '没有', code } }) }
      return route.fulfill({ status: 404, json: {} })
    })
    await none.goto(`${origin}/?view=paper-vocabulary&paperId=paper-fixture&tab=report`)
    await none.locator('.paper-vocabulary-title').waitFor()
    await none.waitForTimeout(300)
    assert.equal(await none.getByText('稍后再来看').count(), 0, `${code}: 还不知道收不收时不先说稍后`)
    answer()
    await none.getByText(report, { exact: true }).waitFor()
    await none.getByText('词表', { exact: true }).click()
    await none.getByText(words, { exact: true }).waitFor()
    assert.equal(await none.getByText(/稍后再来看|不在词汇整理范围/).count(), 1, `${code}: 只说一句`)
    if (process.env.EQB_SHOT_DIR) await none.screenshot({ path: `${process.env.EQB_SHOT_DIR}/${code}.png` })
  }
  assert.deepEqual(pageErrors, [])
  console.log('ok: 词汇报告页：读屏、展开、跳回原句、没核完、A4 一页、手机')
} finally {
  await browser?.close()
  await vite.close()
}
