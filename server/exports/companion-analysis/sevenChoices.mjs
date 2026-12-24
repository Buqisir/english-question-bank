import { renderDiscourseStructure, renderFullTranslation, renderGroupHeading, renderHeadingLead, renderOverview, renderQuestionHeader, renderQuestionLead, renderSelectedLongSentences } from './blocks.mjs'
import { answerData, questionData } from './paper.mjs'
import { array, escapeHtml, nonEmptyString } from './text.mjs'
import { contextChainRows, hasSevenChoicesTeachingLines } from '../../paper-import-ai/sevenChoicesTeaching.mjs'
import { startsLowerCase } from '../../../shared/analysis/readingProse.mjs'

export { contextChainRows }

// The words in bold: the analysis's 锁定词, wherever they appear in a row.
function boldLocks(value, locks) {
  const marks = []
  for (const word of [...new Set(array(locks).map((item) => nonEmptyString(item)).filter(Boolean))].sort((a, b) => b.length - a.length)) {
    let from = 0
    let at
    while ((at = value.indexOf(word, from)) !== -1) {
      if (!marks.some(([s, e]) => at < e && at + word.length > s)) { marks.push([at, at + word.length]); break }
      from = at + 1
    }
  }
  marks.sort((a, b) => a[0] - b[0])
  let html = ''
  let last = 0
  for (const [s, e] of marks) {
    html += `${escapeHtml(value.slice(last, s))}<b>${escapeHtml(value.slice(s, e))}</b>`
    last = e
  }
  return html + escapeHtml(value.slice(last))
}

// Passage words with every blank restored, the way the full translation marks a
// filled answer: the page never prints the stored __39__ (BUB-640).
function restoredHtml(text, restore, html = escapeHtml) {
  return text.split(/__(\d+)__/u).map((piece, index) => {
    if (index % 2 === 0) return html(piece)
    const restored = restore(Number(piece))
    return restored
      ? `<b class="blank-no">[${escapeHtml(piece)}]</b><span class="answer-fill" lang="en">${escapeHtml(restored)}</span>`
      : `（第 ${escapeHtml(piece)} 空）`
  }).join('')
}

function blankAnswers(group, paperAsset) {
  const optionByLabel = new Map(array(group?.optionBank).map((option) => [option?.label, nonEmptyString(option?.text)]))
  return (questionNo) => {
    const questionId = array(group?.questionIds).find((id) => Number(questionData(paperAsset, id)?.questionNo) === questionNo)
    return questionId ? optionByLabel.get(answerData(paperAsset, questionId)?.answer) || '' : ''
  }
}

export function renderContextChain(entry, optionText, group, questionNo, restore = () => '') {
  const { before, after } = contextChainRows(entry, group?.passage?.paragraphs, questionNo)
  const row = (item, cls = '') => item ? `<div${cls}><span>${escapeHtml(item.label)}</span><p lang="en">${restoredHtml(item.text, restore, (piece) => boldLocks(piece, entry?.lock))}</p></div>` : ''
  return `<div class="context-chain">
    ${row(before)}
    ${row({ label: '答案', text: optionText }, ' class="context-chain-answer"')}
    ${row(after)}
  </div>`
}

// 七选五讲法 v1 (docs/product/seven-choices-methods.md): 找法, 讲解, then at most
// one 错项, which is another blank's answer.
function quoteBold(value, quotes) {
  const marks = []
  for (const quote of [...new Set(array(quotes).map((item) => nonEmptyString(item)).filter(Boolean))].sort((a, b) => b.length - a.length)) {
    const at = value.indexOf(quote)
    if (at !== -1 && !marks.some(([s, e]) => at < e && at + quote.length > s)) marks.push([at, at + quote.length])
  }
  marks.sort((a, b) => a[0] - b[0])
  let html = ''
  let last = 0
  for (const [s, e] of marks) {
    html += `${escapeHtml(value.slice(last, s))}<b lang="en">${escapeHtml(value.slice(s, e))}</b>`
    last = e
  }
  return html + escapeHtml(value.slice(last))
}

function renderTeachingLines(entry) {
  const distractors = array(entry.distractors).filter((item) => nonEmptyString(item?.text))
  return `<p class="evidence-locate"><span class="inline-label">找法</span>${quoteBold(nonEmptyString(entry.find.text), entry.find.quotes)}</p>
      <p class="analysis-prose">${escapeHtml(nonEmptyString(entry.explain))}</p>
      ${distractors.length ? `<div class="distractor">${distractors.map((item) => `<p><b>${escapeHtml(item.label)} 项</b>错在：${quoteBold(nonEmptyString(item.text), item.quotes)}</p>`).join('')}</div>` : ''}`
}

// A spare option goes under the blank it is most likely to be put in (Owner
// 2026-11-23, 放法 B), set apart from the 错项 by its tag.
// The secondary blank closes the item: the text speaks of "这一空" (the target),
// so naming another blank before it would make "这一空" read as that one.
function renderExtraAtBlank(label, extra, optionText) {
  const text = nonEmptyString(extra?.text)
  const secondary = extra?.secondary
  const also = Number.isInteger(secondary) && !new RegExp(`误填\\s*第\\s*${secondary}(?!\\d)`, 'u').test(text)
    ? `也可能误填第 ${secondary} 空。`
    : ''
  return `<div class="distractor extra-option"><p><span class="extra-tag">多余项</span><b>${escapeHtml(label)} 项</b>${optionText ? `（<span lang="en">${escapeHtml(optionText)}</span>）` : ''}${quoteBold(text, extra?.quotes)}${also}</p></div>`
}

// A spare option that fits no blank (话题项) has no blank to sit under: it closes the group.
function renderUnaimedExtras(extraOptions, optionByLabel) {
  const items = Object.entries(extraOptions).filter(([, extra]) => extra && extra.target === null && nonEmptyString(extra.text))
  if (!items.length) return ''
  return `<section class="extra-options"><p><span class="inline-label">多余选项</span></p>${items.map(([label, extra]) => {
    const optionText = optionByLabel.get(label)
    return `<p><b>${escapeHtml(label)} 项</b>${optionText ? `（<span lang="en">${escapeHtml(optionText)}</span>）` : ''}哪一空都接不实。${quoteBold(nonEmptyString(extra.text), extra.quotes)}</p>`
  }).join('')}</section>`
}

// Where a part of a seven-choices passage sits, counted the way a teacher
// counts on the exam paper. The title and the subheads are not paragraphs.
// A passage whose import marks its subheads has those, plus any line that is
// only a blank (__39__: workers cannot always tell it is one) and not in a list. With none
// marked, a subhead is a short 「●」 line or, when the passage has at least two
// in all, a short one-sentence line before a longer paragraph or a line that is
// only a blank; not the rest of a sentence (it starts in lower case), nor an
// item of a list a colon opens (BUB-640). A passage with subheads
// names each part by its subhead, adding
// 「第 k 段」 when the part has several paragraphs; the paragraphs before the
// first subhead are 「开头」. A paragraph cut at a page break (its second half
// starts in lower case) counts once. passagePlace reads some of these subheads
// as paragraphs and names others 「•38」, so seven choices counts here.
// A blank in a subhead is printed restored, the way the full
// translation marks a filled answer (Owner 2026-12-02): the teacher is reading
// the answers here, not doing the task. Places come back as HTML.
const SENTENCE_BREAK = /(?<=[.!?。！？]["”’)]?)\s+(?=\S)/u
const BULLET = /^[●•\u00b7]\s*/u

function sevenPassageParts(group, restore) {
  const paragraphs = array(group?.passage?.paragraphs)
  const texts = paragraphs.map((paragraph) => nonEmptyString(paragraph?.text))
  const blankOnly = (index) => !/\p{L}/u.test(texts[index])
  const shortLine = (index) => texts[index].length < 80 && !SENTENCE_BREAK.test(texts[index].replace(BULLET, ''))
  const marked = paragraphs.some((paragraph) => paragraph?.role === 'subtitle')
  // The short lines right after a line that ends in a colon are its list when
  // there are two or more; one alone is the first subhead (「Here are some tips:」).
  // A blank-only line right above a longer paragraph is the next subhead, not the last item.
  const listed = new Set()
  for (const [index, text] of texts.entries()) {
    if (!/[:：]$/u.test(text)) continue
    let end = index + 1
    while (end < texts.length && shortLine(end)) end += 1
    if (end - index > 2) for (let item = index + 1; item < end; item += 1) {
      if (!blankOnly(item) || item + 1 < end) listed.add(item)
    }
  }
  const kinds = paragraphs.map((paragraph, index) => {
    if (paragraph?.role === 'title' || paragraph?.role === 'subtitle') return paragraph.role
    if (index === 0) {
      return shortLine(index) && !blankOnly(index) && !/[.!?。！？]["”’)]?$/u.test(texts[index]) ? 'title' : 'body'
    }
    if (listed.has(index) || (marked ? !blankOnly(index) : startsLowerCase(texts[index]))) return 'body'
    if (BULLET.test(texts[index]) && texts[index].length < 80) return 'subtitle'
    const next = texts[index + 1]
    if (next === undefined) return 'body'
    return blankOnly(index) || (shortLine(index) && next.length > texts[index].length) ? 'maybe' : 'body'
  })
  const heads = kinds.filter((kind) => kind === 'subtitle' || kind === 'maybe').length
  const headLabel = (index) => {
    const line = texts[index].replace(BULLET, '').trim()
    const blank = blankOnly(index) && line.match(/\d+/u)?.[0]
    if (!blank) return restoredHtml(line, restore)
    return restore(Number(blank)) ? restoredHtml(`__${blank}__`, restore) : escapeHtml(`小标题（第 ${blank} 空）`)
  }
  const sections = []
  const sectionOf = new Map()
  for (const [index, paragraph] of paragraphs.entries()) {
    const kind = kinds[index] === 'maybe' ? (heads >= 2 ? 'subtitle' : 'body') : kinds[index]
    const id = paragraph?.paragraphId
    if (kind === 'title') {
      sectionOf.set(id, { title: true })
      continue
    }
    if (kind === 'subtitle') {
      sections.push({ heading: headLabel(index), count: 0, headed: true })
      sectionOf.set(id, { section: sections.at(-1), head: true })
      continue
    }
    if (sections.length === 0) sections.push({ heading: '', count: 0 })
    const section = sections.at(-1)
    if (section.count === 0 || !startsLowerCase(texts[index])) section.count += 1
    sectionOf.set(id, { section, number: section.count })
  }
  return { headed: sections.some((section) => section.headed), sectionOf }
}

function paragraphNumbers(values) {
  const sorted = [...new Set(values)].sort((a, b) => a - b)
  const consecutive = sorted.every((value, index) => index === 0 || value === sorted[index - 1] + 1)
  return sorted.length > 2 && consecutive ? `${sorted[0]}—${sorted.at(-1)}` : sorted.join('、')
}

function sevenPassagePlace(parts, paragraphIds) {
  const places = array(paragraphIds).map((id) => parts.sectionOf.get(id)).filter(Boolean)
  const body = places.filter((place) => place.number)
  if (body.length === 0) {
    const head = places.find((place) => place.head)
    if (head) return head.section.heading
    return places.length ? '标题' : ''
  }
  // Without subheads there is one section, so its count is the paragraph number.
  if (!parts.headed) return `第 ${paragraphNumbers(body.map((place) => place.number))} 段`
  return [...new Set(body.map((place) => place.section))].map((section) => {
    const name = section.heading || '开头'
    const mine = new Set(body.filter((place) => place.section === section).map((place) => place.number))
    return section.count > 1 && mine.size < section.count ? `${name} 第 ${paragraphNumbers([...mine])} 段` : name
  }).join('、')
}

// Under subheads the paragraph that closes the whole passage stands below the last one, and only the
// analysis knows that it is no part of that section: its last unit has no heading while others have one.
function placeClosing(parts, units) {
  const closing = units.at(-1)
  if (nonEmptyString(closing?.heading) || !units.some((unit) => nonEmptyString(unit?.heading))) return
  const ids = array(closing?.paragraphIds)
  const places = ids.map((id) => parts.sectionOf.get(id))
  const last = places[0]?.section
  if (!last?.headed || places.some((place) => place.section !== last || !place.number)) return
  const numbers = new Set(places.map((place) => place.number))
  if (numbers.size >= last.count || Math.max(...numbers) !== last.count) return
  const section = { heading: '结尾', count: numbers.size, headed: true }
  const first = Math.min(...numbers)
  for (const [index, id] of ids.entries()) parts.sectionOf.set(id, { section, number: places[index].number - first + 1 })
  last.count = first - 1
}

// 篇章结构 rows. A seven-choices analysis groups paragraphs into units
// (seven-choices-analysis-v1); a reading-shaped paragraphs list is read too.
// A unit's heading is the analysis's own label, so the place comes from the paper.
// Rows that name a paragraph this paper does not have were written against
// another split of the passage; only the summary is printed then.
export function sevenDiscourseRows(discourse, group, paperAsset) {
  const parts = sevenPassageParts(group, blankAnswers(group, paperAsset))
  const paragraphs = array(discourse?.paragraphs)
  const units = array(discourse?.units)
  const ids = paragraphs.length ? paragraphs.map((item) => item?.paragraphId) : units.flatMap((unit) => array(unit?.paragraphIds))
  if (ids.some((id) => !parts.sectionOf.has(id))) return []
  if (paragraphs.length) {
    return paragraphs.map((item) => ({ ...item, placeHtml: sevenPassagePlace(parts, [item?.paragraphId]) }))
  }
  if (parts.headed) placeClosing(parts, units)
  return units.map((unit) => ({
    summary: unit?.summary, function: unit?.function, placeHtml: sevenPassagePlace(parts, unit?.paragraphIds),
  }))
}

export function renderSevenChoicesGroup({ group, title, paperAsset, analysis, answers, figures, openingHeadings }) {
  const groupAnalysis = analysis?.groups?.[group.groupId] || {}
  const optionByLabel = new Map(array(group.optionBank).map((option) => [option?.label, option?.text]))
  const restore = blankAnswers(group, paperAsset)
  const extraOptions = groupAnalysis.extraOptions && typeof groupAnalysis.extraOptions === 'object' ? groupAnalysis.extraOptions : {}
  const questions = array(group.questionIds).map((questionId) => {
    const question = questionData(paperAsset, questionId)
    const answer = answerData(paperAsset, questionId)?.answer
    const entry = analysis?.questions?.[questionId]
    if (!question || !answer || !entry) return ''
    const optionText = nonEmptyString(optionByLabel.get(answer))
    const chain = renderContextChain(entry, optionText, group, question.questionNo, restore)
    const lead = renderQuestionLead(renderQuestionHeader(question.questionNo, answer), chain)
    if (hasSevenChoicesTeachingLines(entry)) {
      const extras = Object.entries(extraOptions).filter(([, extra]) => extra?.target === Number(question.questionNo))
      return `<section class="question question--seven">
      ${lead}
      ${renderTeachingLines(entry)}
      ${extras.map(([label, extra]) => renderExtraAtBlank(label, extra, optionByLabel.get(label))).join('')}
    </section>`
    }
    const distractors = array(entry.keyDistractors).filter((item) => nonEmptyString(item?.reason))
    return `<section class="question question--seven">
      ${lead}
      ${entry.optionFit?.fitSummary ? `<p class="analysis-prose">${escapeHtml(entry.optionFit.fitSummary)}</p>` : ''}
      ${distractors.length ? `<div class="distractor">${distractors.map((item) => `<p><b>${escapeHtml(item.optionLabel)} 项</b>错在：${escapeHtml(item.reason)}</p>`).join('')}</div>` : ''}
    </section>`
  }).join('')
  return `<section class="analysis-group analysis-group--seven">
    ${renderHeadingLead(openingHeadings + renderGroupHeading(title || group.title || '七选五', answers), renderOverview(groupAnalysis.overview))}
    ${renderDiscourseStructure(groupAnalysis.discourseStructure, sevenDiscourseRows(groupAnalysis.discourseStructure, group, paperAsset), groupAnalysis.overview)}${renderFullTranslation(groupAnalysis, paperAsset, { clues: false })}
    ${questions}
    ${renderUnaimedExtras(extraOptions, optionByLabel)}
    ${renderSelectedLongSentences(groupAnalysis.selectedLongSentences, paperAsset)}
  </section>`
}
