// 背词页检查共用的台子：vite 出页面，真的单词复习服务端（真词书、临时用户库），接口在浏览器里接过去。
// verify-word-study-pages.mjs 用。
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { build, createServer, preview } from '../../app/node_modules/vite/dist/node/index.js'
import { createVocabularyNotebookStore, ensureVocabularyNotebookShape } from '../../server/vocabulary-notebook/store.mjs'
import { createWordReviewRuntime } from '../../server/word-review/runtime.mjs'

export const { chromium } = createRequire(new URL('../../app/package.json', import.meta.url))('playwright')
const root = path.resolve(import.meta.dirname, '../..')
const DAY = 864e5

/** main：页面的入口代码（JS，不过 JSX）。 */
export async function servePage(name, main) {
  const vite = await createServer({
    root: `${root}/app`, cacheDir: `${root}/app/node_modules/.vite-${name}`, logLevel: 'error',
    server: { port: 0, host: '127.0.0.1', hmr: false, ws: false, watch: { ignored: ['**/*'] } },
    plugins: [{
      name,
      configureServer(server) {
        server.middlewares.use('/check', async (_request, response) => {
          response.setHeader('content-type', 'text/html')
          response.end(await server.transformIndexHtml('/check', '<!doctype html><html lang="zh-CN"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><div id="root"></div><script type="module" src="/check-main.js"></script>'))
        })
      },
      resolveId: id => id === '/check-main.js' ? id : undefined,
      load: id => id === '/check-main.js' ? main : undefined,
    }],
  })
  await vite.listen()
  return { origin: `http://127.0.0.1:${vite.httpServer.address().port}`, close: () => vite.close() }
}

/** 真的正式构建（整个 app），样式和代码按包拆开，先后和开发时不一样。 */
export async function serveBuild(name) {
  const outDir = mkdtempSync(path.join(tmpdir(), `${name}-`))
  await build({ root: `${root}/app`, configFile: `${root}/app/vite.config.ts`, logLevel: 'error', build: { outDir, emptyOutDir: true } })
  const server = await preview({ root: `${root}/app`, configFile: false, logLevel: 'error', build: { outDir }, preview: { port: 0, host: '127.0.0.1' } })
  return { origin: `http://127.0.0.1:${server.httpServer.address().port}`, close: async () => { await server.close(); rmSync(outDir, { recursive: true, force: true }) } }
}

export const studyPageMain = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import '/src/index.css'
import '/src/App.css'
import { AuthGate } from '/src/auth/AuthGate.tsx'
import { WordReviewPage } from '/src/features/word-review/WordReviewPage.tsx'
const h = React.createElement
function View() {
  const [view, setView] = React.useState(new URLSearchParams(location.search).get('page') ?? 'review')
  window.__go = setView
  const nav = { user: { username: '同学' }, onLogout() {}, onOpenMySpace() {}, onOpenDictionary() {} }
  return view === 'review' ? h(WordReviewPage, { shellNav: nav, onBack() { setView('home') } }) : h('main', { id: 'home' }, '别的页')
}
createRoot(document.getElementById('root')).render(h(AuthGate, null, h(View)))`

/** 一个学生：自己的临时库 + 真的复习服务端。时间可以拨。 */
export function createStudent({ wordBooks, glossOf } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'word-study-'))
  const file = path.join(dir, 'user.sqlite')
  const openUserDatabase = ({ readOnly = false } = {}) => new DatabaseSync(file, { readOnly })
  const db = openUserDatabase()
  ensureVocabularyNotebookShape(db)
  const notebook = createVocabularyNotebookStore(db)
  let offset = 0
  let seq = 0
  const now = () => new Date(Date.now() + offset)
  const runtime = createWordReviewRuntime({ openUserDatabase, now, ...(wordBooks && { wordBooks }), ...(glossOf && { glossOf, glossesReady: () => true }) })
  runtime.summary('u1')
  const zone = { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
  const answer = (card, rating, extra = {}) => runtime.answer('u1', { answers: [{
    clientMutationId: `seed-${seq += 1}`, cardId: card.cardId ?? undefined, senseKey: card.senseKey, rating, reviewedAt: now().toISOString(), durationMs: 6000, ...extra,
  }] })
  return {
    db, notebook, runtime, zone, answer,
    daysAgo(days) { offset = -days * DAY },
    session: (options = {}) => runtime.session('u1', { ...zone, ...options }),
    /** 从 days 天前起每天照做，答对率 right；最近 skip 天没来。 */
    study(days, { skip = 0, right = 0.85 } = {}) {
      for (let ago = days; ago > skip; ago -= 1) {
        offset = -ago * DAY
        const today = runtime.session('u1', zone)
        for (const card of [...today.reviews, ...today.newWords]) answer(card, (seq * 37 % 100) / 100 < right ? 'good' : 'again')
      }
      offset = 0
    },
    /** 句子每个词不一样，挖空以后才认得出是谁。 */
    collect(word, { sentence = `The ${word} is near the ${[...word].reverse().join('')}.`, gloss = `${word} 的意思` } = {}) {
      const at = sentence.indexOf(word)
      notebook.addOccurrence('u1', {
        clientMutationId: `add-${seq += 1}`, digest: `d${seq}`, paperId: 'p1', sourceRevision: 'r1', paperTitle: '2024 新课标 I 卷', groupId: 'g1', groupLabel: '阅读 A', groupOrder: 1,
        anchor: { source: 'paper', groupId: 'g1', blockKind: 'paragraph', blockId: `b${seq}`, paragraphId: `b${seq}`, sentence: 1, sentenceStart: 0, start: at, end: at + word.length, blockHash: 'h' },
        sentenceText: sentence, sentenceDigest: `s${seq}`, surface: word, senseId: 's1', senseSource: 'x', glossZh: gloss,
        word: { wordKey: `x:${word}`, entryId: `x:${word}`, kind: 'word', headword: word, pronunciations: [] },
      })
    },
    logs: () => db.prepare('SELECT count(*) AS n FROM word_review_log').get().n,
    close() { db.close(); rmSync(dir, { recursive: true, force: true }) },
  }
}

/** 把一个学生接到一个浏览器环境里。state.mode：ok、offline（断网）、broken（服务器出错）。 */
export async function connect(browser, student, { edit = session => session, ...options } = {}) {
  const context = await browser.newContext({ deviceScaleFactor: 2, ...options })
  /** cards：给过页面的卡，按词头找。 */
  const state = { mode: 'ok', user: 'u1', posts: [], pageErrors: [], cards: new Map() }
  await context.route('**/api/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/api/auth/me') {
      return route.fulfill({ json: { authRequired: true, user: { id: state.user, username: '同学', role: 'member', accountKind: 'human', capabilities: [] } } })
    }
    if (state.mode === 'offline') return route.abort('internetdisconnected')
    if (request.method() !== 'GET' && state.mode === 'broken') return route.fulfill({ status: 500, json: { error: 'x' } })
    const body = request.method() === 'GET' ? null : request.postDataJSON()
    if (body) state.posts.push({ pathname: url.pathname, body })
    // 待发箱带着记录是谁的：登录的人换了，服务器不收（和真的路由一样）。
    const owner = request.headers()['x-eqb-owner']
    if (body && owner && owner !== state.user) return route.fulfill({ status: 409, json: { code: 'study_owner_changed' } })
    if (state.slowMs) await new Promise(resolve => setTimeout(resolve, state.slowMs))
    try {
      switch (url.pathname) {
        case '/api/word-review/session': {
          const session = edit(student.runtime.session(state.user, { ...student.zone, more: url.searchParams.get('more') === '1' }))
          for (const card of [...session.reviews, ...session.newWords]) state.cards.set(card.headword, card)
          return await route.fulfill({ json: session })
        }
        case '/api/word-review/summary': return await route.fulfill({ json: student.runtime.summary(state.user, student.zone) })
        case '/api/word-review/answers': return await route.fulfill({ json: student.runtime.answer(state.user, body) })
        case '/api/word-review/undo': return await route.fulfill({ json: student.runtime.undo(state.user, body) })
        case '/api/word-review/prefs': return await route.fulfill({ json: student.runtime.savePrefs(state.user, body) })
      }
    } catch (error) {
      return route.fulfill({ status: error.status ?? 500, json: { code: error.code, error: error.message } })
    }
    return route.fulfill({ json: {} })
  })
  async function open() {
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    page.on('pageerror', error => state.pageErrors.push(error.message))
    return page
  }
  return { context, state, open }
}

/** 现在这一屏在问什么：问法、是哪张卡、对的是第几个选项。看不出来就报错（说明页面没把题说清）。 */
export async function readTask(page, cards) {
  const screen = await page.evaluate(() => {
    const card = document.querySelector('.eqb-review-card')
    return {
      face: card?.dataset.face ?? (document.querySelector('.word-study-listen') ? 'listen' : null),
      head: document.querySelector('.word-study-body h1')?.textContent ?? null,
      image: document.querySelector('.eqb-review-card img')?.getAttribute('src') ?? null,
      // 空后面印着的词尾（inspired 的 ed）不算句子剩下的字。
      sentence: (node => { const copy = node?.cloneNode(true); copy?.querySelectorAll('.eqb-review-card-ending').forEach(ending => ending.remove()); return copy?.textContent ?? null })(card?.querySelector('.eqb-review-card-sentence')),
      ending: card?.querySelector('.eqb-review-card-ending')?.textContent ?? '',
      options: [...document.querySelectorAll('.eqb-choice')].map(node => node.children[1].textContent),
      title: document.querySelector('.topbar-page-title')?.textContent ?? '',
      progress: document.querySelector('.word-study-body')?.getAttribute('aria-label') ?? '',
    }
  })
  const all = [...cards.values()]
  const { options } = screen
  if (!options.length) return { ...screen, ask: screen.face === 'front' ? 'self' : 'answer', card: cards.get(screen.head) }
  if (screen.face === 'front') {
    const card = cards.get(screen.head)
    return { ...screen, ask: 'choice', card, right: options.indexOf(card.gloss) }
  }
  if (screen.face === 'listen') {
    const card = all.find(item => item.choices && item.choices.every(choice => options.includes(choice.text)))
    return { ...screen, ask: 'listen', card, right: options.indexOf(card.gloss) }
  }
  // 图可能是取好放在内存里的，认不出地址：按挖空后剩下的字认。
  const letters = text => text.toLowerCase().replace(/[^\p{L}]/gu, '')
  const left = (text, words) => letters(words.reduce((rest, word) => rest.replaceAll(new RegExp(`(?<![\\p{L}])${word}(?![\\p{L}])`, 'giu'), ''), text))
  const card = all.find(item => {
    if (!options.includes(item.headword)) return false
    if (screen.image) return Boolean(item.altImage?.en) && letters(screen.sentence) === left(item.altImage.en, [item.altImage.en.slice(item.altImage.target.start, item.altImage.target.end), item.headword])
    const { en, target } = item.example
    return letters(screen.sentence) === left(en, [en.slice(target.start, target.end), item.headword])
  })
  return { ...screen, ask: screen.image ? 'fill' : 'cloze', card, right: options.indexOf(card.headword) }
}

const wait = (page, before) => page.waitForFunction(text => document.querySelector('.word-study-body')?.innerText !== text || !document.querySelector('.word-study-bar'), before)
const bodyText = page => page.evaluate(() => document.querySelector('.word-study-body')?.innerText ?? '')

/** 答一步：对、错都走完到下一张为止。返回这一步问的是什么。 */
export async function answerTask(page, cards, { right = true, known = false } = {}) {
  const task = await readTask(page, cards)
  const before = await bodyText(page)
  const press = name => page.getByRole('button', { name }).click()
  if (task.ask === 'answer') await press(/下一个词|小测这/)
  else if (task.ask === 'self') {
    await press('看意思')
    if (task.progress.startsWith('新词')) await press('下一个词')
    else await press(right ? /记得/ : /忘了/)
  } else {
    await page.locator('.eqb-choice').nth(right ? task.right : (task.right + 1) % task.options.length).click()
    if (task.progress.startsWith('新词')) await press(right ? known ? '早就认识' : '学一下' : '学这个词')
    else if (!right) await press('下一个')
  }
  await wait(page, before)
  // 下一张画好、上一张那 0.6 秒过去。
  await page.waitForFunction(() => !document.querySelector('.word-study-next'))
  return task
}
