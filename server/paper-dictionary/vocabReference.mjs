// 词汇报告的真题区间（BUB-634）：同一题位的真题里，词数、选项、句长、派生合成、超纲词个数各从多少到多少。
// 数在 otter-data/vocab-report/reference.json，每份真题一行，由 scripts/paper-dictionary/vocab-report/update-reference.mjs 从题库量出来，
// 人看过再提交；区间、「真题互相比」都在这里现算，页面上的年份和份数也从表里来，没有写死的份数。
import { readFileSync } from 'node:fs'
import path from 'node:path'

export const VOCAB_REFERENCE_FILE = path.join('server', 'paper-dictionary', 'otter-data', 'vocab-report', 'reference.json')
/** 参照组：最近这么多年的新高考、浙江和几省联考。新一年进来，最老一年退出。 */
export const REFERENCE_YEARS = 6
/** 出界分两档：词数、选项、句长超出端点 10% 以内算略微，占比超出不到 1 个百分点算略微。只在这里改。 */
export const CLEAR_RATIO = 0.1
export const CLEAR_POINTS = 1
/** 超纲词个数本来就小，按个数分档：比最多的真题还多出这么多个算明显。 */
export const CLEAR_COUNT = 2
/** 同类真题少于这么多份就不比。 */
const MIN_PAPERS = 5
/** 一篇的词数不到最短真题的一半：正文多半没录全（表格做成了图），不比。 */
const MISSING_TEXT_RATIO = 0.5
/** 正文里超过这么大比例的词还没判义，熟词生义的处数就还不完整，不和真题平均比。 */
const PENDING_SENSE_RATIO = 0.1

/** 计入「N 项里 M 项」的数，偏高、偏低都算出界；points 是占比，按百分点分档。 */
const METRICS = {
  words: { digits: 0 }, choices: { digits: 1 }, sentence: { digits: 1 },
  derived: { digits: 1, points: true }, offWords: { digits: 0, count: true }, load: { digits: 0 },
}
const SLOT_METRICS = ['words', 'choices', 'sentence', 'derived', 'offWords']
const round = (value, digits) => Math.round(value * 10 ** digits + Number.EPSILON) / 10 ** digits

/** 卷号 → 哪一年的参照卷；全国卷、模拟卷返回 null。 */
export function referenceYear(paperId) {
  const hit = /^paper-gaokao-(\d{4})-(?:i|ii|zhejiang(?:-[a-z]+)?|[a-z]+-provinces(?:-[a-z]+)?)$/u.exec(paperId)
  return hit ? Number(hit[1]) : null
}
/** 从已有的卷号里挑参照组：最近一年往前数 REFERENCE_YEARS 年。 */
export function selectReference(paperIds) {
  const dated = paperIds.map(id => [id, referenceYear(id)]).filter(([, year]) => year)
  const latest = Math.max(...dated.map(([, year]) => year))
  return dated.filter(([, year]) => year > latest - REFERENCE_YEARS).map(([id]) => id).sort()
}

/** 一份报告里能拿来比的数。阅读多出第五篇的卷另算一类（shape），不和现在的混。 */
export function measuredReport({ paper, passages, shape }) {
  const share = (status, stat) => status === 'ready' ? { derived: stat.pct.derived, offWords: stat.offWords } : {}
  const slots = Object.fromEntries(passages.filter(item => item.status !== 'none').map(({ family, status, stat }) => [family, {
    words: stat.words, ...(stat.choices ? { choices: stat.choices.average } : {}), sentence: stat.avgSentence, ...share(status, stat),
    ...(status === 'ready' && stat.pendingSenses === 0 ? { senses: stat.unfamiliar } : {}),
  }]))
  const missing = passages.filter(item => item.status === 'none').map(item => item.family)
  return {
    ...(shape ? { shape } : {}), slots, ...(missing.length ? { missing } : {}),
    paper: { ...(paper.stat.readingLoad ? { load: paper.stat.readingLoad } : {}), sentence: paper.stat.avgSentence, ...share(paper.status, paper.stat),
      ...(paper.status === 'ready' && paper.stat.pendingSenses <= paper.stat.counted * PENDING_SENSE_RATIO ? { senses: paper.stat.unfamiliar } : {}) },
  }
}

export function quantile(sorted, share) {
  const at = (sorted.length - 1) * share
  const low = Math.floor(at)
  return sorted[low] + ((sorted[low + 1] ?? sorted[low]) - sorted[low]) * (at - low)
}
function rangeOf(values, metric) {
  if (values.length < MIN_PAPERS) return null
  const sorted = [...values].sort((a, b) => a - b)
  const { digits } = METRICS[metric]
  return { min: round(sorted[0], digits), p10: round(quantile(sorted, 0.1), digits), p90: round(quantile(sorted, 0.9), digits), max: round(sorted.at(-1), digits), papers: sorted.length }
}

/** 一个数在区间哪里：side in / over / under；出界时 clear 说明显不明显，gap 是超出端点多少。 */
export function placeInRange(metric, raw, range) {
  const { digits, points, count } = METRICS[metric]
  const value = round(raw, digits)
  if (value >= range.min && value <= range.max) return { value, side: 'in' }
  const side = value > range.max ? 'over' : 'under'
  const edge = side === 'over' ? range.max : range.min
  const gap = round(Math.abs(value - edge), digits)
  return { value, side, gap, clear: count ? gap >= CLEAR_COUNT : points ? gap >= CLEAR_POINTS : gap > edge * CLEAR_RATIO }
}

/**
 * 超纲词另说一句「多于百分之多少的真题」（Owner 2026-12-28）：一份真题一票，个别特别多的搅不乱。values 从少到多，画点用。
 * 取整后是 100 但还有真题不比它少的，写 99。
 */
function amongPeers(value, others) {
  const values = [...others].sort((a, b) => a - b)
  const below = values.filter(other => other < value).length
  return { above: below === values.length ? 100 : Math.min(99, Math.round(100 * below / values.length)), values }
}

const valueAt = (measured, slot, metric) => (slot ? measured.slots[slot] : measured.paper)?.[metric]
const compareAt = (measured, others, slot, metric) => {
  const value = valueAt(measured, slot, metric)
  if (value === undefined || value === null) return null
  const known = others.map(other => valueAt(other, slot, metric)).filter(item => item !== undefined && item !== null)
  const range = rangeOf(known, metric)
  if (!range) return null
  return { ...placeInRange(metric, value, range), ...range, ...(METRICS[metric].count ? amongPeers(value, known) : {}) }
}

export function readVocabReference(rootDir) {
  return vocabReference(JSON.parse(readFileSync(path.join(rootDir, VOCAB_REFERENCE_FILE), 'utf8')))
}
export function vocabReference({ papers = {} } = {}) {
  const all = Object.entries(papers).map(([paperId, measured]) => ({ paperId, year: referenceYear(paperId), ...measured }))
  const alike = shape => all.filter(paper => (paper.shape ?? null) === (shape ?? null))

  /** 真题互相比：每份真题和其余的比，只数这几项，通常几项在区间内。中位数落在两个整数中间时两头都给。 */
  function peers(group, counted) {
    const inside = group.filter(paper => counted.every(([slot, metric]) => (valueAt(paper, slot, metric) ?? null) !== null)).map(paper => {
      const others = group.filter(other => other !== paper)
      return counted.filter(([slot, metric]) => compareAt(paper, others, slot, metric)?.side === 'in').length
    }).sort((a, b) => a - b)
    if (inside.length < MIN_PAPERS) return null
    const middle = quantile(inside, 0.5)
    return { low: Math.floor(middle), high: Math.ceil(middle), least: inside[0], papers: inside.length }
  }

  return function compare(paperId, measured) {
    const group = alike(measured.shape)
    const others = group.filter(paper => paper.paperId !== paperId)
    if (others.length < MIN_PAPERS) return null
    const counted = []
    const slots = {}
    const add = (slot, metric) => {
      const item = compareAt(measured, others, slot, metric)
      if (item) counted.push([slot, metric, item.side])
      return item
    }
    // 正文没录全的篇：词数、句长、占比都不是这一篇的，只有选项还能比。正文里一个英文词都没有（整篇做成了图）的，真题这个题位有正文就算没录全。
    const short = Object.keys(measured.slots).filter(slot => {
      const item = compareAt(measured, others, slot, 'words')
      return item && item.value < item.min * MISSING_TEXT_RATIO
    })
    const incomplete = [...short, ...(measured.missing ?? []).filter(slot => others.filter(other => other.slots[slot]).length >= MIN_PAPERS)]
    // 少了一篇，整卷的数就不是整卷的：总词数、句长、占比、生义处数都不比。
    const whole = !incomplete.length
    const load = whole ? add(null, 'load') : null
    for (const slot of Object.keys(measured.slots)) {
      slots[slot] = Object.fromEntries((incomplete.includes(slot) ? ['choices'] : SLOT_METRICS).map(metric => [metric, add(slot, metric)]).filter(([, item]) => item))
    }
    // 整卷的句长和占比只摆出来，不另计一项（各篇已经数过）。
    const paper = Object.fromEntries([['load', load], ...(whole ? ['sentence', 'derived', 'offWords'] : []).map(metric => [metric, compareAt(measured, others, null, metric)])].filter(([, item]) => item))
    const senses = others.map(other => other.paper.senses).filter(Number.isInteger)
    const years = others.map(other => other.year)
    return {
      basis: { from: Math.min(...years), to: Math.max(...years), papers: others.length, self: others.length < group.length },
      total: counted.length, inside: counted.filter(([, , side]) => side === 'in').length, peers: peers(group, counted),
      paper, slots, incomplete, ...(whole && senses.length && measured.paper.senses !== undefined ? { senses: round(senses.reduce((sum, value) => sum + value, 0) / senses.length, 1) } : {}),
    }
  }
}
