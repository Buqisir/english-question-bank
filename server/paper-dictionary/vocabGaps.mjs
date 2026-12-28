// 词汇报告缺判（BUB-634）：一份卷里哪几篇没判过、哪几篇判过以后字变了。判断表随代码上线，卷随时会发，
// 所以导题和返修软发布后要报出来（fast-import 的完工单、scan-library、vocab-report/gaps.mjs 都用这里）。
// 是不是待核只问 vocabReport.mjs 的 judgmentState，页面用的是同一个，不另写一份。
import { buildSelectionSourceFromConsumption } from '../../shared/paper-selection/sourceProjection.mjs'
import { indexWordings } from '../../shared/paper-selection/indexText.mjs'
import { blocksOf } from './otterMatch.mjs'
import { classifyPassage, judgmentState, lowercasedForms, reportFamilyOf } from './vocabReport.mjs'

function byFamily(rows, familyOf) {
  const texts = {}
  for (const { groupId, text } of rows) {
    const family = familyOf(groupId)
    if (family && text.trim()) texts[family] = family in texts ? `${texts[family]}\n${text}` : text
  }
  return texts
}

/** 一份卷每篇的正文，{ family: text }。groups 是建索引用的题组（otterPublications.publishedGroups），和索引里的正文一样。 */
export const reportTexts = (paper, familyOf = reportFamilyOf) => byFamily(Object.values(blocksOf(paper)).filter(({ kind }) => kind === 'paragraph').map(({ groupId, raw }) => ({ groupId, text: raw })), familyOf)

/** 同上，从卷面数据取（刚发布、手上已有的那份）。表格的格子底座也算正文；空换成底座的写法，指纹才对得上。 */
export function consumptionTexts(consumption, familyOf = reportFamilyOf) {
  const isContinuation = groupId => familyOf(groupId) === 'writing-continuation'
  const rows = buildSelectionSourceFromConsumption(consumption).streams.filter(({ groupId }) => groupId && !isContinuation(groupId))
    .flatMap(stream => stream.leaves.filter(({ kind }) => kind === 'paragraph' || kind === 'table-cell').map(leaf => {
      const text = stream.text.slice(leaf.start, leaf.end)
      return { groupId: stream.groupId, text: indexWordings({ text, blanks: leaf.blanks })[0] }
    }))
  // 读后续写的两句段首在答题区，不在能划词的正文里，从题组内容读全。
  for (const { projectedOccurrences = [] } of consumption.selections ?? []) {
    for (const { groupId, content } of projectedOccurrences) {
      if (isContinuation(groupId)) for (const block of content?.blocks ?? []) rows.push({ groupId, text: (block.inlines ?? []).map(({ text }) => text ?? '').join('') })
    }
  }
  return byFamily(rows, familyOf)
}

/**
 * → [{ family, reason: 'unjudged' | 'changed', words?: 没归类的词形 }]，空数组是一篇不缺。
 * excluded：词典不收的卷（readScopeExclusions），没有词汇报告，不算缺。给了 lexicon 才数没归类的词。
 */
export function vocabGaps({ paperId, texts, passages, excluded = new Set(), tables = null, lexicon = null }) {
  if (excluded.has(paperId)) return []
  const lowercased = lexicon && lowercasedForms(Object.values(texts))
  return Object.entries(texts).flatMap(([family, text]) => {
    const judgment = passages[`${paperId}:${family}`] ?? null
    const reason = judgmentState(judgment, text)
    if (reason === 'judged') return []
    if (!lexicon) return [{ family, reason }]
    const { tokens } = classifyPassage(text, { family, judgment, lexicon, tables, lowercased })
    return [{ family, reason, words: [...new Set(tokens.filter(token => token.class === 'pending').map(({ form }) => form))].sort() }]
  })
}

const FAMILY_NAMES = { 'reading-a': '阅读 A', 'reading-b': '阅读 B', 'reading-c': '阅读 C', 'reading-d': '阅读 D', 'seven-choices': '七选五', cloze: '完形', 'grammar-fill': '语法填空', 'writing-continuation': '读后续写' }
export const familyName = family => FAMILY_NAMES[family] ?? family
export const GAP_REASONS = { unjudged: '没判过', changed: '字变了' }
export const gapText = ({ family, reason, words }) => `${familyName(family)} ${GAP_REASONS[reason]}${words ? `，${words.length} 个词没归类` : ''}`
