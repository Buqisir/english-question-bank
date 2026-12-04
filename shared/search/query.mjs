import { TOPIC_LABEL_TAXONOMY } from '../topics/topicTaxonomy.mjs'
import {
  FACET_FRAMEWORKS, POSITION_LABELS, ROLE_LABELS, MECHANISM_LABELS, SIGNATURE_LABELS,
  CLOZE_EVIDENCE_TYPE_LABELS, READING_SKILL_LABELS, READING_TRAP_LABELS,
} from './teachingFacetLabels.mjs'

const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' })
const latinBoundary = /[a-z0-9_]/
const difficultyWords = ['高难度', '高难', '简单', '困难', '难题', '容易', '基础题']
const filler = /^(?:帮我找(?:一道|一篇)?|找(?:一道|一篇|一些)?|主题的|围绕|关于|讲|的)/u

export function normalizeQuery(raw) {
  let text = ''
  const spans = []
  for (const { segment, index } of graphemes.segment(raw)) {
    const end = index + segment.length
    for (const unit of segment.normalize('NFKC').toLowerCase().replaceAll('ß', 'ss').split('')) {
      if (/\s/u.test(unit)) {
        if (text.endsWith(' ')) {
          spans.at(-1)[1] = end
          continue
        }
        text += ' '
      } else text += unit
      spans.push([index, end])
    }
  }
  return { text, spans }
}

const paperFamilies = {
  'national-i': ['全国新课标i', '全国新高考i', '新课标i', '新课标 i', '新高考i', '新高考 i', '全国i卷', '全国一卷', '全国1卷', 'i卷', 'i 卷', '1卷', '一卷'],
  'national-ii': ['全国新课标ii', '全国新高考ii', '新课标ii', '新课标 ii', '新高考ii', '新高考 ii', '全国ii卷', '全国二卷', '全国2卷', 'ii卷', 'ii 卷', '2卷', '二卷'],
  'national-a': ['全国甲卷', '甲卷'],
  'national-b': ['全国乙卷', '乙卷'],
  'national-c': ['全国丙卷', '丙卷'],
  zhejiang: ['浙江卷', '浙江'],
  'eight-provinces': ['八省联考', '八省'],
  'nine-provinces': ['九省联考', '九省'],
  beijing: ['北京卷', '北京'],
  shanghai: ['上海卷', '上海'],
  tianjin: ['天津卷', '天津'],
}

const groupTypes = {
  reading: ['阅读理解', '阅读', 'reading'],
  'seven-choices': ['七选五', '7选5', '七选5'],
  cloze: ['完形填空', '完形', 'cloze'],
  'grammar-fill': ['语法填空', '语填', '语法填空题'],
  listening: ['听力'],
  writing: ['写作', '作文'],
}

const genres = {
  exposition: ['说明文', '说明'],
  narrative: ['记叙文', '记叙'],
  argumentative: ['议论文', '议论'],
  practical: ['应用文阅读', '实用文'],
  news: ['新闻报道', '新闻'],
}

const facetAliases = {
  'grammar-fill.given.verb.non-finite': ['非谓语'],
  'grammar-fill.no-hint.conjunction.relative-clause': ['关系从句'],
  mainIdea: ['主旨题'],
  wordMeaning: ['猜词题', '猜词'],
}

const entries = []
function aliases(kind, value, spellings) {
  for (const spelling of spellings) entries.push([normalizeQuery(spelling).text, { kind, value }])
}
for (const [kind, values] of [['paperFamily', paperFamilies], ['type', groupTypes], ['genre', genres]]) {
  for (const [value, spellings] of Object.entries(values)) aliases(kind, value, spellings)
}
for (const letter of ['a', 'b', 'c', 'd']) {
  aliases('slot', `reading.${letter}`, [`阅读 ${letter}`, `阅读${letter}`, `阅读理解 ${letter}`, `阅读理解${letter}`, `reading ${letter}`, `passage ${letter}`, `${letter}篇`, `${letter} 篇`])
}
aliases('slot', 'writing.practical', ['应用文', '应用文写作'])
aliases('slot', 'writing.continuation', ['读后续写', '续写'])
aliases('slot', 'listening.short', ['短对话'])
aliases('slot', 'listening.long', ['长对话'])
aliases('facet', 'writing.invitation', ['邀请信', '邀请函'])
const groups = new Set()
for (const { label, subtopic, themeGroup } of TOPIC_LABEL_TAXONOMY) {
  aliases('topic', label, [label, subtopic])
  groups.add(themeGroup)
}
for (const group of groups) aliases('topic', group, [group])
aliases('topic', '环境保护', ['环保'])
for (const [key, { labelZh }] of Object.entries(FACET_FRAMEWORKS)) aliases('facet', key, [labelZh, ...(facetAliases[key] ?? [])])
for (const map of [POSITION_LABELS, ROLE_LABELS, MECHANISM_LABELS, SIGNATURE_LABELS, CLOZE_EVIDENCE_TYPE_LABELS, READING_SKILL_LABELS, READING_TRAP_LABELS]) {
  for (const [key, label] of Object.entries(map)) aliases('facet', key, [label, ...(facetAliases[key] ?? [])])
}

const dictionary = new Map()
for (const [word, condition] of entries) {
  const choices = dictionary.get(word[0]) ?? []
  choices.push([word, condition])
  dictionary.set(word[0], choices)
}
for (const choices of dictionary.values()) choices.sort(([a], [b]) => b.length - a.length)

function dictionaryMatch(text, start) {
  for (const [word, condition] of dictionary.get(text[start]) ?? []) {
    const end = start + word.length
    if (!text.startsWith(word, start)) continue
    if (latinBoundary.test(word[0]) && latinBoundary.test(text[start - 1] ?? '')) continue
    if (latinBoundary.test(word.at(-1)) && latinBoundary.test(text[end] ?? '')) continue
    // Several teaching keys legitimately share one display label.
    const values = (dictionary.get(text[start]) ?? [])
      .filter(([other, entry]) => other === word && entry.kind === condition.kind)
      .map(([, entry]) => entry.value)
    return { end, ...condition, value: values.length > 1 ? [...new Set(values)] : condition.value }
  }
}

const explicitLegacyNationalOne = /^全国\s*(?:i|1|一)\s*卷$/u

export function inferPaperFamily(paperName, year) {
  const { text } = normalizeQuery(paperName ?? '')
  for (let start = 0; start < text.length; start++) {
    const hit = dictionaryMatch(text, start)
    if (hit?.kind === 'paperFamily') {
      if (year === 2020 && explicitLegacyNationalOne.test(text.slice(start, hit.end))) return 'legacy-national-i'
      return hit.value
    }
  }
  return null
}

const chineseNumbers = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
function numericCondition(rest, latestYear) {
  const recent = rest.match(/^近\s*([一二两三四五六七八九十]|\d{1,2})\s*年/u)
  if (recent) {
    const count = chineseNumbers[recent[1]] ?? Number(recent[1])
    if (count > 0) return { length: recent[0].length, kind: 'yearRange', value: latestYear ? [latestYear - count + 1, latestYear] : null }
  }
  const words = rest.match(/^(\d{1,5})\s*(?:词(?:左右)?|words?\b)/u)
  if (words) return { length: words[0].length, kind: 'wordCount', value: Number(words[1]) }
  const year = rest.match(/^((?:19|20)\d{2})(?![a-z0-9])(?:\s*年)?|^(\d\d)\s*年/u)
  if (year) return { length: year[0].length, kind: 'year', value: year[1] ? Number(year[1]) : 2000 + Number(year[2]) }
  const month = rest.match(/^(1[0-2]|[1-9])\s*月/u)
  if (month) return { length: month[0].length, kind: 'month', value: Number(month[1]) }
}

const commonEnglish = new Set(['is', 'was', 'are', 'were', 'the', 'and', 'of', 'to', 'a', 'an', 'in', 'on', 'for', 'with'])
function stem(word) {
  if (word.length > 5 && word.endsWith('ies')) return word.slice(0, -3) + 'y'
  if (word.length > 4 && word.endsWith('s') && !/(?:ss|us|is)$/u.test(word)) return word.slice(0, -1)
  return word
}

export function tokenizeNormalized(text) {
  const tokens = []
  for (const { 0: word } of text.matchAll(/\p{Script=Han}+|[\p{Script=Latin}\d]+(?:'[\p{Script=Latin}]+)?/gu)) {
    if (/^\p{Script=Han}/u.test(word)) {
      const chars = [...word]
      if (chars.length === 1) tokens.push(word)
      else for (let index = 1; index < chars.length; index++) tokens.push(chars[index - 1] + chars[index])
    } else if (!commonEnglish.has(word)) tokens.push(stem(word))
  }
  return tokens
}

export function tokenizeDocument(text) {
  // Index vocabulary is identical for the two engines.
  return tokenizeNormalized(String(text ?? '').normalize('NFKC').toLowerCase().replaceAll('ß', 'ss'))
}

export function parseSearchQuery(raw, { latestYear } = {}) {
  const { text, spans } = normalizeQuery(raw)
  const conditions = []
  const notices = []
  const residualParts = []
  const locate = (start, end) => {
    const span = [spans[start][0], spans[end - 1][1]]
    return { span, raw: raw.slice(...span) }
  }
  let partStart = 0
  const appendResidual = (end) => {
    const fragment = text.slice(partStart, end)
    for (const match of fragment.matchAll(/[\p{Script=Han}]+|[\p{Script=Latin}\d]+(?:'[\p{Script=Latin}]+)?/gu)) {
      const start = partStart + match.index
      const normalized = match[0]
      const terms = tokenizeNormalized(normalized)
      if (terms.length) residualParts.push({ text: normalized, terms, ...locate(start, start + normalized.length) })
    }
  }
  for (let start = 0; start < text.length;) {
    const rest = text.slice(start)
    const hit = dictionaryMatch(text, start)
    const numeric = !latinBoundary.test(text[start - 1] ?? '') ? numericCondition(rest, latestYear) : undefined
    const difficulty = difficultyWords.find((word) => rest.startsWith(word))
    const noise = rest.match(filler)?.[0]
    const end = hit?.end ?? (numeric ? start + numeric.length : start + (difficulty ?? noise ?? '').length)
    if (end === start) {
      start++
      continue
    }
    appendResidual(start)
    if (hit || numeric) {
      const { kind, value } = hit ?? numeric
      const matchText = text.slice(start, end)
      const readingPrefix = kind === 'slot' && matchText.match(/^(阅读理解|阅读|reading)\s*/u)
      if (readingPrefix) {
        const slotStart = start + readingPrefix[0].length
        conditions.push({ kind: 'type', value: 'reading', ...locate(start, start + readingPrefix[1].length) })
        conditions.push({ kind, value, ...locate(slotStart, end) })
      } else if (matchText === '应用文阅读') {
        conditions.push({ kind, value, ...locate(start, end - 2) })
        conditions.push({ kind: 'type', value: 'reading', ...locate(end - 2, end) })
      } else conditions.push({ kind, value, ...locate(start, end) })
    } else if (difficulty) {
      notices.push({ code: 'unsupported-difficulty', ...locate(start, end) })
    }
    partStart = end
    start = end
  }
  appendResidual(text.length)
  if (conditions.some(({ kind, value }) => kind === 'year' && value === 2020)) {
    for (const condition of conditions) {
      if (condition.kind === 'paperFamily' && explicitLegacyNationalOne.test(normalizeQuery(condition.raw).text)) {
        condition.value = 'legacy-national-i'
      }
    }
  }
  return { conditions, residualParts, notices }
}
