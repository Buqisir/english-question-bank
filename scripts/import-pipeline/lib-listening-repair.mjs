// Listening clip repairs for walk findings (spec docs/cuts/remote-repair, phase 3).
// The cut rule belongs to listening-recut.mjs (thread「听力原文改由录音定稿并修切点」); this module
// installs a changed cut into the sealed listening review the way the review validator admits an
// agent adjustment: method agent_asr_comparison, the group's playback and outer occurrence edges
// moved, and a boundaryJudgment naming the first and last spoken words from retained ASR evidence.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { validateListeningReview } from '../../server/paper-import/listeningReview.mjs'
import { ownerHeardSegments } from './lib-listening-owner-heard.mjs'
import { evidenceWords, recutListeningSegment } from './listening-recut.mjs'
import { measureListeningEdgeSilence, measureListeningSilence } from './listening-segment.mjs'

export const LISTENING_RULES = /^L[123]\./u
export const LISTENING_REVIEW_FILE = 'listening-review-v1.json'
const PLAYBACK = 'materialization/listening-audio/playback.mp3'
const ADJUSTABLE = new Set(['asr_source_comparison', 'agent_asr_comparison'])

// The retained ASR words, each with the evidence file it came from.
export function reviewWords(directory, review) {
  return review.evidence.filter(file => file.kind === 'asr_window').map(file => ({
    path: file.path, words: evidenceWords(JSON.parse(readFileSync(path.join(directory, file.path), 'utf8'))),
  }))
}

// The exact ASR run a recut edge word came from, as the boundary basis wants it.
export function basisWord(streams, word) {
  for (const stream of word.evidencePath ? streams.filter(entry => entry.path === word.evidencePath) : streams) {
    const hit = stream.words.find(entry => entry.text === word.text && Math.abs(entry.startSeconds - word.startSeconds) < 1e-6)
    if (hit) return { text: hit.text, startSeconds: hit.startSeconds, endSeconds: hit.endSeconds, evidencePath: stream.path }
  }
  return null
}

// A new review with one group re-cut; null when the cut cannot be expressed.
export function installCut(review, recut, streams) {
  const index = review.groups.findIndex(group => group.segmentId === recut.segmentId)
  const group = review.groups[index]
  if (!group?.playback || !group.occurrences.length) return null
  const first = basisWord(streams, recut.firstWord)
  const last = basisWord(streams, recut.lastWord)
  if (!first || !last) return null
  const next = structuredClone(review)
  const target = next.groups[index]
  const playback = { startSeconds: recut.startSeconds, endSeconds: recut.endSeconds }
  target.playback = playback
  // Only the outer edges move, keeping any gap between the clip edge and its first or last pass.
  target.occurrences[0].startSeconds += playback.startSeconds - group.playback.startSeconds
  target.occurrences.at(-1).endSeconds += playback.endSeconds - group.playback.endSeconds
  if (target.occurrences.some(occurrence => occurrence.endSeconds <= occurrence.startSeconds)) return null
  target.boundaryJudgment = {
    start: { sourceText: first.text.trim(), words: [first] },
    end: { sourceText: last.text.trim(), words: [last] },
  }
  target.reason = `${target.reason}；返修按 ${recut.version} 重切：${recut.from.startSeconds}–${recut.from.endSeconds} → ${playback.startSeconds}–${playback.endSeconds}`
  next.method = 'agent_asr_comparison'
  return next
}

/**
 * Re-cut every segment a walk finding names. Returns the review to write (or null when nothing
 * changed) and the findings' outcomes. Each install is checked by the review validator on its
 * own, so one segment that cannot be admitted never blocks the others.
 */
export function repairListeningCuts({ directory, findings, transcript }) {
  const fixed = []
  const skipped = []
  const file = path.join(directory, LISTENING_REVIEW_FILE)
  let review = JSON.parse(readFileSync(file, 'utf8'))
  const heard = ownerHeardSegments(directory, review)
  skipped.push(...findings.filter(finding => heard.has(finding.detail?.segmentId)).map(({ key, detail }) => ({ key, reason: heard.get(detail.segmentId) })))
  findings = findings.filter(finding => !heard.has(finding.detail?.segmentId))
  if (!findings.length) return { review: null, fixed, skipped }
  const skipAll = reason => ({ review: null, fixed, skipped: [...skipped, ...findings.map(finding => ({ key: finding.key, reason }))] })
  if (!ADJUSTABLE.has(review.method)) return skipAll(`听力审查方式是 ${review.method}，不能按 ASR 调切点`)
  const validate = candidate => validateListeningReview(directory, candidate, review.subject, transcript, path.join(directory, PLAYBACK))
  try { validate(review) } catch (error) { return skipAll(`封存的听力审查本身没通过校验：${error.message}`) }
  const streams = reviewWords(directory, review)
  const words = streams.flatMap(stream => stream.words).sort((a, b) => a.startSeconds - b.startSeconds)
  const audio = path.join(directory, PLAYBACK)
  const rule = measureListeningSilence(audio, review.subject.durationSeconds)
  const edge = measureListeningEdgeSilence(audio, review.subject.durationSeconds)
  if (rule.status !== 0 || edge.status !== 0) return skipAll('录音静音检测失败')
  let changed = false
  const bySegment = Map.groupBy(findings, finding => finding.detail?.segmentId ?? null)
  for (const [segmentId, items] of bySegment) {
    const skip = reason => skipped.push(...items.map(finding => ({ key: finding.key, reason })))
    if (!segmentId) { skip('走查没给出听力段号'); continue }
    let recut
    try { recut = recutListeningSegment({ review, segmentId, words, pauses: rule.pauses, edgePauses: edge.pauses }) }
    catch (error) { skip(error.message); continue }
    // The finding's own edge must move: L1/L2 are about the start, L3 about the end.
    const moved = side => Math.abs(recut[side] - recut.from[side]) > 1e-6
    const wanted = items.filter(finding => moved(finding.ruleId.startsWith('L3.') ? 'endSeconds' : 'startSeconds'))
    if (recut.changed && wanted.length < items.length) {
      for (const finding of items.filter(entry => !wanted.includes(entry))) {
        skipped.push({ key: finding.key, reason: '新切点规则没挪这一侧，走查可能误报' })
      }
    }
    if (recut.changed && !wanted.length) continue
    if (!recut.changed) {
      skip(recut.issues.length ? `新切点规则改不了：${recut.issues.join('、')}` : '按新切点规则这段切点不用改，走查可能误报')
      continue
    }
    const next = installCut(review, recut, streams)
    const skipWanted = reason => skipped.push(...wanted.map(finding => ({ key: finding.key, reason })))
    if (!next) { skipWanted('新切点的首末词在 ASR 证据里对不上'); continue }
    try { validate(next) } catch (error) { skipWanted(`新切点没通过听力审查校验：${error.message.replace(/^Listening review: /u, '')}`); continue }
    review = next
    changed = true
    fixed.push(...wanted.map(finding => finding.key))
  }
  return { review: changed ? review : null, fixed, skipped }
}
