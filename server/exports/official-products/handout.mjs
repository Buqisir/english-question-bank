// 獭石讲义 专题讲义：一份配方，两个开关（老师版 / 学生版、大字版），六段固定骨架：
// 考什么、怎么想、真题例证、当堂练、易错辨析、课后练与答案页。题目全部取自题库
// 真题和导题时存下的语法填空分析，讲义只重新编排，考点名由 grammarTopic 拼出。
import { renderQuestionHeader } from '../companion-analysis/blocks.mjs'
import { escapeHtml as escapeRaw } from '../companion-analysis/text.mjs'
import { handoutStyles } from './styles.mjs'

// 中文引号照解析 PDF 的印法统一成“”，分析数据里的「」在印出前换掉。
const escapeHtml = (value) => escapeRaw(String(value ?? '').replaceAll('「', '“').replaceAll('」', '”'))

const FORM_ORDER = [
  ['to do', (a) => /^to\s/iu.test(a) && !/^to be\s/iu.test(a)],
  ['to be done', (a) => /^to be\s/iu.test(a)],
  ['doing', (a) => /ing$/iu.test(a) && !/^(being|having)\s/iu.test(a)],
  ['being done', (a) => /^being\s/iu.test(a)],
  ['having done', (a) => /^having\s/iu.test(a)],
  ['done', () => true],
]
const ROLE = { adverbial: '状语', attributive: '定语', object: '宾语', subject: '主语', 'object-complement': '宾补', 'subject-complement': '主补', predicative: '表语' }

function sectionHead(no, name, minutes) {
  return `<h2 class="section-head"><span class="section-no">${no}</span>${escapeHtml(name)}${minutes ? `<span class="section-time">${minutes} 分钟</span>` : ''}</h2>`
}

function section(no, name, minutes, lede, rows, extraClass = '') {
  const [first = '', ...rest] = rows
  return `<section class="handout-section${extraClass}"><div class="section-open">${sectionHead(no, name, minutes)}${lede ? `<p class="section-lede">${escapeHtml(lede)}</p>` : ''}${first}</div>${rest.join('')}</section>`
}

function row(main, side, teacher) {
  const note = teacher && side
    ? `<aside class="side-note">${side}</aside>`
    : `<aside class="side-note side-note--empty"><span class="side-label">${teacher ? '' : '笔记'}</span></aside>`
  return `<div class="handout-row"><div class="handout-main">${main}</div>${note}</div>`
}

function topicCard(stats) {
  const forms = FORM_ORDER.map(([name]) => [name, 0])
  for (const blank of stats.blanks) {
    const index = FORM_ORDER.findIndex(([, test]) => test(String(blank.answer).trim()))
    forms[index][1] += 1
  }
  const max = Math.max(...forms.map(([, n]) => n))
  const roles = {}
  for (const blank of stats.blanks) roles[blank.role] = (roles[blank.role] || 0) + 1
  const topRoles = Object.entries(roles).sort((a, b) => b[1] - a[1]).slice(0, 3)
  const perPaper = (stats.blanks.length / stats.paperCount).toFixed(1)
  return {
    html: `<div class="topic-card">
      <div class="topic-figures">
        <div class="topic-figure"><span class="topic-figure-value">${stats.papersWith}/${stats.paperCount}</span><span class="topic-figure-label">套卷考到</span></div>
        <div class="topic-figure"><span class="topic-figure-value">${stats.blanks.length}</span><span class="topic-figure-label">个空</span></div>
        <div class="topic-figure"><span class="topic-figure-value">${perPaper}</span><span class="topic-figure-label">每套平均空数</span></div>
      </div>
      <div class="topic-forms">${forms.filter(([, n]) => n).map(([name, n]) => `<span class="topic-form" lang="en">${name}</span><span class="topic-form-bar" style="width:${Math.round(n / max * 100)}%"></span><span>${n}</span>`).join('')}</div>
      <p class="topic-scope">最常作${topRoles.map(([role, n]) => `${ROLE[role] || role}（${n} 空）`).join('、')}。统计范围：题库测试样卷 ${stats.paperCount} 套（2020–2026 全国卷和浙江卷），由题库现算。</p>
    </div>`,
    forms, roles,
  }
}

export function renderHandoutHtml({ recipe, bank, stats, edition, large = false, fontBase }) {
  const teacher = edition === 'teacher'
  const editionName = teacher ? '老师版' : '学生版'
  const item = (ref) => bank.item(ref.paper, ref.no)
  const card = topicCard(stats)
  let practiceNo = 0

  const thinkSection = recipe.think.steps.map((step, index) => {
    const it = item(step.example)
    return row(`<ol class="steps"><li class="step"><span class="step-no">${index + 1}</span><div><p class="step-text">${escapeHtml(step.text)}</p>
      <p class="step-example" lang="en">${bank.sentenceHtml(it, { mode: 'filled' })}<span class="practice-source">${escapeHtml(it.source)}</span></p></div></li></ol>`,
    `<span class="side-label">这一步看什么</span>${escapeHtml(step.why)}`, teacher)
  })

  const exampleSection = recipe.examples.items.map((ref, index) => {
    const it = item(ref)
    // 题号块用讲义自己的编号，原卷题号只留在出处行。
    const head = renderQuestionHeader(`例 ${index + 1}`, it.answer, it.hint ? `提示词 ${it.hint}` : '')
    return row(`<div class="question question--grammar"><div class="question-lead">${head}
      ${it.topic ? `<p class="grammar-topic"><span class="inline-label">考点</span>${escapeHtml(it.topic)}</p>` : ''}
      <p class="question-stem question-stem--en" lang="en">${bank.sentenceHtml(it, { mode: 'filled' })}</p>
      <p class="analysis-prose">${escapeHtml(it.entry.reason)}</p><span class="practice-source">${escapeHtml(it.source)}</span></div></div>`,
    `<span class="side-label">讲法</span>${escapeHtml(ref.teacher)}`, teacher)
  })

  const practiceItem = (ref) => {
    const it = item(ref)
    practiceNo += 1
    return { it, no: practiceNo, html: row(`<ol class="practice"><li class="practice-item"><span class="practice-no">${practiceNo}</span><p lang="en">${bank.sentenceHtml(it, { mode: 'blank' })}<span class="practice-source">${escapeHtml(it.source)}</span></p></li></ol>`,
      `<span class="side-answer" lang="en">${escapeHtml(it.answer)}</span>${escapeHtml(it.entry.teachingNote || '')}`, teacher) }
  }
  const practice = recipe.practice.items.map(practiceItem)
  const homework = recipe.homework.items.map(practiceItem)

  const contrastSection = recipe.contrasts.pairs.map((pair, index) => {
    const a = item(pair.a)
    const b = item(pair.b)
    return row(`<div class="contrast"><div class="contrast-pair">
      <p class="contrast-line" lang="en"><span class="practice-no">${'ABC'[index]}1</span><span>${bank.sentenceHtml(a, { mode: 'filled' })}<span class="practice-source">${escapeHtml(a.source)}</span></span></p>
      <p class="contrast-line" lang="en"><span class="practice-no">${'ABC'[index]}2</span><span>${bank.sentenceHtml(b, { mode: 'filled' })}<span class="practice-source">${escapeHtml(b.source)}</span></span></p>
      <p class="contrast-point">${escapeHtml(pair.point)}</p></div></div>`,
    `<span class="side-label">课上怎么用</span>先遮住答案，让学生说两句的区别，再翻开对。`, teacher)
  })

  const answers = [...practice, ...homework].map(({ it, no }) => `<div class="answer-item"><span class="question-number">${no}</span><div>
    <span class="question-answer" lang="en">${escapeHtml(it.answer)}</span>${it.topic ? `<span class="grammar-topic">${escapeHtml(it.topic)}</span>` : ''}
    <p class="analysis-prose">${escapeHtml(it.entry.reason)}</p></div></div>`).join('')

  const sources = [...new Set([
    ...recipe.think.steps.map((s) => s.example), ...recipe.examples.items, ...recipe.practice.items,
    ...recipe.contrasts.pairs.flatMap((p) => [p.a, p.b]), ...recipe.homework.items,
  ].map((ref) => item(ref).label))].sort()

  const minutesTotal = 2 + recipe.think.minutes + recipe.examples.minutes + recipe.practice.minutes + recipe.contrasts.minutes
  const title = `${recipe.product} ${recipe.series}`
  return `<!DOCTYPE html>
<html lang="zh-CN" class="${large ? 'handout--large' : ''}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(`${recipe.title} ${editionName}`)}</title>
<style>${handoutStyles({ fontBase, runningLeft: title, runningRight: `${recipe.title.replace(' · ', ' ')}  ${editionName}` })}</style>
</head>
<body>
<article class="handout handout--${edition}">
  <header class="frontmatter">
    <p class="house-mark">${escapeHtml(title)}</p>
    <h1>${escapeHtml(recipe.title)}</h1>
    <p class="handout-meta">${editionName}${large ? '（大字版）' : ''}　建议用时 ${minutesTotal} 分钟，另有课后练　${escapeHtml(recipe.edition)}</p>
    <div class="title-rule"></div>
  </header>

  ${section(1, '考什么', 2, '', [row(card.html, `<span class="side-label">开场一句</span>非谓语几乎每套卷都考。先看数字，再说今天只练四步。`, teacher)])}
  ${section(2, '怎么想', recipe.think.minutes, '', thinkSection)}
  ${section(3, '真题例证', recipe.examples.minutes, '每题按四步走一遍：谓语、逻辑主语、时间意图、位置搭配。淡绿底是判断用到的词。', exampleSection)}
  ${section(4, '当堂练', recipe.practice.minutes, '用所给词的正确形式填空。每题先写出你用了哪一步。', practice.map((p) => p.html))}
  ${section(5, '易错辨析', recipe.contrasts.minutes, '', contrastSection)}
  ${section(6, '课后练', 0, '课后 10 分钟。答案在最后一页，老师可以不印。', homework.map((p) => p.html))}

  <section class="handout-section answer-page">${sectionHead('', '答案与解析', 0)}
    <div class="answer-list">${answers}</div>
    <p class="colophon">${escapeHtml(recipe.product)}　${escapeHtml(recipe.series)}　${escapeHtml(recipe.title)}　${escapeHtml(recipe.edition)}（${escapeHtml(recipe.colophon.review)}）<br>真题出处：${sources.map(escapeHtml).join('、')}<br>${escapeHtml(recipe.colophon.errata)}。${escapeHtml(recipe.colophon.rights)}</p>
  </section>
</article>
</body>
</html>`
}
