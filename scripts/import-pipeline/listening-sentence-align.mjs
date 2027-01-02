#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  expectedListeningReadings, listeningAsrTokens, normalizeListeningText, projectListeningSpokenText,
} from './lib-listening-segment-rule.mjs'
import { isLineWrapBreak } from '../../shared/listening-sentences/lineWraps.mjs'
import { periodsInsideSentence } from '../../shared/listening-sentences/sentencePeriods.mjs'

const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const midpoint = word => (word.startSeconds + word.endSeconds) / 2
const byTime = (a, b) => midpoint(a) - midpoint(b)
const epsilon = 1e-6
const compactInitials = text => text.replace(/\b(?:[A-Z]\.){2,}(?=\b|[^A-Za-z]|$)/gu, initials => initials.replaceAll('.', ''))

function splitSentences(material, corpus, lineTurns) {
  const { sourceText, exclusions } = projectListeningSpokenText(material, corpus)
  // Preserve JavaScript string indices even when a masked span contains a surrogate pair.
  const chars = sourceText.split('')
  for (const { start, end } of exclusions) {
    for (let i = start; i < end; i++) if (chars[i] !== '\n') chars[i] = ' '
  }
  const text = chars.join('').replace(/^[ \t]*【[^】\n]+】[ \t]*$/gmu, note => ' '.repeat(note.length))
  const speakers = [...sourceText.matchAll(/(?:^|[\s])((?:[A-Z]\d?|Speaker \d+|Man|Woman)):\s*/gu)]
    .map(match => ({ speaker: match[1], start: match.index + match[0].indexOf(match[1]), end: match.index + match[0].length }))
  const sentences = []
  let start = 0
  let speaker = null
  for (const label of [...speakers, { start: text.length }]) {
    const turn = text.slice(start, label.start)
    const protectedPeriods = periodsInsideSentence(turn)
    let from = 0
    const append = end => {
      const spoken = turn.slice(from, end)
      const begin = from + spoken.length - spoken.trimStart().length
      const finish = from + spoken.trimEnd().length
      const tokens = normalizeListeningText(compactInitials(turn.slice(begin, finish)))
      if (tokens.length) sentences.push({ speaker, en: sourceText.slice(start + begin, start + finish),
        utf16Start: start + begin, utf16End: start + finish, tokens,
        wordCount: (turn.slice(begin, finish).match(/(?:[a-z]\.){2,}|\d+(?:[.,:]\d+)*[a-z]*|[a-z]+(?:['’][a-z]+)*/giu) ?? []).length })
      from = end
    }
    const boundaries = lineTurns ? /[.!?]+["'’”)\]]*|\n/gu : /[.!?]+["'’”)\]]*/gu
    for (const mark of turn.matchAll(boundaries)) {
      if (mark[0] === '\n') {
        // 印刷原文的折行（上一行没有句末标点、下一行不是说话人）不断句（BUB-478）。
        if (!isLineWrapBreak(turn.slice(from, mark.index), turn.slice(mark.index + 1))) append(mark.index + 1)
        continue
      }
      if (mark[0][0] === '.' && (protectedPeriods.has(mark.index)
        || (/\d/u.test(turn[mark.index - 1] ?? '') && /\d/u.test(turn[mark.index + 1] ?? '')))) continue
      const end = mark.index + mark[0].length
      if (/["'’”]$/u.test(mark[0]) && /^[ \t]+[a-z]/u.test(turn.slice(end))) continue
      if (end === turn.length || /\s/u.test(turn[end])) append(end)
    }
    append(turn.length)
    start = label.end
    speaker = label.speaker
  }
  return sentences
}

function appleRuns(run) {
  const words = [...run.text.matchAll(/\S+/gu)]
  if (words.length <= 1) return [run]
  const span = run.end - run.start
  return words.map(word => ({
    text: word[0],
    start: run.start + span * word.index / run.text.length,
    end: run.start + span * (word.index + word[0].length) / run.text.length,
  }))
}

function mergeDottedInitials(words) {
  const merged = []
  for (const word of words) {
    const raw = word.rawRunText.trim()
    if (!/^(?:[A-Z]\.){2,}(?:['’]s)?[!?,;:]?$/u.test(raw)) {
      merged.push(word)
      continue
    }
    if (merged.at(-1)?.runId === word.runId) merged.at(-1).endSeconds = word.endSeconds
    else merged.push({ ...word, token: normalizeListeningText(compactInitials(raw))[0] })
  }
  return merged
}

function readAsr(appleWindow, whisperWindows) {
  const segments = (appleWindow?.result?.segments ?? appleWindow?.segments ?? []).map(segment => ({
    ...segment,
    runs: (segment.runs?.length ? segment.runs : [segment]).flatMap(appleRuns),
  }))
  const apple = mergeDottedInitials(listeningAsrTokens(segments.length ? [{ ...appleWindow,
    endSeconds: appleWindow.endSeconds ?? segments.at(-1)?.end, result: { segments } }] : []).words)
    .map(word => ({ ...word, approx: true }))
  const whisperInput = whisperWindows.map(window => ({
    ...window,
    result: { segments: (window.result?.segments ?? window.segments ?? [])
      .map(segment => ({ ...segment, runs: segment.words ?? [] })) },
  }))
  const { words, observedWindows } = listeningAsrTokens(whisperInput)
  const whisper = mergeDottedInitials(words)
  const coverage = observedWindows.filter(window => window.words.length)
  const hybrid = [...whisper, ...apple.filter(word => !coverage.some(window =>
    midpoint(word) >= window.startSeconds && midpoint(word) < window.endSeconds))].sort(byTime)
  return { apple, whisper, hybrid, coverage }
}

// Semi-global variant of the segment rule's edit DP. Unmatched ASR at the
// outer edges is free. Equal-cost paths prefer more exact timed anchors.
function align(source, words, sentenceStarts, seamRow = null) {
  const scale = source.length + 1
  const joined = (a, b) => (a + b).replaceAll('-', '')
  const sourceTokens = source.map(token => joined(token, ''))
  const asrTokens = words.map(word => joined(word.token, ''))
  const sourcePairs = source.map((token, i) => i && !sentenceStarts.has(i) ? joined(source[i - 1], token) : null)
  const asrPairs = words.map((word, i) => i ? joined(words[i - 1].token, word.token) : null)
  const trace = [new Uint8Array(words.length + 1)]
  const ties = seamRow === null ? null : [new Uint8Array(words.length + 1)]
  let previous = new Int32Array(words.length + 1)
  let twoRowsBack
  for (let i = 1; i <= source.length; i++) {
    const row = new Int32Array(words.length + 1)
    const moves = new Uint8Array(words.length + 1)
    const tiedMoves = ties && new Uint8Array(words.length + 1)
    row[0] = i * scale
    moves[0] = 1
    if (tiedMoves) tiedMoves[0] = 1 << 1
    for (let j = 1; j <= words.length; j++) {
      const costs = [previous[j - 1] + (source[i - 1] === words[j - 1].token ? -1 : scale),
        previous[j] + scale, row[j - 1] + scale]
      costs.push(sourcePairs[i - 1] === asrTokens[j - 1] ? twoRowsBack[j - 1] - 2 : Infinity,
        sourceTokens[i - 1] === asrPairs[j - 1] ? previous[j - 2] - 1 : Infinity)
      row[j] = Math.min(...costs)
      moves[j] = costs.indexOf(row[j])
      if (tiedMoves) tiedMoves[j] = costs.reduce((mask, cost, move) =>
        cost === row[j] ? mask | (1 << move) : mask, 0)
    }
    trace.push(moves)
    ties?.push(tiedMoves)
    twoRowsBack = previous
    previous = row
  }
  const matched = Array(source.length).fill(null)
  const insertions = new Map()
  let j = previous.reduce((best, cost, index) => cost < previous[best] ? index : best, 0)
  const seams = ties && tiedSeams(ties, previous, previous[j], seamRow)
  let i = source.length
  while (i > 0) {
    switch (trace[i][j]) {
      case 0:
        if (source[i - 1] === words[j - 1].token) matched[i - 1] = words[j - 1]
        i--
        j--
        break
      case 1:
        i--
        break
      case 2:
        if (!insertions.has(i)) insertions.set(i, [])
        insertions.get(i).push(words[--j])
        break
      case 3: {
        // Both source words share the observed ASR span.
        const word = words[--j]
        matched[--i] = word
        matched[--i] = word
        break
      }
      case 4: {
        const first = words[j - 2], last = words[j - 1]
        matched[--i] = { startSeconds: first.startSeconds, endSeconds: last.endSeconds,
          approx: first.approx || last.approx }
        j -= 2
        break
      }
    }
  }
  for (const inserted of insertions.values()) inserted.reverse()
  return { matched, insertions, seams }
}

function tiedSeams(ties, finalCosts, bestCost, seamRow) {
  // Walk every optimal path back to the transition that enters the seam row.
  // A tie wholly within either reading need not change the split.
  const columns = finalCosts.length
  const offsets = [columns + 1, columns, 1, 2 * columns + 1, columns + 2]
  const pending = []
  finalCosts.forEach((cost, j) => { if (cost === bestCost) pending.push((ties.length - 1) * columns + j) })
  const visited = new Set()
  const seams = new Set()
  while (pending.length) {
    const cell = pending.pop()
    if (visited.has(cell)) continue
    visited.add(cell)
    const i = Math.floor(cell / columns), j = cell % columns
    const mask = ties[i][j]
    if (i === seamRow && (mask & ~(1 << 2))) seams.add(j)
    for (const [move, offset] of offsets.entries()) {
      if ((mask & (1 << move)) && (i > seamRow || move === 2)) pending.push(cell - offset)
    }
  }
  return [...seams]
}

function wordsIn(words, { startSeconds, endSeconds }) {
  return words.filter(word => midpoint(word) >= startSeconds && midpoint(word) < endSeconds)
}

// The last word of one reading misheard and the first word of the next unheard ("... John Batees. | may date back ...")
// fit on either side of the seam at the same cost. Only then the pause tells: two readings stand apart, two words do not.
// An engine may write both as one word that lasts over the pause, or hand the pause to the word after it; no word is that long.
// Still a guess: a reading that pauses longer before its last answer than before the next reading is cut wrong.
const READINGS_APART_SECONDS = 1
const NO_BOUNDS = 'pass boundaries unavailable'
const wordEnd = ({ startSeconds, endSeconds }) => Math.min(endSeconds, startSeconds + LONGEST_WORD_SECONDS)
const isOverlong = word => wordEnd(word) !== word.endSeconds
const wordStart = ({ startSeconds, endSeconds }) => Math.max(startSeconds, endSeconds - LONGEST_FIRST_WORD_SECONDS)
function seamAt(seams, words, pause) {
  if (seams.length < 2) return seams[0] ?? null
  if (!pause) return null
  const gapAt = seam => wordStart(words[seam]) - wordEnd(words[seam - 1])
  const gaps = seams.filter(seam => words[seam - 1] && words[seam]).sort((left, right) => left - right)
    .map(seam => ({ seam, gap: gapAt(seam), heard: words[seam].startSeconds - wordEnd(words[seam - 1]) }))
    // Both sides of one overlong word are the same pause, the one inside it: keep the later side, unless the earlier is
    // over twice as wide. Any other pause that then wins is at least as wide as both.
    .filter(({ seam, gap }, i, all) => !(all[i + 1]?.seam === seam + 1 && isOverlong(words[seam]) && all[i + 1].gap * 2 >= gap)
      && !(all[i - 1]?.seam === seam - 1 && isOverlong(words[seam - 1]) && all[i - 1].gap > gap * 2))
    // An earlier side that is that wide only because the word was cut short may be a last answer drawn out: no telling.
    .map(({ seam, gap, heard }) => ({ seam, gap, doubtful: isOverlong(words[seam]) && seams.includes(seam + 1) && words[seam + 1]
      && !(heard >= READINGS_APART_SECONDS && heard > 2 * gapAt(seam + 1)) }))
  const [widest, next] = gaps.sort((left, right) => right.gap - left.gap)
  return widest?.gap >= READINGS_APART_SECONDS && !widest.doubtful && !(next?.gap > widest.gap / 2) ? widest.seam : null
}

function passBounds(group, count, source, sentenceStarts, words, pause) {
  const playback = group?.playback
  if (!playback || !Number.isFinite(playback.startSeconds) || !Number.isFinite(playback.endSeconds)
    || playback.startSeconds >= playback.endSeconds || !Number.isInteger(count) || count < 1) return []
  if (group.occurrences?.length === count) {
    return group.occurrences.every(({ startSeconds, endSeconds }, i, all) =>
      startSeconds >= (all[i - 1]?.endSeconds ?? playback.startSeconds)
      && startSeconds < endSeconds && endSeconds <= playback.endSeconds) ? group.occurrences : []
  }
  if (count === 1) return [playback]
  if (count !== 2 || !source.length) return []
  const repeatedStarts = new Set([...sentenceStarts, ...[...sentenceStarts].map(start => start + source.length)])
  const observed = wordsIn(words, playback)
  const { seams } = align([...source, ...source], observed, repeatedStarts, source.length)
  const seamIndex = seamAt(seams, observed, pause)
  if (seamIndex === null) return []
  const tail = observed[seamIndex - 1], head = observed[seamIndex]
  if (!tail || !head || tail.endSeconds > head.startSeconds) return []
  const seam = seams.length > 1 ? (wordEnd(tail) + wordStart(head)) / 2 : (tail.endSeconds + head.startSeconds) / 2
  return [{ ...playback, endSeconds: seam }, { ...playback, startSeconds: seam }]
}

function interpolate(words) {
  // Interpolate only internal holes. A sentence-edge hole must not claim the
  // silence between two sentences, even if the next sentence has an anchor.
  const timed = [...words]
  let left = -1
  for (let right = 0; right < timed.length; right++) {
    if (!timed[right]) continue
    const missing = right - left - 1
    if (left >= 0 && missing >= 1 && missing <= 2) {
      const start = timed[left].endSeconds
      const gap = timed[right].startSeconds - start
      if (gap > 0 && gap <= 1) {
        for (let i = 1; i <= missing; i++) timed[left + i] = {
          startSeconds: start + gap * (i - 1) / missing, endSeconds: start + gap * i / missing, approx: true,
        }
      }
    }
    left = right
  }
  return timed.filter(Boolean)
}

function interpolateSentenceTimes(timings, bounds, reasons, pass) {
  for (let first = 0; first < timings.length;) {
    if (timings[first].start !== null) {
      first++
      continue
    }
    let next = first + 1
    while (next < timings.length && timings[next].start === null) next++
    const count = next - first
    const start = timings[first - 1]?.end ?? bounds.startSeconds
    const end = timings[next]?.start ?? bounds.endSeconds
    // Adjacent missing sentences share one gap without overlapping each other.
    const duration = (end - start) / count
    const label = `pass ${pass}, sentences ${first + 1}–${next}`
    if (count > 2) reasons.add(`${label}: more than two consecutive interpolations`)
    else if (duration < 0.3 - epsilon || duration > 8 + epsilon) {
      reasons.add(`${label}: interpolated duration outside 0.3–8 seconds`)
    } else {
      for (let i = first; i < next; i++) {
        Object.assign(timings[i], { start: start + (i - first) * duration,
          end: i === next - 1 ? end : start + (i + 1 - first) * duration, approx: true, interpolated: true })
      }
    }
    first = next
  }
}

// Both passes of one recording keep the same distance from word to word; a second performance drifts. The distance
// has to hold for the whole passage before one pass may tell when a sentence of the other was said (BUB-700).
const SAME_RECORDING_SECONDS = 0.35
export function passShift(first, second) {
  const shifts = first.flatMap((word, i) => word && second[i] ? [midpoint(second[i]) - midpoint(word)] : [])
  if (shifts.length < 20) return null
  const middle = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]
  const shift = middle(shifts)
  const steady = list => list.filter(value => Math.abs(value - shift) <= SAME_RECORDING_SECONDS).length >= list.length * 0.9
  const third = Math.ceil(shifts.length / 3)
  const parts = [shifts.slice(0, third), shifts.slice(third, -third), shifts.slice(-third)]
  return steady(shifts) && parts.every(part => !part.length || Math.abs(middle(part) - shift) <= 0.15) ? shift : null
}

// The words an engine heard between two sentences, when they are this sentence in another spelling: "All right."
// for "Alright.", "Sarah." for "Sara.", "there's" for "there is".
const letters = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').replace(/^(?:er+m?|uh+|um+|ah+|hm+|mm+)$/u, 'uh')
function likeness(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + Number(a[i - 1] !== b[j - 1])))
    row = next
  }
  return 1 - row[b.length] / Math.max(a.length, b.length, 1)
}
// In a short sentence one other letter is another word ("Right." and "Night."); one more at the end is a spelling ("Sara", "Sarah").
const sameSentence = (wanted, said) => wanted.length > 5 ? likeness(wanted, said) >= 0.7
  : wanted === said || wanted.length > 3 && Math.abs(wanted.length - said.length) === 1 && (said.startsWith(wanted) || wanted.startsWith(said))
function soundsWritten({ en }, tokens) {
  const wanted = letters(en)
  // As the engine wrote them: "1230." for "12:30." reads as one thousand two hundred thirty word by word.
  const words = []
  for (const { runId, rawRunText, startSeconds, endSeconds } of tokens) {
    if (words.at(-1)?.runId === runId) words.at(-1).endSeconds = endSeconds
    else words.push({ runId, said: letters(rawRunText), startSeconds, endSeconds })
  }
  let best = null
  for (let from = 0; from < words.length; from++) for (let to = from + 1, said = ''; to <= words.length; to++) {
    said += words[to - 1].said
    if (said.length > wanted.length * 1.5) break
    const like = likeness(wanted, said)
    if (like > (best?.like ?? 0) && sameSentence(wanted, said)) best = { like, start: words[from].startSeconds, end: words[to - 1].endSeconds }
  }
  return best
}

// A sentence the main reading did not match, from what is sealed: the other recognition of this pass, then the
// same words in the other pass. `from` says which; what neither heard is left to interpolateSentenceTimes.
function borrowSentenceTimes(passes, others, sentences, readings) {
  // After a pause an engine stretches the first word back over the silence, by up to a second; its end is right.
  const spokenFrom = ({ start, end }) => {
    const first = readings.flatMap(words => words.filter(word => Math.abs(word.startSeconds - start) < 0.02))
      .sort((a, b) => a.endSeconds - b.endSeconds)[0]
    return first ? Math.max(start, Math.min(first.endSeconds, end) - Math.max(0.8, 0.4 + 0.07 * letters(first.token).length)) : start
  }
  const fits = (timings, i, { start, end }, bounds) => start < end
    && start >= (timings.slice(0, i).findLast(item => item.start !== null)?.end ?? bounds.startSeconds) - 0.1
    && end <= (timings.slice(i + 1).find(item => item.start !== null)?.start ?? bounds.endSeconds) + 0.1
  const place = (timings, i, { start, end, unheard }, bounds, from) => {
    const low = timings[i - 1]?.end ?? bounds.startSeconds, high = timings[i + 1]?.start ?? bounds.endSeconds
    // An engine may write "100" and leave out the "A": without a stretched word, a short run-up costs nothing.
    const said = from === 'reading' ? start : spokenFrom({ start, end })
    // Squeezed against its neighbours, nothing of it would be heard.
    if (Math.min(end, high) - Math.max(said, low) < 0.25) return
    timings[i] = { ...timings[i], start: Math.max(from === 'reading' || said > start ? said : start - 0.2, low), end: Math.min(end, high), approx: true, from, ...(unheard ? { unheard } : {}) }
  }
  for (const [n, { timings, bounds }] of passes.entries()) for (const other of others) timings.forEach((timing, i) => {
    const heard = other[n]?.timings[i]
    if (timing.start === null && heard?.start != null && fits(timings, i, heard, bounds)) place(timings, i, heard, bounds, 'recognition')
  })
  for (const { timings, bounds } of passes) for (const words of readings) timings.forEach((timing, i) => {
    if (timing.start !== null) return
    const startSeconds = timings.slice(0, i).findLast(item => item.start !== null)?.end ?? bounds.startSeconds
    const endSeconds = timings.slice(i + 1).find(item => item.start !== null)?.start ?? bounds.endSeconds
    const heard = soundsWritten(sentences[i], wordsIn(words, { startSeconds, endSeconds }))
    if (heard) place(timings, i, heard, bounds, 'recognition')
  })
  const shift = passes.length === 2 ? passShift(passes[0].matched, passes[1].matched) : null
  const known = passes.map(({ timings }) => timings.map(timing => ({ ...timing })))
  if (shift !== null) for (const [n, { timings, bounds }] of passes.entries()) timings.forEach((timing, i) => {
    const said = known[1 - n][i]
    if (timing.start !== null || said.start === null) return
    const by = n ? shift : -shift, moved = { start: spokenFrom(said) + by, end: said.end + by, unheard: said.unheard }
    // A word stretched over the missing sentence hides it: the neighbour goes back to where the other pass has it.
    const before = timings.slice(0, i).findLastIndex(item => item.start !== null), after = timings.findIndex((item, j) => j > i && item.start !== null)
    const at = (j, edge) => known[1 - n][j]?.[edge] == null ? null : known[1 - n][j][edge] + by
    const beside = [[before, timings[before]], [after, timings[after]]].filter(([j]) => j >= 0)
    const opens = at(after, 'start'), closes = at(before, 'end')
    if (opens !== null && timings[after].start < moved.end && opens >= moved.end - 0.1 && opens < timings[after].end - 0.3) timings[after] = { ...timings[after], start: Math.max(opens, moved.end) }
    // Or the engine put all of the next sentence on this one's sound (2025 新高考Ⅱ 第 6 段 "Oh!").
    const ends = at(after, 'end'), limit = timings.slice(after + 1).find(item => item.start !== null)?.start ?? bounds.endSeconds
    if (opens !== null && timings[after].start < moved.end && timings[after].end <= opens && opens >= moved.end - 0.1 && ends <= limit + 0.1) {
      timings[after] = { ...timings[after], start: Math.max(opens, moved.end), end: Math.min(ends, limit), approx: true, from: 'reading' }
    }
    if (closes !== null && timings[before].end > moved.start && closes <= moved.start + 0.1 && closes > timings[before].start + 0.3) timings[before] = { ...timings[before], end: Math.min(closes, moved.start) }
    if (fits(timings, i, moved, bounds)) place(timings, i, moved, bounds, 'reading')
    else for (const [j, old] of beside) timings[j] = old
  })
  // Engines end a short sentence up to 0.4 s early; the silence before the next one is free to take.
  for (const { timings, bounds } of passes) timings.forEach((timing, i) => {
    if (timing.from) timing.end = Math.max(timing.end, Math.min(timing.end + 0.4, timings[i + 1]?.start ?? (i + 1 < timings.length ? timing.end : bounds.endSeconds)))
  })
  // A short sentence that ends well before the other pass has it was put on the silence in front of it, and the next one on
  // its sound (2023 新高考Ⅰ 第 7 段 "Er... wait."): both go to where the other pass has them.
  if (shift !== null) for (const [n, { timings, bounds }] of passes.entries()) timings.forEach((timing, i) => {
    const by = n ? shift : -shift, other = known[1 - n], said = other[i], next = other[i + 1]
    if (timing.from !== 'recognition' || said.start === null) return
    // As finishPass keeps it: no sentence is shorter than 0.35 s.
    const start = spokenFrom(said) + by, moved = { start, end: Math.max(said.end + by, start + 0.35) }
    if (moved.end - timing.end <= 0.3) return
    const follows = timings[i + 1]
    const pushed = follows?.start != null && follows.start < moved.end
    const after = pushed && next.start !== null ? { start: Math.max(next.start + by, moved.end), end: next.end + by } : null
    if (moved.start < (timings[i - 1]?.end ?? bounds.startSeconds) - 0.1 || moved.end > bounds.endSeconds) return
    if (pushed && !(after && after.end - after.start >= 0.25 && after.end <= (timings[i + 2]?.start ?? bounds.endSeconds) + 0.1)) return
    if (!pushed && follows && follows.start === null) return
    timings[i] = { ...timing, start: Math.max(moved.start, timings[i - 1]?.end ?? bounds.startSeconds), end: moved.end, from: 'reading' }
    if (pushed) timings[i + 1] = { ...follows, start: after.start, end: Math.min(after.end, timings[i + 2]?.start ?? bounds.endSeconds), approx: true, from: 'reading' }
  })
}

// An engine stretches the first word after a pause back over the silence, past the clip's own start; the word itself is
// inside. It may take the clip's edge for its own when it is heard and matched, less than a second is over and enough of
// it is left to be the word; the clip's last word likewise, short of the next reading or segment. Any other word outside
// stops the segment. The cuts do not move.
const EDGE_OVER_SECONDS = 1
const EDGE_LEFT_SECONDS = 0.3
const CLIPPED_READINGS_APART_SECONDS = 0.5
// besideClipped() leaves the word itself out, so its own length is looked at too: longer than this it holds a silence.
const CLIPPED_WORD_SECONDS = 2
const CLIPPED = "clipped at the segment's edge"
function clipEdgeWords(matched, bounds) {
  const [first, last] = [matched[0], matched.at(-1)]
  const early = first ? bounds.startSeconds - first.startSeconds : 0, late = last ? last.endSeconds - bounds.endSeconds : 0
  const clipped = {}
  if (early > epsilon && early < EDGE_OVER_SECONDS && first.endSeconds - bounds.startSeconds >= EDGE_LEFT_SECONDS - epsilon) {
    matched[0] = { ...matched[0], startSeconds: bounds.startSeconds }
    clipped.head = Number(early.toFixed(3))
  }
  if (late > epsilon && late < EDGE_OVER_SECONDS && bounds.endSeconds - last.startSeconds >= EDGE_LEFT_SECONDS - epsilon
    && last.endSeconds <= bounds.nextStartSeconds + epsilon) {
    matched[matched.length - 1] = { ...matched.at(-1), endSeconds: bounds.endSeconds }
    clipped.tail = Number(late.toFixed(3))
  }
  return clipped
}

// How long each reading takes beside the clipped word. The other reading's word may be stretched over its own pause, with
// no edge to stop it, so the time runs from the word's inner end: over the rest of its sentence, seven words at least.
// Where a reading lacks that word, the whole sentence is measured.
function besideClipped(passes, side, sentenceWords, index) {
  const words = passes.map(({ matched }) => side === 'head' ? matched : matched.toReversed())
  const far = words[0].slice(0, Math.max(sentenceWords, 7)).findLastIndex((word, i) => word && words[1][i])
  if (far > 0 && words.every(([word]) => word)) return words.map(list => side === 'head'
    ? list[far].endSeconds - list[0].endSeconds : list[0].startSeconds - list[far].startSeconds)
  return passes.map(({ timings }) => timings[index].start === null ? null : timings[index].end - timings[index].start)
}

function matchPass(source, sentences, sentenceStarts, bounds, words, reasons, pass, clip = false) {
  const { matched } = align(source, wordsIn(words, bounds), sentenceStarts)
  const clipped = clip ? clipEdgeWords(matched, bounds) : {}
  const matchRate = matched.filter(Boolean).length / Math.max(1, source.length)
  if (matchRate < 0.8) reasons.add(`pass ${pass}: match below 80%`)
  let offset = 0
  let lastEnd = bounds.startSeconds
  const timings = sentences.map(({ tokens, wordCount }, index) => {
    const anchors = matched.slice(offset, offset + tokens.length)
    offset += tokens.length
    const sentenceRate = anchors.filter(Boolean).length / tokens.length
    if (sentenceRate < (wordCount <= 3 ? 1 : 0.7)) {
      return { start: null, end: null, matchRate: sentenceRate, approx: false }
    }
    const label = `pass ${pass}, sentence ${index + 1}`
    const timed = interpolate(anchors)
    const start = timed[0]?.startSeconds ?? null
    const end = timed.at(-1)?.endSeconds ?? null
    if (start !== null) {
      if (timed.some(word => word.startSeconds < bounds.startSeconds - epsilon
        || word.endSeconds > bounds.endSeconds + epsilon)) reasons.add(`${label}: outside pass`)
      if (start < lastEnd - epsilon || start >= end || timed.some((word, i) => i > 0
        && (word.startSeconds < timed[i - 1].startSeconds - epsilon
          || word.endSeconds < timed[i - 1].endSeconds - epsilon))) reasons.add(`${label}: nonmonotonic time`)
      lastEnd = end
    }
    return { start, end, matchRate: sentenceRate, approx: timed.some(word => word.approx === true),
      unheard: { head: spokenWords(tokens.slice(0, anchors.findIndex(Boolean))), tail: spokenWords(tokens.slice(anchors.findLastIndex(Boolean) + 1)) } }
  })
  return { matchRate, matched, timings, bounds, clipped }
}

// A sentence whose first or last words the recognition wrote as something else, or not at all ("Achoo, where is ...")
// began at the first word that matched, and played alone it lost what comes before (BUB-731). It reaches over the words
// heard in that gap; where nothing was written, over the time those words take, never into the sentence beside it.
const WORD_SECONDS = 0.3
// The word nobody wrote may stand before a comma's pause ("John, can't we ..."); silence taken with it does no harm.
const PAUSE_SECONDS = 0.8
const CLOSE_WORDS_SECONDS = 0.8
const LONGEST_WORD_SECONDS = 1.2
// Before its first word an engine often hands the pause to that word, and the end of the sentence before it lies there.
const LONGEST_FIRST_WORD_SECONDS = 0.9
const BESIDE_SECONDS = 0.3
const WORST_REACH_SECONDS = 3
// "33038450" is one word on paper and eight in the recording.
const spokenWords = tokens => tokens.reduce((sum, token) => sum + Math.max(1, String(token.value ?? token).match(/\d/gu)?.length ?? 0), 0)
function reachUnheardWords(passes, readings) {
  for (const { timings, bounds } of passes) {
    const known = timings.map(({ start, end }) => ({ start, end }))
    const reach = (i, side) => {
      const timing = timings[i], head = side === 'head', beside = head ? i - 1 : i + 1
      const missing = timing.unheard?.[side] ?? 0
      const outer = beside in known ? known[beside][head ? 'end' : 'start'] : bounds[head ? 'startSeconds' : 'endSeconds']
      // A sentence beside it without a time owns an unknown part of the gap.
      if (!missing || timing.start === null || outer === null) return
      const edge = head ? timing.start : timing.end
      const room = Math.min(Math.max(WORST_REACH_SECONDS, missing * 0.6), head ? edge - outer : outer - edge)
      const shared = (timings[beside]?.unheard?.[head ? 'tail' : 'head'] ?? 0) > 0
      if (room <= 0) return
      // A borrowed time already has a little of the sound beside it (borrowSentenceTimes).
      const slack = timing.from ? head ? 0.25 : 0.45 : 0.05
      let far = null
      for (const words of readings) {
        const gap = words.filter(word => head ? word.startSeconds >= edge - room - epsilon && word.startSeconds < edge && word.endSeconds <= edge + slack
          : word.startSeconds >= edge - slack && word.endSeconds > edge && word.endSeconds <= edge + room + epsilon)
        if (head) gap.reverse()
        let from = edge
        for (const word of gap.slice(0, missing + (shared || missing > 2 ? 0 : 2))) {
          if (head ? from - word.endSeconds > CLOSE_WORDS_SECONDS : word.startSeconds - from > CLOSE_WORDS_SECONDS) break
          // An engine stretches the word beside a pause over it; the word itself is not that long.
          from = head ? Math.max(word.startSeconds, word.endSeconds - LONGEST_FIRST_WORD_SECONDS) : Math.min(word.endSeconds, word.startSeconds + LONGEST_WORD_SECONDS)
          far = from
        }
        if (far !== null) break
      }
      const guess = Math.max(0, Math.min(room - BESIDE_SECONDS, missing * WORD_SECONDS + PAUSE_SECONDS))
      const moved = far ?? (head ? edge - guess : edge + guess)
      if (head) timing.start = Math.min(edge, moved)
      else timing.end = Math.max(edge, moved)
      timing.approx = true
    }
    timings.forEach((_, i) => { reach(i, 'head'); reach(i, 'tail') })
    // Two sentences that both reached into one gap meet in its middle.
    timings.forEach((timing, i) => {
      const next = timings[i + 1]
      if (!next || timing.end === null || next.start === null || timing.end <= next.start) return
      if (known[i].end > known[i + 1].start) { timing.end = known[i].end; next.start = known[i + 1].start; return }
      const middle = Math.min(Math.max((timing.end + next.start) / 2, known[i].end), known[i + 1].start)
      timing.end = middle
      next.start = middle
    })
  }
}

function finishPass({ timings, bounds }, reasons, pass) {
  interpolateSentenceTimes(timings, bounds, reasons, pass)
  for (const [i, timing] of timings.entries()) {
    if (timing.start === null || timing.end - timing.start >= 0.35) continue
    const end = Math.min(timing.start + 0.35, timings[i + 1]?.start ?? bounds.endSeconds)
    if (end - timing.start >= 0.35 - epsilon) timing.end = end
  }
}

// One recognition may end the last word early, which cuts it off when that sentence plays alone. The clip's own
// end was judged on the word another recognition heard to its end; the last sentence reaches as far (BUB-682).
function heardToTheEnd(end, word, lastToken, bounds) {
  return word && normalizeListeningText(word.text).at(-1) === lastToken && word.startSeconds <= end + 0.3
    && word.endSeconds <= bounds.endSeconds + epsilon ? Math.max(end, word.endSeconds) : end
}

function gapCandidates(source, sentenceStarts, bounds, { apple, whisper }) {
  const left = align(source, wordsIn(whisper, bounds), sentenceStarts).insertions
  const right = align(source, wordsIn(apple, bounds), sentenceStarts).insertions
  const raw = words => [...new Map(words.map(word => [word.runId, word.rawRunText.trim()])).values()].join(' ')
  return [...left].flatMap(([sourceIndex, words]) => {
    const other = right.get(sourceIndex)
    if (sourceIndex === source.length || !other || words.length !== other.length
      || words.some((word, i) => word.token !== other[i].token
        || Math.abs(midpoint(word) - midpoint(other[i])) > 0.5)) return []
    return [{ sourceIndex, before: source.slice(Math.max(0, sourceIndex - 5), sourceIndex),
      after: source.slice(sourceIndex, sourceIndex + 5), start: words[0].startSeconds, end: words.at(-1).endSeconds,
      whisper: raw(words), apple: raw(other) }]
  })
}

export function listeningSentenceTargets(document) {
  const materials = document.materials?.map(material => ({ ...material, text: material.transcript,
    segmentId: material.segmentId ?? material.materialId ?? material.id })) ?? document.listening.transcript
  return materials.map(material => ({
    material,
    // The materialization export stores each transcript utterance on its own line.
    sentences: splitSentences(material, materials, !document.materials).map((sentence, index) =>
      ({ id: `${material.segmentId}:${index + 1}`, ...sentence })),
  }))
}

function alignMaterial({ material, sentences }, review, instructions, asr, gaps, words = asr.hybrid, { borrow = false, reach = false, clip = false, pause = false } = {}) {
  const { segmentId, materialId = material.id ?? segmentId } = material
  const source = []
  const sentenceStarts = new Set()
  for (const { tokens } of sentences) {
    sentenceStarts.add(source.length)
    source.push(...tokens)
  }
  const group = review.groups.find(item => item.segmentId === segmentId)
  const questionNumbers = material.questionNumbers ?? group?.questionNumbers ?? []
  const { expectedReadings } = expectedListeningReadings({ ...material, questionNumbers }, instructions)
  let passCount = expectedReadings
  if (passCount === 'unknown' && group?.occurrences?.length > 1) {
    passCount = group.occurrences.length
  } else if (passCount === 'unknown' && group?.occurrences?.length === 1) {
    // One sealed playback interval can contain both readings.
    const observed = group.reason?.match(/^listening-segment-rule-v(?:8|9|10|11)：原文为准，观察遍数 ([12])，/u)?.[1]
    if (observed) passCount = Number(observed)
  }
  const bounds = passBounds(group, passCount, source, sentenceStarts, words, pause)
  const reasons = new Set()
  if (!words.length || (group?.playback && !wordsIn(words, group.playback).length)) {
    reasons.add('word-level ASR unavailable')
  }
  else if (!bounds.length) reasons.add(NO_BOUNDS)
  const nextSegment = Math.min(...review.groups.flatMap(({ playback }) =>
    playback && group?.playback && playback.startSeconds > group.playback.startSeconds ? [playback.startSeconds] : []))
  const passes = bounds.map((edges, i) => {
    const bound = { ...edges, nextStartSeconds: bounds[i + 1]?.startSeconds ?? nextSegment }
    const pass = i + 1
    if (!asr.apple.length) {
      let coveredThrough = bound.startSeconds
      for (const window of asr.coverage) {
        if (window.startSeconds <= coveredThrough + epsilon) coveredThrough = Math.max(coveredThrough, window.endSeconds)
      }
      if (coveredThrough < bound.endSeconds - epsilon) reasons.add('word-level ASR unavailable')
    }
    gaps?.push(...gapCandidates(source, sentenceStarts, bound, asr)
      .map(candidate => ({ materialId, segment: segmentId, pass, ...candidate })))
    return matchPass(source, sentences, sentenceStarts, bound, words, reasons, pass, clip)
  })
  if (borrow) {
    const quiet = new Set()
    borrowSentenceTimes(passes, [asr.apple, asr.whisper].filter(list => list.length && list !== words).map(list =>
      bounds.map((bound, i) => matchPass(source, sentences, sentenceStarts, bound, list, quiet, i + 1))),
    sentences, [words, asr.apple, asr.whisper])
  }
  if (reach) reachUnheardWords(passes, [words, asr.whisper, asr.apple])
  passes.forEach((item, i) => finishPass(item, reasons, i + 1))
  const closing = passes.at(-1)?.timings.at(-1)
  const shortEnd = closing?.end
  if (closing?.start != null) closing.end = heardToTheEnd(closing.end, group?.boundaryJudgment?.end?.words?.at(-1), source.at(-1), bounds.at(-1))
  if (passes.length === 2 && passes[1].timings[0]?.start < passes[0].timings.at(-1)?.end) {
    reasons.add('pass 2 starts before pass 1 ends')
  }
  // Both readings take about as long. Where they do not beside a clipped word, someone looks first.
  for (const [side, index] of [['head', 0], ['tail', sentences.length - 1]]) {
    if (passes.every(({ clipped }) => clipped[side] === undefined)) continue
    passes.forEach(({ matched }, i) => {
      const word = matched.at(side === 'head' ? 0 : -1), seconds = word ? word.endSeconds - word.startSeconds : 0
      if (seconds > CLIPPED_WORD_SECONDS + epsilon) reasons.add(`pass ${i + 1}, sentence ${index + 1}: ${CLIPPED}, "${word.token}" still lasts ${seconds.toFixed(2)} s`)
    })
    if (passes.length !== 2) continue
    const [one, two] = besideClipped(passes, side, sentences.at(index).tokens.length, index)
    if (one !== null && two !== null && Math.abs(one - two) > CLIPPED_READINGS_APART_SECONDS + epsilon) {
      reasons.add(`sentence ${index + 1}: ${CLIPPED}, the readings last ${one.toFixed(2)} and ${two.toFixed(2)} s`)
    }
  }
  for (const { timings } of passes) for (const [index, timing] of timings.entries()) {
    if (timing.start === null) continue
    timing.start = Number(timing.start.toFixed(2))
    timing.end = Number(timing.end.toFixed(2))
    if (timing.start >= timing.end || timing.start < timings[index - 1]?.end) {
      reasons.add('invalid sentence range at centisecond precision')
    }
  }
  return { materialId, segment: segmentId, passCount, degraded: reasons.size > 0, reasons: [...reasons],
    passes: passes.map(({ matchRate, clipped }, i) => ({ ...bounds[i], matchRate, ...(Object.keys(clipped).length ? { clippedSeconds: clipped } : {}),
      ...(i === passes.length - 1 && closing?.end > shortEnd ? { shortEndSeconds: Number(shortEnd.toFixed(2)) } : {}) })),
    sentences: sentences.map(({ tokens, wordCount, ...sentence }, i) => ({ ...sentence,
      passes: passes.map(({ timings }) => {
        delete timings[i].unheard
        const { interpolated, ...timing } = timings[i]
        if (reasons.size) return { ...timing, start: null, end: null, ...(interpolated || timing.start === null ? { lost: true } : {}) }
        return timings[i]
      }) })) }
}

// A sentence with an evenly split time: neither recognition matched it, in either reading.
const isGuessed = ({ passes }) => passes.some(pass => pass.interpolated)

const digestTimes = ({ sentences }) => JSON.stringify(sentences.map(({ passes }) => passes.map(({ start, end }) => [start, end])))
// Papers sealed on an older alignment keep the times they have: each pass names the one before it as `former`
// (sentencesFollowAlignment in analyzeListening.mjs), oldest last. `edges`: only first and last words moved since `former`.
function supersede(now, older) {
  if (now.passes.length !== older.passes.length) return older
  const behind = ({ former, ...pass }, last) => ({ ...pass, former: former ? behind(former, last) : last })
  return { ...now, passes: now.passes.map((pass, n) => behind(pass,
    { ...older.passes[n], times: older.sentences.map(({ passes }) => [passes[n].start, passes[n].end]) })) }
}

export function alignListeningSentences({ document, review, apple, whisper = [], collectGaps = false, clip = false, pause = false }) {
  const asr = readAsr(apple, whisper)
  const instructions = document.sourcePresentation?.instructions ?? document.sourceInstructions
  const candidates = collectGaps ? [] : null
  const segments = listeningSentenceTargets(document).map(target => {
    const time = (gaps, options) => {
      const how = { ...options, clip, pause }
      const mixed = alignMaterial(target, review, instructions, asr, gaps, asr.hybrid, how)
      if (!mixed.degraded || !asr.apple.length || !asr.whisper.length) return mixed
      const fallback = alignMaterial(target, review, instructions, asr, null, asr.apple, how)
      if (!fallback.degraded) return fallback
      // Listed on the reading that would have done, not only on the mixed one.
      const listed = fallback.reasons.filter(reason => reason.includes(CLIPPED) && !mixed.reasons.includes(reason))
      return listed.length ? { ...mixed, reasons: [...mixed.reasons, ...listed] } : mixed
    }
    const timed = borrow => {
      const reached = time(null, { borrow, reach: true })
      return found => reached.degraded || digestTimes(reached) === digestTimes(found) ? found
        : supersede({ ...reached, passes: reached.passes.map(pass => ({ ...pass, edges: true })) }, found)
    }
    const former = time(candidates, {})
    if (!former.degraded && !former.sentences.some(isGuessed)) return timed(false)(former)
    const borrowed = time(null, { borrow: true })
    if (borrowed.degraded) return former
    if (former.degraded) return timed(true)(borrowed)
    if (borrowed.passes.length !== former.passes.length || !borrowed.sentences.some(({ passes }) => passes.some(({ from }) => from))) return timed(false)(former)
    return timed(true)(supersede(borrowed, former))
  })
  return { segments, candidates: candidates ?? [] }
}

export function alignReviewedListeningSentences(document, review, readWindow) {
  const windows = review?.evidence?.filter(({ kind }) => kind === 'asr_window') ?? []
  // Cloud imports (BUB-541) record Parakeet TDT instead of Apple Speech: the same role, word runs with token-duration times.
  const apple = windows.find(({ settings }) => /apple/iu.test(settings?.engine))
    ?? windows.find(({ settings }) => /parakeet/iu.test(settings?.engine))
  const whisper = windows.filter(({ settings }) => /whisper/iu.test(settings?.engine))
  const read = { document, review, apple: apple ? readWindow(apple.path) : null, whisper: whisper.map(({ path }) => readWindow(path)) }
  const found = alignListeningSentences(read).segments.map(segment => {
    const clip = (segment.degraded || segment.sentences.some(isGuessed)) && clipRecognition(review, whisper, segment.segment)
    if (!clip) return segment
    const again = alignListeningSentences({ document, review, apple: null, whisper: [readWindow(clip.path)] }).segments
      .find(item => item.segment === segment.segment)
    if (again.degraded || again.sentences.some(isGuessed)) return segment
    if (segment.degraded) return again
    return supersede(again, segment)
  })
  // Last, and only for what has no times at all, so no time already sealed moves.
  if (!found.some(({ degraded }) => degraded)) return found
  const clipped = alignListeningSentences({ ...read, clip: true }).segments
  const settled = found.map((segment, i) => {
    if (!segment.degraded) return segment
    if (!clipped[i].degraded) return clipped[i].passes.some(pass => pass.clippedSeconds) ? clipped[i] : segment
    const listed = clipped[i].reasons.filter(reason => reason.includes(CLIPPED))
    return listed.length ? { ...segment, reasons: [...segment.reasons, ...listed] } : segment
  })
  const seamless = ({ degraded, reasons }) => degraded && reasons.includes(NO_BOUNDS)
  if (!settled.some(seamless)) return settled
  const paused = alignListeningSentences({ ...read, pause: true }).segments
  return settled.map((segment, i) => seamless(segment) && !paused[i].degraded ? paused[i] : segment)
}

// The segments whose first or last word was cut to the clip's edge, and by how many seconds each reading's word was over.
export const clippedWords = segments => segments.flatMap(({ segment, passes }) =>
  passes.flatMap(({ clippedSeconds }, i) => clippedSeconds ? [{ segment, pass: i + 1, ...clippedSeconds }] : []))

// A segment the whole-paper recognition failed on may cite one recognition of just its own clip. Pooled with the
// windows around it, that one is dropped as an overlap; read alone, it gives the times they could not.
const CLIP_MARGIN_SECONDS = 3
function clipRecognition(review, whisper, segmentId) {
  const { playback, occurrences = [] } = review.groups.find(group => group.segmentId === segmentId) ?? {}
  const cited = new Set(occurrences.flatMap(({ evidencePaths }) => evidencePaths))
  const clip = playback && cited.size === 1 ? whisper.find(({ path }) => cited.has(path)) : null
  return clip && clip.window.startSeconds <= playback.startSeconds && clip.window.endSeconds >= playback.endSeconds
    && playback.startSeconds - clip.window.startSeconds <= CLIP_MARGIN_SECONDS
    && clip.window.endSeconds - playback.endSeconds <= CLIP_MARGIN_SECONDS ? clip : null
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [sourcePath, reviewPath, applePath, output, ...windowPaths] = process.argv.slice(2)
  if (!output) throw new Error('Usage: listening-sentence-align.mjs SOURCE REVIEW APPLE OUTPUT [WHISPER_WINDOW ...]')
  const { segments, candidates } = alignListeningSentences({ document: readJson(sourcePath), review: readJson(reviewPath),
    apple: readJson(applePath), whisper: windowPaths.map(readJson), collectGaps: true })
  mkdirSync(output, { recursive: true })
  writeFileSync(join(output, 'sentences.json'), `${JSON.stringify(segments, null, 2)}\n`)
  writeFileSync(join(output, 'gap-candidates.json'), `${JSON.stringify(candidates, null, 2)}\n`)
}
