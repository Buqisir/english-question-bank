// 背词页检查共用的台子：vite 出页面，真的单词复习服务端（真词书、临时用户库），接口在浏览器里接过去。
// verify-word-study-pages.mjs 和 verify-study-outbox-pages.mjs 用。
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from '../../app/node_modules/vite/dist/node/index.js'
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

export const studyPageMain = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import '/src/index.css'
import '/src/App.css'
import { AuthGate } from '/src/auth/AuthGate.tsx'
import { WordReviewPage } from '/src/features/word-review/WordReviewPage.tsx'
const h = React.createElement
function View() {
  const [view, setView] = React.useState('review')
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
    collect(word, { sentence = `The ${word} thing is here.`, gloss = `${word} 的意思` } = {}) {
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
  const state = { mode: 'ok', user: 'u1', posts: [], pageErrors: [] }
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
    try {
      switch (url.pathname) {
        case '/api/word-review/session': return await route.fulfill({ json: edit(student.runtime.session(state.user, { ...student.zone, more: url.searchParams.get('more') === '1' })) })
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
  return { context, state }
}
