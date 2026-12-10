#!/usr/bin/env node
// Re-cut one listening segment of a sealed paper into measured quiet (listening-cut-snap-v1).
//
//   node scripts/import-pipeline/listening-recut.mjs --paper-dir <dir> --segment listening-text-8 [--audio <playback.mp3>]
//
// Reads listening-review-v1.json, the ASR word times retained under listening-review-evidence/,
// and measures silence on the bound playback audio. Prints JSON; writes nothing. The repair
// command decides whether to install the new cut. Read-only: no ASR, no network.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { snapListeningCut, LISTENING_CUT_SNAP } from './lib-listening-cut-snap.mjs'
import { measureListeningEdgeSilence, measureListeningSilence } from './listening-segment.mjs'

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

// "Text 8", "Tech 6.", "第八段" — the announcement, never the material's first or last word.
const ANNOUNCEMENT = /^(?:text|tech|texts|techs|test)$/iu
const NUMBER = /^(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)$/iu
const plain = text => String(text ?? '').toLowerCase().replace(/[^a-z0-9]/gu, '')

// Word times from one retained ASR record, in recording seconds.
export function evidenceWords(record, evidencePath = null) {
  const offset = record.startSeconds ?? 0
  const segments = record.result?.segments || record.segments || []
  return segments.flatMap(segment => (segment.runs || segment.words || []).map(run => ({
    text: String(run.word ?? run.text ?? ''), startSeconds: offset + Number(run.start ?? run.startSeconds),
    endSeconds: offset + Number(run.end ?? run.endSeconds), ...(evidencePath ? { evidencePath } : {}),
  }))).filter(word => Number.isFinite(word.startSeconds) && word.endSeconds > word.startSeconds && /[\p{L}\p{N}]/u.test(word.text))
}

export function dropAnnouncements(words) {
  return words.filter((word, i) => !(ANNOUNCEMENT.test(plain(word.text)) && NUMBER.test(plain(words[i + 1]?.text)))
    && !(NUMBER.test(plain(word.text)) && ANNOUNCEMENT.test(plain(words[i - 1]?.text)))
    && !/\p{Script=Han}/u.test(word.text))
}

// The material's first and last spoken word around an existing cut. ASR edges can be late or
// early by up to LISTENING_CUT_SNAP.asrSlackSeconds, so a word just outside the cut still counts.
export function edgeWords(words, cut) {
  const slack = LISTENING_CUT_SNAP.asrSlackSeconds
  const inside = dropAnnouncements(words)
    .filter(word => word.endSeconds > cut.startSeconds - slack && word.startSeconds < cut.endSeconds + slack)
  // Several engines: the earliest start and the latest end bound the cut.
  if (!inside.length) return null
  const firstWord = inside.reduce((best, word) => word.startSeconds < best.startSeconds ? word : best)
  const lastWord = inside.reduce((best, word) => word.endSeconds > best.endSeconds ? word : best)
  return { firstWord, lastWord }
}

export function recutListeningSegment({ review, segmentId, words, pauses, edgePauses }) {
  const index = review.groups.findIndex(group => group.segmentId === segmentId)
  if (index < 0) throw new Error(`听力分段里没有 ${segmentId}`)
  const group = review.groups[index]
  if (!group.playback) throw new Error(`${segmentId} 没有已批准的播放区间`)
  const edges = edgeWords(words, group.playback)
  if (!edges) throw new Error(`${segmentId} 的播放区间里找不到识别词`)
  // Neighbouring speech from every engine and every word (announcements and Chinese prompts too).
  const previousSpeechEndSeconds = Math.max(-Infinity, ...words
    .filter(word => word.endSeconds <= edges.firstWord.startSeconds).map(word => word.endSeconds))
  const nextSpeechStartSeconds = Math.min(Infinity, ...words
    .filter(word => word.startSeconds >= edges.lastWord.endSeconds).map(word => word.startSeconds))
  const snap = snapListeningCut({ cut: group.playback, ...edges, edgePauses, pauses,
    previousSpeechEndSeconds, nextSpeechStartSeconds })
  const previous = review.groups[index - 1]?.playback, next = review.groups[index + 1]?.playback
  const issues = []
  if (previous && snap.startSeconds < previous.endSeconds) issues.push('CROSSES_PREVIOUS_SEGMENT')
  if (next && snap.endSeconds > next.startSeconds) issues.push('CROSSES_NEXT_SEGMENT')
  if (!snap.before) issues.push('NO_QUIET_BEFORE_FIRST_WORD')
  if (!snap.after) issues.push('NO_QUIET_AFTER_LAST_WORD')
  return { segmentId, version: LISTENING_CUT_SNAP.version, from: group.playback,
    startSeconds: snap.startSeconds, endSeconds: snap.endSeconds, changed: snap.changed && !issues.some(code => code.startsWith('CROSSES')),
    firstWord: edges.firstWord, lastWord: edges.lastWord, before: snap.before, after: snap.after, issues }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { 'paper-dir': { type: 'string' }, segment: { type: 'string' },
    audio: { type: 'string' } } })
  if (!values['paper-dir'] || !values.segment) {
    console.error('用法：listening-recut.mjs --paper-dir <dir> --segment listening-text-N [--audio <playback.mp3>]')
    process.exit(2)
  }
  const paperDir = path.resolve(values['paper-dir'])
  const review = readJson(path.join(paperDir, 'listening-review-v1.json'))
  const words = review.evidence.filter(item => item.kind === 'asr_window')
    .flatMap(item => evidenceWords(readJson(path.join(paperDir, item.path)), item.path))
    .sort((a, b) => a.startSeconds - b.startSeconds)
  const audio = path.resolve(values.audio ?? path.join(paperDir, 'materialization/listening-audio/playback.mp3'))
  const duration = review.subject.durationSeconds
  const rule = measureListeningSilence(audio, duration), edge = measureListeningEdgeSilence(audio, duration)
  if (rule.status !== 0 || edge.status !== 0) throw new Error('静音检测失败')
  console.log(JSON.stringify(recutListeningSegment({ review, segmentId: values.segment, words,
    pauses: rule.pauses, edgePauses: edge.pauses }), null, 2))
}
