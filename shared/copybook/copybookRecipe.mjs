// Copybook (字帖) recipe: the one saved form of a copybook. The editor, the
// saved document (workshop documents) and the server PDF all read it, and
// layoutCopybook turns it into pages. Inner shape agreed between the editor
// thread and the PDF/storage thread on 2026-12-10; the outer envelope
// ({ schemaVersion, tool }) is shared with later toolbox documents.
//
// Version 2 (phase 2, 2026-12-10) adds the layouts 挖空默写 (cloze),
// 好句逐句练 (sentences) and 渐隐 (fade), the block fields blanks, hint,
// answerWords, picks, steps, day and variant, and the paper fields timer
// (限时抄写), week (一周练字册), fold (A3 对折) and answerKey (挖空答案页). A version 1 recipe reads as version 2
// with every new field at its default, so saved phase-1 copybooks print the
// same; validate always returns version 2.

import { normalizeCopybookText } from './copybookFonts.mjs'

export const COPYBOOK_TOOL = 'copybook'
export const COPYBOOK_SCHEMA_VERSION = 2
export const COPYBOOK_READABLE_VERSIONS = Object.freeze([1, 2])

export const COPYBOOK_LAYOUTS = Object.freeze(['trace', 'copy', 'write', 'recall', 'cloze', 'sentences', 'fade'])
export const COPYBOOK_RULES = Object.freeze(['four', 'single'])
export const COPYBOOK_SIZES = Object.freeze(['exam', 'standard', 'large'])
export const COPYBOOK_INKS = Object.freeze(['grey', 'red'])
export const COPYBOOK_SHEETS = Object.freeze(['guangdong', 'national'])
export const COPYBOOK_FONTS = Object.freeze(['gel', 'pen'])
export const COPYBOOK_NAME_FIELDS = Object.freeze(['blank', 'each'])
export const COPYBOOK_HINTS = Object.freeze(['none', 'first'])
// 好句逐句练: each sentence as 范字 then 空行, or 范字, 描一遍, 空行.
export const COPYBOOK_STEPS = Object.freeze(['model', 'modelTrace'])
export const COPYBOOK_FOLDS = Object.freeze(['none', 'a3'])
// 每 N 词挖 1 的 A 卷 / B 卷 (null: blanks picked another way).
export const COPYBOOK_VARIANTS = Object.freeze(['A', 'B'])
export const COPYBOOK_DAY_NAMES = Object.freeze(['周一', '周二', '周三', '周四', '周五', '周六', '周日'])
export const COPYBOOK_SOURCE_PARTS = Object.freeze(['modelEssay', 'passage', 'filledText', 'sentence', 'transcript'])

export const COPYBOOK_LIMITS = Object.freeze({
  title: 60,
  blocks: 40,
  blockText: 4000,
  totalText: 20000,
  prompt: 200,
  starter: 400,
  label: 80,
  minLines: 1,
  maxLines: 40,
  roster: 60,
  wordIndex: 4000,
  picks: 200,
  minMinutes: 1,
  maxMinutes: 120,
})

const BLOCK_DEFAULTS = Object.freeze({
  layout: 'trace',
  rule: 'four',
  size: 'standard',
  ink: 'grey',
  lines: null,
  sheet: 'guangdong',
  prompt: '',
  starter: '',
  blanks: [],
  hint: 'none',
  answerWords: [],
  picks: null,
  steps: 'model',
  day: null,
  variant: null,
})

export function defaultCopybookRecipe(title = '字帖') {
  return {
    schemaVersion: COPYBOOK_SCHEMA_VERSION,
    tool: COPYBOOK_TOOL,
    title,
    paper: { size: 'A4', font: 'gel', nameField: 'blank', timer: null, week: false, fold: 'none', answerKey: true },
    blocks: [],
  }
}

export function createCopybookBlock(id, fields = {}) {
  return { id, source: { kind: 'input' }, text: '', ...BLOCK_DEFAULTS, blanks: [], answerWords: [], ...fields }
}

// Words of a block's text, the unit 挖空 counts in. Whitespace separates
// tokens; a token's leading and trailing punctuation stays printed and only
// its core (letters, digits, inner apostrophes and hyphens) can be blanked.
// Tokens with no letter or digit (a lone dash) are not words. index counts
// words from 0 across the whole text, paragraphs included: blanks and
// answerWords (the bank thread's 填好答案的全文 fills it) are these indexes.
const CORE = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/su
export function copybookWords(text) {
  const words = []
  const pattern = /\S+/gu
  for (const match of String(text ?? '').matchAll(pattern)) {
    const [, lead, core, trail] = CORE.exec(match[0])
    if (!core) continue
    words.push({ index: words.length, token: match[0], lead, core, trail, start: match.index, end: match.index + match[0].length })
  }
  return words
}

// Sentences of a text, for 好句逐句练 and 渐隐. Rule-based in the spirit of
// pySBD's golden rules: a sentence ends at . ! ? (with closing quotes or
// brackets) before a space and a capital, digit or opening quote, but not
// after a known abbreviation or a single capital initial; every input line
// is also a boundary (a letter's greeting and sign-off are their own lines).
const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'jr', 'sr', 'mt', 'no', 'vs', 'etc', 'e.g', 'i.e', 'a.m', 'p.m', 'u.s', 'u.k', 'fig', 'p', 'pp', 'vol', 'co', 'inc', 'ltd', 'dept', 'approx', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec'])
export function copybookSentences(text) {
  const sentences = []
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const boundary = /[.!?]+["'”’)\]]*(?=\s+["“‘(]?[\p{Lu}\p{N}])/gu
    let start = 0
    for (const match of trimmed.matchAll(boundary)) {
      const end = match.index + match[0].length
      const before = trimmed.slice(start, match.index)
      const lastWord = (before.split(/\s+/u).at(-1) ?? '').replace(/^["“‘(]+/u, '').toLowerCase()
      if (match[0].startsWith('.') && (ABBREVIATIONS.has(lastWord) || /^\p{Lu}$/u.test(lastWord.toUpperCase()) && lastWord.length === 1)) continue
      sentences.push(trimmed.slice(start, end).trim())
      start = end
    }
    const rest = trimmed.slice(start).trim()
    if (rest) sentences.push(rest)
  }
  return sentences
}

// Tabs and runs of spaces collapse; line breaks survive (each input line is a
// paragraph); space-like characters the hand faces lack become plain spaces
// (normalizeCopybookText, the font thread's shared list).
export function cleanCopybookText(value) {
  return normalizeCopybookText(String(value ?? ''))
    .replace(/\r\n?/gu, '\n')
    .replace(/[\t  -​　]/gu, ' ')
    .replace(/[^\S\n]+/gu, ' ')
    .split('\n')
    .map(line => line.trim())
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

// Text taken from a paper. OCR'd paper text can carry Chinese glosses such as
// interfere(妨碍) and miss the space after punctuation; a copybook shows the
// English only. Nothing else changes: every other character of the source
// reaches the recipe as it was (verify-copybook-layout checks this).
export function cleanPaperSourceText(value) {
  return cleanCopybookText(String(value ?? '')
    // A gloss glued between two words (predators（捕食者）in) leaves one space.
    .replace(/(?<=\S)[(（][^()（）]*[⺀-鿿][^()（）]*[)）](?=[A-Za-z0-9])/gu, ' ')
    .replace(/[(（][^()（）]*[⺀-鿿][^()（）]*[)）]/gu, '')
    .replace(/([,;:])(?=[A-Za-z“‘"])/gu, '$1 ')
    .replace(/([.!?])(?=[A-Z][a-z])/gu, '$1 ')
    .replace(/([.!?,])(?=[“‘])/gu, '$1 '))
}

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const oneOf = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback)
const shortText = (value, max) => (typeof value === 'string' ? Array.from(value.trim()).slice(0, max).join('') : '')
// Over the limit is an error (nothing prints cut short); the normalized copy
// is cut at a code point so the editor preview still draws.
function limitedText(value, max, errors, where) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (Array.from(text).length > max) errors.push(`${where} 超过 ${max} 字符`)
  return shortText(text, max)
}
const optionalId = value => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 120) : null)
const optionalAnchor = value => (typeof value === 'string' && /^[a-z][a-z0-9:._-]{0,79}$/u.test(value) ? value : null)

function readSource(raw, errors, where) {
  if (!isObject(raw) || raw.kind === 'input') return { kind: 'input' }
  if (raw.kind !== 'bank') {
    errors.push(`${where}.source.kind 只能是 input 或 bank`)
    return { kind: 'input' }
  }
  const paperId = optionalId(raw.paperId)
  if (!paperId) errors.push(`${where}.source.paperId 缺失`)
  const version = Number.isInteger(raw.paperVersion) && raw.paperVersion > 0 ? raw.paperVersion : null
  return {
    kind: 'bank',
    paperId,
    paperVersion: version,
    groupId: optionalId(raw.groupId),
    part: oneOf(raw.part, COPYBOOK_SOURCE_PARTS, 'passage'),
    fingerprint: optionalId(raw.fingerprint),
    // Which material of the group the block came from (字帖二期: passage, filled,
    // transcript:<segment>, essay:<official|standard|advanced>, material, starter:<n>),
    // so a saved copybook can find the same material in a repaired paper.
    anchor: optionalAnchor(raw.anchor),
    label: limitedText(raw.label, COPYBOOK_LIMITS.label, errors, `${where}.source.label`),
  }
}

function readLines(value, errors, where) {
  if (value === null || value === undefined) return null
  if (!Number.isInteger(value) || value < COPYBOOK_LIMITS.minLines || value > COPYBOOK_LIMITS.maxLines) {
    errors.push(`${where}.lines 要在 ${COPYBOOK_LIMITS.minLines}–${COPYBOOK_LIMITS.maxLines} 之间`)
    return null
  }
  return value
}

// Word or sentence indexes: whole numbers below count, sorted and unique.
// Text edited after the indexes were made can leave some past its end; those
// are dropped quietly (the editor keeps blanks that still exist).
function readIndexes(value, count, max, errors, where) {
  if (value === null || value === undefined) return []
  if (!Array.isArray(value)) {
    errors.push(`${where} 必须是数组`)
    return []
  }
  if (value.length > max) errors.push(`${where} 最多 ${max} 个`)
  const valid = value.slice(0, max).filter(each => Number.isInteger(each) && each >= 0 && each < count)
  return [...new Set(valid)].sort((a, b) => a - b)
}

function readDay(value, errors, where) {
  if (value === null || value === undefined) return null
  if (!Number.isInteger(value) || value < 1 || value > COPYBOOK_DAY_NAMES.length) {
    errors.push(`${where}.day 要在 1–${COPYBOOK_DAY_NAMES.length} 之间`)
    return null
  }
  return value
}

// 限时抄写: null (off) or { minutes } where minutes is the limit printed in
// the header, or null for a header that only records the time taken.
function readTimer(value, errors) {
  if (value === null || value === undefined || value === false) return null
  if (!isObject(value)) {
    errors.push('paper.timer 必须是对象')
    return null
  }
  const { minutes } = value
  if (minutes === null || minutes === undefined) return { minutes: null }
  if (!Number.isInteger(minutes) || minutes < COPYBOOK_LIMITS.minMinutes || minutes > COPYBOOK_LIMITS.maxMinutes) {
    errors.push(`paper.timer.minutes 要在 ${COPYBOOK_LIMITS.minMinutes}–${COPYBOOK_LIMITS.maxMinutes} 之间`)
    return { minutes: null }
  }
  return { minutes }
}

// Returns { ok, recipe, errors }. Unknown option values fall back to the
// defaults; structural problems (wrong tool, too much text, missing ids) are
// errors. recipe is always a normalized copy, also when ok is false.
export function validateCopybookRecipe(raw) {
  const errors = []
  if (!isObject(raw)) return { ok: false, recipe: defaultCopybookRecipe(), errors: ['配方必须是对象'] }
  if (raw.tool !== COPYBOOK_TOOL) errors.push('tool 必须是 copybook')
  if (!COPYBOOK_READABLE_VERSIONS.includes(raw.schemaVersion)) errors.push(`schemaVersion 必须是 ${COPYBOOK_READABLE_VERSIONS.join(' 或 ')}`)
  const paper = isObject(raw.paper) ? raw.paper : {}
  const rawBlocks = Array.isArray(raw.blocks) ? raw.blocks : []
  if (!Array.isArray(raw.blocks)) errors.push('blocks 必须是数组')
  if (rawBlocks.length > COPYBOOK_LIMITS.blocks) errors.push(`最多 ${COPYBOOK_LIMITS.blocks} 段`)
  const seen = new Set()
  let total = 0
  const blocks = rawBlocks.slice(0, COPYBOOK_LIMITS.blocks).map((block, index) => {
    const where = `blocks[${index}]`
    if (!isObject(block)) {
      errors.push(`${where} 必须是对象`)
      return createCopybookBlock(`b${index + 1}`)
    }
    let id = optionalId(block.id)
    if (!id || seen.has(id)) {
      errors.push(`${where}.id 缺失或重复`)
      id = `b${index + 1}`
    }
    seen.add(id)
    const text = cleanCopybookText(block.text)
    const wordCount = copybookWords(text).length
    if (text.length > COPYBOOK_LIMITS.blockText) errors.push(`${where}.text 超过 ${COPYBOOK_LIMITS.blockText} 字符`)
    total += text.length
    return {
      id,
      source: readSource(block.source, errors, where),
      text: text.slice(0, COPYBOOK_LIMITS.blockText),
      layout: oneOf(block.layout, COPYBOOK_LAYOUTS, BLOCK_DEFAULTS.layout),
      rule: oneOf(block.rule, COPYBOOK_RULES, BLOCK_DEFAULTS.rule),
      size: oneOf(block.size, COPYBOOK_SIZES, BLOCK_DEFAULTS.size),
      ink: oneOf(block.ink, COPYBOOK_INKS, BLOCK_DEFAULTS.ink),
      lines: readLines(block.lines, errors, where),
      sheet: oneOf(block.sheet, COPYBOOK_SHEETS, BLOCK_DEFAULTS.sheet),
      prompt: limitedText(block.prompt, COPYBOOK_LIMITS.prompt, errors, `${where}.prompt`),
      starter: limitedText(cleanCopybookText(block.starter), COPYBOOK_LIMITS.starter, errors, `${where}.starter`),
      blanks: readIndexes(block.blanks, wordCount, COPYBOOK_LIMITS.wordIndex, errors, `${where}.blanks`),
      hint: oneOf(block.hint, COPYBOOK_HINTS, BLOCK_DEFAULTS.hint),
      answerWords: readIndexes(block.answerWords, wordCount, COPYBOOK_LIMITS.wordIndex, errors, `${where}.answerWords`),
      picks: block.picks === null || block.picks === undefined ? null
        : readIndexes(block.picks, copybookSentences(text).length, COPYBOOK_LIMITS.picks, errors, `${where}.picks`),
      steps: oneOf(block.steps, COPYBOOK_STEPS, BLOCK_DEFAULTS.steps),
      day: readDay(block.day, errors, where),
      variant: COPYBOOK_VARIANTS.includes(block.variant) ? block.variant : null,
    }
  })
  if (total > COPYBOOK_LIMITS.totalText) errors.push(`全部文字超过 ${COPYBOOK_LIMITS.totalText} 字符`)
  const recipe = {
    schemaVersion: COPYBOOK_SCHEMA_VERSION,
    tool: COPYBOOK_TOOL,
    title: limitedText(raw.title, COPYBOOK_LIMITS.title, errors, 'title') || '字帖',
    paper: {
      size: 'A4',
      font: oneOf(paper.font, COPYBOOK_FONTS, 'gel'),
      nameField: oneOf(paper.nameField, COPYBOOK_NAME_FIELDS, 'blank'),
      timer: readTimer(paper.timer, errors),
      week: paper.week === true,
      fold: oneOf(paper.fold, COPYBOOK_FOLDS, 'none'),
      // 挖空的答案页：默认印（规划线程 12-10）。
      answerKey: paper.answerKey !== false,
    },
    blocks,
  }
  if (isObject(raw.roster) && Array.isArray(raw.roster.studentIds)) {
    const ids = [...new Set(raw.roster.studentIds.map(optionalId).filter(Boolean))]
    if (ids.length > COPYBOOK_LIMITS.roster) errors.push(`名册最多 ${COPYBOOK_LIMITS.roster} 人`)
    recipe.roster = { studentIds: ids.slice(0, COPYBOOK_LIMITS.roster) }
  }
  return { ok: errors.length === 0, recipe, errors }
}
