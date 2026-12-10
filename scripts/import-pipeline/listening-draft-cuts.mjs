#!/usr/bin/env node
// First-pass cuts of the ten listening materials from the recording alone (listening-draft-cuts-v1).
//
// Owner 2026-12-10: every paper's listening transcript is produced from the recording (two ASR
// engines + questions + official answers); a printed transcript is only a reference for names and
// speakers. The recording transcript needs one complete reading per material; before this command
// the Agent wrote those cuts by hand (2025 Taiyuan mock 2, about 10 minutes).
//
// Method (whole-file Parakeet word times + measured silence, no transcript):
//   1. Find the「Text N」announcements; pick the longest increasing run 1..10 (fuzzy: tech/test).
//      A missing announcement is bridged by the longest quiet gap between its neighbours.
//   2. A material runs from the first word after its announcement to the word before the next one.
//      When its opening words are heard again later, the first reading ends before that repeat;
//      otherwise it ends at the last word before an answer pause (>= 4 s) or the next material.
//   3. Each edge is padded by up to 1 s and snapped into measured quiet (lib-listening-cut-snap).
// The result is a listening-review-v1 file for `after-proofread --audio-transcript`; anything
// uncertain is listed in `issues` and the caller stops for the Agent.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { snapListeningCut } from './lib-listening-cut-snap.mjs'

export const LISTENING_DRAFT_CUTS = Object.freeze({
  version: 'listening-draft-cuts-v1',
  repeatAnchorWords: 4,
  answerPauseSeconds: 4,
  paddingSeconds: 1,
  // A first reading shorter than this is an announcement fragment, not a material.
  minimumReadingSeconds: 3,
})

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
const plain = text => String(text ?? '').toLowerCase().replace(/[^a-z0-9]/gu, '')
const announcementWord = token => ['text', 'texts', 'tech', 'techs', 'test', 'tex'].includes(token)
const numberValue = token => /^\d{1,2}$/u.test(token) ? Number(token) : NUMBER_WORDS.indexOf(token)

// National default: Section 1 has five single-question materials, Section 2 five longer ones.
export const DEFAULT_LISTENING_GROUPS = Object.freeze([[1], [2], [3], [4], [5], [6, 7], [8, 9, 10],
  [11, 12, 13], [14, 15, 16], [17, 18, 19, 20]])

// "听第6段材料，回答第6、7题" etc. in any OCR text of the question paper (same patterns as the
// materialization producer). Returns ten groups or null when the text does not settle them.
export function listeningGroupsFromText(text) {
  const ranges = []
  for (const match of String(text).matchAll(/回答第\s*(\d+)\s*(?:和|、|至|到|[-–—])\s*第?\s*(\d+)|听第\d+段材料[,，]\s*回答\s*(\d+)\s*(?:、|至|-)\s*(\d+)\s*题/gu)) {
    const first = Number(match[1] ?? match[3]), last = Number(match[2] ?? match[4])
    if (first >= 6 && last >= first && !ranges.some(range => range[0] === first)) {
      ranges.push(Array.from({ length: last - first + 1 }, (_, i) => first + i))
    }
  }
  ranges.sort((a, b) => a[0] - b[0])
  const covered = ranges.flat()
  if (ranges.length !== 5 || covered.join(',') !== Array.from({ length: 15 }, (_, i) => i + 6).join(',')) return null
  return [[1], [2], [3], [4], [5], ...ranges]
}

// Announcement candidates: "Text 8", "Tech 6.", "Text eight".
export function announcementCandidates(words) {
  const found = []
  for (let i = 0; i + 1 < words.length; i++) {
    const token = plain(words[i].text)
    const glued = /^(?:text|tech|test)(\d{1,2})$/u.exec(token)
    if (glued) found.push({ number: Number(glued[1]), index: i, last: i })
    else if (announcementWord(token)) {
      const number = numberValue(plain(words[i + 1].text))
      if (number >= 1 && number <= 10) found.push({ number, index: i, last: i + 1 })
    }
  }
  return found
}

// Longest chain with strictly increasing numbers and times.
export function orderedAnnouncements(candidates) {
  const best = candidates.map(() => ({ length: 1, previous: -1 }))
  for (let i = 0; i < candidates.length; i++) {
    for (let j = 0; j < i; j++) {
      if (candidates[j].number < candidates[i].number && candidates[j].last < candidates[i].index
        && best[j].length + 1 > best[i].length) best[i] = { length: best[j].length + 1, previous: j }
    }
  }
  let at = best.reduce((top, entry, i) => entry.length > (best[top]?.length ?? 0) ? i : top, -1)
  const chain = []
  while (at >= 0) { chain.unshift(candidates[at]); at = best[at].previous }
  return chain
}

function longestGap(words, from, to) {
  let best = null
  for (let i = from; i < to - 1; i++) {
    const gap = words[i + 1].startSeconds - words[i].endSeconds
    if (!best || gap > best.gap) best = { gap, index: i + 1 }
  }
  return best
}

// Index of the first reading's last word, or null when the material is heard only once.
function repeatStart(words, from, to) {
  const n = LISTENING_DRAFT_CUTS.repeatAnchorWords
  const head = words.slice(from, from + n).map(word => plain(word.text))
  if (head.length < n) return null
  for (let i = from + n; i + n <= to; i++) {
    if (head.every((token, k) => plain(words[i + k].text) === token)) return i
  }
  return null
}

export function draftListeningCuts({ words, pauses = [], edgePauses = [], durationSeconds, groups = DEFAULT_LISTENING_GROUPS }) {
  const issues = []
  const chain = orderedAnnouncements(announcementCandidates(words))
  const starts = new Map(chain.map(item => [item.number, item.last + 1]))
  const announcementAt = new Map(chain.map(item => [item.number, item]))
  for (let n = 1; n <= 10; n++) {
    if (starts.has(n)) continue
    const before = [...starts].filter(([k]) => k < n).sort((a, b) => b[0] - a[0])[0]
    const after = [...starts].filter(([k]) => k > n).sort((a, b) => a[0] - b[0])[0]
    const from = before ? before[1] + 1 : 0
    const to = after ? announcementAt.get(after[0])?.index ?? after[1] : words.length
    const gap = longestGap(words, from, to)
    if (!gap) { issues.push({ segmentId: `listening-text-${n}`, code: 'ANNOUNCEMENT_NOT_FOUND' }); continue }
    starts.set(n, gap.index)
    issues.push({ segmentId: `listening-text-${n}`, code: 'ANNOUNCEMENT_INFERRED', note: `第 ${n} 段报题没识别到，按最长停顿推断起点 ${words[gap.index].startSeconds.toFixed(2)} 秒` })
  }
  const ordered = [...starts].sort((a, b) => a[0] - b[0])
  const result = []
  for (const [index, [n, from]] of ordered.entries()) {
    const segmentId = `listening-text-${n}`
    const nextStart = ordered[index + 1]?.[1]
    const to = ordered[index + 1] ? (announcementAt.get(ordered[index + 1][0])?.index ?? nextStart) : words.length
    if (!(from < to)) { issues.push({ segmentId, code: 'MATERIAL_EMPTY' }); continue }
    const repeat = repeatStart(words, from, to)
    let last = repeat === null ? to - 1 : repeat - 1
    if (repeat === null) {
      // Heard once: stop at the first answer pause.
      for (let i = from; i < to - 1; i++) {
        if (words[i + 1].startSeconds - words[i].endSeconds >= LISTENING_DRAFT_CUTS.answerPauseSeconds) { last = i; break }
      }
    }
    const firstWord = words[from], lastWord = words[last]
    const previousEnd = words[from - 1]?.endSeconds ?? 0
    const followingStart = words[last + 1]?.startSeconds ?? durationSeconds
    // Same padding as the segment rule (Owner 2026-11-15): up to 1 s, never past the midpoint to
    // the neighbouring speech; the snap then keeps it inside measured quiet.
    const cut = {
      startSeconds: Math.max(0, (previousEnd + firstWord.startSeconds) / 2, firstWord.startSeconds - LISTENING_DRAFT_CUTS.paddingSeconds),
      endSeconds: Math.min(durationSeconds, (lastWord.endSeconds + followingStart) / 2, lastWord.endSeconds + LISTENING_DRAFT_CUTS.paddingSeconds),
    }
    const snap = snapListeningCut({ cut,
      firstWord: { startSeconds: firstWord.startSeconds, endSeconds: firstWord.endSeconds },
      lastWord: { startSeconds: lastWord.startSeconds, endSeconds: lastWord.endSeconds }, edgePauses, pauses,
      previousSpeechEndSeconds: words[from - 1]?.endSeconds, nextSpeechStartSeconds: words[last + 1]?.startSeconds })
    const playback = { startSeconds: round(snap.startSeconds), endSeconds: round(snap.endSeconds) }
    if (!snap.before || !snap.after) issues.push({ segmentId, code: 'EDGE_NOT_IN_QUIET' })
    if (playback.endSeconds - playback.startSeconds < LISTENING_DRAFT_CUTS.minimumReadingSeconds) issues.push({ segmentId, code: 'READING_TOO_SHORT' })
    if (n >= 6 && repeat === null) issues.push({ segmentId, code: 'SECOND_READING_NOT_FOUND', note: '第二节材料通常读两遍；没找到重复，按首个答题停顿收尾' })
    result.push({ n, segmentId, playback, text: words.slice(from, last + 1).map(word => word.text).join(' '),
      readings: repeat === null ? 1 : 2 })
  }
  for (const [i, item] of result.entries()) {
    if (i && item.playback.startSeconds < result[i - 1].playback.endSeconds) issues.push({ segmentId: item.segmentId, code: 'OVERLAPS_PREVIOUS' })
  }
  if (result.length !== 10) issues.push({ segmentId: null, code: 'NOT_TEN_MATERIALS' })
  return {
    groups: result.map(item => ({ segmentId: item.segmentId, questionNumbers: groups[item.n - 1], decision: 'usable',
      playback: item.playback, occurrences: [item.playback] })),
    drafts: result.map(({ segmentId, text, readings }) => ({ segmentId, readings, text })),
    issues: issues.filter(issue => !['ANNOUNCEMENT_INFERRED', 'SECOND_READING_NOT_FOUND'].includes(issue.code)),
    notes: issues.filter(issue => ['ANNOUNCEMENT_INFERRED', 'SECOND_READING_NOT_FOUND'].includes(issue.code)),
  }
}

const round = value => Math.round(value * 1000) / 1000

export function evidenceWords(evidence) {
  const segments = evidence.result?.segments || evidence.segments || []
  return segments.flatMap(segment => segment.runs || segment.words || []).map(run => ({
    text: String(run.word ?? run.text ?? ''), startSeconds: Number(run.start), endSeconds: Number(run.end),
  })).filter(word => plain(word.text) && Number.isFinite(word.startSeconds) && word.endSeconds > word.startSeconds)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { evidence: { type: 'string' }, audio: { type: 'string' },
    'paper-id': { type: 'string' }, 'audio-sha256': { type: 'string' }, duration: { type: 'string' },
    'groups-text': { type: 'string' }, output: { type: 'string' } } })
  const { measureListeningEdgeSilence, measureListeningSilence } = await import('./listening-segment.mjs')
  const evidence = JSON.parse(readFileSync(values.evidence, 'utf8'))
  const durationSeconds = Number(values.duration ?? evidence.durationSeconds)
  const rule = measureListeningSilence(values.audio, durationSeconds)
  const edge = measureListeningEdgeSilence(values.audio, durationSeconds)
  let groups = DEFAULT_LISTENING_GROUPS
  if (values['groups-text']) {
    const dir = values['groups-text']
    const text = existsSync(dir) ? readdirSync(dir).map(name => readFileSync(path.join(dir, name), 'utf8')).join('\n') : ''
    groups = listeningGroupsFromText(text) ?? DEFAULT_LISTENING_GROUPS
  }
  const draft = draftListeningCuts({ words: evidenceWords(evidence), pauses: rule.pauses, edgePauses: edge.pauses,
    durationSeconds, groups })
  const review = { schemaVersion: 'listening-review-v1', producer: LISTENING_DRAFT_CUTS.version,
    subject: { paperId: values['paper-id'], playbackAudioSha256: values['audio-sha256'], durationSeconds },
    groups: draft.groups, drafts: draft.drafts, issues: draft.issues, notes: draft.notes }
  if (values.output) {
    mkdirSync(path.dirname(values.output), { recursive: true })
    writeFileSync(values.output, `${JSON.stringify(review, null, 2)}\n`)
  }
  console.log(JSON.stringify({ groups: draft.groups.map(g => [g.segmentId, g.playback.startSeconds, g.playback.endSeconds]),
    issues: draft.issues, notes: draft.notes }))
}
