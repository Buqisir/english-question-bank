// 「词表」和词汇报告的超纲词对得上：只留正文建一遍词表，它的超纲词和报告标红的词逐词比（词形归到同一个词）。
import { buildPaperVocabulary, reportOffSyllabus } from '../../../server/paper-dictionary/paperVocabulary.mjs'

const lower = value => String(value).toLowerCase().replaceAll('’', "'")

export function offWordMismatch({ occurrences, report, otter, tables }) {
  const paragraphs = new Set(occurrences.blocks.filter(block => block.blockKind === 'paragraph').map(block => block.blockKey))
  const ready = new Set(report.passages.filter(passage => passage.status === 'ready').map(passage => passage.groupId))
  const inBody = row => paragraphs.has(row.blockKey) && ready.has(row.groupId)
  const body = { ...occurrences, rows: occurrences.rows.filter(inBody), strays: (occurrences.strays ?? []).filter(inBody) }
  const offSyllabus = reportOffSyllabus(report, occurrences, tables)
  const vocabulary = buildPaperVocabulary({ occurrences: body, entryById: otter.entryById, findId: otter.findId, offSyllabus })
  const listed = vocabulary.items.filter(item => item.categories.includes('outOfSyllabus'))
  const lemmaAt = new Map(body.strays.map(stray => [`${stray.groupId}|${lower(stray.surface)}`, stray.lemma]))
  const red = new Map()
  for (const passage of report.passages) {
    if (passage.status !== 'ready') continue
    for (const token of passage.tokens) if (token.class === 'off') red.set(`${passage.groupId}|${lower(token.word)}`, { word: lower(token.word), lemma: lemmaAt.get(`${passage.groupId}|${lower(token.word)}`) })
  }
  const formsOf = item => {
    const entry = otter.entryById(item.entryId)
    return new Set([item.headword, ...(entry?.forms ?? []), ...(entry?.variants ?? [])].map(form => lower(form?.form ?? form?.headword ?? form)))
  }
  const same = (item, { word, lemma }) => {
    const forms = item.forms ??= formsOf(item)
    return forms.has(word) || (lemma && forms.has(lower(lemma))) || [word.replace(/ies$/u, 'y'), word.replace(/es$/u, ''), word.replace(/s$/u, '')].some(stem => forms.has(stem))
  }
  const words = [...red.values()]
  return { listed: listed.map(item => item.headword), red: [...new Set(words.map(item => item.word))],
    missing: words.filter(word => !listed.some(item => same(item, word))).map(item => item.word),
    extra: listed.filter(item => !words.some(word => same(item, word))).map(item => item.headword) }
}
