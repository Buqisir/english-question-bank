#!/usr/bin/env node
// BUB-630 字帖自动保存，真浏览器、真页面、真关网页；字帖接口是假的（同一个网址上，按服务器的规矩认版本号和防重编号）。
// BASELINE_REF=<提交> 用那一版的前端跑，旧代码应当红。SHOTS=<目录> 顺手存「别处改过」的电脑、手机截图。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { createCopybookBlock, defaultCopybookRecipe } from '../shared/copybook/copybookRecipe.mjs'

const root = path.resolve(import.meta.dirname, '..')
const baseline = process.env.BASELINE_REF, shots = process.env.SHOTS
const old = new Map()
for (const file of baseline ? ['services/copybook.ts', 'services/copybookShelf.ts', 'services/createOnce.ts', 'services/copybookSaver.ts',
  'services/copybookLocalCopies.ts', 'features/shared/autosave.ts', 'features/copybook/CopybookEditorPage.tsx', 'features/ops-review/OpsReviewPage.tsx', 'features/my-space/CopybookShelfPage.tsx'] : []) {
  try { old.set(path.join(root, 'app/src', file), execFileSync('git', ['show', `${baseline}:app/src/${file}`], { cwd: root, encoding: 'utf8', stdio: 'pipe' })) } catch { /* 那一版还没有这个文件。 */ }
}
const tests = new Map()
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

async function api(req, res) {
  const state = tests.get(/\bt=(\d+)/.exec(req.headers.cookie ?? '')?.[1]), down = state?.down
  const user = /\bu=(\w+)/.exec(req.headers.cookie ?? '')?.[1] ?? 'u1'
  const url = req.originalUrl.split('?')[0], method = req.method
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const json = (value, status = 200) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)) }
  if (url === '/api/auth/me') return json({ authRequired: true, user: { id: user, username: user, role: 'owner', accountKind: 'human' } })
  if (!url.startsWith('/api/workshop/documents')) return json({ students: [], papers: [], items: [] })
  const id = url.split('/')[4]
  if (method === 'GET') {
    if (!id) return json({ documents: [...state.docs.values()].map(({ recipe: _, ...item }) => item) })
    const document = state.docs.get(id)
    return document ? json({ document }) : json({ error: '没有', code: 'x' }, 404)
  }
  if (method === 'DELETE') { state.docs.delete(id); return json({}) }
  const body = JSON.parse(Buffer.concat(chunks)), requestId = req.headers['idempotency-key']
  const fate = state.fates.shift() ?? 'ok'
  await wait(state.latency)
  // 断网时关掉的窗口发的，不管多晚到，都算没发出去。
  if (down || state.gone.has(/[?&]v=(\d+)/.exec(req.headers.referer ?? '')?.[1])) return req.socket.destroy()
  if (state.expired) return json({ error: '登录过期', code: 'x' }, 401)
  if (method === 'POST') {
    const owner = req.headers['x-eqb-owner']
    if (owner && owner !== user) return json({ error: '换人了', code: 'workshop_owner_changed' }, 409)
    const before = requestId && state.requests.get(requestId)
    const document = before ? state.docs.get(before) : state.add(body, user)
    if (requestId) state.requests.set(requestId, document.id)
    state.log.push(`POST ${body.title}${before ? '（同一份）' : ''}`)
    return fate === 'lost' ? req.socket.destroy() : json({ document, ...(before && { replayed: true }) })
  }
  const document = state.docs.get(id)
  if (!document) return json({ error: '没有', code: 'x' }, 404)
  if (body.baseRevision !== document.revision) { state.log.push(`409 ${body.title}`); return json({ error: '改过', code: 'workshop_document_conflict', document }, 409) }
  Object.assign(document, { title: body.title, recipe: body.recipe, revision: document.revision + 1 })
  state.log.push(`PUT ${body.title}`)
  return fate === 'lost' ? req.socket.destroy() : json({ document })
}

const page = '/copybook-autosave-test'
// 自己的依赖缓存：几个页面检查同时跑、共用一份时会互相作废，页面打不开。
const cacheDir = mkdtempSync(path.join(tmpdir(), 'eqb-copybook-autosave-'))
const server = await createServer({ root: path.join(root, 'app'), cacheDir, logLevel: 'error', server: { port: 0, host: '127.0.0.1' }, plugins: [{
  name: 'copybook-autosave-test', enforce: 'pre', load: id => old.get(id),
  configureServer(vite) {
    vite.middlewares.use((req, res, next) => { if (req.url.startsWith('/api/')) void api(req, res); else next() })
    vite.middlewares.use(page, async (req, res, next) => {
      if (req.url.includes('html-proxy')) return next()
      res.setHeader('content-type', 'text/html')
      res.end(await vite.transformIndexHtml(page, `<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module">
        import React from 'react'; import { createRoot } from 'react-dom/client'; import '/src/index.css'; import '/src/App.css';
        import { CopybookEditorPage } from '/src/features/copybook/CopybookEditorPage.tsx';
        import { CopybookShelfPage } from '/src/features/my-space/CopybookShelfPage.tsx';
        import * as local from '/src/services/copybookLocalCopies.ts';
        import { AuthGate } from '/src/auth/AuthGate.tsx';
        import { OpsReviewPage } from '/src/features/ops-review/OpsReviewPage.tsx';
        const h = React.createElement, noop = () => {}, query = new URLSearchParams(location.search);
        window.signOut = async () => { await local.finishCopybookSaves(); local.signOutCopybooks() };
        // 和真的 App 一样：换人时整个重挂，layout effect 里才说现在是谁。
        function Gate() {
          const [user, setUser] = React.useState(query.get('user') || 'u1');
          window.switchUser = setUser;
          return h(Session, { key: user, user });
        }
        function Session({ user }) {
          React.useLayoutEffect(() => { local.setCopybookUser(user) }, [user]);
          return h(App);
        }
        function App() {
          const [view, setView] = React.useState({ page: query.get('page') || 'editor', id: query.get('id') });
          const go = next => { setView(next); history.replaceState(null, '', location.pathname + '?' + new URLSearchParams({ page: next.page, ...(next.id && { id: next.id }), user: query.get('user') || 'u1' })) };
          window.go = go;
          const shellNav = { user: null, onLogout() {} };
          return view.page === 'editor'
            ? h(CopybookEditorPage, { documentId: view.id, shellNav, onBack: () => go({ page: 'shelf' }), onDocumentCreated: id => go({ page: 'editor', id }) })
            : h(CopybookShelfPage, { shellNav, onBack: noop, onOpenHome: noop, onOpenCopybook: id => go({ page: 'editor', id }), onNewCopybook: () => go({ page: 'editor', id: null }) });
        }
        createRoot(document.getElementById('root')).render(h(React.StrictMode, null, query.get('page') === 'review' ? h(AuthGate, null, h(OpsReviewPage)) : h(Gate)));
      </script>`))
    })
  },
}] })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({ headless: true, channel: 'chromium' })

const recipeOf = (title, text = 'Practice makes perfect.') => ({ ...defaultCopybookRecipe(), title, blocks: [createCopybookBlock('b1', { text })] })
let count = 0, views = 0
async function setup(options = {}) {
  const key = String(++count)
  const state = { docs: new Map(), requests: new Map(), fates: [], latency: 60, log: [], gone: new Set(),
    add(body, user = 'u1') {
      const id = `doc-${state.docs.size + 1}`
      state.docs.set(id, { id, tool: 'copybook', title: body.title, recipe: body.recipe, revision: 1, updatedAt: '2026-12-23T00:00:00.000Z', user })
      return state.docs.get(id)
    } }
  tests.set(key, state)
  const context = await browser.newContext({ viewport: { width: 1470, height: 801 }, ...options })
  await context.addCookies([{ name: 't', value: key, url: origin }])
  const errors = []
  const t = { state, context, errors, view: null,
    async open(params, timeout = 20_000) {
      t.view = await context.newPage()
      t.view.setDefaultTimeout(timeout); t.view.setDefaultNavigationTimeout(60_000) // 机器忙时开一页要十几秒
      t.view.on('pageerror', error => errors.push(error.message))
      await t.view.goto(`${origin}${page}?${new URLSearchParams({ ...params, v: ++views })}`)
      return t.view
    },
    /** 断网。模拟的断网拦不全关网页时发的请求，偶尔漏过去一个，所以服务器这边也收不到。 */
    async offline(on) { if (!on) await wait(500); state.down = on; await context.setOffline(on) },
    /** 网页真的走掉（触发 pagehide），再关窗口。 */
    async leave() { if (state.down) state.gone.add(new URL(t.view.url()).searchParams.get('v')); await t.view.goto('about:blank'); await t.view.close(); await wait(200) },
    titles: () => [...state.docs.values()].map(document => document.title),
    local: () => t.view.evaluate(() => Object.keys(localStorage).filter(name => name.startsWith('eqb-copybook-unsaved:'))) }
  return t
}
async function rename(view, text) {
  await view.getByRole('button', { name: /^卷名/ }).click()
  await view.locator('input:focus').fill(text)
  await view.locator('input:focus').press('Enter')
}
const saved = view => view.locator('.copybook-save-state', { hasText: '已保存' }).waitFor()
const named = (view, text) => view.getByRole('button', { name: `卷名：${text}，点击修改`, exact: true }).waitFor()
const listed = (view, text) => view.locator('.my-space-line-title').getByText(text, { exact: true })
const CONFLICT = '另一处的修改已被这里覆盖', KEPT = /上次有改动没存上/
const quiet = async view => { for (const text of [CONFLICT, KEPT]) assert.equal(await view.getByText(text).count(), 0, `不该出现：${text}`) }
/** 已有一份「甲」，开着编辑器。 */
async function editing(options) {
  const t = await setup(options)
  t.state.add({ title: '甲', recipe: recipeOf('甲') })
  await saved(await t.open({ id: 'doc-1' }))
  return t
}
const until = async (what, test) => { for (let i = 0; i < 400; i += 1) { if (await test()) return; await wait(50) } assert.fail(`没等到：${what}`) }
/** 服务器上的标题和本机留的份数最后是这样。 */
const ends = async (t, titles, kept = 0) => {
  let now
  await until('存好', async () => isDeepStrictEqual(now = [t.titles(), (await t.local()).length], [titles, kept])).catch(() => assert.deepEqual(now, [titles, kept]))
}
/** 听着「已退出」。返回的函数等它真的送到：浏览器在窗口之间传通知，机器忙时要几百毫秒。 */
const signOutHeard = async (view) => {
  await view.evaluate(() => window.addEventListener('storage', (event) => { if (event.key === 'eqb-copybook-sign-out' && event.newValue) window.told = true }))
  return () => until('退出通知送到', () => view.evaluate(() => window.told === true))
}

const cases = {
  async '改完等一下：已保存'() {
    const t = await editing()
    await rename(t.view, '乙'); await saved(t.view); assert.deepEqual(t.titles(), ['乙']); return t
  },
  async '改完马上返回：最后一笔不丢，列表里是新名字'() {
    const t = await editing(); t.state.latency = 500
    await rename(t.view, '乙'); await t.view.evaluate(() => window.go({ page: 'shelf' }))
    await listed(t.view, '乙').waitFor(); assert.equal(await listed(t.view, '甲').count(), 0)
    assert.deepEqual(t.titles(), ['乙']); return t
  },
  async '返回后存得很慢：列表先出来，存完自己换成新名字'() {
    const t = await editing(); t.state.latency = 5500
    await rename(t.view, '乙'); await t.view.evaluate(() => window.go({ page: 'shelf' }))
    await listed(t.view, '甲').waitFor(); await listed(t.view, '乙').waitFor(); return t
  },
  async '新字帖没建完就返回：不把人拉回编辑器，列表里有它'() {
    const t = await setup(); t.state.latency = 600
    await t.open({}); await rename(t.view, '新的'); await wait(900)
    await t.view.evaluate(() => window.go({ page: 'shelf' })); await listed(t.view, '新的').waitFor(); await wait(800)
    assert.equal(await t.view.locator('.copybook-page').count(), 0); assert.deepEqual(t.titles(), ['新的']); return t
  },
  async '改完马上刷新：是新的'() {
    const t = await editing()
    await rename(t.view, '乙'); await t.view.reload(); await named(t.view, '乙'); await saved(t.view); await quiet(t.view)
    await ends(t, ['乙']); return t
  },
  async '内容太长、关网页时发不出去：下次打开补存'() {
    const t = await editing()
    t.state.docs.get('doc-1').recipe = { ...recipeOf('甲'), blocks: Array.from({ length: 12 }, (_, index) => createCopybookBlock(`b${index + 1}`, { text: 'Hello world again. '.repeat(150) })) }
    const size = JSON.stringify(t.state.docs.get('doc-1').recipe).length
    await t.view.reload(); await saved(t.view); t.state.log.length = 0
    await rename(t.view, '乙'); await t.leave()
    if (size > 60 * 1024) assert.deepEqual(t.state.log, [], '超过 60 KiB 不该发')
    await named(await t.open({ id: 'doc-1' }), '乙'); await saved(t.view); assert.deepEqual(t.titles(), ['乙']); assert.ok(size > 0); return t
  },
  async '断网时关掉（已有的）：下次打开补存，不多说'() {
    const t = await editing()
    await t.offline(true); await rename(t.view, '乙'); await wait(1200); await t.leave(); await t.offline(false)
    assert.deepEqual(t.titles(), ['甲'])
    await named(await t.open({ id: 'doc-1' }), '乙'); await saved(t.view); await quiet(t.view)
    await ends(t, ['乙']); return t
  },
  async '断网时关掉（新字帖）：下次开列表就有，只有一份'() {
    const t = await setup(); await t.open({})
    await t.offline(true); await rename(t.view, '新的'); await wait(1200); await t.leave(); await t.offline(false)
    await t.open({ page: 'shelf' }); await listed(t.view, '新的').waitFor()
    await ends(t, ['新的']); return t
  },
  async '断网时关掉（新字帖），下次又新建：各是各的'() {
    const t = await setup(); await t.open({})
    await t.offline(true); await rename(t.view, '新的'); await wait(1200); await t.leave(); await t.offline(false)
    await t.open({}); await until('后台建好', () => t.titles().includes('新的'))
    assert.equal(await t.view.getByRole('button', { name: /^卷名.*新的/ }).count(), 0)
    await rename(t.view, '另一张'); await saved(t.view); assert.deepEqual(t.titles(), ['新的', '另一张']); return t
  },
  async '新字帖首存丢了回信，又改了再关：还是一份，内容最新'() {
    const t = await setup(); t.state.fates.push(...Array(20).fill('lost'))
    await t.open({}); await rename(t.view, '新的'); await until('首存到了', () => t.titles().length === 1)
    await t.view.getByText('没保存上').waitFor(); await t.offline(true); t.state.fates.length = 0; await rename(t.view, '新的二'); await wait(1000); await t.leave(); await t.offline(false)
    await t.open({ page: 'shelf' }); await until('补存好', () => t.titles().join() === '新的二').catch(async error => { throw new Error(`${error.message} ${t.state.log.join('；')} | ${JSON.stringify(await t.view.evaluate(() => ({ ...localStorage })))}`) })
    await listed(t.view, '新的二').waitFor(); return t
  },
  async '最后一次存上了、丢了回信就关掉：下次打开不误报'() {
    const t = await editing(); t.state.fates.push('lost')
    await rename(t.view, '乙'); await until('存上了', () => t.titles()[0] === '乙')
    await t.offline(true); await rename(t.view, '丙'); await wait(1000); await t.leave(); await t.offline(false)
    await named(await t.open({ id: 'doc-1' }), '丙'); await saved(t.view); await quiet(t.view); assert.deepEqual(t.titles(), ['丙']); return t
  },
  async '回信丢了：不误报别处改过，也不说没保存上'() {
    const t = await editing(); t.state.fates.push('lost')
    await rename(t.view, '乙'); await until('存上了', () => t.titles()[0] === '乙'); await saved(t.view)
    await rename(t.view, '丙'); await until('又存上了', () => t.titles()[0] === '丙'); await saved(t.view); await quiet(t.view); return t
  },
  async '断网又恢复：自己存上'() {
    const t = await editing()
    await t.offline(true); await rename(t.view, '乙'); await t.view.getByText('没保存上').waitFor()
    await t.offline(false); await saved(t.view); assert.deepEqual(t.titles(), ['乙']); await quiet(t.view); return t
  },
  async '关掉后别处改过：先看别处的，本机那份留着，点了才换，换了能撤销'() {
    for (const [name, options] of Object.entries({ 电脑: {}, 手机: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } })) {
      const t = await editing({ ...options, deviceScaleFactor: 2 })
      await t.offline(true); await rename(t.view, '本机改的'); await wait(1000); await t.leave(); await t.offline(false)
      Object.assign(t.state.docs.get('doc-1'), { title: '别处改的', recipe: recipeOf('别处改的', 'Changed elsewhere.'), revision: 2 })
      await named(await t.open({ id: 'doc-1' }), '别处改的'); await t.view.getByText(KEPT).waitFor()
      if (shots) { await wait(600); await t.view.screenshot({ path: path.join(shots, `别处改过-${name}.png`) }) }
      await rename(t.view, '接着改'); await saved(t.view); await t.view.reload(); await named(t.view, '接着改')
      await t.view.getByRole('button', { name: '换成那一份' }).click(); await named(t.view, '本机改的')
      if (shots) { await wait(500); await t.view.screenshot({ path: path.join(shots, `换完可撤销-${name}.png`) }) }
      await until('换的存上了', () => t.titles()[0] === '本机改的')
      await t.view.getByRole('button', { name: '撤销', exact: true }).click(); await named(t.view, '接着改'); await until('撤销存上了', () => t.titles()[0] === '接着改')
      assert.equal((await t.local()).length, 1, '撤销后那一份还留着')
      await t.view.getByRole('button', { name: '换成那一份' }).click(); await named(t.view, '本机改的'); await until('又换了', () => t.titles()[0] === '本机改的'); await saved(t.view)
      await ends(t, ['本机改的'])
      if (name === '手机') return t
      await t.context.close()
    }
  },
  async '换一个人登录：看不到也不会替他存；本人再来还在'() {
    const t = await setup(); await t.open({})
    await t.offline(true); await rename(t.view, '我的'); await wait(1000); await t.leave(); await t.offline(false)
    await t.open({ page: 'shelf', user: 'u2' }); await wait(800); assert.deepEqual(t.titles(), []); await t.view.close()
    await t.open({ page: 'shelf' }); await listed(t.view, '我的').waitFor(); return t
  },
  async '登录过期后换了人：上一个人的新字帖不进他的账号，本人再来还在'() {
    const t = await setup(); t.state.expired = true
    await t.open({}); await rename(t.view, '我的'); await t.view.getByText('没保存上').waitFor()
    t.state.expired = false; await t.context.addCookies([{ name: 'u', value: 'u2', url: origin }])
    await t.leave(); await wait(300); assert.deepEqual(t.titles(), [])
    await t.context.addCookies([{ name: 'u', value: 'u1', url: origin }])
    await t.open({ page: 'shelf' }); await listed(t.view, '我的').waitFor()
    assert.equal(t.state.docs.get('doc-1').user, 'u1'); return t
  },
  async '不刷新就换了人：新写的记在新来的人名下'() {
    const t = await setup(); await t.open({}); await t.view.locator('.copybook-page').first().waitFor()
    await t.context.addCookies([{ name: 'u', value: 'u2', url: origin }]); await t.view.evaluate(() => window.switchUser('u2'))
    await t.offline(true); await rename(t.view, '第二个人的'); await wait(1000); await t.leave(); await t.offline(false)
    await t.open({ page: 'shelf', user: 'u2' }); await listed(t.view, '第二个人的').waitFor()
    assert.equal(t.state.docs.get('doc-1').user, 'u2'); return t
  },
  async '切后台留过旧内容，回来又改、马上返回：列表补建时不拿旧的盖新的'() {
    const t = await setup(); await t.open({})
    await t.offline(true); await rename(t.view, '旧的'); await wait(1000)
    await t.view.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); delete document.visibilityState })
    await until('本机留着', async () => (await t.local()).length === 1)
    await rename(t.view, '新的'); await t.offline(false); await t.view.evaluate(() => window.go({ page: 'shelf' }))
    await listed(t.view, '新的').waitFor(); await wait(1000)
    await ends(t, ['新的']); return t
  },
  async '「换成那一份」还在路上就撤销，随即返回：留下的是撤销后的'() {
    const t = await editing()
    await t.offline(true); await rename(t.view, '本机改的'); await wait(1000); await t.leave(); await t.offline(false)
    Object.assign(t.state.docs.get('doc-1'), { title: '别处改的', recipe: recipeOf('别处改的', 'Changed elsewhere.'), revision: 2 })
    await named(await t.open({ id: 'doc-1' }), '别处改的'); t.state.latency = 1500
    await t.view.getByRole('button', { name: '换成那一份' }).click(); await named(t.view, '本机改的')
    await t.view.getByRole('button', { name: '撤销', exact: true }).click(); await named(t.view, '别处改的')
    assert.deepEqual(t.titles(), ['别处改的'], '换的那一笔还在路上')
    await t.view.evaluate(() => window.go({ page: 'shelf' })); await until('换的到了', () => t.titles()[0] === '本机改的'); t.state.latency = 60
    await until('撤销的也存上了', () => t.titles()[0] === '别处改的'); assert.equal((await t.local()).length, 1, '那一份还留着'); return t
  },
  async '两个窗口断网改同一份：后关的不盖掉先关的'() {
    const t = await editing(); const first = t.view
    await t.open({ id: 'doc-1' }); await saved(t.view); const second = t.view
    await t.offline(true); await rename(first, '窗口一'); await rename(second, '窗口二'); await wait(1000)
    t.view = first; await t.leave(); t.view = second; await t.leave(); await t.offline(false)
    await named(await t.open({ id: 'doc-1' }), '窗口二'); await saved(t.view); await t.view.getByText(KEPT).waitFor()
    await t.view.getByRole('button', { name: '换成那一份' }).click(); await named(t.view, '窗口一'); return t
  },
  async '两个窗口断网改同一份，先关的那笔在重新打开前才到：显示它，后关的另放，都不丢'() {
    const t = await editing(); const first = t.view
    await t.open({ id: 'doc-1' }); await saved(t.view); const second = t.view
    await t.offline(true); await rename(first, '窗口一'); await rename(second, '窗口二'); await wait(1000)
    t.view = first; await t.leave(); t.view = second; await t.leave(); await t.offline(false)
    Object.assign(t.state.docs.get('doc-1'), { title: '窗口一', recipe: recipeOf('窗口一'), revision: 2 })
    await named(await t.open({ id: 'doc-1' }), '窗口一'); await t.view.getByText(KEPT).waitFor(); assert.deepEqual(t.titles(), ['窗口一'])
    await t.view.getByRole('button', { name: '换成那一份' }).click(); await named(t.view, '窗口二'); await ends(t, ['窗口二']); return t
  },
  async '退出登录：先存完，再清掉本机的'() {
    const t = await editing()
    const other = t.view
    await t.offline(true); await rename(other, '没存上'); await wait(1000)
    await t.offline(false); await rename(other, '存完再走'); await other.evaluate(() => window.signOut())
    assert.deepEqual([t.titles(), await t.local()], [['存完再走'], []])
    await t.leave(); await t.open({ page: 'shelf' }); assert.deepEqual(await t.local(), []); return t
  },
  async '别的窗口退出登录：这个窗口没存上的也不再留'() {
    const t = await editing()
    const first = t.view
    await t.open({ page: 'shelf' }); const second = t.view
    await t.offline(true); await rename(first, '没存上'); await wait(1000)
    const heard = await signOutHeard(first); await second.evaluate(() => window.signOut()); await heard()
    t.view = first; await t.leave(); t.view = second; assert.deepEqual(await t.local(), []); return t
  },
  async '从导题审核页退出登录：本机那份和别的窗口的也清掉'() {
    const t = await editing()
    const first = t.view
    await t.open({ page: 'review' }); const review = t.view
    const exit = review.getByRole('button', { name: '退出', exact: true }); await exit.waitFor()
    t.state.down = true; await rename(first, '没存上')
    await first.evaluate(() => { window.dispatchEvent(new Event('pagehide')); window.dispatchEvent(new Event('pageshow')) }); await until('本机留着', async () => (await t.local()).length === 1)
    // 退出后审核页会自己刷新：等它刷新完再读，不然读到一半页面没了。
    const heard = await signOutHeard(first), reloaded = review.waitForEvent('load', { timeout: 60_000 })
    await Promise.all([exit.click(), heard(), reloaded]); await ends(t, ['甲'])
    t.view = first; await t.leave(); t.view = review; assert.deepEqual([t.titles(), await t.local()], [['甲'], []]); return t
  },
  async '本机存满了：不报错，关之前那一次照样发'() {
    const t = await editing()
    await t.view.evaluate(() => { for (let size = 1 << 20; size; size >>= 1) for (;;) { try { localStorage.setItem(`x${localStorage.length}`, 'x'.repeat(size)) } catch { break } } })
    await rename(t.view, '乙'); await t.leave(); await until('发到了', () => t.titles()[0] === '乙')
    await named(await t.open({ id: 'doc-1' }), '乙'); return t
  },
  async '删掉没存完的字帖：不再留、不再存'() {
    const t = await editing()
    await t.offline(true); await rename(t.view, '乙'); await wait(1000); await t.view.evaluate(() => window.go({ page: 'shelf' })); await wait(300)
    await t.view.evaluate(() => { window.dispatchEvent(new Event('pagehide')); window.dispatchEvent(new Event('pageshow')) })
    assert.equal((await t.local()).length, 1); t.state.fates.push('ok')
    await t.offline(false); await t.view.evaluate(() => import('/src/services/copybookShelf.ts').then(shelf => shelf.deleteCopybookDocument('doc-1')))
    await wait(500); assert.deepEqual([t.titles(), await t.local()], [[], []]); return t
  },
}
// 先开一次三种页面，让 Vite 把依赖编好；机器忙时这一步要十几秒，不算在各项里。
for (const params of [{}, { page: 'shelf' }, { page: 'review' }]) {
  const t = await setup()
  const view = await t.open(params, 60_000)
  await view.locator('.copybook-page, .my-space-page, .ops-review').first().waitFor()
  await t.context.close()
}
const only = process.argv[2]
const list = Object.entries(cases).filter(([name]) => !only || name.includes(only))
let failed = 0
const queue = [...list]
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [name, run] = next
    try {
      const t = await run()
      assert.deepEqual(t.errors, [])
      await t.context.close()
      console.log(`PASS ${name}`)
    } catch (error) { failed += 1; console.log(`FAIL ${name}\n  ${error.message.split('\n').slice(0, 12).join('\n  ')}`) }
  }
}))
await browser.close()
await server.close()
rmSync(cacheDir, { recursive: true, force: true })
if (failed) { console.log(`FAIL 字帖自动保存：${failed} / ${list.length}`); process.exitCode = 1 } else console.log(`PASS 字帖自动保存：${list.length} 种`)
