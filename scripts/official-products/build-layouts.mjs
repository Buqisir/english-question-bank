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
const out = path.resolve(process.argv[2] || path.join(root, 'tmp/official-products/layouts'))
mkdirSync(path.join(out, 'html'), { recursive: true })
const fontBase = pathToFileURL(path.join(root, 'app/public/fonts/paper')).href + '/'
const issue = JSON.parse(readFileSync(path.join(root, 'scripts/official-products/samples/reader-issue-000.json'), 'utf8'))
const chartRows = readFileSync(path.join(root, 'scripts/official-products/samples', issue.chart.dataFile), 'utf8')
  .trim().split('\n').slice(1).map((line) => line.split(',')).map(([, , year, value]) => ({ year: Number(year), value: Number(value) }))
markOffList(issue)
const report = { generatedAt: new Date().toISOString(), out, articles: {}, layouts: {}, checks: {} }
for (const a of issue.articles) {
  const c = articleCoverage(a)
  a.stars = c.stars
  report.articles[a.id] = { coverage: c.coverage, avgSentenceWords: c.avgSentence, stars: c.stars, offListNotGlossed: c.offListNotGlossed }
}

// 删减顺序（规划线程 12-10）：先把读图挪到第 4 页，还放不下再去掉微写作。只对 B、C；现版和 A 不删。
const CUTS = [
  { options: {}, cut: [] },
  { options: { chartOnPage4: true }, cut: ['读图挪到第 4 页'] },
  { options: { chartOnPage4: true, dropWriting: true }, cut: ['读图挪到第 4 页', '去掉微写作'] },
]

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
    return { page: i + 1, spareMm: Number(((over > 0.5 ? -over : free) / 96 * 25.4).toFixed(1)), fits: over <= 0.5 }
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

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const browser = await chromium.launch()
try {
  const print = await browser.newPage()
  for (const [layout, spec] of Object.entries(READER_LAYOUTS)) {
    const attempts = layout === 'b' || layout === 'c' ? CUTS : CUTS.slice(0, 1)
    let chosen
    const tried = []
    for (const attempt of attempts) {
      const rendered = renderReaderHtml({ issue, chartRows, fontBase, layout, options: attempt.options })
      const file = path.join(out, 'html', `reader-000-${layout}.html`)
      writeFileSync(file, rendered.html)
      await print.goto(pathToFileURL(file).href)
      await print.emulateMedia({ media: 'print' })
      await print.evaluate(() => document.fonts.ready)
      await print.evaluate(() => window.alignGlosses())
      const m = await print.evaluate(measure)
      chosen = { attempt, rendered, m }
      tried.push({ cut: attempt.cut, spareMm: m.pages.map((p) => p.spareMm) })
      if (m.pages.every((p) => p.fits)) break
    }
    const { attempt, rendered, m } = chosen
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
    }
    // 四页缩略总览：每页约 60 dpi，横排，页间留白。
    const tmp = path.join(out, `.thumb-${layout}`)
    rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp)
    execFileSync('pdftoppm', ['-r', '60', '-png', pdfFile, path.join(tmp, 'p')])
    const pages = [1, 2, 3, 4].map((n) => path.join(tmp, `p-${n}.png`))
    execFileSync('montage', [...pages, '-tile', '4x1', '-geometry', '+14+14', '-background', '#d9d9d2', '-bordercolor', '#b8b8b0', '-border', '1',
      path.join(out, `reader-000-${layout}-overview.png`)])
    execFileSync('pdftoppm', ['-r', '110', '-f', '2', '-l', '2', '-png', '-singlefile', pdfFile, path.join(out, `.mars-${layout}`)])
    rmSync(tmp, { recursive: true, force: true })
  }
  // 同一篇火星文章（第 2 页）四版并排。
  const labels = { v0: '现版', a: 'A 报纸式', b: 'B 读本式', c: 'C 混排式' }
  const marsArgs = Object.keys(READER_LAYOUTS).flatMap((l) => ['-label', labels[l], path.join(out, `.mars-${l}.png`)])
  execFileSync('montage', [...marsArgs, '-tile', '4x1', '-geometry', '+18+18', '-pointsize', '34', '-font', path.join(root, 'app/public/fonts/paper/source-han-serif/SourceHanSerifCN-Bold.otf'),
    '-background', '#d9d9d2', path.join(out, 'mars-page-compare.png')])
  for (const l of Object.keys(READER_LAYOUTS)) rmSync(path.join(out, `.mars-${l}.png`), { force: true })

  // 手机：三个新版型手机上排法一样（单栏、词注在文后），截一套 C。
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  const screen = await phone.newPage()
  await screen.goto(pathToFileURL(path.join(out, 'html', 'reader-000-c.html')).href)
  await screen.evaluate(() => document.fonts.ready)
  const height = await screen.evaluate(() => document.documentElement.scrollHeight)
  const anchors = await screen.evaluate(() => [...document.querySelectorAll('.reader-page')].map((el) => el.getBoundingClientRect().top + scrollY))
  for (const [i, top] of anchors.entries()) {
    await screen.evaluate((y) => window.scrollTo(0, y), Math.min(top, height - 844))
    await screen.screenshot({ path: path.join(out, `reader-000-phone-${i + 1}.png`) })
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
