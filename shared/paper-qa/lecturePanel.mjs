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

// Whole words, blanks dropped: on the whole group's text a quote may run over sentences, paragraphs and blanks.
// A single quotation mark is not part of the word it touches.
const words = (text) => plain(String(text ?? '').replace(/_{2,}\s*(?:\d{1,3}\s*_{2,})?/gu, ' ').replace(/(?<![\p{L}\p{N}])['’‘]|['’‘](?![\p{L}\p{N}])/gu, ' '))

// Everything a reader sees of one group, in reading order.
function groupText(group, questions) {
  const parts = [...(group.passage?.paragraphs || []).map(({ text }) => text), group.title, ...(group.optionBank || []).map(({ text }) => text)]
  for (const id of group.questionIds || []) parts.push(questions[id]?.stem, ...(questions[id]?.options || []).map(({ text }) => text))
  return ` ${words(parts.filter(Boolean).join(' '))} `
}

// A quote may skip words with an ellipsis; each piece has to be on the paper.
const onPaper = (quote, paper) => String(quote).split(/[…⋯]+|(?:\.\s*){3,}/u).map(words).filter(Boolean).every((piece) => paper.includes(` ${piece} `))

// 七选五 clues the page can mark (BUB-633): one that stands in the blank's own paragraph, or only once in the
// passage. Words taken from an option, and words that stand in several other places, are left unmarked on purpose.
function markableClue(quote, group, entry) {
  const paragraphs = group.passage?.paragraphs || []
  const passage = ` ${words(paragraphs.map(({ text }) => text).join(' '))} `
  const own = paragraphs.find(({ paragraphId }) => paragraphId === entry.contextEvidence?.paragraphId)
  if (!own || onPaper(quote, ` ${words(own.text)} `)) return onPaper(quote, passage)
  // Neighbours share the space between them, so step over the words only.
  const wanted = words(quote)
  const first = passage.indexOf(` ${wanted} `)
  if (first < 0) return onPaper(quote, passage)
  return passage.indexOf(` ${wanted} `, first + 1 + wanted.length) < 0
}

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
 *   questions carry stem and options: a quote is looked for in all of the group's text
 * @returns {{ items: object[], without: string[], gaps: object[] }} without: groups on the paper no lecture file covers;
 *   gaps: questions left out of a group whose other questions have a lecture (the reader sees 「解析未发布」 there)
 */
export function lectureItems({ analyses, groups, questions = {} }) {
  const items = []
  const skipped = []
  const covered = new Set()
  const texts = new Map()
  const paperText = (groupId, group) => texts.get(groupId) ?? texts.set(groupId, groupText(group, questions)).get(groupId)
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
        if (!entry) {
          skipped.push({ family, groupId, questionId, no: questions[questionId]?.questionNo ?? (Number(/(\d+)$/u.exec(questionId)?.[1]) || null) })
          continue
        }
        covered.add(groupId)
        const raw = [...new Set(quotesOf(family, entry).filter((quote) => plain(quote)))]
        const quotes = [...new Set(raw.map(plain))]
        // targetText is the finished phrase the lecture puts together, not words copied from the paper.
        const composed = new Set(raw.length && Array.isArray(entry.evidence) ? entry.evidence.filter(({ signalText, targetText }) => signalText !== targetText).map(({ targetText }) => targetText) : [])
        const absentQuotes = raw.filter((quote) => !composed.has(quote) && !onPaper(quote, paperText(groupId, group)))
        items.push({ family, groupId, questionId, blankId: entry.blankId ?? null, no: questions[questionId]?.questionNo ?? entry.blankNo ?? (Number(/(\d+)$/u.exec(questionId)?.[1]) || null),
          quotes, needsMark: family === 'seven-choices' ? raw.some((quote) => markableClue(quote, group, entry)) : quotes.length > 0, absentQuotes })
      }
    }
  }
  return { items, gaps: skipped.filter(({ groupId }) => covered.has(groupId)), without: Object.entries(groups || {}).filter(([id, group]) => FAMILY_OF_GROUP_TYPE[group.groupType] && !covered.has(id)).map(([id]) => id) }
}

const RULES = {
  unpublished: ['D1.lecture-not-shown', 'fail', '解析文件里有内容，页面显示「解析未发布」'],
  unrenderable: ['D1.lecture-not-shown', 'fail', '有解析，页面写「暂时显示不了」'],
  gap: ['D6.lecture-question-missing', 'fail', '这组其他题有解析，这几题没有'],
  silent: ['D2.lecture-click-no-response', 'fail', '点了题目，讲评栏没有换到这道题'],
  target: ['D3.lecture-target-missing', 'fail', '卷面上找不到能点的题号或空格'],
  unmarked: ['D4.evidence-not-highlighted', 'fail', '讲评打开了，原文里没有标出依据（全站代码问题，要新开单查）'],
  absent: ['D7.quote-not-on-paper', 'fail', '解析引用的原文，卷面上找不到'],
  // The mark is on some words, but none this lecture quotes. A gloss inside a quote can look like
  // this too, so it is for the reader to look at, not a failure.
  elsewhere: ['D5.highlight-elsewhere', 'candidate', '原文标出的词不在这道题的解析引文里'],
}

/** Lecture files the paper page asks for, by the group types on the paper. */
export function expectedSidecars(groups) {
  const families = new Set(Object.values(groups || {}).map((group) => FAMILY_OF_GROUP_TYPE[group.groupType]))
  return SIDECARS.filter(([, family]) => families.has(family)).map(([stem]) => stem)
}

/**
 * Did the rail move to this question. Reading, cloze, 七选五 and grammar panels carry the question id;
 * the listening panel names its material's questions, the writing panel names nothing, so it must
 * at least have changed: the rail still holds the previous lecture when a click does nothing.
 */
export function railShows(item, now, before) {
  if (now.unpublished || now.unrenderable) return false
  if (item.family === 'listening') {
    const named = /第 ?(\d+)(?: ?[–-] ?(\d+))? 题/u.exec(now.text)
    return Boolean(named) && item.no >= Number(named[1]) && item.no <= Number(named[2] ?? named[1])
  }
  if (item.family === 'writing') return now.length > 60 && now.text !== before.text
  return now.questionId === item.questionId
}

/** True when words are marked and none of them touches one of `quotes` (as lectureItems gives them). Also asked of a draft, before it is merged. */
export function marksElsewhere(quotes, marked) {
  const marks = (marked || []).map(plain).filter(Boolean)
  const holds = (text, part) => ` ${text} `.includes(` ${part} `)
  return marks.length > 0 && !marks.some((mark) => quotes.some((quote) => holds(quote, mark) || holds(mark, quote)))
}

/** One click → which rule it breaks, or null. */
export function judgeLectureClick(item, seen) {
  if (seen.gap) return 'gap'
  if (seen.absent) return 'absent'
  if (seen.target === 'missing') return 'target'
  if (seen.panel === 'unpublished' || seen.panel === 'unrenderable') return seen.panel
  if (seen.panel !== 'shown') return 'silent'
  if (!item.needsMark) return null
  // Words the paper does not have cannot be marked; that is 'absent', reported on its own.
  if (!seen.marked) return item.absentQuotes?.length ? null : 'unmarked'
  return marksElsewhere(item.quotes, seen.marks) ? 'elsewhere' : null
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

/** D7 needs no click: a quote the paper does not have is seen in the files alone. */
export const absentQuoteClicks = (items) => items.filter(({ absentQuotes }) => absentQuotes?.length).map((item) => ({ item, via: '解析文件', seen: { absent: true } }))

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
        ...(list[0].seen.absent ? { absentQuotes: list.flatMap(({ item }) => item.absentQuotes).slice(0, 6) } : {}),
        ...(list[0].seen.marks?.length ? { marks: list.slice(0, 3).map(({ item, seen }) => ({ no: item.no, marked: seen.marks.join(' / ').slice(0, 80), quotes: item.quotes.slice(0, 3) })) } : {}) } }
  })
}

/** The page logs every lecture it holds but cannot show, or could not read (BUB-629); the whole-passage part has no other mark. */
const LECTURE_LOG = /^\[lecture-(?:unrenderable|load-failed)\]\s*/
export function judgeLectureConsole(errors) {
  return [...new Set(errors.filter((text) => LECTURE_LOG.test(text)))]
    .map((text) => ({ ruleId: 'D1.lecture-not-shown', level: 'fail', excerpt: `控制台报解析显示不出来：${text.replace(LECTURE_LOG, '').slice(0, 120)}` }))
}

export function lectureWithoutText(without, groups) {
  const names = [...new Set(without.map((id) => FAMILY_ZH[FAMILY_OF_GROUP_TYPE[groups[id]?.groupType]]))]
  return names.length ? `没有解析文件的题型：${names.join('、')}` : null
}
