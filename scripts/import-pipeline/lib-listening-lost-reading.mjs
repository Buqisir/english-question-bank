// Put back a reading that an old cut left out (BUB-674).
//
// Rules v8 and v9 took the first opening they could recognise as the start of the material. When the
// opening of the first reading was misheard, the clip began at the second reading and students heard
// the text once. Rule v10 refuses such a cut; this module repairs papers that already carry one.
//
// The finding names the start a person or Agent checked against the recording. Everything else is
// replayed offline from the ASR the paper retains: no recognition runs, and no other segment moves.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { validateListeningReview } from '../../server/paper-import/listeningReview.mjs'
import { mergeListeningSentenceAnalysis } from '../../server/paper-import-ai/analyzeListening.mjs'
import { LISTENING_RULE_EVIDENCE_VERSION, listeningNavigationGroup } from '../../shared/paper-canonical/listeningRuleEvidence.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { ownerHeardSegments } from './lib-listening-owner-heard.mjs'
import { LISTENING_REVIEW_FILE, reviewWords } from './lib-listening-repair.mjs'
import { dropAnnouncements, edgeWords } from './listening-recut.mjs'
import { listeningAsrTokens } from './lib-listening-segment-rule.mjs'
import { alignReviewedListeningSentences } from './listening-sentence-align.mjs'
import { measureListeningSilence, segmentListening } from './listening-segment.mjs'

export const LOST_READING_RULE = 'L4.first-reading-cut-off'
const PLAYBACK = 'materialization/listening-audio/playback.mp3'
const LOST = 'READING_BEFORE_FIRST_HEAD'
// The validator accepts a boundary word at most this far inside the clip.
const NEAREST_WORD_SECONDS = 1.5
const READING_MATCH = 0.8
const SAME_LENGTH = 0.94
// An old edge on speech moves out at most this far; further may let in another reading or the next segment.
const WIDEN_SECONDS = 1.5
const METHODS = new Set(['asr_source_comparison', 'agent_asr_comparison', 'retained_navigation'])

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

function fail(message) { throw Object.assign(new Error(message), { code: 'LOST_READING_STOPPED' }) }

// The validator reads "We'd better" as one expression with one time, so its run is cited, not the bare word.
function citedRun(streams, word) {
  const run = streams.find(stream => stream.path === word.evidencePath).tokens
    .find(token => token.runStartSeconds <= word.startSeconds + 1e-6 && token.runEndSeconds >= word.endSeconds - 1e-6)
  return run ? { text: run.rawRunText, startSeconds: run.runStartSeconds, endSeconds: run.runEndSeconds, evidencePath: word.evidencePath } : null
}

function wordsWithin(streams, playback) {
  return streams.flatMap(stream => stream.words.map(word => ({ ...word, evidencePath: stream.path })))
    .filter(word => word.startSeconds >= playback.startSeconds && word.endSeconds <= playback.endSeconds)
    .sort((a, b) => a.startSeconds - b.startSeconds)
}

function judgment(streams, playback) {
  const edges = edgeWords(wordsWithin(streams, playback), playback)
  const first = edges && citedRun(streams, edges.firstWord), last = edges && citedRun(streams, edges.lastWord)
  if (!first || !last) return null
  return { start: { sourceText: first.text.trim(), words: [first] }, end: { sourceText: last.text.trim(), words: [last] } }
}

/**
 * `loaded` is the bundle's effective source, `subject` the identity its listening review must carry.
 * Returns the review to write, the evidence files to add and to drop, and the aligned sentences.
 * `recut` names segments that take the rule's own cut for today's text: a script edited after the first cut
 * may begin or end with a word the old cut leaves out (BUB-682). One the rule cannot cut keeps its clip.
 * `clips` gives named segments the range placed against the recording (lib-listening-new-clip.mjs).
 */
export function restoreLostReadings({ directory, findings, loaded, subject, recut = new Set(), clips = new Map() }) {
  const audio = path.join(directory, PLAYBACK)
  const old = readJson(path.join(directory, LISTENING_REVIEW_FILE))
  const transcript = loaded.materialization.listening.transcript
  // A review by ear outranks recognition; it is not replaced by a replay.
  if (!METHODS.has(old.method)) fail(`听力审查方式是 ${old.method}，不能按识别稿补回`)
  const wanted = new Map(findings.map(finding => [finding.detail?.segmentId, finding]))
  if (wanted.size !== findings.length) fail('同一段写了两条改法')
  const ear = ownerHeardSegments(directory, old)
  const heard = [...ear].filter(([segmentId]) => wanted.has(segmentId) || recut.has(segmentId))
  if (heard.length) fail(heard.map(([segmentId, reason]) => `${segmentId}：${reason}`).join('；'))
  const notes = old.evidence.filter(item => item.kind === 'review_notes').map(item => readJson(path.join(directory, item.path)))
    .find(record => record.schemaVersion === LISTENING_RULE_EVIDENCE_VERSION)
  const output = mkdtempSync(path.join(tmpdir(), 'eqb-lost-reading-'))
  try {
    const result = segmentListening({ paperDir: directory, output, retainedReview: { directory, review: old },
      request: { transcript, sourceInstructions: loaded.materialization.sourcePresentation?.instructions || [],
        report: { ...old, subject } }, fuzzyAnchors: notes?.rule.fuzzyAnchorsEnabled })
    const fresh = keepNames(result.attempt, readJson(result.review), old)
    const machine = readJson(path.join(result.attempt, fresh.evidence.at(-1).path)).groups
    const kept = new Set(fresh.evidence.map(item => item.path))
    // A replay reads recognitions only. A note an Agent left beside them goes with the segments that keep their cut (BUB-731);
    // one that says or may say the Owner listened does not, and its segments stop below.
    const cited = new Set(old.groups.filter(({ segmentId }) => ![wanted, recut, clips, ear].some(named => named.has(segmentId)))
      .flatMap(({ occurrences }) => occurrences.flatMap(({ evidencePaths }) => evidencePaths.some(file => kept.has(file)) ? evidencePaths : [])))
    for (const item of old.evidence) if (item.kind === 'review_notes' && cited.has(item.path) && !kept.has(item.path)) {
      cpSync(path.join(directory, item.path), path.join(result.attempt, item.path))
      fresh.evidence.splice(-1, 0, item)
      kept.add(item.path)
    }
    const streams = reviewWords(result.attempt, fresh).map(stream => ({ ...stream, tokens: listeningAsrTokens([{
      ...readJson(path.join(result.attempt, stream.path)), ...fresh.evidence.find(item => item.path === stream.path).window }]).words }))
    const silence = measureListeningSilence(audio, subject.durationSeconds)
    if (silence.status !== 0) fail('录音静音检测失败')
    // Lost means a whole ending was heard before the old cut starts. Some clips already hold both readings.
    const lost = (item, playback) => item.engineAttempts.concat(item).some(attempt => attempt.issues.includes(LOST)
      && playback && attempt.anchorEvidence.tails.some(tail => tail.endSeconds <= playback.startSeconds))
    const unnamed = machine.filter(item => !wanted.has(item.segmentId) && item.decision !== 'usable' && lost(item, old.groups.find(group => group.segmentId === item.segmentId).playback)).map(item => item.segmentId)
    if (unnamed.length) fail(`${unnamed.join('、')} 前面也多出一遍，这份改法没写；对照录音后同一轮补上`)
    const groups = old.groups.map((group, index) => {
      const finding = wanted.get(group.segmentId)
      const found = machine.find(item => item.segmentId === group.segmentId)
      const clip = clips.get(group.segmentId)
      if (clip) return placed({ group, clip, found, streams: streams.filter(stream => stream.path === clip.evidence.path) })
      if (recut.has(group.segmentId) && found?.decision === 'usable') return fresh.groups.find(item => item.segmentId === group.segmentId)
      if (finding) return restored({ group, floor: Math.max(0, ...old.groups.slice(0, index).map(item => item.playback?.endSeconds ?? 0)), found: lost(found, group.playback), finding, streams, pauses: silence.pauses })
      if (group.occurrences.some(occurrence => occurrence.evidencePaths.some(file => !kept.has(file)))) {
        // Notes are never replayed, so a segment the Owner listened to always stops here.
        fail(ear.has(group.segmentId) ? `${group.segmentId}：${ear.get(group.segmentId)}` : `${group.segmentId} 引用的识别稿没能带进重放`)
      }
      return untouched({ group, found, streams, pauses: silence.pauses })
    })
    for (const segmentId of wanted.keys()) if (!old.groups.some(group => group.segmentId === segmentId)) fail(`听力分段里没有 ${segmentId}`)
    assertApart(groups)
    const review = { ...fresh, method: 'agent_asr_comparison', groups }
    validateListeningReview(result.attempt, review, subject, transcript, audio)
    const aligned = alignReviewedListeningSentences(loaded.materialization, review, file => readJson(path.join(result.attempt, file)))
    for (const segmentId of wanted.keys()) {
      const segment = aligned.find(item => item.segment === segmentId)
      if (segment.passes.length !== 2 || segment.passCount !== 2) fail(`${segmentId} 补回后仍对不出两遍`)
      // A start inside the first reading leaves its opening out. That opening was misheard, so its words
      // prove nothing; one recording read twice takes the same time twice (all 18 papers: within 4%).
      const [first, second] = segment.passes.map(pass => pass.endSeconds - pass.startSeconds)
      if (segment.passes.some(pass => pass.matchRate < READING_MATCH) || first < second * SAME_LENGTH) {
        fail(`${segmentId} 补回后有一遍和原文对不上，起点可能落在第一遍中间：${segment.reasons.join('；')}`)
      }
    }
    const added = fresh.evidence.map(item => ({ path: item.path, bytes: readFileSync(path.join(result.attempt, item.path)) }))
    const moved = groups.flatMap((group, i) => wanted.has(group.segmentId) || recut.has(group.segmentId) || digestJson(group.playback) === digestJson(old.groups[i].playback) ? []
      : [{ segmentId: group.segmentId, from: old.groups[i].playback, to: group.playback }])
    return { review, moved, added, dropped: old.evidence.map(item => item.path).filter(file => !kept.has(file)), aligned }
  } finally { rmSync(output, { recursive: true, force: true }) }
}

/** A clip that moved out must still stay clear of the segments around it. */
export function assertApart(groups) {
  let end = 0
  for (const { segmentId, playback } of groups) {
    if (playback && playback.startSeconds < end) fail(`${segmentId} 的播放范围压到上一段`)
    end = playback?.endSeconds ?? end
  }
}

// A replay copies the retained recognition byte for byte under new names. The old names stay, because
// corrections of the listening text cite them (`spelling-review-v1.json`).
function keepNames(attempt, review, old) {
  const left = [...old.evidence]
  const names = review.evidence.flatMap(item => {
    const index = left.findIndex(entry => entry.kind === item.kind && entry.sha256 === item.sha256)
    return index < 0 ? [] : [[item.path, left.splice(index, 1)[0].path]]
  })
  const rename = text => names.reduce((value, [now, before]) => value.replaceAll(now, before), text)
  for (const [now, before] of names) renameSync(path.join(attempt, now), path.join(attempt, before))
  const rule = review.evidence.at(-1)
  const bytes = Buffer.from(rename(readFileSync(path.join(attempt, rule.path), 'utf8')))
  writeFileSync(path.join(attempt, rule.path), bytes)
  const next = JSON.parse(rename(JSON.stringify(review)))
  Object.assign(next.evidence.at(-1), { sha256: sha256(bytes), byteLength: bytes.length })
  return next
}

// A segment the finding does not name keeps its cut; the new rule evidence only needs a reason for it.
function untouched({ group, found, streams, pauses }) {
  const { boundaryJudgment, ...rest } = group
  const same = digestJson(listeningNavigationGroup(found)) === digestJson({ segmentId: group.segmentId,
    questionNumbers: group.questionNumbers, decision: group.decision, playback: group.playback, occurrences: group.occurrences })
  if (same) return rest
  if (!group.playback) return group
  // Newer cuts sit closer to the speech. Past the validator's one second the old edge comes in, never further out.
  // An old edge inside the rule's cut that falls on speech takes the rule's: the validator refuses it anyway, and it
  // clips the last word (BUB-682, 重庆八中 segment 3 ended 0.3 seconds before "lover" did).
  const quiet = seconds => pauses.some(pause => pause.startSeconds < seconds && seconds < pause.endSeconds)
  const out = (edge, cut, inside) => {
    if (!inside || quiet(edge)) return edge
    if (Math.abs(cut - edge) > WIDEN_SECONDS) fail(`${group.segmentId} 的切点 ${edge} 秒落在人声上，规则要放宽到 ${cut} 秒，超过 ${WIDEN_SECONDS} 秒；可能带进另一遍或邻段，对照录音后再补`)
    return cut
  }
  const near = (range, limit) => {
    if (found.decision !== 'usable') return range
    const startSeconds = Math.max(range.startSeconds, limit.startSeconds - 1), endSeconds = Math.min(range.endSeconds, limit.endSeconds + 1)
    return { ...range, startSeconds: out(startSeconds, limit.startSeconds, startSeconds > limit.startSeconds),
      endSeconds: out(endSeconds, limit.endSeconds, endSeconds < limit.endSeconds) }
  }
  const playback = near(group.playback, found.playback)
  // A recognition that lost the first reading would cut it off here. More than a second goes only where nobody speaks.
  const silent = (from, to) => to - from <= 1 || pauses.some(pause => pause.startSeconds <= from && to <= pause.endSeconds)
  if (!silent(group.playback.startSeconds, playback.startSeconds) || !silent(playback.endSeconds, group.playback.endSeconds)) {
    fail(`${group.segmentId} 重放后会从 ${group.playback.startSeconds}–${group.playback.endSeconds} 剪成 ${playback.startSeconds}–${playback.endSeconds}，剪掉的地方有人声；识别稿可能漏了一遍，对照录音后同一轮补上`)
  }
  const occurrences = joinedReadings(found, group.occurrences) ? [oneRange(playback, group.occurrences)]
    : group.occurrences.map((occurrence, i) => near(occurrence, found.occurrences[i]?.playback ?? occurrence))
  const basis = judgment(streams, playback)
  if (!basis) fail(`${group.segmentId} 原切点的首末词在识别稿里对不上`)
  return { ...rest, playback, occurrences, boundaryJudgment: basis }
}

// Two readings with only a pause between them were once written as two ranges; the rule now records the one range
// that holds both. What plays is the same.
const joinedReadings = (found, occurrences) => found.decision === 'usable' && found.occurrences.length === 1 && occurrences.length > 1
const oneRange = (playback, occurrences) => ({ ...playback, evidencePaths: [...new Set(occurrences.flatMap(item => item.evidencePaths))] })

function placed({ group, clip, found, streams }) {
  const basis = judgment(streams, clip.playback)
  if (!basis) fail(`${group.segmentId} 新播放范围的首末词在识别稿里对不上`)
  return { segmentId: group.segmentId, questionNumbers: group.questionNumbers, decision: 'usable', reason: clip.reason,
    limits: clip.limits, playback: clip.playback,
    occurrences: joinedReadings(found, clip.occurrences) ? [oneRange(clip.playback, clip.occurrences)] : clip.occurrences, boundaryJudgment: basis }
}

function restored({ group, floor, found, finding, streams, pauses }) {
  const { segmentId } = group
  if (group.decision !== 'usable' || group.occurrences.length !== 1) fail(`${segmentId} 原来没有唯一的播放区间`)
  if (!found) fail(`${segmentId} 的识别稿里看不出前面还有一遍`)
  const startSeconds = finding.detail.startSeconds
  const from = group.playback.startSeconds
  if (!Number.isFinite(startSeconds) || startSeconds >= from) fail(`${segmentId} 的新起点不早于原起点`)
  if (startSeconds < floor) fail(`${segmentId} 的新起点压到上一段`)
  if (!pauses.some(pause => pause.startSeconds <= startSeconds && startSeconds <= pause.endSeconds)) fail(`${segmentId} 的新起点不在安静处`)
  const playback = { startSeconds, endSeconds: group.playback.endSeconds }
  const words = wordsWithin(streams, playback)
  const spoken = dropAnnouncements(words)
  // "Text 6" inside the first seconds means the start sits before the announcement.
  if (!words.length || spoken[0] !== words[0]) fail(`${segmentId} 的新起点后面先念的是题号`)
  if (words[0].startSeconds - startSeconds > NEAREST_WORD_SECONDS) fail(`${segmentId} 的新起点离第一个识别词太远`)
  const basis = judgment(streams, playback)
  if (!basis) fail(`${segmentId} 新切点的首末词在识别稿里对不上`)
  // Every stream that covers the whole clip, or the primary one.
  const kept = streams.filter(stream => stream.words[0]?.startSeconds <= startSeconds
    && stream.words.at(-1)?.endSeconds >= playback.endSeconds).map(stream => stream.path)
  return { segmentId, questionNumbers: group.questionNumbers, decision: 'usable',
    reason: `第一遍开头识别有误，原切点从第二遍开始；对照录音把起点从 ${from} 移到 ${startSeconds}，两遍都在播放区间内`,
    limits: group.limits, playback,
    occurrences: [{ ...playback, evidencePaths: kept.length ? kept : [streams[0].path] }], boundaryJudgment: basis }
}

/**
 * The lecture's sentence times and translations for the restored segments only; `analysis` is changed in place.
 * Returns the segments whose times could not be computed (they had none before either).
 */
export function timeRestoredSentences(analysis, aligned, findings) {
  const untimed = []
  for (const { detail: { segmentId, sentencesZh = {} } } of findings) {
    const material = analysis.materials?.[segmentId]
    if (!material) continue
    const segment = aligned.find(item => item.segment === segmentId)
    if (segment.degraded) {
      if (material.sentences?.length) fail(`${segmentId} 算不出逐句时间，会丢掉现有的分句：${segment.reasons.join('；')}`)
      untimed.push(`${segmentId}：${segment.reasons.join('；')}`)
      continue
    }
    const ids = segment.sentences.map(sentence => sentence.id)
    if (Object.keys(sentencesZh).length !== ids.length || ids.some(id => !sentencesZh[id]?.trim())) {
      fail(`${segmentId} 有 ${ids.length} 句，sentencesZh 要逐句写全，编号一一对应`)
    }
    const merged = mergeListeningSentenceAnalysis({ questions: analysis.questions, materials: { [segmentId]: material } }, aligned,
      { materials: { [segmentId]: { sentences: ids.map(id => ({ id, zh: sentencesZh[id] })) } } })
    analysis.materials[segmentId] = merged.materials[segmentId]
  }
  return untimed
}

export function writeRestored(directory, { review, added, dropped }) {
  for (const file of dropped) unlinkSync(path.join(directory, file))
  const written = added.filter(item => !existsSync(path.join(directory, item.path)))
  for (const { path: file, bytes } of written) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true })
    writeFileSync(path.join(directory, file), bytes, { flag: 'wx' })
  }
  writeFileSync(path.join(directory, LISTENING_REVIEW_FILE), `${JSON.stringify(review, null, 2)}\n`)
  return [...dropped, ...written.map(item => item.path)]
}
