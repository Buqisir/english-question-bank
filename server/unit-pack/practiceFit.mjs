// 单元练习一键出纸（BUB-386）：用真排版量每道题占多高，再裁到一页 A4 放得下（Fable 12-10 第三轮）。
//
// 估算行数（practice.mjs estimatePrintLines）只当快速预判：它得照最坏的单元留余量，默认 13 道只占七成页面。
// 这里把老师要的题全排一遍（和打印同一份学生卷 HTML、同一套字体），在常驻 Chromium 里按 A4 正文宽量出
// 卷头、每节说明、每道题的高度，再按「题最多的练法先减」裁到正文高度以内。只排一次、不分页（不跑 paged.js），
// 一次一两百毫秒；排版器忙或出错时退回估算，不让出纸失败。

import { withChromiumPage } from '../draft-paper/chromiumPool.mjs'
import { applyDraftStudentLayout } from '../draft-paper/draftStudentProduct.mjs'
import { setPaperContent, withRendererPaperFonts } from '../paper-fonts.mjs'
import { UNIT_PRACTICE_KIND, normalizePracticePayload, trimPracticeToPage } from './practice.mjs'

const PX_PER_MM = 96 / 25.4
// A4 减去草稿卷学生卷的页边距（studentProductPdf：21mm 20mm 24mm 20mm）。
export const UNIT_PRACTICE_CONTENT_WIDTH_PX = (210 - 40) * PX_PER_MM
export const UNIT_PRACTICE_CONTENT_HEIGHT_PX = (297 - 45) * PX_PER_MM
// 量出来的流式高度和分页后的差（行盒取整、分页器的块间距）留的余量。
export const UNIT_PRACTICE_FIT_SAFETY_PX = 2

/** 浏览器里跑：卷头高度、每节说明高度（按练法）、每道题高度（按 type:sid）。 */
function measureInPage() {
  const section = document.querySelector('section[data-content-block-kind="unit-pack-practice"]')
  if (!section) return null
  const children = [...section.children]
  const tops = children.map(el => el.getBoundingClientRect().top + window.scrollY)
  const items = {}
  const sections = {}
  children.forEach((el, index) => {
    const style = getComputedStyle(el)
    const bottom = el.getBoundingClientRect().bottom + window.scrollY + parseFloat(style.marginBottom || '0')
    const height = (index + 1 < children.length ? tops[index + 1] : bottom) - tops[index]
    const key = el.getAttribute('data-content-block-item')
    if (key) { items[key] = height; return }
    if (el.matches('.unit-practice-direction')) {
      const type = children.slice(index + 1).find(next => next.hasAttribute('data-unit-practice-type'))?.getAttribute('data-unit-practice-type')
      if (type) sections[type] = (sections[type] ?? 0) + height
      return
    }
    // 「有 N 题已移除」这类整块提示：算进卷头。
    sections.__head = (sections.__head ?? 0) + height
  })
  return { headPx: (tops[0] ?? 0) + (sections.__head ?? 0), items, sections }
}

/**
 * 量一份学生卷 HTML。返回 { headPx, items: {type:sid → px}, sections: {type → px} }，或 null（没有单元练习块）。
 */
export async function measureUnitPracticeHtml(html, { signal } = {}) {
  return withChromiumPage(async (page) => {
    await page.setViewportSize({ width: Math.round(UNIT_PRACTICE_CONTENT_WIDTH_PX), height: Math.round(UNIT_PRACTICE_CONTENT_HEIGHT_PX) })
    await page.emulateMedia({ media: 'print' })
    await setPaperContent(page, html, { subset: true })
    return page.evaluate(measureInPage)
  }, { signal })
}

/**
 * 按真排版裁题。entries 是 selectPracticeEntries(…, { onePage: false }) 挑出的全部题；
 * buildHtml(payload) 给出只含这一块的草稿卷学生卷 HTML（store.buildDraftPrintHtml 的结果）；
 * 这里再套上和导出学生卷同一套的 12pt 版式（applyDraftStudentLayout）再量。返回 { entries, trimmedForPage, measured: true }；
 * 量不了（排版器忙、出错、没量到某道题）返回 null，调用处退回估算。
 */
export async function fitPracticeByLayout(entries, { unitKey, edition, nameLine = true, buildHtml, measure = measureUnitPracticeHtml, signal } = {}) {
  if (!entries.length) return { entries, trimmedForPage: {}, measured: true }
  let layout
  try {
    // 「班级 姓名」行在卷头里，量出来的 headPx 已经算上它。
    const payload = normalizePracticePayload({ unitKey, edition, entries, nameLine })
    const base = buildHtml(payload)
    if (!base) return null
    const html = applyDraftStudentLayout(withRendererPaperFonts(base))
    layout = await measure(html, { signal })
  } catch {
    return null
  }
  if (!layout) return null
  const keyOf = entry => `${entry.type}:${entry.sid}`
  if (entries.some(entry => !(layout.items[keyOf(entry)] > 0))) return null
  const fitted = trimPracticeToPage(entries, {
    cost: entry => layout.items[keyOf(entry)],
    sectionCost: type => layout.sections[type] ?? 0,
    budget: UNIT_PRACTICE_CONTENT_HEIGHT_PX - UNIT_PRACTICE_FIT_SAFETY_PX - layout.headPx,
  })
  return { ...fitted, measured: true }
}

/** 和导出学生卷同样的 buildDraftPrintHtml 选项。 */
export const UNIT_PRACTICE_FIT_PRINT_OPTIONS = Object.freeze({ versionType: 'student', includeListening: true, sequentialQuestionNumbers: true })

/** 草稿卷 store 出学生卷 HTML 用的最小草稿卷（只有这一块，不落库）。 */
export function practiceFitDraft(title, payload) {
  return { id: 'unit-practice-fit', title, items: [], questionNumberStart: 1,
    blocks: [{ id: 'unit-practice-fit', kind: UNIT_PRACTICE_KIND, payload, orderIndex: 1, pageBreakBefore: false }] }
}
