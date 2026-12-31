// 单元包一键出纸（BUB-386）的打印排版：草稿卷内容块 kind = unit-pack-practice。走 contentBlockPrint 的同一条路，
// 不另做版式（规格：走现有草稿卷和打印）。Fable 验收 12-10 定的写法：
// - 三种练法各成一小节（小标题 + 一行作答说明），题号接全卷连续编号；
//   原句挖空：句中空、空前印首字母；给原形填形式：空后半角括号印原形（同卷面语法填空的空）；
//   给中文写英文：上一行整句中文，下一行英文句、目标词挖空给首字母。
// - 加注（超进度词）用高考卷面写法：词后空一格加半角括号，如 anxiety (焦虑)；
// - 改编句句末印「（改编）」，答案页印原出处；模拟卷来源照实印卷名；
// - 包重建后取不到的题跳过、题号重排，块顶印一行「有 N 题因题库更新已移除」，不悄悄少题；
// - 学生卷答案另起一页（答案页公共部分在 contentBlockPrint），教师卷每题下面直接给答案。

export const UNIT_PRACTICE_BLOCK_TITLE = '单元词汇练习'

export const UNIT_PRACTICE_SECTIONS = [
  { type: 'blank', title: '原句挖空', direction: '根据句意和首字母提示，在空白处填入本单元所学单词的正确形式。' },
  { type: 'form', title: '用所给词的正确形式填空', direction: '用括号内所给单词的正确形式填空。' },
  { type: 'zh', title: '根据中文写英文', direction: '根据中文意思，在空白处填入一个适当的单词（首字母已给出）。' },
]

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 块标题：单元名跟在后面（必修第一册 Unit 1）。 */
export function unitPracticeHeadingText(block) {
  const unit = block.unit
  const name = unit?.book && unit?.unit ? `${unit.book} ${unit.unit}` : ''
  return name ? `${UNIT_PRACTICE_BLOCK_TITLE} · ${name}` : UNIT_PRACTICE_BLOCK_TITLE
}

// 空里放一个不占字的题号位（同卷面的 .print-blank-num），空才有高度、下划线才画得出来。
const EMPTY_BLANK = '<span class="print-blank print-blank--short"><span class="print-blank-num">&#8203;</span></span>'

function blankHtml(item) {
  if (item.type === 'form') {
    return `<span class="print-blank-unit" data-canonical-grammar-fill-unit="">${EMPTY_BLANK}`
      + `<span class="print-blank-hint">(${escapeHtml(item.base)})</span></span>`
  }
  const letters = Array.isArray(item.firstLetters) && item.firstLetters.length ? item.firstLetters : [item.firstLetter]
  return letters.map(letter => `<span class="print-blank-unit unit-practice-blank"><span class="unit-practice-first-letter" lang="en">${escapeHtml(letter)}</span>`
    + `${EMPTY_BLANK}</span>`).join(' ')
}

/** 英文句：目标词换成空，加注的词后面印「 (中文)」；偏移是句内 code point。 */
export function unitPracticeSentenceHtml(item, { answer = false } = {}) {
  const chars = Array.from(item.text)
  const noteAt = new Map(item.notes.map(note => [note.end, note]))
  let html = ''
  let index = 0
  let pending = ''
  const flush = () => { html += escapeHtml(pending); pending = '' }
  while (index < chars.length) {
    if (index === item.target.start) {
      flush()
      html += answer ? `<strong lang="en">${escapeHtml(item.answer)}</strong>` : blankHtml(item)
      index = item.target.end
      continue
    }
    pending += chars[index]
    index += 1
    const note = noteAt.get(index)
    if (note) {
      flush()
      html += `<span class="content-block-gloss"> (${escapeHtml(note.glossZh)})</span>`
    }
  }
  flush()
  if (item.adapted) html += '<span class="unit-practice-adapted">（改编）</span>'
  return html
}

function itemHtml(item, number, teacher) {
  let html = `<div class="question content-block-item unit-practice-item" data-content-block-item="${escapeHtml(item.itemId)}"`
    + ` data-unit-practice-type="${escapeHtml(item.type)}" data-keep-together="">`
  if (item.type === 'zh') {
    html += `<p class="content-block-stem unit-practice-zh"><span class="qnum">${number}.</span> ${escapeHtml(item.zh)}</p>`
      + `<p class="content-block-stem content-block-stem--more unit-practice-en" lang="en">${unitPracticeSentenceHtml(item)}</p>`
  } else {
    html += `<p class="content-block-stem"><span class="qnum">${number}.</span> ${unitPracticeSentenceHtml(item)}</p>`
  }
  if (teacher) {
    html += `<div class="answer"><p><strong>【答案】</strong>${escapeHtml(item.answer)}</p></div>`
      + `<p class="explanation unit-practice-source">${escapeHtml(unitPracticeSourceLine(item))}</p>`
  }
  return `${html}</div>`
}

/** 答案下的小字：出处（改编的印「改编自 原出处」）。 */
export function unitPracticeSourceLine(item) {
  const title = item.sourceTitle || ''
  if (!title) return item.adapted ? '改编' : ''
  return item.adapted ? `改编自 ${title}` : title
}

/** 题面这一块；返回同 renderContentBlockQuestions 的形状。answers 里每条带 html（答案页直接用）。 */
export function renderUnitPracticeQuestions(block, { startNumber, teacher = false }) {
  let number = startNumber
  const answers = []
  let body = ''
  if (block.offlineCount > 0) {
    body += `<p class="unit-practice-removed">有 ${block.offlineCount} 题因题库更新已移除。</p>`
  }
  const present = UNIT_PRACTICE_SECTIONS.filter(section => block.items.some(item => item.type === section.type))
  const showTitles = present.length > 1
  for (const section of present) {
    // 小标题和作答说明印在同一行（省两行，16 道正好一页 A4）。
    body += `<p class="content-block-direction unit-practice-direction">${showTitles
      ? `<strong class="unit-practice-section">${escapeHtml(section.title)}</strong>　` : ''}${escapeHtml(section.direction)}</p>`
    for (const item of block.items.filter(entry => entry.type === section.type)) {
      body += itemHtml(item, number, teacher)
      answers.push({ number, item, html: unitPracticeAnswerEntryHtml(number, item) })
      number += 1
    }
  }
  const html = `<section class="question-group" data-content-block-kind="${escapeHtml(block.kind)}"`
    + ` data-content-block-id="${escapeHtml(block.blockId)}">${body}</section>`
  return { html, nextNumber: number, answers }
}

export function unitPracticeAnswerEntryHtml(number, item) {
  const meta = unitPracticeSourceLine(item)
  return `<li class="content-block-answer" value="${number}"><span class="content-block-answer-no">${number}.</span> `
    + `<strong class="content-block-answer-value" lang="en">${escapeHtml(item.answer)}</strong>`
    + (meta ? `<span class="content-block-answer-meta">${escapeHtml(meta)}</span>` : '')
    + '</li>'
}

export const UNIT_PRACTICE_PRINT_CSS = `
.unit-practice-removed { margin: 0 0 0.3em; font-size: 0.86em; color: #555; }
.unit-practice-blank { white-space: nowrap; }
.unit-practice-first-letter { margin-left: 0.15em; }
/* 空后直接跟标点：去掉卷面空的右外边距（后面有词时句子里本来就有空格）。 */
.unit-practice-blank > .print-blank { margin-right: 0; }
.unit-practice-blank > .print-blank { margin-left: 0; }
.unit-practice-adapted { white-space: nowrap; font-size: 0.86em; }
.content-block-item.unit-practice-item { margin-bottom: 0.15em; }
.unit-practice-item[data-unit-practice-type="zh"] .unit-practice-en { text-indent: 0; padding-left: 1.6em; }
.unit-practice-source { font-size: 0.86em; color: #555; }
.unit-practice-direction { text-indent: 0; margin-top: 0.5em; break-after: avoid; page-break-after: avoid; }
.unit-practice-direction:first-child { margin-top: 0; }
`

/** 答案页 / 答案 PDF：单元练习的答案短，一题一行、两栏排（教材练习册答案页的排法）。 */
export const UNIT_PRACTICE_ANSWER_CSS = `
[data-unit-practice-answers] .content-block-answer-list { columns: 2; column-gap: 2em; }
[data-unit-practice-answers] .content-block-answer { margin: 0 0 0.25em; }
[data-unit-practice-answers] .content-block-answer-meta { display: inline; padding-left: 0.6em; }
`
