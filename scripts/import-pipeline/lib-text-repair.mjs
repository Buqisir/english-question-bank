// Text repairs for walk findings (spec docs/cuts/remote-repair, phase 2). Pure functions:
// 1. propose exact source-text-review edits for the golden-text rules a walk routed to repair,
//    through the channels the review validator already admits (golden_typography, source_mark);
// 2. carry those edits into the sealed lectures (exact quotes and code-point offsets);
// 3. rebind the candidate-bound sidecars to the new digests.
// Anything these functions cannot do exactly is returned as skipped, never guessed.
import { isSourceMarkCorrection, TEXT_REVIEW_POLICY, TEXT_REVIEW_POLICY_V4, TEXT_REVIEW_POLICY_V5 } from '../../server/paper-import/spellingReview.mjs'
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
  for (const [ruleId, pattern, replace, reason] of MARK_FIXERS) {
    if (!rules.has(ruleId)) continue
    for (const match of text.matchAll(pattern)) {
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
  return proposeGoldenTypography(text)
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
    const proposed = [...goldenFixes(target.before, rules), ...markFixes(target.before, rules),
      ...(extraEdits.get(target.jsonPointer) ?? [])]
      .sort((a, b) => a.start - b.start)
    const kept = []
    for (const edit of proposed) {
      if ([...target.corrections, ...kept].some(existing => overlaps(edit, existing))) continue
      kept.push(edit)
    }
    if (!kept.length) continue
    // golden_typography needs policy v5; source_mark needs v3 or later.
    if (kept.some(edit => edit.category === 'golden_typography') || !MARK_POLICIES.includes(next.schemaVersion)) {
      next.schemaVersion = TEXT_REVIEW_POLICY_V5
    }
    const oldText = effectiveText(target)
    target.corrections = [...target.corrections, ...kept.map(({ ruleId: _rule, ...edit }) => edit)]
      .sort((a, b) => a.start - b.start)
    target.decision = 'correct'
    changes.push({ jsonPointer: target.jsonPointer, oldText, newText: effectiveText(target), edits: kept })
  }
  return { review: next, changes }
}

// W4: one question's options end with a period in some and not in others. The majority form wins
// (as checkOptionPunctuation in shared/paper-qa/goldenText.mjs picks the odd ones out).
export function optionPunctuationEdits(review, groupIndex, questionIndex) {
  const prefix = `/groups/${groupIndex}/questions/${questionIndex}/options/`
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
  const nextStart = Math.min(range.start, start)
  const nextEnd = range.end >= oldEnd ? range.end + delta : newEnd
  return { ...range, start: nextStart, end: nextEnd, quote: points(newText).slice(nextStart, nextEnd).join('') }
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
              return carrier ? remapRange(range, carrier.region, carrier.text) : range
            })
          }
        }
        for (const sentence of group.selectedLongSentences ?? []) {
          if (sentence.paragraphId !== change.paragraphId) continue
          for (const key of ['sourceText', 'displayText']) {
            if (typeof sentence[key] !== 'string') continue
            const located = locateRegion(change.oldText, region, sentence[key])
            if (!located) {
              if (sentence[key].includes(points(change.oldText).slice(region.start, region.oldEnd).join('') || '\u0000')) {
                unresolved.push(`${where} 长难句 ${sentence.sentenceId} ${key}`)
              }
              continue
            }
            sentence[key] = spliceRegion(sentence[key], located, replacement)
            if (key === 'displayText' && sentence.underlineRanges) {
              const moved = { ...located, newEnd: located.start + points(replacement).length }
              sentence.underlineRanges = sentence.underlineRanges.map(range => remapRange(range, moved, sentence.displayText))
            }
          }
        }
      }
    }
  }
  return unresolved
}

// Plain strings that quote edited text without offsets (evidence signals, option quotes). The
// context-anchored window must match exactly once in a string; offsets elsewhere are left to the
// final projection check, which stops the repair if anything still disagrees.
export function syncQuotedStrings(documents, changes, skipKeys = new Set(['quote', 'start', 'end'])) {
  let count = 0
  const windows = changes.map(change => {
    const region = codePointRegion(change.oldText, change.newText)
    const a = points(change.oldText)
    const b = points(change.newText)
    const from = Math.max(0, region.start - 8)
    return { old: a.slice(from, region.oldEnd + 8).join(''), next: [...a.slice(from, region.start), ...b.slice(region.start, region.newEnd), ...a.slice(region.oldEnd, region.oldEnd + 8)].join('') }
  }).filter(window => window.old !== window.next && points(window.old).length >= 6)
  const visit = node => {
    if (Array.isArray(node)) return node.forEach((item, index) => {
      if (typeof item === 'string') node[index] = replaceOnce(item)
      else visit(item)
    })
    if (!node || typeof node !== 'object') return
    for (const [key, value] of Object.entries(node)) {
      if (skipKeys.has(key)) continue
      if (typeof value === 'string') node[key] = replaceOnce(value)
      else visit(value)
    }
  }
  const replaceOnce = value => {
    let out = value
    for (const window of windows) {
      const at = out.indexOf(window.old)
      if (at === -1 || out.indexOf(window.old, at + 1) !== -1) continue
      out = out.slice(0, at) + window.next + out.slice(at + window.old.length)
      count++
    }
    return out
  }
  for (const document of Object.values(documents)) visit(document)
  return count
}

// Candidate-bound sidecars keep their content; only the digests of the new candidate change.
export function rebindDigests(text, replacements) {
  let out = text
  for (const [before, after] of replacements) {
    if (before && after && before !== after) out = out.split(before).join(after)
  }
  return out
}
