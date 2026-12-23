import { deepStrictEqual, equal, match } from 'node:assert/strict'
import test from 'node:test'
import { figureTextProblems, figureTextStops } from './lib-figure-text-check.mjs'

const words = (text, top = 100) => text.split(' ').map((value, index) => ({ text: value, box: { left: 100 + index * 40, top, width: 30, height: 20 } }))
const run = (list, width = 700, height = 100) => figureTextProblems({ words: list, pageWidth: 1000, pageHeight: 1500, pixels: { x: 90, y: 90, width, height } })

test('a wide, wordy figure is asked about, a chart label or a narrow picture is not (BUB-616)', () => {
  match(run(words('Site Hours Fee Main 10:00 $30 Garden 9:00 Free'))[0].message, /像是表格/u)
  deepStrictEqual(run(words('Speed 16% 27% 20%')), [])
  deepStrictEqual(run(words('Site Hours Fee Main 10:00 $30 Garden 9:00 Free'), 400), [])
  // A poster: as wide and wordy, but mostly picture.
  deepStrictEqual(run(words('Site Hours Fee Main 10:00 $30 Garden 9:00 Free'), 700, 300), [])
})

test('a footer or another publisher\'s mark inside the region is named, outside it is not', () => {
  match(run(words('第 2 页 （共 8 页）'))[0].message, /页脚/u)
  equal(run(words('Hardcover 共 20 页')).length, 0)
  match(run(words('微信 公众 号 IAI English'))[0].message, /公众号/u)
  equal(run(words('微信 公众 号 IAI English', 300)).length, 0)
})

test('a written reason lets a figure through, but never a footer', () => {
  const stops = (text, reason) => figureTextStops({ words: words(text), pageWidth: 1000, pageHeight: 1500, pixels: { x: 90, y: 90, width: 700, height: 100 } }, reason)
  const table = 'Site Hours Fee Main 10:00 $30 Garden 9:00 Free'
  deepStrictEqual([stops(table).length, stops(table, 'chart').length, stops(table, '原卷就是海报').length], [1, 1, 0])
  equal(stops('第 2 页 （共 8 页）', '原卷就是海报').length, 1)
})
