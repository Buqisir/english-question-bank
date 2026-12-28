// A title at the foot of a page whose table or figure starts the next page (BUB-734). A PDF has no notion of
// a title, so this reads what a reader sees: the last thing on the page is one short line that is no sentence,
// and the first thing on the next page is drawn, not written.
import { execFileSync } from 'node:child_process'

const FOOTER_Y = 760 // 「英语试题第 N 页」 sits below
const HEADER_Y = 40
const RULE_PT = 40 // no letter is this wide; a table border is
const TEXT_RIGHT = 500 // a line reaching further is running text
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decode = text => text.replace(/&(?:#(\d+)|(amp|lt|gt|quot|apos));/gu, (_, code, name) => (code ? String.fromCodePoint(Number(code)) : ENTITIES[name]))

/** Every page: its text lines above the footer, top down, and per point row the widest unbroken stroke. */
export function readPages(file) {
  const xml = execFileSync('pdftotext', ['-bbox-layout', file, '-'], { encoding: 'utf8', maxBuffer: 64 << 20 })
  const pages = [...xml.matchAll(/<page [^>]*>([\s\S]*?)<\/page>/gu)].map(([, page]) => ({
    lines: [...page.matchAll(/<line xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([\s\S]*?)<\/line>/gu)]
      .map(([, left, top, right, bottom, words]) => ({ left: Number(left), top: Number(top), right: Number(right), bottom: Number(bottom),
        text: decode([...words.matchAll(/<word[^>]*>([\s\S]*?)<\/word>/gu)].map(([, word]) => word).join(' ')) }))
      .filter(line => line.top < FOOTER_Y).sort((a, b) => a.top - b.top) }))
  // 72 dpi: one pixel row is one point.
  const image = execFileSync('pdftoppm', ['-r', '72', '-gray', file], { maxBuffer: 256 << 20 })
  for (let at = 0, index = 0; at < image.length; index += 1) {
    const header = /^P5\s+(\d+)\s+(\d+)\s+\d+\s/u.exec(image.subarray(at, at + 40).toString('latin1'))
    if (!header || !pages[index]) throw new Error('PDF 页图读不出来')
    const width = Number(header[1]), height = Number(header[2])
    at += header[0].length
    pages[index].strokes = Array.from({ length: height }, (_, y) => {
      let widest = 0, run = 0
      for (let x = at + y * width; x < at + (y + 1) * width; x += 1) {
        run = image[x] < 250 ? run + 1 : 0
        if (run > widest) widest = run
      }
      return widest
    })
    at += width * height
  }
  if (!pages.length || pages.some(page => !page.strokes)) throw new Error('PDF 页图读不出来')
  return pages
}

const drawn = (page, from, to, width = 1) => page.strokes.slice(Math.max(0, Math.ceil(from)), Math.max(0, Math.ceil(to))).some(stroke => stroke >= width)

/** @returns {{ page: number, text: string }[]} the page each title was left on */
export function splitTitles(pages) {
  return pages.slice(0, -1).flatMap((page, index) => {
    const last = page.lines.at(-1), next = pages[index + 1], first = next.lines[0]
    if (!last || last.right > TEXT_RIGHT || /[.,:;?!…"”’。，：；？！、）]$/u.test(last.text) || !/^[\p{L}\p{N}]/u.test(last.text)) return []
    // Another piece on the same line is a table row or a row of options; ink below is the table's own border.
    if (page.lines.some(line => line !== last && line.bottom > last.top + 3) || drawn(page, last.bottom + 2, FOOTER_Y + 5)) return []
    const graphic = !first ? drawn(next, HEADER_Y, FOOTER_Y) : drawn(next, HEADER_Y, first.top - 1) || drawn(next, HEADER_Y, first.top + 4, RULE_PT)
    return graphic ? [{ page: index + 1, text: last.text }] : []
  })
}
