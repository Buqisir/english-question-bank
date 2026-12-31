// Gives a segment that plays nothing its clip (BUB-682).
//
// The first import left some segments without a playback range, because the recognition of the whole paper lost
// one of their readings; students see no play button there. The finding names the readings a person or Agent placed
// against the recording and a new Whisper record of just that clip. A segment that plays, but whose recognition was
// too poor for sentence times or whose clip starts or ends in speech (BUB-731), goes the same way. Nothing else moves.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { validateListeningReview } from '../../server/paper-import/listeningReview.mjs'
import { LISTENING_RULE_EVIDENCE_VERSION } from '../../shared/paper-canonical/listeningRuleEvidence.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { restoreLostReadings } from './lib-listening-lost-reading.mjs'
import { ownerHeardSegments } from './lib-listening-owner-heard.mjs'
import { LISTENING_REVIEW_FILE } from './lib-listening-repair.mjs'
import { normalizeListeningText, projectListeningSpokenText } from './lib-listening-segment-rule.mjs'
import { dropAnnouncements, evidenceWords } from './listening-recut.mjs'
import { engineDescriptor, measureListeningSilence } from './listening-segment.mjs'
import { alignReviewedListeningSentences, listeningSentenceTargets } from './listening-sentence-align.mjs'

export const NEW_CLIP_RULE = 'L5.no-playback'
const PLAYBACK = 'materialization/listening-audio/playback.mp3'
const NEAREST_WORD_SECONDS = 1.5
const READING_MATCH = 0.8
const REASON = '重新识别，没有人听过：原来的识别稿没听全这一段，按两遍的安静处重新定了播放范围'
const LIMITS = ['只有机器识别和原文对照，没有人听过；不作逐字或全录音认证。']

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
// Sealed with the clip, so every later version of the paper still names the sentence until its text is gone.
const NOT_SPOKEN = '录音没有念，要从原文删掉：'
const isQuiet = (pauses, seconds) => pauses.some(pause => pause.startSeconds <= seconds && seconds <= pause.endSeconds)
function fail(message) { throw Object.assign(new Error(message), { code: 'NEW_CLIP_STOPPED' }) }

/**
 * `subject` is the identity the bundle's listening review must carry, `loaded` its effective source.
 * Returns what `writeRestored` writes, the clips that moved, and the aligned sentences.
 */
export function placeNewClips({ directory, findings, loaded, subject }) {
  const { materialization } = loaded
  const { transcript } = materialization.listening
  const old = readJson(path.join(directory, LISTENING_REVIEW_FILE))
  const audio = path.join(directory, PLAYBACK)
  const heard = ownerHeardSegments(directory, old)
  const silence = measureListeningSilence(audio, subject.durationSeconds)
  if (silence.status !== 0) fail('录音静音检测失败')
  const before = alignReviewedListeningSentences(materialization, old, file => readJson(path.join(directory, file)))
  const clips = new Map()
  for (const { detail } of findings) {
    const index = old.groups.findIndex(group => group.segmentId === detail?.segmentId)
    if (index < 0) fail(`听力分段里没有 ${detail?.segmentId}`)
    const { segmentId, playback } = old.groups[index]
    if (clips.has(segmentId)) fail(`${segmentId} 写了两条改法`)
    if (heard.has(segmentId)) fail(`${segmentId}：${heard.get(segmentId)}`)
    const inSpeech = playback && [playback.startSeconds, playback.endSeconds].some(seconds => !isQuiet(silence.pauses, seconds))
    if (playback && !inSpeech && !before.find(({ segment }) => segment === segmentId).degraded) fail(`${segmentId} 本来就能播放，也有逐句时间，不用重新识别`)
    clips.set(segmentId, newClip({ segmentId, detail, transcript, subject, pauses: silence.pauses }))
  }
  // The clips of the segments around it are the ones they have after this repair.
  let end = 0
  for (const group of old.groups) {
    const playback = clips.get(group.segmentId)?.playback ?? group.playback
    if (playback && playback.startSeconds < end) fail(`${group.segmentId} 的播放范围压到上一段`)
    end = playback?.endSeconds ?? end
  }
  const ruled = old.evidence.some(item => item.kind === 'review_notes'
    && readJson(path.join(directory, item.path)).schemaVersion === LISTENING_RULE_EVIDENCE_VERSION)
  const placed = ruled ? replayWithClips({ directory, old, clips, loaded, subject }) : addClips({ old, clips, subject, heard })
  const bytes = new Map(placed.added.map(item => [item.path, item.bytes]))
  const aligned = alignReviewedListeningSentences(materialization, placed.review, file => JSON.parse(bytes.get(file) ?? readFileSync(path.join(directory, file))))
  for (const [segmentId, { readings, notSpoken }] of clips) {
    const segment = aligned.find(item => item.segment === segmentId)
    const untimed = pass => pass.interpolated || pass.lost
    // A printed sentence the recording does not have gets no time; the text repair deletes it next, and that needs this clip.
    for (const [en, reason] of Object.entries(notSpoken)) {
      const found = segment.sentences.filter(sentence => sentence.en === en)
      if (found.length !== 1 || typeof reason !== 'string' || !reason.trim()) fail(`${segmentId} 的 notSpoken 要照抄一句原文，并写明两遍各听到什么：「${en}」`)
      if (!found[0].passes.every(untimed)) fail(`${segmentId} 的「${en}」在录音里对得上，不能写进 notSpoken`)
    }
    const guessed = segment.sentences.filter(({ en, passes }) => passes.some(untimed) && !Object.hasOwn(notSpoken, en)).map(({ en }) => `「${en}」`)
    if (segment.degraded || guessed.length) fail(`${segmentId} 的逐句时间补不出：${guessed.join('') || segment.reasons.join('；')}`)
    if (segment.passCount !== readings.length || segment.passes.some(pass => pass.matchRate < READING_MATCH)) fail(`${segmentId} 的几遍和原文、播放遍数对不上`)
  }
  return { ...placed, aligned }
}

function newClip({ segmentId, detail: { readings, recognition, notSpoken = {} }, transcript, subject, pauses }) {
  const stop = reason => fail(`${segmentId}：${reason}`)
  if (!Array.isArray(readings) || !readings.length || readings.length > 2 || readings.some((range, i) => !Array.isArray(range) || range.length !== 2
    || !range.every(Number.isFinite) || range[0] >= range[1] || range[0] < (readings[i - 1]?.[1] ?? 0))) stop('readings 要逐遍写 [起点, 终点]，先后不重叠')
  if (!readings.flat().every(seconds => isQuiet(pauses, seconds))) stop('有一遍的起点或终点不在安静处')
  if (typeof recognition !== 'string' || !path.isAbsolute(recognition) || !existsSync(recognition)) stop(`找不到识别稿 ${recognition}`)
  const bytes = readFileSync(recognition), record = JSON.parse(bytes)
  const number = /(\d+)$/u.exec(segmentId)[1]
  // The rule's replay finds the recognition of a segment by this name.
  const evidence = engineDescriptor(`listening-review-evidence/clip-${sha256(bytes).slice(7, 19)}-whisper-${number}-0.json`, bytes, record, subject.durationSeconds)
  if (evidence.kind !== 'asr_window' || !/whisper/iu.test(evidence.settings.engine)) stop('识别稿要用 Whisper，才能算逐句时间')
  if (record.audioSha256 !== subject.playbackAudioSha256) stop('识别稿不是这份卷的录音')
  const playback = { startSeconds: readings[0][0], endSeconds: readings.at(-1)[1] }
  if (evidence.window.startSeconds !== playback.startSeconds || evidence.window.endSeconds !== playback.endSeconds) stop('识别稿要正好听这一段，从第一遍起点到最后一遍终点')
  const words = evidenceWords(record)
  const spoken = normalizeListeningText(projectListeningSpokenText(transcript.find(segment => segment.segmentId === segmentId), transcript).text)
  for (const [from, to] of readings) {
    const said = words.filter(word => word.startSeconds >= from && word.endSeconds <= to)
    if (!said.length || dropAnnouncements(said)[0] !== said[0]) stop('有一遍的起点后面先念的是题号')
    const heard = normalizeListeningText(said.map(({ text }) => text).join(' '))
    if (heard[0] !== spoken[0] || heard.at(-1) !== spoken.at(-1)) stop(`有一遍听到的是「${said[0].text.trim()} … ${said.at(-1).text.trim()}」，和原文的开头、结尾对不上`)
    if (said[0].startSeconds - from > NEAREST_WORD_SECONDS || to - said.at(-1).endSeconds > NEAREST_WORD_SECONDS) stop('起点或终点离第一个、最后一个识别词太远')
  }
  return { bytes, evidence, playback, readings, notSpoken, reason: REASON, limits: [...LIMITS, ...Object.keys(notSpoken).map(en => `${NOT_SPOKEN}${en}`)],
    occurrences: readings.map(([startSeconds, endSeconds]) => ({ startSeconds, endSeconds, evidencePaths: [evidence.path] })) }
}

const moves = (old, groups) => groups.flatMap((group, i) => digestJson(group.playback) === digestJson(old.groups[i].playback) ? []
  : [{ segmentId: group.segmentId, from: old.groups[i].playback, to: group.playback }])

// No rule record binds the recognition: the clip and its recognition are added, everything else stays byte for byte.
function addClips({ old, clips, subject, heard }) {
  const groups = old.groups.map(group => {
    const clip = clips.get(group.segmentId)
    return clip ? { segmentId: group.segmentId, questionNumbers: group.questionNumbers, decision: 'usable',
      reason: clip.reason, limits: clip.limits, playback: clip.playback, occurrences: clip.occurrences } : group
  })
  const added = [...clips.values()].map(({ evidence, bytes }) => ({ path: evidence.path, bytes }))
  return { review: { ...old, subject, method: heard.size ? 'audio_source_comparison' : 'asr_source_comparison',
    evidence: [...old.evidence, ...[...clips.values()].map(({ evidence }) => evidence)], groups }, added, dropped: [], moved: moves(old, groups) }
}

// The rule's record binds every recognition, so it is written again with the new ones in place of what the named
// segments had; `restoreLostReadings` keeps the other segments.
function replayWithClips({ directory, old, clips, loaded, subject }) {
  const copy = mkdtempSync(path.join(tmpdir(), 'eqb-new-clip-'))
  try {
    cpSync(directory, copy, { recursive: true })
    const numbers = [...clips.keys()].map(segmentId => /(\d+)$/u.exec(segmentId)[1])
    const kept = old.evidence.filter(item => !numbers.some(number => item.path.includes(`-whisper-${number}-`)))
    for (const { evidence, bytes } of clips.values()) {
      mkdirSync(path.dirname(path.join(copy, evidence.path)), { recursive: true })
      writeFileSync(path.join(copy, evidence.path), bytes)
    }
    writeFileSync(path.join(copy, LISTENING_REVIEW_FILE), JSON.stringify({ ...old, evidence: [...kept, ...[...clips.values()].map(({ evidence }) => evidence)] }))
    const { review, added } = restoreLostReadings({ directory: copy, findings: [], loaded, subject, clips })
    const names = new Set(review.evidence.map(item => item.path))
    return { review, added, dropped: old.evidence.map(item => item.path).filter(file => !names.has(file)), moved: moves(old, review.groups) }
  } finally { rmSync(copy, { recursive: true, force: true }) }
}

/** Sentences a new clip was allowed to skip that the listening text still prints: `[{ segmentId, en }]`. */
export function notSpokenLeft(review, readTranscript) {
  const named = review.groups.flatMap(({ segmentId, limits = [] }) => limits.filter(limit => limit.startsWith(NOT_SPOKEN))
    .map(limit => ({ segmentId, en: limit.slice(NOT_SPOKEN.length) })))
  if (!named.length) return []
  // Whole sentences: "I see." is gone although "Oh, I see." stays.
  const plain = text => text.replace(/\s+/gu, ' ')
  const targets = listeningSentenceTargets({ listening: { transcript: readTranscript() } })
  return named.filter(({ segmentId, en }) => targets.find(({ material }) => material.segmentId === segmentId)?.sentences.some(sentence => plain(sentence.en) === plain(en)))
}

export function validateNewClips({ directory, review, subject, loaded }) {
  validateListeningReview(directory, review, subject, loaded.materialization.listening.transcript, path.join(directory, PLAYBACK))
}
