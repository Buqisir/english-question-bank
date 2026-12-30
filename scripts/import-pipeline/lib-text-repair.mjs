// Text repairs for walk findings (spec docs/cuts/remote-repair, phase 2). Pure functions:
// 1. propose exact source-text-review edits for the golden-text rules a walk routed to repair,
//    through the channels the review validator already admits (golden_typography, source_mark);
// 2. rebind the candidate-bound sidecars to the new digests.
// The lectures follow those edits through lib-lecture-quotes.mjs.
// Anything these functions cannot do exactly is returned as skipped, never guessed.
import { chineseLinesOf, isLoneBracketRemoval, isSourceMarkCorrection, isSpellingTokenCorrection, isStrayBracketRemoval, TEXT_REVIEW_POLICY, TEXT_REVIEW_POLICY_V4, TEXT_REVIEW_POLICY_V5, isOwnerEdit } from '../../server/paper-import/spellingReview.mjs'
import { BRACKET_WITHOUT_SPACE, SPACED_CLOCK_TIME, addressSpans, insideAddress } from '../../shared/paper-qa/goldenText.mjs'
import { proposeGoldenTypography } from '../../shared/paper-qa/goldenTypography.mjs'
import { markEditClearOfEmphasis } from './spelling-source-emphasis.mjs'

const LATIN = 'A-Za-z'
// Policies whose reviews admit source_mark edits.
export const MARK_POLICIES = [TEXT_REVIEW_POLICY, TEXT_REVIEW_POLICY_V4, TEXT_REVIEW_POLICY_V5]
const WORD_LEFT = /[\p{L}\p{N}'’]+[)”’]?$/u
const WORD_RIGHT = /^[(“‘]?[\p{L}\p{N}'’]+/u

// Rules whose fix is the code-proposed golden typography (shared/paper-qa/goldenTypography.mjs).
const GOLDEN_RULES = new Set(['T1.straight-double-quote', 'T1.straight-apostrophe', 'T2.hyphen-as-dash'])

// source_mark fixers: [ruleId, pattern on the original text, replacement of the matched marks, reason].
// Each match is widened to its neighbouring words so the edit keeps every letter and digit
// (isSourceMarkCorrection re-checks that, and the review validator checks it again).
const MARK_FIXERS = [
  ['T2.em-dash-in-english', new RegExp(`(?<=[${LATIN},.!?”’]) ?— ?(?=[${LATIN}“‘])`, 'gu'), () => ' – ',
    '英文里的 em-dash 按金样改为前后各一空格的 en-dash。'],
  ['T2.en-dash-spacing', new RegExp(`(?<=[${LATIN}]) ?– ?(?=[${LATIN}])`, 'gu'), () => ' – ',
    'en-dash 按金样前后各留一个空格。'],
  ['T3.no-space-after-punctuation', new RegExp(`(?<=[a-z)”’])[,;!?](?=[${LATIN}])`, 'gu'), mark => `${mark} `,
    '英文标点后补一个空格。'],
  ['T3.space-before-punctuation', new RegExp(`(?<=[${LATIN}]) +[.,;!?](?=\\s|$|[”’)])`, 'gmu'), mark => mark.trim(),
    '删去英文标点前多余的空格。'],
  ['T3.no-space-after-percent', new RegExp(`%(?=[${LATIN}])`, 'gu'), () => '% ', '% 后补一个空格。'],
  ['T3.time-colon-spacing', SPACED_CLOCK_TIME, time => time.replace(/ ?: ?/gu, ':'),
    '时间冒号两侧不留空格。'],
  // The sign and its number go in one edit, so the value can be compared.
  ['T3.space-after-currency', /[$£€¥] +\d+/gu, money => money.replace(/ +/u, ''), '货币符号和数字之间不留空格。'],
  ['T3.space-before-percent', /\d+(?:\.\d+)? +%/gu, share => share.replace(/ +/u, ''), '数字和 % 之间不留空格。'],
  // A run of alternatives, 「While/ Though/ Although」, is one edit: two would share a word.
  ['T3.uneven-slash', /(?<!\/\S*|\/[^/\n]*[\u0250-\u02ff][^/\n]*)(?<![A-Za-z])[A-Za-z]{2,}(?:(?:\/ | \/|\/)(?! )[A-Za-z]{2,})+/gu, words => words.replace(/ ?\/ ?/gu, '/'), '斜杠两边不留空格。'],
  ['T3.no-space-before-bracket', BRACKET_WITHOUT_SPACE, () => ' (', '英文括号前补一个空格。'],
  ['T3.bullet-spacing', /(?<=^|\s)[●•▪◆](?=\S)/gmu, mark => `${mark} `, '项目符号后补一个空格。'],
  ['T6.chinese-punctuation-in-english', new RegExp(`(?<=[${LATIN}])[，。；：？！](?= ?[${LATIN}])`, 'gu'),
    mark => ({ '，': ',', '。': '.', '；': ';', '：': ':', '？': '?', '！': '!' })[mark] + ' ',
    '英文句子里的中文标点改为英文标点。'],
  ['T6.invisible-character', /[​-‍⁠﻿­]/gu, () => '', '删去不可见字符（零宽字符或软连字符）。'],
]
export const TEXT_REPAIR_RULES = new Set([...GOLDEN_RULES, ...MARK_FIXERS.map(([id]) => id)])

const overlaps = (a, b) => a.start < b.start + b.before.length && b.start < a.start + a.before.length
  || (a.before.length === 0 && b.start <= a.start && a.start <= b.start + b.before.length)

function widen(text, start, end) {
  const left = WORD_LEFT.exec(text.slice(0, start))?.[0] ?? ''
  const right = WORD_RIGHT.exec(text.slice(end))?.[0] ?? ''
  return { start: start - left.length, end: end + right.length, left, right }
}

export function markFixes(text, rules) {
  const edits = []
  const addresses = addressSpans(text)
  for (const [ruleId, pattern, replace, reason] of MARK_FIXERS) {
    if (!rules.has(ruleId)) continue
    for (const match of text.matchAll(pattern)) {
      // A web or email address is never respaced; only an invisible character may come out of one.
      if (ruleId !== 'T6.invisible-character' && insideAddress(addresses, match.index)) continue
      const span = widen(text, match.index, match.index + match[0].length)
      const before = text.slice(span.start, span.end)
      const after = span.left + replace(match[0]) + span.right
      // Normalise the spaces the replacement already supplies (e.g. "word –word").
      const tidy = after.replace(/ {2,}/gu, ' ')
      if (!isSourceMarkCorrection(before, tidy)) continue
      edits.push({ ruleId, start: span.start, before, after: tidy, category: 'source_mark', certainty: 'unambiguous', reason })
    }
  }
  return edits.sort((a, b) => a.start - b.start)
}

export function goldenFixes(text, rules) {
  if (![...GOLDEN_RULES].some(rule => rules.has(rule))) return []
  const addresses = addressSpans(text)
  return proposeGoldenTypography(text)
    .filter(({ start }) => !insideAddress(addresses, start))
    .filter(proposal => rules.has(proposal.ruleId === 'G3.hyphen-as-dash' ? 'T2.hyphen-as-dash'
      : proposal.ruleId === 'G1.straight-double-quote' ? 'T1.straight-double-quote' : 'T1.straight-apostrophe'))
    .map(({ ruleId, start, before, after, reason }) => ({ ruleId, start, before, after, category: 'golden_typography', certainty: 'unambiguous', reason }))
}

export const effectiveText = target => {
  let out = ''
  let end = 0
  for (const correction of target.corrections) {
    out += target.before.slice(end, correction.start) + correction.after
    end = correction.start + correction.before.length
  }
  return out + target.before.slice(end)
}

// Adds the fixes to a sealed review. Existing decisions are kept; a new edit that overlaps one is
// dropped. Option-punctuation fixes come in as explicit edits (see optionPunctuationEdits).
// `emphasis` (jsonPointer → ranges, loadSpellingSourceEmphasis) keeps a mark fix on one side of a mark boundary.
// `transcripts(index)`: whether `scriptRules` may set the marks of that listening transcript too.
export function planReviewTextEdits(review, rules, extraEdits = new Map(), emphasis = new Map(), { transcripts = () => false, scriptRules = rules } = {}) {
  const next = structuredClone(review)
  const changes = []
  for (const target of next.targets) {
    if (/^\/answers\//u.test(target.jsonPointer)) continue
    const extra = extraEdits.get(target.jsonPointer) ?? []
    // A transcript takes the edits a person pointed at (X1), and the page-wide mark rules only when asked (BUB-679).
    const heard = /^\/listening\/transcript\/(\d+)\//u.exec(target.jsonPointer)
    const own = !heard ? rules : transcripts(Number(heard[1])) ? scriptRules : new Set()
    const proposed = [...goldenFixes(target.before, own), ...markFixes(target.before, own)
      .flatMap(edit => markEditClearOfEmphasis(edit, emphasis.get(target.jsonPointer) ?? []) ?? []), ...heard ? extra.filter(edit => edit.ruleId === REVIEWED_EDIT_RULE) : extra]
      .sort((a, b) => a.start - b.start)
    const taken = proposed.filter(edit => edit.withdraws)
    const kept = []
    const earlier = target.corrections.filter(({ start }) => !taken.some(edit => edit.start === start))
    // What a person wrote comes before a page-wide rule. A rule also stays off a correction that is being taken back,
    // or it would put the old wording straight in again.
    const named = edit => edit.ruleId === REVIEWED_EDIT_RULE
    for (const edit of [...proposed.filter(named), ...proposed.filter(item => !named(item))].filter(item => !item.withdraws)) {
      if ([...named(edit) ? earlier : target.corrections, ...kept].some(existing => overlaps(edit, existing))) continue
      kept.push(edit)
    }
    kept.sort((a, b) => a.start - b.start)
    if (!kept.length && !taken.length) continue
    // golden_typography and owner_edit need policy v5; source_mark needs v3 or later.
    if (kept.some(edit => ['golden_typography', 'owner_edit'].includes(edit.category)) || !MARK_POLICIES.includes(next.schemaVersion)) {
      next.schemaVersion = TEXT_REVIEW_POLICY_V5
    }
    const oldText = effectiveText(target)
    // One effective text per added edit, so every lecture region is a single exact edit.
    // A correction that gives way to a new one goes in the step that brings the new one: the reader sees one change.
    const steps = [oldText]
    const gone = taken.filter(edit => !edit.replaced)
    for (let count = 1; count <= gone.length; count++) {
      steps.push(effectiveText({ ...target, corrections: target.corrections.filter(({ start }) => !gone.slice(0, count).some(edit => edit.start === start)) }))
    }
    const waiting = target.corrections.filter(({ start }) => taken.some(edit => edit.replaced && edit.start === start))
    const sealed = earlier
    for (let count = 1; count <= kept.length; count++) {
      const partial = [...sealed, ...waiting.filter(old => !kept.slice(0, count).some(edit => overlaps(edit, old))), ...kept.slice(0, count).map(({ ruleId: _rule, ...edit }) => edit)].sort((a, b) => a.start - b.start)
      steps.push(effectiveText({ ...target, corrections: partial }))
    }
    target.corrections = [...sealed, ...kept.map(({ ruleId: _rule, ...edit }) => edit)].sort((a, b) => a.start - b.start)
    target.decision = target.corrections.length ? 'correct' : 'unchanged'
    if (taken.length) target.note = [target.note, ...taken.map(({ reason }) => reason)].filter(Boolean).join('；')
    changes.push({ jsonPointer: target.jsonPointer, oldText, newText: effectiveText(target), steps, edits: [...taken, ...kept] })
  }
  // A Chinese line is listed only while it is corrected (coverChineseLine).
  const lines = chineseLinesOf(next)
  next.targets = next.targets.filter(({ jsonPointer, corrections }) => corrections.length || !lines.has(jsonPointer))
  return { review: next, changes }
}

// W4: one question's options end with a period in some and not in others. The majority form wins
// (as optionPeriodsDiffer in shared/paper-qa/dataText.mjs finds them).
// prefix: the question's options pointer, e.g. /groups/3/questions/1/options/ or /listening/questions/2/options/.
export function optionPunctuationEdits(review, prefix) {
  const targets = review.targets.filter(target => target.jsonPointer.startsWith(prefix) && target.jsonPointer.endsWith('/text'))
  if (targets.length < 2 || targets.some(target => target.corrections.length)) return null
  const ends = targets.map(target => /[.?!]["”’]?$/u.test(target.before.trimEnd()))
  const withStop = ends.filter(Boolean).length
  if (withStop === 0 || withStop === targets.length || withStop * 2 === targets.length) return null
  const addStop = withStop * 2 > targets.length
  const edits = new Map()
  targets.forEach((target, index) => {
    if (ends[index] === addStop) return
    const text = target.before.trimEnd()
    const word = /[\p{L}\p{N}'’]+[)”’]?[.?!]?$/u.exec(text)
    if (!word) return
    const before = word[0]
    const after = addStop ? `${before}.` : before.replace(/\.$/u, '')
    if (after === before || !isSourceMarkCorrection(before, after)) return
    edits.set(target.jsonPointer, [{ ruleId: 'W4.option-period-mismatch', start: word.index, before, after,
      category: 'source_mark', certainty: 'unambiguous',
      reason: addStop ? '同一题选项多数以句号结尾，补上句号。' : '同一题选项多数不带句号，删去句号。' }])
  })
  return edits.size ? edits : null
}

// T8: an OCR misread the dictionary flagged («uique» for «unique»). Fixed only when the walk gives
// one suggestion, the change is a small whole-word spelling change, and the word sits in exactly
// one place of the source text (the excerpt picks among repeats). Answers and listening transcripts
// are never touched here.
export const SPELLING_RULE = 'T8.unknown-word'
// The walk's candidate-level variant: a Title-case word the dictionary does not know whose lower-case
// form is one letter from a common word (Ilustrated → Illustrated). One letter only, case kept.
export const CAPITALIZED_SPELLING_RULE = 'T8.unknown-capitalized-word'
export const SPELLING_RULES = new Set([SPELLING_RULE, CAPITALIZED_SPELLING_RULE])

function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    previous = current
  }
  return previous[b.length]
}

export function spellingEdit(review, finding) {
  const { word, suggestions } = finding.detail ?? {}
  const ruleId = SPELLING_RULES.has(finding.ruleId) ? finding.ruleId : SPELLING_RULE
  if (typeof word !== 'string' || !word || !Array.isArray(suggestions)) return { reason: '走查没给出错词和建议' }
  if (suggestions.length !== 1) {
    return { reason: suggestions.length ? `词典建议不止一个（${suggestions.join('、')}），要看原图选，交人工` : '词典没有建议' }
  }
  const [after] = suggestions
  const distance = editDistance(word.toLowerCase(), after.toLowerCase())
  if (ruleId === CAPITALIZED_SPELLING_RULE) {
    // Only Title case on both sides, same first letter, one letter apart: a name stays a person's call.
    if (!/^\p{Lu}\p{Ll}+$/u.test(word) || !/^\p{Lu}\p{Ll}+$/u.test(after) || word[0] !== after[0] || distance !== 1) {
      return { reason: '大写开头的词只修首字母相同、只差一个字母的，这处交人工看' }
    }
  } else if (/^\p{Lu}/u.test(word) || /^\p{Lu}/u.test(after)) {
    // A capitalised word may be a name the dictionary does not know (Matmata): a person looks.
    return { reason: '首字母大写的词可能是专名，交人工看' }
  }
  if (!isSpellingTokenCorrection(word, after) || distance === 0 || distance > 2) {
    return { reason: '建议改动超过两个字母，不像识别错字' }
  }
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const token = new RegExp(`(?<![\\p{L}\\p{N}'’_-])${escaped}(?![\\p{L}\\p{N}'’_-])`, 'gu')
  // Model essays (officialModelAnswer) are answers too: never touched here.
  const hits = review.targets.filter(target => !/^\/(?:answers|listening)\//u.test(target.jsonPointer)
    && !/ModelAnswer/u.test(target.jsonPointer))
    .flatMap(target => [...target.before.matchAll(token)].map(match => ({ target, start: match.index })))
  const excerpt = String(finding.excerpt ?? '').replace(/\s+/gu, '')
  const near = hit => hit.target.before.slice(Math.max(0, hit.start - 6), hit.start + word.length + 6).replace(/\s+/gu, '')
  const chosen = excerpt ? hits.filter(hit => excerpt.includes(near(hit))) : hits.length === 1 ? hits : []
  if (!hits.length) return { reason: '源稿里没找到这个词，可能已改过或是渲染造成' }
  if (chosen.length !== 1) {
    return { reason: chosen.length || hits.length > 1 ? '这个错词在源稿里出现不止一处，前后文定不了是哪一处' : '走查标的那一处和源稿前后文对不上' }
  }
  const [{ target, start }] = chosen
  const edit = { ruleId, start, before: word, after, category: 'spelling', certainty: 'unambiguous',
    reason: `识别错字：${word} 应为 ${after}（词典核对）。` }
  if (target.corrections.some(existing => overlaps(edit, existing))) return { reason: '这一处已有更正' }
  return { pointer: target.jsonPointer, edit }
}

// X1: an exact text edit a person or the unit-pack pipeline found and checked against the original
// (Owner 2026-12-10: 原卷错字走走查→返修→软发布). detail.context is a passage snippet that occurs once in
// the source; detail.edits are [{ before, after }] inside it, in order. Each edit must be a mark-only
// change (letters and digits kept) or one-word spelling fix; anything else stays with a person.
// A wrong word the paper itself printed may be swapped for another with detail.ownerRef (BUB-597); what is
// neither a mark nor one word goes in as `owner_edit` (BUB-612). The same approval opens listening text.
// detail.jsonPointer pins the source run when the snippet repeats (a name in a heading, the text and an option).
// Listening text and model essays are closed by default. A hyphen or dash edit (BUB-597) may enter there
// when jsonPointer names the exact run; a model essay is an answer, so any edit there needs detail.ownerRef,
// which also opens its wording (BUB-655: 范文写 45%，题图是 55%).
// detail.withdraw takes back an earlier correction, so the text reads as the paper prints it again: `before` is
// what the site shows, `after` and detail.context are the print (2023 新高考Ⅱ 第 18 题 Hokinson, BUB-682). Owner only.
// In a transcript it takes back a listening edit (withdrawListeningEdit).
// detail.replaces changes a place that already has a correction: `before` is the print and covers the whole of the old
// correction, which gives way (莆田 2026-05: 「mirror—We」 reads 「mirror – We」 today and becomes 「mirror – we」, BUB-597).
// Any wording change in a transcript goes through repair-listening-transcript.mjs with ASR evidence.
export const REVIEWED_EDIT_RULE = 'X1.reviewed-text-edit'

// Only the hyphen or dash itself and the spaces around it change: 「were」→「we’re」 or 「may be」→「maybe」 does not.
function hyphenOnly(before, after) {
  const words = before.split(/ *[-–—]+ */u)
  let at = 0
  return words.length > 1 && words.every((word, index) => {
    if (index) while (/[-–— ]/u.test(after[at] ?? '')) at += 1
    const same = after.startsWith(word, at)
    at += word.length
    return same
  }) && at === after.length
}

/**
 * Takes one earlier listening edit back, so the script reads as printed again (九五 2026-10: carries was heard as carried).
 * The word is named by what the script reads around it now (`context`), and its edit must be the only one that says
 * before → after in that segment. The lecture follows by the same place. Returns a reason when it cannot be done.
 */
export function withdrawListeningEdit(review, lecture, segmentId, { context, before, after }) {
  const mine = (review.listeningEdits ?? []).filter(edit => edit.segmentId === segmentId && !edit.scope && edit.before === after && edit.after === before)
  if (mine.length !== 1) return '这段里没有唯一的一处这样的听力更正'
  const text = lecture?.materials?.[segmentId]?.transcript
  if (text !== undefined) {
    const start = text.indexOf(context) + indexOfWhole(context, before, 0)
    if (!text.includes(context) || text.indexOf(context) !== text.lastIndexOf(context) || indexOfWhole(context, before, 0) < 0) return '讲评原文里找不到唯一的这一处'
    // Tried on a copy: a lecture that cannot follow stays as it was.
    const next = structuredClone(lecture)
    const lost = syncListeningText(next, segmentId, { start, before, after, oldText: text })
    if (lost.length) return `讲评跟不上：${lost.join('、')}`
    Object.assign(lecture, next)
  }
  review.listeningEdits = review.listeningEdits.filter(edit => edit !== mine[0])
  if (!review.listeningEdits.length) delete review.listeningEdits
  return null
}

// A word-edged `before` only matches whole words: `a` → `an` never lands inside `that`.
function indexOfWhole(text, needle, from) {
  // Chinese runs on without spaces, so it has no word edge to keep.
  const word = /(?!\p{Script=Han})[\p{L}\p{N}]/u
  for (let at = text.indexOf(needle, from); at >= 0; at = text.indexOf(needle, at + 1)) {
    const leftOk = !word.test(needle[0]) || at === 0 || !word.test(text[at - 1])
    const end = at + needle.length
    const rightOk = !word.test(needle.at(-1)) || end === text.length || !word.test(text[end])
    if (leftOk && rightOk) return at
  }
  return -1
}

export function reviewedTextEdits(review, finding) {
  const { context, edits, reason, jsonPointer, ownerRef, withdraw, replaces } = finding.detail ?? {}
  if (typeof context !== 'string' || !context || !Array.isArray(edits) || !edits.length) return { reason: '没给出原文片段和改法' }
  if (typeof reason !== 'string' || !/\p{Script=Han}/u.test(reason)) return { reason: '改动要写中文理由' }
  const approved = typeof ownerRef === 'string' && ownerRef.trim() !== ''
  const markOnly = pointer => /^\/listening\//u.test(pointer) || /ModelAnswer/u.test(pointer)
  if (/ModelAnswer/u.test(jsonPointer ?? '') && !approved) return { reason: '范文算答案，改标点也要写明 Owner 批准（detail.ownerRef）' }
  const hits = review.targets.filter(target => !/^\/answers\//u.test(target.jsonPointer)
    && (jsonPointer === undefined ? !markOnly(target.jsonPointer) : target.jsonPointer === jsonPointer))
    .flatMap(target => {
      const found = []
      for (let at = target.before.indexOf(context); at >= 0; at = target.before.indexOf(context, at + 1)) found.push({ target, at })
      return found
    })
  if (hits.length !== 1) return { reason: hits.length ? '这段原文在源稿里出现不止一处' : '源稿里没找到这段原文，可能已改过' }
  const [{ target, at }] = hits
  if (withdraw !== undefined) {
    if (withdraw !== true || !approved) return { reason: '撤回以前的更正要写明 Owner 批准（detail.ownerRef）' }
    const taken = edits.map(({ before, after }) => target.corrections.filter(item => item.after === before && item.before === after
      && item.start >= at && item.start + item.before.length <= at + context.length))
    if (taken.some(list => list.length !== 1) || new Set(taken.flat()).size !== edits.length) return { reason: '这段里没有这样一处以前的更正' }
    return { pointer: target.jsonPointer, edits: taken.map(([{ start, before, after }]) => ({ ruleId: REVIEWED_EDIT_RULE, withdraws: true, start, before: after, after: before,
      category: 'spelling', certainty: 'unambiguous', reason: `${reason}（Owner 批准：${ownerRef}）` })) }
  }
  const planned = []
  let cursor = 0
  for (const { before, after } of edits) {
    const offset = typeof before === 'string' && before ? indexOfWhole(context, before, cursor) : -1
    if (offset < 0 || typeof after !== 'string') return { reason: `改动「${before}」不在原文片段里` }
    const placed = { start: at + offset, before, after }
    const category = isSourceMarkCorrection(before, after) || isStrayBracketRemoval(target, placed) || isLoneBracketRemoval(target, placed) ? 'source_mark'
      // Past a slip of two letters it is another word (原卷 overweight → outweigh): only the Owner allows that.
      // A changed word in a model essay always seals its approval.
      : !/ModelAnswer/u.test(target.jsonPointer) && isSpellingTokenCorrection(before, after) && before.toLowerCase() !== after.toLowerCase()
        && (approved || editDistance(before.toLowerCase(), after.toLowerCase()) <= 2) ? 'spelling'
        : approved && isOwnerEdit(before, after, target.jsonPointer) ? 'owner_edit' : null
    if (markOnly(target.jsonPointer) && !approved && !hyphenOnly(before, after)) return { reason: '听力只接受改连字符、破折号和旁边的空格' }
    if (!category) return { reason: `「${before}」→「${after}」既不是只改标点空格，也不是一个词的拼写，交人工` }
    planned.push({ ruleId: REVIEWED_EDIT_RULE, start: at + offset, before, after, category, certainty: 'unambiguous',
      // The approval travels with the correction, so the sealed review shows who allowed it.
      reason: approved ? `${reason}（Owner 批准：${ownerRef}）` : reason, ...(category === 'owner_edit' ? { ownerRef } : {}) })
    cursor = offset + before.length
  }
  const met = target.corrections.filter(existing => planned.some(edit => overlaps(edit, existing)))
  if (replaces === undefined) return met.length ? { reason: '这一处已有更正' } : { pointer: target.jsonPointer, edits: planned }
  if (replaces !== true || /^\/listening\//u.test(target.jsonPointer)) return { reason: '换掉以前的更正写 replaces: true，听力原文用 withdraw' }
  const whole = existing => planned.some(edit => edit.start <= existing.start && existing.start + existing.before.length <= edit.start + edit.before.length)
  if (!met.length || !met.every(whole)) return { reason: met.length ? '新改法要把以前那处更正整个包住' : '这一处没有以前的更正可换' }
  return { pointer: target.jsonPointer, edits: [...met.map(({ start, before, after, category }) => ({ ruleId: REVIEWED_EDIT_RULE, withdraws: true, replaced: true, start, before: after, after: before,
    category, certainty: 'unambiguous', reason: `换成新的改法：${reason}` })), ...planned] }
}

// Notes and translations a person wrote about a corrected word do not follow by themselves; where the old
// word still stands in a lecture, a person looks. Words under four letters say nothing on their own.
// `skip(value)`: text that still reads as the paper does now.
export function lectureMentions(documents, changes, skip = () => false) {
  const words = [...new Set(changes.flatMap(change => change.edits).filter(({ ruleId, category }) => SPELLING_RULES.has(ruleId) || ruleId === REVIEWED_EDIT_RULE && category !== 'source_mark')
    .map(({ before }) => before).filter(before => /\p{L}{4}/u.test(before)))]
  const found = []
  const walk = (value, at) => {
    if (typeof value === 'string' && !skip(value)) for (const word of words) { if ([word, word[0].toUpperCase() + word.slice(1)].some(form => indexOfWhole(value, form, 0) >= 0)) found.push(`${at}：${word}`) }
    if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) walk(child, `${at}/${key}`)
  }
  for (const [name, document] of Object.entries(documents)) walk(document, name)
  return found
}

// Candidate-bound sidecars keep their content; only the digests of the new candidate change.
export function rebindDigests(text, replacements) {
  let out = text
  for (const [before, after] of replacements) {
    if (before && after && before !== after) out = out.split(before).join(after)
  }
  return out
}

// Listening edits (sport → sports) are anchored by offset in the reviewed transcript, so one behind a mark edit moves
// with its words; applySpellingReview then checks each again, against its words and against what was heard (BUB-750).
// One that meets the edited words has no exact new place: returns false and moves none. So does a segment with a whole
// sentence put back (listeningInsertions): its edits count that sentence, the mark edit does not.
export function moveListeningEdits({ listeningEdits, listeningInsertions }, segmentId, { start, before, after }) {
  const inside = edit => edit.start < start + before.length && edit.start + edit.before.length > start
  if (listeningEdits?.some(edit => edit.segmentId === segmentId && !edit.scope && inside(edit))) return false
  if (before.length === after.length) return true
  if (listeningInsertions?.some(entry => entry.segmentId === segmentId) && listeningEdits?.some(edit => edit.segmentId === segmentId && !edit.scope)) return false
  const behind = (listeningEdits ?? []).filter(edit => edit.segmentId === segmentId && !edit.scope && edit.start + edit.before.length >= start)
  if (behind.some(edit => edit.start <= start + before.length)) return false
  for (const edit of behind) edit.start += after.length - before.length
  return true
}

// A moved listening edit is a new one to the server, which then wants its window to be one the review has today. A clip
// re-cut since (listening-recut) leaves the old window behind: name today's, when exactly one holds what was heard.
// Returns the segments where none does. `sealed` are the same edits before they moved.
export function windowMovedEdits({ listeningEdits }, sealed, groups = []) {
  return (listeningEdits ?? []).filter((edit, index) => {
    if (edit.scope || !sealed[index] || edit.start === sealed[index].start) return false
    const windows = groups.filter(group => group.segmentId === edit.segmentId && group.decision === 'usable').flatMap(group => group.occurrences ?? [])
    if (windows.some(one => one.startSeconds === edit.occurrence.startSeconds && one.endSeconds === edit.occurrence.endSeconds)) return false
    const holding = windows.filter(one => one.startSeconds <= edit.startSeconds && edit.endSeconds <= one.endSeconds)
    if (holding.length !== 1) return true
    edit.occurrence = { startSeconds: holding[0].startSeconds, endSeconds: holding[0].endSeconds }
    return false
  }).map(({ segmentId }) => segmentId)
}

// Where the edited words are in the lecture text: by the words on both sides, or, when a listening edit sits right
// beside them (Ye → Yeah, It), by the words on the other side alone. One side must be found once in both texts.
function placeInLecture(text, oldText, start, length) {
  if (text === oldText) return start
  const once = (value, words) => value.indexOf(words) >= 0 && value.indexOf(words) === value.lastIndexOf(words)
  const both = oldText.slice(Math.max(0, start - 12), start + length + 12)
  if (once(text, both) && once(oldText, both)) return text.indexOf(both) + Math.min(12, start)
  // Words put in (length 0) could go on either side of the listening edit, so one side cannot place them.
  if (text.includes(both) || !length) return null
  for (const from of [start, Math.max(0, start - 24)]) {
    const side = oldText.slice(from, from === start ? start + length + 24 : start + length)
    if (side.length >= length + 12 && once(text, side) && once(oldText, side)) return text.indexOf(side) + start - from
  }
  return null
}

// One mark changed in a listening transcript: the listening lecture keeps the transcript, each sentence's
// text and UTF-16 range, and the quoted evidence. All of them follow the same splice, translations stay.
// The lecture text also carries the listening edits (sport → sports), so offsets may differ from the
// reviewed run: the splice is found by the words around it, which must occur once, unless both texts are the same.
export function syncListeningText(analysis, segmentId, { start, before, after, oldText }) {
  const material = analysis?.materials?.[segmentId]
  if (!material) return []
  const text = material.transcript
  const at = placeInLecture(text, oldText, start, before.length)
  if (at === null) return [`${segmentId} 的讲评原文里找不到唯一的改动处`]
  const end = at + before.length
  const next = text.slice(0, at) + after + text.slice(end)
  const shift = after.length - before.length
  const unresolved = []
  // A quote or sentence that starts or ends inside the edited words has no exact new range.
  // A mark put in at the edge of a sentence, with a space or nothing beyond it, is that sentence's own (experiment → experiment.).
  const mark = !before && /^\S+$/u.test(after), edge = character => /^\s?$/u.test(character ?? '')
  const move = (from, to) => mark && (to === at && edge(text[at]) || from === at && edge(text[at - 1])) ? [from, to + shift]
    : to <= at ? [from, to] : from >= end ? [from + shift, to + shift]
    : from <= at && to >= end ? [from, to + shift] : null
  for (const sentence of material.sentences ?? []) {
    const moved = text.slice(sentence.utf16Start, sentence.utf16End) === sentence.en
      ? move(sentence.utf16Start, sentence.utf16End) : null
    if (!moved) { unresolved.push(sentence.id); continue }
    Object.assign(sentence, { en: next.slice(...moved), utf16Start: moved[0], utf16End: moved[1] })
  }
  for (const id of material.questionIds ?? []) {
    const evidence = analysis.questions?.[id]?.evidence
    const quote = evidence?.quote
    if (!quote) continue
    const places = []
    for (let from = text.indexOf(quote); from >= 0; from = text.indexOf(quote, from + 1)) places.push(from)
    if (places.length && places.every(from => from + quote.length <= at || from >= end)) continue
    // Which of two equal quotes was meant is unknown once the edit touches one of them.
    const moved = places.length === 1 ? move(places[0], places[0] + quote.length) : null
    if (!moved) { unresolved.push(id); continue }
    evidence.quote = next.slice(...moved)
  }
  material.transcript = next
  return unresolved
}
