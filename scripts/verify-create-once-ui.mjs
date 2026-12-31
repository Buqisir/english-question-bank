#!/usr/bin/env node
// BUB-630 新建防重，真浏览器、真页面，接口是假的（按服务器的规矩认编号）。七处新建，各走两种丢法：
//   丢一次：点一下，回信丢了，页面自己补发，人看到的是成功，服务器上只有一份。
//   丢两次：点一下没成，再点一次成了，服务器上还是只有一份。新字帖有自动保存，不用人再点，这里改成中途又改了名字。
// BASELINE_REF=<提交> 用那一版的前端跑，旧代码应当红。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { defaultCopybookRecipe } from '../shared/copybook/copybookRecipe.mjs'

const root = path.resolve(import.meta.dirname, '..')
const baseline = process.env.BASELINE_REF
const sources = ['services/copybook.ts', 'services/copybookShelf.ts', 'services/draftPapers.ts', 'services/mySpace.ts',
  'features/copybook/CopybookEditorPage.tsx', 'features/my-space/CopybookShelfPage.tsx', 'features/listening-notebook/api.ts',
  'features/listening-notebook/AddNotebookDialog.tsx', 'features/listening-notebook/NotebookCollection.tsx'].map(file => `app/src/${file}`)
const old = new Map(baseline ? sources.map(file => [path.join(root, file),
  execFileSync('git', ['show', `${baseline}:${file}`], { cwd: root, encoding: 'utf8' })]) : [])
const page = '/create-once-test'
// 自己的依赖缓存：几个页面检查同时跑、共用一份时会互相作废，页面打不开。
const cacheDir = mkdtempSync(path.join(tmpdir(), 'eqb-create-once-'))
const server = await createServer({ root: path.join(root, 'app'), cacheDir, logLevel: 'error', server: { port: 0, host: '127.0.0.1' }, plugins: [{
  name: 'create-once-test', enforce: 'pre', load: id => old.get(id),
  configureServer(vite) {
    vite.middlewares.use(page, async (req, res, next) => {
      if (req.url.includes('html-proxy')) return next()
      res.setHeader('content-type', 'text/html')
      res.end(await vite.transformIndexHtml(page, `<div id="root"></div><script type="module">
        import React from 'react'; import { createRoot } from 'react-dom/client'; import '/src/index.css'; import '/src/App.css';
        import { CopybookEditorPage } from '/src/features/copybook/CopybookEditorPage.tsx';
        import { CopybookShelfPage } from '/src/features/my-space/CopybookShelfPage.tsx';
        import { AddNotebookDialog } from '/src/features/listening-notebook/AddNotebookDialog.tsx';
        import { NotebookCollection } from '/src/features/listening-notebook/NotebookCollection.tsx';
        import { DraftPaperWorkbench } from '/src/features/draft-paper/DraftPaperWorkbench.tsx';
        const h = React.createElement, shellNav = { user: null, onLogout() {} }, noop = () => {};
        const pages = {
          editor() { const [id, setId] = React.useState(null); return h(CopybookEditorPage, { documentId: id, shellNav, onBack: noop, onDocumentCreated: setId }) },
          shelf: () => h(CopybookShelfPage, { shellNav, onBack: noop, onOpenHome: noop, onOpenCopybook: noop, onNewCopybook: noop }),
          add() { const [done, setDone] = React.useState(''); return done ? h('p', null, done) : h(AddNotebookDialog, { onClose: noop, onAdded: setDone,
            selection: { paperId: 'p', groupId: 'g', sourceAssetVersion: 1, publicationDigest: 'd', preselectAll: true, trigger: document.body,
              questions: [{ questionId: 'q1', questionNo: '1', stem: 'What time is it?' }] } }) },
          collection: () => h(NotebookCollection, { onOpen: noop }),
          draft: () => h(DraftPaperWorkbench, { draftPaperId: 'A', onBackToWorkbench: noop, shellNav, questionGroupById: new Map() }),
        };
        const which = new URLSearchParams(location.search).get('page');
        if (which === 'draft') history.replaceState(null, '', location.pathname + '?surface=print');
        createRoot(document.getElementById('root')).render(h(pages[which]));
      </script>`))
    })
  },
}] })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({ headless: true, channel: 'chromium' })

const at = '2026-12-23T00:00:00.000Z'
const draft = (id, title) => ({ id, title, itemCount: 1, totalQuestions: 1, printForm: 'a4', printHtml: '', studentLabel: null,
  items: [{ id: `${id}-1`, draftPaperId: id, groupId: 'g1', orderIndex: 1, pageBreakBefore: false, printReady: true,
    questionGroup: { id: 'g1', title: 'Group', groupType: 'reading', questionCount: 1 } }] })
const notebook = (id, name) => ({ id, name, itemCount: 0, createdAt: at, updatedAt: at })
const document = (id, body) => ({ id, tool: 'copybook', title: body.title, recipe: body.recipe, revision: 1, updatedAt: at })
const recentMenu = async (view, item) => {
  await view.locator('.draft-recent-menu-trigger').click()
  await view.getByRole('menuitem', { name: item }).click()
}
const titled = async (view, text) => {
  await view.getByRole('button', { name: /^卷名/ }).click()
  await view.locator('input:focus').fill(text)
  await view.locator('input:focus').press('Enter')
}

// create：哪个请求是新建；make：假服务器建出来的那份；start / again：第一次点、没成后再点；failed / done：页面上看到什么。
const flows = {
  新字帖: { page: 'editor', create: /\/workshop\/documents$/, make: (id, body) => document(id, body), wrap: 'document',
    start: view => titled(view, '甲'), failed: view => view.getByText('没保存上').first().waitFor(),
    again: view => titled(view, '甲乙'), done: view => view.getByText('已保存').first().waitFor(),
    check: made => assert.match(made[0].title, /^甲/) },
  复制字帖: { page: 'shelf', create: /\/workshop\/documents$/, make: (id, body) => document(id, body), wrap: 'document',
    start: async view => { await view.getByRole('button', { name: /底稿/ }).last().click(); await view.getByRole('menuitem', { name: '复制一份' }).click() },
    failed: view => view.getByText(/复制字帖没成功/).first().waitFor(), done: view => view.getByText('底稿 副本').first().waitFor() },
  '听力题本（加入题本）': { page: 'add', create: /\/listening-notebooks$/, make: (id, body) => notebook(id, body.name), wrap: 'notebook',
    start: async view => { await view.getByRole('textbox').fill('易错'); await view.getByRole('button', { name: /^加入 1 题/ }).click() },
    again: view => view.getByRole('button', { name: /^加入 1 题/ }).click(),
    failed: view => view.getByText(/没连上/).first().waitFor(), done: view => view.getByText('已向「易错」加入 1 题').waitFor() },
  '听力题本（题本列表）': { page: 'collection', create: /\/listening-notebooks$/, make: (id, body) => notebook(id, body.name), wrap: 'notebook',
    start: async view => { await view.getByRole('button', { name: '新建题本' }).click(); const dialog = view.getByRole('dialog')
      await dialog.getByRole('textbox').fill('易错'); await dialog.getByRole('textbox').press('Enter') },
    again: view => view.getByRole('dialog').getByRole('textbox').press('Enter'),
    failed: view => view.getByRole('dialog').getByText(/没连上/).first().waitFor(), done: view => view.locator('[data-notebook-id="made-1"]').waitFor() },
  空白草稿卷: { page: 'draft', create: /\/draft-papers$/, make: id => draft(id, '新空白卷'), wrap: 'draftPaper',
    start: view => recentMenu(view, '新建空白卷'), failed: view => view.locator('.draft-save-error').filter({ hasText: '新建草稿卷' }).waitFor(),
    done: view => view.locator('.topbar-page-title').filter({ hasText: '新空白卷' }).waitFor() },
  复制草稿卷: { page: 'draft', create: /\/draft-papers\/A\/copy$/, make: id => draft(id, '原卷 副本'), wrap: 'draftPaper',
    start: view => recentMenu(view, '复制一份'), failed: view => view.locator('.draft-save-error').filter({ hasText: '复制草稿卷' }).waitFor(),
    done: view => view.locator('.topbar-page-title').filter({ hasText: '原卷 副本' }).waitFor() },
  '存 PDF': { page: 'draft', create: /\/my-space\/artifacts$/, make: id => ({ id, fileName: '卷.pdf', pageCount: 1 }), wrap: 'artifact',
    start: async view => { await view.getByRole('button', { name: '导出', exact: true }).click(); await view.getByRole('menuitem', { name: '学生卷存到个人空间' }).click()
      await view.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click() },
    again: view => view.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click(),
    failed: view => view.getByRole('dialog').getByText(/到个人空间没成功|没连上/).first().waitFor(), done: view => view.getByText(/已保存到个人空间/).first().waitFor() },
}

let warm = false
async function run(name, flow, losses) {
  const view = await browser.newPage({ viewport: { width: 1470, height: 801 } })
  // 头一个要等 Vite 编好依赖，机器忙时十秒不够。
  view.setDefaultTimeout(warm ? 10_000 : 60_000)
  warm = true
  const errors = [], made = [], byRequest = new Map()
  view.on('pageerror', error => errors.push(error.message))
  const drafts = new Map([['A', draft('A', '原卷')]])
  const base = document('doc-0', { title: '底稿', recipe: { ...defaultCopybookRecipe(), title: '底稿' } })
  let lose = losses
  await view.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()).pathname, method = request.method()
    const json = value => route.fulfill({ json: value })
    if (method === 'POST' && flow.create.test(url)) {
      const requestId = request.headers()['idempotency-key']
      let item = requestId && byRequest.get(requestId)
      const replayed = Boolean(item)
      if (!item) {
        item = flow.make(`made-${made.length + 1}`, request.postData() ? request.postDataJSON() : {})
        made.push(item)
        if (requestId) byRequest.set(requestId, item)
        if (flow.wrap === 'draftPaper') drafts.set(item.id, item)
      }
      if (lose-- > 0) return route.abort('connectionreset')
      return json({ [flow.wrap]: item, pageCount: 1, reusedRecentPdf: false, ...(replayed && { replayed }) })
    }
    if (url.startsWith('/api/workshop/documents')) {
      const saved = [base, ...made].find(item => url.endsWith(`/${item.id}`))
      if (method === 'PUT') Object.assign(saved, request.postDataJSON(), { revision: saved.revision + 1 })
      return json(saved ? { document: saved } : { documents: [base] })
    }
    if (url === '/api/listening-notebooks') return json({ notebooks: flow.page === 'collection' ? [notebook('n0', '旧题本')] : [] })
    if (url.startsWith('/api/listening-notebooks/')) return json({ items: [], addedCount: 1 })
    if (url === '/api/my-space') return json({ folders: [], artifacts: [] })
    if (url === '/api/draft-papers') return json({ draftPapers: [...drafts.values()] })
    if (url.endsWith('/pagination')) return json({ pageCount: 1, pageBreakSuggestions: [],
      paginatedHtml: '<html><body><div class="preview-page" style="height:1100px"><section data-group-id="g1" style="height:200px">g1</section></div></body></html>' })
    if (url.startsWith('/api/draft-papers/')) return json({ draftPaper: drafts.get(url.split('/')[3]) })
    return json({ students: [], papers: [], items: [], total: 0, remaining: 0, keys: [] })
  })
  try {
    await view.goto(`${origin}${page}?page=${flow.page}`)
    await flow.start(view)
    if (losses > 1 || baseline) { if (baseline || name !== '新字帖') await flow.failed(view); await (flow.again ?? flow.start)(view) }
    await flow.done(view)
    assert.equal(made.length, 1, `服务器上有 ${made.length} 份`)
    flow.check?.(made)
    if (name === '新字帖' && losses > 1) assert.equal(made[0].title, '甲乙', '后改的内容没存上')
    assert.deepEqual(errors, [])
  } finally { await view.close() }
}

const jobs = Object.entries(flows).flatMap(([name, flow]) => [1, 2].map(losses => [name, flow, losses]))
const failures = []
const work = async ([name, flow, losses]) => {
  const label = `${name} · 丢 ${losses} 次回信`
  try { await run(name, flow, losses); console.log(`PASS ${label}`) } catch (error) { failures.push(label); console.error(`FAIL ${label}：${error.message.split('\n').slice(0, 3).join(' ')}`) }
}
try {
  // 每种页面先单独跑一个，让 Vite 把依赖编好，再四个一起跑。
  const total = jobs.length
  await work(jobs.shift())
  await Promise.all(Array.from({ length: 4 }, async () => { for (let job = jobs.shift(); job; job = jobs.shift()) await work(job) }))
  if (failures.length) { console.error(`FAIL ${failures.length}/${total}`); process.exitCode = 1 } else console.log(`PASS 新建防重：${total} 种，服务器上都只有一份`)
} finally {
  await browser.close()
  await server.close()
  rmSync(cacheDir, { recursive: true, force: true })
}
