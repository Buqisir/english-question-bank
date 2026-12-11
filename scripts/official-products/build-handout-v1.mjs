#!/usr/bin/env node
// 獭石讲义 v1 样张：按《獭石讲义版式规格 v1》排非谓语讲义（老师版、学生版各 5 页；克制版定稿，不再出全彩对照）；
// 出 PDF、老师版和学生版每页总览图、学生版灰度总览、学生版手机截图、report.json。只读仓库测试样卷。
// 门禁 = 规格「检查脚本钉住的硬规则」12 条 + 构件双向登记 + 每页放得下；任何一条不过退出码为 1。
// 用法：scripts/official-products/fetch-sans-font.sh && node scripts/official-products/build-handout-v1.mjs [输出目录]
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { officialComponentByClass } from '../../server/exports/official-products/components.mjs'
import { createBank } from '../../server/exports/official-products/bank.mjs'
import { renderHandoutV1Html } from '../../server/exports/official-products/handout-v1.mjs'
import { HANDOUT_V1, handoutV1Styles } from '../../server/exports/official-products/handout-v1-styles.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const out = path.resolve(process.argv[2] || path.join(root, 'tmp/official-products/handout-v1'))
mkdirSync(path.join(out, 'html'), { recursive: true })
const fontBase = pathToFileURL(path.join(root, 'app/public/fonts/paper')).href + '/'
const sansBase = pathToFileURL(path.join(root, 'data/official-fonts/source-han-sans')).href + '/'
const paperAssetsDir = path.join(root, 'test-fixtures/retired-paper-assets')
const paperIds = readdirSync(paperAssetsDir).filter((id) => {
  try { readFileSync(path.join(paperAssetsDir, id, 'latest/analyses/grammar-fill-analysis-v1.json')); return true } catch { return false }
}).sort()
const recipe = JSON.parse(readFileSync(path.join(root, 'scripts/official-products/samples/handout-nonfinite-v1.json'), 'utf8'))
const bank = createBank(paperAssetsDir)
const stats = bank.facetStats(recipe.facet, paperIds)
const docs = {
  teacher: renderHandoutV1Html({ recipe, bank, stats, edition: 'teacher', fontBase, sansBase }),
  student: renderHandoutV1Html({ recipe, bank, stats, edition: 'student', fontBase, sansBase }),
}
const report = { generatedAt: new Date().toISOString(), out, spec: recipe.spec, stats: { papers: stats.paperCount, papersWith: stats.papersWith, blanks: stats.blanks.length }, editions: {}, checks: {} }

// ---- 构件双向登记 ----
const unknownClasses = new Set()
for (const html of Object.values(docs)) {
  for (const m of html.replace(/<style>[\s\S]*?<\/style>/u, '').matchAll(/class="([^"]*)"/gu)) {
    for (const c of m[1].split(/\s+/u).filter(Boolean)) if (!officialComponentByClass.has(c)) unknownClasses.add(c)
  }
}
const css = handoutV1Styles({ fontBase: '', sansBase: '' }).split('@font-face').at(-1)
  .replace(/url\([^)]*\)/gu, '').replace(/\/\*[\s\S]*?\*\//gu, '').replace(/content:\s*"[^"]*"/gu, '')
const unknownSelectors = [...new Set([...css.matchAll(/\.([a-z][a-z0-9-]*(?:--[a-z0-9-]+)?)/gu)].map((m) => m[1]))]
  .filter((c) => !officialComponentByClass.has(c) && !/^\d/u.test(c))
report.checks.componentClasses = { unknownClasses: [...unknownClasses], unknownSelectors }

// ---- 页面里量：规格硬规则 1–6、8–12（第 7 条按截图数像素）----
function measure(spec) {
  const pxPerPt = 4 / 3
  const g = spec.gridPt * pxPerPt
  const mm = (px) => px / 96 * 25.4
  const hex = (rgb) => { const m = rgb.match(/[\d.]+/gu); return m ? `#${m.slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase()}` : rgb }
  const alpha = (rgb) => { const m = rgb.match(/[\d.]+/gu); return m && m.length > 3 ? Number(m[3]) : 1 }
  const allowed = new Set(Object.values(spec.colors).map((c) => c.toUpperCase()))
  const lum = (h) => { const [r, gg, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); const y = (0.299 * r + 0.587 * gg + 0.114 * b) / 255; return y <= 0.03928 ? y / 12.92 : ((y + 0.055) / 1.055) ** 2.4 }
  const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const s = getComputedStyle(e); if (alpha(s.backgroundColor) > 0) return hex(s.backgroundColor) } return '#FFFFFF' }
  const fails = { fontSize: [], grid: [], width: [], outside: [], color: [], border: [], limits: [], sources: [], answers: [], align: [], contrast: [], caution: [] }
  const label = (el) => `${el.className && typeof el.className === 'string' ? `.${el.className.split(' ')[0]}` : el.tagName.toLowerCase()} 「${(el.textContent || '').trim().slice(0, 18)}」`
  const pages = [...document.querySelectorAll('.hv-page')]
  const pageReport = pages.map((page, pi) => {
    const body = page.querySelector('.hv-body')
    const box = body.getBoundingClientRect()
    const kids = [...body.children].filter((el) => !el.classList.contains('hv-spacer'))
    const lowest = Math.max(...kids.map((el) => el.getBoundingClientRect().bottom))
    // 余量 = 版心底到最低一块的距离 + 弹性空白（把术语、版本行推到页底的 spacer）的高
    const flex = [...body.querySelectorAll(':scope > .hv-spacer')].reduce((n, el) => n + el.getBoundingClientRect().height, 0)
    const spareMm = Number(mm(box.bottom - lowest + flex).toFixed(1))
    for (const el of page.querySelectorAll('*')) {
      if (el instanceof SVGElement && el.tagName !== 'svg') {
        const s = getComputedStyle(el)
        for (const v of [s.fill, s.stroke]) if (v && v !== 'none' && alpha(v) > 0 && !allowed.has(hex(v))) fails.color.push(`第 ${pi + 1} 页 svg ${el.tagName} ${hex(v)}`)
        continue
      }
      const s = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
      // 1 字号
      if (hasText && !spec.sizesPt.some((p) => Math.abs(parseFloat(s.fontSize) - p * pxPerPt) < 0.05)) fails.fontSize.push(`第 ${pi + 1} 页 ${label(el)} ${(parseFloat(s.fontSize) / pxPerPt).toFixed(2)}pt`)
      // 2 行距、段距、内边距是格的整数倍
      for (const prop of ['marginTop', 'marginBottom', 'paddingTop', 'paddingBottom', 'lineHeight']) {
        const v = parseFloat(s[prop])
        if (!Number.isFinite(v) || v === 0) continue
        if (Math.abs(v / g - Math.round(v / g)) > 0.01) fails.grid.push(`第 ${pi + 1} 页 ${label(el)} ${prop} ${(v / pxPerPt).toFixed(2)}pt`)
      }
      // 4 版心外：页眉、页码、练习页边条除外
      if (!el.closest('.hv-running, .hv-folio, .hv-edge') && el !== body && r.width && r.height
        && (r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5)) fails.outside.push(`第 ${pi + 1} 页 ${label(el)}`)
      // 5 颜色
      const used = []
      if (hasText) used.push(s.color)
      if (alpha(s.backgroundColor) > 0) used.push(s.backgroundColor)
      for (const m of s.backgroundImage.matchAll(/rgba?\([^)]*\)/gu)) if (alpha(m[0]) > 0) used.push(m[0])
      const borders = ['Top', 'Right', 'Bottom', 'Left'].filter((side) => parseFloat(s[`border${side}Width`]) > 0)
      for (const side of borders) used.push(s[`border${side}Color`])
      for (const v of used) if (!allowed.has(hex(v))) fails.color.push(`第 ${pi + 1} 页 ${label(el)} ${hex(v)}`)
      // 6 不画实线边框：书写线、勾选框、空、易错左条除外
      if (borders.length) {
        const ok = el.matches('.hv-line, .hv-fill, .practice-blank') ? borders.every((b) => b === 'Bottom')
          : el.matches('.hv-box') ? true
            : false
        if (!ok) fails.border.push(`第 ${pi + 1} 页 ${label(el)} ${borders.join('/')}`)
      }
      // 11 左对齐、不断词
      if (!['start', 'left', '-webkit-left'].includes(s.textAlign) || s.hyphens === 'auto') fails.align.push(`第 ${pi + 1} 页 ${label(el)} ${s.textAlign} ${s.hyphens}`)
    }
    // 3 块宽
    const blocks = [...page.querySelectorAll('[data-block]')].map((el) => ({ name: el.dataset.block, widthMm: Number(mm(el.getBoundingClientRect().width).toFixed(1)) }))
    for (const b of blocks) if (!spec.widthsMm.some((w) => Math.abs(b.widthMm - w) < 0.3)) fails.width.push(`第 ${pi + 1} 页 ${b.name} ${b.widthMm} mm`)
    // 9 字数、行数上限
    for (const el of page.querySelectorAll('[data-limit-chars], [data-limit-lines]')) {
      // 上限按汉字计：一个汉字或全角标点算 1，拉丁字母、数字和半角符号算 0.5。
      const chars = [...el.textContent.replace(/\s+/gu, '')].reduce((n, ch) => n + (/[\u2E80-\uFFEF]/u.test(ch) ? 1 : 0.5), 0)
      const lh = parseFloat(getComputedStyle(el).lineHeight)
      const nLines = Math.round(el.getBoundingClientRect().height / lh)
      if (el.dataset.limitChars && chars > Number(el.dataset.limitChars)) fails.limits.push(`第 ${pi + 1} 页 ${label(el)} ${chars} 字 > ${el.dataset.limitChars}`)
      if (el.dataset.limitLines && nLines > Number(el.dataset.limitLines)) fails.limits.push(`第 ${pi + 1} 页 ${label(el)} ${nLines} 行 > ${el.dataset.limitLines}`)
    }
    const count = (sel) => page.querySelectorAll(sel).length
    const within = (name, n, lo, hi) => { if (n && (n < lo || n > hi)) fails.limits.push(`第 ${pi + 1} 页 ${name} ${n} 个，规格 ${lo}–${hi}`) }
    within('边注', count('.hv-note'), 0, 3)
    within('例题卡', count('.hv-example'), 1, 3)
    for (const p of page.querySelectorAll('.hv-panel')) within('面板里的卡片', p.querySelectorAll('.hv-card').length, 2, 6)
    for (const t of page.querySelectorAll('.hv-terms')) within('本页术语', t.querySelectorAll('.hv-term').length, 1, 5)
    for (const q of page.querySelectorAll('.hv-quiz')) within('快测问题', q.querySelectorAll('.hv-quiz-item').length, 3, 6)
    for (const h of page.querySelectorAll('.hv-howto')) within('怎么答条数', h.children.length, 1, 4)
    for (const p of page.querySelectorAll('.hv-body p')) {
      if (Math.abs(parseFloat(getComputedStyle(p).fontSize) - 10.5 * pxPerPt) > 0.05) continue
      const n = Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight))
      if (n > 6) fails.limits.push(`第 ${pi + 1} 页 正文一段 ${n} 行 > 6 ${label(p)}`)
    }
    // 10 出处；答案只在答案页和老师版
    for (const q of page.querySelectorAll('.hv-example, .hv-practice-item')) if (!q.querySelector('.hv-source')?.textContent.trim()) fails.sources.push(`第 ${pi + 1} 页 ${label(q)}`)
    if (!document.documentElement.classList.contains('hv--teacher') && page.dataset.template !== 'answer' && page.querySelector('[data-answer], .answer-fill')
      && !page.querySelector('.hv-steps .answer-fill, .hv-caution .answer-fill')) fails.answers.push(`第 ${pi + 1} 页有答案`)
    for (const a of page.querySelectorAll('.hv-example .answer-fill, .hv-practice .answer-fill')) if (!document.documentElement.classList.contains('hv--teacher')) fails.answers.push(`第 ${pi + 1} 页 ${label(a)}`)
    // 12 灰度对比度；易错块有左条和标签词
    for (const el of page.querySelectorAll('[data-label]')) {
      const fg = lum(hex(getComputedStyle(el).color)); const bg = lum(bgOf(el))
      const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)
      if (ratio < spec.contrastMin) fails.contrast.push(`第 ${pi + 1} 页 ${label(el)} ${ratio.toFixed(2)}`)
    }
    for (const el of page.querySelectorAll('.hv-caution, .hv-note--caution')) {
      // 左条：底色渐变的第一段是深赭、宽 1.5 mm。
      const bar = getComputedStyle(el).backgroundImage.match(/rgb\(122, 74, 30\)\s+0px,\s*rgb\(122, 74, 30\)\s+([\d.]+)(px|mm)/u)
      const barMm = bar ? (bar[2] === 'mm' ? Number(bar[1]) : mm(Number(bar[1]))) : 0
      // 标签词：易错辨析块是「易错」，它右边的边注是「记住」（规划线程第二轮定）。
      const word = el.querySelector('.hv-caution-label, .hv-note-label')?.textContent.trim()
      if (Math.abs(barMm - 1.5) > 0.05 || !['易错', '记住'].includes(word)) fails.caution.push(`第 ${pi + 1} 页 ${label(el)} ${getComputedStyle(el).backgroundImage.slice(0, 80)}`)
    }
    // 练习页边条只和练习段等高
    for (const edge of page.querySelectorAll('.hv-edge')) {
      const sec = edge.parentElement.getBoundingClientRect(); const r = edge.getBoundingClientRect()
      if (Math.abs(r.top - sec.top) > 0.5 || Math.abs(r.bottom - sec.bottom) > 0.5 || Math.abs(mm(r.left - box.right) - 8) > 0.1) fails.outside.push(`第 ${pi + 1} 页 边条不和练习段等高或位置不对`)
    }
    // 出处不单独占一行：出处第一行的顶和它前面题文最后一行在同一行
    for (const src of page.querySelectorAll('.hv-practice-text > .hv-source, .hv-example-stem > .hv-source, .hv-step-example > .hv-source, .hv-caution-line > .hv-source')) {
      const range = document.createRange(); range.selectNodeContents(src.parentElement); range.setEndBefore(src)
      const rects = [...range.getClientRects()].filter((x) => x.width > 0)
      const last = rects.at(-1); const first = src.getClientRects()[0]
      if (last && first && first.top > last.bottom - 2) fails.sources.push(`第 ${pi + 1} 页 出处单独一行 ${label(src.parentElement)}`)
    }
    return { page: pi + 1, template: page.dataset.template, spareMm, fits: spareMm >= -0.3, blocks: [...new Set(blocks.map((b) => b.name))] }
  })
  const fonts = ['9.5pt "EQB Source Han Sans"', 'bold 9.5pt "EQB Source Han Sans"', '10.5pt "EQB Source Han Serif"', '10.5pt "EQB Termes"'].map((f) => [f, document.fonts.check(f, '汉')])
  return { pages: pageReport, fails, fonts, contentBox: [...document.querySelectorAll('.hv-body')].map((b) => { const r = b.getBoundingClientRect(); return { x: r.left, y: r.top + scrollY, w: r.width, h: r.height } }) }
}

// 第 7 条：每页浅色底面积（截图里两种浅底的像素）不超过版心的 40%。
function tintShare(png, box) {
  const crop = `${Math.round(box.w)}x${Math.round(box.h)}+${Math.round(box.x)}+${Math.round(box.y)}`
  let tinted = 0
  for (const tint of HANDOUT_V1.tints) {
    const n = execFileSync('magick', [png, '-crop', crop, '+repage', '-fuzz', '3%', '-fill', 'black', '-opaque', tint, '-fill', 'white', '+opaque', 'black', '-format', '%[fx:(1-mean)*w*h]', 'info:']).toString()
    tinted += Number(n)
  }
  return tinted / (box.w * box.h)
}

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 794, height: 1123 } })
  for (const [name, html] of Object.entries(docs)) {
    const file = path.join(out, 'html', `handout-v1-${name}.html`)
    writeFileSync(file, html)
    await page.goto(pathToFileURL(file).href)
    await page.emulateMedia({ media: 'print' })
    await page.evaluate(() => document.fonts.ready)
    const m = await page.evaluate(measure, HANDOUT_V1)
    const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true })
    const pdfFile = path.join(out, `handout-v1-${name}.pdf`)
    writeFileSync(pdfFile, pdf)
    const entry = { pdfPages: (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/gu) || []).length, pages: m.pages, fonts: m.fonts, fails: m.fails }
    {
      const shot = path.join(out, `.shot-${name}.png`)
      await page.screenshot({ path: shot, fullPage: true })
      entry.tintShare = m.contentBox.map((box) => Number(tintShare(shot, box).toFixed(3)))
      rmSync(shot)
    }
    report.editions[name] = entry
    // 每页总览：60 dpi 横排
    const tmp = path.join(out, `.pages-${name}`)
    rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp)
    execFileSync('pdftoppm', ['-r', '60', '-png', pdfFile, path.join(tmp, 'p')])
    const pngs = readdirSync(tmp).filter((f) => f.endsWith('.png')).sort().map((f) => path.join(tmp, f))
    {
      execFileSync('montage', [...pngs, '-tile', `${pngs.length}x1`, '-geometry', '+12+12', '-background', '#d9d9d2', '-bordercolor', '#b8b8b0', '-border', '1', path.join(out, `handout-v1-${name}-overview.png`)])
      if (name === 'student') {
        execFileSync('montage', [...pngs, '-tile', `${pngs.length}x1`, '-geometry', '+12+12', '-background', '#ffffff', '-bordercolor', '#999999', '-border', '1', path.join(tmp, 'all.png')])
        execFileSync('magick', [path.join(tmp, 'all.png'), '-colorspace', 'Gray', path.join(out, 'handout-v1-student-grayscale.png')])
      }
    }
    rmSync(tmp, { recursive: true, force: true })
  }

  // 手机：学生版，整页和各段。
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  const screen = await phone.newPage()
  await screen.goto(pathToFileURL(path.join(out, 'html', 'handout-v1-student.html')).href)
  await screen.evaluate(() => document.fonts.ready)
  const height = await screen.evaluate(() => document.documentElement.scrollHeight)
  const anchors = await screen.evaluate(() => [...document.querySelectorAll('.hv-page')].map((el) => el.getBoundingClientRect().top + scrollY))
  for (const [i, top] of anchors.entries()) {
    await screen.evaluate((y) => window.scrollTo(0, y), Math.min(top, height - 844))
    await screen.screenshot({ path: path.join(out, `handout-v1-student-phone-${i + 1}.png`) })
  }
  await phone.close()
} finally {
  await browser.close()
}

// 汇总门禁
const restrained = ['teacher', 'student']
const g = {}
for (const name of restrained) {
  const e = report.editions[name]
  g[name] = {
    '1 字号': e.fails.fontSize, '2 格的整数倍': e.fails.grid, '3 块宽': e.fails.width, '4 版心外': e.fails.outside, '5 颜色': e.fails.color,
    '6 实线边框': e.fails.border,
    '7 浅底面积': e.tintShare.map((s, i) => (s > HANDOUT_V1.tintShareMax ? `第 ${i + 1} 页 ${(s * 100).toFixed(1)}%` : null)).filter(Boolean),
    '8 页数': [...(e.pdfPages !== 5 ? [`PDF ${e.pdfPages} 页，规格 5 页`] : []), ...e.pages.filter((p) => !p.fits).map((p) => `第 ${p.page} 页溢出 ${-p.spareMm} mm`)],
    '9 字数行数上限': e.fails.limits, '10 出处和答案位置': [...e.fails.sources, ...e.fails.answers], '11 左对齐不断词': e.fails.align,
    '12 灰度对比和易错标识': [...e.fails.contrast, ...e.fails.caution],
    字体: e.fonts.filter(([, ok]) => !ok).map(([f]) => `没加载 ${f}`),
  }
}
report.checks.rules = g
writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2))
for (const name of restrained) {
  console.log(`== ${name}: PDF ${report.editions[name].pdfPages} 页，余量 ${report.editions[name].pages.map((p) => p.spareMm).join(' / ')} mm，浅底 ${report.editions[name].tintShare.map((s) => `${(s * 100).toFixed(0)}%`).join(' / ')}`)
  for (const [rule, list] of Object.entries(g[name])) console.log(`  ${list.length ? '✗' : '✓'} ${rule}${list.length ? `：${list.slice(0, 6).join('；')}${list.length > 6 ? ` 等 ${list.length} 处` : ''}` : ''}`)
}
console.log('components:', JSON.stringify(report.checks.componentClasses))
const failed = unknownClasses.size || unknownSelectors.length || restrained.some((n) => Object.values(g[n]).some((l) => l.length))
if (failed) { console.error('门禁没过'); process.exitCode = 1 }
