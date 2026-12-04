import { inferPaperFamily, parseSearchQuery, searchPhrase, tokenizeDocument } from './query.mjs'
import { TOPIC_LABEL_TAXONOMY } from '../topics/topicTaxonomy.mjs'

export const SEARCH_FIELD_WEIGHTS = Object.freeze({ teaching: 5, summary: 3, body: 1, questions: 1.5, listening: 2 })
const fields = Object.keys(SEARCH_FIELD_WEIGHTS)
const wordSegments = new Intl.Segmenter('und', { granularity: 'word' })
const orderedSlots = [
  'listening.short', 'listening.long', 'reading.a', 'reading.b', 'reading.c', 'reading.d',
  'seven-choices', 'cloze', 'grammar-fill', 'writing.practical', 'writing.continuation',
]
const slotRank = new Map(orderedSlots.map((slot, rank) => [slot, rank]))
const topicAliases = new Map()
for (const { label, subtopic, themeGroup } of TOPIC_LABEL_TAXONOMY) {
  topicAliases.set(label, [label, themeGroup])
  topicAliases.set(subtopic, [...(topicAliases.get(subtopic) ?? []), label, themeGroup])
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function compactText(parts) {
  return parts.flat().filter((value) => typeof value === 'string').join(' ')
}

function listeningLead(summary) {
  if (typeof summary !== 'string' || !summary) return ''
  const midpoint = Math.ceil(summary.length / 2)
  const { index, segment } = wordSegments.segment(summary).containing(midpoint - 1)
  return summary.slice(0, index + segment.length)
}

export function projectSearchDocument(input) {
  const { id, paperId, paperName, year, month, type, slot, genre, wordCount, questionCount, sourceType } = input
  if (typeof id !== 'string' || !id || typeof paperId !== 'string' || !paperId
    || !Number.isInteger(year) || !type || !slot) {
    throw new TypeError('Search document requires id, paperId, year, type and slot')
  }
  const paperFamily = input.paperFamily ?? inferPaperFamily(paperName, year, paperId)
  const segments = input.listening ?? []
  const segmentTopics = segments.flatMap((segment) => segment.topics ?? (segment.topic ? [segment.topic] : []))
  const topics = [...new Set([...(input.topics ?? []), ...segmentTopics].flatMap((topic) =>
    topicAliases.get(topic) ?? [topic]))]
  const facetCounts = Object.fromEntries(Object.entries(input.facetCounts ?? {})
    .filter(([, count]) => Number.isInteger(count) && count > 0))
  const summary = input.summary === slot ? '' : input.summary
  return {
    id, paperId, paperName, year, month, type, slot, genre, wordCount, questionCount, sourceType, paperFamily, topics, facetCounts,
    teaching: compactText([input.teachingLabels ?? [], topics]),
    summary: typeof summary === 'string' ? summary : '',
    body: typeof input.body === 'string' ? input.body : '',
    questions: compactText(input.questions ?? []),
    listening: compactText(segments.map((segment) => compactText([segment.topics ?? segment.topic, segment.summary ?? segment.summaryZh]))),
    listeningLead: compactText(segments.map((segment) => listeningLead(segment.summary ?? segment.summaryZh))),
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
    case 'yearRange': return value !== null && (value[0] === null || document.year >= value[0]) && (value[1] === null || document.year <= value[1])
    case 'wordCountRange': return Number.isFinite(document.wordCount) && (value[0] === null || document.wordCount >= value[0]) && (value[1] === null || document.wordCount <= value[1])
    case 'slot': return Array.isArray(value) ? value.includes(document.slot) : document.slot === value
    case 'sort': return true
    case 'wordCount': return Number.isFinite(document.wordCount) && Math.abs(document.wordCount - value) <= value / 10
    default: return document[kind] === value
  }
}

function defaultOrder(a, b) {
  return b.year - a.year || compareText(a.paperId, b.paperId)
    || (slotRank.get(a.slot) ?? orderedSlots.length) - (slotRank.get(b.slot) ?? orderedSlots.length)
    || compareText(a.id, b.id)
}

function defaultsToJanuary(conditions) {
  return !conditions.some(({ kind }) => kind === 'month') && conditions.some(({ kind, value }) => kind === 'year' && value === 2025)
    && conditions.some(({ kind, value }) => kind === 'paperFamily' && value === 'zhejiang')
}

function facetWeight(document, conditions) {
  let count = 0
  for (const { kind, value } of conditions) {
    if (kind !== 'facet') continue
    for (const key of [value].flat()) count += document.facetCounts[key] ?? 0
  }
  return count
}

function indexFieldEvidence(documents) {
  return new Map(documents.map((document) => [document.id, Object.fromEntries([...fields, 'listeningLead'].map((field) => {
    const text = document[field].normalize('NFKC').toLowerCase().replaceAll('ß', 'ss')
    const counts = new Map()
    for (const term of tokenizeDocument(text)) counts.set(term, (counts.get(term) ?? 0) + 1)
    return [field, { text, counts }]
  }))]))
}

function contentTier(evidence, terms, phrase, explicitListening, relativeTier) {
  const coverage = (field) => terms.every((term) => evidence[field].counts.has(term))
    && (!phrase || phrase.test(evidence[field].text))
  const teaching = coverage('teaching')
  const summary = coverage('summary')
  const body = coverage('body')
  const questions = coverage('questions')
  const listening = coverage('listening')
  const repeatedBody = body && terms.every((term) => evidence.body.counts.get(term) > 1)
  if (teaching || (summary && body && (questions || repeatedBody)) || (explicitListening && coverage('listeningLead'))) return 3
  if (summary || (body && (terms.length > 1 || questions || repeatedBody)) || (listening && explicitListening)) return 2
  if (body || questions || listening || phrase) return 1
  return relativeTier
}

export function createDocumentSearch(inputs, createIndex = createPostingIndex) {
  const documents = inputs.map(projectSearchDocument)
  const byId = new Map(documents.map((document) => [document.id, document]))
  if (byId.size !== documents.length) throw new Error('Duplicate search document id')
  const latestYear = documents.reduce((year, document) => Math.max(year, document.year), 0)
  const years = new Set(documents.map(({ year }) => year))
  const hasLegacyNationalOne = documents.some(({ year, paperFamily }) => year === 2020 && paperFamily === 'legacy-national-i')
  const fieldEvidence = indexFieldEvidence(documents)
  const engine = createIndex(documents)

  function collect(query, conditions, residualParts, limit) {
    const janOnly = defaultsToJanuary(conditions)
    const accepts = (id) => {
      const document = byId.get(id)
      return (!janOnly || document.month === 1) && conditions.every((condition) => matches(document, condition))
    }
    const uniqueTerms = [...new Set(residualParts.flatMap(({ terms }) => terms))]
    const hits = uniqueTerms.length
      ? engine.score(uniqueTerms, accepts)
      : documents.filter(({ id }) => accepts(id)).map(({ id }) => ({ id, score: 0 }))
    const bestScore = hits.reduce((best, hit) => Math.max(best, hit.score), 0)
    const phrase = bestScore ? searchPhrase(query, residualParts) : undefined
    const wordTarget = conditions.find(({ kind }) => kind === 'wordCount')?.value
    const wordSort = conditions.some(({ kind, value }) => kind === 'sort' && value === 'wordCount')
    const grammar = conditions.some(({ kind, value }) => kind === 'type' && value === 'grammar-fill')
    const explicitListening = conditions.some(({ kind, value }) =>
      (kind === 'type' && value === 'listening') || (kind === 'slot' && typeof value === 'string' && value.startsWith('listening.')))
    const ranked = hits.map((hit) => ({
      ...hit,
      tier: bestScore ? contentTier(fieldEvidence.get(hit.id), uniqueTerms, phrase, explicitListening,
        Math.min(3, Math.ceil(hit.score * 3 / bestScore))) : 0,
      document: byId.get(hit.id),
    }))
    ranked.sort((a, b) => b.tier - a.tier
      || (wordSort ? (b.document.wordCount ?? 0) - (a.document.wordCount ?? 0) : 0)
      || (wordTarget === undefined ? 0 : Math.abs(a.document.wordCount - wordTarget) - Math.abs(b.document.wordCount - wordTarget))
      || (grammar ? facetWeight(b.document, conditions) - facetWeight(a.document, conditions) : 0)
      || defaultOrder(a.document, b.document))
    return ranked.slice(0, limit).map(({ id, score, tier }) => ({ id, score, tier }))
  }

  return {
    documents,
    serialize: () => engine.serialize(),
    serializeFieldEvidence: () => JSON.stringify([...fieldEvidence].map(([id, evidence]) => [id,
      Object.fromEntries(Object.entries(evidence).map(([field, { text, counts }]) => [field, { text, counts: [...counts] }])),
    ])),
    search(query, { limit = 10 } = {}) {
      const parsed = parseSearchQuery(query, { latestYear })
      if (hasLegacyNationalOne) {
        parsed.notices = parsed.notices.filter(({ code }) => code !== 'legacy-national-i-unavailable')
      }
      const { conditions, residualParts, notices } = parsed
      for (const { kind, value } of conditions) {
        if (kind !== 'yearRange' || !value || value.includes(null)) continue
        const [firstYear, lastYear] = value
        const missing = []
        for (let year = firstYear; year <= lastYear; year++) if (!years.has(year)) missing.push(year)
        if (missing.length) notices.push({ code: 'missing-years', years: missing })
      }
      if (defaultsToJanuary(conditions)) {
        notices.push({ code: 'zhejiang-2025-january' })
      }
      const noSearchableInput = Boolean(query.trim()) && !conditions.length && !residualParts.length
      const exact = noSearchableInput ? [] : collect(query, conditions, residualParts, limit)
      const similar = []
      if (exact.length || noSearchableInput) {
        if (noSearchableInput && !notices.length) notices.push({ code: 'no-searchable-input' })
        return { ...parsed, exact, similar }
      }

      const missingConditions = conditions.filter((condition) => !documents.some((document) => matches(document, condition)))
      notices.push({ code: 'no-exact-match', conditions, missingConditions })
      for (let end = residualParts.length - 1; end > 0 || (end === 0 && conditions.length); end--) {
        const hits = collect(query, conditions, residualParts.slice(0, end), limit)
        if (!hits.length) continue
        const removed = residualParts.slice(end).map(({ raw, span }) => ({ raw, span }))
        similar.push({ relaxed: { terms: removed.map(({ raw }) => raw), parts: removed }, hits })
        break
      }
      if (!similar.length) {
        // Label each one-condition relaxation separately, including removal of the sole filter.
        for (let offset = conditions.length - 1; offset >= 0; offset--) {
          const relaxed = conditions.filter((_, index) => index !== offset)
          if (conditions[offset].kind === 'sort') continue
          const hits = collect(query, relaxed, residualParts, limit)
          if (hits.length) similar.push({ relaxed: { condition: conditions[offset] }, hits })
        }
      }
      return { ...parsed, exact, similar }
    },
  }
}
