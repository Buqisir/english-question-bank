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

// Application letter frame from the task's instruction: 「Dear X,」, the
// given first sentence and the sign-off lines, when the paper prints them.
export function applicationFrame(task) {
  const lines = text(task?.instruction).split(/\n/u).map(line => line.trim()).filter(Boolean)
  const salutationAt = lines.findIndex(line => /^dear\s+\S.*[,，]$/iu.test(line))
  const closingAt = lines.findIndex((line, index) => index > salutationAt
    && /^(?:yours(?:\s+\w+)?|best\s+(?:wishes|regards)|sincerely(?:\s+yours)?|regards)[,，]?$/iu.test(line))
  const salutation = salutationAt >= 0 ? lines[salutationAt] : ''
  const openingCandidate = salutationAt >= 0 ? lines[salutationAt + 1] || '' : ''
  const opening = openingCandidate && salutationAt + 1 !== closingAt ? openingCandidate : ''
  const closing = closingAt >= 0 ? lines.slice(closingAt, closingAt + 2).filter(line => /^[A-Za-z][A-Za-z ,.'’-]*$/u.test(line)) : []
  const heading = !salutation ? text(task?.applicationGiven) : ''
  return { salutation, opening, closing, heading }
}

function writingSection(task, group) {
  const taskType = text(task?.taskType)
  if (taskType === 'continuation') {
    const starters = array(task?.continuationStarters).map(continuationStarter).filter(Boolean)
    return { kind: 'continuation', title: text(group?.title) || '读后续写', starters: starters.length ? starters : ['', ''] }
  }
  if (taskType === 'application') return { kind: 'application', title: text(group?.title) || '应用文写作', ...applicationFrame(task) }
  return { kind: 'generic', title: text(task?.title) || text(group?.title) || '书面表达', ...applicationFrame(task) }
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
