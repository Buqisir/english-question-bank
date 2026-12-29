#!/usr/bin/env node
// Split a `review.mjs prepare-spelling` request into group-aligned parts that independent
// reviewers can complete in parallel, then merge them back into one report for
// `review.mjs finalize-spelling`. Every judgement stays with the reviewer; the merge only
// checks closure and exact offsets so a malformed part fails before finalize does.
//
//   split <request.json> --out <dir> [--parts 5]
//   merge <request.json> --out <dir> --output <review.json>
//   merge <request.json> --out <dir> --part N           check one part only; writes nothing
//   auto <request.json> --flags <dir> --output <review.json> [--paper-dir <dir>] [--hold <held.json>]
//
// `auto` builds the complete report from the source flags OCR proofreaders record while
// reading every page (ocr-proofread-rules.md) plus the policy's mechanical punctuation and
// whitespace classes, and under source-text-review-v5 the golden quote/dash typography
// (shared/paper-qa/goldenTypography.mjs). The proofreaders own every spelling/grammar/uncertain judgement.
// With --hold they only point at spelling and grammar: those go to the list of print errors, where the
// orchestrator and the Owner decide (BUB-754), and come back as flags with `list` and `pointers`.
// Source emphasis comes from the paper's retained evidence (default: papers/<paperId>).
// Mechanical edits crossing a mark are skipped; authored edits stay in the report.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pointersOfPlace } from './lib-blind-solve-places.mjs'
import { findAnchor, repeatsOf } from './lib-printed-edit.mjs'
import { MARK_POLICIES } from './lib-text-repair.mjs'
import { crossesSourceEmphasis, loadSpellingSourceEmphasis, markEditClearOfEmphasis } from './spelling-source-emphasis.mjs'
import { isSourceMarkCorrection, isSpellingTokenCorrection, TEXT_REVIEW_POLICY_V5 } from '../../server/paper-import/spellingReview.mjs'
import { proposeGoldenTypography } from '../../shared/paper-qa/goldenTypography.mjs'
import { notesComeOffCleanly, printedNoteSpan, segmentNumber } from '../../shared/paper-qa/printedNotes.mjs'

const TRANSCRIPT = /^\/listening\/transcript\/\d+\/text$/u

function fail(message) {
  console.error(message)
  process.exit(1)
}

function option(name, fallback = null) {
  const index = process.argv.indexOf(name)
  return index === -1 ? fallback : process.argv[index + 1]
}

function readJson(file) {
  if (!existsSync(file)) fail(`Missing file: ${file}`)
  return JSON.parse(readFileSync(file, 'utf8'))
}

function bucketOf(pointer) {
  const parts = pointer.split('/')
  return parts[1] === 'groups' ? `/groups/${parts[2]}` : `/${parts[1]}`
}

// English dash typography is the one mechanical v3 punctuation class; the reviewer still
// decides whether each suggestion is a real English-context dash.
const DASH = /[A-Za-z0-9]+[)”’']? *— *[(“‘']?[A-Za-z0-9]+/gu

function split(requestPath) {
  const request = readJson(requestPath)
  const out = path.resolve(option('--out') || fail('split requires --out <dir>'))
  const count = Number(option('--parts', '5'))
  const groups = request.materialization?.groups || []
  const buckets = new Map()
  for (const target of request.report.targets) {
    const key = bucketOf(target.jsonPointer)
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(target)
  }
  const weight = (targets) => targets.reduce((sum, target) => sum + target.before.length + 40, 0)
  const total = [...buckets.values()].reduce((sum, targets) => sum + weight(targets), 0)
  const parts = [[]]
  let filled = 0
  for (const [key, targets] of buckets) {
    if (filled >= total / count && parts.length < count) {
      parts.push([])
      filled = 0
    }
    parts.at(-1).push(key)
    filled += weight(targets)
  }
  mkdirSync(out, { recursive: true })
  const written = parts.map((keys, index) => {
    const file = path.join(out, `part-${index + 1}.json`)
    if (existsSync(file)) fail(`Refusing to overwrite reviewed part: ${file}`)
    const targets = keys.flatMap((key) => buckets.get(key)).map((target) => {
      const suggestions = [...target.before.matchAll(DASH)].map((match) => ({
        start: match.index,
        before: match[0],
        after: match[0].replace(/ *— */u, ' – '),
        category: 'punctuation',
      }))
      return { ...target, ...(suggestions.length ? { dashSuggestions: suggestions } : {}) }
    })
    writeJson(file, {
      part: index + 1,
      buckets: keys.map((key) => ({
        bucket: key,
        slotId: key.startsWith('/groups/') ? groups[Number(key.split('/')[2])]?.slotId || null : key.slice(1),
      })),
      instructions: request.instructions,
      targets,
    })
    return { file, buckets: keys, targets: targets.length }
  })
  console.log(JSON.stringify({ ok: true, parts: written }, null, 2))
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}

function merge(requestPath) {
  const request = readJson(requestPath)
  const out = path.resolve(option('--out') || fail('merge requires --out <dir>'))
  const only = option('--part')
  const output = only ? null : path.resolve(option('--output') || fail('merge requires --output <review.json>'))
  const reviewed = new Map()
  const names = readdirSync(out).filter((file) => (only ? file === `part-${only}.json` : /^part-\d+\.json$/u.test(file)))
  for (const name of names.sort()) {
    for (const target of readJson(path.join(out, name)).targets) {
      if (reviewed.has(target.jsonPointer)) fail(`${target.jsonPointer} appears in two parts`)
      reviewed.set(target.jsonPointer, target)
    }
  }
  const problems = []
  const scope = only ? request.report.targets.filter((target) => reviewed.has(target.jsonPointer)) : request.report.targets
  const targets = scope.map((target) => {
    const done = reviewed.get(target.jsonPointer)
    if (!done) {
      problems.push(`${target.jsonPointer}: not reviewed`)
      return target
    }
    if (done.before !== target.before) problems.push(`${target.jsonPointer}: before text was edited`)
    if (!['unchanged', 'correct', 'uncertain'].includes(done.decision)) {
      problems.push(`${target.jsonPointer}: decision is ${done.decision}`)
    }
    const corrections = Array.isArray(done.corrections) ? done.corrections : []
    if (done.decision === 'unchanged' && corrections.length) problems.push(`${target.jsonPointer}: unchanged with corrections`)
    if (done.decision === 'correct' && !corrections.length) problems.push(`${target.jsonPointer}: correct without corrections`)
    if (done.decision !== 'unchanged' && !String(done.note || '').trim()) problems.push(`${target.jsonPointer}: note is required`)
    let previousEnd = 0
    for (const correction of [...corrections].sort((left, right) => left.start - right.start)) {
      if (target.before.slice(correction.start, correction.start + correction.before.length) !== correction.before) {
        problems.push(`${target.jsonPointer}: correction "${correction.before}" is not at offset ${correction.start}`)
      }
      if (correction.start < previousEnd) problems.push(`${target.jsonPointer}: corrections overlap`)
      previousEnd = correction.start + correction.before.length
      if (!correction.before || correction.after === correction.before) problems.push(`${target.jsonPointer}: empty correction`)
    }
    return {
      ...target,
      decision: done.decision,
      note: done.note || '',
      corrections: corrections.map(({ start, before, after, category, certainty = 'unambiguous', reason }) =>
        ({ start, before, after, category, certainty, reason })),
    }
  })
  if (reviewed.size !== scope.length || (!only && reviewed.size !== request.report.targets.length)) {
    problems.push('parts contain targets that are not in the request')
  }
  if (problems.length) fail(`Spelling parts are not complete:\n${problems.slice(0, 40).join('\n')}`)
  const count = (decision) => targets.filter((target) => target.decision === decision).length
  if (only) {
    console.log(JSON.stringify({ ok: true, part: Number(only), targets: targets.length,
      unchanged: count('unchanged'), correct: count('correct'), uncertain: count('uncertain') }, null, 2))
    return
  }
  writeJson(output, {
    ...request.report,
    reviewedBy: 'import_agent',
    reviewedAt: new Date().toISOString(),
    targets,
  })
  console.log(JSON.stringify({
    ok: true,
    output,
    targets: targets.length,
    unchanged: count('unchanged'),
    correct: count('correct'),
    uncertain: count('uncertain'),
  }, null, 2))
}

// Mirrors normalizeReviewedPunctuation in server/paper-import/spellingReview.mjs, which
// finalize-spelling applies to every punctuation correction's `before`.
function normalizePunctuation(text) {
  return text.replace(/ *[—–] */gu, (match, offset, original) => {
    const left = original.slice(0, offset).match(/(?<![\p{L}\p{N}])([A-Za-z0-9]+)[)”’']?$/u)?.[1]
    const right = original.slice(offset + match.length).match(/^[(“‘']?([A-Za-z0-9]+)(?![\p{L}\p{N}])/u)?.[1]
    return left && right && /[A-Za-z]/u.test(left + right) ? ' – ' : match
  })
    .replace(/(?<=[A-Za-z0-9]) *“/gu, ' “')
    .replace(/” *(?=[A-Za-z0-9])/gu, '” ')
    .replace(/“ +/gu, '“')
    .replace(/ +”/gu, '”')
    .replace(/([A-Za-z]) *['’] *(t|s|re|ll|ve|d|m)(?![\p{L}\p{N}'’-])/giu, '$1’$2')
}

const PUNCTUATION_SPANS = [
  /[A-Za-z0-9]+[)”’']? *[—–] *[(“‘']?[A-Za-z0-9]+/gu,
  /[A-Za-z0-9] *“/gu,
  /” *[A-Za-z0-9]/gu,
  /“ +/gu,
  / +”/gu,
  /[A-Za-z] *['’] *(?:t|s|re|ll|ve|d|m)(?![\p{L}\p{N}'’-])/giu,
]
const GRAMMAR_WORDS = /^[A-Za-z]+(?:['’][A-Za-z]+)*['’]?(?: [A-Za-z]+(?:['’][A-Za-z]+)*['’]?)*$/u
const WORD_CHAR = /[\p{L}\p{N}'’_-]/u

// v5 golden typography after the v3 mechanical classes: an edit overlapping one of them is
// dropped (the v3 edit already fixes that mark, e.g. a contraction apostrophe).
function withGoldenTypography(text, corrections) {
  const overlaps = (proposal) => corrections.some((correction) => proposal.start < correction.start + correction.before.length
    && correction.start < proposal.start + proposal.before.length)
  return [...corrections, ...proposeGoldenTypography(text).filter((proposal) => !overlaps(proposal))
    .map(({ start, before, after, reason }) => ({ start, before, after, category: 'golden_typography', certainty: 'unambiguous', reason }))]
}

function mechanicalCorrections(text) {
  const spans = PUNCTUATION_SPANS
    .flatMap((pattern) => [...text.matchAll(pattern)].map((match) => [match.index, match.index + match[0].length]))
    .filter(([start, end]) => normalizePunctuation(text.slice(start, end)) !== text.slice(start, end))
    .sort((left, right) => left[0] - right[0])
  const merged = []
  for (const span of spans) {
    const last = merged.at(-1)
    if (last && span[0] < last[1]) last[1] = Math.max(last[1], span[1])
    else merged.push([...span])
  }
  const corrections = []
  for (const [start, end] of merged) {
    const before = text.slice(start, end)
    const after = normalizePunctuation(before)
    if (after === before) continue
    corrections.push({ start, before, after, category: 'punctuation', certainty: 'unambiguous',
      reason: /[—–]/u.test(before)
        ? `“${before}”的破折号两侧均为英文词语，按规则改为两侧各一空格的 en dash。`
        : /['’]/u.test(before) ? `“${before}”的缩写或所有格统一用弯撇号，撇号前后不留空格。`
        : `“${before}”的弯引号与相邻英文词之间的空格按规则统一。` })
  }
  for (const match of text.matchAll(/(?<=\S) {2,}(?=\S)/gu)) {
    const end = match.index + match[0].length
    if (merged.some(([start, stop]) => match.index < stop && start < end)) continue
    corrections.push({ start: match.index, before: match[0], after: ' ', category: 'whitespace',
      certainty: 'unambiguous', reason: '词间连续空格按规则合并为一个空格。' })
  }
  return corrections
}

// `context` is an optional longer verbatim snippet that pins a short quote (a name, a
// one-word insertion point) to one place; the correction itself stays the minimal quote.
function occurrences(text, flag, wholeWords, allowWrapped = false) {
  const needle = flag.context ?? flag.quote
  const offset = flag.context === undefined ? 0 : flag.context.indexOf(flag.quote)
  const found = []
  for (let index = text.indexOf(needle); index !== -1; index = text.indexOf(needle, index + 1)) {
    const start = index + offset
    if (!wholeWords || (!WORD_CHAR.test(text[start - 1] ?? '') && !WORD_CHAR.test(text[start + flag.quote.length] ?? ''))) {
      found.push(start)
    }
  }
  // Uncertain notes preserve source text and need no correction offsets. OCR
  // line wrapping may split their verbatim phrase across whitespace. Actual
  // spelling/grammar corrections retain the literal matching requirement.
  if (allowWrapped && !wholeWords && !found.length && /\s/u.test(needle)) {
    const pattern = needle.split(/\s+/u)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('\\s+')
    for (const match of text.matchAll(new RegExp(pattern, 'gu'))) found.push(match.index + offset)
  }
  return found
}

export function findSourceFlagTargets(targets, flag) {
  const uncertain = flag.decision === 'uncertain'
  const locate = (allowWrapped) => targets
    .map((target) => ({ target, at: occurrences(target.before, flag, !uncertain && !['source_mark', 'not_recorded'].includes(flag.category), allowWrapped) }))
    .filter(({ at }) => at.length)
  const exact = locate(false)
  // Preserve every existing literal binding. Only rescue an otherwise missing
  // uncertain note; never broaden a successful historical mapping.
  return exact.length || !uncertain ? exact : locate(true)
}

// Notes flagged line by line that stand under one another go as one.
function joinedLines(text, notes) {
  const runs = []
  const wholeLine = ({ start, end }) => (start === 0 || text[start - 1] === '\n') && (end === text.length || text[end] === '\n')
  for (const note of [...notes].sort((left, right) => left.start - right.start)) {
    const last = runs.at(-1)
    if (last && note.start >= last.end && wholeLine(last) && wholeLine(note) && /^\s*\n\s*$/u.test(text.slice(last.end, note.start))) Object.assign(last, { end: note.end, reason: last.reason === note.reason ? last.reason : `${last.reason}；${note.reason}` })
    else runs.push({ ...note })
  }
  return runs
}

// The flagged words with a few around them, as one line of the list.
function heldFlag({ jsonPointer, before: text }, index, { quote, after, reason, page = null }) {
  const start = text.lastIndexOf(' ', Math.max(0, index - 20)) + 1, next = text.indexOf(' ', index + quote.length + 20)
  const around = text.slice(index - start > 60 ? index : start, next === -1 ? text.length : next)
  return { pointer: jsonPointer, page, quote: around.split('\n').find(line => line.includes(quote)) ?? quote, problem: reason.trim(), suggestion: `${quote} → ${after}` }
}

function auto(requestPath) {
  const request = readJson(requestPath)
  const paperDir = path.resolve(option('--paper-dir') || fileURLToPath(new URL(`./papers/${request.paperId}/`, import.meta.url)))
  const emphasis = loadSpellingSourceEmphasis(paperDir, request)
  const flagsDir = path.resolve(option('--flags') || fail('auto requires --flags <dir>'))
  const output = path.resolve(option('--output') || fail('auto requires --output <review.json>'))
  if (existsSync(output)) fail(`Refusing to overwrite: ${output}`)
  const flags = readdirSync(flagsDir).filter((name) => name.endsWith('.json')).sort()
    .flatMap((name) => (readJson(path.join(flagsDir, name)).flags || []).map((flag) => ({ ...flag, file: name })))
  const problems = []
  const holdFile = option('--hold'), held = []
  const applied = new Map(request.report.targets.map((target) => [target.jsonPointer, { corrections: [], listed: [], notRecorded: [], notes: [], reasons: [] }]))
  const byPointer = new Map(request.report.targets.map(({ jsonPointer, before }) => [jsonPointer, before]))
  const mapping = []
  const ignoredAnswerFlags = [], missedList = []
  for (const flag of flags) {
    const label = `${flag.file} “${flag.quote}”`
    const uncertain = flag.decision === 'uncertain'
    if (flag.list) {
      const { anchor } = flag, printedOf = pointer => byPointer.get(pointer)
      const { pointers, also } = pointersOfPlace(request.materialization, [...byPointer.keys()], flag)
      const main = findAnchor(anchor, { materialization: request.materialization, printedOf, pointers })
      // The drafts changed there since: `finish` asks about the entry again, so nothing is lost.
      if (!main) { missedList.push(`${flag.list}（${anchor.before} → ${anchor.after}）`); continue }
      const { spots, missed } = repeatsOf(anchor, also, printedOf)
      missedList.push(...missed.map(pointer => `${flag.list} 在 ${pointer} 的重复处`))
      for (const { pointer, start } of [main, ...spots]) {
        applied.get(pointer).listed.push({ start, before: anchor.before, after: anchor.after, category: anchor.category, certainty: 'unambiguous', reason: flag.reason, ...(anchor.ownerRef ? { ownerRef: anchor.ownerRef } : {}) })
      }
      mapping.push({ flag: flag.list, decision: 'correct', targets: [main, ...spots].map(({ pointer }) => pointer) })
      continue
    }
    if (typeof flag.quote !== 'string' || !flag.quote.trim()) { problems.push(`${label}: quote is empty`); continue }
    if (flag.context !== undefined && (typeof flag.context !== 'string' || !flag.context.includes(flag.quote))) {
      problems.push(`${label}: context must be verbatim text containing the quote`)
      continue
    }
    if (uncertain) {
      if (!String(flag.note || '').trim()) { problems.push(`${label}: uncertain flag needs a Chinese note`); continue }
    } else if (flag.category === 'not_recorded') {
      if (request.report.schemaVersion !== TEXT_REVIEW_POLICY_V5) { problems.push(`${label}: not_recorded needs ${TEXT_REVIEW_POLICY_V5}, this review is ${request.report.schemaVersion}`); continue }
      if (Object.hasOwn(flag, 'after') || !/\p{Script=Han}/u.test(flag.reason ?? '')) { problems.push(`${label}: not_recorded takes no "after" and needs a Chinese reason`); continue }
    } else {
      const spelling = flag.category === 'spelling'
      const sourceMark = flag.category === 'source_mark'
      if (!spelling && !sourceMark && flag.category !== 'grammar') { problems.push(`${label}: category must be spelling, grammar, source_mark or not_recorded`); continue }
      if (sourceMark ? !isSourceMarkCorrection(flag.quote, flag.after) || !/\p{Script=Han}/u.test(flag.reason ?? '')
        : spelling ? !isSpellingTokenCorrection(flag.quote, flag.after)
        : !GRAMMAR_WORDS.test(flag.quote) || !GRAMMAR_WORDS.test(String(flag.after))) {
        problems.push(`${label}: ${flag.category} quote/after must be ${spelling ? 'one whole spelling token with unchanged digit strings' : 'English words and spaces only'}`)
        continue
      }
      if (flag.quote.toLowerCase() === String(flag.after).toLowerCase() || !String(flag.reason || '').trim()) {
        problems.push(`${label}: needs a real change and a Chinese reason`)
        continue
      }
    }
    const notRecorded = !uncertain && flag.category === 'not_recorded'
    const hits = findSourceFlagTargets(notRecorded ? request.report.targets.filter(({ jsonPointer }) => TRANSCRIPT.test(jsonPointer)) : request.report.targets, flag)
    // An answer-page flag (a model essay's own slip) may have no reviewable target: warn, keep
    // going (太原 2025 二模: one such flag stopped the whole step).
    if (!hits.length && /^(?:official-)?answers?-/u.test(String(flag.page ?? ''))) { ignoredAnswerFlags.push(label); continue }
    if (!hits.length) { problems.push(`${label}: not found in any target`); continue }
    const hold = holdFile && !uncertain && ['spelling', 'grammar'].includes(flag.category)
    const inBody = new Set(hits.flatMap(({ target }) => target.jsonPointer.match(/^\/groups\/\d+(?=\/blocks\/)/u)?.[0] ?? []))
    for (const { target, at } of hits) {
      // The second copy of such words follows the first.
      if (hold && inBody.has(target.jsonPointer.match(/^\/groups\/\d+/u)?.[0]) && /^\/groups\/\d+\/(?:writingTask\/(?:material|starters|givenSkeleton)\/|questions\/\d+\/prompt$)/u.test(target.jsonPointer)) continue
      const index = at.length === 1 ? at[0] : at[(flag.occurrence ?? 0) - 1]
      if (index === undefined) { problems.push(`${label}: occurs ${at.length} times in ${target.jsonPointer}; add a longer "context"`); continue }
      const slot = applied.get(target.jsonPointer)
      if (hold) held.push(heldFlag(target, index, flag))
      else if (uncertain) slot.notes.push(flag.note.trim())
      else if (notRecorded) slot.notRecorded.push({ start: index, end: index + flag.quote.length, reason: flag.reason.trim() })
      else {
        slot.corrections.push({ start: index, before: flag.quote, after: flag.after, category: flag.category,
          certainty: 'unambiguous', reason: flag.reason.trim() })
        slot.reasons.push(flag.reason.trim())
      }
    }
    mapping.push({ flag: label, decision: hold ? 'held' : uncertain ? 'uncertain' : 'correct', targets: hits.map(({ target }) => target.jsonPointer) })
  }
  const skippedMechanical = []
  const crossingAgentCorrections = []
  const targets = request.report.targets.map((target) => {
    const slot = applied.get(target.jsonPointer)
    // A change of the list was judged over the reviewed text, so it already holds what it covers;
    // of two over the same words the later one was judged last.
    const meets = (left, right) => left.start < right.start + right.before.length && right.start < left.start + left.before.length
    const listed = [...slot.listed].reverse().sort((left, right) => right.before.length - left.before.length).reduce((kept, edit) => kept.some(other => meets(other, edit)) ? kept : [...kept, edit], [])
    slot.corrections = [...slot.corrections.filter(edit => !listed.some(other => meets(other, edit))), ...listed]
    slot.reasons.push(...listed.map(({ reason }) => reason))
    for (const { start: at, end, reason } of joinedLines(target.before, slot.notRecorded)) {
      const span = printedNoteSpan(target.before, target.before.slice(at, end), at, segmentNumber(target.jsonPointer))
      if (!span) { problems.push(`${target.jsonPointer}: “${target.before.slice(at, end)}” is not a printed note: name whole lines, or one whole bracket or mark inside a line`); continue }
      // What stands in a note goes with it.
      slot.corrections = slot.corrections.filter(edit => edit.start < span.start || edit.start + edit.before.length > span.start + span.before.length)
      slot.corrections.push({ ...span, after: '', category: 'not_recorded', certainty: 'unambiguous', reason })
      slot.reasons.push(reason)
    }
    const cleared = slot.corrections.filter(({ category }) => category === 'not_recorded')
    if (cleared.length && !notesComeOffCleanly(target.before, cleared)) problems.push(`${target.jsonPointer}: without the not_recorded notes two words run together or nothing is left`)
    const ranges = emphasis.get(target.jsonPointer) || []
    const mechanical = request.report.schemaVersion === TEXT_REVIEW_POLICY_V5
      ? withGoldenTypography(target.before, mechanicalCorrections(target.before)) : mechanicalCorrections(target.before)
    let narrowed = false
    const mechanicalCorrectionsKept = mechanical.flatMap(correction => {
      // A whole-token source correction owns any intersecting typography.
      if (slot.corrections.some(edit => correction.start < edit.start + edit.before.length
        && edit.start < correction.start + correction.before.length)) return []
      if (!crossesSourceEmphasis(correction, ranges)) return [correction]
      const clear = MARK_POLICIES.includes(request.report.schemaVersion) ? markEditClearOfEmphasis(correction, ranges) : null
      if (clear) { narrowed = true; return [clear] }
      skippedMechanical.push({ jsonPointer: target.jsonPointer, correction, ranges })
      return []
    })
    for (const correction of slot.corrections) {
      if (crossesSourceEmphasis(correction, ranges)) crossingAgentCorrections.push({ jsonPointer: target.jsonPointer, correction, ranges })
    }
    const skipped = skippedMechanical.some(item => item.jsonPointer === target.jsonPointer)
    const corrections = [...mechanicalCorrectionsKept, ...slot.corrections]
      .sort((left, right) => left.start - right.start)
    for (let index = 1; index < corrections.length; index++) {
      const previous = corrections[index - 1]
      if (corrections[index].start < previous.start + previous.before.length) {
        problems.push(`${target.jsonPointer}: “${previous.before}” overlaps “${corrections[index].before}”`)
      }
    }
    const typography = narrowed || corrections.some((correction) => ['punctuation', 'whitespace', 'golden_typography'].includes(correction.category))
    const decision = slot.notes.length ? 'uncertain' : corrections.length ? 'correct' : 'unchanged'
    const note = [...new Set([...slot.notes, ...slot.reasons,
      ...(skipped ? ['跨强调边界，保留原排印'] : []),
      ...(typography ? ['统一英文语境中的破折号、引号空格或词间空格排印。'] : [])])].join('；')
    return { ...target, decision, note, corrections }
  })
  if (problems.length) fail(`Source flags need attention before the report can be built:\n${problems.join('\n')}`)
  if (holdFile) writeFileSync(holdFile, `${JSON.stringify(held, null, 2)}\n`)
  writeJson(output, { ...request.report, reviewedBy: 'import_agent', reviewedAt: new Date().toISOString(), targets })
  const count = (decision) => targets.filter((target) => target.decision === decision).length
  console.log(JSON.stringify({ ok: true, output, targets: targets.length, unchanged: count('unchanged'),
    correct: count('correct'), uncertain: count('uncertain'),
    mechanical: targets.reduce((sum, target) => sum + target.corrections.filter((correction) =>
      ['punctuation', 'whitespace', 'golden_typography'].includes(correction.category)).length, 0),
    skippedMechanical, crossingAgentCorrections, ignoredAnswerFlags,
    flags: mapping }, null, 2))
  if (missedList.length) console.error(`⚠ 清单里这几处的底稿变了，这次没改，finish 会再问：${missedList.join('；')}`)
  if (ignoredAnswerFlags.length) console.error(`⚠ 答案页 flag 在可审文字里找不到，已忽略（只告警）：${ignoredAnswerFlags.join('；')}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, requestPath] = process.argv.slice(2)
  if (command === 'split' && requestPath) split(path.resolve(requestPath))
  else if (command === 'merge' && requestPath) merge(path.resolve(requestPath))
  else if (command === 'auto' && requestPath) auto(path.resolve(requestPath))
  else fail('Usage: text-review-parts.mjs <split|merge|auto> <request.json> [--out <dir>] [--parts N] [--flags <dir>] [--output <review.json>] [--paper-dir <dir>]')
}
