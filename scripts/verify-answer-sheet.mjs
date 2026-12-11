// 练习用答题卡: the model read from paper assets and the page packing.
// Model and packing checks, then one real PDF render. The route itself is
// checked in verify-paper-browse-open-bindings.mjs (direct).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildAnswerSheetModel, applicationFrame, continuationStarter, isGuangdongPaper } from '../shared/answer-sheet/answerSheetModel.mjs'
import { ANSWER_SHEET_LAYOUTS, GUANGDONG_LINE_PITCH, NATIONAL_LINE_PITCH_9_0, NATIONAL_LINE_PITCH_LAST } from '../shared/answer-sheet/answerSheetLayout.mjs'
import { buildAnswerSheetHtml, packAnswerSheet, renderAnswerSheetPdf } from '../server/exports/answerSheetRenderer.mjs'
import { closeChromiumPool } from '../server/draft-paper/chromiumPool.mjs'

const read = path => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))
const withListening = read('test-fixtures/paper-assets/paper-2024-jslk-english/paper-asset.json')
const guangdong = read('app/public/paper-assets/paper-mock-sz-2026-m1/latest/paper-asset.json')
const chongqing = read('app/public/paper-assets/paper-960d0f8d/latest/paper-asset.json')

const numbers = model => model.choices.map(choice => choice.number)
const optionsOf = (model, number) => model.choices.find(choice => choice.number === number).options.join('')
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index)

// A paper with listening prints its own listening questions: 全国式.
const national = buildAnswerSheetModel(withListening)
assert.equal(national.listening, 'paper')
assert.equal(national.layout, 'national')
assert.deepEqual(numbers(national), range(1, 55))
assert.equal(optionsOf(national, 1), 'ABC')
assert.equal(optionsOf(national, 21), 'ABCD')
assert.equal(optionsOf(national, 36), 'ABCDEFG')
assert.deepEqual(national.blanks, range(56, 65))
assert.deepEqual(national.writing.map(section => section.kind), ['application', 'continuation'])
assert.equal(national.writing[1].starters.length, 2)

// Guangdong: no listening, choices from 21: 广东式.
const gd = buildAnswerSheetModel(guangdong)
assert.equal(gd.guangdong, true)
assert.equal(gd.listening, 'none')
assert.equal(gd.layout, 'guangdong')
assert.deepEqual(numbers(gd), range(21, 55))
// The same paper without a Guangdong name: listening imported away, standard 1–20.
const renamed = structuredClone(guangdong)
renamed.paper.title = '26.3 某市高三一模英语试卷'
const standard = buildAnswerSheetModel(renamed)
assert.equal(standard.listening, 'standard')
assert.equal(standard.layout, 'national')
assert.deepEqual(numbers(standard), range(1, 55))
assert.equal(optionsOf(standard, 20), 'ABC')
assert.equal(isGuangdongPaper({ title: '2025年普通高等学校招生全国统一考试（广东卷）' }), true)
assert.equal(isGuangdongPaper({ title: '2025 浙江一模' }), false)
// A sources region decides over the title.
assert.equal(isGuangdongPaper({ title: '26.3广东深圳高三一模' }, '浙江'), false)
assert.equal(buildAnswerSheetModel(renamed, { region: '广东' }).listening, 'none')
// The teacher's pick wins over the guess, both ways.
assert.equal(gd.listeningDefault, 'without')
assert.equal(standard.listeningDefault, 'with')
const gdWith = buildAnswerSheetModel(guangdong, { listening: 'with' })
assert.equal(gdWith.listening, 'standard')
assert.deepEqual(numbers(gdWith), range(1, 55))
const nationalWithout = buildAnswerSheetModel(withListening, { listening: 'without' })
assert.equal(nationalWithout.layout, 'guangdong')
assert.deepEqual(numbers(nationalWithout), range(21, 55))
// A paper numbered from 1 without listening has no room for the standard 1–20:
// 「含听力」 leaves it as it is instead of printing 1–20 twice.
const fromOne = structuredClone(guangdong)
for (const question of Object.values(fromOne.content.questions)) question.questionNo -= 20
for (const blank of Object.values(fromOne.content.blanks ?? {})) if (Number.isInteger(blank.blankNo)) blank.blankNo -= 20
const fromOneWith = buildAnswerSheetModel(fromOne, { listening: 'with' })
assert.equal(fromOneWith.listening, 'none')
assert.deepEqual(numbers(fromOneWith), range(1, 35))
// 广东式 columns break at each 大题 and hold at most nine.
const gdColumns = packAnswerSheet(gd).pages[0].blocks[0].geometry.columns
  .map(column => `${column[0].number}-${column.at(-1).number}`)
assert.deepEqual(gdColumns, ['21-29', '30-35', '36-40', '41-49', '50-55'])

// Writing frames come from the task text.
const cq = buildAnswerSheetModel(chongqing)
assert.deepEqual(cq.writing[0], {
  kind: 'application', title: '应用文写作', salutation: 'Dear Chris,',
  opening: 'I’m Li Hua, a student reporter for our school newspaper.', closing: ['Yours,', 'Li Hua'], heading: '',
})
assert.equal(cq.writing[1].starters[0], 'What Skimmy had said made a lot of sense.')
assert.equal(continuationStarter('Paragraph 2: The next Saturday, I left.'), 'The next Saturday, I left.')
assert.deepEqual(applicationFrame({ instruction: '写一封信。\nDear Tom,\nYours,\nLi Hua' }),
  { salutation: 'Dear Tom,', opening: '', closing: ['Yours,', 'Li Hua'], heading: '' })
assert.deepEqual(applicationFrame({ instruction: '写一篇演讲稿。', applicationGiven: 'Should Clubs Set Requirements?' }),
  { salutation: '', opening: '', closing: [], heading: 'Should Clubs Set Requirements?' })

// Unknown blank questions fall back to number + line, with their group title.
const unknown = structuredClone(withListening)
const grammar = Object.values(unknown.content.groups).find(group => group.groupType === 'grammarFill')
grammar.groupType = 'errorCorrection'
grammar.title = '短文改错'
const fallback = buildAnswerSheetModel(unknown)
assert.deepEqual(fallback.blanks, [])
assert.deepEqual(fallback.fallbacks.map(item => item.number), range(56, 65))
assert.ok(packAnswerSheet(fallback).pages.flatMap(page => page.blocks).some(block => block.title === '短文改错'))

// Packing: every sample fits two A4 faces, no page overflows, the sheet
// order is choices → 语法填空 → 写作一 → 写作二, and 续写 breaks only between paragraphs.
for (const [name, model] of [['listening', national], ['guangdong', gd], ['standard', standard], ['letter', cq]]) {
  const { layout, pages, fit } = packAnswerSheet(model)
  const height = layout.contentBottom - layout.contentTop
  assert.equal(pages.length, 2, name)
  for (const page of pages) assert.ok(page.used <= height + 0.01, `${name} page overflows: ${page.used} > ${height}`)
  assert.ok(layout.linePitchSteps.includes(fit.linePitch), name)
  if (layout.id === 'national') assert.ok(fit.linePitch >= NATIONAL_LINE_PITCH_LAST, name)
  const kinds = pages.flatMap(page => page.blocks.map(block => block.kind)).filter(kind => kind !== 'zone')
  assert.deepEqual(kinds.slice(0, 3), ['choices', 'banner', 'blanks'], name)
  const continuation = pages.flatMap(page => page.blocks).filter(block => block.kind === 'writing' && block.section.kind === 'continuation')
  for (const block of continuation) assert.equal(block.rows.length % layout.continuationLinesPerParagraph, 0, name)
  const lines = pages.flatMap(page => page.blocks).filter(block => block.kind === 'writing')
    .flatMap(block => block.rows).filter(row => row.type === 'line').length
  const expected = model.writing.reduce((sum, section) => sum + (section.kind === 'continuation'
    ? section.starters.length * layout.continuationLinesPerParagraph : layout.applicationLines), 0)
  assert.equal(lines, expected, `${name} keeps every writing line`)
  console.log(`PASS ${name}: ${model.layout}, ${model.choices.length} choices, ${pages.length} faces, line ${fit.linePitch} mm${fit.compact ? ' (compact)' : ''}`)
}
assert.deepEqual(packAnswerSheet(gd).fit, { compact: false, linePitch: GUANGDONG_LINE_PITCH })
// 广东式 face 2: the 「请勿作答」 zone on top, then 写作第二节 (as on the original sheet).
assert.deepEqual(packAnswerSheet(gd).pages[1].blocks.map(block => block.kind), ['zone', 'writing'])
// The planning thread's floor: these samples stay at 9 mm or more.
for (const model of [national, standard, cq]) assert.ok(packAnswerSheet(model).fit.linePitch >= NATIONAL_LINE_PITCH_9_0)
assert.equal(ANSWER_SHEET_LAYOUTS.guangdong.applicationLines, 10)

// The HTML carries no answers and no official wording.
const html = buildAnswerSheetHtml(national)
for (const phrase of ['监制', '条形码', '阅卷机']) assert.equal(html.includes(phrase), false, phrase)
for (const answer of Object.values(withListening.answerKey?.answers ?? {}).map(entry => entry.answer).filter(value => typeof value === 'string' && value.length > 3)) {
  assert.equal(html.includes(`>${answer}<`), false)
}
assert.ok(html.includes('练习用答题卡'))
assert.match(html, /<body class="color-ink"/)
// 原卡红粉 is an opt-in colour, the layout is unchanged.
const red = buildAnswerSheetModel(withListening, { color: 'red' })
assert.equal(red.color, 'red')
assert.match(buildAnswerSheetHtml(red), /<body class="color-red"/)
assert.equal(buildAnswerSheetModel(withListening, { color: 'pink' }).color, 'ink')
assert.deepEqual(packAnswerSheet(red).fit, packAnswerSheet(national).fit)
assert.match(html, /data-line-pitch="10" data-compact="true"/)
console.log('PASS answer sheet HTML: practice wording only, no answers')

// One real render: A4, two pages.
try {
  const { pdfBytes, fileName } = await renderAnswerSheetPdf(guangdong)
  assert.equal(pdfBytes.subarray(0, 5).toString(), '%PDF-')
  assert.equal((pdfBytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length, 2)
  const box = pdfBytes.toString('latin1').match(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)/)
  assert.ok(box && Math.abs(Number(box[1]) - 595.3) < 1 && Math.abs(Number(box[2]) - 841.9) < 1, `A4 media box: ${box?.[0]}`)
  assert.equal(fileName, '26.3广东深圳高三一模-英语答题卡.pdf')
  console.log(`PASS answer sheet PDF: ${pdfBytes.length} bytes, two A4 pages`)
} finally {
  await closeChromiumPool()
}
