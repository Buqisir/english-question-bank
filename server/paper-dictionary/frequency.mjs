import { readFileSync, readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { curriculumLevelsOf, sectionLabel } from './otter.mjs'
import { entryRedirects } from './entryRedirects.mjs'
import { paperSourceOf, paperYearOf } from './paperIds.mjs'
import { CURRICULUM_DERIVED_LIST, CURRICULUM_ROOT_LIST } from './otterMatch.mjs'
import { knownTier } from '../../shared/paper-dictionary/strayWord.mjs'
import { offSyllabusLabel, sharedVocabTables, wordForm } from './vocabReport.mjs'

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
// 模拟次数没按文章去重（同一篇被多套模拟卷复用会虚高），换底座前只显示、不参与排序（规划线程 2026-12-10）。
const SORTS = new Set(['recent', 'real', 'papers', 'alpha'])
// 词的层级（课标 2017 年版 2025 年修订附录词汇表的标注，取自 gaokao-frequency-source-content-v1）：
// initial 义务教育（初中）、required 必修、elective 选择性必修；表外的词是 beyond（超纲），短语单列 phrase。
// 看板默认只看高中词（必修 + 选择性必修），初中的 the、make、help 这类词次数高但不是备课要盯的词。
// root：课标只收了派生词的词根（contribute ← contribution，curriculumRoot），只进「全部」，不归超纲（规划线程 12-16 定）。
// derived：由课标词派生、合成的常用词（carefully、wildlife，indexTier，BUB-518 12-17 升词条），同样只进「全部」、不归超纲。
// 超纲、派生两档听词汇报告的归类（words.json，BUB-634），和词条页的「超纲」标签同一个判断：
// late：只在 3100 词表里的词（bias），和必修、选择性必修一起进「高中词」；lateDerived：由这类词派生的（controversy）；
// other：课标词的另一种写法、语气词、缩写、拼音，和在 3000 里但附录没标层级的（dad、bye），不写标签；义教课标有的算 initial。
export const LEVELS = ['required', 'elective', 'initial', 'beyond', 'phrase', 'root', 'derived', 'late', 'lateDerived', 'other']
const LEVEL_FILTERS = {
  senior: new Set(['required', 'elective', 'late']),
  required: new Set(['required']),
  elective: new Set(['elective']),
  initial: new Set(['initial']),
  beyond: new Set(['beyond']),
  phrase: new Set(['phrase']),
  all: new Set(LEVELS),
}
export const LEVEL_FILTER_KEYS = Object.keys(LEVEL_FILTERS)

export function readCurriculumLevels(rootDir) {
  try {
    return curriculumLevelsOf(JSON.parse(readFileSync(path.join(rootDir, 'server/vocabulary-data/gaokao-frequency-source-content-v1.json'), 'utf8')))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return new Map()
  }
}

/** 看板分档用的判断表；没有表（测试用的空目录）就照词条自己的标记分。 */
export function readLevelTables(rootDir) {
  try {
    return sharedVocabTables(rootDir)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

export function levelOf({ headword, kind, lists = [], curriculumRoot = false, indexTier = null }, levels, tables = null) {
  if (kind === 'phrase') return 'phrase'
  const tagged = levels.get(String(headword).toLowerCase())
  if (tagged) return tagged
  const root = curriculumRoot || lists.includes(CURRICULUM_ROOT_LIST)
  const known = knownTier({ indexTier }) || lists.includes(CURRICULUM_DERIVED_LIST)
  if (tables && offSyllabusLabel(tables, { headword, kind, lists, curriculumRoot: root, indexTier: known ? 'derived' : null })) return 'beyond'
  if (root) return 'root'
  // 附录里没标层级的不猜：义教课标有的算初中；只在 3100 的单独一档，其余不写标签。
  const row = tables?.words.get(wordForm(headword))
  if (!known && row?.[0] === 'listed' && row[1] === 'junior') return 'initial'
  if (!known && lists.length) return lists.includes('3100') && !lists.includes('3000') ? 'late' : 'other'
  if (tables) {
    const judged = row?.[0]
    if (judged === 'only-3100') return 'lateDerived'
    return ['derived', 'listed-derived'].includes(judged) || !judged && known ? 'derived' : 'other'
  }
  return known ? 'derived' : 'beyond'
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

export { paperSourceOf, paperYearOf }

function emptyCounts() {
  return { real: 0, recent: 0, mock: 0, papers: 0, options: 0, byYear: {}, byType: {} }
}
// papers 只数真题卷（「出现在 N 份真题卷」）：模拟卷每词每卷只判了一部分，卷数不可靠。

const yieldToLoop = () => new Promise(resolve => setImmediate(resolve))

/**
 * 聚合不卡请求：一份卷一份卷地读，每读完一份让出一次事件循环（生产是单个 Node 进程，同步算 1.5 秒全站都会卡）。
 * 数据来自随发布打包的 git 文件，进程里从不失效，只在部署重启后重算一次。
 */
export async function buildFrequencyIndex({ shardRows, entryOfSense = () => null }) {
  const papers = new Map()
  const groups = new Map()
  // entryId → Map(groupId → hits)。同一处（题组、段落或选项、句、起止）只算一次。
  const entries = new Map()
  const options = new Map()
  for await (const { paperId, rows } of shardRows()) {
    await yieldToLoop()
    if (!papers.has(paperId)) papers.set(paperId, { paperId, source: paperSourceOf(paperId), year: paperYearOf(paperId) })
    const seen = new Set()
    for (const row of rows) {
      if (row.paperId !== paperId || !row.entryId || !row.groupId) continue
      const entryId = FORM_OF_SENSES.get(row.senseId) ?? entryOfSense(row.senseId) ?? row.entryId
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
  let hiddenMock = 0
  for (const [groupId, n] of hits ?? []) {
    const group = index.groups.get(groupId)
    const paper = index.papers.get(group.paperId)
    if (isHidden(paper.paperId)) {
      if (paper.source === 'mock') hiddenMock += n
      continue
    }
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
  // 模拟卷只判了一部分：词条文件里的总数更全。总数里扣掉看不到的卷里已判到的那部分，再和看得到的已判次数取大。
  // 已知局限：看不到的模拟卷里没判到的次数还留在总数里，会略多；底座全量位置接上后按卷精确扣。
  counts.mock = Math.max(indexedMock, (mockTotal ?? 0) - hiddenMock)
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
    || a.headword.localeCompare(b.headword, 'en')
}

/**
 * 看板一页：按层级、题型、搜词筛，按排序键排，切页。git 数据和词典底座（otterReads，读路径切换后）共用，
 * rows 是全部词条 { entryId, headword, kind, level, counts }。
 */
export function frequencyPage(rows, { sort = 'papers', level = 'senior', type = null, q = '', offset = 0, limit = 50 } = {}) {
  const safeSort = SORTS.has(sort) ? sort : 'papers'
  const query = String(q || '').trim().toLowerCase()
  const safeType = GROUP_TYPES.includes(type) ? type : null
  let items = rows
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
  return {
    total: sorted.length,
    sort: safeSort,
    level: safeLevel,
    levels,
    items: sorted.slice(start, start + size).map((item, i) => ({ ...item, rank: start + i + 1 })),
  }
}

export function createOtterFrequency({ otter, readShards, levels = new Map(), levelTables = null }) {
  let index
  let building = null
  let failedAt = 0
  // 只建一次；建的时候别的请求照常走，等它的请求 await 同一个 Promise。
  function ready() {
    if (index) return Promise.resolve(index)
    // 读坏了一分钟内不再重读 110 MB。
    if (Date.now() - failedAt < 60_000) {
      return Promise.reject(Object.assign(new Error('frequency index unavailable'), { code: 'DICTIONARY_UNAVAILABLE', status: 503 }))
    }
    building ??= buildFrequencyIndex({
      shardRows: readShards ?? (() => readOccurrenceShards(otter.dir)),
      // 撤下的义项（found 里 find 的义项，BUB-561）算到去处的词条上，和生产改挂后的口径一致。
      entryOfSense: senseId => entryRedirects().sense(senseId).entryId,
    })
      .then(built => { index = built; return built })
      .catch(error => {
        failedAt = Date.now()
        throw Object.assign(new Error('frequency index unavailable', { cause: error }), { code: 'DICTIONARY_UNAVAILABLE', status: 503 })
      })
      .finally(() => { building = null })
    return building
  }
  // 整表按「看不到哪些卷」缓存：大家多半是同一种（全看得到，或只看不到软发布卷），最多留 8 种。
  // 6 千词条分批算，每 500 条让一次事件循环。
  const tables = new Map()
  function table(current, hidden) {
    const key = [...hidden].sort().join('\n')
    // 缓存进行中的 Promise：同一种可见范围的并发请求只算一遍。
    if (!tables.has(key)) {
      if (tables.size >= 8) tables.delete(tables.keys().next().value)
      tables.set(key, buildTable(current, hidden))
    }
    return tables.get(key)
  }
  async function buildTable(current, hidden) {
    const isHidden = id => hidden.has(id)
    const rows = []
    // 被并掉的旧词条（BUB-512）不上看板。
    const all = otter.listEntries().filter(entry => !otter.isRedirected?.(entry.entryId))
    for (let i = 0; i < all.length; i += 1) {
      if (i % 500 === 499) await yieldToLoop()
      const { entryId, headword, kind, lists = [], curriculumRoot, indexTier, counts } = all[i]
      rows.push({
        entryId, headword, kind: kind === 'phrase' ? 'phrase' : 'word',
        level: levelOf({ headword, kind, lists, curriculumRoot, indexTier }, levels, levelTables),
        counts: countsFor(current, entryId, { isHidden, mockTotal: counts?.mock }),
      })
    }
    return rows
  }

  function hiddenPapers(current, isHidden) {
    const hidden = new Set()
    for (const paperId of current.papers.keys()) if (isHidden(paperId)) hidden.add(paperId)
    return hidden
  }

  return {
    ready,
    /** 已经聚好时同步给一份摘要；还没聚好就在后台开始聚、这次返回 null（查词卡不为它多等 1 秒多）。 */
    summary(entry, { isHidden = () => false } = {}) {
      if (!index) {
        ready().catch(() => { /* 下次请求再试 */ })
        return null
      }
      const realPapers = [...index.papers.values()].filter(paper => paper.source === 'real' && !isHidden(paper.paperId)).length
      return { counts: countsFor(index, entry.entryId, { isHidden, mockTotal: entry.counts?.mock }), years: realYears(index), realPapers }
    },

    async list({ sort = 'papers', level = 'senior', type = null, q = '', offset = 0, limit = 50, isHidden = () => false } = {}) {
      const current = await ready()
      const hidden = hiddenPapers(current, isHidden)
      return {
        ...frequencyPage(await table(current, hidden), { sort, level, type, q, offset, limit }),
        years: realYears(current),
        realPapers: [...current.papers.values()].filter(paper => paper.source === 'real' && !hidden.has(paper.paperId)).length,
      }
    },

    /**
     * 一个词出现过的题组，一组一行；真题在前、年份新的在前、次数多的在前。
     * 词条页「在卷子里」一节的数据（界面由「点词查词并联动全站」线程写，2026-12-10 定）。
     * 每组带前 5 个命中句 sentences（现在取自词条例句；底座上线后换成全量出现位置，字段不变，sentenceStart/blockHash 才有值）。
     */
    async passages(entry, { source = 'all', type = null, senseId = null, isHidden = () => false } = {}) {
      const current = await ready()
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
          paperLabel: otter.paperLabel(paper.paperId), sectionLabel: sectionLabel(groupId) ?? null,
          sentences: shown.slice(0, 5),
        })
      }
      items.sort((a, b) => (a.source === b.source ? 0 : a.source === 'real' ? -1 : 1)
        || (b.year ?? 0) - (a.year ?? 0) || b.hits - a.hits || a.groupId.localeCompare(b.groupId))
      const realPapers = [...current.papers.values()].filter(paper => paper.source === 'real' && !isHidden(paper.paperId)).length
      const counts = countsFor(current, entry.entryId, { isHidden, mockTotal: entry.counts?.mock })
      return { entryId: entry.entryId, headword: entry.headword, counts, years: realYears(current), recentFrom: current.recentFrom,
        realPapers, total: items.length, bySource: { real: items.filter(item => item.source === 'real').length,
          mock: items.filter(item => item.source === 'mock').length }, facets, items }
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
    async *[Symbol.asyncIterator]() {
      for (const name of names) {
        const paperId = name.slice(0, -'.ndjson'.length)
        const text = await readFile(path.join(shardDir, name), 'utf8')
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
