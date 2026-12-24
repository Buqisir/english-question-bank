#!/usr/bin/env node
// verify-resource: browser-render
// Browser guard for the public listening notebook share page (体检 S13 + 听力题本规划 D):
// answers, transcript and lecture stay hidden until the student submits a whole material,
// the submit sends exactly that material's choices to the public review endpoint, a failed
// review can be retried, a reload in review re-fetches with the stored choices, a revoked share
// says so without a retry button, and the page only ever calls the public API (plus the connected-speech
// marks, fetched only after a material is checked).
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const app = fileURLToPath(new URL('../app/', import.meta.url))
const { chromium, devices } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')

const lines = [
  ['W', 'Good morning, how can I help you today?', '早上好，今天有什么可以帮你的？'],
  ['M', 'I would like to borrow a book about local birds.', '我想借一本关于本地鸟类的书。'],
  ['W', 'Those are on the second floor, near the windows.', '那些书在二楼靠窗的地方。'],
  ['M', 'Can I keep it for three weeks?', '我能借三周吗？'],
]
const SHARE = 'share-fixture-0001'
const answerOf = { 1: 'B', 2: 'A', 3: 'C' }

function question(n) {
  const questionId = `question:listening:${n}`
  return {
    questionId, questionNo: n, stem: `Question ${n}: what does the man want?`,
    options: ['A', 'B', 'C'].map((label, index) => ({
      optionId: `${questionId}:${label}`, label, text: ['A map.', 'A book.', 'A ticket.'][index],
    })),
  }
}
function publicItem(n, segment) {
  return {
    id: `item-${n}`, position: n, availability: 'ready', paperTitle: '演示卷', answersHidden: true,
    source: { paperId: 'paper-fixture', groupId: 'group:paper-fixture:listening', questionId: `question:listening:${n}` },
    publication: { versionName: 'v1', sourceAssetVersion: 1, publicationDigest: `sha256:${'a'.repeat(64)}` },
    question: { ...question(n), officialAnswer: null, answer: null },
    audio: {
      url: `/api/public/listening-notebooks/${SHARE}/items/item-${n}/audio/clip-${n}`,
      segmentId: `listening-text-${segment}`, firstQuestionId: `question:listening:${n}`, questionNumbers: [n],
      startSeconds: 0, endSeconds: lines.length * 3,
    },
    transcript: null, material: null, analysis: null,
  }
}
function review(n, segment) {
  const questionId = `question:listening:${n}`
  const segmentId = `listening-text-${segment}`
  const sentences = lines.map(([speaker, en, zh], index) => ({
    id: `${segmentId}:${index + 1}`, speaker, en, zh, passes: [{ start: index * 3, end: index * 3 + 2.8 }],
  }))
  return {
    id: `item-${n}`, question: { officialAnswer: answerOf[n], answer: answerOf[n] },
    transcript: lines.map(([speaker, en]) => `${speaker}: ${en}`).join('\n'),
    material: {
      questionIds: [questionId], segmentId, sentences, transcript: lines.map(([, en]) => en).join(' '),
      summaryZh: '男生在图书馆借书。', translationZh: lines.map(([, , zh]) => zh).join(''),
      topic: { subtopic: '学校生活', theme: '人与自我', themeGroup: '生活与学习' },
    },
    analysis: {
      questionId, segmentId, officialAnswer: answerOf[n], evidence: { quote: lines[1][1] },
      reasonZh: `第 ${n} 题的讲评：他说想借一本书。`, stemTranslationZh: '男子想要什么？',
      optionTranslationsZh: { A: '一张地图。', B: '一本书。', C: '一张票。' },
    },
  }
}
const items = [publicItem(1, 1), publicItem(2, 1), publicItem(3, 2)]
const shared = { notebook: { id: 'nb-fixture', name: '分享演示题本', itemCount: items.length }, items }
const segmentOf = { 'item-1': 1, 'item-2': 1, 'item-3': 2 }

const vite = await createServer({
  root: app, configFile: `${app}vite.config.ts`, logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, hmr: false },
})
let browser
try {
  await vite.listen()
  const { port } = vite.httpServer.address()
  const origin = `http://127.0.0.1:${port}`
  browser = await chromium.launch({ channel: 'chromium' })

  for (const [deviceName, options] of [['phone', devices['iPhone 13']], ['desktop', { viewport: { width: 1440, height: 900 } }]]) {
    const context = await browser.newContext(options)
    const page = await context.newPage()
    const pageErrors = []
    const apiCalls = []
    const reviewBodies = []
    const connectedBeforeSubmit = []
    const clientLogs = []
    let failNextReview = false
    page.on('pageerror', error => pageErrors.push(String(error)))
    await page.route('**/api/**', async route => {
      const request = route.request()
      const { pathname } = new URL(request.url())
      // 页面自己报的错和卡顿（BUB-639），不用登录就能发。机器忙时会报「慢」，不算越界；报别的就是真出错。
      if (pathname === '/api/client-log') {
        clientLogs.push(...request.postDataJSON().events)
        return route.fulfill({ json: { enabled: true } })
      }
      apiCalls.push(`${request.method()} ${pathname}`)
      // 看原文听的连读层（main 2399507f）只在核对后取，读的是这一版卷子公开可见的标注、不含答案。
      if (pathname === '/api/listening-connected-speech') {
        if (!reviewBodies.length) connectedBeforeSubmit.push(request.url())
        return route.fulfill({ json: { segments: {} } })
      }
      if (pathname === `/api/public/listening-notebooks/${SHARE}`) return route.fulfill({ json: shared })
      if (pathname === `/api/public/listening-notebooks/${SHARE}/review` && request.method() === 'POST') {
        const body = request.postDataJSON()
        reviewBodies.push(body)
        if (failNextReview) {
          failNextReview = false
          return route.fulfill({ status: 503, json: { error: 'busy' } })
        }
        return route.fulfill({ json: { items: body.items.map(({ itemId }) => review(Number(itemId.slice(5)), segmentOf[itemId])) } })
      }
      if (pathname.startsWith('/api/public/listening-notebooks/revoked')) return route.fulfill({ status: 404, json: { error: 'gone' } })
      if (pathname.includes('/audio/')) return route.fulfill({ status: 404, body: '' })
      return route.fulfill({ status: 404, json: {} })
    })

    const label = deviceName
    await page.goto(`${origin}/?view=listening-notebook-share&shareId=${SHARE}`)
    await page.getByRole('heading', { name: '分享演示题本' }).waitFor()
    await page.locator('.material-practice[data-phase="answer"]').waitFor()

    // 1. Before submitting: no answer, transcript, lecture, or skip-to-answers button.
    const before = await page.locator('main').innerText()
    assert.ok(!before.includes('正确答案'), `${label}: no answer before submit`)
    assert.ok(!before.includes(lines[1][1]), `${label}: no transcript before submit`)
    assert.ok(!before.includes('讲评：'), `${label}: no lecture before submit`)
    assert.equal(await page.getByRole('button', { name: /不作答/ }).count(), 0, `${label}: share page has no skip button`)
    const check = page.getByRole('button', { name: /^核对答案/ })
    assert.equal(await check.isDisabled(), true, `${label}: check is disabled until a choice is made`)

    // 2. Pick both questions of material 1 (one right, one wrong); first review fails, retry succeeds.
    await page.getByRole('group', { name: /^1\./ }).getByRole('radio', { name: /A book/ }).check({ force: true })
    await page.getByRole('group', { name: /^2\./ }).getByRole('radio', { name: /A ticket/ }).check({ force: true })
    failNextReview = true
    await check.click()
    await page.getByText('没取到答案，可以再核对一次。').waitFor()
    assert.equal(await page.locator('.material-practice').getAttribute('data-phase'), 'answer', `${label}: failed review stays in answer phase`)
    await check.click()
    await page.locator('.material-practice[data-phase="review"] .material-review-summary').waitFor()
    assert.equal(reviewBodies.length, 2, `${label}: one failed and one successful review request`)
    assert.deepEqual(reviewBodies[1], { items: [
      { itemId: 'item-1', optionId: 'question:listening:1:B' },
      { itemId: 'item-2', optionId: 'question:listening:2:C' },
    ] }, `${label}: review sends exactly this material's choices`)
    assert.match(await page.locator('.material-review-summary').innerText(), /答对 1 \/ 2/, `${label}: score shown`)
    assert.equal(await page.locator('[data-result="wrong"]').count(), 1, `${label}: one wrong question`)
    // Opens on the first wrong question with its lecture.
    await page.getByText('第 2 题的讲评').waitFor()
    if (deviceName === 'desktop') {
      await page.locator('.material-transcript').getByText(lines[1][1]).first().waitFor()
    } else {
      assert.equal(await page.locator('.eqb-docked-sheet').getAttribute('data-snap'), 'peek', `${label}: transcript sheet opens at the lowest snap, the lecture on top stays readable`)
    }

    // 3. The second material is still locked.
    await page.getByRole('button', { name: '下一段', exact: true }).first().click()
    await page.locator('.material-practice[data-phase="answer"]').waitFor()
    assert.ok(!(await page.locator('main').innerText()).includes('正确答案'), `${label}: next material stays hidden`)
    await page.getByRole('button', { name: '上一段' }).click()

    // 4. Reload: the checked material re-fetches its answers with the stored choices.
    await page.reload()
    await page.locator('.material-practice[data-phase="review"] .material-review-summary').waitFor()
    assert.deepEqual(reviewBodies.at(-1), reviewBodies[1], `${label}: reload re-sends the stored choices`)
    assert.match(await page.locator('.material-review-summary').innerText(), /答对 1 \/ 2/, `${label}: score kept after reload`)

    // 5. A revoked share explains itself without a retry button.
    await page.goto(`${origin}/?view=listening-notebook-share&shareId=revoked`)
    await page.getByText('这个分享已失效，可以请老师重新发一个链接。').waitFor()
    assert.equal(await page.getByRole('button', { name: '重试' }).count(), 0, `${label}: no retry on a revoked share`)

    // 6. Only the public API is used (no session, no private notebook endpoints).
    // 唯一例外：核对后的连读标注（GET，只给公开可见的那一版）；核对前一次都不取。
    const privateCalls = apiCalls.filter(call => !call.split(' ')[1].startsWith('/api/public/')
      && call !== 'GET /api/listening-connected-speech')
    assert.deepEqual(connectedBeforeSubmit, [], `${label}: connected-speech marks are not fetched before submit`)
    assert.deepEqual(privateCalls, [], `${label}: share page calls only public endpoints`)
    assert.deepEqual(clientLogs.filter(({ event }) => event !== 'slow'), [], `${label}: page reports nothing worse than slowness`)
    assert.deepEqual(pageErrors, [], `${label}: page has no runtime errors`)
    await context.close()
  }
  console.log('listening share page checks passed')
} finally {
  await browser?.close()
  await vite.close()
}
