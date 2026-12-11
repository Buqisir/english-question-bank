// 獭石讲义 v1：按《獭石讲义版式规格 v1》（规划线程 12-11，https://claude.ai/artifact/4nw9Qbumk3LLJabZ7Ft5gR）排。
// A4 版心 170 × 250.3 mm，12 栏（栏 10.5、栏距 4），块宽只许 54/83/112/170 mm，竖向尺寸都是 2.75pt（「格」）的整数倍。
// 一页一种模板：首页、例题页、讲解页（加练习）、练习页、答案页；学生版 4 页正文加 1 页答案，老师版页数相同。
// 一份配方两个开关：老师版印讲法、答法和答案，学生版留书写线，答案只在答案页。
// 每个块的根元素带 data-block（块名），有字数、行数上限的元素带 data-limit-chars / data-limit-lines，
// 检查脚本（scripts/official-products/build-handout-v1.mjs）按它们核规格。
import { escapeHtml as escapeRaw } from '../companion-analysis/text.mjs'
import { handoutV1Styles } from './handout-v1-styles.mjs'

const escapeHtml = (value) => escapeRaw(String(value ?? '').replaceAll('「', '“').replaceAll('」', '”'))

const FORM_ORDER = [
  ['to do', (a) => /^to\s/iu.test(a) && !/^to be\s/iu.test(a)],
  ['to be done', (a) => /^to be\s/iu.test(a)],
  ['doing', (a) => /ing$/iu.test(a) && !/^(being|having)\s/iu.test(a)],
  ['being done', (a) => /^being\s/iu.test(a)],
  ['having done', (a) => /^having\s/iu.test(a)],
  ['done', () => true],
]

const lim = (chars, lines) => `${chars ? ` data-limit-chars="${chars}"` : ''}${lines ? ` data-limit-lines="${lines}"` : ''}`
const tag = (text) => `<div class="hv-tag-row"><span class="hv-tag" data-label${lim(10)}>${escapeHtml(text)}</span></div>`
const lines = (n) => `<div class="hv-lines">${'<span class="hv-line"></span>'.repeat(n)}</div>`

function head(no, name, minutes, top = false) {
  return `<div class="hv-row hv-row--12"><h2 class="hv-head${top ? ' hv-head--top' : ''}" data-block="段标题"><span class="hv-no" data-label>${no}</span><span${lim(6, 1)}>${escapeHtml(name)}</span>${minutes ? `<span class="hv-time">约 ${minutes} 分钟</span>` : ''}</h2></div>`
}

const row84 = (main, side = '') => `<div class="hv-row hv-row--8-4"><div class="hv-cell">${main}</div><div class="hv-cell hv-side">${side}</div></div>`
const note = (kind, text, label = kind === 'caution' ? '记住' : '提示') => `<aside class="hv-note hv-note--${kind}" data-block="边注"><p class="hv-note-label" data-label>${escapeHtml(label)}</p><p class="hv-note-text"${lim(60, 4)}>${escapeHtml(text)}</p></aside>`

function topicCard(stats) {
  const forms = FORM_ORDER.map(([name]) => [name, 0])
  for (const blank of stats.blanks) forms[FORM_ORDER.findIndex(([, test]) => test(String(blank.answer).trim()))][1] += 1
  const top = forms.filter(([, n]) => n).sort((a, b) => b[1] - a[1]).slice(0, 3)
  const max = top[0][1]
  const perPaper = (stats.blanks.length / stats.paperCount).toFixed(1)
  const figure = (value, label) => `<div class="hv-figure"><span class="hv-figure-value">${value}</span><span class="hv-figure-label">${label}</span></div>`
  return `<section class="hv-topic" data-block="考点卡">
    <div class="hv-figures">${figure(`${stats.papersWith}/${stats.paperCount}`, '套卷考到')}${figure(stats.blanks.length, '个空')}${figure(perPaper, '每套平均空数')}</div>
    <div class="hv-forms">${top.map(([name, n]) => `<div class="hv-form"><span class="hv-form-name" lang="en">${name}</span><span class="hv-form-track"><span class="hv-form-bar" style="width:${Math.round(n / max * 100)}%"></span></span><span class="hv-form-count">${n}</span></div>`).join('')}
      <p class="hv-scope">最常考的三种形式　由题库测试样卷 ${stats.paperCount} 套现算</p></div>
  </section>`
}

// 时间轴图解（首页「考什么」右半）：谓语动作在中间，having done 在前，doing 同时，to do 在后，done 是被动或完成的状态。
// 图宽 83 mm，viewBox 按 CSS 像素取（83 mm = 313.7 px），图里 1 单位 = 1 px，字号写 pt 就是实际字号。
function timeline() {
  const W = 313.7, H = 118
  const x = (t) => 22 + t * (W - 44)
  const mark = (t, name, note) => `<text class="hv-dg-small" x="${x(t)}" y="16" text-anchor="middle">${note}</text><text class="hv-dg-text" x="${x(t)}" y="34" text-anchor="middle">${name}</text>`
  return `<figure class="hv-figure-diagram" data-block="图解"><svg viewBox="0 0 ${W} ${H}" class="hv-diagram" role="img" aria-label="四种非谓语和谓语动作的时间关系">
    <rect class="hv-dg-now" x="${x(0.38)}" y="56" width="${x(0.62) - x(0.38)}" height="22" rx="3"/>
    <line class="hv-dg-axis" x1="8" x2="${W - 8}" y1="67" y2="67"/>
    <polygon class="hv-dg-arrow" points="${W - 6},67 ${W - 14},62.5 ${W - 14},71.5"/>
    <text class="hv-dg-now-text" x="${x(0.5)}" y="96" text-anchor="middle">谓语动作</text>
    <line class="hv-dg-tick" x1="${x(0.1)}" x2="${x(0.1)}" y1="42" y2="67"/><circle class="hv-dg-dot" cx="${x(0.1)}" cy="67" r="3.5"/>${mark(0.1, 'having done', '先发生')}
    <rect class="hv-dg-span" x="${x(0.38)}" y="44" width="${x(0.62) - x(0.38)}" height="6" rx="2"/>${mark(0.5, 'doing', '同时、伴随')}
    <line class="hv-dg-tick" x1="${x(0.9)}" x2="${x(0.9)}" y1="42" y2="67"/><circle class="hv-dg-dot" cx="${x(0.9)}" cy="67" r="3.5"/>${mark(0.9, 'to do', '目的、将来')}
    <text class="hv-dg-small" x="${x(0.1)}" y="112" text-anchor="middle">早</text><text class="hv-dg-small" x="${x(0.9)}" y="112" text-anchor="middle">晚</text>
  </svg><figcaption class="hv-caption">图 1　四种形式和谓语动作的先后。done 不看先后，看主被动。</figcaption></figure>`
}

// 只在 **…** 里的字加粗（易错结论句只粗关键词）。
const boldMarks = (text) => escapeHtml(text).replace(/\*\*(.+?)\*\*/gu, '<b>$1</b>')
// 题面开头的列表圆点（原卷是条目列表）在讲义里不印。
const stripBullet = (html) => html.replace(/^((?:<[^>]+>)*)\s*•\s*/u, '$1')

export function renderHandoutV1Html({ recipe, bank, stats, edition, fontBase, sansBase }) {
  const teacher = edition === 'teacher'
  const editionName = teacher ? '老师版' : '学生版'
  const item = (ref) => bank.item(ref.paper, ref.no)
  const answerMark = (it) => (teacher ? `<span class="hv-inline-answer" data-answer>答案 <b lang="en">${escapeHtml(it.answer)}</b></span>` : '')
  // 出处是不可拆的整体：这一行放得下就接在题末，放不下整条落到下一行（.hv-source 不折行）。
  const source = (it) => `<span class="hv-source">${escapeHtml(it.source)}</span>`
  const qno = (text) => `<span class="hv-qno" data-label>${escapeHtml(text)}</span>`
  const terms = (list) => `<section class="hv-terms" data-block="本页术语"><p class="hv-terms-title">本页术语</p><div class="hv-terms-grid">${list.map((t) => `<p class="hv-term"${lim(0, 2)}><b>${escapeHtml(t.term)}</b> <span lang="en">${escapeHtml(t.en)}</span>　${escapeHtml(t.text)}</p>`).join('')}</div></section>`

  // ---- 第 1 页：首页，通栏不设侧栏。题名区 → 考什么（面板 + 图解，6+6）→ 开始前要会的（4+4+4）→ 怎么想（2×2 卡片面板）
  //      → 老师版讲法提示（4+4+4）→ 本页术语（2×2，沉底）----
  const before = `<section class="hv-quiz" data-block="快测"><p class="hv-quiz-title" data-label${lim(10)}>${escapeHtml(recipe.before.title)}</p>
    <ol class="hv-quiz-list">${recipe.before.items.map((q, i) => `<li class="hv-quiz-item"><p class="hv-quiz-q"${lim(0, 2)}><span class="hv-quiz-no">${i + 1}</span>${escapeHtml(q.q)}</p>${teacher ? `<p class="hv-quiz-a" data-answer${lim(0, 1)}>${escapeHtml(q.a)}</p>` : lines(1)}</li>`).join('')}</ol></section>`
  const stepCards = recipe.think.steps.map((step, index) => {
    const it = item(step.example)
    return `<li class="hv-card hv-step-card" data-step="${index + 1}"><p class="hv-step-head"><span class="hv-step-no" data-label>${index + 1}</span><span${lim(6, 1)}>${escapeHtml(step.name)}</span></p>
      <p class="hv-step-text"${lim(28, 1)}>${escapeHtml(step.text)}</p>
      <p class="hv-step-example" lang="en">${bank.sentenceHtml(it, { mode: 'filled' })} ${source(it)}</p></li>`
  })
  const stepsPanel = `<section class="hv-panel hv-panel--steps" data-block="面板"><p class="hv-panel-label" data-label${lim(10)}>四步判断</p><ol class="hv-cards hv-steps">${stepCards.join('')}</ol></section>`
  // 老师版讲法提示：一行三条，标签「讲步骤 n」和讲法同一行；老师版用这一行代替页底的本页术语（规划线程第二轮定）。
  const tips = recipe.think.steps.map((step, index) => (step.teacher ? `<aside class="hv-note hv-note--tip hv-note--inline" data-block="边注"><p class="hv-note-text"${lim(0, 2)}><b class="hv-note-label" data-label>讲步骤 ${index + 1}</b>　${escapeHtml(step.teacher)}</p></aside>` : '')).filter(Boolean)
  const front = `${tag(recipe.tag)}
    <header class="hv-title-area" data-block="题名区">
      <h1 class="hv-title"${lim(16, 1)}>${escapeHtml(recipe.title)}</h1>
      <p class="hv-lede"${lim(56, 2)}>${escapeHtml(recipe.lede)}</p>
      <p class="hv-info"${lim(0, 1)}>${escapeHtml(recipe.info)}　${editionName}</p>
      <div class="hv-title-rule"></div>
    </header>
    ${head(1, '考什么', 2, true)}
    <div class="hv-row hv-row--6-6 hv-row--stretch">${topicCard(stats)}${timeline()}</div>
    <div class="hv-row hv-row--12">${before}</div>
    ${head(2, '怎么想', recipe.think.minutes)}
    <div class="hv-row hv-row--12">${stepsPanel}</div>
    <div class="hv-spacer"></div>
    ${teacher && tips.length ? `<div class="hv-row hv-row--4-4-4 hv-row--tips">${tips.join('')}</div>` : `<div class="hv-row hv-row--12">${terms(recipe.terms1)}</div>`}`

  // ---- 第 2 页：例题页。通栏对照表，下面三道例题一行一道（6+6：左例题卡，右怎么答，等高）----
  const table = recipe.table
  const tableBlock = `<section class="hv-table" data-block="对照表"><p class="hv-table-title" data-label${lim(10)}>${escapeHtml(table.title)}</p>
    <table class="hv-table-grid${table.cols.length < 4 ? ' hv-table-grid--3' : ''}"><thead><tr>${table.cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead>
    <tbody>${table.rows.map((row) => `<tr><th scope="row" lang="en">${escapeHtml(row.form)}</th><td>${escapeHtml(row.means)}</td><td>${escapeHtml(row.where)}</td>${table.cols.length > 3 ? `<td><span class="hv-table-snippet" lang="en">${escapeHtml(row.snippet)}</span> ${source(item(row.ref))}</td>` : ''}</tr>`).join('')}</tbody></table></section>`
  const examples = recipe.examples.items.map((ref, index) => {
    const it = item(ref)
    const card = `<section class="hv-example" data-block="例题卡"><div class="hv-example-card">
      <p class="hv-example-head">${qno(`例 ${index + 1}`)}${it.hint ? `<span class="hv-example-hint">提示词 <span lang="en">${escapeHtml(it.hint)}</span></span>` : ''}</p>
      <p class="hv-example-stem" lang="en">${stripBullet(bank.sentenceHtml(it, { mode: teacher ? 'filled' : 'blank' }))} ${source(it)}</p></div></section>`
    const howto = teacher
      ? `<ol class="hv-howto" data-block="怎么答">${ref.howto.map((text, i) => `<li class="hv-howto-item"><p class="hv-howto-text"${lim(0, 2)}><b>步骤 ${i + 1}　${escapeHtml(recipe.think.steps[i].name)}</b>　${escapeHtml(text)}</p></li>`).join('')}</ol>`
      : `<ol class="hv-howto hv-howto--write" data-block="怎么答">${ref.howto.map((_, i) => `<li class="hv-howto-item"><b class="hv-howto-step">步骤 ${i + 1}　${escapeHtml(recipe.think.steps[i].name)}</b><span class="hv-line"></span></li>`).join('')}</ol>`
    return `<div class="hv-row hv-row--6-6 hv-row--example">${card}${howto}</div>`
  })
  const examplePage = `${head(3, '真题例证', recipe.examples.minutes, true)}
    <div class="hv-row hv-row--12">${tableBlock}</div>
    <p class="hv-section-lede"${lim(0, 1)}>${escapeHtml(recipe.examples.lede)}</p>
    ${examples.join('')}`

  // ---- 练习（当堂练、课后练），老师版题后直接印答案；页边条只和练习段等高 ----
  let practiceNo = 0
  const answers = []
  // 老师版当堂练题后印答案；课后练不印（答案页有），给第 4 页留地方。
  const practiceList = (items, inlineAnswers = true) => `<ol class="hv-practice" data-block="练习">${items.map((ref) => {
    const it = item(ref)
    practiceNo += 1
    answers.push({ no: String(practiceNo), answer: it.answer, reason: ref.reason, ref: `见第 1 页步骤 ${ref.step}` })
    return `<li class="hv-practice-item"><span class="hv-practice-no" data-label>${practiceNo}</span><p class="hv-practice-text" lang="en">${stripBullet(bank.sentenceHtml(it, { mode: 'blank' }))} ${source(it)}${inlineAnswers ? answerMark(it) : ''}</p></li>`
  }).join('')}</ol>`
  const practiceSection = (list, after = '') => `<div class="hv-row hv-row--12 hv-practice-section"><span class="hv-edge"></span>${list}${after}</div>`
  const scoreBar = (n) => `<p class="hv-score" data-block="得分条">得分 <span class="hv-fill"></span> / ${n}　用时 <span class="hv-fill"></span> 分钟</p>`

  const cautionGroups = recipe.contrasts.pairs.map((pair, index) => {
    const a = item(pair.a)
    const b = item(pair.b)
    const line = (it, label) => `<p class="hv-caution-line" lang="en"><b class="hv-caution-no">${label}</b>${bank.sentenceHtml(it, { mode: 'filled' })} ${source(it)}</p>`
    const main = `<section class="hv-caution" data-block="易错辨析"><p class="hv-caution-label" data-label>易错</p>
      ${line(a, `${'ABC'[index]}1`)}${line(b, `${'ABC'[index]}2`)}<p class="hv-caution-point">${boldMarks(pair.point)}</p></section>`
    const side = index < recipe.cautions.length ? note('caution', recipe.cautions[index].text) : terms(recipe.terms3)
    return row84(main, side)
  })
  const practicePage = `${head(4, '当堂练', recipe.practice.minutes, true)}
    ${recipe.practice.showLede ? `<p class="hv-section-lede"${lim(0, 1)}>${escapeHtml(recipe.practice.lede)}</p>` : ''}
    ${practiceSection(practiceList(recipe.practice.items), scoreBar(recipe.practice.items.length))}
    ${head(5, '易错辨析', recipe.contrasts.minutes)}
    ${cautionGroups.join('')}`

  // ---- 第 4 页：课后练 → 合上讲义写四步 + 我的错题（6+6）→ 得分条 → 自评条 → 版本行和二维码 ----
  const homework = practiceList(recipe.homework.items, false)
  const sources = [...new Set([
    ...recipe.think.steps.map((s) => s.example), ...recipe.examples.items, ...recipe.practice.items,
    ...recipe.contrasts.pairs.flatMap((p) => [p.a, p.b]), ...recipe.homework.items, ...recipe.table.rows.map((r) => r.ref),
  ].map((ref) => item(ref).label))]
  const recall = `<section class="hv-recall" data-block="回忆"><p class="hv-recall-title" data-label${lim(10)}>${escapeHtml(recipe.recall.title)}</p>
    <ol class="hv-recall-list">${recipe.think.steps.map((_, i) => `<li class="hv-recall-item"><span class="hv-recall-no">${i + 1}</span><span class="hv-line"></span></li>`).join('')}</ol></section>`
  const mistakes = `<section class="hv-recall hv-recall--mistakes" data-block="我的错题"><p class="hv-recall-title" data-label${lim(10)}>${escapeHtml(recipe.recall.mistakes.title)}</p>
    <div class="hv-mistakes-head">${recipe.recall.mistakes.cols.map((c) => `<span>${escapeHtml(c)}</span>`).join('')}</div>
    ${'<div class="hv-mistakes-row"><span class="hv-line"></span><span class="hv-line"></span></div>'.repeat(recipe.recall.mistakes.rows)}</section>`
  const qr = '<div class="hv-qr"><span class="hv-qr-box">二维码位</span><span class="hv-qr-text">手机上看本讲义和答案</span></div>'
  const homeworkPage = `${head(6, '课后练', 0, true)}
    <p class="hv-section-lede"${lim(0, 1)}>${escapeHtml(recipe.homework.lede)}</p>
    ${practiceSection(homework)}
    <div class="hv-row hv-row--6-6 hv-row--recall">${recall}${mistakes}</div>
    <div class="hv-row hv-row--12">${scoreBar(recipe.homework.items.length)}</div>
    <div class="hv-row hv-row--12"><section class="hv-self" data-block="自评条"><span class="hv-self-title">学到哪一步</span>${recipe.selfCheck.map((s) => `<span class="hv-self-item"><span class="hv-box"></span>${escapeHtml(s)}</span>`).join('')}</section></div>
    <div class="hv-spacer"></div>
    <div class="hv-row hv-row--12"><footer class="hv-colophon" data-block="版本行"><div class="hv-colophon-text">
      <p${lim(0, 2)}>${escapeHtml(recipe.product)}　${escapeHtml(recipe.series)}　${escapeHtml(recipe.title)}　${escapeHtml(recipe.edition)}（${escapeHtml(recipe.colophon.review)}）　题目出自 ${sources.length} 套真题，每题注明出处</p>
      <p${lim(0, 2)}>${escapeHtml(recipe.colophon.errata)}。${escapeHtml(recipe.colophon.rights)}</p></div>${qr}</footer></div>`

  // ---- 第 5 页：答案页（6+6），每题两栏：左题号块，右答案、回查和一句理由（理由和答案左对齐）----
  const exampleAnswers = recipe.examples.items.map((ref, i) => ({ no: `例 ${i + 1}`, answer: item(ref).answer, reason: ref.reason, ref: '见第 2 页怎么答' }))
  const quizAnswers = recipe.before.items.map((q, i) => ({ no: `问 ${i + 1}`, answer: '', reason: q.a, ref: q.ref }))
  const answerItem = (a) => `<li class="hv-answer">${qno(a.no)}<div class="hv-answer-body"><p class="hv-answer-head">${a.answer ? `<b class="hv-answer-word" lang="en" data-answer>${escapeHtml(a.answer)}</b>` : ''}<span class="hv-answer-ref">${escapeHtml(a.ref)}</span></p><p class="hv-answer-reason"${lim(0, 2)}>${escapeHtml(a.reason)}</p></div></li>`
  const answerPage = `${head('答', '答案', 0, true)}
    <div class="hv-row hv-row--12"><ol class="hv-answers" data-block="答案">${[...quizAnswers, ...exampleAnswers, ...answers].map(answerItem).join('')}</ol></div>`

  // 考点标签只印在第 1 页；第 2–4 页有页眉。
  const pages = [
    { kind: 'front', part: '考什么　怎么想', body: front },
    { kind: 'example', part: '真题例证', body: examplePage },
    { kind: 'practice', part: '当堂练　易错辨析', body: practicePage },
    { kind: 'practice', part: '课后练', body: homeworkPage },
    { kind: 'answer', part: '答案', body: answerPage },
  ]
  const html = pages.map((p, i) => `<section class="hv-page hv-page--${p.kind}" data-template="${p.kind}">
    ${i ? `<p class="hv-running"><span class="hv-running-mark">獭石讲义</span><span${lim(20)}>${escapeHtml(recipe.topic)}　${escapeHtml(p.part)}</span></p>` : ''}
    <div class="hv-body">${p.body}</div>
    <p class="hv-folio">${i + 1}</p></section>`).join('')
  return `<!DOCTYPE html>
<html lang="zh-CN" class="hv hv--${edition}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(`${recipe.title} ${editionName}`)}</title>
<style>${handoutV1Styles({ fontBase, sansBase })}</style></head>
<body>${html}</body></html>`
}
