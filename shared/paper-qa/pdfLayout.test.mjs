import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPdfLayout, parseBboxLayout } from './pdfLayout.mjs'

const line = (text, xMin, yMin, xMax, yMax) =>
  `<line xMin="${xMin}" yMin="${yMin}" xMax="${xMax}" yMax="${yMax}">${text.split(' ').map((w) => `<word xMin="0" yMin="0" xMax="0" yMax="0">${w}</word>`).join('')}</line>`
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
