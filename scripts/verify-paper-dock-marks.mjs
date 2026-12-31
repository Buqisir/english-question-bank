#!/usr/bin/env node
// 整卷页跟随卡片上的「词汇显色」和「小卡」（BUB-739），真 Chromium：
//  1. 没有词汇报告、这一篇没核完，都不出开关；
//  2. 打开往下展开，上面的键一个不挪；换一类时卡片高度不变；窗口矮时整张往上让，不出窗口；键盘直接到位、收着时 Tab 不进去；
//  3. 两类互斥；亮着的词单击出词卡，生义的词卡带「熟词生义」和本文义；没亮的词单击不出卡，双击照旧；
//  4. 打印时一点底色都没有；
//  5. 「小卡」关掉，正文里的标记收走，再点回来；
//  6. 手机上几个开关收在「⋯」里，能勾选、互斥，点亮着的词出词卡、不开讲评。
// 卷子用仓库里的 2022 新高考Ⅱ：阅读 B 核完了，阅读 C 只核了一半，别的篇没有。
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import { passageFingerprint } from '../shared/content-fingerprint/fingerprint.mjs'
import { fulfillPaperBrowseOpenScreen } from './lib/paperBrowseOpenScreenFixture.mjs'

const paperId = 'paper-2022-ii'
const version = 'v1'
const store = new URL('../test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store/', import.meta.url)
const db = new DatabaseSync(new URL('publication.sqlite', store).pathname, { readOnly: true })
const consumption = createCanonicalConsumerRuntime({ rootDir: store.pathname, db }).load({ paperId, consumerId: 'screen', version })
db.close()
const capture = JSON.parse(readFileSync(new URL(`${paperId}/versions/${version}/paper-asset.json`, store)))
const asset = JSON.parse(Buffer.from(capture.documents.find(row => row.roles.includes('asset-projection')).encodedBytes, 'base64'))
const readingLecture = new URL(`../test-fixtures/retired-paper-assets/${paperId}/latest/analyses/reading-choice-analysis-v1.json`, import.meta.url).pathname
if (!existsSync(readingLecture)) throw new Error(`缺讲评夹具 ${readingLecture}`)

const [readingB, readingC] = Object.entries(asset.content.groups).filter(([, group]) => group.groupType === 'reading').slice(1, 3).map(([id]) => id)
const paragraphs = asset.content.groups[readingB].passage.paragraphs
const spot = (word, extra) => ({ block: paragraphs.findIndex(({ text }) => new RegExp(`\\b${word}\\b`, 'u').test(text)), word, nth: 0, ...extra })
const passage = (groupId, family, status) => ({ groupId, family, status, stat: { offWords: 2 }, blocks: paragraphs.map(({ paragraphId }) => ({ paragraphId })),
  tokens: [spot('storytelling', { class: 'off', why: '', colour: 'red' }), spot('multimedia', { class: 'off', why: '', colour: 'red' }), spot('grandson', { class: 'only-3100', why: '', colour: 'yellow' })],
  senses: [spot('match', { senseId: 'w:match#s2', by: 'dictionary', here: '适合的东西', taught: '比赛' })] })
const report = { paperId, versionName: version, paper: { status: 'partial', stat: {} },
  passages: [passage(readingB, 'reading-b', 'ready'), { ...passage(readingC, 'reading-c', 'partial'), tokens: [], senses: [], blocks: [] }],
  compare: { slots: { 'reading-b': { offWords: { value: 2, min: 0, p10: 0, p90: 4, max: 7, papers: 20, side: 'in', above: 88, values: [] } } }, basis: { from: 2021, to: 2026, papers: 24, self: false } } }
const LONG = '适合的东西；相配的人或物；旗鼓相当的对手；相似的一对；'.repeat(4)
const entry = (word, glossS2 = '适合的东西') => ({ entryId: `w:${word}`, headword: word, kind: 'word', lists: [], yiwuLists: [], variants: [], ipa: { uk: null, us: null }, audio: { uk: null, us: null },
  pronunciations: [], forms: [], counts: { gaokao: 0, mock: 0 }, unassignedCounts: { gaokao: 0, mock: 0 }, version: 1, origin: 'gaokao', folded: false, relatedPhrases: [],
  senses: [['s1', '比赛'], ['s2', glossS2]].map(([id, glossZh]) => ({ senseId: `w:${word}#${id}`, pos: 'n.', glossZh, pronunciationId: null, origin: 'gaokao', counts: { gaokao: 0, mock: 0 }, folded: false, examples: [] })) })
const cards = [{ id: 'c1', category: '百科', title: '平板电脑', concept: '说明', here: '说明', questionNo: null, testsThis: false, groupId: readingB, leafKind: 'paragraph',
  textHash: passageFingerprint(paragraphs[0].text), anchor: 'multimedia tools', nth: 0 }]

const server = await createServer({ root: new URL('../app', import.meta.url).pathname, server: { host: '127.0.0.1', port: 0 } })
await server.listen()
const origin = server.resolvedUrls.local[0]
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
const shots = process.env.SHOTS
let slowLookup = 0
if (shots) mkdirSync(shots, { recursive: true })

let passed = 0
const failures = []
const check = (label, ok, detail = '') => {
  if (ok) passed += 1
  else failures.push(label)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok || detail === '' ? '' : `：${detail}`}`)
}

async function open(name, viewport, { withReport = true, reportDown = 0, ...options } = {}) {
  let down = reportDown
  const context = await browser.newContext({ viewport, ...options })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  page.on('pageerror', error => failures.push(`${name} 页面报错 ${error.message}`))
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: { authRequired: false, user: null } })
    if (url.pathname === '/api/paper-browse/open') return fulfillPaperBrowseOpenScreen(route, {
      asset, consumption, actorScope: { authMode: 'open', userId: null, role: null, accountKind: null } })
    if (url.pathname === '/api/question-groups') return route.fulfill({ json: { questionGroups: [] } })
    if (url.pathname === '/api/draft-papers/current') return route.fulfill({ json: { draftSummary: null } })
    if (url.pathname === '/api/reading-cards') return route.fulfill({ json: { paperId, cards } })
    if (url.pathname.endsWith('/vocab-report') && down > 0) { down -= 1; return route.fulfill({ status: 503, json: {} }) }
    if (withReport && url.pathname.endsWith('/vocab-report')) return route.fulfill({ json: report })
    if (url.pathname === '/api/paper-dictionary/status') return route.fulfill({ json: { schemaVersion: 'paper-dictionary-status-v1', enabled: true, available: true, phrasesAvailable: true,
      dictionaryVersion: null, reason: 'missing', sensePick: { enabled: false, reason: 'disabled' }, limits: { maxWordUtf16: 128, maxBodyBytes: 8192, maxResponseBytes: 65536 } } })
    if (url.pathname === '/api/paper-dictionary/lookup') {
      if (slowLookup) await new Promise(done => setTimeout(done, slowLookup))
      const body = route.request().postDataJSON()
      const word = body.segments[0].selectedText
      return route.fulfill({ json: { schemaVersion: 'paper-dictionary-response-v1', requestId: 'fixture', sourceRevision: body.sourceRevision, dictionaryVersion: 'eqb-dictionary-v1',
        selectedText: word, status: 'found', entries: [], truncated: false, attribution: '', otter: entry(word, slowLookup ? LONG : undefined), otterSenseId: `w:${word}#s2` } })
    }
    return route.fulfill({ status: 404, json: {} })
  })
  await page.route('**/paper-assets/**', route => route.request().url().includes('reading-choice-analysis-v1.json')
    ? route.fulfill({ path: readingLecture }) : route.fulfill({ status: 404, body: '' }))
  await page.goto(`${origin}?view=paper-browse&paperId=${paperId}&version=${version}`)
  await page.locator('.paper-browse-group-card').first().waitFor({ timeout: 60000 })
  // 字体到齐、卷面高度不再变了再开始，不然刚滚到的地方会被后面补排的版面推走。
  await page.evaluate(async () => {
    let same = 0
    for (let last = 0, i = 0; same < 8 && i < 100; i += 1) {
      await document.fonts.ready
      const height = document.documentElement.scrollHeight
      same = height === last && document.fonts.status === 'loaded' ? same + 1 : 0
      last = height
      await new Promise(done => setTimeout(done, 100))
    }
  })
  const at = async (groupId) => {
    await page.locator(`.paper-browse-group-card[data-paper-browse-anchor="${groupId}"]`).evaluate(el => el.scrollIntoView({ block: 'start' }))
    await page.waitForTimeout(500)
  }
  const dock = page.locator('.paper-browse-group-dock')
  const wordAt = (word) => page.evaluate(([id, text]) => {
    const walker = document.createTreeWalker(document.querySelector(`.paper-browse-group-card[data-paper-browse-anchor="${id}"]`), NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const index = node.data.search(new RegExp(`\\b${text}\\b`, 'u'))
      if (index < 0) continue
      const range = document.createRange()
      range.setStart(node, index)
      range.setEnd(node, index + text.length)
      const box = range.getBoundingClientRect()
      return [box.left + box.width / 2, box.top + box.height / 2]
    }
    throw new Error(`卷面上没有 ${text}`)
  }, [readingB, word])
  return { page, at, dock, wordAt, key: dock.getByRole('button', { name: '词汇显色', exact: true }), fold: page.locator('.paper-browse-dock-vocab-fold'), card: page.locator('.paper-selection-overlay, .otter-sheet').first(),
    lit: () => page.evaluate(() => ['vocab-off', 'vocab-late', 'vocab-sense'].map(name => [...(CSS.highlights.get(name) ?? [])].map(String).join('+')).join('|')),
    shot: (id) => shots && page.screenshot({ path: `${shots}/${name}-${id}.png` }), done: () => context.close() }
}
const words = async (locator) => (await locator.innerText()).replace(/\s+/gu, ' ').trim()
const OFF = 'storytelling+multimedia|grandson|'
const SENSE = '||match'

async function desktop() {
  const { page, at, dock, wordAt, key, fold, card, lit, shot, done } = await open('桌面', { width: 1470, height: 801 })
  await at(readingC)
  check('没核完的篇不出「词汇显色」', await dock.count() === 1 && await key.count() === 0)
  await at(readingB)
  await key.waitFor()
  check('卡片从上到下：标题、⋯、加入、讲评、词汇显色、小卡、草稿卷', await dock.evaluate(el => [...el.querySelectorAll('button')].filter(item => item.checkVisibility() && !item.closest('[inert]')).map(item => item.innerText.trim() || '⋯')
    .join(' ')).then(text => /^⋯ (?:\S.* )?讲评 词汇显色 小卡\s*1 草稿卷/u.test(text)), await dock.innerText())
  const tops = () => dock.evaluate(el => [...el.querySelectorAll('.paper-browse-group-dock-title, button')].filter(item => item.checkVisibility() && !item.closest('.paper-browse-dock-vocab-fold'))
    .map(item => [item.innerText.trim().replace(/\s+/gu, ''), Math.round(item.getBoundingClientRect().top * 10) / 10]))
  const above = (rows) => JSON.stringify(rows.slice(0, rows.findIndex(([text]) => text === '词汇显色') + 1))
  const height = () => dock.evaluate(el => el.getBoundingClientRect().height)
  const closedTops = await tops(), closedHeight = await height()
  check('一开始什么都没亮', await lit() === '||')
  await key.click()
  // 展开的一路上量每一帧：「词汇显色」和它上面的键一直不挪。
  const drift = await dock.evaluate(async el => {
    const anchors = [...el.querySelectorAll('button')].filter(item => item.checkVisibility() && !item.closest('.paper-browse-dock-vocab-fold'))
    const upTo = anchors.slice(0, anchors.findIndex(item => item.innerText.trim() === '词汇显色') + 1)
    const from = upTo.map(item => item.getBoundingClientRect().top)
    let most = 0
    for (const end = performance.now() + 900; performance.now() < end;) {
      await new Promise(requestAnimationFrame)
      upTo.forEach((item, index) => { most = Math.max(most, Math.abs(item.getBoundingClientRect().top - from[index])) })
    }
    return most
  })
  check('展开的每一帧，「词汇显色」和上面的键都不挪', drift < 0.6 && above(await tops()) === above(closedTops), `${drift} ${above(await tops())}`)
  const openHeight = await height()
  check('展开只往下长', openHeight > closedHeight + 60, `${closedHeight} → ${openHeight}`)
  check('默认是超纲：红两处、黄一处', await lit() === OFF, await lit())
  check('超纲写个数和多于多少真题，3100 的另数', /超纲 2 个 多于 88% 的真题 3100 词 1 个/u.test(await words(fold)), await words(fold))
  await fold.getByRole('button', { name: '关于超纲词的数法的说明' }).click()
  const rule = page.getByRole('dialog', { name: '超纲词怎么数？' })
  await rule.waitFor()
  await page.waitForTimeout(400)
  check('说明往下开，不盖住它解释的几行', (await rule.boundingBox()).y >= (await fold.locator('small').boundingBox()).y + 18, JSON.stringify(await rule.boundingBox()))
  check('小 i 写明口径：3100 不算超纲、同一家算 1 个、和哪些真题比', /只在 3100 里的不算.*同一家的派生词算 1 个.*2021–2026 年 20 份真题的同一题位/u.test(await words(rule)), await words(rule))
  await page.keyboard.press('Escape')
  await rule.waitFor({ state: 'detached' })
  check('关掉说明，颜色还亮着', await lit() === OFF, await lit())
  await shot('超纲')

  await page.mouse.click(...await wordAt('journalists'))
  await page.waitForTimeout(600)
  check('没亮的词单击不出词卡', await card.count() === 0)
  await page.keyboard.press('Escape')
  await at(readingB)
  await page.mouse.click(...await wordAt('storytelling'))
  await card.waitFor()
  await page.waitForTimeout(600)
  check('单击亮着的词出它的词卡，不打开讲评', /storytelling/u.test(await words(card)) && await page.locator('.paper-browse-lecture-panel').count() === 0)
  await page.keyboard.press('Escape')
  await card.waitFor({ state: 'detached' })
  await page.mouse.dblclick(...await wordAt('journalists'))
  await card.waitFor()
  check('没亮的词双击照旧查', /journalists/u.test(await words(card)))
  await page.keyboard.press('Escape')
  await card.waitFor({ state: 'detached' })

  await dock.getByRole('radio', { name: '生义' }).click()
  await page.waitForTimeout(200)
  check('换到生义：超纲的颜色全收，只剩蓝的', await lit() === SENSE, await lit())
  check('换一类，卡片高度和每个键的位置都不变', await height() === openHeight && above(await tops()) === above(closedTops), `${openHeight} → ${await height()}`)
  await page.mouse.click(...await wordAt('match'))
  await card.waitFor()
  await page.waitForTimeout(300)
  check('生义的词卡有本文义和「熟词生义」那句', /本文.*适合的东西/u.test(await words(card)) && /熟词生义/u.test(await words(card)), await words(card))
  await shot('生义')
  await page.keyboard.press('Escape')
  await card.waitFor({ state: 'detached' })
  check('点亮着的词出的卡，关了以后选中也收掉', await page.evaluate(() => getSelection().toString()) === '')

  const painted = () => page.evaluate(() => { const el = document.querySelector('.paper-browse-group-card'); return ['vocab-off', 'vocab-late', 'vocab-sense'].map(name => getComputedStyle(el, `::highlight(${name})`).backgroundColor) })
  const screen = await painted()
  await page.emulateMedia({ media: 'print' })
  const print = await painted()
  await page.emulateMedia({ media: null })
  check('屏幕上三种底色都有、互不相同，打印时全是透明', new Set(screen).size === 3 && !screen.includes('rgba(0, 0, 0, 0)') && print.every(color => color === 'rgba(0, 0, 0, 0)'), `${screen} / ${print}`)

  await key.click()
  await page.waitForTimeout(700)
  check('关掉：颜色全收，卡片回到原来的样子', await lit() === '||' && Math.abs(await height() - closedHeight) < 0.6 && JSON.stringify(await tops()) === JSON.stringify(closedTops))
  check('收着时里面的键 Tab 不进去', await fold.evaluate(el => el.inert))
  await key.focus()
  await page.keyboard.press('Enter')
  const instant = await dock.evaluate(async el => { await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))); return el.getBoundingClientRect().height })
  check('键盘打开直接到位，记得上次看的是生义', Math.abs(instant - openHeight) < 0.6 && await lit() === SENSE, `${instant} / ${openHeight}`)

  const marks = page.locator('[data-card-mark]')
  const cardsKey = dock.getByRole('button', { name: /^小卡/u })
  const before = await marks.count()
  await cardsKey.click()
  check('关掉「小卡」，正文里的标记收走', before === 1 && await marks.count() === 0 && await cardsKey.getAttribute('aria-pressed') === 'false', String(before))
  await cardsKey.click()
  check('再点回来', await marks.count() === 1)

  await page.setViewportSize({ width: 1470, height: 380 })
  await page.waitForTimeout(700)
  const box = await dock.boundingBox()
  check('窗口矮：整张往上让，上下都不出窗口', box.y >= 0 && box.y + box.height <= 380, JSON.stringify(box))
  await done()
}

async function without() {
  const { page, at, dock, key, done } = await open('没有报告', { width: 1470, height: 801 }, { withReport: false })
  await at(readingB)
  await dock.waitFor()
  await page.waitForTimeout(500)
  check('没有词汇报告的卷不出「词汇显色」', await key.count() === 0)
  await done()
  const flaky = await open('报告先坏一次', { width: 1470, height: 801 }, { reportDown: 1 })
  await flaky.at(readingB)
  check('报告第一次没取到，过几秒自己补上开关', await flaky.key.waitFor({ timeout: 12000 }).then(() => true, () => false))
  await flaky.done()
}

async function phone() {
  for (const width of [390, 360]) {
    const { page, at, dock, wordAt, card, lit, shot, done } = await open(`手机${width}`, { width, height: 844 }, { hasTouch: true, isMobile: true })
    await at(readingB)
    const item = (name) => page.getByRole('menuitemcheckbox', { name })
    const menu = async () => { await dock.locator('.paper-browse-group-dock-more').tap(); await item('标出超纲词').waitFor() }
    await menu()
    check(`${width}：「⋯」最上面是三个勾选项`, await page.getByRole('menu').locator('[role^="menuitem"]').evaluateAll(all => all.slice(0, 3).map(el => el.getAttribute('role')).join()) === 'menuitemcheckbox,menuitemcheckbox,menuitemcheckbox')
    const over = await page.getByRole('menu').evaluate(el => [...el.querySelectorAll('*')].some(item => item.scrollWidth > item.clientWidth + 1 && getComputedStyle(item).display !== 'inline') || el.getBoundingClientRect().right > innerWidth || el.getBoundingClientRect().left < 0)
    check(`${width}：菜单里的说明放得下`, !over)
    check(`${width}：菜单里写个数和多于多少真题`, await page.getByText('红底 2 个，多于 88% 的真题；黄底 1 个只在 3100').isVisible())
    await shot('菜单')
    await item('标出超纲词').tap()
    check(`${width}：勾上超纲`, await lit() === OFF, await lit())
    await menu()
    await item('标出生义词').tap()
    check(`${width}：勾生义，超纲自己收`, await lit() === SENSE, await lit())
    await page.waitForTimeout(400)
    await page.locator(`.paper-browse-group-card[data-paper-browse-anchor="${readingB}"] p`).filter({ hasText: 'match' }).first().evaluate(el => el.scrollIntoView({ block: 'center' }))
    await page.waitForTimeout(300)
    // 词放到靠下的地方，查词慢一点：词卡查到以后会变高，卷面要再让一次，词整个露在卡上面。
    await page.locator('.paper-browse-group-card').first().evaluate((el, by) => {
      let scroller = el
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 1 && /auto|scroll/u.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement
      ;(scroller ?? document.scrollingElement).scrollBy({ top: by, behavior: 'instant' })
    }, (await wordAt('match'))[1] - 640)
    await page.waitForTimeout(700)
    slowLookup = 700
    const low = await wordAt('match')
    await page.touchscreen.tap(...low)
    await card.waitFor()
    const pending = await card.evaluate(el => el.offsetHeight)
    await card.getByText('适合的东西').first().waitFor()
    await page.waitForTimeout(900)
    slowLookup = 0
    const [found, top, bottom] = [await card.evaluate(el => el.offsetHeight), (await card.boundingBox()).y,
      await page.evaluate(() => [...CSS.highlights.get('vocab-sense')][0].getBoundingClientRect().bottom)]
    check(`${width}：靠下的词，词卡查完变高也不盖住它`, low[1] > top && found > pending && bottom <= top, `点在 ${low[1]}，卡 ${pending} → ${found}，词底 ${bottom}，卡顶 ${top}`)
    check(`${width}：点亮着的词出词卡，不开讲评`, /match/u.test(await words(card)) && await page.locator('.paper-browse-lecture-panel').count() === 0)
    await shot('词卡')
    await done()
  }
  // 窄窗口（没有停靠位）：横成一行，开关也在「⋯」里。
  const { page, at, dock, lit, done } = await open('窄窗口', { width: 1280, height: 801 })
  await at(readingB)
  await dock.locator('.paper-browse-group-dock-more').click()
  await page.getByRole('menuitemcheckbox', { name: '标出超纲词' }).click()
  check('1280：卡片一行，从「⋯」里能亮起来', (await dock.boundingBox()).height <= 60 && await lit() === OFF, await lit())
  await done()
}

// 顶栏一行；讲评栏开着时，投屏、词汇显色、小卡在栏头。
/** 学生会碰到的两种：一直在下、没下载下来。答题卡这一行先压着不回，再回一次出错，重试时给文件。 */
async function downloads(page, panel, pdf, width, shot) {
  const rows = panel.getByRole('button', { name: /^下载 答题卡/ })
  const target = new URL(await panel.getByRole('link', { name: /^答题卡/ }).first().getAttribute('href'), origin).pathname
  let asked = 0
  let answer
  await page.route(url => url.pathname === target, async route => {
    asked += 1
    if (asked === 1) { await new Promise(done => { answer = done }); return route.fulfill({ status: 503, json: { error: 'fixture' } }) }
    return route.fulfill({ status: 200, contentType: 'application/pdf', body: '%PDF-1.4 fixture' })
  })
  await rows.first().click()
  await page.waitForTimeout(700)
  check(`${width}：下载中这一行在等、别的下载键按不了`, await rows.first().getAttribute('aria-busy') === 'true' && await rows.nth(1).isDisabled())
  await shot('下载中')
  await panel.getByText('正在生成 PDF，比平时慢，可以先去做别的').waitFor({ timeout: 12000 })
  const box = await panel.boundingBox()
  check(`${width}：过 10 秒在面板里写「比平时慢」，不出屏`, box.x >= 0 && box.x + box.width <= width)
  await shot('下载慢')
  // 等的时候关掉面板、往下读：没下载下来也要看得见。
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.scrollTo(0, 1600))
  answer()
  const toast = page.locator('.eqb-toast').filter({ hasText: '答题卡没下载下来' })
  await toast.waitFor()
  await page.waitForTimeout(500)
  const at = await toast.boundingBox()
  check(`${width}：没下载下来，在哪都看得见，有重试`, at.y >= 0 && at.y + at.height <= page.viewportSize().height && at.x >= 0 && at.x + at.width <= width && await toast.getByRole('button', { name: '重试' }).isVisible(), JSON.stringify(at))
  const bar = width < 1440 ? await page.locator('.paper-browse-group-dock:not([hidden])').boundingBox() : null
  check(`${width}：下载失败的提示不盖住底部的题组条`, width >= 1440 || Boolean(bar) && at.y + at.height <= bar.y, JSON.stringify({ at, bar }))
  await shot('下载失败')
  const saved = page.waitForEvent('download')
  await toast.getByRole('button', { name: '重试' }).click()
  await saved
  await toast.waitFor({ state: 'hidden' })
  check(`${width}：重试以后下到文件，提示收起`, asked === 2, String(asked))
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(400)
  await pdf.click()
  await panel.waitFor()
}

async function topbar() {
  for (const width of [1470, 1280, 820, 390]) {
    const phoneWide = width === 390
    const { page, at, dock, lit, shot, done } = await open(`顶栏${width}`, { width, height: phoneWide ? 844 : 801 }, phoneWide ? { hasTouch: true, isMobile: true } : {})
    const bar = page.locator('.paper-browse-page > .topbar')
    const height = (await bar.boundingBox()).height
    check(`${width}：顶栏${phoneWide ? '两行' : '一行'}`, phoneWide ? height <= 90 : height === 48, String(height))
    const pageKeys = bar.locator('.topbar-actions-page')
    check(`${width}：页面的键只有本卷词汇和 PDF，没有讲评、投屏`, await words(pageKeys) === '本卷词汇 PDF', await words(pageKeys))
    const over = await bar.evaluate(el => [...el.querySelectorAll('a, button')].filter(item => item.offsetWidth > 0).some(item => { const box = item.getBoundingClientRect(); return box.right > innerWidth + 0.5 || box.left < -0.5 }))
    check(`${width}：键都在屏幕里`, !over)
    const pdf = bar.getByRole('button', { name: 'PDF', exact: true })
    await pdf.click()
    const panel = page.locator('.paper-browse-pdf-panel')
    await panel.waitFor()
    const [box, links] = [await panel.boundingBox(), await panel.getByRole('link').evaluateAll(all => all.map(el => el.getAttribute('href')))]
    check(`${width}：PDF 面板里每行是链接、行尾能下载，不出屏`, links.length >= 4 && links.every(Boolean) && await panel.getByRole('button', { name: /^下载/ }).count() === links.length
      && box.x >= 0 && box.x + box.width <= width, JSON.stringify({ box, links }))
    if (phoneWide || width === 1470) await downloads(page, panel, pdf, width, shot)
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    if (width === 1470 || width === 1280) {
      await at(readingB)
      await dock.locator('.paper-browse-group-dock-slot:not([hidden]) .paper-browse-group-dock-lecture').click()
      const head = page.locator('.paper-browse-lecture-head')
      await head.waitFor()
      await page.waitForTimeout(600)
      check(`${width}：栏头依次是回到黑板、投屏、讲评、词汇显色、小卡、关闭`, (await head.getByRole('button').evaluateAll(all => all.map(el => el.getAttribute('aria-label') ?? el.textContent.trim()).join())) === '回到黑板,投屏,讲评,词汇显色,小卡，1 张,关闭讲评')
      await head.getByRole('button', { name: '词汇显色', exact: true }).click()
      await page.getByRole('menuitemcheckbox', { name: '标出超纲词' }).click()
      check(`${width}：在栏头标出超纲词`, await lit() === OFF, await lit())
      const colour = head.getByRole('button', { name: '词汇显色', exact: true })
      check(`${width}：显色亮着，栏头的键是按下的`, await colour.getAttribute('aria-pressed') === 'true')
      await colour.click()
      await page.waitForTimeout(300)
      check(`${width}：亮着时点一下就关，不弹菜单，焦点还在键上`, await lit() === '||' && await page.getByRole('menu').count() === 0 && await colour.evaluate(el => el === document.activeElement), await lit())
      await head.getByRole('button', { name: /^小卡/ }).click()
      check(`${width}：在栏头收起小卡`, await head.getByRole('button', { name: /^小卡/ }).getAttribute('aria-pressed') === 'false')
      const lecture = head.getByRole('button', { name: '讲评', exact: true })
      check(`${width}：栏头的讲评键亮着`, await lecture.getAttribute('aria-pressed') === 'true')
      await shot('栏头')
      const place = () => page.locator(`.paper-browse-group-card[data-paper-browse-anchor="${readingB}"]`).evaluate(el => Math.round(el.getBoundingClientRect().top))
      const stood = await place()
      await lecture.click()
      await head.waitFor({ state: 'hidden' })
      await page.waitForTimeout(500)
      const opener = dock.locator('.paper-browse-group-dock-slot:not([hidden]) .paper-browse-group-dock-lecture')
      check(`${width}：点栏头的讲评键就收起，和叉一样：卷面不动，焦点回到打开它的键`, new URL(page.url()).searchParams.get('lecture') !== '1' && Math.abs(await place() - stood) <= 1 && await opener.evaluate(el => el === document.activeElement), String(await place() - stood))
      await opener.click()
      await head.waitFor()
      await page.waitForTimeout(600)
      await head.getByRole('button', { name: '投屏', exact: true }).click()
      await page.waitForTimeout(800)
      // 浮层开着时按 Esc 只关浮层，投屏和讲评都留着。
      await head.getByRole('button', { name: '词汇显色', exact: true }).click()
      await page.getByRole('menu').waitFor()
      await page.keyboard.press('Escape')
      await page.getByRole('menu').waitFor({ state: 'hidden' })
      check(`${width}：菜单开着按 Esc 只关菜单，投屏还在`, new URL(page.url()).searchParams.get('projector') === '1' && await head.isVisible())
      // 这一篇没有长难句。最挤的是五个键全在、组名四个字（读后续写），照那样临时摆一次再量。
      const title = await head.locator('.paper-browse-lecture-title').evaluate(el => {
        const over = () => el.scrollWidth - el.clientWidth, own = over()
        const tools = el.parentElement.querySelector('.paper-browse-lecture-tools'), extra = tools.lastElementChild.cloneNode(true), text = el.firstChild.data
        tools.append(extra); el.firstChild.data = '读后续写'
        const keys = tools.children.length, spare = Math.round(el.clientWidth - 4 * parseFloat(getComputedStyle(el).fontSize)), full = over()
        extra.remove(); el.firstChild.data = text
        return { own, keys, full, spare }
      })
      check(`${width}：投屏时栏头的组名不截，五个键全在、四个字的组名也不截，还有余量`, title.own <= 0 && title.keys === 5 && title.full <= 0 && title.spare >= 8, JSON.stringify(title))
      await shot('投屏')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(500)
      await pdf.evaluate(el => el.click())
      await panel.waitFor()
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' })
      check(`${width}：PDF 面板开着按 Esc 只关面板，讲评还在`, await head.isVisible() && new URL(page.url()).searchParams.get('lecture') === '1')
      // 投屏时停在黑板：整栏放大，小题一行一个，不折行、不出黑板。
      await head.getByRole('button', { name: '回到黑板' }).click()
      const board = page.locator('.eqb-otter-board-face')
      await board.waitFor()
      await page.waitForTimeout(600)
      if (new URL(page.url()).searchParams.get('projector') !== '1') await head.getByRole('button', { name: '投屏' }).click()
      await page.waitForTimeout(900)
      const rows = await board.evaluate(face => ({ inner: face.clientWidth, rows: [...face.querySelectorAll('.eqb-otter-board-rows > button')].map(row => ({
        name: row.getAttribute('aria-label'), over: row.scrollWidth - row.clientWidth,
        lines: [...row.children].filter(item => item.offsetWidth > 0).map(item => { const range = document.createRange(); range.selectNodeContents(item); return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size }) })) }))
      check(`${width}：投屏时黑板上的小题不折行、不出框，读屏名写全`, new URL(page.url()).searchParams.get('projector') === '1' && rows.rows.length > 0 && rows.rows.every(row => row.over <= 0 && row.lines.length > 0 && row.lines.every(count => count === 1) && /：看/.test(row.name)), JSON.stringify(rows))
      await shot('投屏黑板')
    }
    await done()
  }
}

try {
  const runs = await Promise.allSettled([desktop(), without(), phone(), topbar()])
  for (const run of runs) if (run.status === 'rejected') { failures.push(String(run.reason)); console.log(`FAIL ${run.reason?.stack ?? run.reason}`) }
} finally {
  await browser.close()
  await server.close()
}
console.log(`\n词汇显色和小卡：${passed} 过，${failures.length} 没过`)
if (failures.length) process.exitCode = 1
