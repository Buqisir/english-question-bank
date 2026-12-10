// 獭石周读：两层。内容配方（scripts/official-products/samples/reader-issue-*.json：文章、
// 词汇栏、长难句、图、练习、出处）不管版面；版型（下面的 LAYOUTS）只决定每页放哪几块、
// 每块用哪种栏式。同一份配方换版型不改内容。全部内容预制：文章是开放授权来源的
// 改写稿，练习只做程序能保证对的（原文挖空语法填空，回填必须等于原文）。卷面不出现海獭。
//
// 版型（规划文档「周读版型：三个可比方向」，12-10）：
//   v0 现版：A4 双栏，词注在文下。
//   a  报纸式：A4 三栏（约 54 mm），头条标题导语跨栏，词注在文末连排。
//   b  读本式：一篇一块，正文单栏约 112 mm，右侧约 50 mm 侧栏放词注，对齐该词首次出现的行。
//   c  混排式：第 1 页同现版，第 2、3 页读本式，第 4 页练习。
import { escapeHtml } from '../companion-analysis/text.mjs'
import { readerStyles } from './styles.mjs'

export const READER_LAYOUTS = {
  v0: { name: '现版（双栏，词注在文下）', pages: ['front-below', 'science-below', 'pair-below', 'exercise'] },
  // 默认版型（Owner 12-10 13:16 PT 选定）：现版双栏 + 中文导读、表达加粗、难度星和词数、导语正体。
  v1: { name: 'v1 现版 + 三样新做法（双栏，词注在文下）', pages: ['front-below', 'science-below', 'pair-below', 'exercise'], defaults: { chartTextRight: true } },
  a: { name: 'A 报纸式（三栏，词注连排）', pages: ['front-news', 'science-news', 'pair-news', 'exercise-news'] },
  b: { name: 'B 读本式（单栏 + 侧栏词注）', pages: ['front-book', 'science-book', 'pair-book', 'exercise'] },
  c: { name: 'C 混排式（头版报纸感，内页读本式）', pages: ['front-below', 'science-book', 'pair-book', 'exercise'] },
}

const byIdOf = (issue) => Object.fromEntries(issue.articles.map((a) => [a.id, a]))
export const DEFAULT_READER_LAYOUT = 'v1'

// 每篇词数上限（规划线程 12-10）：按版面上印的「约 N 词」（四舍五入到十）算，超了直接报错。
// 短文 Fable 给的是「各约 150」，本期人物篇印「约 160 词」，上限先取 160，待规划线程确认。
export const WORD_LIMITS = { lead: 330, science: 270, people: 160, culture: 160 }
const roundedWords = (a) => Math.round(words(a.paragraphs.join(' ')) / 10) * 10

const words = (text) => (text.match(/[A-Za-z][A-Za-z’'-]*/gu) || []).length
const STAR = (n) => `${'★'.repeat(n)}${'☆'.repeat(3 - n)}`
const RUNNING = (issue, column) => `<div class="reader-running"><span>${escapeHtml(`${issue.product}　${issue.issue}`)}</span><span>${escapeHtml(column)}</span></div>`

// 文中值得学的表达：词汇栏里每个词在正文里第一次出现处加粗，和词汇栏用同一个编号。
function markTerms(paragraphs, glossary) {
  const marks = []
  const text = paragraphs.join('\n')
  glossary.forEach((g, index) => {
    const needle = (g.match || g.word).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    const found = new RegExp(`\\b${needle}\\w*`, 'iu').exec(text)
    if (!found) throw new Error(`词汇栏的词在正文里找不到：${g.word}`)
    marks.push({ index, start: found.index, end: found.index + found[0].length })
  })
  marks.sort((a, b) => a.start - b.start)
  let html = ''
  let at = 0
  for (const m of marks) {
    if (m.start < at) continue
    html += escapeHtml(text.slice(at, m.start)) + `<b class="reader-term" data-term="${m.index}">${escapeHtml(text.slice(m.start, m.end))}</b>`
    at = m.end
  }
  html += escapeHtml(text.slice(at))
  return html.split('\n').map((p) => `<p>${p}</p>`).join('')
}

// 词汇栏三种放法：below 文下两列；run 文末连排一条；side 侧栏，每条对齐首次出现的行。
function glossary(items, mode = 'below') {
  const legend = items.some((g) => g.offList) ? '<p class="glossary-legend">* 课标词表外</p>' : ''
  const mark = (g) => (g.offList ? '<span class="glossary-off">*</span>' : '')
  if (mode === 'run') {
    return `<p class="glossary glossary--run">${items.map((g) => `<span class="glossary-run-item"><b class="glossary-word" lang="en">${escapeHtml(g.word)}</b>${mark(g)}<span class="glossary-ipa">${escapeHtml(g.ipa)}</span>${escapeHtml(g.gloss)}。</span>`).join(' ')}</p>${legend}`
  }
  return `<dl class="glossary${mode === 'side' ? ' glossary--side' : ''}">${items.map((g, index) => `<div class="glossary-item" data-term="${index}"><dt class="glossary-word" lang="en">${escapeHtml(g.word)}${mark(g)}<span class="glossary-ipa">${escapeHtml(g.ipa)}</span></dt><dd class="glossary-gloss">${escapeHtml(g.gloss)}</dd></div>`).join('')}</dl>${legend}`
}

function header(a, extras) {
  const count = words(a.paragraphs.join(' '))
  const meta = extras ? `<span class="reader-meta">难度 <span class="reader-stars">${STAR(a.stars)}</span>　约 ${Math.round(count / 10) * 10} 词</span>` : ''
  return `<p class="reader-kicker">${escapeHtml(a.column)}　${escapeHtml(a.theme)}${meta}</p>
    <h2 class="reader-headline" lang="en">${escapeHtml(a.title)}</h2>
    ${a.standfirst ? `<p class="reader-standfirst" lang="en">${escapeHtml(a.standfirst)}</p>` : ''}
    ${extras ? `<p class="reader-lede">${escapeHtml(a.ledeZh)}</p>` : ''}`
}

const think = (a) => `<p class="reader-think"><span class="inline-label">想一想</span><span lang="en">${escapeHtml(a.think)}</span></p>`

// 一篇文章按栏式排：below 现版；news 报纸式（三栏）；book 读本式（单栏 + 侧栏）。
// 现版（v0）留作对照：不加中文导读、加粗、难度星。
function article(a, { mode, short = false, extras = true }) {
  const body = extras ? markTerms(a.paragraphs, a.glossary) : a.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('')
  const cls = `reader-article${short ? ' reader-article--short' : ''}`
  if (mode === 'book') {
    // 标题、导语、中文导读跨正文栏和侧栏，正文和词注从下一行开始并排。
    return `<article class="${cls} reader-book">${header(a, extras)}<div class="reader-book-main">
      <div class="reader-body" lang="en">${body}</div>${think(a)}</div>
      <aside class="reader-side">${glossary(a.glossary, 'side')}</aside></article>`
  }
  if (mode === 'news') {
    return `<article class="${cls}">${header(a, extras)}<div class="reader-body${short ? '' : ' reader-columns reader-columns--3'}" lang="en">${body}</div>
      ${think(a)}${glossary(a.glossary, 'run')}</article>`
  }
  return `<article class="${cls}">${header(a, extras)}
    <div class="reader-body${short ? '' : ' reader-columns'}" lang="en">${body}</div>
    ${think(a)}${glossary(a.glossary)}</article>`
}

function longSentence(ls) {
  let html = escapeHtml(ls.text)
  for (const chunk of ls.chunks) {
    const safe = escapeHtml(chunk)
    if (!html.includes(safe)) throw new Error(`长难句成分不在原句里：${chunk}`)
    html = html.replace(safe, `<span class="source-underline">${safe}</span>`)
  }
  return `<section class="long-sentences"><div class="heading-lead"><h4>长难句</h4><div class="long-sentence">
    <p class="long-sentence-source" lang="en">${html}</p>
    <p><span class="inline-label">句子解析</span>${escapeHtml(ls.analysis)}</p>
    <p class="reader-translation"><span class="inline-label">参考译文</span>${escapeHtml(ls.translation)}</p></div></div></section>`
}

const structure = (a, title = '') => `<section class="reading-discourse"><div class="heading-lead"><h4>篇章结构${title ? `<span lang="en">　${escapeHtml(title)}</span>` : ''}</h4></div>${a.structure.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}</section>`

// 一条序列：历史估计（到 1960）和逐年数据（1975 起）分两段画，中间留空，因为 OWID
// 提醒两者口径不同。
// compact：侧栏宽（约 50 mm）的小图。字号不变（约 8pt），所以画布按比例缩小、刻度和标注减半，图上说明挪到图下。
function chartSvg(c, rows, compact = false) {
  const [W, H, L, R, T, B] = compact ? [150, 118, 22, 30, 6, 16] : [300, 185, 32, 52, 10, 26]
  const x = (year) => L + (year - 1820) / (2024 - 1820) * (W - L - R)
  const y = (v) => T + (100 - v) / 100 * (H - T - B)
  const early = rows.filter((r) => r.year <= 1960)
  const late = rows.filter((r) => r.year >= 1975)
  const path = (set) => set.map((r, i) => `${i ? 'L' : 'M'}${x(r.year).toFixed(1)},${y(r.value).toFixed(1)}`).join(' ')
  const grid = (compact ? [0, 50, 100] : [0, 25, 50, 75, 100]).map((v) => `<line class="chart-grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="chart-axis" x="${L - 4}" y="${y(v) + 3}" text-anchor="end">${v}%</text>`).join('')
  const ticks = (compact ? [1820, 1920, 2024] : [1820, 1870, 1920, 1970, 2024]).map((year) => `<text class="chart-axis" x="${x(year)}" y="${H - B + 13}" text-anchor="middle">${year}</text>`).join('')
  const first = rows[0], last = rows.at(-1), y1960 = early.at(-1)
  return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(c.title)}">
    ${grid}${ticks}
    <path class="chart-line" d="${path(early)}" stroke-dasharray="3 2"/>
    ${early.map((r) => `<circle class="chart-dot" cx="${x(r.year).toFixed(1)}" cy="${y(r.value).toFixed(1)}" r="1.6"/>`).join('')}
    <path class="chart-line" d="${path(late)}"/>
    <text class="chart-label" x="${x(first.year) + 2}" y="${y(first.value) - 12}">${Math.round(first.value)}% (${first.year})</text>
    <text class="chart-label" x="${x(y1960.year) - 3}" y="${y(y1960.value) - 6}" text-anchor="end">${Math.round(y1960.value)}% (${y1960.year})</text>
    <text class="chart-label" x="${x(last.year) + 3}" y="${y(last.value) + 2.5}">${last.value.toFixed(1)}%</text>
    <text class="chart-label" x="${x(last.year) + 3}" y="${y(last.value) + 13}">(${last.year})</text>
    ${compact ? '' : `<text class="chart-note" x="${L + 2}" y="${y(100) + 10}">Dashed: historical estimates.</text>
    <text class="chart-note" x="${L + 2}" y="${y(100) + 20}">Solid: yearly data from 1975.</text>
    <text class="chart-note" x="${L + 2}" y="${y(100) + 30}">Measured differently; compare with care.</text>`}
  </svg>`
}

// 读本式小图：说明文字在正文栏，小图在侧栏。
const chartSide = (issue, rows) => `<section class="reader-chart reader-book reader-chart--side">
  <div class="reader-book-main"><p class="reader-kicker">读图　人与社会</p><h2 class="reader-headline" lang="en">${escapeHtml(issue.chart.title)}</h2>
    <p class="reader-lede">${escapeHtml(issue.chart.ledeZh)}</p>
    <p class="chart-caption" lang="en">${issue.chart.caption.map(escapeHtml).join(' ')}</p>
    <p class="reader-think"><span class="inline-label">想一想</span><span lang="en">${escapeHtml(issue.chart.think)}</span></p></div>
  <aside class="reader-side">${chartSvg(issue.chart, rows, true)}
    <p class="reader-words" lang="en">Dashed: historical estimates. Solid: yearly data from 1975; measured differently, compare with care. Data: UNESCO (1957) and others, processed by Our World in Data (CC BY 4.0). Redrawn by 獭石周读.</p></aside>
</section>`

// textRight：中文导读和数据来源挪到右栏说明文字旁，左栏只放标题和图，读图块矮约四分之一（v1 用，现版和 A 不变）。
const chartBlock = (issue, rows, extras, textRight = false) => {
  const lede = extras ? `<p class="reader-lede">${escapeHtml(issue.chart.ledeZh)}</p>` : ''
  const data = '<p class="reader-words">Data: UNESCO (1957) and other sources, processed by Our World in Data (CC BY 4.0). Redrawn by 獭石周读.</p>'
  return `<section class="reader-chart">
  <div><p class="reader-kicker">读图　人与社会</p><h2 class="reader-headline" lang="en">${escapeHtml(issue.chart.title)}</h2>
    ${textRight ? '' : lede}${chartSvg(issue.chart, rows)}${textRight ? '' : data}</div>
  <div>${textRight ? lede : ''}<p class="chart-caption" lang="en">${issue.chart.caption.map(escapeHtml).join(' ')}</p>
    <p class="reader-think"><span class="inline-label">想一想</span><span lang="en">${escapeHtml(issue.chart.think)}</span></p>${textRight ? data : ''}</div>
</section>`
}

const qr = '<aside class="reader-qr"><span class="reader-qr-box">二维码位</span><span>手机上读和听<br>正式刊期印本期手机版和朗读音频的二维码</span></aside>'

// 原文挖空：每个空按 occurrence 找到原词，换成编号空；回填后必须等于原文。
export function buildExercise(issue) {
  const lead = issue.articles.find((a) => a.id === issue.exercise.fromArticle)
  const [start, end] = issue.exercise.fromParagraphs
  const paragraphs = lead.paragraphs.slice(start, end + 1)
  const next = lead.paragraphs[end + 1]
  const stop = next.indexOf(issue.exercise.untilSentence)
  if (stop < 0) throw new Error('练习截止句不在原文里')
  paragraphs.push(next.slice(0, stop + issue.exercise.untilSentence.length))
  const original = paragraphs.join('\n')
  let text = original
  const answers = []
  issue.exercise.blanks.forEach((blank, index) => {
    const at = text.indexOf(blank.occurrence)
    if (at < 0 || text.indexOf(blank.occurrence, at + 1) >= 0) throw new Error(`挖空位置要在原文里且唯一：${blank.occurrence}`)
    const inner = blank.occurrence.indexOf(blank.answer)
    if (inner < 0) throw new Error(`答案不在挖空片段里：${blank.answer}`)
    const marker = `\u0002${index + 1}\u0003`
    text = text.slice(0, at + inner) + marker + text.slice(at + inner + blank.answer.length)
    answers.push({ no: index + 1, ...blank })
  })
  const refilled = text.replace(/\u0002(\d+)\u0003/gu, (m, n) => answers[n - 1].answer)
  if (refilled !== original) throw new Error('挖空回填后和原文不一致')
  return { text, answers, original, refilledOk: true }
}

function exercisePage(issue, exercise, { news, chart, dropWriting, extra = '', articles, qrHtml }) {
  const exerciseHtml = escapeHtml(exercise.text)
    .replace(/\u0002(\d+)\u0003/gu, (m, n) => {
      const blank = exercise.answers[n - 1]
      return `<span class="exercise-blank">${n}</span>${blank.hint ? ` (${escapeHtml(blank.hint)})` : ''}`
    }).split('\n').map((p) => `<p>${p}</p>`).join('')
  const sources = [...articles.map((a) => ({ ...a.source, title: a.title, column: a.column })), { ...issue.chart.source, title: issue.chart.title, column: '读图' }]
  return `<div class="reader-columns${news ? ' reader-columns--3' : ''}">
      <section class="reader-exercise"><p class="reader-kicker">语法填空　取自本期头条</p>
        <p class="writing-task">阅读下面短文，在空白处填入 1 个适当的单词或括号内单词的正确形式。</p>
        <div class="exercise-passage" lang="en">${exerciseHtml}</div></section>
      <section class="reader-exercise"><p class="reader-kicker">本期词块</p>
        <ul class="chunk-list">${issue.chunks.map((c) => `<li class="chunk-item"><b>${escapeHtml(c.en)}</b> ${escapeHtml(c.zh)}</li>`).join('')}</ul></section>
      ${dropWriting ? '' : `<section class="reader-exercise"><p class="reader-kicker">微写作　${escapeHtml(issue.writing.kind)}　${escapeHtml(issue.writing.length)}</p>
        <p class="writing-task">${escapeHtml(issue.writing.prompt)}</p>
        <p class="writing-task" lang="en"><span class="inline-label">开头</span>${escapeHtml(issue.writing.starter)}</p></section>`}
      <section class="reader-exercise reader-answers"><p class="reader-kicker">答案</p>
        <p>语法填空：${exercise.answers.map((a) => `${a.no} <b>${escapeHtml(a.answer)}</b>`).join('　')}</p>
        <p>本期是样刊，没有上期答案；正式刊期的答案印在下一期这一栏。</p></section>
      ${extra}
    </div>
    ${chart || ''}
    <section class="credits"><p class="reader-kicker">出处与授权</p>
      ${sources.map((s) => `<p class="credit-item"><b>${escapeHtml(s.column)}　</b><span lang="en">${escapeHtml(s.title)}</span>：${s.column === '读图' ? '按数据重绘自' : '改写自'} ${escapeHtml(s.outlet)}《<span lang="en">${escapeHtml(s.originalTitle)}</span>》，${escapeHtml(s.authors)}，${escapeHtml(s.published)}，${escapeHtml(s.url)}　<span class="credit-license">${escapeHtml(s.license)}</span>　${escapeHtml(s.changes)}</p>`).join('')}
      <p class="credit-item">本期不含时政内容。自写部分（练习、微写作、词汇栏、导读、长难句解析）老师可为本班复印。改写稿按原授权署名；VOA 内容为公有领域。</p>
    </section>${qrHtml || ''}`
}

// 读本式侧栏：每条词注对齐它在正文里第一次出现的那一行，对不齐（前一条还没完）就往下顺延，
// 不重叠。出 PDF 前在打印媒体下调用一次；手机上侧栏在文后，不对齐。
const ALIGN_SCRIPT = `<script>
window.alignGlosses = function () {
  for (const book of document.querySelectorAll('.reader-book')) {
    const side = book.querySelector('.reader-side')
    const items = [...side.querySelectorAll('.glossary-item')]
    const stacked = getComputedStyle(book).display !== 'grid'
    for (const item of items) item.style.top = ''
    side.style.minHeight = ''
    if (stacked) continue
    const origin = side.getBoundingClientRect().top
    let floor = 0
    for (const item of items) {
      const term = book.querySelector('.reader-term[data-term="' + item.dataset.term + '"]')
      const want = term ? term.getBoundingClientRect().top - origin : floor
      const top = Math.max(want, floor)
      item.style.top = top + 'px'
      floor = top + item.getBoundingClientRect().height + 3
    }
    const legend = side.querySelector('.glossary-legend')
    if (legend) { legend.style.top = floor + 'px'; floor += legend.getBoundingClientRect().height }
    side.style.minHeight = floor + 'px'
  }
}
addEventListener('load', () => document.fonts.ready.then(window.alignGlosses))
</script>`

export function renderReaderHtml({ issue, chartRows, fontBase, layout = DEFAULT_READER_LAYOUT, imposition = 'a4', options: given = {} }) {
  const a3 = imposition === 'a3'
  const spec = READER_LAYOUTS[layout]
  if (!spec) throw new Error(`没有这个版型：${layout}`)
  const options = { ...spec.defaults, ...given }
  for (const a of issue.articles) {
    const limit = WORD_LIMITS[a.id]
    if (limit && roundedWords(a) > limit) throw new Error(`「${a.title}」约 ${roundedWords(a)} 词，超过本栏上限 ${limit} 词`)
  }
  // 收版选项（读本式放不下时按规划线程定的顺序收）：chartSide 小图放第 3 或第 4 页；structureOnPage4；
  // leading16；noPrintTranslation 纸面不印长难句译文；shortLead 头条用压缩稿；dropArticle 第 3 页少一篇。
  const lead = options.shortLead ? { ...byIdOf(issue).lead, ...byIdOf(issue).lead.short } : byIdOf(issue).lead
  const book = { ...issue, articles: issue.articles.map((a) => (a.id === 'lead' ? lead : a)), exercise: options.shortLead ? { ...issue.exercise, ...lead.exercise } : issue.exercise }
  const printed = book.articles.filter((a) => a.id !== options.dropArticle)
  const byId = Object.fromEntries(book.articles.map((a) => [a.id, a]))
  const exercise = buildExercise(book)
  const extras = layout !== 'v0'
  const chart = chartBlock(issue, chartRows, extras, Boolean(options.chartTextRight))
  const masthead = `<header class="reader-masthead"><h1 class="reader-title">${escapeHtml(issue.product)}</h1>
      <p class="reader-issue">${escapeHtml(issue.issue)}　${escapeHtml(issue.date)}<span class="reader-tier">${escapeHtml(issue.tier)}</span>　${escapeHtml(issue.tierNote)}</p>
      <p class="reader-contents"><span class="inline-label">本期</span>${escapeHtml(issue.contents)}</p>
      <div class="title-rule"></div></header>`
  const chartOnPage4 = Boolean(options.chartOnPage4) || options.chartSide === 4
  const pageChart = options.chartSide ? chartSide(issue, chartRows) : chart
  const scienceAfter = options.structureOnPage4 ? longSentence(byId.science.longSentence) : `${structure(byId.science)}${longSentence(byId.science.longSentence)}`
  const pairBook = ['people', 'culture'].filter((id) => id !== options.dropArticle).map((id) => article(byId[id], { mode: 'book', short: true })).join('')
  const p4extra = options.structureOnPage4 ? structure(byId.science, byId.science.title) : ''
  const body = {
    'front-below': () => `${masthead}${article(byId.lead, { mode: 'below', extras })}${options.qrOnPage4 ? '' : qr}`,
    'front-news': () => `${masthead}${article(byId.lead, { mode: 'news' })}${qr}`,
    'front-book': () => `${masthead}${article(byId.lead, { mode: 'book' })}${options.dropFrontQr ? '' : qr}`,
    'science-below': () => `${article(byId.science, { mode: 'below', extras })}${structure(byId.science)}${longSentence(byId.science.longSentence)}`,
    'science-news': () => `${article(byId.science, { mode: 'news' })}<div class="reader-columns">${structure(byId.science)}${longSentence(byId.science.longSentence)}</div>`,
    'science-book': () => `${article(byId.science, { mode: 'book' })}<div class="reader-after${options.structureOnPage4 ? ' reader-after--single' : ''}">${scienceAfter}</div>`,
    'pair-below': () => `<div class="reader-pair">${article(byId.people, { mode: 'below', short: true, extras })}${article(byId.culture, { mode: 'below', short: true, extras })}</div>${chartOnPage4 ? '' : chart}`,
    'pair-news': () => `<div class="reader-columns reader-columns--3">${article(byId.people, { mode: 'news', short: true })}${article(byId.culture, { mode: 'news', short: true })}</div>${chartOnPage4 ? '' : chart}`,
    'pair-book': () => `${pairBook}${chartOnPage4 ? '' : pageChart}`,
    exercise: () => exercisePage(book, exercise, { chart: chartOnPage4 ? pageChart : '', dropWriting: options.dropWriting, extra: p4extra, articles: printed, qrHtml: options.qrOnPage4 ? qr : '' }),
    'exercise-news': () => exercisePage(book, exercise, { news: true, chart: chartOnPage4 ? chart : '', dropWriting: options.dropWriting, articles: printed }),
  }
  const columns = ['头条', '科学与自然', '人物与文化', '练习与答案']
  const pages = spec.pages.map((key, i) => `<section class="reader-page reader-page--${key.split('-').at(-1)}">${RUNNING(issue, i === 3 && chartOnPage4 ? '练习、读图与答案' : columns[i])}
    ${body[key]()}
    <p class="reader-folio">${i + 1}</p></section>`)
  const doc = a3
    ? `<div class="a3-sheet">${pages[3]}${pages[0]}</div><div class="a3-sheet">${pages[1]}${pages[2]}</div>`
    : pages.join('')
  return {
    exercise,
    wordCounts: Object.fromEntries(printed.map((a) => [a.id, words(a.paragraphs.join(' '))])),
    html: `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(`${issue.product} ${issue.issue} ${spec.name}`)}</title>
<style>${readerStyles({ fontBase, a3 })}</style></head>
<body><main class="reader reader--${layout}${a3 ? ' reader--a3' : ''}${options.leading16 ? ' reader--leading16' : ''}${options.leadingBelow ? ` reader--leading-${options.leadingBelow}` : ''}${options.noPrintTranslation ? ' reader--no-print-translation' : ''}">${doc}</main>${ALIGN_SCRIPT}</body></html>`,
  }
}
