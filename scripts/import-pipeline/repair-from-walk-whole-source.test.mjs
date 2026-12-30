// The whole repair (repair-from-walk-whole.test.mjs) on papers whose lines were captured wrong, or whose answer pages hold no essay.
import { deepStrictEqual, equal, match, ok } from 'node:assert/strict'
import test, { after as afterAll } from 'node:test'
import { answerPages, capturePaper } from '../../test-fixtures/paper-import/repair-whole-v1/fixture.mjs'
import { KINDS, workshop } from '../../test-fixtures/paper-import/repair-whole-v1/run.mjs'

const shop = workshop()
const reason = '对照原卷改', ownerRef = '合成依据'
const WORD = { ruleId: 'X1.reviewed-text-edit', detail: { context: 'one small promise', edits: [{ before: 'small', after: 'smart' }], reason, ownerRef } }
afterAll(() => shop.close())

test('a paper without lectures: a table stored as lines, a line of the directions and a line in the wrong place', async () => {
  const plain = await shop.seal('plain', capturePaper(), { lectures: false })
  const table = await shop.repair(plain, [{ ruleId: 'V3.table-text', detail: { blockIds: ['Season Birds', 'Spring Geese', 'Autumn Swans'].map(plain.blockId), reason,
    rows: [{ header: true, cells: ['Season', 'Birds'] }, { cells: ['Spring', 'Geese'] }, { cells: ['Autumn', 'Swans'] }] } }])
  match(JSON.stringify(table.after.materialization.groups[2].blocks), /"Spring".*"Geese".*"Autumn".*"Swans"/u)
  ok(!table.after.texts(2).includes('Season Birds'))
  const { result, after } = await shop.repair(plain, [
    { ruleId: 'O4.stray-text', detail: { jsonPointer: '/groups/3/blocks/0/content/0/text', edge: 'start', remove: '最佳选项。', reason } },
    { ruleId: 'O7.misplaced-line', detail: { blockId: plain.blockId('so villages can afford it.'), afterBlockId: plain.blockId('The tool costs very little,'), reason } }])
  equal(result.fixed.length, 2, JSON.stringify(result.skipped))
  const lines = after.texts(3)
  ok(lines[0].startsWith('Scientists tested'), lines[0])
  equal(lines.indexOf('so villages can afford it.'), lines.indexOf('The tool costs very little,') + 1)
})

test('a Chinese line is corrected, a later round moves lines around it, and an earlier correction gives way to a new one (BUB-597)', async () => {
  const sealed = await shop.seal('chinese', capturePaper(), { lectures: false })
  const at = sealed.materialization.groups[7].blocks.findIndex(block => sealed.textOf(block) === '内容包括：')
  const chinese = { ruleId: 'X1.reviewed-text-edit', detail: { jsonPointer: `/groups/7/blocks/${at}/content/0/text`, context: '内容包括：', edits: [{ before: '包括', after: '包含' }], reason, ownerRef } }
  const first = await shop.repair(sealed, [chinese, WORD])
  equal(first.result.fixed.length, 2, JSON.stringify(first.result.skipped))
  ok(first.after.texts(7).includes('内容包含：'))
  const again = await shop.seal('chinese-again', first.bundle, { lectures: false })
  const replaced = { ruleId: WORD.ruleId, detail: { ...WORD.detail, edits: [{ before: 'small', after: 'clever' }] } }
  const refused = await shop.repair(again, [replaced])
  match(JSON.stringify(refused.result.skipped), /这一处已有更正/u)
  const second = await shop.repair(again, [{ ...replaced, detail: { ...replaced.detail, replaces: true } }])
  match(second.after.texts(0)[0], /one clever promise/u)
  const third = await shop.repair(again, [{ ruleId: 'O7.misplaced-line', detail: { blockId: again.blockId('so villages can afford it.'), afterBlockId: again.blockId('The tool costs very little,'), reason } }])
  equal(third.result.fixed.length, 1, JSON.stringify(third.result.skipped))
  ok(third.after.texts(7).includes('内容包含：'))
  match(third.after.texts(0)[0], /one smart promise/u)
})

test('an essay stored under the other writing task is replaced by the one the paper prints', async () => {
  const double = await shop.seal('double', capturePaper({ misplacedEssay: true }), { lectures: false })
  const [first, last] = ['Paragraph one starter. The teacher soon found its owner.', 'Paragraph two starter. They became good friends.']
  const { after } = await shop.repair(double, [{ ruleId: 'O5.misplaced-essay', detail: { jsonPointer: '/groups/8/writingTask/officialModelAnswer',
    firstItemId: double.itemId(first), lastItemId: double.itemId(last), reason, ownerRef } }])
  deepStrictEqual([double, after].map(({ materialization }) => materialization.groups[8].writingTask.officialModelAnswer.includes('found its owner')), [false, true])
  match(after.materialization.groups[7].writingTask.officialModelAnswer, /^Dear Chris/u)
})

test('a paper whose answer pages hold no essay keeps the second reader’s word for it', async () => {
  const absent = await shop.seal('absent', capturePaper({ answers: answerPages({ essays: false }) }), { essaysAbsent: true })
  const { after } = await shop.repair(absent, [WORD])
  const review = ({ read }) => read('source-references-v1.json').wholeDocumentWritingAbsence.review
  const { reviewedSubjectDigest: was, ...old } = review(absent), { reviewedSubjectDigest: is, ...kept } = review(after)
  deepStrictEqual(kept, old)
  ok(is !== was, '复核要改绑到返修后的卷')
})

test('a paper whose list of references names no producer gets one with its new PDFs', async () => {
  const old = await shop.seal('old', capturePaper(), { lectures: false, oldReferences: true })
  const { changed, after } = await shop.repair(old, [{ ruleId: 'A1.grammar-answer-capitalized-mid-sentence', detail: { questionNo: 60, suggested: 'path' } }])
  deepStrictEqual([old, after].map(({ read }) => read('source-references-v1.json').producerVersion), [undefined, 'ocr-source-references-producer-v17'])
  ok(changed.includes('source-references-v1.json'))
})

test('every kind of repair listed for this file has run here', () => deepStrictEqual([...shop.seen].sort(), KINDS.source))
