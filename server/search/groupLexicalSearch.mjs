// 找题检索第一期：服务器词面索引（BUB-502，验收方 BUB-381）。
//
// 纯函数，不读文件、不调模型。每个题组一条文档，字段按权重合成一份「虚拟长文」后用 BM25F 打分
// （Lucene CombinedFieldQuery / Elasticsearch combined_fields 的做法：字段权重乘在词频上，
// 再统一做长度归一）。字段：
//   profile   中文大意 + 话题 + 体裁（画像，和相似向量、搜法同口径）   权重 1
//   phrases   导题时写的「可能的搜法」（中文短语，BUB-382）             权重 1
//   phrasesEn 搜法里的英文关键词                                       权重 1
//   keywords  导题关键词（12-07 起才有，生产很少）                      权重 1
//   prompt    写作题的中文题目要求（应用文没有大意，靠它）              权重 1
//   english   英文正文（学生版，空位不填答案）+ 英文篇名              权重 0.5
// 中文不分词，切二字片段（Elasticsearch cjk_bigram 的做法，单字连段保留单字）；英文按词，
// 去常见虚词，做很轻的词尾归并。题型、体裁、年份由 parseGroupSearchQuery 从查询里拆出来当硬条件，
// 剩下的词才进打分。
// 第二期（BUB-800）：索引带着 meaning（groupMeaningSearch.mjs 算的向量）时，把「意思像不像」合进排序。
import {
  MEANING_ONLY_FLOOR, MEANING_TOP, MEANING_WEIGHT, embedText, hasMeaningVector, rankByMeaning,
} from './groupMeaningSearch.mjs'

export const LEXICAL_SEARCH_VERSION = 'group-lexical-v1'

export const LEXICAL_FIELD_WEIGHTS = Object.freeze({
  profile: 1,
  phrases: 1,
  phrasesEn: 1,
  keywords: 1,
  prompt: 1,
  english: 0.5,
})

export const BM25_K1 = 1.2
export const BM25_B = 0.6

const EN_STOPWORDS = new Set(('the a an of to in and is are was were be been it that this for on with as at by from or not '
  + 'but his her their its he she they we you i had has have do does did will would can could more most than then there '
  + 'so if about into out up what when which who how why also after before over such no just one two new people '
  + 'us our ours your yours my mine me him them its it\'s myself yourself himself herself themselves ourselves').split(' '))

const CJK_RUN = /[㐀-䶿一-鿿豈-﫿]+/g
const EN_WORD = /[a-z]+/g

function normalizeText(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase()
}

// 英文词尾归并：复数照 Lucene EnglishMinimalStemmer，-ing / -ed 照 Porter 第 1b 步（含补 e、去双写），
// 再照 Porter 第 1c、5a 步统一 y→i 和词尾 e，让 change / changes / changed、make / making、
// recycle / recycling、story / stories 落到同一个词干。少数本身以 s 结尾的词原样保留。
const KEEP_AS_IS = new Set(['news', 'species', 'series', 'means', 'physics', 'mathematics', 'politics', 'economics',
  'athletics', 'gymnastics', 'electronics', 'always', 'perhaps', 'christmas', 'lens', 'gas', 'yes', 'thanks'])

const isVowelAt = (word, index) => {
  const ch = word[index]
  if ('aeiou'.includes(ch)) return true
  return ch === 'y' && index > 0 && !isVowelAt(word, index - 1)
}

/** Porter 的 m：词干里「元音串 + 辅音串」出现的次数。 */
function measure(stem) {
  let m = 0
  let previousVowel = false
  for (let index = 0; index < stem.length; index += 1) {
    const vowel = isVowelAt(stem, index)
    if (!vowel && previousVowel) m += 1
    previousVowel = vowel
  }
  return m
}

const hasVowel = stem => [...stem].some((_, index) => isVowelAt(stem, index))

/** 以「辅音 元音 辅音」结尾，且最后一个不是 w x y（Porter 的 *o）。 */
function endsCvc(stem) {
  const n = stem.length
  if (n < 3) return false
  return !isVowelAt(stem, n - 3) && isVowelAt(stem, n - 2) && !isVowelAt(stem, n - 1) && !'wxy'.includes(stem[n - 1])
}

function stemPlural(word) {
  if (word.length < 4 || !word.endsWith('s') || KEEP_AS_IS.has(word)) return word
  if (/(?:ss|us|is)$/.test(word)) return word
  if (/(?:ss|x|ch|sh|z)es$/.test(word)) return word.slice(0, -2)
  if (word.endsWith('ies') && word.length > 4 && !/[ae]ies$/.test(word)) return `${word.slice(0, -3)}y`
  if (/[aeo]es$/.test(word)) return word.slice(0, -1)
  return word.slice(0, -1)
}

function stemVerbEnding(word) {
  if (word.endsWith('eed')) return measure(word.slice(0, -3)) > 0 ? word.slice(0, -1) : word
  let stem = null
  if (word.endsWith('ing') && hasVowel(word.slice(0, -3))) stem = word.slice(0, -3)
  else if (word.endsWith('ed') && hasVowel(word.slice(0, -2))) stem = word.slice(0, -2)
  if (stem === null || stem.length < 2) return word
  if (/(?:at|bl|iz)$/.test(stem)) return `${stem}e`
  const n = stem.length
  if (n >= 2 && stem[n - 1] === stem[n - 2] && !isVowelAt(stem, n - 1) && !'lsz'.includes(stem[n - 1])) return stem.slice(0, -1)
  if (measure(stem) === 1 && endsCvc(stem)) return `${stem}e`
  return stem
}

export function stemEnglish(word) {
  if (word.length < 3 || (word.length === 3 && !word.endsWith('e')) || KEEP_AS_IS.has(word)) return word
  let stem = stemVerbEnding(stemPlural(word))
  if (stem.endsWith('y') && stem.length > 2 && hasVowel(stem.slice(0, -1))) stem = `${stem.slice(0, -1)}i`
  if (stem.endsWith('e') && stem.length >= 3) {
    const base = stem.slice(0, -1)
    const m = measure(base)
    if (m > 1 || (m === 1 && !endsCvc(base))) stem = base
  }
  return stem
}

/**
 * 文本 → 词片：中文连段切二字片段（一个字的连段保留单字），英文词去虚词后归并词尾。
 * @param {string} text
 * @param {{minEnglishLength?: number}} [options] 英文词最短长度（正文用 3，短字段用 2）
 */
export function lexicalTokens(text, { minEnglishLength = 2 } = {}) {
  const value = normalizeText(text)
  const out = []
  for (const run of value.match(CJK_RUN) || []) {
    if (run.length === 1) { out.push(run); continue }
    for (let index = 0; index < run.length - 1; index += 1) out.push(run.slice(index, index + 2))
  }
  for (const word of value.match(EN_WORD) || []) {
    if (word.length < minEnglishLength || EN_STOPWORDS.has(word)) continue
    out.push(stemEnglish(word))
  }
  return out
}

// ---------------------------------------------------------------------------
// 查询拆解：题型 / 体裁 / 年份 / 阅读篇位是硬条件，口头禅和结构词去掉，剩下的才打分。

const FAMILY_PATTERNS = [
  [/完[形型]填空|完[形型]/g, 'cloze'],
  [/七选五/g, 'seven-choices'],
  [/语法填空/g, 'grammar-fill'],
  [/读后续写|续写/g, 'continuation-writing'],
  [/应用文写作|应用文/g, 'application-writing'],
  [/阅读理解/g, 'reading'],
  [/阅读(?![一-龥]*(?:习惯|方法|能力|兴趣|量|书|推广))/g, 'reading'],
]

const GENRE_PATTERNS = [
  [/说明文/g, '说明'],
  [/记叙文|故事类/g, '记叙'],
  [/议论文/g, '议论'],
  [/新闻报道|新闻类/g, '新闻'],
]

// 词面索引里没有的板块：查询里出现就告诉页面（页面加一行指去对应板块），词本身照常当内容词搜
// （讲听力训练、听力受损的文章是有的）。
const UNSUPPORTED_PATTERNS = [
  [/听力/, 'listening'],
]

// 查询里不带内容的口头语。只在中文连段里整词去掉，去掉处断开，不会和前后拼出新片段。
// 单字只去「的了吗呢」；「讲、找、请」只在连段开头去，「篇、题」只在连段末尾去（「演讲稿」「问题」不受影响）。
const FILLER_PATTERN = new RegExp([
  '有没有', '想找', '帮我找', '帮我', '给我', '请问', '找一篇', '找一道', '找篇',
  '一篇', '一道', '一套', '一些', '一个', '适合', '关于', '讲述', '讲的是', '有关', '相关',
  '主题', '话题', '方面', '文章', '题目', '材料', '篇章', '的', '了', '吗', '呢',
].join('|'), 'g')

function stripFillers(run) {
  return run.replace(FILLER_PATTERN, ' ')
    .split(' ')
    .map(part => part.replace(/^(?:讲|找|请)/, '').replace(/(?:篇|题)$/, ''))
    .join(' ')
}

// 少量常见缩写和简称：查询里出现时补上全称一起搜（BUB-324 的别名表也有这两条）。
const QUERY_ALIASES = [
  [/(?<![a-z])ai(?![a-z])/, '人工智能'],
  [/环保/, '环境保护'],
]

function takePatterns(text, patterns) {
  let value = null
  for (const [pattern, result] of patterns) {
    pattern.lastIndex = 0
    if (pattern.test(text)) {
      value ??= result
      text = text.replace(pattern, ' ')
    }
    pattern.lastIndex = 0
  }
  return [value, text]
}

/**
 * @param {string} query
 * @returns {{family: string|null, genre: string|null, year: number|null, sectionLetters: string[],
 *   unsupported: string|null, text: string}}
 *   text 是去掉硬条件和口头语之后、拿来打分的部分（中间用空格断开，每段是查询里的一个词组）。
 */
export function parseGroupSearchQuery(query) {
  let text = normalizeText(query).trim()
  const unsupported = UNSUPPORTED_PATTERNS.find(([pattern]) => pattern.test(text))?.[1] ?? null
  let family
  ;[family, text] = takePatterns(text, FAMILY_PATTERNS)
  let genre
  ;[genre, text] = takePatterns(text, GENRE_PATTERNS)
  let year = null
  const yearMatch = text.match(/(?:^|[^0-9])(20\d{2})(?:年)?(?![0-9])/)
  if (yearMatch) {
    year = Number(yearMatch[1])
    text = text.replace(/20\d{2}年?/, ' ')
  }
  const sectionLetters = new Set()
  text = text.replace(/(?:reading|passage)\s*([a-d])\b|\b([a-d])\s*篇/g, (_, a, b) => {
    sectionLetters.add(String(a || b).toUpperCase())
    family ??= 'reading'
    return ' '
  })
  text = text.replace(CJK_RUN, stripFillers)
  for (const [pattern, alias] of QUERY_ALIASES) if (pattern.test(text)) text += ` ${alias}`
  return {
    family, genre, year, sectionLetters: [...sectionLetters], unsupported,
    text: text.replace(/\s+/g, ' ').trim(),
  }
}

/**
 * @typedef {{
 *   groupId: string, paperId: string, family: string, genre?: string|null, year?: number|null,
 *   slot?: string|null, realExam?: boolean,
 *   profile?: string, phrases?: string[], phrasesEn?: string[], keywords?: string[], prompt?: string, english?: string,
 * }} LexicalDocument
 */

function fieldTokens(field, value) {
  if (Array.isArray(value)) return value.flatMap(entry => fieldTokens(field, entry))
  return lexicalTokens(value, { minEnglishLength: field === 'english' ? 3 : 2 })
}

const BUILD_STEP_DOCUMENTS = 5
const BUILD_STEP_POSTINGS = 4_000
const isCjkChar = char => /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(char)

/**
 * 分步建索引：每 BUILD_STEP_DOCUMENTS 组、打包时每 BUILD_STEP_POSTINGS 条倒排 yield 一次，调用方可以借机让出事件循环。return 值是索引。
 * 倒排表：所有词片挤在三条大数组里（题组下标 Int32、加权词频 Float32、命中字段位 Uint8），
 * 每个词片占一段；不留每篇的词片表。3027 组实测堆 +25 MB（BUB-502）。
 * @param {LexicalDocument[]} documents
 * @param {{weights?: Record<string, number>, k1?: number, b?: number}} [options]
 */
export function* buildLexicalIndexSteps(documents, { weights = LEXICAL_FIELD_WEIGHTS, k1 = BM25_K1, b = BM25_B } = {}) {
  const fields = Object.entries(weights).filter(([, weight]) => weight > 0)
  const fieldBits = Object.fromEntries(fields.map(([field], bit) => [field, 1 << bit]))
  const building = new Map()
  const lengths = new Float64Array(documents.length)
  let size = 0
  for (let docIndex = 0; docIndex < documents.length; docIndex += 1) {
    if (docIndex > 0 && docIndex % BUILD_STEP_DOCUMENTS === 0) yield 'tokenize'
    const document = documents[docIndex]
    const tf = new Map()
    for (const [field, weight] of fields) {
      const tokens = fieldTokens(field, document[field])
      for (const token of tokens) {
        const entry = tf.get(token)
        if (entry) { entry[0] += weight; entry[1] |= fieldBits[field] } else tf.set(token, [weight, fieldBits[field]])
      }
      lengths[docIndex] += tokens.length * weight
    }
    for (const [token, [value, mask]] of tf) {
      let list = building.get(token)
      if (!list) building.set(token, list = [])
      list.push(docIndex, value, mask)
      size += 1
    }
  }
  yield 'tokenize'
  const docs = new Int32Array(size)
  const tfs = new Float32Array(size)
  const masks = new Uint8Array(size)
  yield 'allocate'
  // 逐个词片把清单换成它在大数组里的位置，沿用同一个 Map：另建一个的话，Map 每次扩容要一口气搬完全部词片，
  // 切得再细也拦不住（BUB-650）。
  const postings = building
  // 单个汉字的查询词要能命中含这个字的二字片段：记下每个字出现在哪些中文词片里。
  const tokensByChar = new Map()
  let cursor = 0
  let packedSinceYield = 0
  for (const [token, list] of building) {
    if (packedSinceYield >= BUILD_STEP_POSTINGS) { packedSinceYield = 0; yield 'pack' }
    packedSinceYield += list.length / 3
    const count = list.length / 3
    const start = cursor
    for (let index = 0; index < count; index += 1, cursor += 1) {
      docs[cursor] = list[index * 3]
      tfs[cursor] = list[index * 3 + 1]
      masks[cursor] = list[index * 3 + 2]
    }
    postings.set(token, { start, end: cursor, idf: idfOf(documents.length, count) })
    if (isCjkChar(token[0])) {
      for (const char of new Set(token)) {
        let list = tokensByChar.get(char)
        if (!list) tokensByChar.set(char, list = [])
        list.push(token)
      }
    }
  }
  yield 'pack'
  let total = 0
  for (const length of lengths) total += length
  const averageLength = documents.length ? total / documents.length || 1 : 1
  return {
    version: LEXICAL_SEARCH_VERSION, documents: documents.map(metadataOnly), postings, tokensByChar,
    docs, tfs, masks, lengths, averageLength, k1, b, fieldNames: fields.map(([field]) => field),
  }
}

export function buildLexicalIndex(documents, options) {
  const steps = buildLexicalIndexSteps(documents, options)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

const idfOf = (total, df) => Math.log(1 + (total - df + 0.5) / (df + 0.5))

// 索引里只留过滤和排序要用的字段，正文、搜法等长文本建完就放掉。
function metadataOnly({ groupId, paperId, family, genre = null, year = null, slot = null, realExam = false }) {
  return { groupId, paperId, family, genre, year, slot, realExam }
}

// 放宽条件的顺序（规划线程定）：年份 → 体裁 → 篇位 → 题型，一次去掉一个。
const RELAX_ORDER = ['year', 'genre', 'section', 'family']

function documentMatches(document, conditions) {
  if (conditions.family && document.family !== conditions.family) return false
  if (conditions.genre && document.genre !== conditions.genre) return false
  if (conditions.year && document.year !== conditions.year) return false
  if (conditions.section?.length && !conditions.section.includes(String(document.slot || '').toUpperCase())) return false
  return true
}

/**
 * 查询词：每个词片一个；单个汉字展开成「含这个字的所有中文词片」的并集，按并集篇数算 idf。
 * @returns {Array<{segments: Set<number>, postings: Map<number, {tf: number, mask: number}>, idf: number}>}
 */
function queryTerms(index, segments) {
  const byKey = new Map()
  segments.forEach((segment, segmentIndex) => {
    for (const token of lexicalTokens(segment)) {
      if (!byKey.has(token)) byKey.set(token, new Set())
      byKey.get(token).add(segmentIndex)
    }
  })
  const terms = []
  for (const [token, segmentSet] of byKey) {
    const sources = token.length === 1 && isCjkChar(token) ? index.tokensByChar.get(token) || [] : [token]
    const postings = new Map()
    for (const source of sources) {
      const posting = index.postings.get(source)
      if (!posting) continue
      for (let offset = posting.start; offset < posting.end; offset += 1) {
        const docIndex = index.docs[offset]
        const entry = postings.get(docIndex)
        if (entry) { entry.tf += index.tfs[offset]; entry.mask |= index.masks[offset] } else postings.set(docIndex, { tf: index.tfs[offset], mask: index.masks[offset] })
      }
    }
    if (postings.size) terms.push({ token, segments: segmentSet, postings, idf: idfOf(index.documents.length, postings.size) })
  }
  return terms
}

/** 命中的查询词段：一个词段的词片全部命中才算（「提高听力」只沾到「提高」不算）。 */
function fullyMatchedSegments(segments, terms, termIndexes) {
  const matched = new Set(termIndexes.map(termIndex => terms[termIndex].token))
  return segments.filter(segment => {
    const tokens = lexicalTokens(segment)
    return tokens.length > 0 && tokens.every(token => matched.has(token))
  })
}

/** 低于最高分这个比例的命中丢掉（规划线程按评过的候选分档定的线）。 */
export const RELATIVE_SCORE_FLOOR = 0.25
export const MAX_HITS = 200

/**
 * @param {ReturnType<typeof buildLexicalIndex>} index
 * @param {string} query
 * @param {{limit?: number, visible?: (document: object) => boolean}} [options]
 *   visible：按请求账号过滤（会员只见公开卷）。
 * @returns {{parsed: ReturnType<typeof parseGroupSearchQuery>, relaxed: string[], hits: Array<{
 *   groupId: string, paperId: string, score: number, matchedFields: string[], matchedSegments: string[]}>}}
 *   relaxed：条件内没有命中时按顺序去掉的条件；全去掉还没有就 hits 为空。
 *   既没有词也没有条件（只有口头语或空白）时 hits 为空，页面显示它自己的默认列表。
 */
export function searchLexicalIndex(index, query, { limit = MAX_HITS, visible = () => true } = {}) {
  const parsed = parseGroupSearchQuery(query)
  const segments = parsed.text ? parsed.text.split(' ') : []
  const terms = queryTerms(index, segments)
  const scored = new Map()
  terms.forEach((term, termIndex) => {
    for (const [docIndex, { tf, mask }] of term.postings) {
      const norm = index.k1 * (1 - index.b + index.b * index.lengths[docIndex] / index.averageLength)
      const gain = term.idf * tf * (index.k1 + 1) / (tf + norm)
      const entry = scored.get(docIndex)
      if (entry) { entry.score += gain; entry.mask |= mask; entry.terms.push(termIndex) } else scored.set(docIndex, { score: gain, mask, terms: [termIndex] })
    }
  })
  const conditions = { family: parsed.family, genre: parsed.genre, year: parsed.year, section: parsed.sectionLetters }
  const present = RELAX_ORDER.filter(key => (key === 'section' ? conditions.section.length : conditions[key]))
  const hasText = segments.some(segment => lexicalTokens(segment).length > 0)
  if (!hasText && present.length === 0) return { parsed, relaxed: [], hits: [] }
  const rowsFor = active => {
    const rows = []
    if (!hasText) {
      // 只有硬条件（如「2023 完形」）：按条件列出，真题和新卷在前。
      index.documents.forEach((document, docIndex) => {
        if (documentMatches(document, active) && visible(document)) rows.push([docIndex, 0])
      })
    } else {
      for (const [docIndex, entry] of scored) {
        const document = index.documents[docIndex]
        if (documentMatches(document, active) && visible(document)) rows.push([docIndex, entry.score])
      }
    }
    rows.sort((a, b) => b[1] - a[1] || order(index.documents[a[0]], index.documents[b[0]]) || a[0] - b[0])
    return rows
  }
  let active = { ...conditions }
  let relaxed = []
  let rows = rowsFor(active)
  if (hasText) {
    // 放不放宽只看对没对上字：成功 / 失败这样的反义词意思分也高，不能算「条件内已经有了」（BUB-800 复核）。
    for (const key of present) {
      if (rows.length) break
      active[key] = key === 'section' ? [] : null
      relaxed.push(key)
      rows = rowsFor(active)
    }
    if (rows.length) {
      const floor = rows[0][1] * RELATIVE_SCORE_FLOOR
      rows = rows.filter(([, score]) => score >= floor)
    }
    const queryVector = index.meaning ? embedText(index.meaning.words, parsed.text) : null
    if (queryVector) {
      if (rows.length) rows = mergeMeaning(index, rows, parsed.text, queryVector, active, visible)
      else {
        // 放到哪一步都没对上字：条件内有意思相近的，就按原条件列。
        const within = mergeMeaning(index, [], parsed.text, queryVector, conditions, visible)
        if (within.length) { rows = within; active = conditions; relaxed = [] }
        else rows = mergeMeaning(index, [], parsed.text, queryVector, active, visible)
      }
    }
  }
  const hits = rows.slice(0, Math.min(limit, MAX_HITS)).map(([docIndex, score]) => {
    const document = index.documents[docIndex]
    const entry = scored.get(docIndex)
    return {
      groupId: document.groupId,
      paperId: document.paperId,
      score: Number(score.toFixed(4)),
      matchedFields: index.fieldNames.filter((_, bit) => (entry?.mask || 0) & (1 << bit)),
      matchedSegments: fullyMatchedSegments(segments, terms, entry?.terms || []),
    }
  })
  return { parsed, relaxed, hits }
}

/**
 * 词面分除以最高分，加上按本次前 MEANING_TOP 名归一的意思分。应用文没有向量，当它的意思分等于词面分。
 * 一个字都没对上的，余弦过 MEANING_ONLY_FLOOR 才进结果。
 */
function mergeMeaning(index, lexicalRows, text, queryVector, active, visible) {
  const candidates = []
  index.documents.forEach((document, docIndex) => { if (documentMatches(document, active)) candidates.push(docIndex) })
  const ranked = rankByMeaning(index.meaning, queryVector, candidates, docIndex => visible(index.documents[docIndex]))
  if (!ranked.length || ranked[0][1] <= 0) return lexicalRows
  // 意思只看得懂汉字：查询里夹着英文词（steve jobs 故事）时，按汉字词片占的份额减权。
  const tokens = lexicalTokens(text)
  const weight = MEANING_WEIGHT * tokens.filter(token => isCjkChar(token[0])).length / tokens.length
  const high = ranked[0][1]
  const low = ranked.length < MEANING_TOP ? Math.min(0, ranked.at(-1)[1]) : ranked.at(-1)[1]
  const meaningOf = new Map(ranked.map(([docIndex, cosine]) => [docIndex, high > low ? (cosine - low) / (high - low) : 1]))
  const top = lexicalRows[0]?.[1] || 1
  const rows = lexicalRows.map(([docIndex, score]) => {
    const lexical = score / top
    const meaning = hasMeaningVector(index.meaning, docIndex) ? meaningOf.get(docIndex) || 0 : lexical
    return [docIndex, lexical + weight * meaning]
  })
  const seen = new Set(lexicalRows.map(([docIndex]) => docIndex))
  for (const [docIndex, cosine] of ranked) {
    if (!seen.has(docIndex) && cosine >= MEANING_ONLY_FLOOR) rows.push([docIndex, weight * meaningOf.get(docIndex)])
  }
  return rows.sort((a, b) => b[1] - a[1] || order(index.documents[a[0]], index.documents[b[0]]) || a[0] - b[0])
}

function order(a, b) {
  return Number(Boolean(b.realExam)) - Number(Boolean(a.realExam)) || (b.year || 0) - (a.year || 0)
}
