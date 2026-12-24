// A writing task whose sample essay never reached the source references (BUB-691, 2026-12-24). One line the
// capture cannot place gives up the whole task, and the paper used to be sealed as "not supplied": four
// essays printed in the answer books of three published papers were lost that way. The import now stops
// until the line is declared, or the author writes down why the answer book really has no essay.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { SOURCE_REFERENCE_ANSWER_ROLES } from '../../server/paper-import/sourceReferenceWritingRules.mjs'

export const ESSAY_ABSENCES_FILE = 'source-reference-absences.json'
const TASK_NAMES = { application: '应用文', continuation: '读后续写' }
const DEGRADED = 'writing references degraded to not_supplied: '
const NO_SECTION = 'No answer-document section found'

const words = text => text.match(/[A-Za-z’']{2,}/gu)?.length ?? 0
const letters = text => text.replace(/[^A-Za-z]/gu, '').toLowerCase()

// The writing part of the answer book, up to a listening script, each line with the task it belongs to: both
// right under the part's own heading, then whichever of the two sections was named last.
function writingLines(lines) {
  const heading = lines.findIndex(({ text }) => /^.{0,12}(?:写作|书面表达)/u.test(text.trim()))
  const start = heading >= 0 ? heading : lines.findIndex(({ text }) => /^.{0,12}(?:应用文|读后续写)/u.test(text.trim()))
  if (start < 0) return []
  const rest = lines.slice(start)
  const end = rest.findIndex(({ text }) => /^.{0,8}(?:听力|录音)|^Text ?1\b/u.test(text.trim()))
  let tasks = Object.keys(TASK_NAMES)
  return (end < 0 ? rest : rest.slice(0, end)).map(line => {
    const head = line.text.trim().slice(0, 24)
    const named = [/^.{0,12}(?:第一节|应用文)/u.test(head) && 'application', /^.{0,12}(?:第二节|读后续写)/u.test(head) && 'continuation'].filter(Boolean)
    if (named.length) tasks = named
    return { ...line, tasks }
  })
}

// Running English in the writing part that no captured essay holds: the first line of each such stretch.
function uncapturedEnglish(lines, groups) {
  const captured = letters(groups.flatMap(group => group.essays.entries.flatMap(entry => [entry.sourceLabel ?? '',
    ...(entry.blocks ?? []).map(block => block.paragraph?.text ?? ''), ...(entry.paragraphs ?? []).map(paragraph => paragraph.text)])).join(''))
  const runs = []
  let run = null
  for (const line of lines) {
    if (/[\u4e00-\u9fff]/u.test(line.text)) { run = null; continue }
    if (captured && captured.includes(letters(line.text))) continue
    if (!run) runs.push(run = { line, words: 0 })
    run.words += words(line.text)
  }
  return runs.filter(entry => entry.words >= 40).map(entry => entry.line)
}

// 「略」 next to the word for a sample or the section, or alone and not under a rubric heading, is the answer book's own word that there is none.
const printsOmission = (lines, taskType) => lines.some(({ text, tasks }, index) => tasks.includes(taskType)
  && (/(?:范文|例文|样文|作文|写作|应用文|续写|version|sample)[^。]{0,4}略/iu.test(text)
    || (/^[（(]?略[）)]?[。.]?$/u.test(text.trim()) && !/评分|标准|档次/u.test(lines[index - 1]?.text ?? ''))))

/** Tasks with no sample essay, each with the line that stopped the capture, or where the essay seems to be. */
export function missingEssays({ groups, review }, confirmation, materialization) {
  const answers = new Set(materialization.documents.filter(document => SOURCE_REFERENCE_ANSWER_ROLES.includes(document.role))
    .map(document => document.documentId))
  const lines = (confirmation.documents ?? []).filter(document => answers.has(document.documentId)).flatMap(document =>
    document.pages.flatMap((page, index) => (page.orderedItems ?? []).map(({ itemId, text }) => ({ itemId, text: text ?? '', page: page.page ?? index + 1 }))))
  const items = new Map(lines.map(line => [line.itemId, line]))
  const writing = writingLines(lines)
  const stretches = uncapturedEnglish(writing, groups)
  return groups.filter(group => !group.essays.entries.length).flatMap(({ taskType }) => {
    const gaveUp = review.find(entry => entry.taskType === taskType && entry.issue?.startsWith(DEGRADED))
    const cause = gaveUp?.issue.slice(DEGRADED.length)
    const reason = !cause || cause.startsWith(NO_SECTION) ? null : cause
    const stretch = stretches.find(line => line.tasks.includes(taskType))
    if (!reason && !stretch && printsOmission(writing, taskType)) return []
    const { itemId = null, page, text } = (reason ? items.get(gaveUp.itemId ?? reason.split(': ').at(-1)) : stretch) ?? {}
    return [{ taskType, reason, itemId, page, text }]
  })
}

export function readEssayAbsences(work) {
  const file = path.join(work, ESSAY_ABSENCES_FILE)
  if (!existsSync(file)) return []
  const entries = JSON.parse(readFileSync(file, 'utf8')).entries
  if (!Array.isArray(entries) || entries.some(entry => !Object.hasOwn(TASK_NAMES, entry?.taskType ?? '')
    || typeof entry.reason !== 'string' || !/\S/u.test(entry.reason))) {
    throw new Error(`${ESSAY_ABSENCES_FILE} 要写成 {"entries":[{"taskType":"application 或 continuation","reason":"原页依据"}]}`)
  }
  return entries
}

/** Throws unless every missing essay has a written reason. */
export function assertEssaysAccountedFor(missing, absences) {
  const open = missing.filter(({ taskType }) => !absences.some(entry => entry.taskType === taskType))
  if (!open.length) return
  throw new Error(`${open.map(({ taskType, reason, page, text }) => `${TASK_NAMES[taskType]}没有收到范文：${
    reason ? `${page ? `答案册第 ${page} 页「${text}」这一行认不出，` : ''}整题的范文和评分都放弃了（${reason}）`
      : page ? `答案册第 ${page} 页「${text}」起有成段英文，没收成范文` : '没找到范文标题，写作部分也没有成段英文'}`).join('；')}。`
    + '对原页，在 source-reference-roles.json 声明：范文上面的标签写 sample-heading；认不出的那一行是写作指导一类的写 commentary，'
    + '和写作无关的（听力原文、别的题的表格）写 not-writing；'
    + `原卷真没印的，在 ${ESSAY_ABSENCES_FILE} 写 {"entries":[{"taskType":"${open[0].taskType}","reason":"原页依据"}]}，再重跑`)
}
