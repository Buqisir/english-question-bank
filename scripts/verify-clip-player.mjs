#!/usr/bin/env node
// verify-resource: browser-render
// 录音播放模块（BUB-632）。防住的错：断网后听写页一直停在「第 1 遍」、网好了再按也放不出来，只能刷新。
//   1. 模块检查（假 <audio>）：各种断网、换音轨、暂停，每一种 play() 都要收场；
//   2. 真浏览器里的课堂听写页和学生扫码页（合成静音录音，服务器说断就断）：
//      录音没取到 → 说清楚没放出来 → 网好了再按能放；放到一半断 → 「正在缓冲」→ 网好了自己接上；
//      放到一半录音彻底取不到 → 说清楚 → 再按从这一句重放；从媒体键暂停又恢复，到句末照样停；
//   3. 今日听力的听写、连着听、教材单元「听力里怎么读」：没取到 → 说清楚 → 网好了再按能放；
//      连着听连材料也没取到时停在这一段，不一路跳到最后；
//   4. 整卷页的播放条和讲评栏、题本用的播放条：没取到 → 说清楚 → 网好了再按能放；放到一半断 → 「正在缓冲」，
//      进度条和后面的键不挪位置 → 自己接上；省流量音轨放不了 → 换回 MP3 接着放，不报错；
//      没播过先拖进度条，时间、读屏数值、锁屏进度马上跟上，不去取录音；没放出来后拖进度、没加载完时双击查词，再按播放都从该在的地方放；「⋯」里的大小跟着正在放的那条。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const app = fileURLToPath(new URL('../app/', import.meta.url))
const unit = spawnSync(process.execPath, ['--test', `${app}src/features/paper-browse/clipPlayer.test.mjs`], { stdio: 'inherit' })
if (unit.status !== 0) process.exit(unit.status ?? 1)

const playwright = createRequire(new URL('../app/package.json', import.meta.url))('playwright')
// 本地可用 CLIP_PLAYER_BROWSER=webkit 换 WebKit 跑。
const engine = process.env.CLIP_PLAYER_BROWSER || 'chromium'

// 120 秒静音 WAV（8 kHz 单声道 16 位，约 1.9 MB）：断在一半时浏览器手里不会已经有整份。
const SECONDS = 120
const BYTES_PER_SECOND = 16000
const WAV = Buffer.alloc(44 + SECONDS * BYTES_PER_SECOND)
WAV.write('RIFF', 0); WAV.writeUInt32LE(WAV.length - 8, 4); WAV.write('WAVEfmt ', 8)
WAV.writeUInt32LE(16, 16); WAV.writeUInt16LE(1, 20); WAV.writeUInt16LE(1, 22)
WAV.writeUInt32LE(8000, 24); WAV.writeUInt32LE(BYTES_PER_SECOND, 28); WAV.writeUInt16LE(2, 32); WAV.writeUInt16LE(16, 34)
WAV.write('data', 36); WAV.writeUInt32LE(WAV.length - 44, 40)

const play = {
  title: '听写单', mode: 'cloze', count: 2, audio: { url: '/rec/sheet.wav', codec: 'wav', duration: SECONDS },
  items: [{ no: 1, available: true, start: 2, end: 40 }, { no: 2, available: true, start: 50, end: 60 }],
}

const listeningEntry = (paperId, url) => ({
  availability: 'ready', id: `e-${paperId}`, source: { paperId, groupId: 'g', questionId: 'q1' }, paperTitle: `试卷 ${paperId}`,
  publication: { sourceAssetVersion: 'v', publicationDigest: 'd' },
  question: { questionId: 'q1', questionNo: 1, stem: 'x', options: [] }, transcript: 'Hello there my friend.',
  audio: { segmentId: 'listening-text-1', startSeconds: 2, endSeconds: 50, url },
  material: { segmentId: 'listening-text-1', sentences: [{ id: 's1', text: 'Hello there my friend.', en: 'Hello there my friend.', speaker: 'W', passes: [{ start: 4, end: 26 }] }] },
})
const recent = paperId => ({ paperId, segmentId: 'listening-text-1', groupId: 'g', questionId: 'q1', paperTitle: `试卷 ${paperId}`, questionNumbers: [1], topic: null, lastAt: '2026-12-20T00:00:00Z' })
const unitEntry = { unitKey: 'u1', bookKey: 'b1', book: '必修一', unit: 'Unit 1', order: 1, title: 'Teenage Life', structure: null, words: 0 }
const LISTENING_API = {
  '/api/listening-replay/recent': { items: [recent('p1'), recent('p2'), recent('p3')] },
  '/api/listening-today': {
    dayKey: 'd', weakest: null, total: 1, remaining: 1,
    items: [{ kind: 'dictation', done: false, target: 1, doneCount: 0, cards: [{
      id: 'c1', sentence: 'Hello', label: 'x', isNew: false,
      anchor: { paperId: 'p1', groupId: 'g', questionId: 'q1', segmentId: 'listening-text-1', sentenceId: 's1', startSec: 4, endSec: 26 },
      next: { again: { unit: 'minute', value: 10 }, good: { unit: 'day', value: 1 } },
    }] }],
  },
  '/api/unit-packs': { units: [unitEntry] },
  '/api/unit-packs/u1': { pack: {
    edition: 'e', visibility: 'public', unit: unitEntry, summary: {}, words: [],
    listening: { status: 'ok', items: [{ headword: 'hello', text: 'Hello there my friend.', surface: 'Hello', link: { paper: 'p1', seg: 'listening-text-1', sent: 's1' } }] },
  } },
}

/** net：ok 正常；down 一连就断；gone 给 404；cut 给前 bytes 个字节就断，之后变成 then；
 *  part 好好给完前 bytes 个字节，再要后面的就连不上。每页一份，互不影响。 */
const nets = new Map()
function serveAudio(req, res) {
  const net = nets.get(/[?&]page=(\w+)/.exec(`${req.url} ${req.headers.referer ?? ''}`)?.[1]) ?? { mode: 'ok' }
  if (net.mode === 'gone') return res.writeHead(404).end()
  const [, from = 0, to] = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '') ?? []
  const start = Number(from)
  if (net.mode === 'down' || (net.mode === 'part' && start >= net.bytes)) return req.socket.destroy()
  const end = Math.min(to ? Number(to) : WAV.length - 1, net.mode === 'part' ? net.bytes - 1 : Infinity)
  res.writeHead(req.headers.range ? 206 : 200, {
    'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': end - start + 1,
    ...(req.headers.range ? { 'content-range': `bytes ${start}-${end}/${WAV.length}` } : {}),
  })
  if (net.mode !== 'cut') return res.end(WAV.subarray(start, end + 1))
  net.mode = net.then
  res.write(WAV.subarray(start, Math.min(end + 1, start + net.bytes)))
  setTimeout(() => req.socket.destroy(), 300)
}

const PLAYER_FIXTURE = `<!doctype html><html lang="zh"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
import React, { useCallback, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '/src/index.css'
import '/src/App.css'
import '/src/features/paper-browse/paperBrowsePage.css'
import { ListeningSegmentPlayer } from '/src/features/paper-browse/ListeningSegmentPlayer.tsx'
import { useMediaSession } from '/src/features/paper-browse/useMediaSession.ts'
import { ListeningSentenceFollow } from '/src/features/paper-browse/ListeningSentenceFollow.tsx'
const query = new URLSearchParams(location.search)
const source = { url: '/rec/sheet.wav?page=' + query.get('page'), byteLength: 9 * 1024 * 1024, renditions: JSON.parse(query.get('renditions')) }
if (source.renditions.length) localStorage.setItem('eqb-listening-save-data-v1', 'on')
const sentences = ['First sentence here.', 'Second sentence here.'].map((en, index) => ({ id: 's' + index, speaker: 'W', en, text: en, zh: '',
  passes: [{ start: 4 + index * 36, end: 34 + index * 36 }] }))
const h = React.createElement
const track = { title: '测试', artist: '', album: '', startSeconds: 2, endSeconds: 100 }
const handlers = { onPlay() {}, onPause() {} }
function Fixture() {
  const [audio, setAudio] = useState(null)
  const attach = useCallback((_id, node) => setAudio(node), [])
  useMediaSession(audio, track, handlers)
  return h('div', { style: { padding: '160px 16px 16px' } },
    h(ListeningSegmentPlayer, { source, label: '测试', startSeconds: 2, endSeconds: 100, playerId: 'p', dataSaver: true, onActivate() {}, onPlayerAudio: attach }),
    h('div', { style: { marginTop: 48, maxWidth: 420 } }, h(ListeningSentenceFollow, { audio, sentences, precision: true, onActivate() {} })))
}
createRoot(document.getElementById('root')).render(h(Fixture))
</script></body></html>`

const vite = await createServer({
  root: app, configFile: `${app}vite.config.ts`, logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  plugins: [{ name: 'fixture-audio', configureServer(server) {
    server.middlewares.use('/rec/sheet.wav', serveAudio)
    server.middlewares.use('/rec/playback-opus24.webm', (_req, res) => res.writeHead(404).end())
    server.middlewares.use('/player-fixture', async (req, res) => {
      res.setHeader('content-type', 'text/html')
      res.end(await server.transformIndexHtml('/player-fixture', PLAYER_FIXTURE))
    })
  } }],
})
let browser
try {
  await vite.listen()
  const base = `http://127.0.0.1:${vite.httpServer.address().port}`
  browser = await playwright[engine].launch(engine === 'chromium'
    ? { channel: 'chromium', args: ['--autoplay-policy=no-user-gesture-required'] } : {})
  // 先热一次：几页同时冷启动时 Vite 会边编译边刷新页面。
  const warm = await browser.newPage()
  await warm.route('**/api/**', route => route.fulfill({ status: 404, json: {} }))
  await warm.goto(`${base}/?view=listening-dictation&code=WARM00`)
  await warm.getByRole('main').waitFor()
  await warm.close()

  const PAGES = {
    student: { query: 'view=listening-dictation&code=ABCDEF', start: '听这一句', again: '听这一句' },
    classroom: { query: 'view=listening-dictation-play&id=sheet-1', start: '开始', again: '接着放' },
  }
  const open = async (key, kind, net) => {
    nets.set(key, net)
    const page = await (await browser.newContext()).newPage()
    page.setDefaultTimeout(20_000)
    await page.route('**/api/**', route => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/api/auth/me') return route.fulfill({ json: { authRequired: true, user: { id: 't', username: '演示老师', role: 'teacher' } } })
      if (pathname.endsWith('/play') || pathname.startsWith('/api/public/listening-dictations/')) return route.fulfill({ json: play })
      return route.fulfill({ status: 404, json: {} })
    })
    await page.goto(`${base}/?${PAGES[kind].query}&page=${key}`)
    const phase = page.locator('.listening-dictation-phase')
    await phase.waitFor()
    return {
      net,
      press: name => page.getByRole('button', { name, exact: true }).click(),
      says: text => phase.filter({ hasText: text }).waitFor(),
      audio: run => page.locator('audio').evaluate(run),
      time: () => page.evaluate(() => document.querySelector('audio').currentTime),
      /** 真的在往前走：过 1 秒多，时间也往前了。 */
      async moving() {
        const before = await this.time()
        await page.waitForFunction(from => {
          const audio = document.querySelector('audio')
          return !audio.paused && audio.currentTime > from + 0.8
        }, before)
      },
    }
  }

  const notFetched = async kind => {
    const { start, again } = PAGES[kind]
    const page = await open(`${kind}A`, kind, { mode: 'down' })
    await page.press(start)
    await page.says(`录音没放出来，检查网络后点「${again}」`)
    page.net.mode = 'ok'
    await page.press(again)
    await page.says('第 1 遍')
    await page.moving()
    assert.ok(await page.time() < 6, '从这一句的句首重放')
  }
  const cutThenBack = async () => {
    const page = await open('cutB', 'student', { mode: 'cut', bytes: 90_000, then: 'down' })
    await page.press('听这一句')
    await page.says('正在缓冲')
    const at = await page.time()
    page.net.mode = 'ok'
    await page.says('第 1 遍')
    await page.moving()
    const now = await page.time()
    assert.ok(now >= at && now < at + 8, `从断的地方自己接上：${at} → ${now}`)
  }
  // 一直连不上时浏览器要约 40 秒才放弃；续取时直接给 404，它马上就报错，走同一条路。
  const cutForGood = async () => {
    const page = await open('cutC', 'classroom', { mode: 'cut', bytes: 90_000, then: 'gone' })
    await page.press('开始')
    await page.says('录音没放出来，检查网络后点「接着放」')
    page.net.mode = 'ok'
    await page.press('接着放')
    await page.says('第 1 遍')
    await page.moving()
    assert.ok(await page.time() < 6, '从这一句的句首重放')
  }
  // 媒体键、耳机（或来电结束后系统自己）暂停再恢复：等于按「接着放」，到句末照样停。
  const outsideResume = async () => {
    const page = await open('outsideD', 'student', { mode: 'ok' })
    await page.press('听这一句')
    await page.says('第 1 遍')
    await page.moving()
    await page.audio(audio => audio.pause())
    await page.says('已暂停')
    await page.audio(audio => audio.play().catch(() => {}))
    await page.says('第 1 遍')
    await page.moving()
    assert.ok(await page.time() < 6, '从这一句的句首重放')
    await page.audio(audio => { audio.currentTime = 39 })
    await page.says('马上放第 2 遍')
    assert.ok(await page.time() < 41, '停在句末，不放进下一句')
  }

  /** 题本那边的三页（教材单元页只有 Owner 能开）。材料里的录音地址带上 page，断不断网各管各的。 */
  const openListening = async (key, query, net) => {
    nets.set(key, net)
    const page = await (await browser.newContext()).newPage()
    page.setDefaultTimeout(20_000)
    await page.route('**/api/**', route => {
      const url = new URL(route.request().url())
      if (url.pathname === '/api/auth/me') return route.fulfill({ json: { authRequired: true, user: { id: 't', username: '演示老师', role: 'owner' } } })
      if (url.pathname.endsWith('/material')) {
        // 响应头到了、正文断在半路，也是没连上。
        if (net.cutMaterial && url.searchParams.get('paperId') !== 'p1') return route.fulfill({ contentType: 'application/json', body: '{"entr' })
        return net.mode === 'down' && net.materialToo ? route.abort('internetdisconnected')
          : route.fulfill({ json: { entries: [listeningEntry(url.searchParams.get('paperId') ?? 'p1', `/rec/sheet.wav?page=${key}`)] } })
      }
      const json = LISTENING_API[url.pathname]
      return json ? route.fulfill({ json }) : route.fulfill({ status: 404, json: {} })
    })
    await page.goto(`${base}/?${query}`)
    return {
      page,
      button: name => page.getByRole('button', { name, exact: true }),
      says: text => page.getByText(text).first().waitFor(),
      async playsFrom(start) {
        await page.waitForFunction(from => {
          const audio = document.querySelector('audio')
          return !audio.paused && audio.currentTime > from + 0.8 && audio.currentTime < from + 6
        }, start)
      },
    }
  }
  const todayDictation = async () => {
    const net = { mode: 'down' }
    const { button, says, playsFrom } = await openListening('today', 'view=listening-today', net)
    await button(/听写/).first().click()
    await button('播放这句').click()
    await says('录音没放出来，检查网络后点「播放这句」。')
    net.mode = 'ok'
    await button('播放这句').click()
    await playsFrom(4)
  }
  const replay = async () => {
    const net = { mode: 'down', materialToo: true }
    const { page, button, says, playsFrom } = await openListening('replay', 'view=listening-replay', net)
    await says('这段没取到，检查网络后再试。')
    // 录音还是取不到，材料取到了。
    net.materialToo = false
    await button('再试一次').click()
    const transport = page.locator('.listening-transport button').first()
    await transport.click()
    await says('录音未能播放')
    assert.ok(await page.getByText('第 1 / 3 段').isVisible(), '没放出来时停在这一段')
    net.mode = 'ok'
    await transport.click()
    await playsFrom(2)
  }
  // 放着放着断网：下一段的材料取不到，停在那一段，不一路跳到最后；网好了按「下一段」接着放。
  const replayNextMissing = async () => {
    const net = { mode: 'ok', cutMaterial: true }
    const { page, button, says, playsFrom } = await openListening('replayNext', 'view=listening-replay', net)
    await page.locator('.listening-transport button').first().click()
    await playsFrom(2)
    await page.locator('audio').evaluate(audio => { audio.currentTime = 49 })
    await says('这段没取到，检查网络后再试。')
    await page.waitForTimeout(500)
    assert.ok(await page.getByText('第 2 / 3 段').isVisible(), '停在没取到的那一段')
    net.cutMaterial = false
    await button('下一段').click()
    await says('第 3 / 3 段')
    await playsFrom(2)
  }
  const unit = async () => {
    const net = { mode: 'down' }
    const { button, says, playsFrom } = await openListening('unit', 'view=textbook&unit=u1&part=listening', net)
    const listen = button('从这一句开始放：Hello there my friend.')
    await listen.click()
    await says('这一句暂时放不了')
    net.mode = 'ok'
    await listen.click()
    await playsFrom(4)
  }
  await Promise.all([notFetched('student'), notFetched('classroom'), cutThenBack(), cutForGood(), outsideResume()])
  /** 整卷页的播放条（card）和讲评栏、题本用的播放条（bar），一个 <audio>，不用整卷数据。 */
  const openPlayer = async (key, net, renditions = []) => {
    nets.set(key, net)
    const page = await (await browser.newContext()).newPage()
    page.setDefaultTimeout(20_000)
    await page.route('**/api/**', route => route.fulfill({ status: 404, json: {} }))
    // 锁屏控制：记下报出去的进度和挂上的动作。
    await page.addInitScript(() => {
      window.lockScreen = []
      window.mediaActions = {}
      MediaSession.prototype.setPositionState = state => { window.lockScreen.push(state.position) }
      MediaSession.prototype.setActionHandler = (action, handler) => { window.mediaActions[action] = handler }
    })
    await page.goto(`${base}/player-fixture?page=${key}&renditions=${encodeURIComponent(JSON.stringify(renditions))}`)
    const card = page.locator('.listening-player-card')
    const bar = page.locator('.listening-transport')
    const boxes = () => page.locator('.listening-player-track, .listening-player-play, .listening-player-speed, .listening-transport button')
      .evaluateAll(nodes => nodes.map(node => { const { x, y, width } = node.getBoundingClientRect(); return [x, y, width].map(Math.round) }))
    return {
      page, net, card, bar, boxes,
      open: () => page.getByRole('button', { name: '测试录音', exact: true }).click(),
      press: () => card.locator('.listening-player-play').click(),
      time: () => page.evaluate(() => document.querySelector('audio').currentTime),
      moving: from => page.waitForFunction(at => {
        const audio = document.querySelector('audio')
        return !audio.paused && audio.currentTime > at + 0.8
      }, from),
    }
  }
  const playerNotFetched = async () => {
    const player = await openPlayer('playerA', { mode: 'down' })
    await player.open()
    await player.card.getByText('录音未能播放，点 ▶ 重试').waitFor()
    await player.bar.getByText('录音未能播放，请重试').waitFor()
    player.net.mode = 'ok'
    await player.press()
    await player.moving(2)
    assert.ok(await player.time() < 8, '从段首放')
    assert.equal(await player.page.getByText('录音未能播放').count(), 0)
  }
  const playerBuffering = async () => {
    const player = await openPlayer('playerB', { mode: 'part', bytes: 640_000 })
    await player.open()
    await player.moving(2)
    // 时间到两位数时字会宽一点，先跳到断的地方跟前再比（约 0:38）。
    await player.page.evaluate(() => { document.querySelector('audio').currentTime = 38.3 })
    await player.card.getByText('0:36').waitFor()
    const before = await player.boxes()
    await player.card.getByText('正在缓冲').waitFor()
    await player.bar.getByText('正在缓冲').waitFor()
    assert.deepEqual(await player.boxes(), before, '「正在缓冲」出来时进度条和键不挪')
    const at = await player.time()
    player.net.mode = 'ok'
    await player.moving(at)
    await player.page.waitForFunction(() => !document.querySelector('.listening-player-buffering'))
    assert.ok(await player.time() < at + 8, '从断的地方接上')
  }
  const playerFallsBack = async () => {
    const player = await openPlayer('playerC', { mode: 'ok' },
      [{ id: 'opus24', url: '/rec/playback-opus24.webm', mediaType: 'audio/webm; codecs="opus"', byteLength: 1 }])
    await player.page.evaluate(() => {
      window.alerts = 0
      new MutationObserver(() => { if (document.body.textContent.includes('录音未能播放')) window.alerts += 1 }).observe(document.body, { childList: true, subtree: true })
    })
    assert.match(await player.page.locator('audio').getAttribute('src'), /opus24\.webm/)
    await player.open()
    await player.moving(2)
    assert.match(await player.page.locator('audio').getAttribute('src'), /sheet\.wav/)
    assert.equal(await player.page.evaluate(() => window.alerts), 0)
  }
  // 没放出来以后拖进度再按：从拖到的地方放，不回到断的地方。
  const playerSeekAfterFailure = async () => {
    const player = await openPlayer('playerD', { mode: 'down' })
    await player.open()
    await player.card.getByText('录音未能播放，点 ▶ 重试').waitFor()
    await player.card.getByRole('slider').click()
    player.net.mode = 'ok'
    await player.press()
    await player.moving(48)
    assert.ok(await player.time() < 58, '从进度条中间（约 0:51）放起')
  }
  // 没播过先拖进度条：录音还没去取（preload="none"），浏览器不报 seeked，时间也要马上跟上（BUB-719）。
  const playerDragBeforeLoad = async () => {
    const player = await openPlayer('playerG', { mode: 'down' })
    const { page, bar, card } = player
    const slider = bar.getByRole('slider')
    const clock = () => bar.locator('.listening-player-clock').innerText()
    const dragTo = async (share, on = slider) => {
      // 小卡打开时有放大动画：停了再量滑块，不然差一两像素，时间差 1 秒。
      await on.evaluate(async node => {
        const moving = document.getAnimations().filter(item => item.effect?.target?.contains(node) && item.effect.getComputedTiming().iterations !== Infinity)
        await Promise.all(moving.map(item => item.finished.catch(() => {})))
      })
      const { x, y, width, height } = await on.boundingBox()
      await page.mouse.move(x + 1, y + height / 2)
      await page.mouse.down()
      await page.mouse.move(x + width * share, y + height / 2, { steps: 4 })
      await page.mouse.up()
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    }
    const lockScreen = () => page.evaluate(() => window.lockScreen.at(-1))
    for (const [share, shown] of [[0.505, '0:49'], [0.25, '0:24'], [0.75, '1:13']]) {
      await dragTo(share)
      assert.equal(await clock(), `${shown} / 1:38`, '没播过先拖')
      assert.ok(Math.abs(Number(await slider.getAttribute('aria-valuenow')) - 98 * share) <= 1)
      assert.ok(Math.abs(await lockScreen() - 98 * share) <= 1, '锁屏进度')
    }
    await slider.press('ArrowRight')
    assert.equal(await clock(), '1:18 / 1:38', '方向键接着刚拖到的地方走')
    await page.evaluate(() => window.mediaActions.seekto({ seekTime: 30 }))
    await page.waitForFunction(() => document.querySelector('.listening-transport .listening-player-clock').textContent === '0:30 / 1:38')
    assert.equal(await lockScreen(), 30)
    assert.equal(await page.evaluate(() => document.querySelector('audio').readyState), 0, '拖一拖不去取录音')
    // 断网：按了放不出来，时间留在拖到的地方；再拖照样跟。
    await player.open()
    await card.getByText('录音未能播放，点 ▶ 重试').waitFor()
    assert.equal(await clock(), '0:30 / 1:38', '没放出来时不退回开头')
    assert.equal(await card.locator('.listening-player-clock').innerText(), '0:30')
    await dragTo(0.505, card.getByRole('slider'))
    assert.equal(await clock(), '0:49 / 1:38')
    assert.equal(await card.locator('.listening-player-clock').innerText(), '0:49')
    // 网好了：从拖到的地方放；播放中连着拖，停在最后一次的地方接着放。
    player.net.mode = 'ok'
    await player.press()
    await player.moving(51)
    for (const share of [0.2, 0.6, 0.3]) await dragTo(share, card.getByRole('slider'))
    const { at, shown } = await page.evaluate(() => ({ at: document.querySelector('audio').currentTime - 2,
      shown: document.querySelector('.listening-transport [role=slider]').getAttribute('aria-valuenow') }))
    assert.ok(Math.abs(Number(shown) - at) <= 1.5 && at >= 28 && at < 34, `播放中连着拖：在 ${at}，显示 ${shown}`)
    await player.moving(at + 2)
  }
  // 录音还没下来时双击录音稿查词：第一下要放的那一句要整个撤回，再按播放从段首放。
  const doubleClickBeforeLoad = async () => {
    const player = await openPlayer('playerE', { mode: 'down' })
    await player.page.locator('.listening-follow-sentence').nth(1).dblclick({ position: { x: 20, y: 10 } })
    assert.equal(await player.page.evaluate(() => document.querySelector('audio').paused), true)
    player.net.mode = 'ok'
    await player.bar.locator('button').first().click()
    await player.moving(2)
    assert.ok(await player.time() < 8, '从段首放，不从双击的那句放')
  }
  // 「⋯」里的大小是正在放的那条音轨的，不是 MP3 的。
  const playerShowsSize = async () => {
    const player = await openPlayer('playerF', { mode: 'ok' },
      [{ id: 'opus24', url: '/rec/sheet.wav?page=playerF&opus', mediaType: 'audio/webm; codecs="opus"', byteLength: 3 * 1024 * 1024 }])
    await player.open()
    await player.moving(2)
    await player.card.locator('.listening-player-more').click()
    await player.page.getByText('整卷录音约 3 MB').waitFor()
  }
  await Promise.all([todayDictation(), replay(), replayNextMissing(), unit()])
  await Promise.all([playerNotFetched(), playerBuffering(), playerFallsBack(), playerSeekAfterFailure(), playerDragBeforeLoad(), doubleClickBeforeLoad(), playerShowsSize()])
  console.log(`clip player: ok (${engine})`)
} finally {
  await browser?.close()
  await vite.close()
}
