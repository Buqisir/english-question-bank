import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { resolveStaticPublicationPath, sendPaperAssetStatic } from '../server/paper-import/paperAssetStatic.mjs'
import { verifyListeningNotebookApi } from '../test-fixtures/listening-notebook-api.mjs'

const root = mkdtempSync(path.join(tmpdir(), 'listening-serving-'))
const assets = path.join(root, 'paper-assets')
const version = path.join(assets, 'paper-fixture/versions/v1')
const audioUrl = '/paper-assets/paper-fixture/versions/v1/listening/playback.mp3'
const bytes = Buffer.from('0123456789')
mkdirSync(path.join(version, 'listening'), { recursive: true })
writeFileSync(path.join(version, 'listening/playback.mp3'), bytes)
writeFileSync(path.join(version, 'paper-asset.json'), '{}')
writeFileSync(path.join(root, 'private.json'), 'private')
symlinkSync(path.join(root, 'private.json'), path.join(version, 'escape.json'))
for (const file of ['source/listening-audio.mp3', 'materialization/listening-audio/asr-v1.json', 'materialization/listening-audio/check-v1.json']) {
  mkdirSync(path.dirname(path.join(version, file)), { recursive: true })
  writeFileSync(path.join(version, file), 'private')
}
mkdirSync(path.join(version, 'products'), { recursive: true })
writeFileSync(path.join(version, 'products/answerOnly.pdf'), '%PDF-1.4 private product')
writeFileSync(path.join(version, 'products/manifest-v1.json'), '{}')
// BUB-669: 定码率录音（同导题：96 kbps、24 kHz、单声道、Info 头），第 n 帧的内容就是 n。
const frame = n => {
  const frameBytes = Buffer.alloc(288, 0)
  Buffer.from([0xff, 0xf3, 0xa4, 0xc4]).copy(frameBytes)
  frameBytes.writeUInt32BE(n, 100)
  return frameBytes
}
const recording = ({ tag = 'Info', delay = 1105, frames = 1000 } = {}) => {
  const info = frame(0)
  info.write(tag, 13, 'latin1')
  info.writeUInt32BE(0xf, 17)
  info[13 + 141] = delay >> 4
  info[13 + 142] = (delay & 0xf) << 4
  return Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 2, 0, 0]), info, ...Array.from({ length: frames }, (_, n) => frame(n))])
}
const clipFile = (paper, content) => {
  const dir = path.join(assets, paper, 'versions/v1/listening')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'playback.mp3'), content)
  return `/paper-assets/${paper}/versions/v1/listening/playback.mp3`
}
const server = createServer((request, response) => {
  if (request.url.startsWith('/paper-assets/paper-fixture/latest/')) {
    const resolved = resolveStaticPublicationPath(request.url, {
      assetPublication: () => ({ version_name: 'v1', legacy: true, visibility: 'public' }),
    }, assets)
    return sendPaperAssetStatic(request, response, resolved.urlPath, assets, resolved.cacheControl)
  }
  // api.mjs 也只交路径，查询参数留在 request.url 里。
  sendPaperAssetStatic(request, response, request.url.split('?')[0], assets)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
try {
  const full = await fetch(origin + audioUrl)
  assert.equal(full.status, 200)
  assert.equal(full.headers.get('content-type'), 'audio/mpeg')
  assert.equal(full.headers.get('accept-ranges'), 'bytes')
  assert.equal(full.headers.get('cache-control'), 'private, max-age=31536000, immutable')
  assert.equal(await full.text(), '0123456789')
  for (const [range, body, contentRange] of [
    ['bytes=2-5', '2345', 'bytes 2-5/10'],
    ['bytes=7-', '789', 'bytes 7-9/10'],
    ['bytes=-3', '789', 'bytes 7-9/10'],
    ['bytes=8-999', '89', 'bytes 8-9/10'],
  ]) {
    const response = await fetch(origin + audioUrl, { headers: { range } })
    assert.equal(response.status, 206)
    assert.equal(response.headers.get('content-range'), contentRange)
    assert.equal(await response.text(), body)
  }
  for (const range of ['bytes=10-', 'bytes=8-2', 'bytes=-0', 'bytes=0-1,3-4', 'bad', 'bytes=99999999999999999999-']) {
    const response = await fetch(origin + audioUrl, { headers: { range } })
    assert.equal(response.status, 416, range)
    assert.equal(response.headers.get('content-range'), 'bytes */10')
  }
  // BUB-669: 只发一句。
  const clipUrl = clipFile('paper-clip', recording())
  const clip = await fetch(`${origin}${clipUrl}?clip=10.000,12.000`)
  assert.equal(clip.status, 200)
  assert.equal(clip.headers.get('content-type'), 'audio/mpeg')
  const clipBytes = Buffer.from(await clip.arrayBuffer())
  assert.equal(clipBytes.length % 288, 0)
  const frameNumbers = Array.from({ length: clipBytes.length / 288 }, (_, n) => clipBytes.readUInt32BE(n * 288 + 100))
  // 10 s = 240000 采样 + 编码器和解码器延迟 1634 → 第 419 帧，再往前带两帧；12 s 落在第 502 帧里。
  assert.equal(frameNumbers[0], 417)
  assert.equal(frameNumbers.at(-1), 502)
  assert.deepEqual(frameNumbers, frameNumbers.map((_, n) => 417 + n))
  const clipRange = await fetch(`${origin}${clipUrl}?clip=10.000,12.000`, { headers: { range: 'bytes=0-1' } })
  assert.equal(clipRange.status, 206, 'iPhone asks for the first two bytes before playing')
  assert.equal(clipRange.headers.get('content-range'), `bytes 0-1/${clipBytes.length}`)
  assert.equal((await fetch(`${origin}${clipUrl}?clip=0.000,1.000`)).status, 200)
  assert.equal((await (await fetch(`${origin}${clipUrl}?clip=23.000,40.000`)).arrayBuffer()).byteLength % 288, 0, 'stops at the end of the recording')
  for (const bad of ['5,5', '6,5', '0,61', '-1,2', 'a,b', '1']) assert.equal((await fetch(`${origin}${clipUrl}?clip=${bad}`)).status, 400, bad)
  assert.equal((await fetch(`${origin}${clipUrl}?clip=30,31`)).status, 422, 'past the end of the recording')
  assert.equal((await fetch(`${origin}${audioUrl}?clip=1,2`)).status, 422, 'not an MP3 it can cut')
  assert.equal((await fetch(`${origin}${clipFile('paper-vbr', recording({ tag: 'Xing' }))}?clip=1,2`)).status, 422, 'variable bit rate')
  const spliced = recording()
  spliced[spliced.length - 288 * 500 + 2] = 0x94
  assert.equal((await fetch(`${origin}${clipFile('paper-spliced', spliced)}?clip=11,13`)).status, 422, 'bit rate changes inside the sentence')
  assert.equal((await fetch(`${origin}/paper-assets/paper-clip/versions/v2/listening/playback.mp3?clip=1,2`)).status, 404)
  const head = await fetch(origin + audioUrl, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), '10')
  assert.equal(await head.text(), '')
  for (const file of ['source/listening-audio.mp3', 'materialization/listening-audio/asr-v1.json', 'materialization/listening-audio/check-v1.json', 'escape.json']) {
    assert.equal((await fetch(`${origin}/paper-assets/paper-fixture/versions/v1/${file}`)).status, 404, file)
  }
  const latestAudio = await fetch(`${origin}/paper-assets/paper-fixture/latest/listening/playback.mp3`)
  assert.equal(latestAudio.status, 200)
  assert.equal(latestAudio.headers.get('cache-control'), 'private, no-cache')
  assert.equal(await latestAudio.text(), '0123456789')
  assert.equal((await fetch(`${origin}/paper-assets/%2e%2e%2fprivate.json`)).status, 400)
  assert.equal((await fetch(`${origin}/paper-assets/%ZZ`)).status, 400)
  assert.equal((await fetch(`${origin}/paper-assets/paper-fixture/latest/paper-asset.json`)).status, 200)
  for (const versionPath of ['latest', 'versions/v1']) {
    for (const file of ['products/answerOnly.pdf', 'products/manifest-v1.json', '%70roducts/answerOnly.pdf']) {
      for (const method of ['GET', 'HEAD']) {
        assert.equal((await fetch(`${origin}/paper-assets/paper-fixture/${versionPath}/${file}`, { method })).status, 404,
          'products must use exact publication storage, not static files or latest fallback')
      }
    }
  }
  console.log('verify-listening-audio-serving: PASS (200/206/416/HEAD, private artifacts, traversal, symlink, historical JSON)')
} finally {
  await new Promise((resolve) => server.close(resolve))
  rmSync(root, { recursive: true, force: true })
}

await verifyListeningNotebookApi()
