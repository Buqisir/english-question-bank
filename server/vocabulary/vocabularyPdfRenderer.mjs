import { withChromiumPage } from '../draft-paper/chromiumPool.mjs'
import { readSessionTokenFromRequest, SESSION_COOKIE_NAME } from '../auth/auth.mjs'
import { VocabularyStoreError } from './vocabularyStore.mjs'

const RENDER_TIMEOUT_MS = 45_000
const STABLE_MS = 400

export async function renderVocabularySetPdf({
  origin,
  cookie = '',
  setId,
  printJobId,
  accent,
  kind = 'cards',
  expectedPageCount,
  expectedQrCount,
}) {
  const url = new URL('/', origin)
  url.searchParams.set('view', 'vocabulary-review')
  if (printJobId) url.searchParams.set('vocabularyPrintJobId', printJobId)
  else url.searchParams.set('vocabularyPrintSetId', setId)
  url.searchParams.set('printAccent', accent)
  url.searchParams.set('vocabularyPrintMode', kind)

  // Health check S12 (2026-12-09): this render navigates the real site as the
  // requesting teacher, so it must not share the pool's context, where the
  // SPA's localStorage and any Set-Cookie would carry over to the next user's
  // render. It runs in its own browser context, closed afterwards, holding only
  // the session cookie, scoped to the site origin (an extra Cookie header
  // would go to every host the page touched).
  const sessionToken = readSessionTokenFromRequest({ headers: { cookie } })
  return withChromiumPage(async (pooledPage) => {
    const isolated = await pooledPage.context().browser().newContext()
    try {
      if (sessionToken) {
        await isolated.addCookies([{
          name: SESSION_COOKIE_NAME,
          value: sessionToken,
          url: url.origin,
          httpOnly: true,
          secure: url.protocol === 'https:',
          sameSite: 'Lax',
        }])
      }
      const page = await isolated.newPage()
      return await renderInPage(page)
    } finally {
      await isolated.close().catch(() => {})
    }
  })

  async function renderInPage(page) {
    await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: RENDER_TIMEOUT_MS })
    // 等页面停在 ready 或 error 上至少 STABLE_MS：页面中途可能短暂经过一次 ready 再回到
    // loading（换词库时），只看一眼会在 loading 上读到状态，然后当成失败。
    await page.waitForFunction((stableMs) => {
      const state = document.querySelector('[data-vocabulary-print-state]')
        ?.getAttribute('data-vocabulary-print-state')
      const settled = state === 'ready' || state === 'error'
      const now = performance.now()
      const memo = globalThis.__eqbVocabularyPrintSettle
      if (!settled) {
        globalThis.__eqbVocabularyPrintSettle = null
        return false
      }
      if (!memo || memo.state !== state) {
        globalThis.__eqbVocabularyPrintSettle = { state, since: now }
        return false
      }
      return now - memo.since >= stableMs
    }, STABLE_MS, { timeout: RENDER_TIMEOUT_MS, polling: 50 })

    const printRoot = page.locator('[data-vocabulary-print-state]')
    const state = await printRoot.getAttribute('data-vocabulary-print-state', { timeout: 2_000 })
    if (state !== 'ready') {
      const pictureError = await printRoot.getAttribute('data-vocabulary-print-error')
      if (pictureError) {
        throw new VocabularyStoreError(pictureError, 409, 'vocabulary_picture_practice_no_images')
      }
      const message = await page.locator('.vocabulary-request-error').first().textContent({ timeout: 1_000 }).catch(() => '')
      throw new Error(message?.trim() || '单词纸内容加载失败。')
    }

    await page.emulateMedia({ media: 'print' })
    const inspection = await page.evaluate(async () => {
      // 纸在屏幕上是 display: none，刚切到打印样式时音标字体（ipa.css）还没开始下载，fonts.ready 会先放行。
      await document.fonts.load("16px 'EQB IPA'", 'ɪ')
      await document.fonts.ready
      const images = [...document.querySelectorAll('.vocabulary-print-sheet img')]
      await Promise.all(images.map((image) => image.complete
        ? Promise.resolve()
        : new Promise((resolve) => {
            image.addEventListener('load', resolve, { once: true })
            image.addEventListener('error', resolve, { once: true })
          })))
      return {
        pageCount: document.querySelectorAll('.vocabulary-print-page').length,
        printCards: [...document.querySelectorAll('.vocabulary-print-entry')].map((card) =>
          card.querySelectorAll('img, [data-vocabulary-print-image-omitted]').length),
        imageCount: images.length,
        brokenImageCount: images.filter((image) => image.naturalWidth === 0).length,
        qrCount: document.querySelectorAll('.vocabulary-print-qr svg').length,
      }
    })

    if (Number.isInteger(expectedPageCount) && inspection.pageCount !== expectedPageCount) {
      throw new Error(`单词纸页数不一致：预期 ${expectedPageCount} 页，实际 ${inspection.pageCount} 页。`)
    }
    if (inspection.pageCount < 1) throw new Error('单词纸没有生成任何页面。')
    if (kind === 'cards' && (inspection.brokenImageCount > 0 || !inspection.printCards.length
      || inspection.printCards.some((visualCount) => visualCount !== 1))) {
      throw new Error(`单词纸图片加载失败：${inspection.brokenImageCount}/${inspection.imageCount}。`)
    }
    if (kind === 'picture-practice' && (inspection.brokenImageCount || !inspection.imageCount)) {
      throw new Error('看图说义练习纸的图片加载失败，请重试。')
    }
    const requiredQrCount = Number.isInteger(expectedQrCount)
      ? expectedQrCount
      : kind === 'cards' || kind === 'dictation' ? 1 : 0
    if (inspection.qrCount !== requiredQrCount) {
      throw new Error(`单词纸二维码数量不正确：预期 ${requiredQrCount}，实际 ${inspection.qrCount}。`)
    }

    const pdfBytes = await page.pdf({
      printBackground: true,
      preferCSSPageSize: true,
    })
    return { pdfBytes, pageCount: inspection.pageCount }
  }
}
