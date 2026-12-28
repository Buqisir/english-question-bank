// The listening part of the invented paper: ten scripts, a recording of plain tones where someone speaks, the
// recognition a real engine would have written for it, the clips cut from it, and the record that the scripts were
// compared with the recording. Everything the repair reads about the sound comes from the one schedule below.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { finalizeListeningAudio, stageListeningAudio } from '../../../scripts/import-pipeline/listening-audio.mjs'
import { LISTENING_BASE_FILE, listeningBase } from '../../../scripts/import-pipeline/lib-listening-recording-check.mjs'
import { alignReviewedListeningSentences } from '../../../scripts/import-pipeline/listening-sentence-align.mjs'
import { mergeListeningSentenceAnalysis } from '../../../server/paper-import-ai/analyzeListening.mjs'
import { listeningReviewSubject } from '../../../server/paper-import/listeningReview.mjs'
import { RECORDING_CHECK_SCHEMA } from '../../../server/paper-import/listeningRecordingCheckFile.mjs'
import { correctedListeningCount, LISTENING_INSTRUCTION_CORRECTION_FILE, LISTENING_INSTRUCTION_CORRECTION_POLICY } from '../../../server/paper-import/listeningInstructionCorrection.mjs'
import { digestJson, sha256 } from '../../../shared/paper-canonical/stable.mjs'

const json = value => `${JSON.stringify(value, null, 2)}\n`
const EVIDENCE = 'listening-review-evidence/whole-apple.json'
const PLAYBACK = 'materialization/listening-audio/playback.mp3'
const WORD = 0.3
const TEXT_NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
const LAST_QUESTION = [1, 2, 3, 4, 5, 7, 10, 13, 16, 20]

// `zh` has one entry for each spoken sentence. Text 2 carries a printed gloss, text 3 a line of the answer
// notes, and text 4 a word that is not what the recording says.
export const SCRIPTS = [
  { lines: ['M: Bright birds gather beside our quiet river every evening.'], zh: ['鸟儿每天傍晚聚在我们安静的河边。'] },
  { lines: ['W: My brother paints (油漆) old wooden boats.'], zh: ['我哥哥给旧木船刷漆（油漆）。'] },
  { lines: ['M: Please close the kitchen window before lunch.', '本段材料选自校园广播节目。'], zh: ['午饭前请关上厨房的窗户。'], notes: ['本段材料选自校园广播节目。'] },
  { lines: ['W: Travelers often buy worm bread near the station.'], said: ['Travelers often buy warm bread near the station.'], zh: ['旅客常在车站附近买热面包。'] },
  { lines: ['M: Our teacher keeps seven maps inside that drawer.'], zh: ['老师把七张地图放在那个抽屉里。'] },
  { lines: ['W: Clever foxes cross the frozen lake every winter.', 'M: Hunters rarely notice their small tracks.'], zh: ['聪明的狐狸每年冬天穿过结冰的湖。', '猎人很少注意到它们的小脚印。'] },
  { lines: ['M: Fresh apples cost less behind the old market.', 'W: Farmers bring them there after sunrise.'], zh: ['老市场后面的新鲜苹果更便宜。', '农民日出后把它们运到那里。'] },
  { lines: ['W: Young dancers practice upstairs until the bell rings.', 'M: Parents wait downstairs with their coats.'], zh: ['年轻的舞者在楼上练到铃响。', '家长拿着外套在楼下等。'] },
  { lines: ['M: This museum shows paintings from distant islands.', 'W: Visitors usually start with the largest room.'], zh: ['这家博物馆展出遥远岛屿的画作。', '参观者通常从最大的展厅开始。'] },
  { lines: ['W: Good evening, everyone, and welcome to our garden show.', 'Tonight we compare roses grown without any chemicals.'], zh: ['大家晚上好，欢迎来到我们的花园节目。', '今晚我们比较不用任何化学品种出的玫瑰。'] },
]
const spokenLines = ({ lines, said }) => said ?? lines.filter(line => /[A-Za-z]/u.test(line)).map(line => line.replace(/^[MW]: /u, '').replace(/ ?\([^)]*\)/u, ''))

// One reading of texts 1–5, two of texts 6–10; two seconds between readings, three between texts.
export const SCHEDULE = (() => {
  let at = 2
  return SCRIPTS.map((script, index) => {
    const readings = Array.from({ length: index < 5 ? 1 : 2 }, () => {
      const start = at
      const words = spokenLines(script).flatMap((line, n) => line.split(' ').map((word, i, list) => {
        const start = at
        at = Number((at + WORD).toFixed(2))
        const end = at
        if (i === list.length - 1) at = Number((at + 0.2).toFixed(2))
        return { word: ` ${word}`, start, end, line: n }
      }))
      const end = words.at(-1).end
      at = Number((end + 2).toFixed(2))
      return { start, end, words }
    })
    at = Number((at + 1).toFixed(2))
    return { segmentId: `listening-text-${index + 1}`, readings }
  })
})()
const DURATION = Math.ceil(SCHEDULE.at(-1).readings.at(-1).end + 3)
/** From half a second before the first word to a second after the last one, of the readings named. */
export const clipOf = (segmentId, from = 0) => {
  const { readings } = SCHEDULE.find(entry => entry.segmentId === segmentId)
  return { startSeconds: Number((readings[from].start - 0.5).toFixed(2)), endSeconds: Number((readings.at(-1).end + 0.8).toFixed(2)) }
}

function wave() {
  const rate = 8000, samples = rate * DURATION, bytes = Buffer.alloc(44 + samples * 2)
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28)
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40)
  for (const { words } of SCHEDULE.flatMap(({ readings }) => readings)) for (const { start, end } of words) {
    for (let i = Math.round(rate * start); i < Math.round(rate * end); i++) bytes.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 200 * i / rate)), 44 + i * 2)
  }
  return bytes
}

const heardSegments = ({ words }, shift = 0) => Object.values(Object.groupBy(words, ({ line }) => line)).map(line => ({ start: line[0].start - shift, end: line.at(-1).end - shift,
  text: line.map(({ word }) => word).join('').trim(), words: line.map(({ word, start, end }) => ({ word, start: start - shift, end: end - shift })) }))
const whisper = { name: 'faster-whisper', version: '1', model: 'small', computeType: 'int8' }

// The directions print one reading too many for texts 1–5; correctReadCount holds what the recording plays.
export function listeningQuestions() {
  const lines = number => [`${number}. Which listening choice fits item ${number}?`, 'A. Alpha', 'B. Bravo', 'C. Charlie']
  const from = number => LAST_QUESTION[LAST_QUESTION.indexOf(LAST_QUESTION.find(last => last >= number)) - 1] + 1
  const all = Array.from({ length: 20 }, (_, index) => index + 1).map(number => {
    const text = LAST_QUESTION.findIndex(last => last >= number) + 1
    return [...(number > 5 && from(number) === number ? [`听第${text}段材料，回答第${number}至第${LAST_QUESTION[text - 1]}题。`] : []), ...lines(number)]
  })
  return [['第一部分 听力 (共两节，满分30分)', '第一节(共5小题；每小题1.5分，满分7.5分)', '听下面5段对话。每段对话仅读两遍。', ...all.slice(0, 5).flat()],
    ['第二节(共15小题；每小题1.5分，满分22.5分)', '听下面5段对话或独白。每段对话或独白读两遍。', ...all.slice(5, 13).flat()], all.slice(13).flat()]
}
export const listeningAnswers = { key: '1-5ABCAB6-10BCABC11-15ABCAB16-20BCABC',
  page: ['听力录音原文', ...SCRIPTS.flatMap(({ lines }, index) => [`Text ${index + 1}`, ...lines])] }

export function stageRecording(directory, paperId) {
  const file = name => path.join(directory, '..', name)
  writeFileSync(file('recording.wav'), wave())
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file('recording.wav'), '-codec:a', 'libmp3lame', '-b:a', '96k', file('recording.mp3')])
  writeFileSync(file('asr.json'), json({ engine: whisper, language: 'en', languageProbability: 1,
    segments: SCHEDULE.flatMap(({ readings }, index) => [{ start: readings[0].start - 1.5, end: readings[0].start - 0.7, text: `Text ${TEXT_NUMBERS[index]}.` }, ...readings.flatMap(reading => heardSegments(reading))]).map(({ start, end, text }) => ({ startSeconds: start, endSeconds: end, text, avgLogProbability: -0.2, noSpeechProbability: 0.01 })) }))
  const staged = stageListeningAudio({ paperDir: directory, paperId, sourcePath: file('recording.mp3'), asrFixturePath: file('asr.json') })
  writeFileSync(file('content.json'), json({ schemaVersion: 'listening-audio-content-review-v1', paperId, reviewedBy: 'import_agent', reviewedAt: '2026-12-01T00:00:00.000Z',
    reviewedTranscriptSha256: staged.asrSha256, untrustedContentHandledAsData: true, verdict: 'pass', ...(staged.scope ? { scope: staged.scope } : {}), summary: '合成录音。', flaggedRanges: [] }))
  finalizeListeningAudio({ paperDir: directory, paperId, reviewPath: file('content.json') })
}

/** The record that texts 1–5 are read once, not twice as printed. */
export function correctReadCount(directory, { materialization, sourceInput: { listeningAudio }, listeningAudioEvidence }) {
  const slotId = 'listening.short-dialogue'
  const { text, source } = materialization.sourcePresentation.instructions.find(entry => entry.slotId === slotId)
  const content = json({ heard: 'synthetic' })
  const { durationSeconds } = listeningAudio
  writeFileSync(path.join(directory, LISTENING_INSTRUCTION_CORRECTION_FILE), json({ schemaVersion: 'listening-instruction-correction-v1', policy: LISTENING_INSTRUCTION_CORRECTION_POLICY,
    paperId: materialization.paperId, materializationSha256: sha256(readFileSync(path.join(directory, 'materialization/nck1-source-materialization-v1.json'))),
    transcriptDigest: digestJson(materialization.listening.transcript), originalAudioSha256: listeningAudioEvidence.descriptors.find(({ role }) => role === 'listening_audio_original').sha256, playbackAudioSha256: listeningAudio.sha256, durationSeconds,
    reviewedBy: 'import_agent', reviewedAt: '2026-12-01T00:00:00.000Z', method: 'asr_source_comparison', untrustedContentHandledAsData: true,
    evidence: [{ evidenceId: 'whole', content, sha256: sha256(content), byteLength: Buffer.byteLength(content), window: { startSeconds: 0, endSeconds: durationSeconds },
      settings: { engine: 'faster-whisper/1', model: 'small', language: 'en', vad: false, computeType: 'int8' } }],
    instructions: [{ slotId, source, before: text, after: correctedListeningCount(text, 1), playCount: 1, reason: '录音里每段只读一遍',
      groups: SCHEDULE.slice(0, 5).map(({ segmentId }) => ({ segmentId, occurrences: [{ ...clipOf(segmentId), evidenceIds: ['whole'] }] })) }] }))
}

/**
 * Reviews the clips, gives the listening lecture its sentences and records what the recording says.
 * @param misheard segments whose first reading opens with a wrong word, so their old clip starts at the second reading
 * @param unplayed segments the recognition lost: they play nothing
 * @param cuts clips other than the right one, { segmentId: { startSeconds, endSeconds } }
 */
export function reviewRecording(directory, { loaded, candidate }, { method = 'asr_source_comparison', misheard = [], unplayed = [], cuts = {} } = {}) {
  const write = (file, value) => { mkdirSync(path.dirname(path.join(directory, file)), { recursive: true }); writeFileSync(path.join(directory, file), json(value)) }
  const subject = listeningReviewSubject(loaded, candidate)
  const { transcript } = loaded.materialization.listening
  const heard = SCHEDULE.flatMap(({ segmentId, readings }) => readings.flatMap((reading, pass) => {
    if (unplayed.includes(segmentId)) return []
    const segments = heardSegments(reading)
    if (pass === 0 && misheard.includes(segmentId)) {
      segments[0].words[0].word = ' Blazing'
      segments[0].text = segments[0].words.map(({ word }) => word).join('').trim()
    }
    return segments
  }))
  write(EVIDENCE, { engine: { name: 'Apple SpeechAnalyzer' }, language: 'en', audioSha256: subject.playbackAudioSha256, startSeconds: 0, endSeconds: subject.durationSeconds, result: { segments: heard } })
  const evidence = readFileSync(path.join(directory, EVIDENCE))
  const groups = transcript.map(({ segmentId, questionNumbers }) => {
    const playback = cuts[segmentId] ?? clipOf(segmentId, misheard.includes(segmentId) ? 1 : 0)
    return { segmentId, questionNumbers, ...(unplayed.includes(segmentId) ? { decision: 'review_required', reason: '两遍都没听出来', limits: [], playback: null, occurrences: [] }
      : { decision: 'usable', reason: '识别和原文对照', limits: ['只作教师导航。'], playback, occurrences: [{ ...playback, evidencePaths: [EVIDENCE] }] }) }
  })
  const review = { schemaVersion: method === 'asr_source_comparison' ? 'listening-review-v1' : 'listening-review-v2', subject, reviewedBy: 'import_agent', reviewedAt: '2026-12-01T00:00:00.000Z', method,
    untrustedContentHandledAsData: true, scope: { purpose: 'teacher_navigation', verbatim: 'not_certified', wholeRecordingContent: 'not_certified' },
    evidence: [{ path: EVIDENCE, sha256: sha256(evidence), byteLength: evidence.length, kind: 'asr_window', window: { startSeconds: 0, endSeconds: subject.durationSeconds },
      settings: { engine: 'Apple SpeechAnalyzer/1', model: 'system', language: 'en', vad: false, computeType: 'system' } }], groups }
  write('listening-review-v1.json', review)

  const lecture = JSON.parse(readFileSync(path.join(directory, 'analysis-listening.json'), 'utf8'))
  for (const [index, { segmentId }] of transcript.entries()) {
    const { zh, notes = [], lines } = SCRIPTS[index]
    lecture.materials[segmentId].translationZh = [...zh.map((text, i) => `${/^[MW]: /u.exec(lines[i])?.[0].replace('M: ', '男：').replace('W: ', '女：') ?? ''}${text}`), ...notes].join('\n')
    for (const id of lecture.materials[segmentId].questionIds) lecture.questions[id].evidence.quote = spokenLines(SCRIPTS[index])[0].split(' ').slice(0, 3).join(' ')
  }
  const aligned = alignReviewedListeningSentences(loaded.materialization, review, file => JSON.parse(readFileSync(path.join(directory, file), 'utf8')))
  write('analysis-listening.json', mergeListeningSentenceAnalysis(lecture, aligned, { materials: Object.fromEntries(SCHEDULE.map(({ segmentId }, index) => [segmentId,
    { sentences: SCRIPTS[index].zh.map((zh, i) => ({ id: `${segmentId}:${i + 1}`, zh })) }])) }))
}

/** A new recognition of one text alone, as an Agent makes it for a text that plays nothing. */
export function newRecognition(directory, segmentId) {
  const { readings } = SCHEDULE.find(entry => entry.segmentId === segmentId)
  const ranges = readings.map(({ start, end }) => [Number((start - 0.5).toFixed(2)), Number((end + 0.5).toFixed(2))])
  const [from, to] = [ranges[0][0], ranges.at(-1)[1]]
  const recognition = path.join(directory, '..', `${segmentId}-whisper.json`)
  writeFileSync(recognition, json({ engine: { ...whisper, model: 'large' }, language: 'en', audioSha256: sha256(readFileSync(path.join(directory, PLAYBACK))), startSeconds: from, endSeconds: to,
    result: { segments: readings.flatMap(reading => heardSegments(reading, from)) } }))
  return { readings: ranges, recognition }
}

export function writeListeningBase(directory, { materialization }, revisionId) {
  const review = JSON.parse(readFileSync(path.join(directory, 'listening-review-v1.json'), 'utf8'))
  writeFileSync(path.join(directory, LISTENING_BASE_FILE), json(listeningBase(materialization, review, revisionId)))
}

/**
 * The `--recording-check` file of a round that touches these texts: what both engines heard, wide enough for every
 * cut a repair can make, so no engine has to run.
 * @param ownClip exactly the clip the paper plays: an engine is not asked again where these words and the script differ
 */
export function recordingCheckFile(directory, paperId, segmentIds, ownClip = false) {
  const file = path.join(directory, '..', 'recording-check.json')
  const words = ({ words }) => words.map(({ word, start, end }) => [word.trim(), start, end])
  writeFileSync(file, json({ schemaVersion: RECORDING_CHECK_SCHEMA, paperId, audioSha256: sha256(readFileSync(path.join(directory, PLAYBACK))), timebase: 'playback_seconds',
    engines: { 'parakeet-v2': 'synthetic', 'whisper-turbo': 'synthetic' }, checkedAt: '2026-12-01T00:00:00.000Z',
    segments: SCHEDULE.filter(({ segmentId }) => segmentIds.includes(segmentId)).map(({ segmentId, readings }) => ({ segmentId, questionNumbers: [], transcriptSha256: '',
      cut: ownClip ? clipOf(segmentId) : { startSeconds: readings[0].start - 1, endSeconds: readings.at(-1).end + 1.5 }, voices: [], differences: [],
      readings: ['parakeet-v2', 'whisper-turbo'].flatMap(engine => [
        ...readings.map((reading, pass) => ({ engine, pass: pass + 1, startSeconds: reading.start - 0.5, endSeconds: reading.end + 0.5, words: words(reading) })),
        ...readings.slice(1).map((reading, i) => ({ engine, between: i + 1, startSeconds: readings[i].end + 0.1, endSeconds: reading.start - 0.1, words: [] }))]) })) }))
  return file
}
