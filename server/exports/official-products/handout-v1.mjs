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
const note = (kind, text) => `<aside class="hv-note hv-note--${kind}" data-block="边注"><p class="hv-note-label" data-label>${kind === 'caution' ? '易错' : '提示'}</p><p class="hv-note-text"${lim(60, 4)}>${escapeHtml(text)}</p></aside>`

function topicCard(stats) {
  const forms = FORM_ORDER.map(([name]) => [name, 0])
  for (const blank of stats.blanks) forms[FORM_ORDER.findIndex(([, test]) => test(String(blank.answer).trim()))][1] += 1
  const top = forms.filter(([, n]) => n).sort((a, b) => b[1] - a[1]).slice(0, 3)
  const max = top[0][1]
  const perPaper = (stats.blanks.length / stats.paperCount).toFixed(1)
  const figure = (value, label) => `<div class="hv-figure"><span class="hv-figure-value">${value}</span><span class="hv-figure-label">${label}</span></div>`
  return `<section class="hv-topic" data-block="考点卡">
    <div class="hv-figures">${figure(`${stats.papersWith}/${stats.paperCount}`, '套卷考到')}${figure(stats.blanks.length, '个空')}${figure(perPaper, '每套平均空数')}</div>
    <div class="hv-forms"><p class="hv-forms-title">最常考的三种形式</p>${top.map(([name, n]) => `<div class="hv-form"><span class="hv-form-name" lang="en">${name}</span><span class="hv-form-track"><span class="hv-form-bar" style="width:${Math.round(n / max * 100)}%"></span></span><span class="hv-form-count">${n}</span></div>`).join('')}
      <p class="hv-scope">题库测试样卷 ${stats.paperCount} 套（2020–2026 全国卷和浙江卷），由题库现算。</p></div>
  </section>`
}

// 时间轴图解：谓语动作在中间，having done 在前，doing 同时，to do 在后，done 是被动或完成的状态。只在全彩对照页用。
function timeline() {
  const W = 300, H = 92
  const x = (t) => 30 + t * 240
  return `<figure class="hv-figure-diagram" data-block="图解"><svg viewBox="0 0 ${W} ${H}" class="hv-diagram" role="img" aria-label="四种非谓语和谓语动作的时间关系">
    <line class="hv-dg-axis" x1="18" x2="${W - 12}" y1="62" y2="62"/>
    <polygon class="hv-dg-arrow" points="${W - 12},62 ${W - 19},58 ${W - 19},66"/>
    <rect class="hv-dg-now" x="${x(0.42)}" y="52" width="${x(0.58) - x(0.42)}" height="20" rx="2"/>
    <text class="hv-dg-text" x="${x(0.5)}" y="86" text-anchor="middle">谓语动作</text>
    <line class="hv-dg-tick" x1="${x(0.14)}" x2="${x(0.14)}" y1="40" y2="62"/><text class="hv-dg-text" x="${x(0.14)}" y="34" text-anchor="middle">having done</text><text class="hv-dg-small" x="${x(0.14)}" y="20" text-anchor="middle">先发生</text>
    <rect class="hv-dg-span" x="${x(0.36)}" y="42" width="${x(0.64) - x(0.36)}" height="6" rx="2"/><text class="hv-dg-text" x="${x(0.5)}" y="34" text-anchor="middle">doing</text><text class="hv-dg-small" x="${x(0.5)}" y="20" text-anchor="middle">同时、伴随</text>
    <line class="hv-dg-tick" x1="${x(0.86)}" x2="${x(0.86)}" y1="40" y2="62"/><text class="hv-dg-text" x="${x(0.86)}" y="34" text-anchor="middle">to do</text><text class="hv-dg-small" x="${x(0.86)}" y="20" text-anchor="middle">目的、将来</text>
  </svg><figcaption class="hv-caption">图 1　四种形式和谓语动作的先后。done 不看先后，看主被动。</figcaption></figure>`
}

const ALIGN_SCRIPT = `<script>
window.alignSide = function () {
  const g = 2.75 * 4 / 3
  for (const row of document.querySelectorAll('.hv-row--aligned')) {
    const side = row.querySelector('.hv-side-stack')
    const items = [...side.querySelectorAll(':scope > .hv-align')]
    const foot = side.querySelector(':scope > .hv-side-foot')
    for (const el of [...items, foot]) el.style.top = ''
    side.style.minHeight = ''
    if (getComputedStyle(row).display !== 'grid') continue
    const origin = side.getBoundingClientRect().top
    let floor = 0
    for (const el of items) {
      const n = el.dataset.align
      const target = n === '0' ? 0 : row.querySelector('[data-step="' + n + '"]').getBoundingClientRect().top - origin
      const top = Math.ceil(Math.max(target, floor) / g) * g
      el.style.top = top + 'px'
      floor = top + el.getBoundingClientRect().height + 2 * g
    }
    const mainH = row.querySelector('.hv-cell').getBoundingClientRect().height
    const footH = foot.getBoundingClientRect().height
    const top = Math.max(floor, mainH - footH)
    foot.style.top = top + 'px'
    side.style.minHeight = (top + footH) + 'px'
  }
}
addEventListener('load', () => document.fonts.ready.then(window.alignSide))
</script>`

export function renderHandoutV1Html({ recipe, bank, stats, edition, fontBase, sansBase, vividFront = false }) {
  const teacher = edition === 'teacher'
  const editionName = teacher ? '老师版' : '学生版'
  const item = (ref) => bank.item(ref.paper, ref.no)
  const answerMark = (it) => (teacher ? `<span class="hv-inline-answer" data-answer>答案 <b lang="en">${escapeHtml(it.answer)}</b></span>` : '')
  const source = (it) => `<span class="hv-source">${escapeHtml(it.source)}</span>`
  const qno = (text) => `<span class="hv-qno" data-label>${escapeHtml(text)}</span>`

  // ---- 第 1 页：首页（题名区、考点卡，8+4：面板、步骤，侧栏快测、边注、本页术语、二维码） ----
  const before = `<section class="hv-quiz" data-block="快测"><p class="hv-quiz-title" data-label${lim(10)}>${escapeHtml(recipe.before.title)}</p>
    <ol class="hv-quiz-list">${recipe.before.items.map((q, i) => `<li class="hv-quiz-item"${lim(0, 1)}><span class="hv-quiz-no">${i + 1}</span>${escapeHtml(q.q)}</li>`).join('')}</ol></section>`
  const panel = `<section class="hv-panel" data-block="面板"><p class="hv-panel-label" data-label${lim(10)}>${escapeHtml(recipe.panel.label)}</p>
    <div class="hv-cards">${recipe.panel.cards.map((c) => `<div class="hv-card"><p class="hv-card-label" lang="en"${lim(8)}>${escapeHtml(c.label)}</p><p class="hv-card-text"${lim(0, 4)}>${escapeHtml(c.text)}</p></div>`).join('')}</div></section>`
  const terms = (list) => `<section class="hv-terms" data-block="本页术语"><p class="hv-terms-title">本页术语</p>${list.map((t) => `<p class="hv-term"><b>${escapeHtml(t.term)}</b> <span lang="en">${escapeHtml(t.en)}</span>　${escapeHtml(t.text)}</p>`).join('')}</section>`
  const qr = '<div class="hv-qr" data-block="二维码"><span class="hv-qr-box">二维码位</span><span class="hv-qr-text">手机上看本讲义和答案</span></div>'
  // 首页下半：步骤在正文栏连排；侧栏的快测、边注或书写线、本页术语和二维码另起一叠，
  // 每条边注对齐它说的那一步的第一行（alignSide），术语和二维码沉到侧栏底部。
  const sideItems = []
  const steps = recipe.think.steps.map((step, index) => {
    const it = item(step.example)
    const main = `<ol class="hv-steps" data-block="步骤" start="${index + 1}"><li class="hv-step"><span class="hv-step-no" data-label>${index + 1}</span><div>
      <p class="hv-step-text"${lim(0, 2)}><b>${escapeHtml(step.name)}。</b>${escapeHtml(step.text)}</p>
      <p class="hv-step-example" lang="en">${bank.sentenceHtml(it, { mode: 'filled' })} ${source(it)}</p></div></li></ol>`
    const side = teacher ? (step.teacher ? note('tip', step.teacher) : '') : `<div class="hv-write" data-block="书写线">${lines(2)}</div>`
    if (side) sideItems.push(`<div class="hv-align" data-align="${index + 1}">${side}</div>`)
    return main.replace('<ol class="hv-steps"', `<ol class="hv-steps" data-step="${index + 1}"`)
  })
  const stepsRow = `<div class="hv-row hv-row--8-4 hv-row--aligned"><div class="hv-cell">${steps.join('')}</div>
    <div class="hv-cell hv-side hv-side-stack">${recipe.front.panel ? '' : `<div class="hv-align" data-align="0">${before}</div>`}${sideItems.join('')}
      <div class="hv-side-foot">${terms(recipe.terms1)}${qr}</div></div></div>`
  const front = `${tag(recipe.tag)}
    <header class="hv-title-area" data-block="题名区">
      <h1 class="hv-title"${lim(16, 1)}>${escapeHtml(recipe.title)}</h1>
      <p class="hv-lede"${lim(56, 2)}>${escapeHtml(recipe.lede)}</p>
      <p class="hv-info"${lim(0, 1)}>${escapeHtml(recipe.info)}　${editionName}</p>
      <div class="hv-title-rule"></div>
    </header>
    ${head(1, '考什么', 2, true)}
    <div class="hv-row hv-row--12">${topicCard(stats)}</div>
    ${recipe.front.panel ? row84(panel, before) : ''}
    ${vividFront ? row84(timeline(), '') : ''}
    ${head(2, '怎么想', recipe.think.minutes)}
    ${stepsRow}`

  // ---- 第 2 页：例题页（6+6，左例题卡、右怎么答，上沿对齐） ----
  const examples = recipe.examples.items.map((ref, index) => {
    const it = item(ref)
    const card = `<section class="hv-example" data-block="例题卡"><div class="hv-example-card">
      <p class="hv-example-head">${qno(`例 ${index + 1}`)}${it.hint ? `<span class="hv-example-hint">提示词 <span lang="en">${escapeHtml(it.hint)}</span></span>` : ''}</p>
      <p class="hv-example-stem" lang="en">${bank.sentenceHtml(it, { mode: teacher ? 'filled' : 'blank' })}</p>
      <p class="hv-example-source">${source(it)}</p></div></section>`
    const howto = `<ol class="hv-howto" data-block="怎么答">${ref.howto.map((text, i) => `<li class="hv-howto-item"><p class="hv-howto-text"${lim(0, 2)}><b>步骤 ${i + 1}　${escapeHtml(recipe.think.steps[i].name)}</b>${teacher ? `　${escapeHtml(text)}` : ''}</p>${teacher ? "" : lines(2)}</li>`).join('')}</ol>`
    return `<div class="hv-row hv-row--6-6 hv-row--example">${card}${howto}</div>`
  })
  const examplePage = `${tag(recipe.tag)}${head(3, '真题例证', recipe.examples.minutes, true)}
    <p class="hv-section-lede"${lim(0, 1)}>${escapeHtml(recipe.examples.lede)}</p>
    ${examples.join('')}`

  // ---- 练习（当堂练、课后练），老师版题后直接印答案 ----
  let practiceNo = 0
  const answers = []
  const practiceList = (items) => `<ol class="hv-practice" data-block="练习">${items.map((ref) => {
    const it = item(ref)
    practiceNo += 1
    answers.push({ no: String(practiceNo), answer: it.answer, reason: ref.reason, ref: `见第 1 页步骤 ${ref.step}` })
    return `<li class="hv-practice-item">${qno(String(practiceNo))}<p class="hv-practice-text" lang="en">${bank.sentenceHtml(it, { mode: 'blank' })} ${source(it)}${answerMark(it)}</p></li>`
  }).join('')}</ol>`
  const scoreBar = (n) => `<p class="hv-score" data-block="得分条">得分 <span class="hv-fill"></span> / ${n}　用时 <span class="hv-fill"></span> 分钟</p>`

  const practice = practiceList(recipe.practice.items)
  const cautionGroups = recipe.contrasts.pairs.map((pair, index) => {
    const a = item(pair.a)
    const b = item(pair.b)
    const line = (it, label) => `<p class="hv-caution-line" lang="en"><b class="hv-caution-no">${label}</b>${bank.sentenceHtml(it, { mode: 'filled' })} ${source(it)}</p>`
    const main = `<section class="hv-caution" data-block="易错辨析"><p class="hv-caution-label" data-label>易错</p>
      ${line(a, `${'ABC'[index]}1`)}${line(b, `${'ABC'[index]}2`)}<p class="hv-caution-point">${escapeHtml(pair.point)}</p></section>`
    const side = index < recipe.cautions.length ? note('caution', recipe.cautions[index].text) : terms(recipe.terms3)
    return row84(main, side)
  })
  const practicePage = `${tag(recipe.tag)}${head(4, '当堂练', recipe.practice.minutes, true)}
    ${recipe.practice.showLede ? `<p class="hv-section-lede"${lim(0, 1)}>${escapeHtml(recipe.practice.lede)}</p>` : ''}
    <div class="hv-row hv-row--12">${practice}${scoreBar(recipe.practice.items.length)}</div>
    ${head(5, '易错辨析', recipe.contrasts.minutes)}
    ${cautionGroups.join('')}`

  const homework = practiceList(recipe.homework.items)
  const sources = [...new Set([
    ...recipe.think.steps.map((s) => s.example), ...recipe.examples.items, ...recipe.practice.items,
    ...recipe.contrasts.pairs.flatMap((p) => [p.a, p.b]), ...recipe.homework.items,
  ].map((ref) => item(ref).label))]
  const homeworkPage = `${tag(recipe.tag)}${head(6, '课后练', 0, true)}
    <p class="hv-section-lede"${lim(0, 1)}>${escapeHtml(recipe.homework.lede)}</p>
    <div class="hv-row hv-row--12">${homework}${scoreBar(recipe.homework.items.length)}</div>
    <div class="hv-row hv-row--12"><section class="hv-self" data-block="自评条"><span class="hv-self-title">学到哪一步</span>${recipe.selfCheck.map((s) => `<span class="hv-self-item"><span class="hv-box"></span>${escapeHtml(s)}</span>`).join('')}</section></div>
    <div class="hv-spacer"></div>
    <div class="hv-row hv-row--12"><footer class="hv-colophon" data-block="版本行">
      <p${lim(0, 1)}>${escapeHtml(recipe.product)}　${escapeHtml(recipe.series)}　${escapeHtml(recipe.title)}　${escapeHtml(recipe.edition)}（${escapeHtml(recipe.colophon.review)}）　题目出自 ${sources.length} 套真题，每题注明出处</p>
      <p${lim(0, 1)}>${escapeHtml(recipe.colophon.errata)}。${escapeHtml(recipe.colophon.rights)}</p></footer></div>`

  // ---- 第 5 页：答案页（6+6），每题：题号、答案、回查；下一行一句理由 ----
  const exampleAnswers = recipe.examples.items.map((ref, i) => ({ no: `例 ${i + 1}`, answer: item(ref).answer, reason: ref.reason, ref: '见第 2 页怎么答' }))
  const quizAnswers = recipe.before.items.map((q, i) => ({ no: `问 ${i + 1}`, answer: '', reason: q.a, ref: q.ref }))
  const answerItem = (a) => `<li class="hv-answer"><p class="hv-answer-head">${qno(a.no)}${a.answer ? `<b class="hv-answer-word" lang="en" data-answer>${escapeHtml(a.answer)}</b>` : ''}<span class="hv-answer-ref">${escapeHtml(a.ref)}</span></p><p class="hv-answer-reason"${lim(0, 1)}>${escapeHtml(a.reason)}</p></li>`
  const answerPage = `${head('答', '答案', 0, true)}
    <div class="hv-row hv-row--12"><ol class="hv-answers" data-block="答案">${[...quizAnswers, ...exampleAnswers, ...answers].map(answerItem).join('')}</ol></div>`

  const pages = [
    { kind: 'front', part: '考什么　怎么想', body: front },
    { kind: 'example', part: '真题例证', body: examplePage },
    { kind: 'practice', part: '当堂练　易错辨析', body: practicePage, edge: true },
    { kind: 'practice', part: '课后练', body: homeworkPage, edge: true },
    { kind: 'answer', part: '答案', body: answerPage },
  ]
  const shown = vividFront ? pages.slice(0, 1) : pages
  const html = shown.map((p, i) => `<section class="hv-page hv-page--${p.kind}" data-template="${p.kind}">
    ${i ? `<p class="hv-running"><span class="hv-running-mark">獭石讲义</span><span${lim(20)}>${escapeHtml(recipe.topic)}　${escapeHtml(p.part)}</span></p>` : ''}
    ${p.edge ? '<span class="hv-edge"></span>' : ''}
    <div class="hv-body">${p.body}</div>
    <p class="hv-folio">${i + 1}</p></section>`).join('')
  return `<!DOCTYPE html>
<html lang="zh-CN" class="hv hv--${edition}${vividFront ? ' hv--vivid' : ''}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(`${recipe.title} ${editionName}${vividFront ? ' 全彩对照页' : ''}`)}</title>
<style>${handoutV1Styles({ fontBase, sansBase })}</style></head>
<body>${html}${ALIGN_SCRIPT}</body></html>`
}
