#!/usr/bin/env node
// verify-resource: browser-render
// Browser guard for the listening notebook's server progress and practice records (听力题本规划 D 第二批,
// 1440 desktop Chromium, synthetic notebook): each material row in 题单 shows 上次错 M 题 / 全对 from
// GET /api/listening-progress/units?notebookId= (没练过 otherwise); checking a material sends one attempts
// batch through the outbox with a client id per question and the practice session (entry notebook, this
// notebook, device, plays) right away, even when the outbox was empty when the page opened, and updates the
// row at once; a dictation in that review carries the same session id; when the progress endpoint fails the notebook still works and rows show no progress.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const app = fileURLToPath(new URL('../app/', import.meta.url))
const unit = spawnSync(process.execPath, ['--test', `${app}src/features/listening-notebook/unsentPractice.test.mjs`,
  `${app}src/features/learner-resume/notebookAnswers.test.mjs`], { stdio: 'inherit' })
if (unit.status !== 0) process.exit(unit.status ?? 1)

const { chromium } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')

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
const progress = {
  units: { 'paper-fixture|fixture-text-1': { sessions: 2, attempts: 2, lastAt: '2026-12-01T00:00:00Z', lastTotal: 1, lastWrongs: 1, dictations: 0, lastDictationAt: null, listens: 0 } },
  items: { 'item-1': 'paper-fixture|fixture-text-1' },
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const vite = await createServer({
  root: app, configFile: `${app}vite.config.ts`, logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, hmr: false },
})
let browser
try {
  await vite.listen()
  const { port } = vite.httpServer.address()
  browser = await chromium.launch({ channel: 'chromium' })

  async function openNotebook({ progressStatus }) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    const pageErrors = []
    const posts = { attempts: [], dictations: [] }
    const progressQueries = []
    page.on('pageerror', error => pageErrors.push(String(error)))
    await page.route('**/paper-assets/**', route => route.fulfill({ status: 404, body: '' }))
    await page.route('**/api/**', route => {
      const request = route.request()
      const { pathname, searchParams } = new URL(request.url())
      if (pathname === '/api/auth/me') return route.fulfill({ json: { authRequired: true, user: { id: 'student', username: '演示学生', role: 'student' } } })
      if (pathname === '/api/listening-notebooks/nb-fixture') return route.fulfill({ json: notebook })
      if (pathname === '/api/listening-notebooks') return route.fulfill({ json: { notebooks: [notebook.notebook] } })
      if (pathname === '/api/listening-progress/units') {
        progressQueries.push(searchParams.get('notebookId'))
        // 收到作答后，服务器再读就把这次算进去（和真的服务器一样）。
        const unit = progress.units['paper-fixture|fixture-text-1']
        const counted = { ...progress, units: { 'paper-fixture|fixture-text-1': { ...unit, sessions: unit.sessions + posts.attempts.length, lastWrongs: posts.attempts.length ? 0 : unit.lastWrongs } } }
        return progressStatus === 200 ? route.fulfill({ json: counted }) : route.fulfill({ status: progressStatus, json: { error: 'down' } })
      }
      if (pathname === '/api/listening-attempts' && request.method() === 'POST') {
        posts.attempts.push(request.postDataJSON())
        return route.fulfill({ json: { recorded: 1, duplicates: 0, answeredCorrectly: [] } })
      }
      if (pathname === '/api/listening-dictation-results' && request.method() === 'POST') {
        posts.dictations.push(request.postDataJSON())
        return route.fulfill({ json: { id: 'dictation-1', cause: null } })
      }
      return route.fulfill({ status: 404, json: {} })
    })
    await page.goto(`http://127.0.0.1:${port}/?view=listening-notebook&notebookId=nb-fixture`)
    await page.getByRole('heading', { name: '第 1 题' }).waitFor()
    return { context, page, pageErrors, posts, progressQueries }
  }
  const rowMeta = async (page, id) => {
    // 作答时题单就在控制台下面；核对后收在右上角「题单 1/2」里。
    const list = page.getByRole('button', { name: /^题单/ })
    const opened = await list.isVisible()
    if (opened) await list.click()
    const text = await page.locator(`[data-notebook-item="${id}"] .eqb-row-content, [data-notebook-item="${id}"]`).first().innerText()
    if (opened) await page.keyboard.press('Escape')
    return text
  }

  // 1. Rows show the server progress; a material never practised says so.
  const { context, page, pageErrors, posts, progressQueries } = await openNotebook({ progressStatus: 200 })
  assert.deepEqual(progressQueries.slice(0, 1), ['nb-fixture'], 'progress is read for this notebook')
  await page.getByText('练过 2 次 · 上次错 1 题').first().waitFor()
  assert.match(await rowMeta(page, 'item-1'), /上次错 1 题/)
  assert.match(await rowMeta(page, 'item-2'), /没练过/)

  // 2. Checking sends one attempts batch with client ids and the practice session; the row updates at once.
  await page.locator('.notebook-choices input[type="radio"]').nth(1).check()
  await page.getByRole('button', { name: /^核对答案/ }).click()
  await page.locator('.material-practice[data-phase="review"]').waitFor()
  // 待发箱空着可能是还没放进去：先等这一批发到，再等箱子清空。
  for (const deadline = Date.now() + 10_000; !posts.attempts.length && Date.now() < deadline;) await page.waitForTimeout(50)
  await page.waitForFunction(() => !Object.keys(localStorage).some(key => key.startsWith('eqb.study-outbox')), null, { timeout: 5000 })
  assert.equal(posts.attempts.length, 1, 'one attempts batch per check')
  const [batch] = posts.attempts
  assert.equal(batch.items.length, 1)
  assert.equal(batch.items[0].choice, 'B')
  assert.match(batch.items[0].clientId, uuid, 'each question carries a client id')
  assert.equal(batch.session.entry, 'notebook')
  assert.equal(batch.session.notebookId, 'nb-fixture')
  assert.equal(batch.session.device, 'wide')
  assert.equal(batch.session.segmentId, 'fixture-text-1')
  assert.equal(typeof batch.session.plays, 'number')
  assert.match(batch.session.id, uuid, 'the session has a client id')
  await page.getByText('练过 3 次 · 上次全对').first().waitFor()
  assert.match(await rowMeta(page, 'item-1'), /全对/, 'the row counts this check before the server is read again')

  // 3. A dictation in this review is recorded under the same session.
  await page.getByRole('button', { name: '听写这句' }).click()
  await page.getByRole('textbox', { name: '听到的句子' }).fill('I would like to borrow a book')
  await page.getByRole('button', { name: '对照原句' }).click()
  await page.waitForFunction(() => document.querySelector('.dictation-word'))
  // 对照一出来就已经存在本机（或已经发到）；发送在后面，机器忙时会晚一点到，等它到了再数。
  const keptLocally = await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('eqb.study-outbox') && key.includes('|dictation:')))
  assert.ok(keptLocally || posts.dictations.length, 'the dictation is on this device before it is sent')
  for (const deadline = Date.now() + 10_000; !posts.dictations.length && Date.now() < deadline;) await page.waitForTimeout(50)
  assert.equal(posts.dictations.length, 1, 'one dictation recorded')
  assert.equal(posts.dictations[0].sessionId, batch.session.id, 'the dictation carries the checked session id')
  assert.match(posts.dictations[0].clientId, uuid)
  assert.deepEqual(pageErrors, [], 'page has no runtime errors')
  await context.close()

  // 4. The progress endpoint failing leaves the notebook usable and rows without progress.
  const down = await openNotebook({ progressStatus: 503 })
  const meta = await rowMeta(down.page, 'item-2')
  assert.doesNotMatch(meta, /练过|全对|上次错/, 'no progress text when the server cannot say')
  assert.deepEqual(down.pageErrors, [], 'page has no runtime errors when progress fails')
  await down.context.close()

  console.log('listening notebook progress checks passed')
} finally {
  await browser?.close()
  await vite.close()
}
