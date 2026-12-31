#!/usr/bin/env node
// 整卷页讲评栏的开关和獭獭的黑板（BUB-739），真 Chromium：
//  1. 栏头能关：桌面、窄屏抽屉、手机都有「关闭讲评」，关掉后卷面位置不动，焦点回到打开它的地方；
//  2. 跟随卡片的「讲评」直接打开正在看的那一组；「做成课件」不在卡片上平铺；
//  3. 没点题时獭獭指着黑板：滚到哪一组写哪一组，黑板不跳；悬停一道题，教鞭指过去、那一行亮起来，移开回来；
//     主键打开整组，小题的键打开那道题；
//  4. 没有讲评的组：黑板从头到尾不写「看讲评」，打开后写「还没做好」、一个键也没有；
//  5. 滚到大标题（阅读、七选五、语言运用、完形、语法填空）上，黑板和卡片都写后面那一组，不退回第一组；
//  6. 减少动态效果时獭獭和教鞭不动；手机上卡片一行放得下，关闭键和「收起」箭头并排不叠，黑板上的键够高、教鞭不出界。
// 卷子用仓库里的 2022 新高考Ⅱ：只喂阅读的讲评，完形、语法填空没有。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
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
assert(existsSync(readingLecture))

const groups = Object.entries(asset.content.groups)
const [readingB, readingC] = groups.filter(([, group]) => group.groupType === 'reading').slice(1, 3).map(([id]) => id)
const [noLecture] = groups.find(([, group]) => group.groupType === 'cloze')

const server = await createServer({ root: new URL('../app', import.meta.url).pathname, server: { host: '127.0.0.1', port: 0 } })
await server.listen()
const origin = server.resolvedUrls.local[0]
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
const shots = process.env.SHOTS
if (shots) mkdirSync(shots, { recursive: true })

let passed = 0
const failures = []
const check = (label, ok, detail = '') => {
  if (ok) passed += 1
  else failures.push(label)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok || detail === '' ? '' : `：${detail}`}`)
}

async function open(name, viewport, options = {}) {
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
    await page.waitForTimeout(700)
  }
  const place = () => page.evaluate(() => {
    const cards = [...document.querySelectorAll('.paper-browse-group-card')]
    return Math.round(cards[3].getBoundingClientRect().top)
  })
  // 打开空着的讲评栏：卡片「讲评」开正在看的组，再点栏头「回到黑板」。
  const back = page.getByRole('button', { name: '回到黑板', exact: true })
  const toggle = async () => {
    await page.locator('.paper-browse-group-dock-slot:not([hidden]) .paper-browse-group-dock-lecture').click()
    await back.waitFor()
    await page.waitForTimeout(600)
    await back.click()
  }
  return { page, at, place, toggle, back, panel: page.locator('.paper-browse-lecture-panel:has(.paper-browse-lecture-head)'), board: page.locator('.eqb-otter-board-face'), main: page.locator('.eqb-otter-board-main'),
    items: page.locator('.eqb-otter-board-item'), title: page.locator('.eqb-otter-board-title'),
    dock: page.locator('.paper-browse-group-dock'), shot: (id) => shots && page.screenshot({ path: `${shots}/${name}-${id}.png` }),
    done: () => context.close() }
}
const words = async (locator) => (await locator.innerText()).replace(/\s+/gu, ' ').trim()
const until = async (read, want) => {
  let seen
  for (let i = 0; i < 40; i += 1) {
    seen = await read()
    if (want(seen)) return [true, seen]
    await new Promise(done => setTimeout(done, 100))
  }
  return [false, seen]
}

async function desktop() {
  const { page, at, place, toggle, back, panel, board, main, items, dock, shot, done } = await open('桌面', { width: 1470, height: 801 })
  const close = page.getByRole('button', { name: '关闭讲评', exact: true })
  await at(readingB)
  const dockLecture = dock.locator('.paper-browse-group-dock-slot:not([hidden]) .paper-browse-group-dock-lecture')
  check('跟随卡片有「讲评」，读屏名带组名', await dockLecture.getAttribute('aria-label') === '讲评：阅读 B', await dockLecture.getAttribute('aria-label'))
  check('「做成课件」不在卡片上平铺', await dock.locator('[data-deck-entry]').count() === 0)
  const before = await place()
  await dockLecture.click()
  await panel.waitFor()
  check('卡片的「讲评」直接打开正在看的那一组', await words(panel.locator('.paper-browse-lecture-title')) === '阅读 B' && await board.count() === 0)
  // 开栏的动画走完再点：点的时候东西还在挪，Playwright 会自己滚页面去够它。
  await page.waitForTimeout(700)
  await shot('打开')
  await close.click()
  await panel.waitFor({ state: 'hidden' })
  await page.waitForTimeout(500)
  check('从栏里关掉，卷面位置不动', Math.abs(await place() - before) <= 1, `${before} → ${await place()}`)
  check('关掉后焦点回到卡片的「讲评」', await page.evaluate(() => document.activeElement?.classList.contains('paper-browse-group-dock-lecture')))

  check('顶栏没有「讲评」', await page.locator('.topbar').getByRole('button', { name: '讲评' }).count() === 0)
  await toggle()
  await board.waitFor()
  check('回到黑板：卷面不动，栏头写「讲评」、返回键收起来，焦点在标题上', Math.abs(await place() - before) <= 1 && await back.count() === 0
    && await words(panel.locator('.paper-browse-lecture-title')) === '讲评' && await page.evaluate(() => document.activeElement?.classList.contains('paper-browse-lecture-title')))
  const nos = (id) => asset.content.groups[id].questionIds.map(question => asset.content.questions[question].questionNo)
  const full = (label, id) => [label, '看讲评', ...nos(id).map(no => `第 ${no} 题 看讲评`)].join(' ')
  let [ok, seen] = await until(() => words(board), text => text === full('阅读 B', readingB))
  check('没点题：黑板写正在看的组、「看讲评」和每道小题', ok, seen)
  check('主键读屏名带组名，小题的键带题号', await main.getAttribute('aria-label') === '阅读 B：看讲评'
    && await items.first().getAttribute('aria-label') === `第 ${nos(readingB)[0]} 题：看讲评`, await items.first().getAttribute('aria-label'))
  // 教鞭的尖离目标左边多远、上下差多少。
  const tip = (target) => target.evaluate(el => {
    const stage = el.closest('.eqb-otter-board-stage')
    const box = stage.getBoundingClientRect()
    const zoom = box.width / stage.offsetWidth
    const read = key => parseFloat(stage.style.getPropertyValue(`--otter-board-${key}`))
    const matrix = new DOMMatrix(getComputedStyle(stage.querySelector('.eqb-otter-board-pointer')).transform)
    const end = matrix.transformPoint({ x: 100, y: 0 })
    const goal = el.getBoundingClientRect()
    return { x: Math.round((box.left - goal.left) / zoom + read('x') + end.x), y: Math.round((box.top - goal.top) / zoom + read('y') + end.y), height: Math.round(goal.height / zoom) }
  })
  const onMain = ({ x, y, height }) => x >= 0 && x <= 16 && y >= height / 2 && y <= height
  let pointed;
  [ok, pointed] = await until(() => tip(main), onMain)
  check('教鞭点在主键上', ok, JSON.stringify(pointed))
  await shot('黑板')
  const faceBox = () => board.evaluate(el => { const box = el.getBoundingClientRect(); return [box.left, box.top, box.width, box.height].map(Math.round).join() })
  const boardBox = await faceBox()
  await at(readingC);
  [ok, seen] = await until(() => words(board), text => text === full('阅读 C', readingC))
  check('滚到下一组，黑板跟着换', ok, seen)
  check('换组时黑板的位置和大小不变', await faceBox() === boardBox, `${boardBox} → ${await faceBox()}`)
  const question = page.locator(`.paper-browse-group-card[data-paper-browse-anchor="${readingC}"] [data-paper-question-id]`).nth(1)
  await question.scrollIntoViewIfNeeded()
  const no = asset.content.questions[await question.getAttribute('data-paper-question-id')].questionNo
  const row = page.getByRole('button', { name: `第 ${no} 题：看讲评`, exact: true })
  const lit = page.locator('.eqb-otter-board-item[data-lit]')
  await question.hover();
  [ok, seen] = await until(async () => await lit.count() === 1 ? words(lit) : '', text => text === `第 ${no} 题 看讲评`)
  check('悬停一道题，黑板上那一行亮起来', ok, seen);
  [ok, pointed] = await until(() => tip(row), ({ x, y, height }) => Math.abs(x) <= 10 && Math.abs(y - height / 2) <= 2)
  check('教鞭转到那一行', ok, JSON.stringify(pointed))
  const behind = await page.locator('.eqb-otter-board-pointer').evaluate(el => {
    const { m41, m42 } = new DOMMatrix(getComputedStyle(el).transform)
    return Math.round(Math.hypot(m41, m42))
  })
  check('教鞭放平时在爪子后面只露一点，不伸到下巴底下', behind <= 6, `${behind}px`)
  await shot('教鞭指小题')
  await page.mouse.move(1300, 60);
  [ok, pointed] = await until(async () => ({ lit: await lit.count(), ...await tip(main) }), now => now.lit === 0 && onMain(now))
  check('移开后那一行灭掉，教鞭回到主键', ok, JSON.stringify(pointed))
  await main.click();
  [ok, seen] = await until(() => words(panel.locator('.paper-browse-lecture-title')), text => text === '阅读 C')
  check('点主键打开这一组', ok && await board.count() === 0, seen)
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  await toggle()
  await row.waitFor()
  await page.waitForTimeout(700)
  await row.click();
  const picked = () => panel.locator('.paper-browse-reading-switch').evaluateAll(all => all[0]?.querySelector('[aria-checked="true"], [aria-pressed="true"], label:has(input:checked)')?.textContent ?? '');
  [ok, seen] = await until(picked, text => text.startsWith(String(no)))
  check('点小题的键打开那道题', ok && await words(panel.locator('.paper-browse-lecture-title')) === '阅读 C' && await board.count() === 0, seen)
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })

  // 没有讲评的组。
  await at(noLecture)
  await toggle()
  await board.waitFor();
  [ok, seen] = await until(() => words(main), text => text === '看答案')
  check('没有讲评的组：主键写「看答案」', ok, seen)
  check('小题多的组用题号格子，读屏名写「看答案」', await words(items.first()) === String(nos(noLecture)[0])
    && await items.first().getAttribute('aria-label') === `第 ${nos(noLecture)[0]} 题：看答案` && await items.count() === nos(noLecture).length)
  check('格子不超出黑板', await board.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth))
  await page.evaluate(() => {
    window.boardTexts = new Set()
    new MutationObserver(() => window.boardTexts.add(document.querySelector('.eqb-otter-board-face')?.innerText ?? '')).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  await shot('没有讲评')
  await main.click()
  await page.locator('[data-lecture-state="unpublished"]').waitFor()
  await page.waitForTimeout(600)
  check('打开后写「还没做好」，黑板上没有键', / 还没做好$/u.test(await words(board)) && await board.locator('button').count() === 0, await words(board))
  const texts = await page.evaluate(() => [...window.boardTexts])
  check('没有讲评的组从头到尾不写「看讲评」', texts.every(text => !text.includes('看讲评')), texts.join(' / '))
  await shot('还没做好')
  await done()
}

// 大标题正好在顶上：黑板、卡片都写它后面那一组。
async function headings() {
  const { page, toggle, title, board, dock, done } = await open('大标题', { width: 1470, height: 801 })
  const heads = await page.evaluate(() => {
    const all = [...document.querySelectorAll('.paper-browse-content [data-paper-browse-anchor]')]
    return all.flatMap((el, index) => el.matches('.paper-browse-group-card') ? [] : [{ anchor: el.dataset.paperBrowseAnchor,
      next: all.slice(index).find(item => item.matches('.paper-browse-group-card'))?.dataset.paperBrowseAnchor }]).filter(item => item.next)
  })
  check('卷面上有会被滚到的大标题', heads.length >= 4, JSON.stringify(heads))
  for (const lecture of [false, true]) {
    if (lecture) { await toggle(); await board.waitFor() }
    for (const { anchor, next } of heads) {
      await page.evaluate(id => { const el = document.querySelector(`.paper-browse-content [data-paper-browse-anchor="${id}"]`); window.scrollTo(0, window.scrollY + el.getBoundingClientRect().top - 4) }, anchor)
      await page.waitForTimeout(450)
      const want = await dock.locator('.paper-browse-group-dock-slot .paper-browse-group-dock-lecture').evaluateAll((all, index) => all[index]?.getAttribute('aria-label')?.replace('讲评：', ''),
        await page.evaluate(id => [...document.querySelectorAll('.paper-browse-group-card')].findIndex(el => el.dataset.paperBrowseAnchor === id), next))
      const seen = lecture ? await words(title)
        : (await dock.locator('.paper-browse-group-dock-slot:not([hidden]) .paper-browse-group-dock-lecture').getAttribute('aria-label')).replace('讲评：', '')
      check(`滚到大标题 ${anchor}：${lecture ? '黑板' : '卡片'}写「${want}」`, seen === want, seen)
    }
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  const first = asset.content.blocks.find(block => block.type === 'group').groupId
  const [ok, seen] = await until(() => page.evaluate(() => document.querySelector('.paper-browse-group-dock-slot:not([hidden]) .paper-browse-group-dock-lecture')?.getAttribute('aria-label')),
    text => text === `讲评：${first.endsWith('reading-a') ? '阅读 A' : '听力第一节'}`)
  check('一下跳回卷首，回到第一组', ok, `${first} ${seen}`)
  await done()
}

async function still() {
  const { page, at, toggle, panel, board, main, done } = await open('静止', { width: 1470, height: 801 }, { reducedMotion: 'reduce' })
  await at(readingB)
  await toggle()
  await board.waitFor()
  const moving = await page.evaluate(() => document.getAnimations().filter(item => item.effect?.target?.closest?.('.eqb-otter-board-stage')
    && item.effect.getComputedTiming().endTime > 1).length)
  check('减少动态效果：獭獭和教鞭不动', moving === 0, `${moving} 个动画`)
  await main.click()
  const [ok, seen] = await until(() => words(panel.locator('.paper-browse-lecture-title')), text => text === '阅读 B')
  check('减少动态效果：点主键照样打开', ok, seen)
  await done()
}

async function narrow() {
  for (const [name, width] of [['抽屉', 1280], ['手机', 390], ['小手机', 360]]) {
    const phone = width < 900
    const { page, at, place, toggle, panel, dock, board, main, items, shot, done } = await open(name, { width, height: phone ? 844 : 801 }, phone ? { hasTouch: true, isMobile: true } : {})
    await at(readingB)
    const before = await place()
    if (phone) {
      const box = await dock.evaluate(el => ({ height: el.offsetHeight, right: el.getBoundingClientRect().right, left: el.getBoundingClientRect().left,
        title: (({ scrollWidth, clientWidth }) => scrollWidth - clientWidth)(el.querySelector('.paper-browse-group-dock-title')) }))
      check(`${width}：跟随卡片一行放得下，组名不截`, box.height <= 60 && box.left >= 0 && box.right <= width && box.title <= 0, JSON.stringify(box))
      check(`${width}：草稿键的读屏名还在`, /草稿卷/u.test(await dock.locator('.paper-browse-group-dock-draft').getAttribute('aria-label') ?? await words(dock.locator('.paper-browse-group-dock-draft'))))
    }
    await dock.locator('.paper-browse-group-dock-slot:not([hidden]) .paper-browse-group-dock-lecture').click()
    await panel.waitFor()
    await page.waitForTimeout(600)
    check(`${width}：卡片打开的是正在看的组`, await words(panel.locator('.paper-browse-lecture-title')) === '阅读 B' && await board.count() === 0)
    await shot('打开')
    const close = page.getByRole('button', { name: '关闭讲评', exact: true })
    check(`${width}：只有一个关闭键`, await close.count() === 1, String(await close.count()))
    if (phone) {
      const [arrow, cross] = await Promise.all([page.getByRole('button', { name: '收起讲评', exact: true }).boundingBox(), close.boundingBox()])
      check(`${width}：「收起」和关闭键并排不叠，都不小于 40px`, Math.abs(arrow.y - cross.y) < 1 && arrow.x + arrow.width <= cross.x + 0.5
        && [arrow, cross].every(box => box.width >= 40 && box.height >= 40), JSON.stringify({ arrow, cross }))
    }
    await close.click()
    await panel.waitFor({ state: 'hidden' })
    await page.waitForTimeout(600)
    check(`${width}：从栏里关掉，卷面位置不动`, Math.abs(await place() - before) <= 1, `${before} → ${await place()}`)
    // 空着的讲评栏：手机先把面板拉到半屏。
    await toggle()
    await panel.waitFor()
    await page.waitForTimeout(600)
    if (phone) { await page.locator('.eqb-docked-sheet-handle').click(); await page.waitForTimeout(700) }
    await until(() => words(main), text => text === '看讲评')
    const keys = await board.locator('button').evaluateAll(all => all.map(el => Math.round(el.getBoundingClientRect().height)))
    check(`${width}：黑板上的键都不小于 ${phone ? 40 : 32}px`, keys.length === 5 && keys.every(height => height >= (phone ? 40 : 32)), keys.join())
    const over = await page.locator('.eqb-otter-board').evaluate(el => [el.scrollWidth - el.clientWidth, el.getBoundingClientRect().right - innerWidth].map(Math.round))
    check(`${width}：獭獭和黑板不超出屏幕`, over[1] <= 0 && (await board.evaluate(el => el.scrollHeight - el.clientHeight)) <= 0, over.join())
    await shot('黑板')
    await items.nth(1).click()
    const [ok, seen] = await until(() => words(panel.locator('.paper-browse-lecture-title')), text => text === '阅读 B')
    check(`${width}：点小题的键打开这一组`, ok && await board.count() === 0, seen)
    await done()
  }
}

try {
  const runs = await Promise.allSettled([desktop(), headings(), still(), narrow()])
  for (const run of runs) if (run.status === 'rejected') { failures.push(String(run.reason)); console.log(`FAIL ${run.reason?.stack ?? run.reason}`) }
} finally {
  await browser.close()
  await server.close()
}
console.log(`\n讲评栏和獭獭的黑板：${passed} 过，${failures.length} 没过`)
if (failures.length) process.exitCode = 1
