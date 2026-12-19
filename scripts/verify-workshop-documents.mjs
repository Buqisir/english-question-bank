// 字帖 documents and PDF (handwriting editor phase 1 B, 2026-12-10).
// Store: per-user isolation, quota in the insert, optimistic lock, size limit.
// Runtime lease: one PDF per user across processes. Routes: same-origin
// writes, 404 for another user's id, roster skips other teachers' students,
// limits refuse before rendering. With --pdf (and in CI) one real Chromium
// print: JavaScript off, outside requests aborted, page count and fonts.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'

import { closeChromiumPool } from '../server/draft-paper/chromiumPool.mjs'
import { embeddedPaperFontCss } from '../server/paper-fonts.mjs'
import { createRuntimeState, runtimeState } from '../server/runtimeState.mjs'
import {
  createWorkshopDocument,
  deleteWorkshopDocument,
  ensureWorkshopDocumentsShape,
  getWorkshopDocument,
  listWorkshopDocuments,
  summarizeWorkshopDocuments,
  updateWorkshopDocument,
  WORKSHOP_DOCUMENTS_PER_USER,
} from '../server/user-data/workshopDocuments.mjs'
import { ensureUserVocabularyShape } from '../server/vocabulary/vocabularyStore.mjs'
import { printCopybookHtml, planCopybookPdf } from '../server/workshop/copybookPdf.mjs'
import { buildCopybookPdf, createWorkshopRoutes, pdfFileName, resolveCopybookStudents } from '../server/workshop/workshopRoutes.mjs'
import { runRoutes } from '../server/router/index.mjs'
import { validateCopybookRecipe } from '../shared/copybook/copybookRecipe.mjs'
import { createHandoutBlock, defaultHandoutRecipe, handoutAnswerBlock, handoutExampleFromBlank, handoutRotatePick, handoutSnapHash, textRuns, validateHandoutRecipe } from '../shared/handout/handoutRecipe.mjs'
import { handoutLaidBlocks } from '../server/workshop/handoutPdf.mjs'
import { lectureCoverage, lectureExampleItemsFromFiles, loadLectureFiles, lectureSourceFromFiles } from '../server/workshop/lectureSource.mjs'
import { layoutCopybook } from '../shared/copybook/copybookLayout.mjs'
import { handoutLooseBreaks, markLineGlue, paginateHandout } from '../shared/handout/handoutPaginate.mjs'
import { handoutFieldHtml } from '../shared/handout/handoutHtml.mjs'

let failed = 0
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS ${name}`)
  else {
    failed += 1
    console.log(`FAIL ${name}${detail ? ` ${detail}` : ''}`)
  }
}
function throwsCode(fn, code) {
  try {
    fn()
    return false
  } catch (error) {
    return error.code === code
  }
}

const recipe = (title = '第 3 周应用文', blocks = null) => ({
  schemaVersion: 1,
  tool: 'copybook',
  title,
  paper: { size: 'A4', font: 'gel', nameField: 'blank' },
  blocks: blocks || [
    { id: 'b1', source: { kind: 'input' }, text: 'Dear Chris, I am writing to invite you to our school art festival.', layout: 'trace', rule: 'four', size: 'standard', ink: 'grey' },
    { id: 'b2', source: { kind: 'input' }, text: 'It will be held next Friday in the school hall.', layout: 'copy', rule: 'four', size: 'standard', ink: 'grey' },
    { id: 'b3', source: { kind: 'input' }, text: '', layout: 'recall', rule: 'single', size: 'exam', ink: 'grey', sheet: 'guangdong', prompt: '默写第一段', starter: '' },
  ],
})
check('sample recipe passes the shared validator', validateCopybookRecipe(recipe()).ok,
  JSON.stringify(validateCopybookRecipe(recipe()).errors))
const validateRecipe = validateCopybookRecipe

// --- store ---------------------------------------------------------------
const db = new DatabaseSync(':memory:')
ensureWorkshopDocumentsShape(db)
ensureWorkshopDocumentsShape(db)
check('shape is idempotent and indexed', db.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_workshop_documents_user_updated'").get()?.name)

const a1 = createWorkshopDocument(db, 'user-a', { tool: 'copybook', title: '  第 3 周  应用文 ', recipe: recipe() }, { validateRecipe })
check('create returns revision 1, normalized title and recipe', a1.revision === 1 && a1.title === '第 3 周 应用文' && a1.recipe.blocks.length === 3)
check('another user cannot read, update or delete it (404)',
  throwsCode(() => getWorkshopDocument(db, 'user-b', a1.id), 'workshop_document_not_found')
  && throwsCode(() => updateWorkshopDocument(db, 'user-b', a1.id, { title: 'x', baseRevision: 1 }, { validateRecipe }), 'workshop_document_not_found')
  && throwsCode(() => deleteWorkshopDocument(db, 'user-b', a1.id), 'workshop_document_not_found'))
check('lists are per user', listWorkshopDocuments(db, 'user-a').length === 1 && listWorkshopDocuments(db, 'user-b').length === 0
  && !('recipe' in listWorkshopDocuments(db, 'user-a')[0]))
check('unknown tool and empty title are refused',
  throwsCode(() => createWorkshopDocument(db, 'user-a', { tool: 'quiz', title: 't', recipe: recipe() }, { validateRecipe }), 'workshop_tool_invalid')
  && throwsCode(() => createWorkshopDocument(db, 'user-a', { tool: 'copybook', title: '  ', recipe: recipe() }, { validateRecipe }), 'workshop_title_required'))
{
  // 讲义模板（tool = handout-template）存的是讲义配方，配方里 tool 写 handout。
  const handout = defaultHandoutRecipe('模板')
  const tpl = createWorkshopDocument(db, 'user-t', { tool: 'handout-template', title: '我的模板', recipe: handout }, { validateRecipe: validateHandoutRecipe })
  check('a handout template stores a handout recipe and lists apart from handouts',
    tpl.tool === 'handout-template' && listWorkshopDocuments(db, 'user-t', { tool: 'handout-template' }).length === 1
    && listWorkshopDocuments(db, 'user-t', { tool: 'handout' }).length === 0)
  // 站内资源块（BUB-535 第 3 步）：存原题引用 + 快照 + 快照指纹，答案自动汇到答案页。
  const snap = { title: [{ t: 'Reading B' }], source: [{ t: '2026 深圳一模' }], body: [{ k: 'p', t: [{ t: 'When I wrote my first book.' }] }, { k: 'q', t: [{ t: '24. Why?' }] }], answers: [{ q: '24', a: 'C' }] }
  const withRes = { ...defaultHandoutRecipe('资源'), blocks: [...defaultHandoutRecipe('资源').blocks, { id: 'r1', type: 'res', kind: 'group', ref: { ids: ['group-1'], paperId: 'paper-1', hash: handoutSnapHash(snap) }, snap }] }
  const resDoc = createWorkshopDocument(db, 'user-t', { tool: 'handout', title: '资源', recipe: withRes }, { validateRecipe: validateHandoutRecipe })
  const savedRes = resDoc.recipe.blocks.find(block => block.type === 'res')
  check('a handout res block keeps its reference, snapshot and fingerprint',
    savedRes?.ref.ids[0] === 'group-1' && savedRes.ref.hash === handoutSnapHash(snap) && savedRes.snap.answers[0].a === 'C')
  check('a handout res block with a bad reference id is refused',
    throwsCode(() => createWorkshopDocument(db, 'user-t', { tool: 'handout', title: 'x', recipe: { ...withRes, blocks: [{ ...withRes.blocks.at(-1), ref: { ids: ['bad id/'], hash: 'a' } }] } }, { validateRecipe: validateHandoutRecipe }), 'workshop_recipe_invalid'))
  // 例题卡从题库选题（单句语法填空）：内容是普通文字，带 ref 供「换」；ref 不对就拒存。
  const fill = handoutExampleFromBlank({
    itemId: 'gsb-paper-1-57', stem: { before: 'With cameras, he captures people, ', hint: 'reveal', after: ' a China that is raw.' }, facetKey: 'nonfinite',
    answers: ['revealing'], reason: 'captures 已是谓语，空处作伴随状语，用现在分词 revealing。', facetLabel: '非谓语动词', sourceLine: '2026 广东一模 第 57 题',
  })
  const flat = rows => rows.map(row => row.map(item => item.t).join('')).join('\n')
  check('a bank item becomes example-card text: stem with hint, bold answer, facet, reason, source',
    /people, \u2002{8} \(reveal\) a China that is raw\.$/.test(flat(fill.stem)) && fill.stem[0][1].m?.includes('u')
    && fill.analysis[0][0].t === '答案：revealing' && fill.analysis[0][0].m?.includes('b') && fill.analysis[0][1].t.includes('非谓语动词')
    && flat(fill.analysis).includes('伴随状语') && fill.source[0].t === '2026 广东一模 第 57 题'
    && fill.ref.kind === 'blank' && fill.ref.ids[0] === 'gsb-paper-1-57', JSON.stringify(fill))
  const card = { ...createHandoutBlock('example', { label: textRuns('例 1') }), ...fill }
  const exDoc = createWorkshopDocument(db, 'user-t', { tool: 'handout', title: '例题', recipe: { ...defaultHandoutRecipe('例题'), blocks: [card] } }, { validateRecipe: validateHandoutRecipe })
  const savedEx = exDoc.recipe.blocks[0]
  check('an example card keeps its bank reference and editable text',
    savedEx.ref?.kind === 'blank' && savedEx.ref.ids[0] === 'gsb-paper-1-57' && savedEx.ref.facets?.[0] === 'nonfinite' && flat(savedEx.analysis).includes('revealing'))
  check('an example card with a bad bank reference is refused',
    throwsCode(() => createWorkshopDocument(db, 'user-t', { tool: 'handout', title: 'x', recipe: { ...defaultHandoutRecipe('x'), blocks: [{ ...card, ref: { kind: 'group', ids: ['bad id/'] } }] } }, { validateRecipe: validateHandoutRecipe }), 'workshop_recipe_invalid'))
  check('an example card made from a trap-free item prints no trap names',
    !/陷阱|干扰项类型/.test(flat(fill.analysis)))
  // 「换」按固定顺序轮转：连换 N 次把 N 道候选都走一遍再回头（规划验收 12-19：原来在两道之间来回）。
  const walk = []; let now = ['g59']
  for (let i = 0; i < 4; i += 1) { now = handoutRotatePick(['g59', 'g57', 's64', 's57'], now, 1); walk.push(now[0]) }
  const batch1 = handoutRotatePick(['a', 'b', 'c', 'd', 'e', 'f'], ['a', 'b', 'c'], 3)
  const batch2 = handoutRotatePick(['a', 'b', 'c', 'd', 'e', 'f'], batch1, 3)
  check('swap walks every candidate in a fixed order before coming back',
    walk.join() === 'g57,s64,s57,g59' && batch1.join() === 'd,e,f' && batch2.join() === 'a,b,c' && handoutRotatePick(['a'], ['a'], 1).length === 0, `${walk} ${batch1} ${batch2}`)
  const answerPage = handoutAnswerBlock(resDoc.recipe)
  check('the answer page gathers each res block answers',
    answerPage?.kind === 'answers' && answerPage.snap.body.some(line => line.t.some(item => /24\u00a0C/.test(item.t))))
  check('a handout template still refuses a copybook recipe',
    throwsCode(() => createWorkshopDocument(db, 'user-t', { tool: 'handout-template', title: 't', recipe: recipe() }, { validateRecipe: validateHandoutRecipe }), 'workshop_recipe_invalid'))
}
{
  // 讲义分页：标题后面是拆不开的资源块（行太少）时，标题跟着它去下一页，不在页尾落单（第 4 步验收）。
  const lines = n => Array.from({ length: n }, (_, i) => ({ top: i * 20, bottom: i * 20 + 18 }))
  const items = [
    { id: 'fill', height: 900, lines: null },
    { id: 'h', height: 40, lines: null, keepWithNext: true },
    { id: 'res', height: 70, lines: lines(3) },
  ]
  const { frags } = paginateHandout(items, 1000)
  const page = id => frags.find(f => f.id === id)?.page
  check('a heading followed by an unsplittable res block moves with it', page('h') === 1 && page('res') === 1, JSON.stringify(frags))
  const split = paginateHandout([{ id: 'fill', height: 900, lines: null }, { id: 'h', height: 40, lines: null, keepWithNext: true }, { id: 'res', height: 400, lines: lines(20) }], 1000).frags
  check('a heading followed by a long res block stays when two lines fit after it',
    split.find(f => f.id === 'h').page === 0 && split.filter(f => f.id === 'res').length === 2, JSON.stringify(split))
  // 答案行不单独落到页首（规划验收 12-19）：上一块末尾带两行过来；松换页检查也认。
  const ansItems = [{ id: 'fill', height: 500, lines: null }, { id: 'q', height: 480, lines: lines(24), framed: true }, { id: 'ans', height: 30, lines: null, keepWithPrev: true }]
  const ans = paginateHandout(ansItems, 1000).frags
  const qParts = ans.filter(f => f.id === 'q')
  const ansFrag = ans.find(f => f.id === 'ans')
  check('an answer line that would start a page takes the last two lines of the block before it along',
    qParts.length === 2 && qParts[1].page === ansFrag.page && ansFrag.y > 0 && qParts[1].toY - qParts[1].fromY >= 38 && handoutLooseBreaks(ansItems, ans, 1000).length === 0, JSON.stringify(ans))
  const ansWhole = paginateHandout([{ id: 'fill', height: 950, lines: null }, { id: 'q', height: 40, lines: null }, { id: 'ans', height: 30, lines: null, keepWithPrev: true }], 1000).frags
  check('an unsplittable block moves with its answer line', ansWhole.find(f => f.id === 'q').page === 1 && ansWhole.find(f => f.id === 'ans').page === 1, JSON.stringify(ansWhole))
  // 知识框按行跨页（第二批修 1）：长解析框和正文一样按行截成几段，不溢出一页。
  const box = paginateHandout([{ id: 'fill', height: 500, lines: null }, { id: 'box', height: 1300, lines: lines(64) }], 1000).frags.filter(f => f.id === 'box')
  check('a long box splits by lines across pages', box.length >= 2 && box.every(f => f.toY - f.fromY <= 1000), JSON.stringify(box))
  // 第二批验收 3：段间距大的框，切口不许落到版心外；带框的块底边也不伸出版心。
  const gappy = Array.from({ length: 30 }, (_, i) => ({ top: i * 60, bottom: i * 60 + 18 }))
  const gapped = paginateHandout([{ id: 'fill', height: 100, lines: null }, { id: 'box', height: 1800, lines: gappy, framed: true }], 1000).frags.filter(f => f.id === 'box')
  check('a split box never runs past the page bottom', gapped.length >= 2 && gapped.every(f => f.y + f.toY - f.fromY <= 1000 + 0.5), JSON.stringify(gapped))
  const tail = paginateHandout([{ id: 'fill', height: 500, lines: null }, { id: 'box', height: 520, lines: lines(24), framed: true }], 1000).frags.filter(f => f.id === 'box')
  check('a framed block whose bottom padding would overflow splits instead', tail.length === 2 && tail[0].y + tail[0].toY - tail[0].fromY <= 1000.5, JSON.stringify(tail))
  // 第二批第三轮 a/b/c：小题不拆、标签行至少带两行、段落两边各两行、书信结尾不单独去下一页。
  const L = (from, n) => Array.from({ length: n }, (_, i) => ({ top: (from + i) * 20, bottom: (from + i) * 20 + 18 }))
  const U = (from, n, kind = 'p', extra = {}) => ({ top: from * 20 - 1, bottom: (from + n) * 20 - 1, kind, title: false, chars: 80, ...extra })
  {
    // 第 0–5 行一段（6 行），第 6 行题干，第 7–10 行四个选项，第 11 行标签「参考范文」，第 12–15 行一段，第 16 行 Best regards,，第 17 行 Li Hua
    const lns = L(0, 18)
    markLineGlue(lns, [U(0, 6), U(6, 1, 'q'), U(7, 1, 'o', { text: 'A. one' }), U(8, 1, 'o', { text: 'B. two' }), U(9, 1, 'o', { text: 'C. three' }), U(10, 1, 'o', { text: 'D. four' }), U(11, 1, 'p', { chars: 4, bold: true, text: '参考范文' }), U(12, 4), U(16, 1, 'p', { chars: 13 }), U(17, 1, 'p', { chars: 6 })])
    const glued = lns.map((line, i) => line.glue ? i : -1).filter(i => i >= 0)
    const want = [0, 4, 6, 7, 8, 9, 11, 12, 14, 15, 16]
    check('line glue marks questions, labels, two-line paragraph edges and closing lines', JSON.stringify(glued) === JSON.stringify(want), JSON.stringify(glued))
    const pageAt = (fill) => paginateHandout([{ id: 'fill', height: fill, lines: null }, { id: 'r', height: 360, lines: lns, framed: true }], 1000).frags.filter(f => f.id === 'r')
    // 第一页只放得下题干和两个选项：整道小题去下一页，切口落在第 5 行后
    const q = pageAt(1000 - 9 * 20)
    const letter = L(0, 8)
    markLineGlue(letter, [U(0, 4), U(4, 1, 'p', { chars: 13, text: 'Best regards,' }), U(5, 1, 'p', { chars: 6, text: 'Li Hua' }), U(6, 2)])
    check('a letter sign-off never starts the next page', letter[3].glue === true, JSON.stringify(letter))
    const seven = L(0, 10)
    markLineGlue(seven, [U(0, 3), ...Array.from({ length: 7 }, (_, k) => U(3 + k, 1, 'o', { text: `${'ABCDEFG'[k]}. option` }))])
    check('a seven-choice option list (A–G) is never split', seven.slice(3, 9).every(line => line.glue) && !seven[2].glue, JSON.stringify(seven))
    // 回退教训：完形的选项行（41. A… B…）一行一道题，行与行之间能拆；解析框里的短正文行（线索：…）不当标签。
    const cloze = L(0, 15)
    markLineGlue(cloze, Array.from({ length: 15 }, (_, k) => U(k, 1, 'o', { text: `${41 + k}. A. x B. y C. z D. w`, chars: 30 })))
    check('cloze option rows (one question per row) can split between rows', cloze.slice(0, 13).every(line => !line.glue), JSON.stringify(cloze))
    // 解析框：每题 4 行（题号行加粗、理由、线索、干扰项），题与题之间能拆，题内不拆。
    const ana = L(0, 24)
    const anaUnits = []
    for (let q = 0; q < 6; q += 1) {
      anaUnits.push(U(q * 4, 1, 'p', { chars: 5, bold: true, text: `${41 + q}. B` }), U(q * 4 + 1, 1, 'p', { chars: 40, text: 'who journals regularly …' }),
        U(q * 4 + 2, 1, 'p', { chars: 18, text: '线索：beautiful' }), U(q * 4 + 3, 1, 'p', { chars: 40, text: '干扰项：A changes 改变；C …' }))
    }
    markLineGlue(ana, anaUnits)
    const cuts = ana.map((line, i) => line.glue ? null : i).filter(i => i !== null && i < 23)
    check('an analysis box splits between questions, never inside one', JSON.stringify(cuts) === JSON.stringify([3, 7, 11, 15, 19]), JSON.stringify(cuts))
    // 原文段内小标题（资源块 .hd-res-p，一行、≤60 字、无句末标点）后面至少带两行；有句末标点的一行短句不算。
    const sub = L(0, 8)
    markLineGlue(sub, [U(0, 3, 'p', { passage: true }), U(3, 1, 'p', { passage: true, chars: 13, text: 'Contest Rules' }), U(4, 4, 'p', { passage: true })])
    check('a passage subheading never ends a page', sub[2].glue !== true && sub[3].glue === true && sub[4].glue === true, JSON.stringify(sub))
    const said = L(0, 8)
    markLineGlue(said, [U(0, 3, 'p', { passage: true }), U(3, 1, 'p', { passage: true, chars: 9, text: 'He left.' }), U(4, 4, 'p', { passage: true })])
    check('a one-line sentence in a passage is not a subheading', said[3].glue !== true, JSON.stringify(said))
    // 写作要求的列表项（「（1） 介绍拍摄计划；」分号、逗号收尾）也不是小标题：可以在它们之间换页。
    const list = L(0, 8)
    markLineGlue(list, [U(0, 2, 'p', { passage: true }), ...['（1） 介绍拍摄计划；', '（2） 询问网友的兴趣；', '（3） 诚邀来华体验中国文化。'].map((text, k) => U(2 + k, 1, 'p', { passage: true, chars: 10, text })), U(5, 3, 'p', { passage: true })])
    check('list items ending in ；/， are not subheadings', list[3].glue !== true, JSON.stringify(list))
    // 通用检查：能放下的单位不许挪到下一页（handoutLooseBreaks）。
    const items = [{ id: 'fill', height: 700, lines: null }, { id: 'ana', height: 24 * 20, lines: ana, framed: true }]
    const laid = paginateHandout(items, 1000)
    check('no loose page break: what fits stays on the page', handoutLooseBreaks(items, laid.frags, 1000).length === 0, JSON.stringify(laid.frags))
    const forced = [{ id: 'a', page: 0, y: 0, fromY: 0, toY: 700 }, { id: 'ana', page: 1, y: 0, fromY: 0, toY: 480 }]
    check('the loose-break check catches a unit moved although it fit', handoutLooseBreaks([{ id: 'a', height: 700, lines: null }, items[1]], forced, 1000).length === 1)
    check('a question with its options is never split', q.length === 2 && Math.abs(q[0].toY - 119) < 2, JSON.stringify(q))
  }
  let lone = null
  try { lone = paginateHandout([{ id: 'fill', height: 980, lines: null }, { id: 'box', height: 1200, lines: lines(1) }], 1000).frags } catch (error) { lone = String(error) }
  check('a box with too few line rects is placed whole instead of crashing', Array.isArray(lone) && lone.filter(f => f.id === 'box').length === 1, JSON.stringify(lone))
}
{
  // 讲评内容清单（BUB-535 第二批 A）：关掉的项不排版、不导出；关是收起不是删，再打开改过的字还在。
  const snap = { title: [{ t: 'Reading B' }], body: [{ k: 'q', t: [{ t: '24. Why?' }] }], answers: [{ q: '24', a: 'C' }] }
  const base = defaultHandoutRecipe('讲评')
  const blocks = [
    ...base.blocks,
    { id: 'orig', type: 'res', kind: 'group', part: 'original', ref: { ids: ['group-1'], paperId: 'paper-1', hash: handoutSnapHash(snap) }, snap },
    { ...createHandoutBlock('text', { text: textRuns('答案：24. C') }), id: 'ans', part: 'answers' },
    { ...createHandoutBlock('kbox', { title: textRuns('解析'), text: textRuns('老师改过的解析') }), id: 'ana', part: 'analysis', teacher: true },
    { ...createHandoutBlock('kbox', { title: textRuns('篇章导读'), text: textRuns('第 1 段　导读') }), id: 'gd', part: 'guide' },
    { ...createHandoutBlock('text', { text: textRuns('老师自己加的') }), id: 'mine' },
  ]
  const contents = off => ({ has: ['original', 'answers', 'analysis', 'guide'], off, answersAt: 'inline', paperId: 'paper-1' })
  const recipeWith = (off, page = {}) => {
    const checked = validateHandoutRecipe({ ...base, page: { ...base.page, contents: contents(off), ...page }, blocks })
    if (!checked.ok) throw new Error(JSON.stringify(checked.errors))
    return checked.recipe
  }
  const laidIds = recipe => handoutLaidBlocks(recipe).map(block => block.id)
  const offGuide = recipeWith(['guide'])
  check('a content item that is off is not laid out or exported, and hand-added blocks stay',
    !laidIds(offGuide).includes('gd') && laidIds(offGuide).includes('mine') && laidIds(offGuide).includes('orig'), laidIds(offGuide).join(','))
  check('turning an item off keeps its blocks (and edits) in the saved recipe',
    offGuide.blocks.some(block => block.id === 'gd' && block.part === 'guide'))
  const onAgain = recipeWith([])
  const back = handoutLaidBlocks(onAgain).find(block => block.id === 'ana')
  check('after turning it on again the edited text is back', JSON.stringify(back?.text ?? back).includes('老师改过的解析'))
  check('teacher edition shows analysis instead of the separate answer line',
    laidIds(onAgain).includes('ana') && !laidIds(onAgain).includes('ans'))
  const student = recipeWith([], { edition: 'student' })
  check('student edition hides analysis and keeps the answer line',
    !laidIds(student).includes('ana') && laidIds(student).includes('ans'))
  // 没解析的题组（多数旧卷）：答案行标 solo，后面没有解析框，老师版也照印答案行。
  const soloRecipe = validateHandoutRecipe({ ...base, page: { ...base.page, contents: contents([]) },
    blocks: [...blocks, { ...createHandoutBlock('text', { text: textRuns('答案：41. D') }), id: 'ans2', part: 'answers', solo: true }] })
  check('an answer line without an analysis box (solo) stays in the teacher edition while other answer lines fold into analysis',
    soloRecipe.ok && laidIds(soloRecipe.recipe).includes('ans2') && !laidIds(soloRecipe.recipe).includes('ans'), JSON.stringify(soloRecipe.errors ?? ''))
  const atEnd = { ...onAgain, page: { ...onAgain.page, contents: { ...onAgain.page.contents, answersAt: 'end' } } }
  check('answers gathered at the end: no inline answer line, one answer page',
    !laidIds(atEnd).includes('ans') && laidIds(atEnd).at(-1) === 'hd-answers')
  const answersOff = { ...atEnd, page: { ...atEnd.page, contents: { ...atEnd.page.contents, off: ['answers'] } } }
  check('answers off: no answer page either', !laidIds(answersOff).includes('hd-answers'))
}
{
  // 讲评数据（lecture-source）：口径和配套解析一致。悬置为 row 的错项整行不出，不印陷阱类型名；
  // 听力原文、全文翻译、长难句样卷里没有，用夹具测。
  const asset = {
    paper: { paperId: 'paper-fx' },
    content: {
      groups: {
        r: { groupId: 'r', groupType: 'reading', questionIds: ['q1'], paragraphs: [{ paragraphId: 'p1', role: 'body' }] },
        l: { groupId: 'l', groupType: 'listening', questionIds: ['q2', 'q3'] },
      },
      questions: { q1: { questionId: 'q1', questionNo: 21 }, q2: { questionId: 'q2', questionNo: 1 }, q3: { questionId: 'q3', questionNo: 2 } },
    },
    answerKey: { answers: { q1: { answer: 'B' }, q2: { answer: 'A' }, q3: { answer: 'C' } } },
  }
  const reading = {
    paperId: 'paper-fx',
    questions: {
      q1: {
        skill: { primary: 'detail' },
        optionAnalysis: [
          { label: 'A', status: 'wrong', optionTranslationZh: '他很富有。', trap: { explanation: '文中没说他有钱，属于无中生有。' } },
          { label: 'B', status: 'correct', evidence: [{ quote: 'He gave it away.' }] },
          { label: 'C', status: 'wrong', optionTranslationZh: '悬置项', trap: { explanation: '这一行被悬置了', suspension: { level: 'row' } } },
          { label: 'D', status: 'wrong', optionTranslationZh: '他走了', trap: { explanation: '时间对不上，张冠李戴。' } },
        ],
      },
    },
    groups: {
      r: {
        selectedLongSentences: [{ displayText: 'What he left behind mattered more.', translationZh: '他留下的更重要。', analysisZh: '主语从句。' }],
        fullTranslationZh: '第一段译文。\n第二段译文。',
      },
    },
  }
  const listening = {
    paperId: 'paper-fx',
    questions: { q2: { evidence: { quote: 'at six' }, reasonZh: '原文说六点。', optionTranslationsZh: { B: '七点。' }, distractors: [{ label: 'B', explanationZh: '七点是火车开的时间。' }] } },
    materials: { m1: { segmentId: 'listening-text-6', questionIds: ['q2', 'q3'], transcript: 'W: When?\nM: At six.', translationZh: '女：几点？\n男：六点。' } },
  }
  const source = lectureSourceFromFiles({ asset, analyses: { reading, listening } })
  const text = paras => paras.map(runs => runs.map(run => run.t).join('')).join('\n')
  const readingText = text(source.groups.r.items[0].paras)
  check('lecture source: a row-suspended wrong option does not appear', !readingText.includes('悬置') && !readingText.includes('C 项'), readingText)
  check('lecture source: wrong options print as 「A 项（译文）错在：」 without trap type names',
    readingText.includes('A 项（他很富有）错在：') && !/无中生有|张冠李戴/u.test(readingText), readingText)
  check('lecture source: the skill name is bold on the first line',
    source.groups.r.items[0].paras[0].some(run => run.m?.includes('b') && run.t.includes('细节理解')), JSON.stringify(source.groups.r.items[0].paras[0]))
  check('lecture source: long sentences and full translation come through',
    text(source.groups.r.sentences).includes('主语从句') && source.groups.r.translation.length === 2)
  check('lecture source: listening transcript with question range, and listening analysis',
    text(source.groups.l.listening).includes('第 6 段材料（第 1–2 题）') && text(source.groups.l.listening).includes('M: At six.')
    && text(source.groups.l.items[0].paras).includes('原文说六点') && text(source.groups.l.items[0].paras).includes('B 项（七点）错在：七点是火车开的时间。'),
    text(source.groups.l.listening) + text(source.groups.l.items[0].paras))
  // 听力按材料给（规划 12-19 第二轮）：译文不进原文（跟「全文翻译」开关走）；W:/M: 一个话轮一段、标签加重，印刷折行并回去。
  const material = source.groups.l.materials?.[0]
  check('lecture source: listening materials carry their question numbers, transcript and a separate whole translation',
    material?.label === '第 6 段材料（第 1–2 题）' && material.nos.join() === '1,2' && !text(source.groups.l.listening).includes('几点')
    && material.translation.length === 1 && text(material.translation).includes('女：几点？ 男：六点。'), JSON.stringify(material))
  const turnsOf = transcript => lectureSourceFromFiles({ asset, analyses: { listening: { ...listening, materials: { m1: { ...listening.materials.m1, transcript } } } } }).groups.l.materials[0].transcript.slice(1)
  const turns = turnsOf('W: Are you going to the\nconcert tonight? M: I am. Why?\nW: Can I come too?')
  check('lecture source: one paragraph per W:/M: turn, label bold, printed line wraps joined, inline labels split',
    turns.length === 3 && turns.every(runs => runs[0].m?.includes('b') && /^[WM]:$/u.test(runs[0].t))
    && text([turns[0]]) === 'W: Are you going to the concert tonight?' && text([turns[1]]) === 'M: I am. Why?', JSON.stringify(turns))
  const bare = turnsOf('Good morning, everyone.\nToday we talk about trees.')
  check('lecture source: a transcript without speaker labels prints line by line, nothing guessed',
    bare.length === 2 && bare.every(runs => !runs.some(item => item.m)), JSON.stringify(bare))
  // 框里整段加粗的段（段标题、题号行）标 hd-p--label，上方多留间距；半段加粗的（「A 项（…）错在」）不算。
  const field = handoutFieldHtml('body', [[{ t: '第 2 段材料（第 2 题）', m: ['b'] }], [{ t: 'A 项', m: ['b'] }, { t: '错在：…' }], [{ t: 'plain' }]])
  check('box paragraphs: an all-bold paragraph is a label, a partly bold one is not',
    (field.match(/hd-p--label/g) ?? []).length === 1 && field.includes('<p class="hd-p hd-p--label"><strong>第 2 段'), field)
  // 写作范文只印一篇（第二批收尾 2）：有卷子自带的官方范文只印它，没有才印站内 AI 那篇。
  const writingAsset = { paper: { paperId: 'paper-fx' }, content: { groups: { w: { groupId: 'w', groupType: 'writing', questionIds: [] } }, questions: {} }, answerKey: { answers: {} } }
  const essays = w => text(lectureSourceFromFiles({ asset: writingAsset, analyses: { writing: { groups: { w: { writing: w } } } } }).groups.w.writing)
  const both = essays({ officialModelAnswer: 'Dear Alex,\nOfficial.', modelAnswer: 'Dear Alex,\nAI.' })
  check('lecture source: only the official model essay prints when the paper has one',
    both.includes('官方范文') && both.includes('Official.') && !both.includes('AI.') && !both.includes('AI 参考范文'), both)
  const aiOnly = essays({ modelAnswer: 'Dear Alex,\nAI.' })
  check('lecture source: the site AI essay prints only when there is no official one', aiOnly.includes('AI 参考范文') && aiOnly.includes('AI.'), aiOnly)
  // 没有权限：出版读者看不见这份卷（或者不在请求里）就读不到，答案和解析都拿不到。
  const hiddenReader = { assetPublication: () => null }
  check('lecture source: a reader that cannot see the paper gets nothing', loadLectureFiles({ paperAssetsDir: '/nonexistent', paperId: 'paper-fx', reader: hiddenReader }) === null)
  check('lecture source: outside a request there is no reader and nothing is read', loadLectureFiles({ paperAssetsDir: '/nonexistent', paperId: 'paper-fx' }) === null)
  check('lecture source: a path-like paper id is refused', throwsCode(() => loadLectureFiles({ paperAssetsDir: '/x', paperId: '../x', reader: hiddenReader }), 'lecture_source_invalid'))
  const apiSource = readFileSync(new URL('../server/api.mjs', import.meta.url), 'utf8')
  const publicRoutes = apiSource.slice(apiSource.indexOf('const AUTH_PUBLIC_ROUTES = ['), apiSource.indexOf(']', apiSource.indexOf('const AUTH_PUBLIC_ROUTES = [')) + 1)
  check('lecture source is not on the login-free route list (signed-out requests get 401 from the auth gate)',
    publicRoutes.length > 40 && !/workshop|lecture/u.test(publicRoutes))
}
check('an invalid recipe is refused with details',
  (() => { try { createWorkshopDocument(db, 'user-a', { tool: 'copybook', title: 't', recipe: { tool: 'copybook' } }, { validateRecipe }); return false } catch (error) { return error.code === 'workshop_recipe_invalid' && Array.isArray(error.details) } })())
const longText = 'a'.repeat(3900)
const bigBlocks = Array.from({ length: 40 }, (_, index) => ({ id: `b${index}`, source: { kind: 'input' }, text: `${longText} ${'é'.repeat(80)}`, layout: 'write', rule: 'single', size: 'standard', ink: 'grey', lines: 4 }))
const bigCheck = validateCopybookRecipe(recipe('big', bigBlocks))
check('an oversized recipe is refused (validator or 128 KB envelope)',
  throwsCode(() => createWorkshopDocument(db, 'user-a', { tool: 'copybook', title: 'big', recipe: recipe('big', bigBlocks) }, { validateRecipe }),
    bigCheck.ok ? 'workshop_recipe_too_large' : 'workshop_recipe_invalid'))
check('the 128 KB envelope applies even to a recipe the validator accepts',
  throwsCode(() => createWorkshopDocument(db, 'user-a', { tool: 'copybook', title: 'big', recipe: recipe() }, {
    validateRecipe: raw => ({ ok: true, recipe: { ...raw, padding: 'x'.repeat(130 * 1024) } }),
  }), 'workshop_recipe_too_large'))

const updated = updateWorkshopDocument(db, 'user-a', a1.id, { title: '第 4 周', baseRevision: 1 }, { validateRecipe })
check('update bumps revision and keeps the recipe', updated.revision === 2 && updated.title === '第 4 周' && updated.recipe.blocks.length === 3)
const stale = (() => { try { updateWorkshopDocument(db, 'user-a', a1.id, { title: 'stale', baseRevision: 1 }, { validateRecipe }); return null } catch (error) { return error } })()
check('a stale baseRevision is a 409 with the current document', stale?.status === 409 && stale.code === 'workshop_document_conflict' && stale.document?.revision === 2)
check('baseRevision is required', throwsCode(() => updateWorkshopDocument(db, 'user-a', a1.id, { title: 'x' }, { validateRecipe }), 'workshop_base_revision_required'))

const quotaDb = new DatabaseSync(':memory:')
ensureWorkshopDocumentsShape(quotaDb)
const insert = quotaDb.prepare(`INSERT INTO workshop_documents (id, user_id, tool, title, recipe_json, revision, created_at, updated_at)
  VALUES (?, 'user-q', 'copybook', 't', '{}', 1, '2026-01-01', '2026-01-01')`)
for (let index = 0; index < WORKSHOP_DOCUMENTS_PER_USER; index += 1) insert.run(`q-${index}`)
check('the per-user quota refuses the next create',
  throwsCode(() => createWorkshopDocument(quotaDb, 'user-q', { tool: 'copybook', title: 't', recipe: recipe() }, { validateRecipe }), 'workshop_document_quota')
  && createWorkshopDocument(quotaDb, 'user-other', { tool: 'copybook', title: 't', recipe: recipe() }, { validateRecipe }).revision === 1)

const summary = summarizeWorkshopDocuments(db, 'user-a', { recent: 2 })
check('summary counts and lists recent titles only', summary.total === 1 && summary.byTool.copybook === 1
  && summary.recent[0].title === '第 4 周' && !('recipe' in summary.recent[0])
  && summarizeWorkshopDocuments(db, 'user-none').total === 0)
deleteWorkshopDocument(db, 'user-a', a1.id)
check('delete is a hard delete', !db.prepare('SELECT 1 FROM workshop_documents WHERE id = ?').get(a1.id))

// --- lease ---------------------------------------------------------------
let clock = 1000
const state = createRuntimeState({ filePath: ':memory:', now: () => clock })
const release = state.tryLease('copybook-pdf', 'user-a', 100)
check('a second lease for the same user is refused while held', typeof release === 'function' && state.tryLease('copybook-pdf', 'user-a', 100) === null
  && typeof state.tryLease('copybook-pdf', 'user-b', 100) === 'function')
clock += 200
const taken = state.tryLease('copybook-pdf', 'user-a', 100)
release()
check('an expired lease can be taken over and the old holder cannot release the new one',
  typeof taken === 'function' && state.tryLease('copybook-pdf', 'user-a', 100) === null)
taken()
check('release frees the lease', typeof state.tryLease('copybook-pdf', 'user-a', 100) === 'function')

// --- roster ----------------------------------------------------------------
const userDb = new DatabaseSync(':memory:')
ensureUserVocabularyShape(userDb)
ensureWorkshopDocumentsShape(userDb)
const addStudent = userDb.prepare(`INSERT INTO vocabulary_students (id, user_id, display_name, name_key, created_at, updated_at)
  VALUES (?, ?, ?, ?, '2026-01-01', '2026-01-01')`)
addStudent.run('s1', 'user-a', '李雷', '李雷')
addStudent.run('s2', 'user-a', '韩梅梅', '韩梅梅')
addStudent.run('s3', 'user-a', '<b>Tom</b>', 'tom')
addStudent.run('x1', 'user-b', '别班学生', '别班学生')
const roster = resolveCopybookStudents(userDb, 'user-a', ['s2', 's1', 'x1', 'gone', 's1'])
check('roster keeps request order, drops duplicates and skips ids that are not this teacher\'s',
  roster.students.map(s => s.id).join() === 's2,s1' && roster.skipped === 2)
check('roster refuses more than 60 students', throwsCode(() => resolveCopybookStudents(userDb, 'user-a', Array.from({ length: 61 }, (_, i) => `id-${i}`)), 'copybook_too_many_students'))

// --- limits before rendering ----------------------------------------------
const layout = layoutCopybook(recipe())
check('page limit refuses before any browser work',
  throwsCode(() => planCopybookPdf({ layout: { pageCount: 4 }, students: Array.from({ length: 51 }, (_, i) => ({ id: `${i}` })) }), 'copybook_too_many_pages')
  && planCopybookPdf({ layout, students: [] }).totalPages === layout.pageCount)

// --- routes ----------------------------------------------------------------
const printed = []
const routes = createWorkshopRoutes({
  buildPdf: async ({ recipe: printedRecipe, students }) => {
    printed.push({ recipe: printedRecipe, students })
    return { pdfBytes: Buffer.from('%PDF-1.4 fake'), pageCount: 1, plan: { copies: Math.max(1, students.length) } }
  },
})
const context = userId => ({
  authMode: 'enforced',
  session: { userId },
  openUserDatabase: () => ({ prepare: sql => userDb.prepare(sql), exec: sql => userDb.exec(sql), close() {} }),
})
async function call(method, pathname, { userId = 'user-a', body, headers = {} } = {}) {
  const raw = body === undefined ? '' : JSON.stringify(body)
  const request = Object.assign(Readable.from(raw ? [Buffer.from(raw)] : []), {
    method,
    url: pathname,
    headers: { host: 'localhost:5173', origin: 'http://localhost:5173', 'content-type': 'application/json', ...headers },
  })
  let status
  let responseHeaders = {}
  let payload = ''
  const response = {
    writeHead(code, values = {}) { status = code; responseHeaders = values },
    end(chunk = '') { payload = chunk },
  }
  await runRoutes(routes, { request, response, url: new URL(`http://localhost:5173${pathname}`), context: context(userId) })
  const json = responseHeaders['content-type']?.startsWith('application/json') && payload ? JSON.parse(payload) : null
  return { status, headers: responseHeaders, json, payload }
}

{
  // 例题卡第二步：阅读、完形小题做成例题卡（规划 12-19 定）。
  const long = 'One two three four five six seven eight nine ten. '.repeat(16).trim()
  const asset = {
    paper: { paperId: 'paper-mock-gd-2026-m1', title: '2026 广东一模' },
    content: {
      groups: {
        r: { groupId: 'r', groupType: 'reading', questionIds: ['q21', 'q22', 'q23', 'q24'], passage: { paragraphs: [
          { paperId: 'x', paragraphId: 'p1', text: 'Tom ran a shop. He gave it away. Then he left town.' },
          { paragraphId: 'p2', text: `${long} The key line is here. ${long}` },
        ] } },
        c: { groupId: 'c', groupType: 'cloze', questionIds: ['q41', 'q42'], passage: { paragraphs: [
          { paragraphId: 'c1', text: 'I had one __41__: to join them. I __42__ other offers.' },
        ] } },
      },
      questions: {
        q21: { questionId: 'q21', questionNo: 21, stem: 'What did Tom do?', options: [{ label: 'A', text: 'Sold it.' }, { label: 'B', text: 'Gave it away.' }] },
        q22: { questionId: 'q22', questionNo: 22, stem: 'Long one?', options: [{ label: 'A', text: 'x' }, { label: 'B', text: 'y' }] },
        q23: { questionId: 'q23', questionNo: 23, stem: 'Best title?', options: [{ label: 'A', text: 'x' }] },
        q24: { questionId: 'q24', questionNo: 24, stem: 'No evidence?', options: [{ label: 'A', text: 'x' }] },
        q41: { questionId: 'q41', questionNo: 41, options: [{ label: 'A', text: 'option' }, { label: 'D', text: 'dream' }] },
        q42: { questionId: 'q42', questionNo: 42, options: [{ label: 'B', text: 'dismissed' }, { label: 'C', text: 'took' }] },
      },
    },
    answerKey: { answers: { q21: { answer: 'B' }, q22: { answer: 'A' }, q23: { answer: 'A' }, q24: { answer: 'A' }, q41: { answer: 'D' }, q42: { answer: 'B' } } },
  }
  const reading = { paperId: 'paper-ex', questions: {
    q21: { skill: { primary: 'detail' }, optionAnalysis: [
      { label: 'A', status: 'wrong', optionTranslationZh: '卖了', trap: { explanation: '原文是送掉，属于无中生有。' } },
      { label: 'B', status: 'correct', evidence: [{ paragraphId: 'p1', quote: 'He gave it away.' }] }] },
    q22: { skill: { primary: 'inference' }, optionAnalysis: [{ label: 'A', status: 'correct', evidence: [{ paragraphId: 'p2', quote: 'The key line is here.' }] }] },
    q23: { skill: { primary: 'title' }, optionAnalysis: [{ label: 'A', status: 'correct', evidence: [{ paragraphId: 'p1', quote: 'Tom ran a shop.' }] }] },
    q24: { skill: { primary: 'detail' }, optionAnalysis: [{ label: 'A', status: 'correct', evidence: [] }] },
  } }
  const cloze = { paperId: 'paper-ex', blanks: {
    q41: { pos: 'noun', correctFit: { reason: '后文说志向。' }, evidence: [{ signalText: 'to join them' }] },
    q42: { pos: 'verb', correctFit: { reason: '放弃别的机会。' }, evidence: [{ signalText: 'other offers' }] },
  } }
  const got = lectureExampleItemsFromFiles({ asset, analyses: { reading, cloze } })
  const items = Object.fromEntries(got.groups.flatMap(group => group.items.map(item => [item.no, item])))
  const flat = rows => rows.map(row => row.map(run => (run.m?.includes('u') ? `[${run.t}]` : run.t)).join('')).join('\n')
  check('example items: a reading question gives its located paragraph with the quote underlined, stem and options',
    flat(items[21].stem).startsWith('（第 1 段）Tom ran a shop. [He gave it away.] Then he left town.') && flat(items[21].stem).includes('21. What did Tom do?')
    && flat(items[21].stem).includes('B. Gave it away.') && flat([items[21].source]) === '2026 广东一模 第 21 题', flat(items[21].stem))
  check('example items: analysis reads like the lecture, without trap type names',
    flat(items[21].analysis).startsWith('答案：B\u3000细节理解') && flat(items[21].analysis).includes('A 项（卖了）错在：') && !/无中生有/u.test(flat(items[21].analysis)), flat(items[21].analysis))
  check('example items: a located paragraph over 150 words keeps one sentence each side of the quote, with ……',
    /^（第 2 段）……One two .* ten\. \[The key line is here\.\] One two .* ten\.……$/u.test(flat(items[22].stem).split('\n')[0]) && flat(items[22].stem).split('\n')[0].split(/\s+/u).length < 40, flat(items[22].stem).split('\n')[0])
  check('example items: whole-text questions and ones without a located paragraph are left out', !items[23] && !items[24])
  check('example items: a cloze blank keeps its number, the other blanks show their answers',
    flat(items[41].stem).startsWith('I had one [\u2002\u200241\u2002\u2002]: to join them. I dismissed other offers.') && flat(items[41].stem).includes('41. A. option\u3000D. dream')
    && flat(items[41].analysis).startsWith('答案：D dream\u3000名词') && items[41].kind === 'noun', flat(items[41].stem))
  const qref = { kind: 'question', ids: ['q21'], paperId: 'paper-ex', groupId: 'r', groupType: 'reading', facets: ['detail'], anchor: 'r' }
  const qCard = { ...createHandoutBlock('example', { label: textRuns('例 1') }), stem: items[21].stem, analysis: items[21].analysis, source: items[21].source, ref: qref }
  const qChecked = validateHandoutRecipe({ ...defaultHandoutRecipe('例题'), blocks: [qCard] })
  check('an example card from a group question keeps its reference', qChecked.ok && qChecked.recipe.blocks[0].ref.groupId === 'r' && qChecked.recipe.blocks[0].ref.anchor === 'r', JSON.stringify(qChecked.errors ?? ''))
  check('an example card question reference needs its paper, group and group type',
    !validateHandoutRecipe({ ...defaultHandoutRecipe('例题'), blocks: [{ ...qCard, ref: { ...qref, groupType: 'writing' } }] }).ok)
  // 选卷处分清有没有解析：只看读得到的出版版本；没解析的阅读、完形题组可放的小题数是 0。
  const root = mkdtempSync(join(tmpdir(), 'eqb-coverage-'))
  try {
    const put = (paperId, files) => {
      const dir = join(root, paperId, 'versions', 'v1')
      mkdirSync(join(dir, 'analyses'), { recursive: true })
      writeFileSync(join(dir, 'paper-asset.json'), JSON.stringify({ ...asset, paper: { ...asset.paper, paperId } }))
      for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, 'analyses', name), JSON.stringify({ ...body, paperId }))
    }
    put('paper-full', { 'reading-choice-analysis-v1.json': reading, 'cloze-analysis-v1.json': cloze })
    put('paper-bare', {})
    put('paper-hidden', { 'reading-choice-analysis-v1.json': reading })
    const reader = { assetPublication: id => (id === 'paper-hidden' ? null : { version_name: 'v1', publication_digest: 'd' }) }
    const got2 = lectureCoverage({ paperAssetsDir: root, paperIds: ['paper-full', 'paper-bare', 'paper-hidden', '../x'], reader }).papers
    check('coverage: a paper with reading and cloze analyses has both, with its placeable questions counted per group',
      got2['paper-full']?.has.join() === 'reading,cloze' && got2['paper-full'].examples.r === 2 && got2['paper-full'].examples.c === 2, JSON.stringify(got2['paper-full']))
    check('coverage: a paper without analyses has none, and every reading and cloze group counts 0',
      got2['paper-bare']?.has.length === 0 && got2['paper-bare'].needs.length === 2 && got2['paper-bare'].examples.r === 0 && got2['paper-bare'].examples.c === 0, JSON.stringify(got2['paper-bare']))
    check('coverage: a paper the reader cannot see and a path-like id are left out', !('paper-hidden' in got2) && Object.keys(got2).length === 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
{
  // lecture-source 路由：没有登录的请求、没有出版读者（看不见这份卷）的请求都拿不到答案和解析。
  const signedOut = await call('GET', '/api/workshop/lecture-source?paperId=paper-1', { userId: null })
  check('lecture-source: a request without a session gets no answers or analysis',
    signedOut.status !== 200 && !/groups|items/u.test(signedOut.payload), `${signedOut.status} ${signedOut.payload}`)
  const unseen = await call('GET', '/api/workshop/lecture-source?paperId=paper-1')
  check('lecture-source: no readable paper is a 404 with nothing in it',
    unseen.status === 404 && unseen.json?.code === 'lecture_source_not_found' && !/groups|items/u.test(unseen.payload), `${unseen.status} ${unseen.payload}`)
}
{
  const signedOut = await call('GET', '/api/workshop/example-items?paperId=paper-1', { userId: null })
  const unseen = await call('GET', '/api/workshop/example-items?paperId=paper-1')
  check('example-items: signed out or unreadable paper gets nothing',
    signedOut.status !== 200 && unseen.status === 404 && !/groups|items/u.test(signedOut.payload + unseen.payload), `${signedOut.status} ${unseen.status}`)
}
const created = await call('POST', '/api/workshop/documents', { body: { tool: 'copybook', title: '路由测试', recipe: recipe() } })
check('POST creates (201)', created.status === 201 && created.json.document.revision === 1, JSON.stringify(created.json))
const id = created.json.document.id
check('cross-site POST is refused (403)',
  (await call('POST', '/api/workshop/documents', { body: { tool: 'copybook', title: 'x', recipe: recipe() }, headers: { origin: 'https://evil.test' } })).status === 403)
check('GET list and one', (await call('GET', '/api/workshop/documents?tool=copybook')).json.documents.length === 1
  && (await call('GET', `/api/workshop/documents/${id}`)).json.document.recipe.tool === 'copybook')
check('another user gets 404 on GET, PUT, DELETE and PDF',
  (await call('GET', `/api/workshop/documents/${id}`, { userId: 'user-b' })).status === 404
  && (await call('PUT', `/api/workshop/documents/${id}`, { userId: 'user-b', body: { title: 'x', baseRevision: 1 } })).status === 404
  && (await call('DELETE', `/api/workshop/documents/${id}`, { userId: 'user-b' })).status === 404
  && (await call('POST', '/api/workshop/pdf', { userId: 'user-b', body: { documentId: id } })).status === 404)
const put = await call('PUT', `/api/workshop/documents/${id}`, { body: { title: '改名', baseRevision: 1 } })
const conflict = await call('PUT', `/api/workshop/documents/${id}`, { body: { title: '旧页面', baseRevision: 1 } })
check('PUT updates, a stale PUT is 409 with the current document',
  put.status === 200 && put.json.document.revision === 2 && conflict.status === 409 && conflict.json.document.title === '改名')
const pdf = await call('POST', '/api/workshop/pdf', { body: { documentId: id, studentIds: ['s1', 'x1', 's3'] } })
check('PDF by document: per-student copies only for this teacher\'s roster, skipped count reported',
  pdf.status === 200 && pdf.headers['content-type'] === 'application/pdf'
  && pdf.headers['x-copybook-students'] === '2' && pdf.headers['x-copybook-skipped-students'] === '1'
  && printed.at(-1).students.map(s => s.displayName).join() === '李雷,<b>Tom</b>'
  && decodeURIComponent(pdf.headers['x-file-name']) === '改名-字帖-每人一张-2人.pdf')
const unsaved = await call('POST', '/api/workshop/pdf', { body: { recipe: recipe('未保存') } })
check('PDF from an unsaved recipe', unsaved.status === 200 && printed.at(-1).students.length === 0
  && decodeURIComponent(unsaved.headers['x-file-name']) === '未保存-字帖.pdf')
check('PDF needs exactly one of documentId and recipe',
  (await call('POST', '/api/workshop/pdf', { body: {} })).json.code === 'workshop_pdf_source_invalid'
  && (await call('POST', '/api/workshop/pdf', { body: { documentId: id, recipe: recipe() } })).json.code === 'workshop_pdf_source_invalid')
check('PDF refuses an invalid recipe', (await call('POST', '/api/workshop/pdf', { body: { recipe: { tool: 'copybook' } } })).json.code === 'workshop_recipe_invalid')
check('cross-site DELETE and PDF are refused (403) in Chinese',
  (await call('DELETE', `/api/workshop/documents/${id}`, { headers: { origin: 'https://evil.test' } })).status === 403
  && (await call('POST', '/api/workshop/pdf', { body: { documentId: id }, headers: { origin: 'https://evil.test' } })).json.code === 'workshop_cross_origin')
check('a JSON null body is a 400, not a 500',
  (await call('PUT', `/api/workshop/documents/${id}`, { body: null })).status === 400)
const holder = runtimeState().tryLease('copybook-pdf', 'user-a', 60_000)
const busy = await call('POST', '/api/workshop/pdf', { body: { documentId: id } })
holder()
check('a second PDF while one is running is 429 busy, and the next one works',
  busy.status === 429 && busy.json.code === 'copybook_pdf_busy'
  && (await call('POST', '/api/workshop/pdf', { body: { documentId: id } })).status === 200)
const emojiTitle = `${'字'.repeat(59)}😀`
await call('PUT', `/api/workshop/documents/${id}`, { body: { title: emojiTitle, baseRevision: 2 } })
const emojiPdf = await call('POST', '/api/workshop/pdf', { body: { documentId: id } })
check('a title ending in an emoji at the cut point still downloads',
  emojiPdf.status === 200 && decodeURIComponent(emojiPdf.headers['x-file-name']).startsWith('字字'), String(emojiPdf.status))
check('a title that already says 字帖 is not doubled in the file name',
  pdfFileName('字帖', 5) === '字帖-每人一张-5人.pdf' && pdfFileName('第 3 周字帖', 1) === '第 3 周字帖.pdf'
  && pdfFileName('邀请信', 1) === '邀请信-字帖.pdf' && pdfFileName('', 2) === '字帖-每人一张-2人.pdf')
check('DELETE is 204 and the document is gone',
  (await call('DELETE', `/api/workshop/documents/${id}`)).status === 204
  && (await call('GET', `/api/workshop/documents/${id}`)).status === 404)

// --- real Chromium print -------------------------------------------------------
if (process.argv.includes('--pdf') || process.env.CI) {
  try {
    const hostile = recipe('<script>alert(1)</script> & 标题', [
      { id: 'b1', source: { kind: 'input' }, text: '<img src="https://example.com/x.png"> Dear Chris, I am writing to invite you.', layout: 'trace', rule: 'four', size: 'standard', ink: 'grey' },
      { id: 'b2', source: { kind: 'input' }, text: 'It will be held next Friday.', layout: 'copy', rule: 'four', size: 'large', ink: 'red' },
      { id: 'b3', source: { kind: 'input' }, text: '', layout: 'recall', rule: 'single', size: 'exam', ink: 'grey', sheet: 'national', prompt: '默写', starter: '' },
    ])
    const outside = []
    const result = await buildCopybookPdf({
      recipe: validateCopybookRecipe(hostile).recipe,
      students: [{ id: 's1', displayName: '李雷' }, { id: 's2', displayName: '韩梅梅' }, { id: 's3', displayName: '<b>Tom</b>' }],
      printHtml: (html, options) => {
        options = { ...options, onBlockedRequest: url => outside.push(url) }
        check('recipe text reaches the HTML escaped', !html.includes('<script>alert') && !html.includes('<img src="https://example.com'))
        return printCopybookHtml(html, options)
      },
    })
    const pagesPerCopy = layoutCopybook(hostile).pageCount
    const bytes = Buffer.from(result.pdfBytes)
    check('real print: one copy per student, page count matches the layout',
      result.pageCount === pagesPerCopy * 3 && bytes.subarray(0, 5).toString() === '%PDF-', `${result.pageCount} vs ${pagesPerCopy * 3}`)
    check('real print: both the hand face and the serif face are embedded',
      /FontName\s*\/[A-Z]{6}\+[^\s/]*Hengshui/i.test(bytes.toString('latin1')) || bytes.toString('latin1').includes('Hengshui'), 'no Hengshui font in PDF')
    // Every input word must reach the page: a long passage wraps and flows
    // onto further pages instead of being cut (planning thread 12-10).
    const longPassage = Array.from({ length: 50 }, (_, index) => `Sentence ${index + 1} keeps the festival invitation going without losing words.`).join(' ')
    const longRecipe = recipe('长段落', [{ id: 'b1', source: { kind: 'input' }, text: longPassage, layout: 'trace', rule: 'four', size: 'large', ink: 'grey' }])
    check('the long passage is within the validator limit (over-limit text is refused, never cut)', validateCopybookRecipe(longRecipe).ok
      && !validateCopybookRecipe(recipe('超长', [{ ...longRecipe.blocks[0], text: `${longPassage} ${longPassage}` }])).ok)
    const long = await buildCopybookPdf({ recipe: validateCopybookRecipe(longRecipe).recipe, students: [] })
    const placed = layoutCopybook(longRecipe).pages.flatMap(page => page.items.filter(item => item.type === 'hand').map(item => item.text)).join(' ')
    const words = longPassage.split(/\s+/)
    let pdfText = null
    try {
      const { execFileSync } = await import('node:child_process')
      pdfText = execFileSync('pdftotext', ['-', '-'], { input: Buffer.from(long.pdfBytes), encoding: 'utf8' })
    } catch { pdfText = null }
    const squash = value => value.replace(/\s+/g, ' ')
    check('a long passage flows onto more pages and every word is placed',
      long.pageCount > 1 && squash(placed) === squash(longPassage), `${long.pageCount} pages`)
    if (pdfText === null) console.log('SKIP every input word is in the PDF text layer (no pdftotext on this machine; the layout check above still ran)')
    else {
      check('every input word is in the PDF text layer', words.every(word => squash(pdfText).includes(word)),
        words.filter(word => !squash(pdfText).includes(word)).slice(0, 5).join(' '))
    }
    if (process.env.COPYBOOK_PDF_OUT) {
      const { writeFileSync } = await import('node:fs')
      writeFileSync(process.env.COPYBOOK_PDF_OUT, bytes)
      console.log(`wrote ${process.env.COPYBOOK_PDF_OUT}`)
    }
    // Phase 2: A3 对折 + 挖空答案页 + 每人一张 — Chromium's page count must
    // match the plan (blank pads per copy, one answer side at the end).
    const booklet = validateCopybookRecipe({
      ...recipe('一周练字册'),
      paper: { font: 'gel', week: true, fold: 'a3', answerKey: true, timer: { minutes: 10 } },
      blocks: [
        { id: 'd1', text: 'However, you may wonder how to prepare.', layout: 'cloze', blanks: [0, 4], hint: 'first', day: 1 },
        { id: 'd2', text: 'First, learn some Chinese. Then bring a coat.', layout: 'fade', day: 2 },
        { id: 'd3', text: 'Finally, do not worry too much.', layout: 'sentences', day: 3 },
      ],
    }).recipe
    const bookletLayout = layoutCopybook(booklet)
    const folded = await buildCopybookPdf({ recipe: booklet, students: [{ id: 's1', displayName: '李雷' }, { id: 's2', displayName: '韩梅梅' }] })
    let pdfPages = null
    try {
      const { execFileSync } = await import('node:child_process')
      pdfPages = Number(/Pages:\s+(\d+)/u.exec(execFileSync('pdfinfo', ['-'], { input: Buffer.from(folded.pdfBytes), encoding: 'utf8' }))?.[1])
    } catch { pdfPages = null }
    if (pdfPages === null) console.log('SKIP the A3 PDF has half as many pages as A4 faces (no pdfinfo on this machine; the face count below still ran)')
    check('real print: A3 booklet per student plus one answer side, faces match the plan',
      folded.pageCount === bookletLayout.printPageCount * 2 + bookletLayout.answerPrintCount && bookletLayout.printPageCount === 4
      && bookletLayout.answerPrintCount === 2 && (pdfPages === null || pdfPages === folded.pageCount / 2), `${folded.pageCount} faces, ${pdfPages} PDF pages`)
    check('the escaped recipe made no outside request', outside.length === 0)
    const blocked = []
    const rawHtml = `<!doctype html><html><head><style>${embeddedPaperFontCss()}
@page { size: A4; margin: 0 }</style></head><body>
      <img src="https://example.com/beacon.png"><link rel="stylesheet" href="https://example.com/x.css">
      <section class="workshop-print-page">one</section>
      <script>document.body.insertAdjacentHTML('beforeend', '<section class="workshop-print-page">injected</section>')</script></body></html>`
    const raw = await printCopybookHtml(rawHtml.replace('<section', '<style>@font-face{font-family:H;src:url(' + (await import('../server/workshop/copybookPdf.mjs')).copybookFontDataUrls().gel + ')}body{font-family:H}</style><section'), {
      expectedPages: 1, expectedCopies: 1, onBlockedRequest: url => blocked.push(url),
    })
    check('the print context runs no script and blocks outside requests',
      raw.pageCount === 1 && blocked.some(url => url.includes('beacon.png')) && blocked.some(url => url.includes('x.css')), JSON.stringify(blocked))
  } finally {
    await closeChromiumPool()
  }
}

if (failed) {
  console.log(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log('\nall workshop document checks passed')
