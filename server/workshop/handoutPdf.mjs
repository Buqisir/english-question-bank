import { existsSync, readFileSync } from 'node:fs'

import { HANDOUT_HALFABLE, handoutAnswerBlock, handoutAnswerPageOn, handoutBlockShown } from '../../shared/handout/handoutRecipe.mjs'
import {
  escapeHandoutHtml,
  handoutBlockClass,
  handoutBlockHtml,
  handoutBlockInnerHtml,
  handoutFloatHtml,
  handoutSheetChromeHtml,
} from '../../shared/handout/handoutHtml.mjs'
import { groupLineRects, markLineGlue, paginateHandout } from '../../shared/handout/handoutPaginate.mjs'
import {
  HANDOUT_BODY_HEIGHT_PX,
  HANDOUT_COL2_X_PX,
  HANDOUT_CSS,
  HANDOUT_HALF_WIDTH_PX,
  HANDOUT_PAGE,
  HANDOUT_SANS_FAMILY,
} from '../../shared/handout/handoutStyles.mjs'
import { withChromiumPage } from '../draft-paper/chromiumPool.mjs'
import { embeddedPaperFontCss, setPaperContent } from '../paper-fonts.mjs'
import { CopybookPdfError } from './copybookPdf.mjs'

// 讲义 PDF（BUB-535 第 4 步）。和屏幕用同一份排版：块的 HTML（handoutHtml）、纸面 CSS（handoutStyles）、
// 量出每块的高度和行（handoutPaginate 的 groupLineRects），再用同一个 paginateHandout 摆到页上，
// 所以页数和每页最后一行和编辑器里一致。
//
// 两趟：第一趟把每块放进版心宽的量高度容器，量出高度和每行的上下沿（只读几何，页面不跑脚本）；
// 第二趟按摆好的片段画出整份讲义再打印。配方是用户输入：和字帖一样在不跑脚本、不带 cookie、
// 不连网的一次性浏览器上下文里画（只放行 data: 地址和卷面字的路由）。

export const HANDOUT_MAX_PAGES = 120
const RENDER_TIMEOUT_MS = 45_000

/** 黑体标题字：字体文件不进仓库，只有配了 QUESTION_BANK_HANDOUT_SANS_FONT 的机器（演示站）有。 */
let sansDataUrl = null
function sansFontCss() {
  const file = process.env.QUESTION_BANK_HANDOUT_SANS_FONT
  if (!file || !existsSync(file)) return ''
  if (!sansDataUrl) sansDataUrl = `data:font/woff2;base64,${readFileSync(file).toString('base64')}`
  return `@font-face { font-family: '${HANDOUT_SANS_FAMILY}'; src: url("${sansDataUrl}") format('woff2'); font-weight: 100 900; font-display: block; }`
}

function withTimeout(promise, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`${label} timed out`), { code: 'RENDER_TIMEOUT' })), RENDER_TIMEOUT_MS)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/** 排哪些块：和编辑器的 laidBlocks 一样（handoutBlockShown：学生版、内容清单；答案页看 handoutAnswerPageOn）。 */
export function handoutLaidBlocks(recipe) {
  const blocks = recipe.blocks.filter(block => handoutBlockShown(block, recipe.page))
  const answers = handoutAnswerPageOn(recipe.page) ? handoutAnswerBlock({ blocks: recipe.blocks.filter(block => block.type === 'res'), page: recipe.page }) : null
  return answers ? [...blocks, { ...answers, id: 'hd-answers' }] : blocks
}

/** 编号列表的号：相邻的编号段落从 1 数起（和编辑器一样按全部块数）。 */
export function handoutListNumbers(recipe) {
  const numbers = new Map()
  let n = 0
  for (const block of recipe.blocks) {
    if (block.type === 'text' && block.list === 'number') numbers.set(block.id, (n += 1))
    else n = 0
  }
  return numbers
}

function blockKind(block) {
  return block.type === 'box' ? block.variant : block.type
}

function docAttrs(recipe) {
  const page = recipe.page ?? {}
  return `data-hd-theme="${escapeHandoutHtml(recipe.theme)}" data-hd-edition="${page.edition === 'student' ? 'student' : 'teacher'}" data-hd-head="${page.headFont === 'sans' ? 'sans' : 'serif'}"`
}

function shell(recipe, body) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHandoutHtml(recipe.title)}</title>
<style>
${embeddedPaperFontCss()}
${recipe.page?.headFont === 'sans' ? sansFontCss() : ''}
@page { size: A4; margin: 0; }
html, body { margin: 0; padding: 0; background: #fff; }
${HANDOUT_CSS}
.hd-doc .hd-sheet { break-after: page; page-break-after: always; }
.hd-doc .hd-sheet:last-child { break-after: auto; page-break-after: auto; }
.hd-measure { position: absolute; top: 0; left: 0; width: ${HANDOUT_PAGE.bodyWidthMm}mm; visibility: hidden; }
</style>
</head>
<body>
<div class="hd-doc" ${docAttrs(recipe)}>${body}</div>
</body>
</html>`
}

/** 第一趟的 HTML：每块装在一个 [data-m] 里，宽度就是版心宽（和编辑器的量高度容器一样）。 */
export function handoutMeasureHtml(recipe, laid, numbers) {
  const hosts = laid.map((block, index) => `<div data-m="${index}">${handoutBlockHtml(block, { n: numbers.get(block.id) ?? 0 })}</div>`)
  return shell(recipe, `<div class="hd-measure">${hosts.join('')}</div>`)
}

/** 第二趟的 HTML：按摆好的片段画整份讲义。片段 = .hd-frag > .hd-clip > 整块（往上挪 fromY），和屏幕一样。 */
export function handoutPrintHtml(recipe, laid, numbers, { frags, pageCount }) {
  const byId = new Map(laid.map(block => [block.id, block]))
  const pages = Array.from({ length: pageCount }, () => [])
  for (const frag of frags) {
    const block = byId.get(frag.id)
    if (!block) continue
    const n = block.type === 'text' && block.list === 'number' && numbers.get(block.id) ? ` data-n="${numbers.get(block.id)}."` : ''
    const col = frag.col === undefined ? '' : ` left: ${frag.col === 1 ? HANDOUT_COL2_X_PX : 0}px; width: ${HANDOUT_HALF_WIDTH_PX}px; right: auto;`
    pages[frag.page].push(`<div class="hd-frag" style="top: ${frag.y}px; height: ${frag.toY - frag.fromY}px;${col}"><div class="hd-clip">`
      + `<div class="${handoutBlockClass(block)}"${n} style="top: ${-frag.fromY}px">${handoutBlockInnerHtml(block)}</div></div></div>`)
  }
  const floats = Array.from({ length: pageCount }, () => [])
  for (const item of recipe.floats ?? []) floats[Math.min(item.page, pageCount - 1)].push(handoutFloatHtml(item))
  const sheets = pages.map((list, index) => `<section class="hd-sheet" data-page="${index + 1}"><div class="hd-sheet-body">${list.join('')}</div>`
    + `<div class="hd-chrome">${handoutSheetChromeHtml(recipe.page ?? {}, { index, title: recipe.title })}</div>`
    + `<div class="hd-floats">${floats[index].join('')}</div></section>`)
  return shell(recipe, sheets.join('\n'))
}

/** 在页面里只读几何：每块的高、上沿，和文字所在元素的每个行盒（文字块按行拆页，资源块量整块里的每一行）。 */
function readGeometry() {
  return [...document.querySelectorAll('[data-m]')].map((host) => {
    const el = host.firstElementChild
    const box = el.getBoundingClientRect()
    // 和编辑器 measureBlock 一样：通栏的知识框类构件（.hd-box）也按行拆。
    const textEl = el.classList.contains('hd-block--res') ? el.querySelector('.hd-res')
      : (el.classList.contains('hd-block--box') && !el.classList.contains('hd-half')) ? el.querySelector('.hd-box')
        : (el.classList.contains('hd-block--text') || el.classList.contains('hd-block--h1') || el.classList.contains('hd-block--h2')) ? el.querySelector('.hd-pm > *') : null
    let rects = null
    if (textEl && (textEl.classList.contains('hd-box') || textEl.classList.contains('hd-res'))) {
      // 构件和资源块只取字的行盒（同 shared/handout/handoutPaginate.mjs textLineRects；两栏生词的网格框会并成一大行）。
      const range = document.createRange()
      const walker = document.createTreeWalker(textEl, 4)
      rects = []
      const cells = new Set()
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent.trim()) continue
        const cell = node.parentElement && node.parentElement.closest('.hd-res-wgrid > *')
        if (cell) {
          if (!cells.has(cell)) { cells.add(cell); const rect = cell.getBoundingClientRect(); rects.push({ top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height }) }
          continue
        }
        range.selectNodeContents(node)
        for (const rect of range.getClientRects()) rects.push({ top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height })
      }
    } else if (textEl) {
      const range = document.createRange()
      range.selectNodeContents(textEl)
      rects = [...range.getClientRects()].map(rect => ({ top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height }))
    }
    // 段落单位（同 shared/handout/handoutPaginate.mjs textUnits），给行标「不和下一行分开」用。
    let units = null
    const allBold = (node) => {
      const walker = document.createTreeWalker(node, 4)
      let any = false
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        if (!text.textContent.trim()) continue
        if (!text.parentElement || !text.parentElement.closest('strong')) return false
        any = true
      }
      return any
    }
    if (textEl) {
      const found = textEl.querySelectorAll('p, .hd-res-head')
      units = (found.length ? [...found] : [textEl]).map((node) => {
        const rect = node.getBoundingClientRect()
        const kind = node.closest('.hd-res-wgrid') ? 'cell' : node.classList.contains('hd-res-q') ? 'q' : node.classList.contains('hd-res-o') ? 'o' : 'p'
        const title = node.classList.contains('hd-res-head') || node.classList.contains('hd-res-h') || !!node.closest('.hd-box-title')
        return { top: rect.top - box.top, bottom: rect.bottom - box.top, kind, title, chars: (node.textContent || '').trim().length, text: (node.textContent || '').trim().slice(0, 80), bold: allBold(node), passage: node.classList.contains('hd-res-p') }
      })
    }
    return { height: box.height, top: box.top, rects, units }
  })
}

/** 量 → 摆（node 里，和编辑器同一个 paginateHandout）。 */
export function paginateFromGeometry(laid, geometry) {
  const items = laid.map((block, index) => {
    const g = geometry[index]
    const lines = g.rects ? groupLineRects(g.rects, g.top) : null
    if (lines && lines.length > 1 && g.units) markLineGlue(lines, g.units)
    return {
      id: block.id,
      height: g.height,
      lines: lines && lines.length > 1 ? lines : null,
      keepWithNext: block.type === 'heading',
      keepWithPrev: block.part === 'answers',
      pageBreak: !!block.pageBreak,
      half: block.width === 'half' && HANDOUT_HALFABLE.includes(blockKind(block)),
      framed: block.type === 'box' || block.type === 'res',
    }
  })
  const { frags, pageCount } = paginateHandout(items, HANDOUT_BODY_HEIGHT_PX)
  return { frags, pageCount: Math.max(pageCount, 1) }
}

async function loadFonts(page) {
  const failed = await withTimeout(page.evaluate(async () => {
    await document.fonts.ready
    return [...document.fonts].filter(face => face.status === 'error').map(face => face.family)
  }), 'font load')
  if (failed.length) {
    throw new CopybookPdfError('讲义字体没有加载成功，请稍后重试。', 503, 'handout_font_unavailable', { retryable: true, failedFonts: failed })
  }
}

export async function layoutAndPrintHandout(page, recipe) {
  page.setDefaultTimeout(RENDER_TIMEOUT_MS)
  const laid = handoutLaidBlocks(recipe)
  const numbers = handoutListNumbers(recipe)
  await withTimeout(setPaperContent(page, handoutMeasureHtml(recipe, laid, numbers), { subset: true }), 'measure content')
  await loadFonts(page)
  const geometry = await withTimeout(page.evaluate(readGeometry), 'measure')
  const layout = paginateFromGeometry(laid, geometry)
  if (layout.pageCount > HANDOUT_MAX_PAGES) {
    throw new CopybookPdfError(`一次最多生成 ${HANDOUT_MAX_PAGES} 页，这份讲义有 ${layout.pageCount} 页。`, 400, 'handout_too_many_pages', { totalPages: layout.pageCount })
  }
  await withTimeout(setPaperContent(page, handoutPrintHtml(recipe, laid, numbers, layout), { subset: true }), 'content')
  await loadFonts(page)
  await page.emulateMedia({ media: 'print' })
  const printed = await page.evaluate(() => document.querySelectorAll('.hd-sheet').length)
  if (printed !== layout.pageCount) throw new Error(`handout page count mismatch: expected ${layout.pageCount}, got ${printed}`)
  const pdfBytes = await withTimeout(page.pdf({ printBackground: true, preferCSSPageSize: true }), 'pdf')
  return { pdfBytes, pageCount: layout.pageCount, frags: layout.frags }
}

/** 在共享浏览器池里开一个一次性的、不跑脚本不连网的上下文打印（和字帖同一条路）。 */
export async function printHandoutPdf(recipe, { withPage = withChromiumPage, onBlockedRequest = null } = {}) {
  return withPage(async (pooledPage) => {
    const isolated = await pooledPage.context().browser().newContext({ javaScriptEnabled: false })
    try {
      await isolated.route('**/*', (route) => {
        const url = route.request().url()
        if (url.startsWith('data:') || url === 'about:blank') return route.continue()
        onBlockedRequest?.(url)
        return route.abort()
      })
      const page = await isolated.newPage()
      return await layoutAndPrintHandout(page, recipe)
    } finally {
      await isolated.close().catch(() => {})
    }
  })
}

export function handoutPdfFileName(title, edition) {
  const stem = String(title || '讲义').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim()
  const short = [...stem].slice(0, 60).join('') || '讲义'
  return `${short}${edition === 'student' ? '-学生版' : ''}.pdf`
}
