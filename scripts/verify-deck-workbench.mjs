#!/usr/bin/env node
// verify-resource: browser-render
//
// 课件台一期 B（BUB-474，规格第 9 节第 3、4、6 条）：真浏览器（Chromium；装了 WebKit 时也跑 WebKit）里走一遍课件台页面。
// 本地无登录（开放）模式打开 ?view=deck：开始页生成、点进文本框改字、撤销、重做、藏起和显示答案、加一页、删一页（不确认，可撤销）、
// 放映请求浏览器全屏、先出答案再翻页、Esc 退出、浏览器退出全屏时放映跟着关、导出 PPT（文件里有改过的字、每页有备注、有答案的页带点击出现）、刷新后「接着上次的改」内容还在，改完马上刷新不丢，一时写不进去会说一声、自己补上。
// 另查：member 账号直接开地址是「暂不可用」，整卷页题组操作条上没有「做成课件」（staff 有）；窄屏（390）只读预览不下载编辑器；
// 首页不下载课件台代码；全程没有站外请求。接口用 Playwright 拦截，数据是夹具 paper-zj-2024-jan（和整卷页同一个打开接口）。
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import { fulfillPaperBrowseOpenScreen } from './lib/paperBrowseOpenScreenFixture.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const requireFromApp = createRequire(new URL('../app/package.json', import.meta.url))
const playwright = requireFromApp('playwright')
const JSZip = requireFromApp('jszip')

let passed = 0
let failed = 0
function check(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) } else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}

const paperId = 'paper-zj-2024-jan'
const groupId = 'group-zj-2024-jan-reading-b'
const store = path.join(rootDir, 'test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store/')
const db = new DatabaseSync(path.join(store, 'publication.sqlite'), { readOnly: true })
// 夹具的阅读规范卷没有划线标记：给 B 篇第 1 段的文字节点加上 underline（规范卷投影 inlines[].marks 的合法值），
// 查「整卷页画得出划线的卷，课件也画得出」——原文页和带第 1 段的题目页上要有下划线。
const UNDERLINED_NODE = 'text:para-zj-2024-jan-reading-b-1'
const markUnderline = value => Array.isArray(value) ? value.map(markUnderline)
  : value && typeof value === 'object'
    ? { ...Object.fromEntries(Object.entries(value).map(([key, item]) => [key, markUnderline(item)])), ...(value.kind === 'text' && value.nodeId === UNDERLINED_NODE ? { marks: ['underline'] } : {}) }
    : value
const consumption = markUnderline(createCanonicalConsumerRuntime({ rootDir: store, db }).load({ paperId, consumerId: 'screen', version: 'v1' }))
db.close()
const capture = JSON.parse(readFileSync(path.join(store, paperId, 'versions/v1/paper-asset.json'), 'utf8'))
const asset = JSON.parse(Buffer.from(capture.documents.find(row => row.roles.includes('asset-projection')).encodedBytes, 'base64'))
const analysesDir = path.join(rootDir, 'test-fixtures/retired-paper-assets/paper-zj-2024-jan/latest/analyses/')
const actors = {
  open: null,
  owner: { id: 'fixture-owner', username: 'Owner', role: 'owner', accountKind: 'human' },
  member: { id: 'fixture-member', username: 'Member', role: 'member', accountKind: 'human' },
}

const vite = await createServer({ root: path.join(rootDir, 'app'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
await vite.listen()
const origin = vite.resolvedUrls.local[0].replace(/\/$/u, '')
const deckUrl = `${origin}/?view=deck&paperId=${paperId}&groupId=${groupId}`

// 打开接口照线上来：规范卷的 legacyAnalysis 恒为空，讲评只能从 /paper-assets/…/analyses/ 取（BUB-725）。
async function preparePage(context, role, { external, scripts, errors }) {
  const page = await context.newPage()
  page.setDefaultTimeout(20000)
  // 「ResizeObserver loop completed…」是浏览器的提示（WebKit 在整卷页上会报），不算页面出错。
  page.on('pageerror', error => { if (!/^ResizeObserver loop/u.test(error.message)) errors.push(error.message) })
  page.on('request', request => {
    const url = new URL(request.url())
    if (/^(data|blob):/u.test(url.protocol)) return
    if (url.origin !== origin) external.push(request.url())
    else scripts.push(url.pathname)
  })
  const actor = actors[role]
  const actorScope = actor ? { authMode: 'enforced', userId: actor.id, role: actor.role, accountKind: actor.accountKind } : undefined
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: actor ? { authRequired: true, user: actor } : { authRequired: false, user: null } })
    if (url.pathname === '/api/paper-browse/open') {
      return fulfillPaperBrowseOpenScreen(route, { asset, consumption, legacyAnalysis: {}, ...(actorScope && { actorScope }) })
    }
    if (url.pathname === '/api/question-groups') return route.fulfill({ json: { questionGroups: [] } })
    if (url.pathname === '/api/draft-papers/current') return route.fulfill({ json: { draftSummary: null } })
    return route.fulfill({ status: 404, json: {} })
  })
  await page.route('**/paper-assets/**', route => {
    const match = /\/analyses\/([a-z0-9-]+\.json)$/u.exec(new URL(route.request().url()).pathname)
    if (match) {
      try {
        // 把第 24 题 C 项的出处改成原文里没有的一句，开始页要列出来。
        const body = JSON.parse(readFileSync(path.join(analysesDir, match[1]), 'utf8'))
        const trap = body.questions?.['q-zj-2024-jan-024']?.optionAnalysis?.find(option => option.label === 'C')
        if (trap?.trapEvidence) trap.trapEvidence[0].quote = 'This sentence is not in the passage.'
        return route.fulfill({ json: body })
      } catch { /* 404 below */ }
    }
    return route.fulfill({ status: 404, body: '' })
  })
  return page
}

const loadsEditor = paths => paths.some(item => /@openmaic[+/]editor|features\/deck\/DeckWorkbench/u.test(item))
const loadsDeck = paths => paths.some(item => /features\/deck\//u.test(item))

// 不用固定毫秒等待：反复看条件，直到成立或超时（超时返回 false，由 check 报失败）。
async function until(condition, timeout = 8000) {
  const end = Date.now() + timeout
  for (;;) {
    if (await condition()) return true
    if (Date.now() > end) return false
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

async function run(browserType, { label, launch = {}, optional = false }) {
  let browser
  try {
    browser = await browserType.launch(launch)
  } catch (error) {
    if (optional) { console.log(`SKIP ${label}：没装（${String(error.message).split('\n')[0]}）`); return }
    throw error
  }
  try {
    const seen = { external: [], scripts: [], errors: [] }
    // 1) 课件台主流程（电脑宽度）。
    const context = await browser.newContext({ viewport: { width: 1470, height: 801 }, deviceScaleFactor: process.env.SHOTS ? 2 : 1, acceptDownloads: true })
    const page = await preparePage(context, 'open', seen)
    await page.goto(deckUrl)
    const generate = page.getByRole('button', { name: /^生成 \d+ 页课件$/u })
    await generate.waitFor()
    // 讲评和原文对不上的地方（第 24 题 C 项的出处）在开始页列出来，点开能看；干扰项错因默认不勾，同义替换汇总默认勾。
    const toCheck = page.getByRole('button', { name: '讲评有 1 处要核对' })
    await toCheck.click()
    const item = page.locator('.deck-start-check li')
    await item.waitFor()
    check(`${label}：开始页列出讲评里要核对的地方`, (await item.innerText()).includes('第 24 题 C 项'))
    if (process.env.SHOTS) await page.waitForTimeout(400).then(() => page.screenshot({ path: path.join(process.env.SHOTS, '开始页.png') }))
    check(`${label}：开始页默认勾同义替换汇总，不勾干扰项错因`, await page.locator('input[data-deck-kind="paraphrase"]').isChecked() && !await page.locator('input[data-deck-kind="distractor"]').isChecked())
    await generate.click()
    const stage = page.locator('.deck-stage')
    const title = stage.locator('[id="eqb-deck-edit-g:title:1"]')
    await title.waitFor()
    const thumbs = page.locator('.deck-thumb')
    const pageCount = await thumbs.count()
    check(`${label}：生成了课件`, pageCount >= 4, `页数 ${pageCount}`)
    // 原文页从第 1 段头上印起；题目页只摆依据句前后几句，从「Ages ago」起。
    const underlinedNow = () => thumbs.evaluateAll(nodes => nodes.map(node => /text-decoration: underline;?">(?:When was the last time|Ages ago, right)/u.test(node.innerHTML)))
    await until(async () => (await underlinedNow()).filter(Boolean).length >= 2)
    const underlined = await underlinedNow()
    const kinds = await thumbs.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label') ?? ''))
    check(`${label}：原卷划线画到原文页和题目页`, underlined.some((on, i) => on && kinds[i].includes('原文')) && underlined.some((on, i) => on && kinds[i].includes('每题一页')),
      kinds.filter((_, i) => underlined[i]).join('、'))
    const original = await title.innerText()

    const hitBox = async id => stage.locator(`[data-select-element-id="${id}"]`).boundingBox()
    const titleBox = await hitBox('g:title:1')
    const editing = () => page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable)
    // 第一下选中，第二下进文字编辑：点到光标进了可编辑区为止。
    await until(async () => {
      await page.mouse.click(titleBox.x + 30, titleBox.y + titleBox.height / 2)
      return until(editing, 600)
    })
    await page.keyboard.press('End')
    await page.keyboard.type(' ZZQ')
    await page.mouse.click(1420, 885)
    await until(async () => !(await editing()) && (await title.innerText()).includes('ZZQ'))
    check(`${label}：点进文本框改字`, (await title.innerText()).includes('ZZQ'), await title.innerText())
    await page.keyboard.press('Control+z')
    await until(async () => await title.innerText() === original)
    const undone = await title.innerText()
    await page.locator('[data-deck-action="redo"]').click()
    await until(async () => (await title.innerText()).includes('ZZQ'))
    check(`${label}：撤销（Ctrl+Z）、重做（顶栏）`, undone === original && (await title.innerText()).includes('ZZQ'), `${undone} / ${await title.innerText()}`)

    // 窗口变窄（缩放、半屏）再变回来：预览和重新挂载的课件台都是改过的版本，不回到旧稿。
    await page.setViewportSize({ width: 800, height: 900 })
    await page.locator('.deck-preview-page').first().waitFor()
    await until(async () => (await page.locator('.deck-preview').innerText()).includes('ZZQ'))
    const narrowText = await page.locator('.deck-preview').innerText()
    await page.setViewportSize({ width: 1470, height: 801 })
    await title.waitFor()
    await until(async () => (await title.innerText()).includes('ZZQ'))
    check(`${label}：窗口变窄再变宽，改过的字还在`, narrowText.includes('ZZQ') && (await title.innerText()).includes('ZZQ'), await title.innerText())

    // 答案：默认藏起，按「显示答案」出来。
    const questionIndex = await thumbs.evaluateAll(items => items.findIndex(item => /每题一页/u.test(item.getAttribute('aria-label') ?? '')))
    await thumbs.nth(questionIndex).click()
    await stage.locator('.slide-element').first().waitFor()
    const ids = () => stage.locator('.slide-element').evaluateAll(items => items.map(item => item.id.replace(/^eqb-deck-edit-/u, '')))
    const hiddenIds = await ids()
    await page.locator('[data-deck-action="answers"]').click()
    const isAnswerBg = id => id.startsWith('g:answer-bg:')
    const isEvidence = id => id.startsWith('g:hl-ev')
    await until(async () => (await ids()).some(isAnswerBg))
    const shownIds = await ids()
    // 每题一页：原文、题干、选项一直在；依据标色、答案底色、讲解卡是答案的一部分（藏答案时不画）。
    // 讲评真的取到了：没有讲评时没有依据标色、讲解卡和结构页（BUB-725）。
    const card = stage.locator('[id*="g:explain-"]').first()
    check(`${label}：有讲评的卷，课件带上讲评（结构页、依据、讲解）`, kinds.some(kind => kind.includes('结构'))
      && shownIds.some(isEvidence) && (await card.innerText()).length > 30, `${kinds.join('|')} / ${shownIds}`)
    check(`${label}：每题一页有原文、题干、四个选项和依据标色`, [hiddenIds, shownIds].every(list => ['g:excerpt:1', 'g:stem:1', 'g:option:1', 'g:option:4'].every(id => list.includes(id)))
      && !hiddenIds.some(isEvidence) && shownIds.some(isEvidence), `${hiddenIds} / ${shownIds}`)
    check(`${label}：藏起和显示答案`, !hiddenIds.some(isAnswerBg) && shownIds.some(isAnswerBg), `${hiddenIds} / ${shownIds}`)
    // 四张讲解卡占同一个地方：一次只画一张，点「讲 A」就换成 A 的卡和箭头，能选中能改。
    const cardsOf = list => list.filter(id => id.startsWith('g:explain-')).join()
    await page.locator('[data-deck-explain="A"]').click()
    await until(async () => cardsOf(await ids()) === 'g:explain-a:3')
    const withA = await ids()
    if (process.env.SHOTS) await page.waitForTimeout(400).then(() => page.screenshot({ path: path.join(process.env.SHOTS, '课件台讲A.png') }))
    check(`${label}：显示答案时一次只画一张讲解卡，点「讲 A」换到 A`, cardsOf(shownIds) === 'g:explain-d:6' && cardsOf(withA) === 'g:explain-a:3' && withA.includes('g:arrow-a:3')
      && await page.locator('[data-deck-explain="A"]').getAttribute('aria-pressed') === 'true', `${cardsOf(shownIds)} / ${cardsOf(withA)}`)

    // 字改长：下面的内容往下让，不压字；全部撤销后每个框回到原处。量的是画出来的字和色块，不是记下的框。
    const layout = () => stage.locator('.slide-element').evaluateAll(items => items.map(item => {
      const range = document.createRange()
      range.selectNodeContents(item)
      const lines = [...range.getClientRects()].filter(rect => rect.width > 1 && rect.height > 1)
      return { id: item.id.replace(/^eqb-deck-edit-/u, ''), top: lines.length ? Math.min(...lines.map(rect => rect.top)) : item.querySelector('svg')?.getBoundingClientRect().top, textTop: Math.min(...lines.map(rect => rect.top)), textBottom: Math.max(...lines.map(rect => rect.bottom)) }
    }))
    const typeLonger = async (id, words) => {
      const box = await hitBox(id)
      await until(async () => {
        await page.mouse.click(box.x + 40, box.y + 20)
        return until(editing, 600)
      })
      await page.keyboard.press('Control+End')
      await page.keyboard.type(words)
      await page.waitForTimeout(600)
    }
    const at = (list, id) => list.find(item => item.id === id)
    const settled = await layout()
    const flowed = []
    for (const [id, next] of [['g:stem:1', 'g:option:1'], ['g:option:1', 'g:option:3']]) {
      await typeLonger(id, ' and some more words that make this box longer than it was before'.repeat(id === 'g:stem:1' ? 2 : 1))
      await page.mouse.click(1420, 700)
      await until(async () => !(await editing()))
      const now = await layout()
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `改长${id.split(':')[1]}.png`) })
      flowed.push({ id, grew: at(now, id).textBottom - at(settled, id).textBottom, gap: at(now, next).textTop - at(now, id).textBottom, excerpt: at(now, 'g:excerpt:1').top - at(settled, 'g:excerpt:1').top })
      for (let i = 0; i < 12 && await page.locator('[data-deck-action="undo"]').isEnabled() && !(await until(async () => (await layout()).every(item => Math.abs(item.top - at(settled, item.id).top) < 0.6), 400)); i += 1) await page.keyboard.press('Control+z')
      flowed.at(-1).back = (await layout()).every(item => Math.abs(item.top - at(settled, item.id).top) < 0.6)
    }
    check(`${label}：题干、选项改长后，下面的内容往下让、不压字，撤销后回到原处`, flowed.every(item => item.grew > 10 && item.gap > -2 && Math.abs(item.excerpt) < 0.6 && item.back), JSON.stringify(flowed))
    // 题干改长、再改一下选项、再回题干把多的字删掉：中间改过别的框，下面的内容仍回到原处。
    const extra = ' and some more words that make this box longer than it was before'.repeat(2)
    const leave = async () => {
      await page.mouse.click(1420, 700)
      await until(async () => !(await editing()))
    }
    await typeLonger('g:stem:1', extra)
    await leave()
    const pushed = at(await layout(), 'g:option:3').textTop - at(settled, 'g:option:3').textTop
    await typeLonger('g:option:1', '。')
    await leave()
    await typeLonger('g:stem:1', '')
    for (let i = 0; i < extra.length; i += 1) await page.keyboard.press('Backspace')
    const backAgain = await until(async () => (await layout()).every(item => Math.abs(item.top - at(settled, item.id).top) < 0.6), 3000)
    await leave()
    check(`${label}：题干改长、改过选项、再把题干删回去，下面的内容回到原处`, pushed > 10 && backAgain, `推下去 ${pushed}`)
    for (let i = 0; i < 12 && await page.locator('[data-deck-action="undo"]').isEnabled(); i += 1) await page.keyboard.press('Control+z')
    await page.locator('[data-deck-action="answers"]').click()

    // 加一页（空白页），再用 Delete 直接删掉，提示里点「撤销」放回来，再删一次。
    await page.locator('[data-deck-action="add"]').click()
    await page.locator('[data-deck-add="blank"]').click()
    await until(async () => await thumbs.count() === pageCount + 1)
    check(`${label}：加一页`, await thumbs.count() === pageCount + 1)
    // 等「加一页」框关完（关的时候焦点会回到「加一页」按钮），再把焦点放到缩略图上按 Delete。
    await page.getByRole('dialog', { name: '加一页' }).waitFor({ state: 'hidden' })
    await until(async () => await page.locator('[data-deck-action="add"]').evaluate(node => node === document.activeElement) || await page.getByRole('dialog').count() === 0, 2000)
    await page.locator('.deck-thumb[aria-current="true"]').focus()
    await page.keyboard.press('Delete')
    await until(async () => await thumbs.count() === pageCount)
    const afterDelete = await thumbs.count()
    const noConfirm = await page.getByRole('alertdialog').count() === 0
    await page.locator('.eqb-toast-action', { hasText: '撤销' }).click()
    await until(async () => await thumbs.count() === pageCount + 1)
    const afterUndo = await thumbs.count()
    await page.locator('.deck-thumb[aria-current="true"]').focus()
    await page.keyboard.press('Delete')
    await until(async () => await thumbs.count() === pageCount)
    check(`${label}：删一页不确认、可撤销`, noConfirm && afterDelete === pageCount && afterUndo === pageCount + 1 && await thumbs.count() === pageCount,
      `${afterDelete} / ${afterUndo} / ${await thumbs.count()}`)

    // 放映：第一下出答案，第二下翻页，Esc 退出并停在放到的那一页。
    await thumbs.nth(questionIndex).click()
    await page.locator('[data-deck-action="present"]').click()
    const show = page.locator('.deck-show')
    await show.waitFor()
    const inFullscreen = () => page.evaluate(() => document.fullscreenElement?.classList.contains('deck-show') ?? false)
    const fullscreen = await until(inFullscreen, 3000)
    const before = await show.innerText()
    check(`${label}：放映第一步前原文段可见`, await show.getAttribute('data-deck-show-step') === '0' && before.includes('I spread some throws'), before.slice(0, 80))
    // 夹具这题六步：依据 → 答案 → A–D 逐项讲。一步一步点，每步记下画出来的元素。
    const shownAt = async step => {
      await until(async () => await show.getAttribute('data-deck-show-step') === String(step))
      return show.locator('.slide-element').evaluateAll(items => items.map(item => /g:[a-z0-9-]+:\d+$/u.exec(item.id)?.[0]).filter(Boolean))
    }
    const atSteps = [await shownAt(0)]
    for (let step = 1; step <= 6; step += 1) {
      await page.keyboard.press('Space')
      atSteps.push(await shownAt(step))
      if (process.env.SHOTS) await page.waitForTimeout(400).then(() => page.screenshot({ path: path.join(process.env.SHOTS, `放映第${step}步.png`) }))
    }
    const cardsAt = atSteps.map(list => list.filter(id => id.startsWith('g:explain-')).join())
    check(`${label}：放映逐项讲解，讲完一项就收起讲解卡和箭头，答案一直在`, cardsAt.join('|') === '|||g:explain-a:3|g:explain-b:4|g:explain-c:5|g:explain-d:6'
      && atSteps[3].includes('g:arrow-a:3') && !atSteps[4].includes('g:arrow-a:3') && atSteps.slice(2).every(list => list.some(isAnswerBg) && list.some(isEvidence)), JSON.stringify(cardsAt))
    await page.keyboard.press('ArrowLeft')
    const backAt5 = await shownAt(5)
    check(`${label}：放映退回一步，上一项的讲解卡和箭头回来`, backAt5.includes('g:explain-c:5') && !backAt5.includes('g:explain-d:6') && backAt5.sort().join() === atSteps[5].sort().join())
    await page.keyboard.press('Space')
    await shownAt(6)
    const revealed = !atSteps[0].some(isAnswerBg) && !atSteps[1].some(isAnswerBg) && atSteps[2].some(isAnswerBg)
    await show.click()
    await until(async () => await show.getAttribute('data-deck-show-page') === String(questionIndex + 2))
    const next = await show.getAttribute('data-deck-show-page')
    await page.keyboard.press('Escape')
    await until(async () => await show.count() === 0 && await page.evaluate(() => document.fullscreenElement === null))
    check(`${label}：放映先出答案再翻页，Esc 退出`, revealed && next === String(questionIndex + 2) && await show.count() === 0
      && await page.evaluate(() => document.fullscreenElement === null)
      && await page.locator('.deck-thumb[aria-current="true"]').getAttribute('data-page-key') === await thumbs.nth(questionIndex + 1).getAttribute('data-page-key'),
    fullscreen ? '浏览器全屏' : '浏览器没给全屏，页面内全屏')
    if (label === 'chromium') check(`${label}：放映进入浏览器全屏`, fullscreen)
    if (fullscreen) {
      // 浏览器那边退出全屏（老师按了浏览器的退出），放映跟着关。
      // 上一次退出全屏还在过渡时浏览器会拒绝新的全屏请求：没进全屏就关掉重开，最多三次。
      await until(async () => {
        await page.locator('[data-deck-action="present"]').click()
        await show.waitFor()
        if (await until(inFullscreen, 1500)) return true
        await page.keyboard.press('Escape')
        await until(async () => await show.count() === 0)
        return false
      }, 6000)
      await page.evaluate(() => document.exitFullscreen())
      await until(async () => await show.count() === 0)
      check(`${label}：退出浏览器全屏时放映跟着关`, await show.count() === 0)
    }

    // 导出。
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-deck-action="export"]').click()])
    const zip = await JSZip.loadAsync(readFileSync(await download.path()))
    const slides = Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/u.test(name))
    const xml = await Promise.all(slides.map(name => zip.file(name).async('string')))
    const notes = Object.keys(zip.files).filter(name => /^ppt\/notesSlides\/notesSlide\d+\.xml$/u.test(name))
    check(`${label}：导出 PPT（页数、备注、改过的字、点击出现）`, slides.length === pageCount && notes.length === pageCount
      && xml.some(item => item.includes('ZZQ')) && xml.some(item => item.includes('<p:timing>')),
    `${slides.length} 页、${notes.length} 份备注`)

    // 刷新：本机保存的内容还在。
    // 等本机保存写进 IndexedDB（改过的字在里面）再刷新。
    await until(() => page.evaluate(() => new Promise(resolve => {
      const open = indexedDB.open('eqb-deck')
      open.onerror = () => resolve(false)
      open.onsuccess = () => {
        const db = open.result
        if (!db.objectStoreNames.contains('recipes')) { db.close(); resolve(false); return }
        const all = db.transaction('recipes').objectStore('recipes').getAll()
        all.onsuccess = () => { db.close(); resolve(JSON.stringify(all.result).includes('ZZQ')) }
        all.onerror = () => { db.close(); resolve(false) }
      }
    })))
    await page.reload()
    await page.getByRole('button', { name: '接着上次的改' }).click()
    await title.waitFor()
    check(`${label}：刷新后接着上次的改`, (await title.innerText()).includes('ZZQ') && await thumbs.count() === pageCount)

    // BUB-630 自动保存：改完马上刷新不丢；本机一时写不进去，不用再改也会自己补上。
    const savedTitle = () => page.evaluate(() => new Promise(resolve => {
      const open = indexedDB.open('eqb-deck')
      open.onsuccess = () => {
        const all = open.result.transaction('recipes').objectStore('recipes').getAll()
        all.onsuccess = () => { open.result.close(); resolve(all.result[0]?.recipe.title) }
      }
    }))
    const retitle = async text => {
      await page.getByRole('button', { name: /^卷名/ }).click()
      await page.locator('input:focus').fill(text)
      await page.locator('input:focus').press('Enter')
    }
    await retitle('马上刷新')
    await page.reload()
    await page.getByRole('button', { name: '接着上次的改' }).click()
    await page.getByRole('button', { name: '卷名：马上刷新，点击修改' }).waitFor()
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      window.failedPuts = 0
      IDBObjectStore.prototype.put = function (...args) {
        if (window.failedPuts++ < 2) throw new DOMException('full', 'QuotaExceededError')
        return put.apply(this, args)
      }
    })
    await retitle('写不进去')
    await until(() => page.evaluate(() => window.failedPuts > 0))
    const notice = page.locator('.eqb-toast', { hasText: '课件没能保存在这台电脑上' })
    const told = await until(() => notice.isVisible())
    if (process.env.SHOTS) await page.waitForTimeout(400).then(() => page.screenshot({ path: path.join(process.env.SHOTS, '课件没存进本机.png') }))
    const whileFailing = await savedTitle()
    await until(async () => await savedTitle() === '写不进去', 12000)
    check(`${label}：改完马上刷新不丢；一时写不进去会说一声、自己补上`, told && whileFailing === '马上刷新' && await savedTitle() === '写不进去', `${whileFailing} / ${await savedTitle()}`)

    // 一直写不进去时，变窄再变宽、返回再打开，看到的都是最新的；写得进去后自己存上，不用再改。
    const named = text => page.getByRole('button', { name: `卷名：${text}，点击修改` })
    await page.evaluate(() => { window.blocked = true
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args) { if (window.blocked) throw new DOMException('full', 'QuotaExceededError'); return put.apply(this, args) }
    })
    await retitle('还没写进去')
    await until(() => notice.isVisible())
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('.deck-preview-page').first().waitFor()
    await page.setViewportSize({ width: 1470, height: 801 })
    await named('还没写进去').waitFor()
    await page.locator('.topbar-back').click()
    await page.getByRole('button', { name: '做成课件' }).first().waitFor()
    await page.goBack()
    await page.getByRole('button', { name: '接着上次的改' }).click()
    const reopened = await until(() => named('还没写进去').isVisible())
    const blockedTitle = await savedTitle()
    await page.evaluate(() => { window.blocked = false })
    // 重试的间隔会拉长；切回页面时马上再试。
    await until(async () => {
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      return await savedTitle() === '还没写进去'
    }, 12000)
    check(`${label}：写不进去时返回再打开，还是最新的，之后自己存上`, reopened && blockedTitle === '写不进去' && await savedTitle() === '还没写进去', `${reopened} / ${blockedTitle} / ${await savedTitle()}`)
    await context.close()

    // 2) 窄屏只读预览：不下载编辑器。
    const narrow = { external: seen.external, scripts: [], errors: seen.errors }
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const phonePage = await preparePage(phone, 'open', narrow)
    await phonePage.goto(deckUrl)
    await phonePage.locator('.deck-preview-page').first().waitFor()
    check(`${label}：窄屏只读预览，不下载编辑器`, await phonePage.locator('[data-deck-action="export"]').count() === 1 && !loadsEditor(narrow.scripts))
    await phone.close()

    // 3) 首页不下载课件台代码。
    const home = { external: seen.external, scripts: [], errors: seen.errors }
    const homeContext = await browser.newContext({ viewport: { width: 1470, height: 801 } })
    const homePage = await preparePage(homeContext, 'open', home)
    await homePage.goto(`${origin}/`)
    await homePage.waitForLoadState('networkidle')
    check(`${label}：首页不下载课件台代码`, !loadsDeck(home.scripts), home.scripts.filter(item => /deck|openmaic/u.test(item)).join(', '))
    await homeContext.close()

    // 4) 只对 staff：member 开地址是「暂不可用」，整卷页没有入口；owner 有入口。
    for (const role of ['member', 'owner']) {
      const roleSeen = { external: seen.external, scripts: [], errors: seen.errors }
      const roleContext = await browser.newContext({ viewport: { width: 1470, height: 801 } })
      const rolePage = await preparePage(roleContext, role, roleSeen)
      if (role === 'member') {
        await rolePage.goto(deckUrl)
        await rolePage.getByText('暂不可用').waitFor()
        check(`${label}：member 直接开地址是「暂不可用」，不下载课件台代码`, !loadsDeck(roleSeen.scripts))
      }
      await rolePage.goto(`${origin}/?view=paper-browse&paperId=${paperId}&focusGroupId=${groupId}`)
      await rolePage.locator('.paper-browse-group-dock').waitFor({ state: 'attached' })
      // 等题组操作条的按钮画出来（入口和它们同一次渲染），owner 等到入口出现。
      await rolePage.locator('.paper-browse-group-dock button').first().waitFor({ state: 'attached' })
      if (role === 'owner') await rolePage.locator('[data-deck-entry="paper"]').first().waitFor().catch(() => {})
      const entries = await rolePage.locator('[data-deck-entry="paper"]').count()
      check(`${label}：整卷页「做成课件」${role === 'owner' ? '有' : '没有'}`, role === 'owner' ? entries > 0 : entries === 0, `入口 ${entries} 个`)
      await roleContext.close()
    }

    check(`${label}：全程没有站外请求`, seen.external.length === 0, seen.external.slice(0, 5).join(', '))
    check(`${label}：没有页面报错`, seen.errors.length === 0, seen.errors.slice(0, 3).join(' | '))
  } finally {
    await browser.close()
  }
}

try {
  await run(playwright.chromium, { label: 'chromium', launch: { channel: 'chromium' } })
  await run(playwright.webkit, { label: 'webkit', optional: true })
} finally {
  await vite.close()
}
console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
