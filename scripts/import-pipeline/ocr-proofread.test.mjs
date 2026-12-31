import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { checkedSourceReferences as buildSourceReferences, writingOwnershipChecks } from './ocr-writing-ownership-test-helpers.mjs'
import { joinTranscriptTurns, isAnswerFurniture, referenceLineBoundary, writingSectionAfterPart,
  buildTranscriptJoinDocuments } from './ocr-proofread.mjs'
import { prepareSourceReferences, validateSourceReferences } from '../../server/paper-import/sourceReferences.mjs'
import { assertSourceReferenceAdmission } from '../../server/paper-import/sourceReferenceAdmission.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { prepareSourceReferenceWritingItems, sourceReferenceWritingLifecycle } from '../../server/paper-import/sourceReferenceWritingTask.mjs'

after(() => console.log(`Writing ownership differential: ${JSON.stringify(writingOwnershipChecks)}`))

test('figure-sizes accepts explicit body width for a page without text observations', t => {
  const paperId = `paper-synthetic-body-width-${process.pid}`
  const directory = path.resolve(import.meta.dirname, 'papers', paperId)
  const staged = path.join(directory, 'materialization')
  assert(!existsSync(directory))
  mkdirSync(staged, { recursive: true })
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const json = (file, value) => writeFileSync(path.join(directory, file), JSON.stringify(value))
  json('universal-source-manifest.json', { documents: [] })
  json('materialization/nck1-source-materialization-v1.json', { media: [{
    mediaId: 'chart', usage: 'content', presentation: { widthRatio: 1 },
    extraction: { kind: 'pdf_crop', documentId: 'questions', page: 12, region: { width: .4 } },
  }] })
  json('materialization/nck1-ocr-source-evidence-v1.json', { documents: [] })
  const run = args => spawnSync(process.execPath, [path.join(import.meta.dirname, 'ocr-proofread.mjs'),
    'figure-sizes', paperId, ...args], { encoding: 'utf8' })
  assert.match(run([]).stderr, /Too few text observations/u)
  for (const value of ['0', '-1', '1.1', 'NaN', 'Infinity', '']) {
    const invalid = run(['--body-width-ratio', value])
    assert.notEqual(invalid.status, 0)
    assert.match(invalid.stderr, /body-width-ratio/u)
  }
  const result = run(['--body-width-ratio', '0.785894'])
  assert.equal(result.status, 0, result.stderr)
  const materialization = JSON.parse(readFileSync(path.join(staged, 'nck1-source-materialization-v1.json')))
  assert.equal(materialization.media[0].presentation.widthRatio, .509)
  assert.equal(JSON.parse(result.stdout).changes[0].bodyWidth, .7859)
})

function fixture(texts, lefts = []) {
  const items = texts.map((text, i) => ({ lines: `L${i + 1}`, text }))
  const lines = texts.map((text, i) => ({
    words: text.split(' ').map((text, j, words) => ({
      number: i * 100 + j + 1, text,
      box: { left: (lefts[i] ?? 10) + j * (90 / words.length), top: i * 15,
        width: 90 / words.length, height: 10 },
    })),
  }))
  return { items, lines }
}

test('Text 9 joins the 88px wrap and preserves source coverage while 89px, short lines and new speakers stay separate', () => {
  for (const [left, tail, right, joins] of [
    [88, 'located upstairs.', 1138, 1], [89, 'located upstairs.', 1138, 0],
    [88, 'W: Another speaker.', 1138, 0], [88, 'located upstairs.', 800, 0],
  ]) {
    const texts = ['Text 9', 'M: This is the room we are in. It’s', tail]
    const { items, lines } = fixture(texts)
    lines[1].words = [
      { number: 101, text: 'M:', box: { left: 55, top: 535, width: 20, height: 28 } },
      { number: 102, text: texts[1].slice(3), box: { left: 78, top: 535, width: right - 78, height: 28 } },
    ]
    lines[2].words = [
      { number: 201, text: 'located', box: { left, top: 571, width: 64, height: 28 } },
      { number: 202, text: 'upstairs.', box: { left: 160, top: 571, width: 180, height: 28 } },
    ]
    // Fix the full column independently of the candidate line's fullness.
    lines[0].words = Array.from({ length: 4 }, (_, i) => ({
      number: i + 1, text: 'heading', box: { left: 55 + i * 270, top: 480, width: i === 3 ? 273 : 270, height: 28 },
    }))
    const original = structuredClone({ items, lines })
    const result = joinTranscriptTurns(items, lines, {}, 'integer-pixels')
    assert.equal(result.joins, joins, `${left}/${tail}/${right}`)
    if (joins) {
      assert.equal(result.items[1].text, `${texts[1]} ${tail}`)
      assert.equal(result.items[1].lines, 'L2,L3')
    } else assert.deepEqual(result.items.map(item => item.text), texts)
    assert.deepEqual({ items, lines }, original)
  }
})

test('production transcript orchestration owns roles, rendition filtering, trace order and document/page state', () => {
  const documents = [
    { documentId: 'question', role: 'question_source' },
    { documentId: 'copy', role: 'official_answers', renditionOf: 'answers' },
    { documentId: 'answers', role: 'official_answers' },
    { documentId: 'other', role: 'question_and_answers' },
  ]
  const drafts = {}
  const makePage = (documentId, page, texts) => {
    const { items, lines } = fixture(texts)
    const key = `${documentId}-p${page}`
    drafts[key] = { documentId, page, items }
    return { documentId, page, key, words: lines.flatMap((line, index) =>
      line.words.map((word) => ({ ...word, line: index }))) }
  }
  const trace = { schemaVersion: 'ocr-proofread-trace-v2', pages: [
    makePage('answers', 2, ['Text 1']),
    makePage('question', 1, ['Text 1', 'M: These are some words', 'and these continue that turn']),
    makePage('answers', 1, ['M: These are some words', 'and these continue that turn']),
    makePage('other', 1, ['M: These are some words', 'and these continue that turn']),
    makePage('copy', 1, ['Text 1']),
  ] }
  const input = { documents, trace, drafts }
  const original = structuredClone(input)
  const result = [...buildTranscriptJoinDocuments(input)].map(({ document, pages }) => ({ document, pages: [...pages] }))
  assert.deepEqual(result.map(({ document }) => document.documentId), ['question', 'answers', 'other'])
  assert.equal(result[0].pages[0].joins, 0)
  assert.deepEqual(result[1].pages.map(({ tracePage }) => tracePage.page), [2, 1])
  assert.deepEqual(result[1].pages.map(({ stateBefore }) => stateBefore), [false, true])
  assert.deepEqual(result[1].pages.map(({ joins }) => joins), [0, 1])
  assert.equal(result[2].pages[0].stateBefore, false)
  assert.equal(result[2].pages[0].joins, 0)
  const selected = [...buildTranscriptJoinDocuments({ ...input, only: ['answers-p1'] })]
    .flatMap(({ pages }) => [...pages])
  assert.equal(selected.length, 1)
  assert.equal(selected[0].stateBefore, false)
  assert.equal(selected[0].joins, 0)
  assert.deepEqual(input, original)
})

test('joins source bold spans and Chinese glosses without losing their occurrences', () => {
  const { items, lines } = fixture(['Text 1', 'M: Hello hello（注）', 'hello again.', 'W: Hello.'])
  items[1].emphasis = [{ text: 'hello', marks: ['bold'] }]
  items[2].emphasis = [{ text: 'hello', marks: ['underline'] }]
  const result = joinTranscriptTurns(items, lines, {}, 'fixture')
  assert.equal(result.joins, 1)
  assert.equal(result.items[1].text, 'M: Hello hello（注） hello again.')
  assert.deepEqual(result.items[1].emphasis, [
    { text: 'hello', marks: ['bold'], occurrence: 1 },
    { text: 'hello', marks: ['underline'], occurrence: 2 },
  ])
  assert.equal(result.items[2].text, 'W: Hello.')
})

test('defaults to a whole-word underline and preserves explicit substring occurrences', () => {
  const { items, lines } = fixture(['Text 1', 'M: Its owner keeps its door shut and it stays closed', 'during the day.'])
  items[1].emphasis = [
    { text: 'it', marks: ['underline'], occurrence: 1 },
    { text: 'it', marks: ['underline'] },
  ]
  const result = joinTranscriptTurns(items, lines, {}, 'fixture')
  assert.deepEqual(result.items[1].emphasis.map(entry => entry.occurrence), [1, 2])
})

test('skips partial words in default underlines', () => {
  const { items, lines } = fixture(['Text 1', "M: it's well-known at the café, but it is known", 'by another name.'])
  items[1].emphasis = [
    { text: 'it', marks: ['underline'] },
    { text: 'known', marks: ['underline'] },
  ]
  const result = joinTranscriptTurns(items, lines, {}, 'fixture')
  assert.deepEqual(result.items[1].emphasis.map(entry => entry.occurrence), [2, 2])

  items[1].emphasis = [{ text: 'caf', marks: ['underline'] }]
  assert.throws(() => joinTranscriptTurns(items, lines, {}, 'fixture'), /caf.*word boundary/)
})

test('keeps speakers, Text headings and genuine paragraph indents separate', () => {
  const { items, lines } = fixture([
    'Text 1', 'M: These are some words', 'W: These are other words',
    'Text 2（推断题）', 'Here are some more words', 'A new paragraph starts here',
  ], [10, 10, 10, 10, 10, 40])
  assert.equal(joinTranscriptTurns(items, lines, {}, 'fixture').joins, 0)
  // The integer ceiling is 32px; the first proven indent is the next pixel.
  const indented = fixture(['Text 1', 'M: These are some words', 'A new paragraph starts here'], [10, 10, 33])
  assert.equal(joinTranscriptTurns(indented.items, indented.lines, {}, 'fixture').joins, 0)
  const hanging = fixture(['Text 1', 'M: These are some words', 'and these continue that turn'], [10, 10, 28])
  assert.equal(joinTranscriptTurns(hanging.items, hanging.lines, {}, 'fixture').joins, 1)
})

test('joins a hanging continuation when OCR splits its speaker label from the physical line', () => {
  const make = () => {
    const { items, lines } = fixture([
      'Text 7', 'M: This laptop also has a', 'touchscreen for everyday use', 'W: Thank you.',
    ], [10, 14, 15, 10])
    // Source label and colon occupy their own OCR groups, but share the body's
    // vertical band. The confirmed M: repairs an OCR-misread label.
    lines[1].words[0].text = ':'
    lines[1].words[0].box.left = 11
    lines[1].words[0].box.width = 1
    const label = { number: 99, text: 'zs', box: { left: 10, top: 15, width: 3, height: 10 } }
    lines.splice(1, 0, { words: [label] })
    items[1].lines = 'L2-L3'
    items[2].lines = 'L4'
    items[3].lines = 'L5'
    return { items, lines }
  }
  const wrapped = make()
  const result = joinTranscriptTurns(wrapped.items, wrapped.lines, {}, 'fixture')
  assert.equal(result.joins, 1)
  assert.equal(result.items[1].text, 'M: This laptop also has a touchscreen for everyday use')
  assert.equal(result.items[2].text, 'W: Thank you.')

  const paragraph = make()
  // speechLeft=29px and height=10px give a 33px integer ceiling.
  paragraph.lines[3].words.forEach((word) => { word.box.left += 21 })
  assert.equal(joinTranscriptTurns(paragraph.items, paragraph.lines, {}, 'fixture').joins, 0)
  const separateLine = make()
  separateLine.lines[1].words[0].box.top = 2
  // Without a hanging label, last.left=11px gives a 15px integer ceiling.
  separateLine.lines[3].words.forEach((word) => { word.box.left += 1 })
  assert.equal(joinTranscriptTurns(separateLine.items, separateLine.lines, {}, 'fixture').joins, 0)
})

test('recognizes page furniture by source geometry, without dropping body text or labels', () => {
  const edge = { y: 0.04, height: 0.02 }
  assert.equal(isAnswerFurniture('英语参考答案 第2页（共5页）', edge), true)
  assert.equal(isAnswerFurniture('高三英语参考答案', edge), true)
  assert.equal(isAnswerFurniture('English Answer Key Page 2 of 5', edge), true)
  assert.equal(isAnswerFurniture('浙江省六校高三模拟考试', edge, true), true)
  assert.equal(isAnswerFurniture('A small flame of kindness.', edge, true), false)
  assert.equal(isAnswerFurniture('Possible Version', edge), false)
  assert.equal(isAnswerFurniture('English was my favorite subject.', edge), false)
  assert.equal(isAnswerFurniture('English Answer Key Page 2 of 5', { y: 0.04, height: 0.3 }), false)
  assert.equal(isAnswerFurniture('English Answer Key Page 2 of 5', { y: 0.4, height: 0.02 }), false)
})

test('joins repaired speaker punctuation and a wrapped thousands group, preserving boundaries', () => {
  const { items, lines } = fixture(['Text 9', 'M: Learn by connecting',
    'them with tutors.', 'Text 10', 'W: They move to a 2,',
    '500-acre reserve and a', 'forest.', '21. A separate question.', 'W: A new turn.'])
  for (const index of [1, 4]) {
    const top = index * 30
    lines[index].words = [
      { number: index * 100 + 1, text: index === 1 ? 'M' : 'W', box: { left: 111, top, width: 15, height: 20 } },
      { number: index * 100 + 2, text: ';', box: { left: 140, top: top + 7, width: 3, height: 9 } },
      { number: index * 100 + 3, text: items[index].text.slice(3), box: { left: 155, top, width: 920, height: 20 } },
    ]
  }
  for (const index of [2, 5, 6]) {
    lines[index].words.forEach((word, j) => {
      word.box = { left: 154 + j * 100, top: index * 30, width: j === 0 ? 94 : 100, height: 20 }
    })
    lines[index].words.at(-1).box.width = 1075 - lines[index].words.at(-1).box.left
  }
  const result = joinTranscriptTurns(items, lines, {}, 'fixture')
  assert.equal(result.joins, 3)
  assert.deepEqual(result.items.map(item => item.text), ['Text 9',
    'M: Learn by connecting them with tutors.', 'Text 10',
    'W: They move to a 2, 500-acre reserve and a forest.',
    '21. A separate question.', 'W: A new turn.'])
  const indented = structuredClone(lines)
  indented[5].words.forEach(word => { word.box.left += 25 })
  assert(!joinTranscriptTurns(items, indented, {}, 'fixture').items.some(item => item.text.includes('2, 500')))
})

test('sample line joins respect real indent and long words wrapping early', () => {
  const previous = { role: 'body', right: 0.81, page: 1 }
  const line = { text: 'Unexpectedly everything changed.', left: 0.1, page: 1,
    boxes: [{ region: { x: 0.1, y: 0.3, width: 0.1 } }] }
  assert.equal(referenceLineBoundary(previous, line, { left: 0.1, right: 0.9 }).previousShort, false)
  line.text = 'a genuinely new paragraph.'
  line.left = 0.14
  const result = referenceLineBoundary(previous, line, { left: 0.1, right: 0.9 })
  assert.equal(result.indented, true)
  assert.equal(result.continues, false)
})

test('writing part heading may carry the first section number on the same OCR item', () => {
  assert.equal(writingSectionAfterPart('第四部分 写作（共两节，满分40分）\n第一节'), 'application')
  assert.equal(writingSectionAfterPart('第四部分 写作（共两节，满分40分） 第二节'), 'continuation')
  assert.equal(writingSectionAfterPart('第四部分 写作\n第一节（满分15分）'), 'application')
  assert.equal(writingSectionAfterPart('第四部分 写作（共两节，满分40分）'), null)
  assert.equal(writingSectionAfterPart('第四部分 写作（共两节）\n第一节 Dear classmates,'), null)
  assert.equal(writingSectionAfterPart('第三部分 语言知识运用\n第一节'), null)
})

test('joins Chinese transcript footnotes within items and across physical lines', () => {
  const { items, lines } = fixture(['Text 9', '★ 剑桥大学是顶尖研究\n型大学。',
    '★ 美索不达米亚是两河之间的土地（两河指幼发', '拉底河与底格里斯河）。', '★ 另一条注释。', 'Text 10'])
  const result = joinTranscriptTurns(items, lines, {}, 'fixture')
  assert.equal(result.items[1].text, '★ 剑桥大学是顶尖研究型大学。')
  assert.equal(result.items[2].text, '★ 美索不达米亚是两河之间的土地（两河指幼发拉底河与底格里斯河）。')
  assert.equal(result.items[3].text, '★ 另一条注释。')
  // Actual note marker/body/continuation x coordinates: 141 / 173 / 172.
  lines[2].words[0].box = { left: 141, top: 1008, width: 18, height: 34 }
  lines[2].words[1].box = { left: 173, top: 1008, width: 908, height: 34 }
  lines[3].words[0].box = { left: 172, top: 1045, width: 910, height: 34 }
  assert.equal(joinTranscriptTurns(items, lines, {}, 'fixture').items[2].text, result.items[2].text)
  lines[3].words[0].box.left = 200
  assert.equal(joinTranscriptTurns(items, lines, {}, 'fixture').items[3].text, items[3].text)
})

test('joins Jiyang Text 7/8 split-label wraps at their source coordinates', () => {
  for (const [speaker, tail, continuation, top, nextTop, width, colonOffset] of [
    ['W', 'I’ve downloaded lots', 'of tasty-looking recipes', 1162, 1198, 14, 13],
    ['M', 'for me to run', 'and it’s all going', 223, 256, 32, 4],
  ]) {
    const { items, lines } = fixture(['Text 7', `${speaker}: ${tail}`, continuation])
    lines[1].words = [
      { number: 101, text: '=', box: { left: 109, top, width: 18, height: 15 } },
      { number: 102, text: ':', box: { left: 130, top: top + colonOffset, width: 2, height: 2 } },
      { number: 103, text: tail, box: { left: 139, top, width: 943, height: 19 } },
    ]
    lines.splice(1, 0, { words: [lines[1].words.shift()] })
    lines[3].words[0].box = { left: 141, top: nextTop, width, height: 27 }
    lines[3].words.slice(1).forEach((word, i) => {
      word.box = { left: 181 + i * 200, top: nextTop, width: 150, height: 19 }
    })
    items[1].lines = 'L2-L3'
    items[2].lines = 'L4'
    assert.equal(joinTranscriptTurns(items, lines, {}, 'fixture').items[1].text,
      `${speaker}: ${tail} ${continuation}`)
  }
})

test('excludes English quote fragments from writing commentary and resumes at a sample label', () => {
  const texts = ['第二节 读后续写', '参考范文', 'A completed sample.',
    '首句衔接要点：第一段需与原文', 'leave the next day.',
    'leave the next day.”自然衔接，体现离别情绪；第二段需与原文',
    'Arthur arrived.”自然衔接，呼应关键意象。', '范文', 'Another real sample.']
  const observations = texts.map((text, i) => ({ observationId: `o${i}`, region: { x: .1, y: .15+i*.04, width: .8, height: .02 } }))
  const result = buildSourceReferences({ documents: [{documentId: 'answers', role: 'official_answers', sha256: 'abc'}],
    groups: [{groupId: 'cont', writingTask: {taskType: 'continuation'}}] },
    { documents: [{ documentId: 'answers', pages: [{observations}] }] },
    { documents: [{ documentId: 'answers', pages: [{page: 1, orderedItems: texts.map((text,i)=>({itemId: `i${i}`, text, observationIds: [`o${i}`]}))}] }] })
  assert.deepEqual(result.groups[0].essays.entries.map(e=>e.paragraphs.map(p=>p.text)),
    [['A completed sample.'], ['Another real sample.']])
})

function referencesFixture(texts, taskTypes = ['continuation'], {
  lastQuestion, role = 'official_answers', regions = [], visualClassifications = [], starters, producerVersion,
} = {}) {
  const observations = texts.map((text, i) => ({
    observationId: `o${i}`, region: { x: .1, y: .15 + i * .025, width: .8, height: .02, ...regions[i] },
  }))
  return buildSourceReferences({
    documents: [{ documentId: 'answers', role, sha256: 'abc' }],
    groups: [
      ...(lastQuestion ? [{ questions: [{ sourceNumber: lastQuestion }] }] : []),
      ...taskTypes.map(taskType => ({ groupId: taskType, writingTask: { taskType, ...(taskType === 'continuation' && starters ? { starters } : {}) } })),
    ],
  }, { documents: [{ documentId: 'answers', pages: [{ observations }] }] },
  { documents: [{ documentId: 'answers', pages: [{ page: 1,
    orderedItems: texts.map((text, i) => ({ itemId: `i${i}`, text, observationIds: [`o${i}`] })),
    visualClassifications,
  }] }] }, { producerVersion })
}

function standaloneApplicationAdmission(heading, application, continuation, {
  prefix = [], suffix = [], texts: sourceTexts, lastQuestion,
} = {}) {
  const texts = sourceTexts ?? [...prefix, heading, '第一节', '参考范文', application,
    '第二节', '参考范文', continuation, ...suffix]
  const bytes = Buffer.from('%PDF-1.4\nSynthetic standalone writing answer source.\n')
  const materialization = {
    paperId: 'paper-standalone-application-admission',
    documents: [{ documentId: 'answers', role: 'official_answers', mediaType: 'application/pdf',
      sha256: sha256(bytes), pageCount: 1 }],
    groups: [
      ...(lastQuestion ? [{ questions: [{ sourceNumber: lastQuestion }] }] : []),
      ...['application', 'continuation'].map(taskType =>
        ({ groupId: `writing-${taskType}`, writingTask: { taskType } })),
    ],
  }
  const observations = texts.map((text, i) => ({ observationId: `o${i}`,
    region: { x: .1, y: .15 + i * Math.min(.06, .7 / texts.length), width: .8, height: .02 } }))
  const evidence = { documents: [{ documentId: 'answers', pages: [{ observations }] }] }
  const confirmation = { documents: [{ documentId: 'answers', pages: [{ page: 1,
    visualClassifications: [],
    orderedItems: texts.map((text, i) => ({ itemId: `i${i}`, text, observationIds: [`o${i}`] })),
  }] }] }
  const captured = buildSourceReferences(materialization, evidence, confirmation)
  const input = { materialization, sourceDigest: sha256('standalone source'),
    candidateDigest: sha256('standalone candidate'), sourceInput: {
      documents: [{ documentId: 'answers', bytes }],
      ocrSourceBytes: { evidenceBytes: Buffer.from(JSON.stringify(evidence)),
        confirmationBytes: Buffer.from(JSON.stringify(confirmation)) },
    } }
  const sidecar = { ...prepareSourceReferences(input), groups: captured.groups }
  assert.deepEqual(validateSourceReferences({ ...input, sidecar,
    sourceDocuments: input.sourceInput.documents }), [])
  return { ...input, sidecar }
}

const taskHeadingFamilies = [
  ['named', [], '第一节 应用文', '第二节 读后续写'],
  ['named alternative', [], '第二节 书面表达', '第一节 续写'],
  ['parenthesized task', [], '第一节（应用文）', '第二节（读后续写）'],
  ['ASCII parenthesized task', [], '第一节(书面表达)', '第二节(续写)'],
  ['bare application', [], '应用文：', '读后续写：'],
  ['bare written expression', [], '书面表达：', '读后续写：'],
  ['parenthesized Chinese number', [], '（二）应用文写作', '（三）读后续写（满分25分）'],
  ['ASCII parenthesized number', [], '(2) 应用文', '(3) 读后续写 (满分25分)'],
  ['fullwidth number', [], '（２）应用文写作', '（３）读后续写（满分２５分）'],
  ['Arabic number', [], '66. 应用文', '67. 读后续写'],
  ['bare section with part', ['第四部分 写作'], '第一节', '第二节'],
  ['bare section with adjacent sample', [], '第一节', '第二节'],
  ['scored bare section', ['第四部分 写作'], '第一节（满分15分）', '第二节（满分25分）'],
  ['inline answer sample', [], '第一节：作答示例', '第二节：作答示例'],
  ['inline possible version', [], '第一节（满分15分） (One possible version)', '第二节（满分25分） (One possible version)'],
  ['merged sample item', [], '第一节\n参考范文', '第二节\n参考范文'],
  ['part with bare task', [], '第四部分 写作\n第一节', '第二节'],
  ['part with named task', [], '第四部分 写作（满分40分）第一节 应用文', '第二节 读后续写'],
  ['part with numbered task', [], '第四部分 写作\n（二）应用文写作', '（三）读后续写'],
  ['repeated writing heading', ['第四部分 写作'], '写作\n第一节', '写作 第二节'],
  ['task scoring heading', [], '应用文评分标准', '读后续写评分标准'],
  ['numbered scoring heading', [], '（一）应用文写作评分细则：', '（二）读后续写各档次的给分范围和要求'],
]
const taskHeadingCases = taskHeadingFamilies.map(([name, prefix, application, continuation]) => ({
  name, texts: [...prefix, application, '参考范文', '略', continuation, '参考范文', 'Mia opened the garden gate.'],
  expected: ['not_supplied', 'captured'],
}))
taskHeadingCases.push(
  { name: 'objective key and complete letter', lastQuestion: 65,
    texts: ['65. growing', '第一节', 'Dear Sam,', 'Our class planted herbs.', 'Yours,', 'Alex', '第二节', '参考范文', '略'],
    expected: ['captured', 'not_supplied'] },
  { name: 'whole writing part omitted', texts: ['第四部分', '（略）'], expected: ['not_supplied', 'not_supplied'] },
  { name: 'explicit scored appendix after listening',
    texts: ['听力原文', '第一节（满分15分）', '评分原则', '注意内容完整。',
      '第二节 读后续写', '评分原则', '注意衔接自然。'],
    expected: ['not_supplied', 'not_supplied'] },
  { name: 'overview and named scoring appendix after listening',
    texts: ['听力原文', '写作评分说明', '应用文评分标准', '注意内容完整。',
      '读后续写评分标准', '注意衔接自然。'],
    expected: ['not_supplied', 'not_supplied'] },
)
for (const [application, continuation] of [
  ['（二）应用文写作', '（三）读后续写'],
  ['(2) 应用文', '(3) 读后续写'],
  ['（２）应用文写作', '（３）读后续写'],
  ['66. 应用文', '67. 读后续写'],
]) for (const student of ['（五）样卷', '(五)样卷：']) {
  test(`student-script public lifecycle: ${application} / ${student}`, () => {
    const input = standaloneApplicationAdmission(null, null, null, {
      texts: [application, student, '参考范文', 'A student-script example.',
        continuation, '参考范文', 'Mia opened the garden gate.'],
    })
    assert.deepEqual(input.sidecar.groups.map(group => group.essays.state), ['not_supplied', 'captured'])
    assert.doesNotThrow(() => assertSourceReferenceAdmission(input))
    input.sidecar.groups[1].essays = standaloneApplicationAdmission('第四部分 写作', '略', '略').sidecar.groups[1].essays
    assert.deepEqual(validateSourceReferences({ ...input,
      sourceDocuments: input.sourceInput.documents }), [])
    assert.throws(() => assertSourceReferenceAdmission(input),
      { code: 'SOURCE_REFERENCES_ESSAY_COVERAGE_INVALID' })
  })
}

const omittedHeadingEssays = standaloneApplicationAdmission('第四部分 写作', '略', '略').sidecar.groups[0].essays
for (const [application, continuation] of [
  ['（二）应用文写作', '（三）读后续写'],
  ['(2) 应用文', '(3) 读后续写'],
  ['（２）应用文写作', '（３）读后续写'],
  ['66. 应用文', '67. 读后续写'],
]) for (const student of ['（五）样卷', '(五)样卷：']) {
  for (const restart of ['ordinary replacement', 'ordinary capture restart', 'scoring reuse']) {
    test(`student-script ${restart}: ${application} / ${student}`, () => {
      const texts = restart !== 'scoring reuse'
        ? [application, '参考范文', 'A superseded official sample.', student,
          '参考范文', 'A student-script example.', application, '参考范文',
          restart === 'ordinary capture restart' ? 'A new official sample after the task restart.' : '略']
        : [application, student, '参考范文', 'A student-script example.',
          '应用文评分标准', '评分原则', '注意内容完整。', '参考范文', 'A reprinted example after scoring reuse.']
      if (restart !== 'scoring reuse') {
        const lines = [...texts, continuation].map((text, i) => ({ text, itemId: `i${i}`, page: 1 }))
        assert.throws(() => sourceReferenceWritingLifecycle(lines, {
          materialization: { groups: [] }, answerDocument: { role: 'official_answers' },
        }), { code: 'SOURCE_REFERENCE_WRITING_SCOPE_INVALID' })
        return
      }
      const input = standaloneApplicationAdmission(null, null, null, {
        texts: [...texts, continuation, '参考范文', 'Mia opened the garden gate.'],
      })
      assert.deepEqual(input.sidecar.groups.map(group => group.essays.state),
        [restart === 'ordinary capture restart' ? 'captured' : 'not_supplied', 'captured'])
      assert.doesNotThrow(() => assertSourceReferenceAdmission(input))
      input.sidecar.groups[1].essays = structuredClone(omittedHeadingEssays)
      assert.deepEqual(validateSourceReferences({ ...input,
        sourceDocuments: input.sourceInput.documents }), [])
      assert.throws(() => assertSourceReferenceAdmission(input),
        { code: 'SOURCE_REFERENCES_ESSAY_COVERAGE_INVALID' })
    })
  }
}

test('shared writing lifecycle is deterministic and preserves ordered source inputs', () => {
  const input = standaloneApplicationAdmission(null, null, null, {
    texts: ['66. 应用文', '（五）样卷', '参考范文', 'A student-script example.',
      '67. 读后续写', '参考范文', 'Mia opened the garden gate.', '试题解析', '书面表达：'],
  })
  const evidence = JSON.parse(input.sourceInput.ocrSourceBytes.evidenceBytes)
  const confirmation = JSON.parse(input.sourceInput.ocrSourceBytes.confirmationBytes)
  const before = structuredClone({ materialization: input.materialization, evidence, confirmation })
  const source = prepareSourceReferenceWritingItems(input.materialization, evidence, confirmation)
  source.lines.forEach(Object.freeze)
  const first = sourceReferenceWritingLifecycle(source.lines, source)
  const second = sourceReferenceWritingLifecycle(source.lines, source)
  assert.deepEqual([...first.items], [...second.items])
  assert.equal(first.items.get('i3').ended, true)
  assert.equal(first.items.get('i3').capturing, false)
  assert.equal(first.items.get('i6').task, 'continuation')
  assert.equal(first.items.get('i6').capturing, true)
  assert.equal(first.items.get('i7').ended, true)
  assert.equal(first.items.get('i8').ended, true)
  assert.deepEqual({ materialization: input.materialization, evidence, confirmation }, before)
})

for (const { name, texts, expected, lastQuestion } of taskHeadingCases) {
  for (const divider of ['试题解析', '答案详解']) {
    for (const reprintHeading of ['书面表达：', '应用文：']) {
      test(`task-heading matrix: ${name} / ${divider} / ${reprintHeading}`, () => {
        const input = standaloneApplicationAdmission(null, null, null, {
          lastQuestion, texts: [...texts, divider, reprintHeading, '参考范文', 'Our class planted herbs.',
            '读后续写：', '参考范文', 'A reprinted story must stay outside references.'],
        })
        assert.deepEqual(input.sidecar.groups.map(group => group.essays.state), expected)
        assert(!JSON.stringify(input.sidecar.groups).includes('A reprinted story'))
        assert.doesNotThrow(() => assertSourceReferenceAdmission(input))
        // A labeled genuine sample before the divider must still disprove
        // absence, for every heading family. The complete-letter route has no
        // sample label and retains its dedicated bounded-letter regressions.
        const capturedIndex = expected.indexOf('captured')
        if (capturedIndex !== -1 && !lastQuestion) {
          input.sidecar.groups[capturedIndex].essays = structuredClone(omittedHeadingEssays)
          assert.deepEqual(validateSourceReferences({ ...input,
            sourceDocuments: input.sourceInput.documents }), [])
          assert.throws(() => assertSourceReferenceAdmission(input),
            { code: 'SOURCE_REFERENCES_ESSAY_COVERAGE_INVALID' })
        }
      })
    }
  }
}

for (const heading of ['书面表达：', '应用文：']) {
  for (const divider of ['试题解析', '答案详解']) {
    test(`${heading} cannot reopen essay admission after ${divider} through the public pipeline`, () => {
      const input = standaloneApplicationAdmission('第四部分 写作', '略', 'Mia opened the garden gate.', {
        suffix: [divider, heading, '参考范文', 'Our class planted herbs.'],
      })
      assert.deepEqual(input.sidecar.groups.map(group => group.essays.state), ['not_supplied', 'captured'])
      assert.deepEqual(input.sidecar.groups[1].essays.entries.flatMap(entry => entry.paragraphs.map(p => p.text)),
        ['Mia opened the garden gate.'])
      assert.doesNotThrow(() => assertSourceReferenceAdmission(input))
    })

    test(`${heading} still owns real samples after ${divider} before writing has started`, () => {
      for (const prefix of [[divider], ['第四部分 写作', divider]]) {
        const input = standaloneApplicationAdmission(heading, 'Our class planted herbs.', '略', { prefix })
        assert.deepEqual(input.sidecar.groups.map(group => group.essays.state), ['captured', 'not_supplied'])
        assert.doesNotThrow(() => assertSourceReferenceAdmission(input))
        input.sidecar.groups[0].essays = structuredClone(omittedHeadingEssays)
        assert.deepEqual(validateSourceReferences({ ...input,
          sourceDocuments: input.sourceInput.documents }), [])
        assert.throws(() => assertSourceReferenceAdmission(input),
          { code: 'SOURCE_REFERENCES_ESSAY_COVERAGE_INVALID' })
      }
    })
  }

  test(`${heading} admits a supplied continuation after an omitted application through the public pipeline`, () => {
    const input = standaloneApplicationAdmission(heading, '略', 'Mia opened the garden gate.')
    assert.deepEqual(input.sidecar.groups.map(group => group.essays.state), ['not_supplied', 'captured'])
    assert.doesNotThrow(() => assertSourceReferenceAdmission(input))
  })

  test(`${heading} admits a supplied application followed by an omitted continuation`, () => {
    const input = standaloneApplicationAdmission(heading, 'Our class planted herbs.', '略')
    assert.deepEqual(input.sidecar.groups.map(group => group.essays.state), ['captured', 'not_supplied'])
    assert.doesNotThrow(() => assertSourceReferenceAdmission(input))
  })

  test(`${heading} still rejects falsely omitted labeled English application samples`, () => {
    const input = standaloneApplicationAdmission(heading, 'Our class planted herbs.', '略')
    const omitted = standaloneApplicationAdmission(heading, '略', '略')
    input.sidecar.groups[0].essays = omitted.sidecar.groups[0].essays
    assert.deepEqual(validateSourceReferences({ ...input,
      sourceDocuments: input.sourceInput.documents }), [])
    assert.throws(() => assertSourceReferenceAdmission(input),
      { code: 'SOURCE_REFERENCES_ESSAY_COVERAGE_INVALID' })
  })
}

test('standalone written-expression headings capture application samples after objective answers', () => {
  for (const heading of ['书面表达', '书面表达:', '书面表达：']) {
    const result = referencesFixture(['64. but 65. better', heading,
      'Physical or online bookstores, which do you prefer?',
      'Nowadays, opinions vary among people towards physical and online bookstores.',
      '读后续写：', 'Mia opened the garden gate.'], ['application', 'continuation'], {
      lastQuestion: 65, regions: [{}, {}, { x: .25, width: .5 }],
    })
    assert.deepEqual(result.groups.map(group => group.essays.state), ['captured', 'captured'])
    assert.equal(result.groups[0].essays.entries[0].paragraphs.map(p => p.text).join(' '), [
      'Physical or online bookstores, which do you prefer?',
      'Nowadays, opinions vary among people towards physical and online bookstores.',
    ].join(' '))
    assert.deepEqual(result.groups[1].essays.entries[0].paragraphs.map(p => p.text), ['Mia opened the garden gate.'])
  }
})

test('ambiguous written-expression overview before task subheadings fails closed', () => {
  for (const [application, continuation] of [
    ['第一节', '第二节'], ['应用文', '读后续写'],
  ]) {
    const lines = ['书面表达：', 'Overview text must not become a sample.',
      application, '参考范文', 'Our class planted herbs.', continuation,
      '参考范文', 'Mia opened the garden gate.'].map((text, i) => ({ text, itemId: `i${i}`, page: 1 }))
    assert.throws(() => sourceReferenceWritingLifecycle(lines, {
      materialization: { groups: [] }, answerDocument: { role: 'official_answers' },
    }), { code: 'SOURCE_REFERENCE_WRITING_SCOPE_INVALID' })
  }
})

test('numbered tasks and task scoring standards bind tables without mixing the following letter', () => {
  const texts = ['66. 应用文', '应用文评分标准', '本题总分为15分。',
    'Dear Sam,', 'Our club meets on Friday.', 'Yours,', 'Alex',
    '续写评分标准', '二、评分原则', '本题总分为25分。', '档次', '描述', '第五档', '与所给短文融洽度高。']
  const result = referencesFixture(texts, ['application', 'continuation'], {
    visualClassifications: [{ classification: 'semantic_table', regionId: 'answers:page-1:table-1',
      rows: [{ cells: [['i10'], ['i11']] }, { cells: [['i12'], ['i13']] }] }],
  })
  const [app, cont] = result.groups
  assert.deepEqual(app.essays.entries[0].paragraphs.map(p => [p.role, p.text]), [
    ['salutation', 'Dear Sam,'], ['body', 'Our club meets on Friday.'],
    ['closing', 'Yours,'], ['signature', 'Alex'],
  ])
  assert.equal(app.scoring.entries[0].sourceLabel, '应用文评分标准')
  assert.deepEqual(app.scoring.entries[0].blocks.map(b => b.paragraph.text), ['本题总分为15分。'])
  assert.equal(cont.essays.state, 'not_supplied')
  assert.equal(cont.scoring.entries[0].sourceLabel, '二、评分原则')
  const table = cont.scoring.entries[0].blocks.at(-1)
  assert.equal(table.kind, 'table')
  assert.deepEqual(table.rows.map(row => row.map(cell => cell.text)),
    [['档次', '描述'], ['第五档', '与所给短文融洽度高。']])
  assert.equal(table.rows[1][1].source.locator.documentId, 'answers')
})

test('task mentions and unscoped tables cannot invent writing ownership', t => {
  for (const heading of ['应用文评分标准说明如下。', '续写评分标准分析', '66. 应用文需要审题。', '评分标准', '书面表达需要审题', '说明：书面表达：']) {
    const result = referencesFixture([heading, '档次', '描述'], ['application'], {
      visualClassifications: [{ classification: 'semantic_table', regionId: 'answers:page-1:table-1',
        rows: [{ cells: [['i1'], ['i2']] }] }],
    })
    const [{ essays, scoring }] = result.groups
    assert.deepEqual([essays.state, scoring.state], ['not_supplied', 'not_supplied'], heading)
    assert.ok(result.review.some(item => item.taskType === 'application' && /has no writing-task scope/u.test(item.issue)), heading)
  }
})

test('an incomplete salutation in a rubric cannot manufacture an official essay', () => {
  const result = referencesFixture(['应用文评分标准', '格式示例：', 'Dear Sam,',
    'Yours,', 'Alex', '二、评分原则', '注意内容完整。'], ['application'])
  assert.equal(result.groups[0].essays.state, 'not_supplied')
  assert(result.groups[0].scoring.entries.some(e => e.paragraphs.some(p => p.text === 'Dear Sam,')))
})

test('standalone sample numbers before a repeated inset title preserve separate application essays', () => {
  const texts = ['第一节 应用文', '（1）', 'Our School Garden',
    'Our class planted herbs.', 'We shared the harvest.',
    '（2）', 'Our School Garden', 'Our team grew beans.', 'We cooked them together.']
  const regions = texts.map((_, i) => [2, 6].includes(i)
    ? { x: .35, width: .3 } : [3, 4, 7, 8].includes(i) ? { x: .14, width: .76 } : {})
  const entries = referencesFixture(texts, ['application'], { regions }).groups[0].essays.entries
  assert.equal(entries.length, 2)
  assert.deepEqual(entries.map(e => e.sourceLabel), ['（1）', '（2）'])
  assert.deepEqual(entries.map(e => e.paragraphs.map(p => [p.role, p.text])), [
    [['title', texts[2]], ['body', texts[3]], ['body', texts[4]]],
    [['title', texts[6]], ['body', texts[7]], ['body', texts[8]]],
  ])
  for (const [index, lineIndex] of [1, 5].entries()) {
    assert.equal(entries[index].labelSource.locator.region.y, .15 + lineIndex * .025)
    assert.equal(entries[index].paragraphs[0].source.locator.region.x, .35)
  }
})

test('ordinary numbering, unmatched titles, continuation and scoring cannot create numbered application samples', () => {
  for (const [task, middle, title, inset] of [
    ['application', '(2) We shared the harvest.', 'Our School Garden', true],
    ['application', '(2)', 'A Different Heading', true],
    ['application', '(3)', 'Our School Garden', true],
    ['application', '(2)', 'Our School Garden', false],
    ['continuation', '(2)', 'Our School Garden', true],
  ]) {
    const texts = [task === 'application' ? '第一节 应用文' : '第二节 读后续写',
      '(1)', 'Our School Garden', 'Our class planted herbs.', middle, title, 'We shared the harvest.']
    const regions = texts.map((_, i) => inset && [2, 5].includes(i) ? { x: .35, width: .3 } : {})
    const result = referencesFixture(texts, [task], { regions })
    assert.equal(result.groups[0].essays.entries.length, 1)
    assert(!result.groups[0].essays.entries[0].paragraphs.some(p => p.role === 'title'))
  }
  const texts = ['应用文评分标准', '(1)', 'Our School Garden', 'Our class planted herbs.',
    '(2)', 'Our School Garden', 'We shared the harvest.']
  const regions = texts.map((_, i) => [2, 5].includes(i) ? { x: .35, width: .3 } : {})
  const scoring = referencesFixture(texts, ['application'], { regions }).groups[0]
  assert.equal(scoring.essays.state, 'not_supplied')
  assert.equal(scoring.scoring.entries.length, 1)
})

test('a complete letter after the final objective answers establishes a bare application section', () => {
  for (const lastQuestion of [55, 65]) {
    const texts = [`${lastQuestion - 1}. a ${lastQuestion}. growing`, '第一节', 'Dear Sam,',
      'Our club meets on Friday.', 'Please bring seeds.', 'We hope you can join us.',
      'Yours sincerely,', 'Alex', '第二节', 'Mia opened the garden gate.']
    const result = referencesFixture(texts, ['application', 'continuation'], { lastQuestion })
    assert.deepEqual(result.groups.map(g => [g.essays.state, g.essays.entries.length]),
      [['captured', 1], ['captured', 1]])
    const entry = result.groups[0].essays.entries[0]
    assert.equal(entry.sourceLabel, null)
    assert.deepEqual(entry.paragraphs.map(p => [p.role, p.text]), [
      ['salutation', texts[2]], ['body', texts.slice(3, 6).join(' ')],
      ['closing', texts[6]], ['signature', texts[7]],
    ])
    assert.deepEqual(entry.paragraphs[0].source, { documentSha256: 'abc',
      locator: { kind: 'page_region', documentId: 'answers', page: 1,
        region: { x: .1, y: .2, width: .8, height: .02 } } })
    assert.deepEqual(result.groups[1].essays.entries[0].paragraphs.map(p => p.text), [texts[9]])
  }
  const wrappedDate = referencesFixture(['65. growing', '第一节', 'Dear Sam,',
    'Our club meets on May', '30th.', 'Yours sincerely,', 'Alex'], ['application'], { lastQuestion: 65 })
  assert.deepEqual(wrappedDate.groups[0].essays.entries[0].paragraphs.map(p => p.text),
    ['Dear Sam,', 'Our club meets on May 30th.', 'Yours sincerely,', 'Alex'])
})

for (const [name, boundary] of [
  ['question number', '21. A reading question.'],
  ['listening speaker', 'M: A listening speech.'],
  ['numbered continuation paragraph', 'Paragraph 1:'],
  ['continuation prompt', '阅读下面短文，根据所给情节进行续写，使之构成一个完整的故事。'],
]) {
  test(`a ${name} after the signature ends the admitted bare-section letter capture`, () => {
    const letter = ['Dear Sam,', 'Our club meets on Friday.', 'Yours sincerely,', 'Alex']
    for (const continuation of [[], ['第二节', 'Mia opened the garden gate.']]) {
      const result = referencesFixture(['65. growing', '第一节', ...letter,
        boundary, 'An unrelated story follows.', '参考范文', 'Another unrelated sample.',
        '评分标准', '这段评分文字已经越过边界。',
        ...continuation], continuation.length ? ['application', 'continuation'] : ['application'],
      { lastQuestion: 65 })
      const application = result.groups[0].essays
      assert.equal(application.state, 'captured')
      assert.equal(application.entries.length, 1)
      assert.equal(result.groups[0].scoring.state, 'not_supplied')
      assert.deepEqual(application.entries[0].paragraphs.map(p => [p.role, p.text]),
        [['salutation', letter[0]], ['body', letter[1]], ['closing', letter[2]], ['signature', letter[3]]])
      assert.deepEqual(application.entries[0].paragraphs.at(-1).source, { documentSha256: 'abc',
        locator: { kind: 'page_region', documentId: 'answers', page: 1,
          region: { x: .1, y: .275, width: .8, height: .02 } } })
      if (continuation.length) {
        assert.equal(result.groups[1].essays.state, 'captured')
        assert.deepEqual(result.groups[1].essays.entries[0].paragraphs.map(p => p.text), [continuation[1]])
      }
    }
  })
}

test('an admitted bare-section letter preserves explicit scoring labels and exact sources after its signature', () => {
  const letter = ['Dear Sam,', 'Our club meets on Friday.', 'Yours sincerely,', 'Alex']
  const scoring = ['1. 本题总分为15分，按五个档次给分。', '2. 内容完整，语言准确。']
  for (const label of ['评分标准', '评分建议']) {
    for (const taskHeading of [[], ['应用文评分细则']]) {
      const texts = ['65. growing', '第一节', ...letter, ...taskHeading, label, ...scoring]
      const result = referencesFixture(texts, ['application'], { lastQuestion: 65 })
      const named = referencesFixture(texts.map((text, i) => i === 1 ? '第一节 应用文' : text),
        ['application'], { lastQuestion: 65 })
      assert.deepEqual(result.groups, named.groups)
      assert.deepEqual(result.groups[0].essays.entries[0].paragraphs.map(p => p.text), letter)
      const captured = result.groups[0].scoring
      assert.equal(captured.state, 'captured')
      assert.equal(captured.entries.length, 1)
      assert.equal(captured.entries[0].sourceLabel, label)
      assert.equal(captured.entries[0].paragraphs.map(p => p.text).join(' '), scoring.join(' '))
      const labelIndex = texts.indexOf(label)
      assert.deepEqual(captured.entries[0].labelSource, { documentSha256: 'abc',
        locator: { kind: 'page_region', documentId: 'answers', page: 1,
          region: { x: .1, y: Number((.15 + labelIndex * .025).toFixed(6)), width: .8, height: .02 } } })
    }
  }
})

for (const [name, boundary] of [
  ['question number', '21. A reading question.'],
  ['listening speaker', 'M: A listening speech.'],
  ['numbered continuation paragraph', 'Paragraph 1:'],
  ['continuation prompt', '阅读下面短文，根据所给情节进行续写，使之构成一个完整的故事。'],
]) {
  test(`a ${name} after scoring ends only the admitted application's references`, () => {
    const letter = ['Dear Sam,', 'Our club meets on Friday.', 'Yours sincerely,', 'Alex']
    const scoring = '1. 本题总分为15分，按五个档次给分。'
    const result = referencesFixture(['65. growing', '第一节', ...letter, '评分标准', scoring,
      boundary, 'An unrelated story follows.', '评分建议', '边界后不得重新采集。',
      '第二节', 'Mia opened the garden gate.'], ['application', 'continuation'], { lastQuestion: 65 })
    assert.deepEqual(result.groups[0].essays.entries.map(e => e.paragraphs.map(p => p.text)), [letter])
    assert.equal(result.groups[0].scoring.state, 'captured')
    assert.deepEqual(result.groups[0].scoring.entries.map(e => [e.sourceLabel, e.paragraphs.map(p => p.text)]),
      [['评分标准', [scoring]]])
    assert.deepEqual(result.groups[1].essays.entries[0].paragraphs.map(p => p.text),
      ['Mia opened the garden gate.'])
  })
}

test('bare sections reject incomplete letters, non-writing material and unbounded letter quotes', t => {
  const letter = ['Dear Sam,', 'Our club meets on Friday.', 'Yours sincerely,', 'Alex']
  const cases = [
    ['65. growing', '第一节', 'A story began beside the gate.'],
    ['65. growing', '第一节', 'Dear Sam,'],
    ['65. growing', '第一节', ...letter.slice(0, 2)],
    ['65. growing', '第一节', ...letter.slice(0, 3)],
    ['65. growing', '第一节', ...letter.slice(0, 3), 'The story ended beside the gate.'],
    ['65. growing', '第一节', 'Dear Sam,', 'Yours sincerely,', 'Alex'],
    ['65. growing', '第一节', 'Dear Sam,', 'Our club meets', 'Yours sincerely,', 'Alex'],
    ['65. growing', '第二节', ...letter],
    ['65. growing', '第一节', 'Paragraph 1:', ...letter],
    ['65. growing', '第一节', 'Dear Sam,', '第二节', ...letter.slice(1)],
    ['65. growing', '第一节', 'Dear Sam,', '21. A reading question.', ...letter.slice(1)],
    ['65. growing', '第一节', 'Dear Sam,', '答案解析', ...letter.slice(1)],
    ['65. growing', '第一节', 'Dear Sam,', 'Text 1', ...letter.slice(1)],
    ['65. growing', '第一节', 'Dear Sam,', 'M: Our club meets on Friday.', ...letter.slice(2)],
    ['65. growing', '第一节', ...letter, 'The story continues after the quoted letter.'],
    ['64. growing', '第一节', ...letter],
    ['第一节', ...letter],
    ...['第二部分 阅读', '第一部分 听力', '第三部分 语言运用', '听力原文', 'Text 1', '答案解析']
      .map(heading => ['65. growing', heading, '第一节', ...letter]),
  ]
  for (const texts of cases) {
    // BUB-168: an unresolvable writing section degrades to not_supplied with a
    // review annotation instead of blocking the paper (current producer only).
    const result = referencesFixture(texts, ['application'], { lastQuestion: 65 })
    assert.equal(result.groups[0].essays.state, 'not_supplied', JSON.stringify(texts))
    assert.equal(result.groups[0].scoring.state, 'not_supplied', JSON.stringify(texts))
    assert(result.review.some(r => /degraded to not_supplied/u.test(r.issue)), JSON.stringify(texts))
  }
  for (const result of [
    referencesFixture(['65. growing', '第一节', ...letter], ['application'],
      { lastQuestion: 65, role: 'question_and_answers' }),
    referencesFixture(['65. growing', '第一节', ...letter], ['application']),
  ]) {
    assert.equal(result.groups[0].essays.state, 'not_supplied')
    assert.equal(result.groups[0].scoring.state, 'not_supplied')
  }
})

test('Arabic-numbered Chinese story commentary does not become an unlabeled reference', () => {
  const result = referencesFixture([
    '第四部分 写作', '第二节', '1. 故事概述', '女孩误会了邻居，随后主动道歉。',
    '2、续写方向', '续写应呼应门口的花盆。',
    '参考范文', 'Possible Version 1', 'Mia knocked gently and waited.',
  ])
  assert.equal(result.groups[0].essays.entries.length, 1)
  assert.equal(result.groups[0].essays.entries[0].sourceLabel, 'Possible Version 1')
  assert.deepEqual(result.groups[0].essays.entries[0].paragraphs.map(p => p.text),
    ['Mia knocked gently and waited.'])
})

test('captures three official examples per task and stops at each numbered student-script column', () => {
  const applicationLabels = ['【示例一】', '【示例二】建议调整活动安排', '【示例三】说明另一种安排']
  const continuationLabels = ['【示例一】描写共同劳动', '【示例二】描写意外收获', '【示例三】描写再次相遇']
  const result = referencesFixture([
    '第一节 应用文', '(一)考查目标与写作情境', '本题要求介绍社团活动。',
    '（二）评分说明', '注意表达清楚。', '(四)作答示例',
    applicationLabels[0], 'Dear Sam,', 'Our club will plant herbs.',
    applicationLabels[1], 'Dear Sam,', 'Please join our garden walk.',
    applicationLabels[2], 'Dear Sam,', 'We could visit the greenhouse.',
    '(五)样卷', '【示例四】学生作答', 'Dear Sam,', 'This student script must stay outside the references.',
    '第二节 读后续写', '（一）考查目标与写作情境', '续写需呼应故事。',
    '（四）作答示例', continuationLabels[0], 'Ada brought a watering can.',
    continuationLabels[1], 'A tiny green shoot appeared.',
    continuationLabels[2], 'They met beside the greenhouse.',
    '（五）样卷', '参考范文', 'This graded student story must also be excluded.', '评语：衔接自然。',
  ], ['application', 'continuation'])
  assert.deepEqual(result.groups.map(g => g.essays.entries.map(e => e.sourceLabel)),
    [applicationLabels, continuationLabels])
  assert.deepEqual(result.groups.map(g => g.essays.entries.map(e => e.paragraphs.map(p => p.text))),
    [[['Dear Sam,', 'Our club will plant herbs.'], ['Dear Sam,', 'Please join our garden walk.'],
      ['Dear Sam,', 'We could visit the greenhouse.']],
    [['Ada brought a watering can.'], ['A tiny green shoot appeared.'], ['They met beside the greenhouse.']]])
  // #579 recognizes the explicit parenthesized rubric; retain its exact source capture.
  assert.deepEqual(result.groups.map(g => g.scoring.entries), [[{
    referenceId: 'source-score-app-1',
    authority: 'source_reference',
    sourceLabel: '（二）评分说明',
    labelSource: { documentSha256: 'abc', locator: {
      kind: 'page_region', documentId: 'answers', page: 1,
      region: { x: .1, y: .225, width: .8, height: .02 },
    } },
    paragraphs: [{
      paragraphId: 'source-score-app-1-p1',
      role: 'body',
      text: '注意表达清楚。 (四)作答示例',
      source: { documentSha256: 'abc', locator: {
        kind: 'page_region', documentId: 'answers', page: 1,
        region: { x: .1, y: .25, width: .8, height: .045 },
      } },
    }],
  }], []])
  for (const group of result.groups) {
    assert.equal(group.essays.state, 'captured')
    assert(group.essays.entries.every(entry => entry.paragraphs.length > 0))
  }
})

test('example recognition keeps English numbered text, inline glosses and existing source labels', () => {
  const result = referencesFixture(['第三部分 写作', '第一节', '参考范文（80词）',
    'Dear Sam,', '1. Bring seeds（种子） for the garden.', '二、评分原则', '1. 本题总分为15分。',
    '第二节', 'Possible Version', 'A Day in the Garden', '【示例一】An English sentence follows.',
    'The children found a seedling（幼苗）.', '(1) They watered it together.',
    '【示例二】另一种结尾', 'They returned the next morning.'],
  ['application', 'continuation'])
  assert.deepEqual(result.groups.map(g => g.essays.entries.map(e => e.sourceLabel)),
    [['参考范文（80词）'], ['Possible Version', '【示例二】另一种结尾']])
  assert.deepEqual(result.groups[0].essays.entries[0].paragraphs.map(p => p.text),
    ['Dear Sam,', '1. Bring seeds（种子） for the garden.'])
  assert.deepEqual(result.groups[0].scoring.entries[0].paragraphs.map(p => p.text),
    ['1. 本题总分为15分。'])
  const story = result.groups[1].essays.entries[0].paragraphs.map(p => p.text).join(' ')
  for (const text of ['A Day in the Garden', '【示例一】An English sentence follows.',
    'The children found a seedling（幼苗）.', '(1) They watered it together.']) {
    assert(story.includes(text), text)
  }
  assert.deepEqual(result.groups[1].essays.entries[1].paragraphs.map(p => p.text),
    ['They returned the next morning.'])
})

test('explicit writing sections accept Chinese and ASCII parentheses and retain plain headings', () => {
  for (const [application, continuation] of [
    ['第一节（应用文）', '第二节（读后续写）'],
    ['第一节(应用文)', '第二节(读后续写)'],
    ['第一节（书面表达）', '第二节（续写）'],
    ['第一节(书面表达)', '第二节(续写)'],
    ['第一节 应用文', '第二节 读后续写'],
    ['第一节：书面表达', '第二节：续写'],
  ]) {
    const result = referencesFixture(['第四部分', application, '参考范文',
      'We planted a small garden.', continuation, 'Possible Version',
      'Mia returned with a shovel.'], ['application', 'continuation'])
    assert.deepEqual(result.groups.map(g => g.essays.entries.map(e => e.paragraphs.map(p => p.text))),
      [[['We planted a small garden.']], [['Mia returned with a shovel.']]], application)
    assert.deepEqual(result.groups.map(g => g.essays.entries[0].sourceLabel),
      ['参考范文', 'Possible Version'])
  }
})

test('word-count Chinese sample labels preserve separate entries and exact source locators', () => {
  for (const [first, second, story] of [[92, 91, 162], [105, 109, 224]]) {
    const labels = [`参考范文一（${first}词）`, `参考范文二（${second}词）`, `参考范文（${story}词）`]
    const result = referencesFixture(['第四部分', '第一节（应用文）',
      labels[0], 'Our club meets on Friday.', labels[1], 'Please bring your own seeds.',
      '第二节（读后续写）', labels[2], 'Leo opened the garden gate.'],
    ['application', 'continuation'])
    const entries = result.groups.flatMap(g => g.essays.entries)
    assert.deepEqual(entries.map(e => e.sourceLabel), labels)
    assert.deepEqual(entries.map(e => e.referenceId),
      ['source-ref-app-1', 'source-ref-app-2', 'source-ref-cont-1'])
    assert.deepEqual(entries.map(e => e.paragraphs.map(p => p.text)),
      [['Our club meets on Friday.'], ['Please bring your own seeds.'], ['Leo opened the garden gate.']])
    for (const [index, itemIndex] of [2, 4, 7].entries()) {
      assert.deepEqual(entries[index].labelSource, {
        documentSha256: 'abc',
        locator: { kind: 'page_region', documentId: 'answers', page: 1,
          region: { x: .1, y: Number((.15 + itemIndex * .025).toFixed(6)), width: .8, height: .02 } },
      })
      assert.deepEqual(entries[index].paragraphs[0].source, {
        documentSha256: 'abc',
        locator: { kind: 'page_region', documentId: 'answers', page: 1,
          region: { x: .1, y: Number((.15 + (itemIndex + 1) * .025).toFixed(6)), width: .8, height: .02 } },
      })
      assert.equal(entries[index].authority, 'source_reference')
    }
  }
})

test('word-count sample labels establish bare writing sections without widening commentary labels', () => {
  const result = referencesFixture(['第一节\n参考范文一（92词）', 'Our team made a poster.',
    '参考范文二(109词)', 'We shared it at school.',
    '参考范文三（100词）需要结合题意修改', '参考范文四（很多词）', '224',
    '第二节', '参考范文(224词)', 'Nora carried the poster home.'],
  ['application', 'continuation'])
  assert.deepEqual(result.groups.map(g => g.essays.entries.map(e => e.sourceLabel)),
    [['参考范文一（92词）', '参考范文二(109词)'], ['参考范文(224词)']])
  assert.deepEqual(result.groups.map(g => g.essays.entries.map(e => e.paragraphs.map(p => p.text))),
    [[['Our team made a poster.'], ['We shared it at school.']], [['Nora carried the poster home.']]])
})

test('earlier parenthesized reading and grammar sections cannot establish writing references', () => {
  const result = referencesFixture(['第二部分', '第一节（阅读理解）', 'Possible Version',
    'The reading passage describes a garden.', '第三部分', '第二节(语法填空)',
    '参考范文（224词）', 'The grammar exercise uses a short story.',
    '第四部分 写作', '略'], ['application', 'continuation'])
  for (const group of result.groups) {
    assert.equal(group.essays.state, 'not_supplied')
    assert.deepEqual(group.essays.entries, [])
  }
})

test('third writing part establishes both bare sections without sample labels', () => {
  const result = referencesFixture(['第二部分 语言运用', '第一节', '56. A',
    '第三部分 写作（共两节，满分40分）', '第一节', 'Our club planted trees.',
    '第二节', 'Mia returned to the garden.'], ['application', 'continuation'])
  assert.deepEqual(result.groups.map(g => g.essays.entries.flatMap(e => e.paragraphs.map(p => p.text))),
    [['Our club planted trees.'], ['Mia returned to the garden.']])
})

test('third writing part may carry its first bare section in the same OCR item', () => {
  const heading = '第三部分 写作（共两节，满分40分）\n第一节'
  assert.equal(writingSectionAfterPart(heading), 'application')
  const result = referencesFixture([heading, 'Our team brought seeds.',
    '第二节', 'Leo opened the garden gate.'], ['application', 'continuation'])
  assert.deepEqual(result.groups.map(g => g.essays.entries.flatMap(e => e.paragraphs.map(p => p.text))),
    [['Our team brought seeds.'], ['Leo opened the garden gate.']])
})

test('a writing part and a named task heading in one confirmed item open the exact task', () => {
  for (const [section, task] of [
    ['第一节 应用文（15分）', 'application'],
    ['第二节 读后续写（25分）', 'continuation'],
  ]) {
    const heading = `第四部分 写作\n${section}`
    assert.equal(writingSectionAfterPart(heading), task)
    const result = referencesFixture([heading, 'A complete official sample.'], [task])
    assert.deepEqual(result.groups[0].essays.entries[0].paragraphs.map(p => p.text),
      ['A complete official sample.'])
  }
  for (const heading of ['第四部分 写作\n第一节 阅读理解', '第二部分 阅读\n第一节 应用文']) {
    assert.equal(writingSectionAfterPart(heading), null)
  }
})

test('confirmed bare fourth-part omission captures absence without inventing a model answer', () => {
  const result = referencesFixture(['第三部分', '56. on', '第四部分', '（略）',
    '听力部分原文', '第一节', 'Text 1', 'M: Not a model answer.'], ['application', 'continuation'])
  for (const group of result.groups) {
    assert.equal(group.essays.state, 'not_supplied')
    assert.deepEqual(group.essays.entries, [])
    assert(group.essays.evidence.length)
  }
})

test('an unconfirmed missing writing section degrades to not_supplied', t => {
  for (const texts of [
    ['第四部分', '听力部分原文'], ['第四部分', 'A mystery sample.'],
    ['第三部分', '（略）', '听力部分原文'], ['略', '听力部分原文'],
  ]) {
    const result = referencesFixture(texts, ['application', 'continuation'])
    const application = result.groups.find(g => g.taskType === 'application')
    assert.equal(application.essays.state, 'not_supplied', JSON.stringify(texts))
    assert(result.review.some(r => r.taskType === 'application' && /degraded to not_supplied/u.test(r.issue)))
  }
})

test('reprinted continuation prompt and givens stay outside samples until an explicit source label', () => {
  const result = referencesFixture(['（三）读后续写（满分25分）',
    '阅读下面短文，根据所给情节进行续写，使之构成一个完整的故事。',
    'It was early May, my first day as a volunteer.',
    '注意：', 'Paragraph 1:', 'I had a lot of cleanup to do.',
    'Paragraph 2:', 'Something seemed to be changing in me, too.',
    '2. 参考范文', 'I had a lot of cleanup to do. The garden needed everyone.',
    'Something seemed to be changing in me, too. I learned to listen.',
    '（故事情节构思中需重点关注以下关键点的回应和转变：①我对工作态度',
    '的转变：从回避交流到主动沟通）', '4. 评分细则', '按内容和语言给分。'])
  assert.equal(result.groups[0].essays.entries.length, 1)
  assert.equal(result.groups[0].essays.entries[0].sourceLabel, '2. 参考范文')
  assert.equal(result.groups[0].essays.entries[0].paragraphs.map(p => p.text).join(' '),
    'I had a lot of cleanup to do. The garden needed everyone. Something seemed to be changing in me, too. I learned to listen.')
  assert.equal(result.groups[0].scoring.entries[0].paragraphs[0].text, '按内容和语言给分。')
  const legitimate = referencesFixture(['第二节 读后续写', 'A volunteer trimmed weeds（杂草）.',
    '(1) The neighbors helped.', '（中文评分说明）', '4. 评分细则', '（中文评分正文）'])
  assert.equal(legitimate.groups[0].essays.entries[0].paragraphs.map(p => p.text).join(' '),
    'A volunteer trimmed weeds（杂草）. (1) The neighbors helped.')
  assert.equal(legitimate.groups[0].scoring.entries[0].paragraphs[0].text, '（中文评分正文）')
})

test('an unlabeled sample after a reprinted prompt degrades to not_supplied', t => {
  for (const ending of [[], ['听力原文'], ['（五）样卷'], ['4. 评分细则', '按内容给分。']]) {
    const result = referencesFixture(['第二节 读后续写',
      '阅读下面短文，根据所给情节进行续写，使之构成一个完整的故事。',
      'An original story.', 'Paragraph 1:', 'The neighbors joined the cleanup.', ...ending])
    assert.equal(result.groups[0].essays.state, 'not_supplied')
    assert.equal(result.groups[0].scoring.state, 'not_supplied')
    assert(result.review.some(r => /degraded to not_supplied/u.test(r.issue)))
  }
  const omitted = referencesFixture(['第二节 读后续写',
    '阅读下面短文，根据所给情节进行续写，使之构成一个完整的故事。',
    'An original story.', 'Paragraph 1:', 'A given starter.', '（略）'])
  assert.equal(omitted.groups[0].essays.state, 'not_supplied')
  assert.deepEqual(omitted.groups[0].essays.entries, [])
})

test('v23 recognizes an unlabeled continuation only with both ordered given starters', t => {
  const starters = ['Paragraph 1: Mary paused at the gate.', 'Paragraph 2: Slowly, the baby’s cries softened.']
  const prompt = ['第二节 读后续写', '阅读下面材料，根据其内容和所给段落开头语续写两段，使之构成一篇完整的短文。']
  const first = 'Mary paused at the gate. She asked her mother for help.'
  const second = "Slowly, the baby's cries softened. The room grew quiet."
  const result = referencesFixture([...prompt, first, second], ['continuation'], { starters })
  assert.deepEqual(result.groups[0].essays.entries[0].paragraphs.map(p => p.text).join(' '), `${first} ${second}`)
  const historical = referencesFixture([...prompt, first, second], ['continuation'],
    { starters, producerVersion: 'ocr-source-references-producer-v23' })
  assert.deepEqual(historical.groups, result.groups)
  const wrapped = referencesFixture([...prompt, 'Mary paused at the gate. She asked her',
    'mother for help.', "Slowly, the baby's cries softened.", 'The room grew quiet.', '英语听力部分录音稿'], ['continuation'], { starters })
  assert.equal(wrapped.groups[0].essays.state, 'captured')
  for (const body of [[first], [second, first], [first, '4. 评分细则', second],
    [first, '（一）其他小节', second], ['Mary paused at the gates. She waited.', second],
    ['Mary paused at the gate.', second],
    ['Mary paused at the gate.', 'Paragraph 2:', "Slowly, the baby's cries softened."],
    ['Mary paused at the gate.', 'Write about 150 words in total.', "Slowly, the baby's cries softened."],
    ['Mary paused at the gate.', 'Your answer should be 150 words.', "Slowly, the baby's cries softened."],
    ['Mary paused at the gate.', '____________________', "Slowly, the baby's cries softened."],
    ['Mary paused at the gate.', '--------------------', "Slowly, the baby's cries softened."],
    [first, "Slowly, the baby's cries softened."],
    [first, "Slowly, the baby's cries softened. Write about 150 words in total."],
    ['Mary paused at the gate. Your answer', 'should be 150 words.',
      "Slowly, the baby's cries softened. Your continuation", 'should be 150 words.'],
    ['Mary paused at the gate. Your answer', 'should be 150 words.', second],
    [first, "Slowly, the baby's cries softened. Your continuation", 'should be 150 words.'],
    [first, second, 'Your answer', 'should be 150 words.'],
    ['Mary paused at the gate. __', '__', second],
    [first, "Slowly, the baby's cries softened. __", '__'],
    ['Mary paused at the gate. Paragraph 2:', second]]) {
    const result = referencesFixture([...prompt, ...body], ['continuation'], { starters })
    assert.equal(result.groups[0].essays.state, 'not_supplied', JSON.stringify(body))
    assert(result.review.some(r => /degraded to not_supplied/u.test(r.issue)), JSON.stringify(body))
  }
  assert.throws(() => referencesFixture([...prompt, first, second], ['continuation'],
    { starters, producerVersion: 'ocr-source-references-producer-v22' }), { code: 'OCR_PROOFREAD_INVALID', message: /Unresolved continuation reference/ })
  assert.throws(() => referencesFixture([...prompt, 'Mary paused at the gate. Your answer',
    'should be 150 words.', "Slowly, the baby's cries softened. Your continuation",
    'should be 150 words.'], ['continuation'],
  { starters, producerVersion: 'ocr-source-references-producer-v22' }), { code: 'OCR_PROOFREAD_INVALID', message: /Unresolved continuation reference/ })
})

test('parenthesized Chinese glosses retain English prose and unresolved nonempty samples block capture', t => {
  for (const text of ['（幼苗） and planted it beside the gate.', '(幼苗) and planted it beside the gate.',
    '（幼苗） café seedlings grew.']) {
    for (const preceding of [[], ['（中文指导）']]) {
      const result = referencesFixture(['第二节 读后续写', '参考范文', 'They picked a seedling',
        ...preceding, text])
      const body = result.groups[0].essays.entries.flatMap(entry => entry.paragraphs.map(p => p.text)).join(' ')
      assert(body.includes(text), JSON.stringify({ text, preceding }))
      assert(!body.includes('中文指导'))
    }
  }
  for (const text of ['（中文指导）后续说明', '(中文指导)后续说明', '（幼苗 and roots）',
    '（一）幼苗 and planted it beside the gate.', '（1）借助 AI 学习。', '（中文 AI 指导', '（注释）“…”']) {
    // Unresolved Chinese-only ranges degrade to not_supplied rather than
    // blocking the paper (BUB-168); the detection itself is unchanged.
    const result = referencesFixture(['第二节 读后续写', '参考范文', text])
    assert.equal(result.groups[0].essays.state, 'not_supplied', text)
    assert.equal(result.groups[0].scoring.state, 'not_supplied', text)
    assert(result.review.some(r => /degraded to not_supplied/u.test(r.issue)), text)
  }
})

test('numbered source sample and scoring labels establish and preserve writing boundaries', () => {
  const result = referencesFixture(['第四部分', '第一节（满分15分）',
    '一、参考范文：', 'Dear Alex,', 'A source application.', '二、评分原则',
    '1. 本题总分为15分。', '第二节（满分25分）', '一、参考范文：',
    'A source story.', '二、评分原则', '1. 本题总分为25分。'],
  ['application', 'continuation'])
  assert.deepEqual(result.groups.map(g => g.essays.entries.flatMap(e => e.paragraphs.map(p => p.text))),
    [['Dear Alex,', 'A source application.'], ['A source story.']])
  assert.deepEqual(result.groups.map(g => g.scoring.entries.flatMap(e => e.paragraphs.map(p => p.text))),
    [['1. 本题总分为15分。'], ['1. 本题总分为25分。']])
  assert.equal(result.groups[0].essays.entries[0].sourceLabel, '一、参考范文：')
})

test('a repeated writing label merged with its bare section keeps both samples', () => {
  const result = referencesFixture(['第四部分 写作', '写作\n第一节：',
    'One possible version:', 'A source application.', '第二节：', 'A source story.'],
  ['application', 'continuation'])
  assert.deepEqual(result.groups.map(g => g.essays.entries.flatMap(e => e.paragraphs.map(p => p.text))),
    [['A source application.'], ['A source story.']])
})

test('an inline reading explanation divider closes the writing references', () => {
  const result = referencesFixture(['第二节 读后续写', 'One possible version:',
    'A complete story ends here.', '【解题导语】本文是一篇应用文。',
    '21.C 推理判断题。根据表格可知……', 'English fragments from the reading explanation.',
    '参考范文', 'A reading exercise quoted in the explanation.'])
  assert.deepEqual(result.groups[0].essays.entries.flatMap(e => e.paragraphs.map(p => p.text)),
    ['A complete story ends here.'])
})

test('a writing-part omission supplies explicit absent references for both tasks', () => {
  const result = referencesFixture(['第四部分 写作（共两节，满分40分）', '略', '听力材料',
    'Text 1:', 'W: This is not a writing sample.'], ['application', 'continuation'])
  for (const group of result.groups) {
    assert.equal(group.essays.state, 'not_supplied')
    assert.deepEqual(group.essays.entries, [])
    assert.equal(group.scoring.state, 'not_supplied')
    assert(group.essays.evidence.length > 0)
  }
})

test('an omitted section does not become an essay or suppress the other sample', () => {
  const result = referencesFixture(['第四部分 写作', '第一节', '无范文', '第二节',
    'One possible version:', 'A source-backed story.'], ['application', 'continuation'])
  assert.equal(result.groups[0].essays.state, 'not_supplied')
  assert.deepEqual(result.groups[1].essays.entries.flatMap(e => e.paragraphs.map(p => p.text)),
    ['A source-backed story.'])
})

test('a bare section merged with a sample label preserves that source label', () => {
  const result = referencesFixture(['第四部分 写作', '第一节（满分15分）\n参考范文',
    'A source application.', '第二节（满分25分）', '参考范文', 'A source story.'],
  ['application', 'continuation'])
  assert.equal(result.groups[0].essays.entries[0].sourceLabel, '参考范文')
  assert.deepEqual(result.groups.map(g => g.essays.entries.flatMap(e => e.paragraphs.map(p => p.text))),
    [['A source application.'], ['A source story.']])
})

test('Yantai section and parenthesized sample label on one line preserve both official essays', () => {
  const label = '(One possible version)'
  const result = referencesFixture(['第四部分 写作（共两节，满分40分）',
    `第一节（满分15分） ${label}`, 'Dear Tom,',
    'I can’t wait to share with you the event I participated in during the school fun sports meet',
    `第二节（满分25分） ${label}`,
    '“That sounds a good idea!” Drolma and Tashi responded.'], ['application', 'continuation'])
  assert.deepEqual(result.groups.map(g => g.essays.entries[0].sourceLabel), [label, label])
  assert.deepEqual(result.groups.map(g => g.essays.entries[0].paragraphs.map(p => p.text)),
    [['Dear Tom,', 'I can’t wait to share with you the event I participated in during the school fun sports meet'],
      ['“That sounds a good idea!” Drolma and Tashi responded.']])
  assert.equal(result.groups[0].essays.entries[0].labelSource.locator.page, 1)
  const outsideWriting = referencesFixture(['第二部分 阅读',
    `第一节（阅读理解） ${label}`, 'A quoted reading example.',
    '第四部分 写作', '略'], ['application', 'continuation'])
  assert(outsideWriting.groups.every(g => g.essays.state === 'not_supplied'))
})

test('Nantong bare continuation heading keeps the two source samples separate', () => {
  const result = referencesFixture(['第四部分 写作', '第一节 应用文',
    'One possible version:', 'Our club plants herbs.', '读后续写',
    'One possible version:', 'Mia opened the gate.'], ['application', 'continuation'])
  assert.deepEqual(result.groups.map(g => g.essays.entries.flatMap(e => e.paragraphs.map(p => p.text))),
    [['Our club plants herbs.'], ['Mia opened the gate.']])
})

test('Yantai score heading touches its parenthesized sample label without whitespace', () => {
  const result = referencesFixture(['第四部分 写作（共两节，满分40分）',
    '第一节（满分15分）(One possible version)', 'Dear Sam,', 'Our club plants herbs.',
    '第二节（满分25分）(One possible version)', 'Mia opened the gate.'],
  ['application', 'continuation'])
  assert.deepEqual(result.groups.map(g => g.essays.entries[0].sourceLabel),
    ['(One possible version)', '(One possible version)'])
  assert.deepEqual(result.groups.map(g => g.essays.entries.flatMap(e => e.paragraphs.map(p => p.text))),
    [['Dear Sam,', 'Our club plants herbs.'], ['Mia opened the gate.']])
})

test('bare continuation heading still excludes reprinted prompts and scoring from essays', () => {
  const result = referencesFixture(['读后续写',
    '阅读下面短文，根据所给情节进行续写，使之构成一个完整的故事。',
    'A reprinted story.', '参考范文', 'Mia opened the gate.',
    '评分标准', '注意内容完整。'])
  assert.deepEqual(result.groups[0].essays.entries.flatMap(e => e.paragraphs.map(p => p.text)),
    ['Mia opened the gate.'])
  assert.equal(result.groups[0].scoring.entries.length, 1)
})

test('an adjacent sample label establishes writing context without a part heading', () => {
  const result = referencesFixture(['第一节', '21—23 ABC', '第二节', '36—40 ABCDE',
    '第一节', 'One possible version:', 'Dear Daniel,', 'A source application.',
    '第二节', 'One possible version:', 'A source story.'], ['application', 'continuation'])
  assert.deepEqual(result.groups[0].essays.entries[0].paragraphs.map(p => p.text),
    ['Dear Daniel,', 'A source application.'])
  assert.deepEqual(result.groups[1].essays.entries[0].paragraphs.map(p => p.text), ['A source story.'])
})

test('task scoring headings require resolved notes before separately labelled official essays', t => {
  const labels = ['范文一（83词）：', '范文二(97词)：', '范文1：', '范文2']
  const texts = ['第四部分 写作（共两节，满分40分）', '应用文评分细则',
    '写作 第一节（满分15分）', '请介绍校园花园。', '一、参考范文',
    labels[0], 'Dear Robin,', 'We will open the garden on Monday.', 'Yours,', 'Alex',
    labels[1], 'Dear Robin,', 'Please bring a notebook on Tuesday.', 'Yours,', 'Alex',
    '二、内容要点', '1.【语篇解读】介绍活动安排。', '范文分析：注意表达清楚。',
    '读后续写评分细则：', '一、.参考范文', labels[2], 'Rae found a packet of seeds.',
    '范文分析', '这是一段中文讲解。', labels[3], 'A new leaf appeared by the window.',
    '二、评分原则（采取双评）', '1. 本题总分为25分。']
  // Without the resolved 审题重点 note the application task degrades to
  // not_supplied while the resolvable continuation still captures (BUB-168).
  const degraded = referencesFixture(texts, ['application', 'continuation'])
  assert.equal(degraded.groups[0].essays.state, 'not_supplied')
  assert.equal(degraded.groups[1].essays.state, 'captured')
  assert(degraded.review.some(r => /degraded to not_supplied/u.test(r.issue)))
  texts.splice(3, 0, '【审题重点】')
  const result = referencesFixture(texts, ['application', 'continuation'])
  const essays = result.groups.flatMap(group => group.essays.entries)
  assert.deepEqual(essays.map(entry => entry.sourceLabel), labels)
  assert.deepEqual(essays.map(entry => entry.paragraphs.map(paragraph => paragraph.text)),
    [['Dear Robin,', 'We will open the garden on Monday.', 'Yours,', 'Alex'],
      ['Dear Robin,', 'Please bring a notebook on Tuesday.', 'Yours,', 'Alex'],
      ['Rae found a packet of seeds.'], ['A new leaf appeared by the window.']])
  for (const [index, label] of labels.entries()) {
    const labelIndex = texts.indexOf(label)
    assert.equal(essays[index].authority, 'source_reference')
    assert.deepEqual(essays[index].labelSource, {
      documentSha256: 'abc',
      locator: { kind: 'page_region', documentId: 'answers', page: 1,
        region: { x: .1, y: Number((.15 + labelIndex * .025).toFixed(6)), width: .8, height: .02 } },
    })
    assert.equal(essays[index].paragraphs[0].source.locator.page, 1)
    assert.equal(essays[index].paragraphs[0].source.documentSha256, 'abc')
  }
})

test('writing-prefixed bare sections cannot open writing scope in reading or grammar', () => {
  const result = referencesFixture(['第二部分 阅读', '写作 第一节（满分15分）',
    '参考范文', 'A quoted reading example.', '第三部分 语言运用',
    '写作 第二节（满分25分）', '参考范文', 'A quoted grammar example.',
    '第四部分 写作', '略'], ['application', 'continuation'])
  assert(result.groups.every(group => group.essays.state === 'not_supplied'))
})

test('mentions of writing tasks in commentary cannot establish task scoring scope', () => {
  const result = referencesFixture(['本篇应用文评分细则需要另行讨论。', '参考范文',
    'A quoted teaching example.', '读后续写评分细则分析', '范文1',
    'Another quoted teaching example.', '第四部分 写作', '略'],
  ['application', 'continuation'])
  assert(result.groups.every(group => group.essays.state === 'not_supplied'))
})

test('repeated task scoring headings preserve previously captured source essays', () => {
  const result = referencesFixture(['应用文评分细则：', '范文一（83词）',
    'Our garden needs a new sign.', '应用文评分细则', '评分原则', '1. 注意内容完整。',
    '读后续写评分细则', '范文1', 'Rae painted the sign.',
    '读后续写评分细则：', '评分细则', '1. 注意情节连贯。'],
  ['application', 'continuation'])
  assert.deepEqual(result.groups.map(group => group.essays.entries.map(entry => entry.sourceLabel)),
    [['范文一（83词）'], ['范文1']])
  assert.deepEqual(result.groups.map(group => group.essays.entries.flatMap(entry => entry.paragraphs.map(p => p.text))),
    [['Our garden needs a new sign.'], ['Rae painted the sign.']])
  assert.deepEqual(result.groups.map(group => group.scoring.entries.flatMap(entry => entry.paragraphs.map(p => p.text))),
    [['1. 注意内容完整。'], ['1. 注意情节连贯。']])
})

test('writing scope ends once and cannot be reopened by later task or sample headings', () => {
  const result = referencesFixture(['答案详解', '第一节 应用文', '参考范文',
    'Our club will plant herbs.', '第二节 读后续写', '参考范文',
    'Ada brought a watering can.', '答案详解', '第四部分 写作',
    '第一节 应用文', '参考范文', 'Please join our garden walk.',
    '第二节 读后续写', '参考范文', 'They met beside the greenhouse.'],
  ['application', 'continuation'])
  assert.deepEqual(result.groups.map(g => g.essays.entries.flatMap(e => e.paragraphs.map(p => p.text))),
    [['Our club will plant herbs.'], ['Ada brought a watering can.']])
  // The same divider before any section is a counterexample to whole-scope termination.
  assert.deepEqual(result.review, [
    { itemId: 'i7', issue: 'answer explanations end the writing-reference scope' },
  ])
})

test('student-script termination is task-local and cannot resume at a sample or scoring label', () => {
  const result = referencesFixture(['第一节 应用文', '参考范文', 'Our club will plant herbs.',
    '（五）样卷', '参考范文', 'Please join our garden walk.', '评分原则', '1. 注意内容完整。',
    '第二节 读后续写', '（四）作答示例', '参考范文', 'Ada brought a watering can.'],
  ['application', 'continuation'])
  assert.deepEqual(result.groups.map(g => g.essays.entries.flatMap(e => e.paragraphs.map(p => p.text))),
    [['Our club will plant herbs.'], ['Ada brought a watering can.']])
  assert(result.groups.every(g => g.scoring.state === 'not_supplied'))
  assert.equal(result.review.filter(r => r.issue.includes('student-script')).length, 1)
})

test('part boundaries leave writing scope and bare sections cannot reopen it without a sample label', () => {
  const result = referencesFixture(['第四部分 写作', '第一节', 'Our club will plant herbs.',
    '听力材料', '第一节', '无范文', 'M: Learn by connecting',
    '第二节 读后续写', 'Ada brought a watering can.'], ['application', 'continuation'])
  assert.deepEqual(result.groups.map(g => g.essays.entries.flatMap(e => e.paragraphs.map(p => p.text))),
    [['Our club will plant herbs.'], ['Ada brought a watering can.']])
  assert.deepEqual(result.review, [])
})

test('explanation pause skips English fragments and requires an explicit entry to resume', () => {
  const result = referencesFixture(['第二节 读后续写', '参考范文', 'A completed sample.',
    '首句衔接要点：第一段需与原文', 'leave the next day.',
    'Arthur arrived.”自然衔接，呼应关键意象。', 'Another real sample.'])
  assert.deepEqual(result.groups[0].essays.entries.map(e => ({
    label: e.sourceLabel, id: e.referenceId, text: e.paragraphs.map(p => p.text),
  })), [
    { label: '参考范文', id: 'source-ref-cont-1', text: ['A completed sample.'] },
  ])
  assert.equal(result.review.length, 1)
  assert.equal(result.review[0].itemId, 'i3')
})

test('commentary labels pause before any sample and repeated commentary does not duplicate review', () => {
  const result = referencesFixture(['第二节 读后续写', '【审题重点】', '1. 故事概述',
    'leave the next day.', '【谋篇布局】', '续写需呼应故事。',
    '参考范文', 'Mia knocked gently and waited.'])
  assert.deepEqual(result.groups[0].essays.entries.map(e => [e.sourceLabel, e.referenceId]),
    [['参考范文', 'source-ref-cont-1']])
  assert.deepEqual(result.groups[0].essays.entries[0].paragraphs.map(p => p.text),
    ['Mia knocked gently and waited.'])
  assert.deepEqual(result.review.map(r => r.itemId), ['i1', 'i4'])
})

test('scoring labels resume paused capture and Chinese scoring lines do not pause it', () => {
  const result = referencesFixture(['第二节 读后续写', '参考范文', 'A completed sample.',
    '范文分析', '评分原则', '1. 本题总分为25分。', '注意情节连贯。',
    '参考范文', 'Another real sample.', '范文分析', 'leave the next day.',
    '范文2', 'They returned the next morning.'])
  assert.deepEqual(result.groups[0].scoring.entries[0].paragraphs.map(p => p.text),
    ['1. 本题总分为25分。注意情节连贯。'])
  assert.deepEqual(result.groups[0].essays.entries.map(e => e.paragraphs.map(p => p.text)),
    [['A completed sample.'], ['Another real sample.'], ['They returned the next morning.']])
  assert.deepEqual(result.review.map(r => r.itemId), ['i3', 'i9'])
})

test('whole-part omission stays unselected and can later enter either bare task', () => {
  const result = referencesFixture(['第四部分 写作', '略', '未提供范文',
    '参考范文', 'Our club will plant herbs.', '第二节', '参考范文',
    'Ada brought a watering can.'], ['application', 'continuation'])
  assert.equal(result.groups[0].essays.state, 'not_supplied')
  assert.deepEqual(result.groups[1].essays.entries[0].paragraphs.map(p => p.text),
    ['Ada brought a watering can.'])
  assert.deepEqual(result.review.map(r => r.itemId), ['i1', 'i2'])
})

test('task omission preserves prior samples and permits later source lines and a second task', () => {
  const result = referencesFixture(['第四部分 写作', '第一节', '参考范文',
    'Our club will plant herbs.', '无范文', '参考范文', 'Please join our garden walk.',
    '第二节', '（略）'], ['application', 'continuation'])
  assert.deepEqual(result.groups[0].essays.entries.map(e => e.paragraphs.map(p => p.text)),
    [['Our club will plant herbs.'], ['Please join our garden walk.']])
  assert.equal(result.groups[1].essays.state, 'not_supplied')
  assert.deepEqual(result.review.map(r => r.itemId), ['i4', 'i8'])
})

test('ordinary task restarts and scoring headings preserve prior sections', () => {
  const result = referencesFixture(['第一节 应用文', '参考范文', 'Our club will plant herbs.',
    '第一节 应用文', '参考范文', 'Please join our garden walk.',
    '应用文评分细则', '评分原则', '1. 注意内容完整。'], ['application'])
  assert.deepEqual(result.groups[0].essays.entries.map(e => [e.referenceId, e.paragraphs[0].text]),
    [['source-ref-app-1', 'Our club will plant herbs.'], ['source-ref-app-2', 'Please join our garden walk.']])
  assert.equal(result.groups[0].scoring.entries[0].sourceLabel, '评分原则')
  assert.deepEqual(result.review, [])
})
