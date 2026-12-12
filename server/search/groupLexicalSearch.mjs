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
  + 'so if about into out up what when which who how why also after before over such no just one two new people').split(' '))

const CJK_RUN = /[㐀-䶿一-鿿豈-﫿]+/g
const EN_WORD = /[a-z]+/g

function normalizeText(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase()
}

/** 很轻的英文词尾归并：只去复数、-ing、-ed，词干至少留 3 个字母。 */
export function stemEnglish(word) {
  for (const suffix of ['ies', 'es', 's', 'ing', 'ed']) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) return word.slice(0, -suffix.length)
  }
  return word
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
  [/完形填空|完形/g, 'cloze'],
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

/**
 * @returns {{family: string|null, genre: string|null, year: number|null, sectionLetters: string[], text: string}}
 *   text 是去掉硬条件和口头语之后、拿来打分的部分（中间用空格断开）。
 */
export function parseGroupSearchQuery(query) {
  let text = normalizeText(query).trim()
  let family = null
  for (const [pattern, value] of FAMILY_PATTERNS) {
    if (pattern.test(text)) {
      family ??= value
      text = text.replace(pattern, ' ')
    }
    pattern.lastIndex = 0
  }
  let genre = null
  for (const [pattern, value] of GENRE_PATTERNS) {
    if (pattern.test(text)) {
      genre ??= value
      text = text.replace(pattern, ' ')
    }
    pattern.lastIndex = 0
  }
  let year = null
  const yearMatch = text.match(/(?:^|[^0-9])(20\d{2})(?:年)?(?![0-9])/)
  if (yearMatch) {
    year = Number(yearMatch[1])
    text = text.replace(/20\d{2}年?/, ' ')
  }
  const sectionLetters = new Set()
  text = text.replace(/(?:reading|passage)\s*([a-d])\b|\b([a-d])\s*篇/g, (_, a, b) => {
    sectionLetters.add(String(a || b).toUpperCase())
    if (!family) family = 'reading'
    return ' '
  })
  text = text.replace(CJK_RUN, stripFillers)
  for (const [pattern, alias] of QUERY_ALIASES) if (pattern.test(text)) text += ` ${alias}`
  return { family, genre, year, sectionLetters: [...sectionLetters], text: text.replace(/\s+/g, ' ').trim() }
}

// ---------------------------------------------------------------------------
// 索引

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

/**
 * 倒排表：每个词片一组定长数组（题组下标 Int32、加权词频 Float32、命中字段位 Uint8），
 * 不留每篇的词片表，3000 组约几十 MB 以内（实测见 BUB-502）。
 * @param {LexicalDocument[]} documents
 * @param {{weights?: Record<string, number>, k1?: number, b?: number}} [options]
 */
export function buildLexicalIndex(documents, { weights = LEXICAL_FIELD_WEIGHTS, k1 = BM25_K1, b = BM25_B } = {}) {
  const fields = Object.entries(weights).filter(([, weight]) => weight > 0)
  const fieldBits = Object.fromEntries(fields.map(([field], bit) => [field, 1 << bit]))
  const building = new Map()
  const lengths = new Float64Array(documents.length)
  documents.forEach((document, docIndex) => {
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
    }
  })
  // 所有词片的倒排挤在三条大数组里（每个词片一段），省掉几十万个小数组的开销。
  let size = 0
  for (const list of building.values()) size += list.length / 3
  const docs = new Int32Array(size)
  const tfs = new Float32Array(size)
  const masks = new Uint8Array(size)
  const postings = new Map()
  let cursor = 0
  for (const [token, list] of building) {
    const count = list.length / 3
    const start = cursor
    for (let index = 0; index < count; index += 1, cursor += 1) {
      docs[cursor] = list[index * 3]
      tfs[cursor] = list[index * 3 + 1]
      masks[cursor] = list[index * 3 + 2]
    }
    postings.set(token, { start, end: cursor, idf: Math.log(1 + (documents.length - count + 0.5) / (count + 0.5)) })
  }
  building.clear()
  let total = 0
  for (const length of lengths) total += length
  const averageLength = documents.length ? total / documents.length || 1 : 1
  return {
    version: LEXICAL_SEARCH_VERSION, documents: documents.map(metadataOnly), postings, docs, tfs, masks, lengths, averageLength, k1, b,
    fieldNames: fields.map(([field]) => field),
  }
}

// 索引里只留过滤和排序要用的字段，正文、搜法等长文本建完就放掉。
function metadataOnly({ groupId, paperId, family, genre = null, year = null, slot = null, realExam = false }) {
  return { groupId, paperId, family, genre, year, slot, realExam }
}

function documentMatches(document, parsed) {
  if (parsed.family && document.family !== parsed.family) return false
  if (parsed.genre && document.genre !== parsed.genre) return false
  if (parsed.year && document.year !== parsed.year) return false
  if (parsed.sectionLetters.length && !parsed.sectionLetters.includes(String(document.slot || '').toUpperCase())) return false
  return true
}

/**
 * @param {ReturnType<typeof buildLexicalIndex>} index
 * @param {string} query
 * @param {{limit?: number, visible?: (document: LexicalDocument) => boolean}} [options]
 *   visible：按请求账号过滤（会员只见公开卷）。
 * @returns {{parsed: ReturnType<typeof parseGroupSearchQuery>, textUnmatched: boolean, hits: Array<{
 *   groupId: string, paperId: string, score: number, matchedFields: string[], matchedTerms: string[]}>}}
 */
export function searchLexicalIndex(index, query, { limit = 20, visible = () => true } = {}) {
  const parsed = parseGroupSearchQuery(query)
  const queryTokens = [...new Set(lexicalTokens(parsed.text))]
  const scores = new Map()
  for (const token of queryTokens) {
    const posting = index.postings.get(token)
    if (!posting) continue
    const { idf } = posting
    for (let offset = posting.start; offset < posting.end; offset += 1) {
      const docIndex = index.docs[offset]
      const tf = index.tfs[offset]
      const norm = index.k1 * (1 - index.b + index.b * index.lengths[docIndex] / index.averageLength)
      scores.set(docIndex, (scores.get(docIndex) || 0) + idf * tf * (index.k1 + 1) / (tf + norm))
    }
  }
  const hasConditions = Boolean(parsed.family || parsed.genre || parsed.year || parsed.sectionLetters.length)
  const pick = filter => {
    const rows = []
    if (queryTokens.length === 0) {
      // 只有硬条件（如「2024 年七选五」）：按条件列出，真题和新卷在前。
      if (!filter) return rows
      index.documents.forEach((document, docIndex) => {
        if (documentMatches(document, parsed) && visible(document)) rows.push([docIndex, 0])
      })
    } else {
      for (const [docIndex, score] of scores) {
        const document = index.documents[docIndex]
        if (filter && !documentMatches(document, parsed)) continue
        if (!visible(document)) continue
        rows.push([docIndex, score])
      }
    }
    rows.sort((a, b) => b[1] - a[1] || order(index.documents[a[0]], index.documents[b[0]]) || a[0] - b[0])
    return rows
  }
  let rows = pick(true)
  // 有题型、体裁、年份等条件，但条件里没有一篇沾上查询词：不放宽条件（老师说的题型是真条件），
  // 按条件列出，标 textUnmatched，界面照实说「没找到讲……的，先列出全部……」。
  let textUnmatched = false
  if (rows.length === 0 && hasConditions && queryTokens.length > 0) {
    textUnmatched = true
    rows = []
    index.documents.forEach((document, docIndex) => {
      if (documentMatches(document, parsed) && visible(document)) rows.push([docIndex, 0])
    })
    rows.sort((a, b) => order(index.documents[a[0]], index.documents[b[0]]) || a[0] - b[0])
  }
  const hits = rows.slice(0, limit).map(([docIndex, score]) => {
    const document = index.documents[docIndex]
    const matchedTerms = []
    let mask = 0
    for (const token of queryTokens) {
      const posting = index.postings.get(token)
      if (!posting) continue
      const at = lowerBound(index.docs, docIndex, posting.start, posting.end)
      if (at >= posting.end || index.docs[at] !== docIndex) continue
      matchedTerms.push(token)
      mask |= index.masks[at]
    }
    const matchedFields = index.fieldNames.filter((_, bit) => mask & (1 << bit))
    return { groupId: document.groupId, paperId: document.paperId, score: Number(score.toFixed(4)), matchedFields, matchedTerms }
  })
  return { parsed, textUnmatched, hits }
}

function lowerBound(sorted, value, low, high) {
  while (low < high) {
    const mid = (low + high) >> 1
    if (sorted[mid] < value) low = mid + 1
    else high = mid
  }
  return low
}

function order(a, b) {
  return Number(Boolean(b.realExam)) - Number(Boolean(a.realExam)) || (b.year || 0) - (a.year || 0)
}
