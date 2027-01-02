// What a lecture written by the OpenCode Go model needs around it (BUB-798): the words it is asked with, its
// changes put into the draft, offsets counted again from the quotes, and the checks a draft must pass.
// The model changes single fields instead of writing the draft again: 16–75 s against minutes (2027-01-01).
import { validateNck1StagedAnalysis } from '../../server/import-review/nck1AnalysisProjection.mjs'
import { PARAGRAPH_TOKEN } from '../../shared/analysis/readingProse.mjs'
import { lectureItems } from '../../shared/paper-qa/lecturePanel.mjs'
import { paragraphNumberFindings } from '../../shared/paper-qa/paragraphNumbers.mjs'
import { completeStagedDraft } from './lecture-redo.mjs'
import { wideMarks } from './lib-lecture-wide-marks.mjs'

const WRITERS = ['claude', 'go', 'go-check']
/** `--lecture-writer claude|go|go-check`; null without the flag. */
export function askedLectureWriter(args) {
  const index = args.indexOf('--lecture-writer')
  if (index === -1) return null
  if (!WRITERS.includes(args[index + 1])) throw new Error('--lecture-writer 只收 claude（照旧由小工写）、go（DeepSeek 写，Claude 挑错）或 go-check（同 go，多派一位复核）')
  return args[index + 1]
}

const clone = value => structuredClone(value)
const WRITING = ['application', 'continuation']

// Only the paper's own material goes out: no paths of this machine, no revision ids.
function material(request) {
  const { outputContract, instructions, draftPath: _, pictureFiles: __, baseRevisionId: ___, ...rest } = request
  return `${outputContract}\n\n# 本次请求\n${instructions ?? ''}\n${JSON.stringify(rest)}`
}

/** @param images data URLs of the group's pictures; @param missed what both blind solvers chose wrongly, in words */
export function writeMessages(request, { images = [], missed = '' } = {}) {
  const text = [material(request),
    ...(missed ? [`两位独立做题的人都没选官方答案、核对后官方没错的题，学生也容易错。这些题要讲清为什么不选那个答案：${missed}。`] : []),
    ...(images.length ? ['本组题图见附图。'] : []), '只输出一个 JSON 对象，不要代码围栏。'].join('\n\n')
  return [{ role: 'user', content: images.length ? [{ type: 'text', text }, ...images.map(url => ({ type: 'image_url', image_url: { url } }))] : text }]
}

/** Asks for single changes to `draft`. */
export function changeMessages(request, draft, feedback, options) {
  return [...writeMessages(request, options), { role: 'assistant', content: JSON.stringify(draft) }, { role: 'user', content: `${feedback}

逐条对照原文判断，成立的才改；同一个错在别处也出现时一起改。不要重写整份，只输出改动：
{"edits":[{"path":"/groups/…/analysisZh","value":新值,"finding":"意见编号，没有编号就不写"}],"rejected":[{"finding":"","why":""}]}
path 是 JSON Pointer，写到最小的那个字段，数组用下标，键里的 / 写成 ~1。value 是该字段改后的完整值。删字段写 {"path":"…","remove":true}。引文的坐标由程序重算，不用改。只输出 JSON，不要代码围栏。` }]
}

export function parseReply(text) {
  const value = JSON.parse(text.trim().replace(/^```\w*\s*\n/u, '').replace(/\n?```\s*$/u, ''))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('要的是一个 JSON 对象')
  return value
}

/** Puts the model's edits into a copy of the draft. Throws when one does not fit, and then none counts. */
export function applyEdits(draft, edits) {
  if (!Array.isArray(edits)) throw new Error('缺 edits 数组')
  const next = clone(draft)
  const changes = []
  const paths = edits.map(edit => edit?.path)
  const twice = paths.find((path, index) => paths.indexOf(path) !== index)
  if (twice !== undefined) throw new Error(`改动 ${twice} 套不上：同一处写了两遍`)
  // Every path counts the draft as the model read it, so what leaves a list goes last and from the back.
  const removed = edits.filter(edit => edit?.remove).sort((a, b) => String(b.path).localeCompare(String(a.path), 'en', { numeric: true }))
  for (const edit of [...edits.filter(entry => !entry?.remove), ...removed]) {
    const { path, value, remove, finding } = edit ?? {}
    const refuse = why => { throw new Error(`改动 ${path} 套不上：${why}`) }
    if (typeof path !== 'string' || !path.startsWith('/')) refuse('path 要以 / 开头')
    const keys = path.split('/').slice(1).map(key => key.replaceAll('~1', '/').replaceAll('~0', '~'))
    const last = keys.pop()
    let owner = next
    for (const key of keys) {
      if (!owner || typeof owner !== 'object' || !Object.hasOwn(owner, key)) refuse(`没有 ${key}`)
      owner = owner[key]
    }
    if (!owner || typeof owner !== 'object') refuse('上一级不是对象或数组')
    const exists = Object.hasOwn(owner, last)
    if (Array.isArray(owner) && !(/^\d+$/u.test(last) && (exists || (!remove && Number(last) === owner.length)))) refuse('数组下标不对')
    if (last === '__proto__' || (remove && !exists)) refuse('没有这个字段')
    if (!remove && value === undefined) refuse('缺 value')
    const before = exists ? clone(owner[last]) : undefined
    if (!remove) owner[last] = clone(value)
    else if (Array.isArray(owner)) owner.splice(Number(last), 1)
    else delete owner[last]
    if (JSON.stringify(before) !== JSON.stringify(remove ? undefined : value)) {
      changes.push({ path, ...(finding ? { finding: String(finding) } : {}), ...(exists ? { before } : {}), ...(remove ? {} : { after: value }) })
    }
  }
  return { draft: next, changes }
}

// The place of the quote nearest to where the writer counted it; left alone when the quote is not in the text, for the check to refuse.
function place(range, text) {
  if (typeof range?.quote !== 'string' || !range.quote || typeof text !== 'string' || text.slice(range.start, range.end) === range.quote) return
  let best = -1
  for (let at = text.indexOf(range.quote); at !== -1; at = text.indexOf(range.quote, at + 1)) {
    if (best === -1 || Math.abs(at - range.start) < Math.abs(best - range.start)) best = at
  }
  if (best !== -1) Object.assign(range, { start: best, end: best + range.quote.length })
}

/** Counts every offset again from its quote: models copy text well and count badly. Words stay as they are. */
export function alignQuotes(request, draft) {
  const next = clone(draft)
  const paragraphs = new Map((request.sourceGroup.material.group?.paragraphs ?? []).map(({ id, text }) => [id, text]))
  const list = value => Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : []
  for (const group of Object.values(next.groups ?? {})) {
    for (const sentence of list(group?.selectedLongSentences)) for (const range of list(sentence.underlineRanges)) place(range, sentence.displayText)
    const teaching = group?.teachingContent
    if (!teaching) continue
    const translated = new Map()
    for (const part of list(teaching.translation?.paragraphs)) {
      place(part, group.fullTranslationZh)
      translated.set(part.paragraphId, part.quote)
    }
    const completed = new Map(list(teaching.completedSourceTexts).map(({ textId, text }) => [textId, text]))
    for (const note of list(teaching.annotations)) {
      for (const range of list(note.sourceRanges)) place(range, completed.get(range.textId) ?? paragraphs.get(range.paragraphId))
      for (const range of list(note.translationRanges)) place(range, translated.get(range.paragraphId))
    }
  }
  return next
}

const FAMILY = { seven: ['seven-choices', 'sevenChoices'], cloze: ['cloze', 'cloze'], grammar: ['grammar-fill', 'grammarFill'] }
// An id copied into the words is printed for students: 「你的看法；〔来源：block:paper-…:2〕」 (BUB-834). Only reading turns
// [[paragraphId]] into 「第 N 段」, and its PDF does not in PLAIN; anywhere else the brackets are printed with the id in them.
const PRINTED_ID = /[a-z]\s*[:：]\s*paper-[a-z0-9-]+\s*[:：]|\bpaper-[a-z-]*\d|\b(?:block|blank|question|group):[a-z-]+:\d/iu
const PLAIN = new Set(['analysisZh', 'translationZh', 'stemTranslationZh'])
function printedIds(value, reading) {
  if (typeof value === 'string') return /[\p{Script=Han}\s]/u.test(value.trim()) && PRINTED_ID.test(reading ? value.replace(PARAGRAPH_TOKEN, '') : value) ? [value] : []
  return value && typeof value === 'object' ? Object.entries(value).flatMap(([name, item]) => printedIds(item, reading && !PLAIN.has(name))) : []
}

/**
 * What is wrong with this draft in words the writer can act on, or null. First the staged check the merge runs, then
 * what the merged paper is asked: quotes that are on the page, and paragraph numbers that are right.
 */
export function draftProblem(request, draft) {
  const key = request.group
  const ids = printedIds(draft, key.startsWith('reading'))
  if (ids.length) return `内部编号写进了给学生看的话，删掉编号和「来源」：\n${ids.map(text => `- ${text}`).join('\n')}`
  let full
  try {
    full = completeStagedDraft(key, draft, request) ?? draft
    validateNck1StagedAnalysis(request, full)
  } catch (error) { return String(error.message).slice(0, 2500) }
  if (WRITING.includes(key)) return null
  const wide = wideMarks(request, full).map(({ text }) => text)
  const { group } = request.sourceGroup.material
  const [stem, groupType] = FAMILY[key] ?? ['reading-choice', 'reading']
  const paper = { analyses: { [stem]: full }, groups: { [group.groupId]: { ...group, groupType, questionIds: group.questions.map(({ id }) => id), passage: { paragraphs: group.paragraphs.map(({ id, ...rest }) => ({ ...rest, paragraphId: id })) } } },
    questions: Object.fromEntries(group.questions.map(question => [question.id, { ...question, options: Object.values(question.options ?? {}).map(text => ({ text })) }])) }
  return [...wide, ...lectureItems(paper).items.filter(({ absentQuotes }) => absentQuotes?.length).map(({ no, absentQuotes }) => `第 ${no} 题引用了卷面上没有的话：${absentQuotes.map(quote => `「${quote.slice(0, 80)}」`).join('、')}，要改成卷面原句`),
    ...paragraphNumberFindings(paper).filter(({ level }) => level === 'fail').map(({ no, message, excerpt }) => `${no ? `第 ${no} 题` : '题组开头'}的${message}：${String(excerpt ?? '').slice(0, 80)}`)].join('\n') || null
}

// DeepSeek costs twice as much on working days 9:00–12:00 and 14:00–18:00 in Beijing, which keeps no summer time
// (5–8 PM and 10 PM–2 AM in California in winter; seen in the prices of 2026-12-31 and the Go pages).
export function doublePriceNow(now = new Date()) {
  const beijing = new Date(now.getTime() + 8 * 3600_000)
  const hour = beijing.getUTCHours()
  return ![0, 6].includes(beijing.getUTCDay()) && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18))
}

// Offsets follow their quotes; a quote that stays and moves is only named.
const OFFSETS = new Set(['start', 'end'])
/** Every field that differs between two drafts: [{ path, before, after }], a side undefined where the field is missing, or { path, moved: quote }. */
export function draftChanges(before, after, path = '') {
  if (JSON.stringify(before) === JSON.stringify(after)) return []
  const nested = value => value && typeof value === 'object'
  if (!nested(before) || !nested(after) || Array.isArray(before) !== Array.isArray(after)) return [{ path, before, after }]
  const moved = typeof before.quote === 'string' && before.quote === after.quote && [...OFFSETS].some(key => before[key] !== after[key])
  return [...(moved ? [{ path, moved: before.quote }] : []), ...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(entry => typeof entry !== 'string' ? entry : OFFSETS.has(entry) ? [] : draftChanges(before[entry], after[entry], `${path}/${entry}`))
}

// Only the stretch that differs, with some words around it: two long translations look the same at a glance.
function differing(before, after) {
  const [a, b] = [before, after].map(value => [...(typeof value === 'string' ? value : JSON.stringify(value) ?? '')])
  let head = 0, tail = 0
  while (head < Math.min(a.length, b.length) && a[head] === b[head]) head += 1
  while (tail < Math.min(a.length, b.length) - head && a.at(-1 - tail) === b.at(-1 - tail)) tail += 1
  const cut = list => `${head > 40 ? '…' : ''}${list.slice(Math.max(0, head - 40), list.length - Math.max(0, tail - 40)).join('')}${tail > 40 ? '…' : ''}`
  return [before === undefined ? '（没有）' : cut(a), after === undefined ? '（删掉）' : cut(b)]
}
/** Before and after of every change, for the one who has to confirm it. */
export function changeLines(changes) {
  const moved = changes.filter(change => Object.hasOwn(change, 'moved'))
  return [...changes.filter(change => !moved.includes(change)).map(({ path, before, after }) => {
    const [was, now] = differing(before, after)
    return `  ${path.split('/').slice(-4).join('/')}\n    改前：${was}\n    改后：${now}`
  }), ...(moved.length ? [`  引文没变、标的位置挪了 ${moved.length} 处：${moved.map(({ moved: quote }) => `「${quote.slice(0, 40)}」`).join('、')}`] : [])].join('\n')
}
