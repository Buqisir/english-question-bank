// 獭石讲义 v2（学生版样张）：按规划线程 12-11《獭石讲义 v2 改版说明》排。
// 三条流：讲解（页首、考情表、四个知识组、星标归纳）、练习（两个题组、页尾）、答案（单栏答案流）。
// 页数不卡死：页面脚本 paginate() 把每条流的单元按顺序装进 A4 页，装不下就开新页，单元不跨页；
// 题组标、答案分节条和它后面的第一题同页（data-keep=hard）；知识框和它的例题叠盒优先同页（data-keep=soft：非拆不可时才拆）。
// 文字标记：配方里 **词** 印成加粗关键词，<en>…</en> 印成 Termes 语料，→ 印成推导箭头。
// 「真题」小标带 data-ref（卷号:空号），检查脚本核对题库里这一空的答案确实出现在条目里，并记进 report.json，不印在页面上。
import { escapeHtml as escapeRaw } from '../companion-analysis/text.mjs'
import { handoutV2Styles } from './handout-v2-styles.mjs'

const escapeHtml = (value) => escapeRaw(String(value ?? '').replaceAll('「', '“').replaceAll('」', '”'))

const FORM_ORDER = [
  ['to do', (a) => /^to\s/iu.test(a) && !/^to be\s/iu.test(a)],
  ['to be done', (a) => /^to be\s/iu.test(a)],
  ['doing', (a) => /ing$/iu.test(a) && !/^(being|having)\s/iu.test(a)],
  ['being done', (a) => /^being\s/iu.test(a)],
  ['having done', (a) => /^having\s/iu.test(a)],
  ['done', () => true],
]
export const formOf = (answer) => FORM_ORDER.find(([, test]) => test(String(answer).trim()))[0]

// 配方里的行内标记 → HTML（先转义再还原允许的三种标记）
export function inline(text) {
  return escapeHtml(text)
    .replace(/&lt;en&gt;(.+?)&lt;\/en&gt;/gu, '<span lang="en">$1</span>')
    .replace(/\*\*(.+?)\*\*/gu, '<b>$1</b>')
    .replace(/→/gu, '<span class="h2-arrow">→</span>')
}

const stripBullet = (html) => html.replace(/^((?:<[^>]+>)*)\s*•\s*/u, '$1')
const blankTier = (answer) => (answer.length <= 8 ? 's' : answer.length <= 13 ? 'm' : 'l')
// 空格和紧跟的括号提示词包在一起，不许折到两行
const withBlankTier = (html, answer) => html.replace('class="practice-blank"', `class="practice-blank h2-blank--${blankTier(answer)}"`)
  .replace(/(<span class="practice-blank[^"]*"><\/span>)(<span class="practice-hint">[^<]*<\/span>)?/u, '<span class="h2-blank-pair">$1$2</span>')
const lim = (chars, lines) => `${chars ? ` data-limit-chars="${chars}"` : ''}${lines ? ` data-limit-lines="${lines}"` : ''}`

// 时间轴图解：图宽 = 子卡内宽，1 单位 = 1 px，图里的字号就是实际字号。
// 标准版子卡（间距 6 mm）内宽约 72.7 mm = 274.9 px；大字版子卡通栏，内宽 170 − 18 mm − 2pt ≈ 571.8 px，竖向尺寸按字号放大 16/9。
function timeline({ W = 274.9, k = 1 } = {}) {
  const H = 112 * k
  const y = (v) => Number((v * k).toFixed(2))
  const x = (t) => 16 * k + t * (W - 32 * k)
  const mark = (t, name, note) => `<text class="h2-dg-small" x="${x(t)}" y="${y(14)}" text-anchor="middle">${note}</text><text class="h2-dg-text" x="${x(t)}" y="${y(32)}" text-anchor="middle">${name}</text>`
  return `<figure class="h2-figure" data-block="图解"><svg viewBox="0 0 ${W} ${H}" class="h2-diagram" role="img" aria-label="四种非谓语和谓语动作的时间关系">
    <rect class="h2-dg-now" x="${x(0.36)}" y="${y(54)}" width="${x(0.64) - x(0.36)}" height="${y(22)}" rx="4"/>
    <line class="h2-dg-axis" x1="6" x2="${W - 6}" y1="${y(65)}" y2="${y(65)}"/>
    <polygon class="h2-dg-arrow" points="${W - 4},${y(65)} ${W - 4 - 8 * k},${y(60.5)} ${W - 4 - 8 * k},${y(69.5)}"/>
    <text class="h2-dg-now-text" x="${x(0.5)}" y="${y(94)}" text-anchor="middle">谓语动作</text>
    <line class="h2-dg-tick" x1="${x(0.08)}" x2="${x(0.08)}" y1="${y(40)}" y2="${y(65)}"/><circle class="h2-dg-dot" cx="${x(0.08)}" cy="${y(65)}" r="${y(3.5)}"/>${mark(0.08, 'having done', '在先')}
    <rect class="h2-dg-span" x="${x(0.36)}" y="${y(42)}" width="${x(0.64) - x(0.36)}" height="${y(6)}" rx="2"/>${mark(0.5, 'doing', '同时')}
    <line class="h2-dg-tick" x1="${x(0.92)}" x2="${x(0.92)}" y1="${y(40)}" y2="${y(65)}"/><circle class="h2-dg-dot" cx="${x(0.92)}" cy="${y(65)}" r="${y(3.5)}"/>${mark(0.92, 'to do', '目的、将来')}
    <text class="h2-dg-small" x="${x(0.08)}" y="${y(108)}" text-anchor="middle">早</text><text class="h2-dg-small" x="${x(0.92)}" y="${y(108)}" text-anchor="middle">晚</text>
  </svg><figcaption class="h2-caption">done 不看先后，看主被动。</figcaption></figure>`
}

// 图解第二种样式：判定表（规划线程 12-11 定，算「图解」不算新构件）。行头先行词、列头从句缺什么、格子里关系词；
// 最多 5 行 4 列，空格子印「—」，表下可有一行 9pt 的注。
function decisionTable(t) {
  if (t.rows.length > 5 || t.cols.length > 4 || t.rows.some((r) => r.length !== t.cols.length)) throw new Error('判定表最多 5 行 4 列，每行格数要和列数一样')
  const cell = (v) => `<td lang="en">${escapeHtml(v || '—')}</td>`
  const head = (v) => `<th scope="row"${/^[A-Za-z]/u.test(v) ? ' lang="en"' : ''}>${escapeHtml(v)}</th>`
  return `<figure class="h2-figure h2-dtable-wrap" data-block="图解"><table class="h2-dtable">
    <thead><tr>${t.cols.map((c) => `<th scope="col">${inline(c)}</th>`).join('')}</tr></thead>
    <tbody>${t.rows.map(([h, ...cells]) => `<tr>${head(h)}${cells.map(cell).join('')}</tr>`).join('')}</tbody></table>
    ${t.note ? `<figcaption class="h2-caption">${inline(t.note)}</figcaption>` : ''}</figure>`
}

const STAR = '<svg class="h2-star-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="10"/><polygon points="10,4.2 11.7,8 15.8,8.3 12.7,11 13.6,15 10,12.9 6.4,15 7.3,11 4.2,8.3 8.3,8"/></svg>'

const PAGINATE_SCRIPT = `<script>
// 一段文字最后一行的英文词数、汉字数（按字的位置分行）
window.lastLine = function (el) {
  const chars = []
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    for (let i = 0; i < n.length; i += 1) {
      const rg = document.createRange(); rg.setStart(n, i); rg.setEnd(n, i + 1)
      const r = rg.getClientRects()[0]
      if (r) chars.push({ ch: n.data[i], y: (r.top + r.bottom) / 2 })
    }
  }
  if (!chars.length) return { words: 0, han: 0, lines: 0, text: '' }
  const lines = []
  for (const c of chars) { const line = lines.find((l) => Math.abs(l.y - c.y) < 10); if (line) line.text += c.ch; else lines.push({ y: c.y, text: c.ch }) }
  lines.sort((a, b) => a.y - b.y)
  const text = lines[lines.length - 1].text
  return { words: (text.match(/[A-Za-z]+/g) || []).length, han: (text.match(/[\u4e00-\u9fff]/g) || []).length, lines: lines.length, text }
}
const lastLineOk = (el) => { const l = window.lastLine(el); return l.lines < 2 || l.words >= 2 || l.han >= 4 }
window.paginate = function () {
  const narrow = matchMedia('(max-width: 640px)').matches
  const large = document.documentElement.classList.contains('h2--large')
  const root = document.querySelector('.h2-pages')
  root.innerHTML = ''
  let folio = 0
  for (const flow of document.querySelectorAll('.h2-flows > .h2-flow')) {
    const d = flow.dataset
    const units = [...flow.querySelector('.h2-flow-units').children]
    let body = null
    const newPage = (withHeader) => {
      folio += 1
      const page = document.createElement('section')
      page.className = 'h2-page h2-page--' + d.kind
      page.dataset.flow = d.kind
      page.innerHTML = '<div class="h2-tabs"><div class="h2-tab">' + d.tab + '</div>' + (d.tab2 ? '<div class="h2-tab h2-tab--extra">' + d.tab2 + '</div>' : '') + '</div>'
        + (d.edge ? '<div class="h2-edge h2-edge--' + d.edge + '"></div>' : '')
        + '<div class="h2-body"></div>' + (large ? '<p class="h2-foot"></p>' : '<p class="h2-foot"><span>' + folio + '　' + d.book + '</span><span class="h2-foot-type">' + d.foot + '</span></p>')
      root.append(page)
      body = page.querySelector('.h2-body')
      if (withHeader) body.append(flow.querySelector('.h2-header').cloneNode(true))
    }
    const fits = () => narrow || body.scrollHeight <= body.clientHeight + 1
    const place = (el) => {
      el.classList.toggle('h2-unit--first', !body.querySelector('.h2-unit'))
      body.append(el)
      if (large && !narrow) for (const t of el.querySelectorAll('.h2-qstem, .h2-ans-body')) fixWrap(t)
    }
    newPage(true)
    const fixWrap = (t) => {
      // 大字版自然折行（text-wrap: pretty）；末行少于 2 个英文词且少于 4 个汉字时，这一条退回 balance
      t.classList.remove('h2-wrap-balance')
      if (!lastLineOk(t)) t.classList.add('h2-wrap-balance')
    }
    for (let i = 0; i < units.length; i += 1) {
      const el = units[i].cloneNode(true)
      place(el)
      if (fits()) continue
      el.remove()
      // 绑在一起的上一块（题组标、分节条、知识框）跟着挪到新页；挪走后本页用不到 85% 就不挪（知识框和例题非拆不可时才拆）
      const prev = body.lastElementChild
      let carry = prev && prev.classList.contains('h2-unit') && prev.dataset.keep && body.querySelectorAll('.h2-unit').length > 1 ? prev : null
      if (carry && prev.dataset.keep === 'soft') {
        const top = body.getBoundingClientRect().top
        const before = prev.previousElementSibling
        const used = before ? (before.getBoundingClientRect().bottom - top) / body.clientHeight : 0
        if (used < 0.85) carry = null
      }
      if (carry) carry.remove()
      // 大字版：知识框在两张子卡之间断开时，上半段补回底边
      const last = body.lastElementChild
      if (last && last.classList.contains('h2-unit--kbox')) last.classList.add('h2-unit--cut')
      newPage(false)
      if (carry) place(carry)
      place(el)
    }
    // 大字版：我的错题所在页有余高就加行，最多 6 行
    if (large && !narrow) {
      const list = body.querySelector('.h2-mistakes-row')?.parentElement
      while (list && list.querySelectorAll('.h2-mistakes-row').length < 6) {
        const row = list.querySelector('.h2-mistakes-row').cloneNode(true)
        list.append(row)
        if (!fits()) { row.remove(); break }
      }
    }
  }
  // 老师版：顶签右侧印「老师版」和本页各知识组的讲法提示（9pt，最多两行）
  if (document.documentElement.classList.contains('h2--teacher') && !narrow) {
    // 一组的提示印在它开头那页；整页都是上一页接过来的组，才再印一次那组的
    const shown = new Set()
    for (const page of root.querySelectorAll('.h2-page')) {
      const all = [...new Set([...page.querySelectorAll('.h2-unit[data-teach]')].map((u) => u.dataset.teach))]
      const fresh = all.filter((h) => !shown.has(h))
      const hints = fresh.length ? fresh : all
      for (const h of all) shown.add(h)
      const band = document.createElement('p')
      band.className = 'h2-teach'
      band.dataset.limitLines = '2'
      band.innerHTML = '<b>老师版</b>' + hints.map((h) => '<span>' + h.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</span>').join('')
      page.querySelector('.h2-tabs').append(band)
    }
  }
  // 大字版页尾：「大字版 第 n 页，共 N 页 · 对应标准版第 m 页」（m 由标准版分页记下，跟着单元走）
  if (large && !narrow) {
    const pages = [...root.querySelectorAll('.h2-page')]
    pages.forEach((page, i) => {
      const std = [...new Set([...page.querySelectorAll('.h2-unit[data-std]')].map((u) => Number(u.dataset.std)))].sort((a, b) => a - b)
      const range = std.length > 1 ? std[0] + '–' + std[std.length - 1] : String(std[0] ?? '')
      page.querySelector('.h2-foot').innerHTML = '<span>大字版 第 ' + (i + 1) + ' 页，共 ' + pages.length + ' 页 · 对应标准版第 ' + range + ' 页</span>'
    })
  }
}
addEventListener('load', () => document.fonts.ready.then(window.paginate))
</script>`

export function renderHandoutV2Html({ recipe, bank, stats, edition = 'student', fontBase, sansBase, interBase, palette = 'mist', only, profile = 'standard', stdPages = {} }) {
  const large = profile === 'large'
  const item = (ref) => bank.item(ref.paper, ref.no)
  const src = (it) => `<span class="h2-src">[${escapeHtml(it.source)}]</span>`
  // 每个单元带 uid（种类 + 序号）；大字版用它查标准版落在第几页（data-std）。知识框下半段沿用上半段的 uid。
  const kindCount = {}
  const unit = (kind, html, keep = false, uidOf = null) => {
    const uid = uidOf || `${kind}-${(kindCount[kind] = (kindCount[kind] || 0) + 1)}`
    const std = stdPages[uid]
    return `<div class="h2-unit h2-unit--${kind}" data-uid="${uid}"${std ? ` data-std="${std}"` : ''}${keep ? ` data-keep="${keep === true ? 'hard' : keep}"` : ''}>${html}</div>`
  }
  const header = (p) => `<header class="h2-header" data-block="页首"><p class="h2-title"><span class="h2-title-en">${escapeHtml(p.en)}</span><span class="h2-title-zh">${escapeHtml(p.zh)}</span></p><p class="h2-lead"${lim(40, 1)}>${escapeHtml(p.lead)}</p></header>`

  // ---- 考情表：由题库现算，≤ 5 行 ----
  // 考情表按什么分行：配方给了 freq.forms（正则，按顺序取第一个对上的）就用配方的，没给就按非谓语形式分
  const forms = recipe.freq.forms?.map((f) => ({ ...f, re: new RegExp(f.match, 'iu'), not: f.not ? new RegExp(f.not, 'iu') : null }))
  const classify = (answer) => {
    if (!forms) return formOf(answer)
    const a = String(answer).trim()
    const hit = forms.find((f) => f.re.test(a) && !(f.not && f.not.test(a)))
    if (!hit) throw new Error(`考情表分不出这一空：${a}`)
    return hit.form
  }
  const formRank = (form) => (forms ? forms.findIndex((f) => f.form === form) : 0)
  const byForm = new Map()
  for (const blank of stats.blanks) {
    // 配方自己分行时按官方答案分（分析里的 answer 只记一个词，which/that 会记成 which，分不出逗号后的 which）
    const form = classify(forms ? item({ paper: blank.paperId, no: blank.blankNo }).answer : blank.answer)
    if (!byForm.has(form)) byForm.set(form, [])
    byForm.get(form).push(blank)
  }
  const freqRows = [...byForm.entries()].sort((a, b) => b[1].length - a[1].length || formRank(a[0]) - formRank(b[0])).slice(0, 5).map(([form, list]) => {
    const latest = [...list].sort((a, b) => item({ paper: b.paperId, no: b.blankNo }).label.localeCompare(item({ paper: a.paperId, no: a.blankNo }).label, 'zh'))[0]
    return { form, count: list.length, where: recipe.freq.where[form] || '', rep: item({ paper: latest.paperId, no: latest.blankNo }).source, ref: `${latest.paperId}:${latest.blankNo}` }
  })
  const freqLarge = `<section class="h2-freq" data-block="考情表"><div class="h2-freq-list">${freqRows.map((r) => `<div class="h2-freq-item">
    <p class="h2-freq-form"${lim(0, 1)}><span class="h2-freq-name" lang="en">${escapeHtml(r.form)}</span>考过 <span class="h2-freq-count">${r.count}</span> 次</p>
    <p class="h2-freq-line" data-ref="${r.ref}"${lim(0, 1)}><span class="h2-freq-key" data-label>${escapeHtml(recipe.freq.cols[3])}</span><span class="h2-src">[${escapeHtml(r.rep)}]</span></p>
    <p class="h2-freq-line"${lim(0, 1)}><span class="h2-freq-key" data-label>${escapeHtml(recipe.freq.cols[2])}</span>${inline(r.where)}</p></div>`).join('')}</div>
    <p class="h2-freq-caption">${escapeHtml(recipe.freq.caption)}</p></section>`
  const freq = large ? freqLarge : `<section class="h2-freq" data-block="考情表"><table class="h2-freq-table"><thead><tr>${recipe.freq.cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead>
    <tbody>${freqRows.map((r) => `<tr><th scope="row" lang="en">${escapeHtml(r.form)}</th><td><span class="h2-freq-count">${r.count}</span> 次</td><td>${inline(r.where)}</td><td data-ref="${r.ref}"><span class="h2-src">[${escapeHtml(r.rep)}]</span></td></tr>`).join('')}</tbody></table>
    <p class="h2-freq-caption">${escapeHtml(recipe.freq.caption)}</p></section>`

  // ---- 知识组 ----
  let exampleNo = 0
  let cautionCount = 0
  const caution = (text) => {
    cautionCount += 1
    return `<aside class="h2-caution" data-block="易错提醒"><span class="h2-caution-label" data-label>易错提醒</span>${inline(text)}</aside>`
  }
  // 条目两行固定结构：第一行小标 + 结构骨架（黑体 Medium）；第二行真题片段（Termes，非谓语形式加粗）。
  // 片段必须是原句里的一段原文、并且含这一空的答案，否则报错（不许拿省略号硬截）。
  const entry = (e) => {
    if (e.mark === 'real') {
      const it = item(e.ref)
      const sentence = bank.sentenceHtml(it, { mode: 'filled' }).replace(/<[^>]+>/gu, '')
      if (!sentence.includes(e.snip)) throw new Error(`真题片段不是原句里的一段：${e.ref.paper} ${e.ref.no}「${e.snip}」`)
      // 片段里要有官方答案之一（语料只印第一个写法）
      const word = it.answers.find((w) => e.snip.includes(w))
      if (!word) throw new Error(`真题片段里没有答案 ${it.answer}：${e.ref.paper} ${e.ref.no}`)
      const at = e.snip.indexOf(word)
      const snip = `${escapeHtml(e.snip.slice(0, at))}<b>${escapeHtml(word)}</b>${escapeHtml(e.snip.slice(at + word.length))}`
      return `<li class="h2-entry h2-entry--real"><p class="h2-entry-skel"${lim(0, 1)}><span class="h2-mark h2-mark--real" data-label data-ref="${e.ref.paper}:${e.ref.no}" data-answer-word="${escapeHtml(word)}">真题</span>${inline(e.skel)}</p><p class="h2-entry-snip" lang="en"${lim(0, 1)}>${snip}</p></li>`
    }
    return `<li class="h2-entry"><p class="h2-entry-skel"${lim(0, 1)}><span class="h2-mark h2-mark--std">常见</span>${inline(e.skel)}</p></li>`
  }
  // 老师版（规划线程 12-11）：和学生版逐页相同，只加三样不改分页的东西——顶签右侧讲法提示、练习空位里的答案、出处行右端的考点短标
  const teacher = edition === 'teacher'
  if (teacher) {
    for (const [i, g] of recipe.groups.entries()) {
      const han = (String(g.teach || '').match(/\p{Script=Han}/gu) || []).length
      if (!g.teach) throw new Error(`老师版缺第 ${i + 1} 组讲法提示 teach`)
      if (han > 30) throw new Error(`第 ${i + 1} 组讲法提示 ${han} 个汉字 > 30`)
    }
    for (const r of recipe.practice.flatMap((g) => g.items)) if (!r.tag) throw new Error(`老师版缺练习考点短标 tag：${r.paper} ${r.no}`)
  }
  const groups = recipe.groups.map((group, gi) => {
    const entriesHtml = (card) => (card.entries?.length ? `<ul class="h2-entries">${card.entries.map(entry).join('')}</ul>` : '')
    const subcard = (card) => `<div class="h2-subcard${card.table ? ' h2-subcard--wide' : ''}"><p class="h2-subcard-label"${lim(card.table ? 0 : 14, 1)}>${inline(card.label)}</p>${card.diagram ? timeline(large ? { W: 571.8, k: 16 / 9 } : {}) : card.table ? decisionTable(card.table) + entriesHtml(card) : entriesHtml(card)}</div>`
    const tabHtml = inline(group.title.replace(/^(to do|doing|done|having done)/u, '<en>$1</en>'))
    const cards = group.cards.map(subcard).join('')
    const legend = group.legend ? '<p class="h2-kbox-legend"><span class="h2-mark h2-mark--real">真题</span>题库测试样卷里考过</p>' : ''
    const kbox = `<section class="h2-kbox" data-block="知识框"><p class="h2-kbox-tab"${lim(18, 1)}>${inline(group.title.replace(/^(to do|doing|done|having done)/u, '<en>$1</en>'))}</p>${legend}<div class="h2-subcards">${cards}</div></section>`
    const units = []
    if (large) {
      // 大字版：上半段（骑沿标签、图例、第一张子卡）和下半段（其余子卡）是两个单元，只许在这里断页；
      // 下半段落到新页的页首时显示重印的骑沿标签「（续）」。
      const [first, ...rest] = group.cards
      const uid = `kbox-${(kindCount.kbox || 0) + 1}`
      units.push(unit('kbox', `<section class="h2-kbox" data-block="知识框"><p class="h2-kbox-tab"${lim(18, 1)}>${tabHtml}</p>${legend}<div class="h2-subcards">${subcard(first)}</div></section>`))
      if (rest.length) units.push(unit('kboxcont', `<section class="h2-kbox" data-block="知识框"><p class="h2-kbox-tab h2-kbox--cont-tab"${lim(18, 1)}>${tabHtml}（续）</p><div class="h2-subcards">${rest.map(subcard).join('')}</div></section>`, 'soft', uid))
    } else units.push(unit('kbox', kbox, 'soft'))
    const it = item(group.example)
    exampleNo += 1
    const example = `<section class="h2-example" data-block="例题叠盒"><div class="h2-example-top"><p class="h2-example-meta"><span class="h2-example-no" data-label>例 ${exampleNo}</span>${src(it)}</p>
      <p class="h2-example-stem" lang="en">${withBlankTier(stripBullet(bank.sentenceHtml(it, { mode: 'blank' })), it.answer)}</p></div>
      <p class="h2-example-ana h2-exp"${lim(0, 2)}><span class="h2-ana-tag" data-label>解析</span><b class="h2-ana-word" lang="en" data-answer>${escapeHtml(it.answer)}</b>　${inline(group.example.analysis)}</p></section>`
    units.push(unit('example', example + (group.caution && !group.contrast ? caution(group.caution) : '')))
    if (group.contrast) {
      const card = (ref, label) => {
        const c = item(ref)
        return `<div class="h2-ccard" data-block="对比卡"><p class="h2-ccard-head"><span class="h2-ccard-label" data-label>${label}</span>${src(c)}</p><p class="h2-ccard-stem" lang="en">${bank.sentenceHtml(c, { mode: 'filled' })}</p></div>`
      }
      units.push(unit('contrast', `<div class="h2-contrast"${large ? ' data-block="对比卡组"' : ''}>${card(group.contrast.a, '对比 A')}${card(group.contrast.b, '对比 B')}</div>${caution(group.contrast.caution)}`))
    }
    // 知识组的单元带组号；老师版再带讲法提示，分页后印到这一页顶签右侧
    return units.map((u) => u.replace('<div class="h2-unit', `<div data-group="${gi + 1}"${teacher ? ` data-teach="${escapeHtml(group.teach)}"` : ''} class="h2-unit`)).join('')
  })
  // 考法归纳：标题行 + 四步 2×2；每格规则 ≤ 24 个汉字（只数汉字，英文词不算）
  for (const s of recipe.star.steps) {
    const han = (s.rule.match(/\p{Script=Han}/gu) || []).length
    if (han > 24) throw new Error(`考法归纳第 ${s.no} 步规则 ${han} 个汉字 > 24`)
  }
  const steps = recipe.star.steps.map((s) => `<div class="h2-step"><p class="h2-step-head"${lim(0, 1)}><span class="h2-step-no">${s.no}</span>${escapeHtml(s.name)}</p><p class="h2-step-rule"${lim(0, 1)}>${inline(s.rule)}</p></div>`).join('')
  const star = unit('star', `<aside class="h2-star" data-block="星标归纳">${STAR}<p class="h2-star-title" data-label>考法归纳<span>${escapeHtml(recipe.star.title)}</span></p><div class="h2-steps">${steps}</div></aside>`)

  // ---- 练习：题号连续，练习页不出现任何答案 ----
  let qNo = 0
  const answerSections = []
  const practiceUnits = recipe.practice.map((group) => {
    const answers = []
    const items = group.items.map((ref) => {
      const it = item(ref)
      qNo += 1
      answers.push({ no: qNo, answer: it.answer, exp: ref.exp, ref })
      let stem = withBlankTier(stripBullet(bank.sentenceHtml(it, { mode: 'blank' })), it.answer)
      // 老师版：答案压在空位横线上方（一空两答只印第一个），出处行右端印考点短标；都绝对定位，不改分页
      if (teacher) stem = stem.replace(/(<span class="practice-blank[^"]*">)(<\/span>)/u, `$1<span class="h2-blank-key" lang="en">${escapeHtml(it.corpusAnswer)}</span>$2`)
      const tag = teacher ? `<span class="h2-qtag" data-label>${escapeHtml(ref.tag)}</span>` : ''
      return unit('q', `<div class="h2-q" data-block="练习题"><span class="h2-qno" data-label>${qNo}</span><div class="h2-qbody">${src(it)}${tag}<p class="h2-qstem" lang="en">${stem}</p></div></div>`)
    })
    answerSections.push({ label: group.label, answers })
    const bar = `<div class="h2-gbar" data-block="题组标"><span class="h2-gpill" data-label>${escapeHtml(group.label)}</span><span class="h2-gline"></span></div>`
    return [unit('group', bar, true), ...items].join('')
  })
  const sources = new Set([
    ...recipe.groups.flatMap((g) => [g.example, ...(g.contrast ? [g.contrast.a, g.contrast.b] : [])]),
    ...recipe.practice.flatMap((g) => g.items),
  ].map((ref) => item(ref).label))
  const total = qNo
  const recallFour = `<section class="h2-recall" data-block="写四步"><p class="h2-recall-title" data-label>${escapeHtml(recipe.recall.title)}</p>
        <ol class="h2-recall-list">${[1, 2, 3, 4].map((n) => `<li class="h2-recall-item"><span class="h2-recall-no">${n}</span><span class="h2-line"></span></li>`).join('')}</ol></section>`
  const mistakes = `<section class="h2-recall" data-block="我的错题"><p class="h2-recall-title" data-label>${escapeHtml(recipe.recall.mistakes.title)}</p>
        <div class="h2-mistakes-head">${recipe.recall.mistakes.cols.map((c) => `<span>${escapeHtml(c)}</span>`).join('')}</div>
        ${'<div class="h2-mistakes-row"><span class="h2-line"></span><span class="h2-line"></span></div>'.repeat(recipe.recall.mistakes.rows)}</section>`
  const score = `<p class="h2-score" data-block="得分条">得分 <span class="h2-fill"></span> / ${total}</p>`
  const colophon = `<footer class="h2-colophon" data-block="版本行"><div><p>${escapeHtml(recipe.product)}　${escapeHtml(recipe.series)}　${escapeHtml(recipe.topic)}　${escapeHtml(recipe.edition)}（${escapeHtml(recipe.colophon.review)}）　题目出自 ${sources.size} 套真题，每题注明出处</p>
      <p>${escapeHtml(recipe.colophon.errata)}。${escapeHtml(recipe.colophon.rights)}</p></div>
      <div class="h2-qr"><span class="h2-qr-box">二维码位</span><span>手机上看本讲义和答案</span></div></footer>`
  // 大字版页尾块拆成两个单元：「得分条 + 写四步」「我的错题 + 版本行」；我的错题在所在页有余高时加行（分页脚本里，最多 6 行）
  const tail = large
    ? unit('tail', `${score}<div class="h2-recall-row">${recallFour}</div>`) + unit('tail2', `<div class="h2-recall-row">${mistakes}</div>${colophon}`, false, 'tail-1')
    : unit('tail', `${score}<div class="h2-recall-row">${recallFour}${mistakes}</div>${colophon}`)

  // ---- 答案流 ----
  const answerUnits = answerSections.map((s) => [
    unit('banner', `<p class="h2-ans-banner" data-block="答案分节条">${escapeHtml(s.label)}</p>`, true),
    ...s.answers.map((a) => unit('ans', `<div class="h2-ans-item" data-block="答案"><span class="h2-ans-no">${a.no}</span><p class="h2-ans-body"${lim(0, 2)}><b class="h2-ans-key" lang="en" data-answer>${escapeHtml(a.answer)}</b><span class="h2-ans-exp h2-exp">${inline(a.exp)}</span></p></div>`)),
  ].join(''))

  const book = `${recipe.product} · ${recipe.series}`
  const flow = (kind, p, edge, units) => `<div class="h2-flow" data-kind="${kind}" data-tab="${escapeHtml(p.tab)}" data-foot="${escapeHtml(`${recipe.topicEn} — ${p.foot}`)}" data-book="${escapeHtml(book)}"${large ? ' data-tab2="大字版 · 正文 16 磅"' : ''}${edge ? ` data-edge="${edge}"` : ''}>${header(p)}<div class="h2-flow-units">${units}</div></div>`
  const flows = [
    ['study', flow('study', recipe.pages.study, '', unit('freq', freq) + star + groups.join(''))],
    ['practice', flow('practice', recipe.pages.practice, 'stripe', practiceUnits.join('') + tail)],
    ['answers', flow('answers', recipe.pages.answers, 'solid', answerUnits.join(''))],
  ].filter(([kind]) => !only || only.includes(kind)).map(([, html]) => html)
  return {
    cautionCount,
    html: `<!DOCTYPE html>
<html lang="zh-CN" class="h2 h2--${edition} h2--${palette}${profile !== 'standard' ? ` h2--${profile}` : ''}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(`${recipe.topic} 讲义 v2 ${edition === 'teacher' ? '老师版' : '学生版'}${large ? ' 大字版' : profile === 'gb12' ? ' 12pt 试排' : ''}`)}</title>
<style>${handoutV2Styles({ fontBase, sansBase, interBase, palette, profile })}</style></head>
<body><div class="h2-flows">${flows.join('')}</div><main class="h2-pages"></main>${PAGINATE_SCRIPT}</body></html>`,
  }
}
