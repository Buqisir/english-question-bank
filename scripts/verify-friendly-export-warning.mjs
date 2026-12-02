import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { chromium } from '../app/node_modules/playwright/index.mjs'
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
      const {default:React}=await import('/node_modules/.vite/deps/react.js');
      const {default:{createRoot}}=await import('/node_modules/.vite/deps/react-dom_client.js');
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
} finally {
  await browser.close()
  await server.close()
}
