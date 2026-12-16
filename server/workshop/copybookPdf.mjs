import { readFileSync } from 'node:fs'

import { withChromiumPage } from '../draft-paper/chromiumPool.mjs'
import { setPaperContent } from '../paper-fonts.mjs'

// 字帖 PDF (handwriting editor phase 1 B, 2026-12-10). The page HTML comes from
// the same shared function the editor draws its paper with
// (shared/copybook/copybookHtml.mjs), so screen and PDF cannot drift.
//
// The recipe is user input, so the HTML is printed in a throwaway browser
// context that runs no JavaScript, carries no cookies and reaches no network:
// every request other than an inline data: URL is aborted. The two
// handwriting faces are inlined as data: URLs from the repository's own files;
// the printed serif faces (source lines) are served by setPaperContent's own
// page route from server/paper-fonts.mjs, cut to the characters on the page.

export const COPYBOOK_MAX_STUDENTS = 60
export const COPYBOOK_MAX_PAGES = 200
const RENDER_TIMEOUT_MS = 45_000

export const COPYBOOK_FONT_FILES = Object.freeze({
  gel: new URL('../../app/public/fonts/copybook/hengshui-gel.woff2', import.meta.url),
  pen: new URL('../../app/public/fonts/copybook/hengshui-pen.woff2', import.meta.url),
})

const fontDataUrls = new Map()
export function copybookFontDataUrls() {
  const urls = {}
  for (const [key, file] of Object.entries(COPYBOOK_FONT_FILES)) {
    if (!fontDataUrls.has(key)) {
      fontDataUrls.set(key, `data:font/woff2;base64,${readFileSync(file).toString('base64')}`)
    }
    urls[key] = fontDataUrls.get(key)
  }
  return urls
}

export class CopybookPdfError extends Error {
  constructor(message, status, code, extra = {}) {
    super(message)
    this.status = status
    this.code = code
    Object.assign(this, extra)
  }
}

// Refuses before any rendering work when the request would exceed the limits.
export function planCopybookPdf({ layout, students }) {
  // A3 对折 pads each copy to a multiple of four A4 faces (blank pages count).
  const printed = Number.isInteger(layout?.printPageCount) ? layout.printPageCount : layout?.pageCount
  const pagesPerCopy = Number.isInteger(printed) && layout?.pageCount > 0 ? printed : 0
  if (pagesPerCopy < 1) throw new CopybookPdfError('字帖还没有内容。', 400, 'copybook_empty')
  if (students.length > COPYBOOK_MAX_STUDENTS) {
    throw new CopybookPdfError(`每人一张一次最多 ${COPYBOOK_MAX_STUDENTS} 人。`, 400, 'copybook_too_many_students')
  }
  const copies = Math.max(1, students.length)
  // 挖空答案页 print once, after all copies.
  const answerPages = Number.isInteger(layout?.answerPrintCount) ? layout.answerPrintCount : 0
  const totalPages = pagesPerCopy * copies + answerPages
  if (totalPages > COPYBOOK_MAX_PAGES) {
    throw new CopybookPdfError(
      `一次最多生成 ${COPYBOOK_MAX_PAGES} 页，这次需要 ${totalPages} 页。请减少学生或内容。`,
      400, 'copybook_too_many_pages', { totalPages })
  }
  return { pagesPerCopy, copies, totalPages }
}

function withTimeout(promise, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`${label} timed out`), { code: 'RENDER_TIMEOUT' })), RENDER_TIMEOUT_MS)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

export async function inspectAndPrintCopybook(page, html, { expectedPages, expectedCopies }) {
  page.setDefaultTimeout(RENDER_TIMEOUT_MS)
  await withTimeout(setPaperContent(page, html, { subset: true }), 'content')
  await page.emulateMedia({ media: 'print' })
  const inspection = await withTimeout(page.evaluate(async () => {
    await document.fonts.ready
    const faces = [...document.fonts]
    return {
      pageCount: document.querySelectorAll('.workshop-print-page').length,
      studentCopies: document.querySelectorAll('[data-workshop-print-student]').length,
      fontsLoaded: faces.filter(face => face.status === 'loaded').length,
      fontsFailed: faces.filter(face => face.status === 'error').map(face => face.family),
    }
  }), 'font load')
  if (inspection.fontsFailed.length || inspection.fontsLoaded < 1) {
    throw new CopybookPdfError('字帖字体没有加载成功，请稍后重试。', 503, 'copybook_font_unavailable', {
      retryable: true, failedFonts: inspection.fontsFailed,
    })
  }
  if (inspection.pageCount !== expectedPages) {
    throw new Error(`copybook page count mismatch: expected ${expectedPages}, got ${inspection.pageCount}`)
  }
  if (expectedCopies > 1 && inspection.studentCopies !== expectedCopies) {
    throw new Error(`copybook student copies mismatch: expected ${expectedCopies}, got ${inspection.studentCopies}`)
  }
  const pdfBytes = await withTimeout(page.pdf({ printBackground: true, preferCSSPageSize: true }), 'pdf')
  return { pdfBytes, pageCount: inspection.pageCount }
}

// Runs one print in an isolated context of the pooled browser, so the pool's
// serial queue, wait limit and cancellation (B9) still apply.
export async function printCopybookHtml(html, { expectedPages, expectedCopies, withPage = withChromiumPage, onBlockedRequest = null } = {}) {
  return withPage(async (pooledPage) => {
    const isolated = await pooledPage.context().browser().newContext({ javaScriptEnabled: false })
    try {
      // Page routes (setPaperContent's paper-font route) win over this one.
      await isolated.route('**/*', (route) => {
        const url = route.request().url()
        if (url.startsWith('data:') || url === 'about:blank') return route.continue()
        onBlockedRequest?.(url)
        return route.abort()
      })
      const page = await isolated.newPage()
      return await inspectAndPrintCopybook(page, html, { expectedPages, expectedCopies })
    } finally {
      await isolated.close().catch(() => {})
    }
  })
}
