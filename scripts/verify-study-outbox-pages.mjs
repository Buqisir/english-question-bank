// 学习记录待发箱在页面上的样子（BUB-654，Chromium，假接口 + 真的单词复习服务端）：
// 单词复习和今日听力断网照做、到别的页联网也会补发、没传上的卡不再出现、两个标签页同时补发只记一次、换账号不串。
// 带一个目录参数时另存截图（电脑和手机）：node scripts/verify-study-outbox-pages.mjs <目录>
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { createVocabularyNotebookStore, ensureVocabularyNotebookShape } from '../server/vocabulary-notebook/store.mjs'
import { createWordReviewRuntime } from '../server/word-review/runtime.mjs'

const { chromium } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')
const root = path.resolve(import.meta.dirname, '..')
const shots = process.argv[2]
if (shots) mkdirSync(shots, { recursive: true })
const temporary = mkdtempSync(path.join(tmpdir(), 'study-outbox-pages-'))
const WORDS = ['admire', 'gather', 'vivid', 'steady']

const main = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import '/src/index.css'
import '/src/App.css'
import { AuthGate } from '/src/auth/AuthGate.tsx'
import { WordReviewPage } from '/src/features/word-review/WordReviewPage.tsx'
import { ListeningTodayPage } from '/src/features/listening-today/ListeningTodayPage.tsx'
const h = React.createElement
function View() {
  const [view, setView] = React.useState(new URLSearchParams(location.search).get('page'))
  window.__go = setView
  if (view === 'review') return h(WordReviewPage, { onBack() { setView('home') } })
  if (view === 'today') return h(ListeningTodayPage, { userId: 'u1', shellNav: {}, onBack() {}, onBrowse() {} })
  return h('main', { id: 'home' }, '别的页')
}
createRoot(document.getElementById('root')).render(h(AuthGate, null, h(View)))`

const vite = await createServer({
  root: `${root}/app`, cacheDir: `${root}/app/node_modules/.vite-study-outbox-pages`, logLevel: 'error',
  server: { port: 0, host: '127.0.0.1', hmr: false, ws: false, watch: { ignored: ['**/*'] } },
  plugins: [{
    name: 'study-outbox-pages',
    configureServer(server) {
      server.middlewares.use('/check', async (_request, response) => {
        response.setHeader('content-type', 'text/html')
        response.end(await server.transformIndexHtml('/check', '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="/check-main.js"></script>'))
      })
    },
    resolveId: id => id === '/check-main.js' ? id : undefined,
    load: id => id === '/check-main.js' ? main : undefined,
  }],
})

const material = { segmentId: 'listening-text-1', sentences: [{ id: 's1', en: 'Hello there my friend.', text: 'Hello there my friend.', speaker: 'W', passes: [{ start: 4, end: 26 }] }] }
const entry = { availability: 'ready', id: 'e1', source: { paperId: 'p1', groupId: 'g', questionId: 'q1' }, paperTitle: '2024 新课标 I 卷',
  publication: { sourceAssetVersion: 1, publicationDigest: 'd' }, question: { questionId: 'q1', questionNo: 1, stem: 'x', options: [] },
  transcript: 'Hello there.', audio: { segmentId: 'listening-text-1', startSeconds: 2, endSeconds: 30, url: '/rec/x.mp3' }, material }
const listeningCard = id => ({ id, sentence: 'Hello', label: '2024 新课标 I 卷 · 第 1 段', isNew: false,
  anchor: { paperId: 'p1', groupId: 'g', questionId: 'q1', segmentId: 'listening-text-1', sentenceId: 's1' },
  next: { again: { unit: 'day', value: 1 }, good: { unit: 'day', value: 3 } } })

/** 一个服务器（一份用户库）+ 一个浏览器环境。 */
async function world(browser, name, { viewport = { width: 1470, height: 801 } } = {}) {
  const file = path.join(temporary, `${name}.sqlite`)
  const openUserDatabase = ({ readOnly = false } = {}) => new DatabaseSync(file, { readOnly })
  const db = openUserDatabase()
  ensureVocabularyNotebookShape(db)
  const notebook = createVocabularyNotebookStore(db)
  WORDS.forEach((word, index) => notebook.addOccurrence('u1', {
    clientMutationId: `add-${index}`, digest: `d${index}`, paperId: 'p1', sourceRevision: 'r1', paperTitle: '2024 新课标 I 卷', groupId: 'g1', groupLabel: '阅读 A', groupOrder: 1,
    anchor: { source: 'paper', groupId: 'g1', blockKind: 'paragraph', blockId: `b${index}`, paragraphId: `b${index}`, sentence: 1, sentenceStart: 0, start: 4, end: 4 + word.length, blockHash: 'h' },
    sentenceText: `The ${word} thing is here.`, sentenceDigest: `s${index}`, surface: word, senseId: 's1', senseSource: 'x', glossZh: `释义${index + 1}`,
    word: { wordKey: `w:${word}`, entryId: `w:${word}`, kind: 'word', headword: word, pronunciations: [] },
  }))
  const runtime = createWordReviewRuntime({ openUserDatabase })
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, hasTouch: viewport.width < 600, isMobile: viewport.width < 600 })
  const state = { mode: 'ok', user: 'u1', posts: [], pageErrors: [] }
  await context.route('**/rec/**', route => route.fulfill({ status: 404, body: '' }))
  await context.route('**/api/**', async route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    if (pathname === '/api/auth/me') {
      return route.fulfill({ json: { authRequired: true, user: { id: state.user, username: state.user, role: 'member', accountKind: 'human', capabilities: [] } } })
    }
    if (state.mode === 'offline') return route.abort('internetdisconnected')
    if (request.method() === 'POST' && state.mode === 'broken') return route.fulfill({ status: 500, json: { error: 'x' } })
    if (request.method() === 'POST') {
      const body = request.postDataJSON()
      const owner = request.headers()['x-eqb-owner']
      state.posts.push({ pathname, body, owner })
      if (owner !== state.user) return route.fulfill({ status: 409, json: { code: 'study_owner_changed' } })
      if (pathname === '/api/word-review/answers') {
        // 慢一点，两个标签页才真的撞上。
        await new Promise(resolve => setTimeout(resolve, 150))
        const known = body.answers.filter(({ cardId }) => !cardId.startsWith('listen-'))
        return route.fulfill({ json: known.length ? runtime.answer(state.user, { answers: known }) : { results: body.answers.map(({ clientMutationId }) => ({ clientMutationId, status: 'saved' })) } })
      }
      if (pathname === '/api/listening-dictation-results') return route.fulfill({ json: { id: 'd1', cause: { id: 'sound', label: '没听出来', hint: '认识，但没听出来' } } })
      return route.fulfill({ json: { added: 1, available: true } })
    }
    if (pathname === '/api/word-review/queue') return route.fulfill({ json: runtime.queue(state.user, {}) })
    if (pathname === '/api/listening-today') {
      return route.fulfill({ json: { dayKey: 'd', weakest: null, total: 1, remaining: 1, items: [{ kind: 'dictation', done: false, target: 2, doneCount: 0, cards: [listeningCard('listen-1'), listeningCard('listen-2')] }] } })
    }
    if (pathname.endsWith('/material')) return route.fulfill({ json: { entries: [entry] } })
    return route.fulfill({ json: {} })
  })
  async function open(view) {
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
    page.on('pageerror', error => state.pageErrors.push(error.message))
    await page.goto(`${origin}/check?page=${view}`)
    return page
  }
  const logs = () => db.prepare('SELECT count(*) AS n FROM word_review_log').get().n
  return { state, context, open, logs }
}

const pendingKeys = page => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('eqb.study-outbox.v1|')).length)
const allSent = page => page.waitForFunction(() => !Object.keys(localStorage).some(key => key.startsWith('eqb.study-outbox.v1|')))
const reconnect = page => page.evaluate(() => window.dispatchEvent(new Event('online')))
// 离开要等「别的页」真的画出来：紧接着再进来，React 偶尔把两次切换并成一次（实测约九千次里有一次），原来那页就没卸下。
async function go(page, view) {
  await page.evaluate(value => window.__go(value), view)
  if (view === 'home') await page.locator('#home').waitFor()
}
const shot = (page, name) => shots ? page.screenshot({ path: `${shots}/${name}.png` }) : null
const unsentLine = (page, count) => page.getByText(`还有 ${count} 条学习记录没传上，联网后自动补传`).waitFor()
async function rateWord(page, rating = '记得') {
  await page.getByRole('button', { name: /翻|看|答案/ }).first().click()
  await page.getByRole('button', { name: new RegExp(rating) }).first().click()
}

async function wordReviewOffline(browser) {
  const { state, open, logs, context } = await world(browser, 'review')
  const page = await open('review')
  await page.getByRole('button', { name: /翻|看|答案/ }).first().waitFor()
  state.mode = 'offline'
  await rateWord(page)
  await rateWord(page, '忘了')
  assert.equal(await pendingKeys(page), 2)
  // 没答完就离开，再进来：记得的那张不再出现，忘了的还出。
  await go(page, 'home')
  state.mode = 'broken'
  await go(page, 'review')
  for (let left = WORDS.length - 1; left > 0; left -= 1) {
    await page.getByText(`还剩 ${left} 张`).waitFor()
    await rateWord(page)
  }
  await unsentLine(page, WORDS.length + 1)
  await page.waitForTimeout(300)
  await shot(page, '单词复习-做完没传上')
  assert.equal(logs(), 0)
  // 到别的页才联网：照样补发，不用回复习页。
  await go(page, 'home')
  state.mode = 'ok'
  await reconnect(page)
  await allSent(page)
  assert.equal(logs(), WORDS.length + 1)
  assert.deepEqual(state.pageErrors, [])
  await context.close()
}

/** 「忘了」的卡这一轮末尾再出，直到「记得」；每次作答都记；做完再进来是空页。 */
async function forgottenComesBack(browser, viewport, label) {
  const { state, open, logs, context } = await world(browser, `again-${label}`, { viewport })
  const page = await open('review')
  const sentence = () => page.locator('.eqb-review-card-sentence').innerText()
  await page.getByText(`还剩 ${WORDS.length} 张`).waitFor()
  const [first, second] = [await sentence(), (await rateWord(page, '忘了'), await sentence())]
  assert.notEqual(first, second, '不是马上再出，先答别的')
  for (let i = 1; i < WORDS.length; i += 1) {
    assert.equal(await page.getByText('刚才忘了，再看一次').count(), 0)
    await rateWord(page)
  }
  for (let i = 0; i < 2; i += 1) {
    await page.getByText('还剩 1 张').waitFor()
    await page.getByText('刚才忘了，再看一次').waitFor()
    assert.equal(await sentence(), first)
    if (i === 0) {
      await shot(page, `单词复习-${label}-忘了的再出`)
      await rateWord(page, '忘了')
      // 只剩这一张时接着再出，也要先盖上背面。
      await page.getByRole('button', { name: /看释义/ }).waitFor()
    }
  }
  await rateWord(page)
  await page.getByText(`今天的 ${WORDS.length} 张复习完了`).waitFor()
  assert.deepEqual(await page.locator('.word-review-done-stats dd').allInnerTexts(), [String(WORDS.length - 1), '1'])
  await allSent(page)
  assert.equal(logs(), WORDS.length + 2)
  await page.waitForTimeout(1500)
  await shot(page, `单词复习-${label}-做完`)
  await go(page, 'home')
  await go(page, 'review')
  await page.getByText('今天没有要复习的词').waitFor()
  await page.waitForTimeout(1500)
  await shot(page, `单词复习-${label}-空页`)
  assert.deepEqual(state.pageErrors, [])
  await context.close()
}

async function listeningTodayOffline(browser, viewport, label) {
  const { state, open, context } = await world(browser, `today-${label}`, { viewport })
  const page = await open('today')
  await page.getByRole('button', { name: /听写/ }).first().click()
  await page.locator('section.dictation').locator('textarea,input:not([type=checkbox]):not([type=radio])').first().fill('Hello there my')
  state.mode = 'offline'
  await page.getByRole('button', { name: '对照原句' }).click()
  await page.getByText('还没传上，联网后自动补传').first().waitFor()
  await shot(page, `今日听力-${label}-断网对照`)
  await page.getByRole('button', { name: /^记得/ }).click()
  await page.getByText('第 2 / 2 句').waitFor()
  assert.equal(await pendingKeys(page), 2)
  assert.equal(state.posts.length, 0)
  // 离开再进来（接口好了、作答还没传上）：答过的那句不再出。
  await go(page, 'home')
  state.mode = 'broken'
  await go(page, 'today')
  await page.getByText('2 句，还剩 1 句').waitFor()
  await unsentLine(page, 2)
  await shot(page, `今日听力-${label}-再进来`)
  state.mode = 'ok'
  await reconnect(page)
  await allSent(page)
  assert.deepEqual(state.posts.map(({ pathname }) => pathname).sort(),
    ['/api/listening-dictation-results', '/api/listening-today/dictation-cards', '/api/word-review/answers'])
  assert.deepEqual(state.pageErrors, [])
  await context.close()
}

async function twoTabs(browser) {
  const { state, open, logs, context } = await world(browser, 'tabs')
  const first = await open('review')
  const second = await open('home')
  await first.getByRole('button', { name: /翻|看|答案/ }).first().waitFor()
  state.mode = 'offline'
  await rateWord(first, '忘了')
  for (let i = 0; i < WORDS.length; i += 1) await rateWord(first)
  await unsentLine(first, WORDS.length + 1)
  state.mode = 'ok'
  await Promise.all([reconnect(first), reconnect(second)])
  await allSent(first)
  await first.waitForTimeout(400)
  const sent = state.posts.flatMap(({ body }) => body.answers.map(({ clientMutationId }) => clientMutationId))
  assert.equal(new Set(sent).size, WORDS.length + 1)
  // 不查只发一次：机器很忙时另一页晚一点才看到本机已删，会再发一遍。
  assert.equal(logs(), WORDS.length + 1, '每条只记一次')
  assert.equal(await first.getByText('没传上').count(), 0, '另一个标签页发完，这一页的提示也收起来')
  await context.close()
}

async function accountSwitch(browser) {
  const { state, open, logs, context } = await world(browser, 'accounts')
  const page = await open('review')
  await page.getByRole('button', { name: /翻|看|答案/ }).first().waitFor()
  state.mode = 'offline'
  await rateWord(page)
  await page.waitForTimeout(200)
  assert.equal(await pendingKeys(page), 1)
  // 别的标签页换了人，这一页还不知道：服务器拒收，留着。
  state.mode = 'ok'
  state.user = 'u2'
  const refused = page.waitForResponse(response => response.url().endsWith('/answers') && response.status() === 409)
  await reconnect(page)
  await refused
  assert.equal(await pendingKeys(page), 1)
  // 这一页刷新后是新的人：上一个人的不发。
  const before = state.posts.length
  await page.reload()
  await page.waitForTimeout(500)
  await reconnect(page)
  await page.waitForTimeout(300)
  assert.equal(state.posts.length, before)
  assert.equal(await page.getByText('没传上').count(), 0)
  // 原来的人再登录：补发，记在自己名下。
  state.user = 'u1'
  await page.reload()
  await allSent(page)
  assert.equal(logs(), 1)
  await context.close()
}

let browser
let origin
let failed = false
try {
  await vite.listen()
  origin = `http://127.0.0.1:${vite.httpServer.address().port}`
  browser = await chromium.launch({ channel: 'chromium' })
  // 先开一页让 Vite 把模块转好，后面几项同时跑才不互相等。
  const warm = await world(browser, 'warm')
  await (await warm.open('review')).getByRole('button', { name: /翻|看|答案/ }).first().waitFor()
  await (await warm.open('today')).getByRole('button', { name: /听写/ }).first().waitFor()
  await warm.context.close()
  const runs = { wordReviewOffline, twoTabs, accountSwitch,
    again: value => forgottenComesBack(value, { width: 1470, height: 801 }, '电脑'),
    againPhone: value => forgottenComesBack(value, { width: 390, height: 844 }, '手机'),
    today: value => listeningTodayOffline(value, { width: 1470, height: 801 }, '电脑'),
    todayPhone: value => listeningTodayOffline(value, { width: 390, height: 844 }, '手机') }
  const results = await Promise.allSettled(Object.values(runs).map(run => run(browser)))
  // 红了时把还开着的页面上的字打出来（过了的已经关掉）。
  for (const page of browser.contexts().flatMap(context => context.pages())) {
    console.error(`还开着：${page.url()}\n${await page.locator('body').innerText({ timeout: 2000 }).catch(error => String(error))}`)
  }
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') return
    failed = true
    console.error(`FAIL ${Object.keys(runs)[index]}`, result.reason)
  })
  if (!failed) console.log('study outbox page checks passed')
} finally {
  await browser?.close()
  await vite.close()
  rmSync(temporary, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
