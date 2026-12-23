// Text repairs for walk findings (spec docs/cuts/remote-repair, phase 2). Pure functions:
// 1. propose exact source-text-review edits for the golden-text rules a walk routed to repair,
//    through the channels the review validator already admits (golden_typography, source_mark);
// 2. carry those edits into the sealed lectures (exact quotes and code-point offsets);
// 3. rebind the candidate-bound sidecars to the new digests.
// Anything these functions cannot do exactly is returned as skipped, never guessed.
import { isSourceMarkCorrection, isSpellingTokenCorrection, TEXT_REVIEW_POLICY, TEXT_REVIEW_POLICY_V4, TEXT_REVIEW_POLICY_V5, isOwnerEdit } from '../../server/paper-import/spellingReview.mjs'
import { addressSpans, insideAddress } from '../../shared/paper-qa/goldenText.mjs'
import { proposeGoldenTypography } from '../../shared/paper-qa/goldenTypography.mjs'

const LATIN = 'A-Za-z'
const MARK_POLICIES = [TEXT_REVIEW_POLICY, TEXT_REVIEW_POLICY_V4, TEXT_REVIEW_POLICY_V5]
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
export function planReviewTextEdits(review, rules, extraEdits = new Map()) {
  const next = structuredClone(review)
  const changes = []
  for (const target of next.targets) {
    if (/^\/answers\//u.test(target.jsonPointer)) continue
    const extra = extraEdits.get(target.jsonPointer) ?? []
    // A transcript takes only edits a person pointed at (X1): no page-wide rule rewrites what was heard.
    const proposed = (/^\/listening\/transcript\//u.test(target.jsonPointer)
      ? extra.filter(edit => edit.ruleId === REVIEWED_EDIT_RULE)
      : [...goldenFixes(target.before, rules), ...markFixes(target.before, rules), ...extra])
      .sort((a, b) => a.start - b.start)
    const kept = []
    for (const edit of proposed) {
      if ([...target.corrections, ...kept].some(existing => overlaps(edit, existing))) continue
      kept.push(edit)
    }
    if (!kept.length) continue
    // golden_typography and owner_edit need policy v5; source_mark needs v3 or later.
    if (kept.some(edit => ['golden_typography', 'owner_edit'].includes(edit.category)) || !MARK_POLICIES.includes(next.schemaVersion)) {
      next.schemaVersion = TEXT_REVIEW_POLICY_V5
    }
    const oldText = effectiveText(target)
    // One effective text per added edit, so every lecture region is a single exact edit.
    const steps = [oldText]
    const sealed = target.corrections
    for (let count = 1; count <= kept.length; count++) {
      const partial = [...sealed, ...kept.slice(0, count).map(({ ruleId: _rule, ...edit }) => edit)].sort((a, b) => a.start - b.start)
      steps.push(effectiveText({ ...target, corrections: partial }))
    }
    target.corrections = [...sealed, ...kept.map(({ ruleId: _rule, ...edit }) => edit)].sort((a, b) => a.start - b.start)
    target.decision = 'correct'
    changes.push({ jsonPointer: target.jsonPointer, oldText, newText: effectiveText(target), steps, edits: kept })
  }
  return { review: next, changes }
}

// W4: one question's options end with a period in some and not in others. The majority form wins
// (as checkOptionPunctuation in shared/paper-qa/goldenText.mjs picks the odd ones out).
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
// when jsonPointer names the exact run; a model essay is an answer, so it also needs detail.ownerRef.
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
  const { context, edits, reason, jsonPointer, ownerRef } = finding.detail ?? {}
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
  const planned = []
  let cursor = 0
  for (const { before, after } of edits) {
    const offset = typeof before === 'string' && before ? indexOfWhole(context, before, cursor) : -1
    if (offset < 0 || typeof after !== 'string') return { reason: `改动「${before}」不在原文片段里` }
    const category = isSourceMarkCorrection(before, after) ? 'source_mark'
      // Past a slip of two letters it is another word (原卷 overweight → outweigh): only the Owner allows that.
      : isSpellingTokenCorrection(before, after) && before.toLowerCase() !== after.toLowerCase()
        && (approved || editDistance(before.toLowerCase(), after.toLowerCase()) <= 2) ? 'spelling'
        : approved && isOwnerEdit(before, after) ? 'owner_edit' : null
    if (markOnly(target.jsonPointer) && !(approved && /^\/listening\//u.test(target.jsonPointer)) && !hyphenOnly(before, after)) return { reason: '听力和范文只接受改连字符、破折号和旁边的空格' }
    if (!category) return { reason: `「${before}」→「${after}」既不是只改标点空格，也不是一个词的拼写，交人工` }
    planned.push({ ruleId: REVIEWED_EDIT_RULE, start: at + offset, before, after, category, certainty: 'unambiguous',
      // The approval travels with the correction, so the sealed review shows who allowed it.
      reason: approved ? `${reason}（Owner 批准：${ownerRef}）` : reason, ...(category === 'owner_edit' ? { ownerRef } : {}) })
    cursor = offset + before.length
  }
  if (planned.some(edit => target.corrections.some(existing => overlaps(edit, existing)))) return { reason: '这一处已有更正' }
  return { pointer: target.jsonPointer, edits: planned }
}

// Notes and translations a person wrote about a corrected word do not follow by themselves; where the old
// word still stands in a lecture, a person looks. Words under four letters say nothing on their own.
export function lectureMentions(documents, changes) {
  const words = [...new Set(changes.flatMap(change => change.edits).filter(({ ruleId, category }) => ruleId === REVIEWED_EDIT_RULE && category !== 'source_mark')
    .map(({ before }) => before).filter(before => /\p{L}{4}/u.test(before)))]
  const found = []
  const walk = (value, at) => {
    if (typeof value === 'string') for (const word of words) { if (indexOfWhole(value, word, 0) >= 0) found.push(`${at}：${word}`) }
    if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) walk(child, `${at}/${key}`)
  }
  for (const [name, document] of Object.entries(documents)) walk(document, name)
  return found
}

// --- lectures -------------------------------------------------------------------------------

const points = text => Array.from(text)

// One edited region in code points: old [start, oldEnd) becomes new [start, newEnd).
export function codePointRegion(oldText, newText) {
  const a = points(oldText)
  const b = points(newText)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let tail = 0
  while (tail < a.length - start && tail < b.length - start && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  return { start, oldEnd: a.length - tail, newEnd: b.length - tail }
}

export function remapRange(range, region, newText) {
  const { start, oldEnd, newEnd } = region
  const delta = newEnd - oldEnd
  if (range.end <= start) return range
  if (range.start >= oldEnd) return { ...range, start: range.start + delta, end: range.end + delta, quote: range.quote }
  // A range that wholly contains the edit grows or shrinks with it; one that cuts into the
  // edit cannot be carried exactly (returns null, the caller stops).
  if (range.start > start || range.end < oldEnd) return null
  const nextEnd = range.end + delta
  return { ...range, end: nextEnd, quote: points(newText).slice(range.start, nextEnd).join('') }
}

// Finds the edited region of a paragraph inside another text that quotes it (a completed text
// with filled blanks, a long sentence). The context never crosses a blank marker.
export function locateRegion(oldParagraph, region, carrier, context = 24) {
  const a = points(oldParagraph)
  const fullLeft = a.slice(Math.max(0, region.start - context), region.start).join('')
  const fullRight = a.slice(region.oldEnd, region.oldEnd + context).join('')
  const leftAll = fullLeft.slice(fullLeft.lastIndexOf('_') + 1)
  const rightAll = fullRight.slice(0, fullRight.indexOf('_') === -1 ? fullRight.length : fullRight.indexOf('_'))
  const middle = a.slice(region.start, region.oldEnd).join('')
  // Widest context first; a side shrinks when the carrier words it differently (filled blanks,
  // dropped hints). The match must stay unique and keep at least six characters of context.
  const sizes = [24, 16, 10, 6, 3, 0]
  for (const leftSize of sizes) {
    for (const rightSize of sizes) {
      const left = leftSize ? points(leftAll).slice(-leftSize).join('') : ''
      const right = points(rightAll).slice(0, rightSize).join('')
      if (points(left).length + points(right).length < 6) continue
      const needle = left + middle + right
      const at = carrier.indexOf(needle)
      if (at === -1 || carrier.indexOf(needle, at + 1) !== -1) continue
      const start = points(carrier.slice(0, at + left.length)).length
      return { start, oldEnd: start + points(middle).length }
    }
  }
  return null
}

function spliceRegion(text, located, replacement) {
  const p = points(text)
  return [...p.slice(0, located.start), ...points(replacement), ...p.slice(located.oldEnd)].join('')
}

// changes: [{ paragraphId, oldText, newText }] for edited passage paragraphs.
// Returns the analyses with exact quotes and offsets, and the places it could not carry.
export function syncLectureParagraphs(documents, changes) {
  const unresolved = []
  for (const change of changes) {
    const region = codePointRegion(change.oldText, change.newText)
    const replacement = points(change.newText).slice(region.start, region.newEnd).join('')
    for (const [file, document] of Object.entries(documents)) {
      for (const [groupId, group] of Object.entries(document.groups ?? {})) {
        const teaching = group.teachingContent
        const where = `${file}#${groupId}`
        const carriers = new Map()
        if (teaching) {
          carriers.set(teaching.sourceTextId, { region, text: change.newText })
          for (const completed of teaching.completedSourceTexts ?? []) {
            if (completed.paragraphId !== change.paragraphId) continue
            const located = locateRegion(change.oldText, region, completed.text)
            if (!located) { unresolved.push(`${where} 补全原文 ${completed.textId}`); continue }
            completed.text = spliceRegion(completed.text, located, replacement)
            carriers.set(completed.textId, { region: { ...located, newEnd: located.start + points(replacement).length }, text: completed.text })
          }
          for (const annotation of teaching.annotations ?? []) {
            annotation.sourceRanges = annotation.sourceRanges?.map(range => {
              const carrier = range.paragraphId === change.paragraphId && carriers.get(range.textId)
              const moved = carrier ? remapRange(range, carrier.region, carrier.text) : range
              if (!moved) { unresolved.push(`${where} 标注 ${annotation.annotationId ?? ''} 切进了改动处`); return range }
              return moved
            })
          }
        }
        for (const sentence of group.selectedLongSentences ?? []) {
          if (sentence.paragraphId !== change.paragraphId) continue
          // Does this sentence cover the edit? Its source text sits once in the old paragraph.
          const at = typeof sentence.sourceText === 'string' ? change.oldText.indexOf(sentence.sourceText) : -1
          if (at === -1 || change.oldText.indexOf(sentence.sourceText, at + 1) !== -1) {
            unresolved.push(`${where} 长难句 ${sentence.sentenceId} 在段落里定位不唯一`)
            continue
          }
          const from = points(change.oldText.slice(0, at)).length
          const to = from + points(sentence.sourceText).length
          // An edit touching the boundary from outside (e.g. a space inserted just before the
          // sentence) is not part of it; one that straddles the boundary cannot be carried.
          if (region.oldEnd <= from || region.start >= to) continue
          if (region.start < from || region.oldEnd > to) {
            unresolved.push(`${where} 长难句 ${sentence.sentenceId} 跨过了改动处的边界`)
            continue
          }
          // The source text is an exact slice of the paragraph, so it follows by offset.
          sentence.sourceText = points(change.newText).slice(from, to + region.newEnd - region.oldEnd).join('')
          for (const key of ['displayText']) {
            if (typeof sentence[key] !== 'string') continue
            const located = locateRegion(change.oldText, region, sentence[key])
            if (!located) {
              unresolved.push(`${where} 长难句 ${sentence.sentenceId} ${key}`)
              continue
            }
            sentence[key] = spliceRegion(sentence[key], located, replacement)
            if (key === 'displayText' && sentence.underlineRanges) {
              const moved = { ...located, newEnd: located.start + points(replacement).length }
              sentence.underlineRanges = sentence.underlineRanges.map(range => {
                const next = remapRange(range, moved, sentence.displayText)
                if (!next) { unresolved.push(`${where} 长难句 ${sentence.sentenceId} 划线切进了改动处`); return range }
                return next
              })
            }
          }
        }
      }
    }
  }
  return unresolved
}

// Candidate-bound sidecars keep their content; only the digests of the new candidate change.
export function rebindDigests(text, replacements) {
  let out = text
  for (const [before, after] of replacements) {
    if (before && after && before !== after) out = out.split(before).join(after)
  }
  return out
}

// Listening edits (sport → sports) are anchored by offset in the reviewed transcript. A mark edit before one
// moves its place, and an insertion there would land wrong without any other check noticing.
export function listeningEditMoved(listeningEdits, segmentId, { start, before, after }) {
  return before.length !== after.length && (listeningEdits ?? []).some(edit =>
    edit.segmentId === segmentId && !edit.scope && edit.start >= start)
}

// One mark changed in a listening transcript: the listening lecture keeps the transcript, each sentence's
// text and UTF-16 range, and the quoted evidence. All of them follow the same splice, translations stay.
// The lecture text also carries the listening edits (sport → sports), so offsets may differ from the
// reviewed run: the splice is found by the words around it, which must occur once.
export function syncListeningText(analysis, segmentId, { start, before, after, oldText }) {
  const material = analysis?.materials?.[segmentId]
  if (!material) return []
  const text = material.transcript
  const contextStart = Math.max(0, start - 12)
  const context = oldText.slice(contextStart, start + before.length + 12)
  const found = text.indexOf(context)
  if (found < 0 || text.indexOf(context, found + 1) >= 0) return [`${segmentId} 的讲评原文里找不到唯一的改动处`]
  const at = found + start - contextStart
  const end = at + before.length
  const next = text.slice(0, at) + after + text.slice(end)
  const shift = after.length - before.length
  const unresolved = []
  // A quote or sentence that starts or ends inside the edited words has no exact new range.
  const move = (from, to) => to <= at ? [from, to] : from >= end ? [from + shift, to + shift]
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
