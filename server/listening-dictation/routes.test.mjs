import assert from 'node:assert/strict'
import test from 'node:test'
import { applyDictationCuts, createDictationAudioCache, planDictationAudio, refineSentenceCut, DICTATION_AUDIO_PAD } from './audio.mjs'
import { createIpLimiter, createListeningDictationRoutes, publicListeningDictationRoutes } from './routes.mjs'
import { DICTATION_CODE_PATTERN, newDictationCode } from '../user-data/listeningDictationStore.mjs'

function fakeResponse() {
  const headers = {}
  return { headers, setHeader: (key, value) => { headers[key] = value }, destroyed: false, closed: false }
}

test('开关关着：老师接口和扫码接口都 404', async () => {
  const routes = createListeningDictationRoutes({ enabled: false, audioCache: {} })
  const sent = []
  const context = { sendJson: (_response, status, body) => sent.push([status, body]), session: { accountKind: 'human', role: 'owner' } }
  const list = routes.find(route => route.method === 'GET' && route.pattern.test('/api/listening-dictations'))
  await list.handle({ request: { headers: {} }, response: fakeResponse(), context, match: ['/api/listening-dictations'] })
  const open = routes.find(route => route.method === 'GET' && route.pattern.test('/api/public/listening-dictations/K7Q2PX'))
  await open.handle({ request: { headers: {} }, response: fakeResponse(), context, match: ['', 'K7Q2PX'] })
  assert.deepEqual(sent.map(([status]) => status), [404, 404])
})

test('公开路由只认 6 位短码字符集', () => {
  const [detail] = publicListeningDictationRoutes
  assert.ok(detail.pattern.test('/api/public/listening-dictations/K7Q2PX'))
  for (const code of ['K7Q2P', 'K7Q2PXX', 'K7Q2P0', 'k7q2px', 'K7Q2PI']) assert.ok(!detail.pattern.test(`/api/public/listening-dictations/${code}`), code)
})

test('短码：6 位、不含 0 O 1 I L，拒绝采样', () => {
  for (let index = 0; index < 500; index += 1) assert.match(newDictationCode(), DICTATION_CODE_PATTERN)
  // 248 以上的字节丢掉：给全是 255 的一批后再给正常字节，仍能出码。
  let call = 0
  const code = newDictationCode(size => Buffer.alloc(size, call++ === 0 ? 255 : 0))
  assert.equal(code, '222222')
})

test('IP 限速：一分钟内超过上限回 false，过了窗口恢复', () => {
  let now = 0
  const allow = createIpLimiter({ limit: 3, windowMs: 1000, now: () => now })
  const request = { headers: {}, socket: { remoteAddress: '10.0.0.1' } }
  assert.deepEqual([1, 2, 3, 4].map(() => allow(request)), [true, true, true, false])
  assert.equal(allow({ headers: {}, socket: { remoteAddress: '10.0.0.2' } }), true)
  now = 1000
  assert.equal(allow(request), true)
  // 经 Caddy（本机回环）进来的，按 X-Forwarded-For 最右一跳分开数
  const viaCaddy = ip => ({ headers: { 'x-forwarded-for': `6.6.6.6, ${ip}` }, socket: { remoteAddress: '127.0.0.1' } })
  assert.deepEqual([1, 2, 3, 4].map(() => allow(viaCaddy('1.2.3.4'))), [true, true, true, false])
  assert.equal(allow(viaCaddy('1.2.3.5')), true)
})

test('剪音频计划：只剪第一遍，句前垫静音，前后留一点但不越过相邻句', () => {
  const plan = planDictationAudio([
    { sourceKey: 'p', start: 10, end: 12, previousEnd: 9.95, nextStart: 12.5 },
    { sourceKey: 'p', start: 20, end: 23, previousEnd: 19, nextStart: 23.02 },
  ])
  assert.deepEqual(plan.chunks, [{ sourceKey: 'p', from: 9.95, to: 12.08 }, { sourceKey: 'p', from: 19.88, to: 23.02 }])
  assert.equal(plan.timings[0].start, DICTATION_AUDIO_PAD + 0.05)
  assert.ok(plan.timings[1].start - plan.timings[0].end > DICTATION_AUDIO_PAD)
  assert.equal(planDictationAudio([]), null)
  assert.equal(planDictationAudio([{ sourceKey: 'p', start: 1, end: 40 }]), null, '一句超过 20 秒不剪')
})

test('转码排队：读波形和转码一次只跑一个，同一条只算一次，排满回 503', async () => {
  let running = 0
  let peak = 0
  const calls = { refine: 0, encode: 0 }
  const busy = kind => async ({ plan }) => {
    calls[kind] += 1
    running += 1
    peak = Math.max(peak, running)
    await new Promise(resolve => setTimeout(resolve, 10))
    running -= 1
    return kind === 'refine' ? { ...plan, refined: true } : Buffer.from(`mp3:${plan.refined}`)
  }
  const cache = createDictationAudioCache({ refiner: busy('refine'), encoder: busy('encode'), queueLimit: 2 })
  const job = () => ({ plan: { marks: [{}], chunks: [] }, sources: [] })
  const results = await Promise.allSettled([cache.get('a', job), cache.get('a', job), cache.get('b', job), cache.get('c', job)])
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'fulfilled', 'fulfilled', 'rejected'])
  assert.equal(results[3].reason.status, 503)
  assert.equal(peak, 1)
  assert.deepEqual(calls, { refine: 2, encode: 2 })
  assert.equal((await cache.get('a', job)).toString(), 'mp3:true', '音频按吸过停顿的剪口剪')
  assert.equal((await cache.plan('a', job)).refined, true)
  assert.deepEqual(calls, { refine: 2, encode: 2 }, '内存命中不再算')
})

test('剪口吸到停顿上：开头去掉上一句的尾音，结尾不切掉最后一个音', () => {
  const rate = 8000
  // 0–1 s 上一句尾音，1–1.6 s 停顿，1.6–3 s 这一句，3–3.5 s 停顿，3.5 s 起下一句。标注偏了：句首 1.1、句末 2.8。
  const samples = new Int16Array(rate * 4.2)
  const loud = (from, to) => { for (let index = Math.round(from * rate); index < Math.round(to * rate); index += 1) samples[index] = index % 16 < 8 ? 3000 : -3000 }
  loud(0, 1); loud(1.6, 3); loud(3.5, 4.2)
  const cut = refineSentenceCut(samples, rate, 0, { start: 1.1, end: 2.8, previousEnd: 1.0, nextStart: 3.4 })
  assert.ok(cut.from > 1.0 && cut.from < 1.6, `开头落在停顿里：${cut.from}`)
  assert.ok(cut.to > 3.0 && cut.to < 3.5, `结尾落在停顿里：${cut.to}`)
  const plan = applyDictationCuts(planDictationAudio([{ sourceKey: 'p', start: 1.1, end: 2.8, previousEnd: 1.0, nextStart: 3.4 }]), [cut])
  assert.deepEqual(plan.chunks, [{ sourceKey: 'p', from: cut.from, to: cut.to }])
  assert.equal(plan.timings[0].start, 0.5)
  assert.equal(plan.duration, Math.round((0.5 + cut.to - cut.from) * 1000) / 1000)
  // 句首不落在人声上：剪下来的开头 40 ms 是静音，结尾 40 ms 也是。
  const quiet = (from, to) => samples.slice(Math.round(from * rate), Math.round(to * rate)).every(value => value === 0)
  assert.ok(quiet(cut.from, cut.from + 0.04), '句首剪口落在停顿里')
  assert.ok(quiet(cut.to - 0.04, cut.to), '句末剪口落在停顿里')
  assert.deepEqual(plan.largeMoves, [], '这句挪得不多，不记')
  const far = applyDictationCuts(planDictationAudio([{ sourceKey: 'p', start: 0.6, end: 2.8 }]), [cut])
  assert.equal(far.largeMoves.length, 1, '挪了 0.5 s 以上的记下来')
})

test('预览先在 worker 里预校验来源卷（同草稿卷），预校验失败不挡请求', async () => {
  for (const failPrepare of [false, true]) {
    const routes = createListeningDictationRoutes({ enabled: true, audioCache: {} })
    const preview = routes.find(route => route.method === 'POST' && route.pattern.test('/api/listening-dictations/preview'))
    const events = []
    const sent = []
    const context = {
      session: { accountKind: 'human', role: 'owner' },
      sendJson: (_response, status, body) => sent.push([status, body]),
      readJsonBody: async () => ({ sources: [{ paperId: 'paper-x', segmentIds: ['s1'] }, { paperId: 'paper-x', segmentIds: ['s2'] }] }),
      resolveDataUserId: () => 'u1',
      prepareCanonicalPapers: async (ids, consumerId) => {
        events.push(['prepare', ids, consumerId])
        if (failPrepare) throw new Error('worker down')
      },
      loadCanonicalConsumption: () => { events.push(['load']); throw Object.assign(new Error('gone'), { status: 404 }) },
      openDatabase: () => { events.push(['load']); throw Object.assign(new Error('gone'), { status: 404 }) },
      paperAssetsDir: '/nonexistent',
    }
    const request = { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' } }
    await preview.handle({ request, response: fakeResponse(), context, match: ['/api/listening-dictations/preview'] })
    assert.ok(events.length, JSON.stringify(sent))
    assert.deepEqual(events[0], ['prepare', ['paper-x'], 'screen'], `prepare first (failPrepare=${failPrepare})`)
    assert.equal(sent.length, 1, 'the request still answers once')
  }
})
