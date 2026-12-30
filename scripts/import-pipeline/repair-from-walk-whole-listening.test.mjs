// Listening in the whole repair (repair-from-walk-whole.test.mjs): the script, its translation, the clips and the recording follow each other.
// The recording is made of tones, and what a machine heard in it is written down beforehand, so no recognizer runs.
import { deepStrictEqual, equal, ok, rejects } from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test, { after as afterAll, before } from 'node:test'
import { answerPages, capturePaper, questionPages } from '../../test-fixtures/paper-import/repair-whole-v1/fixture.mjs'
import { clipOf, newRecognition } from '../../test-fixtures/paper-import/repair-whole-v1/listening.mjs'
import { KINDS, workshop } from '../../test-fixtures/paper-import/repair-whole-v1/run.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'

const shop = workshop()
const reason = '对照录音和原卷改', ownerRef = '合成依据'
const LECTURE = 'analysis-listening.json', COUNT = 'listening-instruction-correction-v1.json', MATERIAL = 'materialization/nck1-source-materialization-v1.json'
const text = number => `listening-text-${number}`
const playback = ({ read }, number) => read('listening-review-v1.json').groups.find(({ segmentId }) => segmentId === text(number)).playback
/** Each sentence of a text: what it means, and how many times the recording reads it. */
const lines = ({ read }, number) => read(LECTURE).materials[text(number)].sentences.map(({ zh, passes }) => [zh, passes.length])
const script = ({ materialization }, number) => materialization.listening.transcript[number - 1].text
const WORD = { ruleId: 'X1.reviewed-text-edit', detail: { jsonPointer: '/listening/transcript/3/text', context: 'often buy worm bread', edits: [{ before: 'worm', after: 'warm' }], reason, ownerRef } }

let heard, loose
before(async () => {
  const captured = capturePaper({ questions: questionPages({ listening: true }), answers: answerPages({ listening: true }) })
  heard = await shop.seal('heard', captured, { recording: { misheard: [text(6)], unplayed: [text(7)] } })
  const cut = clipOf(text(5))
  loose = await shop.seal('loose', captured, { recording: { method: 'retained_navigation', cuts: { [text(5)]: { ...cut, startSeconds: cut.startSeconds + 0.85 } } } })
})
afterAll(() => shop.close())

test('the script loses a printed gloss and a stray last line, and a misheard word is put right: the lecture and its translation follow', async () => {
  const { result, changed, after } = await shop.repair(heard, [WORD,
    { ruleId: 'O3.spliced-text', detail: { jsonPointer: '/listening/transcript/1/text', edge: 'inside', note: '(油漆)', translationNote: '（油漆）', reason } },
    { ruleId: 'O2.transcript-tail', detail: { segmentId: text(3), keepEnd: 'before lunch.', translationKeepEnd: '厨房的窗户。', reason } }], { heard: [2, 3, 4].map(text) })
  equal(result.fixed.length, 3, JSON.stringify(result.skipped))
  deepStrictEqual([2, 3].map(number => script(after, number)), ['W: My brother paints old wooden boats.', 'M: Please close the kitchen window before lunch.'])
  const { materials } = after.read(LECTURE)
  deepStrictEqual([2, 3, 4].map(number => materials[text(number)].transcript),
    ['W: My brother paints old wooden boats.', 'M: Please close the kitchen window before lunch.', 'W: Travelers often buy warm bread near the station.'])
  deepStrictEqual([2, 3].map(number => materials[text(number)].translationZh), ['女：我哥哥给旧木船刷漆。', '男：午饭前请关上厨房的窗户。'])
  const [sentence] = materials[text(2)].sentences
  deepStrictEqual([sentence.en, sentence.zh], ['My brother paints old wooden boats.', '我哥哥给旧木船刷漆。'])
  equal(materials[text(2)].transcript.slice(sentence.utf16Start, sentence.utf16End), sentence.en, '句子的起止位置要按改后的原文重算')
  ok(changed.includes('listening-recording-check-v1.json'), '改过的段要和录音重新核对')
  deepStrictEqual(result.relabelConnectedSpeech, [2, 4].map(number => ({ segment: text(number), sentences: [`${text(number)}:1`] })), '改过的句子要提示重标连读')
  // The record of how often each text is read names the script and the source it was made from.
  const count = after.read(COUNT)
  equal(count.transcriptDigest, digestJson(after.read(MATERIAL).listening.transcript))
  deepStrictEqual({ ...count, materializationSha256: null, transcriptDigest: null }, { ...heard.read(COUNT), materializationSha256: null, transcriptDigest: null })
  deepStrictEqual([1, 2, 3, 4, 5].map(number => playback(after, number)), [1, 2, 3, 4, 5].map(number => playback(heard, number)), '改文字不该动切点')
})

test('a clip that begins at the second reading gets the first one back, with sentences to follow', async () => {
  const { result, after } = await shop.repair(heard, [{ ruleId: 'L4.first-reading-cut-off', detail: { segmentId: text(6), startSeconds: clipOf(text(6)).startSeconds,
    sentencesZh: { 'listening-text-6:1': '狐狸过湖。', 'listening-text-6:2': '猎人很少注意。' } } }], { heard: [text(6)] })
  equal(result.fixed.length, 1, JSON.stringify(result.skipped))
  ok(playback(after, 6).startSeconds < playback(heard, 6).startSeconds - 3, '播放要从第一遍开始')
  deepStrictEqual(lines(after, 6), [['狐狸过湖。', 2], ['猎人很少注意。', 2]])
})

test('a text without a clip gets one: the only finding of its round, and no PDF is printed again', async () => {
  const { readings, recognition } = newRecognition(heard.directory, text(7))
  const { result, changed, after, frozen } = await shop.repair(heard, [{ ruleId: 'L5.no-playback', detail: { segmentId: text(7), readings, recognition,
    sentencesZh: { 'listening-text-7:1': '苹果更便宜。', 'listening-text-7:2': '农民运来。' } } }], { heard: [text(7)] })
  equal(result.fixed.length, 1, JSON.stringify(result.skipped))
  deepStrictEqual([playback(heard, 7), playback(after, 7).startSeconds < readings[0][0] + 1], [null, true])
  deepStrictEqual(lines(after, 7), [['苹果更便宜。', 2], ['农民运来。', 2]])
  deepStrictEqual(changed, [LECTURE, 'listening-recording-check-v1.json', 'listening-review-evidence/whisper', 'listening-review-v1.json'])
  deepStrictEqual(frozen.map(([how]) => how), ['--replay-references-from-revision'], 'PDF 不重出，只把清单重写一遍')
})

test('a clip that cuts off the first word is cut again', async () => {
  const { result, changed, after, bundle } = await shop.repair(loose, [{ ruleId: 'L1.first-word-cut-off', detail: { segmentId: text(5) } }], { heard: [text(5)] })
  equal(result.fixed.length, 1, JSON.stringify(result.skipped))
  ok(playback(after, 5).startSeconds < playback(loose, 5).startSeconds, '切点要往前挪')
  deepStrictEqual([1, 2, 3, 4, 6, 7].map(number => playback(after, number)), [1, 2, 3, 4, 6, 7].map(number => playback(loose, number)))
  ok(changed.every(file => file.startsWith('listening-re')), changed.join())

  // The new clip rests on evidence kept beside it. A word of a reading passage changes what both are bound to.
  const again = await shop.seal('again', bundle)
  const edited = await shop.repair(again, [{ ruleId: 'X1.reviewed-text-edit', detail: { context: 'one small promise', edits: [{ before: 'small', after: 'smart' }], reason, ownerRef } }])
  ok(edited.changed.includes('listening-review-evidence/rule'), edited.changed.join())
  for (const { path: file, sha256: named } of edited.after.read('listening-review-v1.json').evidence) equal(named, sha256(readFileSync(path.join(edited.after.directory, file))), file)
  deepStrictEqual(playback(edited.after, 5), playback(after, 5))

  // A changed script keeps that evidence as it was finalized, byte for byte.
  const reworded = await shop.repair(again, [WORD], { heard: [text(4)] })
  ok(reworded.changed.includes('listening-review-v1.json'), reworded.changed.join())
  deepStrictEqual(reworded.changed.filter(file => file.startsWith('listening-review-evidence/')), [])
})

const marks = (number, context, edits, sentencesZh) => ({ ruleId: 'X1.reviewed-text-edit', detail: { jsonPointer: `/listening/transcript/${number - 1}/text`, context, edits: edits.map(([before, after]) => ({ before, after })), reason, ownerRef, sentencesZh } })
const DIVIDED = marks(8, 'practice upstairs until', [['upstairs', 'upstairs.'], ['until', 'Until']], { 'listening-text-8:1': '年轻的舞者在楼上练。', 'listening-text-8:2': '到铃响。' })

test('a corrected mark divides one sentence and joins two others: each keeps its Chinese, and so does the whole translation', async () => {
  const joined = marks(10, 'garden show.\nTonight', [['show.', 'show,'], ['Tonight', 'tonight']], { 'listening-text-10:1': '大家晚上好，欢迎来到我们的花园节目，今晚我们比较不用任何化学品种出的玫瑰。' })
  const { result, after } = await shop.repair(heard, [DIVIDED, joined], { heard: [text(8), text(10)] })
  equal(result.fixed.length, 2, JSON.stringify(result.skipped))
  deepStrictEqual(lines(after, 8), [['年轻的舞者在楼上练。', 2], ['到铃响。', 2], ['家长拿着外套在楼下等。', 2]])
  deepStrictEqual(lines(after, 10), [['大家晚上好，欢迎来到我们的花园节目，今晚我们比较不用任何化学品种出的玫瑰。', 2]])
  const { materials } = after.read(LECTURE)
  equal(materials[text(8)].translationZh, '女：年轻的舞者在楼上练。到铃响。\n男：家长拿着外套在楼下等。')
  for (const { sentences, transcript } of [materials[text(8)], materials[text(10)]]) for (const sentence of sentences) equal(transcript.slice(sentence.utf16Start, sentence.utf16End), sentence.en)
  deepStrictEqual([8, 10].map(number => playback(after, number)), [8, 10].map(number => playback(heard, number)), '改断句不该动切点')
})

test('without the Chinese of the divided sentences the round stops', async () => {
  const bare = structuredClone(DIVIDED)
  bare.detail.sentencesZh = {}
  await rejects(shop.repair(heard, [bare], { heard: [text(8)] }), /sentencesZh 还差 listening-text-8:1/u)
})

test('a word the recording does not say stops the round', async () => {
  const wrong = structuredClone(WORD)
  wrong.detail.edits[0].after = 'cold'
  await rejects(shop.repair(heard, [wrong], { heard: [text(4)], ownClip: true }), /听力原文和录音有 1 处对不上/u)
})

test('two repairs of the recording that cannot share a round are refused', async () => {
  await rejects(shop.repair(loose, [{ ruleId: 'L1.first-word-cut-off', detail: { segmentId: text(5) } }, WORD], { heard: [4, 5].map(text) }), /同一轮不能既改听力原文又重切录音/u)
})

test('a translated sentence that is lost on the way stops the round', async () => {
  // No finding loses one today: every rule that rewrites sentences asks for all of them. The gate is for the rule that forgets.
  const afterRepairs = bundle => {
    const file = path.join(bundle, LECTURE), lecture = JSON.parse(readFileSync(file, 'utf8'))
    delete lecture.materials[text(1)].sentences[0].zh
    writeFileSync(file, JSON.stringify(lecture))
  }
  await rejects(shop.repair(heard, [WORD], { heard: [text(4)], afterRepairs }), /原来有逐句译文，改完没有了/u)
})

test('every kind of repair listed for this file has run here', () => deepStrictEqual([...shop.seen].sort(), KINDS.listening))
