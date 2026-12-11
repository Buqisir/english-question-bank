import assert from 'node:assert/strict'
import test from 'node:test'
import { createDictationAudioCache, planDictationAudio, DICTATION_AUDIO_PAD } from './audio.mjs'
import { createIpLimiter, createListeningDictationRoutes, publicListeningDictationRoutes } from './routes.mjs'
import { DICTATION_CODE_PATTERN, newDictationCode } from './store.mjs'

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

test('转码排队：一次只跑一个，同一条只剪一次，排满回 503', async () => {
  let running = 0
  let peak = 0
  let calls = 0
  const encoder = async () => {
    calls += 1
    running += 1
    peak = Math.max(peak, running)
    await new Promise(resolve => setTimeout(resolve, 10))
    running -= 1
    return Buffer.from('mp3')
  }
  const cache = createDictationAudioCache({ encoder, queueLimit: 2 })
  const job = () => ({})
  const results = await Promise.allSettled([cache.get('a', job), cache.get('a', job), cache.get('b', job), cache.get('c', job)])
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'fulfilled', 'fulfilled', 'rejected'])
  assert.equal(results[3].reason.status, 503)
  assert.equal(peak, 1)
  assert.equal(calls, 2)
  assert.equal((await cache.get('a', job)).toString(), 'mp3')
  assert.equal(calls, 2, '内存命中不再剪')
})
