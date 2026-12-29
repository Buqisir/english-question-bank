#!/usr/bin/env node
// verify-resource: browser-render
// 「想看某句的分析」和「长难句」开关（BUB-739），真整卷页、真 Chromium：
//  1. 「⋯」里点了去卷面上选一句：哪句在鼠标下哪句亮，点一下记下，能撤销；提过的说「已经提过了」；
//  2. 选的时候点题、查词、讲评都不动，词汇显色先收起，选完恢复；点别的键就是不选了；
//  3. 已经有分析的句子直接开卡；带空的句子先开讲评、答案显出来再开卡；
//  4. 键盘上下换句、回车选中、Esc 退出，读屏念得到；手机点一下就记；
//  5. 选中一句，工具条上有「想看这句的分析」，点完变「已记下」；跨两句、已有分析的不出；
//  6. 没登录、没取到、看未发布版本，两个入口都不出；没记下来说清楚，能重试；
//  7. 「长难句」开关：开着才有句末小笔；开卡时词汇显色收起，关了恢复；
//  8. 个人空间「你想看的那句写好了」：点了到那份卷、开那句的分析，记下看过，地址收干净。
import { mkdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import { buildSelectionSourceFromConsumption } from '../shared/paper-selection/sourceProjection.mjs'
import { compileFixture } from '../shared/sentence-analysis/compileFixture.mjs'
import { packAnalysis, sentenceKey } from '../shared/sentence-analysis/premade.mjs'
import { pickableSentences } from '../shared/sentence-analysis/wishes.mjs'
import { fulfillPaperBrowseOpenScreen } from './lib/paperBrowseOpenScreenFixture.mjs'

const paperId = 'paper-2022-ii'
const version = 'v1'
const store = new URL('../test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store/', import.meta.url)
const db = new DatabaseSync(new URL('publication.sqlite', store).pathname, { readOnly: true })
const consumption = createCanonicalConsumerRuntime({ rootDir: store.pathname, db }).load({ paperId, consumerId: 'screen', version })
db.close()
const capture = JSON.parse(readFileSync(new URL(`${paperId}/versions/${version}/paper-asset.json`, store)))
const asset = JSON.parse(Buffer.from(capture.documents.find(row => row.roles.includes('asset-projection')).encodedBytes, 'base64'))
const lectures = new URL(`../test-fixtures/retired-paper-assets/${paperId}/latest/analyses/`, import.meta.url).pathname

const [READING, FILL] = ['group-2022-ii-reading-b', 'group-2022-ii-grammar-fill']
const pickable = pickableSentences(buildSelectionSourceFromConsumption(consumption))
const inReading = pickable.filter(sentence => sentence.groupId === READING)
const NEW = 'His father frequently amused the boy with a tablet computer which was loaded with colorful pictures that come alive when you poke them.'
const SLIPPED = 'When he looked down, he accidentally slipped and fell over the edge.'
const premade = (id, text, subject, predicate, shown) => ({ id, text, ...(shown ? { shown } : {}), analysis: packAnalysis(compileFixture({ id, sentenceText: text, roots: ['c0'], translationZh: '译文。', units: [
  { id: 'c0', quote: text, form: 'clause' },
  { id: 's', quote: subject, occurrence: 1, role: 'subject', form: 'phrase', layer: 'c0', parent: 'c0', zh: ['译文'] },
  { id: 'p', quote: predicate, role: 'predicate', form: 'verb-group', layer: 'c0', parent: 'c0' },
], relations: [{ id: 'r1', kind: 'subject-predicate', from: 's', to: ['p'] }] }, { id })) })
const analyses = [premade('a1', NEW, 'His father', 'amused'), premade('b1', SLIPPED, 'he', 'slipped', SLIPPED.replace('accidentally', '__60__ (accidental)'))]
// 没有分析的两句，挨着。
const at = inReading.findIndex((sentence, index) => index > 0 && ![sentence, inReading[index + 1]].some(item => !item || item.sentence.includes('His father')) && sentence.sentence.length > 60)
const [FIRST, SECOND] = [inReading[at], inReading[at + 1]]
const ONE_WORD = FIRST.sentence.match(/[a-z]{5,}/u)[0]

const paragraphs = asset.content.groups[READING].passage.paragraphs
const report = { paperId, versionName: version, paper: { status: 'partial', stat: {} }, compare: { slots: {} }, passages: [{ groupId: READING, family: 'reading-b', status: 'ready', stat: {},
  blocks: paragraphs.map(({ paragraphId }) => ({ paragraphId })), senses: [],
  tokens: [{ block: paragraphs.findIndex(({ text }) => /\bstorytelling\b/u.test(text)), word: 'storytelling', nth: 0, class: 'off', why: '', colour: 'red' }] }] }

const server = await createServer({ root: new URL('../app', import.meta.url).pathname, server: { host: '127.0.0.1', port: 0 } })
await server.listen()
const origin = server.resolvedUrls.local[0]
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
const shots = process.env.SHOTS
// SLOW=4：把页面放慢四倍跑，查这里有没有只在慢机器上才踩到的时间差。
const slow = Number(process.env.SLOW) || 0
if (shots) mkdirSync(shots, { recursive: true })

let passed = 0
const failures = []
const check = (label, ok, detail = '') => {
  if (ok) passed += 1
  else failures.push(label)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok || detail === '' ? '' : `：${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
}

const overview = { schemaVersion: 1, learner: 'self', generatedAt: '2026-12-28T18:00:00.000Z', today: { rows: [] }, shelf: {}, progress: {},
  echoes: { wishes: [{ key: sentenceKey(NEW), paperId, groupId: READING, label: '2022 新高考Ⅱ 阅读 B', sentence: NEW, sentenceId: 'a1' }, { key: 'k2', paperId, groupId: READING, label: '2022 新高考Ⅱ 阅读 B', sentence: NEW, sentenceId: 'zz' }] } }

async function open(name, viewport, { mine = [], status = 200, reports = [], written = analyses, search = `view=paper-browse&paperId=${paperId}&version=${version}`, ...options } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: shots ? 2 : 1, ...options })
  const page = await context.newPage()
  page.setDefaultTimeout(slow ? 60000 : 15000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  if (slow) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: slow })
  page.on('pageerror', error => failures.push(`${name} 页面报错 ${error.message}`))
  const keys = new Set(mine)
  const calls = []
  const server = { fail: 0, slow: 0 }
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    const method = route.request().method()
    if (url.pathname.startsWith('/api/community/sentence-wishes')) {
      const body = method === 'GET' ? null : route.request().postDataJSON()
      if (method !== 'GET') calls.push([method, url.pathname.split('sentence-wishes')[1], body])
      if (status !== 200) return route.fulfill({ status, json: { code: 'not_authenticated' } })
      if (server.slow) await new Promise(done => setTimeout(done, server.slow))
      if (server.fail) return route.fulfill({ status: server.fail, json: server.fail === 429 ? { error: '今天已经提了 20 句，明天再来吧。', code: 'SENTENCE_WISH_DAILY_LIMIT' } : {} })
      if (method === 'GET') return route.fulfill({ json: { keys: [...keys] } })
      if (url.pathname.endsWith('/seen')) return route.fulfill({ json: { changed: 1 } })
      if (method === 'POST') { const added = !keys.has(body.key); keys.add(body.key); return route.fulfill({ json: { added } }) }
      return route.fulfill({ json: { removed: keys.delete(body.key) } })
    }
    if (url.pathname === '/api/long-sentences') return route.fulfill(written ? { json: { paperId, sentences: written } } : { status: 500, json: {} })
    if (url.pathname === '/api/my-space/overview') return route.fulfill({ json: { ...overview, echoes: { ...overview.echoes, reports } } })
    if (url.pathname === '/api/community/reports/echoes/seen') { calls.push([method, '/reports/seen', route.request().postDataJSON()]); return route.fulfill({ json: { changed: 1 } }) }
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: { authRequired: false, user: null } })
    if (url.pathname === '/api/paper-browse/open') return fulfillPaperBrowseOpenScreen(route, {
      asset, consumption, actorScope: { authMode: 'open', userId: null, role: null, accountKind: null } })
    if (url.pathname === '/api/question-groups') return route.fulfill({ json: { questionGroups: [] } })
    if (url.pathname === '/api/draft-papers/current') return route.fulfill({ json: { draftSummary: null } })
    if (url.pathname.endsWith('/vocab-report')) return route.fulfill({ json: report })
    return route.fulfill({ status: 404, json: {} })
  })
  await page.route('**/paper-assets/**', route => {
    const file = route.request().url().match(/analyses\/([\w-]+\.json)/u)?.[1]
    return file ? route.fulfill({ path: `${lectures}${file}` }).catch(() => route.fulfill({ status: 404, body: '' })) : route.fulfill({ status: 404, body: '' })
  })
  await page.goto(`${origin}?${search}`)
  const settle = async () => {
    await page.locator('.paper-browse-group-card').first().waitFor({ timeout: 60000 })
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
  }
  const goTo = async groupId => {
    await page.locator(`.paper-browse-group-card[data-paper-browse-anchor="${groupId}"]`).evaluate(el => el.scrollIntoView({ block: 'start' }))
    await page.waitForTimeout(500)
  }
  /** 卷面上这几个字的位置（滚到看得见）。选中它就给 select。 */
  const spot = (text, { group = READING, select = false, to = null } = {}) => page.evaluate(([id, from, picked, until]) => {
    const card = document.querySelector(`.paper-browse-group-card[data-paper-browse-anchor="${id}"]`)
    const find = quote => {
      for (const paragraph of card.querySelectorAll('[data-paper-paragraph-id], [data-canonical-block-id]')) {
        const begin = paragraph.textContent.indexOf(quote)
        if (begin < 0) continue
        const place = offset => {
          const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
          let left = offset
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (left <= node.data.length) return [node, left]
            left -= node.data.length
          }
          return null
        }
        return [place(begin), place(begin + quote.length)]
      }
      throw new Error(`卷面上没有「${quote}」`)
    }
    const range = document.createRange()
    const [start, end] = find(from)
    range.setStart(...start)
    range.setEnd(...(until ? find(until)[1] : end))
    if (picked) getSelection().setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset)
    const box = range.getClientRects()[0]
    if (box.top < 120 || box.bottom > innerHeight - 160) scrollBy(0, box.top - innerHeight * 0.35)
    const now = range.getClientRects()[0]
    return [now.left + Math.min(now.width / 2, 60), now.top + now.height / 2]
  }, [group, text, select, to])
  const lit = name => page.evaluate(key => [...(CSS.highlights.get(key) ?? [])].map(range => range.toString().replace(/\s+/gu, ' ')).join('|'), name)
  const more = async () => {
    // 选中一句以后 0.4 秒里，卷面上的下一下算双击的第二下，会被拦掉；人点不了这么快，这里要等它过去。
    await page.waitForTimeout(450)
    await page.locator('.paper-browse-group-dock-more').click()
    return page.getByRole('menuitem', { name: '想看某句的分析' })
  }
  // 只认正显示着的：正在退场的上一条还在页面上，字可能和下一条一样。
  const toast = page.locator('.eqb-toast[data-visible="true"]')
  return { page, settle, goTo, spot, lit, more, toast, calls, server, card: page.locator('.paper-sentence-analysis'), dock: page.locator('.paper-browse-group-dock'),
    lecture: page.locator('.paper-browse-lecture-panel'),
    says: text => toast.filter({ hasText: text }).waitFor({ timeout: slow ? 20000 : 4000 }).then(() => true, () => false),
    // 等提示淡入停稳了再截。
    shot: async id => { if (!shots) return; await page.waitForTimeout(500); await page.screenshot({ path: `${shots}/${name}-${id}.png` }) }, done: () => context.close() }
}
const head = sentence => sentence.sentence.slice(0, 24)

async function desktop() {
  const t = await open('桌面', { width: 1470, height: 801 })
  const { page, spot, lit, more, calls, card, dock, lecture, says, shot, toast } = t
  await t.settle()
  await t.goTo(READING)
  const pens = page.locator('.long-sentence-mark')
  const long = dock.getByRole('button', { name: /^长难句/u })
  await long.waitFor()
  check('卡片上有「长难句」和句数，先关着，句末没有小笔', await long.getAttribute('aria-pressed') === 'false' && /长难句\s*1/u.test(await long.innerText()) && await pens.count() === 0)
  await dock.getByRole('button', { name: '词汇显色', exact: true }).click()
  await page.waitForTimeout(800)
  check('词汇显色亮着', await lit('vocab-off') === 'storytelling')
  await long.click()
  await pens.first().waitFor()
  await shot('长难句和词汇都开')
  check('两个能一起开', await lit('vocab-off') === 'storytelling' && await pens.count() === 1)
  await spot(NEW.slice(0, 20))
  await pens.first().click()
  await card.waitFor()
  await page.waitForTimeout(400)
  await shot('开着分析卡')
  check('开着分析卡，词汇的颜色先收起，开关还是开的样子', await lit('vocab-off') === '' && await dock.getByRole('button', { name: '词汇显色', exact: true }).getAttribute('aria-expanded') !== 'false')
  await page.keyboard.press('Escape')
  await card.waitFor({ state: 'detached' })
  check('关了卡，颜色回来', await lit('vocab-off') === 'storytelling')

  const item = await more()
  check('「想看某句的分析」在「报告问题」前面', (await page.getByRole('menuitem').allInnerTexts()).map(text => text.trim().split('\n')[0]).join().endsWith('想看某句的分析,报告问题'), await page.getByRole('menuitem').allInnerTexts())
  await shot('菜单')
  await item.click()
  check('进了选句：底部提示和取消，词汇的颜色先收起', await says('点一下想看的那句') && await page.getByRole('button', { name: '取消' }).count() === 1 && await lit('vocab-off') === '')
  await page.mouse.move(...await spot(head(FIRST)))
  await page.waitForTimeout(60)
  check('鼠标下的那一句整句亮，别的不亮', await lit('sentence-pick') === FIRST.sentence, await lit('sentence-pick'))
  await shot('选句')
  await page.mouse.move(...await spot(head(SECOND)))
  await page.waitForTimeout(60)
  check('移到下一句，换成下一句', await lit('sentence-pick') === SECOND.sentence, await lit('sentence-pick'))
  await page.mouse.move(40, 400)
  await page.waitForTimeout(60)
  check('移到卷面外就不亮', await lit('sentence-pick') === '')
  await page.mouse.dblclick(...await spot('What', { group: READING }).catch(() => spot(ONE_WORD)))
  await page.waitForTimeout(300)
  check('选的时候，双击不查词，点题不开讲评', await page.locator('.paper-selection-overlay').count() === 0 && await lecture.count() === 0)
  // 双击的那一句也记下了：撤销掉、提示都收了，再从头选一次。
  await says('记下了，写好会告诉你')
  await toast.getByRole('button', { name: '撤销' }).click()
  await page.locator('.eqb-toast').waitFor({ state: 'detached' })
  await (await more()).click()
  await says('点一下想看的那句')
  calls.length = 0
  await page.mouse.click(...await spot(head(SECOND)))
  check('点一下就记下，能撤销', await says('记下了，写好会告诉你') && await toast.getByRole('button', { name: '撤销' }).count() === 1)
  await shot('记下了')
  check('送出去的是哪一句和回信上的名字，不送原文', JSON.stringify(calls) === JSON.stringify([['POST', '', { paperId, groupId: READING, key: SECOND.key, label: calls[0]?.[2].label }]]) && /2022.*阅读 B$/u.test(calls[0][2].label), calls)
  check('选完颜色回来，句子不亮了，也没开讲评和查词', await lit('vocab-off') === 'storytelling' && await lit('sentence-pick') === '' && await lecture.count() === 0 && await page.locator('.paper-selection-overlay').count() === 0)
  await page.getByRole('button', { name: '撤销' }).click()
  await page.waitForTimeout(300)
  check('撤销就删掉那一句', JSON.stringify(calls.at(-1)) === JSON.stringify(['DELETE', '', { key: SECOND.key }]))
  for (const [round, expected] of [['撤销以后还能再提', '记下了，写好会告诉你'], ['提过的再点', '这句你已经提过了']]) {
    await (await more()).click()
    await page.mouse.dblclick(...await spot(head(SECOND)))
    check(round, await says(expected))
    check(`${round}：双击的第二下不落到卷面上`, await lecture.count() === 0 && await page.locator('.paper-selection-overlay').count() === 0 && await page.evaluate(() => getSelection().isCollapsed))
  }
  check('提过的不再送一遍', calls.filter(([method]) => method === 'POST').length === 2)

  await (await more()).click()
  await page.mouse.click(...await spot(NEW.slice(0, 20)))
  await card.waitFor()
  check('点到有分析的句子，直接开分析卡，不记', calls.filter(([method]) => method === 'POST').length === 2 && await lit('long-sentence') === NEW && await lit('vocab-off') === '')
  await page.keyboard.press('Escape')
  await card.waitFor({ state: 'detached' })
  check('关了，颜色回来', await lit('vocab-off') === 'storytelling')

  await (await more()).click()
  await page.getByRole('button', { name: '取消' }).click()
  await page.waitForTimeout(200)
  check('点取消就退出', await page.locator('[data-sentence-pick]').count() === 0 && await lit('vocab-off') === 'storytelling')
  await (await more()).click()
  await dock.getByRole('button', { name: /^讲评/u }).click()
  await lecture.waitFor()
  check('选到一半去点别的键：那个键照常管用，选句退出', await page.locator('[data-sentence-pick]').count() === 0)
  await page.waitForTimeout(900)
  check('讲评开着时，「长难句」在讲评栏头上', await lecture.getByRole('button', { name: /^长难句/u }).getAttribute('aria-pressed') === 'true')
  await shot('讲评开着')
  await page.locator('.paper-browse-lecture-panel').getByRole('button', { name: /关闭/u }).first().click()
  await lecture.waitFor({ state: 'detached' })

  // 键盘
  await t.goTo(READING)
  await page.locator('.paper-browse-group-dock-more').focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: '想看某句的分析' }).focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)
  await page.keyboard.press('ArrowDown')
  const one = await lit('sentence-pick')
  await page.keyboard.press('ArrowDown')
  const two = await lit('sentence-pick')
  const place = key => inReading.findIndex(sentence => sentence.sentence === key)
  check('键盘：从看得见的这一篇开始，往下一句一句换，读屏念得到', place(one) >= 0 && place(two) === place(one) + 1 && await page.locator('[role="status"][lang="en"]').innerText() === two, [one, two])
  await page.keyboard.press('ArrowUp')
  check('往上换回来', await lit('sentence-pick') === one)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  check('Esc 退出，焦点还在「⋯」上', await page.locator('[data-sentence-pick]').count() === 0 && await page.evaluate(() => document.activeElement?.matches('.paper-browse-group-dock-more')))
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: '想看某句的分析' }).focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)
  await page.keyboard.press('ArrowDown')
  const before = calls.length
  await page.keyboard.press('Enter')
  check('回车就记下', await says('记下了，写好会告诉你') && calls.length === before + 1 && await page.getByRole('menu').count() === 0)

  // 带空的句子：分析里写着答案，答案没显之前先开讲评。
  await t.goTo(FILL)
  // 刚从讲评里出来，跟随的是点过的那一篇；滚一下才改跟着卷面走。
  await page.mouse.wheel(0, 8)
  await page.waitForTimeout(500)
  check('答案没显的长难句不算进句数', await long.count() === 0, await dock.innerText())
  await (await more()).click()
  await page.mouse.click(...await spot('When he looked down', { group: FILL }))
  await card.waitFor({ timeout: 8000 })
  check('有分析但答案没显的句子：打开这一组的讲评，再开卡', await lecture.count() === 1 && await lit('long-sentence') !== '')
  await page.waitForTimeout(600)
  await shot('语法填空')
  await t.done()
}

async function toolbar() {
  const t = await open('工具条', { width: 1470, height: 801 })
  const { page, spot, calls, server, says, shot, lit } = t
  await t.settle()
  await t.goTo(READING)
  await t.dock.getByRole('button', { name: /^长难句/u }).waitFor()
  const bar = page.locator('.paper-selection-toolbar')
  const ask = bar.locator('.paper-selection-wish')
  await spot(FIRST.sentence, { select: true })
  await ask.waitFor()
  check('选中一句没有分析的，工具条有「想看这句的分析」', /想看这句的分析/u.test(await ask.innerText()))
  await shot('选中一句')
  server.slow = 700
  await ask.click()
  await page.waitForTimeout(100)
  check('正在记的时候，键上写着', /正在记下/u.test(await ask.innerText()))
  await page.locator('.paper-selection-wish', { hasText: '已记下，写好会告诉你' }).waitFor()
  await shot('已记下')
  await ask.click({ force: true })
  await page.waitForTimeout(400)
  check('点完变「已记下，写好会告诉你」，再点不重复送，也不另出底部提示', calls.length === 1 && calls[0][2].key === FIRST.key && await page.locator('.eqb-toast', { hasText: '记下' }).count() === 0, calls)
  server.slow = 0
  await spot(head(FIRST), { select: true, to: SECOND.sentence.slice(0, 20) })
  await page.waitForTimeout(300)
  check('跨了两句的不出', await ask.count() === 0)
  await spot(NEW.slice(0, 40), { select: true })
  await page.waitForTimeout(300)
  check('已经有分析的是「分析此句」，不是「想看」', await ask.count() === 0 && await bar.getByRole('button', { name: '分析此句' }).count() === 1)
  await spot(SECOND.sentence.slice(0, 24), { select: true })
  await ask.waitFor()
  server.fail = 503
  await ask.click()
  await page.waitForTimeout(60)
  check('只选了几个词，点完把记的整句亮出来', await lit('sentence-pick') === SECOND.sentence, await lit('sentence-pick'))
  check('没记下来：说清楚，能重试', await says('没记下来') && await page.getByRole('button', { name: '重试' }).count() === 1 && /想看这句的分析/u.test(await ask.innerText()))
  await shot('没记下来')
  server.fail = 429
  await page.getByRole('button', { name: '重试' }).click()
  check('今天提满了：照服务器的话说，不给重试', await says('今天已经提了 20 句，明天再来吧') && await page.getByRole('button', { name: '重试' }).count() === 0)
  await t.done()

  const out = await open('没登录', { width: 1470, height: 801 }, { status: 401 })
  await out.settle()
  await out.goTo(READING)
  await out.dock.getByRole('button', { name: /^长难句/u }).waitFor()
  check('没登录：「⋯」里没有这一项', await (await out.more()).count() === 0)
  await out.page.keyboard.press('Escape')
  await out.spot(FIRST.sentence, { select: true })
  await out.page.waitForTimeout(400)
  check('没登录：工具条上也没有', await out.page.locator('.paper-selection-wish').count() === 0)
  await out.done()
}

async function phone() {
  const t = await open('手机', { width: 390, height: 844 }, { hasTouch: true, isMobile: true })
  const { page, spot, more, calls, says, shot, card } = t
  await t.settle()
  await t.goTo(READING)
  const item = await more()
  await shot('菜单')
  check('手机：长难句开关收在「⋯」里', await page.getByRole('menuitemcheckbox', { name: /长难句/u }).count() === 1)
  await item.tap()
  check('手机：提示不盖住题组条', await says('点一下想看的那句') && await page.evaluate(() => {
    const toast = document.querySelector('.eqb-toast').getBoundingClientRect()
    return toast.bottom <= document.querySelector('.paper-browse-group-dock').getBoundingClientRect().top
  }))
  await shot('选句')
  await page.touchscreen.tap(...await spot(head(SECOND)))
  check('手机：点哪句记哪句，不开讲评', await says('记下了，写好会告诉你') && calls[0]?.[2].key === SECOND.key && await page.locator('.docked-sheet, .eqb-docked-sheet').count() === 0, calls)
  await shot('记下了')
  await (await more()).tap()
  await page.touchscreen.tap(...await spot(NEW.slice(0, 20)))
  await card.waitFor()
  check('手机：有分析的直接开卡', true)
  await t.done()
}

async function mySpace() {
  const t = await open('个人空间', { width: 1470, height: 801 }, { search: 'view=my-space' })
  const { page, calls, card, lit, shot } = t
  const row = page.locator('.my-space-slip', { hasText: '你想看的那句写好了' })
  await row.waitFor()
  await page.waitForTimeout(500)
  await shot('回信')
  check('个人空间有一行「你想看的那句写好了」，写明哪份卷哪一篇、还有几句', /2022 新高考Ⅱ 阅读 B · 还有 1 句/u.test(await row.innerText()), await row.innerText())
  check('链接能直接打开', /view=paper-browse.*paperId=paper-2022-ii.*sentence=a1/u.test(await row.getByRole('link', { name: /去看/u }).getAttribute('href')))
  await row.getByRole('link', { name: /去看/u }).click()
  await card.waitFor({ timeout: 60000 })
  await t.settle()
  await page.waitForTimeout(600)
  await shot('打开那句')
  const box = await card.boundingBox()
  check('到那份卷，开着那一句的分析，看得见', await card.count() === 1 && await lit('long-sentence') === NEW && box.y > 60 && box.y < 700, box)
  check('记下看过了', JSON.stringify(calls) === JSON.stringify([['POST', '/echoes/seen', { keys: [sentenceKey(NEW)] }]]), calls)
  check('地址里不再带着那一句', !page.url().includes('sentence='))
  await t.done()

  // 写好以后卷面又改了字：对不上，开不了，也不能让那一行永远挂着。
  const linked = `view=paper-browse&paperId=${paperId}&version=${version}&sentence=a9`
  const STALE = NEW.replace('frequently', 'frequantly')
  const stale = await open('原文改过', { width: 1470, height: 801 }, { search: linked, written: [...analyses, premade('a9', STALE, 'His father', 'amused')] })
  check('原文后来改过：说一声', await stale.says('这句的原文后来改过，分析暂时看不了'))
  await stale.shot('说一声')
  check('原文后来改过：也记下看过，地址收干净', JSON.stringify(stale.calls) === JSON.stringify([['POST', '/echoes/seen', { keys: [sentenceKey(STALE)] }]]) && !stale.page.url().includes('sentence='), stale.calls)
  await stale.done()
  const lost = await open('没取到', { width: 1470, height: 801 }, { search: linked, written: null })
  check('分析没取到：说一声，不当作看过', await lost.says('没取到这句的分析，回个人空间再点一次') && lost.calls.length === 0, lost.calls)
  await lost.done()

  const phone = await open('个人空间手机', { width: 390, height: 844 }, { search: 'view=my-space', hasTouch: true, isMobile: true })
  await phone.page.locator('.my-space-slip', { hasText: '你想看的那句写好了' }).waitFor()
  await phone.page.waitForTimeout(500)
  await phone.shot('回信')
  await phone.done()
}

/** 他报告的问题有结果了：同一天的并成一行；没修正的单独一处请他去看。 */
async function reports() {
  const echo = (id, outcome, resolvedAt) => ({ id, paperId, groupId: READING, questionId: null, kind: 'text', label: `2022 新高考Ⅱ 第 ${id} 题`, outcome, resolvedAt })
  const all = [echo('24', 'fixed', '2026-12-28T19:00:00.000Z'), echo('25', 'declined', '2026-12-28T18:00:00.000Z'), echo('26', 'changed', '2026-12-20T18:00:00.000Z')]
  const t = await open('报告的回信', { width: 1470, height: 801 }, { search: 'view=my-space', reports: all })
  const { page, calls, shot } = t
  const row = page.locator('.my-space-slip')
  await row.first().waitFor()
  await page.waitForTimeout(500)
  await shot('两处')
  check('同一天的两处并成一行，说清各自怎样；回音只占一行', await row.count() === 1 && /你报告的 2 处有结果了\s*1 处已修正；1 处核对过，原文如此/u.test(await row.innerText()), await row.allInnerTexts())
  await row.getByRole('button', { name: /^知道了/u }).click()
  await page.locator('.eqb-thanks[data-kind="fixed"]').waitFor()
  await page.waitForTimeout(900)
  await shot('谢谢')
  check('点「知道了」记下看过了，有修正的谢一声', /第 24 题/u.test(await page.locator('.eqb-thanks').innerText()) && JSON.stringify(calls) === JSON.stringify([['POST', '/reports/seen', { ids: ['24', '25'] }]]), calls)
  check('更早一天的接着说，没修正的请他去看', /你报告的原文已更新，请再看一眼\s*2022 新高考Ⅱ 第 26 题/u.test(await row.innerText()), await row.innerText())
  await row.getByRole('link', { name: /^去看看/u }).click()
  await t.settle()
  await page.waitForTimeout(600)
  await shot('那一组')
  check('到那份卷的那一组', page.url().includes(`paperId=${paperId}`) && await page.locator(`.paper-browse-group-card[data-paper-browse-anchor="${READING}"]`).evaluate(el => Math.abs(el.getBoundingClientRect().top) < 200), page.url())
  check('这一处也记下看过了', calls.length === 2 && calls[1][2].ids[0] === '26', calls)
  await t.done()

  const phone = await open('报告的回信手机', { width: 390, height: 844 }, { search: 'view=my-space', hasTouch: true, isMobile: true, reports: all.slice(0, 1) })
  await phone.page.locator('.my-space-slip', { hasText: '你报告的问题已修正' }).waitFor()
  await phone.page.waitForTimeout(500)
  await phone.shot('一处')
  await phone.page.getByRole('button', { name: /^知道了/u }).tap()
  await phone.page.locator('.my-space-slip', { hasText: '你想看的那句写好了' }).waitFor()
  check('看过了轮到写好的句子', true)
  await phone.done()
}

try {
  for (const part of [desktop, toolbar, phone, mySpace, reports]) {
    if (process.env.ONLY && !process.env.ONLY.split(',').includes(part.name)) continue
    try { await part() } catch (error) { failures.push(`${part.name}: ${error.message}`); console.error(error) }
  }
} finally {
  await browser.close()
  await server.close()
}
console.log(`${passed} 项通过，${failures.length} 项失败`)
if (failures.length) { console.error(failures.join('\n')); process.exit(1) }
