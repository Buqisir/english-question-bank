// 草稿卷内容块（draft_paper_blocks）的打印排版：只接草稿卷这一条路（print-renderer 的 content_block 块、答案 PDF）。
// 第一种是「单句语法填空」（语法单空题库入口一；规划线程 12-10 定导出四条）：
// - 块自成一部分，部分标题跟草稿卷的部分标题走同一条路（section_header），标题下印一行作答说明；
// - 题号接全卷连续编号，下线的题跳过、不占号；
// - 块里有几个考点：只有一个 → 不印考点小标题（考点名跟在部分标题后）；多个且 showFacetHeadings → 按考点分组印小标题，
//   关掉 → 照老师勾的顺序、不分组；
// - 学生卷 answersAtEnd：全卷最后另起一页印答案页；每道：答案（多个可接受答案用「/」连）、思考点、一行小字「考点 · 路线 · 出处」；
// - 教师卷：每道题下面直接给答案和思考点；答案 PDF：按题号插在对应位置。
// 空的画法直接用卷面语法填空的 .print-blank-unit[data-canonical-grammar-fill-unit] / .print-blank / .print-blank-hint。

import { grammarAnswerFacetLabel, grammarAnswerRouteLabel, grammarFacetLabel } from '../../shared/grammar-single-blank/labels.mjs'
import { grammarSourceLine } from '../../shared/grammar-single-blank/sourceLine.mjs'
import { UNIT_PRACTICE_ANSWER_CSS, UNIT_PRACTICE_PRINT_CSS, renderUnitPracticeQuestions, unitPracticeHeadingText } from './unitPracticePrint.mjs'
import { UNIT_PRACTICE_KIND } from '../unit-pack/practice.mjs'

export const GRAMMAR_BLOCK_KIND = 'grammar-single-blank'
export const GRAMMAR_BLOCK_TITLE = '单句语法填空'
export const GRAMMAR_BLOCK_DIRECTION = '阅读下列句子，在空白处填入 1 个适当的单词或括号内单词的正确形式。'
// 带上文的题不拆页；但比半页还长的照常断开（不然整块推到下一页留大片空白）。
// 实测（12-10，rig 35 套真卷 341 道）：最长的带上文题 354 字符，卷面高 27.5mm（版心 252mm 的 11%），约 0.077mm/字符，
// 半页 126mm ≈ 1600 字符；取 1500 留余量。现有题没有一道到界，界只防以后的长上文。
const KEEP_TOGETHER_MAX_CHARS = 1500

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 块里实际要印的题：displayOrder 后的顺序；facetHeadings 表示要不要印考点小标题。 */
export function grammarBlockLayout(block) {
  const items = block.items
  const facetKeys = [...new Set(items.map(item => item.facetKey))]
  const multiFacet = facetKeys.length > 1
  const facetHeadings = multiFacet && block.payload?.showFacetHeadings !== false
  // 分组时按考点第一次出现的先后排，组内保持老师勾的顺序；不分组就是勾的顺序。
  const ordered = facetHeadings
    ? facetKeys.flatMap(facetKey => items.filter(item => item.facetKey === facetKey))
    : items
  return { ordered, facetKeys, facetHeadings, singleFacet: facetKeys.length === 1 ? facetKeys[0] : null }
}

/** 部分标题后面的名字（按块的种类）。 */
export function contentBlockHeadingText(block) {
  return block.kind === UNIT_PRACTICE_KIND ? unitPracticeHeadingText(block) : grammarBlockHeadingText(block)
}

/** 部分标题后面的名字：只有一个考点时带上考点名。 */
export function grammarBlockHeadingText(block) {
  const { singleFacet } = grammarBlockLayout(block)
  return singleFacet ? `${GRAMMAR_BLOCK_TITLE} · ${grammarFacetLabel(singleFacet)}` : GRAMMAR_BLOCK_TITLE
}

function blankHtml(number, hint) {
  const hintHtml = hint
    ? `<span class="print-blank-hint" data-canonical-grammar-fill-rhythm-role="prompt_text">(${escapeHtml(hint)})</span>`
    : ''
  return `<span class="print-blank-unit" data-canonical-grammar-fill-unit=""${hint ? '' : ' data-blank-hint="absent"'}>`
    + `<span class="print-blank print-blank--short"><span class="print-blank-num">${number}</span></span>${hintHtml}</span>`
}

// 句子里的中文注释「(传奇的)」「（修复）」：整段不换行（卷面不两端对齐，和真卷语法填空一样左对齐）。
const GLOSS = /[（(][^（）()]*[\u3400-\u9fff][^（）()]*[）)]/gu

function textHtml(text) {
  const value = String(text ?? '')
  let html = ''
  let last = 0
  for (const match of value.matchAll(GLOSS)) {
    html += escapeHtml(value.slice(last, match.index)) + `<span class="content-block-gloss">${escapeHtml(match[0])}</span>`
    last = match.index + match[0].length
  }
  return html + escapeHtml(value.slice(last))
}

/** 题面：before + 空 + (提示词) + after；跨段处是 \n，分成几段，题号印在第一段前。 */
function stemHtml(stem, number) {
  const beforeParts = String(stem?.before ?? '').split('\n')
  const afterParts = String(stem?.after ?? '').split('\n')
  const paragraphs = [
    ...beforeParts.slice(0, -1).map(textHtml),
    `${textHtml(beforeParts.at(-1))}${blankHtml(number, stem?.hint)}${textHtml(afterParts[0])}`,
    ...afterParts.slice(1).map(textHtml),
  ]
  return paragraphs.map((html, index) => index === 0
    ? `<p class="content-block-stem"><span class="qnum">${number}.</span> ${html}</p>`
    : `<p class="content-block-stem content-block-stem--more">${html}</p>`).join('')
}

function stemLength(stem) {
  return String(stem?.before ?? '').length + String(stem?.after ?? '').length
}

/** 出处一行（和找题页同一个函数）。 */
export function grammarItemSourceLine(item) {
  return grammarSourceLine(Array.isArray(item.sources) ? item.sources : [])
}

function answerText(item) {
  const answers = Array.isArray(item.answers) ? item.answers.filter(Boolean) : []
  return answers.length ? answers.join(' / ') : '待补'
}

/** 答案下那行小字：考点 · 路线 · 出处。 */
export function grammarAnswerMeta(item) {
  return [grammarAnswerFacetLabel(item.facetKey, item.answers), grammarAnswerRouteLabel(item.facetKey, item.route, item.answers), grammarItemSourceLine(item)]
    .filter(Boolean).join(' · ')
}

function answerEntryHtml(entry) {
  if (entry.html) return entry.html
  const { number, item } = entry
  return `<li class="content-block-answer" value="${number}"><span class="content-block-answer-no">${number}.</span> `
    + `<strong class="content-block-answer-value" lang="en">${escapeHtml(answerText(item))}</strong>`
    + (item.reason ? `<span class="content-block-answer-reason">${escapeHtml(item.reason)}</span>` : '')
    + `<span class="content-block-answer-meta">${escapeHtml(grammarAnswerMeta(item))}</span></li>`
}

/**
 * 题面这一块：一个 <section class="question-group">（class 必须正好是这个：分页 DOM 契约按它数题组、按顺序贴 data-group-id）。
 * 返回 html、下一道题号、答案条目（学生卷答案页 / 答案 PDF 用）。
 */
export function renderContentBlockQuestions(block, { startNumber, teacher = false }) {
  if (block.kind === UNIT_PRACTICE_KIND) return renderUnitPracticeQuestions(block, { startNumber, teacher })
  if (block.kind !== GRAMMAR_BLOCK_KIND) return { html: '', nextNumber: startNumber, answers: [] }
  const { ordered, facetHeadings } = grammarBlockLayout(block)
  let number = startNumber
  let currentFacet = null
  const answers = []
  let body = `<p class="content-block-direction">${escapeHtml(GRAMMAR_BLOCK_DIRECTION)}</p>`
  for (const item of ordered) {
    if (facetHeadings && item.facetKey !== currentFacet) {
      currentFacet = item.facetKey
      body += `<h3 class="content-block-facet">${escapeHtml(grammarFacetLabel(item.facetKey))}</h3>`
    }
    const keep = item.contextKind !== 'context' || stemLength(item.stem) <= KEEP_TOGETHER_MAX_CHARS
    body += `<div class="question content-block-item" data-content-block-item="${escapeHtml(item.itemId)}"`
      + ` data-context-kind="${item.contextKind === 'context' ? 'context' : 'single'}"${keep ? ' data-keep-together=""' : ''}>`
      + stemHtml(item.stem, number)
    if (teacher) {
      body += `<div class="answer"><p><strong>【答案】</strong>${escapeHtml(answerText(item))}</p></div>`
      if (item.reason) body += `<p class="explanation"><strong>【解析】</strong>${escapeHtml(item.reason)}</p>`
    }
    body += '</div>'
    answers.push({ number, item })
    number += 1
  }
  const html = `<section class="question-group" data-content-block-kind="${escapeHtml(block.kind)}"`
    + ` data-content-block-id="${escapeHtml(block.blockId)}">${body}</section>`
  return { html, nextNumber: number, answers }
}

/** 学生卷最后的答案页（另起一页）：每块一小节，标题同卷面部分标题。 */
export function renderContentBlockAnswerPage(entries) {
  const withAnswers = entries.filter(entry => entry.answers.length)
  if (!withAnswers.length) return ''
  // 只有单元练习（没有思考点）时标题就叫「答案」。
  const title = withAnswers.every(entry => entry.kind === UNIT_PRACTICE_KIND) ? '答案' : '答案与思考点'
  return '<div class="page-break"></div><section class="content-block-answers" data-content-block-answers="">'
    + `<h2 class="section-header section-header--part content-block-answers-title">${title}</h2>`
    + withAnswers.map(entry => `<div class="content-block-answers-part" data-content-block-id="${escapeHtml(entry.blockId)}"`
      + `${entry.kind === UNIT_PRACTICE_KIND ? ' data-unit-practice-answers=""' : ''}>`
      + (withAnswers.length > 1 || entry.heading ? `<h3 class="content-block-facet">${escapeHtml(entry.heading || entry.headingText || GRAMMAR_BLOCK_TITLE)}</h3>` : '')
      + `<ol class="content-block-answer-list">${entry.answers.map(answerEntryHtml).join('')}</ol></div>`).join('')
    + '</section>'
}

/** 答案 PDF 里这一块的一节（按题号插在对应位置）；label 是「第N题组」那样的前缀。 */
export function renderContentBlockAnswerSection(block, { startNumber, label }) {
  const { answers, nextNumber } = renderContentBlockQuestions(block, { startNumber })
  if (!answers.length) return { html: '', nextNumber }
  const html = `<section data-answer-section="content-block" data-group-id="block:${escapeHtml(block.blockId)}"`
    + `${block.kind === UNIT_PRACTICE_KIND ? ' data-unit-practice-answers=""' : ''}>`
    + `<h2>${escapeHtml(label)}　${escapeHtml(contentBlockHeadingText(block))}</h2>`
    + `<ol class="content-block-answer-list">${answers.map(answerEntryHtml).join('')}</ol></section>`
  return { html, nextNumber }
}

/** 卷面 CSS（只在有内容块时由 print-renderer 加进去）。 */
export const CONTENT_BLOCK_PRINT_CSS = `
.content-block-direction { margin: 0 0 0.3em; text-indent: 2em; }
.content-block-facet { font-size: inherit; line-height: inherit; font-weight: 700; margin: 0.6em 0 0.2em; break-after: avoid; page-break-after: avoid; }
.content-block-item { margin: 0 0 0.35em; }
.content-block-item[data-keep-together] { break-inside: avoid; page-break-inside: avoid; }
.content-block-stem { margin: 0; }
.content-block-gloss { white-space: nowrap; }
.content-block-stem--more { text-indent: 1.6em; }
.content-block-item[data-context-kind="context"] .content-block-stem--more { text-indent: 0; padding-left: 1.6em; }
.content-block-answers-title { margin-top: 0; }
.content-block-answer-list { list-style: none; margin: 0; padding: 0; }
.content-block-answer { margin: 0 0 0.45em; break-inside: avoid; page-break-inside: avoid; }
.content-block-answer-reason { display: block; padding-left: 1.6em; }
.content-block-answer-meta { display: block; padding-left: 1.6em; font-size: 0.86em; color: #555; }
${UNIT_PRACTICE_PRINT_CSS}${UNIT_PRACTICE_ANSWER_CSS}`

/** 答案 PDF 的 CSS（答案 PDF 是另一套文档，正文 12pt）。 */
export const CONTENT_BLOCK_ANSWER_CSS = `
.content-block-answer-list{list-style:none;margin:0;padding:0}
.content-block-answer{margin:0 0 6pt;break-inside:avoid;page-break-inside:avoid}
.content-block-answer-reason{display:block;padding-left:1.6em}
.content-block-answer-meta{display:block;padding-left:1.6em;font-size:10pt;line-height:15pt;color:#555}
${UNIT_PRACTICE_ANSWER_CSS}`
