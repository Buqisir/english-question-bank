// 词条页「补例句」：git 词典里某个义项一条能显示的例句都没有时，从生产词典索引（otter.sqlite）按义项取一句。
// 规划线程 2026-12-11 定（BUB-479）：只给缺例句的义项、每个义项 1 句、一个词条最多补 MAX_SENSES 个义项；
// 索引没就绪（pending / 未启用）就不补；补来的句子只取当前读者打得开的卷，所以出处一定能点。
// 词条页先出来，这一步由前端在词条渲染后另发请求，不挡首屏。
import { sectionLabel, shortPaperTitle } from './otter.mjs'

export const MAX_SENSES = 5
// 每次多取几行，跳过判义有歧义的、太短的（选项块里常常只有这个词本身）。
const CANDIDATES = 6
const MIN_SENTENCE_POINTS = 24

function exampleFrom(item) {
  const points = [...item.sentenceText]
  // 和 git 例句一样去掉句首空白，偏移跟着挪。
  let lead = 0
  while (lead < points.length && /\s/u.test(points[lead])) lead += 1
  const text = points.slice(lead).join('').trimEnd()
  const start = item.start - lead
  const end = item.end - lead
  if (start < 0 || end <= start || end > [...text].length) return null
  return {
    exampleId: `index:${item.paperId}:${item.blockKey}:${item.sentence}:${item.start}`,
    text,
    highlightRanges: [[start, end]],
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

/**
 * 每个义项只查一次（index.sampleSenseOccurrences：走 sense 索引、读前几十行就停），义项之间让出事件循环，
 * 主线程单次只被一个义项的一条查询占住（BUB-479 冷盘计时：旧做法每个义项两次全量列表查询，高频词 370–396 ms）。
 * @param {{ index: any, entryId: string, senseIds: string[], viewer: { staff: boolean }, access: (paperId: string) => string }} input
 * @returns {Promise<{ pending: boolean, examples: Record<string, object> }>}
 */
export async function fillSenseExamples({ index, entryId, senseIds, viewer, access }) {
  const examples = {}
  if (!index?.ready || (typeof index.listsReady === 'function' && !index.listsReady())) return { pending: true, examples }
  // 例句不露答案：选项和正文都可以，答案块不要。
  const readViewer = { staff: Boolean(viewer?.staff), answers: false }
  let first = true
  for (const senseId of [...new Set(senseIds)].slice(0, MAX_SENSES)) {
    if (!first) await yieldToLoop()
    first = false
    const result = index.sampleSenseOccurrences(entryId, senseId, { viewer: readViewer, limit: CANDIDATES })
    if (result?.pending) return { pending: true, examples }
    const item = (result?.items ?? []).find(row => !row.ambiguous && access(row.paperId) === 'open'
      && [...(row.sentenceText ?? '').trim()].length >= MIN_SENTENCE_POINTS)
    const example = item && exampleFrom(item)
    if (example) examples[senseId] = example
  }
  return { pending: false, examples }
}
