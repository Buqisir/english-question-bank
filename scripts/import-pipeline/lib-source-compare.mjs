// Source page beside the PDF page that carries the same text, for the Agent's 「PDF 目检」 before submit
// (BUB-627: broken paragraphs, dropped lines, cut figures and missing writing-box text were almost never
// found by looking at the product alone; the reader has to see the original next to it).
// It only pairs and draws. Finding the difference is the Agent's reading.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const EVIDENCE = 'materialization/nck1-ocr-source-evidence-v1.json'
export const SOURCE_COMPARE_ASK = '左边是原卷，右边是我们的 PDF，逐段对。只报五样：①原卷同一段（含一条圆点列表）在右边断成两段，或两段粘成一段；②漏行、漏字、漏了题干的填空横线、多字或标点变了；③图：缺图、裁边、把正文或表格截成了图；'
  + '④应用文和续写的框：「注意」说了「已写好」或「按如下格式」而框里是空的（原卷自己也没印框时照样报，写明原卷也没有），少了称呼或首句；⑤结束语、落款的位置和原卷不一样（原卷在横线下面，右边却在上面）。'
  + '这些不算问题，不要报：分页、字体、斜体、行宽、选项列数，大题标题的统一写法，续写框不印「Paragraph 1:」，去掉了公众号水印。原卷自己的错字在右边被改对了，单列成「改过原卷的字」，不算缺陷。每条写题号或段首几个词、原卷是什么、右边是什么。'

// Three words in a row, so that a common word alone never pairs two pages.
function shingles(text) {
  const words = String(text).toLowerCase().match(/[a-z]{2,}|[\u4e00-\u9fff]/gu) || []
  return new Set(words.slice(2).map((_, i) => words.slice(i, i + 3).join(' ')))
}

/**
 * Which product pages carry each source page's text.
 * @param {string[]} source, @param {string[]} product: page texts
 * @returns {{ source: number, product: number|null }[]} zero-based pairs in reading order; null: nothing matched
 */
export function pairPages(source, product) {
  const right = product.map(shingles)
  return source.flatMap((text, index) => {
    const left = shingles(text)
    const hits = right.map((page, at) => {
      const shared = [...left].filter((entry) => page.has(entry)).length
      return { at, share: shared / Math.max(1, Math.min(left.size, page.size)) }
    }).filter(({ share }) => share >= 0.15)
    return hits.length ? hits.map(({ at }) => ({ source: index, product: at })) : [{ source: index, product: null }]
  })
}

const pageText = (page) => (page.observations || []).map(({ text, value }) => text ?? value ?? '').join(' ')

/** Draws one image per pair; returns the files and which source pages found no counterpart. Null without scanned source evidence. */
export function sourceCompareSheets({ paperDir, products, outDir }) {
  const evidenceFile = path.join(paperDir, EVIDENCE)
  const product = ['largeComplete', 'largeNoListening', 'economy8'].find((name) => products.includes(name) && existsSync(path.join(paperDir, 'products', `${name}.pdf`)))
  if (!existsSync(evidenceFile) || !product) return null
  const hasSource = ({ documentId }) => existsSync(path.join(paperDir, 'source', `${documentId}.pdf`))
  const documents = JSON.parse(readFileSync(evidenceFile, 'utf8')).documents.filter(({ documentId }) => /^question/u.test(documentId))
  const missing = documents.filter((document) => !hasSource(document)).map(({ documentId }) => `${documentId} 整份（没有源 PDF）`)
  const pages = documents.filter(hasSource)
    .flatMap(({ documentId, pages: list }) => list.map((page) => ({ documentId, page: page.page, text: pageText(page) })))
  // Every scan gone is not 「no scan」: the caller still has to stop on it.
  if (!pages.length) return missing.length ? { product, files: [], unmatched: [], missing } : null
  const pdf = path.join(paperDir, 'products', `${product}.pdf`)
  const texts = execFileSync('pdftotext', ['-layout', pdf, '-'], { maxBuffer: 256 << 20 }).toString('utf8').split('\f').slice(0, -1)
  const pairs = pairPages(pages.map(({ text }) => text), texts)
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  const temp = mkdtempSync(path.join(tmpdir(), 'eqb-compare-'))
  try {
    // Margins off, so both texts are as large as one readable image allows.
    const drawn = new Map()
    const draw = (file, page) => {
      const key = `${path.basename(file, '.pdf')}-${page}`
      if (!drawn.has(key)) {
        const target = path.join(temp, key)
        execFileSync('pdftoppm', ['-r', '130', '-f', String(page), '-l', String(page), '-singlefile', '-png', file, target])
        execFileSync('magick', [`${target}.png`, '-fuzz', '12%', '-trim', '+repage', '-resize', '960x', '-bordercolor', 'white', '-border', '16', `${target}.png`])
        drawn.set(key, `${target}.png`)
      }
      return drawn.get(key)
    }
    const files = []
    const unmatched = []
    for (const { source, product: at } of pairs) {
      const { documentId, page } = pages[source]
      const left = draw(path.join(paperDir, 'source', `${documentId}.pdf`), page)
      const file = path.join(outDir, `${documentId}-p${page}${at === null ? '' : `-${product}-p${at + 1}`}.png`)
      if (at === null) unmatched.push(`${documentId} 第 ${page} 页`)
      execFileSync('magick', [left, ...(at === null ? [] : [draw(pdf, at + 1)]), '-background', '#9a9a9a', '-gravity', 'north', '+append', file])
      files.push(file)
    }
    return { product, files, unmatched, missing }
  } finally { rmSync(temp, { recursive: true, force: true }) }
}
