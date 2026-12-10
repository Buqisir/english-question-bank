#!/usr/bin/env node
// verify-resource: browser-render
// 看原文听 + 精听播放器（听力题本规划 C，2026-12-10）在题本页的浏览器检查（Chromium，合成题本 + 合成静音录音）：
//   1. 录音稿每句的文字和原句逐字一致（连读弧只靠 CSS 画，不插字符），标记小段不嵌套；
//   2. 点在带连读的词上：出说明行（列出这个词上的全部标记），只播那一小段（播完自己停）；
//   3. 键盘 → ← ↑ 换句、回句首；R 循环 关→3 遍→5 遍→一直→关；焦点在输入框时键不生效；
//   4. 句末停：播到本句末尾自己停；
//   5. 语速、连读层开关记在本机；
//   6. 转折否定词加粗；没有连读标注的卷不出图例。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const app = fileURLToPath(new URL('../app/', import.meta.url))
const { chromium } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')

// 12 秒静音 WAV（8 kHz 单声道 16 位），够每句 2 秒。
function silentWav(seconds) {
  const rate = 8000
  const data = rate * seconds * 2
  const buffer = Buffer.alloc(44 + data)
  buffer.write('RIFF', 0); buffer.writeUInt32LE(36 + data, 4); buffer.write('WAVE', 8)
  buffer.write('fmt ', 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(rate, 24); buffer.writeUInt32LE(rate * 2, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36); buffer.writeUInt32LE(data, 40)
  return buffer
}
const WAV = silentWav(12)

const lines = [
  ['W', 'People are worried about online security.', '人们担心网络安全。'],
  ['M', 'What advice?', '什么建议？'],
  ['W', 'It’s not that I’m addicted to it, but I need the alarm.', '不是上瘾，而是需要闹钟。'],
  ['M', 'Switch it off and on once a day.', '每天关机再开机一次。'],
  ['W', 'Sounds reasonable.', '听起来有道理。'],
]
const segmentId = 'fixture-text-1'
const sentences = lines.map(([speaker, en, zh], index) => ({
  id: `${segmentId}:${index + 1}`, speaker, en, zh, utf16Start: 0, utf16End: en.length,
  passes: [{ start: index * 2, end: index * 2 + 1.9 }],
  ...(index === 2 ? { questionNumbers: [1] } : {}),
}))
const at = (sentence, word) => sentence.indexOf(word)
const connected = {
  [`${segmentId}:1`]: [
    { type: 'link', from: 0, to: 10, heard: 'pipəlɑ', at: [0.1, 0.5] },
    { type: 'link', from: at(lines[0][1], 'worried about'), to: at(lines[0][1], 'worried about') + 13, heard: 'wɝidəbaʊ', at: [0.6, 1.0] },
  ],
  [`${segmentId}:3`]: [
    { type: 'flap', from: at(lines[2][1], 'that'), to: at(lines[2][1], 'that') + 4, heard: 'ðæɾ', at: [4.4, 4.6] },
    { type: 'link', from: at(lines[2][1], 'that'), to: at(lines[2][1], 'that I’m') + 8, heard: 'ðæɾaɪm', at: [4.4, 4.8] },
    { type: 'weak', from: at(lines[2][1], 'to'), to: at(lines[2][1], 'to') + 2, heard: 'tə', at: [5.0, 5.1] },
  ],
}
const questionId = 'question:fixture:1'
const options = ['A', 'B', 'C'].map((label, index) => ({ optionId: `${questionId}:${label}`, label, text: ['A map.', 'An alarm.', 'A ticket.'][index] }))
const material = {
  questionIds: [questionId], segmentId, sentences, transcript: lines.map(([s, en]) => `${s}: ${en}`).join('\n'),
  summaryZh: '谈手机安全。', translationZh: '', topic: { subtopic: '科技', theme: '人与社会', themeGroup: '科技' },
}
const item = {
  id: 'item-1', position: 1, addedAt: '2026-01-01T00:00:00Z',
  source: { paperId: 'paper-fixture', groupId: 'group:paper-fixture:listening', questionId },
  publication: { versionName: 'v1', sourceAssetVersion: 1, publicationDigest: 'sha256:fixture' },
  paperTitle: '演示卷', availability: 'ready',
  question: { questionId, questionNo: 1, stem: 'What does the man need?', options, officialAnswer: 'B', answer: 'B' },
  audio: { url: '/paper-assets/paper-fixture/versions/v1/listening/playback.wav', segmentId, firstQuestionId: questionId,
    questionNumbers: [1], startSeconds: 0, endSeconds: 10 },
  transcript: material.transcript, material,
  analysis: { questionId, segmentId, officialAnswer: 'B', evidence: { quote: lines[2][1] }, reasonZh: '他需要闹钟。',
    stemTranslationZh: '男子需要什么？', optionTranslationsZh: { A: '地图。', B: '闹钟。', C: '票。' } },
}
const notebook = {
  notebook: { id: 'nb-fixture', name: '演示题本', itemCount: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', shareId: null },
  items: [item],
}

const vite = await createServer({
  root: app, configFile: `${app}vite.config.ts`, logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, hmr: false },
})
let browser
try {
  await vite.listen()
  const { port } = vite.httpServer.address()
  browser = await chromium.launch({ channel: 'chromium', args: ['--autoplay-policy=no-user-gesture-required'] })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(String(error)))
  let marksServed = true
  await page.route('**/paper-assets/**', route => {
    const range = route.request().headers().range
    const [, a, b] = /bytes=(\d+)-(\d*)/.exec(range || 'bytes=0-') || []
    const start = Number(a || 0)
    const end = b ? Number(b) : WAV.length - 1
    return route.fulfill({ status: 206, body: WAV.subarray(start, end + 1), headers: {
      'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${WAV.length}`,
    } })
  })
  await page.route('**/api/**', route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/api/auth/me') return route.fulfill({ json: { authRequired: true, user: { id: 'student', username: '演示学生', role: 'student' } } })
    if (pathname === '/api/listening-notebooks/nb-fixture') return route.fulfill({ json: notebook })
    if (pathname === '/api/listening-notebooks') return route.fulfill({ json: { notebooks: [notebook.notebook] } })
    if (pathname === '/api/listening-connected-speech') return marksServed
      ? route.fulfill({ json: { paperId: 'paper-fixture', segments: { [segmentId]: { sentences: connected } } } })
      : route.fulfill({ json: { paperId: 'paper-fixture', segments: {} } })
    return route.fulfill({ status: 404, json: {} })
  })
  const openReview = async () => {
    await page.goto(`http://127.0.0.1:${port}/?view=listening-notebook&notebookId=nb-fixture`)
    await page.getByRole('button', { name: /不作答/ }).click()
    await page.locator('.listening-follow-line').first().waitFor()
  }
  await openReview()
  await page.locator('.ts-legend').waitFor()
  const audio = () => page.evaluate(() => {
    const node = document.querySelector('audio')
    return { time: node.currentTime, paused: node.paused, rate: node.playbackRate }
  })
  const current = () => page.evaluate(() => [...document.querySelectorAll('.listening-follow-line')]
    .findIndex(row => row.getAttribute('aria-current') === 'true'))

  // 1. 文字逐字一致、不嵌套。
  const texts = await page.locator('.listening-follow-line .listening-follow-sentence').allTextContents()
  assert.deepEqual(texts, lines.map(([, en]) => en), 'sentence text must equal the source sentence exactly')
  assert.equal(await page.locator('.ts-cs .ts-cs, .ts-cs .ts-cue, .ts-cue .ts-cs').count(), 0, 'mark pieces must not nest')
  assert.ok(await page.locator('.ts-cs[data-cs-gap]').count() >= 3, 'links draw an arc on the gap')
  assert.deepEqual(await page.locator('.ts-cue').allTextContents(), ['not', 'but'], 'contrast and negation words are marked')

  // 2. 点 that：列出闪音和连读，只播那一小段。
  await page.locator('.listening-follow-line').nth(2).locator('[data-at]', { hasText: /^tha$/ }).click()
  const explain = page.locator('.ts-explain')
  await explain.waitFor()
  assert.deepEqual(await explain.locator('li b').allTextContents(), ['闪音', '连读'], 'the explanation lists every mark on the word')
  await page.waitForFunction(() => document.querySelector('audio').paused, null, { timeout: 4000 })
  const clipEnd = (await audio()).time
  assert.ok(clipEnd > 4.3 && clipEnd < 5.3, `the clip stops right after the mark (stopped at ${clipEnd.toFixed(2)} s)`)
  await explain.getByRole('button', { name: '收起说明' }).click()

  // 3. 键盘。
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(() => !document.querySelector('audio').paused)
  assert.ok(await current() >= 1, 'ArrowRight goes to the next sentence')
  await page.keyboard.press(' ')
  await page.waitForFunction(() => document.querySelector('audio').paused)
  const before = await current()
  await page.keyboard.press('ArrowLeft')
  await page.waitForFunction(index => [...document.querySelectorAll('.listening-follow-line')]
    .findIndex(row => row.getAttribute('aria-current') === 'true') === index, before - 1)
  await page.keyboard.press(' ')
  const loop = page.locator('.listening-sentence-keys [aria-keyshortcuts="R"]')
  const labels = []
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('r')
    labels.push(((await loop.locator('.listening-sentence-key-label').textContent()) ?? '').trim())
  }
  assert.deepEqual(labels, ['循环 3 遍', '循环 5 遍', '一直循环', '单句循环'], 'R cycles the loop count')
  // 焦点在输入框里，键不生效。
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.id = 'probe-input'
    document.body.append(input)
    input.focus()
  })
  await page.keyboard.press('r')
  assert.equal(((await loop.locator('.listening-sentence-key-label').textContent()) ?? '').trim(), '单句循环', 'keys are ignored while typing')
  await page.evaluate(() => document.getElementById('probe-input').remove())

  // 循环 3 遍：在同一句里跳回句首，满 3 遍停在句末。
  await page.keyboard.press(' ')
  await page.waitForFunction(() => document.querySelector('audio').paused)
  await page.locator('.listening-follow-play').nth(3).click()
  await page.keyboard.press('r')
  await page.waitForFunction(() => document.querySelector('audio').paused, null, { timeout: 12000 })
  const looped = await audio()
  assert.ok(looped.time >= 7.8 && looped.time < 8.4, `three loops stop at the sentence end (stopped at ${looped.time.toFixed(2)} s)`)
  assert.equal(((await loop.locator('.listening-sentence-key-label').textContent()) ?? '').trim(), '单句循环', 'the loop ends after its count')

  // 4. 句末停。
  await page.getByRole('button', { name: '句末停' }).click()
  await page.locator('.listening-follow-play').nth(0).click()
  await page.waitForFunction(() => document.querySelector('audio').paused, null, { timeout: 4000 })
  const stopped = await audio()
  assert.ok(stopped.time >= 1.85 && stopped.time < 2.1, `auto-stop pauses at the sentence end (${stopped.time.toFixed(2)} s)`)
  await page.getByRole('button', { name: '句末停' }).click()

  // 5. 语速、连读层开关记在本机。
  await page.locator('.listening-transport-speed').click()
  await page.getByRole('button', { name: '隐藏连读标记' }).click()
  assert.equal(await page.locator('.ts-cs').count(), 0, 'hiding the layer removes the marks')
  await openReview()
  await page.locator('.ts-legend').waitFor()
  assert.equal((await audio()).rate, 1.25, 'the rate is remembered')
  assert.equal(await page.locator('.ts-cs').count(), 0, 'the hidden layer stays hidden')
  await page.getByRole('button', { name: '显示连读标记' }).click()

  // 6. 没有标注的卷：不出图例和标记，转折词照常。
  marksServed = false
  await openReview()
  await page.waitForTimeout(300)
  assert.equal(await page.locator('.ts-legend, .ts-cs').count(), 0, 'no marks, no legend')
  assert.equal(await page.locator('.ts-cue').count(), 2, 'cue words still show')

  assert.deepEqual(pageErrors, [], 'page has no runtime errors')
  console.log('listening precision checks passed')
} finally {
  await browser?.close()
  await vite.close()
}
