#!/usr/bin/env node
// Old papers: give a published listening transcript W:/M: speaker labels from the recording
// (Owner 2026-12-10「做」: try 2–3 published papers first, soft-publish, report).
//   node scripts/import-pipeline/backfill-listening-speakers.mjs <sealed-dir> --out <dir>
// Reads one hydrated sealed revision, writes <out>/speaker-edits.json (spelling-review
// listeningEdits of scope "speaker") and <out>/analysis-listening.json (the listening lecture with
// the same speakers), for repair-listening-transcript.mjs --dry-run --edits … --analysis ….
// Only labels change: what is said stays byte for byte (the admission rule checks this too).
//
// Decision per material: each of the two numbered speakers (Speaker 1, Speaker 2) gets the median
// of its sentences' median pitch (YIN, lib-listening-speakers). The lower one must be under 165 Hz,
// the higher one at or above it, at least 40 Hz apart, and at least 60 % of each speaker's sentences
// on its own side of the midpoint; then lower = M, higher = W. Anything else (same-sex pair, mixed
// readings, monologue, labels already W/M) stays as it is and is listed under kept with the reason.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { LISTENING_STAGED_ANALYSIS_FILE_NAME } from '../../server/paper-import-ai/analyzeListening.mjs'
import { LISTENING_REVIEW_FILE } from '../../server/paper-import/listeningReview.mjs'
import { LISTENING_SPEAKERS, medianPitchHz } from './lib-listening-speakers.mjs'
import { alignReviewedListeningSentences } from './listening-sentence-align.mjs'

export const SPEAKER_BACKFILL = Object.freeze({ splitHz: 165, minGapHz: 40, agreement: 0.6, maleBelowHz: 150, femaleAboveHz: 180 })
const NUMBERED = /^Speaker (\d+): /gmu
const median = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return !sorted.length ? null : sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

// pitches: { 'Speaker 1': [Hz|null, …], … } → { mapping: { 'Speaker 1': 'M', … } } or { reason }.
export function decideSpeakers(pitches) {
  const { splitHz, minGapHz, agreement } = SPEAKER_BACKFILL
  const names = Object.keys(pitches)
  if (names.length !== 2 || !names.every(name => /^Speaker \d+$/u.test(name))) return { reason: '不是两位编号说话人的对话' }
  const measured = names.map(name => ({ name, values: pitches[name].filter(Number.isFinite) }))
    .map(item => ({ ...item, hz: median(item.values) }))
  const missing = measured.find(item => item.hz === null)
  if (missing) return { reason: `${missing.name} 没有可测的音高` }
  const [low, high] = measured.sort((a, b) => a.hz - b.hz)
  const shown = `${low.name} ${Math.round(low.hz)} Hz、${high.name} ${Math.round(high.hz)} Hz`
  if (!(low.hz < splitHz && high.hz >= splitHz && high.hz - low.hz >= minGapHz)) return { reason: `两人音高分不开（${shown}）` }
  const middle = (low.hz + high.hz) / 2
  const share = (item, side) => item.values.filter(value => side(value)).length / item.values.length
  if (share(low, value => value < middle) < agreement || share(high, value => value >= middle) < agreement) {
    return { reason: `有的句子音高落在对方一侧（${shown}）` }
  }
  return { mapping: { [low.name]: 'M', [high.name]: 'W' } }
}

export const relabel = (text, mapping) => text.replace(NUMBERED, (_, n) => `${mapping[`Speaker ${n}`]}: `)

// Every line must already start with a numbered label; each gets the given W/M in order.
export function relabelLines(text, lines) {
  const rows = text.split('\n')
  const numbered = rows.every(row => /^Speaker \d+: /u.test(row))
  if (rows.length !== lines.length || (!numbered && rows.some(row => /^(?:Speaker \d+|[A-Z][A-Za-z]*): /u.test(row)))) return null
  return rows.map((row, index) => `${lines[index]}: ${row.replace(/^Speaker \d+: /u, '')}`).join('\n')
}

// A transcript printed without any labels: one label per sentence from its own pitch (M under
// 150 Hz, W over 180 Hz). Lines already break at turns: every sentence of a line must agree and
// every line must have one clear reading. One unbroken paragraph: an unclear sentence joins the
// turn before it, and a new label starts a new line. Over 30 % unclear, a single voice, or a
// sentence that does not sit on the text: kept for a person.
// given: the Agent's labels, one per sentence, used instead of the pitch readings.
export function labelUnmarked(text, sentences, given = null) {
  const { maleBelowHz, femaleAboveHz } = SPEAKER_BACKFILL
  const reading = hz => !Number.isFinite(hz) ? null : hz < maleBelowHz ? 'M' : hz > femaleAboveHz ? 'W' : null
  if (given && given.length !== sentences.length) return { reason: '指定的逐句说话人和句数对不上' }
  const labels = given ?? sentences.map(sentence => reading(sentence.hz))
  if (new Set(labels.filter(Boolean)).size !== 2) return { reason: '只听出一种声音（独白或同性对话）' }
  if (labels.filter(label => !label).length > 0.3 * labels.length) return { reason: '超过三成句子音高不清楚' }
  if (sentences.some(sentence => text.slice(sentence.utf16Start, sentence.utf16End) !== sentence.text)) {
    return { reason: '逐句时标和原文对不上' }
  }
  const rows = text.split('\n')
  if (rows.length > 1 && !given) {
    const starts = rows.map((_, index) => rows.slice(0, index).reduce((sum, row) => sum + row.length + 1, 0))
    const rowOf = sentence => starts.findLastIndex(start => start <= sentence.utf16Start)
    const lines = rows.map((_, row) => [...new Set(sentences.map((sentence, index) => rowOf(sentence) === row ? labels[index] : null)
      .filter(Boolean))])
    if (lines.some(found => found.length !== 1)) return { reason: '有的行音高男女都有或听不清，要人看' }
    const after = relabelLines(text, lines.map(([label]) => label))
    return after ? { after, labels: sentences.map(sentence => lines[rowOf(sentence)][0]) } : { reason: '原文行和说话人对不上' }
  }
  const filled = labels.map((label, index) => label ?? labels.slice(0, index).reverse().find(Boolean) ?? labels.find(Boolean))
  let after = `${filled[0]}: `
  let end = 0
  for (const [index, sentence] of sentences.entries()) {
    const gap = text.slice(end, sentence.utf16Start)
    if (index && filled[index] !== filled[index - 1]) {
      if (!/^\s+$/u.test(gap)) return { reason: '换人处不在两句之间的空白上' }
      after += `\n${filled[index]}: `
    } else after += !index ? gap.trimStart() : gap.includes('\n') ? ' ' : gap
    after += sentence.text
    end = sentence.utf16End
  }
  if (text.slice(end).trim()) return { reason: '原文末尾有句子没对上时标' }
  return { after, labels: filled }
}

// The label of the line the sentence sits on, by its offset in the text before labelling.
const lineSpeaker = (before, after, utf16Start) => Number.isInteger(utf16Start)
  ? after.split('\n')[before.slice(0, utf16Start).split('\n').length - 1]?.slice(0, 1) ?? null : null

function playbackSamples(file) {
  const bytes = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-ac', '1',
    '-ar', String(LISTENING_SPEAKERS.sampleRate), '-f', 's16le', '-'], { maxBuffer: 1 << 30 })
  const samples = new Float32Array(bytes.length >> 1)
  for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(2 * i) / 32768
  return samples
}

// assigned: { segmentId: { lines: ['W', 'M', …], reason } } — the Agent's call, line by line, from
// the dialogue itself (names, "this is Kathy") and the per-sentence pitch, for a material the rule
// above does not decide (or whose printed labels are wrong); recorded in the edit's reason.
export function planSpeakerBackfill(sealed, assigned = {}) {
  const readJson = file => JSON.parse(readFileSync(path.join(sealed, file), 'utf8'))
  const { materialization } = loadNck1ReviewSource(sealed)
  const review = readJson(LISTENING_REVIEW_FILE)
  const aligned = alignReviewedListeningSentences(materialization, review, readJson)
  const samples = playbackSamples(path.join(sealed, 'materialization/listening-audio/playback.mp3'))
  const analysis = readJson(LISTENING_STAGED_ANALYSIS_FILE_NAME)
  const evidenceBySha = new Map((review.evidence ?? []).map(file => [file.path, file]))
  const edits = []
  const kept = []
  for (const { segmentId, text } of materialization.listening.transcript) {
    const segment = aligned.find(item => item.segment === segmentId)
    const group = review.groups.find(item => item.segmentId === segmentId && item.decision === 'usable')
    if (!segment || segment.degraded || !group) { kept.push({ segmentId, reason: '没有可用的逐句时标' }); continue }
    const pitches = {}
    for (const sentence of segment.sentences) {
      const pass = sentence.passes?.[0]
      ;(pitches[sentence.speaker ?? '无标签'] ??= []).push(pass ? medianPitchHz(samples, pass.start, pass.end) : null)
    }
    const unmarked = segment.sentences.every(sentence => !sentence.speaker)
    const measured = segment.sentences.map(sentence => ({ text: sentence.en, utf16Start: sentence.utf16Start,
      utf16End: sentence.utf16End, hz: sentence.passes?.[0] ? medianPitchHz(samples, sentence.passes[0].start, sentence.passes[0].end) : null }))
    const decided = assigned[segmentId]?.sentences
      ? { ...labelUnmarked(text, measured, assigned[segmentId].sentences), agent: assigned[segmentId].reason }
      : assigned[segmentId] ?? (unmarked ? labelUnmarked(text, measured) : decideSpeakers(pitches))
    if (decided.after === undefined && unmarked && !decided.lines) {
      kept.push({ segmentId, reason: decided.reason, pitches: measured.map(item => item.hz && Math.round(item.hz)) }); continue
    }
    if (!decided.mapping && !decided.lines && decided.after === undefined) { kept.push({ segmentId, reason: decided.reason, pitches: roundAll(pitches) }); continue }
    const occurrence = group.occurrences[0]
    const evidence = occurrence.evidencePaths.map(file => evidenceBySha.get(file))
      .find(file => file?.kind === 'asr_window' && file.window.startSeconds <= occurrence.startSeconds
        && occurrence.endSeconds <= file.window.endSeconds)
    if (!evidence) { kept.push({ segmentId, reason: '这一遍没有覆盖它的 ASR 证据' }); continue }
    const after = decided.after ?? (decided.lines ? relabelLines(text, decided.lines) : relabel(text, decided.mapping))
    if (after === null) { kept.push({ segmentId, reason: '指定的逐行说话人和原文行数对不上' }); continue }
    edits.push({ segmentId, start: 0, before: text, after, audioSha256: review.subject.playbackAudioSha256,
      occurrence: { startSeconds: occurrence.startSeconds, endSeconds: occurrence.endSeconds },
      startSeconds: occurrence.startSeconds, endSeconds: occurrence.endSeconds,
      evidence: { path: evidence.path, sha256: evidence.sha256 }, scope: 'speaker',
      reason: decided.agent ? `原文没有说话人标签，按对话内容逐句定男女并在换人处换行（${decided.agent}）。`
        : decided.after !== undefined ? '原文没有说话人标签，按逐句音高标男女并在换人处换行。'
        : decided.lines ? `按对话内容和逐句音高逐行定说话人（${decided.reason}）：${decided.lines.join(' ')}。`
        : `按录音音高标说话人：${Object.entries(decided.mapping).map(([name, label]) => `${name}→${label}`).join('，')}。` })
    const material = analysis.materials?.[segmentId]
    if (material) {
      // Same sentences, new speaker names; offsets are left out so the repair re-anchors them.
      material.transcript = after
      material.sentences = material.sentences?.map(({ utf16Start: _s, utf16End: _e, passes: _p, ...sentence }) =>
        ({ ...sentence, speaker: decided.labels ? decided.labels[segment.sentences.findIndex(item => item.id === sentence.id)] ?? null
          : decided.lines ? lineSpeaker(text, after, segment.sentences.find(item => item.id === sentence.id)?.utf16Start) : decided.mapping[sentence.speaker] ?? sentence.speaker }))
    }
  }
  return { edits, kept, analysis }
}

const roundAll = pitches => Object.fromEntries(Object.entries(pitches).map(([name, values]) =>
  [name, values.map(value => value && Math.round(value))]))

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' }, assign: { type: 'string' } } })
  if (positionals.length !== 1 || !values.out) {
    throw new Error('用法：backfill-listening-speakers.mjs <sealed-dir> --out <dir> [--assign assign.json]')
  }
  // assign.json: { "listening-text-7": { "lines": ["W", "M", …], "reason": "…" } }; for a transcript
  // printed as one paragraph, "sentences" gives one label per sentence instead of "lines".
  const assigned = values.assign ? JSON.parse(readFileSync(values.assign, 'utf8')) : {}
  for (const [segmentId, { lines, sentences, reason }] of Object.entries(assigned)) {
    const labels = lines ?? sentences
    if (!Array.isArray(labels) || new Set(labels).size !== 2 || !labels.every(label => ['M', 'W'].includes(label))
      || typeof reason !== 'string' || !reason.trim()) throw new Error(`指定说话人不完整：${segmentId}`)
  }
  const { edits, kept, analysis } = planSpeakerBackfill(path.resolve(positionals[0]), assigned)
  mkdirSync(values.out, { recursive: true })
  writeFileSync(path.join(values.out, 'speaker-edits.json'), `${JSON.stringify({ listeningEdits: edits }, null, 2)}\n`)
  writeFileSync(path.join(values.out, LISTENING_STAGED_ANALYSIS_FILE_NAME), `${JSON.stringify(analysis, null, 2)}\n`)
  console.log(JSON.stringify({ labelled: edits.map(edit => ({ segmentId: edit.segmentId, reason: edit.reason })), kept }, null, 2))
}

if (import.meta.main) main().catch(error => { console.error(error.message); process.exitCode = 1 })
