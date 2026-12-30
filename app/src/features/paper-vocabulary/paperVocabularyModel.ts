import type { PaperVocabularyCategory, PaperVocabularyItem, PaperVocabularyKeyword } from '../../services/paperDictionary'

// 本卷词汇页的纯函数和常量（页面文件只导出组件，照 react-refresh 规则）。

export const PAPER_VOCABULARY_CATEGORY_LABELS: Record<PaperVocabularyCategory, string> = {
  newSense: '熟词生义',
  cloze: '完形考点',
  lowFrequency: '低频课标词',
  phrase: '短语',
  outOfSyllabus: '超纲词',
  grammar: '语法填空考点',
}

/** 「全部」里按这个顺序分节（规划线程定的类别优先）。 */
export const PAPER_VOCABULARY_CATEGORY_ORDER: PaperVocabularyCategory[] = ['newSense', 'cloze', 'lowFrequency', 'phrase', 'outOfSyllabus', 'grammar']

export const DICTATION_WORD_LIMIT = 120

export type SortMode = 'paper' | 'frequency'
export type PrintMode = 'full' | 'compact' | 'recall'

/** 默写清单：听写单收不了的短语和超纲词，看中文写英文，所以只收有释义的。 */
export function recallItems(items: readonly PaperVocabularyItem[]) {
  return items.filter((item) => !item.dictation && item.gloss?.glossZh
    && (item.categories.includes('phrase') || item.categories.includes('outOfSyllabus')))
}

/** 微信、QQ、钉钉等应用内浏览器多半调不起系统打印：不给点了没反应的键，改成复制词表。 */
export function inAppBrowser(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent) {
  return /MicroMessenger|QQ\/|DingTalk|Weibo|wxwork|Lark|Feishu/iu.test(userAgent)
}

export function primaryCategory(item: PaperVocabularyItem): PaperVocabularyCategory {
  return PAPER_VOCABULARY_CATEGORY_ORDER.find((category) => item.categories.includes(category)) ?? item.categories[0]
}

export function sortVocabulary(items: PaperVocabularyItem[], mode: SortMode) {
  return [...items].sort((a, b) => mode === 'frequency'
    ? b.counts.gaokao - a.counts.gaokao || a.position - b.position
    : a.position - b.position)
}

export function codePointRanges(text: string, ranges: [number, number][]): [number, number][] {
  const at = (offset: number) => [...text.slice(0, offset)].length
  return ranges.map(([start, end]) => [at(start), at(end)])
}

export function keywordText(keyword: PaperVocabularyKeyword) {
  const number = keyword.number ? `第 ${keyword.number} 题` : ''
  if (keyword.kind === 'cloze') return `完形填空${number}：${keyword.surface}`
  if (keyword.kind === 'grammarFill') return `语法填空${number}：${keyword.prompt ? `${keyword.prompt} → ` : ''}${keyword.surface}`
  return `语法填空${number}：提示词 ${keyword.surface}`
}

/** 词头后面列的读音：只写美音（没有美音写英音）。写出来一样的（prospect 只有英音分两种）并成一个，只剩一个就不写标注。 */
export function shownReadings(item: Pick<PaperVocabularyItem, 'ipa' | 'audio' | 'readings'>) {
  const shown = new Map<string, { text: string; label?: string; audio?: string | null; gloss?: NonNullable<PaperVocabularyItem['readings']>[number]['gloss'] }>()
  for (const { ipa, label, audio, gloss } of item.readings ?? [{ ipa: item.ipa, label: undefined, audio: item.audio, gloss: undefined }]) {
    const text = ipa?.us ?? ipa?.uk
    if (text && !shown.has(text)) shown.set(text, { text, label, audio, gloss })
  }
  return shown.size > 1 ? [...shown.values()] : [...shown.values()].map(({ text, audio, gloss }) => ({ text, label: undefined, audio, gloss }))
}

/** 第二个读音起，每个读音各给一条释义；第一个读音的就是行里那条。 */
export function otherReadingGlosses(item: PaperVocabularyItem) {
  const first = (item.newSense ?? item.gloss)?.senseId
  return shownReadings(item).slice(1).flatMap(({ gloss }) => gloss && gloss.senseId !== first ? [gloss] : [])
}

export function vocabularyListText(items: PaperVocabularyItem[]) {
  return items.map((item) => {
    const gloss = item.newSense ?? item.gloss
    const glosses = gloss ? [gloss, ...otherReadingGlosses(item)] : []
    return `${item.headword}${glosses.length ? `  ${glosses.map(({ pos, glossZh }) => `${pos ? `${pos} ` : ''}${glossZh}`).join('；')}` : ''}`
  }).join('\n')
}
