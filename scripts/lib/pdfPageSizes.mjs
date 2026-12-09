// Page sizes of a Chromium (Skia) PDF, without a PDF library.
//
// 2026-12-09 (体检 S5/B6): verify-a3-imposition used to borrow pdf-lib from
// @vivliostyle/cli's install, the source of most of the server's 53 npm audit
// alerts. The only thing it needed was "how many pages, how big". Chromium's
// page.pdf() writes every page object uncompressed (no object streams), so the
// page dictionaries and their /MediaBox can be read straight from the bytes.
// A PDF that hides objects in an object stream is refused rather than miscounted.

function mediaBoxOf(dictionary) {
  const match = /\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/u.exec(dictionary)
  if (!match) return null
  const [x0, y0, x1, y1] = match.slice(1).map(Number)
  return { width: x1 - x0, height: y1 - y0 }
}

/** @returns {{ width: number, height: number }[]} one entry per page, in file order */
export function pdfPageSizes(bytes) {
  const source = Buffer.from(bytes).toString('latin1')
  if (!source.startsWith('%PDF-')) throw new Error('not a PDF')
  if (/\/Type\s*\/ObjStm\b/u.test(source)) throw new Error('PDF keeps objects in object streams; use a PDF parser')
  const objects = [...source.matchAll(/\d+\s+\d+\s+obj\b([\s\S]*?)\bendobj\b/gu)].map(match => match[1])
  const inherited = objects.filter(object => /\/Type\s*\/Pages\b/u.test(object)).map(mediaBoxOf).find(Boolean) || null
  const sizes = objects
    .filter(object => /\/Type\s*\/Page(?![a-zA-Z])/u.test(object))
    .map(object => mediaBoxOf(object) || inherited)
  if (sizes.some(size => !size)) throw new Error('a page has no /MediaBox')
  return sizes
}
