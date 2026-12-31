import type { OtterGroupType, OtterLevel, OtterLevelFilter, OtterNameMark } from '../../services/paperDictionary'

export const GROUP_TYPE_ORDER: OtterGroupType[] = ['reading', 'sevenChoices', 'cloze', 'grammarFill', 'listening', 'writing', 'errorCorrection']

export const GROUP_TYPE_LABELS: Record<OtterGroupType, string> = {
  reading: '阅读',
  sevenChoices: '七选五',
  cloze: '完形',
  grammarFill: '语法填空',
  listening: '听力',
  writing: '写作',
  errorCorrection: '短文改错',
  other: '其他',
}

/** 课标词汇表的层级（2017 年版 2025 年修订附录）。 */
export const LEVEL_LABELS: Record<OtterLevel, string> = {
  required: '必修',
  elective: '选择性必修',
  initial: '初中',
  beyond: '超纲',
  phrase: '短语',
  root: '课标词根',
  derived: '课标派生词',
  late: '3100 词',
  lateDerived: '3100 派生词',
  other: '',
}

export const LEVEL_FILTERS: { key: OtterLevelFilter; label: string; levels: OtterLevel[] }[] = [
  { key: 'senior', label: '高中词', levels: ['required', 'elective', 'late'] },
  { key: 'required', label: '必修', levels: ['required'] },
  { key: 'elective', label: '选择性必修', levels: ['elective'] },
  { key: 'phrase', label: '短语', levels: ['phrase'] },
  { key: 'initial', label: '初中词', levels: ['initial'] },
  { key: 'beyond', label: '超纲词', levels: ['beyond'] },
]

export function wordHref(entryId: string) {
  return `?${new URLSearchParams({ view: 'word', w: entryId })}`
}

/** 点词卡「本文」那一行写的专名类别（BUB-564）。 */
export const NAME_KIND_LABELS: Record<OtterNameMark['kind'], string> = {
  person: '人名',
  animal: '动物名',
  place: '地名',
  shop: '店名',
  org: '机构名',
  work: '作品名',
  brand: '品牌名',
  dynasty: '朝代名',
  abbr: '缩写',
  other: '专有名词',
}

/** 「本文」给了短语时，单词自己判好的那个义前面写什么（BUB-765）。 */
export const WORD_HERE_LABEL = '这个词在这里'
/** 「本文」给了短语、单词自己在这里没判过：列它平常的意思，前面写这个，不冒充本文义（BUB-765）。 */
export const WORD_ALONE_LABEL = '单独用时'

/** 释义会写出旁边那个空的答案时，小卡在释义的位置写哪一句（BUB-765，Owner 12-29 定跟着讲评走）。
 *  shown 这一空的答案已经在讲评里露出来了，照常列释义；closed 这一篇的讲评没打开，点了就打开；
 *  hidden 投屏里答案还藏着，点了打开并停在那一空；
 *  about 写明是谁的意思：短语领头时分「短语的意思」「单词的意思」，平常写「这里的意思」。
 *  waiting 已经停在那一空、等显示答案，没有别的可点；none 这里没有讲评可开，不指一个点不开的地方。 */
export type BlankAnswerState = 'shown' | 'closed' | 'hidden' | 'waiting' | 'none'
export const blankLeakText = (state: Exclude<BlankAnswerState, 'shown'>, about = '这里的意思') => state === 'closed' ? `打开讲评可看${about}`
  : state === 'none' ? `${about === '这里的意思' ? '释义' : about}会提示旁边的空，这里先不列` : `显示答案后可看${about}`
