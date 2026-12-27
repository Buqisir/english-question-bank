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
