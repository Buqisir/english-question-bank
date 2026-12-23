// A paper's answer sheet, read from its paper asset: which questions are
// choices (and with how many options), which are blanks, which writing tasks
// get lines and what is printed on them. Pure data; the server renderer draws it.
//
// Listening (Owner 2026-12-10): Guangdong papers have no listening section;
// other provinces do. A paper that carries listening groups prints them. A
// non-Guangdong paper whose choices start at 21 was imported without its
// listening section, so the sheet prints the standard 1–20 (A–C) for it.
// The guess can be wrong (a title without a place name), so the teacher
// picks 「含听力」 or 「不含听力」; `listening: 'auto'` is the default guess.
// A province from the paper's sources row (region) wins over the title.

import { applicationClosingAlign } from '../papersurface/applicationGivenLayout.mjs'
import { STANDARD_LISTENING } from './answerSheetLayout.mjs'

const GUANGDONG = /广东|粤|广州|深圳|佛山|东莞|珠海|汕头|惠州|中山|江门|湛江|茂名|肇庆|梅州|汕尾|河源|阳江|清远|潮州|揭阳|云浮|韶关|华附|华师附中|省实|执信|广雅|深中|深实验/u

const array = value => (Array.isArray(value) ? value : [])
const text = value => (typeof value === 'string' ? value.trim() : '')

// The paper's region (sources.region, a clean place) decides when present;
// only without one does the title or source note decide.
export function isGuangdongPaper(paper = {}, region = '') {
  if (text(region)) return GUANGDONG.test(text(region))
  return GUANGDONG.test([paper.title, paper.source].map(text).join(' '))
}

// The sheet prints 「<paper name> 英语答题卡」, so a subject or paper word left at
// the end of the name (「英语学科试题卷」, 「试卷 英语试题卷」, 「（英语）」) reads twice.
// They are taken off one after another until none is left. Where 考 or 测 comes
// before, the word may split two ways: 「联考|试题」「质量检测|试卷」 are names of
// their own and lose the whole 试题, 「期中考试|卷」「调研测试|卷」 lose only 卷.
const SUBJECT = '英语(?:学科)?'
const EXAM_NAME = '(?:[月联统高会周大补调模摸首选]|(?<!阶)段|(?<![入开])学|(?<!期)中)考|[检监预抽评联统周月]测'
const TITLE_TAIL = new RegExp(`\\s*(?:${SUBJECT}|（英语）|\\(英语\\)|试题卷|(?<=${EXAM_NAME})试[卷题]|(?<![考测])试[卷题]|(?<=考试|测试)[卷题]|[及和与+＋、含附]?(?:参考|官方)?答案)\\s*$`, 'u')
// The same words before a closing note: 「…考试英语（全国甲卷）」.
const SUBJECT_BEFORE_NOTE = new RegExp(`\\s*${SUBJECT}(?:试题卷|试题|试卷)?\\s*(?=[（(][^（）()]*[）)]$)`, 'u')
// What is left does not name a paper: only year, month, 届, grade and a closing note, or
// a name cut at 「适应性」 (「高三英语适应性试题」). The whole name is printed then.
const NOT_A_NAME = /^(?:20\d\d|\d{1,2}月|[-—～~\s]|学?年度?|届|高[一二三](?:年级)?)*(?:[（(][^（）()]*[）)])?$|适应性$/u

export function answerSheetTitle(title) {
  const original = text(title).replace(/[-—－]\s*答案版\s*$/u, '').trim()
  let name = original
  for (let next; (next = name.replace(TITLE_TAIL, '')) !== name;) name = next
  name = name.replace(SUBJECT_BEFORE_NOTE, '')
  // A grade repeated at the end: 「…高三4月联考 高三」.
  const grade = /^(.*?)\s*(高[一二三])(?:年级)?$/u.exec(name)
  if (grade?.[1].includes(grade[2])) name = grade[1]
  return NOT_A_NAME.test(name) ? original || '英语' : name
}

// Ordered group entries, following the layout tree when the paper has one.
function orderedGroups(asset) {
  const groups = asset?.content?.groups || {}
  const parts = array(asset?.layoutTree?.parts)
  if (!parts.length) return Object.values(groups).filter(Boolean)
  const seen = new Set()
  const ordered = parts.flatMap(part => array(part?.sections).flatMap(section => array(section?.groups)
    .map(entry => groups[entry?.groupId]).filter(group => group && !seen.has(group.groupId) && seen.add(group.groupId))))
  // Groups missing from the tree still get answer space, after the rest.
  for (const group of Object.values(groups)) if (group && !seen.has(group.groupId)) ordered.push(group)
  return ordered
}

const groupKind = (group) => {
  const type = text(group?.groupType)
  if (type === 'seven_choices') return 'sevenChoices'
  if (type === 'grammar_cloze') return 'grammarFill'
  return type
}

// Title of a section without its own layout: the paper's own Chinese title, else
// the name of its type. A paper asset may carry a slot code there (「writing.short-error-correction」): never print a code.
const SECTION_NAMES = {
  errorCorrection: '短文改错', reading: '阅读理解', sevenChoices: '七选五', cloze: '完形填空',
  grammarFill: '语法填空', listening: '听力',
}
const HAN = /\p{Script=Han}/u
function sectionName(kind, title) {
  return HAN.test(text(title)) ? text(title) : SECTION_NAMES[kind] || '其他题'
}

// A printed question number, or null: a missing one is not 0.
function printedNumber(value) {
  const number = value === null || text(String(value ?? '')) === '' ? NaN : Number(value)
  return Number.isInteger(number) && number > 0 ? number : null
}

// 短文改错 is corrected on the passage itself (∧, \ and underlines, the word
// written below), so the sheet prints that passage. The group's paragraphs
// hold the Chinese instructions first, then the English passage, with no role
// to tell them apart. An instruction has more Chinese characters than English
// words; an English paragraph with a Chinese gloss (「hotpot（火锅）」) stays.
const isChineseInstruction = value =>
  (value.match(/\p{Script=Han}/gu)?.length ?? 0) > (value.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/gu)?.length ?? 0)
export function correctionPassage(group) {
  return array(group?.passage?.paragraphs).map(paragraph => text(paragraph?.text))
    .filter(paragraph => paragraph && !isChineseInstruction(paragraph))
}

function labelsOf(options) {
  return array(options).map(option => text(option?.label)).filter(Boolean)
}

// Strip 「Paragraph 1:」 and similar prefixes the import keeps on starters.
export function continuationStarter(value) {
  return text(value).replace(/^(?:paragraph|para\.?)\s*\d+\s*[:：.]\s*/iu, '').replace(/^第[一二12]段\s*[:：]\s*/u, '')
}

// What the paper prints inside the application writing box (给定内容: a
// title, a salutation, a given first sentence above the lines; a sign-off and
// signature below), taken from the published canonical paper, the same parts
// the paper PDF draws in that box (answerRegion.givenTop / givenBottom). The
// sheet prints them as they are, nothing guessed from the prompt text.
// `given` is { top, bottom: [{ role, text }], drawing?: label }, as the route
// projects it.
export function applicationFrame(given) {
  const top = array(given?.top)
  const bottom = array(given?.bottom)
  const of = (parts, role) => parts.filter(part => part?.role === role).map(part => text(part.text)).filter(Boolean)
  return {
    headings: of(top, 'title'),
    salutation: of(top, 'salutation').join(' '),
    opening: of(top, 'opening').join(' '),
    closing: bottom.map(part => text(part?.text)).filter(Boolean),
    closingAlign: applicationClosingAlign(bottom),
    // A drawing box the paper prints at the top right (「做图处」), by its label.
    drawing: text(given?.drawing) || null,
  }
}

function writingSection(task, group, given) {
  const taskType = text(task?.taskType)
  if (taskType === 'continuation') {
    const starters = array(task?.continuationStarters).map(continuationStarter).filter(Boolean)
    return { kind: 'continuation', title: text(group?.title) || '读后续写', starters: starters.length ? starters : ['', ''] }
  }
  if (taskType === 'application') return { kind: 'application', title: text(group?.title) || '应用文写作', ...applicationFrame(given) }
  return { kind: 'generic', title: text(task?.title) || text(group?.title) || '书面表达', ...applicationFrame(given) }
}

// applicationGiven: groupId → { top, bottom } from the canonical paper (see
// applicationFrame); a group without it prints no given text.
export function buildAnswerSheetModel(asset, { region = '', listening: listeningChoice = 'auto', color = 'ink', applicationGiven = {} } = {}) {
  const paper = asset?.paper || {}
  const questions = asset?.content?.questions || {}
  const tasks = asset?.content?.writingTasks || {}
  const guangdong = isGuangdongPaper(paper, region)
  const choices = []
  const blanks = []
  const fallbacks = []
  const corrections = []
  const writing = []

  for (const group of orderedGroups(asset)) {
    const kind = groupKind(group)
    const items = array(group.questionIds).map(id => questions[id]).filter(Boolean)
    if (kind === 'writing' || kind === 'continuation') {
      const task = Object.values(tasks).find(entry => entry?.groupId === group.groupId)
        || tasks[group.writingTaskId]
      if (task) writing.push(writingSection(task, group, applicationGiven[group.groupId]))
      continue
    }
    if (kind === 'errorCorrection') {
      const paragraphs = correctionPassage(group)
      if (paragraphs.length) {
        corrections.push({ title: sectionName(kind), paragraphs })
        continue
      }
    }
    const bank = labelsOf(group.optionBank)
    for (const [index, question] of items.entries()) {
      const number = printedNumber(question.questionNo)
      const options = labelsOf(question.options)
      if (kind === 'errorCorrection') {
        // No passage in the data: lines numbered as printed, else in order.
        fallbacks.push({ number: number ?? index + 1, title: sectionName(kind) })
        continue
      }
      if (number === null) continue
      if (options.length >= 2) choices.push({ number, options, kind })
      else if (kind === 'sevenChoices' && bank.length >= 2) choices.push({ number, options: bank, kind })
      else if (kind === 'grammarFill') blanks.push(number)
      else fallbacks.push({ number, title: sectionName(kind, group.title) })
    }
  }
  choices.sort((left, right) => left.number - right.number)

  const listeningInData = choices.some(choice => choice.kind === 'listening')
  const firstNonListening = choices.find(choice => choice.kind !== 'listening')?.number
  // Default: the paper's own listening; else none for Guangdong; else the
  // standard 1–20 when the choices start at 21 (listening not imported).
  const autoWith = listeningInData || (!guangdong && firstNonListening === STANDARD_LISTENING.count + 1)
  const want = listeningChoice === 'with' ? true : listeningChoice === 'without' ? false : autoWith
  let listening = 'none'
  // Standard listening fills only the numbers below the first non-listening
  // question; a paper numbered from 1 has no room for it and stays without.
  const room = firstNonListening === undefined ? STANDARD_LISTENING.count
    : Math.max(0, Math.min(STANDARD_LISTENING.count, firstNonListening - 1))
  if (want && listeningInData) listening = 'paper'
  else if (want && room > 0) {
    listening = 'standard'
    const count = room
    choices.unshift(...Array.from({ length: count }, (_, index) => ({
      number: index + 1, options: [...STANDARD_LISTENING.options], kind: 'listening',
    })))
  } else if (listeningInData) {
    for (let index = choices.length - 1; index >= 0; index -= 1) if (choices[index].kind === 'listening') choices.splice(index, 1)
  }

  return {
    paperId: text(paper.paperId),
    title: answerSheetTitle(paper.title),
    layout: listening === 'none' ? 'guangdong' : 'national',
    guangdong,
    listening,
    listeningDefault: autoWith ? 'with' : 'without',
    // 'ink' (墨色加灰, default) or 'red' (原卡红粉, for colour printing).
    color: color === 'red' ? 'red' : 'ink',
    choices,
    blanks: blanks.sort((left, right) => left - right),
    fallbacks,
    corrections,
    writing,
  }
}
