#!/usr/bin/env node
// 改进日志（BUB-639）在真页面上走一遍：真服务器（要登录的模式）、真前端、真 Chromium。
//   学生扫码听写页（不登录）：断网时先不发、连上再发；抛错、渲染出错、代码块加载失败各一条，同一个错只记一次，
//     一次打开最多 20 条；离开时补报按下后卡住的一次；日志里没有分享码。
//     渲染出错有兜底页，重新加载能恢复。
//   老师：点个人空间时代码取不到，有兜底页，后退和重新加载都能恢复；整卷双击点词、词典搜一个没有的词、断网查词；草稿卷删一篇再撤销，各有对应的一条，没有账号。
//   接口回 500、总开关关掉：页面照常；关掉后服务器一条不写，页面这次打开不再发。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { seedConfirmedCanonicalDraftFixture } from './lib/canonicalDraftE2eFixture.mjs'
import { checkDataRoots } from './lib/checkDataRoots.mjs'
import { cleanupDraftBrowserFixture } from './lib/cleanupDraftBrowserFixture.mjs'
import { waitForDictionary } from './lib/dictionaryReady.mjs'

const root = path.resolve(import.meta.dirname, '..')
const temp = mkdtempSync(path.join(tmpdir(), 'eqb-improvement-log-'))
const logDir = checkDataRoots(temp).QUESTION_BANK_IMPROVEMENT_LOG_ROOT
const env = { ...process.env, ...checkDataRoots(temp), QUESTION_BANK_DB: path.join(temp, 'bank.sqlite'), USER_DATA_DB: path.join(temp, 'users.sqlite'),
  QUESTION_BANK_PAPER_ASSET_ROOT: path.join(temp, 'assets') }
const GROUPS = ['group-2026-i-reading-a', 'group-2026-i-reading-b', 'group-2026-i-reading-c']
const USERNAME = 'improvement-teacher'
const PASSWORD = 'improvement-teacher-pw-1'
const STUDENT_LABEL = '李小满'
const SHARE_CODE = 'K7M2QX'
const children = []
// 10 秒静音（8 kHz 单声道 16 位）。
const WAV = Buffer.alloc(44 + 160_000)
WAV.write('RIFF', 0); WAV.writeUInt32LE(WAV.length - 8, 4); WAV.write('WAVEfmt ', 8)
WAV.writeUInt32LE(16, 16); WAV.writeUInt16LE(1, 20); WAV.writeUInt16LE(1, 22)
WAV.writeUInt32LE(8000, 24); WAV.writeUInt32LE(16000, 28); WAV.writeUInt16LE(2, 32); WAV.writeUInt16LE(16, 34)
WAV.write('data', 36); WAV.writeUInt32LE(160_000, 40)
const pass = name => console.log(`PASS ${name}`)

const read = () => (existsSync(logDir) ? readdirSync(logDir) : []).flatMap(name => readFileSync(path.join(logDir, name), 'utf8')
  .split('\n').filter(Boolean).map(line => ({ log: name.replace(/-\d{4}-.*$/, ''), ...JSON.parse(line) })))
async function waitForEntry(label, matches) {
  const deadline = Date.now() + 10_000
  for (;;) {
    const found = read().filter(matches)
    if (found.length) return found
    if (Date.now() > deadline) assert.fail(`没有等到：${label}\n${JSON.stringify(read(), null, 1)}`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

async function startApi(port, extra = {}) {
  const child = spawn(process.execPath, ['server/api.mjs'], { cwd: root, detached: true, stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...env, QUESTION_BANK_API_PORT: String(port), ...extra } })
  children.push({ child, closed: new Promise(resolve => child.once('close', resolve)) })
  const origin = `http://127.0.0.1:${port}`
  for (const deadline = Date.now() + 30_000; ;) {
    if (await fetch(`${origin}/api/health`).then(response => response.ok, () => false)) return origin
    if (Date.now() > deadline) assert.fail('服务器没起来')
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}
// 离开页面时的上报不能和 page.route 一起测：拦截开着时，Playwright 会把页面关掉那一下发出的请求弄丢（实测 20 次丢 14 次；
// 不拦截时 40 次全到）。录音那几步的假回应从这里出，不拦截页面。
let fakeAnswer = null
const startVite = async api => {
  const vite = await createServer({ root: path.join(root, 'app'), logLevel: 'error',
    plugins: [{ name: 'fake-answers', configureServer: server => { server.middlewares.use((request, response, next) => {
      if (!fakeAnswer?.(request.url, response)) next()
    }) } }],
    server: { port: 0, host: '127.0.0.1', proxy: Object.fromEntries(['/api', '/paper-assets', '/user-space'].map(prefix =>
      [prefix, { target: api, changeOrigin: false }])) } }) // 保留页面自己的 Host，卷面查词要核对同源
  await vite.listen()
  return { vite, base: `http://127.0.0.1:${vite.httpServer.address().port}` }
}
const throwLater = (page, message) => page.evaluate(text => { setTimeout(() => { throw new TypeError(text) }, 0) }, message)
const dictationUrl = base => `${base}/?view=listening-dictation&code=${SHARE_CODE}`

async function guestFlow(browser, base) {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  const reports = []
  page.on('request', request => { if (request.url().endsWith('/api/client-log')) reports.push(request.postDataJSON()) })

  let release
  const held = new Promise(resolve => { release = resolve })
  await page.route('**/api/public/listening-dictations/**', async route => { await held; await route.abort('internetdisconnected') })
  const asked = page.waitForRequest('**/api/public/listening-dictations/**')
  await page.goto(dictationUrl(base))
  await asked
  await context.setOffline(true)
  release()
  await page.getByText('听写单暂时打不开').waitFor()
  await page.waitForTimeout(1_500)
  assert.equal(reports.length, 0, '断网时先留在内存里')
  await context.setOffline(false)
  const [offline] = await waitForEntry('扫码页断网', entry => entry.event === 'network')
  assert.deepEqual([offline.accountType, offline.view, offline.device, offline.path], ['guest', 'listening-dictation', 'phone', '/api/public/listening-dictations/:p'])
  pass('学生扫码页断网：连上以后才发，记 guest，没有分享码')

  await throwLater(page, 'boomOne is not defined'); await throwLater(page, 'boomOne is not defined')
  const [thrown] = await waitForEntry('抛出的错', entry => entry.message === 'boomOne is not defined')
  assert.equal(thrown.name, 'TypeError')
  for (let index = 0; index < 30; index += 1) await throwLater(page, `flood.${'abcdefghijklmnopqrstuvwxyzABCD'[index]} is not a function`)
  await page.waitForTimeout(2_000)
  const mine = read().filter(entry => entry.visit === thrown.visit)
  assert.equal(mine.filter(entry => entry.message === 'boomOne is not defined').length, 1, '同一个错只记一次')
  assert.equal(mine.length, 20, '一次打开最多 20 条')
  pass('抛出的错记一次；一次打开最多 20 条')

  // 渲染时出错（接口给了一条空的句子）：React 没接住的错也要记到，位置指到本站脚本。
  await page.unroute('**/api/public/listening-dictations/**')
  await page.route('**/api/public/listening-dictations/**', route => route.fulfill({ json: { title: 'x', count: 1, items: [null], audio: { url: '/x.mp3', type: 'audio/mpeg' } } }))
  await page.goto(dictationUrl(base))
  const [render] = await waitForEntry('渲染出错', entry => entry.event === 'error' && entry.visit !== thrown.visit)
  assert.match(render.at || '', /features\/listening-dictation\/\w+\.tsx?:\d+:\d+$/)
  // 错误边界接住以后（BUB-708）照样要记到；页面换成「页面暂时打不开」，修好后点「重新加载」能回来。
  await page.getByText('页面暂时打不开').waitFor()
  await page.unroute('**/api/public/listening-dictations/**')
  await page.getByRole('button', { name: '重新加载' }).click()
  await page.getByText('没有找到这份听写单').waitFor()
  pass('渲染报错：有兜底页不空白，记到了，带位置；重新加载能恢复')

  await page.route('**/PublicListeningDictationPage.tsx*', route => route.abort())
  await page.goto(dictationUrl(base))
  const [chunk] = await waitForEntry('代码块加载失败', entry => entry.event === 'chunk')
  assert.equal(chunk.file, 'PublicListeningDictationPage.tsx')
  await page.unroute('**/PublicListeningDictationPage.tsx*')
  pass('页面代码块加载失败记到了')

  // 按一下卡 900 毫秒；INP 到离开页面才定，离开时要发得出去。等浏览器记下这次卡顿再离开：走得太早本来就没有记录。
  await page.unroute('**/api/public/listening-dictations/**')
  const vitals = page.waitForResponse(/web-vitals/)
  await page.goto(dictationUrl(base))
  await page.getByText('没有找到这份听写单').waitFor()
  await vitals
  await page.waitForTimeout(500)
  await page.evaluate(() => {
    window.slowPress = new Promise((resolve, reject) => { setTimeout(reject, 10_000, new Error('浏览器没记下按下后的卡顿')); new PerformanceObserver(list => {
      if (list.getEntries().some(entry => entry.name === 'pointerdown' && entry.duration >= 800)) resolve()
    }).observe({ type: 'event', durationThreshold: 16 }) })
    document.body.addEventListener('pointerdown', () => { const end = performance.now() + 900; while (performance.now() < end); }, { once: true })
  })
  await page.mouse.click(200, 300)
  await page.evaluate(() => window.slowPress)
  await page.waitForTimeout(500)
  await page.goto('about:blank')
  const [inp] = await waitForEntry('按下后卡住', entry => entry.kind === 'inp')
  assert.ok(inp.ms >= 800, `INP ${inp.ms}`)
  pass('按下后卡住 0.9 秒，离开页面时报了')

  // 录音 6 秒才来：放上时报缓冲多久；等不及关页面也报；取不到报放不出来。
  const sheet = JSON.stringify({ title: 'x', mode: 'cloze', count: 1,
    audio: { url: '/rec/sheet.wav', codec: 'wav', duration: 10 }, items: [{ no: 1, available: true, start: 1, end: 9 }] })
  const listen = async audioAnswer => {
    fakeAnswer = (url, response) => {
      if (url.startsWith('/api/public/listening-dictations/')) response.setHeader('content-type', 'application/json').end(sheet)
      else if (url.startsWith('/rec/sheet.wav')) audioAnswer(response)
      else return false
      return true
    }
    await page.goto(dictationUrl(base))
    await page.getByRole('button', { name: '听这一句' }).click()
  }
  const audioEntries = kind => read().filter(entry => entry.event === 'audio' && entry.kind === kind)
  await listen(response => setTimeout(() => response.setHeader('content-type', 'audio/wav').end(WAV), 6_500))
  const [waited] = await waitForEntry('缓冲太久', entry => entry.event === 'audio')
  assert.deepEqual([waited.kind, waited.view, waited.accountType], ['buffering', 'listening-dictation', 'guest'])
  assert.ok(waited.ms > 5_000 && waited.ms < 9_000, `${waited.ms}`)
  await listen(() => {})
  await page.waitForTimeout(6_500)
  await page.goto('about:blank')
  await waitForEntry('等不及关页面', () => audioEntries('buffering').length === 2)
  await listen(response => response.destroy())
  await waitForEntry('录音放不出来', entry => entry.event === 'audio' && entry.kind === 'failed')
  assert.equal(audioEntries('failed').length, 1)
  fakeAnswer = null
  pass('录音缓冲太久、放不出来都记到了，关页面也不漏')

  // 上报接口一直回 500：隔 15、30、60、120 秒重试，满 5 次停。
  let tries = 0
  await page.route('**/api/client-log', route => { tries += 1; return route.fulfill({ status: 500, json: { error: 'x' } }) })
  await page.clock.install()
  await page.goto(dictationUrl(base))
  await page.getByText('没有找到这份听写单').waitFor()
  await page.evaluate(() => { void Promise.reject(new TypeError('serverDown is not defined')) }) // 假时钟会吞掉定时器里抛的错
  for (const [index, wait] of [2_000, 16_000, 31_000, 61_000, 121_000].entries()) {
    await page.clock.runFor(wait)
    for (const deadline = Date.now() + 5_000; tries <= index && Date.now() < deadline;) await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(tries, index + 1)
    await page.waitForTimeout(100)
  }
  await page.clock.runFor(1_000_000)
  assert.equal(tries, 5)
  await page.getByText('没有找到这份听写单').waitFor()
  assert.equal(read().filter(entry => entry.message === 'serverDown is not defined').length, 0)
  pass('报错接口回 500：页面照常，重试 5 次后停')
  await context.close()
}

async function teacherFlow(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1470, height: 801 } })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const login = await context.request.post(`${base}/api/auth/login`, { data: { username: USERNAME, password: PASSWORD } })
  assert.ok(login.ok(), '老师能登录')
  const { cookies } = await context.storageState()
  await waitForDictionary(base, { cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; ') })

  // 开着首页时页面代码取不到了（赶上部署）：不空白，后退回得去，重新加载进得去那一页（BUB-708）。
  await page.goto(`${base}/`)
  const mySpace = page.locator('header.topbar').getByRole('link', { name: '个人空间' })
  await mySpace.waitFor()
  await page.route('**/MySpaceHome.tsx*', route => route.abort())
  await mySpace.click()
  const broken = page.getByText('页面暂时打不开')
  await broken.waitFor()
  const [lost] = await waitForEntry('点进去的页面代码取不到', entry => entry.event === 'chunk' && entry.accountType === 'teacher')
  assert.equal(lost.file, 'MySpaceHome.tsx')
  assert.equal(await page.evaluate(() => document.documentElement.matches('[data-page-pending], [data-page-veil]')), false)
  await page.goBack()
  await mySpace.click()
  await broken.waitFor()
  await page.unroute('**/MySpaceHome.tsx*')
  await page.getByRole('button', { name: '重新加载' }).click()
  await page.locator('.my-space-home, [class*="my-space"]').first().waitFor()
  assert.equal(await broken.count(), 0)
  pass('开着页面时代码取不到：有兜底页，记到了；后退和重新加载都能恢复')

  await page.goto(`${base}/?view=word&w=town`)
  const box = page.getByPlaceholder('输入单词或短语')
  await box.fill('zorbified'); await box.press('Enter')
  const [missing] = await waitForEntry('查不到的词', entry => entry.word === 'zorbified')
  assert.deepEqual([missing.accountType, missing.from, missing.result], ['teacher', 'other', 'not-found'])
  assert.match(missing.time, /T\d\d:00:00\.000Z$/, '查词只留到小时')
  await box.fill('river'); await box.press('Enter')
  await waitForEntry('查得到的词', entry => entry.word === 'river' && entry.result !== 'not-found' && entry.result !== 'error')
  // 记录在服务器上先写好，页面晚一步才翻到 river；没翻到就后退，会退过头，退到上面的个人空间。
  await page.waitForURL(url => url.searchParams.get('w') === 'w:river')
  await context.setOffline(true)
  await page.goBack()
  await page.waitForURL(url => url.searchParams.get('w') === 'town')
  await box.fill('water'); await box.press('Enter')
  await page.waitForTimeout(500)
  await context.setOffline(false)
  const [offline] = await waitForEntry('断网查词', entry => entry.event === 'network' && entry.accountType === 'teacher' && /paper-dictionary/.test(entry.path))
  assert.equal(offline.view, 'word')
  pass('词典搜索：查到、查不到、断网各有一条')

  await page.goto(`${base}/?view=paper-browse&paperId=paper-2026-i`)
  await page.locator('.paper-browse-group-card[data-paper-browse-anchor]').first().waitFor()
  const point = await page.evaluate(() => {
    const group = document.querySelector('.paper-browse-group-card[data-paper-browse-anchor]')
    group.scrollIntoView()
    const walker = document.createTreeWalker(group, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const match = node.data.length > 80 && /\b[a-z]{5,}\b/.exec(node.data)
      if (!match) continue
      const range = document.createRange()
      range.setStart(node, match.index)
      range.setEnd(node, match.index + match[0].length)
      const box = range.getBoundingClientRect()
      window.scrollBy(0, box.y - 300)
      const { x, y, width, height } = range.getBoundingClientRect()
      return { x: x + width / 2, y: y + height / 2, word: match[0] }
    }
    return null
  })
  assert.ok(point, '卷面上找得到一个词')
  await page.mouse.dblclick(point.x, point.y)
  await waitForEntry(`卷面点词 ${point.word}`, entry => entry.from === 'paper' && entry.word === point.word)
  pass('卷面双击点词记到了')

  const add = async groupId => {
    const response = await context.request.post(`${base}/api/draft-papers/current/items`, { data: { groupId } })
    assert.ok(response.ok(), await response.text())
    return (await response.json()).draftPaper
  }
  let draft
  for (const groupId of GROUPS) draft = await add(groupId)
  await page.goto(`${base}/?view=draft-paper&draftPaperId=${draft.id}`)
  const groups = page.frameLocator('.draft-a4-sheet iframe:not(.draft-preview-loader):not(.draft-preview-spare)').locator('[data-group-id]')
  await groups.first().waitFor({ timeout: 45_000 })
  await groups.first().click({ position: { x: 40, y: 12 } })
  await page.locator('.draft-object-toolbar-anchor').getByRole('button', { name: '移除', exact: true }).click()
  const [removed] = await waitForEntry('删篇', entry => entry.event === 'removed')
  assert.ok(GROUPS.includes(removed.groupId))
  assert.match(removed.time, /T\d\d:00:00\.000Z$/, '删篇只留到小时')
  await page.locator('.draft-undo-toast[data-visible="true"] button').filter({ hasText: '撤销' }).click()
  const [restored] = await waitForEntry('撤销删篇', entry => entry.event === 'restored')
  assert.equal(restored.groupId, removed.groupId)
  pass('草稿卷删一篇再撤销，两条能抵消')

  // 组 3 篇导出、再导一次（没改，不重复记）、删一篇再导出：日志里两条，一条 3 篇、一条 2 篇。
  const print = async () => {
    const response = await context.request.post(`${base}/api/draft-papers/${draft.id}/print-pdf`, { data: { product: 'student' }, timeout: 60_000 })
    assert.ok(response.ok(), await response.text())
  }
  const renamed = await context.request.patch(`${base}/api/draft-papers/${draft.id}`, { data: { title: '高二三班周测', studentLabel: STUDENT_LABEL } })
  assert.ok(renamed.ok(), await renamed.text())
  await print()
  await print()
  const { draftPaper: now } = await (await context.request.get(`${base}/api/draft-papers/${draft.id}`)).json()
  const dropped = await context.request.delete(`${base}/api/draft-papers/${draft.id}/items/${now.items[0].id}`)
  assert.ok(dropped.ok(), await dropped.text())
  await print()
  await waitForEntry('第二次导出', entry => entry.event === 'printed' && entry.groupIds.length === 2)
  const prints = read().filter(entry => entry.event === 'printed')
  assert.deepEqual(prints.map(entry => entry.groupIds), [now.items.map(item => item.groupId), now.items.slice(1).map(item => item.groupId)])
  assert.deepEqual(Object.keys(prints[0]).sort(), ['accountType', 'blocks', 'event', 'groupIds', 'log', 'time'])
  pass('组三篇导出、删一篇再导出：两条，没改过的不重复记')

  const everything = JSON.stringify(read())
  const { user } = await login.json()
  for (const secret of [USERNAME, user.id, SHARE_CODE, draft.id, '127.0.0.1', draft.title, now.title, STUDENT_LABEL]) assert.ok(!everything.includes(secret), `日志里不该有 ${secret}`)
  assert.ok(!/"(?:url|ip|ua|stack|sentence)"/.test(everything))
  pass('日志全文没有账号、地址、分享码、草稿卷编号和标题')
  await context.close()
}

async function switchedOff(browser, base) {
  const before = JSON.stringify(read())
  const page = await browser.newPage()
  let sent = 0
  page.on('request', request => { if (request.url().endsWith('/api/client-log')) sent += 1 })
  await page.goto(dictationUrl(base))
  await page.getByText('没有找到这份听写单').waitFor()
  await throwLater(page, 'first')
  await page.waitForTimeout(1_800)
  await throwLater(page, 'second')
  await page.waitForTimeout(1_800)
  assert.equal(sent, 1)
  assert.equal(JSON.stringify(read()), before)
  await page.close()
  pass('总开关关掉：服务器一条不写，页面试一次后不再发')
}

const vites = []
let browser
try {
  seedConfirmedCanonicalDraftFixture({ repositoryRoot: root, bankDbPath: env.QUESTION_BANK_DB, paperAssetsDir: env.QUESTION_BANK_PAPER_ASSET_ROOT, groupIds: GROUPS, titlesByGroupId: {} })
  const created = spawnSync(process.execPath, ['scripts/create-user.mjs', '--username', USERNAME, '--password', PASSWORD, '--role', 'member', '--account-type', 'teacher'], { cwd: root, env, encoding: 'utf8' })
  assert.equal(created.status, 0, created.stderr)
  // 两个服务器共用一份库，先后启动（启动时要建表）。
  const api = await startApi(9967)
  const off = await startApi(9968, { QUESTION_BANK_IMPROVEMENT_LOG: 'off' })
  const [on, dark] = [await startVite(api), await startVite(off)]
  vites.push(on.vite, dark.vite)
  browser = await chromium.launch({ headless: true, channel: 'chromium' })
  await guestFlow(browser, on.base)
  await teacherFlow(browser, on.base)
  await switchedOff(browser, dark.base)
  console.log('improvement log browser: ok')
} catch (error) {
  for (const page of browser?.contexts().flatMap(context => context.pages()) ?? []) await page.screenshot({ path: path.join(tmpdir(), 'improvement-log-failure.png') }).catch(() => {})
  console.error(error)
  process.exitCode = 1
} finally {
  await browser?.close()
  await Promise.all(vites.map(vite => vite.close()))
  await cleanupDraftBrowserFixture(children, temp)
}
process.exit()
