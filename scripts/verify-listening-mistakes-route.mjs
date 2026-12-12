#!/usr/bin/env node
// verify-resource: browser-render
// Browser guard for 我的错题 on its own generic address (?view=mistakes, 听力题本规划 D):
// the old notebook address (notebookId=mistakes) is rewritten on boot and keeps the
// 「去听一遍」 target, which opens straight into the review with the recorded choices;
// 回到错题列表 and the topbar back close the opened item first, then go to the notebook list,
// whose 我的错题 row links to the new address. Mistakes of one material share a row. The 弱点概览 on top
// (shared SkillBar) starts collapsed, lists types seen ≥3 weakest first, gives only the weakest 只看这类错题
// (which filters the list) and remembers being open.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const app = fileURLToPath(new URL('../app/', import.meta.url))
const { chromium } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')

const lines = [
  ['W', 'Good morning, how can I help you today?'],
  ['M', 'I would like to borrow a book about local birds.'],
  ['W', 'Those are on the second floor, near the windows.'],
]
const digest = `sha256:${'b'.repeat(64)}`
function entry(n) {
  const questionId = `question:listening:${n}`
  const segmentId = 'listening-text-1'
  return {
    id: `mistake-${n}`, position: n, availability: 'ready', paperTitle: '演示卷',
    source: { paperId: 'paper-fixture', groupId: 'group:paper-fixture:listening', questionId },
    publication: { versionName: 'v1', sourceAssetVersion: 3, publicationDigest: digest },
    question: {
      questionId, questionNo: n, stem: `Question ${n}: what does the man want?`, officialAnswer: 'B', answer: 'B',
      options: ['A', 'B', 'C'].map((label, index) => ({ optionId: `${questionId}:${label}`, label, text: ['A map.', 'A book.', 'A ticket.'][index] })),
    },
    audio: { url: '/paper-assets/none.mp3', segmentId, firstQuestionId: questionId, questionNumbers: [n], startSeconds: 0, endSeconds: 9 },
    transcript: lines.map(([speaker, en]) => `${speaker}: ${en}`).join('\n'),
    material: {
      questionIds: [questionId], segmentId, transcript: 'x', summaryZh: 's', translationZh: 't',
      topic: { subtopic: 'a', theme: 'b', themeGroup: 'c' },
      sentences: lines.map(([speaker, en], index) => ({ id: `${segmentId}:${index + 1}`, speaker, en, zh: '译文', passes: [{ start: index * 3, end: index * 3 + 2.8 }] })),
    },
    analysis: {
      questionId, segmentId, officialAnswer: 'B', evidence: { quote: lines[1][1] }, reasonZh: `第 ${n} 题的讲评。`,
      stemTranslationZh: '男子想要什么？', optionTranslationsZh: { A: '地图', B: '书', C: '票' },
    },
  }
}
const mistake = {
  paperId: 'paper-fixture', groupId: 'group:paper-fixture:listening', questionId: 'question:listening:2',
  sourceAssetVersion: 3, segmentId: 'listening-text-1', choice: 'C', attemptedAt: '2026-12-01T00:00:00Z', marked: false,
  segmentChoices: { 'question:listening:1': 'A', 'question:listening:2': 'C' }, paperTitle: '演示卷', questionNo: 2,
  stemType: { id: 'detail', label: '细节事实' }, cause: null,
}
const sibling = { ...mistake, questionId: 'question:listening:1', questionNo: 1, choice: 'A', cause: { id: 'unclear', label: '没听清' } }
const reason = { ...mistake, segmentId: 'listening-text-2', questionId: 'question:listening:5', questionNo: 5, choice: 'A',
  segmentChoices: { 'question:listening:5': 'A' }, stemType: { id: 'reason', label: '原因' }, cause: null }
const mistakes = { total: 3, groups: [
  { trap: { id: 'distractor', label: '干扰项', hint: '说到了但不是答案。' }, items: [mistake, sibling] },
  { trap: { id: 'other', label: '其他', hint: '回到原文找依据。' }, items: [reason] },
] }
// 技能格：place 做过不满 3 道不列；bogus 不是认得的设问类型不列；分数低的在前。
const skills = { stem: [
  { key: 'reason', seen: 4, wrong: 1, score: 0.7 },
  { key: 'detail', seen: 6, wrong: 3, score: 0.4 },
  { key: 'place', seen: 2, wrong: 2, score: 0.2 },
  { key: 'bogus', seen: 9, wrong: 9, score: 0.1 },
], trap: [], cause: [] }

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
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(String(error)))
  await page.route('**/paper-assets/**', route => route.fulfill({ status: 404, body: '' }))
  await page.route('**/api/**', route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/api/auth/me') return route.fulfill({ json: { authRequired: true, user: { id: 'student', username: '演示学生', role: 'member' } } })
    if (pathname === '/api/listening-mistakes') return route.fulfill({ json: mistakes })
    if (pathname === '/api/listening-skills') return route.fulfill({ json: skills })
    if (pathname === '/api/listening-mistakes/material') return route.fulfill({ json: { entries: [entry(1), entry(2)] } })
    if (pathname === '/api/listening-notebooks') return route.fulfill({ json: { notebooks: [] } })
    if (pathname.startsWith('/api/listening-recommendations')) return route.fulfill({ json: { items: [] } })
    return route.fulfill({ status: 404, json: {} })
  })
  const search = () => new URL(page.url()).searchParams

  // 1. Old address from 整卷页「去听一遍」: rewritten, and the item opens in review with the recorded choices.
  await page.goto(`${origin}/?view=listening-notebook&notebookId=mistakes&paperId=paper-fixture&questionId=${encodeURIComponent(mistake.questionId)}`)
  await page.locator('.material-practice[data-phase="review"] .material-review-summary').waitFor()
  assert.equal(search().get('view'), 'mistakes', 'old address is rewritten to ?view=mistakes')
  assert.equal(search().get('notebookId'), null, 'notebookId is dropped')
  assert.equal(search().get('questionId'), mistake.questionId, 'the 去听一遍 target is kept')
  assert.match(await page.locator('.material-review-summary').innerText(), /答对 0 \/ 2/)
  assert.match(await page.locator('.mistake-opened-meta').innerText(), /错的是第 1–2 题/)
  await page.getByText('第 1 题的讲评。').waitFor()
  await page.getByRole('heading', { level: 1, name: '我的错题' }).waitFor()

  // 2. 回到错题列表 closes the opened item; the list shows the trap group.
  await page.getByRole('button', { name: '回到错题列表' }).click()
  await page.getByRole('heading', { name: /干扰项 · 2 道/ }).waitFor()
  assert.equal(await page.getByRole('button', { name: '回到错题列表' }).count(), 0)
  // Two mistakes of the same material share one row (one material per row, like the notebook).
  assert.equal(await page.locator('[data-mistake]').count(), 2, 'same-material mistakes share a row')
  assert.match(await page.locator('[data-mistake]').first().innerText(), /第 1–2 题 · 错 2 题/)

  // 2b. 弱点概览: collapsed by default; rows ≥3 seen, weakest first; only the weakest gets 只看这类错题, which filters.
  const toggle = page.locator('.mistake-skills-toggle')
  await toggle.waitFor()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'overview starts collapsed')
  assert.equal(await page.locator('.mistake-skills .eqb-skill-bar').first().isVisible(), false)
  await toggle.click()
  const labels = await page.locator('.mistake-skills .eqb-skill-bar-label').allInnerTexts()
  assert.deepEqual(labels, ['细节事实', '原因'], 'only types seen ≥3, weakest first')
  assert.deepEqual((await page.locator('.mistake-skills .eqb-skill-bar-count').allInnerTexts()).map(text => text.replace(/，/g, '').replace(/\s+/g, ' ').trim()),
    ['做对 3 / 做过 6', '做对 3 / 做过 4'], 'counts are right = seen - wrong over seen')
  assert.equal(await page.getByRole('button', { name: /这类错题$/ }).count(), 1, 'one next step only')
  await page.getByRole('button', { name: /只看细节事实这类错题/ }).click()
  assert.equal(await page.locator('[data-mistake]').count(), 1, 'filtered to the weakest type')
  assert.equal(await page.getByRole('heading', { name: /其他 · 1 道/ }).count(), 0)
  await page.getByRole('button', { name: '只看细节事实 2 道，移除这个筛选' }).click()
  assert.equal(await page.locator('[data-mistake]').count(), 2, 'clearing the filter shows all again')
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('mistake-skills-toggle')), true, 'focus returns to the overview')
  await page.goto(`${origin}/?view=mistakes`)
  await page.locator('.mistake-skills-toggle[aria-expanded="true"]').waitFor()

  // 3. Topbar back closes an opened item before leaving the page.
  await page.locator('[data-mistake] button').first().click()
  await page.locator('.material-practice[data-phase="review"]').waitFor()
  await page.locator('.topbar-back').click()
  await page.getByRole('heading', { name: /干扰项 · 2 道/ }).waitFor()
  assert.equal(search().get('view'), 'mistakes', 'closing an item stays on the page')

  // 4. Topbar back on the list goes to the notebook list, whose 我的错题 row links to the new address.
  await page.locator('.topbar-back').click()
  await page.waitForURL(url => new URL(url).searchParams.get('view') === 'my-space')
  assert.equal(search().get('spaceSection'), 'listening-notebooks')
  const row = page.getByRole('link', { name: '我的错题' })
  await row.waitFor()
  assert.equal(await row.getAttribute('href'), '?view=mistakes')
  await row.click()
  await page.getByRole('heading', { name: /干扰项 · 2 道/ }).waitFor()
  assert.equal(search().get('view'), 'mistakes')
  assert.equal(search().get('questionId'), null, 'opening from the list does not reopen the last item')

  assert.deepEqual(pageErrors, [], 'page has no runtime errors')
  console.log('listening mistakes route checks passed')
} finally {
  await browser?.close()
  await vite.close()
}
