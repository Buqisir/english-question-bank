#!/usr/bin/env node
// 獭石讲义 v2 学生版样张：按规划线程 12-11《獭石讲义 v2 改版说明》排非谓语讲义。
// 出 PDF、每页总览、灰度总览、手机截图、report.json；加 --compare 另出配色对照图（讲解第 2 页：雾薄荷版 / Owner 参考件原色板）。只读仓库测试样卷。
// 门禁：v2 规格的硬规则 + 构件双向登记；任何一条不过退出码为 1。
// 用法：scripts/official-products/fetch-sans-font.sh && node scripts/official-products/build-handout-v2.mjs [输出目录]
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { officialComponentByClass } from '../../server/exports/official-products/components.mjs'
import { createBank } from '../../server/exports/official-products/bank.mjs'
import { renderHandoutV2Html } from '../../server/exports/official-products/handout-v2.mjs'
import { HANDOUT_V2, HANDOUT_V2_PALETTES, handoutV2Styles } from '../../server/exports/official-products/handout-v2-styles.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const args = process.argv.slice(2)
const compare = args.includes('--compare')
const out = path.resolve(args.find((a) => !a.startsWith('--')) || path.join(root, 'tmp/official-products/handout-v2'))
mkdirSync(path.join(out, 'html'), { recursive: true })
const fontBase = pathToFileURL(path.join(root, 'app/public/fonts/paper')).href + '/'
const sansBase = pathToFileURL(path.join(root, 'data/official-fonts/source-han-sans')).href + '/'
const interBase = pathToFileURL(path.join(root, 'data/official-fonts/inter')).href + '/'
const zhFont = path.join(root, 'data/official-fonts/source-han-sans/SourceHanSansCN-Medium.otf')
const paperAssetsDir = path.join(root, 'test-fixtures/retired-paper-assets')
const paperIds = readdirSync(paperAssetsDir).filter((id) => {
  try { readFileSync(path.join(paperAssetsDir, id, 'latest/analyses/grammar-fill-analysis-v1.json')); return true } catch { return false }
}).sort()
const recipe = JSON.parse(readFileSync(path.join(root, 'scripts/official-products/samples/handout-nonfinite-v2.json'), 'utf8'))
const bank = createBank(paperAssetsDir)
const stats = bank.facetStats(recipe.facet, paperIds)
const base = { recipe, bank, stats, edition: 'student', fontBase, sansBase, interBase }
const docs = {
  student: renderHandoutV2Html(base),
  // Owner 12-11 定用雾薄荷色板；参考件原色板的对照只在加 --compare 时出
  ...(compare ? { 'study-reference-palette': renderHandoutV2Html({ ...base, palette: 'reference', only: ['study'] }) } : {}),
}
const report = { generatedAt: new Date().toISOString(), out, spec: recipe.spec, stats: { papers: stats.paperCount, papersWith: stats.papersWith, blanks: stats.blanks.length }, editions: {}, checks: {} }

// ---- 构件双向登记 ----
const unknownClasses = new Set()
for (const { html } of Object.values(docs)) {
  for (const m of html.replace(/<style>[\s\S]*?<\/style>/u, '').replace(/<script>[\s\S]*?<\/script>/u, '').matchAll(/class="([^"]*)"/gu)) {
    for (const c of m[1].split(/\s+/u).filter(Boolean)) if (!officialComponentByClass.has(c)) unknownClasses.add(c)
  }
}
// 分页脚本里拼出来的类名
for (const c of ['h2-page', 'h2-page--study', 'h2-page--practice', 'h2-page--answers', 'h2-tab', 'h2-edge', 'h2-edge--stripe', 'h2-edge--solid', 'h2-body', 'h2-foot', 'h2-foot-type', 'h2-unit--first']) if (!officialComponentByClass.has(c)) unknownClasses.add(c)
const css = handoutV2Styles({ fontBase: '', sansBase: '', interBase: '' }).split('@font-face').at(-1)
  .replace(/url\([^)]*\)/gu, '').replace(/\/\*[\s\S]*?\*\//gu, '').replace(/content:\s*"[^"]*"/gu, '')
const unknownSelectors = [...new Set([...css.matchAll(/\.([a-z][a-z0-9-]*(?:--[a-z0-9-]+)?)/gu)].map((m) => m[1]))]
  .filter((c) => !officialComponentByClass.has(c) && !/^\d/u.test(c))
report.checks.componentClasses = { unknownClasses: [...unknownClasses], unknownSelectors }

// ---- 页面里量 ----
function measure(spec) {
  const pxPerPt = 4 / 3
  const g = spec.gridPt * pxPerPt
  const mm = (px) => px / 96 * 25.4
  const hex = (rgb) => { const m = rgb.match(/[\d.]+/gu); return m ? `#${m.slice(0, 3).map((n) => Math.round(Number(n)).toString(16).padStart(2, '0')).join('').toUpperCase()}` : rgb }
  const alpha = (rgb) => { const m = rgb.match(/[\d.]+/gu); return m && m.length > 3 ? Number(m[3]) : 1 }
  const allowed = new Set(Object.values(spec.palette).map((c) => c.toUpperCase()))
  const lum = (h) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] }
  const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const s = getComputedStyle(e); if (alpha(s.backgroundColor) > 0) return hex(s.backgroundColor) } return '#FFFFFF' }
  const fails = { fontSize: [], grid: [], width: [], outside: [], color: [], border: [], limits: [], fill: [], sources: [], answers: [], align: [], lineChars: [], contrast: [], labels: [], real: [] }
  const label = (el) => `${el.className && typeof el.className === 'string' ? `.${el.className.split(' ')[0]}` : el.tagName.toLowerCase()} 「${(el.textContent || '').trim().slice(0, 18)}」`
  const pages = [...document.querySelectorAll('.h2-page')]
  const realRefs = []
  const splits = []
  const pageReport = pages.map((page, pi) => {
    const where = `第 ${pi + 1} 页`
    const flow = page.dataset.flow
    const body = page.querySelector('.h2-body')
    const box = body.getBoundingClientRect()
    const kids = [...body.children]
    const lowest = Math.max(...kids.map((el) => el.getBoundingClientRect().bottom))
    const tail = body.querySelector('.h2-unit--tail')
    // 用掉的高度：页尾单元靠 margin-top:auto 沉底，按它自然的位置算
    const natural = tail ? (tail.previousElementSibling ? tail.previousElementSibling.getBoundingClientRect().bottom : box.top) + tail.getBoundingClientRect().height + parseFloat(getComputedStyle(tail).paddingTop) * 0 : lowest
    const spareMm = Number(mm(box.bottom - lowest).toFixed(1))
    const usedShare = (Math.min(natural, box.bottom) - box.top) / box.height
    for (const el of page.querySelectorAll('*')) {
      const s = getComputedStyle(el)
      if (el instanceof SVGElement && el.tagName !== 'svg') {
        for (const v of [s.fill, s.stroke]) if (v && v !== 'none' && alpha(v) > 0 && !allowed.has(hex(v))) fails.color.push(`${where} svg ${el.tagName} ${hex(v)}`)
        if (el.tagName === 'text') {
          const svg = el.ownerSVGElement; const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width
          const pt = parseFloat(s.fontSize) * scale / pxPerPt
          if (pt < 8.95 || !spec.sizesPt.some((p) => Math.abs(pt - p) < 0.15)) fails.fontSize.push(`${where} 图内字 「${el.textContent}」 ${pt.toFixed(2)}pt`)
        }
        continue
      }
      const r = el.getBoundingClientRect()
      const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
      // 1 字号（集合内，最小 9pt）
      if (hasText && !spec.sizesPt.some((p) => Math.abs(parseFloat(s.fontSize) - p * pxPerPt) < 0.05)) fails.fontSize.push(`${where} ${label(el)} ${(parseFloat(s.fontSize) / pxPerPt).toFixed(2)}pt`)
      // 2 竖向尺寸是格的整数倍
      for (const prop of ['marginTop', 'marginBottom', 'paddingTop', 'paddingBottom', 'lineHeight']) {
        const v = parseFloat(s[prop])
        if (!Number.isFinite(v) || v === 0) continue
        if (prop === 'marginTop' && el.classList.contains('h2-unit--tail')) continue
        if (prop.startsWith('padding') && el.classList.contains('h2-unit--tail') === false && false) continue
        if (Math.abs(v / g - Math.round(v / g)) > 0.01) fails.grid.push(`${where} ${label(el)} ${prop} ${(v / pxPerPt).toFixed(2)}pt`)
      }
      // 4 版心外：顶签、页脚、边条和易错提醒的底条本身除外（易错提醒的字要在版心里）
      if (!el.closest('.h2-tab, .h2-foot, .h2-edge') && !el.classList.contains('h2-caution') && el !== body && r.width && r.height
        && (r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5)) fails.outside.push(`${where} ${label(el)}`)
      // 5 颜色只来自令牌
      const used = []
      if (hasText) used.push(s.color)
      if (alpha(s.backgroundColor) > 0) used.push(s.backgroundColor)
      for (const m of s.backgroundImage.matchAll(/rgba?\([^)]*\)/gu)) if (alpha(m[0]) > 0) used.push(m[0])
      const borders = ['Top', 'Right', 'Bottom', 'Left'].filter((side) => parseFloat(s[`border${side}Width`]) > 0)
      for (const side of borders) used.push(s[`border${side}Color`])
      for (const v of used) if (!allowed.has(hex(v))) fails.color.push(`${where} ${label(el)} ${hex(v)}`)
      // 6 只许令牌里的细边：0.5–0.75pt
      for (const side of borders) {
        const w = parseFloat(s[`border${side}Width`])
        if (w < 0.5 * pxPerPt - 0.1 || w > 0.75 * pxPerPt + 0.1) fails.border.push(`${where} ${label(el)} ${side} ${(w / pxPerPt).toFixed(2)}pt`)
      }
      // 11 左对齐、不断词
      if (!['start', 'left', '-webkit-left'].includes(s.textAlign) || s.hyphens === 'auto') fails.align.push(`${where} ${label(el)} ${s.textAlign} ${s.hyphens}`)
    }
    // 3 块宽：出血的易错提醒和子卡里的图解除外
    const blocks = [...page.querySelectorAll('[data-block]')].map((el) => ({ name: el.dataset.block, widthMm: Number(mm(el.getBoundingClientRect().width).toFixed(1)) }))
    for (const b of blocks) if (!['易错提醒', '图解'].includes(b.name) && !spec.widthsMm.some((w) => Math.abs(b.widthMm - w) < 0.3)) fails.width.push(`${where} ${b.name} ${b.widthMm} mm`)
    // 8 放得下；非末页用掉的高度 ≥ 70%
    const lastOfFlow = !pages[pi + 1] || pages[pi + 1].dataset.flow !== flow
    if (spareMm < -0.3) fails.fill.push(`${where} 溢出 ${-spareMm} mm`)
    if (!lastOfFlow && usedShare < spec.fillMin) fails.fill.push(`${where} 只用了 ${(usedShare * 100).toFixed(0)}%`)
    // 9 字数、行数上限
    for (const el of page.querySelectorAll('[data-limit-chars], [data-limit-lines]')) {
      const chars = [...el.textContent.replace(/\s+/gu, '')].reduce((n, ch) => n + (/[⺀-￯]/u.test(ch) ? 1 : 0.5), 0)
      // 行数：文字框按竖向中心聚类，相差不到半行算同一行（中英混排基线不同）
      const centers = []
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) { const rg = document.createRange(); rg.selectNodeContents(n); for (const rr of rg.getClientRects()) if (rr.width > 0) centers.push((rr.top + rr.bottom) / 2) }
      centers.sort((a, b) => a - b)
      const half = parseFloat(getComputedStyle(el).lineHeight) / 2 || 8
      const nLines = centers.reduce((acc, c) => { if (!acc.length || c - acc.at(-1) > half) acc.push(c); return acc }, []).length
      if (el.dataset.limitChars && chars > Number(el.dataset.limitChars)) fails.limits.push(`${where} ${label(el)} ${chars} 字 > ${el.dataset.limitChars}`)
      if (el.dataset.limitLines && nLines > Number(el.dataset.limitLines)) fails.limits.push(`${where} ${label(el)} ${nLines} 行 > ${el.dataset.limitLines}`)
    }
    const count = (sel) => page.querySelectorAll(sel).length
    if (count('.h2-star') > 1) fails.limits.push(`${where} 星标归纳 ${count('.h2-star')} 个 > 1`)
    for (const k of page.querySelectorAll('.h2-subcard .h2-entries')) if (k.children.length > 3) fails.limits.push(`${where} 子卡 ${k.children.length} 条 > 3`)
    // 10 出处；练习页零答案
    for (const q of page.querySelectorAll('.h2-example, .h2-q, .h2-ccard')) if (!q.querySelector('.h2-src')?.textContent.trim()) fails.sources.push(`${where} ${label(q)}`)
    for (const s of page.querySelectorAll('.h2-src')) { const tops = new Set([...s.getClientRects()].map((x) => Math.round(x.top))); if (tops.size > 1) fails.sources.push(`${where} 出处断开「${s.textContent}」`) }
    if (flow === 'practice' && page.querySelector('[data-answer], .answer-fill')) fails.answers.push(`${where} 练习页出现答案`)
    // 练习题干末行不短于整行的三分之一（单句用满版心，不许只剩一两个词）
    for (const stem of page.querySelectorAll('.h2-qstem')) {
      const rg = document.createRange(); rg.selectNodeContents(stem)
      const rows = []
      for (const rr of rg.getClientRects()) {
        if (!rr.width) continue
        const c = (rr.top + rr.bottom) / 2
        const row = rows.find((x) => Math.abs(x.c - c) < 8)
        if (row) { row.l = Math.min(row.l, rr.left); row.r = Math.max(row.r, rr.right) } else rows.push({ c, l: rr.left, r: rr.right })
      }
      rows.sort((a, b) => a.c - b.c)
      const full = stem.getBoundingClientRect().width
      if (rows.length > 1 && rows.at(-1).r - rows.at(-1).l < full / 3) fails.lineChars.push(`${where} ${label(stem)} 末行只有 ${mm(rows.at(-1).r - rows.at(-1).l).toFixed(0)} mm < 整行三分之一`)
    }
    // 讲解页成段英文（例题题干、对比卡）：一行 ≤ 80 字符；题干最大行宽 141 mm。练习单句不受这条管。
    for (const stem of page.querySelectorAll('.h2-example-stem, .h2-ccard-stem')) {
      if (mm(stem.getBoundingClientRect().width) > spec.stemMaxMm + 0.3) fails.lineChars.push(`${where} 题干宽 ${mm(stem.getBoundingClientRect().width).toFixed(1)} mm`)
      const lines = new Map()
      const walker = document.createTreeWalker(stem, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        for (let i = 0; i < n.length; i += 1) {
          const rg = document.createRange(); rg.setStart(n, i); rg.setEnd(n, i + 1)
          const rr = rg.getClientRects()[0]; if (!rr) continue
          const key = [...lines.keys()].find((k) => Math.abs(k - (rr.top + rr.bottom) / 2) < 8) ?? (rr.top + rr.bottom) / 2
          lines.set(key, (lines.get(key) || 0) + 1)
        }
      }
      const longest = Math.max(0, ...lines.values())
      if (longest > spec.stemMaxChars) fails.lineChars.push(`${where} ${label(stem)} 一行 ${longest} 字符`)
    }
    // 12 标签对底对比度 ≥ 4.5；易错提醒有标签词
    for (const el of page.querySelectorAll('[data-label]')) {
      const fg = lum(hex(getComputedStyle(el).color)); const bg = lum(bgOf(el))
      const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)
      if (ratio < spec.contrastMin) fails.contrast.push(`${where} ${label(el)} ${hex(getComputedStyle(el).color)} 对 ${bgOf(el)} = ${ratio.toFixed(2)}`)
    }
    // 真题片段一行放完，不出子卡
    for (const el of page.querySelectorAll('.h2-entry-snip')) if (el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > el.closest('.h2-subcard').getBoundingClientRect().right - 2) fails.limits.push(`${where} 真题片段出了子卡「${el.textContent.slice(0, 24)}」`)
    // 考情表每行单行：单行实测约 25pt（中英混排基线把行撑高一点），两行至少 39pt，取 31pt 为界
    for (const tr of page.querySelectorAll('.h2-freq-table tbody tr')) if (tr.getBoundingClientRect().height > 31 * pxPerPt) fails.limits.push(`${where} 考情表「${tr.firstElementChild.textContent}」一行折成两行`)
    // 末页也不能只剩零头：一条流的末页至少用到 25%
    if (lastOfFlow && usedShare < 0.25) fails.fill.push(`${where} 是末页但只用了 ${(usedShare * 100).toFixed(0)}%`)
    // 解析最多两个箭头：线索 → 判断 → 答案
    for (const el of page.querySelectorAll('.h2-exp')) { const n = el.querySelectorAll('.h2-arrow').length; if (n > 2) fails.labels.push(`${where} 解析 ${n} 个箭头「${el.textContent.trim().slice(0, 16)}」`) }
    // 知识框和例题叠盒：拆开时记下来
    for (const k of page.querySelectorAll('.h2-unit--kbox')) if (!k.nextElementSibling?.classList.contains('h2-unit--example')) splits.push(`第 ${pi + 1} 页末 ${k.querySelector('.h2-kbox-tab').textContent}`)
    for (const el of page.querySelectorAll('.h2-caution')) if (el.querySelector('.h2-caution-label')?.textContent.trim() !== '易错提醒') fails.labels.push(`${where} 易错提醒没有标签词`)
    for (const el of page.querySelectorAll('.h2-caution *')) { const r = el.getBoundingClientRect(); if (r.width && r.right > box.right + 0.5) fails.outside.push(`${where} 易错提醒的字出了版心`) }
    // 13 「真题」小标：题库里这一空的答案要出现在条目里
    for (const m of page.querySelectorAll('.h2-mark--real[data-ref]')) {
      const entryText = m.closest('.h2-entry').textContent.toLowerCase()
      const word = m.dataset.answerWord.toLowerCase()
      realRefs.push({ page: pi + 1, ref: m.dataset.ref, answer: m.dataset.answerWord, ok: entryText.includes(word) })
      if (!entryText.includes(word)) fails.real.push(`${where} 真题 ${m.dataset.ref} 的答案 ${m.dataset.answerWord} 不在条目里`)
    }
    return { page: pi + 1, flow, spareMm, usedPct: Math.round(usedShare * 100), blocks: [...new Set(blocks.map((b) => b.name))] }
  })
  const totals = { cautions: document.querySelectorAll('.h2-page .h2-caution').length, contrasts: document.querySelectorAll('.h2-page .h2-contrast').length }
  const fonts = ['400 10.5pt "EQB Source Han Sans"', '500 10.5pt "EQB Source Han Sans"', '700 10.5pt "EQB Source Han Sans"', '11.5pt "EQB Termes"', '300 22pt "EQB Inter"'].map((f) => [f, document.fonts.check(f, 'A汉')])
  return { pages: pageReport, fails, fonts, totals, realRefs, splits, contentBox: [...document.querySelectorAll('.h2-body')].map((b) => { const r = b.getBoundingClientRect(); return { x: r.left, y: r.top + scrollY, w: r.width, h: r.height } }) }
}

// 浅底面积：截图里令牌浅底的像素占版心的比例
function tintShare(png, box, tints) {
  const crop = `${Math.round(box.w)}x${Math.round(box.h)}+${Math.round(box.x)}+${Math.round(box.y)}`
  let tinted = 0
  for (const tint of tints) {
    const n = execFileSync('magick', [png, '-crop', crop, '+repage', '-fuzz', '2%', '-fill', 'black', '-opaque', tint, '-fill', 'white', '+opaque', 'black', '-format', '%[fx:(1-mean)*w*h]', 'info:']).toString()
    tinted += Number(n)
  }
  return tinted / (box.w * box.h)
}

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 794, height: 1123 } })
  for (const [name, { html }] of Object.entries(docs)) {
    const palette = name === 'student' ? 'mist' : 'reference'
    const file = path.join(out, 'html', `handout-v2-${name}.html`)
    writeFileSync(file, html)
    await page.goto(pathToFileURL(file).href)
    await page.emulateMedia({ media: 'print' })
    await page.evaluate(() => document.fonts.ready)
    await page.evaluate(() => window.paginate())
    const m = await page.evaluate(measure, { ...HANDOUT_V2, palette: HANDOUT_V2_PALETTES[palette] })
    const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true })
    const pdfFile = path.join(out, `handout-v2-${name}.pdf`)
    writeFileSync(pdfFile, pdf)
    const shot = path.join(out, `.shot-${name}.png`)
    await page.screenshot({ path: shot, fullPage: true })
    const tints = HANDOUT_V2.tintKeys.map((k) => HANDOUT_V2_PALETTES[palette][k])
    const tintShares = m.contentBox.map((box) => Number(tintShare(shot, box, tints).toFixed(3)))
    rmSync(shot)
    report.editions[name] = { pdfPages: m.pages.length, pages: m.pages.map((p, i) => ({ ...p, tintShare: tintShares[i] })), fonts: m.fonts, fails: m.fails, totals: m.totals, realRefs: m.realRefs, splits: m.splits }
    const tmp = path.join(out, `.pages-${name}`)
    rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp)
    if (name === 'student') {
      execFileSync('pdftoppm', ['-r', '60', '-png', pdfFile, path.join(tmp, 'p')])
      const pngs = readdirSync(tmp).filter((f) => f.endsWith('.png')).sort().map((f) => path.join(tmp, f))
      execFileSync('montage', [...pngs, '-tile', `${Math.min(pngs.length, 4)}x`, '-geometry', '+12+12', '-background', '#d9d9d2', '-bordercolor', '#b8b8b0', '-border', '1', path.join(out, 'handout-v2-student-overview.png')])
      execFileSync('montage', [...pngs, '-tile', `${Math.min(pngs.length, 4)}x`, '-geometry', '+12+12', '-background', '#ffffff', '-bordercolor', '#999999', '-border', '1', path.join(tmp, 'all.png')])
      execFileSync('magick', [path.join(tmp, 'all.png'), '-colorspace', 'Gray', path.join(out, 'handout-v2-student-grayscale.png')])
    }
    execFileSync('pdftoppm', ['-r', '100', '-f', '2', '-l', '2', '-png', '-singlefile', pdfFile, path.join(out, `.front-${name}`)])
    rmSync(tmp, { recursive: true, force: true })
  }
  if (compare) execFileSync('montage', ['-label', '雾薄荷色板（默认）', path.join(out, '.front-student.png'), '-label', 'Owner 参考件原色板（只作对照）', path.join(out, '.front-study-reference-palette.png'),
    '-tile', '2x1', '-geometry', '+18+18', '-pointsize', '28', '-font', zhFont, '-background', '#d9d9d2', path.join(out, 'handout-v2-palette-compare.png')])
  for (const n of Object.keys(docs)) rmSync(path.join(out, `.front-${n}.png`), { force: true })

  // 手机：学生版，每条流的开头各截一张，外加讲解中段
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  const screen = await phone.newPage()
  await screen.goto(pathToFileURL(path.join(out, 'html', 'handout-v2-student.html')).href)
  await screen.evaluate(() => document.fonts.ready)
  await screen.evaluate(() => window.paginate())
  const height = await screen.evaluate(() => document.documentElement.scrollHeight)
  const width = await screen.evaluate(() => document.documentElement.scrollWidth)
  report.phone = { width, height }
  const anchors = await screen.evaluate(() => [...document.querySelectorAll('.h2-page, .h2-unit--example')].map((el) => el.getBoundingClientRect().top + scrollY))
  const picks = [...new Set(anchors.map((y) => Math.round(y)))].sort((a, b) => a - b).filter((y, i, a) => i === 0 || y - a[i - 1] > 600).slice(0, 6)
  for (const [i, top] of picks.entries()) {
    await screen.evaluate((y) => window.scrollTo(0, y), Math.min(top, height - 844))
    await screen.screenshot({ path: path.join(out, `handout-v2-student-phone-${i + 1}.png`) })
  }
  await phone.close()
} finally {
  await browser.close()
}

// 汇总门禁（学生版；配色对照只报不卡）
const e = report.editions.student
const tintFails = e.pages.filter((p) => p.tintShare > HANDOUT_V2.tintShareMax[p.flow]).map((p) => `第 ${p.page} 页 ${(p.tintShare * 100).toFixed(1)}% > ${HANDOUT_V2.tintShareMax[p.flow] * 100}%`)
const rules = {
  '1 字号（集合内，最小 9pt）': e.fails.fontSize, '2 格的整数倍': e.fails.grid, '3 块宽': e.fails.width, '4 版心外（出血构件除外）': e.fails.outside,
  '5 颜色只用令牌': e.fails.color, '6 只许令牌细边 0.5–0.75pt': e.fails.border, '7 浅底面积（讲解 55%，练习和答案 15%）': tintFails,
  '8 放得下、非末页用满 70%': e.fails.fill, '9 字数行数上限': e.fails.limits, '10 出处和练习页零答案': [...e.fails.sources, ...e.fails.answers],
  '11 左对齐不断词、讲解页英文一行 ≤ 80 字符、练习末行 ≥ 1/3': [...e.fails.align, ...e.fails.lineChars], '12 标签对比度、易错标签、解析 ≤ 2 个箭头': [...e.fails.contrast, ...e.fails.labels],
  '13 真题小标都能在题库查到': e.fails.real,
  '14 易错提醒 ≤ 3、对比卡 ≤ 2': [...(e.totals.cautions > 3 ? [`易错提醒 ${e.totals.cautions} 条`] : []), ...(e.totals.contrasts > 2 ? [`对比卡 ${e.totals.contrasts} 组`] : [])],
  '15 手机不横向溢出': report.phone.width > 390 ? [`页面宽 ${report.phone.width}px`] : [],
  字体: e.fonts.filter(([, ok]) => !ok).map(([f]) => `没加载 ${f}`),
}
report.checks.rules = rules
writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2))
console.log(`== student: ${e.pdfPages} 页 ${e.pages.map((p) => `${p.page}${p.flow[0]} 余${p.spareMm}mm 用${p.usedPct}% 浅${(p.tintShare * 100).toFixed(0)}%`).join(' | ')}`)
for (const [rule, list] of Object.entries(rules)) console.log(`  ${list.length ? '✗' : '✓'} ${rule}${list.length ? `：${list.slice(0, 6).join('；')}${list.length > 6 ? ` 等 ${list.length} 处` : ''}` : ''}`)
const ref = report.editions['study-reference-palette']
if (ref) console.log(`== 参考色板对照（只报）：${ref.pdfPages} 页，标签对比度不达标 ${ref.fails.contrast.length} 处 ${ref.fails.contrast.slice(0, 3).join('；')}`)
console.log('知识框和例题拆开:', e.splits.length ? e.splits.join('；') : '无')
console.log('真题小标:', e.realRefs.length, '条；components:', JSON.stringify(report.checks.componentClasses))
const failed = unknownClasses.size || unknownSelectors.length || Object.values(rules).some((l) => l.length)
if (failed) { console.error('门禁没过'); process.exitCode = 1 }
