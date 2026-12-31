import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { buildSourceReferences } from './ocr-proofread.mjs'
import { ESSAY_ABSENCES_FILE, assertEssaysAccountedFor, missingEssays, readEssayAbsences } from './lib-essay-absence.mjs'
import { writePendingDeclarations } from './pending-declarations.mjs'

function paper(texts) {
  const observations = texts.map((_, index) => ({ observationId: `o${index}`, region: { x: 0.1, y: 0.05 + index * 0.03, width: 0.8, height: 0.02 } }))
  return { materialization: { paperId: 'paper-fixture', documents: [{ documentId: 'answers', role: 'official_answers', mediaType: 'application/pdf', sha256: 'a', pageCount: 1 }],
    groups: [{ groupId: 'g', writingTask: { taskType: 'application' } }] },
  evidence: { documents: [{ documentId: 'answers', pages: [{ page: 1, observations }] }] },
  confirmation: { documents: [{ documentId: 'answers', pages: [{ page: 1, visualClassifications: [],
    orderedItems: texts.map((text, index) => ({ itemId: `i${index}`, text, observationIds: [`o${index}`] })) }] }] } }
}
function capture(texts, declared = []) {
  const { materialization, evidence, confirmation } = paper(texts)
  return missingEssays(buildSourceReferences(materialization, evidence, confirmation, {
    writingRoleDeclarations: declared.map(([itemId, role]) => ({ itemId, page: 1, quote: texts[itemId.slice(1)], role, taskType: 'application', reason: '原页' })) }), confirmation, materialization)
}

const ESSAY = ['第四部分 写作', '第一节', '【参考范文】', 'Dear Sam,', 'I am glad.', 'Yours,', 'Li Hua']

test('a captured essay and an answer book that says 略 pass; a silent gap stops', () => {
  assert.deepEqual(capture(ESSAY), [])
  assert.deepEqual(capture(['第四部分 写作', '第一节 应用文', '参考范文（略）']), [])
  assert.deepEqual(capture(['第四部分 写作', '第一节', '略']), [])
  assert.deepEqual(capture(['第四部分 写作', '第一节 应用文写作（范文略）']), [])
  const [gap] = capture(['第一部分 听力', '1. A 2. B'])
  assert.equal(gap.reason, null)
  assert.throws(() => assertEssaysAccountedFor([gap], []), /应用文没有收到范文：没找到范文标题.*source-reference-absences\.json/u)
  assert.doesNotThrow(() => assertEssaysAccountedFor([gap], [{ taskType: 'application', reason: '答案册只有客观题' }]))
  assert.throws(() => assertEssaysAccountedFor([gap], [{ taskType: 'continuation', reason: '另一题' }]))
})

test('the stop names the line and the page that made the capture give up, and declaring that line brings the essay back', () => {
  for (const [texts, itemId, role] of [[[...ESSAY, '【得分关键】', 'abc'], 'i7', 'commentary'], [[...ESSAY, '英语听力原文', '第一段'], 'i7', 'not-writing']]) {
    const [gap] = capture(texts)
    assert.deepEqual([gap.itemId, gap.page, gap.text], [itemId, 1, texts[7]])
    assert.throws(() => assertEssaysAccountedFor([gap], []), new RegExp(`答案册第 1 页「${texts[7]}」这一行认不出`, 'u'))
    assert.deepEqual(capture(texts, [[itemId, role]]), [])
  }
})

const LONG = Array.from({ length: 5 }, (_, index) => `He ran home fast and told his mother about the match number ${'one two three four five'.split(' ')[index]}.`)

test('「略」 under a rubric heading, or beside running English nobody captured, does not pass', () => {
  assert.equal(capture(['第四部分 写作', '第一节', '【参考范文】', '评分标准', '略']).length, 1)
  // Nothing says why these were not captured (three published papers); the text itself has to.
  const silent = (texts, tasks = ['application']) => { const { materialization, confirmation } = paper(texts)
    return missingEssays({ groups: tasks.map(taskType => ({ taskType, essays: { entries: [] } })), review: [] }, confirmation, materialization) }
  const [gap] = silent(['第四部分 写作', '第一节 应用文（范文略）', ...LONG])
  assert.equal(gap.text, LONG[0])
  assert.throws(() => assertEssaysAccountedFor([gap], []), /答案册第 1 页「He ran home fast.*」起有成段英文，没收成范文/u)
  // A listening script after the writing part is not an essay.
  assert.deepEqual(silent(['第四部分 写作', '第一节 应用文（范文略）', '听力原文', ...LONG]), [])
  // 「略」 speaks for the section it stands in, and for both only right under the part's heading.
  const both = ['application', 'continuation']
  assert.deepEqual(silent(['第四部分 写作', '略'], both), [])
  assert.deepEqual(silent(['第四部分 写作', '第一节 应用文', '参考范文：略', '第二节 读后续写', '参考范文：'], both).map(({ taskType }) => taskType), ['continuation'])
  assert.deepEqual(silent(['第一部分 听力', '第一节 应用文', '参考范文：略', '第二节 读后续写', '评分标准：', ...LONG], both).map(({ taskType, text }) => [taskType, text]), [['continuation', LONG[0]]])
  assert.equal(silent(['第一部分 听力', '听力原文', '略', '第四部分 写作', '第一节 应用文', '参考范文：']).length, 1)
})

test('a line outside every writing section can be declared not-writing', () => {
  assert.deepEqual(capture(['第一部分 阅读', '课程表', ...ESSAY], [['i1', 'not-writing']]), [])
  assert.throws(() => capture(['第一部分 阅读', '课程表', ...ESSAY], [['i1', 'commentary']]), /has no active/u)
})

test('the written reasons are read strictly', () => {
  const work = mkdtempSync(path.join(os.tmpdir(), 'essay-absence-'))
  try {
    assert.deepEqual(readEssayAbsences(work), [])
    const write = value => writeFileSync(path.join(work, ESSAY_ABSENCES_FILE), JSON.stringify(value))
    write({ entries: [{ taskType: 'application', reason: '第 3 页到写作为止' }] })
    assert.equal(readEssayAbsences(work).length, 1)
    for (const entry of [{ taskType: 'application', reason: ' ' }, { taskType: 'essay', reason: 'x' }]) { write({ entries: [entry] }); assert.throws(() => readEssayAbsences(work)) }
  } finally { rmSync(work, { recursive: true, force: true }) }
})

test('the pending list names the same line, until a reason is written', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'essay-pending-'))
  try {
    const { materialization, evidence, confirmation } = paper([...ESSAY, '【得分关键】', 'abc'])
    mkdirSync(path.join(dir, 'materialization'))
    for (const [name, value] of [['materialization/nck1-ocr-source-evidence-v1.json', evidence], ['materialization/nck1-ocr-source-confirmation-v1.json', confirmation],
      ['universal-source-manifest.json', { documents: [{ documentId: 'answers', path: 'answers.pdf' }] }], ['answers.pdf', {}]]) writeFileSync(path.join(dir, name), JSON.stringify(value))
    const list = async () => readFileSync(await writePendingDeclarations({ work: dir, paperDir: dir, paperId: 'paper-fixture' }, materialization, []), 'utf8')
    assert.match(await list(), /写作角色[\s\S]*【得分关键】[\s\S]*Unresolved writing reference title: i7/u)
    writeFileSync(path.join(dir, ESSAY_ABSENCES_FILE), JSON.stringify({ entries: [{ taskType: 'application', reason: '原页没印' }] }))
    assert.doesNotMatch(await list(), /写作角色/u)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
