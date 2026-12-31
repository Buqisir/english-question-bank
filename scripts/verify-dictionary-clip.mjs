#!/usr/bin/env node
// verify-resource: browser-render
// 词条页「原声」只取一句（BUB-669）。防住的错：
//   - 又去拉整卷录音；放过的句子再点又下载一遍；
//   - 录音还没到时连点两下，两次都不响、图标一直停在等待；
//   - 换点别的句子时两句一起响；服务器切不了这一句时没有退回整卷录音。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))

const wav = seconds => {
  const bytes = Buffer.alloc(44 + seconds * 16000)
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40)
  return bytes
}
const sentence = wav(1)
const whole = wav(20)
const requests = []

// 直接加载真模块：去掉类型，按扩展名补全；图标 hook 只用到不依赖 React 的 trackAudioIconState。
function moduleSource(pathname) {
  for (const file of [pathname, `${pathname}.ts`, `${pathname}.tsx`]) {
    let text
    try { text = readFileSync(`${root}${file}`, 'utf8') } catch { continue }
    if (/\.tsx?$/.test(file)) text = stripTypeScriptTypes(text)
    return text.replace(/import .*from 'react'/, 'const useState=0,useRef=0,useCallback=0,useEffect=0')
  }
  return null
}

const server = createServer((request, response) => {
  const { pathname, searchParams } = new URL(request.url, 'http://x')
  if (pathname === '/') return response.writeHead(200, { 'content-type': 'text/html' }).end('<p>x</p>')
  if (pathname.endsWith('.mp3')) {
    const clip = searchParams.get('clip')
    requests.push({ pathname, clip })
    if (clip && pathname.includes('/uncut/')) return response.writeHead(422).end()
    const body = clip ? sentence : whole
    const send = () => {
      const from = Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0)
      response.writeHead(206, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'cache-control': 'private, no-store',
        'content-length': body.length - from, 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` })
      response.end(body.subarray(from))
    }
    return pathname.includes('/slow/') ? setTimeout(send, 600) : send()
  }
  const text = moduleSource(pathname)
  if (text === null) return response.writeHead(404).end()
  return response.writeHead(200, { 'content-type': 'text/javascript' }).end(text)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ channel: 'chromium', args: ['--autoplay-policy=no-user-gesture-required'] })
try {
  const page = await browser.newPage()
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.evaluate(async () => {
    window.made = []
    const Native = window.Audio
    window.Audio = function () { const audio = new Native(); window.made.push(audio); return audio }
    window.clips = await import('/app/src/features/paper-browse/selection/dictionaryAudio.ts')
    window.log = []
    window.clips.subscribeDictionaryAudio(() => { const { key, state } = window.clips.getDictionaryAudioSnapshot(); window.log.push(`${key}:${state}`) })
    window.play = (paper, start = 5) => {
      window.clips.playDictionaryClip(`/paper-assets/${paper}/latest/listening/playback.mp3`, start, start + 1, paper).catch(() => window.log.push(`${paper}:rejected`))
    }
  })
  const take = () => requests.splice(0)
  const logged = entry => page.waitForFunction(value => window.log.includes(value), entry, { timeout: 8000 })
  const reset = () => page.evaluate(() => { window.log.length = 0 })

  await page.evaluate(() => window.play('one'))
  await logged('one:idle')
  assert.deepEqual(await page.evaluate(() => window.log), ['one:waiting', 'one:playing', 'one:idle'], 'plays and stops at the end')
  assert(take().every(item => item.clip === '5.000,6.000'), 'only the sentence is requested, never the whole recording')

  await reset()
  await page.evaluate(() => window.play('one'))
  await logged('one:playing')
  await logged('one:idle')
  assert.equal(take().length, 0, 'the same sentence again is not downloaded again')

  await reset()
  await page.evaluate(async () => { window.play('slow'); await new Promise(resolve => setTimeout(resolve, 150)); window.play('slow') })
  await logged('slow:playing')
  await logged('slow:idle')

  await reset()
  await page.evaluate(async () => { window.play('slow', 8); window.play('two') })
  await logged('two:playing')
  await page.waitForTimeout(700)
  assert(await page.evaluate(() => window.made.filter(audio => !audio.paused).length) <= 1, 'one sentence at a time')
  assert(!(await page.evaluate(() => window.log)).includes('slow:playing'), 'the sentence clicked away from stays silent')

  await reset()
  take()
  await page.evaluate(() => { window.clips.prepareDictionaryClip('/paper-assets/three/latest/listening/playback.mp3', 5, 6) })
  await page.waitForTimeout(300)
  const prepared = take().length
  assert(prepared > 0, 'pointing at the button fetches the sentence')
  await page.evaluate(() => window.play('three'))
  await logged('three:playing')
  assert.equal(take().length, 0, 'the click uses what was fetched')

  await reset()
  await page.evaluate(() => window.play('uncut'))
  await logged('uncut:playing')
  await logged('uncut:idle')
  assert(take().some(item => item.clip === null), 'falls back to the whole recording')
  console.log('verify-dictionary-clip: PASS (one sentence, replay, double click, switching, prepare, fallback)')
} finally {
  await browser.close()
  await new Promise(resolve => server.close(resolve))
}
