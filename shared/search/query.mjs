import { TOPIC_LABEL_TAXONOMY } from '../topics/topicTaxonomy.mjs'
import {
  FACET_FRAMEWORKS, POSITION_LABELS, ROLE_LABELS, MECHANISM_LABELS, SIGNATURE_LABELS,
  CLOZE_EVIDENCE_TYPE_LABELS, READING_SKILL_LABELS, READING_TRAP_LABELS,
} from './teachingFacetLabels.mjs'

const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' })
const wordSegments = new Intl.Segmenter('und', { granularity: 'word' })
const latinBoundary = /[a-z0-9_]/
const difficultyWords = ['高难度', '高难', '简单', '困难', '难题', '容易', '基础题']
const opening = /^(?:帮我找(?:一道|一篇)?|找(?:一道|一篇|一些|(?=\s|[a-z0-9]|$))|围绕|关于|讲(?=\s|[a-z]))/u
const lexical = /[\p{L}\p{N}_]/u
const connector = /^(?:主题的|相关的|话题的|类的|话题(?=\s|$)|高考(?=\s|$))/u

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
  'national-i': ['全国新课标i', '全国新高考i', '全国新高考i卷', '全国新高考一卷', '新课标i', '新课标 i', '新高考i', '新高考 i', '全国i卷', '全国一卷', '全国1卷', 'i卷', 'i 卷', '1卷', '一卷', '卷一', '新课标i卷', '新课标一卷', '新课标1', '新高考i卷', '新高考一卷', '全国新课标i卷', '新一卷'],
  'national-ii': ['全国新课标ii', '全国新高考ii', '全国新高考ii卷', '全国新高考二卷', '新课标ii', '新课标 ii', '新高考ii', '新高考 ii', '全国ii卷', '全国二卷', '全国2卷', 'ii卷', 'ii 卷', '2卷', '二卷', '新课标ii卷', '新课标二卷', '新二卷', '新课标2', '新高考ii卷', '新高考二卷', '全国新课标ii卷'],
  'national-a': ['全国甲卷', '甲卷'],
  'national-b': ['全国乙卷', '乙卷'],
  'national-c': ['全国丙卷', '丙卷'],
  zhejiang: ['浙江卷', '浙江'],
  'eight-provinces': ['八省联考', '八省'],
  'nine-provinces': ['九省联考', '九省'],
  beijing: ['北京卷'],
  shanghai: ['上海卷'],
  tianjin: ['天津卷'],
}

const groupTypes = {
  reading: ['阅读理解', '长阅读', '阅读', 'reading'],
  'seven-choices': ['阅读七选五', '阅读还原', '七选五', '7选5', '七选5'],
  cloze: ['完形填空', '完型填空', '完形', '完型', 'cloze'],
  'grammar-fill': ['语法填空', '语填', '语法填空题'],
  listening: ['听力理解', '听力材料', '听力'],
  'short-error-correction': ['短文改错', '改错'],
  writing: ['写作', '作文'],
}

const genres = {
  exposition: ['说明文', '说明'],
  narrative: ['记叙文', '记叙'],
  argumentative: ['议论文', '议论'],
  practical: ['应用文阅读', '实用文'],
  news: ['新闻报道', '新闻类', '新闻'],
}

const facetAliases = {
  'grammar-fill.given.verb.non-finite': ['非谓语'],
  'grammar-fill.no-hint.conjunction.relative-clause': ['关系从句', '定从'],
  detail: ['细节题'],
  inference: ['推理题'],
  mainIdea: ['主旨题'],
  wordMeaning: ['猜词题', '猜词'],
  title: ['标题题', '最佳标题'],
  authorPurpose: ['作者意图'],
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
aliases('slot', 'writing.practical', ['应用文', '应用文写作', '小作文', '书面表达', '演讲稿写作', '邮件写作', '书信写作', '投稿写作'])
aliases('slot', 'writing.continuation', ['读后续写', '续写', '大作文'])
aliases('slot', 'listening.short', ['听力短对话', '听力第一节', '短对话'])
aliases('slot', 'listening.long', ['听力长对话', '听力第二节', '长对话', '听力独白', '独白'])
aliases('slot', 'writing.practical', ['邀请信', '邀请函'])
aliases('sourceType', 'mock_exam', ['模拟题', '模拟卷'])
aliases('sort', 'wordCount', ['词数最多', '长一点'])
aliases('paperFamily', 'national-i', ['山东卷'])
const groups = new Set()
for (const { label, subtopic, themeGroup } of TOPIC_LABEL_TAXONOMY) {
  aliases('topic', label, [label, subtopic])
  groups.add(themeGroup)
}
for (const group of groups) aliases('topic', group, [group])
aliases('topic', '环境保护', ['环保', '环境'])
aliases('topic', '科学与技术', ['科技类', '科技'])
aliases('topic', '宇宙探索', ['太空探索', '太空', '宇宙'])
aliases('topic', '人与自我-做人与做事-个人职业倾向', ['职业规划'])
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
    const suffix = condition.kind === 'paperFamily' && !word.includes('卷')
      ? text.slice(end).match(/^\s*卷/u)?.[0] : undefined
    return { end: end + (suffix?.length ?? 0), ...condition, value: values.length > 1 ? [...new Set(values)] : condition.value }
  }
}

const explicitLegacyNationalOne = /^全国\s*(?:i|1|一)\s*卷$/u
const confirmedFamilies = new Map([
  ['paper-gaokao-2025-zhejiang-jan', 'zhejiang'],
  ['paper-gaokao-2026-zhejiang-jan', 'zhejiang'],
])

export function inferPaperFamily(paperName, year, paperId) {
  if (confirmedFamilies.has(paperId)) return confirmedFamilies.get(paperId)
  const { text } = normalizeQuery(paperName ?? '')
  for (let start = 0; start < text.length; start++) {
    const hit = dictionaryMatch(text, start)
    if (hit?.kind === 'paperFamily') {
      if (year === 2020 && explicitLegacyNationalOne.test(text.slice(start, hit.end))) return 'legacy-national-i'
      if (text.slice(start, hit.end) === '山东卷' && year !== 2020) continue
      return hit.value
    }
  }
  return null
}

const chineseNumbers = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
function numericCondition(rest, latestYear) {
  const yearSpan = rest.match(/^((?:19|20)\d{2})\s*(?:年)?\s*(?:到|至|[-–])\s*((?:19|20)\d{2})\s*年/u)
  if (yearSpan) return { length: yearSpan[0].length, kind: 'yearRange', value: [Number(yearSpan[1]), Number(yearSpan[2])] }
  const yearLimit = rest.match(/^((?:19|20)\d{2})\s*年\s*(以后|以前)/u)
  if (yearLimit) return { length: yearLimit[0].length, kind: 'yearRange', value: yearLimit[2] === '以后' ? [Number(yearLimit[1]), null] : [null, Number(yearLimit[1])] }
  const relative = rest.match(/^(去年|今年)/u)
  if (relative) return { length: relative[0].length, kind: 'year', value: latestYear ? latestYear - (relative[1] === '去年' ? 1 : 0) : null }
  const threshold = rest.match(/^(?:超过\s*(\d{1,5})\s*(?:词|words?\b)|(\d{1,5})\s*(?:词|words?\b)\s*以内)/u)
  if (threshold) return { length: threshold[0].length, kind: 'wordCountRange', value: threshold[1] ? [Number(threshold[1]) + 1, null] : [null, Number(threshold[2])] }
  const questions = rest.match(/^(?:只有)?\s*(\d{1,3})\s*(?:个空|道(?:小题|题)?)/u)
  if (questions) return { length: questions[0].length, kind: 'questionCount', value: Number(questions[1]) }

  const recent = rest.match(/^近\s*([一二两三四五六七八九十]|\d{1,2})\s*年/u)
  if (recent) {
    const count = chineseNumbers[recent[1]] ?? Number(recent[1])
    if (count > 0) return { length: recent[0].length, kind: 'yearRange', value: latestYear ? [latestYear - count + 1, latestYear] : null }
  }
  const words = rest.match(/^(\d{1,5})\s*(?:词(?:左右)?|words?\b)/u)
  if (words) return { length: words[0].length, kind: 'wordCount', value: Number(words[1]) }
  const year = rest.match(/^((?:19|20)\d{2})(?![a-z0-9])(?:\s*年)?|^(\d\d)(?:\s*年|(?=\s*(?:浙江|新课标)))/u)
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

const textEquivalents = new Map([
  ['气候变化', ['climate', 'change']],
  ['人工智能', ['ai']],
  ['图书馆', ['library']],
  ['微塑料', ['microplastic']],
  ['胡同', ['hutong']],
  ['邀请', ['invitation']],
  ['报道', ['report']],
])

const hanEquivalents = new RegExp(
  [...textEquivalents.keys()].sort((a, b) => b.length - a.length).map(RegExp.escape).join('|'), 'gu',
)

function appendHanTerms(tokens, word) {
  const chars = [...word]
  if (chars.length === 1) tokens.push(word)
  else for (let index = 1; index < chars.length; index++) tokens.push(chars[index - 1] + chars[index])
}

function appendEquivalentTerms(tokens, word, query) {
  // Keep literal bigrams and the immediate concept neighbors. A query may start
  // or end inside a longer run of Han characters in the document.
  if (!query) appendHanTerms(tokens, word)
  let from = 0
  let neighbors
  for (const { 0: label, index } of word.matchAll(hanEquivalents)) {
    if (query) appendHanTerms(tokens, word.slice(from, index))
    else {
      neighbors ??= new Set()
      const left = word.slice(Math.max(0, index - 2), index).match(/\p{Script=Han}$/u)?.[0]
      const right = word.codePointAt(index + label.length)
      if (left) neighbors.add(left)
      if (right !== undefined) neighbors.add(String.fromCodePoint(right))
    }
    tokens.push(...textEquivalents.get(label))
    from = index + label.length
  }
  if (query) appendHanTerms(tokens, word.slice(from))
  else if (neighbors) tokens.push(...neighbors)
}

export function tokenizeNormalized(text, { query = false } = {}) {
  const tokens = []
  for (const { 0: word } of text.matchAll(/\p{Script=Han}+|[\p{Script=Latin}\d]+(?:'[\p{Script=Latin}]+)?/gu)) {
    if (/^\p{Script=Han}/u.test(word)) appendEquivalentTerms(tokens, word, query)
    else if (!commonEnglish.has(word)) tokens.push(stem(word))
  }
  return tokens
}

const aiWords = ['artificial', 'intelligence']
const phraseSeparator = String.raw`[\s\p{Pd}]+`
const phraseGap = new RegExp(`^${phraseSeparator}$`, 'u')
const latinTermPattern = (content) => String.raw`(?<![\p{Script=Latin}\p{N}_])${content}(?![\p{Script=Latin}\p{N}_])`
const aiFullForm = new RegExp(latinTermPattern(aiWords.join(phraseSeparator)), 'gu')

const phraseEquivalents = [
  ...[...textEquivalents].filter(([, terms]) => terms.length > 1),
  ['人工智能', aiWords, 'ai'],
]

export function searchPhrase(raw, residualParts) {
  if (!residualParts.length) return
  for (let index = 1; index < residualParts.length; index++) {
    const previous = residualParts[index - 1].span[1]
    const next = residualParts[index].span[0]
    if (!phraseGap.test(raw.slice(previous, next))) return
  }
  const text = residualParts.map((part) => part.text).join(' ')
  const equivalent = phraseEquivalents.find(([label, terms]) => text === label || text === terms.join(' '))
  const words = equivalent?.[1] ?? text.split(' ')
  if (words.length < 2 || !words.every((word) => /^[\p{Script=Latin}\d]+(?:'[\p{Script=Latin}]+)?$/u.test(word))) return
  const alternatives = [latinTermPattern(words.map(RegExp.escape).join(phraseSeparator))]
  if (equivalent) alternatives.push(RegExp.escape(equivalent[0]))
  if (equivalent?.[2]) alternatives.push(latinTermPattern(equivalent[2]))
  return new RegExp(alternatives.join('|'), 'u')
}

export function tokenizeDocument(text) {
  // Index vocabulary is identical for the two engines.
  const normalized = String(text ?? '').normalize('NFKC').toLowerCase().replaceAll('ß', 'ss')
  const terms = tokenizeNormalized(normalized)
  const fullForms = normalized.match(aiFullForm)
  if (fullForms) for (const _ of fullForms) terms.push('ai')
  else if (terms.includes('ai')) terms.push(...aiWords)
  return terms
}

function hasWordBeforeLink(fragment) {
  const segments = wordSegments.segment(fragment)
  const link = segments.containing(fragment.length - 1)
  const previous = segments.containing(link.index - 1)
  return link.segment === '的' && previous?.isWordLike && [...previous.segment].length > 1
}

export function parseSearchQuery(raw, { latestYear } = {}) {
  const { text, spans } = normalizeQuery(raw)
  const conditions = []
  const notices = []
  const residualParts = []
  const ambiguousNews = []
  const firstWord = text.search(lexical)
  const startsWithFind = text[firstWord] === '找'
  const afterFind = startsWithFind && dictionaryMatch(text, firstWord + 1)
  const introduction = text.slice(Math.max(0, firstWord)).match(opening)?.[0]
    ?? (afterFind && ['type', 'slot', 'genre'].includes(afterFind.kind) ? '找' : undefined)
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
      const terms = tokenizeNormalized(normalized, { query: true })
      if (terms.length) residualParts.push({ text: normalized, terms, ...locate(start, start + normalized.length) })
    }
  }
  for (let start = 0; start < text.length;) {
    const rest = text.slice(start)
    let hit = dictionaryMatch(text, start)
    if (hit && text.slice(start, hit.end) === '环境') {
      const before = start === partStart || !lexical.test(text[start - 1] ?? '')
      const next = text.slice(hit.end)
      const after = !lexical.test(next[0] ?? '') || dictionaryMatch(text, hit.end)
        || numericCondition(next, latestYear) || connector.test(next)
        || (next.startsWith('的') && dictionaryMatch(text, hit.end + 1))
      if (!before || !after) hit = undefined
    }
    // Treat the optional 篇 suffix and multi-passage sequences as part of the slot.
    if (hit?.kind === 'slot' && hit.value.startsWith('reading.')) {
      const suffix = text.slice(hit.end).match(/^\s*篇/u)?.[0] ?? ''
      const range = text.slice(hit.end + suffix.length).match(/^(?:(?:\s+|[、,]\s*)[a-d](?:\s*篇)?(?![a-z0-9]))+/u)?.[0] ?? ''
      if (range || suffix) {
        const letters = [...range.matchAll(/[a-d]/gu)].map(([letter]) => `reading.${letter}`)
        hit = { ...hit, end: hit.end + suffix.length + range.length,
          value: letters.length ? [...new Set([hit.value, ...letters])] : hit.value }
      }
    }
    const numeric = !latinBoundary.test(text[start - 1] ?? '') ? numericCondition(rest, latestYear) : undefined
    const difficulty = difficultyWords.find((word) => rest.startsWith(word))
    const scaffolding = start === firstWord ? introduction : undefined
    const afterLink = rest[0] === '的' && dictionaryMatch(text, start + 1 + (rest[1] === ' ' ? 1 : 0))
    const linked = afterLink && start > 0 && (
      start === partStart || !lexical.test(text[start - 1]) ||
      (introduction && ['type', 'genre', 'slot'].includes(afterLink.kind)
        && hasWordBeforeLink(text.slice(partStart, start + 1)))
    )
    const noise = scaffolding ?? rest.match(connector)?.[0] ?? (linked ? '的' : undefined)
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
      } else {
        const condition = { kind, value, ...locate(start, end) }
        conditions.push(condition)
        if (matchText === '新闻报道') ambiguousNews.push({ condition, scope: locate(start + 2, end) })
      }
      if (matchText === '邀请信' || matchText === '邀请函') {
        const phraseStart = start
        const phraseEnd = end - 1
        const textPart = text.slice(phraseStart, phraseEnd)
        residualParts.push({ text: textPart, terms: tokenizeNormalized(textPart, { query: true }), ...locate(phraseStart, phraseEnd) })
      }
      if (kind === 'slot' && /^(?:演讲稿|邮件|书信|投稿)写作$/u.test(matchText)) {
        const phraseEnd = end - 2
        const textPart = text.slice(start, phraseEnd)
        residualParts.push({ text: textPart, terms: tokenizeNormalized(textPart, { query: true }), ...locate(start, phraseEnd) })
      }
      if (matchText.includes('独白')) notices.push({ code: 'monologue-unavailable', ...locate(start, end) })
    } else if (difficulty) {
      notices.push({ code: 'unsupported-difficulty', ...locate(start, end) })
    }
    partStart = end
    start = end
  }
  appendResidual(text.length)
  const readingSlot = conditions.find(({ kind, value }) =>
    kind === 'slot' && [value].flat().every((slot) => slot.startsWith('reading.')))
  const explicitReading = conditions.some(({ kind, value }) => kind === 'type' && value === 'reading')
  if (readingSlot && !explicitReading) {
    const { span, raw } = readingSlot
    conditions.splice(conditions.indexOf(readingSlot), 0, {
      kind: 'type', value: 'reading', span, raw, inferredFrom: 'slot',
    })
  }
  if (ambiguousNews.length && !readingSlot && !explicitReading) {
    // In writing context the task type is practical writing and 报道 is its format.
    for (const { condition, scope } of ambiguousNews) {
      condition.kind = 'slot'
      condition.value = 'writing.practical'
      residualParts.push({ text: '报道', terms: [...textEquivalents.get('报道')], ...scope })
    }
    residualParts.sort((a, b) => a.span[0] - b.span[0])
  }
  if (conditions.some(({ kind, value }) => kind === 'year' && value === 2020)) {
    for (const condition of conditions) {
      if (condition.kind === 'paperFamily' && explicitLegacyNationalOne.test(normalizeQuery(condition.raw).text)) {
        notices.push({ code: 'legacy-national-i-unavailable', span: condition.span, raw: condition.raw })
      }
    }
  }
  const shandong = conditions.find(({ kind, raw }) => kind === 'paperFamily' && normalizeQuery(raw).text === '山东卷')
  if (shandong && !conditions.some(({ kind, value }) => kind === 'year' && value === 2020)) shandong.value = 'shandong'
  return { conditions, residualParts, notices }
}
