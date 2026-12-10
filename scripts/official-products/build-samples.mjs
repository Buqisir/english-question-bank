#!/usr/bin/env node
// 第 0 期样张：一份专题讲义（老师版、学生版、学生大字版）和一期獭石周读（A4 四页、
// 拼 A3），各出 A4 PDF 和手机屏幕截图。只读仓库测试样卷，不调任何接口。
// 用法：node scripts/official-products/build-samples.mjs [输出目录]
// 门禁：构件双向登记、周读每页放得下、挖空回填等于原文、词表覆盖率报告。
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { analysisComponentByClass } from '../../server/exports/companion-analysis/components.mjs'
import { officialComponentByClass } from '../../server/exports/official-products/components.mjs'
import { createBank } from '../../server/exports/official-products/bank.mjs'
import { renderHandoutHtml } from '../../server/exports/official-products/handout.mjs'
import { renderReaderHtml } from '../../server/exports/official-products/reader.mjs'
import { handoutStyles, readerStyles } from '../../server/exports/official-products/styles.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const out = path.resolve(process.argv[2] || path.join(root, 'tmp/official-products'))
mkdirSync(out, { recursive: true })
const fontBase = pathToFileURL(path.join(root, 'app/public/fonts/paper')).href + '/'
const paperAssetsDir = path.join(root, 'test-fixtures/retired-paper-assets')
const paperIds = readdirSync(paperAssetsDir).filter((id) => {
  try { readFileSync(path.join(paperAssetsDir, id, 'latest/analyses/grammar-fill-analysis-v1.json')); return true } catch { return false }
}).sort()
const report = { generatedAt: new Date().toISOString(), out, checks: {} }

// ---- 讲义 ----
const recipe = JSON.parse(readFileSync(path.join(root, 'scripts/official-products/samples/handout-nonfinite-v0.json'), 'utf8'))
const bank = createBank(paperAssetsDir)
const stats = bank.facetStats(recipe.facet, paperIds)
report.handout = { papers: stats.paperCount, papersWith: stats.papersWith, blanks: stats.blanks.length }
const docs = [
  ['handout-nonfinite-teacher', renderHandoutHtml({ recipe, bank, stats, edition: 'teacher', fontBase })],
  ['handout-nonfinite-student', renderHandoutHtml({ recipe, bank, stats, edition: 'student', fontBase })],
  ['handout-nonfinite-student-large', renderHandoutHtml({ recipe, bank, stats, edition: 'student', large: true, fontBase })],
]

// ---- 周读 ----
const issue = JSON.parse(readFileSync(path.join(root, 'scripts/official-products/samples/reader-issue-000.json'), 'utf8'))
const chartRows = readFileSync(path.join(root, 'scripts/official-products/samples', issue.chart.dataFile), 'utf8')
  .trim().split('\n').slice(1).map((line) => line.split(',')).map(([, , year, value]) => ({ year: Number(year), value: Number(value) }))
const reader = renderReaderHtml({ issue, chartRows, fontBase })
const readerA3 = renderReaderHtml({ issue, chartRows, fontBase, imposition: 'a3' })
docs.push(['reader-issue-000', reader.html], ['reader-issue-000-a3', readerA3.html])
report.reader = { wordCounts: reader.wordCounts, exerciseRefillEqualsOriginal: reader.exercise.refilledOk }

// 词表覆盖：课标 3000 词（gaokao-frequency 源表）按粗略词形还原，专名不计。
const list = new Set(JSON.parse(readFileSync(path.join(root, 'data/vocabulary/gaokao-frequency-source-content-v1.json'), 'utf8'))
  .entries.map((e) => e.headword.toLowerCase()))
const FUNCTION = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'at', 'for', 'is', 'are', 'was', 'were', 'be', 'it', 'its', 'he', 'she', 'they', 'we', 'you', 'i', 'his', 'her', 'their', 'our', 'your'])
// 不规则变化和英式拼写：源表只有词头。
const IRREGULAR = { has: 'have', had: 'have', been: 'be', made: 'make', led: 'lead', brought: 'bring', held: 'hold', flew: 'fly',
  built: 'build', became: 'become', gave: 'give', went: 'go', kept: 'keep', taught: 'teach', shown: 'show', said: 'say',
  children: 'child', teens: 'teen', colour: 'color', flavours: 'flavor', metres: 'meter', according: 'accord', own: 'own' }
const lemmas = (w) => {
  const s = (IRREGULAR[w.toLowerCase()] || w.toLowerCase()).replace(/[’']s$/u, '').replace(/[’']$/u, '')
  const c = [s]
  if (s.endsWith('ies')) c.push(s.slice(0, -3) + 'y')
  if (s.endsWith('es')) c.push(s.slice(0, -2))
  if (s.endsWith('s')) c.push(s.slice(0, -1))
  if (s.endsWith('ied')) c.push(s.slice(0, -3) + 'y')
  if (s.endsWith('ed')) c.push(s.slice(0, -2), s.slice(0, -1), s.slice(0, -3))
  if (s.endsWith('ing')) c.push(s.slice(0, -3), s.slice(0, -3) + 'e', s.slice(0, -4))
  if (s.endsWith('er')) c.push(s.slice(0, -2), s.slice(0, -1), s.slice(0, -3))
  if (s.endsWith('est')) c.push(s.slice(0, -3), s.slice(0, -2))
  if (s.endsWith('ly')) c.push(s.slice(0, -2), s.slice(0, -3) + 'y')
  if (s.endsWith('ier')) c.push(s.slice(0, -3) + 'y')
  return c
}
report.reader.coverage = {}
for (const a of [...issue.articles]) {
  const text = a.paragraphs.join(' ')
  const tokens = [...text.matchAll(/\p{L}[\p{L}’'-]*/gu)].map((m) => ({ w: m[0], at: m.index }))
  const sentenceStart = (at) => at === 0 || /[.!?“"]\s*$/u.test(text.slice(Math.max(0, at - 3), at))
  // 专名：在句中出现过大写的词，全文都不计；序数后缀 th 不计。
  const proper = new Set(tokens.filter(({ w, at }) => /^\p{Lu}/u.test(w) && !sentenceStart(at)).map(({ w }) => w))
  const counted = tokens.filter(({ w }) => !proper.has(w) && w !== 'th')
  const parts = counted.flatMap(({ w }) => w.split('-'))
  const off = parts.filter((w) => !FUNCTION.has(w.toLowerCase()) && !lemmas(w).some((l) => list.has(l)))
  const glossed = new Set(a.glossary.flatMap((g) => g.word.toLowerCase().split(/\s+/u)))
  const offUnique = [...new Set(off.map((w) => w.toLowerCase()))]
  report.reader.coverage[a.id] = {
    tokens: parts.length,
    coverage: Number(((parts.length - off.length) / parts.length * 100).toFixed(1)),
    offListNotGlossed: offUnique.filter((w) => !lemmas(w).some((l) => glossed.has(l))),
  }
}

// ---- 构件登记：页面上的类名、样式里的类选择器都要属于某个构件 ----
const known = (c) => analysisComponentByClass.has(c) || officialComponentByClass.has(c)
const unknownClasses = new Set()
for (const [, html] of docs) {
  for (const m of html.replace(/<style>[\s\S]*?<\/style>/u, '').matchAll(/class="([^"]*)"/gu)) {
    for (const c of m[1].split(/\s+/u).filter(Boolean)) if (!known(c)) unknownClasses.add(c)
  }
}
const officialCss = handoutStyles({ fontBase, runningLeft: '', runningRight: '' }).split('@font-face').at(-1)
  + readerStyles({ fontBase, a3: false })
const ownCss = [officialCss].join('\n').replace(/content:\s*"[^"]*"/gu, '').replace(/url\([^)]*\)/gu, '').replace(/\/\*[\s\S]*?\*\//gu, '')
const unknownSelectors = new Set([...ownCss.matchAll(/\.([a-z][a-z0-9-]*(?:--[a-z0-9-]+)?)/gu)].map((m) => m[1])
  .filter((c) => !known(c) && !/^\d/u.test(c)))
report.checks.componentClasses = { unknownClasses: [...unknownClasses], unknownSelectors: [...unknownSelectors] }

// ---- Chromium：PDF、页面放得下、手机截图 ----
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const browser = await chromium.launch()
try {
  const print = await browser.newPage()
  for (const [name, html] of docs) {
    const file = path.join(out, 'html', `${name}.html`)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, html)
    await print.goto(pathToFileURL(file).href)
    await print.emulateMedia({ media: 'print' })
    await print.evaluate(() => document.fonts.ready)
    if (name.startsWith('reader')) {
      report.checks[`${name}:overflow`] = await print.evaluate(() => [...document.querySelectorAll('.reader-page')].map((page, i) => {
        const limit = page.getBoundingClientRect().bottom
        const folio = page.querySelector('.reader-folio')?.getBoundingClientRect().top ?? limit
        const lowest = Math.max(...[...page.children].filter((el) => !el.classList.contains('reader-folio')).map((el) => el.getBoundingClientRect().bottom))
        return { page: i + 1, spareMm: Number(((folio - lowest) / 96 * 25.4).toFixed(1)), fits: lowest <= folio }
      }))
    }
    const pdf = await print.pdf({ printBackground: true, preferCSSPageSize: true })
    writeFileSync(path.join(out, `${name}.pdf`), pdf)
    report.checks[`${name}:pages`] = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/gu) || []).length
  }
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  const screen = await phone.newPage()
  for (const name of ['handout-nonfinite-teacher', 'handout-nonfinite-student', 'reader-issue-000']) {
    await screen.goto(pathToFileURL(path.join(out, 'html', `${name}.html`)).href)
    await screen.evaluate(() => document.fonts.ready)
    await screen.screenshot({ path: path.join(out, `${name}-phone-full.png`), fullPage: true })
    const height = await screen.evaluate(() => document.documentElement.scrollHeight)
    const anchors = await screen.evaluate((n) => (n.startsWith('reader')
      ? [...document.querySelectorAll('.reader-page')].map((el) => el.getBoundingClientRect().top + scrollY)
      : [0, ...[...document.querySelectorAll('.handout-section')].map((el) => el.getBoundingClientRect().top + scrollY)]), name)
    const picks = name.startsWith('reader') ? anchors : [anchors[0], anchors[3], anchors[4]]
    for (const [i, top] of picks.entries()) {
      await screen.evaluate((y) => window.scrollTo(0, y), Math.min(top, height - 844))
      await screen.screenshot({ path: path.join(out, `${name}-phone-${i + 1}.png`) })
    }
  }
  await phone.close()
} finally {
  await browser.close()
}

writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
const failed = report.checks.componentClasses.unknownClasses.length || report.checks.componentClasses.unknownSelectors.length
  || Object.entries(report.checks).some(([k, v]) => k.endsWith(':overflow') && v.some((p) => !p.fits))
if (failed) { console.error('门禁没过'); process.exitCode = 1 }
