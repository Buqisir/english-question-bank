// The draft workbench preview shows server-paginated HTML with the website's
// woff2 shards (withWebPaperFonts) instead of the embedded OTF faces the
// server paginated with. Page breaks are fixed server-side, so the preview is
// only faithful if every glyph lands where the OTF put it. This lays the same
// text out under both font sources and requires identical boxes.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { embeddedPaperFontCss, routePaperFonts, withRendererPaperFonts, withWebPaperFonts } from '../server/paper-fonts.mjs'

// Same pinned Chromium the server paginates with (server/draft-paper/chromiumPool.mjs).
const { chromium } = createRequire(new URL('../server/package.json', import.meta.url))('playwright-core')
const ORIGIN = 'https://preview.eqb.invalid'
const shardDir = new URL('../app/public/assets/paper-fonts/', import.meta.url)
const webFaces = JSON.parse(readFileSync(new URL('../app/src/shared-ui/papersurface/paperWebFonts.json', import.meta.url), 'utf8'))

// Characters: printable ASCII through CJK symbols in full, then every 7th
// code point of each Han shard (all shards touched), plus typical exam text.
const codes = new Set()
for (let code = 0x20; code < 0x3400; code++) if (code < 0xd800) codes.add(code)
for (const face of webFaces) for (const shard of face.shards) {
  for (const [from, to] of shard.ranges) for (let code = from; code <= to; code += 7) codes.add(code)
}
// U+302E/U+302F (Hangul tone marks, combining) shape differently on their own
// under the composite face; they do not occur in English exam papers.
codes.delete(0x302e)
codes.delete(0x302f)
const chars = [...codes].map(code => String.fromCodePoint(code)).filter(ch => /\P{C}/u.test(ch) && ch.trim())
const prose = 'Read the passage below. “What’s next?” she asked—AVAWAY fi fl ffi 1,234.56% (A) [B] {C}. ' +
  '阅读下面短文，从每题所给的 A、B、C 和 D 四个选项中，选出可以填入空白处的最佳选项。第二节（满分 15 分）——「龘靐齉」'
const styles = [['normal', 400], ['normal', 700], ['italic', 400], ['italic', 700]]
const body = styles.map(([style, weight]) => `<section style="font-style:${style};font-weight:${weight}">
<p class="wrap">${prose.repeat(6)}</p><p class="grid">${chars.map(ch => `<span>${ch.replace(/[<&]/g, c => c === '<' ? '&lt;' : '&amp;')}</span>`).join('')}</p></section>`).join('')
const page = (fonts, content = body) => `<!doctype html><meta charset="utf-8"><style>${fonts}
body{margin:0;width:794px;font-family:"EQB Termes","EQB Source Han Serif",serif;font-size:14px;line-height:1.6}
.grid span{display:inline-block}</style><body>${content}</body>`

async function layout(browser, html, { routeShards }) {
  const context = await browser.newContext({ deviceScaleFactor: 1 })
  const tab = await context.newPage()
  await routePaperFonts(tab)
  const requested = []
  await tab.route(url => url.origin === ORIGIN, async route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/') return route.fulfill({ status: 200, contentType: 'text/html', body: html })
    if (routeShards && pathname.startsWith('/assets/paper-fonts/')) {
      requested.push(pathname)
      return route.fulfill({ status: 200, contentType: 'font/woff2', body: readFileSync(new URL(pathname.slice('/assets/paper-fonts/'.length), shardDir)) })
    }
    if (routeShards && pathname.startsWith('/fonts/paper/')) {
      requested.push(pathname)
      return route.fulfill({ status: 200, contentType: 'font/otf', body: readFileSync(new URL(`../app/public${pathname}`, import.meta.url)) })
    }
    return route.fulfill({ status: 404, body: '' })
  })
  await tab.goto(`${ORIGIN}/`)
  await tab.evaluate(() => document.fonts.ready)
  const result = await tab.evaluate(() => ({
    failed: [...document.fonts].filter(face => face.status === 'error').length,
    boxes: [...document.querySelectorAll('.grid span, .wrap')].map(node => {
      const box = node.getBoundingClientRect()
      return [box.x, box.y, box.width, box.height].map(value => Math.round(value * 1000) / 1000)
    }),
  }))
  await context.close()
  return { ...result, requested }
}

// Returns the number of failed checks; logs one line per check.
export async function verifyPaperWebFontsLayout(log = console.log) {
let failures = 0
const check = (ok, label) => { log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failures++ }
const browser = await chromium.launch({ headless: true, channel: 'chromium' })
try {
  const embedded = page(embeddedPaperFontCss())
  const otf = await layout(browser, withRendererPaperFonts(embedded), { routeShards: false })
  const web = await layout(browser, withWebPaperFonts(embedded), { routeShards: true })
  check(otf.failed === 0 && web.failed === 0, `all faces load (otf errors ${otf.failed}, woff2 errors ${web.failed})`)
  check(web.requested.length > 0, `woff2 shards were fetched (${web.requested.length})`)
  // Grid spans: compare each glyph's own size (a position shift is only a
  // consequence of an earlier width). Prose paragraphs: whole box, which
  // covers kerning, ligatures and line breaks.
  const perStyle = chars.length + 1
  const differing = new Map()
  otf.boxes.forEach((box, index) => {
    const other = web.boxes[index]
    const prose = index % perStyle === 0
    const same = prose ? box.every((value, at) => value === other[at]) : box[2] === other[2] && box[3] === other[3]
    if (same) return
    const style = styles[Math.floor(index / perStyle)].join('/')
    const label = prose ? `prose ${style}` : chars[index % perStyle - 1]
    differing.set(label, [...(differing.get(label) || []), style])
  })
  check(otf.boxes.length === web.boxes.length && differing.size === 0,
    `${chars.length} characters x 4 styles + wrapped prose measure the same under OTF and woff2 (${differing.size} differ)`)
  if (differing.size) {
    const list = [...differing.keys()]
    log(`${list.length} differing: ${list.slice(0, 200).map(ch => ch.length > 2 ? ch : `${ch}(U+${ch.codePointAt(0).toString(16)})`).join(" ")}`)
  }
  // A normal paper (Chinese instructions, English text, all four Latin styles)
  // needs only shards plus the four Termes woff2 faces, never the 12 MB Han OTFs.
  const exam = await layout(browser, withWebPaperFonts(page(embeddedPaperFontCss(),
    styles.map(([style, weight]) => `<p style="font-style:${style};font-weight:${weight}">${prose}</p>`).join(''))), { routeShards: true })
  const hanOtf = exam.requested.filter(path => path.includes('source-han-serif'))
  const bytes = exam.requested.reduce((sum, pathname) => sum + readFileSync(pathname.startsWith('/fonts/')
    ? new URL(`../app/public${pathname}`, import.meta.url) : new URL(pathname.slice('/assets/paper-fonts/'.length), shardDir)).length, 0)
  check(exam.failed === 0 && hanOtf.length === 0 && bytes < 4_000_000,
    `a typical paper fetches ${exam.requested.length} font files, ${(bytes / 1e6).toFixed(2)} MB, no Han OTF (${hanOtf.join(', ') || 'none'})`)
} finally {
  await browser.close()
}
return failures
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const failures = await verifyPaperWebFontsLayout()
  if (failures) { console.error(`${failures} failed`); process.exit(1) }
  console.log('Paper web fonts layout identity passed')
}
