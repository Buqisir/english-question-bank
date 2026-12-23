// Lecture rail (讲评栏) display rules D1–D5 for the online walk-through (BUB-627, Owner 2026-12-23
// 「三样都加」, replacing the 2026-12-08 rule that the walk leaves the lecture out). Display only:
// does the published lecture show up when a reader clicks the question, and is its evidence marked
// on the paper. Whether the lecture itself is right is never judged here.
// Pure functions; scripts/paper-walk/walk-lecture.mjs clicks and hands over what it saw.

export const LECTURE_PANEL_RULES_VERSION = 'lecture-panel-v1'

const FAMILY_ZH = { reading: '阅读', 'seven-choices': '七选五', cloze: '完形', 'grammar-fill': '语法填空', listening: '听力', writing: '写作' }
const SIDECARS = [
  ['reading-choice', 'reading', 'questions'], ['seven-choices', 'seven-choices', 'questions'],
  ['cloze', 'cloze', 'blanks'], ['grammar-fill', 'grammar-fill', 'blanks'],
  ['listening', 'listening', 'questions'], ['writing', 'writing', 'groups'],
]
const FAMILY_OF_GROUP_TYPE = { reading: 'reading', sevenChoices: 'seven-choices', cloze: 'cloze', grammarFill: 'grammar-fill', listening: 'listening', writing: 'writing' }

// Words only: the paper may hang a gloss, a blank number or a line break inside a quote.
const plain = (text) => String(text ?? '').toLowerCase().replace(/[’‘]/gu, "'").replace(/[^\p{L}\p{N}']+/gu, ' ').trim()

function quotesOf(family, entry) {
  const evidence = (entry.evidence || [])
  if (family === 'reading') return (entry.optionAnalysis || []).filter((option) => option.status === 'correct').flatMap((option) => (option.evidence || []).map(({ quote }) => quote))
  if (family === 'cloze' || family === 'grammar-fill') {
    return [...evidence.filter(({ signalSide }) => signalSide !== 'option').flatMap(({ signalText, targetText }) => [signalText, targetText]), ...(entry.find?.quotes || [])]
  }
  if (family === 'seven-choices') {
    return [...(entry.topicClues || []), ...(entry.mechanismSignals || []).filter(({ signalSide }) => signalSide !== 'option').map(({ signalText }) => signalText), ...(entry.find?.quotes || [])]
  }
  return []
}

/**
 * What the published lecture files say a reader should be able to open.
 * @param {{ analyses: Record<string, object>, groups: Record<string, { groupType?: string, questionIds?: string[] }>, questions?: Record<string, { questionNo?: number }> }} input
 *   analyses: by file stem ('cloze' for cloze-analysis-v1.json), only files that loaded
 * @returns {{ items: object[], without: string[] }} without: groups on the paper no lecture file covers
 */
export function lectureItems({ analyses, groups, questions = {} }) {
  const items = []
  const covered = new Set()
  for (const [stem, family, field] of SIDECARS) {
    const entries = analyses[stem]?.[field] || {}
    for (const [groupId, group] of Object.entries(groups || {})) {
      if (FAMILY_OF_GROUP_TYPE[group.groupType] !== family) continue
      if (family === 'writing') {
        if (!entries[groupId]) continue
        covered.add(groupId)
        items.push({ family, groupId, questionId: group.questionIds?.[0] ?? groupId, no: questions[group.questionIds?.[0]]?.questionNo ?? null, quotes: [], needsMark: false })
        continue
      }
      for (const questionId of group.questionIds || []) {
        const entry = entries[questionId]
        if (!entry) continue
        covered.add(groupId)
        const quotes = [...new Set(quotesOf(family, entry).map(plain).filter(Boolean))]
        items.push({ family, groupId, questionId, blankId: entry.blankId ?? null, no: questions[questionId]?.questionNo ?? entry.blankNo ?? (Number(/(\d+)$/u.exec(questionId)?.[1]) || null),
          quotes, needsMark: quotes.length > 0 })
      }
    }
  }
  return { items, without: Object.entries(groups || {}).filter(([id, group]) => FAMILY_OF_GROUP_TYPE[group.groupType] && !covered.has(id)).map(([id]) => id) }
}

const RULES = {
  unpublished: ['D1.lecture-not-shown', 'fail', '解析文件里有内容，页面显示「解析未发布」'],
  unrenderable: ['D1.lecture-not-shown', 'fail', '有解析，页面写「暂时显示不了」'],
  silent: ['D2.lecture-click-no-response', 'fail', '点了题目，讲评栏没有换到这道题'],
  target: ['D3.lecture-target-missing', 'fail', '卷面上找不到能点的题号或空格'],
  unmarked: ['D4.evidence-not-highlighted', 'fail', '讲评打开了，原文里没有标出依据'],
  // The mark is on some words, but none this lecture quotes. A gloss inside a quote can look like
  // this too, so it is for the reader to look at, not a failure.
  elsewhere: ['D5.highlight-elsewhere', 'candidate', '原文标出的词不在这道题的解析引文里'],
}

/** Lecture files the paper page asks for, by the group types on the paper. */
export function expectedSidecars(groups) {
  const families = new Set(Object.values(groups || {}).map((group) => FAMILY_OF_GROUP_TYPE[group.groupType]))
  return SIDECARS.filter(([, family]) => families.has(family)).map(([stem]) => stem)
}

/** One click → which rule it breaks, or null. */
export function judgeLectureClick(item, seen) {
  if (seen.target === 'missing') return 'target'
  if (seen.panel === 'unpublished' || seen.panel === 'unrenderable') return seen.panel
  if (seen.panel !== 'shown') return 'silent'
  if (!item.needsMark) return null
  if (!seen.marked) return 'unmarked'
  const marks = (seen.marks || []).map(plain).filter(Boolean)
  if (!marks.length) return null
  return marks.some((mark) => item.quotes.some((quote) => quote.includes(mark) || mark.includes(quote))) ? null : 'elsewhere'
}

function ranges(numbers) {
  const sorted = [...new Set(numbers.filter(Number.isInteger))].sort((a, b) => a - b)
  const parts = []
  for (const n of sorted) {
    const last = parts.at(-1)
    if (last && n === last[1] + 1) last[1] = n
    else parts.push([n, n])
  }
  return parts.map(([from, to]) => from === to ? `${from}` : `${from}–${to}`).join('、')
}

/** @param {{ item: object, via: string, seen: object }[]} clicks; one finding per group and rule, with every question in it. */
export function judgeLecture(clicks) {
  const groups = new Map()
  for (const { item, via, seen } of clicks) {
    const broken = judgeLectureClick(item, seen)
    if (!broken) continue
    const key = `${item.groupId}|${broken}`
    groups.set(key, [...(groups.get(key) || []), { item, via, seen }])
  }
  return [...groups].map(([key, list]) => {
    const [ruleId, level, message] = RULES[key.split('|').at(-1)]
    const { family, groupId } = list[0].item
    const numbers = ranges(list.map(({ item }) => item.no))
    return { ruleId, level, excerpt: `${FAMILY_ZH[family]}${numbers ? `第 ${numbers} 题` : ''}：${message}`,
      detail: { groupId, questionIds: [...new Set(list.map(({ item }) => item.questionId))], via: [...new Set(list.map(({ via }) => via))],
        ...(list[0].seen.marks?.length ? { marks: list.slice(0, 3).map(({ item, seen }) => ({ no: item.no, marked: seen.marks.join(' / ').slice(0, 80), quotes: item.quotes.slice(0, 3) })) } : {}) } }
  })
}

/** The page logs every lecture it holds but cannot show (BUB-629); the whole-passage part has no other mark. */
export function judgeLectureConsole(errors) {
  return [...new Set(errors.filter((text) => text.startsWith('[lecture-unrenderable]')))]
    .map((text) => ({ ruleId: 'D1.lecture-not-shown', level: 'fail', excerpt: `控制台报解析显示不出来：${text.slice(22).trim().slice(0, 120)}` }))
}

export function lectureWithoutText(without, groups) {
  const names = [...new Set(without.map((id) => FAMILY_ZH[FAMILY_OF_GROUP_TYPE[groups[id]?.groupType]]))]
  return names.length ? `没有解析文件的题型：${names.join('、')}` : null
}
