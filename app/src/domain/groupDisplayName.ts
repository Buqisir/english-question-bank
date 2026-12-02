/**
 * 题组在界面上的统一叫法和卷面顺序（Owner 2026-12-02：「顺序要一样，名字重新定义，统一全部中文」；
 * 听力叫「听力第一节／第二节」；整卷浏览左栏也用全称）。
 *
 * 首页、搜索、详情页、草稿卷左栏、整卷浏览左栏都从这里取名字和顺序，不再各写一份。
 * 只认显示用的线索（题位代号、篇位字母、题型），不改题组数据。
 */

import type { GroupType } from './questionBank.ts'

export type GroupSlot =
  | 'listening.1'
  | 'listening.2'
  | 'reading.a'
  | 'reading.b'
  | 'reading.c'
  | 'reading.d'
  | 'seven-choices'
  | 'cloze'
  | 'grammar-fill'
  | 'error-correction'
  | 'application'
  | 'legacy-application'
  | 'continuation'

const SLOT_NAMES: Record<GroupSlot, string> = {
  'listening.1': '听力第一节',
  'listening.2': '听力第二节',
  'reading.a': '阅读 A',
  'reading.b': '阅读 B',
  'reading.c': '阅读 C',
  'reading.d': '阅读 D',
  'seven-choices': '七选五',
  cloze: '完形填空',
  'grammar-fill': '语法填空',
  'error-correction': '短文改错',
  application: '应用文写作',
  'legacy-application': '书面表达',
  continuation: '读后续写',
}

/** 卷面顺序（新课标Ⅰ）：听力、阅读 A–D、七选五、完形、语法填空、（老卷短文改错）、写作。 */
const SLOT_RANK: Record<GroupSlot, number> = {
  'listening.1': 10,
  'listening.2': 20,
  'reading.a': 30,
  'reading.b': 31,
  'reading.c': 32,
  'reading.d': 33,
  'seven-choices': 40,
  cloze: 50,
  'grammar-fill': 60,
  'error-correction': 65,
  application: 70,
  'legacy-application': 70,
  continuation: 80,
}

const TYPE_FALLBACK_NAMES: Record<GroupType, string> = {
  listening: '听力',
  reading: '阅读',
  seven_choices: '七选五',
  cloze: '完形填空',
  grammar_cloze: '语法填空',
  writing: '写作',
  continuation: '读后续写',
  other: '其他',
}

const TYPE_FALLBACK_RANK: Record<GroupType, number> = {
  listening: 25,
  reading: 34,
  seven_choices: 40,
  cloze: 50,
  grammar_cloze: 60,
  writing: 75,
  continuation: 80,
  other: 90,
}

const EXACT_SLOT_IDS: Record<string, GroupSlot> = {
  'listening.short-dialogue': 'listening.1',
  'listening.long-form': 'listening.2',
  'reading.a': 'reading.a',
  'reading.b': 'reading.b',
  'reading.c': 'reading.c',
  'reading.d': 'reading.d',
  'seven-choices': 'seven-choices',
  'reading.seven-choices': 'seven-choices',
  cloze: 'cloze',
  'language.cloze': 'cloze',
  'grammar-fill': 'grammar-fill',
  'language.grammar-fill': 'grammar-fill',
  'writing.short-error-correction': 'error-correction',
  'writing.application': 'application',
  'writing.continuation': 'continuation',
}

export type GroupNameInput = {
  groupType?: GroupType | string | null
  title?: string | null
  passageTitle?: string | null
  section?: string | null
  /** 整卷数据里的题位代号（如 listening.short-dialogue），有就优先用。 */
  slotId?: string | null
}

function readingLetterSlot(text: string): GroupSlot | null {
  const match = text.match(/^reading\.([a-d])$/i)
    || text.match(/(?:[Rr]eading|READING|阅读(?:理解)?)\s*([A-D])(?:\s*篇)?(?:$|[\s/：:（(])/)
    || text.match(/^([A-D])\s*篇$/)
  return match ? (`reading.${match[1].toLowerCase()}` as GroupSlot) : null
}

function slotFromText(text: string, groupType: string): GroupSlot | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const exact = EXACT_SLOT_IDS[trimmed.toLowerCase()]
  if (exact) return exact
  if (groupType === 'reading' || /^reading\b|阅读/i.test(trimmed)) {
    const reading = readingLetterSlot(trimmed)
    if (reading) return reading
  }
  if (/读后续写|续写/.test(trimmed)) return 'continuation'
  if (/应用文/.test(trimmed)) return 'application'
  if (/书面表达/.test(trimmed)) return 'legacy-application'
  if (/短文改错/.test(trimmed)) return 'error-correction'
  if (groupType === 'listening') {
    if (/第一节|short/i.test(trimmed)) return 'listening.1'
    if (/第二节|long/i.test(trimmed)) return 'listening.2'
  }
  return null
}

/** 认出题组在卷面上的位置；认不出返回 null（按题型兜底）。 */
export function groupSlot(input: GroupNameInput): GroupSlot | null {
  const groupType = String(input.groupType || '')
  for (const text of [input.slotId, input.section, input.title, input.passageTitle]) {
    const slot = slotFromText(text || '', groupType)
    if (!slot) continue
    // 题型和题位对不上时不认（比如一组完形的标题里碰巧有「阅读」二字）。
    if (groupType && !slotMatchesType(slot, groupType)) continue
    return slot
  }
  if (groupType === 'continuation') return 'continuation'
  return null
}

function slotMatchesType(slot: GroupSlot, groupType: string): boolean {
  switch (slot) {
    case 'listening.1':
    case 'listening.2':
      return groupType === 'listening'
    case 'reading.a':
    case 'reading.b':
    case 'reading.c':
    case 'reading.d':
      return groupType === 'reading'
    case 'seven-choices':
      return groupType === 'seven_choices' || groupType === 'sevenChoices' || groupType === 'reading'
    case 'cloze':
      return groupType === 'cloze'
    case 'grammar-fill':
      return groupType === 'grammar_cloze' || groupType === 'grammarFill'
    case 'error-correction':
    case 'application':
    case 'legacy-application':
      return groupType === 'writing'
    case 'continuation':
      return groupType === 'writing' || groupType === 'continuation'
  }
}

export function groupSlotName(slot: GroupSlot): string {
  return SLOT_NAMES[slot]
}

/** 题组的统一中文叫法，例如「阅读 A」「听力第一节」「应用文写作」。 */
export function groupDisplayName(input: GroupNameInput): string {
  const slot = groupSlot(input)
  if (slot) return SLOT_NAMES[slot]
  const groupType = String(input.groupType || 'other') as GroupType
  return TYPE_FALLBACK_NAMES[groupType] ?? TYPE_FALLBACK_NAMES.other
}

/** 卷面顺序里的位置，小的在前。同一位置的题组保持原来的先后。 */
export function groupDisplayRank(input: GroupNameInput): number {
  const slot = groupSlot(input)
  if (slot) return SLOT_RANK[slot]
  const groupType = String(input.groupType || 'other') as GroupType
  return TYPE_FALLBACK_RANK[groupType] ?? TYPE_FALLBACK_RANK.other
}

/** 按卷面顺序排（稳定排序，不改原数组）。 */
export function sortByPaperOrder<T>(items: readonly T[], pick: (item: T) => GroupNameInput): T[] {
  return items
    .map((item, index) => ({ item, index, rank: groupDisplayRank(pick(item)) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ item }) => item)
}

/** 篇位字母（A–D），认不出返回 null。草稿卷按老师顺序重排字母时用。 */
export function readingLetter(input: GroupNameInput): string | null {
  const slot = groupSlot({ ...input, groupType: input.groupType ?? 'reading' })
  return slot && slot.startsWith('reading.') ? slot.slice(-1).toUpperCase() : null
}
