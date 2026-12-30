import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { alignGloss } from '../shared/vocabulary-notebook/highlight.mjs'
import { extractNotebookOccurrence } from '../shared/vocabulary-notebook/occurrence.mjs'
import { locateFocusWord } from '../shared/paper-selection/indexText.mjs'
import { anchorFromSelection, indexSourceBlocks, realign } from '../shared/vocabulary-notebook/anchor.mjs'
import { hashPhraseBlock } from '../shared/paper-dictionary/phraseOccurrence.mjs'
import { parseNotebookGloss, parseNotebookHeadword } from '../server/vocabulary-notebook/flashSense.mjs'
import { runRoutes } from '../server/router/index.mjs'
import { createVocabularyNotebookRoutes } from '../server/vocabulary-notebook/routes.mjs'
import { createVocabularyNotebookRuntime } from '../server/vocabulary-notebook/runtime.mjs'
import { createWordReviewRuntime } from '../server/word-review/runtime.mjs'
import { createSourceNames, groupName } from '../server/paper-title/sourceNames.mjs'
import { openOtterDictionary } from '../server/paper-dictionary/otter.mjs'
import { matcher } from './paper-dictionary/dict-update/match.mjs'
import { ensureCanonicalPublicationDatabaseShape } from '../server/paper-canonical/publicationSchema.mjs'
import { createPublicationReader } from '../server/paper-canonical/visibility.mjs'

const rootDir = path.resolve(import.meta.dirname, '..')
let failed = 0
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS ${name}`)
  else {
    failed += 1
    console.log(`FAIL ${name}${detail ? ` ${detail}` : ''}`)
  }
}
async function rejects(work, code) {
  try {
    await work()
    return false
  } catch (error) {
    return error.code === code
  }
}

// ---- pure helpers kept from v1 ------------------------------------------------------------------

check('a short gloss highlights once and not inside a longer word', (() => {
  const ok = alignGloss('研究人员采用了不同的方法来解决这个问题。', '方法')
  const inside = alignGloss('银行开门了。', '行')
  const twice = alignGloss('方法是一种方法。', '方法')
  const many = alignGloss('研究人员采用了不同的方法。', '方法；接近')
  return ok.status === 'ready' && ok.ranges[0].quote === '方法'
    && inside.status === 'unavailable' && twice.status === 'unavailable' && many.status === 'unavailable'
})())
const passage = 'The researchers adopted a different approach to the problem. We slowly approached the village.'
const approachAt = passage.indexOf('approach')
const extracted = extractNotebookOccurrence({ text: passage, groupId: 'reading-a', role: 'passage-body' }, approachAt, approachAt + 8)
check('only the sentence containing the word is saved', extracted.sentenceText.startsWith('The researchers')
  && !extracted.sentenceText.includes('village') && extracted.selectionInSentence.start === approachAt)
check('flash must return one listed sense, not the first by default', parseNotebookGloss('{"gloss":"接近"}', [
  { n: 1, gloss: '方法；办法' }, { n: 2, gloss: '接近' },
]) === '接近' && parseNotebookGloss('{"sense":0}', [{ n: 1, gloss: '站着' }]) === null)
check('an ambiguous form is kept only when flash names one headword', parseNotebookHeadword('{"headword":"finish"}', ['finish', 'finished']) === 'finish'
  && parseNotebookHeadword('{"headword":"ended"}', ['finish', 'finished']) === null)

// ---- anchors use the otter index's coordinates ---------------------------------------------------

// The matcher on main (scripts/paper-dictionary/dict-update) is the one the otter index runs; its rows are
// what listPaperOccurrences returns. A notebook anchor for the same word must be the same coordinates.
const otter = openOtterDictionary(rootDir)
// 换掉几个词条的词典：词条和小卡是同一份数据，要一起换。
const otterWith = (entryById, more = {}) => ({ ...otter, ...more, entryById, wordCardById: entryById })
const matchEntries = new Map()
for (const name of readdirSync(path.join(rootDir, 'server/paper-dictionary/otter-data/entries')).filter(file => file.endsWith('.json'))) {
  const { entryId, kind = 'word', headword, variants = [], forms = [], lists = [], pattern = null } =
    JSON.parse(readFileSync(path.join(rootDir, 'server/paper-dictionary/otter-data/entries', name), 'utf8'))
  matchEntries.set(entryId, { entryId, kind, headword, variants, forms, lists, pattern })
}
const match = matcher(matchEntries)
const tricky = '  “Hi 😀,” she said.  Then the team took a different approach to the problem.'
const trickyAt = tricky.indexOf('approach')
const trickyStream = { streamId: 'g/body', groupId: 'g', role: 'passage-body', text: `Intro line.\n${tricky}`,
  leaves: [{ kind: 'paragraph', id: 'p0', start: 0, end: 11 }, { kind: 'paragraph', id: 'p1', start: 12, end: 12 + tricky.length }] }
const ours = anchorFromSelection(trickyStream, 12 + trickyAt, 12 + trickyAt + 8)
const theirs = match('paper-x', { raw: tricky, groupId: 'g', kind: 'paragraph', id: 'p1', hash: hashPhraseBlock(tricky) })
  .find(row => row.surface === 'approach')
check('anchor equals the otter matcher row (sentence from 1, code points, blockHash)',
  theirs && ours.anchor.sentence === theirs.sentence && ours.anchor.start === theirs.start && ours.anchor.end === theirs.end
  && ours.anchor.sentenceStart === theirs.sentenceStart && ours.anchor.blockHash === theirs.blockHash
  && ours.anchor.paragraphId === 'p1', JSON.stringify({ ours: ours.anchor, theirs }))

// ---- runtime fixtures ----------------------------------------------------------------------------

const dir = mkdtempSync(path.join(tmpdir(), 'eqb-notebook-'))
function database(file) {
  return () => {
    const db = new DatabaseSync(path.join(dir, file))
    db.exec('PRAGMA foreign_keys = ON')
    return db
  }
}
const textA = 'The researchers adopted a different approach to the problem. The second approach worked.'
const firstAt = textA.indexOf('approach')
const secondAt = textA.lastIndexOf('approach')
function paperFixture({ paperId = 'paper-a', revision = 'rev-1', body = textA, title = '2026 届高三一模英语', extraB = 'Another approach appeared.' } = {}) {
  return {
    source: {
      paperId,
      sourceRevision: revision,
      streams: [
        { streamId: 'reading-a/body', text: body, role: 'passage-body', groupId: 'reading-a', flow: true,
          leaves: [{ kind: 'paragraph', id: 'para-a1', start: 0, end: body.length }] },
        { streamId: 'reading-b/body', text: extraB, role: 'passage-body', groupId: 'reading-b', flow: true,
          leaves: [{ kind: 'paragraph', id: 'para-b1', start: 0, end: extraB.length }] },
        { streamId: 'reading-a/question/q1/option/B', text: 'a new approach', role: 'option', groupId: 'reading-a',
          leaves: [{ kind: 'option', id: 'q1:B', start: 0, end: 14 }] },
      ],
    },
    paperTitle: title,
    publicationDigest: null,
    versionName: 'v1',
    groups: new Map([['reading-a', { order: 0 }], ['reading-b', { order: 1 }]]),
  }
}
const papers = new Map([['paper-a', paperFixture()], ['paper-b', paperFixture({ paperId: 'paper-b', title: '2025 二模', body: 'Their approach was new.' })]])
let senseCalls = 0
let translateCalls = 0
let index = null
// The notebook asks for one place at a time (BUB-587): the whole-paper read held the event loop 200–300 ms in production.
// The test indexes below state a whole paper; the notebook only ever gets its blocks and one block's rows.
const placeReads = whole => whole && {
  ...whole,
  listPaperOccurrences() { throw new Error('the notebook must not read a whole paper') },
  listPaperBlocks: (...args) => whole.listPaperOccurrences(...args)?.blocks ?? null,
  listBlockOccurrences: (paperId, blockKey, ...args) => whole.listPaperOccurrences(paperId, ...args)?.rows.filter(row => row.blockKey === blockKey) ?? null,
}
// BUB-646: names are read when shown, from the paper index in the server.
const sourceNames = createSourceNames({ titleOf: paperId => papers.get(paperId)?.paperTitle ?? null })
function makeRuntime(file, extra = {}) {
  return createVocabularyNotebookRuntime({
    sourceNames,
    rootDir: dir,
    openUserDatabase: database(file),
    loadPaper: (paperId) => {
      const paper = papers.get(paperId)
      if (!paper) throw Object.assign(new Error('Publication not found'), { code: 'PUBLICATION_NOT_FOUND', status: 404 })
      return paper
    },
    lookupWord: (surface) => ({
      lexicalKey: `lemma:${surface.toLowerCase()}`, headword: surface, lexicalStrategy: 'dictionary', dictionaryVersion: 'test',
      pronunciations: [], candidates: [{ n: 1, gloss: '方法' }, { n: 2, gloss: '接近' }],
    }),
    pickSense: async () => { senseCalls += 1; return { gloss: '方法' } },
    translate: async () => { translateCalls += 1; return { results: [{ translation: '研究人员采用了不同的方法来解决这个问题。' }] } },
    getOtterDictionary: () => otter,
    getOtterIndex: () => placeReads(index),
    ...extra,
  })
}
function v1Body(streamId, start, end, selectedText, mutation, paperId = 'paper-a', revision = 'rev-1') {
  return { schemaVersion: 'vocabulary-notebook-add-v1', clientMutationId: mutation, paperId, sourceRevision: revision,
    segments: [{ streamId, start, end, selectedText }] }
}
const runtime = makeRuntime('user.sqlite')
const viewer = { staff: false, answers: false }

// ---- adding and word identity ---------------------------------------------------------------------

const first = await runtime.add('local', v1Body('reading-a/body', firstAt, firstAt + 8, 'approach', 'mutation-approach'))
const again = await runtime.add('local', v1Body('reading-a/body', firstAt, firstAt + 8, 'approach', 'mutation-approach'))
let savedPlace = null
await runtime.add('local', v1Body('reading-a/body', firstAt, firstAt + 8, 'approach', 'mutation-place'), { onSaved: place => { savedPlace = place } })
check('a save hands back the passage it came from (cove finds)', savedPlace?.groupId && savedPlace.text().includes('approach') && savedPlace.entryIds() instanceof Set)
const second = await runtime.add('local', v1Body('reading-a/body', secondAt, secondAt + 8, 'approach', 'mutation-second'))
const otherPassage = await runtime.add('local', v1Body('reading-b/body', 8, 16, 'approach', 'mutation-b'))
const otherPaper = await runtime.add('local', v1Body('reading-a/body', 6, 14, 'approach', 'mutation-paper-b', 'paper-b'))
check('the same occurrence is saved once', first.created && !again.created && first.contextId === again.contextId)
check('one word across passages and papers (otter entry id)', second.entryId === first.entryId
  && otherPassage.entryId === first.entryId && otherPaper.entryId === first.entryId)
const wordsPage = runtime.listWords('local', {}, { viewer })
check('words list merges across papers and uses the otter entry', wordsPage.total === 1
  && wordsPage.items[0].entryId === 'w:approach' && wordsPage.items[0].occurrenceCount === 4 && wordsPage.items[0].paperCount === 2
  && wordsPage.items[0].frequency?.gaokao > 0)
check('gloss comes from the dictionary, first sense pending when the occurrence is not judged',
  wordsPage.items[0].gloss.text === otter.entryById('w:approach').senses[0].glossZh && wordsPage.items[0].gloss.pending === true)
check('state check reports the saved occurrence', (await runtime.selectionState('local', v1Body('reading-a/body', firstAt, firstAt + 8, 'approach', `state-${randomUUID()}`))).state === 'occurrence-exists')
check('state check reports the word for another occurrence of it', (await runtime.selectionState('local',
  v1Body('reading-a/question/q1/option/B', 6, 14, 'approach', `state-${randomUUID()}`))).state === 'entry-exists')
check('an over-long mutation id is rejected', await rejects(() => runtime.selectionState('local',
  v1Body('reading-a/body', firstAt, firstAt + 8, 'approach', `state-${'x'.repeat(90)}`)), 'NOTEBOOK_REQUEST_INVALID'))
check('half a word is rejected', await rejects(() => runtime.add('local', v1Body('reading-a/body', firstAt, firstAt + 4, 'appr', 'mutation-half')), 'NOTEBOOK_NOT_A_WORD'))
check('a client cannot supply its own user id', await rejects(() => runtime.add('local',
  { ...v1Body('reading-a/body', firstAt, firstAt + 8, 'approach', 'mutation-extra'), userId: 'other' }), 'NOTEBOOK_REQUEST_INVALID'))
check('a stale revision is refused', await rejects(() => runtime.add('local',
  v1Body('reading-a/body', firstAt, firstAt + 8, 'approach', 'mutation-stale', 'paper-a', 'rev-0')), 'NOTEBOOK_SOURCE_MISMATCH'))

// v2 anchors (what the vocabulary table and listening notebook send).
const optionAnchor = { groupId: 'reading-a', blockKind: 'option', questionId: 'q1', optionLabel: 'B', sentence: 1, start: 6, end: 14 }
const v2 = await runtime.add('local', { schemaVersion: 'vocabulary-notebook-add-v2', clientMutationId: 'mutation-v2-option',
  item: { paperId: 'paper-a', anchor: optionAnchor, entryId: 'w:approach', senseId: 'w:approach#s1' } })
check('v2 anchor item saves to the same word with its sense', v2.created && v2.wordId === first.entryId)
check('a wrong entry id for a word is refused', await rejects(() => runtime.add('local', { schemaVersion: 'vocabulary-notebook-add-v2',
  clientMutationId: 'mutation-v2-wrong', item: { paperId: 'paper-a', anchor: { ...optionAnchor, start: 2, end: 5 }, entryId: 'w:not-a-real-entry' } }), 'NOTEBOOK_ENTRY_MISMATCH'))
const batch = await runtime.addBatch('local', { schemaVersion: 'vocabulary-notebook-batch-v1', clientMutationId: 'batch-one',
  items: [
    { paperId: 'paper-a', anchor: { groupId: 'reading-a', paragraphId: 'para-a1', blockKind: 'paragraph', sentence: 1, start: 4, end: 15 } },
    { paperId: 'paper-a', anchor: { groupId: 'reading-a', paragraphId: 'para-a1', blockKind: 'paragraph', sentence: 9, start: 0, end: 3 } },
    { paperId: 'paper-a', anchor: { source: 'listening', groupId: 'listening-1', segmentId: 'seg-1', sentenceId: 's3',
      sentenceText: 'I can’t find my keys anywhere.', start: 16, end: 20, audio: { startMs: 3200, endMs: 5100 } } },
  ] })
check('batch reports each item on its own', batch.results.length === 3 && batch.results[0].created
  && batch.results[1].error?.code === 'NOTEBOOK_ANCHOR_INVALID' && batch.results[2].created)
const keys = runtime.listWords('local', { q: 'keys' }, { viewer }).items[0]
check('listening source keeps segment, sentence and audio seconds', keys?.latest?.focus?.kind === 'listening'
  && keys.latest.focus.audio?.startMs === 3200 && keys.latest.focus.sentenceId === 's3')
check('batch replays per item', (await runtime.addBatch('local', { schemaVersion: 'vocabulary-notebook-batch-v1', clientMutationId: 'batch-one',
  items: [{ paperId: 'paper-a', anchor: { groupId: 'reading-a', paragraphId: 'para-a1', blockKind: 'paragraph', sentence: 1, start: 4, end: 15 } }] }))
  .results[0].created === false)
check('a batch over 50 items is refused', await rejects(() => runtime.addBatch('local', { schemaVersion: 'vocabulary-notebook-batch-v1',
  clientMutationId: 'batch-big', items: Array.from({ length: 51 }, () => ({ paperId: 'paper-a', anchor: optionAnchor })) }), 'NOTEBOOK_LIMIT'))

// ---- list views, pagination, marks ----------------------------------------------------------------

const before = senseCalls + translateCalls
await runtime.listPaper('local', 'paper-a', { viewer })
runtime.listPapers('local')
check('reading lists does not call a model', senseCalls + translateCalls === before)
const page1 = runtime.listWords('local', { sort: 'alpha', limit: '2' }, { viewer })
const page2 = runtime.listWords('local', { sort: 'alpha', limit: '2', cursor: page1.nextCursor }, { viewer })
check('words paginate with a cursor', page1.items.length === 2 && page1.nextCursor && page2.items.length === page1.total - 2
  && !page2.items.some(item => page1.items.some(other => other.wordId === item.wordId)))
check('words filter by paper', runtime.listWords('local', { paperId: 'paper-b' }, { viewer }).items.every(item => item.paperCount >= 1)
  && runtime.listWords('local', { paperId: 'paper-b' }, { viewer }).total === 1)
const list = runtime.listPapers('local').papers
check('paper list title comes from the current paper', list.find(item => item.paperId === 'paper-a')?.paperTitle === '2026 一模'
  && list.find(item => item.paperId === 'paper-b')?.entryCount === 1)

// BUB-646: a saved word keeps ids only, and nothing a student reads shows an id, a placeholder or the paper's
// printed instructions: every way to save (selection v1, one anchor v2, batch, listening), every place that shows it,
// with and without a readable title.
const REAL_PAPER = 'paper-gaokao-2021-eight-provinces-jan'
const REAL_GROUP = 'group-2021-eight-provinces-jan-cloze'
const instruction = '第三部分 语言运用 阅读下面短文，从每题所给的 A、B、C、D 四个选项中选出可以填入空白处的最佳选项。'
const realPaper = paperFixture({ paperId: REAL_PAPER, title: instruction })
for (const stream of realPaper.source.streams) if (stream.groupId === 'reading-a') stream.groupId = REAL_GROUP
realPaper.groups = new Map([[REAL_GROUP, { order: 0 }], ['reading-b', { order: 1 }]])
const realAnchor = (sentence, start, end) => ({ groupId: REAL_GROUP, paragraphId: 'para-a1', blockKind: 'paragraph', sentence, start, end })
for (const [title, expected] of [['2021 年普通高等学校招生全国统一考试适应性考试（八省联考）', '2021 八省联考 1 月'], [null, '2021 八省联考 1 月']]) {
  const file = `source-names-${title ? 'title' : 'none'}.sqlite`
  papers.set(REAL_PAPER, realPaper)
  const shown = makeRuntime(file, { sourceNames: createSourceNames({ titleOf: () => title }) })
  await shown.add('local', v1Body('reading-a/body', firstAt, firstAt + 8, 'approach', 'names-v1', REAL_PAPER))
  await shown.add('local', { schemaVersion: 'vocabulary-notebook-add-v2', clientMutationId: 'names-v2',
    item: { paperId: REAL_PAPER, anchor: realAnchor(1, 4, 15) } })
  const saved = await shown.addBatch('local', { schemaVersion: 'vocabulary-notebook-batch-v1', clientMutationId: 'names-batch', items: [
    { paperId: REAL_PAPER, anchor: realAnchor(2, 4, 10) },
    { paperId: REAL_PAPER, anchor: { source: 'listening', groupId: 'listening-1', segmentId: 'seg-1', sentenceId: 's3',
      sentenceText: 'I can’t find my keys anywhere.', start: 16, end: 20, audio: { startMs: 3200, endMs: 5100 } } },
  ] })
  const db = database(file)()
  const stored = db.prepare('SELECT DISTINCT paper_title AS title, group_label AS label FROM vocabulary_notebook_occurrences').all()
  db.close()
  const words = shown.listWords('local', {}, { viewer })
  const views = [words, shown.listPapers('local'), await shown.listPaper('local', REAL_PAPER, { viewer }), await shown.marks('local', REAL_PAPER, { viewer })]
  for (const item of words.items) views.push(await shown.getWordDetail('local', item.wordId, { viewer }))
  const names = []
  const collect = value => {
    if (!value || typeof value !== 'object') return
    for (const [key, inner] of Object.entries(value)) {
      if (typeof inner === 'string' && ['paperTitle', 'groupTitle', 'groupLabel', 'label'].includes(key)) names.push(inner)
      else collect(inner)
    }
  }
  views.forEach(collect)
  for (const label of Object.values(views[3].groups)) names.push(label)
  check(`every saved word stores ids only (${title ? 'title known' : 'no title'})`, saved.results.every(item => item.created)
    && stored.length === 1 && stored[0].title === '' && stored[0].label === '', JSON.stringify({ saved, stored }))
  check(`names shown are the paper and the question type (${title ? 'title known' : 'no title'})`,
    JSON.stringify([...new Set(names)].sort()) === JSON.stringify([expected, '完形填空', '听力'].sort()), JSON.stringify([...new Set(names)]))
}
check('an unknown paper or group never shows its id', createSourceNames().sourceLabel({ paperId: 'paper-mock-somewhere-2026-03', groupId: 'group-x-unknown' }) === '2026 模拟卷'
  && createSourceNames({ titleOf: () => { throw new Error('index closed') } }).paperName('paper-gaokao-2024-national-a') === '2024 全国甲卷' && groupName('') === '')
for (const title of ['paper-mock-somewhere-2026-03', 'paper', '未命名试卷', '第三部分 语言运用（共两节，满分 30 分）', '第一节 阅读下列短文，从每题所给的选项中选出最佳选项', '阅读下面短文，在空白处填入适当的内容',
  '第II卷 阅读', '第Ⅱ卷 阅读', '第二卷 短文改错', '第II卷 七选五', '第二卷 第一节', '第1卷 第二部分 阅读', '第 二 节 完形', '第六节', '听力部分', '完形填空', '语言知识运用']) {
  check(`a placeholder title is not shown (${title})`, createSourceNames({ titleOf: () => title }).paperName('paper-mock-somewhere-2026-03') === '2026 模拟卷')
}
for (const title of ['第二卷 2026届高三名校联考', '第1卷 名校联考']) {
  check(`a real title that starts with a volume number is kept (${title})`, createSourceNames({ titleOf: () => title }).paperName('paper-mock-somewhere-2026-03') !== '2026 模拟卷')
}
{
  const secret = makeRuntime('source-names-closed.sqlite', { sourceNames: createSourceNames({ titleOf: () => '2026 杭州一模' }) })
  const closed = await secret.listPaper('local', 'paper-mock-zhejiang-hangzhou-2026-03', { viewer })
  check('the name of a paper the reader cannot open, with nothing saved from it, is not told',
    !closed.available && !JSON.stringify(closed).includes('杭州'), JSON.stringify(closed))
  const paperId = 'paper-mock-zhejiang-hangzhou-2026-03'
  const answers = []
  const ask = async run => { try { answers.push(await run()) } catch (error) { answers.push({ code: error.code, message: error.message }) } }
  await ask(() => secret.marks('local', paperId, { viewer }))
  await ask(() => secret.add('local', v1Body('reading-a/body', 0, 5, 'three', 'closed-v1', paperId)))
  await ask(() => secret.add('local', { schemaVersion: 'vocabulary-notebook-add-v2', clientMutationId: 'closed-v2', item: { paperId, anchor: realAnchor(1, 4, 15) } }))
  await ask(() => secret.addBatch('local', { schemaVersion: 'vocabulary-notebook-batch-v1', clientMutationId: 'closed-batch', items: [{ paperId, anchor: { source: 'listening',
    groupId: 'listening-1', segmentId: 'seg-1', sentenceId: 's3', sentenceText: 'I can’t find my keys anywhere.', start: 16, end: 20, audio: { startMs: 3200, endMs: 5100 } } }] }))
  await ask(() => secret.listPapers('local'))
  await ask(() => secret.listWords('local', {}, { viewer }))
  await ask(() => createWordReviewRuntime({ openUserDatabase: database('source-names-closed.sqlite'),
    sourceNames: createSourceNames({ titleOf: () => '2026 杭州一模' }), glossOf: secret.glossFor }).queue('local', { viewer }))
  check('no notebook or review answer tells the name either, and nothing can be saved from that paper', answers.length === 7
    && !JSON.stringify(answers).includes('杭州') && answers[4].papers.length === 0 && answers[5].total === 0 && answers[6].cards.length === 0, JSON.stringify(answers))
}
papers.delete(REAL_PAPER)

// BUB-497: the paper list reads the reader's publication rows, never a paper's files; availability follows
// who is asking, and every other field stays as it was.
const bank = new DatabaseSync(':memory:')
ensureCanonicalPublicationDatabaseShape(bank)
const publish = (paperId, visibility) => bank.prepare(`INSERT OR REPLACE INTO canonical_paper_publications
  (paper_id, version_name, source_asset_version, publication_digest, visibility, is_current) VALUES (?, 'v1', 1, ?, ?, 1)`)
  .run(paperId, `sha256:${paperId}`, visibility)
publish('paper-a', 'public')
publish('paper-b', 'staff')
let paperLoads = 0
const listedBy = actor => makeRuntime('user.sqlite', {
  loadPaper: () => { paperLoads += 1; throw new Error('the list must not load a paper') },
  paperAccess: ids => {
    const reader = createPublicationReader(bank, actor)
    reader.preloadCurrent(ids, 200)
    return new Map(ids.map(id => [id, reader.resolveReadablePublication(id) ? 'open' : 'closed']))
  },
}).listPapers('local').papers
const student = { session: { role: 'member', accountKind: 'human' } }
const staffActor = { session: { role: 'owner', accountKind: 'human' } }
const availability = papersList => Object.fromEntries(papersList.map(item => [item.paperId, item.available]))
const asStudent = listedBy(student)
check('a student sees the staff-only soft-published paper as not openable', JSON.stringify(availability(asStudent))
  === JSON.stringify({ 'paper-a': true, 'paper-b': false }))
check('staff can open both', JSON.stringify(availability(listedBy(staffActor))) === JSON.stringify({ 'paper-a': true, 'paper-b': true }))
const counts = papersList => JSON.stringify(papersList.map(({ paperId, entryCount, occurrenceCount, lastAddedAt }) =>
  [paperId, entryCount, occurrenceCount, lastAddedAt]))
check('counts and order are unchanged', counts(asStudent) === counts(list))
check('the title does not depend on who is asking', asStudent.every(item => item.paperTitle
  === list.find(other => other.paperId === item.paperId).paperTitle))
publish('paper-a', 'withdrawn')
check('a withdrawn paper lists as not openable', listedBy(staffActor).find(item => item.paperId === 'paper-a').available === false)
publish('paper-a', 'staff')
check('public to staff-only: closed for students, open for staff',
  listedBy(student).find(item => item.paperId === 'paper-a').available === false
  && listedBy(staffActor).find(item => item.paperId === 'paper-a').available === true)
check('the list never loads a paper', paperLoads === 0)
bank.close()
const detail = await runtime.listPaper('local', 'paper-a', { viewer })
const entryA = detail.revisions[0].groups.find(group => group.groupLabel === '阅读 A').entries.find(entry => entry.headword === 'approach')
check('per-paper view keeps the v1 shape with focus params', entryA.contexts.length === 3
  && entryA.contexts.every(context => context.alignment === 'exact' && context.focus?.sentence >= 1))
const marked = await runtime.marks('local', 'paper-a', { viewer })
check('marks list every exact occurrence on the current paper', marked.marks.length >= 5 && marked.marks.every(mark => mark.anchor.blockHash))
check('marks carry gloss, group title and a mastery slot', marked.marks.every(mark => mark.gloss && 'pending' in mark.gloss
  && mark.groupTitle === marked.groups[mark.groupId] && mark.mastery === null) && marked.groups['reading-a'] === '阅读 A')
check('contexts give the span in UTF-16 and code points and the group title', entryA.contexts.every(context =>
  context.source.groupTitle === '阅读 A' && context.source.spanCodePoints?.start === context.anchor.start
  && context.source.sentenceText.slice(context.source.selectionInSentence.start, context.source.selectionInSentence.end) === 'approach'))
const withFrequency = makeRuntime('user.sqlite', {
  frequencyReader: ids => new Map(ids.map(id => [id, { gaokao: 30, mock: 395, papers: 25, realPapers: 37, byYear: { 2024: 2 }, years: [2024] }])),
  masteryReader: (_user, ids) => new Map(ids.map(id => [id, 'known'])),
})
const badge = withFrequency.listWords('local', { mastery: 'known' }, { viewer }).items[0]
check('frequency reader gives the n/37 badge figures; mastery filter works when a reader is set',
  badge.frequency.papers === 25 && badge.frequency.realPapers === 37 && badge.mastery === 'known'
  && withFrequency.listWords('local', { mastery: 'new' }, { viewer }).total === 0)

// ---- re-alignment after a repair -------------------------------------------------------------------

papers.set('paper-a', paperFixture({ revision: 'rev-2', body: `A new opening sentence. ${textA}`, title: '2026 届高三一模英语（修订）' }))
const moved = await runtime.listPaper('local', 'paper-a', { viewer })
const movedEntry = moved.revisions[0].groups.find(group => group.groupId === 'reading-a').entries.find(entry => entry.headword === 'approach')
check('a repaired paragraph moves the sentence index, not the word', movedEntry.contexts.filter(context => context.source.groupId === 'reading-a'
  && context.anchor.blockKind === 'paragraph').every(context => context.alignment === 'moved' && context.anchor.sentence >= 2)
  && moved.paperTitle.includes('修订'))
check('re-adding the same place after a repair is not a duplicate', !(await runtime.add('local',
  v1Body('reading-a/body', 24 + firstAt, 24 + firstAt + 8, 'approach', 'mutation-after-repair', 'paper-a', 'rev-2'))).created)
papers.set('paper-a', paperFixture({ revision: 'rev-3', body: 'Researchers took another route to the problem. The second approach worked.' }))
const changed = await runtime.listPaper('local', 'paper-a', { viewer })
const changedContexts = changed.revisions[0].groups.find(group => group.groupId === 'reading-a').entries.flatMap(entry => entry.contexts)
check('a rewritten sentence falls back to paragraph level, the untouched one stays',
  changedContexts.some(context => context.alignment === 'paragraph' && context.focus && context.focus.sentence === undefined)
  && changedContexts.some(context => context.alignment === 'moved' || context.alignment === 'exact'))
papers.delete('paper-b')
const gone = await runtime.listPaper('local', 'paper-b', { viewer })
check('a withdrawn paper keeps its words but no way back', gone.available === false
  && gone.revisions[0].groups[0].entries[0].contexts[0].focus === null)
papers.set('paper-b', paperFixture({ paperId: 'paper-b', title: '2025 二模', body: 'Their approach was new.' }))

papers.set('paper-a', paperFixture())

// ---- delete semantics --------------------------------------------------------------------------------

const scoped = runtime.deleteEntry('local', first.entryId, { paperId: 'paper-b' })
check('deleting a word in one paper keeps its other papers and reports what is left', scoped.deleted && scoped.remainingContexts > 0
  && !scoped.entryRemoved && runtime.listWords('local', { paperId: 'paper-b' }, { viewer }).total === 0)
const removed = runtime.deleteContext('local', second.contextId)
check('deleting one context keeps the others', removed.deleted && !removed.entryRemoved)
check('replaying a deleted save does not recreate it', await rejects(() => runtime.add('local',
  v1Body('reading-a/body', secondAt, secondAt + 8, 'approach', 'mutation-second')), 'NOTEBOOK_MUTATION_CONSUMED'))

const notebookRoutes = createVocabularyNotebookRoutes()
async function call(userId, method, url, headers = {}) {
  const request = { method, headers: { host: 'localhost:5173', ...headers } }
  let status
  let body
  const response = { writeHead(code) { status = code }, end(json) { body = JSON.parse(json) } }
  await runRoutes(notebookRoutes, { request, response, url: new URL(`http://localhost:5173${url}`),
    context: { authMode: 'enforced', session: { userId }, vocabularyNotebook: runtime } })
  return { status, body }
}
check('cross-site deletion is forbidden', (await call('local', 'DELETE', `/api/vocabulary-notebook/contexts/${first.contextId}`,
  { origin: 'https://unrelated.test' })).status === 403)
check('another member cannot read or delete this word', (await call('other', 'GET', `/api/vocabulary-notebook/words/${first.entryId}`)).status === 404
  && (await call('other', 'DELETE', `/api/vocabulary-notebook/entries/${first.entryId}`)).status === 404
  && (await call('other', 'GET', '/api/vocabulary-notebook/words')).body.total === 0)
const wordRoute = await call('local', 'GET', `/api/vocabulary-notebook/words/${first.entryId}`)
check('word detail groups occurrences by paper', wordRoute.status === 200 && wordRoute.body.papers.length === 1
  && wordRoute.body.word.entryId === 'w:approach')
check('marks of a paper that cannot be read is a 404', (await call('local', 'GET', '/api/vocabulary-notebook/papers/paper-zzz/marks')).status === 404)
const deleteWord = await call('local', 'DELETE', `/api/vocabulary-notebook/entries/${first.entryId}`, { origin: 'http://localhost:5173' })
check('deleting the whole word removes every occurrence', deleteWord.status === 200 && deleteWord.body.entryRemoved === true)

// ---- v1 → v2 backfill ---------------------------------------------------------------------------------

// The v1 schema as it was on main before storage v2 (server/vocabulary-notebook/store.mjs at 2269b125).
const V1_SCHEMA = `
    CREATE TABLE IF NOT EXISTS vocabulary_notebook_entries (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      paper_id TEXT NOT NULL,
      source_revision TEXT NOT NULL,
      group_id TEXT NOT NULL,
      lexical_key TEXT NOT NULL,
      headword TEXT NOT NULL,
      lexical_strategy TEXT NOT NULL,
      dictionary_version TEXT,
      pronunciation_json TEXT NOT NULL,
      paper_title TEXT NOT NULL,
      group_label TEXT NOT NULL,
      group_order INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_added_at TEXT NOT NULL,
      UNIQUE (user_id, paper_id, source_revision, group_id, lexical_key)
    );
    CREATE TABLE IF NOT EXISTS vocabulary_notebook_contexts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      paper_id TEXT NOT NULL,
      source_revision TEXT NOT NULL,
      group_id TEXT NOT NULL,
      stream_id TEXT NOT NULL,
      start_offset INTEGER NOT NULL,
      end_offset INTEGER NOT NULL,
      selected_text TEXT NOT NULL,
      sentence_start INTEGER NOT NULL,
      sentence_end INTEGER NOT NULL,
      sentence_text TEXT NOT NULL,
      sentence_digest TEXT NOT NULL,
      selection_start INTEGER NOT NULL,
      selection_end INTEGER NOT NULL,
      source_kind TEXT NOT NULL,
      role TEXT NOT NULL,
      publication_digest TEXT,
      source_projection_version TEXT NOT NULL,
      segmentation_version TEXT NOT NULL,
      group_order INTEGER NOT NULL,
      stream_order INTEGER NOT NULL,
      gloss_zh TEXT,
      translation_zh TEXT,
      target_ranges_json TEXT NOT NULL,
      gloss_status TEXT NOT NULL,
      translation_status TEXT NOT NULL,
      alignment_status TEXT NOT NULL,
      alignment_method TEXT,
      policy_version TEXT NOT NULL,
      error_code TEXT,
      retryable INTEGER NOT NULL,
      record_version INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (user_id, paper_id, source_revision, group_id, stream_id, start_offset, end_offset)
    );
    CREATE TABLE IF NOT EXISTS vocabulary_notebook_mutations (
      user_id TEXT NOT NULL,
      client_mutation_id TEXT NOT NULL,
      context_id TEXT NOT NULL,
      body_digest TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, client_mutation_id)
    );
    CREATE INDEX IF NOT EXISTS idx_notebook_entries_user_paper
      ON vocabulary_notebook_entries(user_id, paper_id, group_order, id);
    CREATE INDEX IF NOT EXISTS idx_notebook_contexts_entry
      ON vocabulary_notebook_contexts(user_id, entry_id, stream_order, start_offset);
`

// v1 rows as v1 really wrote them: extractNotebookOccurrence over the whole stream (sentences keep outer spaces).
function seedLegacy(file) {
  const legacyDb = database(file)()
  legacyDb.exec(V1_SCHEMA)
  const legacyEntry = (id, paperId, revision, created) => legacyDb.prepare(`
    INSERT INTO vocabulary_notebook_entries (id, user_id, paper_id, source_revision, group_id, lexical_key, headword, lexical_strategy,
      dictionary_version, pronunciation_json, paper_title, group_label, group_order, created_at, updated_at, last_added_at)
    VALUES (?, 'local', ?, ?, 'reading-a', 'surface:approach', 'approach', 'surface', NULL, '[]', '旧卷名', 'A篇', 0, ?, ?, ?)`)
    .run(id, paperId, revision, created, created, created)
  const legacyRow = (id, entry, paperId, revision, text, start, created) => {
    const v1 = extractNotebookOccurrence({ text, groupId: 'reading-a', role: 'passage-body' }, start, start + 8)
    legacyDb.prepare(`
      INSERT INTO vocabulary_notebook_contexts (id, user_id, entry_id, paper_id, source_revision, group_id, stream_id, start_offset, end_offset,
        selected_text, sentence_start, sentence_end, sentence_text, sentence_digest, selection_start, selection_end, source_kind, role,
        publication_digest, source_projection_version, segmentation_version, group_order, stream_order, gloss_zh, translation_zh,
        target_ranges_json, gloss_status, translation_status, alignment_status, policy_version, retryable, record_version, created_at, updated_at)
      VALUES (?, 'local', ?, ?, ?, 'reading-a', 'reading-a/body', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sentence', 'passage-body', NULL, 'v', 'v', 0, 0,
        NULL, NULL, '[]', 'failed', 'failed', 'unavailable', 'notebook-highlight-v1', 1, 1, ?, ?)`)
      .run(id, entry, paperId, revision, v1.wordStart, v1.wordEnd, v1.surface, v1.sentenceStart, v1.sentenceEnd, v1.sentenceText,
        v1.sentenceDigest, v1.selectionInSentence.start, v1.selectionInSentence.end, created, created)
    return v1
  }
  legacyEntry('old-1', 'paper-a', 'rev-1', '2026-12-01T00:00:00.000Z')
  legacyEntry('old-2', 'paper-a', 'rev-0', '2026-12-02T00:00:00.000Z')
  legacyEntry('old-3', 'paper-b', 'rev-1', '2026-12-03T00:00:00.000Z')
  const first = legacyRow('ctx-1', 'old-1', 'paper-a', 'rev-1', textA, firstAt, '2026-12-01T00:00:00.000Z')
  const oldText = 'The second approach worked. An old closing line.'
  const second = legacyRow('ctx-2', 'old-2', 'paper-a', 'rev-0', oldText, oldText.indexOf('approach'), '2026-12-02T00:00:00.000Z')
  legacyRow('ctx-3', 'old-3', 'paper-b', 'rev-1', 'Their approach was new.', 6, '2026-12-03T00:00:00.000Z')
  legacyDb.close()
  return [first, second]
}
papers.set('paper-a', paperFixture())
const seeded = seedLegacy('legacy.sqlite')
check('the v1 fixture has the real outer spaces', seeded.every(item => item.sentenceText !== item.sentenceText.trim()))
const legacyRuntime = makeRuntime('legacy.sqlite')
const migrated = legacyRuntime.listWords('local', {}, { viewer })
check('v1 entries of one word on several papers and versions become one word with every context',
  migrated.total === 1 && migrated.items[0].occurrenceCount === 3 && migrated.items[0].entryId === 'w:approach')
const migratedPaper = await legacyRuntime.listPaper('local', 'paper-a', { viewer })
const migratedContexts = migratedPaper.revisions[0].groups[0].entries[0].contexts
check('v1 contexts keep their ids and get anchors on first read (current and older version)',
  migratedContexts.map(context => context.id).sort().join() === 'ctx-1,ctx-2'
  && migratedContexts.every(context => ['exact', 'moved'].includes(context.alignment) && context.anchor?.paragraphId === 'para-a1'))
legacyRuntime.deleteContext('local', 'ctx-3')
const restarted = makeRuntime('legacy.sqlite')
check('a restart does not copy deleted v1 rows again', restarted.listWords('local', {}, { viewer }).items[0].occurrenceCount === 2)

// A lemma:/surface: v1 word whose sense the index knows: converting it must not be undone on the next read.
seedLegacy('legacy-sense.sqlite')
{
  const paperBlock = [...indexSourceBlocks(papers.get('paper-a').source).values()].find(item => item.blockId === 'para-a1')
  const rows = match('paper-a', { raw: paperBlock.text, groupId: 'reading-a', kind: 'paragraph', id: 'para-a1', hash: hashPhraseBlock(paperBlock.text) })
  index = { ready: true, generation: 2, listPaperOccurrences: () => ({
    blocks: [{ blockKey: 'b1', groupId: 'reading-a', blockKind: 'paragraph', paragraphId: 'para-a1', text: paperBlock.text, blockHash: hashPhraseBlock(paperBlock.text) }],
    rows: rows.map(row => ({ ...row, blockKey: 'b1', senseId: row.surface === 'approach' ? 'w:approach#s1' : null, senseSource: 'agent', ambiguous: false })),
  }) }
  const senseRuntime = makeRuntime('legacy-sense.sqlite')
  await senseRuntime.listPaper('local', 'paper-a', { viewer })
  const again = await senseRuntime.marks('local', 'paper-a', { viewer })
  const readd = await senseRuntime.add('local', v1Body('reading-a/body', firstAt, firstAt + 8, 'approach', 'mutation-legacy-readd'))
  check('a converted v1 context with a found sense stays exact on later reads and is not saved twice',
    again.marks.length === 2 && again.paragraphMarks.length === 0 && again.marks.every(mark => mark.senseId === 'w:approach#s1')
    && readd.created === false && readd.contextId === 'ctx-1', JSON.stringify({ marks: again.marks.length, para: again.paragraphMarks.length }))
  index = null
}

// ---- otter index path gives the same identity as the git dictionary path -------------------------------

const indexDb = 'indexed.sqlite'
const gitRuntime = makeRuntime(indexDb)
const viaGit = await gitRuntime.add('local', v1Body('reading-a/body', firstAt, firstAt + 8, 'approach', 'mutation-git'))
const blocks = indexSourceBlocks(papers.get('paper-a').source)
const block = [...blocks.values()].find(item => item.blockId === 'para-a1')
const indexRows = match('paper-a', { raw: block.text, groupId: 'reading-a', kind: 'paragraph', id: 'para-a1', hash: hashPhraseBlock(block.text) })
index = {
  ready: true,
  generation: 1,
  listPaperOccurrences: () => ({
    blocks: [{ blockKey: 'b1', groupId: 'reading-a', blockKind: 'paragraph', paragraphId: 'para-a1', text: block.text, blockHash: hashPhraseBlock(block.text) }],
    rows: indexRows.map(row => ({ ...row, blockKey: 'b1', senseId: row.surface === 'approach' && row.sentence === 2 ? 'w:approach#s1' : null, senseSource: 'agent', ambiguous: false })),
  }),
  entryStats: ids => Object.fromEntries(ids.map(id => [id, { gaokao: 7, mock: 9, papers: 3 }])),
}
const indexRuntime = makeRuntime(indexDb)
let indexedPlace = null
const viaIndex = await indexRuntime.add('local', v1Body('reading-a/body', secondAt, secondAt + 8, 'approach', 'mutation-index'), { onSaved: place => { indexedPlace = place } })
check('with the index, a save also names the words of its passage and which are on the syllabus',
  indexedPlace.entryIds().has('w:approach') && indexedPlace.inSyllabus('w:approach') && !indexedPlace.inSyllabus('w:not-a-real-entry'))
const indexed = indexRuntime.listWords('local', {}, { viewer }).items[0]
check('git dictionary and otter index give the same word', viaGit.entryId === viaIndex.entryId && indexed.entryId === 'w:approach')
check('index sense and stats are used when the index is ready', indexed.frequency?.source === 'index' && indexed.frequency.gaokao === 7
  && (await indexRuntime.listPaper('local', 'paper-a', { viewer })).revisions[0].groups[0].entries[0].contexts
    .some(context => context.sense.senseId === 'w:approach#s1' && context.sense.pending === false))
index = null

// BUB-562: a noun possessive is saved whole (author's) but is the same word as its noun, with the index row (which
// covers the noun only), by its form alone, and when an earlier save without an entry is upgraded.
const ownText = "The author’s view is clear. The author agrees. It’s an approach."
papers.set('paper-own', paperFixture({ paperId: 'paper-own', body: ownText }))
const ownAdd = (target, word, from, mutation) => {
  const at = ownText.indexOf(word, from)
  return target.add('local', v1Body('reading-a/body', at, at + word.length, word, mutation, 'paper-own'))
}
const ownHash = hashPhraseBlock(ownText)
const ownRows = match('paper-own', { raw: ownText, groupId: 'reading-a', kind: 'paragraph', id: 'para-a1', hash: ownHash })
check('the possessive row covers the noun only', ownRows.some(row => row.entryId === 'w:author' && row.start === 4 && row.end === 10))
const ownIndex = {
  ready: true, generation: 1, entryStats: () => ({}),
  listPaperOccurrences: () => ({
    blocks: [{ blockKey: 'b1', groupId: 'reading-a', blockKind: 'paragraph', paragraphId: 'para-a1', text: ownText, blockHash: ownHash }],
    rows: ownRows.map(row => ({ ...row, blockKey: 'b1', senseId: row.entryId === 'w:author' ? 'w:author#s1' : null, senseSource: 'agent', ambiguous: false })),
  }),
}
for (const [label, withIndex] of [['index row', ownIndex], ['word form', null]]) {
  index = withIndex
  const own = makeRuntime(`own-${withIndex ? 'index' : 'form'}.sqlite`)
  const possessive = await ownAdd(own, 'author’s', 0, `mutation-own-${label.replace(' ', '-')}`)
  const plain = await ownAdd(own, 'author', 12, `mutation-noun-${label.replace(' ', '-')}`)
  const items = own.listWords('local', {}, { viewer }).items
  const contexts = (await own.listPaper('local', 'paper-own', { viewer })).revisions[0].groups[0].entries[0].contexts
  check(`author’s and author are one word (${label})`, possessive.entryId === plain.entryId && items.length === 1
    && items[0].wordKey === 'w:author' && items[0].occurrenceCount === 2, JSON.stringify(items.map(item => [item.wordKey, item.occurrenceCount])))
  if (withIndex) check('the possessive takes the judged sense of its row', contexts.length === 2 && contexts.every(item => item.sense.senseId === 'w:author#s1' && !item.sense.pending), JSON.stringify(contexts.map(item => item.sense)))
}
// The same plural possessive collected without and with its mark (a double click leaves the mark out) is one place.
const pluralText = 'The authors’ views differ. The authors agree.'
papers.set('paper-plural', paperFixture({ paperId: 'paper-plural', body: pluralText }))
for (const [label, forms] of [['bare first', ['authors', 'authors’']], ['mark first', ['authors’', 'authors']]]) {
  index = null
  const plural = makeRuntime(`plural-${label.replace(' ', '-')}.sqlite`)
  const add = (word, from, mutation) => {
    const at = pluralText.indexOf(word, from)
    return plural.add('local', v1Body('reading-a/body', at, at + word.length, word, mutation, 'paper-plural'))
  }
  for (const word of forms) await add(word, 0, `mutation-plural-${label.replace(' ', '-')}-${word.length}`)
  const contexts = (await plural.listPaper('local', 'paper-plural', { viewer })).revisions[0].groups.flatMap(group => group.entries.flatMap(entry => entry.contexts))
  const items = plural.listWords('local', {}, { viewer }).items
  check(`authors and authors’ at one place are one record (${label})`, items.length === 1 && items[0].occurrenceCount === 1 && contexts.length === 1,
    JSON.stringify({ items: items.map(item => [item.wordKey, item.occurrenceCount]), contexts: contexts.length }))
  await add('authors', 12, `mutation-plural-${label.replace(' ', '-')}-second`)
  check(`another authors in the paper is its own record (${label})`, plural.listWords('local', {}, { viewer }).items[0].occurrenceCount === 2)
}
index = null
const ownEarlier = { available: true, findId: () => null, entryById: () => null, findOccurrence: () => null }
let ownOtter = ownEarlier
const ownUpgrade = makeRuntime('own-upgrade.sqlite', { getOtterDictionary: () => ownOtter })
await ownAdd(ownUpgrade, 'author’s', 0, 'mutation-own-before')
ownOtter = otter
check('an author’s saved before this rule becomes the word author', ownUpgrade.listWords('local', {}, { viewer }).items[0].wordKey === 'w:author')
check('a contraction is not cut to its pronoun, nor at the end of several words', otter.findId('it’s') !== 'w:it'
  && ["so that's", "over there's", "no matter what's", "provided that's"].every(text => !otter.findId(text) && !otter.search(text, null)) && otter.findId("author's") === 'w:author' && otter.search("author's", null)?.entryId === 'w:author')

// BUB-561: a sense withdrawn from a homograph (found: 找到 → w:find) is read where it lives now; the saved word and
// the saved sense id stay. Without a target the word shows the sense judged at that place since, or none: never the
// entry's first sense.
{
  const { moves } = JSON.parse(readFileSync(path.join(rootDir, 'server/paper-dictionary/otter-data/sense-moves.json'), 'utf8'))
  const target = moves['w:found#s4']
  const targetGloss = otter.entryById('w:find').senses.find(sense => sense.senseId === target).glossZh
  check('the cases still have the kinds they stand for', target.startsWith('w:find#') && moves['w:being#s4'] === null)
  const movedText = 'We found a key. The boy was being rude.'
  papers.set('paper-moved', paperFixture({ paperId: 'paper-moved', body: movedText }))
  const movedRuntime = makeRuntime('moved.sqlite')
  for (const [word, senseId] of [['found', 'w:found#s4'], ['being', 'w:being#s4']]) {
    const at = movedText.indexOf(word)
    await movedRuntime.add('local', v1Body('reading-a/body', at, at + word.length, word, `mutation-moved-${word}`, 'paper-moved'))
    const db = database('moved.sqlite')()
    db.prepare("UPDATE vocabulary_notebook_occurrences SET sense_id = ?, sense_source = 'agent' WHERE surface = ?").run(senseId, word)
    db.close()
  }
  const read = async () => {
    const list = Object.fromEntries(movedRuntime.listWords('local', {}, { viewer }).items.map(item => [item.wordKey, item]))
    const paper = (await movedRuntime.listPaper('local', 'paper-moved', { viewer })).revisions[0].groups[0].entries
    const marks = (await movedRuntime.marks('local', 'paper-moved', { viewer })).marks
    return { list, marks, contexts: Object.fromEntries(paper.map(entry => [entry.entryKey ?? entry.wordKey ?? entry.contexts[0].surface, entry.contexts[0]])) }
  }
  const stored = () => { const db = database('moved.sqlite')(); try { return db.prepare('SELECT surface, sense_id FROM vocabulary_notebook_occurrences ORDER BY surface').all().map(row => `${row.surface} ${row.sense_id}`) } finally { db.close() } }
  const movedRead = await read()
  const contextOf = (result, surface) => Object.values(result.contexts).find(item => JSON.stringify(item).includes(`"${surface}"`))
  check('a moved sense shows the target gloss, the word stays found', movedRead.list['w:found']?.gloss.text === targetGloss
    && contextOf(movedRead, 'found')?.glossZh === targetGloss && contextOf(movedRead, 'found').sense.senseId === target && !contextOf(movedRead, 'found').sense.pending,
    JSON.stringify([movedRead.list['w:found'], contextOf(movedRead, 'found')]))
  check('a sense without a target shows no gloss, pending', movedRead.list['w:being']?.gloss.text === null
    && contextOf(movedRead, 'being')?.sense.senseId === null && contextOf(movedRead, 'being').sense.pending === true, JSON.stringify([movedRead.list['w:being'], contextOf(movedRead, 'being')]))
  const hash = hashPhraseBlock(movedText)
  const beingRow = match('paper-moved', { raw: movedText, groupId: 'reading-a', kind: 'paragraph', id: 'para-a1', hash }).find(row => row.surface === 'being')
  const placed = otter.entryById('w:being').senses[1] ?? otter.entryById('w:being').senses[0]
  index = { ready: true, generation: 1, entryStats: () => ({}), listPaperOccurrences: () => ({
    blocks: [{ blockKey: 'b1', groupId: 'reading-a', blockKind: 'paragraph', paragraphId: 'para-a1', text: movedText, blockHash: hash }],
    rows: [{ ...beingRow, entryId: 'w:being', blockKey: 'b1', senseId: placed.senseId, senseSource: 'agent', ambiguous: false }] }) }
  const judgedRead = await read()
  check('judged again since: the sense judged at that place', judgedRead.list['w:being']?.gloss.text === placed.glossZh
    && contextOf(judgedRead, 'being')?.sense.senseId === placed.senseId, JSON.stringify(judgedRead.list['w:being']))
  const beingId = contextOf(judgedRead, 'being').contextId ?? contextOf(judgedRead, 'being').occurrenceId
  await movedRuntime.enrich('local', beingId, { context: { authMode: 'enforced', session: { role: 'owner', accountKind: 'human', userId: 'local' } }, requestId: 'r' })
  const enriched = database('moved.sqlite')()
  check('filling it in stores no gloss of a dictionary word, only the ids', enriched.prepare("SELECT gloss_zh FROM vocabulary_notebook_occurrences WHERE surface = 'being'").get().gloss_zh === null)
  enriched.close()
  index = null
  check('saved sense ids are not rewritten', JSON.stringify(stored()) === JSON.stringify(['being w:being#s4', 'found w:found#s4']), stored().join())
}

// 近义项合并：表里每一条有去处的旧义项，生词本里存着的都显示去处的释义，不空、不待判、不退成词条第一义；存的编号不改。
{
  const { moves, rehome = {} } = JSON.parse(readFileSync(path.join(rootDir, 'server/paper-dictionary/otter-data/sense-moves.json'), 'utf8'))
  const pairs = Object.entries({ ...moves, ...rehome }).filter(([, to]) => to)
  const text = 'We found a key.'
  papers.set('paper-every-move', paperFixture({ paperId: 'paper-every-move', body: text }))
  const everyRuntime = makeRuntime('every-move.sqlite')
  await everyRuntime.add('local', v1Body('reading-a/body', 3, 8, 'found', 'mutation-every-move', 'paper-every-move'))
  const db = database('every-move.sqlite')()
  const copy = (table, change) => {
    const row = { ...db.prepare(`SELECT * FROM ${table} LIMIT 1`).get(), ...change }
    db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row))
  }
  const [word] = db.prepare('SELECT id FROM vocabulary_notebook_words').all()
  const [place] = db.prepare('SELECT id FROM vocabulary_notebook_occurrences').all()
  // 每条一个学生，互不影响。
  // 搬到变形词条的（heat → heated），那一处写的就是变形。
  const { written } = JSON.parse(readFileSync(path.join(rootDir, 'server/paper-dictionary/otter-data/inflected-senses.json'), 'utf8'))
  pairs.forEach(([from, to], i) => {
    const entryId = from.split('#')[0]
    copy('vocabulary_notebook_words', { id: `word-${i}`, user_id: `move-${i}`, word_key: entryId, entry_id: entryId, headword: entryId.slice(2) })
    copy('vocabulary_notebook_occurrences', { id: `place-${i}`, user_id: `move-${i}`, word_id: `word-${i}`, sense_id: from, sense_source: 'agent',
      ...(written[to.split('#')[0]] ? { surface: written[to.split('#')[0]][0] } : {}) })
  })
  db.prepare('DELETE FROM vocabulary_notebook_occurrences WHERE id = ?').run(place.id)
  db.prepare('DELETE FROM vocabulary_notebook_words WHERE id = ?').run(word.id)
  db.close()
  const wrong = pairs.flatMap(([from, to], i) => {
    const { items } = everyRuntime.listWords(`move-${i}`, {}, { viewer })
    const expected = otter.entryById(to.split('#')[0]).senses.find(sense => sense.senseId === to)?.glossZh
    return items.length === 1 && expected && items[0].gloss.text === expected && items[0].gloss.senseId === to && !items[0].gloss.pending ? [] : [`${from} -> ${to}: ${JSON.stringify(items.map(item => item.gloss))}`]
  })
  check(`every withdrawn sense in the notebook shows the gloss it moved to (${pairs.length})`, pairs.length > 100 && wrong.length === 0, wrong.slice(0, 5).join('\n'))
}

// BUB-596: a sense that left the base word for the entry of its own form (paint 画作 → painting) takes its saved places
// along; the places of the other senses stay with the base word.
{
  const text = 'They paint walls. The painting is old.'
  papers.set('paper-own-form', paperFixture({ paperId: 'paper-own-form', body: text }))
  const formRuntime = makeRuntime('moved-form.sqlite')
  for (const word of ['paint', 'painting']) {
    const at = text.lastIndexOf(word)
    const from = word === 'paint' ? text.indexOf(word) : at
    await formRuntime.add('local', v1Body('reading-a/body', from, from + word.length, word, `mutation-own-${word}`, 'paper-own-form'))
  }
  const db = database('moved-form.sqlite')()
  const before = db.prepare('SELECT id, surface FROM vocabulary_notebook_occurrences ORDER BY surface').all()
  // As saved before the move: both under paint, 画作 judged as paint#s2.
  const base = db.prepare("SELECT id FROM vocabulary_notebook_words WHERE word_key = 'w:paint'").get().id
  db.prepare("UPDATE vocabulary_notebook_occurrences SET word_id = ?, sense_id = CASE surface WHEN 'paint' THEN 'w:paint#s4' ELSE 'w:paint#s2' END").run(base)
  db.prepare("DELETE FROM vocabulary_notebook_words WHERE id <> ?").run(base)
  // 画作早就收了，paint 后来又收过一处。
  db.prepare("UPDATE vocabulary_notebook_occurrences SET created_at = '2026-09-01T00:00:00.000Z' WHERE surface = 'painting'").run()
  db.close()
  const list = () => Object.fromEntries(formRuntime.listWords('local', {}, { viewer }).items.map(item => [item.wordKey, item]))
  const moved = list()
  check('the saved painting moves to its own word, with its gloss and sound; paint keeps its own place', Object.keys(moved).sort().join() === 'w:paint,w:painting'
    && moved['w:painting'].gloss.senseId === 'w:painting#s1' && moved['w:painting'].headword === 'painting' && JSON.stringify(moved['w:painting'].pronunciations).includes('peɪntɪŋ')
    && moved['w:paint'].gloss.senseId === 'w:paint#s4', JSON.stringify(moved))
  const after = database('moved-form.sqlite')()
  check('the word it moves to keeps the time the place was saved, so it does not jump to the top of the newest', JSON.stringify(formRuntime.listWords('local', {}, { viewer }).items.map(item => item.wordKey)) === '["w:paint","w:painting"]'
    && after.prepare("SELECT created_at || last_added_at AS at FROM vocabulary_notebook_words WHERE word_key = 'w:painting'").get().at === '2026-09-01T00:00:00.000Z'.repeat(2))
  check('the saved places keep their ids, so review cards follow', JSON.stringify(after.prepare('SELECT id, surface FROM vocabulary_notebook_occurrences ORDER BY surface').all()) === JSON.stringify(before))
  after.close()
  check('reading the list again changes nothing', JSON.stringify(list()) === JSON.stringify(moved))
}

// BUB-789: lead's 主要的 went to leading, but a place that writes lead (lead role) stays with lead; lead has a sense of its own for it.
{
  const text = 'She has the lead role. A leading expert spoke.'
  papers.set('paper-base-form', paperFixture({ paperId: 'paper-base-form', body: text }))
  const baseRuntime = makeRuntime('base-form.sqlite')
  for (const word of ['lead', 'leading']) {
    const from = text.indexOf(word === 'lead' ? 'lead role' : word)
    await baseRuntime.add('local', v1Body('reading-a/body', from, from + word.length, word, `mutation-base-${word}`, 'paper-base-form'))
  }
  const db = database('base-form.sqlite')()
  const base = db.prepare("SELECT id FROM vocabulary_notebook_words WHERE word_key = 'w:lead'").get().id
  db.prepare("UPDATE vocabulary_notebook_occurrences SET word_id = ?, sense_id = 'w:lead#s4'").run(base)
  db.prepare('DELETE FROM vocabulary_notebook_words WHERE id <> ?').run(base)
  db.close()
  for (const time of ['first', 'second']) {
    const items = Object.fromEntries(baseRuntime.listWords('local', {}, { viewer }).items.map(item => [item.wordKey, item]))
    check(`a place that writes the base form does not follow its old sense to the inflected word (${time} read)`, Object.keys(items).sort().join() === 'w:lead,w:leading'
      && items['w:leading'].gloss.senseId === 'w:leading#s1' && items['w:lead'].gloss.senseId.startsWith('w:lead#s-new-') && items['w:lead'].gloss.text.startsWith('主要的'), JSON.stringify(items))
  }
}

// A word the otter dictionary lacks stays surface:/lemma: and is upgraded when the dictionary knows its form.
const missingOtter = { available: true, findId: () => null, entryById: () => null, findOccurrence: () => null }
let currentOtter = missingOtter
const upgradeRuntime = makeRuntime('upgrade.sqlite', { getOtterDictionary: () => currentOtter })
const lemma = await upgradeRuntime.add('local', v1Body('reading-a/body', firstAt, firstAt + 8, 'approach', 'mutation-lemma'))
check('a word outside the dictionary is kept by its form', upgradeRuntime.listWords('local', {}, { viewer }).items[0].wordKey === 'lemma:approach')
currentOtter = otter
const upgraded = upgradeRuntime.listWords('local', {}, { viewer }).items[0]
check('it becomes the otter entry once the dictionary has it', upgraded.wordKey === 'w:approach' && upgraded.wordId === lemma.entryId)

// BUB-512: a word keyed by an entry later merged into another moves to the kept entry on the next list,
// joining the learner's word of that entry; occurrences stay, a second list changes nothing.
const approach = otter.entryById('w:approach')
const beforeMerge = { available: true, findId: () => 'w:old-approach', findOccurrence: () => null,
  entryById: id => id === 'w:old-approach' ? { ...approach, entryId: 'w:old-approach' } : otter.entryById(id) }
const afterMerge = { available: true, findId: () => 'w:approach', findOccurrence: () => null,
  entryById: id => id === 'w:old-approach' ? { ...approach, redirectedFrom: 'w:old-approach' } : otter.entryById(id) }
const mergeRedirects = { isRedirected: id => id === 'w:old-approach', entry: id => id === 'w:old-approach' ? 'w:approach' : id,
  sense: senseId => ({ senseId: senseId ?? null, moved: false }) }
currentOtter = beforeMerge
const mergeRuntime = makeRuntime('merge.sqlite', { getOtterDictionary: () => currentOtter, redirects: mergeRedirects })
const oldWord = await mergeRuntime.add('local', v1Body('reading-a/body', firstAt, firstAt + 8, 'approach', 'mutation-old'))
check('before the merge the word is keyed by the old entry', mergeRuntime.listWords('local', {}, { viewer }).items[0].wordKey === 'w:old-approach')
currentOtter = afterMerge
const newWord = await mergeRuntime.add('local', v1Body('reading-a/body', secondAt, secondAt + 8, 'approach', 'mutation-new'))
check('after the merge a new add goes to the kept entry', newWord.entryId !== oldWord.entryId)
const logged = []
const realInfo = console.info
console.info = line => logged.push(String(line))
const merged = mergeRuntime.listWords('local', {}, { viewer })
const mergedAgain = mergeRuntime.listWords('local', {}, { viewer })
console.info = realInfo
check('the old word joins the kept word, both occurrences kept', merged.total === 1 && merged.items[0].wordKey === 'w:approach'
  && merged.items[0].occurrenceCount === 2, JSON.stringify(merged.items.map(item => [item.wordKey, item.occurrenceCount])))
check('a second list changes nothing', JSON.stringify(mergedAgain.items.map(item => [item.wordId, item.occurrenceCount]))
  === JSON.stringify(merged.items.map(item => [item.wordId, item.occurrenceCount])))
const relinkLog = logged.filter(line => line.includes('entry-redirect relink'))
check('one relink log line, no user id in it', relinkLog.length === 1 && relinkLog[0].includes('"from":"w:old-approach"')
  && relinkLog[0].includes('"to":"w:approach"') && relinkLog[0].includes('"occurrences":1') && relinkLog[0].includes('"merged":true')
  && !relinkLog[0].includes('local'), relinkLog.join('\n'))
currentOtter = otter

// BUB-595: a word without an entry is kept by its extra entry (x:), with that gloss, in any form; once the word gets
// its own entry the saved word moves there.
const extraBody = 'Abhorrent skills matter. Our accordions left. A accordion stayed.'
papers.set('paper-extra', paperFixture({ paperId: 'paper-extra', body: extraBody }))
currentOtter = missingOtter
const extraRuntime = makeRuntime('extra.sqlite', { getOtterDictionary: () => currentOtter })
const extraAdd = (word, mutation) => extraRuntime.add('local', v1Body('reading-a/body', extraBody.indexOf(word), extraBody.indexOf(word) + word.length, word, mutation, 'paper-extra'))
await extraAdd('accordions', 'mutation-extra-old')
currentOtter = otter
const extraAt = extraBody.lastIndexOf('accordion')
await extraRuntime.add('local', v1Body('reading-a/body', extraAt, extraAt + 9, 'accordion', 'mutation-extra-new', 'paper-extra'))
await extraAdd('Abhorrent', 'mutation-extra-cog')
const extraWords = extraRuntime.listWords('local', {}, { viewer }).items
check('words without an entry are kept by the extra entry, with its gloss; a word saved before joins it',
  extraWords.length === 2 && extraWords.find(item => item.wordKey === 'x:abhorrent')?.gloss.text.startsWith('令人憎恨的')
  && extraWords.find(item => item.wordKey === 'x:accordion')?.occurrenceCount === 2, JSON.stringify(extraWords.map(item => [item.wordKey, item.occurrenceCount, item.gloss])))
// 缩写（BUB-595 收尾）：10 am 收成 a.m.，LED 收成 LED 自己的词条，不收成 be、lead；再读一次也不改挂。
{
  const text = 'From 10 am the LED lamps are on. Trade in the U. S. and China grew 2.5 m in length.'
  papers.set('paper-short', paperFixture({ paperId: 'paper-short', body: text }))
  // 旧词典不分大小写，会把 LED 查成 lead。
  const short = makeRuntime('short.sqlite', { lookupWord: () => ({ lexicalKey: 'lemma:lead', headword: 'lead', lexicalStrategy: 'dictionary', candidates: [{ gloss: '带领' }], choices: [] }) })
  const added = {}
  for (const word of ['am', 'LED', 'U. S.', '2.5 m']) {
    const at = text.indexOf(word)
    added[word] = await short.add('local', v1Body('reading-a/body', at, at + word.length, word, `mutation-short-${word}`, 'paper-short'))
  }
  await short.enrich('local', added.LED.contextId, { context: {}, requestId: 'r' })
  short.listWords('local', {}, { viewer })
  const kept = short.listWords('local', {}, { viewer }).items
  check('an abbreviation is kept as itself, not as the word its letters spell; its gloss is the one on the card',
    kept.map(item => item.wordKey).sort().join() === 'surface:2.5 m,surface:u. s.,w:a.m.,w:led'
    && kept.find(item => item.headword === 'LED')?.gloss.text === '发光二极管；LED 灯'
    && kept.find(item => item.headword === 'U. S.')?.gloss.text === '美国（United States）', JSON.stringify(kept.map(item => [item.wordKey, item.gloss])))
  const contexts = (await short.listPaper('local', 'paper-short', { viewer })).revisions[0].groups.flatMap(group => group.entries).flatMap(entry => entry.contexts)
  check('U. S., which the splitter cuts in two, is found again where it was saved', contexts.length === 4 && contexts.every(context => context.alignment === 'exact'),
    JSON.stringify(contexts.map(context => [context.surface, context.alignment])))
  const cut = { streamId: 's', groupId: 'g', text, leaves: [{ kind: 'paragraph', id: 'p', start: 0, end: text.length }] }
  const from = text.indexOf('U. S.')
  const { anchor, sentenceText } = anchorFromSelection(cut, from, from + 5)
  const shown = locateFocusWord({ streams: [cut] }, { paragraphId: 'p', sentence: anchor.sentence, start: anchor.start, end: anchor.end, word: 'U. S.' }, 'page')
  check('… and its mark covers all of it', anchor.sentence === 2 && sentenceText === text.slice(33) && shown?.start === from && shown.end === from + 5, JSON.stringify([anchor, sentenceText, shown]))
  check('a selection over two sentences that is no abbreviation is still refused', await rejects(async () => anchorFromSelection(cut, 24, 38), 'NOTEBOOK_CROSSES_SENTENCE'))
  const heard = 'The shop opens at 10 am today.'
  await short.add('local', { schemaVersion: 'vocabulary-notebook-add-v2', clientMutationId: 'mutation-heard-am',
    item: { paperId: 'paper-short', anchor: { source: 'listening', groupId: 'listening-1', segmentId: 'seg-1', sentenceId: 's1', sentenceText: heard, start: 21, end: 23 } } })
  check('10 am in a transcript is a.m. too', short.listWords('local', {}, { viewer }).items.find(item => item.wordKey === 'w:a.m.')?.occurrenceCount === 2)
}
currentOtter = otterWith(id => id === 'x:accordion' ? { ...approach, redirectedFrom: id } : otter.entryById(id))
const promoted = extraRuntime.listWords('local', {}, { viewer }).items
check('a word saved by an extra entry moves to its own entry once there is one', promoted.some(item => item.wordKey === 'w:approach' && item.occurrenceCount === 2)
  && !promoted.some(item => item.wordKey === 'x:accordion'), JSON.stringify(promoted.map(item => item.wordKey)))
currentOtter = otter

// ---- enrichment uses the dictionary gloss, translation keeps its switch -------------------------------

const enrichRuntime = makeRuntime('enrich.sqlite')
const toEnrich = await enrichRuntime.add('local', v1Body('reading-a/body', firstAt, firstAt + 8, 'approach', 'mutation-enrich'))
const senseBefore = senseCalls
await enrichRuntime.enrich('local', toEnrich.contextId, { context: {}, requestId: 'r' })
const enrichedContext = (await enrichRuntime.listPaper('local', 'paper-a', { viewer })).revisions[0].groups[0].entries[0].contexts[0]
check('an otter word needs no model sense pick; the translation is still stored', senseCalls === senseBefore
  && enrichedContext.translationZh && enrichedContext.glossZh === otter.entryById('w:approach').senses[0].glossZh)

// ---- review cards read the gloss from the dictionary, whatever way the word was saved --------------------

{
  // BUB-657: only a word saved alone was filled in afterwards; a card of a batch-saved word had an empty back.
  const file = 'review-gloss.sqlite'
  let shownOtter = otter
  const source = 'The researchers adopted a different approach. They look forward to it.'
  papers.set('paper-gloss', paperFixture({ paperId: 'paper-gloss', body: source }))
  const saving = makeRuntime(file, { getOtterDictionary: () => shownOtter,
    lookupWord: surface => ({ lexicalKey: `lemma:${surface}`, headword: surface, lexicalStrategy: 'dictionary', pronunciations: [], candidates: [], choices: [] }) })
  const review = createWordReviewRuntime({ openUserDatabase: database(file), sourceNames, glossOf: saving.glossFor, glossesReady: saving.glossesReady })
  const at = word => ({ groupId: 'reading-a', paragraphId: 'para-a1', blockKind: 'paragraph', sentence: source.indexOf(word) > 44 ? 2 : 1,
    start: source.indexOf(word) % 45, end: source.indexOf(word) % 45 + word.length })
  const where = source.indexOf('approach')
  await saving.add('local', v1Body('reading-a/body', where, where + 8, 'approach', 'gloss-selection', 'paper-gloss'))
  await saving.add('local', { schemaVersion: 'vocabulary-notebook-add-v2', clientMutationId: 'gloss-single',
    item: { paperId: 'paper-gloss', anchor: at('different'), entryId: 'w:different', senseId: 'w:different#s1' } })
  const batched = await saving.addBatch('local', { schemaVersion: 'vocabulary-notebook-batch-v1', clientMutationId: 'gloss-batch', items: [
    { paperId: 'paper-gloss', anchor: at('adopted') },
    { paperId: 'paper-gloss', anchor: at('look forward to'), entryId: 'w:look-forward-to' },
    { paperId: 'paper-gloss', anchor: { source: 'listening', groupId: 'listening-1', segmentId: 'seg-1', sentenceId: 's3',
      sentenceText: 'I can’t find my keys anywhere.', start: 16, end: 20, audio: { startMs: 3200, endMs: 5100 } } },
    { paperId: 'paper-gloss', anchor: { source: 'listening', groupId: 'listening-1', segmentId: 'seg-1', sentenceId: 's4',
      sentenceText: 'The accordion stood there.', start: 4, end: 4 + 9, audio: { startMs: 5200, endMs: 6100 } } },
  ] })
  const cards = () => Object.fromEntries(review.queue('local', { viewer }).cards.map(card => [card.headword, card]))
  const first = cards()
  const senseOf = id => shownOtter.entryById(id).senses[0]
  const wanted = { approach: 'w:approach', different: 'w:different', adopt: 'w:adopt', 'look forward to': 'w:look-forward-to', key: 'w:key', accordion: 'x:accordion' }
  check('every way of saving gives the back of the card its part of speech and gloss', batched.results.every(item => item.created)
    && Object.keys(first).length === 6 && Object.entries(wanted).every(([word, id]) => first[word]?.pos && first[word].pos === senseOf(id).pos
      && first[word].glosses['zh-Hans'] === senseOf(id).glossZh), JSON.stringify({ batched, cards: Object.values(first).map(card => [card.headword, card.pos, card.glosses]) }))
  const listed = saving.listWords('local', {}, { viewer }).items
  check('the notebook shows the same gloss as the card', listed.length === 6 && listed.every(item => first[item.headword]?.glosses['zh-Hans'] === item.gloss.text))
  const db = database(file)()
  check('no gloss is stored with the word or the card', db.prepare('SELECT COUNT(*) AS n FROM vocabulary_notebook_occurrences WHERE gloss_zh IS NOT NULL').get().n === 0
    && db.prepare('SELECT COUNT(*) AS n FROM word_review_cards WHERE gloss_zh IS NOT NULL').get().n === 0)
  db.close()
  shownOtter = otterWith(id => { const entry = otter.entryById(id); return id === 'w:adopt' ? { ...entry, senses: entry.senses.map((sense, n) => n ? sense : { ...sense, glossZh: '改过的释义' }) } : entry })
  check('a gloss changed in the dictionary reaches a card saved before', cards().adopt.glosses['zh-Hans'] === '改过的释义')
  // A word neither dictionary explains stays in the notebook and out of review until it has an entry.
  const today = () => review.summary('local', { viewer }).today
  shownOtter = otterWith(id => id === 'x:accordion' || id === 'w:adopt' ? null : otter.entryById(id), { findId: text => text === 'adopted' ? null : otter.findId(text), findFallbackId: () => null })
  const without = cards()
  check('the queue and today’s count leave out words without a gloss, the notebook keeps them', !without.accordion && !without.adopt
    && Object.values(without).every(card => card.glosses['zh-Hans']) && today() === Object.keys(without).length && Object.keys(without).length === 4
    && saving.listWords('local', {}, { viewer }).total === 6, JSON.stringify([Object.keys(without), today()]))
  shownOtter = null
  const loading = cards()
  const kept = database(file)()
  check('while the dictionary is loading no card is put away or brought back', Object.keys(loading).length === 0
    && kept.prepare("SELECT COUNT(*) AS n FROM word_review_cards WHERE suspended = 0").get().n === 4, JSON.stringify(Object.keys(loading)))
  const unsynced = review.summary('local', { viewer, sync: false })
  check('while the dictionary is loading today’s count says what the queue gives: none', today() === 0 && unsynced.today === 0
    && unsynced.total === 4, JSON.stringify([today(), unsynced]))
  kept.close()
  shownOtter = otter
  check('once the word has an entry it comes back into review', cards().accordion?.glosses['zh-Hans'] && cards().adopt && today() === 6)
}

// ---- read-time write-back must not fail the read --------------------------------------------------

let blockWrites = false
function flakyDatabase(file) {
  const open = database(file)
  return () => {
    const db = open()
    const busy = () => Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR', errcode: 5 })
    return new Proxy(db, {
      get(target, prop) {
        if (prop === 'exec') return sql => { if (blockWrites && /^\s*BEGIN/iu.test(sql)) throw busy(); return target.exec(sql) }
        if (prop === 'prepare') return sql => { if (blockWrites && /^\s*(?:UPDATE|INSERT|DELETE)/iu.test(sql)) throw busy(); return target.prepare(sql) }
        const value = target[prop]
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }
}
const flakyRuntime = makeRuntime('flaky.sqlite', { openUserDatabase: flakyDatabase('flaky.sqlite') })
await flakyRuntime.add('local', v1Body('reading-a/body', firstAt, firstAt + 8, 'approach', 'mutation-flaky'))
papers.set('paper-a', paperFixture({ revision: 'rev-2', body: `A new opening sentence. ${textA}` }))
blockWrites = true
const warn = console.warn
console.warn = () => {}
let flakyMarks = null
let flakyList = null
try {
  flakyMarks = await flakyRuntime.marks('local', 'paper-a', { viewer })
  flakyList = await flakyRuntime.listPaper('local', 'paper-a', { viewer })
} catch (error) {
  flakyMarks = { error }
} finally {
  console.warn = warn
  blockWrites = false
}
check('a failed re-alignment write-back still serves the read', flakyMarks?.marks?.length === 1 && flakyMarks.marks[0].alignment === 'moved'
  && flakyMarks.marks[0].streamRange && flakyList?.revisions?.[0]?.groups?.length === 1, String(flakyMarks?.error?.message ?? ''))
const [concurrentA, concurrentB] = await Promise.all([flakyRuntime.marks('local', 'paper-a', { viewer }), flakyRuntime.marks('local', 'paper-a', { viewer })])
const afterWrite = await flakyRuntime.marks('local', 'paper-a', { viewer })
check('concurrent reads write the same move once, later reads are exact', concurrentA.marks.length === 1 && concurrentB.marks.length === 1
  && JSON.stringify(concurrentA.marks[0].streamRange) === JSON.stringify(concurrentB.marks[0].streamRange)
  && afterWrite.marks.length === 1 && afterWrite.marks[0].alignment === 'exact'
  && JSON.stringify(afterWrite.marks[0].streamRange) === JSON.stringify(concurrentA.marks[0].streamRange))
papers.set('paper-a', paperFixture())

// ---- listening sentences are re-checked against the index on read -----------------------------------

const listenRuntime = makeRuntime('listen.sqlite')
const listenText = 'I can’t find my keys anywhere.'
await listenRuntime.add('local', { schemaVersion: 'vocabulary-notebook-add-v2', clientMutationId: 'mutation-listen',
  item: { paperId: 'paper-a', anchor: { source: 'listening', groupId: 'listening-1', segmentId: 'seg-1', sentenceId: 's3',
    sentenceText: listenText, start: 16, end: 20 } } })
const listeningAlignment = async () => (await listenRuntime.listPaper('local', 'paper-a', { viewer })).revisions[0].groups
  .flatMap(group => group.entries).flatMap(entry => entry.contexts).find(context => context.source.kind === 'listening')?.alignment
const transcriptIndex = (text, generation) => ({
  ready: true, generation,
  listPaperOccurrences: () => ({ blocks: [{ blockKey: 't1', groupId: 'listening-1', blockKind: 'transcript', paragraphId: 'seg-1',
    locator: 'listening-1:seg-1:s3', text, blockHash: hashPhraseBlock(text) }], rows: [] }),
  entryStats: () => ({}),
})
const storedListening = await listeningAlignment()
index = transcriptIndex(listenText, 101)
const sameListening = await listeningAlignment()
index = transcriptIndex('I cannot find my keys anywhere.', 102)
const changedListening = await listeningAlignment()
index = null
check('listening: stored without index, exact when the transcript matches, paragraph when it changed',
  storedListening === 'stored' && sameListening === 'exact' && changedListening === 'paragraph',
  JSON.stringify({ storedListening, sameListening, changedListening }))
check('listening sentence over the length limit is refused', await rejects(() => listenRuntime.add('local', { schemaVersion: 'vocabulary-notebook-add-v2',
  clientMutationId: 'mutation-listen-long', item: { paperId: 'paper-a', anchor: { source: 'listening', groupId: 'listening-1', segmentId: 'seg-1',
    sentenceId: 's9', sentenceText: `keys ${'a'.repeat(8001)}`, start: 0, end: 4 } } }), 'NOTEBOOK_SENTENCE_TOO_LONG'))

if (failed) {
  console.log(`FAIL ${failed}`)
  process.exit(1)
}
console.log('OK vocabulary notebook checks')
