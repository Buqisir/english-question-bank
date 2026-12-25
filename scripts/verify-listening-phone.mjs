#!/usr/bin/env node
// verify-resource: browser-render
// 听力手机端（BUB-648，iPhone 13 尺寸，合成数据）：
// 1. 一本题本都没有的新学生，听力首页最上面是一段马上能听的短对话，做过一段就换回今日听力；也能按问法找题。
// 2. 找题断网时说的是网络，能重试；翻页接着列；点开一段整屏做，退出回到刚才翻到的地方。
// 3. 题本里挑两段换到别的题本，只发一次请求，撤销把服务器给的那份原样发回去。
// 4. 我的错题「今天重练」只练到期的，不给看上次的答案，顶栏说第几段。
// 5. 断网重练不丢作答；6. 进度格：没练过空、上次有错半格、上次全对整格。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const app = fileURLToPath(new URL('../app/', import.meta.url))
const { chromium, devices } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')

const lines = ['Good morning, how can I help you today?', 'I would like to borrow a book about local birds.', 'Those are on the second floor.']
function entry(n) {
  const questionId = `question:listening:${n}`
  const segmentId = `listening-text-${n}`
  return {
    id: `item-${n}`, position: n, addedAt: '2026-01-01T00:00:00Z', availability: 'ready', paperTitle: '演示卷',
    source: { paperId: 'paper-fixture', groupId: 'group:paper-fixture:listening', questionId },
    publication: { versionName: 'v1', sourceAssetVersion: 1, publicationDigest: `sha256:${'c'.repeat(64)}` },
    question: {
      questionId, questionNo: n, stem: `Question ${n}: what does the man want?`, officialAnswer: 'B', answer: 'B',
      options: ['A', 'B', 'C'].map((label, index) => ({ optionId: `${questionId}:${label}`, label, text: ['A map.', 'A book.', 'A ticket.'][index] })),
    },
    audio: { url: '/paper-assets/none.mp3', segmentId, firstQuestionId: questionId, questionNumbers: [n], startSeconds: 0, endSeconds: 9 },
    transcript: lines.join('\n'),
    material: {
      questionIds: [questionId], segmentId, transcript: lines.join(' '), summaryZh: `第 ${n} 段：男生借书。`, translationZh: '译文',
      topic: { subtopic: '学校生活', theme: '人与自我', themeGroup: '生活与学习' },
      sentences: lines.map((en, index) => ({ id: `${segmentId}:${index + 1}`, speaker: 'M', en, zh: '译文', passes: [{ start: index * 3, end: index * 3 + 2.8 }] })),
    },
    analysis: {
      questionId, segmentId, officialAnswer: 'B', evidence: { quote: lines[1] }, reasonZh: `第 ${n} 题的讲评。`,
      stemTranslationZh: '男子想要什么？', optionTranslationsZh: { A: '地图', B: '书', C: '票' },
    },
  }
}
const material = n => ({
  paperId: 'paper-fixture', segmentId: `listening-text-${n}`, paperTitle: '演示卷', questionNumbers: [n], reasons: [], length: 'short', notebooks: n === 5 ? [{ id: 'nb-a', name: '已经收了这一段的题本' }] : [],
  topic: { subtopic: `话题 ${n}`, theme: '人与自我', themeGroup: '生活与学习' },
})
const PAGE = 12
const mistake = (n, due) => ({
  paperId: 'paper-fixture', groupId: 'group:paper-fixture:listening', questionId: `question:listening:${n}`, sourceAssetVersion: 1,
  segmentId: `listening-text-${n}`, choice: 'C', attemptedAt: '2026-12-01T00:00:00Z', marked: false, segmentChoices: { [`question:listening:${n}`]: 'C' },
  paperTitle: '演示卷', questionNo: n, stemType: { id: 'detail', label: '细节事实' }, cause: null, state: 'open', due,
})
const book = (id, name, itemCount) => ({ id, name, itemCount, shareId: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' })

const vite = await createServer({
  root: app, configFile: `${app}vite.config.ts`, logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, hmr: false },
})
let browser
try {
  await vite.listen()
  const origin = `http://127.0.0.1:${vite.httpServer.address().port}`
  browser = await chromium.launch({ channel: 'chromium' })

  async function open(url, { notebooks = [], items = [], mistakes = [] }) {
    const context = await browser.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined })
    const page = await context.newPage()
    const state = { sent: [], errors: [], writes: [], finds: [], offline: false, attempted: [], notebooks, items: [...items] }
    page.on('pageerror', error => state.errors.push(String(error)))
    await page.route('**/paper-assets/**', route => route.fulfill({ status: 404, body: '' }))
    await page.route('**/api/**', route => {
      const request = route.request()
      const { pathname, searchParams } = new URL(request.url())
      const json = value => route.fulfill({ json: value })
      if (request.method() !== 'GET' && pathname.startsWith('/api/listening-notebooks')) state.writes.push([request.method(), pathname, request.postDataJSON()])
      if (pathname === '/api/auth/me') return json({ authRequired: true, user: { id: 'student', username: '演示学生', role: 'student' } })
      if (pathname === '/api/listening-notebooks') return json({ notebooks: state.notebooks })
      if (pathname === '/api/listening-notebooks/nb-a/transfer') {
        const { itemIds } = request.postDataJSON()
        state.items = state.items.filter(item => !itemIds.includes(item.id))
        return json({ notebook: book('nb-b', '周练', 2), created: false, moved: itemIds.map(itemId => ({ itemId, newItemId: `new-${itemId}` })) })
      }
      if (pathname === '/api/listening-notebooks/nb-a/transfer/undo') { state.items = [...items]; return json({ restored: 2, deleted: false }) }
      if (pathname === '/api/listening-notebooks/nb-a') return json({ notebook: book('nb-a', '一轮', state.items.length), items: state.items })
      if (pathname === '/api/listening-notebooks/nb-b/items') return json({ items: [], addedCount: request.postDataJSON().items.length })
      if (pathname === '/api/listening-progress/units') return json({ units: {}, items: {} })
      if (pathname === '/api/listening-replay/attempted') return json({ keys: state.attempted })
      if (pathname === '/api/listening-today') return json({ dayKey: '2026-12-23', weakest: null, total: 1, remaining: 1,
        items: [{ paperId: 'paper-fixture', segmentId: 'listening-text-9', groupId: 'g', questionId: 'question:listening:9', paperTitle: '演示卷',
          questionNumbers: [9], topic: { subtopic: 'a', theme: 'b', themeGroup: 'c' }, kind: 'fresh', done: false }] })
      if (pathname === '/api/listening-attempts' && state.unsent) return route.abort('internetdisconnected')
      if (pathname === '/api/listening-attempts') { state.sent.push(request.postDataJSON()); state.attempted = ['paper-fixture|listening-text-1']; return json({ recorded: 1, duplicates: 0, answeredCorrectly: [] }) }
      if (pathname === '/api/listening-mistakes' && state.listFails) return route.abort('internetdisconnected')
      if (pathname === '/api/listening-mistakes') return json({ total: mistakes.length, masteredTotal: 0, mastered: [],
        groups: mistakes.length ? [{ trap: { id: 'heard-word', label: '听到什么选什么', hint: '说的不是这件事。' }, items: mistakes }] : [] })
      if (pathname === '/api/listening-materials') {
        if (state.offline) return route.abort('internetdisconnected')
        state.finds.push(Object.fromEntries(searchParams))
        const from = searchParams.get('after') ? PAGE : 0
        return json({ available: true, total: 20, otherTotal: 0, next: from ? null : 'cursor-1',
          facets: { lengths: { short: 20 }, themes: [{ id: '生活与学习', count: 20 }] },
          materials: Array.from({ length: from ? 20 - PAGE : PAGE }, (_, index) => material(from + index + 1)) })
      }
      if (pathname === '/api/listening-recommendations/material') return json({ entries: [entry(Number(searchParams.get('segmentId').split('-').at(-1)))] })
      if (pathname === '/api/listening-mistakes/material' && state.offline) return route.abort('internetdisconnected')
      if (pathname === '/api/listening-mistakes/material') return json({ entries: [entry(Number(searchParams.get('questionId').split(':').at(-1)))] })
      return route.fulfill({ status: 404, json: {} })
    })
    await page.goto(`${origin}/${url}`)
    const button = (name, options) => page.getByRole('button', { name, ...options })
    return { context, page, state, button }
  }

  // 1 + 2：新学生从听力首页找题。
  {
    const { context, page, state, button } = await open('?view=my-space&spaceSection=listening-notebooks', {})
    await page.getByRole('heading', { name: '想练哪种题' }).waitFor()
    await button('新建题本').waitFor()
    await page.getByRole('heading', { name: '先听一段短对话' }).waitFor()
    await page.getByText('0:09，1 道题').waitFor()
    assert.equal(await page.getByRole('heading', { name: '今日听力' }).count(), 0, '两张卡不一起出')
    assert.equal(state.finds[0].length, 'short', '先听的是短对话')
    await button('开始练').click()
    await page.getByText('1. Question 1: what does the man want?').waitFor()
    await page.locator('fieldset label').nth(1).click()
    await button('核对答案').click()
    await button('再听一段').click()
    await page.getByText('2. Question 2: what does the man want?').waitFor()
    assert.equal(await page.locator('fieldset input:checked').count(), 0)
    await button('退出').click()
    await page.getByRole('heading', { name: '今日听力' }).waitFor()
    assert.equal(await page.getByRole('heading', { name: '先听一段短对话' }).count(), 0, '做过一段就换回今日听力')
    state.finds.length = 0
    state.offline = true
    await button(/^主旨话题/).click()
    await page.getByText('网络没连上，题没取到。').waitFor()
    state.offline = false
    await button('重试').click()
    await page.getByText('话题 1', { exact: true }).waitFor()
    assert.equal(state.finds[0].stemType ?? state.finds[0].stem, 'main_idea', '按点的那种问法找')
    await button('再看几段').click()
    await page.getByText('话题 20', { exact: true }).waitFor()
    assert.equal(state.finds.at(-1).after, 'cursor-1', '第二页接着服务器给的位置')
    // 已经收全的那本写「已收」、不能选，默认选还没收的那本；提示不冲出屏幕。
    state.notebooks = [book('nb-a', '已经收了这一段的题本', 3), book('nb-b', '高三一轮复习听力长对话和独白专项训练第二册', 0)]
    await page.locator('.lphone-find-card').nth(4).getByRole('button', { name: '加入题本' }).click()
    const target = page.getByLabel('保存到')
    await target.waitFor()
    assert.equal(await target.inputValue(), 'nb-b')
    assert.equal(await target.locator('option', { hasText: '已收' }).isDisabled(), true)
    await button('加入 1 题').click()
    const toast = page.locator('.eqb-toast[data-visible="true"]')
    await toast.waitFor()
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 664 })
      const box = await toast.boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= width, `${width} 宽：提示在屏幕里（${Math.round(box.x)}–${Math.round(box.x + box.width)}）`)
    }
    await page.setViewportSize({ width: 390, height: 664 })
    await page.locator('.lphone-find-card').nth(4).getByText(/已在「高三一轮/).waitFor()
    await page.getByText('话题 20', { exact: true }).scrollIntoViewIfNeeded()
    const before = await page.evaluate(() => window.scrollY)
    assert.ok(before > 200, '列表够长，翻下去了')
    await page.getByText('话题 20', { exact: true }).click()
    await page.getByText('20. Question 20: what does the man want?').waitFor()
    await button('退出').click()
    await page.getByText('话题 20', { exact: true }).waitFor()
    await page.waitForFunction(y => Math.abs(window.scrollY - y) < 40, before, { timeout: 5000 })
    // 找题里新建了一本：回到首页，书架上就有。
    state.notebooks = [book('nb-new', '我的第一本', 1)]
    await page.goBack()
    await page.getByRole('link', { name: '我的第一本' }).waitFor()
    assert.deepEqual(state.errors, [])
    await context.close()
  }

  // 3：整理，换题本，撤销。
  {
    const items = [1, 2, 3, 4].map(entry)
    const { context, page, state, button } = await open('?view=listening-notebook&notebookId=nb-a',
      { notebooks: [book('nb-a', '一轮', 4), book('nb-b', '周练', 0)], items })
    await button('整理').click()
    const boxes = page.locator('.lphone-unit input')
    await boxes.nth(0).check()
    await boxes.nth(2).check()
    await button('换到别的题本').click()
    await button(/^周练/).click()
    await button('撤销').waitFor()
    assert.equal(await page.locator('.lphone-unit').count(), 2, '换走的两段不在这本里了')
    assert.deepEqual(state.writes, [['POST', '/api/listening-notebooks/nb-a/transfer', { itemIds: ['item-1', 'item-3'], to: { notebookId: 'nb-b' } }]], '两段一次换完')
    await button('撤销').click()
    await page.waitForFunction(() => document.querySelectorAll('.lphone-unit').length === 4)
    assert.deepEqual(state.writes[1], ['POST', '/api/listening-notebooks/nb-a/transfer/undo', { notebookId: 'nb-b', created: false,
      moved: [{ itemId: 'item-1', newItemId: 'new-item-1' }, { itemId: 'item-3', newItemId: 'new-item-3' }] }])
    assert.deepEqual(state.errors, [])
    await context.close()
  }

  // 4：今天重练。
  {
    const { context, page, state, button } = await open('?view=mistakes', { mistakes: [mistake(1, true), mistake(2, true), mistake(3, false)] })
    await page.getByRole('heading', { name: '今天重练 2 段' }).waitFor()
    await button('开始重练').click()
    await page.locator('.material-practice[data-phase="answer"]').waitFor()
    await page.goBack()
    // 第一次没取到题，重试后照样从头听，不露上次的答案。
    state.offline = true
    await button('开始重练').click()
    await page.getByText('这道题暂时打不开。').waitFor()
    state.offline = false
    await button('重试').click()
    await page.locator('.material-practice[data-phase="answer"]').waitFor()
    // 返回手势先回到错题列表，不离开这一页。
    await page.goBack()
    await page.getByRole('heading', { name: '今天重练 2 段' }).waitFor()
    assert.match(page.url(), /view=mistakes/)
    await button('开始重练').click()
    await page.locator('.material-practice[data-phase="answer"]').waitFor()
    await page.locator('.topbar').getByText('1/2').waitFor()
    assert.equal(await page.locator('fieldset input:checked').count(), 0, '上次选的不先亮出来')
    assert.ok(!(await page.locator('main').innerText()).includes('讲评'), '答之前没有讲评')
    await page.locator('fieldset label').nth(1).click()
    await button('核对答案').click()
    await page.waitForFunction(() => !Object.keys(localStorage).some(key => key.startsWith('eqb.study-outbox.v1|')))
    assert.equal(state.sent.at(-1).session.revealed, false, '没看过讲评就重练，做对算数')
    // 键在英文原句正下方、译文前面，第一屏就按得到。
    const order = await page.locator('.evidence-card').evaluate(node => [...node.children].map(child => child.className))
    assert.ok(order.findIndex(name => name.includes('evidence-card-keys')) < order.findIndex(name => name.includes('evidence-card-zh')))
    await button('下一道错题').click()
    await page.locator('.topbar').getByText('2/2').waitFor()
    // 不作答直接看了讲评，再从头重练：做对也不算练会。
    await button('不作答，直接看原文和解析').click()
    await page.locator('.material-practice[data-phase="review"]').waitFor()
    await page.goBack()
    await page.getByRole('heading', { name: '今天重练 2 段' }).waitFor()
    await button('开始重练').click()
    await page.locator('.topbar').getByText('1/2').waitFor()
    await page.locator('fieldset label').nth(1).click()
    await button('核对答案').click()
    await button('下一道错题').click()
    await page.locator('fieldset label').nth(1).click()
    await button('核对答案').click()
    await page.locator('.material-practice[data-phase="review"]').waitFor()
    await page.waitForFunction(() => !Object.keys(localStorage).some(key => key.startsWith('eqb.study-outbox.v1|')))
    assert.equal(state.sent.at(-1).session.revealed, true, '看过讲评再做的要带上标记')
    assert.deepEqual(state.errors, [])
    await context.close()
  }
  // 5：断网重练：作答没传上也不再叫学生重练这段，写明联网后算；补传完再读一次。
  {
    const { context, page, state, button } = await open('?view=mistakes', { mistakes: [mistake(1, true), mistake(2, true)] })
    await page.getByRole('heading', { name: '今天重练 2 段' }).waitFor()
    state.unsent = true
    await button('开始重练').click()
    await page.locator('fieldset label').nth(1).click()
    await button('核对答案').click()
    await page.locator('.topbar button').first().click()
    await page.getByRole('heading', { name: '今天重练 1 段' }).waitFor()
    await page.getByText('重练过了，联网后算结果').waitFor()
    if (process.argv[2]) await page.screenshot({ path: `${process.argv[2]}/错题重练-手机-待传.png` })
    state.unsent = false
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await page.getByText('重练过了，联网后算结果').waitFor({ state: 'detached' })
    // 列表重读失败：手上的列表还在，写明没更新，重试后收起。
    state.listFails = true
    await button('开始重练').click()
    await page.locator('.material-practice[data-phase="answer"]').waitFor()
    await page.goBack()
    await page.getByText('没取到最新的，先看上次的。').waitFor()
    await page.getByRole('heading', { name: /今天重练/ }).waitFor()
    if (process.argv[2]) await page.screenshot({ path: `${process.argv[2]}/错题列表没更新.png` })
    state.listFails = false
    await button('重试').click()
    await page.getByText('没取到最新的，先看上次的。').waitFor({ state: 'detached' })
    assert.deepEqual(state.errors, [])
    await context.close()
  }
  // 6：进度格涂多少：没练过空，上次有错半格，上次全对整格；超过 20 段的长条里，有错那一截只填下半。
  {
    const shelf = (id, marks) => ({ ...book(id, id, marks.length), progress: { units: marks.length, practised: marks.length, wrong: 1, marks } })
    const { context, page, state } = await open('?view=my-space&spaceSection=listening-notebooks',
      { notebooks: [shelf('nb-short', ['right', 'wrong', 'new', 'new']), shelf('nb-long', [...Array(12).fill('right'), ...Array(6).fill('wrong'), ...Array(6).fill('new')])] })
    await page.locator('.unit-track').nth(1).waitFor()
    // 每种格子涂了几成：[宽, 高]。
    const filled = nth => page.locator('.unit-track').nth(nth).evaluate(track => Object.fromEntries([...track.children].map(cell => {
      const ink = getComputedStyle(cell, '::before')
      const part = (value, whole) => ink.content === 'none' ? 0 : Math.round(parseFloat(value) / whole * 10) / 10
      return [cell.dataset.mark, [part(ink.width, cell.clientWidth), part(ink.height, cell.clientHeight)]]
    })))
    assert.deepEqual(await filled(0), { right: [1, 1], wrong: [0.5, 1], new: [0, 0] }, '一格一段')
    assert.deepEqual(await filled(1), { right: [1, 1], wrong: [1, 0.5], new: [0, 0] }, '比例条')
    if (process.argv[2]) await page.locator('.lphone-shelf').screenshot({ path: `${process.argv[2]}/进度格.png` })
    assert.deepEqual(state.errors, [])
    await context.close()
  }
  console.log('listening phone checks passed')
} finally {
  await browser?.close()
  await vite.close()
}
