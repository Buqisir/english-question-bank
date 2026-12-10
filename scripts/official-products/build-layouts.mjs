#!/usr/bin/env node
// 獭石周读第 0 期：同一份内容配方按四个版型各排一份（现版 v0 对照 + A 报纸式 + B 读本式 + C 混排式），
// 出 A4 四页 PDF、每版四页缩略总览图、同一篇火星文章四版并排对比图、一套手机截图、report.json。
// 只读仓库里的配方，不调任何接口。用法：node scripts/official-products/build-layouts.mjs [输出目录]
// 门禁：构件双向登记、每页放得下（B、C 放不下按「图挪第 4 页 → 去掉微写作」顺序删，记进报告）、
// 加粗的表达都在词汇栏里、挖空回填等于原文。
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { analysisComponentByClass } from '../../server/exports/companion-analysis/components.mjs'
import { officialComponentByClass } from '../../server/exports/official-products/components.mjs'
import { READER_LAYOUTS, renderReaderHtml } from '../../server/exports/official-products/reader.mjs'
import { readerStyles } from '../../server/exports/official-products/styles.mjs'
import { articleCoverage, markOffList } from './coverage.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
// --only v1：只排这几版，其余文件不动，结果并进已有的 report.json。
const onlyAt = process.argv.indexOf('--only')
const only = onlyAt > 0 ? process.argv[onlyAt + 1].split(',') : null
const out = path.resolve(process.argv.slice(2).find((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--only') || path.join(root, 'tmp/official-products/layouts'))
mkdirSync(path.join(out, 'html'), { recursive: true })
const fontBase = pathToFileURL(path.join(root, 'app/public/fonts/paper')).href + '/'
const issue = JSON.parse(readFileSync(path.join(root, 'scripts/official-products/samples/reader-issue-000.json'), 'utf8'))
const chartRows = readFileSync(path.join(root, 'scripts/official-products/samples', issue.chart.dataFile), 'utf8')
  .trim().split('\n').slice(1).map((line) => line.split(',')).map(([, , year, value]) => ({ year: Number(year), value: Number(value) }))
markOffList(issue)
const previous = only ? JSON.parse(readFileSync(path.join(out, 'report.json'), 'utf8')) : null
const report = previous ? { ...previous, generatedAt: new Date().toISOString() } : { generatedAt: new Date().toISOString(), out, articles: {}, layouts: {}, checks: {} }
for (const a of issue.articles) {
  const c = articleCoverage(a)
  a.stars = c.stars
  report.articles[a.id] = { coverage: c.coverage, avgSentenceWords: c.avgSentence, stars: c.stars, offListNotGlossed: c.offListNotGlossed }
  if (a.short) {
    const s = articleCoverage({ ...a, paragraphs: a.short.paragraphs })
    a.short.stars = s.stars
    report.articles[`${a.id}-short`] = { coverage: s.coverage, avgSentenceWords: s.avgSentence, stars: s.stars, offListNotGlossed: s.offListNotGlossed }
  }
}

// 收版顺序（规划线程 12-10 第二次答复）：4 页不变，交付的 PDF 不许有被裁掉的内容。只对 B、C，逐步累加，够了就停。
// 第 1 步小图放第 3 页还是第 4 页，两处都试，取溢出少的。
// v1（现版双栏 + 三样新做法，规划线程 12-10 13:13 PT）：4 篇都在，先收行距，再把二维码占位挪到第 4 页。
const STEPS_V1 = [
  { step: '不收', variants: [{}] },
  { step: '读图块：中文导读和数据来源挪到右栏（不删内容）', variants: [{ chartTextRight: true }] },
  { step: '双栏页行距 16.5pt 收到 16pt', variants: [{ leadingBelow: 16 }] },
  { step: '双栏页行距收到 15.5pt', variants: [{ leadingBelow: 15 }] },
  { step: '二维码占位挪到第 4 页', variants: [{ qrOnPage4: true }] },
]
const STEPS = [
  { step: '不收', variants: [{}] },
  { step: '读图改侧栏小图，篇章结构挪第 4 页', variants: [{ chartSide: 3, structureOnPage4: true }, { chartSide: 4, structureOnPage4: true }] },
  { step: '读本页行距 17pt 收到 16pt', variants: [{ leading16: true }] },
  { step: '长难句参考译文纸面不印（手机照印）', variants: [{ noPrintTranslation: true }] },
  // 压缩稿只管第 1 页：第 1 页放得下就跳过这一步（C 的第 1 页是报纸式，本来就放得下）。
  { step: '头条用约 300 词的压缩稿', variants: [{ shortLead: true }], when: (m) => !m.pages[0].fits },
  { step: '第 3 页少一篇（饮食）', variants: [{ dropArticle: 'culture' }] },
]
const overflow = (m) => m.pages.reduce((s, p) => s + Math.min(0, p.spareMm), 0)

const known = (c) => analysisComponentByClass.has(c) || officialComponentByClass.has(c)
const unknownClasses = new Set()
const css = readerStyles({ fontBase, a3: false }).split('@font-face').at(-1)
  .replace(/content:\s*"[^"]*"/gu, '').replace(/url\([^)]*\)/gu, '').replace(/\/\*[\s\S]*?\*\//gu, '')
const unknownSelectors = [...new Set([...css.matchAll(/\.([a-z][a-z0-9-]*(?:--[a-z0-9-]+)?)/gu)].map((m) => m[1]))]
  .filter((c) => !known(c) && !/^\d/u.test(c))

// 页面里量：每页页码上方余量；每篇正文平均每行字符数（不计段末短行）；加粗的表达有没有对上词汇栏；侧栏词注偏了几行。
function measure() {
  const pages = [...document.querySelectorAll('.reader-page')].map((page, i) => {
    // 页码靠 margin-top:auto 压在页底；内容太长时页码被挤出版心，所以量页码底边到版心底边的距离。
    const inner = page.getBoundingClientRect().bottom - parseFloat(getComputedStyle(page).paddingBottom)
    const folio = page.querySelector('.reader-folio')
    const lowest = Math.max(...[...page.children].filter((el) => el !== folio).map((el) => el.getBoundingClientRect().bottom))
    const free = folio.getBoundingClientRect().top - parseFloat(getComputedStyle(folio).paddingTop) - lowest
    const over = folio.getBoundingClientRect().bottom - inner
    return { page: i + 1, spareMm: Number(((over > 0.5 ? -over : free) / 96 * 25.4).toFixed(1)), fits: over <= 0.5 && free >= -0.5 }
  })
  const perArticle = {}
  for (const art of document.querySelectorAll('.reader-article')) {
    const head = art.querySelector('.reader-headline')?.textContent.trim()
    const lines = []
    for (const p of art.querySelectorAll('.reader-body p')) {
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
      // 按文档顺序逐字取位置，顶边一变就是新的一行（跨栏也一样）。
      const counts = []
      let lastTop = null
      const range = document.createRange()
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (let k = 0; k < node.length; k += 1) {
          range.setStart(node, k); range.setEnd(node, k + 1)
          const r = range.getClientRects()[0]
          if (!r || !r.width) continue
          if (lastTop === null || Math.abs(r.top - lastTop) > 3) counts.push(0)
          counts[counts.length - 1] += 1
          lastTop = r.top
        }
      }
      lines.push(...counts.slice(0, -1))
    }
    const width = art.querySelector('.reader-body p')?.getClientRects()[0]?.width
    perArticle[head] = {
      avgCharsPerLine: lines.length ? Number((lines.reduce((s, n) => s + n, 0) / lines.length).toFixed(1)) : null,
      lines: lines.length,
      measureMm: width ? Number((width / 96 * 25.4).toFixed(1)) : null,
    }
  }
  const terms = [...document.querySelectorAll('.reader-term')]
  const unmatchedTerms = terms.filter((t) => !t.closest('.reader-article').querySelector(`.glossary-item[data-term="${t.dataset.term}"], .glossary-run-item`)).map((t) => t.textContent)
  // 侧栏：词注顶边比该词所在行低了多少（0 = 对齐；顺延的记行数）。
  const sideOffsets = [...document.querySelectorAll('.glossary--side .glossary-item')].map((item) => {
    const term = item.closest('.reader-book').querySelector(`.reader-term[data-term="${item.dataset.term}"]`)
    return Math.round((item.getBoundingClientRect().top - term.getBoundingClientRect().top) / 22.7)
  })
  return { pages, perArticle, terms: terms.length, unmatchedTerms, sideGlossaryLinesPushedDown: sideOffsets }
}

const zhFont = path.join(root, 'app/public/fonts/paper/source-han-serif/SourceHanSerifCN-Bold.otf')
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const browser = await chromium.launch()
try {
  const print = await browser.newPage()
  for (const [layout, spec] of Object.entries(READER_LAYOUTS)) {
    if (only && !only.includes(layout)) continue
    const steps = layout === 'v1' ? STEPS_V1 : layout === 'b' || layout === 'c' ? STEPS : STEPS.slice(0, 1)
    const file = path.join(out, 'html', `reader-000-${layout}.html`)
    const run = async (options) => {
      const rendered = renderReaderHtml({ issue, chartRows, fontBase, layout, options })
      writeFileSync(file, rendered.html)
      await print.goto(pathToFileURL(file).href)
      await print.emulateMedia({ media: 'print' })
      await print.evaluate(() => document.fonts.ready)
      await print.evaluate(() => window.alignGlosses())
      return { options, rendered, m: await print.evaluate(measure) }
    }
    let chosen
    let options = {}
    const tried = []
    for (const { step, variants, when } of steps) {
      if (when && chosen && !when(chosen.m)) { tried.push({ step, skipped: '第 1 页已放得下，不用' }); continue }
      let best
      for (const v of variants) {
        const r = await run({ ...options, ...v })
        if (!best || overflow(r.m) > overflow(best.m)) best = r
      }
      const before = chosen ? overflow(chosen.m) : null
      const beforeTotal = chosen ? chosen.m.pages.reduce((t, p) => t + p.spareMm, 0) : null
      chosen = best
      options = best.options
      tried.push({ step, options: { ...options }, spareMm: best.m.pages.map((p) => p.spareMm),
        overflowMm: Number(overflow(best.m).toFixed(1)), overflowSavedMm: before === null ? null : Number((overflow(best.m) - before).toFixed(1)),
        heightSavedMm: beforeTotal === null ? null : Number((best.m.pages.reduce((t, p) => t + p.spareMm, 0) - beforeTotal).toFixed(1)) })
      if (best.m.pages.every((p) => p.fits)) break
    }
    // 最后再按选定的选项排一次，PDF 用这一版。
    const { rendered, m } = await run(options)
    const attempt = { cut: tried.slice(1).filter((t) => !t.skipped).map((t) => t.step) }
    for (const c of rendered.html.replace(/<style>[\s\S]*?<\/style>/u, '').matchAll(/class="([^"]*)"/gu)) {
      for (const name of c[1].split(/\s+/u).filter(Boolean)) if (!known(name)) unknownClasses.add(name)
    }
    const pdf = await print.pdf({ printBackground: true, preferCSSPageSize: true })
    const pdfFile = path.join(out, `reader-000-${layout}.pdf`)
    writeFileSync(pdfFile, pdf)
    const avg = Object.values(m.perArticle).filter((a) => a.avgCharsPerLine)
    report.layouts[layout] = {
      name: spec.name,
      pdfPages: (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/gu) || []).length,
      pages: m.pages,
      cut: attempt.cut,
      tried,
      avgCharsPerLine: Number((avg.reduce((s, a) => s + a.avgCharsPerLine * a.lines, 0) / avg.reduce((s, a) => s + a.lines, 0)).toFixed(1)),
      perArticle: m.perArticle,
      boldTerms: m.terms,
      unmatchedTerms: m.unmatchedTerms,
      sideGlossaryLinesPushedDown: m.sideGlossaryLinesPushedDown.length ? m.sideGlossaryLinesPushedDown : undefined,
      exerciseRefillEqualsOriginal: rendered.exercise.refilledOk,
      printedWords: Object.values(rendered.wordCounts).reduce((s, n) => s + n, 0),
      wordCounts: rendered.wordCounts,
      options,
    }
    // 和现版比：多放或少放了什么。A 用前 3 页余量折算还能放多少词（三栏、行高 13.5pt、每词约 6 个字符）。
    const entry = report.layouts[layout]
    const base = report.layouts.v0
    const diff = []
    if (layout === 'v0') diff.push('对照')
    else {
      if (options.shortLead) diff.push(`头条用压缩稿，短 ${base.wordCounts.lead - entry.wordCounts.lead} 词`)
      if (options.dropArticle) diff.push('本版少一篇（饮食）')
      if (options.noPrintTranslation) diff.push('长难句译文只在手机版')
      if (options.chartSide) diff.push(`读图改侧栏小图（第 ${options.chartSide} 页）`)
      if (options.structureOnPage4) diff.push('篇章结构挪第 4 页')
      if (options.leadingBelow) diff.push(`双栏页行距 16.5pt 收到 ${options.leadingBelow === 15 ? '15.5' : '16'}pt`)
      if (options.chartTextRight) diff.push('读图块文字挪到右栏')
      if (options.qrOnPage4) diff.push('二维码占位挪到第 4 页')
      if (!diff.length) diff.push('内容同现版')
      if (layout === 'a') {
        const spare = entry.pages.slice(0, 3).reduce((t, p) => t + Math.max(0, p.spareMm), 0)
        const wordsMore = Math.round(spare * 3 / (13.5 / 72 * 25.4) * entry.avgCharsPerLine / 6 / 10) * 10
        entry.roomForMore = `前 3 页余量合计 ${spare.toFixed(0)} mm，按此密度还能多放约 ${wordsMore} 词，约一篇`
        diff.push(`按此密度还能多放约一篇（约 ${wordsMore} 词）`)
      }
    }
    entry.vsCurrent = diff
    entry.summaryLine = `${spec.name}　每行平均 ${entry.avgCharsPerLine} 字符　正文 ${Object.keys(entry.wordCounts).length} 篇合计 ${entry.printedWords} 词（现版 ${base.printedWords}）　${diff.join('；')}`
    // 四页缩略总览：每页约 60 dpi，横排，页间留白，下面一行实测。
    const tmp = path.join(out, `.thumb-${layout}`)
    rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp)
    execFileSync('pdftoppm', ['-r', '60', '-png', pdfFile, path.join(tmp, 'p')])
    const pages = [1, 2, 3, 4].map((n) => path.join(tmp, `p-${n}.png`))
    execFileSync('montage', [...pages, '-tile', '4x1', '-geometry', '+14+14', '-background', '#d9d9d2', '-bordercolor', '#b8b8b0', '-border', '1',
      path.join(tmp, 'pages.png')])
    execFileSync('magick', [path.join(tmp, 'pages.png'), '-background', '#d9d9d2', '-font', zhFont, '-pointsize', '22', '-fill', '#2b2b28',
      `label:  ${entry.summaryLine}  `, '-gravity', 'west', '-append', '-bordercolor', '#d9d9d2', '-border', '0x10', path.join(out, `reader-000-${layout}-overview.png`)])
    execFileSync('pdftoppm', ['-r', '110', '-f', '2', '-l', '2', '-png', '-singlefile', pdfFile, path.join(out, `.mars-${layout}`)])
    rmSync(tmp, { recursive: true, force: true })
  }
  // 同一篇火星文章（第 2 页）四版并排。
  const labels = { v0: '现版', a: 'A 报纸式', b: 'B 读本式', c: 'C 混排式' }
  const compared = ['v0', 'a', 'b', 'c']
  if (!only) {
  const marsArgs = compared.flatMap((l) => ['-label', labels[l], path.join(out, `.mars-${l}.png`)])
  execFileSync('montage', [...marsArgs, '-tile', '4x1', '-geometry', '+18+18', '-pointsize', '34', '-font', zhFont,
    '-background', '#d9d9d2', path.join(out, 'mars-page-compare.png')])
  }
  for (const l of Object.keys(READER_LAYOUTS)) rmSync(path.join(out, `.mars-${l}.png`), { force: true })

  // 手机：三个新版型手机上排法一样（单栏、词注在文后），截一套 C。
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  const screen = await phone.newPage()
  const phoneLayout = only ? only[0] : 'c'
  const phoneName = only ? `reader-000-${phoneLayout}-phone` : 'reader-000-phone'
  await screen.goto(pathToFileURL(path.join(out, 'html', `reader-000-${phoneLayout}.html`)).href)
  await screen.evaluate(() => document.fonts.ready)
  const height = await screen.evaluate(() => document.documentElement.scrollHeight)
  const anchors = await screen.evaluate(() => [...document.querySelectorAll('.reader-page')].map((el) => el.getBoundingClientRect().top + scrollY))
  for (const [i, top] of anchors.entries()) {
    await screen.evaluate((y) => window.scrollTo(0, y), Math.min(top, height - 844))
    await screen.screenshot({ path: path.join(out, `${phoneName}-${i + 1}.png`) })
  }
  await phone.close()
} finally {
  await browser.close()
}

report.checks.componentClasses = { unknownClasses: [...unknownClasses], unknownSelectors }
writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
const failed = unknownClasses.size || unknownSelectors.length
  || Object.values(report.layouts).some((l) => l.pdfPages !== 4 || l.pages.some((p) => !p.fits) || l.unmatchedTerms.length)
if (failed) { console.error('门禁没过'); process.exitCode = 1 }
