#!/usr/bin/env node
/**
 * BUB-803 常见网站该有的几样小功能，真浏览器、真页面，接口是假的（vite 开发服务器，不起后端）。
 *
 * 防住的错：
 *   1. 点标志回不了首页；已在首页标志还做成链接；搜索过、筛选过以后点标志回不到干净的首页；整页刷新。
 *   2. 每页标签都叫「獭石 · 英语题库」，开几个标签分不清；新加的页面忘了起名；有人绕开 documentTitle.ts 直接写 document.title。
 *   3. 顶栏入口、「看整卷」中键和 ⌘ / Ctrl 点开不了新标签，或者普通点击变成整页刷新。
 *   4. 长列表回不到顶；「回到顶部」压住草稿卷键。
 *   5. 键盘第一下 Tab 没有「跳到正文」；顶栏入口不是导航区。
 *   6. 登录密码框不能显示。
 *   7. 按 / 进不了搜索框，或者正在打字时被抢走。
 *   8. 卷名打到一半点标志（手机上是头像菜单「回首页」）离开草稿卷，改动丢了。
 *
 * SITE_BASICS_BREAK=logo|title|links|paper-link|skip|nav|back-to-top|password|slash|draft|phone-home：
 * 加载时把那一项功能拿掉，用来证明这个检查会红；--prove 把每一项都拿掉跑一遍，有一项没红就算失败。
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const src = path.join(root, 'app/src')
const read = file => readFileSync(path.join(src, file), 'utf8')

// 每一项：该变红的那条检查（名字里的一段）、改哪个文件、把哪一句换成什么。换不到就报错，免得代码改了名字以后「拿掉」变成空话。
const BREAKS = {
  logo: ['点标志', 'components/AppTopbar.tsx', 'if (!onGoHome) return children', 'return children'],
  title: ['标签名跟着换', 'components/documentTitle.ts', 'document.title = formatDocumentTitle(', 'void formatDocumentTitle('],
  links: ['开新标签，本页不动', 'shared-ui/linkClick.ts', 'event.button === 0 && !event.metaKey && !event.ctrlKey', 'event.button === 0'],
  'paper-link': ['「看整卷」', 'concierge/ConciergePaperRow.tsx', 'href={paperBrowseHref(', 'data-href={paperBrowseHref('],
  skip: ['跳到正文', 'components/AppTopbar.tsx', '<SkipToMain />', '{null}'],
  nav: ['导航区', 'components/AppTopbar.tsx', '<nav className="topbar-nav" aria-label="主导航">', '<nav className="topbar-nav" role="presentation">'],
  'back-to-top': ['回到顶部', 'shared-ui/BackToTop.tsx', 'if (!shown) return null', 'return null'],
  password: ['登录密码', 'auth/LoginPage.tsx', "type={passwordShown ? 'text' : 'password'}", "type={passwordShown ? 'password' : 'password'}"],
  slash: ['按 / 进搜索框', 'concierge/useSlashToSearch.ts', 'isTyping(event.target) || ', ''],
  draft: ['改动存上了', 'features/draft-paper/DraftPaperWorkbench.tsx', '      flushTitleRef.current()\n      session.invalidate()', '      session.invalidate()'],
  'phone-home': ['头像菜单', 'components/AppTopbar.tsx', "...(props.onGoHome ? [{ key: 'home'", "...(false && props.onGoHome ? [{ key: 'home'"],
}

if (process.argv.includes('--prove')) {
  const jobs = Object.keys(BREAKS)
  const missed = []
  await Promise.all([0, 1].map(async () => {
    for (let name = jobs.shift(); name; name = jobs.shift()) {
      let output = ''
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, SITE_BASICS_BREAK: name } })
      child.stdout.on('data', chunk => { output += chunk })
      child.stderr.on('data', chunk => { output += chunk })
      await new Promise(resolve => child.once('close', resolve))
      const reds = output.split('\n').filter(line => line.startsWith('FAIL ') && line.includes(BREAKS[name][0]))
      if (!reds.length) missed.push(name)
      console.log(`${reds.length ? 'RED' : 'MISSED'} 拿掉 ${name}：${reds.join(' / ').slice(0, 300) || output.slice(-300)}`)
    }
  }))
  if (missed.length) { console.error(`拿掉以后没变红：${missed.join('、')}`); process.exit(1) }
  console.log(`PASS 拿掉 ${Object.keys(BREAKS).length} 项里的任何一项，检查都会红`)
  process.exit(0)
}

const broken = process.env.SITE_BASICS_BREAK
if (broken && !BREAKS[broken]) throw new Error(`没有这一项：${broken}`)

const failures = []
async function check(name, run) {
  try { await run(); console.log(`PASS ${name}`) } catch (error) {
    failures.push(name)
    console.error(`FAIL ${name}：${error.message.split('\n').slice(0, 4).join(' ')}`)
  }
}

// ── 不用浏览器的两条：起名字只有一个地方，每个页面都有名字 ──
await check('只有 documentTitle.ts 写 document.title', () => {
  const offenders = readdirSync(src, { recursive: true }).filter(file => /\.tsx?$/.test(file) && !/\.test\./.test(file)
    && !file.endsWith('documentTitle.ts') && /document\.title\s*=[^=]/.test(read(file)))
  assert.deepEqual(offenders, [])
})
await check('App 和 main 认得的每个页面都有标签名', async () => {
  const { formatDocumentTitle, pageTitleOf } = await import(pathToFileURL(path.join(src, 'components/documentTitle.ts')).href)
  const views = new Set([...read('App.tsx').matchAll(/\bview === '([a-z-]+)'/g), ...read('main.tsx').matchAll(/params\.get\('view'\) === '([a-z-]+)'/g)].map(match => match[1]))
  assert.ok(views.size >= 20, `只认出 ${views.size} 个页面`)
  assert.deepEqual([...views].filter(view => !pageTitleOf(view)), [])
  assert.equal(formatDocumentTitle('  2026  卷 '), '2026 卷 · 獭石')
  assert.equal(formatDocumentTitle(null), '獭石 · 英语题库')
})

// ── 浏览器 ──
const cacheDir = mkdtempSync(path.join(tmpdir(), 'eqb-site-basics-'))
const server = await createServer({
  root: path.join(root, 'app'), cacheDir, logLevel: 'error',
  server: { port: 0, host: '127.0.0.1', hmr: false, watch: null },
  plugins: [{
    name: 'site-basics-break', enforce: 'pre',
    load(id) {
      if (!broken || id !== path.join(src, BREAKS[broken][1])) return null
      const code = readFileSync(id, 'utf8')
      const [, , from, to] = BREAKS[broken]
      if (!code.includes(from)) throw new Error(`拿不掉 ${broken}：${BREAKS[broken][1]} 里没有这一句了`)
      return code.replaceAll(from, to)
    },
  }],
})
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({ headless: true, channel: 'chromium' })

const user = { id: 'u-owner', username: 'teacher', role: 'owner', accountKind: 'human' }
const PAPERS = 60
const groups = Array.from({ length: PAPERS }, (_, index) => ({
  id: `g${index}`, canonicalPaperId: `paper-${index}`, canonicalPublishedAt: new Date(Date.UTC(2026, 10, 1) - index * 3600_000).toISOString(),
  paperName: `检查用试卷 ${index}`, title: `检查用篇章 ${index}`, passageTitle: `Passage ${index}`, source: 'check', sourceType: 'mock',
  year: index % 2 ? 2025 : 2026, month: 11, region: '福建', section: '阅读', summary: '', groupType: 'reading', questionCount: 4, difficulty: 'medium',
  tags: [], topicLabels: [], hit: '', answerPreview: '', defaultScore: 10, currentDraftPaperId: null, canAddToDraftPaper: true,
  draftPaperButtonState: 'add', printUnavailableReason: null,
}))

async function open(url, { phone = false, signedIn = true } = {}) {
  const context = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1470, height: 801 } })
  const draft = { id: 'A', title: '原卷', itemCount: 1, totalQuestions: 1, printForm: 'a4', printHtml: '', studentLabel: null, isCurrent: true, updatedAt: '2027-01-01T00:00:00.000Z',
    items: [{ id: 'A-1', draftPaperId: 'A', groupId: 'g0', orderIndex: 1, pageBreakBefore: false, printReady: true,
      questionGroup: { id: 'g0', title: 'Group', groupType: 'reading', questionCount: 1 } }] }
  await context.route('**/paper-assets/**', route => route.fulfill({ status: 404, body: '' }))
  await context.route('**/api/**', route => {
    const request = route.request(), { pathname, search } = new URL(request.url())
    const json = value => route.fulfill({ json: value })
    if (pathname === '/api/auth/me') return json({ authRequired: true, user: signedIn ? user : null })
    if (pathname === '/api/auth/login') return route.fulfill({ status: 401, json: { error: 'invalid_credentials' } })
    if (pathname === '/api/question-groups') return json({ questionGroups: groups })
    if (pathname === '/api/draft-papers/current') return json({ draftPaper: search.includes('summary') ? { id: 'A', title: draft.title, itemCount: 1, count: 1 } : draft })
    if (pathname === '/api/draft-papers') return json({ draftPapers: [draft] })
    if (pathname.endsWith('/pagination')) return json({ pageCount: 1, pageBreakSuggestions: [],
      paginatedHtml: '<html><body><div class="preview-page" style="height:1100px"><section data-group-id="g0">g0</section></div></body></html>' })
    if (pathname.startsWith('/api/draft-papers/')) {
      if (request.method() === 'PATCH' || request.method() === 'PUT') Object.assign(draft, request.postDataJSON())
      return json({ draftPaper: draft })
    }
    if (pathname === '/api/vocabulary-notebook/papers') return json({ papers: [] })
    if (pathname === '/api/my-space') return json({ folders: [], artifacts: [] })
    return route.fulfill({ status: 404, json: { error: 'Not mocked' } })
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  await page.goto(origin + url)
  await page.evaluate(() => { window.__sameDocument = true })
  return { page, context, draft }
}
const sameDocument = page => page.evaluate(() => window.__sameDocument === true)
const titleIs = (page, title) => page.waitForFunction(want => document.title === want, title).catch(async () =>
  assert.fail(`标签名应是「${title}」，现在是「${await page.title()}」`))
const logo = page => page.getByRole('link', { name: '獭石，回首页' })
const nav = page => page.getByRole('navigation', { name: '主导航' })
/** 点一下会不会开新标签，开的是哪里。 */
async function newTab(context, click) {
  const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 5000 }), click()])
  await tab.waitForURL(url => url.href !== 'about:blank')
  const url = new URL(tab.url())
  await tab.close()
  return url
}

const checks = {
  '首页的标志不是链接，搜索后点它回到干净的首页': async () => {
    const { page, context } = await open('/')
    const input = page.locator('input.concierge-intent-input')
    await input.waitFor()
    assert.equal(await logo(page).count(), 0)
    await input.fill('检查用试卷 7')
    await input.press('Enter')
    await logo(page).waitFor()
    await input.press('Escape')
    await logo(page).waitFor({ state: 'detached' })
    await input.fill('检查用试卷 7')
    await input.press('Enter')
    await logo(page).click()
    await page.waitForFunction(() => document.querySelector('input.concierge-intent-input')?.value === '')
    assert.equal(await logo(page).count(), 0)
    assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, '/')
    assert.ok(await sameDocument(page), '整页刷新了')
    await context.close()
  },
  '筛选着点标志回到干净的首页，再后退、前进，画面跟着地址走': async () => {
    const { page, context } = await open('/?view=browse&f.year=2025')
    const year = page.locator('.concierge-browse-chip', { hasText: '2025' }).first()
    await year.waitFor()
    const filtered = () => page.waitForFunction(() => location.search.includes('f.year=2025')
      && [...document.querySelectorAll('.concierge-browse-chip[aria-pressed="true"]')].some(chip => chip.textContent.includes('2025')))
    const clean = async () => {
      await page.locator('.home-sections').waitFor()
      assert.equal(new URL(page.url()).search, '')
      assert.equal(await logo(page).count(), 0)
      assert.equal(await page.locator('.concierge-browse-chip').count(), 0)
    }
    await filtered()
    await logo(page).click()
    await clean()
    await page.goBack()
    await filtered()
    await page.goForward()
    await clean()
    await context.close()
  },
  '个人空间入口：换了去处的页，中键开的也是那一处': async () => {
    const { page, context } = await open('/?view=listening-today')
    const space = nav(page).getByRole('link', { name: '个人空间' })
    await space.waitFor()
    const middle = await newTab(context, () => space.click({ button: 'middle' }))
    await space.click()
    await page.waitForURL(url => url.searchParams.get('view') === 'my-space')
    assert.equal(new URL(page.url()).search, middle.search)
    await context.close()
  },
  '从子页点标志回首页：不整页刷新，标签名跟着换': async () => {
    const { page, context } = await open('/?view=vocabulary-notebook')
    await titleIs(page, '生词本 · 獭石')
    await nav(page).getByRole('link', { name: '个人空间' }).click()
    await titleIs(page, '个人空间 · 獭石')
    await logo(page).click()
    await page.locator('input.concierge-intent-input').waitFor()
    await titleIs(page, '獭石 · 英语题库')
    assert.equal(new URL(page.url()).search, '')
    await page.goBack()
    await titleIs(page, '个人空间 · 獭石')
    assert.ok(await sameDocument(page), '整页刷新了')
    await context.close()
  },
  '顶栏入口和标志：中键、Ctrl、⌘ 点开新标签，本页不动': async () => {
    const { page, context } = await open('/?view=browse')
    const space = nav(page).getByRole('link', { name: '个人空间' })
    await space.waitFor()
    for (const options of [{ button: 'middle' }, { modifiers: ['ControlOrMeta'] }]) {
      assert.equal((await newTab(context, () => space.click(options))).search, '?view=my-space')
      assert.equal((await newTab(context, () => nav(page).getByRole('link', { name: '獭獭词典' }).click(options))).search, '?view=word')
      assert.equal((await newTab(context, () => logo(page).click(options))).search, '')
    }
    // Mac 上的 ⌘：这里的 Chromium 不拿它开标签，只看页面有没有把这一下让给浏览器。
    const handedOver = await space.evaluate(element => {
      let prevented = null
      window.addEventListener('click', event => { prevented = event.defaultPrevented; event.preventDefault() }, { once: true })
      element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))
      return prevented === false
    })
    assert.ok(handedOver, '⌘ 点被页面拦下了')
    assert.equal(new URL(page.url()).search, '?view=browse')
    await context.close()
  },
  '「看整卷」中键开新标签，普通点击在本页打开': async () => {
    const { page, context } = await open('/?view=browse')
    const openPaper = page.locator('.concierge-open-paper').first()
    await openPaper.waitFor()
    const wanted = await openPaper.getAttribute('data-open-paper-id')
    const url = await newTab(context, () => openPaper.click({ button: 'middle' }))
    assert.equal(url.searchParams.get('view'), 'paper-browse')
    assert.equal(url.searchParams.get('paperId'), wanted)
    await openPaper.click()
    await page.waitForURL(now => now.searchParams.get('view') === 'paper-browse' && now.searchParams.get('paperId') === wanted)
    assert.ok(await sameDocument(page), '整页刷新了')
    await context.close()
  },
  '第一下 Tab 是「跳到正文」，回车后焦点进正文；顶栏入口在导航区里': async () => {
    const { page, context } = await open('/?view=vocabulary-notebook')
    // 等内容落定：加载中换页面壳时顶栏会重挂一次。
    await page.getByText('看卷时选中单词').first().waitFor()
    assert.equal(await nav(page).getByRole('link', { name: '试卷审核' }).count(), 1)
    const skip = page.getByRole('link', { name: '跳到正文' })
    assert.ok(!await skip.evaluate(element => element.getBoundingClientRect().bottom > 0 && getComputedStyle(element).opacity !== '0'
      && element.getBoundingClientRect().width > 2), '平时不该露出来')
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), '跳到正文')
    await page.waitForTimeout(250)
    const box = await skip.boundingBox()
    assert.ok(box && box.y >= 0 && box.height >= 24 && box.width > 40, `拿到焦点时看不见 ${JSON.stringify(box)}`)
    const before = page.url()
    await page.keyboard.press('Enter')
    assert.ok(await page.evaluate(() => document.activeElement?.closest('main, [role="main"]') !== null), '焦点没进正文')
    assert.equal(page.url(), before)
    await context.close()
  },
  '长列表滚过两屏才出「回到顶部」，不压住草稿卷键': async () => {
    for (const phone of [false, true]) {
      const { page, context } = await open('/?view=browse', { phone })
      const toTop = page.getByRole('button', { name: '回到顶部' })
      await page.locator('.concierge-open-paper').first().waitFor()
      await page.locator('.basket-chip').waitFor()
      await page.evaluate(() => window.scrollTo(0, innerHeight * 1.5))
      await page.waitForTimeout(200)
      assert.equal(await toTop.count(), 0)
      await page.evaluate(() => window.scrollTo(0, innerHeight * 2.5))
      await toTop.waitFor()
      const [a, b] = [await toTop.boundingBox(), await page.locator('.basket-chip').boundingBox()]
      assert.ok(a.y + a.height <= b.y || a.x + a.width <= b.x, `压住了草稿卷键 ${JSON.stringify([a, b])}`)
      // 有吸底操作条的页（本卷词汇、语法考点，手机上）：条把自己的高度写在根元素上，这个键抬到条的上方。
      const lifted = await page.evaluate(() => {
        const key = document.querySelector('.eqb-back-to-top'), before = key.getBoundingClientRect().bottom
        document.documentElement.style.setProperty('--eqb-sticky-bar-height', '60px')
        const after = key.getBoundingClientRect().bottom
        document.documentElement.style.removeProperty('--eqb-sticky-bar-height')
        return before - after
      })
      assert.equal(Math.round(lifted), 60, '没给吸底操作条让位')
      await toTop.click()
      await page.waitForFunction(() => scrollY === 0)
      await toTop.waitFor({ state: 'detached' })
      await context.close()
    }
  },
  '登录密码能显示，再点一下藏回去': async () => {
    const { page, context } = await open('/', { signedIn: false })
    const field = page.locator('#login-password')
    await field.fill('secret')
    await page.getByRole('button', { name: '显示密码' }).click()
    assert.equal(await field.getAttribute('type'), 'text')
    assert.equal(await field.inputValue(), 'secret')
    await page.getByRole('button', { name: '隐藏密码' }).click()
    assert.equal(await field.getAttribute('type'), 'password')
    await context.close()
  },
  '首页和浏览页按 / 进搜索框，正在打字时照常打出来': async () => {
    for (const url of ['/', '/?view=browse']) {
      const { page, context } = await open(url)
      const input = page.locator('input.concierge-intent-input')
      await input.waitFor()
      // 题库还在读时搜索框是禁用的，等它能用。
      await page.waitForFunction(() => document.querySelector('input.concierge-intent-input')?.disabled === false)
      await input.evaluate(element => element.blur())
      await page.keyboard.press('/')
      assert.ok(await input.evaluate(element => document.activeElement === element), `${url} 没进搜索框`)
      assert.equal(await input.inputValue(), '', '斜杠打进了框里')
      await page.keyboard.type('a/b')
      assert.equal(await input.inputValue(), 'a/b')
      await context.close()
    }
  },
  '卷名打到一半点标志离开草稿卷，改动存上了': async () => {
    const { page, context, draft } = await open('/?view=draft-paper&draftPaperId=A')
    await page.getByRole('button', { name: /^卷名/ }).click()
    await page.locator('input:focus').fill('改到一半')
    await logo(page).click()
    await page.locator('input.concierge-intent-input').waitFor()
    await page.waitForTimeout(300)
    assert.equal(draft.title, '改到一半')
    await context.close()
  },
  '手机草稿卷从头像菜单回首页': async () => {
    const { page, context } = await open('/?view=draft-paper&draftPaperId=A', { phone: true })
    // 卷读出来时顶栏会重挂一次，开着的菜单跟着收掉，等它落定再点。
    await titleIs(page, '原卷 · 獭石')
    await page.getByRole('button', { name: /^账号/ }).click()
    await page.getByRole('menuitem', { name: '回首页' }).click()
    await page.locator('input.concierge-intent-input').waitFor()
    assert.ok(await sameDocument(page), '整页刷新了')
    await context.close()
  },
}

try {
  // 先开一页让 Vite 把依赖编好，再三个一起跑。
  const warm = await browser.newPage()
  await warm.goto(origin, { timeout: 90_000 })
  await warm.close()
  const jobs = Object.entries(checks)
  await Promise.all([0, 1, 2].map(async () => { for (let job = jobs.shift(); job; job = jobs.shift()) await check(...job) }))
} finally {
  await browser.close()
  await server.close()
  rmSync(cacheDir, { recursive: true, force: true })
}
if (failures.length) { console.error(`FAIL ${failures.length} 项`); process.exit(1) }
console.log('PASS 常见网站的小功能都在')
