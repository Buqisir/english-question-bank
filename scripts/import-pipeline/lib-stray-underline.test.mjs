import { deepStrictEqual, equal, match } from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { routeOf } from '../../shared/paper-qa/walkFindings.mjs'
import { IN_IMAGE_OPTION_LABELS_VERSION_V2 } from '../../shared/paper-canonical/inImageOptionLabels.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { dataQaIssues } from './lib-paper-qa.mjs'
import { STRAY_UNDERLINE_RULE, planStrayUnderline, strayUnderlines } from './lib-stray-underline.mjs'
import { classifyFindings, cutUnderlines } from './repair-from-walk.mjs'

// `line` marks the underlined words as [words].
const LINE = 'Self-acceptance is all about [accepting yourself] as you are.'
const drawn = (itemId, line, marks = ['underline']) => {
  const start = line.indexOf('['), end = line.indexOf(']') - 1
  return { itemId, text: line.replace(/[[\]]/gu, ''), sourceEmphasis: [{ start, end, marks }] }
}
const sources = (line = LINE, { stems = [], slotId = 'seven-choices', family = 'seven-choices', documentId = 'question-source-1', marks } = {}) => {
  const item = drawn('i1', line, marks)
  return { confirmation: { documents: [{ documentId, pages: [{ orderedItems: [item, { itemId: 'i2', text: 'Another line.' }] }] }] },
    materialization: { groups: [{ groupId: 'g', slotId, family, blocks: [{ blockId: 'b', content: [{ kind: 'text', text: item.text }] }],
      questions: stems.map((stem, index) => ({ questionId: `q${index}`, canonicalNumber: 24 + index, stem })) }] } }
}
const stray = (line, options) => { const { materialization, confirmation } = sources(line, options); return strayUnderlines(materialization, confirmation).map(({ text }) => text) }
const finding = (detail = {}) => ({ key: 'k', ruleId: STRAY_UNDERLINE_RULE, route: 'repair', detail: { itemId: 'i1', text: 'accepting yourself', reason: '原页是网页带来的链接', ...detail } })

test('a line under words of an ordinary passage that no question asks about is found', () => {
  deepStrictEqual(stray(LINE), ['accepting yourself'])
  deepStrictEqual(stray(LINE, { stems: ['What is the text mainly about?'] }), ['accepting yourself'])
})

test('a line a question asks about stays, however the stem quotes it', () => {
  for (const [line, stem] of [
    ['The stone stayed [intact] for a second.', 'What does the underlined word “intact” in Paragraph 4 mean?'],
    ['The habit [took its toll] in the end.', 'What does the underlined phrase mean in the last paragraph?'],
    ['文中 [plan B] is only a backup.', '画线部分 “plan B” 指什么？'],
    ['Cats [take this behavior up a notch] here.', 'Which best explains the phrase “take. . . up notch” in paragraph 3?'],
    ['But [the irony (讽刺) wasn’t lost on us] then.', 'What does “the irony wasn’t lost on us” in paragraph 1 imply?'],
    ['Held through [a memorial pin] made by hand.', 'Why is the memorial pin mentioned in paragraph 3?'],
    ['The new rule [sidesteps] the problem.', 'Which word can replace “sidestep” in paragraph 2?'],
  ]) deepStrictEqual(stray(line, { stems: [stem], slotId: 'reading.b', family: 'reading' }), [], stem)
})

test('links of a notice, given words of a continuation, web addresses, blanks and answer pages keep theirs', () => {
  deepStrictEqual(stray('Click [here] to register.', { slotId: 'reading.a', family: 'reading' }), [])
  deepStrictEqual(stray('Visit [www.example.org] today.', { slotId: 'reading.c', family: 'reading' }), [])
  deepStrictEqual(stray('His [dog] ran.', { slotId: 'writing.continuation', family: 'continuation-writing' }), [])
  deepStrictEqual(stray('It was [  41  ] again.'), [])
  deepStrictEqual(stray(LINE, { documentId: 'answer-source-1' }), [])
  deepStrictEqual(stray(LINE, { marks: ['bold'] }), [])
  // Words printed in a stem only, not in a passage.
  const { materialization, confirmation } = sources()
  materialization.groups[0].blocks = []
  deepStrictEqual(strayUnderlines(materialization, confirmation), [])
})

test('a label of a notice underlined once, bare elsewhere, is a slip of the printed paper; links stay', () => {
  const notice = (lines, stems = []) => {
    const items = lines.map((line, index) => line.includes('[') ? drawn(`i${index}`, line, ['bold', 'underline']) : { itemId: `i${index}`, text: line })
    return { confirmation: { documents: [{ documentId: 'question-source-1', pages: [{ orderedItems: items }] }] },
      materialization: { groups: [{ slotId: 'reading.a', family: 'reading', blocks: items.map(({ text }) => ({ content: [{ kind: 'text', text }] })),
        questions: stems.map(stem => ({ canonicalNumber: 21, stem })) }] } }
  }
  const found = (...args) => { const { materialization, confirmation } = notice(...args); return strayUnderlines(materialization, confirmation) }
  const slip = ['Open: 11:00 am to 4:00 pm', '[Open:] 10:00 am to 5:00 pm', 'Open: 9:00 am to 1:00 pm']
  deepStrictEqual(found(slip), [{ itemId: 'i1', text: 'Open:' }])
  deepStrictEqual(found(['Open: 11:00 am', '[Open]: 10:00 am', 'Open: 9:00 am']), [{ itemId: 'i1', text: 'Open' }])
  const planned = planStrayUnderline(notice(slip), finding({ text: 'Open:' }))
  deepStrictEqual(planned.confirmation.documents[0].pages[0].orderedItems[1].sourceEmphasis, [{ start: 0, end: 5, marks: ['bold'] }])
  // The paper underlines every such label, or only this one line has it: nothing says it slipped.
  deepStrictEqual(found(['[Open:] 11:00 am', '[Open:] 10:00 am']), [])
  deepStrictEqual(found(['[Open:] 11:00 am', '[Open:] 10:00 am', 'Open: 9:00 am', 'Open: 8:00 am']), [])
  deepStrictEqual(found(['[Tickets]: book online', 'Tickets: $5']), [])
  deepStrictEqual(found(['Tel: 01405', '[Open:] 10:00 am']), [])
  // A link after a label, or a link that is the whole line, is a link.
  deepStrictEqual(found(['Website: none', 'Website: [Plan your visit]', '[Accessibility]', 'Accessibility']), [])
  deepStrictEqual(found(slip, ['What does the underlined word “Open” mean?']), [])
})

test('the import stops on it and the walk knows where it goes', () => {
  const issues = dataQaIssues({ groups: [] }, { words: new Set(), isKnown: () => true, underlines: [{ itemId: 'i1', text: 'accepting yourself' }] })
  deepStrictEqual(issues.map(({ ruleId, level, excerpt }) => [ruleId, level, excerpt]), [[STRAY_UNDERLINE_RULE, 'fail', 'accepting yourself']])
  equal(routeOf(STRAY_UNDERLINE_RULE).route, 'source-check')
})

test('only that line comes off; the words and other marks stay', () => {
  const both = sources(LINE, { marks: ['bold', 'underline'] })
  const planned = planStrayUnderline(both, finding())
  deepStrictEqual(planned.confirmation.documents[0].pages[0].orderedItems[0].sourceEmphasis, [{ start: 29, end: 47, marks: ['bold'] }])
  equal(both.confirmation.documents[0].pages[0].orderedItems[0].sourceEmphasis[0].marks.length, 2)
  const [item] = planStrayUnderline(sources(), finding()).confirmation.documents[0].pages[0].orderedItems
  deepStrictEqual(item, { itemId: 'i1', text: 'Self-acceptance is all about accepting yourself as you are.' })
})

test('what cannot be told, or is asked about, is refused', () => {
  const refused = (detail, given = sources()) => planStrayUnderline(given, finding(detail)).reason
  match(refused({ reason: 'link' }), /中文 reason/u)
  match(refused({ itemId: 'i9' }), /没有这一行/u)
  match(refused({ text: 'accepting' }), /没有画着/u)
  match(refused({}, sources(LINE, { stems: ['What does “accepting yourself” mean?'] })), /第 24 题考这处画线/u)
  const twice = sources()
  twice.confirmation.documents[0].pages[0].orderedItems[0].sourceEmphasis.push({ start: 29, end: 47, marks: ['underline'] })
  match(refused({}, twice), /几处一样/u)
  const elsewhere = sources()
  elsewhere.materialization.groups[0].blocks = []
  match(refused({}, elsewhere), /不在文章里/u)
})

test('a line the check leaves alone cannot be taken off either', () => {
  for (const [line, options, reason] of [
    ['Click [here] to register.', { slotId: 'reading.a', family: 'reading' }, /链接/u],
    ['Visit [www.example.org] today.', { slotId: 'reading.c', family: 'reading' }, /链接/u],
    ['His [dog] ran.', { slotId: 'writing.continuation', family: 'continuation-writing' }, /写作题/u],
    [LINE, { documentId: 'answer-source-1' }, /答案或解析/u],
  ]) {
    const text = line.slice(line.indexOf('[') + 1, line.indexOf(']'))
    match(planStrayUnderline(sources(line, options), finding({ text })).reason, reason)
  }
})

test('the repair rewrites the confirmation and rebinds what stands on it', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'eqb-underline-'))
  try {
    mkdirSync(path.join(directory, 'materialization'))
    const at = file => path.join(directory, file)
    const read = file => JSON.parse(readFileSync(at(file), 'utf8'))
    const [materializationFile, confirmationFile] = ['materialization/nck1-source-materialization-v1.json', 'materialization/nck1-ocr-source-confirmation-v1.json']
    const { materialization, confirmation } = sources()
    for (const [file, value] of [[materializationFile, materialization], [confirmationFile, confirmation], ['spelling-review-v1.json', { targets: [] }],
      ['writing-givens-review-v1.json', { groups: ['kept'], materializationSha256: 'old' }]]) writeFileSync(at(file), JSON.stringify(value))
    const fixed = [], skipped = []
    const plan = classifyFindings({ findings: [finding()] })
    const [cut] = cutUnderlines({ bundle: directory, plan, fixed, skipped })
    deepStrictEqual([fixed, skipped, cut.targets], [['k'], [], ['i1']])
    equal(read(confirmationFile).documents[0].pages[0].orderedItems[0].sourceEmphasis, undefined)
    deepStrictEqual(read(materializationFile).groups, materialization.groups)
    deepStrictEqual(read('writing-givens-review-v1.json'), { groups: ['kept'], materializationSha256: sha256(readFileSync(at(materializationFile))) })
    // Option labels measured on the same printed page were judged with the line there: a person looks again.
    writeFileSync(at(confirmationFile), JSON.stringify(confirmation))
    writeFileSync(at(materializationFile), JSON.stringify({ ...materialization, inImageOptionLabels: [{ schemaVersion: IN_IMAGE_OPTION_LABELS_VERSION_V2, groupId: 'g', parentSource: { documentId: 'question-source-1' } }] }))
    cutUnderlines({ bundle: directory, plan, fixed, skipped })
    match(skipped.pop().reason, /选项图所在那一页/u)
    writeFileSync(at(materializationFile), JSON.stringify(materialization))
    // A file that names the old confirmation is not rebound here: nothing is written.
    writeFileSync(at(confirmationFile), JSON.stringify(confirmation))
    writeFileSync(at('other.json'), JSON.stringify({ confirmationSha256: sha256(readFileSync(at(confirmationFile))) }))
    cutUnderlines({ bundle: directory, plan, fixed, skipped })
    match(skipped[0].reason, /交人工/u)
    rmSync(at(confirmationFile))
    cutUnderlines({ bundle: directory, plan, fixed, skipped })
    match(skipped[1].reason, /没有封存 OCR 确认稿/u)
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
