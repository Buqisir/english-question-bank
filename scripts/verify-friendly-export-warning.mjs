import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import { viteDepsUrl } from './lib/viteDepsUrl.mjs'
import { createDraftPaperRoutes } from '../server/draft-paper/draftPaperRoutes.mjs'

// draft-paper-v2 step 1: the draft print-pdf route takes { product } and
// reports the real page count of the single render; the fixed-page warnings
// (crossing groups, split option banks, font fallback) went with the planner.
const route = createDraftPaperRoutes().find((entry) => entry.method === 'POST' && entry.pattern.test('/api/draft-papers/qa/print-pdf'))
const headers = {}
await route.handle({ request: {}, response: { setHeader: (name, value) => { headers[name] = value } },
  match: ['', 'qa'], context: {
    resolveDataUserId: () => 'qa-user', readJsonBody: async () => ({ product: 'student' }),
    draftPaperStore: { exportDraftPaperPdf: async (userId, id, options) => {
      assert.equal(userId, 'qa-user'); assert.equal(id, 'qa'); assert.deepEqual(options, { product: 'student' })
      return { body: Buffer.from('%PDF-fixture'), fileName: 'qa-学生卷.pdf', pageCount: 7 }
    } },
    sendPdf: () => {}, sendJson: () => assert.fail('unexpected route error'),
  } })
assert.equal(headers['x-paper-page-count'], '7')
assert.equal(headers['x-paper-crossing-group-count'], undefined)
assert.equal(headers['x-paper-font-size-pt'], undefined)
for (const body of [{ edition: 'largeNoListening' }, { versionType: 'student', pageLayout: 'economy8' }]) {
  let status = 0
  await route.handle({ request: {}, response: { setHeader() {} }, match: ['', 'qa'], context: {
    resolveDataUserId: () => 'qa-user', readJsonBody: async () => body,
    draftPaperStore: { exportDraftPaperPdf: async () => assert.fail('a stale request must not render') },
    sendPdf: () => assert.fail('a stale request must not download'), sendJson: (_response, code) => { status = code },
  } })
  assert.equal(status, 400, `stale print-pdf body ${JSON.stringify(body)} is refused`)
}

const server = await createServer({ root: new URL('../app', import.meta.url).pathname, server: { host: '127.0.0.1', port: 5198, strictPort: true } })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const viteDeps = viteDepsUrl(server)
const browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--disable-features=LocalNetworkAccessChecks'] })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 })
  page.on('pageerror', (error) => console.error(error.message))
  page.on('console', (message) => { if (message.type() === 'error') console.error(message.text()) })
  const draft = { id: 'qa', title: '分页提示测试', subject: 'english', status: 'active', isCurrent: true, printForm: 'a4', itemCount: 1,
    totalQuestions: 3, printHtml: '', items: [{ id: 'item', groupId: 'group', sourcePaperId: 'paper', groupMissing: false, printReady: true,
      questionGroup: { id: 'group', title: '测试题组', groupType: 'reading', questionCount: 3, wordCount: 320, tags: [] } }] }
  let requestedProduct = 'student'
  await page.route('**/api/**', async (request) => {
    const url = request.request().url()
    if (url.includes('/print-pdf')) {
      assert.deepEqual(request.request().postDataJSON(), { product: requestedProduct })
      return request.fulfill({ contentType: 'application/pdf', headers, body: Buffer.from('%PDF-fixture') })
    }
    assert(!/reorder-suggestion|pdf-editions|[?&](check|edition)=/.test(url), `retired draft request: ${url}`)
    if (request.request().method() === 'PATCH') Object.assign(draft, request.request().postDataJSON())
    const body = url.includes('/pagination') ? { paginatedHtml: '<html><body>测试预览</body></html>', pageCount: 1, pageBreakSuggestions: [] }
      : /\/api\/draft-papers$/.test(url) ? { draftPapers: [draft] } : { draftPaper: draft }
    return request.fulfill({ json: body })
  })
  await page.route('**/__friendly_export_qa', (request) => request.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body><div id="root"></div>
    <script type="module" src="/@vite/client"></script>
    <script type="module">
      import RefreshRuntime from '/@react-refresh'; RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type; window.__vite_plugin_react_preamble_installed__=true;
      const {default:React}=await import('${viteDeps}/react.js');
      const {default:{createRoot}}=await import('${viteDeps}/react-dom_client.js');
      const {DraftPaperWorkbench}=await import('/src/features/draft-paper/DraftPaperWorkbench.tsx');
      await import('/src/App.css');
      createRoot(document.getElementById('root')).render(React.createElement(DraftPaperWorkbench,{draftPaperId:'qa',onBackToWorkbench:()=>{},shellNav:{user:{username:'QA'},onLogout:()=>{}},questionGroupById:new Map()}));
    </script></body></html>` }))
  await page.goto(`${origin}/__friendly_export_qa`)
  assert.equal(await page.getByText('PDF 版本', { exact: false }).count(), 0, 'no PDF-version dropdown')
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const items = await page.getByRole('menuitem').allTextContents()
  assert.deepEqual(items.map((text) => text.trim()),
    ['下载学生卷', '学生卷另存为…', '学生卷存到个人空间', '下载答案', '答案另存为…', '答案存到个人空间'])
  const screenshot = path.resolve('.amp/in/artifacts/draft-export-menu.png')
  mkdirSync(path.dirname(screenshot), { recursive: true })
  await page.screenshot({ path: screenshot })
  await page.getByRole('menuitem', { name: '下载学生卷', exact: true }).click()
  await page.locator('.draft-success').filter({ hasText: '共 7 页' }).waitFor()
  assert.match(await page.locator('.draft-success').textContent(), /已下载：.*学生卷\.pdf，共 7 页/)
  // A content change clears the notice; changing back does not bring it back.
  // 纸型 2026-12-10 起在右栏「卷面设置」里（草稿卷新骨架），先打开它。
  await page.locator('.draft-settings-toggle').click()
  await page.getByRole('radio', { name: 'A3 对折' }).click()
  await page.locator('.draft-success').waitFor({ state: 'detached' })
  await page.getByRole('radio', { name: 'A4 散页' }).click()
  await page.waitForFunction(() => document.querySelector('[role=radio][aria-checked=true], input[type=radio]:checked')?.closest('label, [role=radio]')?.textContent?.includes('A4'))
  await page.waitForTimeout(500)
  assert.equal(await page.locator('.draft-success').count(), 0, 'export notice stays cleared after A4 → A3 → A4')
  console.log('PASS export notice clears on a content change and stays cleared after changing back')
  requestedProduct = 'answerOnly'
  headers['x-paper-page-count'] = '2'
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '导出', exact: true }).scrollIntoViewIfNeeded()
  await page.getByRole('button', { name: '导出', exact: true }).click()
  await page.screenshot({ path: path.resolve('.amp/in/artifacts/draft-export-menu-narrow.png') })
  const menu = await page.locator('.draft-export-menu-panel').boundingBox()
  assert(menu && menu.x >= 0 && menu.x + menu.width <= 390, 'narrow export menu stays inside the viewport')
  await page.getByRole('menuitem', { name: '下载答案', exact: true }).click()
  await page.locator('.draft-success').filter({ hasText: '共 2 页' }).waitFor()
  assert.match(await page.locator('.draft-success').textContent(), /答案\.pdf，共 2 页/)
  console.log('PASS draft export route → client: 学生卷 / 答案 only, page count reported (fixture-controlled download)')
  await page.close()

  // Export completions belong to the export that started them: a same-draft edit during the export keeps
  // its result (the file was made; an error must not be swallowed), a draft switch drops it.
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const mk = (id, title) => ({ ...draft, id, title, printForm: 'a4',
    items: [{ ...draft.items[0], id: `item-${id}` }] })
  async function openRig({ pdf }) {
    const rig = { drafts: { qa: mk('qa', '卷甲'), qb: mk('qb', '卷乙') }, pdfCalls: [] }
    const rigPage = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    rigPage.on('pageerror', (error) => console.error(error.message))
    await rigPage.route('**/api/**', async (request) => {
      const url = request.request().url()
      const id = (url.match(/draft-papers\/(q[ab])/) || [])[1]
      if (url.includes('/print-pdf')) {
        rig.pdfCalls.push(id)
        const mode = pdf[id]
        await sleep(mode.delay)
        if (mode.fail) return request.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' })
        return request.fulfill({ contentType: 'application/pdf', body: Buffer.from('%PDF-fixture'),
          headers: { 'x-paper-page-count': String(mode.pages), 'x-file-name': encodeURIComponent(`${rig.drafts[id].title}-${mode.name}.pdf`) } })
      }
      if (request.request().method() === 'PATCH' && id) Object.assign(rig.drafts[id], request.request().postDataJSON())
      const body = url.includes('/pagination') ? { paginatedHtml: '<html><body>测试预览</body></html>', pageCount: 1, pageBreakSuggestions: [] }
        : /\/api\/draft-papers(\?|$)/.test(url) ? { draftPapers: Object.values(rig.drafts) } : { draftPaper: rig.drafts[id] || rig.drafts.qa }
      return request.fulfill({ json: body })
    })
    await rigPage.route('**/__friendly_export_rig', (request) => request.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body><div id="root"></div>
      <script type="module" src="/@vite/client"></script>
      <script type="module">
        import RefreshRuntime from '/@react-refresh'; RefreshRuntime.injectIntoGlobalHook(window);
        window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type; window.__vite_plugin_react_preamble_installed__=true;
        const {default:React}=await import('${viteDeps}/react.js');
        const {default:{createRoot}}=await import('${viteDeps}/react-dom_client.js');
        const {DraftPaperWorkbench}=await import('/src/features/draft-paper/DraftPaperWorkbench.tsx');
        await import('/src/App.css');
        const root=createRoot(document.getElementById('root'));
        window.__show=(id)=>root.render(React.createElement(DraftPaperWorkbench,{draftPaperId:id,onBackToWorkbench:()=>{},shellNav:{user:{username:'QA'},onLogout:()=>{}},questionGroupById:new Map()}));
        window.__show('qa');
      </script></body></html>` }))
    await rigPage.goto(`${origin}/__friendly_export_rig`)
    await rigPage.getByRole('button', { name: '导出', exact: true }).waitFor()
    await sleep(800)
    rig.page = rigPage
    rig.slot = () => rigPage.evaluate(() => document.querySelector('.draft-notice-slot')?.innerText?.trim().replace(/\s+/g, ' ') ?? '')
    rig.title = () => rigPage.evaluate(() => document.querySelector('.topbar-page-title-editable, .topbar-page-title')?.textContent?.trim())
    rig.choose = async (label) => {
      await rigPage.getByRole('button', { name: '导出', exact: true }).click()
      await rigPage.getByRole('menuitem', { name: label, exact: true }).click()
    }
    return rig
  }

  // (a) Same draft, A3 clicked while the export is running: the result still shows.
  for (const [label, mode, expect] of [
    ['下载答案', { delay: 1500, fail: true }, /答案/],
    ['下载学生卷', { delay: 1500, fail: false, pages: 7, name: '学生卷' }, /已下载：卷甲-学生卷\.pdf，共 7 页/],
  ]) {
    const rig = await openRig({ pdf: { qa: mode } })
    await rig.choose(label)
    await rig.page.locator('.draft-notice-slot').filter({ hasText: '正在生成 PDF' }).waitFor()
    await rig.page.locator('.draft-settings-toggle').click()
    await rig.page.getByRole('radio', { name: 'A3 对折' }).click()
    await sleep(2500)
    const notice = await rig.slot()
    assert.match(notice, expect, `${label}: a same-draft edit during the export keeps its result (notice: ${notice})`)
    if (mode.fail) assert.equal(await rig.page.getByRole('button', { name: '重试' }).count(), 1, `${label}: the error keeps 重试`)
    await rig.page.getByRole('radio', { name: 'A4 散页' }).click()
    await sleep(500)
    assert.doesNotMatch(await rig.slot(), expect, `${label}: the shown result clears on the next content change`)
    await rig.page.close()
  }
  console.log('PASS same-draft edit during export keeps the export result (success and error with 重试), then clears on the next change')

  // (b) Draft switch while 卷甲 exports: 卷甲's late failure never reaches 卷乙, and 卷乙's own export finishes.
  {
    const rig = await openRig({ pdf: { qa: { delay: 2500, fail: true }, qb: { delay: 4500, fail: false, pages: 4, name: '答案' } } })
    await rig.choose('下载学生卷')
    await rig.page.locator('.draft-notice-slot').filter({ hasText: '正在生成 PDF' }).waitFor()
    await rig.page.evaluate(() => window.__show('qb'))
    await rig.page.waitForFunction(() => document.querySelector('.topbar-page-title-editable, .topbar-page-title')?.textContent?.includes('卷乙'))
    await sleep(500)
    await rig.choose('下载答案')
    await sleep(2800)
    assert.equal(await rig.title(), '卷乙')
    assert.equal(await rig.page.getByRole('button', { name: '重试' }).count(), 0, `卷甲's failure must not show on 卷乙 (notice: ${await rig.slot()})`)
    assert.match(await rig.slot(), /正在生成 PDF/, '卷乙 still shows its own export running')
    await rig.page.locator('.draft-success').filter({ hasText: '共 4 页' }).waitFor({ timeout: 8000 })
    assert.match(await rig.slot(), /已下载：卷乙-答案\.pdf，共 4 页/)
    assert.deepEqual(rig.pdfCalls, ['qa', 'qb'], 'no print-pdf for 卷甲 after switching to 卷乙')
    await rig.page.close()
  }
  console.log('PASS a draft switch drops the previous draft\'s export result; the new draft\'s export reports its own')

  // Nit: after 重试 the notice unmounts; focus goes to 「导出」, not to <body>.
  {
    const rig = await openRig({ pdf: { qa: { delay: 50, fail: true } } })
    await rig.choose('下载答案')
    await rig.page.getByRole('button', { name: '重试' }).waitFor()
    await rig.page.getByRole('button', { name: '重试' }).focus()
    await rig.page.keyboard.press('Enter')
    await sleep(100)
    const focused = await rig.page.evaluate(() => document.activeElement?.textContent?.trim())
    assert.equal(focused, '导出', 'focus moves to 导出 after 重试')
    await rig.page.close()
  }
  console.log('PASS 重试 hands focus to 导出')
} finally {
  await browser.close()
  await server.close()
}
