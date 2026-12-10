import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { gaokaoHeadwordVariants } from './gaokao.mjs'
import { groupSectionLabel } from './otter.mjs'

/**
 * 真题词频看板和按词找篇章（獭獭词典第一档）。
 *
 * 数据来自 otter-data/occurrences 的出现位置：第一次请求时把全部分片读一遍，按「词条 × 题组」聚成次数，
 * 之后只在内存里查。真题是全判的，次数完整；模拟卷每词每卷只判了最多 2 处，所以模拟次数取词条文件里的总数，
 * 题组列表只列已判到的那几组（等「搭好獭獭词典存储和自动进词」的全量出现位置接上后换数据源，接口不变）。
 *
 * 看不到的卷（软发布对非员工、撤下的卷）由调用方传 isHidden 过滤，次数和篇章一起扣掉。
 */

// 和词典底座接口 v1（/mnt/project-files/otter-dictionary/otter-index-contract-v1.md 第 4 节）同一套键。
// 词条拆错的义项：being 的「be 的 -ing 形式」两个义项其实是 be 的变形，算回 be，不让 being 排进高中词前列。
// 根上该在词条数据里改（已告知规划线程和存储线程），这里先在计数时改道。
const FORM_OF_SENSES = new Map([['w:being#s4', 'w:be'], ['w:being#s5', 'w:be']])

export const GROUP_TYPES = ['reading', 'sevenChoices', 'cloze', 'grammarFill', 'listening', 'writing', 'errorCorrection']
export const RECENT_YEARS = 5
const SORTS = new Set(['recent', 'real', 'mock', 'papers', 'alpha'])
// 词的层级（课标 2017 年版 2025 年修订附录词汇表的标注，取自 gaokao-frequency-source-content-v1）：
// initial 义务教育（初中）、required 必修、elective 选择性必修；表外的词是 beyond（超纲），短语单列 phrase。
// 看板默认只看高中词（必修 + 选择性必修），初中的 the、make、help 这类词次数高但不是备课要盯的词。
export const LEVELS = ['required', 'elective', 'initial', 'beyond', 'phrase']
const LEVEL_FILTERS = {
  senior: new Set(['required', 'elective']),
  required: new Set(['required']),
  elective: new Set(['elective']),
  initial: new Set(['initial']),
  beyond: new Set(['beyond']),
  phrase: new Set(['phrase']),
  all: new Set(LEVELS),
}
export const LEVEL_FILTER_KEYS = Object.keys(LEVEL_FILTERS)

export function readCurriculumLevels(rootDir) {
  const levels = new Map()
  try {
    const source = JSON.parse(readFileSync(path.join(rootDir, 'data/vocabulary/gaokao-frequency-source-content-v1.json'), 'utf8'))
    for (const { headword, curriculumTag } of source.entries ?? []) {
      if (!['initial', 'required', 'elective'].includes(curriculumTag)) continue
      for (const { folded } of gaokaoHeadwordVariants(headword)) if (!levels.has(folded)) levels.set(folded, curriculumTag)
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  return levels
}

export function levelOf({ headword, kind, lists = [] }, levels) {
  if (kind === 'phrase') return 'phrase'
  const tagged = levels.get(String(headword).toLowerCase())
  if (tagged) return tagged
  return lists.length ? 'required' : 'beyond'
}
export const FREQUENCY_PAGE_MAX = 100

export function groupTypeOf(groupId) {
  const tail = String(groupId).split(':').at(-1)
  if (/^reading(?:-[a-d])?$/i.test(tail)) return 'reading'
  if (tail === 'seven-choices') return 'sevenChoices'
  if (tail === 'cloze') return 'cloze'
  if (tail === 'grammar-fill') return 'grammarFill'
  if (tail.startsWith('listening')) return 'listening'
  if (tail === 'writing-short-error-correction') return 'errorCorrection'
  if (tail.startsWith('writing')) return 'writing'
  return 'other'
}

export function paperSourceOf(paperId) {
  return paperId.startsWith('paper-gaokao-') ? 'real' : 'mock'
}

export function paperYearOf(paperId) {
  const year = /-(20\d\d)(?=-|$)/.exec(paperId)?.[1]
  return year ? Number(year) : null
}

function emptyCounts() {
  return { real: 0, recent: 0, mock: 0, papers: 0, options: 0, byYear: {}, byType: {} }
}
// papers 只数真题卷（「出现在 N 份真题卷」）：模拟卷每词每卷只判了一部分，卷数不可靠。

export function buildFrequencyIndex({ shardRows }) {
  const papers = new Map()
  const groups = new Map()
  // entryId → Map(groupId → hits)。同一处（题组、段落或选项、句、起止）只算一次。
  const entries = new Map()
  const options = new Map()
  for (const { paperId, rows } of shardRows()) {
    if (!papers.has(paperId)) papers.set(paperId, { paperId, source: paperSourceOf(paperId), year: paperYearOf(paperId) })
    const seen = new Set()
    for (const row of rows) {
      if (row.paperId !== paperId || !row.entryId || !row.groupId) continue
      const entryId = FORM_OF_SENSES.get(row.senseId) ?? row.entryId
      // 题干里的词（What does paragraph 2 mainly…、Which is the best title…）是出题套话，不算这个词考过；
      // 正文、听力原文和选项照算（完形、七选五的考点在选项里）。
      if (row.questionId && !row.questionId.includes('#option') && !row.questionId.startsWith('option-bank:') && !row.paragraphId) continue
      // 读后续写给的段首提示「Paragraph 1: …」也是格式套话。
      if (row.surface === 'Paragraph' && row.start === 0 && /:writing/.test(row.groupId)) continue
      const type = groupTypeOf(row.groupId)
      const key = JSON.stringify([entryId, row.groupId, row.paragraphId ?? row.questionId, row.sentence, row.start])
      if (seen.has(key)) continue
      seen.add(key)
      if (!groups.has(row.groupId)) groups.set(row.groupId, { groupId: row.groupId, paperId, type })
      let hits = entries.get(entryId)
      if (!hits) entries.set(entryId, hits = new Map())
      hits.set(row.groupId, (hits.get(row.groupId) ?? 0) + 1)
      // 选项、选项库里的命中是「考点」（完形、七选五、听力选项），按题组另记一份。
      if (row.questionId && (row.questionId.includes('#option') || row.questionId.startsWith('option-bank:'))) {
        let tested = options.get(entryId)
        if (!tested) options.set(entryId, tested = new Map())
        tested.set(row.groupId, (tested.get(row.groupId) ?? 0) + 1)
      }
    }
  }
  const years = [...papers.values()].filter(paper => paper.source === 'real' && paper.year).map(paper => paper.year)
  const latestYear = years.length ? Math.max(...years) : null
  return { papers, groups, entries, options, latestYear, recentFrom: latestYear ? latestYear - RECENT_YEARS + 1 : null }
}

export function countsFor(index, entryId, { isHidden = () => false, mockTotal } = {}) {
  const counts = emptyCounts()
  const hits = index.entries.get(entryId)
  const paperIds = new Set()
  let indexedMock = 0
  for (const [groupId, n] of hits ?? []) {
    const group = index.groups.get(groupId)
    const paper = index.papers.get(group.paperId)
    if (isHidden(paper.paperId)) continue
    if (paper.source === 'mock') {
      indexedMock += n
      continue
    }
    counts.real += n
    counts.options += index.options?.get(entryId)?.get(groupId) ?? 0
    paperIds.add(paper.paperId)
    if (paper.year) counts.byYear[paper.year] = (counts.byYear[paper.year] ?? 0) + n
    if (paper.year && paper.year >= index.recentFrom) counts.recent += n
    counts.byType[group.type] = (counts.byType[group.type] ?? 0) + n
  }
  // 模拟卷只判了一部分：词条文件里的总数更全，取两者里大的。
  counts.mock = Math.max(indexedMock, mockTotal ?? 0)
  counts.papers = paperIds.size
  return counts
}

// 竖条和年份范围全站一套：库里有真题的全部年份（看板、词条页、点词徽章一样，规划线程 2026-12-10）。
function realYears(index) {
  if (!index.latestYear) return []
  const years = [...index.papers.values()].filter(paper => paper.source === 'real' && paper.year).map(paper => paper.year)
  const years2 = []
  for (let year = Math.min(...years); year <= index.latestYear; year += 1) years2.push(year)
  return years2
}

function compare(sort) {
  if (sort === 'alpha') return (a, b) => a.headword.localeCompare(b.headword, 'en')
  return (a, b) => b.counts[sort] - a.counts[sort] || b.counts.real - a.counts.real
    || b.counts.mock - a.counts.mock || a.headword.localeCompare(b.headword, 'en')
}

export function createOtterFrequency({ otter, readShards, levels = new Map() }) {
  let index
  let rows
  const load = () => {
    if (!index) index = buildFrequencyIndex({ shardRows: readShards ?? (() => readOccurrenceShards(otter.dir)) })
    return index
  }
  // 不按人过滤时的整表，按需算一次；有卷被藏的请求单独算（藏卷很少，算一遍 6 千词条几十毫秒）。
  function table(isHidden, hiddenAny) {
    const current = load()
    const build = () => otter.listEntries().map(({ entryId, headword, kind, lists = [], counts }) => ({
      entryId, headword, kind: kind === 'phrase' ? 'phrase' : 'word',
      level: levelOf({ headword, kind, lists }, levels),
      counts: countsFor(current, entryId, { isHidden, mockTotal: hiddenAny ? 0 : counts?.mock }),
    }))
    if (hiddenAny) return build()
    if (!rows) rows = build()
    return rows
  }

  function hiddenPapers(isHidden) {
    const hidden = new Set()
    for (const paperId of load().papers.keys()) if (isHidden(paperId)) hidden.add(paperId)
    return hidden
  }

  let warming = null
  return {
    /** 已经聚好时同步给一份摘要；还没聚好就在后台开始聚、这次返回 null（查词卡不为它多等 1 秒多）。 */
    summary(entry, { isHidden = () => false } = {}) {
      if (!index) {
        warming ??= setImmediate(() => { try { load() } catch { /* 下次请求再试 */ } finally { warming = null } })
        return null
      }
      const realPapers = [...index.papers.values()].filter(paper => paper.source === 'real' && !isHidden(paper.paperId)).length
      return { counts: countsFor(index, entry.entryId, { isHidden, mockTotal: entry.counts?.mock }), years: realYears(index), realPapers }
    },

    list({ sort = 'papers', level = 'senior', type = null, q = '', offset = 0, limit = 50, isHidden = () => false } = {}) {
      const current = load()
      const hidden = hiddenPapers(isHidden)
      const safeSort = SORTS.has(sort) ? sort : 'papers'
      const query = String(q || '').trim().toLowerCase()
      const safeType = GROUP_TYPES.includes(type) ? type : null
      let items = table(id => hidden.has(id), hidden.size > 0)
      const levels = {}
      for (const item of items) if (item.counts.real > 0) levels[item.level] = (levels[item.level] ?? 0) + 1
      const safeLevel = Object.hasOwn(LEVEL_FILTERS, level) ? level : 'senior'
      // 搜词时不受层级限制：老师找的就是这个词。
      if (!query) items = items.filter(item => LEVEL_FILTERS[safeLevel].has(item.level))
      if (query) items = items.filter(item => item.headword.toLowerCase().includes(query))
      if (safeType) items = items.filter(item => (item.counts.byType[safeType] ?? 0) > 0)
      if (safeSort !== 'alpha' && !query) items = items.filter(item => item.counts[safeSort] > 0)
      const sorted = safeType && safeSort !== 'alpha'
        ? [...items].sort((a, b) => (b.counts.byType[safeType] ?? 0) - (a.counts.byType[safeType] ?? 0) || compare(safeSort)(a, b))
        : [...items].sort(compare(safeSort))
      const start = Math.max(0, Math.trunc(Number(offset) || 0))
      const size = Math.min(FREQUENCY_PAGE_MAX, Math.max(1, Math.trunc(Number(limit) || 50)))
      const years = realYears(current)
      return {
        total: sorted.length,
        sort: safeSort,
        level: safeLevel,
        levels,
        years,
        realPapers: [...current.papers.values()].filter(paper => paper.source === 'real' && !hidden.has(paper.paperId)).length,
        items: sorted.slice(start, start + size).map((item, i) => ({ ...item, rank: start + i + 1 })),
      }
    },

    /**
     * 一个词出现过的题组，一组一行；真题在前、年份新的在前、次数多的在前。
     * 词条页「在卷子里」一节的数据（界面由「点词查词并联动全站」线程写，2026-12-10 定）。
     * 每组带前 5 个命中句 sentences（现在取自词条例句；底座上线后换成全量出现位置，字段不变，sentenceStart/blockHash 才有值）。
     */
    passages(entry, { source = 'all', type = null, senseId = null, isHidden = () => false } = {}) {
      const current = load()
      const hits = current.entries.get(entry.entryId)
      const sentences = new Map()
      for (const sense of entry.senses ?? []) {
        for (const example of sense.examples ?? []) {
          const { groupId, locator = {} } = example.source
          if (!sentences.has(groupId)) sentences.set(groupId, [])
          sentences.get(groupId).push({
            sentenceText: example.text, highlightRanges: example.highlightRanges ?? null, senseId: sense.senseId,
            glossZh: sense.glossZh, paragraphId: locator.paragraphId ?? null, questionId: locator.questionId ?? null,
            sentence: locator.sentence ?? null, sentenceStart: null, blockHash: null,
          })
        }
      }
      const items = []
      const facets = { source: { real: 0, mock: 0 }, type: {}, years: {}, senses: {} }
      for (const [groupId, n] of hits ?? []) {
        const group = current.groups.get(groupId)
        const paper = current.papers.get(group.paperId)
        if (isHidden(paper.paperId)) continue
        // 没有句子的命中（只判了计数、没存句子）先不露空行，等词典底座的全量位置。
        const lines = sentences.get(groupId)
        if (!lines) continue
        facets.source[paper.source] += 1
        if ((source === 'real' || source === 'mock') && paper.source !== source) continue
        facets.type[group.type] = (facets.type[group.type] ?? 0) + 1
        if (type && group.type !== type) continue
        for (const id of new Set(lines.map(line => line.senseId))) facets.senses[id] = (facets.senses[id] ?? 0) + 1
        if (senseId && !lines.some(line => line.senseId === senseId)) continue
        if (paper.year) facets.years[paper.year] = (facets.years[paper.year] ?? 0) + 1
        const shown = senseId ? lines.filter(line => line.senseId === senseId) : lines
        items.push({
          groupId, paperId: paper.paperId, source: paper.source, year: paper.year, type: group.type, hits: n,
          tested: (current.options.get(entry.entryId)?.get(groupId) ?? 0) > 0,
          paperLabel: otter.paperLabel(paper.paperId), sectionLabel: groupSectionLabel(groupId) ?? null,
          sentences: shown.slice(0, 5),
        })
      }
      items.sort((a, b) => (a.source === b.source ? 0 : a.source === 'real' ? -1 : 1)
        || (b.year ?? 0) - (a.year ?? 0) || b.hits - a.hits || a.groupId.localeCompare(b.groupId))
      const realPapers = [...current.papers.values()].filter(paper => paper.source === 'real' && !isHidden(paper.paperId)).length
      const counts = countsFor(current, entry.entryId, { isHidden, mockTotal: entry.counts?.mock })
      return { entryId: entry.entryId, headword: entry.headword, counts, years: realYears(current), recentFrom: current.recentFrom,
        realPapers, total: items.length, facets, items }
    },
  }
}

export function readOccurrenceShards(dir) {
  const shardDir = path.join(dir, 'occurrences')
  let names
  try {
    names = readdirSync(shardDir).filter(name => name.endsWith('.ndjson')).sort()
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  // 一次只拿一份卷的行，读完就丢，免得 110 MB 的文本一起留在内存里。
  return {
    *[Symbol.iterator]() {
      for (const name of names) {
        const paperId = name.slice(0, -'.ndjson'.length)
        const text = readFileSync(path.join(shardDir, name), 'utf8')
        const rows = []
        for (const line of text.split('\n')) {
          if (!line.trim()) continue
          try {
            const row = JSON.parse(line)
            rows.push({ paperId: row.paperId, groupId: row.groupId, entryId: row.entryId,
              paragraphId: row.paragraphId, questionId: row.questionId, sentence: row.sentence, start: row.start,
              surface: row.surface, senseId: row.senseId })
          } catch {
            // 坏行跳过，不让一行拖垮整个看板。
          }
        }
        yield { paperId, rows }
      }
    },
  }
}
