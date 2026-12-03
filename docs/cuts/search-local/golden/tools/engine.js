// Reference chip semantics used to VERIFY golden rows against the inventory (not the product implementation).
// Run from anywhere: paths are relative to this file. Data: ../inventory-full.json, ./facets.json.
const path = require('path')
const inv = require(path.join(__dirname, '..', 'inventory-full.json'))
// Per-group, per-question facet values taken from public-search-metadata-v1 (same production snapshot).
const FACETS = require(path.join(__dirname, 'facets.json'))
const PREFIX = 'group:paper-gaokao-'
const short = (id) => id.replace(PREFIX, '')
const full = (id) => (id.startsWith('group:') ? id : PREFIX + id)
const byId = new Map(inv.map((g) => [g.id, g]))

// Paper family normalisation (ticket BUB-324 §2: 新课标Ⅰ = 新高考Ⅰ = 全国一卷 ...). Derived from paperId, because
// card.region is empty and two Zhejiang paperNames lack 「浙江」.
const PAPER_FAMILY = {
  'paper-gaokao-2020-i': '新课标Ⅰ', 'paper-gaokao-2025-i': '新课标Ⅰ',
  'paper-gaokao-2023-ii': '新课标Ⅱ', 'paper-gaokao-2025-ii': '新课标Ⅱ',
  'paper-gaokao-2020-zhejiang-jan': '浙江', 'paper-gaokao-2023-zhejiang-jan': '浙江',
  'paper-gaokao-2025-zhejiang-jan': '浙江', 'paper-gaokao-2026-zhejiang-jan': '浙江',
  'paper-gaokao-2021-eight-provinces-jan': '八省联考',
}
const TYPE_OF = (g) => {
  const t = g.title
  if (t.startsWith('reading.')) return 'reading'
  if (t === 'seven-choices') return 'seven-choices'
  if (t === 'cloze') return 'cloze'
  if (t === 'grammar-fill') return 'grammar-fill'
  return t // writing.application / writing.continuation / listening.short-dialogue / listening.long-form
}
const typeMatches = (g, want) => {
  const t = TYPE_OF(g)
  return t === want || t.startsWith(want + '.')
}
const topicStrings = (g) => {
  const out = [...g.topics]
  for (const s of g.listening || []) out.push(s.topic)
  return out
}
const topicMatches = (g, want) => topicStrings(g).some((l) => l.split('-').includes(want))

// Number of questions (blanks) in group g whose facet values include `key`.
const facetCount = (g, key) => (FACETS[g.id] || []).filter((vals) => vals.includes(key)).length

// Exam-paper section order (Owner 2026-12-03). The inventory has no order field; all 9 papers share these sections.
// verify.js cross-checks this table against each group's first question number.
const SECTION_ORDER = ['listening.short-dialogue', 'listening.long-form', 'reading.a', 'reading.b', 'reading.c', 'reading.d',
  'seven-choices', 'cloze', 'grammar-fill', 'writing.application', 'writing.continuation']
const sectionRank = (g) => {
  const i = SECTION_ORDER.indexOf(g.title)
  if (i < 0) throw new Error('no section rank for ' + g.id)
  return i
}
// Default order for multi-group results: newer year first; same year: paperId ascending; same paper: exam-paper order.
const defaultCmp = (a, b) => b.year - a.year || (a.paperId < b.paperId ? -1 : a.paperId > b.paperId ? 1 : 0) || sectionRank(a) - sectionRank(b)

const PRED = {
  year: (g, v) => g.year === v,
  yearRange: (g, v) => (v.min == null || g.year >= v.min) && (v.max == null || g.year <= v.max),
  month: (g, v) => g.month === v,
  paper: (g, v) => PAPER_FAMILY[g.paperId] === v,
  type: (g, v) => typeMatches(g, v),
  slot: (g, v) => (Array.isArray(v) ? v : [v]).includes(g.slot),
  genre: (g, v) => g.genre === v,
  topic: (g, v) => (Array.isArray(v) ? v : [v]).some((x) => topicMatches(g, x)),
  wordCount: (g, v) => g.wordCount != null && g.wordCount > 0 && (v.min == null || g.wordCount >= v.min) && (v.max == null || g.wordCount <= v.max),
  questionCount: (g, v) => g.questionCountCard === v,
  facet: (g, v) => facetCount(g, v) > 0,
  sourceType: (g, v) => g.sourceType === v,
  difficulty: () => true, // unsupported: chip shown as 「暂不支持」, never filters
  textbook: () => false, // no data
}
const NON_FILTER = new Set(['difficulty', 'sort', 'near'])

// Explicit sort key (lower sorts first), or null when only the default order applies.
function sortKey(chips) {
  if (!chips) return null
  if (chips.sort) {
    const { by, dir } = chips.sort
    const val = (g) => (by === 'facetCount' ? facetCount(g, chips.facet) : g[by])
    return (g) => (dir === 'desc' ? -val(g) : val(g))
  }
  if (chips.near != null) return (g) => Math.abs(g.wordCount - chips.near)
  return null
}

function candidates(chips) {
  let pool = inv.slice()
  for (const [k, v] of Object.entries(chips || {})) {
    if (NON_FILTER.has(k)) continue
    if (!PRED[k]) throw new Error('unknown chip ' + k)
    pool = pool.filter((g) => PRED[k](g, v))
  }
  const key = sortKey(chips)
  pool.sort((a, b) => (key ? key(a) - key(b) : 0) || defaultCmp(a, b))
  return pool
}

// Searchable text fields, used to prove a leftover term really occurs in an expected group.
function textFields(g) {
  return {
    summary: g.summary === g.title ? '' : g.summary || '',
    material: g.materialText || '',
    stems: g.stems || '',
    listeningSummary: (g.listening || []).map((s) => s.summaryZh).join(' '),
    writingMeta: g.writing ? Object.values(g.writing).flat().join(' ') : '',
    topics: topicStrings(g).join(' '),
  }
}
function termHits(g, term) {
  const latin = /^[\x00-\x7f]+$/.test(term)
  const re = latin ? new RegExp('\\b' + term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i') : new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const f = textFields(g)
  return Object.keys(f).filter((k) => re.test(f[k]))
}

module.exports = { inv, byId, short, full, candidates, termHits, PAPER_FAMILY, TYPE_OF, facetCount, PRED, FACETS, SECTION_ORDER, sectionRank, defaultCmp, sortKey }
