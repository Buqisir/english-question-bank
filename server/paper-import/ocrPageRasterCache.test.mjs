// BUB-745: the programs of one import share what the first of them drew of a source page. Every case runs the
// real evidence code in processes of its own, with a pdftoppm in front that counts the pages it draws.
import { deepStrictEqual, equal } from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

const base = mkdtempSync(path.join(tmpdir(), 'ocr-raster-cache-'))
test.after(() => rmSync(base, { recursive: true, force: true }))

const pdf = path.join(base, 'page.pdf')
const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R>>',
  '<</Length 21>>stream\n20 20 60 30 re f\n    \nendstream']
let text = '%PDF-1.4\n'
const offsets = objects.map((object, index) => { const at = text.length; text += `${index + 1} 0 obj${object}endobj\n`; return at })
writeFileSync(pdf, `${text}xref\n0 5\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 5/Root 1 0 R>>\nstartxref\n${text.length}\n%%EOF\n`)

const tools = path.join(base, 'bin'), drawn = path.join(base, 'drawn.log')
mkdirSync(tools)
writeFileSync(path.join(tools, 'pdftoppm'), `#!/bin/sh
if [ "$1" = -v ]; then [ -z "$NO_VERSION" ] || exit 1; else echo page >> "${drawn}"; fi
exec "${execFileSync('sh', ['-c', 'command -v pdftoppm'], { encoding: 'utf8' }).trim()}" "$@"
`)
chmodSync(path.join(tools, 'pdftoppm'), 0o755)

const program = `
import { readFileSync } from 'node:fs'
import { captureNck1OcrPageRasters } from ${JSON.stringify(new URL('nck1OcrSourceEvidence.mjs', import.meta.url).href)}
import { sha256 } from ${JSON.stringify(new URL('../../shared/paper-canonical/stable.mjs', import.meta.url).href)}
const bytes = new Uint8Array(readFileSync(${JSON.stringify(pdf)}))
const [{ pages }] = captureNck1OcrPageRasters([{ documentId: 'd', role: 'question_source', mediaType: 'application/pdf', bytes, sha256: sha256(bytes), byteLength: bytes.byteLength, pageCount: 1 }])
console.log(JSON.stringify(pages[0].raster))`
const run = promisify(execFile)
/** What one program finds the page to be, and how often it had to draw it. */
async function look(directory, extra = {}) {
  const { EQB_OCR_RASTER_CACHE_DIR: _, ...inherited } = process.env
  writeFileSync(drawn, '')
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', program], { env: { ...inherited, PATH: `${tools}:${process.env.PATH}`, ...(directory ? { EQB_OCR_RASTER_CACHE_DIR: directory } : {}), ...extra } })
  return { raster: JSON.parse(stdout), draws: readFileSync(drawn, 'utf8').split('\n').length - 1 }
}
const truth = await look()
/** A cache folder with the page in it. */
async function filled(name) {
  const directory = path.join(base, name)
  await look(directory)
  const [file, ...others] = readdirSync(directory).map(entry => path.join(directory, entry))
  equal(others.length, 0)
  return { directory, file, kept: JSON.parse(readFileSync(file, 'utf8')) }
}
const OTHER = `sha256:${'f'.repeat(64)}`
const planted = kept => JSON.stringify({ ...kept, raster: { ...kept.raster, sha256: OTHER } })

test('the second program takes what the first one drew, and only the digest and size are kept', async () => {
  equal(truth.draws, 1)
  const { directory, kept } = await filled('shared')
  deepStrictEqual(await look(directory), { raster: truth.raster, draws: 0 })
  deepStrictEqual([Object.keys(kept), kept.raster], [['key', 'raster'], truth.raster])
})

test('without the setting nothing in the folder counts, as on the server', async () => {
  const { directory, file, kept } = await filled('unset')
  writeFileSync(file, planted(kept))
  equal((await look(directory)).raster.sha256, OTHER, '这份错摘要在设了变量时是读得到的')
  // Neither the import's own default folder nor any other is looked at.
  const home = path.join(base, 'home')
  mkdirSync(path.join(home, '.cache/eqbank/ocr-raster-v1'), { recursive: true })
  writeFileSync(path.join(home, '.cache/eqbank/ocr-raster-v1', path.basename(file)), planted(kept))
  deepStrictEqual(await look(null, { HOME: home }), truth)
})

test('a file that is damaged or about something else is drawn again and replaced', async () => {
  const { directory, file, kept } = await filled('damaged')
  const { pixelWidth: _, ...narrow } = kept.raster
  for (const [index, content] of [JSON.stringify(kept).slice(0, -20), '', 'null', JSON.stringify({ ...kept, raster: narrow }), JSON.stringify({ ...kept, raster: { ...kept.raster, sha256: 'x' } }),
    JSON.stringify({ ...JSON.parse(planted(kept)), key: OTHER }), JSON.stringify({ ...kept, raster: { ...kept.raster, sha256: OTHER, recipe: { ...kept.raster.recipe, density: 1 } } })].entries()) {
    writeFileSync(file, content)
    const open = path.join(base, `open-${index}`)
    linkSync(file, open)
    deepStrictEqual(await look(directory), truth, content)
    deepStrictEqual(JSON.parse(readFileSync(file, 'utf8')), kept)
    // Whoever has the old file open keeps reading it whole: the new one is moved into its place.
    equal(readFileSync(open, 'utf8'), content)
  }
})

test('programs side by side leave one whole file', async () => {
  const directory = path.join(base, 'together')
  const all = await Promise.all(Array.from({ length: 4 }, () => look(directory)))
  for (const { raster } of all) deepStrictEqual(raster, truth.raster)
  equal(readdirSync(directory).length, 1)
  deepStrictEqual(await look(directory), { raster: truth.raster, draws: 0 })
})

test('a folder that cannot be written costs time only', async () => {
  const occupied = path.join(base, 'a-file')
  writeFileSync(occupied, 'x')
  deepStrictEqual(await look(occupied), truth)
  equal(readFileSync(occupied, 'utf8'), 'x')
})

test('without a tool version nothing is read or kept', async () => {
  const { directory, file, kept } = await filled('versionless')
  writeFileSync(file, planted(kept))
  deepStrictEqual(await look(directory, { NO_VERSION: '1' }), truth)
  deepStrictEqual([readdirSync(directory), readFileSync(file, 'utf8')], [[path.basename(file)], planted(kept)])
})
