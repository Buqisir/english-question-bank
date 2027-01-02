// Listening single-segment edge gate for import (thread 「完善导题检查拦住排版问题」, 2026-12-10).
// The same L1–L3 rules the online walk-through runs (shared/paper-qa/listeningEdges.mjs), on the
// import's own final cuts (listening-review-v1.json usable groups) before submit:
//   L1 something before the first transcript word (cue-tone residue, Chinese prompt, other words)
//   L2 first words missing / start inside a word
//   L3 last words clipped / not found
// Each cut gets a head clip (1 s before the start, 9 s long) and a tail clip (4 s before the end,
// 5 s long), transcribed by both pinned engines (transcribe-listening-clips.py), exactly as the
// walk-through does, so an import that passes here does not fail the walk on the same cut.
//
// finish runs it (minutes of CPU) and caches the result under <fast>/listening-edges/ by a key over
// the playback bytes, the cuts and the spoken transcript; paperQaCheck only reads that cache, and a
// stale or missing result is itself a blocking issue (re-run finish).
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { LISTENING_EDGE, LISTENING_EDGE_RULES_VERSION, judgeListeningEdges, measureHeadSpill,
  quietCuts, transcriptSentences } from '../../shared/paper-qa/listeningEdges.mjs'
import { LISTENING_RULE_EVIDENCE_VERSION } from '../../shared/paper-canonical/listeningRuleEvidence.mjs'
import { soundAfterVoice, soundBeforeVoice } from '../../server/listening-edges/rule.mjs'
import { projectListeningSpokenText } from './lib-listening-segment-rule.mjs'

export const LISTENING_EDGE_RESULT = 'listening-edges/result.json'
export const LISTENING_EDGE_ENGINES = Object.freeze([['parakeet', 'parakeet'], ['whisper', 'whisper-turbo']])
const HEAD_SECONDS = 9
const TAIL_SECONDS = 5
const sha256 = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const scriptsDir = import.meta.dirname

function spokenText(group) {
  // Printed vocabulary notes and other non-spoken suffixes are not in the recording.
  try { return projectListeningSpokenText(group).text } catch { return String(group.text ?? '') }
}

// The import's final cuts and what each must contain; null when the paper has no reviewed listening.
export function listeningEdgeSubject(paperDir, materialization) {
  const reviewFile = path.join(paperDir, 'listening-review-v1.json')
  const playback = path.join(paperDir, 'materialization/listening-audio/playback.mp3')
  if (!existsSync(reviewFile) || !existsSync(playback)) return null
  const review = JSON.parse(readFileSync(reviewFile, 'utf8'))
  const groups = new Map((materialization?.listening?.transcript || []).map((group) => [group.segmentId, group]))
  const heard = recognisedStarts(paperDir, review)
  const segments = (review.groups || []).filter((group) => group.decision === 'usable' && group.playback).map((group) => ({
    segmentId: group.segmentId, questionNumbers: [...group.questionNumbers],
    startSeconds: group.playback.startSeconds, endSeconds: group.playback.endSeconds,
    sentences: groups.has(group.segmentId) ? transcriptSentences({ transcript: spokenText(groups.get(group.segmentId)) }) : [],
    ...(heard.has(group.segmentId) && { firstWordSeconds: heard.get(group.segmentId) }),
  }))
  if (!segments.length) return null
  const key = sha256(JSON.stringify({ rules: LISTENING_EDGE_RULES_VERSION, edge: LISTENING_EDGE, scripts: judgingScripts(),
    audio: sha256(readFileSync(playback)), segments }))
  return { key, playback, segments }
}

// Where the segment rule's recognition starts each segment's first word, from the rule evidence the review
// carries. The cut may not start later than that, whatever is heard before it.
function recognisedStarts(paperDir, review) {
  const files = (review.evidence || []).filter(({ kind, path: file }) => kind === 'review_notes' && file.endsWith('.json')).map(({ path: file }) => path.join(paperDir, file))
  return new Map(files.filter((file) => existsSync(file)).flatMap((file) => {
    const rule = JSON.parse(readFileSync(file, 'utf8'))
    if (rule.schemaVersion !== LISTENING_RULE_EVIDENCE_VERSION) return []
    return rule.groups.filter(({ occurrences }) => Number.isFinite(occurrences?.[0]?.startSeconds)).map(({ segmentId, occurrences }) => [segmentId, occurrences[0].startSeconds])
  }))
}

// The judging code itself, not only its version string: a changed threshold re-checks.
const judgingScripts = () => ['transcribe-listening-clips.py', 'transcribe-listening-parakeet.py', 'lib-listening-edge-gate.mjs',
    '../../shared/paper-qa/listeningEdges.mjs', '../../server/listening-edges/rule.mjs'].map((name) => sha256(readFileSync(path.join(scriptsDir, name))))
const rulesDigest = () => sha256(JSON.stringify([LISTENING_EDGE_RULES_VERSION, LISTENING_EDGE, judgingScripts()]))

function wavSamples(file) {
  const bytes = readFileSync(file)
  const offset = bytes.indexOf('data') + 8
  const samples = new Float32Array((bytes.length - offset) >> 1)
  for (let i = 0; i < samples.length; i += 1) samples[i] = bytes.readInt16LE(offset + 2 * i) / 32768
  return samples
}

function defaultTranscribe(python, engine, clips, file) {
  execFileSync(python, [path.join(scriptsDir, 'transcribe-listening-clips.py'), '--engine', engine, clips, file],
    { stdio: ['ignore', 'ignore', 'pipe'], timeout: 30 * 60_000 })
  return JSON.parse(readFileSync(file, 'utf8'))
}

// Something heard after the cut, then a pause, then the first word (BUB-770). `starts`: seconds from the
// cut to the first transcript word, one per engine that found it; without any there is nothing to measure from.
export function intrusionOf({ samples, start, starts, sentences }) {
  if (!samples || !starts.length) return null
  return soundBeforeVoice({ samples, clipStart: Math.max(0, start - LISTENING_EDGE.headLeadSeconds), start,
    said: start + Math.min(...starts), text: sentences[0] })
}

// The recognition may stretch the first word back over the prompt. The cut then has no legal place after the
// sound, and what is played is moved when the paper is opened (server/listening-edges), so what was heard
// before that point is a reminder. The done sheet checks that the online segment really moved.
function playedLater(findings, segment, intrusion) {
  const soundEnds = intrusion && segment.startSeconds + intrusion.seconds
  // Quiet that begins within a tenth of a second of the word leaves the cut no room either.
  if (!intrusion || !(segment.firstWordSeconds >= segment.startSeconds && segment.firstWordSeconds - 0.1 < soundEnds)) return findings
  const inside = (finding) => finding.detail?.intrusion || finding.ruleId === 'L1.cjk-prompt-before-first-word' || finding.ruleId === 'L1.words-before-first-word'
  return findings.map((finding) => inside(finding) ? { ...finding, level: 'candidate', playedFrom: intrusion.start } : finding)
}

// The same after the last word: a pause, then something before the cut end. `ends`: seconds from the cut end to the
// end of the last transcript word, one per engine that found it.
export function trailingOfCut({ samples, end, ends }) {
  if (!samples || !ends.length || Math.max(...ends) >= 0) return null
  return soundAfterVoice({ samples, clipStart: Math.max(0, end - LISTENING_EDGE.tailLeadSeconds), end, said: end + Math.max(...ends) })
}

// Judges one cut from its clips' engine words; `samples` and `tailSamples` are the 16 kHz head and tail clips.
export function judgeSegmentEdges(segment, engineWords, samples, tailSamples = null) {
  const words = Object.fromEntries(Object.entries(engineWords).map(([name, result]) =>
    [name, { head: result[`${segment.segmentId}__head`] || [], tail: result[`${segment.segmentId}__tail`] || [] }]))
  const first = judgeListeningEdges({ sentences: segment.sentences, engines: words, spill: null })
  const starts = Object.values(first.firstStart).filter((value) => value !== null)
  const gap = starts.length ? Math.min(...starts) : LISTENING_EDGE.maxFirstWordSeconds
  const lead = LISTENING_EDGE.headLeadSeconds
  const spill = samples ? measureHeadSpill(samples, 16000, lead, lead + Math.max(0, gap - 0.1)) : null
  const intrusion = intrusionOf({ samples, start: segment.startSeconds, starts, sentences: segment.sentences })
  const trailing = trailingOfCut({ samples: tailSamples, end: segment.endSeconds, ends: Object.values(first.tailEnd).filter((value) => value !== null) })
  const judged = judgeListeningEdges({ sentences: segment.sentences, engines: words, spill, intrusion, trailing, quiet: quietCuts({ head: samples, tail: tailSamples }) })
  return { ...judged, findings: playedLater(judged.findings, segment, intrusion) }
}

// Cached by subject.key; returns { key, findings: [{ segmentId, questionNumbers, startSeconds, endSeconds, ruleId, level, message, detail }] }
// or { key, error } when clipping or an engine failed (the gate then blocks; it never passes silently).
export function runListeningEdgeCheck(subject, { outDir, python, transcribe = defaultTranscribe, now = () => new Date() }) {
  const resultFile = path.join(outDir, 'result.json')
  if (existsSync(resultFile)) {
    const cached = JSON.parse(readFileSync(resultFile, 'utf8'))
    if (cached.key === subject.key && !cached.error) return cached
  }
  let result
  try {
    const clips = path.join(outDir, 'clips')
    rmSync(clips, { recursive: true, force: true })
    mkdirSync(clips, { recursive: true })
    for (const segment of subject.segments) {
      const head = Math.max(0, segment.startSeconds - LISTENING_EDGE.headLeadSeconds)
      const tail = Math.max(0, segment.endSeconds - LISTENING_EDGE.tailLeadSeconds)
      for (const [kind, from, seconds] of [['head', head, HEAD_SECONDS], ['tail', tail, TAIL_SECONDS]]) {
        execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', from.toFixed(3), '-t', String(seconds), '-i', subject.playback,
          '-ac', '1', '-ar', '16000', '-sample_fmt', 's16', path.join(clips, `${segment.segmentId}__${kind}.wav`)])
      }
    }
    const engines = Object.fromEntries(LISTENING_EDGE_ENGINES.map(([name, engine]) =>
      [name, transcribe(python, engine, clips, path.join(outDir, `${name}.json`))]))
    const findings = subject.segments.flatMap((segment) => {
      const { segmentId, questionNumbers, startSeconds, endSeconds } = segment
      if (!segment.sentences.length) {
        return [{ segmentId, questionNumbers, startSeconds, endSeconds, ruleId: 'L3.last-words-not-found', level: 'candidate',
          message: '这段没有原文稿，无法核对开头结尾', detail: null }]
      }
      const judged = judgeSegmentEdges(segment, engines, ...['head', 'tail'].map((kind) => wavSamples(path.join(clips, `${segmentId}__${kind}.wav`))))
      return judged.findings.map((finding) => ({ segmentId, questionNumbers, startSeconds, endSeconds, ...finding }))
    })
    result = { key: subject.key, rules: LISTENING_EDGE_RULES_VERSION, checkedAt: now().toISOString(),
      segments: subject.segments.length, findings, checked: checkedSubject(subject) }
  } catch (error) {
    result = { key: subject.key, rules: LISTENING_EDGE_RULES_VERSION, checkedAt: now().toISOString(),
      error: String(error.stderr || error.message).slice(0, 400) }
  }
  mkdirSync(outDir, { recursive: true })
  writeFileSync(resultFile, `${JSON.stringify(result, null, 2)}\n`)
  return result
}

// What was checked, by content, so the online walk can tell whether it would hear the same thing
// (BUB-627: identical recording, cuts and transcript are not transcribed a second time).
function checkedSubject({ playback, segments }) {
  return { rules: rulesDigest(), audio: sha256(readFileSync(playback)),
    segments: segments.map(({ segmentId, startSeconds, endSeconds, sentences }) => ({ segmentId, startSeconds, endSeconds, sentences })) }
}

/**
 * The findings of the pre-submission check, when it checked exactly what is online: the same bytes,
 * the same cuts, the same sentences, the same judging code. Anything else: null, check again.
 */
export function listeningCheckedBefore({ checked, playback, segments, materials }) {
  if (!checked?.checked || checked.error || !segments.every(({ segmentId }) => materials[segmentId])) return null
  const online = { rules: rulesDigest(), audio: sha256(playback), segments: segments.map(({ segmentId, startSeconds, endSeconds }) =>
    ({ segmentId, startSeconds, endSeconds, sentences: transcriptSentences(materials[segmentId]) })) }
  return JSON.stringify(online) === JSON.stringify(checked.checked) ? checked.findings : null
}

export function readListeningEdgeResult(outDir) {
  const file = path.join(outDir, 'result.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
}
