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

export function answerSheetTitle(title) {
  return text(title).replace(/[-—－]\s*答案版\s*$/u, '').replace(/\s*英语(?:试卷|试题|试卷及答案)?\s*$/u, '') || '英语'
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

function labelsOf(options) {
  return array(options).map(option => text(option?.label)).filter(Boolean)
}

// Strip 「Paragraph 1:」 and similar prefixes the import keeps on starters.
export function continuationStarter(value) {
  return text(value).replace(/^(?:paragraph|para\.?)\s*\d+\s*[:：.]\s*/iu, '').replace(/^第[一二12]段\s*[:：]\s*/u, '')
}

// The English the paper gives for the application task (给定语), as the
// student copies it onto the sheet: a title, a salutation or greeting and a
// first sentence above the writing lines; the sign-off, signature and date
// below. Imports print it as the group's last paragraphs, after the Chinese
// prompt and 「注意」 lines (all 324 live papers on 2026-12-21: 164 letters,
// 160 notices, speeches, reports with a title or greeting), and a few keep it
// in the task's instruction instead, so read both.
const CJK = /[\u3400-\u9fff\uff01-\uff5e]/u
const SALUTATION = /^(?:(?:my\s+)?dear\s+\S.*|(?:mr|mrs|ms|miss|dr|prof)\.?\s+\S.*|hi\s+\S.*|hello\s+\S.*)[,，]$/iu
const GREETING = /^(?:good\s+(?:morning|afternoon|evening)|hello|hi|ladies\s+and\s+gentlemen|dear\s+\w+)\b.*[!！.,，]$/iu
const CLOSING = /^(?:yours|best(?:\s+wishes|\s+regards)?|warm\s+regards|sincerely|regards|with\s+love|love|that[’']?s\s+all|thanks?(?:\s+you)?(?:\s+(?:for\s+(?:your\s+)?(?:listening|attention|reading|time)|very\s+much|again))?[.!。！]?$)/iu
const words = line => line.split(/\s+/u).filter(Boolean).length
// A title: short, not a sentence, and set in title case (Youth and Me, NOTICE).
const titleShaped = line => !!line && !SALUTATION.test(line) && !GREETING.test(line) && !CLOSING.test(line)
  && words(line) <= 12 && !/[.,，。]$/u.test(line)
function isTitle(line) {
  if (!titleShaped(line)) return false
  const lettered = line.split(/\s+/u).filter(word => /\p{L}/u.test(word))
  return lettered.filter(word => /^\P{L}*\p{Lu}/u.test(word)).length * 2 >= lettered.length
}

function givenLines(task, group) {
  const fromParagraphs = array(group?.passage?.paragraphs).map(paragraph => text(paragraph?.text))
  for (const source of [fromParagraphs, text(task?.instruction).split(/\n/u)]) {
    const lines = source.map(line => line.trim()).filter(line => /\p{L}/u.test(line))
    const lastChinese = lines.findLastIndex(line => CJK.test(line))
    const given = lines.slice(lastChinese + 1)
    if (given.length) return given
  }
  return []
}

export function applicationFrame(task, group = null) {
  let lines = givenLines(task, group)
  // English material before the frame (a crossword, a poster) is not given
  // text: start at the salutation, or the title just above it.
  const salutationAt = lines.findIndex(line => SALUTATION.test(line))
  if (salutationAt > 0) lines = lines.slice(isTitle(lines[salutationAt - 1]) ? salutationAt - 1 : salutationAt)
  let at = 0
  let heading = ''
  let salutation = ''
  const opening = []
  // A title first (case is the paper's own: 「What success means to me」).
  if (titleShaped(lines[at])) heading = lines[at++]
  if (lines[at] && (SALUTATION.test(lines[at]) || GREETING.test(lines[at])) && !CLOSING.test(lines[at])) salutation = lines[at++]
  // First sentences the paper gives (the last may stop mid-sentence for the
  // student to go on), until the sign-off or a short signature/date line.
  while (lines[at] && !CLOSING.test(lines[at]) && (words(lines[at]) >= 5 || /[.!?,。！？，]["”’]?$/u.test(lines[at]))) opening.push(lines[at++])
  const closing = lines.slice(at)
  if (!heading && !salutation && !opening.length && !closing.length) heading = text(task?.applicationGiven)
  return { salutation, opening: opening.join(' '), closing, heading }
}

function writingSection(task, group) {
  const taskType = text(task?.taskType)
  if (taskType === 'continuation') {
    const starters = array(task?.continuationStarters).map(continuationStarter).filter(Boolean)
    return { kind: 'continuation', title: text(group?.title) || '读后续写', starters: starters.length ? starters : ['', ''] }
  }
  if (taskType === 'application') return { kind: 'application', title: text(group?.title) || '应用文写作', ...applicationFrame(task, group) }
  return { kind: 'generic', title: text(task?.title) || text(group?.title) || '书面表达', ...applicationFrame(task, group) }
}

export function buildAnswerSheetModel(asset, { region = '', listening: listeningChoice = 'auto', color = 'ink' } = {}) {
  const paper = asset?.paper || {}
  const questions = asset?.content?.questions || {}
  const tasks = asset?.content?.writingTasks || {}
  const guangdong = isGuangdongPaper(paper, region)
  const choices = []
  const blanks = []
  const fallbacks = []
  const writing = []

  for (const group of orderedGroups(asset)) {
    const kind = groupKind(group)
    const items = array(group.questionIds).map(id => questions[id]).filter(Boolean)
    if (kind === 'writing' || kind === 'continuation') {
      const task = Object.values(tasks).find(entry => entry?.groupId === group.groupId)
        || tasks[group.writingTaskId]
      if (task) writing.push(writingSection(task, group))
      continue
    }
    const bank = labelsOf(group.optionBank)
    for (const question of items) {
      const number = Number(question.questionNo)
      if (!Number.isInteger(number)) continue
      const options = labelsOf(question.options)
      if (options.length >= 2) choices.push({ number, options, kind })
      else if (kind === 'sevenChoices' && bank.length >= 2) choices.push({ number, options: bank, kind })
      else if (kind === 'grammarFill') blanks.push(number)
      else fallbacks.push({ number, title: text(group.title) })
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
    writing,
  }
}
