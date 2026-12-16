#!/usr/bin/env node
/**
 * Verification: 版心（DESIGN.md §5「版心」，Owner 2026-12-07 定）。
 *
 * 起因：2026-12-07 量线上 12 个主要页面，正文栏一共 8 种宽度（688 到 1180），顶栏有的跟正文同宽、有的铺满，
 * 手机边距 10 / 12 / 16 / 24 / 32 五种。Owner：「不够统一」，要做成共享构件，以后新页面也要遵循。
 * 现在全站正文栏只有两档，写在 shared-ui/tokens.css（--eqb-page-width 1040、--eqb-page-width-wide 1200），
 * 由 shared-ui/PageColumn（或 pageColumnProps）挂到正文栏，AppTopbar 用 pageWidth 跟上。
 *
 * 这个检查管两件事：
 * 1. app/src 的 CSS 里，width / max-width / min-width 不许出现 ≥ 640px 的字面量（版心宽度只能来自 token）。
 *    已有的（纸面 A4、草稿卷栏、弹层、印刷等不是版心的地方）按文件 × 个数记在 BASELINE，只许减不许加。
 * 2. 每个 <AppTopbar> 都要传 pageWidth，纸面页（PAPER_TOPBAR_FILES：整卷、草稿卷）除外，顶栏铺满；
 *    App.tsx 里纸面页的占位顶栏写 pageWidth={PAPER_PAGE_TOPBAR}（undefined，照样铺满）。
 *    传了 pageWidth 的顶栏都按宽版心 1200 对齐（AppTopbar 的 TOPBAR_COLUMN，BUB-499 D3）。
 */

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const srcDir = path.join(rootDir, 'app', 'src')
const LIMIT = 640

// 版心之外的大宽度（纸面、弹层、印刷、工作台内部栏），文件（相对 app/src）→ 个数。只许减。
const BASELINE = {
  // 草稿卷：一张 A4 纸（794）、纸栏和提示条（820）、预览大图浮层（1440）。纸面页，不用版心。
  'features/draft-paper/DraftPaperWorkbench.css': 6,
  // 整卷页：一张 A4 纸（--ps-page-width 的兜底 794）。
  'features/paper-browse/paperBrowsePage.css': 1,
  // 句子分析浮层（760），不是页面栏。
  'features/paper-browse/selection/sentence-analysis/sentenceAnalysis.css': 1,
  // 卷面讲评（.pi-shell 1200）：纸加讲评侧栏的工作台，宽度跟纸走。
  'features/paper-intelligence/paperIntelligence.css': 1,
  // 试卷审核「全部试卷」表格的最小宽度（720），窄屏横向滚动，不是栏宽。
  'features/ops-review/opsReview.css': 1,
  // 单词复习里释义大字的行宽（680），是版心里的一块，不是栏宽。
  'features/vocabulary-dictation-workbench/vocabularyDictationWorkbench.css': 1,
}

// 顶栏铺满的纸面页：宽度跟 A4 走，不用版心（DESIGN.md §5「版心」）。
const PAPER_TOPBAR_FILES = new Set([
  'features/paper-browse/PaperBrowsePage.tsx',
  'features/draft-paper/DraftPaperWorkbench.tsx',
  // 课件台：左缩略图栏 + 画布的工作台，和草稿卷一样顶栏铺满（BUB-474）。
  'features/deck/DeckWorkbench.tsx',
  'features/copybook/CopybookEditorPage.tsx',
])

function walk(dir, ext) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full, ext))
    else if (ext.some((e) => entry.name.endsWith(e))) out.push(full)
  }
  return out
}

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

let failed = 0
const found = {}
const declRe = /(?:^|[;{\s])((?:max-|min-)?width)\s*:\s*([^;}]+)/g
for (const file of walk(srcDir, ['.css'])) {
  const rel = path.relative(srcDir, file).split(path.sep).join('/')
  const css = stripComments(readFileSync(file, 'utf8'))
  for (const match of css.matchAll(declRe)) {
    const value = match[2]
    const big = [...value.matchAll(/(\d+(?:\.\d+)?)px/g)].some((m) => Number(m[1]) >= LIMIT)
    if (!big) continue
    found[rel] = (found[rel] ?? 0) + 1
  }
}

const overBudget = []
const cleaned = []
for (const [rel, count] of Object.entries(found)) {
  const allowed = BASELINE[rel] ?? 0
  if (count > allowed) overBudget.push(`${rel}: ${count} 处 ≥ ${LIMIT}px 的宽度字面量（允许 ${allowed}）`)
}
for (const [rel, allowed] of Object.entries(BASELINE)) {
  const count = found[rel] ?? 0
  if (count < allowed) cleaned.push(`${rel}: 现在 ${count} 处，BASELINE 记 ${allowed}，把 BASELINE 降下来`)
}

const topbarMissing = []
for (const file of walk(srcDir, ['.tsx'])) {
  const rel = path.relative(srcDir, file).split(path.sep).join('/')
  if (rel === 'components/AppTopbar.tsx' || PAPER_TOPBAR_FILES.has(rel)) continue
  const source = readFileSync(file, 'utf8')
  for (const match of source.matchAll(/<AppTopbar\b([\s\S]*?)\/>/g)) {
    if (!/\bpageWidth\s*=/.test(match[1])) {
      const line = source.slice(0, match.index).split('\n').length
      topbarMissing.push(`${rel}:${line} <AppTopbar> 没传 pageWidth（纸面页才铺满，记进 PAPER_TOPBAR_FILES）`)
    }
  }
}

// 全站过渡一期 D3（BUB-499，Owner 2026-12-11）：传了 pageWidth 的顶栏一律按宽版心对齐，换页时顶栏一帧不动。
const topbarSource = readFileSync(path.join(srcDir, 'components/AppTopbar.tsx'), 'utf8')
if (!/const TOPBAR_COLUMN: PageWidth = 'wide'/.test(topbarSource) || (topbarSource.match(/pageColumnProps\(TOPBAR_COLUMN\b/g) ?? []).length < 2) {
  topbarMissing.push('components/AppTopbar.tsx 顶栏不再固定按宽版心（TOPBAR_COLUMN = \'wide\'）对齐，换页时顶栏会跳')
}

console.log('verify: 版心 Page Width (DESIGN.md §5)')
for (const list of [overBudget, cleaned, topbarMissing]) {
  for (const item of list) {
    console.log(`  FAIL ${item}`)
    failed += 1
  }
}
if (overBudget.length) {
  console.log('  版心宽度用 shared-ui/PageColumn（或 pageColumnProps）和 tokens.css 的 --eqb-page-width*，不要在页面样式里写死。')
}
if (failed) {
  console.log(`\n${failed} failed`)
  process.exit(1)
}
console.log('  ok  所有 ≥ 640px 的宽度字面量都在 BASELINE 里，所有非纸面页顶栏都跟版心')
