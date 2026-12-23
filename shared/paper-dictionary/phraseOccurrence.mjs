import { createHash } from 'node:crypto'
import { splitSentences } from '../paper-selection/segmentation.mjs'
import { nounPossessiveBase } from './nounPossessive.mjs'

export const codePointOffset = (text, utf16Offset) => [...text.slice(0, utf16Offset)].length

// Store the producer's trimmed sentence, its block origin, and the sentence-relative offsets.
export function indexPhraseOccurrence(leafText, { start: sentenceStart, text: sentenceText }, [start, end], parts) {
  const origin = codePointOffset(leafText, sentenceStart)
  const offset = index => codePointOffset(leafText, index) - origin
  return {
    sentenceStart: origin,
    sentenceText,
    surface: leafText.slice(start, end),
    start: offset(start),
    end: offset(end),
    ...(parts ? { parts: parts.map(([from, to]) => [offset(from), offset(to)]) } : {}),
  }
}

// Map normalized UTF-16 boundaries back to the unmodified code-point offsets.
export function normalizePhraseText(text) {
  const starts = []
  const ends = []
  let normalized = ''
  let offset = 0
  for (const [token] of text.matchAll(/\s+|\S/gu)) {
    const space = /^\s/u.test(token)
    const length = space ? [...token].length : 1
    if (normalized || !space) {
      starts[normalized.length] = offset
      normalized += space ? ' ' : token.replace(/[‘’]/g, "'")
      ends[normalized.length] = offset + length
    }
    offset += length
  }
  return { text: normalized.trimEnd(), starts, ends, raw: text }
}

const hashNormalizedBlock = text => createHash('sha256').update(text, 'utf8').digest('hex')

// SHA-256 (lowercase hex) over UTF-8 block text with trimmed/collapsed whitespace
// and curly apostrophes folded to ASCII. Case and all other characters are kept.
export function hashPhraseBlock(text) {
  return hashNormalizedBlock(normalizePhraseText(text).text)
}

// The apostrophe/whitespace folding here is for occurrence text and phrase forms.
// Ordinary dictionary fallback uses the original lookup spelling.
const phraseForm = text => text.replace(/[‘’]/g, "'").trim().replace(/\s+/g, ' ').toLowerCase()
const possessives = /\b(?:my|your|his|her|its|our|their)\b/g
// 名词所有格（Adam's、child's、parents'）；it's、that's 这类是缩写，不算。
// one's 空位里能填的所有格：名词的（nounPossessive.mjs），加上 someone's、everybody's 这类不定代词（按单词查时它们不去尾）。
const indefinitePossessive = /^(?:(?:some|any|every|no)(?:one|body)|another)['’]s$/iu
export const isNounPossessive = word => nounPossessiveBase(word) !== null || indefinitePossessive.test(word)
const wordCharacter = '[\\p{L}\\p{M}\\p{N}_]'
const wordEnd = new RegExp(`${wordCharacter}$`, 'u')
const wordStart = new RegExp(`^${wordCharacter}`, 'u')
const joinedWordStart = new RegExp(`^(?:['-])?${wordCharacter}`, 'u')
const sentenceEnding = /(?:(?<!\.)\.|[!?。！？])[\p{Pe}\p{Pf}"']*$/u

// 句子边界按切句函数自己的结果认（Unicode code point，去掉首尾空白）。以前只靠 sentenceEnding 正则，省略号、引号后没有空格的地方
// 切句会断开、正则不认，那一句的短语全丢（BUB-509）。正则留着给旧数据用（它们的句子不一定是这个函数切的）。
const boundaries = new WeakMap()
function sentenceBoundaries(block) {
  if (!boundaries.has(block)) {
    const starts = new Set()
    const ends = new Set()
    let offset = 0
    for (const { text } of splitSentences(block.raw ?? '')) {
      const length = [...text].length
      starts.add(offset + length - [...text.trimStart()].length)
      ends.add(offset + [...text.trimEnd()].length)
      offset += length
    }
    boundaries.set(block, { starts, ends })
  }
  return boundaries.get(block)
}

function wordBoundary(text, offset) {
  const before = text.slice(0, offset)
  const after = text.slice(offset)
  return !(wordEnd.test(before) && joinedWordStart.test(after)) &&
    !(before.length > 1 && /['-]$/u.test(before) && wordEnd.test(before.slice(0, -1)) && wordStart.test(after))
}

export function locatePhraseOccurrence(block, row, sentenceText, entry) {
  const { sentence, sentenceStart, start, end, surface } = row
  if (Object.hasOwn(row, 'blockHash') && row.blockHash !== hashNormalizedBlock(block.text)) return null
  if (!Number.isInteger(sentence) || sentence < 1 || typeof surface !== 'string' || !surface ||
      typeof sentenceText !== 'string') return null
  const quote = normalizePhraseText(sentenceText.trim())

  // The stored span must be inside its sentence and carry the indexed spelling.
  const from = quote.starts.indexOf(start)
  const to = quote.ends.indexOf(end)
  if (from < 0 || to <= from || quote.text.slice(from, to) !== normalizePhraseText(surface).text) return null

  // Check the indexed origin, or require one literal match for a legacy row.
  let at
  if (Object.hasOwn(row, 'sentenceStart')) {
    if (!Number.isInteger(sentenceStart) || sentenceStart < 0) return null
    at = block.starts.indexOf(sentenceStart)
    if (at < 0 || !block.text.startsWith(quote.text, at)) return null
  } else {
    at = block.text.indexOf(quote.text)
    if (at < 0 || block.text.indexOf(quote.text, at + 1) >= 0) return null
  }

  // A saved fragment must not inherit the sense of a longer or different sentence.
  const after = at + quote.text.length
  if (at > 0 && (block.text[at - 1] !== ' ' || !sentenceEnding.test(block.text.slice(0, at - 1)))
    && !sentenceBoundaries(block).starts.has(block.starts[at])) return null
  if (after < block.text.length && (block.text[after] !== ' ' || !sentenceEnding.test(quote.text))
    && !sentenceBoundaries(block).ends.has(block.ends[after])) return null

  // Check boundaries in the containing block, including the envelope of separable phrases.
  const hasBoundaries = (left, right) => wordBoundary(block.text, at + left) && wordBoundary(block.text, at + right)
  if (!hasBoundaries(from, to)) return null
  const parts = []
  const fixed = []
  let previousEnd = from
  const ranges = row.parts ?? [[start, end]]
  if (!Array.isArray(ranges)) return null
  for (const range of ranges) {
    if (!Array.isArray(range) || range.length !== 2) return null
    const [partStart, partEnd] = range
    const left = quote.starts.indexOf(partStart)
    const right = quote.ends.indexOf(partEnd)
    if (left < previousEnd || right > to || right <= left || !hasBoundaries(left, right)) return null
    parts.push([block.starts[at + left], block.ends[at + right]])
    fixed.push(quote.text.slice(left, right))
    previousEnd = right
  }
  const first = block.starts[at + from]
  const last = block.ends[at + to]
  if (parts[0]?.[0] !== first || parts.at(-1)?.[1] !== last) return null
  const actual = phraseForm(fixed.join(' '))
  const withPossessive = actual.split(' ').map(word => isNounPossessive(word) ? "one's" : word).join(' ')
    .replace(possessives, "one's")
  const forms = [entry.headword, ...entry.variants, ...entry.forms.map(item => item.form)]
  if (!forms.map(phraseForm).some(form => form === actual || form === withPossessive)) return null
  return { from: first, to: last, parts }
}
