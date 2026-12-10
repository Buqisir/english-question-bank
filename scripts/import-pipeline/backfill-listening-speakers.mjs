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

export const SPEAKER_BACKFILL = Object.freeze({ splitHz: 165, minGapHz: 40, agreement: 0.6 })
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
  if (rows.length !== lines.length || !rows.every(row => /^Speaker \d+: /u.test(row))) return null
  return rows.map((row, index) => row.replace(/^Speaker \d+: /u, `${lines[index]}: `)).join('\n')
}

const lineSpeaker = (text, sentence) => text.split('\n').find(row => row.includes(sentence))?.slice(0, 1) ?? null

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
    const decided = assigned[segmentId] ?? decideSpeakers(pitches)
    if (!decided.mapping && !decided.lines) { kept.push({ segmentId, reason: decided.reason, pitches: roundAll(pitches) }); continue }
    const occurrence = group.occurrences[0]
    const evidence = occurrence.evidencePaths.map(file => evidenceBySha.get(file))
      .find(file => file?.kind === 'asr_window' && file.window.startSeconds <= occurrence.startSeconds
        && occurrence.endSeconds <= file.window.endSeconds)
    if (!evidence) { kept.push({ segmentId, reason: '这一遍没有覆盖它的 ASR 证据' }); continue }
    const after = decided.lines ? relabelLines(text, decided.lines) : relabel(text, decided.mapping)
    if (after === null) { kept.push({ segmentId, reason: '指定的逐行说话人和原文行数对不上' }); continue }
    edits.push({ segmentId, start: 0, before: text, after, audioSha256: review.subject.playbackAudioSha256,
      occurrence: { startSeconds: occurrence.startSeconds, endSeconds: occurrence.endSeconds },
      startSeconds: occurrence.startSeconds, endSeconds: occurrence.endSeconds,
      evidence: { path: evidence.path, sha256: evidence.sha256 }, scope: 'speaker',
      reason: decided.lines ? `按对话内容和逐句音高逐行定说话人（${decided.reason}）：${decided.lines.join(' ')}。`
        : `按录音音高标说话人：${Object.entries(decided.mapping).map(([name, label]) => `${name}→${label}`).join('，')}。` })
    const material = analysis.materials?.[segmentId]
    if (material) {
      // Same sentences, new speaker names; offsets are left out so the repair re-anchors them.
      material.transcript = after
      material.sentences = material.sentences?.map(({ utf16Start: _s, utf16End: _e, passes: _p, ...sentence }) =>
        ({ ...sentence, speaker: decided.lines ? lineSpeaker(after, sentence.en) : decided.mapping[sentence.speaker] ?? sentence.speaker }))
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
  // assign.json: { "listening-text-7": { "lines": ["W", "M", …], "reason": "…" } }
  const assigned = values.assign ? JSON.parse(readFileSync(values.assign, 'utf8')) : {}
  for (const [segmentId, { lines, reason }] of Object.entries(assigned)) {
    if (!Array.isArray(lines) || new Set(lines).size !== 2 || !lines.every(label => ['M', 'W'].includes(label))
      || typeof reason !== 'string' || !reason.trim()) throw new Error(`指定说话人不完整：${segmentId}`)
  }
  const { edits, kept, analysis } = planSpeakerBackfill(path.resolve(positionals[0]), assigned)
  mkdirSync(values.out, { recursive: true })
  writeFileSync(path.join(values.out, 'speaker-edits.json'), `${JSON.stringify({ listeningEdits: edits }, null, 2)}\n`)
  writeFileSync(path.join(values.out, LISTENING_STAGED_ANALYSIS_FILE_NAME), `${JSON.stringify(analysis, null, 2)}\n`)
  console.log(JSON.stringify({ labelled: edits.map(edit => ({ segmentId: edit.segmentId, reason: edit.reason })), kept }, null, 2))
}

if (import.meta.main) main().catch(error => { console.error(error.message); process.exitCode = 1 })
