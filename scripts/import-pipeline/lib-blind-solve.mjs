// Independent answering (BUB-624, Owner 2026-12-23): an Agent that never sees the official answers
// works the paper, the program compares, and only questions two separate attempts both answer
// differently reach the orchestrator. Nothing here changes an answer.
//
// Attempts are kept per group under the digest of what the solver was shown, so a text fix re-asks
// only the groups it touched, while an approved answer correction just re-runs the comparison. A fix
// that only changes how the same text is set (dash and quote glyphs, spacing) re-asks nothing.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { answerKeyAccepts } from './lib-answer-key-comparison.mjs'
import { flat, typographic } from './lib-blind-solve-text.mjs'
import { UNREADABLE_WHAT, addReports, earlierTexts, groupOfQuote, settleEntries, UNREADABLE_VERDICTS, unreadableCounts, unreadableProblems } from './lib-unreadable.mjs'

export const BLIND_SOLVE_SCHEMA = 'blind-solve-v1'
export const BLIND_SOLVE_FILE = 'signals/blind-solve.json'
export const UNREADABLE_FILE = 'unreadable.json'
const REQUEST_SCHEMA = 'solve-request-v1'
const FAMILIES = new Set(['reading', 'seven-choices', 'cloze', 'grammar-fill'])
export const VERDICTS = Object.freeze({
  transcription_error: '我们录错了题面或答案',
  official_suspect: '官方答案可疑',
  multiple_answers: '一题多解',
  solver_wrong: '做题的 Agent 错了',
})
const OWNER_VERDICTS = new Set(['official_suspect', 'multiple_answers'])

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`)
  renameSync(temp, file)
}

// ---------- the request ----------

const pictureMark = image => `[图${image ? `：${image}` : '（未提供）'}]`
// The same text without the picture's path, which depends on the machine and must not enter the key.
const withoutPaths = asked => JSON.parse(JSON.stringify(asked), (_, value) =>
  typeof value === 'string' ? value.replace(/\[图[：（][^\]]*\]/gu, '[图]') : value)

const askedDigest = asked => digestJson(typographic(asked))

function blockLines(block, blanks, images) {
  const inline = content => (content ?? []).map(item => {
    if (item.kind === 'text') return item.text
    if (item.kind === 'blank_ref' && blanks.has(item.blankId)) return `__${blanks.get(item.blankId)}__`
    throw new Error(`独立做题：不认识的行内内容 ${item.kind} ${item.blankId ?? ''}`)
  }).join('')
  if (block.kind === 'paragraph') return [inline(block.content)]
  if (block.kind === 'table') {
    return block.rows.map(row => row.cells.map(cell => (cell.blocks
      ? cell.blocks.flatMap(child => blockLines(child, blanks, images)).join(' ')
      : inline(cell.content))).join(' | '))
  }
  if (block.kind === 'framed_columns') {
    return block.columns.flatMap(column => column.blocks.flatMap(child => blockLines(child, blanks, images)))
  }
  if (block.kind === 'figure') return [`${pictureMark(images(block.mediaId))}${block.caption ? ` ${block.caption}` : ''}`]
  throw new Error(`独立做题：不认识的内容块 ${block.kind}`)
}

// A reading option is either words or one picture, never both.
const pick = (options, images) => options.map(({ label, text, figure }) =>
  ({ label, text: figure ? pictureMark(images(figure.mediaId)) : text }))
const withStemFigures = ({ stem, stemFigures = [] }, images) =>
  [stem, ...stemFigures.map(figure => pictureMark(images(figure.mediaId)))].filter(Boolean).join('\n')

// One entry per material: `asked` is all the solver sees, the rest stays with the program.
// `images(mediaId)` gives a path the solver can open, or null; the key uses the digest of the picture shown.
export function blindSolveGroups(materialization, { images = () => null } = {}) {
  const groups = []
  const media = new Map((materialization.media ?? []).map(item => [item.mediaId, item.displayVariant?.sha256 ?? item.sha256]))
  const add = (groupId, section, text, options, questions, pictures = []) => {
    const asked = { section, text, ...(options ? { options } : {}), questions }
    const key = shown => digestJson({ asked: shown, pictures: pictures.map(mediaId => media.get(mediaId) ?? null) })
    // Files written before 2026-12-24 hold the digest of the exact text.
    const keyWith = other => key(typographic(withoutPaths({ ...asked, text: other })))
    groups.push({ groupId, asked, pictured: pictures.length > 0, key: keyWith(text), exactKey: key(withoutPaths(asked)), keyWith })
  }
  const listening = materialization.listening
  if (listening?.state === 'captured') {
    const byNumber = new Map(listening.questions.map(question => [question.canonicalNumber, question]))
    for (const segment of listening.transcript) {
      add(segment.segmentId, 'listening', segment.text, null, segment.questionNumbers.map(number => {
        const question = byNumber.get(number)
        if (!question) throw new Error(`独立做题：${segment.segmentId} 找不到第 ${number} 题`)
        return { id: `L${number}`, stem: question.stem, options: pick(question.options, images) }
      }))
    }
  }
  for (const group of materialization.groups) {
    if (!FAMILIES.has(group.family)) continue
    const blanks = new Map(group.questions.filter(question => question.blankId)
      .map(question => [question.blankId, question.canonicalNumber]))
    const pictures = []
    const shown = mediaId => {
      pictures.push(mediaId)
      return images(mediaId)
    }
    const text = group.blocks.flatMap(block => blockLines(block, blanks, shown)).join('\n')
    for (const question of group.questions) {
      if (group.family !== 'reading' && !text.includes(`__${question.canonicalNumber}__`)) {
        throw new Error(`独立做题：正文里找不到第 ${question.canonicalNumber} 题的空`)
      }
    }
    const bank = group.family === 'seven-choices' ? pick(group.optionBank, shown) : null
    add(group.groupId, group.family, text, bank, group.questions.map(question => {
      const stem = withStemFigures(question, shown)
      return {
        id: `Q${question.canonicalNumber}`,
        ...(stem ? { stem } : {}),
        ...(question.options?.length && !bank ? { options: pick(question.options, shown) } : {}),
        ...(group.family === 'grammar-fill' && question.prompt ? { given: question.prompt } : {}),
      }
    }), pictures)
  }
  const ids = groups.flatMap(group => group.asked.questions.map(question => question.id))
  if (new Set(ids).size !== ids.length) throw new Error('独立做题：题号重复')
  return groups
}

const KEYS = {
  request: ['schemaVersion', 'groups'],
  group: ['section', 'text', 'options', 'questions'],
  question: ['id', 'stem', 'options', 'given'],
  option: ['label', 'text'],
}
// Answer-booklet wording that must not ride along inside a passage, stem or transcript.
const LEAK = /【\s*(?:参考)?(?:答案|解析|详解|分析|导语|解答|范文|点睛)[^】]*】|参考(?:答案|范文)|故(?:选|填)|(?:答案|解析|详解)\s*[:：]|\b(?:answer key|sample (?:answer|writing))\b/iu

// Throws when the request carries any field or wording that could give an answer away.
export function assertBlind(request) {
  const only = (value, allowed, where) => {
    const extra = Object.keys(value).filter(key => !KEYS[allowed].includes(key))
    if (extra.length) throw new Error(`独立做题请求泄题：${where} 多了字段 ${extra.join('、')}`)
  }
  const clean = (value, where) => {
    if (value === undefined) return
    if (typeof value !== 'string') throw new Error(`独立做题请求泄题：${where} 不是文字`)
    const hit = LEAK.exec(value)
    if (hit) throw new Error(`独立做题请求泄题：${where} 里有「${hit[0]}」`)
  }
  const options = (list, where) => {
    for (const option of list ?? []) {
      only(option, 'option', where)
      clean(option.label, where)
      clean(option.text, where)
    }
  }
  only(request, 'request', '请求')
  for (const group of request.groups) {
    const where = group.questions?.[0]?.id ?? group.section
    only(group, 'group', where)
    clean(group.section, where)
    clean(group.text, `${where} 的原文`)
    options(group.options, where)
    for (const question of group.questions) {
      only(question, 'question', question.id)
      clean(question.id, question.id)
      clean(question.stem, `${question.id} 的题干`)
      clean(question.given, `${question.id} 的提示词`)
      options(question.options, question.id)
    }
  }
  return request
}

export function solveRequest(groups) {
  return assertBlind({ schemaVersion: REQUEST_SCHEMA, groups: groups.map(group => group.asked) })
}

// Both rounds get this text word for word: a second solver must not learn that a question is disputed.
export function solvePrompt(requestFile, answersFile) {
  return [
    `先读 .agents/worker.md，再做一套高考英语题。题目全在 ${requestFile}：groups 里每组有 text（原文或录音稿，空写成 __题号__，图写成 [图：路径]）、questions 和选项；七选五的选项在组的 options。`,
    '图可能在原文、题干或选项里。有图的组，做题前把每张图都打开看过；图里的字和数据也是题面。',
    '只看这个文件和其中的图，自己做。不找答案，不开本卷的其他文件，不搜仓库，不联网，不跑 git。',
    '做法：逐题回原文找依据，再逐个排除别的选项。完形和七选五填完要通读，看上下文是否连贯、七选五有没有重复。',
    '语法填空：given 是括号里给的词，要用它的正确形式，必要时加助动词、不定冠词或 to；没有 given 的空一般填一个词（冠词、介词、连词、代词、引导词等）。只写你认为最标准的一个答案，不写斜杠和括号。填完把整句读一遍，核对时态、语态、主谓一致和单复数。',
    `把结果写到 ${answersFile}：{"answers":[{"id":题目的 id,"answer":选择题写字母、填空写词,"quote":依据,"confidence":"high|medium|low","why":一句话理由}]}，每题一条。`,
    'quote 从同组 text 里一字不差地抄一段连续的话（至少 8 个字符，不用省略号，空照写 __题号__）。confidence 写你对答案的真实把握。',
    // Reading for the answers is the one full read a paper gets, so the same Agent reports print errors (BUB-754).
    '题做完后，再按组把 text、题干和选项从头到尾读一遍，把像是印错或录错的地方写进同一个文件的 unreadable 数组，一处一条：'
      + '{"quote":从题面一字不差抄的一段（至少 8 个字符，能看出错在哪），"problem":哪里不通,"suggestion":应该是什么,"confidence":"high|medium|low"}。没有就写 []。'
      + '题干或选项里的另写 "at"：题干写题目的 id，选项写 id 加点加字母（如 Q41.A），这时 quote 可以短，只抄那个选项。',
    UNREADABLE_WHAT,
    '只报不改，答案仍按你认为最合理的意思做。',
    `写完运行 node scripts/import-pipeline/blind-solve.mjs check ${requestFile} ${answersFile}，按提示改到 PASS。它只查格式和引文，不判对错。`,
    '除结果文件外不写别的文件；要用临时文件就放在结果文件旁边，不用共用的临时目录（别的做题人会写同名文件）。回报一句：做了几题，哪几题没把握。',
  ].join('\n')
}

// ---------- the answers ----------

// Answers written before 2026-12-28 carry no `unreadable`; only the solver's own check asks for it.
export function solveProblems(request, authored, { unreadableRequired = false } = {}) {
  const problems = authored?.unreadable !== undefined || unreadableRequired ? unreadableProblems(request.groups, authored?.unreadable) : []
  const answers = Array.isArray(authored?.answers) ? authored.answers : null
  if (!answers) return [...problems, '缺少 answers 数组']
  const found = new Map()
  for (const entry of answers) {
    if (found.has(entry?.id)) problems.push(`${entry.id} 重复`)
    found.set(entry?.id, entry)
  }
  for (const group of request.groups) {
    const text = flat(group.text)
    for (const question of group.questions) {
      const entry = found.get(question.id)
      found.delete(question.id)
      if (!entry) { problems.push(`缺 ${question.id}`); continue }
      const labels = (question.options ?? group.options)?.map(option => option.label)
      if (typeof entry.answer !== 'string' || !entry.answer.trim()) problems.push(`${question.id} 没有答案`)
      else if (labels && !labels.includes(entry.answer)) problems.push(`${question.id} 的答案要写 ${labels.join('、')} 之一`)
      else if (!labels && !/^[a-z][a-z' -]*$/iu.test(entry.answer.replace(/’/gu, "'"))) problems.push(`${question.id} 只写一个英文答案`)
      const quote = flat(entry.quote)
      if (quote.length < 8 || !text.includes(quote)) problems.push(`${question.id} 的 quote 不是同组 text 里的原话`)
      if (!['high', 'medium', 'low'].includes(entry.confidence)) problems.push(`${question.id} 的 confidence 要写 high、medium 或 low`)
      if (typeof entry.why !== 'string' || !entry.why.trim()) problems.push(`${question.id} 没写 why`)
    }
  }
  for (const id of found.keys()) problems.push(`多了 ${id}`)
  return problems
}

// ---------- comparison and state ----------

function answerKeys(materialization) {
  const keys = new Map()
  if (materialization.listening?.state === 'captured') {
    for (const answer of materialization.listening.answers) keys.set(`L${answer.canonicalNumber}`, answer.value)
  }
  const scoped = new Set(materialization.groups.filter(group => FAMILIES.has(group.family))
    .flatMap(group => group.questions.map(question => question.questionId)))
  for (const answer of materialization.answers) {
    if (scoped.has(answer.questionId)) keys.set(`Q${answer.canonicalNumber}`, answer.value)
  }
  return keys
}

const attemptOf = (attempts, round, group, id) => attempts[round]?.[group.key]?.find(entry => entry.id === id) ?? null

const bindingOf = (key, effectiveAnswer, first, second) => digestJson({ key, effectiveAnswer, first: first.answer, second: second.answer })

// `materialization` holds the official answers, `effective` the same after Owner-approved corrections.
export function compareBlindSolve({ materialization, effective = materialization, groups, attempts, decisions = [] }) {
  const official = answerKeys(materialization)
  const current = answerKeys(effective)
  const decided = new Map(decisions.map(entry => [entry.id, entry]))
  return groups.flatMap(group => group.asked.questions.map(({ id }) => {
    const effectiveAnswer = current.get(id)
    if (!effectiveAnswer) throw new Error(`独立做题：${id} 没有官方答案可比`)
    const first = attemptOf(attempts, 'first', group, id)
    const second = attemptOf(attempts, 'second', group, id)
    const row = { id, number: Number(id.slice(1)), section: group.asked.section, groupId: group.groupId,
      officialAnswer: official.get(id), effectiveAnswer, first, second, verdict: null, reason: null, owner: null }
    if (!first) return { ...row, status: 'unsolved' }
    if (answerKeyAccepts(effectiveAnswer, first.answer)) return { ...row, status: 'settled', agreedBy: 'first' }
    if (!second) return { ...row, status: 'second_needed' }
    if (answerKeyAccepts(effectiveAnswer, second.answer)) return { ...row, status: 'settled', agreedBy: 'second' }
    const binding = bindingOf(group.key, effectiveAnswer, first, second)
    const decision = decided.get(id)
    if (decision?.binding !== binding || !decision.verdict) return { ...row, binding, status: 'unclassified' }
    if (!Object.hasOwn(VERDICTS, decision.verdict)) throw new Error(`${id} 的 verdict 只能写 ${Object.keys(VERDICTS).join('、')}`)
    if (typeof decision.reason !== 'string' || !decision.reason.trim()) throw new Error(`${id} 的归类没写 reason`)
    const kept = OWNER_VERDICTS.has(decision.verdict) && typeof decision.owner === 'string' && decision.owner.trim()
    return { ...row, binding, verdict: decision.verdict, reason: decision.reason, owner: kept ? decision.owner : null,
      status: decision.verdict === 'transcription_error' ? 'transcription_error'
        : OWNER_VERDICTS.has(decision.verdict) && !kept ? 'waiting_owner' : 'settled' }
  }))
}

const count = (rows, status) => rows.filter(row => row.status === status).length

export function blindSolveDocument({ paperId, groups, rows, unreadable = null, now = new Date() }) {
  const counts = {
    questions: rows.length,
    agreedFirst: rows.filter(row => row.agreedBy === 'first').length,
    agreedSecond: rows.filter(row => row.agreedBy === 'second').length,
    disputed: rows.filter(row => row.binding).length,
    solverWrong: rows.filter(row => row.verdict === 'solver_wrong').length,
    waitingOwner: count(rows, 'waiting_owner'),
  }
  const status = ['unsolved', 'second_needed', 'unclassified', 'transcription_error', 'waiting_owner']
    .find(name => count(rows, name)) ?? 'settled'
  return { schemaVersion: BLIND_SOLVE_SCHEMA, paperId, contentDigest: contentDigest(groups, rows), checkedAt: now.toISOString(),
    status, counts, commonMistakes: commonMistakes(rows),
    unreadable: unreadable && { counts: unreadableCounts(unreadable), entries: unreadable }, questions: rows }
}

// Both solvers missed these although the official answer holds, so students will too: the lecture
// writer is told which answer to argue against. `chosen` lists the distinct wrong answers.
const commonMistakes = rows => rows.filter(row => row.verdict === 'solver_wrong').map(row => ({
  id: row.id, number: row.number, section: row.section, groupId: row.groupId, answer: row.effectiveAnswer,
  chosen: [...new Set([row.first.answer, row.second.answer])], reason: row.reason,
}))

// What the result stands on: everything the solver was shown plus the answers it was compared with.
function contentDigest(groups, rows, key = 'key') {
  return digestJson({ groups: groups.map(group => group[key]), answers: rows.map(row => [row.id, row.effectiveAnswer]) })
}

// For the submit gate and the done sheet. `state` is `missing`, `stale` (the text, the pictures or
// the effective answers changed since) or the document's own status; `waitingOwner` lists the
// questions that keep the paper from being submitted.
export function readBlindSolve(paperDir, { materialization, effective = materialization }) {
  const file = path.join(paperDir, BLIND_SOLVE_FILE)
  if (!existsSync(file)) return { state: 'missing', document: null, waitingOwner: [] }
  const document = readJson(file)
  const keys = answerKeys(effective)
  const groups = blindSolveGroups(materialization)
  const rows = groups.flatMap(group => group.asked.questions.map(({ id }) => ({ id, effectiveAnswer: keys.get(id) })))
  const stale = document.schemaVersion !== BLIND_SOLVE_SCHEMA || !['key', 'exactKey'].some(key => document.contentDigest === contentDigest(groups, rows, key))
  return { state: stale ? 'stale' : document.status, document,
    waitingOwner: stale ? [] : document.questions.filter(row => row.status === 'waiting_owner') }
}

// Separate folders with neutral names, away from the results: a solver opens only its own.
const ROUNDS = [['first', 'a/questions.json', 'a/answers.json'], ['second', 'b/questions.json', 'b/answers.json']]

// Moves attempts and verdicts stored under the exact text to the key now in use, so nobody answers or
// decides twice. Returns whether anything moved.
function rekey(groups, attempts, decisions) {
  let moved = false
  for (const { key, exactKey, asked } of groups) {
    for (const round of Object.values(attempts)) {
      if (round[key] || !round[exactKey]) continue
      round[key] = round[exactKey]
      moved = true
    }
    const ids = new Set(asked.questions.map(({ id }) => id))
    for (const entry of decisions.filter(({ id, first, second }) => ids.has(id) && first && second)) {
      if (entry.binding !== bindingOf(exactKey, entry.effectiveAnswer, entry.first, entry.second)) continue
      entry.binding = bindingOf(key, entry.effectiveAnswer, entry.first, entry.second)
      moved = true
    }
  }
  return moved
}

// The writing passages: nobody answers them here, but their summary writer reports print errors too.
const WRITING = new Set(['application-writing', 'continuation-writing'])
const wordsIn = value => Array.isArray(value) ? value.flatMap(wordsIn)
  : value && typeof value === 'object' ? (value.kind === 'text' ? [value.text] : Object.values(value).flatMap(wordsIn)) : []
const plainGroups = groups => groups.map(({ groupId, family, blocks }) => ({ groupId, asked: { section: family, text: blocks.map(block => wordsIn(block).join('')).join('\n'), questions: [] } }))
export const writingGroups = materialization => plainGroups(materialization.groups.filter(({ family }) => WRITING.has(family)))

// Where the text review keeps a place of the list, and back. What nobody answers or summarises (a model
// essay, a title) is its own place, `target:` and its pointer.
const atPointer = (value, pointer) => pointer.split('/').slice(1).reduce((node, key) => node?.[key], value)
const otherPlace = (materialization, groupId) => ({ groupId, asked: { section: /officialModelAnswer$/u.test(groupId) ? '范文' : '其他文字', text: atPointer(materialization, groupId.slice('target:'.length)) ?? '', questions: [] } })
export function placeOfPointer(materialization, pointer) {
  const { groups, listening } = materialization, parts = pointer.split('/').slice(1).map(part => /^\d+$/u.test(part) ? Number(part) : part)
  const inQuestion = (question, prefix, rest) => rest[0] === 'stem' ? `${prefix}${question.canonicalNumber}`
    : rest[0] === 'options' ? `${prefix}${question.canonicalNumber}.${question.options[rest[1]].label}` : null
  if (parts[0] === 'listening' && parts[1] === 'transcript') return { groupId: listening.transcript[parts[2]].segmentId, at: null }
  if (parts[0] === 'listening' && parts[1] === 'questions') {
    const question = listening.questions[parts[2]], at = inQuestion(question, 'L', parts.slice(3))
    const segment = listening.transcript?.find(({ questionNumbers }) => questionNumbers.includes(question.canonicalNumber))
    if (at && segment) return { groupId: segment.segmentId, at }
  }
  const group = parts[0] === 'groups' ? groups[parts[1]] : null
  if (group && (FAMILIES.has(group.family) || WRITING.has(group.family))) {
    if (parts[2] === 'blocks') return { groupId: group.groupId, at: null }
    if (parts[2] === 'optionBank') return { groupId: group.groupId, at: `Q${group.questions[0].canonicalNumber}.${group.optionBank[parts[3]].label}` }
    const at = parts[2] === 'questions' && inQuestion(group.questions[parts[3]], 'Q', parts.slice(4))
    if (at) return { groupId: group.groupId, at }
  }
  return { groupId: `target:${pointer}`, at: null }
}
// Pointers the text review reads for a place of the list: the first must hold the wording, `also` may repeat it.
export function pointersOfPlace(materialization, pointers, { groupId, at }) {
  if (groupId.startsWith('target:')) return { pointers: [groupId.slice('target:'.length)], also: [] }
  const bank = value => value?.replace(/^Q\d+(?=\.)/u, '')
  const seven = materialization.groups.some(group => group.groupId === groupId && group.family === 'seven-choices')
  const here = pointers.filter(pointer => {
    const place = placeOfPointer(materialization, pointer)
    return place.groupId === groupId && ((place.at ?? 'text') === (at ?? 'text') || (seven && /\/optionBank\//u.test(pointer) && bank(place.at) === bank(at)))
  })
  const index = materialization.groups.findIndex(group => group.groupId === groupId)
  const repeats = index === -1 || (at ?? 'text') !== 'text' ? [] : pointers.filter(pointer => new RegExp(`^/groups/${index}/(?:writingTask/(?:material|starters|givenSkeleton)/|questions/\\d+/prompt$)`, 'u').test(pointer))
  return { pointers: here, also: repeats }
}

// A group whose text changed only by corrections on the list keeps its attempts: undoing them must give
// back exactly the text that was answered (BUB-754).
function keepThroughCorrections(groups, attempts, decisions, entries, quotesOf) {
  let moved = false
  for (const group of groups) {
    if (attempts.first[group.key]) continue
    for (const text of earlierTexts(group.asked, entries.filter(({ groupId }) => groupId === group.groupId), quotesOf(group))) {
      const old = group.keyWith(text)
      if (!attempts.first[old]) continue
      moved = rekey([{ ...group, exactKey: old }], attempts, decisions)
      break
    }
  }
  return moved
}

// What each summary stands on. `stands(groupId, digest)` says whether a summary written over that text still
// holds: the text is the same, or undoing the corrections on the list gives it back.
export function summaryTextProof(materialization, entries = []) {
  const digest = text => digestJson(typographic(text))
  const groups = new Map([...plainGroups(materialization.groups), ...blindSolveGroups(materialization)].map(group => [group.groupId, group]))
  return {
    texts: Object.fromEntries([...groups].map(([id, { asked }]) => [id, digest(asked.text)])),
    stands(groupId, written) {
      const group = groups.get(groupId)
      if (!group || digest(group.asked.text) === written) return Boolean(group)
      return [...earlierTexts(group.asked, entries.filter(entry => entry.groupId === groupId), null)].some(text => digest(text) === written)
    },
  }
}

// Moves one paper as far as the files on disk allow, writes the result file, and says what is
// needed next: { type: 'solve', round, request, answers } | { type: 'classify', file, rows } |
// { type: 'transcription', rows } | { type: 'owner', rows } | null when everything is settled.
// `unreadable` is the list of print errors reported on the way, each with its state; null when nobody was asked.
// `writingReports` are those of the summary writers: [{ reader, reports }].
export function advanceBlindSolve({ dir, resultFile, materialization, effective = materialization, images, writingReports = [], proofReports = [] }) {
  const groups = blindSolveGroups(materialization, { images })
  const attemptsFile = path.join(dir, 'attempts.json')
  const attempts = existsSync(attemptsFile) ? readJson(attemptsFile) : { first: {}, second: {} }
  const decisionsFile = path.join(dir, 'decisions.json')
  const decided = existsSync(decisionsFile) ? readJson(decisionsFile) : { questions: [] }
  const decisions = decided.questions
  if (rekey(groups, attempts, decisions)) {
    writeJson(attemptsFile, attempts)
    if (decisions.length) writeJson(decisionsFile, decided)
  }
  // Which keys each request stood for. The request holds only a picture's path, and a figure captured again
  // keeps its file name, so the request alone cannot tell an answer to the old picture from one to the new.
  const keysFile = path.join(dir, 'request-keys.json')
  const requestKeys = existsSync(keysFile) ? readJson(keysFile) : {}
  const unreadableFile = path.join(dir, UNREADABLE_FILE)
  let entries = existsSync(unreadableFile) ? readJson(unreadableFile).entries : null
  const writing = writingGroups(materialization)
  for (const { reader, reports } of writingReports) {
    entries ??= []
    for (const report of reports) {
      const group = groupOfQuote(writing, report.quote, report.at)
      // Reported before the passage was corrected: the entry is on the list already.
      if (group) addReports(entries, { group, reader, reports: [report] })
    }
  }
  // Word errors the proofreaders saw on the page: [{ pointer, page, quote, problem, suggestion }].
  for (const { pointer, ...report } of proofReports) {
    entries ??= []
    const { groupId, at } = placeOfPointer(materialization, pointer)
    const group = [...groups, ...writing].find(candidate => candidate.groupId === groupId) ?? otherPlace(materialization, `target:${pointer}`)
    addReports(entries, { group, reader: '校对', reports: [{ ...report, at, confidence: 'medium' }] })
  }
  for (const [round, requestName, answersName] of ROUNDS) {
    const requestFile = path.join(dir, requestName), answersFile = path.join(dir, answersName)
    if (!existsSync(requestFile) || !existsSync(answersFile)) continue
    const request = readJson(requestFile), authored = readJson(answersFile)
    const problems = solveProblems(request, authored, { unreadableRequired: Boolean(requestKeys.asksUnreadable?.[round]) })
    if (problems.length) return { document: null, unreadable: null, need: { type: 'repair', round, request: requestFile, answers: answersFile, problems } }
    const byId = new Map(authored.answers.map(({ id, answer, quote, confidence, why }) => [id, { id, answer, quote, confidence, why }]))
    // Requests written before 2026-12-24 have no keys: their groups without pictures still count.
    const shown = new Set(requestKeys[round] ?? request.groups.map(askedDigest))
    const answered = group => (requestKeys[round] ? shown.has(group.key) : !group.pictured && shown.has(askedDigest(group.asked)))
    for (const group of groups) {
      if (answered(group)) attempts[round][group.key] = group.asked.questions.map(({ id }) => byId.get(id))
    }
    writeJson(attemptsFile, attempts)
    if (!authored.unreadable) continue
    entries ??= []
    for (const report of authored.unreadable) {
      const asked = groupOfQuote(request.groups.map(shownGroup => ({ asked: shownGroup })), report.quote, report.at).asked
      const group = groups.find(candidate => candidate.asked.questions[0].id === asked.questions[0].id)
      if (group) addReports(entries, { group, reader: `做题 ${round} ${askedDigest(asked).slice(7, 13)}`, reports: [report] })
    }
  }
  let unreadable = null
  if (entries) {
    const everyAttempt = Object.values(attempts).flatMap(round => Object.values(round).flat())
    const quotesOf = ({ asked }) => everyAttempt.filter(({ id }) => asked.questions.some(question => question.id === id))
    unreadable = settleEntries(entries, { groups: [...groups, ...writing, ...entries.filter(({ groupId }) => groupId.startsWith('target:')).map(({ groupId }) => otherPlace(materialization, groupId))], quotesOf })
    writeJson(unreadableFile, { verdicts: UNREADABLE_VERDICTS, entries: unreadable })
    if (keepThroughCorrections(groups, attempts, decisions, unreadable, quotesOf)) {
      writeJson(attemptsFile, attempts)
      if (decisions.length) writeJson(decisionsFile, decided)
    }
  }
  const rows = compareBlindSolve({ materialization, effective, groups, attempts, decisions })
  const document = blindSolveDocument({ paperId: materialization.paperId, groups, rows, unreadable })
  writeJson(resultFile, document)
  const having = status => rows.filter(row => row.status === status)
  for (const [status, [round, requestName, answersName]] of [['unsolved', ROUNDS[0]], ['second_needed', ROUNDS[1]]]) {
    if (!having(status).length) continue
    const ids = new Set(having(status).map(row => row.groupId))
    const owed = groups.filter(group => ids.has(group.groupId))
    const request = solveRequest(owed), keys = owed.map(group => group.key)
    const requestFile = path.join(dir, requestName), answersFile = path.join(dir, answersName)
    if (!existsSync(requestFile) || digestJson([readJson(requestFile), requestKeys[round] ?? null]) !== digestJson([request, keys])) {
      if (existsSync(answersFile)) renameSync(answersFile, path.join(path.dirname(answersFile), `answers-${Date.now()}.json`))
      writeJson(keysFile, { ...requestKeys, [round]: keys, asksUnreadable: { ...requestKeys.asksUnreadable, [round]: true } })
      writeJson(requestFile, request)
    }
    return { document, unreadable, need: { type: 'solve', round, request: requestFile, answers: answersFile } }
  }
  if (having('unclassified').length) {
    const known = new Map(decisions.map(entry => [entry.id, entry]))
    writeJson(decisionsFile, { verdicts: VERDICTS, questions: rows.filter(row => row.binding).map(row => {
      const kept = known.get(row.id)
      return kept?.binding === row.binding ? kept : { id: row.id, binding: row.binding, effectiveAnswer: row.effectiveAnswer,
        first: row.first, second: row.second, verdict: null, reason: null, owner: null }
    }) })
    return { document, unreadable, need: { type: 'classify', file: decisionsFile, rows: having('unclassified') } }
  }
  if (having('transcription_error').length) return { document, unreadable, need: { type: 'transcription', rows: having('transcription_error') } }
  if (having('waiting_owner').length) return { document, unreadable, need: { type: 'owner', rows: having('waiting_owner') } }
  return { document, unreadable, need: null }
}
