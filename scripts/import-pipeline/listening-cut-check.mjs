#!/usr/bin/env node
// Deterministic health check for final listening cuts (rule R6 in docs/import/rules.md).
// It reads only the installed review, its retained ASR windows and measured silence, so the
// same inputs always give the same findings, whoever produced the cut (v8 rule or agent).
// Report-only for now: it never changes a cut and never blocks a step. Findings tell the
// agent which edges to judge again; the calibration run decides whether it becomes a gate.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { measureListeningSilence } from './listening-segment.mjs'

export const LISTENING_CUT_CHECK_VERSION = 'listening-cut-check-v1'
export const LISTENING_CUT_CHECK = Object.freeze({
  // R6: an end sits 0.15–0.3 s after the last word's decay.
  minimumTailSeconds: 0.15,
  // ASR run edges are not sample-exact; ignore overlaps smaller than this.
  wordOverlapToleranceSeconds: 0.02,
  // How far inside the clip an announcement ("Text 3") is looked for.
  cueWindowSeconds: 1.5,
})

const NUMBER_WORDS = new Set(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'])
const token = text => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const isNumber = text => /^\d{1,2}$/u.test(token(text)) || NUMBER_WORDS.has(token(text))

// Same placement as the Review reader: run times are relative to the descriptor window.
export function asrRunsFromRecord(record, window) {
  const runs = []
  for (const segment of record?.result?.segments || record?.segments || []) {
    for (const run of segment.runs || segment.words || []) {
      const text = run.word ?? run.text
      const startSeconds = window.startSeconds + Number(run.start ?? run.startSeconds)
      const endSeconds = window.startSeconds + Number(run.end ?? run.endSeconds)
      if (!token(text) || !Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)) continue
      if (startSeconds < window.startSeconds || endSeconds < startSeconds || endSeconds > window.endSeconds + 0.5) continue
      runs.push({ text: String(text).trim(), startSeconds, endSeconds })
    }
  }
  return runs.sort((a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds)
}

function edgesOf(group) {
  const edges = []
  const add = (occurrence, side, seconds) => {
    if (!Number.isFinite(seconds)) return
    if (edges.some(edge => edge.side === side && Math.abs(edge.seconds - seconds) < 1e-9)) return
    edges.push({ occurrence, side, seconds })
  }
  for (const [index, occurrence] of (group.occurrences || []).entries()) {
    add(index + 1, 'start', occurrence.startSeconds)
    add(index + 1, 'end', occurrence.endSeconds)
  }
  add('group', 'start', group.playback?.startSeconds)
  add('group', 'end', group.playback?.endSeconds)
  return edges
}

// asr: [{ path, runs }], pauses: [{ startSeconds, endSeconds }] from silencedetect.
export function checkListeningCuts({ review, asr, pauses, durationSeconds = review.subject?.durationSeconds }) {
  const { minimumTailSeconds: tail, wordOverlapToleranceSeconds: tol, cueWindowSeconds: cue } = LISTENING_CUT_CHECK
  const findings = []
  let checkedEdges = 0
  for (const group of review.groups || []) {
    if (group.decision !== 'usable') continue
    for (const edge of edgesOf(group)) {
      checkedEdges += 1
      const at = edge.seconds
      const found = (code, detail, evidence = []) => findings.push({
        segmentId: group.segmentId, questionNumbers: group.questionNumbers, occurrence: edge.occurrence,
        side: edge.side, seconds: at, code, detail, evidence })
      const clipped = asr.flatMap(({ path: evidencePath, runs }) => runs
        .filter(run => run.endSeconds > run.startSeconds
          && run.startSeconds < at - tol && run.endSeconds > at + tol)
        .map(run => ({ evidencePath, ...run })))
      // The recording's own start and end need no surrounding silence.
      const atFileEdge = at <= tol || (Number.isFinite(durationSeconds) && at >= durationSeconds - tol)
      const inSilence = atFileEdge || pauses.some(pause => pause.startSeconds <= at && at <= pause.endSeconds)
      // An ASR run often stretches into the following or preceding silence. When the cut is inside
      // measured silence, a straddling run is an engine timing note, not proof of a clipped word.
      if (clipped.length && inSilence) {
        found('CUT_ENGINE_EDGE_IN_SILENCE', `cut at ${at.toFixed(2)} s is inside measured silence, but an engine stretches a word across it`, clipped)
      } else if (clipped.length) found('CUT_CLIPS_WORD', `cut at ${at.toFixed(2)} s falls inside a recognized word`, clipped)
      if (!inSilence) found('CUT_OUTSIDE_SILENCE', `cut at ${at.toFixed(2)} s is not inside measured silence`)
      const cues = asr.flatMap(({ path: evidencePath, runs }) => runs.flatMap((run, i) => {
        const inside = edge.side === 'start'
          ? run.startSeconds >= at - tol && run.startSeconds < at + cue
          : run.startSeconds > at - cue && run.startSeconds <= at + tol
        const next = runs[i + 1]
        return inside && token(run.text) === 'text' && next && isNumber(next.text)
          && next.startSeconds - run.endSeconds <= 1
          ? [{ evidencePath, text: `${run.text} ${next.text}`, startSeconds: run.startSeconds, endSeconds: next.endSeconds }] : []
      }))
      if (cues.length) found('CUT_INCLUDES_CUE', `an announcement lies inside the clip near ${at.toFixed(2)} s`, cues)
      if (edge.side === 'end' && !clipped.length) {
        const tight = asr.flatMap(({ path: evidencePath, runs }) => {
          const last = runs.filter(run => run.startSeconds < at && run.endSeconds <= at + tol).at(-1)
          return last && at - last.endSeconds < tail ? [{ evidencePath, ...last }] : []
        })
        if (tight.length) found('CUT_TIGHT_TAIL',
          `less than ${tail} s between the last recognized word and the cut at ${at.toFixed(2)} s`, tight)
      }
    }
  }
  return { schemaVersion: LISTENING_CUT_CHECK_VERSION, rule: LISTENING_CUT_CHECK, checkedEdges, findings }
}

// Loads the installed review of one paper directory and checks it.
export function checkPaperListeningCuts(paperDir, { measure = measureListeningSilence } = {}) {
  const reviewFile = path.join(paperDir, 'listening-review-v1.json')
  if (!existsSync(reviewFile)) return null
  const review = JSON.parse(readFileSync(reviewFile, 'utf8'))
  const asr = []
  let pauses = null
  for (const file of review.evidence || []) {
    const full = path.join(paperDir, file.path)
    if (!existsSync(full)) continue
    const record = JSON.parse(readFileSync(full, 'utf8'))
    if (file.kind === 'asr_window' && file.window) asr.push({ path: file.path, runs: asrRunsFromRecord(record, file.window) })
    else if (!pauses && record?.status === 0 && Array.isArray(record.pauses)) pauses = record.pauses
  }
  if (!pauses) {
    const playback = path.join(paperDir, 'materialization/listening-audio/playback.mp3')
    const measured = measure(playback, review.subject?.durationSeconds)
    if (measured.status !== 0) throw new Error(`LISTENING_CUT_CHECK_SILENCE_FAILED: ${measured.error || measured.status}`)
    pauses = measured.pauses
  }
  return { paperId: path.basename(paperDir), ...checkListeningCuts({ review, asr, pauses }) }
}

export function formatListeningCutFindings(result) {
  if (!result?.findings.length) return `听力切点体检：${result?.checkedEdges ?? 0} 个切点未发现问题`
  // Notes keep the engine detail, but do not ask for a re-judgment.
  const notes = new Set(['CUT_ENGINE_EDGE_IN_SILENCE'])
  const actionable = result.findings.filter(item => !notes.has(item.code))
  const lines = result.findings.map(item =>
    `- ${item.segmentId}（第 ${item.questionNumbers?.join('、') ?? '?'} 题）第 ${item.occurrence} 遍 ${item.side === 'start' ? '起点' : '尾点'} `
    + `${item.seconds.toFixed(2)} 秒：${item.code}`)
  return [`听力切点体检：${result.checkedEdges} 个切点中 ${actionable.length} 处需按 R6 复核，${result.findings.length - actionable.length} 条引擎时标提示`, ...lines].join('\n')
}

if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const [paperId] = process.argv.slice(2)
  const option = name => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
  if (!/^paper-[a-z0-9-]+$/u.test(paperId || '')) {
    console.error('用法：node scripts/import-pipeline/listening-cut-check.mjs <paperId> [--paper-dir <dir>] [--output <file>]')
    process.exit(1)
  }
  const paperDir = option('--paper-dir')
    ?? path.join(path.dirname(fileURLToPath(import.meta.url)), 'papers', paperId)
  const result = checkPaperListeningCuts(paperDir)
  if (!result) { console.log(`${paperId}: 没有已安装的听力审查，跳过`); process.exit(0) }
  if (option('--output')) writeFileSync(option('--output'), `${JSON.stringify(result, null, 2)}\n`)
  console.log(formatListeningCutFindings(result))
}
