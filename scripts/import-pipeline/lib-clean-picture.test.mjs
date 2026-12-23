import { deepStrictEqual, equal, match } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { validDisplayVariant } from '../../shared/paper-canonical/richContent.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { planCleanPicture } from './lib-clean-picture.mjs'

// One black page, 100 x 100 points: whatever is erased turns white.
const pdf = execFileSync('magick', ['-size', '100x100', 'xc:black', '-density', '72', 'pdf:-'])
const box = (x, y, width, height) => ({ x, y, width, height })
const paper = () => ({
  materialization: { documents: [{ documentId: 'q', sha256: sha256(pdf) }], media: [{ mediaId: 'media:p:1', usage: 'content', kind: 'figure',
    extraction: { kind: 'pdf_crop', documentId: 'q', page: 1, region: box(0.2, 0.2, 0.4, 0.4) }, presentation: { widthRatio: 0.5 } }] },
  evidence: { documents: [{ documentId: 'q', pages: [{ page: 1, observations: [
    { text: '公众号', region: box(0.3, 0.3, 0.05, 0.05) }, { text: 'IAI', region: box(0.36, 0.3, 0.04, 0.05) }, { text: 'Price', region: box(0.3, 0.45, 0.1, 0.05) }] }] }] },
  sourceBytes: () => pdf,
})
const run = (detail, sources = paper()) => planCleanPicture(sources, { detail: { mediaId: 'media:p:1', reason: '盖掉标记', ...detail } })
const pixel = (bytes, x, y) => execFileSync('magick', ['png:-', '-format', `%[pixel:p{${x},${y}}]`, 'info:'], { input: bytes, encoding: 'utf8' })

test('a mark is painted over on a display version, and the source crop stays (BUB-616)', () => {
  const sources = paper()
  const { materialization, bytes, path } = run({ erase: [box(0.29, 0.29, 0.12, 0.07)] }, sources)
  const [media] = materialization.media
  equal(validDisplayVariant(media.displayVariant), true)
  deepStrictEqual([media.displayVariant.path, media.displayVariant.sha256, media.displayVariant.generator], [path, sha256(bytes), 'page-crop'])
  deepStrictEqual([media.extraction, media.presentation], [paper().materialization.media[0].extraction, { widthRatio: 0.5 }])
  // 0.4 of a 400 px page: the mark sits at 36..84 of 160.
  deepStrictEqual([/white|255/u.test(pixel(bytes, 50, 50)), /white|255/u.test(pixel(bytes, 100, 120))], [true, false])
  deepStrictEqual(sources.materialization, paper().materialization)
})

test('a wider cut keeps the printed size of the drawing', () => {
  equal(run({ region: box(0.1, 0.1, 0.6, 0.6) }).materialization.media[0].presentation.widthRatio, 0.75)
})

test('only words read as the mark can be painted over', () => {
  match(run({ erase: [box(0.29, 0.29, 0.12, 0.2)] }).reason, /不只是标记：Price/u)
  match(run({ erase: [box(0.5, 0.5, 0.05, 0.05)] }).reason, /没读到字/u)
  match(run({}).reason, /没写明/u)
  match(run({ region: box(0.7, 0.7, 0.2, 0.2) }).reason, /不在原来这张图上/u)
  match(run({ erase: [box(0.29, 0.29, 0.12, 0.07)] }, { ...paper(), sourceBytes: () => Buffer.from('x') }).reason, /登记的不同/u)
})
