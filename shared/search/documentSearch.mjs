import { inferPaperFamily, parseSearchQuery, tokenizeDocument } from './query.mjs'
import { TOPIC_LABEL_TAXONOMY } from '../topics/topicTaxonomy.mjs'

export const SEARCH_FIELD_WEIGHTS = Object.freeze({ teaching: 5, summary: 3, body: 1, questions: 1.5, listening: 2 })
const fields = Object.keys(SEARCH_FIELD_WEIGHTS)
const orderedSlots = [
  'listening.short', 'listening.long', 'reading.a', 'reading.b', 'reading.c', 'reading.d',
  'seven-choices', 'cloze', 'grammar-fill', 'writing.practical', 'writing.continuation',
]
const slotRank = new Map(orderedSlots.map((slot, rank) => [slot, rank]))
const topicGroups = new Map(TOPIC_LABEL_TAXONOMY.map(({ label, themeGroup }) => [label, themeGroup]))

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function compactText(parts) {
  return parts.flat().filter((value) => typeof value === 'string').join(' ')
}

export function projectSearchDocument(input) {
  const { id, paperId, paperName, year, month, type, slot, genre, wordCount } = input
  if (typeof id !== 'string' || !id || typeof paperId !== 'string' || !paperId
    || !Number.isInteger(year) || !type || !slot) {
    throw new TypeError('Search document requires id, paperId, year, type and slot')
  }
  const paperFamily = input.paperFamily ?? inferPaperFamily(paperName, year)
  const topics = [...new Set((input.topics ?? []).flatMap((topic) =>
    topicGroups.has(topic) ? [topic, topicGroups.get(topic)] : [topic]))]
  const facetCounts = Object.fromEntries(Object.entries(input.facetCounts ?? {})
    .filter(([, count]) => Number.isInteger(count) && count > 0))
  const summary = input.summary === slot ? '' : input.summary
  return {
    id, paperId, paperName, year, month, type, slot, genre, wordCount, paperFamily, topics, facetCounts,
    teaching: compactText([input.teachingLabels ?? [], topics]),
    summary: typeof summary === 'string' ? summary : '',
    body: typeof input.body === 'string' ? input.body : '',
    questions: compactText(input.questions ?? []),
    listening: compactText((input.listening ?? []).map((segment) => compactText([segment.topics ?? [], segment.summary]))),
  }
}

export function createPostingIndex(documents) {
  const terms = new Map()
  for (const document of documents) {
    for (const field of fields) {
      const tokens = tokenizeDocument(document[field])
      const frequencies = new Map()
      for (const token of tokens) frequencies.set(token, (frequencies.get(token) ?? 0) + 1)
      for (const [token, tf] of frequencies) {
        if (!terms.has(token)) terms.set(token, new Map())
        const matches = terms.get(token)
        // Soft length normalisation and term-frequency saturation.
        const contribution = SEARCH_FIELD_WEIGHTS[field] * (2.2 * tf) / (tf + 1.2 * (0.75 + tokens.length / 400))
        matches.set(document.id, (matches.get(document.id) ?? 0) + contribution)
      }
    }
  }
  return {
    score(tokens, accepts) {
      const postings = tokens.map((token) => terms.get(token))
      if (postings.some((posting) => !posting)) return []
      postings.sort((a, b) => a.size - b.size)
      const result = []
      const weight = postings.map(({ size }) => Math.log(1 + (documents.length - size + 0.5) / (size + 0.5)))
      for (const [id, first] of postings[0]) {
        if (!accepts(id)) continue
        let score = first * weight[0]
        for (let index = 1; index < postings.length; index++) {
          const value = postings[index].get(id)
          if (value === undefined) { score = 0; break }
          score += value * weight[index]
        }
        if (score) result.push({ id, score })
      }
      return result
    },
    serialize() {
      return JSON.stringify([...terms].map(([term, posting]) => [term, [...posting]]))
    },
  }
}

function matches(document, { kind, value }) {
  switch (kind) {
    case 'topic': return document.topics.includes(value)
    case 'facet': return (Array.isArray(value) ? value : [value]).some((key) => Boolean(document.facetCounts[key]))
    case 'yearRange': return value !== null && document.year >= value[0] && document.year <= value[1]
    case 'wordCount': return Number.isFinite(document.wordCount) && Math.abs(document.wordCount - value) <= value / 10
    default: return document[kind] === value
  }
}

function defaultOrder(a, b) {
  return b.year - a.year || compareText(a.paperId, b.paperId)
    || (slotRank.get(a.slot) ?? orderedSlots.length) - (slotRank.get(b.slot) ?? orderedSlots.length)
    || compareText(a.id, b.id)
}

function facetWeight(document, conditions) {
  let count = 0
  for (const { kind, value } of conditions) {
    if (kind !== 'facet') continue
    for (const key of [value].flat()) count += document.facetCounts[key] ?? 0
  }
  return count
}

export function createDocumentSearch(inputs, createIndex = createPostingIndex) {
  const documents = inputs.map(projectSearchDocument)
  const byId = new Map(documents.map((document) => [document.id, document]))
  if (byId.size !== documents.length) throw new Error('Duplicate search document id')
  const latestYear = documents.reduce((year, document) => Math.max(year, document.year), 0)
  const years = new Set(documents.map(({ year }) => year))
  const engine = createIndex(documents)

  function collect(conditions, terms, limit) {
    const accepts = (id) => conditions.every((condition) => matches(byId.get(id), condition))
    const hits = terms.length
      ? engine.score([...new Set(terms)], accepts)
      : documents.filter(({ id }) => accepts(id)).map(({ id }) => ({ id, score: 0 }))
    const bestScore = hits.reduce((best, hit) => Math.max(best, hit.score), 0)
    const wordTarget = conditions.find(({ kind }) => kind === 'wordCount')?.value
    const grammar = conditions.some(({ kind, value }) => kind === 'type' && value === 'grammar-fill')
    const ranked = hits.map((hit) => ({
      ...hit,
      tier: bestScore ? Math.min(3, Math.ceil(hit.score * 3 / bestScore)) : 0,
      document: byId.get(hit.id),
    }))
    ranked.sort((a, b) => b.tier - a.tier
      || (wordTarget === undefined ? 0 : Math.abs(a.document.wordCount - wordTarget) - Math.abs(b.document.wordCount - wordTarget))
      || (grammar ? facetWeight(b.document, conditions) - facetWeight(a.document, conditions) : 0)
      || defaultOrder(a.document, b.document))
    return ranked.slice(0, limit).map(({ id, score, tier }) => ({ id, score, tier }))
  }

  return {
    documents,
    serialize: () => engine.serialize(),
    search(query, { limit = 10 } = {}) {
      const parsed = parseSearchQuery(query, { latestYear })
      const { conditions, residualParts, notices } = parsed
      const terms = residualParts.flatMap((part) => part.terms)
      for (const { kind, value } of conditions) {
        if (kind !== 'yearRange' || !value) continue
        const [firstYear, lastYear] = value
        const missing = []
        for (let year = firstYear; year <= lastYear; year++) if (!years.has(year)) missing.push(year)
        if (missing.length) notices.push({ code: 'missing-years', years: missing })
      }
      const unsupportedOnly = !conditions.length && !terms.length && notices.length > 0
      const exact = unsupportedOnly ? [] : collect(conditions, terms, limit)
      const similar = []
      if (exact.length || unsupportedOnly) return { ...parsed, exact, similar }

      const missingConditions = conditions.filter((condition) => !documents.some((document) => matches(document, condition)))
      notices.push({ code: 'no-exact-match', conditions, missingConditions })
      const legacy = conditions.find(({ kind, value }) => kind === 'paperFamily' && value === 'legacy-national-i')
      if (legacy) {
        const replacement = { ...legacy, value: 'national-i' }
        const hits = collect(conditions.map((condition) => condition === legacy ? replacement : condition), terms, limit)
        if (hits.length) {
          similar.push({ relaxed: { condition: legacy, replacement }, hits })
          return { ...parsed, exact, similar }
        }
      }
      for (let end = terms.length - 1; end > 0 || (end === 0 && conditions.length); end--) {
        const hits = collect(conditions, terms.slice(0, end), limit)
        if (!hits.length) continue
        similar.push({ relaxed: { terms: terms.slice(end) }, hits })
        break
      }
      if (!similar.length) {
        // When the exact combination is absent, test one condition at a time.
        // Never enumerate or silently replace the complete corpus as a fallback.
        for (let offset = conditions.length - 1; offset >= 0; offset--) {
          const relaxed = conditions.filter((_, index) => index !== offset)
          if (!relaxed.length && !terms.length) continue
          const hits = collect(relaxed, terms, limit)
          if (hits.length) similar.push({ relaxed: { condition: conditions[offset] }, hits })
        }
      }
      return { ...parsed, exact, similar }
    },
  }
}
