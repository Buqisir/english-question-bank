// Cuts a person set by ear (BUB-682).
//
// The Owner listened to some segments and gave their seconds; those segments cite the listening record he
// left (`owner-listening-*.json`). Whether a segment was heard is read from what that segment cites, never
// from the review's `method`: one review holds heard segments beside recognised ones.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { LISTENING_REVIEW_VERSION, LISTENING_RULE_EVIDENCE_VERSION } from '../../shared/paper-canonical/listeningRuleEvidence.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { normalizeListeningText, projectListeningSpokenText } from './lib-listening-segment-rule.mjs'
import { dropAnnouncements, evidenceWords } from './listening-recut.mjs'
import { engineDescriptor, measureListeningSilence } from './listening-segment.mjs'
import { alignReviewedListeningSentences } from './listening-sentence-align.mjs'

const REVIEW_FILE = 'listening-review-v1.json'
const PLAYBACK = 'materialization/listening-audio/playback.mp3'
const NEAREST_WORD_SECONDS = 1.5
export const HEARD_REASON = 'Owner 听过，切点不能按识别结果改；要改先问 Owner'
// Many of these notes only say that nobody listened, but telling them apart takes a reader.
const NAMED_REASON = '引用的笔记里提到 Owner，说不准有没有听过，先停；看过笔记再定'
const UNHEARD_LIMIT = '只有机器识别和原文对照，没有人听过；不作逐字或全录音认证。'

function fail(message) { throw Object.assign(new Error(message), { code: 'REPAIR_STOPPED' }) }

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

// A note may say so itself (BUB-731): both fields, `false` wherever they stand. One missing or anything else, and a reader decides.
function deniesOwner(text) {
  const said = { claimsOwnerListened: [], claimsOwnerApprovedCuts: [] }
  try { JSON.parse(text, (key, value) => { if (Object.hasOwn(said, key)) said[key].push(value); return value }) } catch { return false }
  // A key written twice in one object reaches the reader once: count what the file says.
  return Object.entries(said).every(([key, values]) => values.length > 0 && values.every(value => value === false)
    && values.length === text.match(new RegExp(`"${key}"\\s*:`, 'gu'))?.length)
}

/** Segments whose passes cite a note the Owner left, or a note that names the Owner: segmentId → why its cut stays. */
export function ownerHeardSegments(directory, review) {
  const notes = new Map(review.evidence.filter(item => item.kind === 'review_notes').flatMap(({ path: file }) => {
    if (/owner/iu.test(path.basename(file))) return [[file, HEARD_REASON]]
    const kept = path.join(directory, file)
    const text = existsSync(kept) ? readFileSync(kept, 'utf8') : ''
    return text.includes('Owner') && !deniesOwner(text) ? [[file, NAMED_REASON]] : []
  }))
  return new Map(review.groups.flatMap(({ segmentId, occurrences }) => {
    const reasons = occurrences.flatMap(({ evidencePaths }) => evidencePaths.flatMap(file => notes.get(file) ?? []))
    return reasons.length ? [[segmentId, reasons.includes(HEARD_REASON) ? HEARD_REASON : NAMED_REASON]] : []
  }))
}

/**
 * Moves the start of the named segments of a paper that also holds heard segments. Every other segment, and
 * every evidence file, stays byte for byte. The rule's replay cannot do this: it would judge the heard
 * segments by recognition. `audio_source_comparison` is the method such mixed papers already carry.
 *
 * A finding gives `detail.startSeconds` (checked against the recording) and `detail.recognition`, the absolute
 * path of a Whisper record of exactly the new clip. A segment that cannot take its start is skipped with its reason.
 */
export function recutBesideHeard({ directory, findings, subject, materialization }) {
  const { transcript } = materialization.listening
  const old = readJson(path.join(directory, REVIEW_FILE))
  const audio = path.join(directory, PLAYBACK)
  const heard = ownerHeardSegments(directory, old)
  const refused = cannotMix(directory, old)
  if (refused) return { review: null, added: [], dropped: [], fixed: [], skipped: findings.map(({ key, detail }) => ({ key, reason: heard.get(detail?.segmentId) ?? refused })) }
  const silence = measureListeningSilence(audio, subject.durationSeconds)
  if (silence.status !== 0) fail('录音静音检测失败')
  const fixed = [], skipped = [], added = []
  let review = { ...old, subject, method: 'audio_source_comparison' }
  for (const [segmentId, items] of Map.groupBy(findings, finding => finding.detail?.segmentId ?? null)) {
    const skip = reason => skipped.push(...items.map(({ key }) => ({ key, reason: `${segmentId ?? '走查没给出听力段号'}：${reason}` })))
    const index = review.groups.findIndex(group => group.segmentId === segmentId)
    if (index < 0) { skip('听力分段里没有这一段'); continue }
    if (heard.has(segmentId)) { skip(heard.get(segmentId)); continue }
    if (items.length > 1) { skip('同一段写了两条改法'); continue }
    const cut = startCut({ group: review.groups[index], previous: review.groups[index - 1], detail: items[0].detail,
      ruleId: items[0].ruleId, source: transcript.find(segment => segment.segmentId === segmentId), transcript, subject, pauses: silence.pauses })
    if (cut.reason) { skip(cut.reason); continue }
    const next = { ...review, evidence: [...review.evidence, cut.evidence], groups: review.groups.with(index, cut.group) }
    if (existsSync(path.join(directory, cut.evidence.path))) { skip(`识别稿已经在卷里：${cut.evidence.path}`); continue }
    review = next
    added.push({ path: cut.evidence.path, bytes: cut.bytes })
    fixed.push(items[0].key)
  }
  const stayed = review.groups.filter((group, i) => digestJson(group) === digestJson(old.groups[i])).length
  if (stayed !== old.groups.length - fixed.length) fail('没点名的听力段被改动了')
  if (!fixed.length) return { review: null, added, dropped: [], fixed, skipped }
  const bytes = new Map(added.map(item => [item.path, item.bytes]))
  const aligned = alignReviewedListeningSentences(materialization, review, file => JSON.parse(bytes.get(file) ?? readFileSync(path.join(directory, file))))
  for (const { detail: { segmentId } } of findings.filter(({ key }) => fixed.includes(key))) {
    const { degraded, reasons, sentences } = aligned.find(({ segment }) => segment === segmentId)
    const guessed = sentences.filter(({ passes }) => passes.some(pass => pass.interpolated || pass.lost)).map(({ en }) => `「${en}」`)
    if (degraded || guessed.length) fail(`${segmentId} 重切后逐句时间补不出：${guessed.join('') || reasons.join('；')}`)
  }
  return { review, added, dropped: [], fixed, skipped }
}

// What the server does not take beside a new recognition; the old evidence may not change, so these wait for a person.
function cannotMix(directory, review) {
  const rule = review.schemaVersion === LISTENING_REVIEW_VERSION && review.evidence.some(({ kind, path: file }) => kind === 'review_notes'
    && readJson(path.join(directory, file)).schemaVersion === LISTENING_RULE_EVIDENCE_VERSION)
  if (rule) return '同卷有 Owner 听过的段，又带着绑定旧识别稿的切分规则记录：服务端不收再加的识别稿，这类卷还不能重切'
  if (review.groups.some(group => Object.hasOwn(group, 'boundaryJudgment'))) return '同卷有 Owner 听过的段，别的段又带着识别稿的首末词依据：服务端不收这样混着写，这类卷还不能重切'
  return null
}

function startCut({ group, previous, detail, ruleId, source, transcript, subject, pauses }) {
  const { startSeconds, recognition } = detail
  if (ruleId.startsWith('L3.')) return { reason: '同卷有 Owner 听过的段时只会改起点，这条是止点' }
  if (!group.playback) return { reason: '原来没有播放区间' }
  if (!Number.isFinite(startSeconds) || typeof recognition !== 'string') {
    return { reason: '同卷有 Owner 听过的段，不能整份重放；要写明 startSeconds（对照录音定）和 recognition（新片段的 Whisper 识别稿）' }
  }
  const from = group.playback.startSeconds, playback = { startSeconds, endSeconds: group.playback.endSeconds }
  if (startSeconds === from || startSeconds < (previous?.playback?.endSeconds ?? 0) || startSeconds >= group.occurrences[0].endSeconds) {
    return { reason: '新起点没动、压到上一段，或落到第一遍之后' }
  }
  if (!pauses.some(pause => pause.startSeconds <= startSeconds && startSeconds <= pause.endSeconds)) return { reason: '新起点不在安静处' }
  if (!path.isAbsolute(recognition) || !existsSync(recognition)) return { reason: `找不到识别稿 ${recognition}` }
  const bytes = readFileSync(recognition), record = JSON.parse(bytes)
  const evidence = engineDescriptor(`listening-review-evidence/recut-${group.segmentId}-${sha256(bytes).slice(7, 19)}.json`, bytes, record, subject.durationSeconds)
  if (evidence.kind !== 'asr_window' || !/whisper/iu.test(evidence.settings.engine)) return { reason: '识别稿要用 Whisper，才能重算逐句时间' }
  if (record.audioSha256 !== subject.playbackAudioSha256) return { reason: '识别稿不是这份卷的录音' }
  // Heard from the new start on: a word of the announcement would show, and no sentence time falls before the clip.
  if (evidence.window.startSeconds !== startSeconds || evidence.window.endSeconds !== playback.endSeconds) return { reason: '识别稿要正好从新起点听到原止点' }
  const words = evidenceWords(record)
  if (!words.length || dropAnnouncements(words)[0] !== words[0]) return { reason: '新起点后面先念的是题号' }
  const [wanted] = normalizeListeningText(projectListeningSpokenText(source, transcript).text)
  if (normalizeListeningText(words[0].text)[0] !== wanted) return { reason: `新起点后面第一个词是「${words[0].text.trim()}」，不是原文的开头` }
  if (words[0].startSeconds - startSeconds > NEAREST_WORD_SECONDS) return { reason: '新起点离第一个识别词太远' }
  const occurrences = group.occurrences.map((occurrence, i) => ({ ...occurrence, ...(i ? {} : { startSeconds }), evidencePaths: [evidence.path] }))
  return { bytes, evidence, group: { segmentId: group.segmentId, questionNumbers: group.questionNumbers, decision: group.decision,
    reason: `重新识别，没有人听过：起点从 ${from} 移到 ${startSeconds}，落在安静处，后面第一个词是正文「${words[0].text.trim()}」`,
    limits: [UNHEARD_LIMIT], playback, occurrences } }
}
