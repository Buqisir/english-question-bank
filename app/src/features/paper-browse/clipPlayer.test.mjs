// 录音播放模块（BUB-632）：假 <audio> 走各种断网和换音轨的情形，每一种都要确认 play() 收了场。
import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'

globalThis.requestAnimationFrame = callback => setTimeout(callback, 16)
globalThis.cancelAnimationFrame = id => clearTimeout(id)
globalThis.document = { createElement: () => ({ canPlayType: () => 'probably' }) }
const session = new Map()
globalThis.sessionStorage = { getItem: key => session.get(key) ?? null, setItem: (key, value) => session.set(key, value) }
const reports = []
mock.method(globalThis, 'fetch', async (url, init) => { reports.push(JSON.parse(init.body)); return new Response('{}') })

const { ClipPlayer, clipMovedEvent } = await import('./clipPlayer.ts')

const MP3 = '/rec/playback.mp3'
const OPUS = '/rec/playback-opus24.webm'
const source = { url: MP3, renditions: [{ id: 'opus24', url: OPUS, mediaType: 'audio/webm; codecs="opus"', byteLength: 1 }] }
const named = name => Object.assign(new Error(name), { name })

/** 按规范里和播放有关的那几条做的假 <audio>：net 是每个地址现在能不能取到，buffered 是断网后还能放到哪一秒。 */
class FakeAudio extends EventTarget {
  net = {}
  buffered = Infinity
  duration = 60
  paused = true
  ended = false
  error = null
  seeking = false
  readyState = 0
  muted = false
  playbackRate = 1
  defaultPlaybackRate = 1
  calls = []
  #src = ''
  #time = 0
  #pending = []
  get src() { return this.#src }
  set src(value) { this.#src = value; this.load() }
  get currentSrc() { return this.#src }
  getAttribute() { return this.#src }
  get currentTime() { return this.#time }
  /** 有的浏览器不认加载前设的 currentTime。 */
  ignoresEarlySeek = false
  set currentTime(value) {
    if (!this.readyState && this.ignoresEarlySeek) return
    this.#time = value
    this.ended = false
    if (!this.readyState) return
    this.seeking = true
    this.later(() => { this.seeking = false; this.emit('seeked') })
  }
  emit(type) { this.dispatchEvent(new Event(type)) }
  generation = 0
  later(run) { const at = this.generation; setTimeout(() => { if (at === this.generation) run() }, 5) }
  load() {
    this.calls.push('load')
    this.generation += 1
    Object.assign(this, { error: null, readyState: 0, seeking: false, ended: false, paused: true, buffered: Infinity, playbackRate: this.defaultPlaybackRate })
    this.#time = 0
    this.#rejectPending(named('AbortError'))
    this.later(() => {
      if ((this.net[this.#src] ?? 'ok') !== 'ok') return this.breakWith(this.net[this.#src] === 'bad' ? 3 : 4)
      this.readyState = 4
      this.emit('loadedmetadata')
      if (this.#time) { this.emit('seeked') }
      if (!this.paused) this.#started()
    })
  }
  play() {
    if (this.error) return Promise.reject(named('NotSupportedError'))
    if (this.paused) setTimeout(() => this.emit('play'), 0)
    this.paused = false
    return new Promise((resolve, reject) => {
      this.#pending.push({ resolve, reject })
      // 手里没数据时浏览器不报 playing，等数据来。
      if (this.readyState > 2) this.later(() => { if (!this.paused) this.#started() })
    })
  }
  pause() {
    if (this.paused) return
    this.paused = true
    this.#rejectPending(named('AbortError'))
    setTimeout(() => this.emit('pause'), 0)
  }
  breakWith(code) {
    this.error = { code }
    this.#rejectPending(named('NotSupportedError'))
    this.emit('error')
  }
  stall() { this.buffered = this.#time }
  heal() { this.buffered = Infinity; this.readyState = 4; this.emit('playing') }
  tick(seconds) {
    if (this.paused || this.error || this.seeking || !this.readyState) return
    const next = Math.min(this.#time + seconds * this.playbackRate, this.duration)
    if (next > this.buffered) {
      if (this.readyState > 2) { this.readyState = 2; this.emit('waiting') }
      return
    }
    this.#time = next
    this.emit('timeupdate')
    if (next === this.duration) { this.paused = true; this.ended = true; this.emit('pause'); this.emit('ended') }
  }
  #started() { this.emit('playing'); for (const { resolve } of this.#pending.splice(0)) resolve() }
  #rejectPending(reason) { for (const { reject } of this.#pending.splice(0)) reject(reason) }
}

let audio, player, phases
const pass = async ms => {
  for (let left = ms; left > 0; left -= 10) { mock.timers.tick(10); audio.tick(0.01); await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }
}
/** 收没收场、收成什么：没收场是 'pending'。 */
const watch = promise => { const seen = { result: 'pending' }; promise.then(result => { seen.result = result }); return seen }

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  session.clear()
  reports.length = 0
  audio = new FakeAudio()
  player = new ClipPlayer(audio)
  phases = []
  player.subscribe(() => phases.push(player.getState().phase))
})
afterEach(() => { player.dispose(); mock.timers.reset() })

test('正常：放到句末收场，停在句末', async () => {
  player.setSource({ url: MP3 })
  const clip = watch(player.play({ start: 4, end: 6 }))
  await pass(1000)
  assert.equal(clip.result, 'pending')
  assert.ok(audio.currentTime > 4.5)
  await pass(1500)
  assert.equal(clip.result, 'ended')
  assert.ok(Math.abs(audio.currentTime - 6) < 0.05, String(audio.currentTime))
  assert.ok(audio.paused)
  assert.deepEqual(phases, ['playing', 'idle'])
})

test('重放同一句：旧的 currentTime 还停在句末，不能当成放完了', async () => {
  player.setSource({ url: MP3 })
  player.play({ start: 4, end: 6 })
  await pass(2500)
  const again = watch(player.play({ start: 4, end: 6 }))
  await pass(500)
  assert.equal(again.result, 'pending')
  await pass(2000)
  assert.equal(again.result, 'ended')
})

test('WebKit：第二遍起播时 seeking 还是 false、currentTime 还停在上一遍句末，不能马上收场', async () => {
  player.setSource({ url: MP3 })
  player.play({ start: 4, end: 6 })
  await pass(2500)
  const before = audio.currentTime
  assert.ok(before >= 6)
  // 跳转晚 200 ms 才生效，这之前读到的都是旧值，seeking 也不亮。
  const real = Object.getOwnPropertyDescriptor(FakeAudio.prototype, 'currentTime')
  let landed = false
  Object.defineProperty(audio, 'currentTime', {
    configurable: true,
    get: () => landed ? real.get.call(audio) : before,
    set: value => setTimeout(() => { landed = true; real.set.call(audio, value) }, 200),
  })
  const tick = audio.tick
  audio.tick = seconds => { if (landed) tick.call(audio, seconds); else audio.emit('timeupdate') }
  const again = watch(player.play({ start: 4, end: 6 }))
  await pass(150)
  assert.equal(again.result, 'pending')
  await pass(2500)
  assert.equal(again.result, 'ended')
})

test('句末就是录音末尾：靠 ended 收场', async () => {
  audio.duration = 6
  player.setSource({ url: MP3 })
  const clip = watch(player.play({ start: 4, end: 6.5 }))
  await pass(2500)
  assert.equal(clip.result, 'ended')
})

test('没取到录音：failed；网好了不自动出声，再按一次先 load 再从句首放', async () => {
  audio.net[MP3] = 'down'
  player.setSource({ url: MP3 })
  const clip = watch(player.play({ start: 4, end: 6 }))
  await pass(100)
  assert.equal(clip.result, 'failed')
  assert.equal(player.getState().phase, 'failed')
  audio.net[MP3] = 'ok'
  await pass(3000)
  assert.ok(audio.paused)
  const loads = audio.calls.length
  audio.playbackRate = 0.8
  const again = watch(player.play({ start: 4, end: 6 }))
  assert.equal(audio.calls.length, loads + 1)
  await pass(500)
  assert.ok(audio.currentTime > 4.2 && audio.currentTime < 5, String(audio.currentTime))
  assert.equal(audio.playbackRate, 0.8, 'load() 不能把慢速打回原速')
  await pass(3000)
  assert.equal(again.result, 'ended')
})

test('页面刚打开时录音就没取到（还没按播放）：不算放不出来，按了能放', async () => {
  audio.net[MP3] = 'down'
  player.setSource({ url: MP3 })
  await pass(100)
  assert.equal(player.getState().phase, 'idle')
  audio.net[MP3] = 'ok'
  const clip = watch(player.play({ start: 4, end: 6 }))
  await pass(2500)
  assert.equal(clip.result, 'ended')
})

test('省流量音轨放不了：换回 MP3 从原处接着放，记会话标记、报一次', async () => {
  player.setSource(source)
  assert.equal(audio.src, OPUS)
  const clip = watch(player.play({ start: 4, end: 8 }))
  await pass(1000)
  const at = audio.currentTime
  audio.breakWith(3)
  assert.equal(audio.src, MP3)
  await pass(100)
  assert.ok(audio.currentTime >= at && audio.currentTime < at + 0.3)
  assert.equal(clip.result, 'pending')
  await pass(4000)
  assert.equal(clip.result, 'ended')
  assert.ok(!phases.includes('failed'))
  assert.equal(session.get('eqb-listening-opus-failed-v1'), '1')
  assert.deepEqual(reports, [{ rendition: 'opus24', mediaError: 3 }])
})

test('两条音轨都取不到：failed，不记会话标记（网络错误）', async () => {
  player.setSource(source)
  const clip = watch(player.play({ start: 4, end: 8 }))
  await pass(500)
  audio.net[MP3] = 'down'
  audio.breakWith(2)
  await pass(100)
  assert.equal(clip.result, 'failed')
  assert.equal(session.size, 0)
  assert.equal(reports.length, 0)
})

test('中途断又好：缓冲满 0.5 秒才报，好了回到 playing，不重新加载', async () => {
  player.setSource({ url: MP3 })
  const clip = watch(player.play({ start: 4, end: 8 }))
  await pass(1000)
  const loads = audio.calls.length
  audio.stall()
  await pass(300)
  assert.equal(player.getState().phase, 'playing')
  await pass(300)
  assert.equal(player.getState().phase, 'buffering')
  await pass(15_000)
  audio.heal()
  assert.equal(player.getState().phase, 'playing')
  await pass(4000)
  assert.equal(clip.result, 'ended')
  assert.equal(audio.calls.length, loads)
})

test('短卡顿（不到 0.5 秒）不报缓冲', async () => {
  player.setSource({ url: MP3 })
  player.play({ start: 4, end: 8 })
  await pass(1000)
  audio.stall()
  await pass(300)
  audio.heal()
  await pass(1000)
  assert.ok(!phases.includes('buffering'))
})

test('断到浏览器放弃：failed；resume 从断的地方接着放', async () => {
  player.setSource({ url: MP3 })
  const clip = watch(player.play({ start: 4, end: 8 }))
  await pass(1000)
  audio.stall()
  await pass(40_000)
  const at = audio.currentTime
  audio.breakWith(2)
  await pass(20)
  assert.equal(clip.result, 'failed')
  assert.ok(audio.paused)
  const again = watch(player.resume())
  await pass(500)
  assert.ok(audio.currentTime >= at && audio.currentTime < at + 1, `${at} → ${audio.currentTime}`)
  await pass(4000)
  assert.equal(again.result, 'ended')
})

test('一直没数据也不报错：60 秒后按放不出来收场；期间还在来数据就继续等', async () => {
  player.setSource({ url: MP3 })
  const clip = watch(player.play({ start: 4, end: 8 }))
  await pass(1000)
  audio.stall()
  await pass(50_000)
  audio.emit('progress')
  await pass(50_000)
  assert.equal(clip.result, 'pending')
  await pass(11_000)
  assert.equal(clip.result, 'failed')
  const again = watch(player.play({ start: 4, end: 8 }))
  await pass(5000)
  assert.equal(again.result, 'ended')
})

test('用户暂停：stopped；resume 接着放完', async () => {
  player.setSource({ url: MP3 })
  const clip = watch(player.play({ start: 4, end: 6 }))
  await pass(1000)
  player.pause()
  await pass(10)
  assert.equal(clip.result, 'stopped')
  assert.equal(player.getState().phase, 'idle')
  const at = audio.currentTime
  const rest = watch(player.resume())
  await pass(300)
  assert.ok(audio.currentTime >= at)
  await pass(2000)
  assert.equal(rest.result, 'ended')
})

test('换源途中暂停：stopped，换好了也不出声；再放从原处接', async () => {
  player.setSource(source)
  const clip = watch(player.play({ start: 4, end: 8 }))
  await pass(1000)
  const at = audio.currentTime
  audio.breakWith(3)
  player.pause()
  await pass(2000)
  assert.equal(clip.result, 'stopped')
  assert.ok(audio.paused)
  const rest = watch(player.resume())
  await pass(200)
  assert.ok(Math.abs(audio.currentTime - at) < 0.4, `${at} → ${audio.currentTime}`)
  await pass(4000)
  assert.equal(rest.result, 'ended')
})

test('别处停了它（拔耳机、来电话）、浏览器不让出声、用户中止：stopped，不算放不出来', async () => {
  player.setSource({ url: MP3 })
  const outside = watch(player.play({ start: 4, end: 8 }))
  await pass(500)
  audio.pause()
  await pass(20)
  assert.equal(outside.result, 'stopped')
  const original = audio.play
  audio.play = () => Promise.reject(named('NotAllowedError'))
  const blocked = watch(player.play({ start: 4, end: 8 }))
  await pass(20)
  assert.equal(blocked.result, 'stopped')
  audio.play = original
  const aborted = watch(player.play({ start: 4, end: 8 }))
  await pass(500)
  audio.breakWith(1)
  await pass(20)
  assert.equal(aborted.result, 'stopped')
  assert.ok(!phases.includes('failed'))
})

test('没放完又放另一段、dispose、换录音：前一个都收场', async () => {
  player.setSource({ url: MP3 })
  const first = watch(player.play({ start: 4, end: 8 }))
  await pass(500)
  const second = watch(player.play({ start: 20, end: 24 }))
  await pass(500)
  assert.equal(first.result, 'stopped')
  assert.ok(audio.currentTime > 20)
  player.setSource({ url: '/rec/other.mp3' })
  await pass(20)
  assert.equal(second.result, 'stopped')
  const third = watch(player.play({ start: 4, end: 8 }))
  await pass(500)
  player.dispose()
  await pass(20)
  assert.equal(third.result, 'stopped')
  // React 严格模式会卸了又装：再放要照常。
  const fourth = watch(player.play({ start: 4, end: 6 }))
  await pass(2500)
  assert.equal(fourth.result, 'ended')
})

test('unlock：静音放一下再停；断网时失败，之后照常能放', async () => {
  player.setSource({ url: MP3 })
  let ok
  player.unlock().then(value => { ok = value })
  assert.ok(audio.muted)
  await pass(50)
  assert.equal(ok, true)
  assert.ok(audio.paused && !audio.muted)
  assert.deepEqual(phases, [])
  audio.net[MP3] = 'down'
  audio.load()
  player.unlock().then(value => { ok = value })
  await pass(50)
  assert.equal(ok, false)
  audio.net[MP3] = 'ok'
  const clip = watch(player.play({ start: 4, end: 6 }))
  await pass(2500)
  assert.equal(clip.result, 'ended')
  assert.ok(!audio.muted)
})

test('unlock 还没回来就开始放：不把正在放的停掉', async () => {
  player.setSource(source)
  void player.unlock()
  const clip = watch(player.play({ start: 4, end: 5 }))
  await pass(300)
  assert.ok(!audio.paused && !audio.muted)
  await pass(1500)
  assert.equal(clip.result, 'ended')
})

test('外面暂停又外面恢复（媒体键、来电结束）：告诉调用处；自己放的、解锁的不算', async () => {
  let outside = 0
  player.onOutsidePlay = () => { outside += 1; player.pause() }
  player.setSource(source)
  void player.unlock()
  await pass(50)
  const clip = watch(player.play({ start: 4, end: 8 }))
  await pass(500)
  assert.equal(outside, 0)
  audio.pause()
  await pass(20)
  assert.equal(clip.result, 'stopped')
  audio.play().catch(() => {})
  await pass(20)
  assert.equal(outside, 1)
  assert.ok(audio.paused)
})

test('从 0 秒放起：停下再接着放，不回到开头', async () => {
  player.setSource(source)
  void player.play({ start: 0, end: 8 })
  await pass(2000)
  player.pause()
  const at = audio.currentTime
  assert.ok(at > 1)
  void player.resume()
  await pass(100)
  assert.ok(audio.currentTime >= at, `${at} → ${audio.currentTime}`)
})

test('句首提前量不越过这段材料的起点（苹果 WebKit）', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Version/18.0 Safari/604.1' } })
  try {
    player.setSource({ url: MP3 })
    player.play({ start: 10, end: 12 })
    assert.equal(audio.currentTime, 9.8)
    player.play({ start: 10, end: 12, floor: 9.9 })
    assert.equal(audio.currentTime, 9.9)
    player.play({ start: 0.1, end: 2 })
    assert.equal(audio.currentTime, 0)
  } finally { Object.defineProperty(globalThis, 'navigator', original) }
})

test('别处让它出声（播放条、锁屏）：放过上一段的句末也不停；断网一样报，换音轨一样接着放', async () => {
  player.setSource(source)
  const clip = watch(player.play({ start: 4, end: 5 }))
  await pass(1500)
  assert.equal(clip.result, 'ended')
  audio.play()
  await pass(1000)
  assert.ok(audio.currentTime > 5.5 && !audio.paused)
  assert.equal(player.getState().phase, 'playing')
  audio.breakWith(2)
  assert.equal(audio.src, MP3)
  await pass(500)
  assert.ok(!audio.paused && audio.currentTime > 5.5, String(audio.currentTime))
  audio.stall()
  await pass(600)
  assert.equal(player.getState().phase, 'buffering')
  audio.breakWith(2)
  await pass(20)
  assert.equal(player.getState().phase, 'failed')
  assert.ok(audio.paused)
})

test('别处拖着、停着时换音轨：不出声', async () => {
  player.setSource(source)
  audio.play()
  await pass(500)
  audio.pause()
  await pass(20)
  audio.breakWith(3)
  await pass(500)
  assert.equal(audio.src, MP3)
  assert.ok(audio.paused)
})

test('没放出来之后换段：moveTo 重新加载并停在新位置，不出声', async () => {
  audio.net[MP3] = 'down'
  player.setSource({ url: MP3 })
  player.play({ start: 4, end: 6 })
  await pass(100)
  audio.net[MP3] = 'ok'
  player.moveTo(20)
  await pass(100)
  assert.equal(player.getState().phase, 'idle')
  assert.ok(audio.paused)
  assert.equal(audio.currentTime, 20)
})

for (const ignoresEarlySeek of [false, true]) {
  test(`没播过先拖进度条：不等加载就说位置挪了，也不冒充 seeked（浏览器${ignoresEarlySeek ? '不' : ''}认加载前的跳转）`, async () => {
    audio.preload = 'none'
    audio.ignoresEarlySeek = ignoresEarlySeek
    player.setSource({ url: MP3 })
    audio.generation += 1 // preload="none"：给了地址也不去取
    const heard = []
    for (const type of [clipMovedEvent, 'seeked']) audio.addEventListener(type, () => heard.push([type, player.position()]))
    for (const seconds of [20, 35, 5]) player.moveTo(seconds)
    await pass(100)
    assert.deepEqual(heard, [[clipMovedEvent, 20], [clipMovedEvent, 35], [clipMovedEvent, 5]])
    assert.equal(audio.readyState, 0)
  })
}

test('等太久收了场，再从媒体键放起来：显示的位置跟着走，不停在断的地方', async () => {
  player.setSource({ url: MP3 })
  player.playOn({ startSeconds: 0, endSeconds: 60 })
  await pass(3000)
  audio.stall()
  await pass(62_000)
  assert.equal(player.getState().phase, 'failed')
  audio.heal()
  void audio.play()
  await pass(5000)
  assert.ok(audio.currentTime > 7)
  assert.equal(player.position(), audio.currentTime)
})

test('加载前用户拖过进度：加载好不拉回原来的位置', async () => {
  player.setSource({ url: MP3 })
  player.moveTo(4)
  audio.currentTime = 30
  await pass(50)
  assert.equal(audio.currentTime, 30)
})

test('playOn：从停下的地方一直放，没有句末；在这一段之外就从段首放', async () => {
  const range = { startSeconds: 4, endSeconds: 6 }
  player.setSource({ url: MP3 })
  player.playOn(range)
  await pass(1000)
  assert.ok(audio.currentTime > 4.5 && audio.currentTime < 5.2, String(audio.currentTime))
  audio.pause()
  await pass(20)
  assert.equal(player.getState().phase, 'idle')
  player.playOn(range)
  await pass(1500)
  assert.ok(audio.currentTime > 6.1, '到哪停由调用处管')
  audio.pause()
  await pass(20)
  player.playOn(range)
  await pass(500)
  assert.ok(audio.currentTime > 4.2 && audio.currentTime < 4.8, String(audio.currentTime))
})

test('playOn 接过正在放的一段：那一段按 stopped 收场，录音不停在句末', async () => {
  player.setSource({ url: MP3 })
  const clip = watch(player.play({ start: 4, end: 6 }))
  await pass(500)
  let pauses = 0
  audio.addEventListener('pause', () => { pauses += 1 })
  player.playOn()
  await pass(2500)
  assert.equal(clip.result, 'stopped')
  assert.equal(pauses, 0, '迟到的 pause 事件会让逐句控制器清掉刚要放的片段')
  assert.ok(audio.currentTime > 6.5)
})

test('playOn 时省流量音轨放不了：换回 MP3 从原处接着放，不报 failed', async () => {
  player.setSource(source)
  audio.net[OPUS] = 'bad'
  player.playOn({ startSeconds: 4, endSeconds: 40 })
  await pass(1000)
  assert.equal(audio.src, MP3)
  assert.ok(audio.currentTime > 4.5, String(audio.currentTime))
  assert.ok(!phases.includes('failed'))
})

test('playOn 没放出来再按：浏览器不认加载前的跳转，也从断的地方接着放', async () => {
  audio.ignoresEarlySeek = true
  player.setSource({ url: MP3 })
  await pass(20)
  player.moveTo(20)
  await pass(20)
  player.playOn()
  await pass(3000)
  audio.breakWith(2)
  await pass(20)
  assert.equal(player.getState().phase, 'failed')
  assert.ok(audio.paused)
  player.playOn()
  await pass(500)
  assert.equal(player.getState().phase, 'playing')
  assert.ok(audio.currentTime > 22.5 && audio.currentTime < 24, String(audio.currentTime))
})

test('缓冲着又按一次 playOn：还算同一次缓冲，不闪回 playing；数据来了照样回到 playing', async () => {
  player.setSource({ url: MP3 })
  player.playOn()
  await pass(1000)
  audio.stall()
  await pass(2000)
  assert.equal(player.getState().phase, 'buffering')
  phases.length = 0
  player.playOn()
  await pass(1000)
  assert.deepEqual(phases, [])
  audio.heal()
  await pass(500)
  assert.deepEqual(phases, ['playing'])
})
