#!/usr/bin/env node
// 听力每句从哪放到哪（BUB-669）。防住的错：
//   - 照讲评里存着的时间放，句末最后一个音被切掉；或者放过头，带出下一句；
//   - 把词尾 t、p、k 爆破前的那点停顿当成句末；
//   - 存着的时间被改掉，连读标注认不出句子；
//   - 单段播放停在存着的旧切点上，最后一个词没念完（BUB-740）；或者放长了带进下一段；
//   - 没有逐句时间、只记了第一遍的段漏掉不管；或者找不到静音就硬放满 1 秒；
//   - 单段播放一开头漏进报题的后半截（「回答第 1 小题」的「小题」）、提示音；或者为了去掉它把对话的第一个词切掉；
//   - 还没算好的时候让浏览器记一年旧时间；重新发布后还用旧的。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { analysisEdges, createEnvelope, HEAD_WINDOW, listeningAudioWithEdges, quietAfter, segmentHeads, segmentLimit, segmentTails, sentenceEdges, sentencesWithEdges, startAfterSound, storedListeningAudio, unreachedSegments } from '../server/listening-edges/rule.mjs'
import { createListeningEdgeStore, decodeEnvelope } from '../server/listening-edges/store.mjs'
import { sendPaperAssetStatic } from '../server/paper-import/paperAssetStatic.mjs'
import { listeningAnalysisReader } from '../server/paper-dictionary/otterInsightsEngine.mjs'
import { applyDictationCuts, planDictationAudio, refineDictationPlan } from '../server/listening-dictation/audio.mjs'
import { sha256 } from '../shared/paper-canonical/stable.mjs'

const RATE = 16_000
/** parts：[起, 止, 音量]，其余是很轻的底噪。 */
function recording(seconds, parts) {
  const samples = new Int16Array(seconds * RATE)
  for (let index = 0; index < samples.length; index += 1) {
    const at = index / RATE
    const volume = parts.find(([from, to]) => at >= from && at < to)?.[2] ?? 0
    samples[index] = Math.round(Math.sin(at * 2 * Math.PI * 440) * volume * 12_000 + (index % 2 ? 6 : -6))
  }
  return Buffer.from(samples.buffer)
}
function envelopeOf(bytes) {
  const envelope = createEnvelope(RATE)
  // 故意按奇数字节切块：管道给的块不保证对齐。
  for (let at = 0; at < bytes.length; at += 4_097) envelope.push(bytes.subarray(at, at + 4_097))
  return envelope.values()
}
const near = (actual, expected, message, by = 0.03) => assert(Math.abs(actual - expected) <= by, `${message}：${actual}，应为 ${expected} 左右`)

// 第一句 1.0–3.0，词尾 t：2.75–2.85 闭口、2.85–3.0 很轻的爆破；停到 3.9；第二句 3.9–5.5。
const parts = [[1, 2.75, 1], [2.85, 3, 0.08], [3.9, 5.5, 1]]
const marks = [{ start: 0.7, end: 2.72, chars: 20 }, { start: 2.9, end: 5.2, chars: 20 }]

test('句末放到最后一个音念完，句首不带大段空白，两句不互相压着', () => {
  const [first, second] = sentenceEdges(envelopeOf(recording(8, parts)), marks)
  near(first.start, 0.88, '第一句从开口前一点起')
  near(first.end, 3.2, '第一句放到爆破音之后')
  near(second.start, 3.78, '第二句从开口前一点起')
  near(second.end, 5.7, '最后一句留一点尾巴')
})

test('两句连着说：在最安静处分开，不重叠', () => {
  const [first, second] = sentenceEdges(envelopeOf(recording(6, [[1, 3, 1], [3, 3.05, 0.03], [3.05, 5, 1]])), [{ start: 1, end: 2.9, chars: 10 }, { start: 2.95, end: 5, chars: 10 }])
  near(first.end, 3.02, '分在轻的那一下', 0.04)
  assert.equal(first.end, second.start)
})

test('两句连着说、旁边更安静的地方在下一句第一个词后面：不把那个词划给上一句', () => {
  // 句界 3.0 只轻一点；3.2 处是下一句词中间的闭口，安静得多。
  const [first] = sentenceEdges(envelopeOf(recording(6, [[1, 2.98, 1], [2.98, 3.02, 0.7], [3.02, 3.2, 1], [3.2, 3.24, 0.03], [3.24, 5, 1]])), [{ start: 1, end: 3, chars: 10 }, { start: 3, end: 5, chars: 10 }])
  near(first.end, 3, '分在句界上', 0.05)
})

test('标注明显错位的句子不挪起点，不会剩零点几秒', () => {
  const edges = sentenceEdges(envelopeOf(recording(8, parts)), [{ start: 0.9, end: 2.9, chars: 200 }, { start: 3.8, end: 5.4, chars: 20 }])
  assert(edges[0].start <= 0.9 && edges[0].end >= 2.9)
})

const sentence = (id, en, at, first, second, extra = {}) => ({ id, en, utf16Start: at, utf16End: at + en.length, passes: [first, second].map(([start, end]) => ({ start, end })), ...extra })
const transcript = 'I put it on the cart. Thank you.'
const analysis = {
  schemaVersion: 'listening-analysis-v1', paperId: 'paper-x', sourceAssetVersion: 1, questions: {},
  materials: { a: { segmentId: 'a', transcript, questionIds: [], sentences: [
    sentence('a:1', 'I put it on the cart.', 0, [0.7, 2.72], [8.7, 10.72]), sentence('a:2', 'Thank you.', 22, [2.9, 5.2], [10.9, 13.2])] } },
}
const both = [...parts, ...parts.map(([from, to, volume]) => [from + 8, to + 8, volume])]

test('合过的折行取头一截的起、末一截的止；越过录音这一段就夹住；对不上的整段原样', () => {
  const edges = analysisEdges(envelopeOf(recording(16, both)), analysis)
  const merged = [{ ...analysis.materials.a.sentences[0], mergedIds: ['a:1', 'a:2'] }]
  const [out] = sentencesWithEdges(merged, edges, { startSeconds: 0.95, endSeconds: 13.6 })
  assert.deepEqual(out.passes, [{ start: 0.95, end: edges['a:2'][0][1] }, { start: edges['a:1'][1][0], end: 13.6 }])
  assert.equal(sentencesWithEdges(merged, { 'a:1': edges['a:1'] }), merged)
})

test('段止点放到末句念完：最多多放 1 秒，不碰下一段，本来就够的不动', () => {
  const audioOf = (...ends) => ({ durationSeconds: 60, segments: ends.map(([startSeconds, endSeconds], index) => ({ segmentId: `s${index}`, startSeconds, endSeconds })) })
  const endsOf = (audio, tails) => listeningAudioWithEdges(audio, { ends: tails }).segments.map(({ endSeconds }) => endSeconds)
  const audio = audioOf([0, 10], [20, 30], [40, 50])
  assert.deepEqual(endsOf(audio, { s0: 10.44, s1: 29.7, s2: 55 }), [10.44, 30, 51], '放到词念完；不往回收；最多 1 秒')
  assert.deepEqual(endsOf(audioOf([0, 10], [10, 20], [20.3, 30]), { s0: 10.5, s1: 20.6 }), [10, 20.3, 30], '下一段紧挨着就不越过它的起点')
  assert.deepEqual(endsOf({ ...audioOf([0, 59.8]), durationSeconds: 60 }, { s0: 60.4 }), [60], '不越过录音末尾')
  for (const tails of [undefined, {}, { s0: 9, s1: 30 }]) assert.equal(listeningAudioWithEdges(audio, { ends: tails }), audio, '没有挪动就是原来那个对象')
  const moved = listeningAudioWithEdges(audio, { ends: { s0: 10.44 } })
  assert.equal(audio.segments[0].endSeconds, 10, '存着的不改')
  assert.deepEqual(storedListeningAudio(moved), audio, '走查能换回存着的切点')
  assert.equal(storedListeningAudio(audio), audio)
  // 只看末句最后一遍；遍数和算好的对不上就不给。
  assert.deepEqual(segmentTails(analysis, { 'a:1': [[0, 1], [2, 3]], 'a:2': [[4, 5], [6, 7]] }), { a: 7 })
  assert.deepEqual(segmentTails(analysis, { 'a:2': [[4, 5]] }), {})
})

test('末句时间到不了止点的段：止点压在声音上才放到后面静下来的地方，找不到静音就不动', () => {
  const end = 10
  // 传的是从 end - 2.5 秒起的一小截，和后台解的一样。
  const tailOf = (parts, limit) => quietAfter(envelopeOf(recording(4, parts.map(([from, to, volume]) => [from - 7.5, to - 7.5, volume]))), end, limit)
  near(tailOf([[8, 10.4, 1]]).end, 10.4, '停在静音开头')
  assert.deepEqual(tailOf([[8, 9.9, 1]]), { kept: '止点已静音' })
  assert.deepEqual(tailOf([[8, 9.9, 1], [10.3, 10.6, 1]]), { kept: '止点已静音' }, '止点后隔着停顿的提示音、下一遍不算末词')
  assert.deepEqual(tailOf([[8, 11.5, 1]]), { kept: '1 秒内没有静音' }, '不拿 1 秒顶满')
  assert.deepEqual(tailOf([[8, 10.4, 1]], 10.2), { kept: '静音前就到下一段' })
  near(tailOf([[8, 10.4, 1]], 10.5).end, 10.4, '静音在下一段之前就照放')
  near(tailOf([[8, 10.2, 1], [10.25, 10.5, 1]]).end, 10.5, '词里不到 0.1 秒的闭口不算静音')
  const audio = { durationSeconds: 60, segments: [[0, 10], [20, 30], [40, 50], [50, 58]].map(([startSeconds, endSeconds], index) => ({ segmentId: `s${index}`, startSeconds, endSeconds })) }
  assert.deepEqual(unreachedSegments(audio, { s0: 9.2, s1: 24, s3: 58.3 }).map(({ segmentId }) => segmentId), ['s1', 's2'], '只挑没有逐句时间的、只记了第一遍的')
  assert.deepEqual(audio.segments.map(segment => segmentLimit(audio, segment)), [20, 40, 50, 60])
})

test('段起点漏进报题、提示音就从后面的静音放起；对话的第一个词不切', () => {
  const start = 10
  // 传的是从 start - 0.3 秒起的一小截，和后台解的一样；first 是首句从哪放（开口前 0.12 秒）。
  const headOf = (parts, first, { said = 11, called = false } = {}) => startAfterSound(envelopeOf(recording(6, parts.map(([from, to, volume]) => [from - 9.7, to - 9.7, volume]))), start, first && { start: first, said, called })
  near(headOf([[9, 10.6, 1], [12, 14, 1]], 11.88).start, 11.68, '「小题」去掉，开口前留约 0.3 秒')
  near(headOf([[10.3, 10.5, 1], [12, 14, 1]], 11.88).start, 11.68, '起点后另有一声提示音，也去掉')
  near(headOf([[9, 10.6, 1], [11, 14, 1]], 10.88).start, 10.68, '停顿短就少留')
  near(headOf([[9, 10.7, 1], [11, 14, 1]], 10.95).start, 10.75, '起点总在静音里')
  assert.deepEqual(headOf([[9, 9.9, 1], [11, 14, 1]], 10.88), { kept: '开头没有别的声音' })
  assert.deepEqual(headOf([[9, 10.7, 1], [10.8, 14, 1]], 10.72), { kept: '首句前没有静音' }, '报题和对话连着就不动')
  near(headOf([[9, 10.6, 1], [10.9, 11.7, 1], [12.2, 14, 1]], 12.08, { said: 12.2 }).start, 11.88, '「第几小题」和「Text 3」都去掉')
  assert.deepEqual(headOf([[11.2, 11.7, 1], [12.2, 14, 1]], 12.08, { said: 12.2, called: true }), { kept: '开头没有别的声音' }, '「Linda, I need you…」的名字留着')
  near(headOf([[9, 10.4, 1], [11.2, 11.7, 1], [12.2, 14, 1]], 12.08, { said: 12.2, called: true }).start, 10.88, '去掉报题，名字留着')
  assert.deepEqual(headOf([[10.9, 11.7, 1], [12.2, 14, 1]], 12.08, { said: 11 }), { kept: '开头没有别的声音' }, '识别给的首词就在这一截里')
  assert.deepEqual(headOf([[10, 14, 1]], 9.9), { kept: '起点就是首句' })
  // 不知道首句在哪：只认跨着起点的声音。
  near(headOf([[9, 10.6, 1], [12, 14, 1]], null).start, 11.68, '没有逐句时间也去掉「小题」')
  assert.deepEqual(headOf([[10.4, 10.7, 1], [12, 14, 1]], null), { kept: '没有声音跨着起点' }, '可能是「Hello?」，不动')
  near(startAfterSound(envelopeOf(recording(6, [[0.7, 1, 1], [2.3, 4.3, 1]])), start, { start: null, called: false }).start, 11.68, '原文开头不会停顿，起点后单独一声也去掉')
  assert.deepEqual(headOf([[10.3, 10.36, 1], [12, 14, 1]], 11.88), { kept: '开头只有杂点' })
  assert.deepEqual(headOf([[9, 10.6, 1], [12, 14, 0.01]], 11.88, { said: 12 }).kept ?? '挪', '挪', '开口轻的不影响')
  assert.deepEqual(headOf([[9, 12.5, 1], [13.5, 14, 1]], null), { kept: '声音后没有够长的停顿' }, '起点压在对话里')

  assert.deepEqual(startAfterSound(envelopeOf(recording(8, [[0, 0.9, 1], [3.6, 7, 1]])), start, null), { kept: '不知道首句在哪，不挪这么远' }, '最多 2.5 秒')
  // 起点正好落在报题两个字的缝里：前后都是报题，不当成叫人。
  near(headOf([[9.7, 9.95, 1], [10.05, 10.4, 1], [12, 14, 1]], 11.88, { said: 11, called: true }).start, 11.68, '起点落在字缝里，半句报题也去掉')
  assert.deepEqual(headOf([[10.05, 10.4, 1], [12, 14, 1]], 11.88, { said: 10.3, called: true }), { kept: '开头没有别的声音' }, '起点前没有声音，还当叫人留着')
  near(headOf([[9, 10.4, 1], [11.6, 14, 1]], 12.6).start, 11.28, '首句时间报晚了，只去掉报题')
  near(headOf([[9, 10.6, 1]], null).start, 10.65, '报题后面是读题的空档：从报题后面放起')
  const far = (parts, first, beep = null) => {
    const pcm = recording(30, parts.map(([from, to]) => [from - 9.7, to - 9.7, 1]))
    if (beep) for (let index = Math.round((beep - 9.7) * RATE); index < Math.round((beep - 9.3) * RATE); index += 1) pcm.writeInt16LE(Math.round(9000 * Math.sin(2 * Math.PI * 2031 * index / RATE)), index * 2)
    const envelope = createEnvelope(RATE)
    envelope.push(pcm)
    return startAfterSound(envelope.values(), start, { start: first, said: first, called: false }, envelope.crossings())
  }
  near(far([[9, 12, 1], [26, 30, 1]], 25.88, 24).start, 25.68, '报题、读题的空档、提示音，都跳过')
  near(far([[9, 10.6, 1], [12, 18, 1], [26, 30, 1]], 25.88, 24).start, 11.68, '中间还有一遍对话：只去掉报题，第一遍不跳')
  const TOO_LONG = '起点后念了太久，不像报题'
  assert.equal(far([[9, 15, 1], [26, 30, 1]], 25.88).kept, TOO_LONG, '起点压在第一遍里、首句时间落到第二遍：不挪')
  assert.equal(far([[9, 15, 1], [26, 30, 1]], 25.88, 24).kept, '离首句太远', '中间有提示音也不挪')
  assert.equal(far([[9, 19, 1], [26, 30, 1]], 25.88, 24).kept, '离首句太远')
  assert.equal(far([[9, 14, 1], [15, 18, 1], [26, 30, 1]], 25.88).kept, '离首句太远', '第一遍念了 4 秒停一下，也不去掉前半截')
  assert.equal(far([[9, 12, 1], [26, 30, 1]], 25.88).kept, '离首句太远', '中间只有安静、没有提示音，不挪那么远')

  // 提示音是 2 千赫上下的单音：不会是对话，不知道首句在哪、原文又像「Hello, …」时也去掉。
  const beeped = (parts, first, called = true) => {
    const pcm = recording(6, parts.map(([from, to]) => [from - 9.7, to - 9.7, 1]))
    for (let index = Math.round(0.8 * RATE); index < Math.round(1.2 * RATE); index += 1) pcm.writeInt16LE(Math.round(9000 * Math.sin(2 * Math.PI * 2031 * index / RATE)), index * 2)
    const envelope = createEnvelope(RATE)
    envelope.push(pcm)
    return startAfterSound(envelope.values(), start, { start: first, said: first && 12, called }, envelope.crossings())
  }
  near(beeped([[12, 14]], null).start, 11.68, '首句时间靠不住，提示音也去掉')
  near(beeped([[9.7, 10.2], [12, 14]], null).start, 11.68, '提示音前面还有报题')
  near(beeped([[12, 14]], 11.88).start, 11.68, '短短一声不当成叫人')
  near(beeped([[12.5, 15]], 10.3).start, 12.18, '识别把首词拉长、盖住了提示音：从真开口前放起')
  assert.ok(!(beeped([[9.8, 10.4], [12.5, 15]], 9.9).start > 10), '开口以后才响的铃声不算')
  near(beeped([[14, 15.5]], null).start, 13.68, '提示音后面空档长，照样从开口前放起')
  assert.deepEqual(beeped([[11, 14]], null), { kept: '没有声音跨着起点' }, '提示音后停得不够久就不动')

  const spoken = { materials: { a: { sentences: [{ id: 'x', en: 'Linda, I need you.', passes: [{ start: 5.2 }, { start: 20 }] }] }, b: { sentences: [] } } }
  assert.deepEqual(segmentHeads(spoken, { x: [[5, 7], [20, 22.2]] }), { a: { start: 5, said: 5.2, called: true }, b: { start: null, called: true } })
  assert.equal(segmentHeads(spoken, { x: [[5, 9], [20, 22]] }).a.start, null, '两遍长短对不上，首句的起点靠不住')
  const audio = { durationSeconds: 60, segments: [{ segmentId: 's0', startSeconds: 10, endSeconds: 20 }, { segmentId: 's1', startSeconds: 30, endSeconds: 40 }] }
  const moved = listeningAudioWithEdges(audio, { starts: { s0: 11.7, s1: 29 }, ends: { s0: 20.4 } })
  assert.deepEqual(moved.segments.map(({ startSeconds, endSeconds }) => [startSeconds, endSeconds]), [[11.7, 20.4], [30, 40]], '起点只往后挪')
  assert.deepEqual(storedListeningAudio(moved), audio, '走查能换回存着的切点')
})

test('卷子页、词条页、听写都用算好的起止；存着的文件和不带参数的地址不变；换了发布重新算', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'listening-edges-'))
  try {
    const assets = path.join(root, 'assets')
    const base = path.join(assets, 'paper-x', 'versions', 'v1')
    mkdirSync(path.join(base, 'analyses'), { recursive: true })
    mkdirSync(path.join(base, 'listening'), { recursive: true })
    const playback = path.join(base, 'listening', 'playback.mp3')
    const file = path.join(base, 'analyses', 'listening-analysis-v1.json')
    const encoded = spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', 'pipe:0', '-ar', '24000', '-b:a', '96k', playback], { input: recording(16, both) })
    assert.equal(encoded.status, 0, String(encoded.stderr))
    const stored = JSON.stringify(analysis)
    writeFileSync(file, stored)

    const url = '/paper-assets/paper-x/versions/v1/analyses/listening-analysis-v1.json'
    let decodes = 0
    let busy = 'publication'
    const decode = (target, range) => { decodes += 1; return decodeEnvelope(target, range) }
    const store = createListeningEdgeStore({ paperAssetsDir: assets, cacheDir: path.join(root, 'cache'), decode, restMs: 0, enabled: true, blockedBy: () => busy, busyRetryMs: 20, logger: { warn() {}, info() {} } })
    const serve = (query, edges = store) => {
      let headers
      let body
      sendPaperAssetStatic({ method: 'GET', headers: {}, url: url + query }, { writeHead(_status, value) { headers = value }, end(bytes) { body = String(bytes) } },
        url, assets, 'private, max-age=31536000, immutable', { listeningEdges: edges })
      return { headers, passes: JSON.parse(body).materials.a.sentences.map(({ passes }) => passes[0]) }
    }
    const original = analysis.materials.a.sentences.map(({ passes }) => passes[0])

    // b 没有逐句时间，起点 2.5 切在 1–3 那句中间，止点 5.2 压在 3.9–5.5 那句的声音上；c 也没有，止点已经静了。
    const audio = { durationSeconds: 16, segments: [{ segmentId: 'b', startSeconds: 2.5, endSeconds: 5.2 }, { segmentId: 'c', startSeconds: 5.8, endSeconds: 7 }, { segmentId: 'a', startSeconds: 7.5, endSeconds: 13.2 }] }
    writeFileSync(path.join(base, 'listening', 'playback-ui-v1.json'), JSON.stringify(audio))
    const playedEnds = (from = store) => from.playedAudio(base, audio).segments.map(({ endSeconds }) => endSeconds)
    assert.equal(store.playedAudio(base, audio), audio, '没算好先给存着的止点')
    const waiting = serve('?sentences=5')
    assert.deepEqual(waiting.passes, original, '没算好先给存着的时间')
    assert.equal(waiting.headers['cache-control'], 'private, no-store', '没算好不能让浏览器记住')
    const reader = () => listeningAnalysisReader(assets, { edgesOf: createListeningEdgeStore({ paperAssetsDir: assets, cacheDir: path.join(root, 'cache'), readOnly: true, enabled: true }).edgesOf })('paper-x', 'v1')
    assert.equal(reader().pending, true)

    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(decodes, 0, '发卷、出 PDF、内存紧时停下来等')
    busy = null
    await store.warm()
    for (let wait = 0; wait < 100 && !store.edgesOf(base); wait += 1) await new Promise(resolve => setTimeout(resolve, 50))
    const ready = serve('?sentences=5')
    near(ready.passes[0].end, 3.2, '整卷页第一句放完最后一个音', 0.05)
    assert.match(ready.headers['cache-control'], /immutable/)
    for (let wait = 0; wait < 100 && playedEnds()[0] === 5.2; wait += 1) await new Promise(resolve => setTimeout(resolve, 50))
    near(playedEnds()[2], 13.7, '算好后段止点放到末句念完', 0.05)
    near(playedEnds()[0], 5.5, '没有逐句时间的段放到静下来的地方', 0.05)
    assert.equal(playedEnds()[1], 7, '止点已静音的不动')
    const cacheFile = kind => readdirSync(path.join(root, 'cache')).find(name => name.includes(`.${kind}-`) && name.endsWith('.json'))
    const headReady = async () => { for (let wait = 0; wait < 100 && !(store.edgesOf(base) && store.playedAudio(base, audio).segments[0].storedStartSeconds); wait += 1) await new Promise(resolve => setTimeout(resolve, 50)) }
    await headReady()
    assert.deepEqual(store.playedAudio(base, audio).segments.map(({ storedStartSeconds }) => storedStartSeconds), [2.5, undefined, undefined], '只挪漏进声音的那一段')
    near(store.playedAudio(base, audio).segments[0].startSeconds, 3.58, '从漏进的声音后面放起', 0.05)
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(root, 'cache', cacheFile('segment-head')), 'utf8')).kept), ['c', 'a'], '没挪的写明原因')
    const quietFile = path.join(root, 'cache', readdirSync(path.join(root, 'cache')).find(name => name.includes('.segment-quiet-')))
    assert.deepEqual(JSON.parse(readFileSync(quietFile, 'utf8')).kept, { c: '止点已静音' }, '没挪的写明原因')
    // 已上线的机器上只有每句起止：先照旧放，补算时只解一小截，不重算整卷。
    const quiet = readFileSync(quietFile, 'utf8')
    rmSync(quietFile)
    const windows = []
    const later = createListeningEdgeStore({ paperAssetsDir: assets, cacheDir: path.join(root, 'cache'), restMs: 0, enabled: true, logger: { warn() {}, info() {} },
      decode: (target, range) => { windows.push(range); return decodeEnvelope(target, range) } })
    assert.equal(playedEnds(later)[0], 5.2)
    near(playedEnds(later)[2], 13.7, '补算之前末句照旧放完', 0.05)
    await later.warm()
    assert(windows.length === 2 && windows.every(range => range.seconds < 4), '没有整卷重解')
    near(playedEnds(later)[0], 5.5, '同一个 store 补算完就换上', 0.05)
    assert.equal(readFileSync(quietFile, 'utf8'), quiet)
    assert.equal(createListeningEdgeStore({ paperAssetsDir: assets, cacheDir: path.join(root, 'cache'), enabled: false }).playedAudio(base, audio), audio, '关掉后段止点照旧')
    assert.deepEqual(serve('').passes, original, '不带参数的地址还是存着的时间（离线标注脚本按它认句子）')
    assert.deepEqual(serve('?sentences=5', { enabled: false, edgesOf: () => null }).passes, original, '关掉后照旧')
    assert.equal(readFileSync(file, 'utf8'), stored, '存着的讲评一个字节都没动')
    const heard = reader()
    assert.equal(heard.pending, undefined)
    assert.equal(heard.sentences.get('a:1').end, ready.passes[0].end, '词条页和整卷页同一个止点')

    // 听写：定好的起止直接剪，不再按小窗口另找一次。
    const [first, second] = ready.passes
    const plan = planDictationAudio([{ sourceKey: 'p', ...first, nextStart: second.start, fitted: true }])
    const bytes = readFileSync(playback)
    const refined = await refineDictationPlan({ plan, sources: [{ key: 'p', root: assets, path: playback, byteLength: bytes.length, sha256: sha256(bytes) }] }, 10_000)
    assert.deepEqual(refined.chunks.map(({ from, to }) => ({ start: from, end: to })), [first])
    assert.deepEqual(applyDictationCuts(plan, [{ from: first.start, to: first.end }]).chunks, refined.chunks)

    // 起点换了规则：还没重算到的卷先照上一版的放。
    const headFile = path.join(root, 'cache', cacheFile('segment-head'))
    const older = headFile.replace('segment-head-2', 'segment-head-1')
    renameSync(headFile, older)
    const between = createListeningEdgeStore({ paperAssetsDir: assets, cacheDir: path.join(root, 'cache'), readOnly: true, enabled: true })
    near(between.playedAudio(base, audio).segments[0].startSeconds, 3.58, '换规则后先照上一版放', 0.05)
    renameSync(older, headFile)

    const before = decodes
    await store.warm()
    assert.equal(decodes, before, '算过的不重算')
    writeFileSync(file, JSON.stringify({ ...analysis, sourceAssetVersion: 2 }))
    assert.equal(store.edgesOf(base), null, '讲评换了，旧结果作废')
    for (let wait = 0; wait < 100 && !store.edgesOf(base); wait += 1) await new Promise(resolve => setTimeout(resolve, 50))
    assert(store.edgesOf(base), '自动重新算')
    for (let wait = 0; wait < 100 && playedEnds()[0] === 5.2; wait += 1) await new Promise(resolve => setTimeout(resolve, 50))
    await headReady()
    assert.equal(decodes, before + 6, '整卷一次，止点两段、起点三段各一小截')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
