import { splitSentences } from '../../shared/paper-selection/segmentation.mjs'
import { hashPhraseBlock, indexPhraseOccurrence, locatePhraseOccurrence,
  normalizePhraseText } from '../../shared/paper-dictionary/phraseOccurrence.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { inlineText } from '../agent-api/agentPassage.mjs'
import { isPartsOnlyForm, isStandardSearchForm } from './store.mjs'

export const fold = text => normalizePhraseText(text).text.toLowerCase().replace(/^([ap])\.\s*m\.?$/u, '$1.m.')
export const tokens = text => [...text.matchAll(/[ap]\.\s*m\.?(?!\.?[\p{L}\p{M}\p{N}])|\p{L}[\p{L}\p{M}\p{N}]*(?:['‘’-][\p{L}\p{M}\p{N}]+)*(?:['’](?<=s['’]))?|\p{N}+|[^\s]/giu)]
const slotWord = /^[\p{Script=Latin}\d][\p{Script=Latin}\p{M}\d'-]*$/u
const possessive = /^(?:my|your|his|her|its|our|their|one's|.+(?:'s|s'))$/u
const empty = /\b(?:grammar-fill)\b/u
const gap = /__+[\s\d]*__+|_{3,}|_{2,}\s*\d+\s*_{2,}/u

// ambiguous: keep every candidate of a form shared by several entries (flagged) instead of
// dropping the occurrence. strays: also return letter tokens that no word entry knows.
// sharedForms (ambiguous mode only): forms listed in otter-data/shared-forms.json give every listed entry as a
// candidate instead of letting the entry with that exact headword take the occurrence.
// 单词只收课标词条（lists 含 3000/3100）和教材黑体词条（textbookLists，如人教版 2019 的 beg、framework）；
// 其余单词词条（ECDICT 超纲词等）只供查词，不进出现索引。
export const indexedWordEntry = entry => entry.lists?.some(list => list === '3000' || list === '3100')
  || Boolean(entry.textbookLists?.length)

export function matcher(entries, options) {
  const steps = matcherSteps(entries, options)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

// The same, yielding every 250 entries while it builds the form indexes, so the server can build it a few
// milliseconds at a time.
export function* matcherSteps(entries, { ambiguous = false, strays = false, sharedForms = {} } = {}) {
  const wordIndex = new Map()
  const phraseIndex = new Map()
  const formsOf = entry => [entry.headword, ...entry.variants,
    ...entry.forms.filter(({ tags }) => isStandardSearchForm(tags) && !isPartsOnlyForm(tags)).map(({ form }) => form)]
  let built = 0
  for (const entry of entries.values()) {
    if (++built % 250 === 0) yield
    if (entry.kind === 'phrase') {
      const patterns = [...entry.pattern?.alternatives ?? [], ...formsOf(entry).map(text =>
        tokens(fold(text)).map(([token]) => token === "one's" ? { slot: token } : token))]
      for (const pattern of patterns) {
        const first = typeof pattern[0] === 'string' ? fold(pattern[0]) : null
        if (!phraseIndex.has(first)) phraseIndex.set(first, [])
        phraseIndex.get(first).push({ entry, pattern })
      }
    } else if (indexedWordEntry(entry)) {
      for (const form of formsOf(entry)) {
        const key = fold(form)
        if (!wordIndex.has(key)) wordIndex.set(key, new Set())
        wordIndex.get(key).add(entry)
      }
    }
  }
  // steps(paperId, block) yields after each sentence, so one very long block (a whole article merged into
  // one paragraph) still gives the event loop back; the plain call runs it to the end.
  function* steps(paperId, block) {
    const { raw, groupId, kind, id, hash } = block
    const source = { paperId, groupId, [kind === 'paragraph' ? 'paragraphId' : 'questionId']: id, blockHash: hash }
    const rows = new Map()
    const strayRows = []
    const normalized = normalizePhraseText(raw)
    for (const [i, sentence] of splitSentences(raw).entries()) {
      const text = sentence.text.trim()
      if (!text || (empty.test(groupId) && gap.test(text))) continue
      const origin = sentence.start + sentence.text.length - sentence.text.trimStart().length
      const skip = text.match(/^\([a-z -]+\)\s*/iu)?.[0].length ?? 0
      const items = tokens(text).filter(t => t.index >= skip).map(t =>
        ({ word: fold(t[0]), start: origin + t.index, end: origin + t.index + t[0].length }))
      const add = (entry, fixed, extra) => {
        const parts = []
        for (const j of fixed) {
          if (fixed.includes(j - 1)) parts.at(-1)[1] = items[j].end
          else parts.push([items[j].start, items[j].end])
        }
        const [start, end] = [parts[0][0], parts.at(-1)[1]]
        const span = indexPhraseOccurrence(raw, { start: origin, text }, [start, end],
          parts.length > 1 ? parts : undefined)
        const row = { ...source, entryId: entry.entryId, sentence: i + 1, ...span, ...extra }
        if (entry.kind === 'phrase' && !locatePhraseOccurrence(normalized, row, text, entry)) return
        rows.set(JSON.stringify([row.entryId, row.sentence, row.start, row.end, row.parts]), row)
      }
      for (const [j, item] of items.entries()) {
        const candidates = wordIndex.get(item.word)
        if (candidates?.size) {
          const exact = [...candidates].filter(e => fold(e.headword) === item.word)
          const shared = ambiguous && Object.hasOwn(sharedForms, item.word)
            ? sharedForms[item.word].map(id => entries.get(id)).filter(Boolean) : []
          const choices = shared.length > 1 ? shared : exact.length ? exact : [...candidates]
          if (choices.length === 1) add(choices[0], [j])
          else if (ambiguous) for (const choice of choices) add(choice, [j], { ambiguous: true })
        } else if (strays && /^\p{L}/u.test(item.word)) {
          const span = indexPhraseOccurrence(raw, { start: origin, text }, [item.start, item.end])
          strayRows.push({ sentence: i + 1, sentenceStart: span.sentenceStart, start: span.start, end: span.end,
            surface: span.surface, fold: item.word })
        }
        for (const { entry, pattern } of [...phraseIndex.get(item.word) ?? [], ...phraseIndex.get(null) ?? []]) {
          for (const fixed of matchPattern(pattern, items, j)) if (fixed.length) add(entry, fixed)
        }
      }
      yield
    }
    const result = [...rows.values()]
    if (strays) result.strays = strayRows
    return result
  }
  const match = (paperId, block) => {
    const run = steps(paperId, block)
    for (;;) {
      const step = run.next()
      if (step.done) return step.value
    }
  }
  match.steps = steps
  return match
}

function matchPattern(pattern, items, at, step = 0, fixed = []) {
  if (step === pattern.length) return [fixed]
  const item = items[at]
  if (!item) return []
  const token = pattern[step]
  if (typeof token === 'string') {
    return item.word === fold(token) ? matchPattern(pattern, items, at + 1, step + 1, [...fixed, at]) : []
  }
  if (token.slot === "one's") {
    return possessive.test(item.word) ? matchPattern(pattern, items, at + 1, step + 1, [...fixed, at]) : []
  }
  const matches = []
  for (let length = 1; length <= 3 && slotWord.test(items[at + length - 1]?.word ?? ''); length++) {
    matches.push(...matchPattern(pattern, items, at + length, step + 1, fixed))
  }
  return matches
}

const envelope = row => [row.sentenceStart + row.start, row.sentenceStart + row.end]
const overlap = ([a, b], [c, d]) => a < d && c < b
export function phraseWinners(rows, priority = () => 0) {
  const accepted = []
  const parts = row => row.parts ?? [[row.start, row.end]]
  const length = row => parts(row).reduce((sum, [a, b]) => sum + b - a, 0)
  const words = row => parts(row).reduce((sum, [a, b]) =>
    sum + [...row.sentenceText].slice(a, b).join('').split(/\s+/u).length, 0)
  for (const row of [...rows].sort((a, b) => priority(b) - priority(a) || words(b) - words(a) || length(b) - length(a) ||
    envelope(a)[0] - envelope(b)[0] || envelope(a)[1] - envelope(b)[1] || a.entryId.localeCompare(b.entryId))) {
    if (!accepted.some(previous => overlap(envelope(previous), envelope(row)))) accepted.push(row)
  }
  return accepted
}

// answers: mark options as correct and add short text answers (grammar-fill word forms) as
// 'answer' blocks. Only the publication indexer asks for them; callers gate answer data.
const answerLetters = answer => typeof answer === 'string' && /^[A-G]+$/u.test(answer.trim()) ? new Set(answer.trim()) : null
export function blocksOf(paper, { answers = false } = {}) {
  const blocks = {}
  for (const group of paper.groups) {
    const { groupId } = group
    const add = (kind, id, locator, raw, stableId = id) => {
      if (typeof raw !== 'string' || !raw.trim()) return
      const hash = hashPhraseBlock(raw)
      const key = JSON.stringify([groupId, kind, stableId])
      assert(!blocks[key], `块 ID 重复 ${paper.paperId} ${key}`)
      const rawHash = createHash('sha256').update(raw).digest('hex')
      blocks[key] = { kind, raw, hash, rawHash, locator, groupId, id }
      return blocks[key]
    }
    group.passage?.paragraphs?.forEach((p, index) =>
      add('paragraph', p.paragraphId ?? p.blockId ?? `paragraph:${index + 1}`,
        { paragraph: index + 1 }, p.text ?? inlineText(p.nodes)))
    for (const q of group.questions ?? []) {
      const number = q.number ?? q.questionNo
      const id = q.questionId ?? `question:${number}`
      add('stem', id, { question: number }, q.stem)
      const duplicates = new Map()
      for (const o of group.optionBank?.length ? [] : q.options ?? []) {
        const text = o.content ?? o.text
        if (typeof text !== 'string' || !text.trim()) continue
        const hash = hashPhraseBlock(text)
        const ordinal = duplicates.get(hash) ?? 0
        duplicates.set(hash, ordinal + 1)
        const block = add('option', `${id}#option=${o.label}`, { question: number, option: o.label }, text,
          o.optionId && o.optionId !== `option:${id}:${o.label}` ? o.optionId : `${id}:${hash}:${ordinal}`)
        if (answers && block) block.correct = answerLetters(q.answer)?.has(o.label) ?? null
      }
      const text = typeof q.answer === 'string' ? q.answer.trim() : ''
      if (answers && text && !answerLetters(text) && /\p{Script=Latin}/u.test(text) && text.split(/\s+/u).length <= 8) {
        add('answer', `${id}#answer`, { question: number, answer: true }, text)
      }
    }
    const shared = new Set()
    for (const o of group.optionBank ?? []) {
      const text = o.text ?? o.content
      if (typeof text !== 'string' || !text.trim()) continue
      const stable = o.optionId && o.optionId !== `option:${o.label}` ? o.optionId : hashPhraseBlock(text)
      if (shared.has(stable)) continue
      shared.add(stable)
      const block = add('bank', `option-bank:${o.label}`, { optionBank: o.label }, text, stable)
      if (answers && block) block.correct = (group.questions ?? []).some(q => answerLetters(q.answer)?.has(o.label))
      blocks[JSON.stringify([groupId, 'bank', stable])].aliases = (group.questions ?? []).map(q =>
        `${q.questionId ?? `question:${q.number ?? q.questionNo}`}#option=${o.label}`)
    }
  }
  return blocks
}
