import { deepStrictEqual, equal, match } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { createDrawer, drawingFileName, drawingRequests, planFigureDrawings, readSvg, strayPlaces, withoutDrawings } from './lib-figure-drawing.mjs'
import { planFigureRecut } from './lib-figure-recut.mjs'

// A scan of 100 x 100 points at 344 ppi: a square on the left, a bar on the right, both in the frame.
const pdf = execFileSync('magick', ['-size', '478x478', 'xc:white', '-fill', 'black', '-draw', 'rectangle 120,120 190,190 rectangle 240,120 290,290', '-density', '344', 'pdf:-'])
const region = { x: 0.2, y: 0.2, width: 0.5, height: 0.5 }
const word = (id, text, x, y, width = 0.1) => ({ observationId: id, text, confidence: 0.95, region: { x: region.x + x * region.width, y: region.y + y * region.height, width: width * region.width, height: 0.06 * region.height } })
const directory = mkdtempSync(path.join(tmpdir(), 'figure-drawings-'))
const drawer = createDrawer()
after(async () => { await drawer.close(); rmSync(directory, { recursive: true, force: true }) })

// The same square and bar, in a canvas of 100 x 100.
const SQUARE = 'M10.2 10.2L39.7 10.2L39.7 39.7L10.2 39.7Z', BAR = 'M60.4 10.2L81.5 10.2L81.5 81.5L60.4 81.5Z'
const text = (id, words, x, y) => ({ id, kind: 'text', rect: { x, y, w: 30, h: 8 }, paragraphs: [{ runs: [{ text: words }] }] })
const blockOf = (paths, words) => ({ schemaVersion: 'figure-block-v1', canvas: { width: 100, height: 100 }, fontSize: 5, stack: ['drawing', ...words.map(part => part.id)],
  parts: [{ id: 'drawing', kind: 'path', label: '方块和柱子', rect: { x: 0, y: 0, w: 100, h: 100 }, viewBox: { width: 100, height: 100 }, layers: paths.map(d => ({ d, fill: '#000' })) }, ...words] })
const NAMES = [text('left', 'Boys 40%', 8, 86), text('right', 'Girls 54%', 58, 86)]

let count = 0
function setup({ use = 'content', observations = [], items = [], letterInPicture = false } = {}) {
  const mediaId = 'media:p:1'
  const start = { documents: [{ documentId: 'q', sha256: sha256(pdf) }], media: [{ mediaId, usage: 'content', kind: 'figure', sha256: 'sha256:old', pixelWidth: 100, pixelHeight: 100,
    extraction: { kind: 'pdf_crop', documentId: 'q', page: 1, region, density: 144 } }],
  groups: use === 'option' ? [{ questions: [{ ...(letterInPicture && { figureLayout: { intent: { labelFontSizePt: 0 } } }), options: [{ label: 'A', figure: { mediaId } }] }] }] : [] }
  const evidence = { documents: [{ documentId: 'q', pages: [{ page: 1, observations }] }] }
  const confirmation = { documents: [{ documentId: 'q', pages: [{ page: 1, orderedItems: items }] }] }
  const cut = planFigureRecut({ materialization: start, evidence, sourceBytes: () => pdf })
  const here = path.join(directory, String(count += 1))
  mkdirSync(here)
  return { mediaId, here, cut, plan: async drawing => {
    if (drawing) writeFileSync(path.join(here, drawingFileName(mediaId)), JSON.stringify({ schemaVersion: 'figure-drawing-v1', mediaId, baseSha256: cut.figures[0].shownSha256, ...drawing }))
    const result = await planFigureDrawings({ materialization: cut.materialization, evidence, confirmation, sourceBytes: () => pdf, readFile: () => cut.files[0].bytes, figures: cut.figures, directory: here, drawer })
    return { ...result, open: result.looks[0]?.open ?? null, shown: result.looks[0]?.shown }
  }, requests: () => drawingRequests({ materialization: cut.materialization, evidence, confirmation, figures: cut.figures, directory: here }) }
}
const named = () => setup({ observations: [word('1', 'Boys', 0.1, 0.87), word('2', '40%', 0.22, 0.87), word('3', 'Girls', 0.6, 0.87), word('4', '54%', 0.72, 0.87)],
  items: [{ observationIds: ['1', '2', '3', '4'], text: 'Boys 40% Girls 54%' }] })

test('a block drawn over the cut passes, is taken off again, and leaves the cut it was drawn from', async () => {
  const { cut, plan, requests } = named()
  deepStrictEqual([requests()[0].routes, requests()[0].words, requests()[0].places.length], [['block', 'picture'], ['Boys 40% Girls 54%'], 4])
  const { materialization, installed, open, refused } = await plan({ route: 'block', figureBlock: blockOf([SQUARE, BAR], NAMES) })
  deepStrictEqual([open, refused, installed[0].method], [[], [], 'figure-block'])
  equal(Boolean(materialization.media[0].figureBlock), true)
  deepStrictEqual(withoutDrawings(materialization, installed), cut.materialization)
  // A block edited in place comes off too, so the next run checks a drawing again.
  const edited = structuredClone(materialization)
  edited.media[0].figureBlock.parts[1].paragraphs[0].runs[0].text = 'Boys 90%'
  deepStrictEqual(withoutDrawings(edited, installed), cut.materialization)
  // What a recompile already dropped stays as it is.
  deepStrictEqual(withoutDrawings(cut.materialization, installed), cut.materialization)
})

test('a wrong number, a name at the wrong bar and a bar of the wrong height are each named', async () => {
  const { plan } = named()
  const number = await plan({ route: 'block', figureBlock: blockOf([SQUARE, BAR], [NAMES[0], text('right', 'Girls 45%', 58, 86)]) })
  match(number.open.join('\n'), /^字 校对稿有、新图没有「54」，新图有、校对稿没有「45」$/u)
  const swapped = await plan({ route: 'block', figureBlock: blockOf([SQUARE, BAR], [text('left', 'Girls 54%', 8, 86), text('right', 'Boys 40%', 58, 86)]) })
  equal(swapped.open.length, 2)
  match(swapped.open[0], /^字 位置：原卷「Boys 40」印在 left/u)
  const short = blockOf([SQUARE, BAR.replaceAll('10.2', '20')], NAMES)
  const lower = await plan({ route: 'block', figureBlock: short })
  equal(lower.open.length, 1, lower.open.join('\n'))
  match(lower.open[0], /^线 新图少了：/u)
  // A written reason answers exactly the place it copies.
  deepStrictEqual((await plan({ route: 'block', figureBlock: short, notes: [{ about: lower.open, reason: '原图这里是脏点' }] })).open, [])
  equal((await plan({ route: 'block', figureBlock: short, notes: [{ about: '线', reason: '都对' }] })).open.length, 1)
})

test('the sheet shows the words as the paper prints them, bold where they are bold', async () => {
  const { plan } = named()
  const ink = async marks => {
    const names = structuredClone(NAMES)
    for (const part of names) Object.assign(part.paragraphs[0].runs[0], marks)
    const { shown, open } = await plan({ route: 'block', figureBlock: blockOf([SQUARE, BAR], names) })
    equal(open.filter(line => line.startsWith('字')).length, 0)
    return 1 - Number(execFileSync('magick', ['png:-', '-gravity', 'south', '-crop', '100%x16%+0+0', '+repage', '-colorspace', 'gray', '-format', '%[fx:mean]', 'info:'], { input: shown, encoding: 'utf8' }))
  }
  const [plain, bold] = [await ink({}), await ink({ marks: ['bold'] })]
  equal(bold > plain * 1.15, true, `${plain} ${bold}`)
})

test('two colours that meet at the wrong place are named, though no line is missing', () => {
  // An orange bar going on as a purple one: in grey the two are 80 apart, less than a line stands out.
  const bar = end => {
    const rgb = Buffer.alloc(100 * 100 * 3), gray = Buffer.alloc(100 * 100)
    for (let at = 0; at < gray.length; at += 1) { const orange = at % 100 < end; rgb.set(orange ? [255, 107, 34] : [118, 27, 189], at * 3); gray[at] = orange ? 143 : 72 }
    return { rgb, gray }
  }
  const places = (left, right) => strayPlaces({ base: bar(left).gray, drawn: bar(right).gray, tint: [bar(left).rgb, bar(right).rgb], width: 100, height: 100, words: [], ppi: 200 }).places
  deepStrictEqual([places(60, 60), places(60, 61)], [[], []])
  deepStrictEqual(places(60, 40), ['色 和原图不同：x 40–60，y 0–100'])
})

test('the cut itself cannot come back inside a drawing', async () => {
  const { plan } = named()
  const whole = { x: 0, y: 0, w: 100, h: 100 }
  const pasted = { schemaVersion: 'figure-block-v1', canvas: { width: 100, height: 100 }, fontSize: 5, stack: ['photo'], parts: [{ id: 'photo', kind: 'image', rect: whole, crop: whole, label: '截图' }] }
  match((await plan({ route: 'block', figureBlock: pasted })).refused[0], /还贴着原卷的截图/u)
  match((await plan({ route: 'vector', svg: 'a.svg' })).refused[0], /要做成图形块/u)
  match((await plan({ route: 'picture', file: 'a.png', sha256: 'sha256:a', words: [] })).refused[0], /先给 Owner 看/u)
  for (const [body, problem] of [['<image href="#a"/>', /不收 <image>/u], ['<foreignObject/>', /不收/u], ['<rect onload="x()"/>', /脚本/u], ['<use href="https://x/a.svg#a"/>', /外部/u],
    ['<rect fill="url(https://x)"/>', /外部/u], ['<rect fill="url(#p)"/>', null]]) {
    const { problem: said = null } = readSvg(`<svg viewBox="0 0 10 10">${body}</svg>`)
    if (problem) match(said, problem)
    else equal(said, null)
  }
  match(readSvg('<svg width="10"/>').problem, /viewBox/u)
  deepStrictEqual(readSvg('<svg viewBox="0 0 9 9"><text>Data: 2020</text></svg>').words, ['Data: 2020'])
})

test('a drawing of an earlier cut, or none, is asked for; one that waits for the Owner is kept apart', async () => {
  const { plan } = named()
  deepStrictEqual((await plan()).missing.map(({ stale }) => stale), [false])
  deepStrictEqual((await plan({ baseSha256: 'sha256:before', route: 'block', figureBlock: blockOf([SQUARE, BAR], NAMES) })).missing.map(({ stale }) => stale), [true])
  const { waiting, installed } = await plan({ route: 'picture', waiting: '噪点多，描线会糊' })
  deepStrictEqual([waiting[0].reason, installed], ['噪点多，描线会糊', []])
})

test('where the page leaves the letter to the picture, a drawing without it stops', async () => {
  const { here, plan } = setup({ use: 'option', letterInPicture: true, observations: [word('1', 'A.', 0.01, 0.01, 0.06)], items: [{ observationIds: ['1'], text: 'A.' }] })
  const open = async more => {
    writeFileSync(path.join(here, 'a.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="${SQUARE}${BAR}"/>${more}</svg>`)
    return (await plan({ route: 'vector', svg: 'a.svg' })).open.filter(key => key.startsWith('字')).join('\n')
  }
  match(await open(''), /图里也没有「A」/u)
  equal(await open('<text x="2" y="6" font-size="5">A.</text>'), '')
})

test('a picture option is drawn as vectors at 600 ppi without its letter', async () => {
  const { here, plan } = setup({ use: 'option', observations: [word('1', 'A.', 0.01, 0.01, 0.06)], items: [{ observationIds: ['1'], text: 'A.' }] })
  const svg = more => writeFileSync(path.join(here, 'a.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="${SQUARE}${BAR}"/>${more}</svg>`)
  svg('')
  const { files, installed, open, materialization } = await plan({ route: 'vector', svg: 'a.svg' })
  deepStrictEqual([open, files.length, installed[0].method, materialization.media[0].displayVariant.sha256], [[], 1, 'vector', sha256(files[0].bytes)])
  equal(Math.abs(Buffer.from(files[0].bytes).readUInt32BE(16) - 0.5 * 100 / 72 * 600) < 5, true)
  svg('<text x="2" y="6" font-size="5">A.</text>')
  match((await plan({ route: 'vector', svg: 'a.svg' })).open.join('\n'), /图里还有选项字母「A」/u)
  // Words nobody proofread cannot be compared, so somebody has to read them.
  svg('<text x="20" y="60" font-size="5">P1</text>')
  match((await plan({ route: 'vector', svg: 'a.svg' })).open.join('\n'), /新图有、校对稿没有「P 1」/u)
  match((await plan({ route: 'block', figureBlock: blockOf([SQUARE, BAR], []) })).refused[0], /不能用图形块/u)
})
