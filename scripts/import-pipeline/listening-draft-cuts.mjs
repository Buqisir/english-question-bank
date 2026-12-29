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
//   A recording announced in Chinese (「第一段」, common in Chongqing) has no "Text N" to find: Parakeet
//   drops the Chinese or hears a few garbled words. The materials are then read off the pauses
//   (materialsFromPauses, BUB-667). Pauses cannot tell a garbled prompt from a short dialogue, so
//   these cuts always stop once for the Agent to look at how each material opens.
//   3. Each edge is padded by up to 1 s and snapped into measured quiet (lib-listening-cut-snap).
// The result is a listening-review-v1 file for `after-proofread --audio-transcript`; anything
// uncertain is listed in `issues` and the caller stops for the Agent.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { snapListeningCut } from './lib-listening-cut-snap.mjs'

export const LISTENING_DRAFT_CUTS = Object.freeze({
  version: 'listening-draft-cuts-v2',
  repeatAnchorWords: 4,
  answerPauseSeconds: 4,
  // Fewer announcements than this say nothing about where the materials are.
  minimumAnnouncements: 3,
  // A second reading is as long as the first; a phrase heard again inside one material is not one.
  readingRatio: [0.7, 1.4],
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
  // One unreadable line leaves one stretch of numbers over: that stretch is the missing range.
  if (ranges.length === 4) {
    const left = Array.from({ length: 15 }, (_, i) => i + 6).filter(number => !ranges.flat().includes(number))
    if (left.length && left.length <= 5 && left.at(-1) - left[0] + 1 === left.length) ranges.push(left)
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

// The ten materials of a recording without "Text N": answer pauses separate them, and the longer
// ones are read twice. A stretch heard once between two of those is a garbled Chinese prompt.
// Anything but exactly ten leaves `materials` null, and the caller stops for the Agent.
export function materialsFromPauses(words) {
  const blocks = []
  for (const [i, word] of words.entries()) {
    if (!i || word.startSeconds - words[i - 1].endSeconds >= LISTENING_DRAFT_CUTS.answerPauseSeconds) blocks.push({ from: i, to: i })
    blocks.at(-1).to = i + 1
  }
  for (const block of blocks) {
    const repeat = repeatStart(words, block.from, block.to)
    const seconds = (a, b) => words[b - 1].endSeconds - words[a].startSeconds
    const ratio = repeat === null ? 0 : seconds(repeat, block.to) / seconds(block.from, repeat)
    block.twice = ratio >= LISTENING_DRAFT_CUTS.readingRatio[0] && ratio <= LISTENING_DRAFT_CUTS.readingRatio[1]
  }
  const first = blocks.findIndex(block => block.twice)
  const twice = blocks.filter(block => block.twice)
  const once = first < 0 ? [] : blocks.slice(0, first)
  const materials = twice.length === 10 ? twice : twice.length === 5 && once.length === 5 ? [...once, ...twice] : null
  return { blocks, materials, dropped: materials ? blocks.filter(block => !materials.includes(block)) : [] }
}

export function draftListeningCuts({ words, pauses = [], edgePauses = [], durationSeconds, groups = DEFAULT_LISTENING_GROUPS }) {
  const issues = []
  const chain = orderedAnnouncements(announcementCandidates(words))
  if (chain.length < LISTENING_DRAFT_CUTS.minimumAnnouncements) {
    const read = materialsFromPauses(words)
    const span = ({ from, to }) => `${words[from].startSeconds.toFixed(2)}–${words[to - 1].endSeconds.toFixed(2)} 秒`
    if (!read.materials) return { groups: [], drafts: [], notes: [], issues: [{ segmentId: null, code: 'MATERIALS_NOT_FOUND',
      note: `录音里几乎没有「Text N」（听到 ${chain.length} 处，多半是中文报题），按停顿和重复也数不出正好十段。按停顿分出：${
        read.blocks.map(block => `${span(block)}${block.twice ? '（读两遍）' : ''}`).join('，') || '没有英语'}` }] }
    for (const block of read.dropped) issues.push({ segmentId: null, code: 'PROMPT_SKIPPED', note: `${span(block)}只出现一遍，当作报题跳过` })
    const opening = ({ from, to }) => words.slice(from, Math.min(to, from + 6)).map(word => word.text).join(' ')
    issues.push({ segmentId: null, code: 'MATERIALS_BY_PAUSES', note: `没有「Text N」报题，十段按答题停顿和重复读切出。看每段开头是不是这一段材料，都对就直接续跑：${
      read.materials.map((block, i) => `${i + 1}. ${span(block)}「${opening(block)}」`).join('；')}` })
    return cutMaterials({ words, pauses, edgePauses, durationSeconds, groups, issues,
      materials: read.materials.map((block, i) => ({ n: i + 1, from: block.from, to: block.to })) })
  }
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
  return cutMaterials({ words, pauses, edgePauses, durationSeconds, groups, issues,
    materials: ordered.map(([n, from], index) => {
      const next = ordered[index + 1]
      return { n, from, to: next ? (announcementAt.get(next[0])?.index ?? next[1]) : words.length }
    }) })
}

const NOTES = ['ANNOUNCEMENT_INFERRED', 'SECOND_READING_NOT_FOUND', 'PROMPT_SKIPPED']

// Cut the first reading of each material (words[from..to)) and list what is uncertain.
function cutMaterials({ words, pauses, edgePauses, durationSeconds, groups, issues, materials }) {
  const result = []
  for (const { n, from, to } of materials) {
    const segmentId = `listening-text-${n}`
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
    // Counted with the full padding before the first word; the snap keeps less of it.
    if (playback.endSeconds - Math.min(playback.startSeconds, cut.startSeconds) < LISTENING_DRAFT_CUTS.minimumReadingSeconds) issues.push({ segmentId, code: 'READING_TOO_SHORT' })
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
    issues: issues.filter(issue => !NOTES.includes(issue.code)),
    notes: issues.filter(issue => NOTES.includes(issue.code)),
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
