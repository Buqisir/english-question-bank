#!/usr/bin/env node
// verify-resource: browser-render
// 看原文听 + 精听播放器（听力题本规划 C，2026-12-10）在题本页的浏览器检查（Chromium，合成题本 + 合成静音录音）：
//   1. 录音稿每句的文字和原句逐字一致（连读弧只靠 CSS 画，不插字符），标记小段不嵌套；
//   2. 点在带连读的词上：出说明行（列出这个词上的全部标记），只播那一小段（播完自己停）；
//   3. 键盘 → ← ↑ 换句、回句首；R 循环 关→3 遍→5 遍→一直→关；焦点在输入框时键不生效；
//   4. 句末停：播到本句末尾自己停；
//   5. 语速、连读层开关记在本机；
//   6. 转折否定词加粗；没有连读标注的卷不出图例；
//   6b. 电脑上双击选词不开始播放；
//   6c. 双击连字符词的一半查整个词（BUB-595）：句里每个词各包一个 span，题号角标不算原文；
//   8. 录音稿 ⓘ 只列这段出现的标记；
//   7. 苹果 WebKit 上句子提前 0.2 秒起播（Safari 跳转后开头约 0.15–0.18 秒听不到），高亮和句末停不受影响。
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
  ['M', 'Switch it off for a two-week trial.', '关机两周试试。'],
  ['W', 'Sounds reasonable.', '听起来有道理。'],
]
const segmentId = 'fixture-text-1'
const transcriptLines = lines.map(([s, en]) => `${s}: ${en}`)
const lineStart = index => transcriptLines.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0) + lines[index][0].length + 2
const sentences = lines.map(([speaker, en, zh], index) => ({
  id: `${segmentId}:${index + 1}`, speaker, en, zh, utf16Start: lineStart(index), utf16End: lineStart(index) + en.length,
  // 头两句首尾相接（中间没有停顿的句子就是这样）：句末停也要停得住。
  passes: [{ start: index * 2, end: index * 2 + (index === 0 ? 2 : 1.9) }],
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
  questionIds: [questionId], segmentId, sentences, transcript: transcriptLines.join('\n'),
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
  const serveAudio = route => {
    const range = route.request().headers().range
    const [, a, b] = /bytes=(\d+)-(\d*)/.exec(range || 'bytes=0-') || []
    const start = Number(a || 0)
    const end = b ? Number(b) : WAV.length - 1
    return route.fulfill({ status: 206, body: WAV.subarray(start, end + 1), headers: {
      'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${WAV.length}`,
    } })
  }
  const searched = []
  const serveApi = route => {
    const { pathname, searchParams } = new URL(route.request().url())
    if (pathname === '/api/paper-dictionary/search') searched.push(searchParams.get('w'))
    if (pathname === '/api/auth/me') return route.fulfill({ json: { authRequired: true, user: { id: 'student', username: '演示学生', role: 'student' } } })
    if (pathname === '/api/listening-notebooks/nb-fixture') return route.fulfill({ json: notebook })
    if (pathname === '/api/listening-notebooks') return route.fulfill({ json: { notebooks: [notebook.notebook] } })
    if (pathname === '/api/listening-connected-speech') return marksServed
      ? route.fulfill({ json: { paperId: 'paper-fixture', segments: { [segmentId]: { sentences: connected } } } })
      : route.fulfill({ json: { paperId: 'paper-fixture', segments: {} } })
    return route.fulfill({ status: 404, json: {} })
  }
  await page.route('**/paper-assets/**', serveAudio)
  await page.route('**/api/**', serveApi)
  const openReview = async (target = page) => {
    await target.goto(`http://127.0.0.1:${port}/?view=listening-notebook&notebookId=nb-fixture`)
    await target.getByRole('button', { name: /不作答/ }).click()
    await target.locator('.listening-follow-line').first().waitFor()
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
  // [题号] 是题号标签，不算原文；其余文字（含连读弧所在的词）必须和原句一字不差。
  const texts = await page.locator('.listening-follow-line .listening-follow-sentence').evaluateAll(nodes => nodes.map(node => {
    const copy = node.cloneNode(true)
    copy.querySelectorAll('.pi-objective-mark-no').forEach(label => label.remove())
    return copy.textContent
  }))
  assert.deepEqual(texts, lines.map(([, en]) => en), 'sentence text must equal the source sentence exactly')
  assert.equal(await page.locator('.ts-cs .ts-cs, .ts-cs .ts-cue, .ts-cue .ts-cs').count(), 0, 'mark pieces must not nest')
  assert.ok(await page.locator('.ts-cs[data-cs-gap]').count() >= 3, 'links draw an arc on the gap')
  assert.deepEqual(await page.locator('.ts-cue').allTextContents(), ['not', 'but'], 'contrast and negation words are marked')
  // 证据句走全站题号规则（shared-ui/questionMarks.css）：淡薄荷底 + 前面 [题号]；题本页曾漏加载，只剩粗体 [题号]。
  const evidenceStyle = await page.locator('.listening-follow-sentence .pi-objective-mark.is-clue').first().evaluate(node => getComputedStyle(node).backgroundColor)
  assert.ok(!/rgba\(0, 0, 0, 0\)|transparent/.test(evidenceStyle), `the evidence sentence sits on the pale tint (${evidenceStyle})`)
  const numberStyle = await page.locator('.listening-follow-sentence .pi-objective-mark-no').first().evaluate(node => getComputedStyle(node).fontSize)
  assert.equal(numberStyle, '12px', 'the question number is the small label, not body-size bold')

  // 1b. 录音稿 ⓘ 只列这段出现的标记（BUB-468）。
  await page.getByRole('button', { name: '关于原文标记的说明' }).click()
  const info = page.locator('.eqb-info-popover')
  await info.waitFor()
  assert.deepEqual(await info.locator('p b').allTextContents(), ['淡绿底，前面标 [题号]', '粗体', '连读', '弱读', '闪音'], 'the marks note lists only the marks in this passage (the fixture has evidence, contrast words and three kinds of marks)')
  await page.keyboard.press('Escape')
  await info.waitFor({ state: 'detached' })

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
  // 停住以后仍算停在念完的那句：接着放放完下一句；下一句、回句首都从这句算起，不跳过一句。
  const firstSentence = async () => {
    await page.locator('.listening-follow-play').nth(0).click()
    await stopsNear(2, 'the first sentence')
    await page.evaluate(() => document.activeElement.blur())
  }
  const stopsNear = async (seconds, what) => {
    await page.waitForFunction(() => !document.querySelector('audio').paused)
    await page.waitForFunction(() => document.querySelector('audio').paused, null, { timeout: 6000 })
    const { time } = await audio()
    assert.ok(Math.abs(time - seconds) < 0.2, `${what} stops at ${seconds} s (stopped at ${time.toFixed(2)} s)`)
  }
  // 焦点留在句子的播放键上时，空格是再按一次那个键。
  await page.evaluate(() => document.activeElement.blur())
  await page.keyboard.press(' ')
  await stopsNear(3.9, 'play after an auto-stop')
  await firstSentence()
  await page.keyboard.press('ArrowRight')
  await stopsNear(3.9, 'next after an auto-stop')
  await firstSentence()
  await page.keyboard.press('ArrowUp')
  await stopsNear(2, 'replay after an auto-stop')
  // 点第 3 句的连读片段，放完再按播放：接着放到第 3 句末，不会以为前一句刚念完马上停。
  await page.locator('.listening-follow-play').nth(1).click()
  await stopsNear(3.9, 'the second sentence')
  await page.locator('.listening-follow-line').nth(2).locator('[data-at]', { hasText: /^tha$/ }).click()
  await page.waitForFunction(() => document.querySelector('audio').paused && document.querySelector('audio').currentTime > 4.3)
  await page.locator('.ts-explain').getByRole('button', { name: '收起说明' }).click()
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press(' ')
  await stopsNear(5.9, 'play after a clip')
  // 「听原句」停住后再点一次，还是停在这一句末。
  for (const what of ['the evidence sentence', 'the evidence sentence again']) {
    await page.getByRole('button', { name: '听原句' }).click()
    await stopsNear(5.9, what)
  }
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

  // 6a. 最后一句的止点正好等于、或晚于这一段录音的末尾（BUB-669）：循环照样放满 3 遍，不会被段尾先停掉。
  const lastPass = sentences.at(-1).passes[0]
  for (const end of [10, 10.4]) {
    lastPass.end = end
    await openReview()
    await page.evaluate(() => {
      window.replays = 0
      document.querySelector('audio').addEventListener('seeked', event => { if (event.target.currentTime < 8.3) window.replays += 1 })
    })
    await page.locator('.listening-follow-play').last().click()
    await page.keyboard.press('r')
    await page.waitForFunction(() => window.replays >= 2, null, { timeout: 3000 }).catch(() => {})
    await page.waitForFunction(() => document.querySelector('audio').paused, null, { timeout: 9000 })
    assert.equal(await page.evaluate(() => window.replays), 3, `the last sentence loops three times when it ends at ${end} s of a 10 s segment`)
  }
  lastPass.end = 9.9

  // 6b. 电脑上双击选词：第一下开始的播放被撤回，停在原处，只留下选中的词。
  const beforeDouble = await audio()
  await page.locator('.listening-follow-line').nth(0).locator('.listening-follow-sentence').dblclick({ position: { x: 20, y: 10 } })
  await page.waitForTimeout(200)
  const afterDouble = await audio()
  assert.equal(afterDouble.paused, true, 'a double-click to select a word does not start playback')
  assert.ok(Math.abs(afterDouble.time - beforeDouble.time) < 0.05, `a double-click leaves the position where it was (${beforeDouble.time.toFixed(2)} → ${afterDouble.time.toFixed(2)} s)`)
  assert.ok((await page.evaluate(() => String(window.getSelection()))).trim().length > 0, 'the double-clicked word stays selected')

  // 6c. 双击 two-week 的 two，查的是 two-week；选区后面的题号角标、前面的 [题号] 不连进词里。
  marksServed = true
  await openReview()
  await page.locator('.ts-legend').waitFor()
  await page.locator('.listening-follow-line').nth(3).locator('[data-at]', { hasText: /^two/ }).dblclick({ position: { x: 5, y: 8 } })
  await page.waitForFunction(() => String(window.getSelection()).trim().length > 0)
  for (let wait = 0; wait < 20 && !searched.length; wait++) await page.waitForTimeout(100)
  assert.equal(searched.at(-1), 'two-week', `double-clicking half of a hyphenated word looks up the whole word (${searched.join(', ')})`)
  // 句中大写又查不到的词说「可能是人名或地名」，句首的照旧。
  const notFound = await page.evaluate(async () => {
    const { notFoundText } = await import('/src/features/dictionary/breakdownContext.ts')
    const host = document.createElement('p')
    host.innerHTML = '<b>What is it?</b><i class="ps-option-label">A</i><span>Rossi</span> met <span>Puett</span>.'
    document.body.append(host)
    const says = [...host.querySelectorAll('span')].map(node => {
      const range = document.createRange()
      range.selectNodeContents(node)
      return notFoundText(range)
    })
    host.remove()
    return says
  })
  assert.deepEqual(notFound, ['该词暂未加入', '可能是人名或地名'])
  const marked = await page.evaluate(async () => {
    const { textAround } = await import('/src/features/dictionary/breakdownContext.ts')
    const host = document.createElement('div')
    host.innerHTML = '<span class="listening-follow-sentence"><span>a </span><b class="pi-objective-mark-no">[2]</b><span id="job">part</span><span>-time</span><sup class="pi-objective-mark-clue-no">3</sup><span> job</span></span>'
    document.body.append(host)
    const range = document.createRange()
    range.selectNodeContents(host.querySelector('#job'))
    const around = textAround(range)
    host.remove()
    return [around.text, around.text.slice(around.start, around.end)]
  })
  assert.deepEqual(marked, ['a  part-time job', 'part'], 'question labels and clue numbers are not part of the text around a word')

  // 7. 苹果 WebKit（用 iPhone Safari 的 UA 模拟）：句子提前 0.2 秒起播，句首不被吞；
  //    提前的这一小截仍算这一句（高亮不先落到上一句，上一句的句末停不抢），句末停照旧停在本句末尾。
  marksServed = true
  const safari = await browser.newContext({ viewport: { width: 1440, height: 900 },
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1' })
  const ios = await safari.newPage()
  ios.on('pageerror', error => pageErrors.push(String(error)))
  await ios.route('**/paper-assets/**', serveAudio)
  await ios.route('**/api/**', serveApi)
  await openReview(ios)
  await ios.getByRole('button', { name: '句末停' }).click()
  await ios.locator('.listening-follow-play').nth(3).click()
  const lead = await ios.evaluate(() => document.querySelector('audio').currentTime)
  assert.ok(lead > 5.7 && lead < 5.9, `WebKit starts a sentence 0.2 s early (seeked to ${lead.toFixed(2)} s)`)
  assert.equal(await ios.evaluate(() => [...document.querySelectorAll('.listening-follow-line')]
    .findIndex(row => row.getAttribute('aria-current') === 'true')), 3, 'the lead-in still highlights the chosen sentence')
  await ios.waitForFunction(() => document.querySelector('audio').paused, null, { timeout: 5000 })
  const iosStop = await ios.evaluate(() => document.querySelector('audio').currentTime)
  assert.ok(iosStop >= 7.85 && iosStop < 8.1, `the lead-in does not trigger the previous sentence's auto-stop (${iosStop.toFixed(2)} s)`)
  await safari.close()

  assert.deepEqual(pageErrors, [], 'page has no runtime errors')
  console.log('listening precision checks passed')
} finally {
  await browser?.close()
  await vite.close()
}
