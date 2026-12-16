// 字帖二期：把题库内容变成能抄的英文（2026-12-10，线程「把题库内容一键做成字帖」）。
// - fillBlankText：完形、语法填空、七选五把答案填回原文（「填好答案的全文」）；
// - grammarAnswerText：语法填空答案有几种写法时取第一种；
// - transcriptText：听力原文（有说话人时每轮一行「W: …」）。
// 纯函数，浏览器和 Node 都能用；不调模型。答案从卷子自己的答案表来（调用处按现有可见规则拿到的），
// 这里只负责摆回去。哪一空找不到、哪题没答案，整段不出（宁可不给，不给错的）。

import { cleanPaperSourceText } from './copybookRecipe.mjs'

const ANSWER_START = ''
const ANSWER_END = ''
const UNDERSCORE_MARKER = /_+\s*\d{1,3}\s*_+/u
const LEFTOVER_MARKER = /_+\s*\d{1,3}\s*_+/gu
// 语法填空空后的提示词，如「56 (invent)」「__57__（be）」。
const GRAMMAR_HINT = /^\s*[(（]\s*[A-Za-z][A-Za-z '’-]*\s*[)）]/u
const SENTENCE_END = /(^|[.!?]["”’)]?)$/u
// 缩写后的句点不是句末（p.m. / Mr. / e.g.），空不在句首。
const ABBREVIATION_END = /(?:^|[\s(])(?:[ap]\.m|Mr|Mrs|Ms|Dr|Prof|St|Jr|Sr|e\.g|i\.e|etc|vs|No)\.$/iu

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * 在 text 的 from 之后找第 no 空的记号。新卷一律是 __41__ / _____41_____；老卷（导题早期）只有裸题号，
 * 如「was 41, too」「injury. 36 ,keep」「for  56   (keyboard)」。整段里只要出现过下划线记号，就只认下划线记号，
 * 免得把正文里的数字当成空。
 */
function findMarker(text, from, no, underscoreOnly) {
  const n = escapeRegExp(no)
  const patterns = underscoreOnly
    ? [new RegExp(`_+\\s*${n}\\s*_+`, 'gu')]
    : [new RegExp(`[(（]\\s*${n}\\s*[)）]`, 'gu'), new RegExp(`(?<![\\w.,:/-])${n}(?![\\w%:/-])`, 'gu')]
  let best = null
  for (const pattern of patterns) {
    pattern.lastIndex = from
    const match = pattern.exec(text)
    if (!match) continue
    if (!best || match.index < best.start || (match.index === best.start && match[0].length > best.end - best.start)) {
      best = { start: match.index, end: match.index + match[0].length }
    }
  }
  return best
}

function capitalize(text) {
  return text.replace(/^([^\p{L}]*)(\p{Ll})/u, (_, lead, letter) => lead + letter.toUpperCase())
}

/** 语法填空答案里的几种写法（which/that、who 或 that）只取第一种；空串表示没有可填的。 */
export function grammarAnswerText(raw) {
  // 「which（或 that）」先去掉括号里的另一种写法；「or」本身可以是答案，只有两边都有字时才当分隔。
  const text = String(raw ?? '').replace(/\s*[(（]\s*(?:或|or)\s[^()（）]*[)）]/gu, '')
  return text.split(/\s*(?:\/|／|或|;|；)\s*|\s+or\s+/u).map(part => part.trim()).find(Boolean) ?? ''
}

/**
 * 把答案填回原文。
 * @param {{kind: 'cloze'|'grammarFill'|'sevenChoices', paragraphs: string[],
 *   blanks: Array<{questionNo: number, answer: string}>}} input
 *   paragraphs 是原文各段（带空的记号）；blanks 按题号给出要填的文字（选择题已换成选项原文）。
 * @returns {{ok: true, text: string, answerWords: number[]} | {ok: false, reason: string}}
 *   answerWords：答案词在 text 里的词序号（0 起，和 copybookWords 同一种数法），挖空默写「挖答案位」用。
 */
export function fillBlankText({ kind, paragraphs, blanks }) {
  if (!Array.isArray(paragraphs) || !paragraphs.length) return { ok: false, reason: '没有原文' }
  if (!Array.isArray(blanks) || !blanks.length) return { ok: false, reason: '没有空' }
  const sorted = [...blanks].sort((a, b) => a.questionNo - b.questionNo)
  for (const blank of sorted) {
    if (!Number.isInteger(blank.questionNo) || blank.questionNo < 1) return { ok: false, reason: '题号不对' }
    if (typeof blank.answer !== 'string' || !blank.answer.trim()) return { ok: false, reason: `第 ${blank.questionNo} 题没有答案` }
  }
  const texts = paragraphs.map(paragraph => String(paragraph ?? ''))
  const underscoreOnly = texts.some(text => UNDERSCORE_MARKER.test(text))
  let paragraph = 0
  let cursor = 0
  for (const blank of sorted) {
    let found = null
    while (paragraph < texts.length) {
      found = findMarker(texts[paragraph], cursor, blank.questionNo, underscoreOnly)
      if (found) break
      paragraph += 1
      cursor = 0
    }
    if (!found) return { ok: false, reason: `原文里找不到第 ${blank.questionNo} 空` }
    const text = texts[paragraph]
    const before = text.slice(0, found.start).replace(/[ \t]+$/u, '')
    let after = text.slice(found.end)
    if (kind === 'grammarFill') after = after.replace(GRAMMAR_HINT, '')
    const spacedAfter = /^[ \t]/u.test(after)
    after = after.replace(/^[ \t]+/u, '')
    let answer = blank.answer.trim().replace(/\s+/gu, ' ')
    if (SENTENCE_END.test(before) && !ABBREVIATION_END.test(before)) answer = capitalize(answer)
    // 七选五选项自带句号、原文空后又有句号：留一个。
    if (/[.!?]$/u.test(answer) && /^[.!?]/u.test(after)) after = after.slice(1)
    // 直引号成对数：前面单数个「"」时空在引号里面，不加空格。破折号原来隔着空格的照样隔着。
    const openStraightQuote = /"$/u.test(before) && (before.match(/"/gu)?.length ?? 0) % 2 === 1
    const left = before && !/[(“‘\[]$/u.test(before) && !openStraightQuote ? ' ' : ''
    const right = /^[\p{L}\p{N}(“‘]/u.test(after) || (spacedAfter && /^[—–]/u.test(after)) ? ' ' : ''
    const piece = `${left}${ANSWER_START}${answer}${ANSWER_END}${right}`
    texts[paragraph] = before + piece + after
    cursor = before.length + piece.length
  }
  if (texts.some(text => text.match(LEFTOVER_MARKER))) return { ok: false, reason: '原文里还有没对上答案的空' }
  // 老卷只有裸题号：正文里若还剩和某个题号相同的独立数字，分不清哪个才是空，整段不出。
  if (!underscoreOnly) {
    const numbers = new Set(sorted.map(blank => String(blank.questionNo)))
    const rest = texts.join('\n').replace(new RegExp(`${ANSWER_START}[^${ANSWER_END}]*${ANSWER_END}`, 'gu'), ' ')
    for (const match of rest.matchAll(/(?<![\w.,:/-])\d{1,3}(?![\w%:/-])/gu)) {
      if (numbers.has(match[0])) return { ok: false, reason: `原文里第 ${match[0]} 空的位置分不清` }
    }
  }
  const cleaned = cleanPaperSourceText(texts.join('\n'))
  // 词序号和挖空线程的 copybookWords 一致：按空白切，没有字母数字的记号（「–」「•」）不算词。
  const answerWords = []
  let inside = false
  let index = 0
  for (const token of cleaned.split(/\s+/u)) {
    if (token.includes(ANSWER_START)) inside = true
    const isWord = /[\p{L}\p{N}]/u.test(token.replaceAll(ANSWER_START, '').replaceAll(ANSWER_END, ''))
    if (isWord) {
      if (inside) answerWords.push(index)
      index += 1
    }
    if (token.includes(ANSWER_END)) inside = false
  }
  const text = cleaned.replaceAll(ANSWER_START, '').replaceAll(ANSWER_END, '')
  if (inside || answerWords.length < sorted.length) return { ok: false, reason: '答案位置没对上' }
  return { ok: true, text, answerWords }
}

/**
 * 听力原文：有逐句切分且带说话人的，同一人连着说的并成一行「W: …」；否则用整段原文。
 * @param {{transcript?: string, sentences?: Array<{speaker?: string, en?: string}>}} material
 */
export function transcriptText(material) {
  const sentences = Array.isArray(material?.sentences) ? material.sentences : []
  if (sentences.length && sentences.some(sentence => typeof sentence?.speaker === 'string' && sentence.speaker.trim())) {
    const turns = []
    for (const sentence of sentences) {
      const en = String(sentence?.en ?? '').trim()
      if (!en) continue
      const speaker = String(sentence?.speaker ?? '').trim()
      const last = turns.at(-1)
      if (last && last.speaker === speaker) last.text.push(en)
      else turns.push({ speaker, text: [en] })
    }
    return cleanPaperSourceText(turns.map(turn => `${turn.speaker ? `${turn.speaker}: ` : ''}${turn.text.join(' ')}`).join('\n'))
  }
  // 没有逐句说话人时，整段稿里夹着的「W: / M: / Man: / Woman:」也按轮分行；原稿的换行照留。
  const transcript = String(material?.transcript ?? '').replace(/(?<=[.?!"'”’)])[ \t]+(?=(?:W|M|Man|Woman|Boy|Girl)[ \t]*[:：])/gu, '\n')
  return cleanPaperSourceText(transcript)
}

/**
 * 原文已更新时把旧文字上的标记（挖空词序号、答案位、逐句选择的句序号）迁到新文字上：
 * 新旧两串按内容做最长公共子序列对齐，对得上的序号换成新位置，对不上的丢掉（dropped 计数，界面提示一句）。
 * items 由调用处切好：词用 copybookWords 的数法（core 小写），句子用 copybookSentences。
 * @param {string[]} oldItems
 * @param {string[]} newItems
 * @param {number[]} indexes 旧序号
 * @returns {{indexes: number[], dropped: number}}
 */
export function alignIndexes(oldItems, newItems, indexes) {
  const wanted = [...new Set((indexes ?? []).filter(index => Number.isInteger(index) && index >= 0 && index < oldItems.length))]
  if (!wanted.length) return { indexes: [], dropped: (indexes ?? []).length }
  const n = oldItems.length
  const m = newItems.length
  // LCS 长度表（字帖一段至多 4000 字，约 800 词，表 64 万格以内）。
  const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i][j] = oldItems[i] === newItems[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  const map = new Map()
  for (let i = 0, j = 0; i < n && j < m;) {
    if (oldItems[i] === newItems[j]) { map.set(i, j); i += 1; j += 1 }
    else if (table[i + 1][j] >= table[i][j + 1]) i += 1
    else j += 1
  }
  const moved = wanted.filter(index => map.has(index)).map(index => map.get(index))
  const outOfRange = (indexes ?? []).filter(index => !(Number.isInteger(index) && index >= 0 && index < oldItems.length)).length
  return { indexes: moved.sort((a, b) => a - b), dropped: outOfRange + wanted.length - moved.length }
}

/** 词序列（和 copybookWords 同一数法）：空白切，去首尾标点后小写；没有字母数字的记号不算。 */
export function wordCores(text) {
  return String(text ?? '').split(/\s+/u)
    .map(token => token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').toLowerCase())
    .filter(Boolean)
}
