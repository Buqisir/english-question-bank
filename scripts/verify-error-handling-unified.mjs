#!/usr/bin/env node
/**
 * BUB-332 全站出错处理统一的验收。
 *
 * 防住的错：
 *   1. 词汇、生词本、词典、趣味练习、听力题本页在 500、断网、返回 HTML 时把英文原话
 *      （not_authenticated、Failed to fetch、Unexpected token、服务器内部报错）显示给老师，或者没有「重试」。
 *   2. 「重试」要刷新整页才能恢复。
 *   3. 登录过期各页说法不一、没有去登录的路：现在任何受保护接口回 401 都在原地址换成登录页，
 *      提示「登录已过期，请重新登录」，登录后回到原地址。
 *   4. 走错地址静默显示首页；题本不存在给「重试」；分享失效给「刷新」。
 *   5. 冷启动整页空白（index.html 没有启动壳）。
 *   6. 登录页断网和服务器出错说成同一句；用户名框不自动聚焦。
 *   7. 顶栏没有獭獭词典；试卷审核入口给非管理账号看到。
 *   8. 静态检查：词汇、词典、生词本、听力题本模块不再把 error.message 直接给老师看。
 *
 * 全部接口用 page.route 模拟（vite 开发服务器，不起后端），断言里的中文来自 errorCopy.ts。
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer as createViteServer } from '../app/node_modules/vite/dist/node/index.js'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const { chromium } = require(require.resolve('playwright', { paths: [path.join(rootDir, 'app')] }))
const evidenceRoot = path.join(rootDir, 'output/playwright/error-handling-unified')
mkdirSync(evidenceRoot, { recursive: true })

let passed = 0
function pass(name) {
  passed += 1
  console.log(`PASS ${name}`)
}

// ── 8. 静态检查 ─────────────────────────────────────────────
{
  const dirs = ['vocabulary-review', 'vocabulary-notebook', 'vocabulary-practice', 'vocabulary-dictation-workbench',
    'dictionary', 'listening-notebook'].map((dir) => path.join(rootDir, 'app/src/features', dir))
  const files = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (/\.tsx?$/.test(name) && !/\.test\./.test(name)) files.push(full)
    }
  }
  dirs.forEach(walk)
  const offenders = []
  for (const file of files) {
    readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
      // `x instanceof Error ? x.message : …`、`setXxx(x.message)`、`{x.message}`：报错原文直接进界面。
      if (/instanceof Error \? \w+\.message\b/.test(line) || /set\w*\(\s*\w*[eE]rror\.message\s*\)/.test(line)
        || /\{\s*\w*[eE]rror\.message\s*\}/.test(line)) {
        offenders.push(`${path.relative(rootDir, file)}:${index + 1}`)
      }
    })
  }
  assert.deepEqual(offenders, [], `error.message still rendered:\n${offenders.join('\n')}`)
  pass(`静态检查：${files.length} 个词汇、词典、生词本、听力题本文件里没有把 error.message 直接给老师看的写法`)
}

// ── 浏览器 ──────────────────────────────────────────────────
async function freePort() {
  const server = createServer()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-error-handling-'))
const vitePort = await freePort()
const origin = `http://127.0.0.1:${vitePort}`
const vite = await createViteServer({
  root: path.join(rootDir, 'app'),
  cacheDir: path.join(tempRoot, 'vite-cache'),
  logLevel: 'error',
  server: { host: '127.0.0.1', port: vitePort, strictPort: true, hmr: false, watch: null },
})
await vite.listen()

const owner = { id: 'u-owner', username: 'teacher', role: 'owner', accountKind: 'human' }
const member = { id: 'u-member', username: 'member1', role: 'member', accountKind: 'human' }
const ENGLISH_LEAKS = /not_authenticated|Failed to fetch|Unexpected token|SQLITE|Internal|HTTP \d{3}|NetworkError|Load failed|is not valid JSON|database is locked/

const FAILURES = {
  server500: (route) => route.fulfill({ status: 500, json: { error: 'Internal error', message: 'SQLITE_BUSY: database is locked' } }),
  offline: (route) => route.abort('internetdisconnected'),
  html200: (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><body>proxy</body></html>' }),
  html502: (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<html><body>Bad Gateway</body></html>' }),
}

/**
 * 每个页面一套接口模拟。state.fail 设成失败方式时主接口按它失败，其余接口照常。
 * state.user 是当前登录的人，null 表示已经掉线。
 */
async function installApi(page, state) {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    const pathname = url.pathname
    const method = route.request().method()
    if (pathname === '/api/auth/me') {
      state.meCalls = (state.meCalls ?? 0) + 1
      if (state.meDelayMs) await new Promise((resolve) => setTimeout(resolve, state.meDelayMs))
      if (state.openMode) return route.fulfill({ json: { authRequired: false, user: null } })
      return route.fulfill({ json: { authRequired: true, user: state.user } })
    }
    if (pathname === '/api/auth/login' && method === 'POST') {
      if (state.loginFail) return FAILURES[state.loginFail](route)
      state.user = state.loginAs ?? owner
      return route.fulfill({ json: { user: state.user } })
    }
    if (!state.user && !state.openMode) return route.fulfill({ status: 401, json: { error: 'not_authenticated' } })
    if (state.primary && pathname === state.primary) {
      if (state.fail === 'unauthenticated') {
        state.user = null
        return route.fulfill({ status: 401, json: { error: 'not_authenticated' } })
      }
      if (state.fail === 'stray401') return route.fulfill({ status: 401, json: { error: 'not_authenticated' } })
      if (state.fail) return FAILURES[state.fail](route)
    }
    if (pathname === '/api/vocabulary-notebook/papers') return route.fulfill({ json: { papers: [] } })
    if (pathname === '/api/vocabulary/students') return route.fulfill({ json: { students: [] } })
    if (pathname === '/api/listening-notebooks/missing') {
      return route.fulfill({ status: 404, json: { error: 'Not found', code: 'LISTENING_NOTEBOOK_NOT_FOUND' } })
    }
    if (pathname === '/api/paper-dictionary/search') return route.fulfill({ status: 404, json: { error: 'Not found' } })
    if (pathname === '/api/paper-dictionary/breakdown') return route.fulfill({ status: 404, json: { error: '该词暂未加入' } })
    return route.fulfill({ status: 404, json: { error: 'Not mocked' } })
  })
  await page.route('**/paper-assets/**', (route) => route.fulfill({ status: 404, body: '' }))
}

const browser = await chromium.launch({ headless: true, channel: 'chromium' })
try {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })

  // ── 1、2. 每个主要页面 × 四种失败 ──
  const pages = [
    { name: '生词本', url: '/?view=vocabulary-notebook', primary: '/api/vocabulary-notebook/papers' },
    { name: '过生词', url: '/?view=vocabulary-review', primary: '/api/vocabulary/programs' },
    { name: '獭獭词典', url: '/?view=word&w=apple', primary: '/api/paper-dictionary/entry' },
    { name: '趣味练习', url: '/?view=vocabulary-practice&setId=set-1', primary: '/api/vocabulary/sets/set-1' },
    { name: '听力题本', url: '/?view=listening-notebook&notebookId=nb-1', primary: '/api/listening-notebooks/nb-1' },
  ]
  for (const target of pages) {
    for (const fail of Object.keys(FAILURES)) {
      const page = await context.newPage()
      const state = { user: owner, primary: target.primary, fail }
      await installApi(page, state)
      await page.goto(origin + target.url)
      const retry = page.getByRole('button', { name: '重试' })
      await retry.first().waitFor({ timeout: 15000 })
      const text = await page.locator('body').innerText()
      assert.doesNotMatch(text, ENGLISH_LEAKS, `${target.name} ${fail}: ${text}`)
      assert.match(text, /没成功|失败|没有加载出来|没连上|稍后再试|可以再试一次/, `${target.name} ${fail}: ${text}`)
      if (fail === 'server500') await page.screenshot({ path: path.join(evidenceRoot, `${target.name}-500.png`) })
      await page.close()
    }
    pass(`${target.name}：500、断网、返回 HTML（200 和 502）都显示中文说明和「重试」，没有英文报错`)
  }

  // 重试不刷新整页就能恢复（生词本）。
  {
    const page = await context.newPage()
    const state = { user: owner, primary: '/api/vocabulary-notebook/papers', fail: 'offline' }
    await installApi(page, state)
    await page.goto(origin + '/?view=vocabulary-notebook')
    await page.getByRole('button', { name: '重试' }).waitFor()
    await page.evaluate(() => { window.__noReload = true })
    state.fail = null
    await page.getByRole('button', { name: '重试' }).click()
    await page.getByText('看卷时选中单词').waitFor()
    assert.equal(await page.evaluate(() => window.__noReload), true, '重试刷新了整页')
    assert.equal(await page.getByRole('button', { name: '重试' }).count(), 0)
    await page.close()
    pass('生词本断网后点「重试」就地恢复，没有刷新整页')
  }

  // ── 3. 登录过期 ──
  {
    const page = await context.newPage()
    const state = { user: owner, primary: '/api/vocabulary-notebook/papers', fail: 'unauthenticated' }
    await installApi(page, state)
    const startUrl = origin + '/?view=vocabulary-notebook'
    await page.goto(startUrl)
    await page.getByText('登录已过期，请重新登录').waitFor({ timeout: 15000 })
    assert.equal(page.url(), startUrl)
    assert.doesNotMatch(await page.locator('body').innerText(), ENGLISH_LEAKS)
    await page.screenshot({ path: path.join(evidenceRoot, 'session-expired.png') })
    state.fail = null
    await page.fill('#login-username', 'teacher')
    await page.fill('#login-password', 'secret')
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: '登录' }).click()])
    await page.getByText('看卷时选中单词').waitFor()
    assert.equal(page.url(), startUrl)
    await page.close()
    pass('接口回 401：原地址换成登录页并提示「登录已过期，请重新登录」，登录后回到原地址')
  }

  // 反例：某个接口回 401，但会话其实还在（/api/auth/me 仍是已登录）——不能把老师踢到登录页。
  {
    const page = await context.newPage()
    const state = { user: owner, primary: '/api/vocabulary-notebook/papers', fail: 'stray401' }
    await installApi(page, state)
    await page.goto(origin + '/?view=vocabulary-notebook')
    await page.waitForFunction(() => document.body.innerText.includes('登录已过期，重新登录后再试'))
    await page.waitForTimeout(800)
    assert.ok(state.meCalls >= 2, '401 之后没有核对登录状态')
    assert.equal(await page.locator('#login-username').count(), 0, '会话还在却换成了登录页')
    await page.close()
    pass('接口回 401 但会话还在：核对一次 /api/auth/me，不换登录页')
  }

  // ── 4. 走错地址、失效链接 ──
  {
    const page = await context.newPage()
    await installApi(page, { user: member })
    await page.goto(origin + '/?view=admin')
    await page.getByText('这个页面不存在，已回到首页').waitFor({ timeout: 15000 })
    await page.close()
    const open = await context.newPage()
    await installApi(open, { user: null, openMode: true })
    await open.goto(origin + '/?view=vocabulary-notebook')
    await open.getByText('看卷时选中单词').waitFor({ timeout: 15000 })
    assert.equal(await open.getByText('这个页面不存在').count(), 0)
    await open.goto(origin + '/')
    await open.locator('.library-panel').waitFor({ timeout: 15000 })
    assert.equal(await open.getByText('这个页面不存在').count(), 0)
    await open.close()
    pass('member 打开管理页回首页并提示；开放模式下正常地址不误报「不存在」')
  }
  for (const wrong of ['/?view=nonsense', '/no-such-page']) {
    const page = await context.newPage()
    await installApi(page, { user: owner })
    await page.goto(origin + wrong)
    await page.getByText('这个页面不存在，已回到首页').waitFor({ timeout: 15000 })
    assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, '/')
    await page.close()
  }
  pass('打开 /?view=nonsense 和不存在的路径：回到首页，顶部提示「这个页面不存在」')
  {
    const page = await context.newPage()
    await installApi(page, { user: owner })
    await page.goto(origin + '/?view=listening-notebook&notebookId=missing')
    await page.getByText('这个题本不存在或已被删除').waitFor({ timeout: 15000 })
    assert.equal(await page.getByRole('button', { name: '回到题本列表' }).count(), 1)
    assert.equal(await page.getByRole('button', { name: '重试' }).count(), 0)
    await page.close()
    pass('打开不存在的题本：说明并给「回到题本列表」，没有「重试」')
  }

  // ── 5. 冷启动 ──
  {
    const page = await context.newPage()
    await installApi(page, { user: owner, meDelayMs: 3000 })
    await page.goto(origin + '/?view=vocabulary-notebook', { waitUntil: 'commit' })
    await page.waitForTimeout(1500)
    assert.equal(await page.locator('.app-boot-shell').isVisible(), true, '登录检查期间没有启动壳')
    assert.equal(await page.locator('.app-boot-shell-mark').isVisible(), true)
    const shown = await page.locator('.app-boot-shell-body').evaluate((element) => getComputedStyle(element).visibility)
    assert.equal(shown, 'visible')
    await page.screenshot({ path: path.join(evidenceRoot, 'cold-start-1500ms.png') })
    await page.getByText('看卷时选中单词').waitFor({ timeout: 15000 })
    await page.close()
    pass('冷启动：登录检查延迟 3 秒，1.5 秒时显示标志和灰块（截图在 output/playwright/error-handling-unified）')
  }

  // ── 6. 登录页 ──
  {
    const page = await context.newPage()
    const state = { user: null, loginFail: 'offline' }
    await installApi(page, state)
    await page.goto(origin + '/')
    await page.locator('#login-username').waitFor()
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'login-username')
    await page.fill('#login-username', 'teacher')
    await page.fill('#login-password', 'secret')
    await page.getByRole('button', { name: '登录' }).click()
    await page.getByText('网络没连上，检查网络后再试').waitFor()
    state.loginFail = 'html502'
    await page.getByRole('button', { name: '登录' }).click()
    await page.getByText('服务器出了点问题，稍后再试').waitFor()
    await page.close()
    pass('登录页：用户名框自动聚焦；断网和服务器出错提示不同')
  }

  // ── 7. 顶栏 ──
  for (const [user, reviewCount] of [[owner, 1], [member, 0]]) {
    const page = await context.newPage()
    await installApi(page, { user })
    await page.goto(origin + '/?view=vocabulary-notebook')
    await page.locator('header.topbar').getByRole('link', { name: '獭獭词典' }).waitFor({ timeout: 15000 })
    assert.equal(await page.locator('header.topbar').getByRole('link', { name: '试卷审核' }).count(), reviewCount, user.role)
    if (user === owner) {
      await page.locator('header.topbar').getByRole('link', { name: '獭獭词典' }).click()
      await page.waitForFunction(() => window.location.search === '?view=word')
      assert.equal(await page.locator('h1').count(), 1)
      await page.getByRole('textbox').fill('苹果')
      await page.getByRole('button', { name: '查词' }).click()
      await page.getByText('目前只支持查英文单词').waitFor()
    }
    await page.close()
  }
  pass('顶栏：所有账号有獭獭词典，只有管理账号有试卷审核；词典页有 h1，查中文时说明只支持英文')

  console.log(`\nverify-error-handling-unified: ${passed} passed`)
} finally {
  await browser.close()
  await vite.close()
  rmSync(tempRoot, { recursive: true, force: true })
}
