#!/usr/bin/env node
// verify-resource: browser-render
// Phone-size guard for the shared DockedSheet on the listening notebook page:
// touch drags must finish (no stuck data-dragging), settle on the nearest snap,
// show one player while pulled up from peek, keep 下一段 on screen in the lowest snap, and never cover the end of the lecture.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const app = fileURLToPath(new URL('../app/', import.meta.url))
const { chromium, devices } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')

const sentenceLines = [
  ['W', 'Good morning, how can I help you today?', '早上好，今天有什么可以帮你的？'],
  ['M', 'I would like to borrow a book about local birds.', '我想借一本关于本地鸟类的书。'],
  ['W', 'Those are on the second floor, near the windows.', '那些书在二楼靠窗的地方。'],
  ['M', 'Can I keep it for three weeks?', '我能借三周吗？'],
  ['W', 'Usually two weeks, but you can renew it online.', '通常是两周，不过可以在网上续借。'],
  ['M', 'Great, my class starts a bird project next month.', '太好了，我们班下个月开始做鸟类项目。'],
  ['W', 'Then you may also like our weekend nature talks.', '那你也许会喜欢我们周末的自然讲座。'],
  ['M', 'When do they usually start?', '通常几点开始？'],
  ['W', 'At ten on Saturday mornings, in the main hall.', '周六上午十点，在大厅。'],
  ['M', 'Thanks, I will tell my classmates about it.', '谢谢，我会告诉同学们的。'],
]
function item(n, lines) {
  const segmentId = `fixture-text-${n}`
  const questionId = `question:fixture:${n}`
  const sentences = lines.map(([speaker, en, zh], index) => ({
    id: `${segmentId}:${index + 1}`, speaker, en, zh,
    passes: [{ start: index * 3, end: index * 3 + 2.8 }],
    ...(index === 1 ? { questionNumbers: [n] } : {}),
  }))
  const transcript = lines.map(([speaker, en]) => `${speaker}: ${en}`).join('\n')
  const options = ['A', 'B', 'C'].map((label, index) => ({
    optionId: `${questionId}:${label}`, label, text: ['A map.', 'A book.', 'A ticket.'][index],
  }))
  return {
    id: `item-${n}`, position: n, addedAt: '2026-01-01T00:00:00Z',
    source: { paperId: 'paper-fixture', groupId: 'group:paper-fixture:listening', questionId },
    publication: { versionName: 'v1', sourceAssetVersion: 1, publicationDigest: 'sha256:fixture' },
    paperTitle: '演示卷', availability: 'ready',
    question: { questionId, questionNo: n, stem: 'What does the man want?', options, officialAnswer: 'B', answer: 'B' },
    audio: {
      url: '/paper-assets/paper-fixture/versions/v1/listening/playback.mp3', segmentId,
      firstQuestionId: questionId, questionNumbers: [n], startSeconds: 0, endSeconds: lines.length * 3,
    },
    transcript,
    material: {
      questionIds: [questionId], segmentId, sentences, transcript,
      summaryZh: '男生在图书馆借书。', translationZh: lines.map(([, , zh]) => zh).join(''),
      topic: { subtopic: '学校生活', theme: '人与自我', themeGroup: '生活与学习' },
    },
    analysis: {
      questionId, segmentId, officialAnswer: 'B', evidence: { quote: lines[1][1] },
      reasonZh: '他说想借一本书。', stemTranslationZh: '男子想要什么？',
      optionTranslationsZh: { A: '一张地图。', B: '一本书。', C: '一张票。' },
      distractors: [{ label: 'A', explanationZh: '没提地图。' }, { label: 'C', explanationZh: '没提票。' }],
    },
  }
}
const notebook = {
  notebook: { id: 'nb-fixture', name: '演示题本', itemCount: 2, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', shareId: null },
  items: [item(1, sentenceLines), item(2, sentenceLines.slice(0, 4))],
}

const vite = await createServer({
  root: app, configFile: `${app}vite.config.ts`, logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, hmr: false },
})
let browser
try {
  await vite.listen()
  const { port } = vite.httpServer.address()
  browser = await chromium.launch({ channel: 'chromium' })
  const context = await browser.newContext({ ...devices['iPhone 13'] })
  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(String(error)))
  await page.route('**/paper-assets/**', route => route.fulfill({ status: 404, body: '' }))
  await page.route('**/api/**', route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/api/auth/me') return route.fulfill({ json: {
      authRequired: true, user: { id: 'student', username: '演示学生', role: 'student' },
    } })
    if (pathname === '/api/listening-notebooks/nb-fixture') return route.fulfill({ json: notebook })
    if (pathname === '/api/listening-notebooks') return route.fulfill({ json: { notebooks: [notebook.notebook] } })
    return route.fulfill({ status: 404, json: {} })
  })
  await page.goto(`http://127.0.0.1:${port}/?view=listening-notebook&notebookId=nb-fixture`)
  await page.getByRole('button', { name: /^(开始练|接着练)/ }).click()
  await page.getByRole('button', { name: /不作答/ }).click()
  const sheet = page.locator('.eqb-docked-sheet')
  await sheet.waitFor()
  assert.equal(await sheet.getAttribute('data-snap'), 'peek', 'review opens the sheet at its lowest snap, the lecture stays readable')

  const cdp = await context.newCDPSession(page)
  const touchDrag = async (deltaY, { steps = 8, pauseMs = 16, holdMs = 0 } = {}) => {
    // 面板第一次出现、换档都是走过去的（BUB-505）：等它停稳再量把手在哪，不然手指落在它刚离开的地方。
    // 升到一半按住就跟手另有检查（verify-site-transitions 第 22 组）。
    await sheet.evaluate(async node => { await Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {}))) })
    const box = await page.locator('.eqb-docked-sheet-handle').boundingBox()
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (let step = 1; step <= steps; step += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (deltaY * step) / steps }] })
      await page.waitForTimeout(pauseMs)
    }
    if (holdMs) await page.waitForTimeout(holdMs)
    const during = await page.evaluate(() => {
      const node = document.querySelector('.eqb-docked-sheet')
      const players = [...node.querySelectorAll('.listening-transport')].filter(el => el.offsetParent)
      return { dragging: node.hasAttribute('data-dragging'), players: players.length }
    })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    return during
  }
  const settled = async (expected, label) => {
    await page.waitForFunction(() => {
      const node = document.querySelector('.eqb-docked-sheet')
      return !node.hasAttribute('data-dragging') && !node.hasAttribute('data-settling')
    }, null, { timeout: 2000 }).catch(() => {})
    const state = await sheet.evaluate(node => ({
      snap: node.dataset.snap, dragging: node.hasAttribute('data-dragging'),
      settling: node.hasAttribute('data-settling'), translate: node.style.translate,
    }))
    assert.equal(state.dragging, false, `${label}: sheet must not stay in dragging state`)
    assert.equal(state.settling, false, `${label}: sheet must finish settling`)
    assert.equal(state.translate, '', `${label}: inline translate must be cleared`)
    assert.equal(state.snap, expected, `${label}: expected snap ${expected}`)
  }

  await page.locator('.eqb-docked-sheet-handle').tap()
  await settled('half', 'handle tap from peek')
  // 原文对照自己有滚动区：面板正文不能再滚一层（正文默认可滚，BUB-552）。
  const nested = await sheet.locator('.eqb-docked-sheet-body').evaluate(node => node.scrollHeight - node.clientHeight)
  assert.ok(nested <= 1, `the sheet body must not scroll around the transcript (${nested}px)`)

  // 1 + 2: drags end cleanly and settle on the nearest snap.
  const during = await touchDrag(-200)
  assert.equal(during.dragging, true, 'a touch drag on the handle enters dragging state')
  await settled('full', 'half → up')
  const viewport = page.viewportSize().height
  // Slow release just short of half (no fling): must land on half, not bounce.
  const fullTop = await sheet.evaluate(node => node.getBoundingClientRect().top)
  const halfTop = viewport * 0.48
  await touchDrag(halfTop - fullTop - 20, { steps: 12, pauseMs: 20, holdMs: 160 })
  await settled('half', 'full → near half')
  await touchDrag(viewport, { steps: 10, pauseMs: 20, holdMs: 160 })
  await settled('peek', 'half → down past peek')

  // 3: pulling up from peek shows a single player.
  const fromPeek = await touchDrag(-120, { steps: 4, pauseMs: 20 })
  assert.equal(fromPeek.players, 1, 'only one player is visible while pulling up from peek')
  await settled('half', 'peek → up')

  // Snap changed from outside while the release is still sliding (收起 tapped right after letting go):
  // the sheet must still finish, and the handle must work again afterwards.
  await touchDrag(150, { steps: 6, pauseMs: 20, holdMs: 160 })
  const closedWhileSettling = await page.evaluate(() => {
    const node = document.querySelector('.eqb-docked-sheet')
    const settling = node.hasAttribute('data-settling')
    node.querySelector('.eqb-docked-sheet-close').click()
    return settling
  })
  assert.equal(closedWhileSettling, true, 'close was pressed while the release was still sliding')
  await settled('peek', 'close during settle')
  await page.locator('.eqb-docked-sheet-handle').tap()
  await settled('half', 'handle tap after interrupted settle')

  // 4: 下一段 sits in the lowest snap of the sheet, and the end of the lecture is not covered by it.
  await page.locator('.eqb-docked-sheet-close').tap()
  await settled('peek', 'close button')
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await page.waitForTimeout(300)
  const bottom = await page.evaluate(() => {
    const node = document.querySelector('.eqb-docked-sheet')
    const next = [...node.querySelectorAll('button')].find(el => el.textContent.trim() === '下一段')?.getBoundingClientRect()
    const last = [...document.querySelectorAll('.material-practice [data-result]')].at(-1)?.getBoundingClientRect()
    return { next: next && { top: next.top, bottom: next.bottom }, last: last?.bottom, sheet: node.getBoundingClientRect().top, height: innerHeight }
  })
  assert.ok(bottom.next && bottom.next.top >= bottom.sheet && bottom.next.bottom <= bottom.height, '下一段 is on screen inside the lowest snap')
  assert.ok(bottom.last <= bottom.sheet, `the last question is covered by the sheet (${Math.round(bottom.last - bottom.sheet)}px)`)
  assert.deepEqual(pageErrors, [], 'page has no runtime errors')
  console.log('docked sheet mobile checks passed')
} finally {
  await browser?.close()
  await vite.close()
}
