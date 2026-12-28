// 词条页「补例句」：git 词典里某个义项一条能显示的例句都没有时，从生产词典索引（otter.sqlite）按义项取一句。
// 规划线程 2026-12-11 定（BUB-479）：只给缺例句的义项、每个义项 1 句、一个词条最多补 MAX_SENSES 个义项；
// 索引没就绪（pending / 未启用）就不补；补来的句子只取当前读者打得开的卷，所以出处一定能点。
// 词条页先出来，这一步由前端在词条渲染后另发请求，不挡首屏。
import { isBlankPrompt, isErrorCorrectionGroup, isInsideName, isReadableSentence, LEADING_MARK, leadingBlankLength, readableExamples, startsMidSentence } from './exampleRules.mjs'
import { sectionLabel, shortPaperTitle } from './otter.mjs'

// 按已判次数分组后（BUB-552）高频词没例句的义项变多，take 有 12 个。生产实测它从 5 个补到 12 个：冷盘 63 → 268 ms，
// 热的 16 → 38 ms，单个义项最慢 69 ms，义项之间让出事件循环（2026-12-28）。
export const MAX_SENSES = 16
// 每次多取几行，跳过判义有歧义的、太短的（选项块里常常只有这个词本身）。
const CANDIDATES = 6
const MIN_SENTENCE_POINTS = 24

/** 索引里的一句（sentenceText、start/end 按 code point）→ 词条例句的样子。 */
export function exampleFrom(item) {
  const points = [...item.sentenceText]
  // 和 git 例句一样去掉句首空白、项目符号和七选五句首的空，偏移跟着挪；回到卷面时用 textOffset 加回来。
  let lead = leadingBlankLength(item.sentenceText, item.groupId)
  lead += [...(LEADING_MARK.exec(points.slice(lead).join(''))?.[0] ?? '')].length
  while (lead < points.length && /\s/u.test(points[lead])) lead += 1
  const text = points.slice(lead).join('').trimEnd()
  const start = item.start - lead
  const end = item.end - lead
  if (start < 0 || end <= start || end > [...text].length) return null
  return {
    exampleId: `index:${item.paperId}:${item.blockKey}:${item.sentence}:${item.start}`,
    text,
    highlightRanges: [[start, end]],
    ...(lead ? { textOffset: lead } : {}),
    source: {
      paperId: item.paperId,
      paperTitle: item.paperTitle,
      groupId: item.groupId,
      label: [shortPaperTitle(item.paperId, item.paperTitle ?? ''), sectionLabel(item.groupId)].filter(Boolean).join(' · '),
      locator: {
        ...(item.paragraphId ? { paragraphId: item.paragraphId } : {}),
        ...(item.questionId ? { questionId: item.questionId } : {}),
        sentence: item.sentence,
      },
      linkable: true,
      fromIndex: true,
    },
  }
}

const yieldToLoop = () => new Promise(resolve => setImmediate(resolve))
// 翻页：每页读义项索引 PAGE 行，最多 MAX_PAGES 页（2000 行）；到上限还没有就当这个义项没有例句。
export const PAGE = 200
export const MAX_PAGES = 10

const better = (a, b) => (a.role !== 'passage') - (b.role !== 'passage')
  || (a.tier !== 'gaokao') - (b.tier !== 'gaokao') || (b.year ?? 0) - (a.year ?? 0) || a.id - b.id

/**
 * 每个义项按页读候选（index.pageSenseOccurrences），页与页、义项与义项之间都让出事件循环，主线程单次只被一页占住
 * （BUB-479 冷盘计时：旧做法每个义项两次全量列表查询，高频词 370–396 ms）。凑够 CANDIDATES 条「真题正文」就停，
 * 否则翻完（或到 MAX_PAGES）再在读到的行里排序：正文优先、真题优先、新卷优先。
 * 取舍（规划线程认可）：「新卷优先」只在已读到的行里比；凑够即停后只看排在前面的 CANDIDATES 行，它们都打不开或太短时
 * 这个义项就不补，不再往后翻。
 * @param {{ index: any, entryId: string, senseIds: string[], viewer: { staff: boolean }, access: (paperId: string) => string }} input
 * @returns {Promise<{ pending: boolean, examples: Record<string, object>, capped?: string[] }>}
 */
export async function fillSenseExamples({ index, entryId, senseIds, viewer, access }) {
  const examples = {}
  // 翻到 MAX_PAGES 还没读完、最后也没补到例句的义项：调用方记日志，用来判断上限够不够（规划线程 2026-12-11）。
  const capped = []
  if (!index?.ready || (typeof index.listsReady === 'function' && !index.listsReady())) return { pending: true, examples }
  // 例句不露答案：选项和正文都可以，答案块不要。
  const readViewer = { staff: Boolean(viewer?.staff), answers: false }
  let first = true
  for (const senseId of [...new Set(senseIds)].slice(0, MAX_SENSES)) {
    const found = []
    let after = 0
    let readOut = false
    for (let page = 0; page < MAX_PAGES; page += 1) {
      if (!first) await yieldToLoop()
      first = false
      const result = index.pageSenseOccurrences(entryId, senseId, { viewer: readViewer, after, page: PAGE })
      if (result?.pending) return { pending: true, examples }
      // 题干不出例句（规划 12-10，12-15 重申）：只要正文、原文和选项。
      found.push(...(result?.rows ?? []).filter(row => row.role !== 'stem'))
      after = result?.after ?? after
      if (result?.done) { readOut = true; break }
      if (found.filter(row => row.role === 'passage' && row.tier === 'gaokao').length >= CANDIDATES) { readOut = true; break }
    }
    if (!found.length) {
      if (!readOut) capped.push(senseId)
      continue
    }
    await yieldToLoop()
    const ranked = found.sort(better).map(row => row.id)
    // 前几条都不能用（片名、称呼切断、太短），或只有半截句、多空句时，接着看后面的，最多看三批。
    const kind = { textOf: row => row.sentenceText, isOption: row => row.role === 'option' }
    const usable = []
    for (let at = 0; at < Math.min(ranked.length, CANDIDATES * 3) && !usable.some(row => isReadableSentence(row, kind)); at += CANDIDATES) {
      if (at) await yieldToLoop()
      usable.push(...index.senseOccurrencesById(entryId, senseId, ranked.slice(at, at + CANDIDATES), { viewer: readViewer }).filter(row => !row.ambiguous
        && access(row.paperId) === 'open'
        && !isErrorCorrectionGroup(row.groupId) && !row.cutAtTitle && !isInsideName(row.sentenceText, row.start, row.end)
        && !startsMidSentence(row.sentenceText) && !isBlankPrompt(row.sentenceText, row.start, row.end)
        && [...(row.sentenceText ?? '').trim()].length >= MIN_SENTENCE_POINTS))
    }
    // 半截句、多空句让位给读得通的完整句，和词条例句同一条规则；只有它们时才出。
    const [item] = readableExamples(usable, kind)
    const example = item && exampleFrom(item)
    if (example) examples[senseId] = example
    else if (!readOut) capped.push(senseId)
  }
  return { pending: false, examples, ...(capped.length ? { capped } : {}) }
}
