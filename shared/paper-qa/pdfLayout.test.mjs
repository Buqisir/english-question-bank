import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPdfLayout, parseBboxLayout } from './pdfLayout.mjs'

// Words get x positions: 5pt per character, a 3pt space, and a 30pt column gap before an
// option label (B. C. D.) unless `crowded` puts it one space after the previous word.
const line = (text, xMin, yMin, xMax, yMax, { crowded = false } = {}) => {
  let x = xMin
  const words = text.split(' ').map((w, k) => {
    if (k > 0) x += !crowded && /^[B-F][.．]$/u.test(w) ? 30 : 3
    const word = `<word xMin="${x}" yMin="${yMin}" xMax="${x + 5 * w.length}" yMax="${yMax}">${w}</word>`
    x += 5 * w.length
    return word
  })
  return `<line xMin="${xMin}" yMin="${yMin}" xMax="${xMax}" yMax="${yMax}">${words.join('')}</line>`
}
const page = (...lines) => `<page width="595" height="842"><flow><block>${lines.join('')}</block></flow></page>`

test('a centered title whose last line is one character fails', () => {
  const pages = parseBboxLayout(page(line('2024 年普通高等学校招生全国统一考试英语试', 120, 60, 475, 75), line('题', 290, 77, 305, 92)))
  assert.deepEqual(checkPdfLayout(pages).map((f) => [f.ruleId, f.level]), [['P1.orphan-chars', 'fail']])
})

test('a gloss bracket broken across lines fails', () => {
  const pages = parseBboxLayout(page(line('wore an insignia (徽', 60, 100, 300, 112), line('章) on his coat.', 60, 114, 200, 126)))
  assert.deepEqual(checkPdfLayout(pages).map((f) => f.ruleId), ['P2.gloss-bracket-split'])
})

test('a stem on one page with its options on the next fails; same page passes', () => {
  const split = parseBboxLayout(page(line('21. What is the text mainly about?', 60, 800, 400, 812))
    + page(line('A. Rules. B. Prices.', 80, 60, 400, 72), line('22. Why did he go?', 60, 80, 300, 92), line('A. To eat. B. To rest.', 80, 94, 400, 106)))
  assert.deepEqual(checkPdfLayout(split).map((f) => [f.ruleId, f.text]), [['P3.stem-options-split', '21. What is the text mainly about?']])
})

test('entities decode and clean pages pass', () => {
  const pages = parseBboxLayout(page(line('Tom &amp; Jerry', 60, 100, 200, 112)))
  assert.equal(pages[0].lines[0].text, 'Tom & Jerry')
  assert.deepEqual(checkPdfLayout(pages), [])
})

test('a cloze option block running over a page break is a candidate; footers do not cut the block', () => {
  const opt = (n, y) => line(`${n}. A. drove B. stopped C. reached D. left`, 60, y, 540, y + 12)
  const footer = line('第 8 页', 280, 810, 320, 822)
  const pages = parseBboxLayout(page(opt(41, 700), opt(42, 720), footer) + page(opt(43, 70), opt(44, 90)))
  assert.deepEqual(checkPdfLayout(pages).map((f) => [f.ruleId, f.level]), [['P3.option-block-split', 'candidate']])
})

test('a paragraph whose last line is one character at the left margin is not a title orphan', () => {
  const pages = parseBboxLayout(page(line('阅读下面短文，从每题所给的四个选项中选出可以填入空白处的最佳选', 57, 100, 538, 112), line('项。', 57, 114, 80, 126)))
  assert.deepEqual(checkPdfLayout(pages), [])
})

test('short options stacked in one column, a split table date, a leading dash, an empty economy page', () => {
  const body = (y) => line('Body text that spans the whole text column from margin to margin.', 57, y, 538, y + 12)
  const stacked = parseBboxLayout(page(body(200), line('28. Which aspect?', 57, 220, 300, 232),
    line('A. Its design.', 74, 240, 138, 252), line('B. Its findings.', 74, 260, 145, 272),
    line('C. Its purposes.', 74, 280, 149, 292), line('D. Its significance.', 74, 300, 165, 312), body(320)))
  assert.deepEqual(checkPdfLayout(stacked).map((f) => [f.ruleId, f.level]), [['P5.options-fell-to-one-column', 'fail']])
  const date = parseBboxLayout(page(line('September 23 – October', 60, 200, 160, 212), line('13', 60, 214, 75, 226)))
  assert.deepEqual(checkPdfLayout(date).map((f) => f.ruleId), ['P6.date-split-in-cell'])
  const dash = parseBboxLayout(page(line('– his uncle, who was a well-known actor.', 57, 200, 400, 212)))
  assert.deepEqual(checkPdfLayout(dash).map((f) => f.ruleId), ['P7.dash-at-line-start'])
  const sparse = parseBboxLayout(page(body(100), body(200)) + page(body(100)))
  assert.deepEqual(checkPdfLayout(sparse, { product: 'economy8' }).map((f) => f.ruleId), ['P8.page-bottom-empty'])
  assert.deepEqual(checkPdfLayout(sparse, { product: 'largeComplete' }), [])
})

test('2023 four provinces: a blank alone at a page top, crowded items and two column grids', () => {
  const top = parseBboxLayout(page(line('the deep waters of the Atlantic.', 60, 780, 400, 792)) + page(line('36', 60, 70, 75, 82), line('Many species could disappear.', 60, 86, 400, 98)))
  assert.deepEqual(checkPdfLayout(top).map((f) => [f.ruleId, f.page]), [['P9.blank-alone-at-page-top', 2]])
  const crowded = parseBboxLayout(page(line('B. Bill has found a good job. C. Bill has finished a project.', 220, 427, 506, 439, { crowded: true })))
  assert.deepEqual(checkPdfLayout(crowded).map((f) => f.ruleId), ['P10.option-items-crowded'])
  const row = (y, xs) => xs.map((x, k) => line(`${'ABC'[k]}. Item ${y}.`, x, y, x + 60, y + 12)).join('')
  const grids = parseBboxLayout(page(row(273, [77.7, 231.3, 384.9]), row(349, [74, 220, 366.1]), row(388, [74, 220, 366.1])))
  assert.deepEqual(checkPdfLayout(grids).map((f) => [f.ruleId, f.level]), [['P11.option-tracks-differ', 'candidate']])
  // A four-item row (another question type) is not a three-column grid.
  const four = parseBboxLayout(page(row(349, [74, 220, 366.1]), row(388, [74, 178, 282]) + line('D. Item.', 386, 388, 440, 400)))
  assert.deepEqual(checkPdfLayout(four).filter((f) => f.ruleId.startsWith('P11')), [])
})
