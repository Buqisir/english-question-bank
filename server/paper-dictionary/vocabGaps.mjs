// 词汇报告缺判（BUB-634）：一份卷里哪几篇没判过、哪几篇判过以后字变了。判断表随代码上线，卷随时会发，
// 所以导题和返修软发布后要报出来（fast-import 的完工单、scan-library、vocab-report/gaps.mjs 都用这里）。
// 是不是待核只问 vocabReport.mjs 的 judgmentState，页面用的是同一个，不另写一份。
import { buildSelectionSourceFromConsumption } from '../../shared/paper-selection/sourceProjection.mjs'
import { indexWordings } from '../../shared/paper-selection/indexText.mjs'
import { mergeLineWrappedAnalysis } from '../../shared/listening-sentences/lineWraps.mjs'
import { groupTypeOf, transcriptBlocks } from './otterIndexer.mjs'
import { blocksOf } from './otterMatch.mjs'
import { LISTENING_FAMILY, classifyPassage, judgmentState, lowercasedForms, reportFamilyOf } from './vocabReport.mjs'

function byFamily(rows, familyOf) {
  const texts = {}
  for (const { groupId, text } of rows) {
    const family = familyOf(groupId)
    if (family && text.trim()) texts[family] = family in texts ? `${texts[family]}\n${text}` : text
  }
  return texts
}

// 听力一份卷合成一篇：先是各节的题干、选项，再是录音稿，和 vocabReport.mjs 的 listeningBlocks 取的一样。
const withListening = (texts, lines) => (lines.length ? { ...texts, [LISTENING_FAMILY]: lines.join('\n') } : texts)

/** 一份卷每篇的正文，{ family: text }。groups 是建索引用的题组（otterPublications.publishedGroups），和索引里的正文一样；听力的录音稿在 listeningAnalysis。 */
export function reportTexts(paper, familyOf = reportFamilyOf) {
  const blocks = Object.values(blocksOf(paper))
  const heard = new Set(paper.groups.filter(group => groupTypeOf(group) === 'listening').map(({ groupId }) => groupId))
  const asked = blocks.filter(({ kind, groupId }) => heard.has(groupId) && (kind === 'stem' || kind === 'option'))
  return withListening(byFamily(blocks.filter(({ kind }) => kind === 'paragraph').map(({ groupId, raw }) => ({ groupId, text: raw })), familyOf),
    [...asked, ...transcriptBlocks(paper)].map(({ raw }) => raw))
}

/**
 * 同上，从卷面数据取（刚发布、手上已有的那份）。表格的格子底座也算正文；空换成底座的写法，指纹才对得上。
 * listeningAnalysis 是线上的 listening-analysis-v1.json，null 是这份卷没有；不给就是没读，听力整篇不报。
 */
export function consumptionTexts(consumption, familyOf = reportFamilyOf, { listeningAnalysis } = {}) {
  const isContinuation = groupId => familyOf(groupId) === 'writing-continuation'
  const { streams } = buildSelectionSourceFromConsumption(consumption)
  const rows = streams.filter(({ groupId }) => groupId && !isContinuation(groupId))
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
  const texts = byFamily(rows, familyOf)
  return listeningAnalysis === undefined ? texts : withListening(texts, listeningLines(streams, listeningAnalysis))
}

/** 听力那一篇的每一行，从卷面的 streams 和线上的听力解析取；行序和 reportTexts 一样。 */
export function listeningLines(streams, analysis) {
  const groups = new Map()
  const lines = []
  for (const stream of streams) {
    if (!stream.groupId || groupTypeOf(stream) !== 'listening') continue
    if (!groups.has(stream.groupId)) groups.set(stream.groupId, { groupId: stream.groupId, questions: [] })
    for (const leaf of stream.leaves) {
      const number = Number(/(\d+)(?::[A-Z])?$/u.exec(leaf.id)?.[1])
      if (!number || (leaf.kind !== 'question-stem' && leaf.kind !== 'option')) continue
      const text = stream.text.slice(leaf.start, leaf.end)
      if (text.trim()) lines.push(text)
      groups.get(stream.groupId).questions.push({ number, questionId: leaf.id.replace(/:[A-Z]$/u, '') })
    }
  }
  const spoken = analysis ? transcriptBlocks({ groups: [...groups.values()], listeningAnalysis: mergeLineWrappedAnalysis(analysis) }) : []
  return [...lines, ...spoken.map(({ raw }) => raw)]
}

/** 本卷小写出现过的词，判句首大写是不是名字用。听力和别的篇各看各的，页面也是这样算。→ family => Set */
export function lowercasedByFamily(texts) {
  const { [LISTENING_FAMILY]: heard, ...read } = texts
  const [listening, rest] = [heard ? [heard] : [], Object.values(read)].map(lowercasedForms)
  return family => (family === LISTENING_FAMILY ? listening : rest)
}

/**
 * → [{ family, reason: 'unjudged' | 'changed', words?: 没归类的词形 }]，空数组是一篇不缺。
 * excluded：词典不收的卷（readScopeExclusions），没有词汇报告，不算缺。给了 lexicon 才数没归类的词。
 */
export function vocabGaps({ paperId, texts, passages, excluded = new Set(), tables = null, lexicon = null }) {
  if (excluded.has(paperId)) return []
  const lowercased = lexicon && lowercasedByFamily(texts)
  return Object.entries(texts).flatMap(([family, text]) => {
    const judgment = passages[`${paperId}:${family}`] ?? null
    const reason = judgmentState(judgment, text)
    if (reason === 'judged') return []
    if (!lexicon) return [{ family, reason }]
    const { tokens } = classifyPassage(text, { family, judgment, lexicon, tables, lowercased: lowercased(family) })
    return [{ family, reason, words: [...new Set(tokens.filter(token => token.class === 'pending').map(({ form }) => form))].sort() }]
  })
}

const FAMILY_NAMES = { 'reading-a': '阅读 A', 'reading-b': '阅读 B', 'reading-c': '阅读 C', 'reading-d': '阅读 D', 'seven-choices': '七选五', cloze: '完形', 'grammar-fill': '语法填空', 'writing-continuation': '读后续写', [LISTENING_FAMILY]: '听力' }
export const familyName = family => FAMILY_NAMES[family] ?? family
export const GAP_REASONS = { unjudged: '没判过', changed: '字变了' }
export const gapText = ({ family, reason, words }) => `${familyName(family)} ${GAP_REASONS[reason]}${words ? `，${words.length} 个词没归类` : ''}`
