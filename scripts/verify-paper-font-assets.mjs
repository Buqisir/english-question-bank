#!/usr/bin/env node
// Font-bundle canary, not a claim that legacy production consumers migrated.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { assertPaperFonts } from './lib/assert-paper-fonts.mjs'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import { renderPaginatedPaper } from '../server/draft-paper/paginationRenderer.mjs'
import { closeChromiumPool, withChromiumPage } from '../server/draft-paper/chromiumPool.mjs'
import { assertPaperFontsLoaded, embeddedPaperFontCss, PAPER_FONT_RENDER_ORIGIN, withEmbeddedPaperFonts, withRendererPaperFonts } from '../server/paper-fonts.mjs'
import { paperFontFaces, paperFontStack, paperSubSupUnicodeRange } from '../shared/papersurface/paperFonts.mjs'
import { viteDepsUrl } from './lib/viteDepsUrl.mjs'
import { createServer as createViteServer } from '../app/node_modules/vite/dist/node/index.js'

const root = new URL('../app/public/fonts/paper/', import.meta.url)
const publicRoot = new URL('../app/public/', import.meta.url)
const browserOptions = { headless: true, channel: 'chromium', executablePath: process.env.EQB_CHROMIUM }
const files = new Map()
for (const line of readFileSync(new URL('SHA256SUMS', root), 'utf8').trim().split('\n')) {
  const [, expected, name] = line.match(/^([a-f0-9]{64})  (.+)$/) || []
  assert.ok(expected && name, 'invalid checksum entry')
  const bytes = readFileSync(new URL(name, root))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, name)
  files.set(`/${name}`, bytes)
}
assert.equal([...files.keys()].filter(name => name.endsWith('.otf')).length, paperFontFaces.length)
// BUB-372: the supplement faces' ranges, hashes and paths agree across the
// generated manifest, paperFontFaces and fonts.css.
{
  const subSupManifest = JSON.parse(readFileSync(new URL('../app/src/shared-ui/papersurface/paperTermesSubSupFonts.json', import.meta.url)))
  const range = ranges => ranges.map(([from, to]) => `U+${from.toString(16).toUpperCase()}${to === from ? '' : `-${to.toString(16).toUpperCase()}`}`).join(',')
  const subSupFaces = paperFontFaces.filter(face => face.unicodeRange)
  assert.equal(subSupFaces.length, subSupManifest.length)
  for (const face of subSupManifest) {
    assert.equal(range(face.ranges), paperSubSupUnicodeRange, `${face.otfPath} range`)
    const declared = subSupFaces.find(candidate => candidate.path === face.otfPath)
    assert.ok(declared && declared.sha256 === face.otfSha256 && declared.style === face.style && declared.weight === face.weight, face.otfPath)
    assert.ok(files.has(`/${face.otfPath}`), `${face.otfPath} in SHA256SUMS`)
  }
  assert.equal(files.get('/fonts.css').toString().split(`unicode-range: ${paperSubSupUnicodeRange.replaceAll(',', ', ')};`).length - 1,
    subSupManifest.length, 'fonts.css declares each supplement face with the same unicode-range')
}
assert.doesNotMatch(files.get('/fonts.css').toString().replace(/\/\*[\s\S]*?\*\//g, ''), /local\s*\(/)
console.log('PASS: the paper font files (six original, four BUB-372 superscript/subscript) and license/CSS checksums match')

const specimens = [
  ['en', 'normal', 400, 'Reading a garden: Il1 O0 0123456789.', 'TeXGyreTermes-Regular'],
  ['en', 'normal', 700, 'Reading a garden: Il1 O0 0123456789.', 'TeXGyreTermes-Bold'],
  ['en', 'italic', 400, 'Reading a garden: Il1 O0 0123456789.', 'TeXGyreTermes-Italic'],
  ['en', 'italic', 700, 'Reading a garden: Il1 O0 0123456789.', 'TeXGyreTermes-BoldItalic'],
  ['zh', 'normal', 400, '阅读下列短文，选出最佳选项。（共两节）', 'SourceHanSerifCN-Regular'],
  ['zh', 'normal', 700, '阅读下列短文，选出最佳选项。（共两节）', 'SourceHanSerifCN-Bold'],
  // BUB-372: superscripts/subscripts come from the Termes supplement faces.
  ['en', 'normal', 400, '₀₁₂₃₄⁴⁵⁻ₙ', 'EQBTermesSubSup-Regular'],
  ['en', 'normal', 700, '₀₁₂₃₄⁴⁵⁻ₙ', 'EQBTermesSubSup-Bold'],
  ['en', 'italic', 400, '₀₁₂₃₄⁴⁵⁻ₙ', 'EQBTermesSubSup-Italic'],
  ['en', 'italic', 700, '₀₁₂₃₄⁴⁵⁻ₙ', 'EQBTermesSubSup-BoldItalic'],
]
const server = createServer((req, res) => {
  const bytes = files.get(req.url)
  if (!bytes) { res.writeHead(404).end(); return }
  res.setHeader('Content-Type', req.url.endsWith('.otf') ? 'font/otf' : 'text/css')
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.end(bytes)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
const html = `<!doctype html><meta charset="utf-8"><title>Selected paper font verification</title>
<link rel="stylesheet" href="${origin}/fonts.css">
<style>
@page { size: A4; margin: 20mm; }
body { color: #111; margin: 28px; font-family: 'EQB Termes', 'EQB Source Han Serif'; font-synthesis: none; }
h1 { font-size: 22px; font-weight: 700; }
p { margin: 12px 0; line-height: 1.6; font-size: 24px; }
.en { font-family: 'EQB Termes'; } .zh { font-family: 'EQB Source Han Serif'; }
.caption { font-size: 14px; }
@media print { body { margin: 0; } }
</style><h1>Termes ＋ 思源宋体 · 已选定字体</h1>
${specimens.map(([lang, style, weight, text], i) => `<p id="sample-${i}" class="${lang}" style="font-style:${style};font-weight:${weight}">${text}</p>`).join('')}
<p class="caption">英文：常规、粗体、斜体、粗斜体；中文：常规、粗体。</p>
<p class="caption">字体资产验证样张，不是完整生产试卷验收。</p>`

async function inspectFonts(page, prefix = '') {
  await page.evaluate(() => document.fonts.ready)
  const faces = await page.evaluate(() => [...document.fonts].map(f => f.status))
  assert.equal(faces.length, paperFontFaces.length)
  assert.ok(faces.every(status => status === 'loaded'), JSON.stringify(faces))
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('DOM.enable')
    await cdp.send('CSS.enable')
    const { root } = await cdp.send('DOM.getDocument')
    for (const [i, [, , , , expected]] of specimens.entries()) {
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: `${prefix}#sample-${i}` })
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
      assert.ok(fonts.length && fonts.every(f => f.isCustomFont && f.postScriptName === expected), JSON.stringify(fonts))
    }
  } finally { await cdp.detach() }
}

let browser
try {
  browser = await chromium.launch(browserOptions)
  const page = await browser.newPage({ viewport: { width: 900, height: 650 }, deviceScaleFactor: 2 })
  await page.setContent(html, { waitUntil: 'load' })
  await inspectFonts(page)
  console.log('PASS: Screen uses every pinned face without OS fallback')
  await page.emulateMedia({ media: 'print' })
  await inspectFonts(page)
  console.log('PASS: Print HTML uses the same faces')
  const artifacts = process.argv.includes('--actual-artifacts')
  const out = new URL('../.amp/in/artifacts/', import.meta.url)
  if (artifacts) {
    mkdirSync(out, { recursive: true })
    await page.emulateMedia({ media: 'screen' })
    await page.screenshot({ path: fileURLToPath(new URL('selected-paper-fonts.png', out)), fullPage: true })
  }
  const result = await renderPaginatedPaper(html, { inspect: page => inspectFonts(page, '.pagedjs_pages ') })
  assert.equal(result.pageCount, 1)
  assert.ok(result.pdfBytes.length > 1000)
  if (artifacts) writeFileSync(new URL('selected-paper-fonts.pdf', out), result.pdfBytes)
  console.log('PASS: production Paged.js/PDF pipeline preserves every paper face on one A4 page')
  let inspectedBrokenDocument = false
  await assert.rejects(renderPaginatedPaper(`${html}<style>@font-face {
    font-family: 'Broken Face'; src: url("data:font/otf;base64,AA==");
  }</style>`, { inspect: () => { inspectedBrokenDocument = true } }), /font|network/i)
  assert.equal(inspectedBrokenDocument, false)
  console.log('PASS: a broken declared font rejects before paginated inspection/PDF output')

  // Print HTML embeds the fonts; the headless renderer loads them by URL from
  // verified bytes and hands back standalone HTML with the embedded data.
  const paperBody = `<body style='font-family:${paperFontStack};font-synthesis:none'>${specimens.map(([, style, weight, text]) =>
    `<p style="font-style:${style};font-weight:${weight}">${text}</p>`).join('')}</body>`
  const printHtml = `<!doctype html><html><head><meta charset="utf-8"><style data-pagedjs-ignore>\n${embeddedPaperFontCss()}\n</style>
<style>@page { size: A4; margin: 20mm; }</style></head>${paperBody}</html>`
  const rendered = await renderPaginatedPaper(printHtml, { inspect: page => page.evaluate(() => ({
    fonts: [...document.fonts].map(face => face.status),
    sources: [...document.styleSheets].flatMap(sheet => [...sheet.cssRules])
      .filter(rule => rule instanceof CSSFontFaceRule).map(rule => rule.style.getPropertyValue('src')),
  })) })
  assert.deepEqual(rendered.inspection.fonts, Array(paperFontFaces.length).fill('loaded'))
  // BUB-375: a one-off render page loads per-paper subsets (?subset=<id>).
  assert.deepEqual(rendered.inspection.sources.map(source => source.replace(/\?subset=[0-9a-f]{16}"/, '"')),
    paperFontFaces.map(face => `url("${PAPER_FONT_RENDER_ORIGIN}/fonts/paper/${face.path}") format("opentype")`))
  assert.ok(rendered.inspection.sources.every(source => /\?subset=[0-9a-f]{16}"/.test(source)), 'one-off render loads subsets')
  const embeddedFaces = [...rendered.paginatedHtml.matchAll(/src: url\("data:font\/otf;base64,([A-Za-z0-9+/=]+)"\) format\('opentype'\)/g)]
  assert.equal(embeddedFaces.length, paperFontFaces.length, 'returned HTML embeds every paper face')
  assert.ok(Buffer.byteLength(rendered.paginatedHtml) < 2e6, 'returned HTML embeds per-paper subsets, not the ~32 MB full faces')
  assert.ok(!rendered.paginatedHtml.includes(PAPER_FONT_RENDER_ORIGIN), 'returned HTML never names the render origin')
  const fullRender = await renderPaginatedPaper(printHtml, { fontSubset: false, embedFonts: false, inspect: page => page.evaluate(() =>
    [...document.styleSheets].flatMap(sheet => [...sheet.cssRules])
      .filter(rule => rule instanceof CSSFontFaceRule).map(rule => rule.style.getPropertyValue('src'))) })
  assert.deepEqual(fullRender.inspection,
    paperFontFaces.map(face => `url("${PAPER_FONT_RENDER_ORIGIN}/fonts/paper/${face.path}") format("opentype")`))
  assert.ok(withEmbeddedPaperFonts(fullRender.paginatedHtml, { full: true }).includes(embeddedPaperFontCss()), 'full: true embeds the full faces')
  console.log('PASS: headless render loads the paper faces by URL and returns standalone embedded HTML')

  // The render origin can never leak into returned HTML, inside url() or not.
  assert.throws(() => withEmbeddedPaperFonts(`<p>${PAPER_FONT_RENDER_ORIGIN}/fonts/paper/termes/texgyretermes-bold.otf</p>`),
    /still names the paper font render origin/)
  assert.throws(() => withEmbeddedPaperFonts(`<style>@font-face { src: url("${PAPER_FONT_RENDER_ORIGIN}/fonts/paper/x.otf") }</style>`),
    /unknown paper font render URL/)
  await assert.rejects(renderPaginatedPaper(printHtml.replace('</body>', `<p>${PAPER_FONT_RENDER_ORIGIN}</p></body>`)),
    /still names the paper font render origin/)
  console.log('PASS: returned HTML never keeps a reference to the render origin')

  // Break one font URL: the route answers 404, the face fails, the render fails.
  const rendererCss = withRendererPaperFonts(printHtml)
  const brokenUrl = `${PAPER_FONT_RENDER_ORIGIN}/fonts/paper/source-han-serif/SourceHanSerifCN-Bold.otf`
  assert.ok(rendererCss.includes(brokenUrl))
  const failsClosed = async (html, pattern, retryable) => {
    let inspected = false
    await assert.rejects(renderPaginatedPaper(html, { inspect: () => { inspected = true } }),
      error => error.code === 'PAPER_FONT_UNAVAILABLE' && pattern.test(error.message) && error.retryable === retryable)
    assert.equal(inspected, false)
  }
  await failsClosed(rendererCss.replace(brokenUrl, `${PAPER_FONT_RENDER_ORIGIN}/fonts/paper/source-han-serif/missing.otf`),
    /EQB Source Han Serif normal 700/, true)
  console.log('PASS: a broken paper font URL fails the render before inspection/PDF output')

  // A paper family with no declared faces, or one face missing, must not fall
  // back to an installed font silently.
  await failsClosed(`<!doctype html><html><head><meta charset="utf-8"></head>${paperBody}</html>`, /not declared/, false)
  await failsClosed(printHtml.replace(embeddedPaperFontCss(), embeddedPaperFontCss().split('\n').slice(0, 5).join('\n')),
    /not declared: EQB Source Han Serif normal 700/, false)
  // BUB-372: CSS that declares only the six full faces lacks the supplement
  // faces; matching on family/style/weight alone would let ₂ fall back silently.
  await failsClosed(printHtml.replace(embeddedPaperFontCss(), embeddedPaperFontCss().split('\n').slice(0, 6).join('\n')),
    /not declared: EQB Termes normal 400 U\+2070/, false)
  console.log('PASS: an undeclared or missing paper face fails the render instead of using a system font')

  // Paper faces that disappear after pagination must not reach page.pdf().
  await assert.rejects(renderPaginatedPaper(printHtml, { inspect: page => page.evaluate(() => {
    for (const style of document.querySelectorAll('style')) if (style.textContent.includes('@font-face')) style.remove()
  }) }), error => error.code === 'PAPER_FONT_UNAVAILABLE' && /not declared/.test(error.message))
  console.log('PASS: the check before page.pdf() rejects paper faces lost after pagination')

  // Keyword weights (normal/bold) declare the same faces as 400/700.
  const keywordCss = embeddedPaperFontCss().replaceAll('font-weight: 400;', 'font-weight: normal;')
    .replaceAll('font-weight: 700;', 'font-weight: bold;')
  assert.notEqual(keywordCss, embeddedPaperFontCss())
  const keywordRender = await renderPaginatedPaper(printHtml.replace(embeddedPaperFontCss(), keywordCss), {
    inspect: page => page.evaluate(() => [...document.fonts].map(face => `${face.weight}:${face.status}`)) })
  assert.deepEqual(keywordRender.inspection, paperFontFaces.map(face => `${face.weight === '700' ? 'bold' : 'normal'}:loaded`))
  console.log('PASS: faces declared with normal/bold weights satisfy the paper font check')

  // A font request that never answers must not hold the serial render queue.
  const stalledAt = performance.now()
  await assert.rejects(withChromiumPage(async (page) => {
    await page.route(url => url.origin === PAPER_FONT_RENDER_ORIGIN, () => {})
    await page.setContent(withRendererPaperFonts(printHtml), { waitUntil: 'domcontentloaded' })
    await assertPaperFontsLoaded(page, { timeoutMs: 1500 })
  }), error => error.code === 'RENDER_TIMEOUT' && /did not finish loading within 1500ms/.test(error.message))
  assert.ok(performance.now() - stalledAt < 15_000, 'the stalled font check gives up promptly')
  assert.equal((await renderPaginatedPaper(printHtml)).pageCount, 1)
  console.log('PASS: a stalled font request times out with RENDER_TIMEOUT and the next render still runs')
} finally {
  await browser?.close()
  await closeChromiumPool()
  await new Promise(resolve => server.close(resolve))
}

const legacyFontRoot = new URL('fonts/paper/', publicRoot)
const legacySums = readFileSync(new URL('LEGACY-WEB-SHA256SUMS', legacyFontRoot), 'utf8').trim().split('\n')
assert.equal(legacySums.length, 236)
for (const line of legacySums) {
  const [sha256, relative] = line.split('  ')
  assert.match(relative, /^web\/han-(400|700)-\d+\.woff2$/)
  assert.equal(createHash('sha256').update(readFileSync(new URL(relative, legacyFontRoot))).digest('hex'), sha256, relative)
}
const webFaces = JSON.parse(readFileSync(new URL('../app/src/shared-ui/papersurface/paperWebFonts.json', import.meta.url)))
const termesFaces = JSON.parse(readFileSync(new URL('../app/src/shared-ui/papersurface/paperTermesFonts.json', import.meta.url)))
const screenCore = JSON.parse(readFileSync(new URL('../app/src/shared-ui/papersurface/paperFontCore.json', import.meta.url)))
function verifyWebAsset(asset) {
  const bytes = readFileSync(new URL(asset.path.slice(1), publicRoot))
  assert.equal(bytes.length, asset.byteLength)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), asset.sha256)
  assert(asset.path.endsWith(`.${asset.sha256.slice(0, 16)}.woff2`))
}
assert.equal(termesFaces.length, 4)
for (const asset of termesFaces) verifyWebAsset(asset)
assert.deepEqual(screenCore.map(asset => asset.sha256).sort(), [
  ...termesFaces.filter(face => face.style === 'normal').map(face => face.sha256),
  ...webFaces.map(face => face.shards[0].sha256),
].sort(), 'early entry and demand loader share both weights of the same core assets')
for (const face of webFaces) {
  assert.equal(createHash('sha256').update(readFileSync(new URL(face.sourcePath, root))).digest('hex'), face.sourceSha256)
  const seen = new Set()
  for (const shard of face.shards) {
    verifyWebAsset(shard)
    for (const [from, to] of shard.ranges) for (let code = from; code <= to; code++) {
      assert(!seen.has(code), 'shards must not change ownership after late loading')
      seen.add(code)
    }
  }
  assert.equal(seen.size, 30930, 'complete original Chinese font character coverage')
}
// BUB-577: the sheet waits for every shard its characters need, and one character outside
// core+supplement costs a whole fallback shard (~90 KB). Characters the published papers share
// stay out of the fallback shards, and the files every paper downloads stay bounded.
{
  const { library } = JSON.parse(readFileSync(new URL('paper-font-corpus.json', import.meta.url)))
  const everyPaperBudget = { 400: 520_000, 700: 170_000 }
  for (const face of webFaces) {
    const eager = face.shards.filter(shard => !/fallback/u.test(shard.path))
    const covers = (shards, code) => shards.some(shard => shard.ranges.some(([from, to]) => from <= code && code <= to))
    const late = Object.entries(library[face.weight])
      .filter(([count]) => Number(count.slice(1)) >= library.minPapers[face.weight])
      .flatMap(([, characters]) => [...characters])
      .filter(character => !covers(eager, character.codePointAt(0)) && covers(face.shards, character.codePointAt(0)))
    assert.deepEqual(late, [], `weight ${face.weight}: shared characters still in fallback shards; run generate-paper-web-fonts.py`)
    const bytes = eager.reduce((sum, shard) => sum + shard.byteLength, 0)
    assert.ok(bytes <= everyPaperBudget[face.weight], `weight ${face.weight}: core+supplement is ${bytes} bytes`)
  }
  console.log(`PASS: characters shared by the ${library.papers} published papers need no fallback font file`)
}

const cacheAsset = screenCore.find(asset => asset.weight === '400' && asset.family === 'EQB Source Han Serif')
let cacheProbe
const vite = await createViteServer({
  root: fileURLToPath(new URL('../app', import.meta.url)),
  appType: 'custom',
  server: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'native-paper-font-cache-fixture',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url === '/__font-cache-probe') {
          response.setHeader('Content-Type', 'text/html')
          response.end('<!doctype html><meta charset="utf-8">')
          return
        }
        if (!cacheProbe || request.url !== cacheAsset.path) return next()
        cacheProbe.push(request.headers['cache-control'])
        response.setHeader('Content-Type', 'font/woff2')
        response.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        response.end(cacheProbe.length === 1 ? Buffer.from('corrupt') : readFileSync(new URL(cacheAsset.path.slice(1), publicRoot)))
      })
    },
  }],
})
vite.middlewares.use('/__font-gate', async (_request, response) => {
  response.setHeader('Content-Type', 'text/html')
  response.end(await vite.transformIndexHtml('/__font-gate', `<!doctype html><meta charset="utf-8"><style>
    body{margin:24px;background:white;color:black}
    #sample{font-family:'EQB Termes','EQB Source Han Serif';font-size:24px;line-height:1.6;
      font-synthesis:none;font-kerning:none;font-variant-ligatures:none;width:720px}
    p{margin:0}
    #provider-cover li::before{font-family:var(--qa-marker-face,'EQB Termes')}
  </style><div id="root"></div><script type="module">
    import React from '${viteDepsUrl(vite)}/react.js';
    import ReactDOM from '${viteDepsUrl(vite)}/react-dom_client.js';
    import {PaperFontGate, VerifiedPaperFontScope} from '/src/shared-ui/papersurface/PaperFontGate.tsx';
    import {ensurePaperFontRuns, paperFontRunReady, paperFontsReady, requiredPaperFontRuns} from '/src/shared-ui/papersurface/paperFontLoader.ts';
    import {useLecturePaperFonts} from '/src/features/paper-browse/useLecturePaperFonts.ts';
    import '/src/features/paper-browse/paperBrowsePage.css';
    import {PaperSurface} from '/src/shared-ui/papersurface/PaperSurface.tsx';
    import {paperSurfaceFontRuns} from '/src/shared-ui/papersurface/paperSurfaceFontRuns.ts';
    import {preloadPaperFonts} from '/src/shared-ui/papersurface/preloadPaperFonts.ts';
    const root=ReactDOM.createRoot(document.querySelector('#root'));
    window.mounts=[];
    function Sample({text}) {
      React.useLayoutEffect(()=>{window.mounts.push({text,width:document.querySelector('#sample').getBoundingClientRect().width})},[text]);
      return React.createElement('div',{id:'sample'}, ...['normal','bold','italic'].map((style,index)=>
        React.createElement('p',{key:style,style:{fontWeight:index===1?700:400,fontStyle:index===2?'italic':'normal'}},text)));
    }
    window.renderText=text=>root.render(React.createElement(PaperFontGate,null,React.createElement(Sample,{text})));
    if (location.search === '?scopes') {
      function FontScope({name, enabled, text, weight}) {
        const ref=React.useRef(null);
        const [error, setError]=React.useState('');
        useLecturePaperFonts(ref,enabled,name,setError);
        return React.createElement('section',null,
          React.createElement('div',{id:name,ref,style:{fontWeight:weight,fontFamily:'EQB Termes, EQB Source Han Serif'}},
            enabled ? React.createElement('p',null,text) : null),
          React.createElement('output',{'data-font-error':name},error));
      }
      window.renderScopes=(paper,rail,paperText='龘',railText='龘')=>root.render(React.createElement('div',{className:'paper-browse-shell'},
        React.createElement(FontScope,{name:'paper',enabled:paper,text:paperText,weight:400}),
        React.createElement(FontScope,{name:'rail',enabled:rail,text:railText,weight:700})));
    } else if (location.search === '?runs') {
      window.runMainFontPath=async()=>{
        preloadPaperFonts();
        const text=paperSurfaceFontRuns();
        text.surface({questions:[],textMap:{paragraphs:[{figure:{kind:'table'}}]}});
        const image = {
          mimeType:'image/png', sha256:'qa-only',
          encodedBytes:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4hQAAAAASUVORK5CYII=',
        };
        const blocks = [
          {kind:'table',nodeId:'table',columnCount:1,rows:[{rowId:'row',cells:[{
            cellId:'english',columnStart:1,columnSpan:1,rowSpan:1,role:'body',text:'English',
            inlines:[{kind:'text',nodeId:'marked',text:'English',marks:['bold','italic']}],
          }]}]},
          {kind:'figure',nodeId:'figure',mediaId:'pixel',caption:'图注',
            media:{mimeType:image.mimeType,sha256:image.sha256,sourceArtifactRef:{artifactId:'pixel'}},
            mediaArtifact:image,captionInlines:[{kind:'text',nodeId:'caption',text:'图注'}]},
        ];
        text.richBlocks(blocks);
        text.add('A', true);
        const assets=requiredPaperFontRuns(text.runs);
        // Load an actual alternative face for the later provider mutation.
        await Promise.all([ensurePaperFontRuns(text.runs), ensurePaperFontRuns([{text:'第',bold:true},{text:'甲乙 表格',bold:false}])]);
        root.render(React.createElement(VerifiedPaperFontScope,null,
          React.createElement('div',{id:'sample'},
            React.createElement(PaperSurface,{
              textMap:{paperId:'qa',paragraphs:[]},annotations:[],evidence:[],questions:[],mode:'lecture',lectureFocus:null,
              readingFocusBySection:{},onFocusIntent:()=>{},canonicalReadingBlocks:blocks,canonicalReadingPassageLetter:'A',
            }),
            React.createElement(PaperSurface,{
              textMap:{paperId:'qa',paragraphs:[{id:'legacy-table',section:'s',figure:{kind:'table'},sentences:[]}]},
              annotations:[],evidence:[],questions:[],mode:'lecture',lectureFocus:null,readingFocusBySection:{},onFocusIntent:()=>{},
            }))));
        // BUB-372: a glyph no paper face has falls back instead of throwing;
        // a subscript picks the Termes supplement face.
        const missing=requiredPaperFontRuns([{text:String.fromCodePoint(0x10FFFF)}]);
        const subscript=requiredPaperFontRuns([{text:'CO₂'}]).map(asset=>asset.path);
        // The lecture scan asks paperFontRunReady for every text of the paper; it must
        // answer exactly like the full asset lookup, before and after a face loads.
        const probe=['English 123','CO₂','选出最佳选项','龘','\u2003 \uFE0F','混排 mixed 龘'];
        const faces=[0,1].flatMap(bold=>[0,1].map(italic=>({bold:Boolean(bold),italic:Boolean(italic)})));
        const answers=()=>probe.flatMap(text=>faces.map(face=>{
          const run={text,...face};
          return [paperFontRunReady(run), paperFontsReady(requiredPaperFontRuns([run]))];
        }));
        const before=answers();
        await ensurePaperFontRuns([{text:'龘',bold:false,italic:false}]);
        const ready={before,after:answers(),unfacedReady:paperFontRunReady({text:String.fromCodePoint(0x10FFFF),bold:false,italic:false})};
        return {assets: assets.map(asset=>asset.path), missing: missing.length, subscript, ready,
          fallbacks: window.__paperFontFallbacks ?? []};
      };
    } else {
      window.renderText('阅读下列短文，选出最佳选项。 English Il1 O0 0123456789.');
    }
  </script>`))
})
await vite.listen()
const gateOrigin = `http://127.0.0.1:${vite.httpServer.address().port}`
let webBrowser
try {
  webBrowser = await chromium.launch(browserOptions)
  const page = await webBrowser.newPage({ viewport: { width: 850, height: 400 } })
  let delay = true
  let corrupt = false
  let corruptCoreOnce = false
  let downloaded = 0
  const fontRequests = []
  await page.route(url => /^\/(assets\/paper-fonts|fonts\/paper)\//.test(url.pathname), async route => {
    const url = new URL(route.request().url())
    const relative = url.pathname.slice(1)
    const bytes = readFileSync(new URL(relative, publicRoot))
    if (delay) await new Promise(resolve => setTimeout(resolve, 300))
    const badCore = corruptCoreOnce && /\/han-400-core\./.test(relative)
    if (badCore) corruptCoreOnce = false
    const damaged = badCore || (corrupt && relative.endsWith('.woff2'))
    const body = damaged ? Buffer.from('corrupt') : bytes
    if (relative.endsWith('.woff2')) {
      downloaded += body.length
      fontRequests.push({ relative, damaged, bytes: body.length })
    }
    await route.fulfill({ contentType: relative.endsWith('.woff2') ? 'font/woff2' : 'font/otf',
      body })
  })
  await page.goto(`${gateOrigin}/__font-gate`)
  await page.getByRole('status').waitFor()
  // BUB-820：等字体时画灰块，那句话只给读屏，不再冒一行看得见的字。
  const waiting = await page.evaluate(() => {
    const status = document.querySelector('[role=status]')
    const spoken = status?.querySelector('.visually-hidden')
    return { busy: status?.getAttribute('aria-busy'), spoken: spoken?.textContent, all: status?.textContent,
      blocks: status?.querySelectorAll('.eqb-skeleton').length ?? 0 }
  })
  assert.deepEqual({ ...waiting, blocks: waiting.blocks > 0 },
    { busy: 'true', spoken: '正在加载试卷字体', all: '正在加载试卷字体', blocks: true }, 'the font wait must draw skeleton blocks, not a visible line of text')
  assert.equal(await page.locator('#sample').count(), 0, 'no measured content before fonts are verified')
  await page.locator('#sample').waitFor()
  assert(downloaded < 2_000_000, `ordinary cold paper must not download full CJK fonts: ${downloaded}`)
  console.log(`PASS: cold browser mounts after verified shards; ${downloaded} font bytes instead of 24 MB`)

  // A newly introduced supplementary character must not get one fallback-font
  // render using the previous content's ready state. Supersede it while loading.
  const rare = String.fromCodePoint(webFaces[0].shards.at(-1).ranges.at(-1)[1])
  await page.evaluate(text => window.renderText(text), `罕见字 ${rare}`)
  await page.getByRole('status').waitFor()
  assert.equal(await page.locator('#sample').count(), 0)
  await page.evaluate(() => window.renderText('阅读新内容'))
  await page.locator('#sample').waitFor()
  await page.waitForTimeout(400)
  assert.equal(await page.locator('#sample p').first().textContent(), '阅读新内容')
  assert(!(await page.evaluate(() => window.mounts)).some(mount => mount.text.includes('罕见字')),
    'cancelled content must never mount after its delayed font request')
  delay = false
  const specimen = `阅读下列短文。龘 ${rare} English Il1 O0 0123456789. CO₂ 10⁴ x⁻¹`
  await page.evaluate(text => window.renderText(text), specimen)
  await page.waitForFunction(text => document.querySelector('#sample p')?.textContent === text, specimen)
  const subsetImage = await page.locator('#sample').screenshot()
  const subsetRects = await page.locator('#sample p').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height))
  await page.evaluate(async faces => {
    for (const face of faces) {
      const response = await fetch(`/fonts/paper/${face.path}`)
      const family = face.family === 'EQB Termes' ? 'Original Termes' : 'Original Han'
      document.fonts.add(await new FontFace(family, await response.arrayBuffer(), {style:face.style,weight:face.weight,
        ...(face.unicodeRange ? {unicodeRange:face.unicodeRange} : {})}).load())
    }
    document.querySelector('#sample').style.fontFamily = '"Original Termes", "Original Han"'
  }, (await import('../shared/papersurface/paperFonts.mjs')).paperFontFaces)
  assert.deepEqual(await page.locator('#sample p').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height)), subsetRects)
  assert.deepEqual(await page.locator('#sample').screenshot(), subsetImage, 'original OTF and sharded WOFF2 must produce identical pixels')
  if (process.argv.includes('--actual-artifacts')) {
    writeFileSync(new URL('../.amp/in/artifacts/paper-web-fonts.png', import.meta.url), subsetImage)
  }
  console.log('PASS: regular/bold/italic mixed text, rare and supplementary glyph pixels match original OTF')

  corrupt = true
  await page.reload()
  await page.getByRole('alert').waitFor()
  assert.equal(await page.locator('#sample').count(), 0)
  assert.equal(await page.evaluate(() => [...document.fonts].filter(face => face.family.startsWith('EQB ')).length), 0,
    'rejected bytes must never register a Face')
  console.log('PASS: corrupt web shard fails closed without a fallback-font content mount')

  corrupt = false
  corruptCoreOnce = true
  const retryStart = fontRequests.length
  await page.reload()
  await page.locator('#sample').waitFor()
  assert.equal(corruptCoreOnce, false, 'the requested core was corrupted once before recovery')
  assert.equal(await page.getByRole('alert').count(), 0)
  const coreAttempts = fontRequests.slice(retryStart).filter(request => /\/han-400-core\./.test(request.relative))
  assert.deepEqual(coreAttempts.map(request => request.damaged), [true, false])
  console.log(`PASS: damaged immutable core recovered after ${coreAttempts.length} requests and ${coreAttempts.reduce((sum, row) => sum + row.bytes, 0)} bytes`)

  const runStart = fontRequests.length
  await page.goto(`${gateOrigin}/__font-gate?runs`)
  const mainPath = await page.evaluate(() => window.runMainFontPath())
  await page.locator('#sample').waitFor()
  assert.equal(mainPath.missing, 0, 'a missing glyph selects no face and does not throw')
  assert.deepEqual(mainPath.fallbacks, ['U+10FFFF 400:normal'], 'a missing glyph is reported once')
  for (const [when, answers] of [['before', mainPath.ready.before], ['after', mainPath.ready.after]]) {
    assert(answers.every(([quick, full]) => quick === full), `paperFontRunReady matches the full lookup ${when} a face loads: ${JSON.stringify(answers)}`)
  }
  const readyCount = answers => answers.filter(([quick]) => quick).length
  assert(readyCount(mainPath.ready.after) > readyCount(mainPath.ready.before), 'a run turns ready once its face loads')
  assert.equal(mainPath.ready.unfacedReady, false, 'a glyph no face has is left to requiredPaperFontRuns, which reports it')
  assert(mainPath.subscript.some(asset => /termes-subsup-regular/.test(asset)), 'CO₂ selects the Termes supplement face')
  assert(mainPath.assets.some(asset => /termes-bolditalic/.test(asset)))
  assert.match(await page.locator('#sample').textContent(), /〔表格：见原卷〕/)
  assert.equal(await page.locator('#sample table').innerText(), 'English')
  assert.equal(await page.locator('#sample figcaption').innerText(), '图注')
  await assertPaperFonts(page, '#sample table', { paperLaneOnly: true })
  await assertPaperFonts(page, '#sample figcaption', { paperLaneOnly: true })
  const marked = page.locator('#sample table em').first()
  await marked.evaluate(element => { element.style.fontFamily = 'EQB Source Han Serif' })
  await assert.rejects(assertPaperFonts(page, '#sample table', { paperLaneOnly: true }), /Wrong paper face/)
  await marked.evaluate(element => { element.style.removeProperty('font-family') })
  const legacy = '#sample .ps-figure-placeholder'
  await assertPaperFonts(page, legacy, { paperLaneOnly: true })
  await page.locator(legacy).evaluate(element => { element.style.fontFamily = 'system-ui' })
  await assert.rejects(assertPaperFonts(page, legacy, { paperLaneOnly: true }), /Unexpected paper font|Wrong paper face/)
  await page.locator(legacy).evaluate(element => { element.style.removeProperty('font-family') })
  for (const asset of new Set([...screenCore.map(font => font.path), ...mainPath.assets])) {
    assert.equal(fontRequests.slice(runStart).filter(row => '/' + row.relative === asset).length, 1, asset)
  }
  await page.evaluate(asset => {
    const style = document.createElement('style')
    style.textContent = '@font-face{font-family:QA-B;src:url(' + asset + ');unicode-range:U+0042}'
      + '@font-face{font-family:QA-BCD;src:url(' + asset + ');unicode-range:U+0042-0044}'
      + '@font-face{font-family:QA-System-Space;src:local(Arial),local("Liberation Sans"),local("DejaVu Sans");unicode-range:U+0020}'
      + '@font-face{font-family:QA-Paper-Space;src:url(' + asset + ');unicode-range:U+0020}'
    document.head.append(style)
    const fixture = document.createElement('div')
    fixture.id = 'provider-cases'
    fixture.innerHTML = '<div id="provider-cover" class="canonical-paper-cover-notices"><ol><li>English</li></ol></div>'
      + '<p id="provider-space">A B</p><p id="provider-mixed">A甲乙BCD</p>'
    document.querySelector('#sample').append(fixture)
  }, webFaces[0].shards[0].path)
  for (const [selector, family, property] of [
    ['#provider-cover li', 'EQB Source Han Serif', 'font-family'],
    ['#provider-cover li', 'EQB Source Han Serif', '--qa-marker-face'],
    ['#provider-space', 'QA-B, EQB Termes, EQB Source Han Serif', 'font-family'],
    ['#provider-mixed', 'QA-BCD, EQB Termes, EQB Source Han Serif', 'font-family'],
  ]) {
    await assertPaperFonts(page, selector, { paperLaneOnly: true })
    await page.locator(selector).evaluate((element, { family, property }) => element.style.setProperty(property, family), { family, property })
    const expected = property === '--qa-marker-face' ? /Wrong paper face.*::before/ : /Wrong paper face/
    await assert.rejects(assertPaperFonts(page, selector, { paperLaneOnly: true }), expected)
    await page.locator(selector).evaluate((element, property) => element.style.removeProperty(property), property)
  }
  await page.locator('#provider-cases').evaluate(fixture => {
    fixture.insertAdjacentHTML('beforeend', '<p id="provider-span"><span>A</span><span id="visible-space"> </span><span>B</span></p>'
      + '<p id="provider-nbsp">A&nbsp;B</p><p id="provider-prewrap" style="white-space:pre-wrap">A  B</p>'
      + '<p id="provider-indent"><span id="collapsed-space">\n    </span>A</p>')
  })
  const systemSpace = 'QA-System-Space, EQB Termes, EQB Source Han Serif'
  for (const selector of ['#provider-space', '#visible-space']) {
    await page.locator(selector).evaluate((element, family) => { element.style.fontFamily = family }, systemSpace)
    const width = await page.locator(selector).evaluate(element => {
      const node = element.firstChild
      const i = node.data.indexOf(' ')
      const range = document.createRange()
      range.setStart(node, i)
      range.setEnd(node, i + 1)
      return range.getBoundingClientRect().width
    })
    assert(width > 0, `${selector} paints an internal space`)
    await assert.rejects(assertPaperFonts(page, selector, { paperLaneOnly: true }), /Unexpected paper font in painted space U\+0020/)
    await page.locator(selector).evaluate(element => {
      element.style.fontFamily = 'QA-Paper-Space, EQB Termes, EQB Source Han Serif'
    })
    await assertPaperFonts(page, selector, { paperLaneOnly: true })
  }
  await assertPaperFonts(page, '#provider-span', { paperLaneOnly: true })
  await assertPaperFonts(page, '#provider-nbsp', { paperLaneOnly: true })
  await assertPaperFonts(page, '#provider-prewrap', { paperLaneOnly: true })
  await page.locator('#collapsed-space').evaluate((element, family) => { element.style.fontFamily = family }, systemSpace)
  assert.equal(await page.locator('#collapsed-space').evaluate(element => {
    const range = document.createRange()
    range.selectNodeContents(element)
    return range.getBoundingClientRect().width
  }), 0, 'layout discards indentation')
  await assertPaperFonts(page, '#provider-indent', { paperLaneOnly: true })
  console.log('PASS: painted spacing (including its own inline span) requires Paper; folded indentation creates no probe')
  await page.locator('#provider-cases').evaluate(element => element.remove())
  console.log('PASS: real numbering, whitespace, mixed runs and legacy table cannot hide a wrong provider')


  console.log('PASS: warm-up and real run selector share bytes for table, caption, and bold italic text')

  const rarePaths = webFaces.map(face => face.shards.find(shard => shard.ranges.some(([lo, hi]) => lo <= 0x9f98 && hi >= 0x9f98)).path)
  let repairPaper = false
  let releaseRail
  const holdRail = new Promise(resolve => { releaseRail = resolve })
  const scopeFault = url => rarePaths.includes(url.pathname)
  await page.route(scopeFault, async route => {
    const file = new URL(route.request().url()).pathname
    if (file === rarePaths[1]) await holdRail
    if (file === rarePaths[0] && !repairPaper) return route.fulfill({ status: 200, body: 'bad face' })
    return route.continue()
  })
  await page.goto(`${gateOrigin}/__font-gate?scopes`)
  try {
    await page.evaluate(() => window.renderScopes(true, true))
    const paperError = page.locator('[data-font-error="paper"]')
    await paperError.filter({ hasText: '试卷字体加载失败' }).waitFor()
    await page.locator('#paper p').waitFor({ state: 'hidden' })
    releaseRail()
    await page.locator('#rail p').waitFor({ state: 'visible' })
    await assertPaperFonts(page, '#rail', { paperLaneOnly: true })
    assert.match(await paperError.innerText(), /试卷字体加载失败/, 'successful rail does not erase the current paper error')
    await page.evaluate(() => window.renderScopes(false, true))
    await page.locator('#paper p').waitFor({ state: 'detached' })
    repairPaper = true
    await page.evaluate(() => window.renderScopes(true, true))
    await page.locator('#paper p').waitFor({ state: 'visible' })
    await assertPaperFonts(page, '#paper', { paperLaneOnly: true })
    assert.equal(await paperError.innerText(), '', 'only the recovered paper clears its error')
    console.log('PASS: independent lecture font scopes preserve and recover their own errors')
  } finally {
    releaseRail()
    await page.unroute(scopeFault)
  }

  let recover = false
  let pendingPaper = false
  let releaseOld
  let paperFaults = 0
  const oldFailure = new Promise(resolve => { releaseOld = resolve })
  await page.route(scopeFault, async route => {
    if (recover) return route.continue()
    if (new URL(route.request().url()).pathname === rarePaths[0]) {
      paperFaults++
      if (pendingPaper) await oldFailure
    }
    return route.fulfill({ status: 200, body: 'broken lecture face' })
  })
  await page.reload()
  try {
    const paperError = page.locator('[data-font-error="paper"]')
    const railError = page.locator('[data-font-error="rail"]')
    const failed = locator => locator.filter({ hasText: '试卷字体加载失败' }).waitFor()
    await page.evaluate(() => window.renderScopes(true, true))
    await Promise.all([failed(paperError), failed(railError)])
    const beforeHealthy = paperFaults
    await page.evaluate(() => window.renderScopes(true, true, ''))
    await page.waitForFunction(() => {
      const paper = document.querySelector('#paper p')
      return paper && paper.textContent === '' && !paper.hasAttribute('data-pending-lecture-paper-font')
    })
    await failed(paperError)
    await failed(railError)
    assert.equal(paperFaults, beforeHealthy, 'no-text transition does not retry the old asset')
    await page.evaluate(() => window.renderScopes(true, true, 'Healthy paper.'))
    await page.locator('#paper p').filter({ hasText: 'Healthy paper.' }).waitFor()
    await paperError.filter({ hasText: '试卷字体加载失败' }).waitFor({ state: 'hidden' })
    assert.equal(paperFaults, beforeHealthy, 'healthy replacement does not retry the old asset')
    await failed(railError)
    await assertPaperFonts(page, '#paper', { paperLaneOnly: true })
    pendingPaper = true
    await page.evaluate(() => window.renderScopes(true, true))
    await page.waitForFunction(() => document.querySelector('#paper [data-pending-lecture-paper-font]'))
    await page.evaluate(() => window.renderScopes(true, true, 'Healthy replacement.'))
    await page.locator('#paper p').filter({ hasText: 'Healthy replacement.' }).waitFor()
    const wire = page.waitForResponse(response => new URL(response.url()).pathname === rarePaths[0])
    releaseOld()
    await wire
    await page.waitForFunction(() => !document.querySelector('#paper [data-pending-lecture-paper-font]'))
    assert.equal(await paperError.innerText(), '', 'a late old failure cannot reappear on healthy content')
    await failed(railError)
    recover = true
    await page.evaluate(() => window.renderScopes(true, true))
    await page.locator('#paper p').filter({ hasText: '龘' }).waitFor()
    await assertPaperFonts(page, '#paper', { paperLaneOnly: true })
    await failed(railError)
    console.log('PASS: same-domain empty-to-healthy and direct replacements clear only their stale error and ignore a delayed failure')
  } finally {
    releaseOld()
    await page.unroute(scopeFault)
  }

  // Playwright routing disables the cache. This separate un-routed context
  // uses the origin to populate and read a genuinely damaged immutable entry.
  cacheProbe = []
  const cachePage = await webBrowser.newPage()
  await cachePage.goto(`${gateOrigin}/__font-cache-probe`)
  const poisoned = await cachePage.evaluate(async url => {
    const read = async () => (await (await fetch(url, { cache: 'force-cache' })).arrayBuffer()).byteLength
    return [await read(), await read()]
  }, cacheAsset.path)
  assert.deepEqual(poisoned, [7, 7])
  assert.equal(cacheProbe.length, 1, 'second read is served by the native cache')
  await cachePage.goto(`${gateOrigin}/__font-gate`)
  await cachePage.locator('#sample').waitFor()
  assert.equal(cacheProbe.length, 2, 'exactly one origin request repairs the corrupted cache entry')
  assert.match(cacheProbe[1] ?? '', /(?:^|[, ]+)no-cache(?:$|[, ]+)/)
  await cachePage.close()
  console.log('PASS: native immutable cache was poisoned, bypassed by reload, and the verified face mounted')

} finally {
  await webBrowser?.close()
  await vite.close()
}
