#!/usr/bin/env node
// 单元包一键出纸（BUB-386）：选题规矩、按引用现取句子、payload 校验、草稿卷块（新建 / 当前卷）、打印（练习 + 答案页、教师卷）、
// 显示信息不带答案、包重建后取不到的题跳过并提示。夹具句子是自造的短句，不用生产包（仓库公开，生产包含软发布卷原句）。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
let failed = 0
function assert(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) } else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}
function throws(name, action, pattern) {
  try { action(); assert(name, false, 'did not throw') } catch (error) { assert(name, pattern.test(String(error?.message)), String(error?.message)) }
}

const practice = await import(path.join(rootDir, 'server/unit-pack/practice.mjs'))
const { selectPracticeEntries, resolvePracticeEntry, normalizePracticePayload, normalizePracticeCounts } = practice
const { renderUnitPracticeQuestions, unitPracticeSentenceHtml } = await import(path.join(rootDir, 'server/draft-paper/unitPracticePrint.mjs'))

const SID = n => n.toString(16).padStart(16, '0')
const src = (title, extra = {}) => ({ paperId: 'paper-x', shortTitle: title, year: 2024, tier: 'gaokao', ...extra })
// 一个自造的小包：三个词；ctx 用 contexts 里的句子（老包形状），own 用题里自带 text 的（pack-v1 新形状）。
function sentence(sid, text, surface, extra = {}) {
  const start = Array.from(text.slice(0, text.indexOf(surface))).length
  return { sid, text, target: { surface, start, end: start + Array.from(surface).length }, notes: [], source: src('2024 新课标 I 卷'), ...extra }
}
const s1 = sentence(SID(1), 'The volunteers cleaned the beach on Sunday.', 'volunteers')
const s2 = sentence(SID(2), 'She will volunteer at the library.', 'volunteer')
const s3 = sentence(SID(3), 'He felt anxiety before the volunteer test.', 'volunteer', {
  notes: [{ surface: 'anxiety', start: 8, end: 15, glossZh: '焦虑' }] })
const s4 = sentence(SID(4), 'They recommended a short film.', 'recommended')
const s5 = sentence(SID(5), 'The teacher recommends this book.', 'recommends')
const s6 = sentence(SID(6), 'We need a schedule for the trip.', 'schedule', { label: '改编', original: { text: 'We need a schedule for our long trip.' },
  source: src('2023 全国甲卷') })
const s7 = sentence(SID(7), 'The meeting is scheduled for Monday.', 'scheduled', { source: src('2025 太原二模', { tier: 'mock' }) })
const pack = {
  schema: 'unit-pack-v1', visibility: 'public',
  unit: { unitKey: 'b1-u1', bookKey: 'b1', book: '必修第一册', unit: 'Unit 1', order: 2, title: 'TEENAGE LIFE' },
  words: [
    { key: 'w:volunteer', headword: 'volunteer', contexts: [s1, s2, s3], exercises: {
      blank: [{ sid: s1.sid, answer: 'volunteers', firstLetter: 'v' }, { sid: s2.sid, answer: 'volunteer', firstLetter: 'v' }, { sid: s3.sid, answer: 'volunteer', firstLetter: 'v' }],
      form: [{ sid: s1.sid, answer: 'volunteers', base: 'volunteer' }],
      zh: [{ ...s2, answer: 'volunteer', firstLetter: 'v', zh: '她将在图书馆做志愿者。' },
        { ...sentence(SID(9), 'Many students volunteer every summer.', 'volunteer'), answer: 'volunteer', firstLetter: 'v', zh: '很多学生每年夏天做志愿者。' }] } },
    { key: 'w:recommend', headword: 'recommend', contexts: [s4], exercises: {
      blank: [{ sid: s4.sid, answer: 'recommended', firstLetter: 'r' }],
      // s5 只在题里自带（不在 contexts）
      form: [{ ...s5, answer: 'recommends', base: 'recommend' }, { sid: s4.sid, answer: 'recommended', base: 'recommend' }],
      zh: [] } },
    { key: 't:make a schedule', headword: 'schedule', contexts: [s6], exercises: {
      blank: [{ sid: s6.sid, answer: 'schedule', firstLetter: 's' }, { ...s7, answer: 'scheduled', firstLetter: 's' }],
      // 题自带 text，但目标词和答案对不上 → 取不到
      form: [{ ...s7, sid: SID(8), answer: 'schedules', base: 'schedule' }], zh: [] } },
    { key: 'w:ballet', headword: 'ballet', untested: true, contexts: [], exercises: { blank: [], form: [], zh: [] } },
  ],
}

// 1. 选题（同一句不跨练法重复：s2 已出挖空，中译就没有可用句）
const spread = selectPracticeEntries(pack, { counts: { blank: 8, form: 4, zh: 4 } })
const all = selectPracticeEntries(pack, { counts: { blank: 3, form: 4, zh: 4 } })
const perWord = new Map()
for (const entry of spread.entries) perWord.set(entry.wordKey, (perWord.get(entry.wordKey) ?? 0) + 1)
assert('a word appears in at most two items', [...perWord.values()].every(count => count <= 2), JSON.stringify([...perWord]))
perWord.clear()
assert('the same sentence never repeats within a type, and each type keeps pack (value) order',
  new Set(all.entries.map(entry => `${entry.type}|${entry.sid}`)).size === all.entries.length
  && all.entries.filter(entry => entry.type === 'blank')[0]?.wordKey === 'w:volunteer', JSON.stringify(all.entries))
assert('the same sentence is not used twice across types', new Set(all.entries.map(entry => entry.sid)).size === all.entries.length, JSON.stringify(all.entries))
assert('round one spreads over words before any word gets a second item',
  JSON.stringify(spread.entries.filter(entry => entry.type === 'blank').map(entry => entry.wordKey)) === JSON.stringify(['w:volunteer', 'w:recommend', 't:make a schedule', 'w:volunteer', 't:make a schedule']),
  JSON.stringify(spread.entries.filter(entry => entry.type === 'blank')))
assert('short counts are reported per type', spread.shortBy.blank === 3 && spread.shortBy.form === 3 && spread.shortBy.zh === 4, JSON.stringify(spread.shortBy))
assert('mixed counts pick across all three types',
  JSON.stringify(all.entries.map(entry => `${entry.type}:${entry.sid.slice(-1)}`)) === '["blank:1","blank:4","blank:6","form:5","zh:2"]'
  && all.shortBy.form === 3 && all.shortBy.zh === 3, JSON.stringify(all))
assert('untested words never get items', !all.entries.some(entry => entry.wordKey === 'w:ballet'))
const only = selectPracticeEntries(pack, { counts: { blank: 3 }, wordKeys: ['w:recommend'] })
assert('wordKeys limits the words; missing counts mean 0', only.entries.length === 1 && only.entries[0].wordKey === 'w:recommend' && only.counts.form === 0)
assert('default counts are 7 / 3 / 3', JSON.stringify(normalizePracticeCounts(undefined)) === '{"blank":7,"form":3,"zh":3}')
throws('more than 20 of one type is refused', () => normalizePracticeCounts({ blank: 21 }), /0–20/)
throws('zero items is refused', () => normalizePracticeCounts({ blank: 0 }), /至少要一道题/)
throws('more than 40 in total is refused', () => normalizePracticeCounts({ blank: 20, form: 20, zh: 1 }), /最多 40/)

// 一页放不下：40 个词各一句很长的挖空句 → 按估算行数去掉，记在 trimmedForPage
const long = 'This long sentence about the topic keeps going with many plain words so that it takes about two printed lines on paper word.'
const longPack = { ...pack, words: Array.from({ length: 30 }, (_, i) => ({ key: `w:w${i}`, headword: 'word', contexts: [],
  exercises: { blank: [{ ...sentence(SID(1000 + i), long, 'word.'.slice(0, 4)), answer: 'word', firstLetter: 'w' }], form: [], zh: [] } })) }
const trimmed = selectPracticeEntries(longPack, { counts: { blank: 20 } })
assert('one page: long sentences are trimmed to the page budget and reported',
  trimmed.entries.length < 20 && trimmed.trimmedForPage.blank === 20 - trimmed.entries.length
  && trimmed.entries.length * 2 + 1 <= practice.UNIT_PRACTICE_PAGE_LINES, JSON.stringify({ n: trimmed.entries.length, t: trimmed.trimmedForPage }))
assert('onePage false keeps every item', selectPracticeEntries(longPack, { counts: { blank: 20 }, onePage: false }).entries.length === 20)

// 第二轮规矩：词条组（短语归中心词）先不重复；挖空只出常规变形，词性变了的归变形题；英美拼写不算变形
{
  const t1 = sentence(SID(201), 'The team will focus on the project.', 'focus')
  const t2 = sentence(SID(202), 'She focused on her studies this year.', 'focused on')
  const t3 = sentence(SID(203), 'He wrote an article titled Home.', 'titled')
  const t4 = sentence(SID(204), 'Good behavior matters in class.', 'behavior')
  const t5 = sentence(SID(205), 'The title of the book is short.', 'title')
  const groupPack = { ...pack, words: [
    { key: 'w:focus', headword: 'focus', textbookGloss: 'v. 集中', contexts: [t1], exercises: { blank: [{ sid: t1.sid, answer: 'focus', firstLetter: 'f' }], form: [], zh: [] } },
    { key: 'w:focus on', headword: 'focus on', isPhrase: true, contexts: [t2], exercises: { blank: [{ sid: t2.sid, answer: 'focused on', firstLetters: ['f', 'o'], phrase: true }], form: [], zh: [] } },
    { key: 'w:title', headword: 'title', textbookGloss: 'n. 标题', contexts: [t3, t5], exercises: { blank: [{ sid: t3.sid, answer: 'titled', firstLetter: 't' }, { sid: t5.sid, answer: 'title', firstLetter: 't' }], form: [], zh: [] } },
    { key: 'w:behaviour', headword: 'behaviour', textbookGloss: 'n. 行为', contexts: [t4], exercises: { blank: [{ sid: t4.sid, answer: 'behavior', firstLetter: 'b' }], form: [], zh: [] } },
  ] }
  const one = selectPracticeEntries(groupPack, { counts: { blank: 3, form: 1 } })
  const keys = one.entries.map(entry => `${entry.type}:${entry.wordKey}`)
  assert('a phrase and its head word share a group: focus on waits until every group had one',
    JSON.stringify(keys) === JSON.stringify(['blank:w:focus', 'blank:w:title', 'blank:w:behaviour', 'form:w:title']), JSON.stringify(keys))
  assert('blank picks the regular form (title), not the part-of-speech shift (titled); behaviour/behavior counts as the same word',
    one.entries.find(entry => entry.wordKey === 'w:title' && entry.type === 'blank')?.sid === t5.sid)
  const shifted = resolvePracticeEntry(groupPack, one.entries.find(entry => entry.type === 'form'))
  assert('a part-of-speech shift becomes a form item with the head word in brackets', shifted?.answer === 'titled' && shifted.base === 'title', JSON.stringify(shifted))
  const second = selectPracticeEntries(groupPack, { counts: { blank: 4 } })
  assert('a second item per group only when first-round candidates run out', second.entries.at(-1)?.wordKey === 'w:focus on' && second.entries.length === 4, JSON.stringify(second.entries))
  assert('isRegularForm follows textbook parts of speech', practice.isRegularForm('studies', { headword: 'study', textbookGloss: 'v. 学习' })
    && !practice.isRegularForm('titled', { headword: 'title', textbookGloss: 'n. 标题' }) && practice.isRegularForm('stopped', { headword: 'stop', textbookGloss: 'v.' }))
  assert('quotesBalanced spots half-quotations', practice.quotesBalanced('\u201cHi,\u201d she said.') && !practice.quotesBalanced('and fun it brings.\u201d')
    && !practice.quotesBalanced('\u201dOdd\u201c') && practice.quotesBalanced('No quotes.'))
  const frag = (text, surface, answer = surface) => { const x = sentence(SID(9), text, surface); return { ...x, answer } }
  assert('fragments are skipped: label lists, title case, participle headings', !practice.looksLikeSentence(frag('First Prize: a new bike for the Best Poster Winner.', 'Poster'))
    && !practice.looksLikeSentence(frag('Suggested bus routes between the old town and the lake.', 'Suggested'))
    && !practice.looksLikeSentence(frag('Call For Applications Open Now For Young Writers', 'Applications')))
  assert('ordinary sentences stay', practice.looksLikeSentence(frag('Then something strange happened: the lights went out.', 'strange'))
    && practice.looksLikeSentence(frag('Small gardens give students a quiet place to read.', 'gardens'))
    && practice.looksLikeSentence(frag('Recommended by teachers, the book sold well.', 'Recommended')))
  const { cssStringText } = await import(path.join(rootDir, 'server/print-renderer.mjs'))
  const footer = cssStringText('必修第一册 Unit 1</style><script>alert(1)</script>"\\')
  assert('footer label cannot leave the CSS string or close the style element', !/[<>"\\]/.test(footer.replace(/\\[0-9A-F]+ /g, ''))
    && cssStringText('必修第一册 Unit 1') === '必修第一册 Unit 1', footer)
  const q1 = sentence(SID(401), 'We look forward to the benefit it brings.\u201d', 'benefit')
  const q2 = sentence(SID(402), 'The benefit of reading is clear.', 'benefit')
  const quotePack = { ...pack, words: [{ key: 'w:benefit', headword: 'benefit', textbookGloss: 'n. 益处', contexts: [q1, q2],
    exercises: { blank: [{ sid: q1.sid, answer: 'benefit', firstLetter: 'b' }, { sid: q2.sid, answer: 'benefit', firstLetter: 'b' }], form: [], zh: [] } }] }
  const quoted = selectPracticeEntries(quotePack, { counts: { blank: 1 } })
  assert('a sentence with a dangling quote mark is passed over when another one exists', quoted.entries[0]?.sid === q2.sid, JSON.stringify(quoted.entries))
}
const zhItem = resolvePracticeEntry({ ...pack, words: [{ key: 'w:a', headword: 'anxiety', contexts: [], exercises: { blank: [], form: [],
  zh: [{ ...s3, sid: SID(300), answer: 'volunteer', firstLetter: 'v', zh: '他在志愿者测试前很焦虑。' }] } }] }, { type: 'zh', wordKey: 'w:a', sid: SID(300) })
assert('zh items drop our own glosses (the Chinese line is already there)', zhItem && zhItem.notes.length === 0)

// 2. 现取
const own = resolvePracticeEntry(pack, { type: 'form', wordKey: 'w:recommend', sid: s5.sid })
assert('an exercise carrying its own text resolves without contexts', own?.text === s5.text && own.base === 'recommend' && own.answer === 'recommends')
assert('a target that does not match the answer resolves to null', resolvePracticeEntry(pack, { type: 'form', wordKey: 't:make a schedule', sid: SID(8) }) === null)
assert('a sid gone after a rebuild resolves to null', resolvePracticeEntry(pack, { type: 'blank', wordKey: 'w:volunteer', sid: SID(99) }) === null)
const noted = resolvePracticeEntry(pack, { type: 'blank', wordKey: 'w:volunteer', sid: s3.sid })
assert('notes come from the context sentence', noted?.notes.length === 1 && noted.notes[0].glossZh === '焦虑')
const adapted = resolvePracticeEntry(pack, { type: 'blank', wordKey: 't:make a schedule', sid: s6.sid })
assert('adapted sentences keep their label and original source title', adapted?.adapted === true && adapted.sourceTitle === '2023 全国甲卷')

const mock = resolvePracticeEntry(pack, { type: 'blank', wordKey: 't:make a schedule', sid: s7.sid })
assert('mock-paper sentences keep their own title as the source', mock?.sourceTitle === '2025 太原二模' && mock.sourceTier === 'mock')

// 3. payload
const payload = normalizePracticePayload({ unitKey: 'b1-u1', entries: [...all.entries, all.entries[0]], extra: 1 })
assert('payload keeps only refs (deduped), edition, answersAtEnd and nameLine',
  JSON.stringify(Object.keys(payload)) === '["unitKey","edition","entries","answersAtEnd","nameLine"]' && payload.entries.length === all.entries.length
  && payload.edition === 'pep-2019' && payload.answersAtEnd === false && payload.nameLine === true
  && normalizePracticePayload({ unitKey: 'b1-u1', entries: all.entries, nameLine: false }).nameLine === false && !JSON.stringify(payload).includes('cleaned'))
assert('answers on the back only when asked', normalizePracticePayload({ unitKey: 'b1-u1', entries: all.entries, answersAtEnd: true }).answersAtEnd === true)
throws('bad unit key is refused', () => normalizePracticePayload({ unitKey: '../x', entries: all.entries }), /单元无效/)
throws('bad sid is refused', () => normalizePracticePayload({ unitKey: 'b1-u1', entries: [{ type: 'blank', wordKey: 'w:a', sid: 'x' }] }), /句子 id 无效/)
throws('bad type is refused', () => normalizePracticePayload({ unitKey: 'b1-u1', entries: [{ type: 'essay', wordKey: 'w:a', sid: SID(1) }] }), /练法无效/)

// 4. 句子排版
const noteHtml = unitPracticeSentenceHtml(noted)
assert('a gloss prints after its word as 「 (焦虑)」 and the target becomes a first-letter blank',
  noteHtml.includes('anxiety<span class="content-block-gloss"> (焦虑)</span>') && noteHtml.includes('unit-practice-first-letter" lang="en">v</span>')
  && !noteHtml.includes('>volunteer<'), noteHtml)
const formHtml = unitPracticeSentenceHtml(own)
assert('form items print a blank followed by the base word in half-width brackets',
  formHtml.includes('<span class="print-blank-hint">(recommend)</span>') && !formHtml.includes('recommends'), formHtml)
assert('adapted sentences end with 「（改编）」', unitPracticeSentenceHtml(adapted).endsWith('<span class="unit-practice-adapted">（改编）</span>'))

// 5. 草稿卷：新建一份 / 加进当前卷；打印；包重建后少题
const { createDraftPaperStore } = await import(path.join(rootDir, 'server/draft-paper/draftPaperStore.mjs'))
const { createDraftBlockKinds } = await import(path.join(rootDir, 'server/draft-paper/draftPaperBlocks.mjs'))
const { ensureUserDatabaseShape } = await import(path.join(rootDir, 'server/api.mjs'))
const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-verify-unit-practice-'))
try {
  const userDbPath = path.join(tempRoot, 'user-data.sqlite')
  const boot = new DatabaseSync(userDbPath)
  ensureUserDatabaseShape(boot)
  boot.close()
  let livePack = pack
  const store = createDraftPaperStore({
    draftBlockKinds: createDraftBlockKinds({ readUnitPack: unitKey => unitKey === 'b1-u1' ? livePack : null }),
    exportDir: tempRoot, getPrintReadyByGroupId: () => new Map(), getQuestionGroupDetail: () => null, groupTypeLabels: {},
    isGroupPrintReady: () => ({ ok: false, reason: '题组不存在' }), openDatabase: () => ({ close() {} }),
    openUserDatabase: ({ readOnly = false } = {}) => { const db = new DatabaseSync(userDbPath, { readOnly }); db.exec('PRAGMA foreign_keys = ON'); return db },
    paperAssetsDir: tempRoot, rootDir: tempRoot, selectQuestionGroupCards: () => [],
  })
  const plainDraft = store.createDraftPaperWithBlock('u9', { title: '必修第一册 Unit 1 单元词汇练习', kind: 'unit-pack-practice', payload })
  {
    const userDb = new DatabaseSync(userDbPath, { readOnly: true })
    const html = store.buildDraftPrintHtml(store.getDraftPaper({ userDb, bankDb: { close() {} } }, 'u9', plainDraft.draftPaper.id), { versionType: 'student' })
    userDb.close()
    assert('by default the student copy has no answer page (answers are their own PDF)', !html.includes('data-content-block-answers') && !/>volunteers</.test(html))
    assert('the student copy prints the shared 班级 / 姓名 line under the title by default',
      /<h1>必修第一册 Unit 1 单元词汇练习<\/h1>\s*<p class="print-name-line" data-print-name-line><span class="print-name-field">班级<span class="print-name-blank"><\/span><\/span><span class="print-name-field">姓名/.test(html)
      && html.includes('.print-name-blank {'), html.slice(html.indexOf('<body'), html.indexOf('<body') + 400))
    assert('a unit-only sheet footer names the unit instead of 英语试题', html.includes('content: "必修第一册 Unit 1 · 第 " counter(page) " 页"'), (html.match(/@bottom-center \{[^}]*\}/) || [''])[0])
    // Paged.js 不按属性层叠 @page 的页边框：后一条整块替换前一条，所以覆盖规则里字号、位置也要齐。
    const footerRules = html.match(/@bottom-center \{[^}]*\}/g) || []
    const labelRule = footerRules.find(rule => rule.includes('必修第一册 Unit 1 · 第 ')) || ''
    const standardRule = footerRules[0] || ''
    const boxOf = rule => rule.split('\n').filter(line => !/^\s*(content:|@bottom-center|\})/.test(line)).map(line => line.trim()).join(' ')
    assert('the unit footer rule repeats the standard footer box (font, size, top padding)',
      labelRule !== standardRule && boxOf(labelRule) === boxOf(standardRule) && /font-size: [\d.]+pt;/.test(boxOf(labelRule)) && boxOf(labelRule).includes('padding-top: 4.1mm;'), labelRule)
  }
  const created = store.createDraftPaperWithBlock('u1', { title: '必修第一册 Unit 1 单元词汇练习', kind: 'unit-pack-practice', payload: { ...payload, answersAtEnd: true } })
  const block = created.draftPaper.blocks[0]
  assert('createDraftPaperWithBlock makes a titled draft holding just the block',
    created.draftPaper.title === '必修第一册 Unit 1 单元词汇练习' && created.draftPaper.blocks.length === 1 && block.kind === 'unit-pack-practice')
  // 12-15 bug：只有块的草稿卷在顶栏、列表里不能算 0 组（顶栏按钮会变灰、打不开）。
  assert('a block-only draft counts as one group in the current summary and the list',
    store.getCurrentDraftPaperSummary('u1')?.count === 1 && created.draftPaper.itemCount === 1
      && store.listDraftPapers('u1').find(row => row.id === created.draftPaper.id)?.itemCount === 1,
    JSON.stringify(store.getCurrentDraftPaperSummary('u1')))
  assert('block view counts items and names the unit', block.view.onlineCount === all.entries.length && block.view.unit.book === '必修第一册', JSON.stringify(block.view).slice(0, 300))
  const viewText = JSON.stringify(block.view.items)
  assert('block view never carries answers', !/volunteers|recommended|recommends/.test(viewText.replace(/"before":"[^"]*"|"after":"[^"]*"/g, '')), viewText.slice(0, 400))
  const read = draftPaperId => {
    const userDb = new DatabaseSync(userDbPath, { readOnly: true })
    try { return store.getDraftPaper({ userDb, bankDb: { close() {} } }, 'u1', draftPaperId) } finally { userDb.close() }
  }
  const student = store.buildDraftPrintHtml(read(created.draftPaper.id), { versionType: 'student' })
  const body = student.slice(student.indexOf('<body'))
  const questions = body.split('data-content-block-answers')[0]
  const answers = body.split('data-content-block-answers')[1] || ''
  assert('lone block prints no part heading but section titles and directions per type',
    !questions.includes('部分 单元词汇练习') && questions.includes('<strong class="unit-practice-section">原句挖空</strong>　根据句意')
    && questions.includes('用括号内所给单词的正确形式填空。') && questions.includes('>根据中文写英文</strong>'), questions.slice(0, 800))
  assert('section class is exactly question-group (pagination contract)', /<section class="question-group" data-content-block-kind="unit-pack-practice"/.test(questions))
  const numbers = [...questions.matchAll(/<span class="qnum">(\d+)\.<\/span>/g)].map(match => Number(match[1]))
  assert('numbers run 1..n in type order', JSON.stringify(numbers) === JSON.stringify(numbers.map((_, i) => i + 1)) && numbers.length === all.entries.length)
  assert('zh items print the Chinese line first, then the English sentence with a blank',
    /unit-practice-zh"><span class="qnum">\d+\.<\/span> 她将在图书馆做志愿者。<\/p><p class="content-block-stem content-block-stem--more unit-practice-en"/.test(questions))
  assert('question pages carry no answers', !/>volunteers<|>recommended<|>recommends</.test(questions))
  assert('answer page is on a new page, titled 答案 (no 思考点), with source meta; adapted shows 改编自; mock title as is',
    /<div class="page-break"><\/div><section class="content-block-answers"/.test(body) && answers.includes('>答案</h2>')
    && answers.includes('2024 新课标 I 卷') && answers.includes('改编自 2023 全国甲卷')
    && /content-block-answer-no">1\.<\/span> <strong class="content-block-answer-value" lang="en">volunteers/.test(answers), answers.slice(0, 600))
  const teacher = store.buildDraftPrintHtml(read(created.draftPaper.id), { versionType: 'teacher' })
  assert('teacher version has no 班级 / 姓名 line', !teacher.includes('data-print-name-line'))
  {
    const off = store.createDraftPaperWithBlock('u8', { title: 'x', kind: 'unit-pack-practice', payload: { ...payload, nameLine: false } })
    const userDb = new DatabaseSync(userDbPath, { readOnly: true })
    const offHtml = store.buildDraftPrintHtml(store.getDraftPaper({ userDb, bankDb: { close() {} } }, 'u8', off.draftPaper.id), { versionType: 'student' })
    userDb.close()
    assert('the 班级 / 姓名 line can be turned off', !offHtml.includes('data-print-name-line'))
  }
  assert('teacher version gives answers in place and no answer page', teacher.includes('【答案】</strong>volunteers') && !teacher.includes('data-content-block-answers'))

  // 包重建：s1 没了 → 那两道（挖空、中译不受影响）跳过，题号重排，块顶提示
  livePack = { ...pack, words: pack.words.map(word => word.key !== 'w:volunteer' ? word : {
    ...word, contexts: word.contexts.filter(item => item.sid !== s1.sid),
    exercises: { ...word.exercises, blank: word.exercises.blank.filter(item => item.sid !== s1.sid), form: [] } }) }
  const rebuilt = store.buildDraftPrintHtml(read(created.draftPaper.id), { versionType: 'student' })
  const rebuiltQuestions = rebuilt.slice(rebuilt.indexOf('<body')).split('data-content-block-answers')[0]
  const gone = payload.entries.filter(entry => entry.sid === s1.sid).length
  const rebuiltNumbers = [...rebuiltQuestions.matchAll(/<span class="qnum">(\d+)\.<\/span>/g)].map(match => Number(match[1]))
  assert('items gone after a rebuild are skipped, renumbered, and announced at the top',
    gone > 0 && rebuiltQuestions.includes(`有 ${gone} 题因题库更新已移除。`) && rebuiltNumbers.length === all.entries.length - gone
    && rebuiltNumbers.at(-1) === rebuiltNumbers.length, `gone=${gone} ${JSON.stringify(rebuiltNumbers)}`)
  livePack = null
  const offline = store.buildDraftPrintHtml(read(created.draftPaper.id), { versionType: 'student' })
  assert('a pack the reader cannot see prints nothing (no sentences leak)', !offline.includes('volunteer') && !offline.includes('data-content-block-kind'))
  livePack = pack

  // 加进当前卷：和语法块同一条路
  const added = store.addBlockToCurrentDraftPaper('u1', { kind: 'unit-pack-practice', payload: { ...payload, answersAtEnd: true, entries: payload.entries.slice(0, 2) } })
  assert('target current appends to the current draft', added.draftPaper.id === created.draftPaper.id && added.draftPaper.blocks.length === 2)
  const two = store.buildDraftPrintHtml(read(created.draftPaper.id), { versionType: 'student' })
  assert('two blocks get part headings with the unit name', two.includes('第一部分 单元词汇练习 · 必修第一册 Unit 1') && two.includes('第二部分 单元词汇练习 · 必修第一册 Unit 1'))
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}


// 5b. 按真排版裁到一页（量高度的浏览器用桩代替）
{
  const { fitPracticeByLayout, UNIT_PRACTICE_CONTENT_HEIGHT_PX, UNIT_PRACTICE_FIT_SAFETY_PX } = await import(path.join(rootDir, 'server/unit-pack/practiceFit.mjs'))
  const entries = [
    { type: 'blank', wordKey: 'w:a', sid: SID(1) }, { type: 'blank', wordKey: 'w:b', sid: SID(2) }, { type: 'blank', wordKey: 'w:c', sid: SID(3) },
    { type: 'zh', wordKey: 'w:d', sid: SID(4) },
  ]
  const budget = UNIT_PRACTICE_CONTENT_HEIGHT_PX - UNIT_PRACTICE_FIT_SAFETY_PX
  const items = Object.fromEntries(entries.map(entry => [`${entry.type}:${entry.sid}`, 200]))
  const measure = async () => ({ headPx: budget - 200 * 3 - 60, items, sections: { blank: 30, zh: 30 } })
  const fitted = await fitPracticeByLayout(entries, { unitKey: 'b1-u1', buildHtml: () => '<html><head><style>@page { margin: 21mm 24mm 24mm 24mm; }</style></head><body></body></html>', measure })
  assert('layout fit trims the most numerous type until the measured page holds', fitted?.measured === true
    && fitted.entries.length === 3 && fitted.trimmedForPage.blank === 1 && fitted.entries.at(-1).type === 'zh', JSON.stringify(fitted))
  const fallback = await fitPracticeByLayout(entries, { unitKey: 'b1-u1', buildHtml: () => { throw new Error('no renderer') }, measure })
  assert('layout fit gives way to the estimate when it cannot measure', fallback === null)
  const missing = await fitPracticeByLayout(entries, { unitKey: 'b1-u1', buildHtml: () => '<html></html>', measure: async () => ({ headPx: 0, items: {}, sections: {} }) })
  assert('layout fit gives way when an item was not measured', missing === null)
}

// 6. 接口 POST /api/unit-packs/:unitKey/practice（读包走单元页线程的 store + 可见性过滤）
{
  const { createUnitPackStore } = await import(path.join(rootDir, 'server/unit-pack/store.mjs'))
  const { createUnitPackRoutes } = await import(path.join(rootDir, 'server/unit-pack/routes.mjs'))
  const packRoot = mkdtempSync(path.join(tmpdir(), 'eqb-verify-unit-practice-packs-'))
  try {
    const packStore = createUnitPackStore({ rootDir: packRoot, warn: () => {} })
    const withVisibility = (visibility, unitKey) => ({ ...pack, schema: 'unit-pack-v1', ruleVersion: 'r1', edition: 'pep-2019', visibility,
      unit: { ...pack.unit, unitKey }, built: { at: '2026-12-11T00:00:00Z' }, summary: {} })
    packStore.write('pep-2019', 'b1-u1', withVisibility('staff', 'b1-u1'))
    packStore.write('pep-2019', 'b1-u2', withVisibility('public', 'b1-u2'))
    const calls = []
    const draftPaperStore = {
      createDraftPaperWithBlock: (userId, input) => { calls.push(['new', userId, input]); return { draftPaper: { id: 'draft-paper-new' }, addedBlockId: 'draft-block-1' } },
      addBlockToCurrentDraftPaper: (userId, input) => { calls.push(['current', userId, input]); return { draftPaper: { id: 'draft-paper-cur' }, addedBlockId: 'draft-block-2' } },
    }
    const route = createUnitPackRoutes().find(r => r.method === 'POST' && r.pattern.test('/api/unit-packs/b1-u1/practice'))
    const post = async (unitKey, session, body, { visible = () => true } = {}) => {
      const sent = {}
      const parsed = new URL(`/api/unit-packs/${unitKey}/practice`, 'http://local')
      await route.handle({ request: {}, response: { setHeader() {} }, url: parsed, match: route.pattern.exec(parsed.pathname), context: {
        authMode: 'enforced', session, unitPackStore: packStore, unitPackPublicationReader: () => ({ assetPublication: id => (visible(id) ? {} : null) }),
        draftPaperStore, resolveDataUserId: ctx => ctx.session.userId,
        sendJson: (response, status, payload) => Object.assign(sent, { status, payload }), readJsonBody: async () => body } })
      return sent
    }
    const owner = { role: 'owner', accountKind: 'human', userId: 'owner-1' }
    const member = { role: 'member', accountKind: 'human', userId: 'member-1' }
    assert('a staff pack is not found for a member', (await post('b1-u1', member, {})).status === 404)
    const dry = await post('b1-u1', owner, { counts: { blank: 3, form: 4, zh: 4 }, dryRun: true })
    assert('dryRun reports picked and short counts without writing', dry.status === 200 && dry.payload.picked === 5 && dry.payload.shortBy.form === 3 && calls.length === 0, JSON.stringify(dry))
    const made = await post('b1-u1', owner, { counts: { blank: 3 } })
    const madeInput = calls.at(-1)?.[2]
    assert('default target makes a new titled draft holding one unit-pack-practice block',
      made.status === 201 && made.payload.draftPaperId === 'draft-paper-new' && calls.at(-1)[0] === 'new' && calls.at(-1)[1] === 'owner-1'
      && madeInput.title === '必修第一册 Unit 1 单元词汇练习' && madeInput.kind === 'unit-pack-practice' && madeInput.payload.entries.length === 3, JSON.stringify(made))
    assert('the stored payload is refs only', !JSON.stringify(madeInput.payload).includes('beach'))
    const cur = await post('b1-u2', member, { counts: { blank: 1 }, target: 'current' })
    assert('a member can use a public pack and target current', cur.status === 201 && calls.at(-1)[0] === 'current' && calls.at(-1)[1] === 'member-1')
    assert('bad counts are 400', (await post('b1-u2', member, { counts: { blank: 99 } })).status === 400)
    assert('bad target is 400', (await post('b1-u2', member, { counts: { blank: 1 }, target: 'x' })).status === 400)
    await post('b1-u1', owner, { counts: { blank: 1 }, nameLine: false })
    assert('the route stores nameLine false when the teacher turns the line off', calls.at(-1)[2].payload.nameLine === false)
    await post('b1-u1', owner, { counts: { blank: 1 } })
    assert('the route keeps the line by default', calls.at(-1)[2].payload.nameLine === true)
    assert('a malformed unit key is 404, not 500', (await post('%E0', member, { counts: { blank: 1 } })).status === 404)
    draftPaperStore.addBlockToCurrentDraftPaper = () => { throw Object.assign(new Error('conflict'), { code: 'DRAFT_EDIT_CONFLICT' }) }
    assert('a draft edit conflict is 409', (await post('b1-u2', member, { counts: { blank: 1 }, target: 'current' })).status === 409)
    assert('nothing visible to pick is 422', (await post('b1-u2', member, { counts: { blank: 1 } }, { visible: () => false })).status === 422)
  } finally {
    rmSync(packRoot, { recursive: true, force: true })
  }
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
