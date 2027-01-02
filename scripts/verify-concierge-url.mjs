#!/usr/bin/env node
// 找题页的筛选、排序和搜索词写在地址里（BUB-807），在真页面上走：刷新、后退、前进以后，地址和画面对得上；
// 题库没连上，重试以后接着搜；换了人（没收到登录广播，靠窗口聚焦发现）不沿用上一个人的「用过」。接口是假的，页面是真的。
import assert from 'node:assert/strict'
import path from 'node:path'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const app = path.resolve(import.meta.dirname, '../app')
const pass = name => console.log(`PASS ${name}`)
const group = (id, paper, year) => ({ id, title: `${id} 环保`, source: 's', sourceType: 'real_exam', year, month: 6, region: '', paperName: `${paper}卷`,
  section: '阅读A', passageTitle: `${id} 篇`, summary: `环保 ${id}`, groupType: 'reading', questionCount: 4, difficulty: 'medium', tags: [], topicLabels: [],
  hit: '', answerPreview: '', defaultScore: 8, canonicalPaperId: paper, canAddToDraftPaper: true, draftPaperButtonState: 'add', currentDraftPaperId: null,
  printUnavailableReason: null })
const GROUPS = [group('a1', 'pa', 2023), group('a2', 'pa', 2023), group('b1', 'pb', 2025), group('c1', 'pc', 2024)]
const user = id => ({ id, username: id, role: 'member', accountKind: 'human', accountType: 'teacher', capabilities: [], limits: {} })

const server = await createServer({ root: app, configFile: path.join(app, 'vite.config.ts'), logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: { ignored: () => true } } })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({ headless: true, channel: 'chromium' })

async function open(options, url, run) {
  const api = { user: null, used: { groupIds: ['a1'], paperIds: ['pb'] }, usedDown: false, bankDown: false, searches: [], ...options }
  const context = await browser.newContext()
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  await context.route('**/api/**', route => {
    const target = new URL(route.request().url())
    const reply = (json, status = 200) => route.fulfill({ status, json }).catch(() => {})
    switch (target.pathname) {
      case '/api/auth/me': return reply(api.user ? { authRequired: true, user: api.user } : { authRequired: false, user: null })
      case '/api/question-groups': return api.bankDown ? reply({ error: 'x' }, 500) : reply({ questionGroups: GROUPS })
      case '/api/used-groups': return api.usedDown ? reply({ error: 'x' }, 500) : reply(api.used)
      case '/api/search/groups': {
        const q = target.searchParams.get('q')
        api.searches.push(q)
        const ids = q === '乙' ? ['b1', 'a1'] : ['a1', 'a2', 'c1', 'b1']
        return reply({ version: '1', parsed: { family: null, genre: null, year: null, sectionLetters: [], unsupported: null, text: q }, relaxed: [],
          hits: ids.map(groupId => ({ groupId, matchedFields: ['profile'], matchedSegments: [q] })) })
      }
      default: return reply({ error: 'nf' }, 404)
    }
  })
  const input = page.locator('.concierge-intent-input')
  const see = async (name, { search, query, summary }) => {
    await page.waitForFunction(([search, query, summary]) => decodeURIComponent(location.search) === search
      && document.querySelector('.concierge-intent-input')?.value === query
      && (document.querySelector('.concierge-results-summary')?.textContent ?? '无结果栏').endsWith(summary), [search, query, summary])
      .catch(async () => assert.fail(`${name}：${JSON.stringify({ search: decodeURIComponent(new URL(page.url()).search), query: await input.inputValue(),
        summary: await page.locator('.concierge-results-summary').allTextContents() })}`))
    pass(name)
  }
  await page.goto(origin + url)
  await run({ api, page, see, search: async q => { await input.fill(q); await input.press('Enter') } })
  await context.close()
}

try {
  await open({}, `/?f.q=${encodeURIComponent('甲')}&f.unused=1&f.sort=newest`, async ({ api, page, see }) => {
    const kept = { search: '?f.q=甲&f.unused=1&f.sort=newest', query: '甲', summary: ' 2 个篇章，用过的 2 篇没列' }
    await see('打开带搜索词的地址，照着搜', kept)
    assert.deepEqual(api.searches, ['甲'], '打开时只搜一次')
    // 命中次序是 a2（2023）、c1（2024）：按最新时 c1 在前。
    assert.match(await page.locator('.concierge-paper-row').first().innerText(), /2024/)
    pass('按最新：考试时间近的在前')
    await page.reload()
    await see('刷新后词、筛选、排序都在', kept)
    await page.locator('.concierge-intent-input').press('Escape')
    await page.waitForFunction(() => !location.search.includes('f.q'))
    pass('清掉搜索，地址里的词也没了')
  })
  await open({}, '/', async ({ page, see, search }) => {
    await page.locator('.concierge-browse-entry').click()
    await page.locator('.concierge-browse-chips').first().waitFor()
    await search('乙')
    const results = { search: '?view=browse&f.q=乙', query: '乙', summary: ' 2 个篇章' }
    await see('浏览页里搜', results)
    await page.goBack()
    await see('后退到首页：不再停在搜索结果上', { search: '', query: '', summary: '无结果栏' })
    await page.goForward()
    await see('前进：搜索结果回来', results)
  })
  await open({}, '/', async ({ api, page, see, search }) => {
    await page.locator('.concierge-browse-entry').click()
    await page.locator('.concierge-browse-chips').first().waitFor()
    await search('乙')
    await page.waitForFunction(() => location.search.includes('f.q'))
    api.bankDown = true
    await page.reload()
    const retry = page.getByRole('button', { name: '重试' }).first()
    await retry.waitFor()
    await page.goBack()
    await see('题库没连上时后退：等着搜的词不带到首页', { search: '', query: '', summary: '无结果栏' })
    api.bankDown = false
    api.searches.length = 0
    await retry.click()
    await page.locator('.concierge-browse-entry').waitFor()
    await see('题库连上后首页还是首页', { search: '', query: '', summary: '无结果栏' })
    assert.deepEqual(api.searches, [])
  })
  await open({ bankDown: true }, `/?f.q=${encodeURIComponent('甲')}`, async ({ api, page, see }) => {
    const retry = page.getByRole('button', { name: '重试' }).first()
    await retry.waitFor()
    api.bankDown = false
    await retry.click()
    await see('题库没连上，重试后接着搜', { search: '?f.q=甲', query: '甲', summary: ' 4 个篇章' })
  })
  await open({ user: user('u1'), used: { groupIds: ['a1', 'a2', 'c1'], paperIds: ['pb'] } }, `/?f.q=${encodeURIComponent('甲')}&f.unused=1`, async ({ api, page }) => {
    await page.getByText('这次搜到的题，你都用过了。').waitFor()
    pass('全用过时说明原因')
    Object.assign(api, { user: user('u2'), used: { groupIds: [], paperIds: [] }, usedDown: true })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.getByText('没取到你用过哪些题，下面列的是全部').waitFor()
    assert.equal(await page.getByText('你都用过了').count(), 0)
    pass('换了人：不沿用上一个人的「用过」')
  })
} finally {
  await browser.close()
  await server.close()
}
