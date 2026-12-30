import { deepStrictEqual, equal, match } from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { dataQaIssues } from './lib-paper-qa.mjs'
import { overwrittenLines, planLineRestore } from './lib-line-restore.mjs'
import { restoreLines } from './repair-from-walk.mjs'

// 巴蜀 2026-10: the second line got the first line's text, the third line the second's.
const printed = ['“Bye, sailboats,” Mom says. My little brother waves his fist. I remember',
  'clouds of seagulls (海鸥) following the fishing boats. “Any last farewells,',
  'Marissa?” Dad asks me. I bite my lower lip. Goodbye, home.',
  'When Mom and Dad announced we were moving, Dad said we were going home.']
const observed = printed.map(text => text.replace('(海鸥)', '(##3)'))
const stored = [printed[0], printed[0], printed[1], printed[3]]
const id = index => `d:item-${index + 1}`

function paper(texts = stored) {
  const words = observed.flatMap((line, row) => line.split(' ').map((text, column) => ({ observationId: `w-${row}-${column}`, text,
    region: { x: 0.1 + column * 0.05, y: 0.1 + row * 0.02, width: 0.04, height: 0.01 } })))
  const line = row => words.filter(word => word.observationId.startsWith(`w-${row}-`))
  const region = row => {
    const last = line(row).at(-1).region
    return { x: 0.1, y: 0.1 + row * 0.02, width: last.x + last.width - 0.1, height: line(row).reduce((end, word) =>
      Math.max(end, word.region.y + word.region.height), 0) - (0.1 + row * 0.02) }
  }
  const target = (jsonPointer, before) => ({ jsonPointer, before, corrections: [] })
  return {
    evidence: { documents: [{ documentId: 'd', pages: [{ page: 1, observations: words }] }] },
    confirmation: { documents: [{ documentId: 'd', pages: [{ page: 1,
      orderedItems: texts.map((text, row) => ({ itemId: id(row), text, observationIds: line(row).map(word => word.observationId) })) }] }] },
    materialization: { groups: [{ blocks: [{ kind: 'heading', blockId: 'b0' },
      ...texts.map((text, row) => ({ kind: 'paragraph', blockId: `b${row + 1}`, content: [{ kind: 'text', text }],
        source: { kind: 'page_region', documentId: 'd', page: 1, region: region(row) } }))],
    writingTask: { material: [...texts] } }] },
    review: { targets: texts.flatMap((text, row) => [target(`/groups/0/blocks/${row + 1}/content/0/text`, text),
      target(`/groups/0/writingTask/material/${row}`, text)]) },
    report: { entries: [{ materializationTarget: { jsonPointer: '/groups/0/blocks/3/content/0/text' } },
      { materializationTarget: { jsonPointer: '/groups/0/blocks/4/content/0/text' } }] },
    documents: {},
  }
}
const finding = (lines, reason = '校对时把上一行写进了下两行') => ({ key: 'k', detail: { reason, lines } })
const shifted = [{ itemId: id(1), before: printed[0], after: printed[1] }, { itemId: id(2), before: printed[1], after: printed[2] }]

test('overwritten lines go back to what OCR read, everywhere the text is kept (BUB-607)', () => {
  const sources = paper()
  const planned = planLineRestore(sources, finding(shifted))
  equal(planned.reason, undefined)
  const [group] = planned.materialization.groups
  deepStrictEqual(group.blocks.slice(1).map(block => block.content[0].text), printed)
  deepStrictEqual(group.writingTask.material, printed)
  deepStrictEqual(planned.confirmation.documents[0].pages[0].orderedItems.map(item => item.text), printed)
  deepStrictEqual(planned.review.targets.map(target => target.before), printed.flatMap(text => [text, text]))
  // The note that wrote the wrong line gives way to one per restored line, tied to the confirmed text.
  deepStrictEqual(planned.report.entries.map(entry => [entry.materializationTarget.jsonPointer.split('/')[4], entry.ocrItemId, entry.before, entry.after]),
    [['4', undefined, undefined, undefined], ['2', id(1), printed[0], printed[1]], ['3', id(2), printed[1], printed[2]]])
  deepStrictEqual(sources, paper(), 'the sealed input stays as it was')
})

test('a line that cannot be proved from the OCR evidence is refused', () => {
  const refuse = (lines, pattern, change = () => {}) => {
    const sources = paper()
    change(sources)
    const planned = planLineRestore(sources, finding(lines))
    equal(planned.changed, undefined)
    match(planned.reason, pattern)
  }
  refuse([{ ...shifted[1], after: `${printed[2]} Really.` }], /OCR 在这一行读到的不同/u)
  refuse([{ itemId: id(3), before: printed[3], after: `${printed[3]} ` }], /没给出/u)
  // Nothing OCR did not read gets in, inside brackets or out.
  for (const extra of [' 他其实不想走。', ' (2026)', ' ____ é']) refuse([{ ...shifted[1], after: `${printed[2]}${extra}` }], /OCR 在这一行读到的不同|没有出处/u)
  refuse([{ ...shifted[1], after: printed[2].replace('home.', 'home?!') }], /OCR 在这一行读到的不同/u)
  refuse([{ ...shifted[0], after: printed[1].replace('海鸥', '海狗') }], /没有出处/u)
  // Every bracket keeps its count and place; digits OCR read stay as read.
  for (const after of [printed[1].replace(' (海鸥)', ''), `${printed[1].replace(' (海鸥)', '')} (海鸥)`]) refuse([{ ...shifted[0], after }], /OCR 在这一行读到的不同/u)
  refuse([shifted[0], { ...shifted[1], after: `${printed[2]} (海鸥)` }], /OCR 在这一行读到的不同/u)
  const dated = sources => { const word = sources.evidence.documents[0].pages[0].observations.find(entry => entry.observationId === 'w-2-1'); word.text = '(2025) Dad' }
  for (const after of [printed[2], printed[2].replace('Dad', '(海鸥) Dad'), printed[2].replace('Dad', '(2026) Dad')]) refuse([{ ...shifted[1], after }], /OCR 在这一行读到的不同/u, dated)
  // A misreading that proofreading put right stays right.
  refuse([{ itemId: id(3), before: printed[3].replace('moving', 'leaving'), after: printed[3] }], /不是整行错位/u,
    sources => { Object.assign(sources, paper([...stored.slice(0, 3), printed[3].replace('moving', 'leaving')])) })
  refuse([{ ...shifted[1], before: 'clouds' }], /原文和写明的不同/u)
  refuse([shifted[0], shifted[0]], /写了两次/u)
  refuse(shifted, /已有更正/u, sources => sources.review.targets.find(target => target.jsonPointer.endsWith('/3/content/0/text')).corrections.push({}))
  refuse(shifted, /讲评引用/u, sources => { sources.documents['analysis-reading.json'] = { paragraphId: 'b3' } })
  // A joined paragraph is known by its first block.
  refuse(shifted, /讲评引用/u, sources => { sources.joins = [['b1', 'b2', 'b3']]; sources.documents['analysis-reading.json'] = { paragraphId: 'b1' } })
  refuse(shifted, /大意/u, sources => { sources.joins = [['b1', 'b2', 'b3']]; sources.summaries = { groups: [{ paragraphs: [{ paragraphId: 'b1' }] }] } })
  refuse(shifted, /没处留痕/u, sources => { sources.report = null })
  match(planLineRestore(paper(), finding(shifted, 'shifted')).reason, /中文理由/u)
})

test('misread: one word proofreading got wrong goes back to what OCR read, also in 短文改错 (BUB-597)', () => {
  const wrong = printed[3].replace('moving', 'movie')
  const sources = (family, change = () => {}) => {
    const value = paper([...printed.slice(0, 3), wrong])
    value.materialization.groups[0].family = family
    change(value)
    return value
  }
  const one = (more = {}, line = {}) => ({ key: 'k', detail: { reason: '原卷印的是 moving，校对改错了', misread: true, lines: [{ itemId: id(3), before: wrong, after: printed[3], ...line }], ...more } })
  const planned = planLineRestore(sources('reading'), one())
  equal(planned.reason, undefined)
  deepStrictEqual(planned.materialization.groups[0].blocks.at(-1).content[0].text, printed[3])
  match(planned.report.entries.at(-1).reason, /^校对改错一个词/u)
  // The review leaves 短文改错 out, its errors being the question; a line missing from any other review is refused.
  const unlisted = value => { value.review.targets = []; delete value.materialization.groups[0].writingTask }
  const exercise = planLineRestore(sources('error-correction', unlisted), one())
  deepStrictEqual([exercise.reason, exercise.review.targets, exercise.materialization.groups[0].blocks.at(-1).content[0].text], [undefined, [], printed[3]])
  match(planLineRestore(sources('reading', unlisted), one()).reason, /原文和写明的不同/u)
  match(planLineRestore(sources('reading'), one({ misread: undefined })).reason, /不是整行错位/u)
  match(planLineRestore(sources('reading'), one({ misread: 'yes' })).reason, /只写 true/u)
  // What OCR did not read stays out, and two words are no slip of one.
  match(planLineRestore(sources('reading'), one({}, { after: printed[3].replace('moving', 'leaving') })).reason, /OCR 在这一行读到的不同/u)
  const two = wrong.replace('going', 'gone')
  match(planLineRestore(paper([...printed.slice(0, 3), two]), one({}, { before: two })).reason, /不是只差一个词/u)
  // Nor does a mark that proofreading put right go back along with the word.
  const mark = wrong.replace('home.', 'home!')
  match(planLineRestore(paper([...printed.slice(0, 3), mark]), one({}, { before: mark })).reason, /不是只差一个词/u)
})

test('the import check finds a lost line and two that changed places (BUB-607)', () => {
  const rows = overwrittenLines(paper())
  deepStrictEqual(rows.map(row => [row.kind, row.itemId]), [['lost', id(2)]])
  equal(overwrittenLines(paper(printed)).length, 0)
  // 南开 2026-01 text 8: the turns were stored in another order than printed (and recorded).
  const swapped = overwrittenLines(paper([printed[0], printed[2], printed[1], printed[3]]))
  deepStrictEqual(swapped.map(row => [row.kind, row.itemId]), [['swapped', id(2)]])
  // A heading merged into the next item shifts the rest by one and loses nothing.
  equal(overwrittenLines(paper([printed[1], printed[2], printed[3], printed[3]])).filter(row => row.kind === 'swapped').length, 0)
  const issues = dataQaIssues({ groups: [], answers: [] }, { words: new Set(), overwritten: [...rows, ...swapped] })
  deepStrictEqual(issues.map(issue => [issue.ruleId, issue.level]), [['O1.line-overwritten', 'fail'], ['O2.lines-swapped', 'fail']])
  match(issues[0].message, /Marissa/u)
  match(issues[1].message, /前后颠倒/u)
})

test('the repair writes and rebinds the sealed files, and skips a paper with other files bound to them', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'line-restore-'))
  try {
    const sources = paper()
    const files = { 'materialization/nck1-source-materialization-v1.json': sources.materialization,
      'materialization/nck1-ocr-source-evidence-v1.json': sources.evidence, 'materialization/nck1-ocr-source-confirmation-v1.json': sources.confirmation,
      'spelling-review-v1.json': sources.review, 'agent-ocr-correction-report-v2.json': sources.report,
      'paragraph-join-review-v1.json': { materializationSha256: 'old', confirmationSha256: 'old', joins: [] } }
    const at = file => path.join(directory, file)
    const write = (file, value) => writeFileSync(at(file), JSON.stringify(value))
    const read = file => JSON.parse(readFileSync(at(file), 'utf8'))
    mkdirSync(at('materialization'))
    for (const [file, value] of Object.entries(files)) write(file, value)
    const run = () => {
      const skipped = [], fixed = []
      return { restored: restoreLines({ bundle: directory, plan: { lines: [finding(shifted)] }, documents: {}, fixed, skipped }), fixed, skipped }
    }
    const digest = file => sha256(readFileSync(at(file)))
    const [materializationFile, , confirmationFile] = Object.keys(files)
    for (const [file, value] of [['source-references-v1.json', { bound: digest(confirmationFile) }],
      ['writing-givens-review-v1.json', {}]]) {
      write(file, value)
      const { restored, skipped } = run()
      equal(restored.length, 0)
      match(skipped[0].reason, new RegExp(file, 'u'))
      rmSync(at(file))
    }
    // The given writing text of a group the lines are in holds them; that of another group follows (2021 全国乙, BUB-597).
    sources.materialization.groups[0].groupId = 'group:held'
    write(materializationFile, sources.materialization)
    write('writing-givens-review-v1.json', { groups: [{ groupId: 'group:held' }] })
    match(run().skipped[0].reason, /writing-givens-review-v1\.json/u)
    deepStrictEqual(read(materializationFile), sources.materialization, 'a skipped finding writes nothing')
    write('writing-givens-review-v1.json', { groups: [{ groupId: 'group:elsewhere' }] })
    // The listening records judge text this repair does not touch: they follow the new bytes.
    write('listening-instruction-correction-v1.json', { materializationSha256: 'old', transcriptDigest: 't' })
    // So do corrected answers: this repair never touches the answers they quote.
    write('answer-corrections.json', { sourceDigest: digest(materializationFile), corrections: ['kept'] })
    write(materializationFile, { ...sources.materialization, listeningSourceDecision: { documentId: 'a', confirmationSha256: digest(confirmationFile) } })
    const { restored, fixed } = run()
    deepStrictEqual([restored.length, fixed], [1, ['k']])
    deepStrictEqual(read('listening-instruction-correction-v1.json'), { materializationSha256: digest(materializationFile), transcriptDigest: 't' })
    deepStrictEqual(read('answer-corrections.json'), { sourceDigest: digest(materializationFile), corrections: ['kept'] })
    deepStrictEqual(read(materializationFile).listeningSourceDecision, { documentId: 'a', confirmationSha256: digest(confirmationFile) })
    equal(read('spelling-review-v1.json').materializationSha256, digest(materializationFile))
    deepStrictEqual(read('writing-givens-review-v1.json'), { groups: [{ groupId: 'group:elsewhere' }], materializationSha256: digest(materializationFile) })
    const joins = read('paragraph-join-review-v1.json')
    deepStrictEqual([joins.materializationSha256, joins.confirmationSha256], [digest(materializationFile), digest(confirmationFile)])
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
