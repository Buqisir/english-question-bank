// Copybook HTML: the editor's paper and the server PDF are this markup.
//
// renderCopybookPagesHtml places what layoutCopybook returned; nothing here
// measures or wraps text, so the browser cannot re-break a line. Each page is
// one .workshop-print-page (absolute mm coordinates inside a 210 × 297 mm
// box); the server wraps each student's copy in [data-workshop-print-student]
// (contract with the PDF/storage thread, 2026-12-10).

import { paperFontStack } from '../papersurface/paperFonts.mjs'
import { COPYBOOK_PAGE, guideLines, layoutCopybook } from './copybookLayout.mjs'
import { COPYBOOK_FONT_URL_PREFIX, COPYBOOK_FONTS, DEFAULT_COPYBOOK_FONT, copybookFontStack } from './copybookFonts.mjs'

export const COPYBOOK_FONT_URLS = Object.freeze(Object.fromEntries(Object.values(COPYBOOK_FONTS)
  .map(font => [font.key, `${COPYBOOK_FONT_URL_PREFIX}${font.file}`])))

// Guide colours from the approved prototype: solid baseline, lighter dashes
// for the other three lines (Owner 2026-12-10 07:43 PT). Trace ink defaults
// to grey so black-and-white printers stay clear; light red is the option.
export const COPYBOOK_COLORS = Object.freeze({
  ink: '#1b2b33',
  grey: '#b3bfc6',
  red: '#e2a79d',
  guide: '#8fa2ab',
  guideWeak: '#a9b8bf',
  muted: '#5a6c75',
})
const DASH = '1.3 0.9'

const escapeHtml = value => String(value)
  .replace(/&/gu, '&amp;')
  .replace(/</gu, '&lt;')
  .replace(/>/gu, '&gt;')
  .replace(/"/gu, '&quot;')

const mm = value => `${Math.round(value * 1000) / 1000}mm`
const num = value => Math.round(value * 1000) / 1000

// Same faces as app/public/fonts/copybook/fonts.css: each registered for
// normal and italic, so the italic hand text is never slanted again while a
// missing glyph falls back to a slanted sans (font thread, 2026-12-10).
export function copybookFontFaceCss(fontUrls = COPYBOOK_FONT_URLS) {
  return Object.values(COPYBOOK_FONTS).flatMap(font => ['normal', 'italic'].map(style =>
    `@font-face { font-family: '${font.family}'; src: url("${fontUrls[font.key] ?? COPYBOOK_FONT_URLS[font.key]}") format('woff2'); font-weight: 400; font-style: ${style}; font-display: block; }`)).join('\n')
}

// Page CSS, scoped under .copybook-sheet. Fonts come separately
// (copybookFontFaceCss and the paper serif faces) so the editor can reuse the
// site's already loaded faces and the server can embed its own.
export const COPYBOOK_CSS = `
.copybook-sheet { --cb-ink: ${COPYBOOK_COLORS.ink}; color: var(--cb-ink); }
.copybook-sheet .workshop-print-page { position: relative; width: ${COPYBOOK_PAGE.width}mm; height: ${COPYBOOK_PAGE.height}mm; overflow: hidden; background: #fff; box-sizing: border-box; break-after: page; page-break-after: always; }
.copybook-sheet .workshop-print-page:last-child { break-after: auto; page-break-after: auto; }
.copybook-sheet .cb-guides { position: absolute; inset: 0; width: ${COPYBOOK_PAGE.width}mm; height: ${COPYBOOK_PAGE.height}mm; overflow: visible; }
.copybook-sheet .cb-line { position: absolute; margin: 0; white-space: pre; font-kerning: none; font-variant-ligatures: none; font-feature-settings: "kern" 0, "liga" 0; letter-spacing: 0; word-spacing: 0; }
.copybook-sheet .cb-serif { font-family: ${paperFontStack}; }
.copybook-sheet .cb-serif.is-italic { font-style: italic; }
.copybook-sheet .cb-hand { font-style: italic; font-weight: 400; }
.copybook-sheet .cb-hand.ink-grey { color: ${COPYBOOK_COLORS.grey}; }
.copybook-sheet .cb-hand.ink-red { color: ${COPYBOOK_COLORS.red}; }
.copybook-sheet .cb-hand.ink-dark { color: var(--cb-ink); }
.copybook-sheet .cb-head { position: absolute; left: ${mm(COPYBOOK_PAGE.contentLeft)}; width: ${mm(COPYBOOK_PAGE.contentWidth)}; top: ${mm(COPYBOOK_PAGE.top)}; height: ${mm(COPYBOOK_PAGE.headerHeight)}; display: flex; align-items: flex-end; justify-content: space-between; gap: 6mm; padding-bottom: 1.6mm; box-sizing: border-box; border-bottom: 0.25mm solid var(--cb-ink); font-family: ${paperFontStack}; }
.copybook-sheet .cb-title { margin: 0; font-size: 5mm; line-height: 1.2; font-weight: 700; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.copybook-sheet .cb-name { flex: none; font-size: 3.5mm; line-height: 1.2; white-space: nowrap; display: flex; gap: 4mm; align-items: flex-end; }
.copybook-sheet .cb-name i { display: inline-block; width: 24mm; border-bottom: 0.2mm solid var(--cb-ink); margin-left: 1mm; }
.copybook-sheet .cb-name b { font-weight: 400; margin-left: 1mm; }
.copybook-sheet .cb-foot { position: absolute; left: ${mm(COPYBOOK_PAGE.contentLeft)}; width: ${mm(COPYBOOK_PAGE.contentWidth)}; top: ${mm(COPYBOOK_PAGE.footerBaseline - 3)}; display: flex; justify-content: space-between; gap: 6mm; font-family: ${paperFontStack}; font-size: 2.8mm; line-height: 1.2; color: ${COPYBOOK_COLORS.muted}; }
.copybook-sheet .cb-foot span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`

function guidesSvg(items) {
  const solid = []
  const dashed = []
  for (const item of items) {
    if (item.type !== 'rule') continue
    const lines = guideLines(item.rule, item.pitch)
    const x1 = num(item.x)
    const x2 = num(item.x + item.width)
    for (const dy of lines.solid) solid.push(`M${x1} ${num(item.y + dy)}H${x2}`)
    for (const dy of lines.dashed) dashed.push(`M${x1} ${num(item.y + dy)}H${x2}`)
  }
  const paths = []
  if (dashed.length) paths.push(`<path d="${dashed.join('')}" stroke="${COPYBOOK_COLORS.guideWeak}" stroke-width="0.15" stroke-dasharray="${DASH}" fill="none"/>`)
  if (solid.length) paths.push(`<path d="${solid.join('')}" stroke="${COPYBOOK_COLORS.guide}" stroke-width="0.2" fill="none"/>`)
  return `<svg class="cb-guides" viewBox="0 0 ${COPYBOOK_PAGE.width} ${COPYBOOK_PAGE.height}" aria-hidden="true">${paths.join('')}</svg>`
}

function textItem(item, handStack) {
  const box = `left:${mm(item.x)};top:${mm(item.y)};font-size:${mm(item.size)};line-height:${mm(item.lineHeight)}`
  if (item.type === 'hand') {
    return `<p class="cb-line cb-hand ink-${item.ink}" data-block-id="${escapeHtml(item.blockId)}" style="${box};font-family:${handStack.replace(/'/gu, '&#39;')}">${escapeHtml(item.text)}</p>`
  }
  return `<p class="cb-line cb-serif${item.italic ? ' is-italic' : ''}" data-block-id="${escapeHtml(item.blockId)}" style="${box}">${escapeHtml(item.text)}</p>`
}

function nameField(recipe, student) {
  if (student?.displayName) return `<span class="cb-name"><span>姓名<b>${escapeHtml(student.displayName)}</b></span></span>`
  return '<span class="cb-name"><span>班级<i></i></span><span>姓名<i></i></span></span>'
}

export function copybookSourceLine(recipe) {
  // Labels are 「卷名 · 部位」: the footer names each paper once.
  const labels = [...new Set(recipe.blocks.map(block => block.source?.kind === 'bank' ? block.source.label.split(' · ')[0] : '').filter(Boolean))]
  return ['字帖', ...labels].join(' · ')
}

// Pages of one copy as HTML (no wrapper). options.student = { displayName }
// prints that name in the header instead of blank 班级/姓名 fields.
export function renderCopybookPagesHtml(layout, { student = null } = {}) {
  const { recipe, pages } = layout
  const handStack = copybookFontStack(recipe.paper.font ?? DEFAULT_COPYBOOK_FONT)
  const source = copybookSourceLine(recipe)
  return pages.map(page => [
    `<section class="workshop-print-page copybook-page" data-copybook-page="${page.number}">`,
    guidesSvg(page.items),
    `<header class="cb-head"><h1 class="cb-title">${escapeHtml(recipe.title)}</h1>${nameField(recipe, student)}</header>`,
    ...page.items.filter(item => item.type !== 'rule').map(item => textItem(item, handStack)),
    `<footer class="cb-foot"><span>${escapeHtml(source)}</span><span>第 ${page.number} / ${page.count} 页</span></footer>`,
    '</section>',
  ].join('')).join('\n')
}

// A whole printable document for Chromium. students: [{ id, displayName }];
// with students each gets a full copy, starting on a new page. fontUrls
// overrides the hand faces' URLs (the server passes data: URIs or its own
// route); paperFontCss is the serif faces' @font-face CSS.
export function renderCopybookDocumentHtml(recipe, { students = null, fontUrls = COPYBOOK_FONT_URLS, paperFontCss = '' } = {}) {
  const layout = layoutCopybook(recipe)
  const copies = students?.length
    ? students.map(student => `<div data-workshop-print-student="${escapeHtml(student.id ?? '')}">${renderCopybookPagesHtml(layout, { student })}</div>`)
    : [`<div data-workshop-print-student="">${renderCopybookPagesHtml(layout)}</div>`]
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHtml(layout.recipe.title)}</title>
<style>
${paperFontCss}
${copybookFontFaceCss(fontUrls)}
@page { size: A4; margin: 0; }
html, body { margin: 0; padding: 0; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.copybook-sheet [data-workshop-print-student] { break-after: page; page-break-after: always; }
.copybook-sheet [data-workshop-print-student]:last-child { break-after: auto; page-break-after: auto; }
${COPYBOOK_CSS}
</style>
</head>
<body>
<main class="copybook-sheet">
${copies.join('\n')}
</main>
</body>
</html>
`
}
