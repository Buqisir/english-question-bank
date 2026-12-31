#!/usr/bin/env node
// 改过错字、PDF 还是上一版时，下载处的那一行灰字（BUB-766，Owner 2026-12-29 定），真 Chromium：
//  1. 在做时写「更新版制作中，当前为上一版」，停了只写「当前为上一版」；都是新的、或落后的那款没列出来，一个字不写；
//  2. 紧跟「试卷」标题，14 px 次要色，不带播报属性；答题卡那一组没有；旧 PDF 照样能点能下；
//  3. 换上新的以后，关了再打开就没有了；重看时没读到，眼前的几版不丢；
//  4. 试卷审核页和审阅某一版时，同一句、同一个样子，只说眼前选中的那一款；
//  5. 手机上不折行、不出面板。
import { mkdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import { fulfillPaperBrowseOpenScreen } from './lib/paperBrowseOpenScreenFixture.mjs'

const paperId = 'paper-2022-ii', version = 'v1', revisionId = 'rev-00000000-0000-4000-8000-000000000766'
const store = new URL('../test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store/', import.meta.url)
const db = new DatabaseSync(new URL('publication.sqlite', store).pathname, { readOnly: true })
const consumption = createCanonicalConsumerRuntime({ rootDir: store.pathname, db }).load({ paperId, consumerId: 'screen', version })
db.close()
const capture = JSON.parse(readFileSync(new URL(`${paperId}/versions/${version}/paper-asset.json`, store)))
const asset = JSON.parse(Buffer.from(capture.documents.find(row => row.roles.includes('asset-projection')).encodedBytes, 'base64'))

const MAKING = '更新版制作中，当前为上一版', STOPPED = '当前为上一版'
const EDITIONS = ['largeComplete', 'largeNoListening', 'economy8', 'answerOnly']
const PRINTED = ['largeComplete', 'largeNoListening', 'economy8']
const block = [{ edition: 'noListening8', pageCount: 8 }, { edition: 'listening8', pageCount: 8 }, { edition: 'listeningComfort', pageCount: 10 }]

const server = await createServer({ root: new URL('../app', import.meta.url).pathname, server: { host: '127.0.0.1', port: 0 } })
await server.listen()
const origin = server.resolvedUrls.local[0]
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
const shots = process.env.SHOTS
if (shots) mkdirSync(shots, { recursive: true })
const failures = []
let passed = 0
const check = (label, ok, detail = '') => {
  if (ok) passed += 1
  else failures.push(label)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok || detail === '' ? '' : `：${detail}`}`)
}

async function open(name, { viewport = { width: 1470, height: 801 }, extra = {}, now = extra, query = `view=paper-browse&paperId=${paperId}&version=${version}`, ...options } = {}) {
  const context = await browser.newContext({ viewport, ...(shots && !options.isMobile ? { deviceScaleFactor: 2 } : {}), ...options })
  const page = await context.newPage()
  page.setDefaultTimeout(30000)
  page.on('pageerror', error => failures.push(`${name} 页面报错 ${error.message}`))
  const state = { now, reads: 0 }
  const review = query.includes(revisionId)
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: review ? { authRequired: true, user: { id: 'u-owner', username: 'fixture-owner', role: 'owner', accountKind: 'human' } } : { authRequired: false, user: null } })
    if (url.pathname === '/api/paper-browse/open') return fulfillPaperBrowseOpenScreen(route, { asset, consumption,
      actorScope: review ? { authMode: 'enforced', userId: 'u-owner', role: 'owner', accountKind: 'human' } : { authMode: 'open', userId: null, role: null, accountKind: null },
      pdfInventory: { status: 'ok', inventory: { paperId, ...(review ? { revisionId } : { publicationDigest: consumption.publicationDigest }), editions: EDITIONS, ...extra } } })
    if (/\/products$/u.test(url.pathname)) {
      state.reads += 1
      return state.now ? route.fulfill({ json: { paperId, ...(review ? { revisionId } : { publicationDigest: consumption.publicationDigest }), editions: EDITIONS, ...state.now } })
        : route.fulfill({ status: 503, json: {} })
    }
    if (url.pathname === '/api/import-reviews') return route.fulfill({ json: { papers: [{ paperId, paperName: '2022 新高考Ⅱ', latestRevisionId: revisionId, revisionNumber: 2,
      reviewKind: 'candidate', state: 'awaiting_review', bundleDigest: `sha256:${'a'.repeat(64)}`, rendererBuildId: 'fixture', rendererStale: false, unresolvedCount: 0, promotionState: null,
      compatibility: { result: 'equal', pending: false, reasonCode: 'CONTENT_EQUAL' } }] } })
    if (url.pathname.endsWith('/answer-corrections')) return route.fulfill({ json: { corrections: [] } })
    if (url.pathname === '/api/question-groups') return route.fulfill({ json: { questionGroups: [] } })
    if (url.pathname === '/api/draft-papers/current') return route.fulfill({ json: { draftSummary: null } })
    return route.fulfill({ status: 404, json: {} })
  })
  await page.route('**/paper-assets/**', route => route.fulfill({ status: 404, body: '' }))
  await page.goto(`${origin}?${query}`)
  return { page, state, line: page.locator('.pdf-behind-line'), panel: page.locator('.paper-browse-pdf-panel'), key: page.locator('.paper-browse-pdf-key'),
    shot: id => shots && page.screenshot({ path: `${shots}/${name}-${id}.png` }), done: () => context.close() }
}
const look = line => line.evaluate(el => {
  const probe = document.body.appendChild(document.createElement('i'))
  probe.style.color = 'var(--eqb-color-text-muted)'
  const muted = getComputedStyle(probe).color
  probe.remove()
  const style = getComputedStyle(el)
  return { size: style.fontSize, muted: style.color === muted, live: Boolean(el.closest('[aria-live],[role=status],[role=alert]')),
    lines: Math.round(el.getBoundingClientRect().height / Number.parseFloat(style.lineHeight) || 1), after: el.previousElementSibling?.textContent ?? '' }
})

async function panelWords(name, extra, expected) {
  const view = await open(name, { extra })
  await view.key.click()
  await view.panel.locator('.paper-browse-pdf-row').first().waitFor()
  const text = await view.line.allInnerTexts()
  check(`${name}：${expected || '不写'}`, JSON.stringify(text) === JSON.stringify(expected ? [expected] : []), text.join('|'))
  return view
}

async function paperPage() {
  const making = { state: 'making', editions: [...PRINTED, 'analysis'] }
  const view = await panelWords('在做', { behind: making }, MAKING)
  const seen = await look(view.line)
  check('紧跟「试卷」，14 px 次要色，不自动播报', seen.after === '试卷' && seen.size === '14px' && seen.muted && !seen.live, JSON.stringify(seen))
  check('答题卡那一组没有这行', await view.panel.locator('section', { hasText: '答题卡' }).locator('.pdf-behind-line').count() === 0)
  check('旧 PDF 照样能点能下', await view.panel.locator('section').first().getByRole('button', { name: /^下载/u }).evaluateAll(keys => keys.length === 4 && keys.every(key => !key.disabled))
    && await view.panel.locator('section').first().getByRole('link').count() === 4)
  check('读屏读这一组时念得到', (await view.panel.ariaSnapshot()).includes(MAKING))
  await view.shot('面板')
  // 没读到：眼前的留着。
  view.state.now = null
  await view.page.keyboard.press('Escape')
  await view.key.click()
  await view.page.waitForTimeout(600)
  check('重看时没读到，几版和这行都还在，不报错', view.state.reads > 1 && await view.line.count() === 1
    && await view.panel.locator('section').first().getByRole('button', { name: /^下载/u }).count() === 4 && await view.page.getByText('PDF 版本加载失败').count() === 0, `读了 ${view.state.reads} 次`)
  // 换上了。
  view.state.now = {}
  await view.page.keyboard.press('Escape')
  await view.key.click()
  await view.line.waitFor({ state: 'detached' }).catch(() => {})
  check('换上新的，再打开就没有了', await view.line.count() === 0 && await view.panel.locator('section').first().getByRole('button', { name: /^下载/u }).count() === 4)
  const reads = view.state.reads
  await view.page.keyboard.press('Escape')
  await view.key.click()
  await view.page.waitForTimeout(300)
  check('都是新的就不再重看', view.state.reads === reads)
  await view.done()
}

async function wording() {
  const cases = [['停了', { behind: { state: 'stopped', editions: PRINTED } }, STOPPED], ['状态不认识', { behind: { state: 'whatever', editions: PRINTED } }, STOPPED],
    ['都是新的', {}, ''], ['落后的旧款没列出来', { blockEditions: block, behind: { state: 'making', editions: PRINTED } }, ''],
    ['新三款落后', { blockEditions: block, behind: { state: 'making', editions: ['noListening8'] } }, MAKING]]
  for (const [name, extra, expected] of cases) await (await panelWords(name, extra, expected)).done()
}

async function reviewPages() {
  const extra = { behind: { state: 'making', editions: PRINTED } }
  const ops = await open('试卷审核', { extra, query: `view=ops-review&paper=${paperId}&rev=${revisionId}` })
  await ops.page.getByRole('button', { name: 'PDF', exact: true }).click()
  await ops.line.waitFor()
  const seen = await look(ops.line)
  check('试卷审核：同一句、同一个样子', await ops.line.innerText() === MAKING && seen.size === '14px' && seen.muted && !seen.live, JSON.stringify(seen))
  await ops.shot('PDF')
  await ops.page.getByLabel('PDF 版本').selectOption('answerOnly')
  check('试卷审核：换到没落后的那款就没有这行', await ops.line.count() === 0)
  await ops.done()
  const revision = await open('审阅这一版', { extra, query: `view=paper-browse&paperId=${paperId}&reviewRevision=${revisionId}` })
  await revision.line.waitFor()
  const same = await look(revision.line)
  check('审阅某一版：同一句、同一个样子', await revision.line.innerText() === MAKING && same.size === '14px' && same.muted && !same.live, JSON.stringify(same))
  await revision.shot('顶上')
  await revision.page.getByLabel('查看哪款 PDF').selectOption('answerOnly')
  check('审阅某一版：换到没落后的那款就没有这行', await revision.line.count() === 0)
  await revision.done()
}

async function phone() {
  const view = await open('手机', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3, extra: { behind: { state: 'making', editions: PRINTED } } })
  await view.key.tap()
  await view.line.waitFor()
  const inside = await view.line.evaluate(el => { const box = el.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(el)
    return range.getClientRects().length === 1 && box.left >= 0 && box.right <= innerWidth })
  check('手机上一行放得下，不出面板', inside)
  await view.shot('面板')
  await view.done()
}

try {
  await paperPage()
  await Promise.all([wording(), reviewPages(), phone()])
} finally {
  await browser.close()
  await server.close()
}
console.log(`${passed} 过，${failures.length} 不过`)
if (failures.length) { console.error(failures.join('\n')); process.exit(1) }
