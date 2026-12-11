import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { encodeListeningOpus } from '../../scripts/import-pipeline/lib-listening-opus.mjs'
import { LISTENING_RENDITIONS, readMp4AacHeader, readWebmOpusHeader } from '../../shared/listening-renditions/format.mjs'
import { createListeningRenditionStore, renditionForAssetPath, validateRendition } from './store.mjs'
import { createListeningRenditionRoutes, FALLBACK_LOG_LIMITS } from './routes.mjs'

// 拼一个最小的 WebM：EBML 头 + Segment(Info(TimecodeScale, Duration), Tracks(TrackEntry)) + 一个 Cluster。
function vintSize(n) {
  for (let length = 1; length <= 8; length += 1) {
    if (n < 2 ** (7 * length) - 1) {
      const out = []
      let value = n
      for (let i = length - 1; i >= 0; i -= 1) { out[i] = value % 256; value = Math.floor(value / 256) }
      out[0] |= 0x80 >> (length - 1)
      return out
    }
  }
  throw new Error('too big')
}
function idBytes(id) {
  const out = []
  let value = id
  while (value > 0) { out.unshift(value % 256); value = Math.floor(value / 256) }
  return out
}
const el = (id, payload) => [...idBytes(id), ...vintSize(payload.length), ...payload]
const str = text => [...Buffer.from(text, 'ascii')]
const u = (n, bytes = 1) => { const out = []; for (let i = bytes - 1; i >= 0; i -= 1) out.push(Math.floor(n / 256 ** i) % 256); return out }
const f64 = (x) => { const b = Buffer.alloc(8); b.writeDoubleBE(x); return [...b] }

function webm({ durationMs = 60_000, codec = 'A_OPUS', channels = 1, docType = 'webm', tracks = 1, padding = 1000 } = {}) {
  const track = el(0xae, [...el(0x83, [2]), ...el(0x86, str(codec)), ...el(0xe1, el(0x9f, [channels]))])
  const segment = [
    ...el(0x1549a966, [...el(0x2ad7b1, u(1_000_000, 3)), ...el(0x4489, f64(durationMs))]),
    ...el(0x1654ae6b, Array.from({ length: tracks }, () => track).flat()),
    ...el(0x1f43b675, new Array(padding).fill(0)),
  ]
  return new Uint8Array([...el(0x1a45dfa3, el(0x4282, str(docType))), ...el(0x18538067, segment)])
}

const SHA = `sha256:${'ab'.repeat(32)}`
const playback = { sha256: SHA, durationSeconds: 60.02, url: '/paper-assets/paper-x/versions/v3/listening/playback.mp3' }

test('reads duration, codec and channels from a WebM header', () => {
  assert.deepEqual(readWebmOpusHeader(webm({ durationMs: 12_345 })), { docType: 'webm', durationSeconds: 12.345, codecId: 'A_OPUS', channels: 1 })
  assert.throws(() => readWebmOpusHeader(webm({ docType: 'matroska' })), /DocType 应为 webm/)
  assert.throws(() => readWebmOpusHeader(webm({ codec: 'A_VORBIS' })), /音轨应为 Opus/)
  assert.throws(() => readWebmOpusHeader(webm({ tracks: 2 })), /应只有一条音轨/)
  assert.throws(() => readWebmOpusHeader(new Uint8Array(200).fill(0x41)), /Opus 音轨无效/)
})

// 拼一个最小的 m4a：ftyp + moov(mvhd, trak(mdia(mdhd, hdlr soun, minf(stbl(stsd(mp4a)))))) + mdat。
const box = (type, payload) => [...u(payload.length + 8, 4), ...str(type), ...payload]
function m4a({ durationMs = 60_000, channels = 1, codec = 'mp4a', mdatFirst = false, tracks = 1, handler = 'soun', padding = 1000 } = {}) {
  const mvhd = box('mvhd', [0, 0, 0, 0, ...u(0, 4), ...u(0, 4), ...u(1000, 4), ...u(durationMs, 4), ...new Array(80).fill(0)])
  const entry = box(codec, [...new Array(6).fill(0), 0, 1, ...new Array(8).fill(0), ...u(channels, 2), 0, 16, 0, 0, 0, 0, ...u(24000 * 65536, 4)])
  const stsd = box('stsd', [0, 0, 0, 0, ...u(1, 4), ...entry])
  const mdia = box('mdia', [
    ...box('mdhd', [0, 0, 0, 0, ...u(0, 4), ...u(0, 4), ...u(24000, 4), ...u(Math.round(durationMs * 24 + 1024), 4), 0, 0, 0, 0]),
    ...box('hdlr', [0, 0, 0, 0, ...u(0, 4), ...str(handler), ...new Array(12).fill(0), 0]),
    ...box('minf', box('stbl', stsd)),
  ])
  const trak = box('trak', mdia)
  const moov = box('moov', [...mvhd, ...Array.from({ length: tracks }, () => trak).flat()])
  const mdat = box('mdat', new Array(padding).fill(0))
  return new Uint8Array([...box('ftyp', [...str('M4A '), 0, 0, 2, 0, ...str('isom')]), ...(mdatFirst ? [...mdat, ...moov] : [...moov, ...mdat])])
}

test('m4a header: duration from mvhd, one mono AAC track, faststart required', () => {
  assert.deepEqual(readMp4AacHeader(m4a()), { durationSeconds: 60, codec: 'mp4a', channels: 1, faststart: true })
  assert.equal(readMp4AacHeader(m4a({ channels: 2 })).channels, 2)
  assert.throws(() => readMp4AacHeader(m4a({ mdatFirst: true })), /faststart/)
  assert.throws(() => readMp4AacHeader(m4a({ codec: 'Opus' })), /应为 AAC/)
  assert.throws(() => readMp4AacHeader(m4a({ tracks: 2 })), /只有一条音轨/)
  assert.throws(() => readMp4AacHeader(m4a({ handler: 'vide' })), /不是音频/)
  assert.throws(() => readMp4AacHeader(webm()), /不是 MP4/)
  // 只传了开头：头部完整也要拒。
  const whole = m4a()
  assert.throws(() => readMp4AacHeader(whole.subarray(0, whole.length - 10)), /mdat.*截断/)
  assert.throws(() => readMp4AacHeader(whole.subarray(0, 120)), /截断/)
  const meta = validateRendition(m4a(), playback, 'aac32')
  assert.deepEqual([meta.rendition, meta.mediaType, meta.durationSeconds], ['aac32', 'audio/mp4', 60])
  assert.throws(() => validateRendition(m4a({ durationMs: 59_800 }), playback, 'aac32'), /AAC 音轨时长.*超过 0.1 s/)
  assert.throws(() => validateRendition(m4a({ channels: 2 }), playback, 'aac32'), /AAC 音轨应为单声道/)
  assert.throws(() => validateRendition(webm(), playback, 'aac32'), /AAC 音轨无效/)
  assert.throws(() => validateRendition(m4a(), playback, 'opus24'), /Opus 音轨无效/)
  assert.deepEqual(renditionForAssetPath('/paper-assets/paper-x/latest/listening/playback-aac32.m4a'), { paperId: 'paper-x', rendition: LISTENING_RENDITIONS.aac32 })
  assert.equal(renditionForAssetPath('/paper-assets/paper-x/latest/listening/playback-opus24.m4a'), null)
})

test('validation binds to the playback: duration within 0.1 s, mono, size cap', () => {
  const meta = validateRendition(webm(), playback, 'opus24')
  assert.equal(meta.playbackSha256, SHA)
  assert.equal(meta.rendition, 'opus24')
  assert.equal(meta.durationSeconds, 60)
  assert.throws(() => validateRendition(webm({ durationMs: 59_800 }), playback, 'opus24'), /超过 0.1 s/)
  assert.throws(() => validateRendition(webm({ channels: 2 }), playback, 'opus24'), /单声道/)
  assert.throws(() => validateRendition(webm({ padding: 500_000 }), playback, 'opus24'), /超过上限/)
  assert.throws(() => validateRendition(webm(), playback, 'opus96'), /不认识的音轨档/)
  assert.throws(() => validateRendition(webm(), { ...playback, sha256: 'abc' }, 'opus24'), /sha256 格式不对/)
})

test('store writes by playback sha, reads back, and decorates only when enabled', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'renditions-'))
  try {
    const off = createListeningRenditionStore({ dir })
    const bytes = webm()
    off.write(playback, 'opus24', bytes)
    const meta = off.read(SHA, 'opus24')
    assert.equal(meta.byteLength, bytes.length)
    assert.equal(off.decorate(playback), playback, 'switch off: listeningAudio unchanged')

    const on = createListeningRenditionStore({ dir, enabled: true })
    const decorated = on.decorate(playback)
    assert.notEqual(decorated, playback, 'never mutates the cached consumption object')
    assert.equal(playback.renditions, undefined)
    assert.deepEqual(decorated.renditions, [{
      id: 'opus24', url: '/paper-assets/paper-x/versions/v3/listening/playback-opus24.webm',
      mediaType: 'audio/webm; codecs="opus"', byteLength: bytes.length,
    }])
    // 两档都有时都列出来；m4a 存成 .m4a。
    const aac = m4a()
    on.write(playback, 'aac32', aac)
    assert.ok(on.read(SHA, 'aac32').file.endsWith(`${'ab'.repeat(32)}.aac32.m4a`))
    assert.deepEqual(on.decorate(playback).renditions.map(item => [item.id, item.url.split('/').pop(), item.mediaType, item.byteLength]), [
      ['opus24', 'playback-opus24.webm', 'audio/webm; codecs="opus"', bytes.length],
      ['aac32', 'playback-aac32.m4a', 'audio/mp4; codecs="mp4a.40.2"', aac.length],
    ])
    // 录音换了（sha 不同）就没有音轨，前端只拿到 MP3。
    assert.equal(on.decorate({ ...playback, sha256: `sha256:${'cd'.repeat(32)}` }).renditions, undefined)
    // 文件被截断：大小对不上就当没有。
    writeFileSync(meta.file, bytes.subarray(0, 100))
    assert.equal(on.read(SHA, 'opus24'), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('asset path maps to a rendition only for known file names', () => {
  assert.deepEqual(renditionForAssetPath('/paper-assets/paper-x/versions/v3/listening/playback-opus24.webm'),
    { paperId: 'paper-x', rendition: LISTENING_RENDITIONS.opus24 })
  assert.equal(renditionForAssetPath('/paper-assets/paper-x/latest/listening/playback-opus24.webm').paperId, 'paper-x')
  assert.equal(renditionForAssetPath('/paper-assets/paper-x/versions/v3/listening/other.webm'), null)
  assert.equal(renditionForAssetPath('/paper-assets/paper-x/versions/v3/listening/playback.mp3'), null)
})

function fakeRequest(bytes) {
  const request = new PassThrough()
  request.headers = { 'content-length': String(bytes.length) }
  process.nextTick(() => request.end(Buffer.from(bytes)))
  return request
}

async function callUpload({ session, bytes = webm(), consumption = { listeningAudio: playback }, path: urlPath = '/api/listening-renditions/paper-x/opus24', store }) {
  const [route] = createListeningRenditionRoutes()
  const match = route.pattern.exec(urlPath.split('?')[0])
  const sent = {}
  const response = { setHeader() {} }
  const context = {
    session, authMode: 'enforced', listeningRenditionStore: store,
    loadCanonicalConsumption: () => {
      if (!consumption) throw Object.assign(new Error('nope'), { code: 'PUBLICATION_NOT_FOUND' })
      return consumption
    },
    sendJson: (_response, status, body) => { sent.status = status; sent.body = body },
  }
  const request = Object.assign(fakeRequest(bytes), { url: urlPath })
  await route.handle({ request, response, match, context, url: new URL(`http://x${urlPath}`) })
  return sent
}

test('upload route: only Owner or the import agent, bound to the visible publication', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'renditions-route-'))
  try {
    const store = createListeningRenditionStore({ dir })
    const agent = { accountKind: 'import_agent', role: 'member' }
    assert.equal((await callUpload({ session: { role: 'member', accountKind: 'human' }, store })).status, 403)
    assert.equal((await callUpload({ session: agent, store, consumption: null })).status, 404)
    assert.equal((await callUpload({ session: agent, store, consumption: {} })).status, 409)
    const bad = await callUpload({ session: agent, store, bytes: webm({ durationMs: 50_000 }) })
    assert.equal(bad.status, 400)
    assert.match(bad.body.error, /超过 0.1 s/)
    const ok = await callUpload({ session: { role: 'owner', accountKind: 'human' }, store })
    assert.equal(ok.status, 200)
    assert.equal(ok.body.playbackSha256, SHA)
    assert.ok(readFileSync(path.join(dir, `${'ab'.repeat(32)}.opus24.json`), 'utf8').includes('"rendition":"opus24"'))
    // 已有就留着：导题账号重传（哪怕字节不同）不换；Owner 也要 ?replace=1 才换。
    const other = webm({ padding: 2000 })
    const kept = await callUpload({ session: agent, store, bytes: other })
    assert.deepEqual([kept.status, kept.body.unchanged, kept.body.sha256, kept.body.file], [200, true, ok.body.sha256, undefined])
    assert.equal((await callUpload({ session: agent, store, bytes: other, path: '/api/listening-renditions/paper-x/opus24?replace=1' })).body.unchanged, true)
    assert.equal((await callUpload({ session: agent, store, bytes: webm({ channels: 2 }) })).status, 400, 'a bad file still fails when a track exists')
    assert.equal((await callUpload({ session: { role: 'owner', accountKind: 'human' }, store, bytes: other })).body.unchanged, true)
    const replaced = await callUpload({ session: { role: 'owner', accountKind: 'human' }, store, bytes: other, path: '/api/listening-renditions/paper-x/opus24?replace=1' })
    assert.equal(replaced.body.unchanged, undefined)
    assert.notEqual(replaced.body.sha256, ok.body.sha256)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stored rendition streams with Range/206/HEAD, the WebM type and the caller cache header', async () => {
  const { createServer } = await import('node:http')
  const { sendListeningAudio } = await import('../paper-import/paperAssetStatic.mjs')
  const dir = mkdtempSync(path.join(tmpdir(), 'renditions-serve-'))
  const store = createListeningRenditionStore({ dir, enabled: true })
  const bytes = webm({ padding: 50_000 })
  store.write(playback, 'opus24', bytes)
  const meta = store.read(SHA, 'opus24')
  const cacheControl = 'private, max-age=31536000, immutable'
  const server = createServer((request, response) => {
    sendListeningAudio(request, response, store.source(meta), { cacheControl, contentType: LISTENING_RENDITIONS.opus24.mediaType })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  try {
    const full = await fetch(origin)
    assert.equal(full.status, 200)
    assert.equal(full.headers.get('content-type'), 'audio/webm')
    assert.equal(full.headers.get('cache-control'), cacheControl)
    assert.equal(full.headers.get('accept-ranges'), 'bytes')
    assert.deepEqual(new Uint8Array(await full.arrayBuffer()), bytes)
    const part = await fetch(origin, { headers: { range: 'bytes=100-4099' } })
    assert.equal(part.status, 206)
    assert.equal(part.headers.get('content-range'), `bytes 100-4099/${bytes.length}`)
    assert.deepEqual(new Uint8Array(await part.arrayBuffer()), bytes.subarray(100, 4100))
    const head = await fetch(origin, { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(Number(head.headers.get('content-length')), bytes.length)
  } finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('size label follows the track actually playing (MP3 on iPhone or after fallback)', async () => {
  const { listeningAudioBytes, formatAudioSize } = await import('../../app/src/features/paper-browse/listeningAudioSource.ts')
  const audio = {
    url: '/paper-assets/p/latest/listening/playback.mp3', byteLength: 14_000_000,
    renditions: [{ id: 'opus24', url: '/paper-assets/p/latest/listening/playback-opus24.webm', mediaType: 'audio/webm; codecs="opus"', byteLength: 3_800_000 }],
  }
  assert.equal(listeningAudioBytes(audio, audio.renditions[0].url), 3_800_000)
  assert.equal(listeningAudioBytes(audio, audio.url), 14_000_000)
  assert.equal(formatAudioSize(listeningAudioBytes(audio, audio.url)), '约 13 MB')
  assert.equal(listeningAudioBytes(audio, '/elsewhere.mp3'), null)
  assert.equal(listeningAudioBytes(null, audio.url), null)
})

test('fallback report: fixed fields, small body, rate-limited without 429', async () => {
  let clock = 0
  const logged = []
  const routes = createListeningRenditionRoutes({ now: () => clock, log: (event, fields) => logged.push({ event, ...fields }) })
  const route = routes.find(item => item.pattern.test('/api/listening-renditions/fallback'))
  async function report(userId, body, ua = 'Mozilla/5.0 '.repeat(40)) {
    const sent = {}
    const response = { writeHead(status, headers) { sent.status = status; sent.headers = headers }, end() {} }
    const context = { session: userId && { userId }, readJsonBody: async () => body }
    await route.handle({ request: { headers: { 'user-agent': ua } }, response, context, match: [], url: new URL('http://x/api/listening-renditions/fallback') })
    return sent
  }
  assert.equal((await report('u1', { rendition: 'opus24', mediaError: 4, extra: 'x'.repeat(50) })).status, 204)
  assert.deepEqual(Object.keys(logged[0]).sort(), ['event', 'mediaError', 'rendition', 'userAgent'])
  assert.equal(logged[0].userAgent.length, 200)
  await report('u1', { rendition: '<script>', mediaError: 'x' })
  assert.deepEqual([logged[1].rendition, logged[1].mediaError], ['unknown', null])
  for (let i = 0; i < 5; i++) assert.equal((await report('u1', {})).status, 204)
  assert.equal(logged.length, FALLBACK_LOG_LIMITS.perActor)
  for (let i = 0; i < 100; i++) await report(`user-${i}`, {})
  assert.equal(logged.length, FALLBACK_LOG_LIMITS.total)
  clock += FALLBACK_LOG_LIMITS.windowMs
  await report('u1', {})
  assert.equal(logged.length, FALLBACK_LOG_LIMITS.total + 1)
})

test('device picks its track: Apple WebKit gets AAC 32k, others Opus 24k; save-data toggle follows', async () => {
  const source = await import('../../app/src/features/paper-browse/listeningAudioSource.ts')
  const iphone = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1', maxTouchPoints: 5 }
  const ipad = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15', maxTouchPoints: 5 }
  const android = { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36', maxTouchPoints: 5 }
  assert.equal(source.OPUS_ON_APPLE_WEBKIT, false)
  assert.equal(source.AAC_ON_APPLE_WEBKIT, true)
  for (const nav of [iphone, ipad, android]) assert.equal(source.saveDataToggleAvailable(nav), true)
  const base = '/paper-assets/p/latest/listening/'
  const audio = { url: `${base}playback.mp3`, byteLength: 14_000_000, renditions: [
    { id: 'opus24', url: `${base}playback-opus24.webm`, mediaType: 'audio/webm; codecs="opus"', byteLength: 3_800_000 },
    { id: 'aac32', url: `${base}playback-aac32.m4a`, mediaType: 'audio/mp4; codecs="mp4a.40.2"', byteLength: 4_900_000 },
  ] }
  const saved = new Map([['eqb-listening-save-data-v1', 'on']])
  const session = new Map()
  const storage = map => ({ getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) })
  let playable = () => 'probably'
  const before = Object.getOwnPropertyDescriptors(globalThis)
  const set = (key, value) => Object.defineProperty(globalThis, key, { value, configurable: true })
  try {
    set('localStorage', storage(saved))
    set('sessionStorage', storage(session))
    set('document', { createElement: () => ({ canPlayType: type => playable(type) }) })
    set('navigator', iphone)
    assert.equal(source.pickListeningAudioSrc(audio), `${base}playback-aac32.m4a`)
    assert.equal(source.listeningAudioBytes(audio, source.pickListeningAudioSrc(audio)), 4_900_000)
    assert.equal(source.prefersSaveData(), true, 'iPhone now has a lighter track, so the preference counts')
    // 只有 Opus 的旧卷：苹果上没有能用的音轨，走 MP3（整卷条也就不出 ⋯）。
    assert.equal(source.pickListeningRendition({ ...audio, renditions: [audio.renditions[0]] }), null)
    set('navigator', android)
    assert.equal(source.pickListeningAudioSrc(audio), `${base}playback-opus24.webm`)
    playable = type => type.includes('opus') ? '' : 'probably'
    assert.equal(source.pickListeningAudioSrc(audio), audio.url, 'no Opus support: MP3, not the Apple track')
    playable = () => 'probably'
    // 本会话失败过：都用 MP3。
    session.set('eqb-listening-opus-failed-v1', '1')
    assert.equal(source.pickListeningAudioSrc(audio), audio.url)
  } finally {
    for (const key of ['localStorage', 'sessionStorage', 'document', 'navigator']) {
      if (before[key]) Object.defineProperty(globalThis, key, before[key])
      else delete globalThis[key]
    }
  }
})

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true } catch { return false } })()
test('real ffmpeg output passes both readers; a cut-off m4a is rejected', { skip: !hasFfmpeg && 'ffmpeg not installed' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'renditions-ffmpeg-'))
  try {
    const mp3 = path.join(dir, 'playback.mp3')
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8',
      '-ac', '1', '-ar', '24000', '-c:a', 'libmp3lame', '-b:a', '96k', mp3])
    for (const id of ['opus24', 'aac32']) {
      const out = path.join(dir, `out.${LISTENING_RENDITIONS[id].extension}`)
      const result = encodeListeningOpus(mp3, out, id)
      assert.ok(Math.abs(result.durationSeconds - result.playbackDurationSeconds) <= 0.1, `${id} duration matches the MP3`)
    }
    const aac = new Uint8Array(readFileSync(path.join(dir, 'out.m4a')))
    assert.equal(readMp4AacHeader(aac).channels, 1)
    assert.throws(() => readMp4AacHeader(aac.subarray(0, 2000)), /AAC 音轨无效/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
