// Copybook (字帖) recipe: the one saved form of a copybook. The editor, the
// saved document (workshop documents) and the server PDF all read it, and
// layoutCopybook turns it into pages. Inner shape agreed between the editor
// thread and the PDF/storage thread on 2026-12-10; the outer envelope
// ({ schemaVersion, tool }) is shared with later toolbox documents.

import { normalizeCopybookText } from './copybookFonts.mjs'

export const COPYBOOK_TOOL = 'copybook'
export const COPYBOOK_SCHEMA_VERSION = 1

export const COPYBOOK_LAYOUTS = Object.freeze(['trace', 'copy', 'write', 'recall'])
export const COPYBOOK_RULES = Object.freeze(['four', 'single'])
export const COPYBOOK_SIZES = Object.freeze(['exam', 'standard', 'large'])
export const COPYBOOK_INKS = Object.freeze(['grey', 'red'])
export const COPYBOOK_SHEETS = Object.freeze(['guangdong', 'national'])
export const COPYBOOK_FONTS = Object.freeze(['gel', 'pen'])
export const COPYBOOK_NAME_FIELDS = Object.freeze(['blank', 'each'])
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
})

export function defaultCopybookRecipe(title = '字帖') {
  return {
    schemaVersion: COPYBOOK_SCHEMA_VERSION,
    tool: COPYBOOK_TOOL,
    title,
    paper: { size: 'A4', font: 'gel', nameField: 'blank' },
    blocks: [],
  }
}

export function createCopybookBlock(id, fields = {}) {
  return { id, source: { kind: 'input' }, text: '', ...BLOCK_DEFAULTS, ...fields }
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

// Returns { ok, recipe, errors }. Unknown option values fall back to the
// defaults; structural problems (wrong tool, too much text, missing ids) are
// errors. recipe is always a normalized copy, also when ok is false.
export function validateCopybookRecipe(raw) {
  const errors = []
  if (!isObject(raw)) return { ok: false, recipe: defaultCopybookRecipe(), errors: ['配方必须是对象'] }
  if (raw.tool !== COPYBOOK_TOOL) errors.push('tool 必须是 copybook')
  if (raw.schemaVersion !== COPYBOOK_SCHEMA_VERSION) errors.push(`schemaVersion 必须是 ${COPYBOOK_SCHEMA_VERSION}`)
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
