// 练习用答题卡: the model read from paper assets and the page packing.
// Model and packing checks, then one real PDF render. The route itself is
// checked in verify-paper-browse-open-bindings.mjs (direct).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { answerSheetTitle, buildAnswerSheetModel, applicationFrame, continuationStarter, isGuangdongPaper } from '../shared/answer-sheet/answerSheetModel.mjs'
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
// 「<name> 英语答题卡」: no subject or paper word is left at the end to read twice.
for (const [title, expected] of [
  ['26.3 某市高三一模英语试卷', '26.3 某市高三一模'],
  ['莆田市2026届高中毕业班第二次质量调研测试试卷 英语试题卷', '莆田市2026届高中毕业班第二次质量调研测试'],
  ['重庆市九龙坡区2026届高三第一学期期中考试 英语学科 试题卷', '重庆市九龙坡区2026届高三第一学期期中考试'],
  ['台州市2026届高三第一次教学质量评估试题 英语学科试题卷', '台州市2026届高三第一次教学质量评估'],
  ['2026年普通高等学校招生全国统一考试11月调研测试卷 英语试题卷', '2026年普通高等学校招生全国统一考试11月调研测试'],
  ['诸暨市2026年5月高三适应性考试试题（英语）', '诸暨市2026年5月高三适应性考试'],
  ['2022年普通高等学校招生全国统一考试英语（全国甲卷）', '2022年普通高等学校招生全国统一考试（全国甲卷）'],
  ['浙江省镇海中学2026年5月高三高考模拟测试英语试题（5月卷）', '浙江省镇海中学2026年5月高三高考模拟测试（5月卷）'],
  // A grade said before is not repeated at the end; one said only there stays.
  ['2026年湖北省新八校协作体高三4月联考 高三英语试题卷', '2026年湖北省新八校协作体高三4月联考'],
  ['2026届T8高三部分重点中学12月联合测评 高三年级英语试题卷', '2026届T8高三部分重点中学12月联合测评'],
  ['南宁市2026届高中毕业班第一次摸底测试高三英语试题卷', '南宁市2026届高中毕业班第一次摸底测试高三'],
  // 考 and 测: the exam's own name stays whole.
  ['某市2026届高三联考试题', '某市2026届高三联考'], ['某校高三月考试卷', '某校高三月考'], ['某市高三期中考试卷', '某市高三期中考试'],
  ['某市高三质量检测试题', '某市高三质量检测'], ['某市高三模拟测试卷', '某市高三模拟测试'], ['某市高三一模英语试题与答案', '某市高三一模'],
  ['浙江省2026年1月首考试题', '浙江省2026年1月首考'], ['某校选考试卷', '某校选考'], ['2026年浙江省学考试题', '2026年浙江省学考'],
  ['某市高三统测试题', '某市高三统测'], ['某校高三周测试卷', '某校高三周测'], ['某校高三月测试题', '某校高三月测'],
  // …but 入学考试, 开学考试 and 阶段考试 are not 学考 or 段考.
  ['某校高一入学考试卷', '某校高一入学考试'], ['某校高三开学考试题', '某校高三开学考试'], ['某市高三阶段考试卷', '某市高三阶段考试'],
  // An answer note goes with the word that joins it on.
  ['某市高三联考英语试题含答案', '某市高三联考'], ['某市高三联考英语试题+答案', '某市高三联考'], ['某市高三联考英语试题、参考答案', '某市高三联考'],
  // Kept as they are.
  ['长郡中学2026届高三月考试卷（二）英语学科试题卷', '长郡中学2026届高三月考试卷（二）'],
  ['郑州市2026年高中毕业年级第一次质量预测高三英语适应性试题', '郑州市2026年高中毕业年级第一次质量预测高三英语适应性试题'],
  ['青岛市2026年1月高三年级部分学生调研检测 高三英语 适应性试题', '青岛市2026年1月高三年级部分学生调研检测 高三英语 适应性试题'],
  ['绍兴市柯桥区2026年1月浙江省高考科目考试 高三英语 适应性试题', '绍兴市柯桥区2026年1月浙江省高考科目考试 高三英语 适应性试题'],
  ['2025-2026学年第二学期浙江省精诚联盟适应性联考高三英语学科练习', '2025-2026学年第二学期浙江省精诚联盟适应性联考高三英语学科练习'],
  // Nothing but a year or grade would be left: the whole name is printed.
  ['2026届高三英语试题', '2026届高三英语试题'], ['2025年12月试题', '2025年12月试题'], ['英语试卷', '英语试卷'], ['英语（全国甲卷）', '英语（全国甲卷）'], ['某市适应性英语试题', '某市适应性英语试题'], ['', '英语'],
]) assert.equal(answerSheetTitle(title), expected)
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

// The application box prints what the paper's own box prints: the canonical
// given parts the route projects (answerRegion.givenTop / givenBottom), as is.
const cqGroup = Object.keys(chongqing.content.groups).find(id => /application/.test(id))
const cq = buildAnswerSheetModel(chongqing, { applicationGiven: { [cqGroup]: {
  top: [{ role: 'salutation', text: 'Dear Chris,' }, { role: 'opening', text: 'I’m Li Hua, a student reporter for our school newspaper.' }],
  bottom: [{ role: 'closing', text: 'Yours,' }, { role: 'signature', text: 'Li Hua' }],
} } })
assert.deepEqual(cq.writing[0], {
  kind: 'application', title: '应用文写作', headings: [], salutation: 'Dear Chris,',
  opening: 'I’m Li Hua, a student reporter for our school newspaper.', closing: ['Yours,', 'Li Hua'], closingAlign: 'right', drawing: null,
})
// No canonical parts: nothing is guessed from the prompt text.
assert.deepEqual(buildAnswerSheetModel(chongqing).writing[0], { kind: 'application', title: '应用文写作', headings: [], salutation: '', opening: '', closing: [], closingAlign: 'right', drawing: null })
assert.equal(cq.writing[1].starters[0], 'What Skimmy had said made a lot of sense.')
// A title, a speech opening, two titles to choose from: printed as the box has them.
assert.deepEqual(applicationFrame({ top: [{ role: 'title', text: 'Youth and Me' }], bottom: [] }), { headings: ['Youth and Me'], salutation: '', opening: '', closing: [], closingAlign: 'right', drawing: null })
// The paper's drawing box comes along, and still fits two faces.
const drawn = buildAnswerSheetModel(chongqing, { applicationGiven: { [cqGroup]: { top: [{ role: 'salutation', text: 'Dear Tom,' }], bottom: [], drawing: '（做图处）' } } })
assert.equal(drawn.writing[0].drawing, '（做图处）')
assert.ok(buildAnswerSheetHtml(drawn).includes('class="drawing-box"'))
assert.ok(packAnswerSheet(drawn).pages.length <= 2)
// Wherever the application box breaks, the drawing box has its own height of
// lines under it on its page.
for (const page of packAnswerSheet(drawn).pages) for (const block of page.blocks) {
  const at = block.rows?.findIndex(row => row.type === 'drawing') ?? -1
  if (at >= 0) assert.ok(block.rows.slice(at + 1).reduce((sum, row) => sum + row.pitch, 0) >= block.rows[at].side)
}
assert.deepEqual(applicationFrame({ top: [{ role: 'opening', text: 'Good morning! Today I’m honored to talk about my handicraft.' }], bottom: [{ role: 'closing', text: 'Thank you for listening.' }] }),
  { headings: [], salutation: '', opening: 'Good morning! Today I’m honored to talk about my handicraft.', closing: ['Thank you for listening.'], closingAlign: 'left', drawing: null })
assert.deepEqual(applicationFrame({ top: [{ role: 'title', text: 'A Thank-You Note to ________' }, { role: 'title', text: 'An Apology to ________' }], bottom: [] }).headings,
  ['A Thank-You Note to ________', 'An Apology to ________'])
// A signed letter ends on the right, a lone sign-off on the left (BUB-615), on the sheet and on the paper.
assert.ok(buildAnswerSheetHtml(cq).includes('<div class="w-row closing right"'))
const speech = buildAnswerSheetModel(chongqing, { applicationGiven: { [cqGroup]: { top: [], bottom: [{ role: 'closing', text: 'Thank you!' }] } } })
assert.match(buildAnswerSheetHtml(speech), /<div class="w-row closing left"[^>]*>Thank you!</u)
for (const text of ['Yours sincerely, Li Hua', 'Yours,']) assert.equal(applicationFrame({ bottom: [{ role: 'closing', text }] }).closingAlign, 'right', text)
assert.equal(continuationStarter('Paragraph 2: The next Saturday, I left.'), 'The next Saturday, I left.')

// 短文改错 (old national papers) is corrected on the passage: the sheet prints
// it, without the Chinese instructions, not ten numbered lines (BUB-592).
const correctionPaper = structuredClone(withListening)
const correctionGroup = Object.values(correctionPaper.content.groups).find(group => group.groupType === 'grammarFill')
correctionGroup.groupType = 'errorCorrection'
correctionGroup.title = 'writing.short-error-correction'
const passage = [
  'My mom is really concerning with the health of everyone in our families. In order to make surely all of us are in good health, and she makes specific plans for us. For example, every morning, my dad has to have the bowl of egg soup while I had to eat an apple.',
  'But he insists on us eating healthy food. Understanding her good intentions, I eat all the food what is provided by Mom with appreciation.',
]
correctionGroup.passage = { paragraphs: ['71. 假定英语课上老师要求同桌之间交换修改作文。', '删除：把多余的词用斜线（\\）划掉。', ...passage].map(text => ({ text })) }
for (const id of correctionGroup.questionIds) correctionPaper.content.questions[id].questionNo = null
for (const listening of ['auto', 'without']) {
  const model = buildAnswerSheetModel(correctionPaper, { listening })
  assert.deepEqual(model.corrections, [{ title: '短文改错', paragraphs: passage }])
  assert.deepEqual([model.blanks, model.fallbacks], [[], []])
  const { pages } = packAnswerSheet(model)
  assert.ok(pages.length <= 2)
  const block = pages.flatMap(page => page.blocks).find(entry => entry.kind === 'correction')
  assert.equal(block.label, '写作 第一节　短文改错')
  assert.equal(block.lines.map(line => line.text).join(' '), passage.join(' '))
  assert.equal(block.lines.filter(line => line.first).length, 2)
  const sheet = buildAnswerSheetHtml(model)
  assert.equal(sheet.includes('short-error-correction'), false)
  assert.equal(sheet.includes('假定英语课上'), false)
}
// The nine papers online with 短文改错 (paragraphs as published): only the
// Chinese instructions go, and every sheet keeps two faces at full pitch.
const published = read('test-fixtures/answer-sheet/error-correction-paragraphs.json')
assert.equal(Object.keys(published).length, 9)
for (const [paperId, paragraphs] of Object.entries(published)) {
  correctionGroup.passage = { paragraphs: paragraphs.map(text => ({ text })) }
  const english = paragraphs.filter(text => !/\p{Script=Han}/u.test(text))
  assert.equal(english.length, paperId === 'paper-gaokao-2020-national-iii' ? 2 : 1, paperId)
  for (const listening of ['auto', 'without']) {
    const model = buildAnswerSheetModel(correctionPaper, { listening })
    assert.deepEqual(model.corrections[0].paragraphs, english, paperId)
    // The rest of these papers: choices up to 60, 语法填空 61–70, one 书面表达.
    const choices = [...model.choices, ...range(56, 60).map(number => ({ number, options: ['A', 'B', 'C', 'D'], kind: 'cloze' }))]
    const { pages, fit } = packAnswerSheet({ ...model, choices, blanks: range(61, 70), writing: model.writing.slice(0, 1) })
    assert.equal(pages.length, 2, `${paperId} ${listening}`)
    assert.equal(fit.compact, false, `${paperId} ${listening}`)
    assert.equal(pages[0].blocks.at(-1).kind, 'correction', `${paperId} ${listening}`)
    if (paperId.endsWith('iii')) console.log(`PASS ${paperId} ${listening}: face 1 ${pages[0].used.toFixed(1)} mm of 258`)
  }
}
// An English paragraph with a Chinese gloss is passage, not instruction.
const glossed = 'We went to a famous restaurant and ordered hotpot（火锅）, which tasted greatly, and then we visited the Hongya Cave（洪崖洞） in the evening with a friend of me before we take the train home.'
correctionGroup.passage = { paragraphs: ['修改：在错的词下划一横线，并在该词下面写出修改后的词。', passage[0], glossed].map(text => ({ text })) }
assert.deepEqual(buildAnswerSheetModel(correctionPaper).corrections[0].paragraphs, [passage[0], glossed])
// Without a passage: numbered lines under the Chinese name, never 0 or a code.
delete correctionGroup.passage
const fallback = buildAnswerSheetModel(correctionPaper)
assert.deepEqual(fallback.fallbacks, range(1, 10).map(number => ({ number, title: '短文改错' })))
assert.ok(packAnswerSheet(fallback).pages.flatMap(page => page.blocks).some(block => block.title === '短文改错'))
// Any other unknown type: its own Chinese title, or a neutral one for a code.
correctionGroup.groupType = 'somethingNew'
assert.deepEqual(buildAnswerSheetModel(correctionPaper).fallbacks, [])
correctionGroup.questionIds.forEach((id, index) => { correctionPaper.content.questions[id].questionNo = 56 + index })
assert.deepEqual(new Set(buildAnswerSheetModel(correctionPaper).fallbacks.map(item => item.title)), new Set(['其他题']))
correctionGroup.title = '单词拼写'
assert.deepEqual(new Set(buildAnswerSheetModel(correctionPaper).fallbacks.map(item => item.title)), new Set(['单词拼写']))
correctionGroup.groupType = 'errorCorrection'
correctionGroup.passage = { paragraphs: [...passage, glossed].map(text => ({ text })) }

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

  // Each 短文改错 line prints on one line inside its box: the line breaks are
  // worked out from font advances, so check them against the real page text.
  {
    const model = buildAnswerSheetModel(correctionPaper)
    const { pdfBytes: bytes } = await renderAnswerSheetPdf(correctionPaper)
    const rows = pdfTextRows(bytes)
    const { layout, pages } = packAnswerSheet(model)
    const lines = pages.flatMap(page => page.blocks).find(block => block.kind === 'correction').lines
    const right = (layout.contentLeft + layout.contentWidth - 4) / 25.4 * 72
    for (const line of lines) {
      const row = rows.find(entry => entry.text === line.text.replaceAll(' ', ''))
      assert.ok(row, `printed whole on one line: ${line.text}`)
      assert.ok(row.right <= right, `inside the box: ${line.text}`)
    }
    console.log(`PASS answer sheet 短文改错: ${lines.length} passage lines inside the box`)
  }

  // Every option letter sits at the centre of its box on the printed page, in
  // both colours (Owner 12-10 and 12-21: some letters were off-centre). Read
  // from pixels: the PDF rasterised at 600 dpi, each box frame found by size,
  // the ink inside it measured. Tolerance 0.07 mm, under 2 px at 600 dpi; the
  // old HTML boxes were off by up to 0.19 mm.
  for (const color of ['ink', 'red']) {
    const { pdfBytes: bytes } = await renderAnswerSheetPdf(withListening, { color })
    const offsets = bubbleOffsets(bytes)
    // The options, plus √ and × in the 填涂样例 (the filled sample has no ink inside).
    const expected = national.choices.reduce((sum, choice) => sum + choice.options.length, 0) + 2
    assert.equal(offsets.length, expected, `${color}: found ${offsets.length} option boxes, expected ${expected}`)
    const worst = offsets.reduce((max, box) => Math.max(max, Math.abs(box.dx), Math.abs(box.dy)), 0)
    const off = offsets.filter(box => Math.abs(box.dx) > 0.07 || Math.abs(box.dy) > 0.07)
    assert.equal(off.length, 0, `${color}: letters off-centre: ${JSON.stringify(off.slice(0, 5))}`)
    console.log(`PASS answer sheet ${color}: ${offsets.length} option letters centred, worst ${worst.toFixed(3)} mm`)
  }
} finally {
  await closeChromiumPool()
}

// Text rows of page 1 (spaces left out) with their right end in points. The
// words are put in rows by height here: pdftotext's own order breaks where a
// line mixes two fonts. Passage rows are 31 pt apart, two fonts on one row a few.
function pdfTextRows(pdfBytes) {
  const out = execFileSync('pdftotext', ['-f', '1', '-l', '1', '-bbox', '-', '-'], { input: pdfBytes, encoding: 'utf8' })
  const unescape = value => value.replaceAll('&apos;', "'").replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
  const rows = []
  const words = [...out.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)<\/word>/gu)]
    .map(match => ({ left: Number(match[1]), right: Number(match[3]), y: (Number(match[2]) + Number(match[4])) / 2, text: unescape(match[5]) }))
    .sort((one, other) => one.y - other.y)
  for (const word of words) {
    if (rows.length && word.y - rows.at(-1)[0].y < 6) rows.at(-1).push(word)
    else rows.push([word])
  }
  return rows.map((row) => {
    row.sort((one, other) => one.left - other.left)
    return { text: row.map(word => word.text).join(''), right: Math.max(...row.map(word => word.right)) }
  })
}

// Rasterise page 1 at 600 dpi (grey) and, for each component the size of an
// option box (4 × 2.6 mm), return how far the ink inside it sits from the
// frame's centre, in mm (dx right, dy down).
function bubbleOffsets(pdfBytes) {
  const dir = mkdtempSync(join(tmpdir(), 'answer-sheet-'))
  try {
    writeFileSync(join(dir, 'sheet.pdf'), pdfBytes)
    execFileSync('pdftoppm', ['-r', '600', '-gray', '-f', '1', '-l', '1', join(dir, 'sheet.pdf'), join(dir, 'page')])
    const pgm = readFileSync(join(dir, 'page-1.pgm'))
    const header = pgm.toString('latin1', 0, 40).match(/^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/)
    const [width, height] = [Number(header[1]), Number(header[2])]
    const pixels = pgm.subarray(header[0].length)
    const dark = index => pixels[index] < 200
    const mm = 600 / 25.4
    // Connected components of dark pixels (union-find over pixels, 4-neighbour).
    const parent = new Int32Array(width * height).fill(-1)
    const find = node => { while (parent[node] !== node) { parent[node] = parent[parent[node]]; node = parent[node] } return node }
    const join2 = (a, b) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent[rb] = ra }
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = y * width + x
        if (!dark(index)) continue
        parent[index] = index
        if (x && parent[index - 1] >= 0) join2(index - 1, index)
        if (y && parent[index - width] >= 0) join2(index - width, index)
      }
    }
    const boxes = new Map()
    for (let index = 0; index < parent.length; index += 1) {
      if (parent[index] < 0) continue
      const root = find(index)
      const x = index % width
      const y = (index - x) / width
      const box = boxes.get(root) ?? { x0: x, x1: x, y0: y, y1: y }
      box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x); box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y)
      boxes.set(root, box)
    }
    const inset = Math.round(0.3 * mm)
    const offsets = []
    for (const [root, box] of boxes) {
      const w = box.x1 - box.x0 + 1
      const h = box.y1 - box.y0 + 1
      if (Math.abs(w / mm - 4) > 0.4 || Math.abs(h / mm - 2.6) > 0.4) continue
      // A frame: its own pixels on all four sides at their midpoints.
      const own = (x, y) => [-2, -1, 0, 1, 2].some(step => {
        const index = (y + (x === box.x0 || x === box.x1 ? step : 0)) * width + x + (x === box.x0 || x === box.x1 ? 0 : step)
        return parent[index] >= 0 && find(index) === root
      })
      const midX = (box.x0 + box.x1) >> 1
      const midY = (box.y0 + box.y1) >> 1
      if (!own(box.x0, midY) || !own(box.x1, midY) || !own(midX, box.y0) || !own(midX, box.y1)) continue
      let ink = null
      for (let y = box.y0 + inset; y <= box.y1 - inset; y += 1) {
        for (let x = box.x0 + inset; x <= box.x1 - inset; x += 1) {
          const index = y * width + x
          if (parent[index] < 0 || find(index) === root) continue
          ink = ink ?? { x0: x, x1: x, y0: y, y1: y }
          ink.x0 = Math.min(ink.x0, x); ink.x1 = Math.max(ink.x1, x); ink.y0 = Math.min(ink.y0, y); ink.y1 = Math.max(ink.y1, y)
        }
      }
      if (!ink) continue
      const round = value => Math.round(value * 1000) / 1000
      offsets.push({
        at: [round(box.x0 / mm), round(box.y0 / mm)],
        dx: round(((ink.x0 + ink.x1) / 2 - (box.x0 + box.x1) / 2) / mm),
        dy: round(((ink.y0 + ink.y1) / 2 - (box.y0 + box.y1) / 2) / mm),
      })
    }
    return offsets
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
