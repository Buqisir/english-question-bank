// 语法单空题库（线程 A）：切题规则 cut-2、侧库（现切 + 质检结果）、接口和答案隔离。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { runRoutes } from '../router/index.mjs'
import {
  acceptedAnswerForms, answerAlternatives, blankSentences, completeParagraph, cutGrammarFillGroup, matchesGrammarFillAnswer, singleBlankFingerprint,
} from './cut.mjs'
import { GRAMMAR_SINGLE_BLANK_QC_SCHEMA, createGrammarSingleBlankStore, validateQcEntry } from './store.mjs'
import { certainLabelIssues, doubtfulLabelIssues } from '../../shared/grammar-single-blank/label-rules.mjs'
import { fineGrammarCategory, missingFineLabel } from '../../shared/grammar-single-blank/fine.mjs'
import { createDraftBlockKinds } from '../draft-paper/draftPaperBlocks.mjs'
import { createGrammarSingleBlankRoutes, resolveGrammarItemsForRequest, waitForGrammarRefresh } from './routes.mjs'
import { awaitRouteLibraryIndexes, onLibraryScanSync } from '../search/libraryScan.mjs'

const display = stem => `${stem.before}____${stem.hint ? ` (${stem.hint})` : ''}${stem.after}`

function blank(no, answerKey, analysis = {}, extra = {}) {
  return {
    questionId: `q-${no}`, blankNo: no, answerKey,
    analysis: { answer: answerKey.split('/')[0], facetKey: 'grammar-fill.no-hint.preposition', evidence: [], reason: '解析', ...analysis },
    ...extra,
  }
}

function cut(paragraphs, blanks, expand) {
  return cutGrammarFillGroup({ paperId: 'paper-t', groupId: 'g', paragraphs: paragraphs.map((text, index) => ({ paragraphId: `p${index}`, text })), blanks, expand })
}

test('markers: four blank spellings, half/full-width hints, number period is not a sentence end', () => {
  const answers = { 56: 'or', 57: 'being absorbed', 58: 'Studies', 59: 'the' }
  const done = completeParagraph('Fibre, 56._____ fibremaxxing, helps. Less from 57._____(absorb) by it. __58__（study) show that _____59_____ one wins. In  60  case.', no => answers[no] ?? 'X')
  assert.equal(done.text, 'Fibre, or fibremaxxing, helps. Less from being absorbed by it. Studies show that the one wins. In  X  case.')
  assert.deepEqual(done.blanks.map(entry => [entry.blankNo, entry.hintText]), [[56, null], [57, 'absorb'], [58, 'study'], [59, null], [60, null]])
  // 补全后断句：「56.」不再被当成句末。
  assert.equal(blankSentences(done.text).length, 4)
})

test('abbreviations do not split sentences (B. C., A. D., U. S., a. m., Mr.)', () => {
  for (const [text, count] of [
    ['By about 6000 B. C., people began to farm. Then it rained.', 2],
    ['In A. D. 105 paper appeared. Yes.', 2],
    ['The U. S. government said so. Fine.', 2],
    ['He left at 9 a. m. and came back. Next day.', 2],
    ['Mr. Smith came. He sat.', 2],
    ['It was the 1990s, e.g. the internet age. Then it changed.', 2],
    ['Her niece wrote, “The home was white. It was sweet. Mary loved it.” Then she left.', 4],
    ['“Stop!” she said. He stopped.', 2],
  ]) assert.equal(blankSentences(text).length, count, text)
  const strayCut = cut(['“The home __56__ (paint) white. It was sweet. Mary loved it.” Then she left.'], [
    { questionId: 'q56', blankNo: 56, answerKey: 'was painted', analysis: { answer: 'was painted', facetKey: 'verb.tense', reason: 'r', evidence: [] } },
  ])
  assert.equal(strayCut.items[0].stem.before, 'The home ')
  const strayEnd = cut(['He smiled. “I like it. It was __57__ (paint) white.” Then she left.'], [
    { questionId: 'q57', blankNo: 57, answerKey: 'painted', analysis: { answer: 'painted', facetKey: 'verb.form', reason: 'r', evidence: [] } },
  ])
  assert.equal(strayEnd.items[0].stem.after, ' white.')
  const quoted = '“He saved my son’s life,” said Mrs. Brown. “I don’t know how to thank him.”'
  assert.deepEqual(blankSentences(quoted).map(({ start, end }) => quoted.slice(start, end).trim()),
    ['“He saved my son’s life,” said Mrs. Brown.', '“I don’t know how to thank him.”'])
  const result = cut(['By about 6000 B. C., people __56__ (begin) to farm. Later they built towns.'], [
    blank(56, 'had begun', { facetKey: 'grammar-fill.given.verb.finite', hint: 'begin', evidence: [{ type: 'time-marker', signalText: 'By about 6000 B. C.', signalSide: 'passage' }] }),
  ])
  assert.equal(result.items[0].contextKind, 'single')
  assert.equal(display(result.items[0].stem), 'By about 6000 B. C., people ____ (begin) to farm.')
})

test('stem spacing: double spaces collapse, no space before punctuation after the blank', () => {
  const result = cut(['Since then, he  __56__ (regard)  the city as home. It sure does in  __57__ (I)  .'], [
    blank(56, 'has regarded', { hint: 'regard' }), blank(57, 'mine', { hint: 'I' }),
  ])
  assert.equal(display(result.items[0].stem), 'Since then, he ____ (regard) the city as home.')
  assert.equal(display(result.items[1].stem), 'It sure does in ____ (I).')
})

test('other blanks are filled with their first answer; the target keeps all alternatives', () => {
  const result = cut(['She lives __56__ the town __57__ (be) quiet.'], [blank(56, 'in/within'), blank(57, 'is', { hint: 'be' })])
  assert.equal(display(result.items[1].stem), 'She lives in the town ____ (be) quiet.')
  assert.deepEqual(result.items[0].answers, ['in', 'within'])
  assert.ok(matchesGrammarFillAnswer('  Within ', result.items[0].answers))
  assert.ok(!matchesGrammarFillAnswer('inside', result.items[0].answers))
})

test('the fragment is the blank sentence only, whatever the evidence or route says; evidence is highlighted when it is inside', () => {
  const paragraphs = ['A boy found a dog. He took __56__ dog home. It took him 3 hours.']
  const labels = evidence => ({ facetKey: 'grammar-fill.no-hint.article', similarityProfile: { route: 'the-anaphoric', features: [] }, evidence })
  const far = cut(paragraphs, [blank(56, 'the', labels([{ type: 'antecedent', signalText: 'a dog', signalSide: 'passage' }]))]).items[0]
  assert.deepEqual([far.contextKind, display(far.stem), far.evidence[0].at], ['single', 'He took ____ dog home.', null])
  const inside = cut(paragraphs, [blank(56, 'the', labels([{ type: 'determiner', signalText: 'dog home', signalSide: 'passage' }]))]).items[0]
  assert.deepEqual(inside.evidence[0].at, { part: 'after', start: 1, end: 9 })
})

test('exclusions: missing answer, answer mismatch, no labels are reported, not guessed; unlocated evidence is not a reason', () => {
  const result = cut(['One __56__ two __57__ three __58__ four __59__ five.'], [
    { questionId: 'q-56', blankNo: 56, answerKey: null, analysis: { answer: 'x', evidence: [] } },
    blank(57, 'and', { answer: 'but' }),
    blank(58, 'or', { evidence: [{ type: 'parallel', signalText: 'nowhere to be found', signalSide: 'passage' }] }),
    { questionId: 'q-59', blankNo: 59, answerKey: 'and', analysis: null },
    { questionId: 'q-60', blankNo: 60, answerKey: 'and', analysis: null, labels: { facetKey: 'x' } },
  ])
  assert.deepEqual(result.excluded.map(entry => entry.reason), ['answer-missing', 'answer-mismatch', 'labels-missing', 'marker-missing'])
  assert.deepEqual(result.items.map(item => item.blankNo), [58])
})

test('papers without per-blank analysis are cut from the search metadata; tense, voice and form come from the answer', () => {
  const labels = { facetKey: 'grammar-fill.given.verb.finite', role: 'predicate', hint: 'build', similarityProfile: { route: 'past-explicit-time', features: ['passive'] }, derived: { tense: 'wrong' } }
  const [item] = cut(['The bridge __56__ (build) in 1990.'], [{ questionId: 'q-56', blankNo: 56, answerKey: 'was built', analysis: null, labels }]).items
  assert.deepEqual([item.facetKey, item.route, item.voice, item.tense, item.reason, item.evidence], ['grammar-fill.given.verb.finite', 'past-explicit-time', 'passive', 'past', null, []])
})

test('a date before the blank is not a second marker (六校联盟 2025-08 #57)', () => {
  const { items } = cut(['It opened on July 5. __57__ (visit) came at once.'], [blank(57, 'Visitors', { hint: 'visit' })])
  assert.equal(display(items[0].stem), '____ (visit) came at once.')
})

test('printed line breaks stored as paragraphs are joined; headings, list items and finished paragraphs are not', () => {
  const stemOf = (paragraphs, no) => display(cut(paragraphs, [blank(56, 'on'), blank(57, 'is', { hint: 'be' })]).items.find(item => item.blankNo === no).stem)
  assert.equal(stemOf(['It depends __56__ the', 'weather, which __57__ (be) bad. We left.'], 57), 'It depends on the weather, which ____ (be) bad.')
  assert.equal(stemOf(['We met. It costs £17', '($23) and depends __56__ size. It __57__ (be) fine.'], 56), 'It costs £17 ($23) and depends ____ size.')
  assert.equal(stemOf(['He spoke. The Forum for International', 'Cooperation __57__ (be) held __56__ Monday.'], 57), 'The Forum for International Cooperation ____ (be) held on Monday.')
  assert.equal(stemOf(['The Supermarket of the World', 'Yiwu __57__ (be) open __56__ Monday.'], 57), 'Yiwu ____ (be) open on Monday.')
  assert.equal(stemOf(['He quotes “A Fable”', 'Carson __57__ (be) right __56__ this.'], 57), 'Carson ____ (be) right on this.')
  // 接段之后依据的精确位置仍然对得上。
  const quote = 'weather'
  const [item] = cut(['It rains, so the', 'weather __57__ (be) bad.'], [blank(57, 'is', { hint: 'be', evidence: [{ type: 'subject', signalText: quote, signalSide: 'passage' }] },
    { evidenceRanges: [{ paragraphId: 'p1', start: 0, end: 7, quote }] })]).items
  assert.deepEqual(item.evidence[0].at, { part: 'before', start: 17, end: 24 })
})

test('answers that share a tail or use ## are split in full; unrelated auxiliaries are left alone', () => {
  assert.deepEqual(answerAlternatives('have/has demonstrated'), ['have demonstrated', 'has demonstrated'])
  assert.deepEqual(acceptedAnswerForms('have/has demonstrated'), ['have demonstrated', 'has demonstrated'])
  assert.deepEqual(answerAlternatives('are/have been'), ['are', 'have been'])
  assert.deepEqual(answerAlternatives('which##that'), ['which', 'that'])
  assert.deepEqual(answerAlternatives('is/was made'), ['is made', 'was made'])
})

test('exact answer-evidence ranges (code points) are mapped through the completed text', () => {
  const text = '“Café” __56__ (be) open. Next, the café __57__ (close).'
  const quote = 'the café'
  const start = Array.from(text.slice(0, text.indexOf(quote))).length
  const result = cut([text], [
    blank(56, 'is', { hint: 'be' }),
    blank(57, 'closed', { hint: 'close', evidence: [{ type: 'subject', signalText: quote, signalSide: 'passage' }] },
      { evidenceRanges: [{ paragraphId: 'p0', start, end: start + Array.from(quote).length, quote }] }),
  ])
  assert.equal(result.items[1].evidence[0].at.part, 'before')
  assert.equal(result.items[1].sentenceCount, 1)
})

test('QC width decides the final fragment; the id never changes with it; a sentence over 80 words stays in the passage', () => {
  const paragraphs = ['First one. Second one. He went __56__ the shop.']
  const at = width => cut(paragraphs, [blank(56, 'to')], new Map([['q-56', width]])).items[0]
  assert.deepEqual([0, 1, 2].map(width => [at(width).contextKind, display(at(width).stem)]), [
    ['single', 'He went ____ the shop.'], ['context', 'Second one. He went ____ the shop.'], ['context', 'First one. Second one. He went ____ the shop.']])
  assert.equal(at('passage').contextKind, 'passage')
  assert.equal(new Set([0, 1, 2, 'passage'].map(width => at(width).fingerprint)).size, 1)
  assert.equal(cut([`He went __56__ the shop ${'and on '.repeat(40)}.`], [blank(56, 'to')]).items[0].contextKind, 'passage')
})

test('fingerprint: content only (spacing and case do not matter, answers do)', () => {
  const a = singleBlankFingerprint({ before: 'He went ', hint: null, after: ' the shop.', answers: ['to'] })
  assert.equal(a, singleBlankFingerprint({ before: 'He  went ', hint: null, after: '  the shop.', answers: ['TO'] }))
  assert.notEqual(a, singleBlankFingerprint({ before: 'He went ', hint: null, after: ' the shop.', answers: ['into'] }))
  assert.match(a, /^[0-9a-f]{16}$/)
})

// ---- 侧库和接口 ----

function writePaper(root, paperId, { title = paperId, sourceType = '高考真题', year = 2024, region = undefined, paperName = undefined, paragraphs, blanks }) {
  const base = path.join(root, paperId, 'latest')
  mkdirSync(path.join(base, 'analyses'), { recursive: true })
  const groupId = `group-${paperId}-gf`
  const questions = {}
  const answers = {}
  const analysisBlanks = {}
  for (const entry of blanks) {
    const questionId = `q-${paperId}-${entry.no}`
    questions[questionId] = { questionId, questionNo: entry.no, groupId, stem: String(entry.no) }
    answers[questionId] = { questionId, answer: entry.answer }
    analysisBlanks[questionId] = { blankNo: entry.no, answer: entry.answer.split('/')[0], facetKey: entry.facetKey ?? 'grammar-fill.no-hint.preposition',
      hint: entry.hint ?? null, reason: `解析 ${entry.no}`, evidence: entry.evidence ?? [], teachingNote: '旧格式教学提示',
      ...(entry.voice ? { voice: entry.voice, tense: entry.tense ?? null } : {}),
      similarityProfile: { route: entry.route ?? 'fixed-collocation', features: [] } }
  }
  writeFileSync(path.join(base, 'paper-asset.json'), JSON.stringify({
    paper: { paperId, title, assetVersion: 1 },
    content: { groups: { [groupId]: { groupId, groupType: 'grammarFill', questionIds: Object.keys(questions),
      passage: { paragraphs: paragraphs.map((text, index) => ({ paragraphId: `p${index}`, text })) } } }, questions },
    answerKey: { answers },
  }))
  writeFileSync(path.join(base, 'import-meta.json'), JSON.stringify({ paper: { year, sourceType, region, paperName } }))
  writeFileSync(path.join(base, 'analyses', 'grammar-fill-analysis-v1.json'), JSON.stringify({
    schemaVersion: 'grammar-fill-analysis-v2', paperId, sourceAssetVersion: 1, groups: { [groupId]: { overview: '' } }, blanks: analysisBlanks,
  }))
  return groupId
}

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'gsb-'))
  const assets = path.join(root, 'assets')
  writePaper(assets, 'paper-2024-i', { paragraphs: ['He arrived __56__ noon. She waited __57__ the door. They agreed __58__ the plan.'],
    blanks: [{ no: 56, answer: 'at' }, { no: 57, answer: 'by/at' }, { no: 58, answer: 'on' }] })
  // 同一篇文章被模拟卷收录（片段相同 → 合成一道，真题在前）。
  writePaper(assets, 'paper-mock-x', { sourceType: '模拟题', year: 2026, paragraphs: ['He arrived __1__ noon. She waited __2__ the door.'],
    blanks: [{ no: 1, answer: 'at' }, { no: 2, answer: 'by/at' }] })
  writePaper(assets, 'paper-2023-ii', { paragraphs: ['We met __61__ Monday.'], blanks: [{ no: 61, answer: 'on' }] })
  const store = createGrammarSingleBlankStore({ paperAssetsDir: assets, rootDir: path.join(root, 'data'), warn: () => {} })
  return { root, store }
}

async function call(store, method, pathname, { body = null, session = { accountKind: 'human', role: 'member' }, enabled = true, reader = undefined } = {}) {
  let status = null
  let payload = null
  const handled = await runRoutes(createGrammarSingleBlankRoutes(), {
    request: { method, headers: { 'content-type': 'application/json', origin: 'http://x', host: 'x' } },
    response: { setHeader() {} },
    url: new URL(`http://x${pathname}`),
    context: {
      authMode: 'enforced', session, env: { QUESTION_BANK_GRAMMAR_SINGLE_BLANK: enabled ? '1' : '0' },
      paperTranslation: { config: { publicOrigin: 'http://x' } },
      grammarSingleBlankStore: store,
      ...(reader === undefined ? {} : { grammarSingleBlankPublicationReader: () => reader }),
      readJsonBody: async () => body,
      sendJson: (_response, code, value) => { status = code; payload = value },
    },
  })
  return { handled, status, payload }
}

const OWNER = { accountKind: 'human', role: 'owner' }
const AGENT = { accountKind: 'import_agent', role: 'member' }

test('store: cuts every published grammar-fill blank, dedups by fingerprint, all pending before QC', () => {
  const { root, store } = fixture()
  try {
    const snapshot = store.getSnapshot()
    assert.equal(snapshot.stats.occurrences, 6)
    assert.equal(snapshot.stats.items, 4, 'two blanks shared with the mock paper')
    assert.equal(snapshot.stats.byQc.pending, 4)
    // 题目 id 是内容指纹：同一片段在两套卷里是同一道题，真题出处排前面。
    const shared = [...snapshot.items.values()].find(occurrences => occurrences.length === 2)
    assert.match(shared[0].itemId, /^gsb-[0-9a-f]{16}$/)
    assert.deepEqual(shared.map(entry => entry.paperId), ['paper-2024-i', 'paper-mock-x'])
    assert.equal(snapshot.byQuestion.get('paper-mock-x|q-paper-mock-x-1'), snapshot.byQuestion.get('paper-2024-i|q-paper-2024-i-56'))
    assert.equal(store.qcQueue().items.length, 4)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('QC upload: import agent or owner only, validated, merged by fingerprint; widths applied', async () => {
  const { root, store } = fixture()
  try {
    const queue = store.qcQueue().items
    const entries = Object.fromEntries(queue.map(entry => [entry.fingerprint, { status: 'ready', expand: 0, checkedBy: 'test-model' }]))
    assert.equal((await call(store, 'PUT', '/api/grammar-single-blank/qc', { body: { schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA, entries } })).status, 403)
    const bad = await call(store, 'PUT', '/api/grammar-single-blank/qc', { session: AGENT,
      body: { schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA, entries: { [queue[0].fingerprint]: { status: 'ready', expand: 'passage', checkedBy: 'm' } } } })
    assert.equal(bad.status, 400)
    const ok = await call(store, 'PUT', '/api/grammar-single-blank/qc', { session: AGENT, body: { schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA, entries } })
    assert.equal(ok.status, 200)
    assert.equal(ok.payload.stored, 4)
    assert.equal(store.getSnapshot().stats.byQc.ready, 4)
    assert.equal(store.qcQueue().items.length, 0)
    const stored = JSON.parse(readFileSync(path.join(root, 'data', 'qc-v1.json'), 'utf8'))
    assert.equal(Object.keys(stored.entries).length, 4)
    assert.throws(() => validateQcEntry('zz', { status: 'ready', checkedBy: 'm' }), /指纹/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('routes: off by default (404); members see only QC-ready items and never the answer before checking', async () => {
  const { root, store } = fixture()
  try {
    assert.equal((await call(store, 'GET', '/api/grammar-single-blank/items', { enabled: false })).status, 404)
    assert.equal((await call(store, 'GET', '/api/grammar-single-blank/items', { session: null })).status, 401)
    const empty = await call(store, 'GET', '/api/grammar-single-blank/items')
    assert.equal(empty.payload.total, 0, 'nothing is QC-ready yet')
    const ownerAll = await call(store, 'GET', '/api/grammar-single-blank/items?qc=all', { session: OWNER })
    assert.equal(ownerAll.payload.total, 4)
    const memberAll = await call(store, 'GET', '/api/grammar-single-blank/items?qc=all')
    assert.equal(memberAll.payload.total, 0, 'qc=all is owner only')

    const queue = store.qcQueue().items
    store.writeQc({ schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA,
      entries: Object.fromEntries(queue.map(entry => [entry.fingerprint, { status: 'ready', checkedBy: 'test-model' }])) })
    const listed = await call(store, 'GET', '/api/grammar-single-blank/items?facet=grammar-fill.no-hint.preposition')
    assert.equal(listed.payload.total, 4)
    const text = JSON.stringify(listed.payload)
    for (const forbidden of ['answers', 'reason', 'evidence', '解析']) assert.ok(!text.includes(forbidden), forbidden)
    const shared = listed.payload.items.find(item => item.sources.length === 2)
    assert.deepEqual(shared.sources.map(source => source.paperId), ['paper-2024-i', 'paper-mock-x'], '真题在前')

    assert.equal((await call(store, 'GET', '/api/grammar-single-blank/items?voice=passive')).payload.total, 0, '介词空没有语态')
    assert.equal((await call(store, 'GET', '/api/grammar-single-blank/items?voice=x')).status, 400)
    const facets = await call(store, 'GET', '/api/grammar-single-blank/facets')
    assert.deepEqual(facets.payload.facets, [{ facetKey: 'grammar-fill.no-hint.preposition', count: 4, routes: [{ route: 'fixed-collocation', count: 4 }] }])

    const target = listed.payload.items.find(item => item.sources[0].blankNo === 57)
    const wrong = await call(store, 'POST', '/api/grammar-single-blank/check', { body: { itemId: target.itemId, response: 'in' } })
    assert.equal(wrong.payload.correct, false)
    assert.deepEqual(wrong.payload.answers, ['by', 'at'])
    assert.equal(wrong.payload.reason, '解析 57')
    assert.ok(!JSON.stringify(wrong.payload).includes('教学提示') && !('teachingNote' in wrong.payload), '不出教学提示（Owner 12-10 13:09 PT）')
    const right = await call(store, 'POST', '/api/grammar-single-blank/check', { body: { itemId: target.itemId, response: ' AT ' } })
    assert.equal(right.payload.correct, true)

    const byQuestion = await call(store, 'GET', '/api/grammar-single-blank/by-question?paperId=paper-2024-i&questionId=q-paper-2024-i-57')
    assert.equal(byQuestion.payload.item.itemId, target.itemId)
    const viaMock = await call(store, 'GET', '/api/grammar-single-blank/by-question?paperId=paper-mock-x&questionId=q-paper-mock-x-2')
    assert.equal(viaMock.payload.item.itemId, target.itemId, 'same item from either paper')

    const batch = await call(store, 'POST', '/api/grammar-single-blank/answers', { body: { itemIds: [target.itemId, 'gsb-0000000000000000'] } })
    assert.deepEqual(batch.payload.items.map(item => [item.itemId, item.answers]), [[target.itemId, ['by', 'at']]])
    assert.deepEqual(batch.payload.missing, ['gsb-0000000000000000'])
    assert.equal((await call(store, 'POST', '/api/grammar-single-blank/answers', { body: { itemIds: Array(51).fill(target.itemId) } })).status, 400)

    const similar = await call(store, 'GET', `/api/grammar-single-blank/similar?itemId=${encodeURIComponent(target.itemId)}`)
    assert.deepEqual(similar.payload.items.map(item => item.sources[0].paperId), ['paper-2023-ii'], 'same passage and same group excluded')
    assert.equal(similar.payload.items[0].sameRoute, true)
    assert.ok(!JSON.stringify(similar.payload.items).includes('answers'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('routes: QC queue is for the import agent and owner only, and carries answers and widths', async () => {
  const { root, store } = fixture()
  try {
    assert.equal((await call(store, 'GET', '/api/grammar-single-blank/qc-queue')).status, 403)
    const queue = await call(store, 'GET', '/api/grammar-single-blank/qc-queue', { session: AGENT, enabled: false })
    assert.equal(queue.status, 200)
    assert.equal(queue.payload.items.length, 4)
    const first = queue.payload.items.find(entry => entry.answers[0] === 'on' && entry.stages.length === 3)
    assert.deepEqual(first.answers, ['on'])
    assert.deepEqual(first.stages.map(stage => stage.expand), [0, 1, 2])

    // 完工单（BUB-626）：只报一卷。和真题共用的空也算在模拟卷名下。
    const paper = async () => (await call(store, 'GET', '/api/grammar-single-blank/qc-queue?paperId=paper-mock-x', { session: AGENT })).payload.paper
    const before = await paper()
    assert.ok(before.questions > 0)
    assert.equal(before.pending.length, before.questions)
    const entries = Object.fromEntries(store.qcQueue().items.map(entry => [entry.fingerprint, { status: 'ready', expand: 0, checkedBy: 'test-model' }]))
    await call(store, 'PUT', '/api/grammar-single-blank/qc', { session: AGENT, body: { schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA, entries } })
    assert.deepEqual(await paper(), { ...before, pending: [] })
    assert.equal((await call(store, 'GET', '/api/grammar-single-blank/qc-queue?paperId=paper-mock-x')).status, 403)
    assert.equal((await call(store, 'GET', '/api/grammar-single-blank/qc-queue?paperId=..%2Fx', { session: AGENT })).status, 400)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('routes: pending / review items stay hidden from members (by-question, check, answers); check is rate limited', async () => {
  const { root, store } = fixture()
  try {
    const [entry] = store.qcQueue().items
    const pendingItem = `gsb-${entry.fingerprint}`
    const occurrence = store.getSnapshot().items.get(pendingItem)[0]
    const where = `paperId=${occurrence.paperId}&questionId=${occurrence.questionId}`
    assert.equal((await call(store, 'GET', `/api/grammar-single-blank/by-question?${where}`)).status, 404)
    assert.equal((await call(store, 'POST', '/api/grammar-single-blank/check', { body: { itemId: pendingItem, response: 'x' } })).status, 404)
    assert.deepEqual((await call(store, 'POST', '/api/grammar-single-blank/answers', { body: { itemIds: [pendingItem] } })).payload.missing, [pendingItem])
    assert.equal((await call(store, 'GET', `/api/grammar-single-blank/by-question?${where}&qc=all`, { session: OWNER })).status, 200)
    store.writeQc({ schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA, entries: { [entry.fingerprint]: { status: 'review', expand: 'passage', checkedBy: 't' } } })
    assert.equal((await call(store, 'GET', `/api/grammar-single-blank/by-question?${where}&qc=all`, { session: OWNER })).status, 404, 'passage never enters the bank')

    store.writeQc({ schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA, entries: { [entry.fingerprint]: { status: 'ready', checkedBy: 't' } } })
    const routes = createGrammarSingleBlankRoutes({ now: () => 1000 })
    let last = null
    for (let index = 0; index < 61; index += 1) {
      last = null
      await runRoutes(routes, {
        request: { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://x', host: 'x' } },
        response: { setHeader() {} }, url: new URL('http://x/api/grammar-single-blank/check'),
        context: { authMode: 'enforced', session: { accountKind: 'human', role: 'member', userId: 'u1' }, env: { QUESTION_BANK_GRAMMAR_SINGLE_BLANK: '1' },
          paperTranslation: { config: { publicOrigin: 'http://x' } }, grammarSingleBlankStore: store,
          readJsonBody: async () => ({ itemId: pendingItem, response: 'x' }), sendJson: (_response, code) => { last = code } },
      })
    }
    assert.equal(last, 429)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('answer alternatives: slash, comma and parenthesis; curly apostrophes match straight ones', () => {
  const result = cut(['__56__ he asked, they left. It was for __57__ (people) lives.'], [blank(56, 'When, As'), blank(57, 'people’s')])
  assert.deepEqual(result.items[0].answers, ['When', 'As'])
  assert.ok(matchesGrammarFillAnswer("people's", result.items[1].answers))
})

test('spelling variants count as the same answer; extra QC answers are accepted and flag multipleAnswers', async () => {
  const { answerMatchKind } = await import('./cut.mjs')
  assert.equal(answerMatchKind('favorites', ['favourites']), 'spelling')
  assert.equal(answerMatchKind('Favourites', ['favourites']), 'exact')
  assert.equal(answerMatchKind('traveled', ['travelled']), 'spelling')
  assert.equal(answerMatchKind('fulfillment', ['fulfilment']), 'spelling')
  assert.equal(answerMatchKind('giving', ['to give']), null)
  const entry = validateQcEntry('0123456789abcdef', { status: 'ready', expand: 0, checkedBy: 'a + b', extraAnswers: [' giving ', 'giving'], tier: 'single',
    rounds: [{ stage: 0, model: 'a', answer: 'giving', correct: false }], alternatives: [{ stage: 0, model: 'c', answer: 'giving', verdict: 'edge', reason: 'ok' }], partner: 'verb' })
  assert.deepEqual(entry.extraAnswers, ['giving'])
  assert.deepEqual(entry.alternatives, [{ stage: 0, model: 'c', answer: 'giving', verdict: 'edge', reason: 'ok' }])
  assert.deepEqual([entry.partner, entry.joins, entry.position], ['verb', null, null])
  assert.throws(() => validateQcEntry('0123456789abcdef', { status: 'ready', checkedBy: 'a', partner: 'x' }), /partner/)
  assert.throws(() => validateQcEntry('0123456789abcdef', { status: 'ready', checkedBy: 'a', extraAnswers: 'giving' }), /extraAnswers/)
})

test('QC: equal answers are accepted, edge ones only recorded; context is kept only when it rules an equal answer out', async () => {
  const { gradeRound, applyChallenge, applyVerify, applyReject, applyDecision, applyRevision, fitsQuestionType, reopenContext, isContextConflict, initialState, qcEntryOf, summarize } = await import('../../scripts/grammar-single-blank/qc.mjs')
  const stem = { before: 'He began ', hint: 'give', after: ' money.' }
  const entry = { fingerprint: '0123456789abcdef', answers: ['to give'], stages: ['', 'It was 1905. ', 'Long ago, he had nothing. It was 1905. '].map((added, expand) => ({ expand, stem: { ...stem, before: added + stem.before } })) }
  const grade = (state, a, b) => gradeRound(entry, state, [{ model: 'a', answer: a }, { model: 'b', answer: b }])
  const challenge = (state, others) => applyChallenge(entry, state, { model: 'c', others })
  const verify = (state, verdicts, conflict = 'It was 1905') => applyVerify(entry, state, { model: 'd', verdicts: Object.entries(verdicts).map(([answer, verdict]) => ({ answer, verdict, reason: 'r', conflict })) })
  const result = state => { const { status, expand, tier, extraAnswers } = qcEntryOf(state); return [status, expand, tier, extraAnswers] }

  const right = grade(initialState(entry), 'to give', 'To  give')
  assert.deepEqual(result(challenge(right, ['To give', 'which gives'])), ['ready', 0, 'single', []], '标准答案和另加关系词的不算候选')
  const asked = challenge(right, ['giving', 'given'])
  assert.deepEqual([asked.phase, asked.candidates], ['verify', ['giving', 'given']])
  assert.equal(verify(asked, { giving: 'no' }), null, '漏判一个候选不推进')
  assert.equal(verify(asked, { giving: 'no', given: 'maybe' }), null)
  assert.deepEqual(result(verify(asked, { giving: 'edge', given: 'no' })), ['ready', 0, 'single', []], 'edge 不影响唯一')

  // 有 equal → 带上文再核，只带 equal 的那几个。
  const wider = verify(asked, { giving: 'equal', given: 'equal' })
  assert.deepEqual([wider.phase, wider.stage, wider.candidates], ['verify', 1, ['giving', 'given']])
  assert.equal(qcEntryOf(wider), null)
  assert.deepEqual(result(verify(wider, { giving: 'no', given: 'edge' })), ['ready', 1, 'multi', []], '上文排除干净')
  assert.deepEqual(result(verify(verify(wider, { giving: 'no', given: 'edge' }, '1906'), { giving: 'no', given: 'edge' }, 'began')), ['ready', 0, 'single', ['giving', 'given']], '抄的词不在上文里、或本句里就有，不算排除')
  assert.equal(isContextConflict(entry, wider, 'it  WAS 1905'), true)
  assert.equal(isContextConflict(entry, wider, 't was'), false, '要整词')
  const excluded = verify(wider, { giving: 'no', given: 'edge' })
  assert.equal(validateQcEntry(entry.fingerprint, qcEntryOf(excluded)).alternatives.at(-1).conflict, 'It was 1905')
  assert.equal(reopenContext(entry, excluded), null, '已有凭据的不退回')
  const unproven = { ...excluded, alternatives: excluded.alternatives.map(({ conflict, ...item }) => item) }
  assert.equal(reopenContext(entry, applyReject(unproven, '答案有错')), null)
  assert.equal(reopenContext(entry, { ...applyReject(unproven, '答案有错'), decided: undefined }), null, '旧状态的 rejected')
  assert.equal(reopenContext(entry, applyDecision(entry, unproven, { note: '人定', expand: 0, status: 'ready' })), null)
  assert.equal(isContextConflict(entry, wider, 'it'), false, '只抄一个虚词不算')
  assert.throws(() => applyDecision(entry, excluded, { note: '人定', expand: 0, status: 'ready', extraAnswers: Array.from({ length: 11 }, (_, index) => `x${index}`) }), /最多/)
  const reopened = reopenContext(entry, unproven)
  assert.deepEqual([reopened.phase, reopened.stage, reopened.candidates, reopened.alternatives.length], ['verify', 1, ['giving', 'given'], 2])
  assert.equal(reopenContext(entry, challenge(right, [])), null)
  assert.deepEqual(result(applyDecision(entry, excluded, { note: '人定', expand: 0, status: 'ready', extraAnswers: ['giving', 'To give'] })), ['ready', 0, 'single', ['giving']])
  assert.throws(() => applyDecision(entry, excluded, { note: '人定', expand: 'passage', status: 'ready' }))
  const partly = verify(wider, { giving: 'equal', given: 'no' })
  const partly2 = verify(partly, { giving: 'equal' })
  assert.deepEqual(result(partly2), ['ready', 1, 'multi', ['giving']], '取剩得最少的最窄宽度')
  const never = verify(verify(wider, { giving: 'equal', given: 'equal' }), { giving: 'equal', given: 'equal' })
  assert.deepEqual(result(never), ['ready', 0, 'single', ['giving', 'given']], '上文没用就退回本句')
  let many = challenge(right, ['x', 'y', 'z'])
  for (let width = 0; width < 3; width += 1) many = verify(many, { x: 'equal', y: 'equal', z: 'equal' })
  assert.deepEqual(result(many), ['review', 0, 'single', ['x', 'y', 'z']], '3 个以上给人看')

  // 一个做错：错答案当候选核；都错：带上文，到头还都错就留在原篇。
  const split = grade(initialState(entry), 'to give', 'gives')
  assert.deepEqual([split.phase, split.suspects], ['challenge', ['gives']])
  assert.deepEqual(result(verify(challenge(split, []), { gives: 'no' })), ['ready', 0, 'single', []], '题难不是信息不够')
  // 都错：先核错答案。有一个也该给分就是单空；都不是才带上文。
  const missed = grade(initialState(entry), 'gives', 'gave')
  assert.deepEqual([missed.phase, missed.stage, missed.candidates], ['verify', 0, ['gives', 'gave']])
  const loose = verify(missed, { gives: 'no', gave: 'equal' })
  assert.deepEqual([loose.phase, loose.stage], ['challenge', 0])
  const kept = challenge(loose, ['gave', 'given'])
  assert.deepEqual(kept.candidates, ['given'], '核过的不再核')
  const both = verify(kept, { given: 'no' })
  assert.deepEqual([both.stage, both.candidates], [1, ['gave']], '先前的 equal 也带上文再核')
  assert.deepEqual(result(verify(verify(both, { gave: 'equal' }), { gave: 'equal' })), ['ready', 0, 'single', ['gave']])
  assert.deepEqual(challenge(loose, []).candidates, ['gave'])
  const miss = (state, a, b) => verify(grade(state, a, b), { [a]: 'no', [b]: 'no' })
  const wrong = miss(initialState(entry), 'gives', 'gave')
  assert.deepEqual([wrong.phase, wrong.stage], ['blind', 1])
  assert.deepEqual(result(challenge(grade(wrong, 'to give', 'to give'), [])), ['ready', 1, 'multi', []])
  const lost = miss(miss(wrong, 'gives', 'gave'), 'gives', 'gave')
  assert.deepEqual([...result(lost), qcEntryOf(lost).note], ['review', 'passage', 'passage', [], 'both-wrong'])
  assert.equal(initialState({ ...entry, stages: [] }).done.expand, 'passage')
  assert.deepEqual(result(applyReject(never, '答案有错')), ['rejected', 0, 'rejected', []])
  // 没有提示词的空只填一个词：多个词的候选不算。
  const plain = { ...entry, answers: ['in'], stages: [{ expand: 0, stem: { ...stem, hint: null } }] }
  assert.equal(applyChallenge(plain, right, { model: 'c', others: ['out of', 'using', 'living'] }).phase, 'done')
  assert.deepEqual(applyChallenge(plain, right, { model: 'c', others: ['including', 'himself', 'plus', 'ago'] }).candidates, ['including', 'himself', 'plus', 'ago'])
  // 有提示词的不能自己加情态动词；will 算时态。标准答案本来就有情态动词的除外。
  assert.equal(fitsQuestionType('can be shaped', 'shape', ['are shaped']), false)
  assert.equal(fitsQuestionType('will be shaped', 'shape', ['are shaped']), true)
  assert.equal(fitsQuestionType('could be shaped', 'shape', ['can be shaped']), true)

  // 人看过后改档次，重新定案。
  const revise = (state, answer, verdict) => applyRevision(entry, state, { answer, verdict, reason: '人定' })
  assert.deepEqual(result(revise(never, 'giving', 'edge')), ['ready', 0, 'single', ['given']])
  assert.deepEqual(result(revise(partly2, 'giving', 'edge')), ['ready', 1, 'multi', []])
  assert.deepEqual(result(revise(challenge(right, []), 'giving', 'equal')), ['ready', 0, 'single', ['giving']])
  assert.deepEqual(result(revise(applyDecision(entry, never, { note: '人定', expand: 0, status: 'ready', extraAnswers: ['giving', 'given'] }), 'giving', 'no')), ['ready', 0, 'single', ['given']])
  assert.throws(() => revise(applyReject(never, '答案有错'), 'giving', 'equal'))
  assert.throws(() => revise(never, 'givving', 'edge'), /没有核过/)
  assert.throws(() => revise(never, 'To give', 'equal'), /标准答案/)
  assert.throws(() => revise(lost, 'gave', 'equal'), /decide/)
  assert.equal(fitsQuestionType("couldn't be shaped", 'shape', ['are shaped']), false)

  const record = validateQcEntry(entry.fingerprint, qcEntryOf(never))
  assert.deepEqual([record.extraAnswers, record.alternatives[0].verdict, record.checkedBy], [['giving', 'given'], 'equal', 'a + b + c + d'])
  const stats = summarize({ items: [entry, { ...entry, fingerprint: 'fedcba9876543210' }] }, { [entry.fingerprint]: never, fedcba9876543210: lost })
  assert.deepEqual([stats.tiers, stats.notes, stats.withExtraAnswers], [{ single: 1, passage: 1 }, { 'both-wrong': 1 }, 1])
})

test('fine categories: computed from answer and hint, missing labels named, nothing guessed', () => {
  const fine = (facet, route, hint, answer, extra = {}) => fineGrammarCategory({ facetKey: `grammar-fill.${facet}`, route, hint, answers: [answer], ...extra })
  assert.equal(fine('given.verb.finite', 'past-explicit-time', 'build', 'was built', { voice: 'passive' }).key, 'given.verb.finite/past-explicit-time/past/passive')
  assert.equal(fine('given.conversion.verb-to-noun', 'derived-noun', 'decide', 'decisions').key, 'given.conversion.verb-to-noun/tion')
  assert.equal(fine('given.conversion.adjective-to-noun', 'derived-noun', 'ill', 'illness').key, 'given.conversion.adjective-to-noun/ness')
  assert.equal(fine('given.conversion.noun-to-adjective', 'derived-adjective', 'belief', 'beliefs'), null)
  const preposition = { facetKey: 'grammar-fill.no-hint.preposition', route: 'fixed-collocation', hint: null, answers: ['on'] }
  assert.equal(missingFineLabel(preposition), 'partner')
  assert.equal(fineGrammarCategory({ ...preposition, qc: { partner: 'verb' } }).key, 'no-hint.preposition/on/verb')
  assert.equal(missingFineLabel({ ...preposition, qc: { partner: 'verb' } }), null)
  const participle = { facetKey: 'grammar-fill.given.verb.non-finite', route: 'attributive-participle', hint: 'lose', answers: ['lost'], form: 'done' }
  assert.equal(missingFineLabel(participle), 'position')
  assert.equal(fineGrammarCategory({ ...participle, stem: { before: 'He found the ', after: ' dog.' } }).key, 'given.verb.non-finite/attributive-participle/pre/done')
})

test('routes: publication visibility — hidden papers, staff-only papers and stale cut versions never leak', async () => {
  const { root, store } = fixture()
  try {
    store.writeQc({ schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA,
      entries: Object.fromEntries(store.qcQueue().items.map(entry => [entry.fingerprint, { status: 'ready', checkedBy: 'test-model' }])) })
    // 读者按卷给当前发布行：mock 卷看不到（软发布只给 Owner），2023 卷当前发布是第 2 版（切题用的是第 1 版）。
    const reader = { assetPublication: paperId => ({ 'paper-2024-i': { source_asset_version: 1 }, 'paper-2023-ii': { source_asset_version: 2 } })[paperId] ?? null }
    const listed = await call(store, 'GET', '/api/grammar-single-blank/items', { reader })
    assert.equal(listed.payload.total, 3, '2023 卷版本对不上，整道题不出')
    for (const item of listed.payload.items) assert.deepEqual(item.sources.map(source => source.paperId), ['paper-2024-i'], 'mock 卷出处不列')
    const hiddenItem = (await call(store, 'GET', '/api/grammar-single-blank/items')).payload.items.find(item => item.sources[0].paperId === 'paper-2023-ii')
    for (const [method, pathname, body] of [
      ['POST', '/api/grammar-single-blank/check', { itemId: hiddenItem.itemId, response: 'on' }],
      ['GET', `/api/grammar-single-blank/similar?itemId=${hiddenItem.itemId}`, null],
      ['GET', '/api/grammar-single-blank/by-question?paperId=paper-2023-ii&questionId=q-paper-2023-ii-61', null],
    ]) assert.equal((await call(store, method, pathname, { body, reader })).status, 404, pathname)
    const batch = await call(store, 'POST', '/api/grammar-single-blank/answers', { body: { itemIds: [hiddenItem.itemId] }, reader })
    assert.deepEqual(batch.payload.items, [])
    assert.deepEqual(batch.payload.missing, [hiddenItem.itemId])
    // 读者什么都不给（撤卷）：一道都不出。
    assert.equal((await call(store, 'GET', '/api/grammar-single-blank/items', { reader: { assetPublication: () => null } })).payload.total, 0)
    // 翻页游标指的题被过滤掉：当作翻到底，不从头再来。
    const stale = await call(store, 'GET', `/api/grammar-single-blank/items?cursor=${hiddenItem.itemId}`, { reader })
    assert.deepEqual([stale.payload.items.length, stale.payload.nextCursor], [0, null])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('spelling and quotes: practise is not practice; paired opening quotes stay', async () => {
  const { answerMatchKind } = await import('./cut.mjs')
  assert.equal(answerMatchKind('practise', ['practice']), null)
  const paired = cut(['“Go,” he said, “I __56__ (be) fine.'], [
    { questionId: 'q56', blankNo: 56, answerKey: 'am', analysis: { answer: 'am', facetKey: 'verb.tense', reason: 'r', evidence: [] } },
  ])
  assert.equal(paired.items[0].stem.before, '“Go,” he said, “I ')
})

test('source titles: shared short paper title, never an internal id or a placeholder title', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gsb-'))
  try {
    const assets = path.join(root, 'assets')
    writePaper(assets, 'paper-2020-bing', { title: 'source', region: '全国丙卷', paperName: '2020年全国丙卷', year: 2020,
      paragraphs: ['He arrived __56__ noon.'], blanks: [{ no: 56, answer: 'at' }] })
    writePaper(assets, 'paper-2021-x', { title: 'source', region: '浙江', year: 2021, paragraphs: ['We met __61__ Monday.'], blanks: [{ no: 61, answer: 'on' }] })
    writePaper(assets, 'paper-2022-y', { year: 2022, paperName: '2022年x', paragraphs: ['She waited __57__ the door.'], blanks: [{ no: 57, answer: 'by' }] })
    writePaper(assets, 'paper-mock-sz', { year: 2026, sourceType: '模拟题', paperName: '26.3广东深圳高三一模英语试卷', paragraphs: ['I __58__ there.'], blanks: [{ no: 58, answer: 'went' }] })
    writePaper(assets, 'paper-mock-100', { year: 2025, sourceType: '模拟题', paperName: '100所名校联考英语', paragraphs: ['You __59__ here.'], blanks: [{ no: 59, answer: 'are' }] })
    const store = createGrammarSingleBlankStore({ paperAssetsDir: assets, rootDir: path.join(root, 'data'), warn: () => {} })
    const titles = [...store.getSnapshot().items.values()].flatMap(occurrences => occurrences.map(occurrence => occurrence.source.title)).sort()
    assert.deepEqual(titles, ['2020 全国丙卷', '2021 浙江', '2022 x', '2025 100所名校联考', '2026 广东深圳一模'])
    for (const title of titles) assert.ok(!/source|paper-/.test(title), title)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('routes: items filter by predicate voice and tense', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gsb-'))
  try {
    const assets = path.join(root, 'assets')
    writePaper(assets, 'paper-2024-v', { paragraphs: ['The bridge __56__ (build) in 1990. It __57__ (open) every day now. People __58__ (cross) it.'],
      blanks: [{ no: 56, answer: 'was built', facetKey: 'grammar-fill.given.verb.finite', voice: 'passive', tense: 'past' }, { no: 57, answer: 'is opened', facetKey: 'grammar-fill.given.verb.finite', voice: 'passive', tense: 'present' },
        { no: 58, answer: 'cross', facetKey: 'grammar-fill.given.verb.finite', voice: 'active', tense: 'present' }] })
    const store = createGrammarSingleBlankStore({ paperAssetsDir: assets, rootDir: path.join(root, 'data'), warn: () => {} })
    store.writeQc({ schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA,
      entries: Object.fromEntries(store.qcQueue().items.map(entry => [entry.fingerprint, { status: 'ready', checkedBy: 'test-model' }])) })
    const blankNos = async query => (await call(store, 'GET', `/api/grammar-single-blank/items?${query}`)).payload.items.map(item => item.sources[0].blankNo).sort()
    assert.deepEqual(await blankNos('voice=passive'), [56, 57])
    assert.deepEqual(await blankNos('voice=passive&tense=past'), [56])
    assert.deepEqual(await blankNos('voice=active'), [58])
    const listed = await call(store, 'GET', '/api/grammar-single-blank/items?voice=passive')
    assert.ok(!JSON.stringify(listed.payload).includes('"voice"'), '题面不带语态字段')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('right after a repair is published, items asked for by id and draft blocks are complete; a withdrawn paper stays gone', async () => {
  const { root, store: seed } = fixture()
  try {
    const assets = path.join(root, 'assets')
    let gate = Promise.resolve() // holds the background rebuild where a real library would still be read
    const store = createGrammarSingleBlankStore({ paperAssetsDir: assets, rootDir: path.join(root, 'data'), warn: () => {},
      runWithReader: async action => { await gate; return action() } })
    seed.writeQc({ schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA,
      entries: Object.fromEntries(seed.qcQueue().items.map(entry => [entry.fingerprint, { status: 'ready', checkedBy: 'test-model' }])) })
    const versions = { 'paper-2024-i': 1, 'paper-mock-x': 1, 'paper-2023-ii': 1 }
    const reader = { assetPublication: paperId => versions[paperId] ? { source_asset_version: versions[paperId] } : null }
    const before = (await call(store, 'GET', '/api/grammar-single-blank/items', { reader })).payload.items
    const { itemId } = before.find(item => item.sources[0].paperId === 'paper-2023-ii')
    const other = before.find(item => item.sources[0].paperId === 'paper-2024-i').itemId
    const draftBlock = () => createDraftBlockKinds({
      resolveGrammarItems: ids => resolveGrammarItemsForRequest({ grammarSingleBlankStore: store, grammarSingleBlankPublicationReader: () => reader }, ids, { enabled: true }),
    }).kinds.get('grammar-single-blank').resolve({ itemIds: [itemId, other] })

    // Publishes a repair of another part of the paper (same sentence, new version) and holds the rebuild.
    const repair = version => {
      for (const file of ['paper-asset.json', 'analyses/grammar-fill-analysis-v1.json']) {
        const full = path.join(assets, 'paper-2023-ii/latest', file)
        const document = JSON.parse(readFileSync(full, 'utf8'))
        if (document.paper) document.paper.assetVersion = version
        else document.sourceAssetVersion = version
        writeFileSync(full, JSON.stringify(document, null, version))
      }
      versions['paper-2023-ii'] = version
      let release
      gate = new Promise(resolve => { release = resolve })
      const rebuilt = store.refresh()
      setTimeout(release, 40)
      return rebuilt
    }
    const byId = [
      ['GET', '/api/grammar-single-blank/by-question?paperId=paper-2023-ii&questionId=q-paper-2023-ii-61', null],
      ['POST', '/api/grammar-single-blank/check', { itemId, response: 'on' }],
      ['GET', `/api/grammar-single-blank/similar?itemId=${itemId}`, null],
      ['POST', '/api/grammar-single-blank/answers', { itemIds: [itemId, other] }],
    ]
    let version = 1
    for (const [method, pathname, body] of byId) {
      const rebuilt = repair(++version)
      assert.equal(store.isRefreshing(), true)
      const { status, payload } = await call(store, method, pathname, { body, reader })
      assert.equal(status, 200, pathname)
      if (payload.missing) assert.deepEqual([payload.missing, payload.items.length], [[], 2])
      await rebuilt
    }

    let rebuilt = repair(++version)
    assert.equal(draftBlock().offlineCount, 1, 'without the wait the printed block would miss an item')
    const started = performance.now()
    await waitForGrammarRefresh(store, '/api/my-space/overview', { enabled: true }) // prints no block: does not wait
    assert.ok(performance.now() - started < 20 && store.isRefreshing())
    await waitForGrammarRefresh(store, '/api/draft-papers/d1/print-pdf', { enabled: false }) // bank off: no block to wait for
    assert.ok(performance.now() - started < 20 && store.isRefreshing())
    await waitForGrammarRefresh(store, '/api/draft-papers/d1/print-pdf', { enabled: true })
    assert.deepEqual([draftBlock().offlineCount, draftBlock().onlineCount], [0, 2])
    await rebuilt

    // Withdrawn: waiting does not bring it back.
    rebuilt = repair(++version)
    delete versions['paper-2023-ii']
    for (const [method, pathname, body] of byId.slice(0, 3)) assert.equal((await call(store, method, pathname, { body, reader })).status, 404, pathname)
    const batch = await call(store, 'POST', '/api/grammar-single-blank/answers', { body: { itemIds: [itemId, other] }, reader })
    assert.deepEqual(batch.payload.missing, [itemId])
    assert.equal(draftBlock().offlineCount, 1)
    await rebuilt

    // A rebuild that hangs: the wait is capped.
    gate = new Promise(() => {})
    void store.refresh()
    const capped = performance.now()
    await store.settled(30)
    assert.ok(performance.now() - capped < 1000 && store.isRefreshing())
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('答案表括号里的可省字母和可省词：两种写法都判对，题目指纹不变', () => {
  const accepts = (key, ...responses) => responses.map(response => matchesGrammarFillAnswer(response, acceptedAnswerForms(key)))
  assert.deepEqual(accepts('has fuel(l) ed', 'has fueled', 'has fuelled', 'has fuel'), [true, true, false])
  assert.deepEqual(accepts('signal(l)ing', 'signaling', 'signalling'), [true, true])
  assert.deepEqual(accepts('description(s)', 'description', 'descriptions', 's'), [true, true, false])
  assert.deepEqual(accepts('are (being) told', 'are told', 'are being told'), [true, true])
  assert.deepEqual(accepts('were(are)', 'were', 'are', 'wereare'), [true, true, false])
  assert.deepEqual(accepts('were added (was added)', 'were added', 'was added'), [true, true])
  assert.deepEqual(accepts('in(on)', 'in', 'on'), [true, true])
  assert.deepEqual(accepts('fuel(l)ed (has fueled)', 'fueled', 'fuelled', 'has fueled'), [true, true, true])
  assert.deepEqual(accepts('travel(l)er(s)', 'traveler', 'travellers'), [true, true])
  assert.deepEqual(acceptedAnswerForms('is (are) made'), answerAlternatives('is (are) made'))
  assert.deepEqual(acceptedAnswerForms('learned(t)'), answerAlternatives('learned(t)'))
  assert.deepEqual(acceptedAnswerForms('which / that'), answerAlternatives('which / that'))
  const [item] = cut(['She gave a __56__ (describe) of the town.'], [blank(56, 'description(s)')]).items
  assert.deepEqual(item.answers, ['description', 'descriptions'])
  assert.equal(item.fingerprint, singleBlankFingerprint({ ...item.stem, answers: answerAlternatives('description(s)') }))
})

test('certain label conflicts: only what the answer settles, and only when another route of the facet fits', () => {
  const item = (short, route, answers, { hint = null, before = 'They ', features = [], voice = 'active' } = {}) =>
    ({ facetKey: `grammar-fill.${short}`, route, features, hint, answers, voice, before })
  const codes = (...args) => certainLabelIssues(item(...args)).map(({ code }) => code)
  const finite = 'given.verb.finite'
  assert.deepEqual(codes(finite, 'present-stable-description', ['will become'], { hint: 'become' }), ['tense-route'])
  assert.deepEqual(codes(finite, 'future-explicit-marker', ['will become'], { hint: 'become' }), [])
  assert.deepEqual(codes(finite, 'past-context-cue', ['is made', 'was made'], { hint: 'make', voice: 'passive' }), [])
  assert.deepEqual(codes(finite, 'modal-passive', ['was made'], { hint: 'make', voice: 'passive' }), ['tense-route'])
  assert.deepEqual(codes(finite, 'modal-passive', ['will be made'], { hint: 'make', voice: 'passive' }), [])
  // 答案自己说不清时态的一律放过，否则导题会卡在没有路线可选。
  for (const [route, answers, hint, before] of [
    ['past-context-cue', ["didn't realize"], 'not realize', 'At first I '],
    ['past-narrative-chain', ['gave up'], 'give up', 'Then he '],
    ['past-context-cue', ['would be'], 'be', 'He said it '],
    ['past-context-cue', ['had to walk'], 'walk', 'He '],
    ['modal-passive', ['be held', 'should be held'], 'hold', 'He suggested that the meeting '],
    ['present-perfect-explicit-marker', ['taken'], 'take', 'She has already '],
    ['present-perfect-explicit-marker', ['discovered'], 'discover', 'Scientists have recently '],
    ['modal-passive', ['recycled'], 'recycle', 'The waste can be collected and '],
  ]) assert.deepEqual(codes(finite, route, answers, { hint, before }), [], answers[0])
  const verb = 'given.conversion.noun-to-verb'
  assert.deepEqual(codes(verb, 'finite-result', ['strengthen'], { hint: 'strength', features: ['present-stable-description'] }), [])
  assert.deepEqual(codes(verb, 'finite-result', ['strengthened'], { hint: 'strength', features: ['present-stable-description'] }), ['tense-route'])
  // 名词变动词的现在时：词形和提示词差得远，也不能当成过去时。
  for (const [hint, answer] of [['courage', 'encourages'], ['danger', 'endangers'], ['power', 'empowers'], ['success', 'succeed'], ['success', 'succeeds'],
    ['food', 'feed'], ['food', 'feeds'], ['blood', 'bleed'], ['sale', 'sell'], ['sale', 'sells'], ['belief', 'believe']]) {
    assert.deepEqual(codes(verb, 'finite-result', [answer], { hint, features: ['present-stable-description'] }), [], answer)
  }
  assert.deepEqual(codes(verb, 'finite-result', ['encouraged'], { hint: 'courage', features: ['present-stable-description'] }), ['tense-route'])
  assert.deepEqual(codes(verb, 'finite-result', ['encourages'], { hint: 'courage', features: ['past-context-cue'] }), ['tense-route'])
  assert.deepEqual(codes(finite, 'past-context-cue', ['agreed'], { hint: 'agree' }), [])
  // 空前有情态动词的 have done、be going to、be always doing 都看意思。
  assert.deepEqual(codes(finite, 'modal-passive', ['have been told'], { hint: 'tell', voice: 'passive', before: 'They should ' }), [])
  assert.deepEqual(codes(finite, 'future-explicit-marker', ['have finished'], { hint: 'finish', before: 'By then we will ' }), [])
  assert.deepEqual(codes(finite, 'future-explicit-marker', ['is going to hold'], { hint: 'hold', before: 'The school ' }), [])
  assert.deepEqual(codes(finite, 'present-frequency-marker', ['is always complaining'], { hint: 'complain', before: 'He ' }), [])
  assert.deepEqual(codes(finite, 'past-context-cue', ['have finished'], { hint: 'finish' }), ['tense-route'])
  assert.deepEqual(codes('no-hint.article', 'the-anaphoric', ['a']), ['article-route'])
  assert.deepEqual(codes('no-hint.article', 'the-anaphoric', ['a', 'the']), [])
  const coordinating = 'no-hint.conjunction.coordinating'
  assert.deepEqual(codes(coordinating, 'contrast', ['However']), [])
  assert.deepEqual(codes(coordinating, 'not-only-but-also', ['also']), [])
  assert.deepEqual(codes(coordinating, 'contrast', ['so']), ['word-route'])
  assert.deepEqual(codes(coordinating, 'contrast', ['otherwise']), [])
  const relative = 'no-hint.conjunction.relative-clause'
  assert.deepEqual(codes(relative, 'missing-adverbial', ['that']), [])
  assert.deepEqual(codes(relative, 'missing-possessive', ['which']), ['word-route'])
  // 拿不准的只当疑点列给人看，和拦下的不重复。
  assert.deepEqual(doubtfulLabelIssues(item(finite, 'modal-passive', ['was made'], { hint: 'make', voice: 'passive' })).map(({ code }) => code), ['modal-missing'])
})

test('a lone be with the doing printed after the blank may take a progressive route, never has to', () => {
  const item = (route, answer, after) => ({ facetKey: 'grammar-fill.given.verb.finite', route, features: [], hint: 'be', answers: [answer], voice: 'active', before: 'But Cobb and others ', after })
  const codes = (...args) => [...certainLabelIssues(item(...args)), ...doubtfulLabelIssues(item(...args))].map(({ code }) => code)
  const progressive = 'present-progressive-current-action'
  for (const after of [' now questioning that idea', ' (be) now questioning that idea', '（be) now questioning it', ' （be） often working', ' no longer working', ' (be) breathing hard', ' now challenging that idea', ' confusing the two', ' still not questioning it', ' questioning it']) {
    assert.deepEqual(codes(progressive, 'are', after), [], after)
  }
  assert.deepEqual(codes('past-progressive-background', 'were', ' slowly walking home'), [])
  for (const after of [' a photovoltaic park', ' previously unprotected', ' of the view that questioning helps', ' (be) nothing but a dream', ' everything to me', ' during the war', ' interesting to see', undefined]) {
    assert.deepEqual(codes(progressive, 'are', after), ['tense-route'], String(after))
  }
  assert.deepEqual(codes(progressive, 'were', ' now questioning it'), ['tense-route'])
  // among them were pitching pots：doing 是名词，原来的路线照样能用。
  assert.deepEqual(codes('past-context-cue', 'were', ' pitching pots, a game of skill'), [])
  const fine = (route, answer, after) => fineGrammarCategory({ ...item(route, answer, after), stem: { before: '', after } })?.key
  assert.equal(fine(progressive, 'are', ' now questioning it'), `given.verb.finite/${progressive}/present-progressive/active`)
  assert.equal(fine('past-context-cue', 'were', ' pitching pots'), 'given.verb.finite/past-context-cue/past/active')
})

test('QC records from cut-1 do not count: the item goes back to pending', () => {
  const { root, store } = fixture()
  const file = path.join(root, 'data', 'qc-v1.json')
  try {
    const [item] = [...store.getSnapshot().items.values()][0]
    mkdirSync(path.dirname(file), { recursive: true })
    for (const [cutRule, status] of [['cut-1', 'pending'], ['cut-2', 'ready']]) {
      writeFileSync(file, JSON.stringify({ schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA, entries: { [item.fingerprint]: { status: 'ready', expand: 0, cutRule } } }))
      const fresh = createGrammarSingleBlankStore({ paperAssetsDir: path.join(root, 'assets'), rootDir: path.join(root, 'data'), warn: () => {} })
      assert.equal(fresh.getSnapshot().items.get(item.itemId)[0].qcStatus, status)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// BUB-554：12-23 冷启动后第一次开质检清单把主线程占了 3.1 秒。
test('QC queue: the sliced build gives the same list and hands the event loop back between items', async () => {
  const { root, store } = fixture()
  try {
    const expected = store.qcQueue({ onlyPending: false })
    let turns = 0
    let running = true
    const count = () => { if (running) { turns += 1; setImmediate(count) } }
    setImmediate(count)
    const sliceEach = await store.buildQcQueue({ onlyPending: false })
    running = false
    assert.deepEqual(sliceEach, expected)
    assert.ok(turns >= 1)
    assert.equal((await store.buildQcQueue({ limit: 1 })).items.length, 1)

    // A paper that changes version while the list is being made is left for the next list.
    const snapshot = store.getSnapshot()
    const file = path.join(root, 'assets/paper-2023-ii/latest/analyses/grammar-fill-analysis-v1.json')
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), sourceAssetVersion: 99 }))
    const midway = await store.buildQcQueue({ onlyPending: false, snapshot })
    const inOther = item => snapshot.items.get(item.itemId)[0].paperId !== 'paper-2023-ii'
    assert.deepEqual(midway.items, expected.items.filter(inOther))
    assert.ok(midway.items.length < expected.items.length)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a cold store is built in the background before the request, and a QC upload never leaves it cold', async () => {
  const { root } = fixture()
  const scans = []
  const off = onLibraryScanSync(entry => scans.push(entry))
  try {
    const store = createGrammarSingleBlankStore({ paperAssetsDir: path.join(root, 'assets'), rootDir: path.join(root, 'data'), warn: () => {},
      runWithReader: async action => action() })
    const routes = [[/^GET$/, /^\/api\/grammar-single-blank\/qc-queue$/, () => store.libraryIndex]]
    await awaitRouteLibraryIndexes(routes, 'GET', '/api/health')
    await awaitRouteLibraryIndexes(routes, 'PUT', '/api/grammar-single-blank/qc-queue')
    assert.equal(store.isWarm(), false, 'other requests do not wait')
    await awaitRouteLibraryIndexes(routes, 'GET', '/api/grammar-single-blank/qc-queue')
    assert.equal(store.isWarm(), true)

    await awaitRouteLibraryIndexes([[/^GET$/, /./, auth => { assert.equal(auth.authMode, 'enforced'); return null }]], 'GET', '/x', { authMode: 'enforced' })

    const [entry] = store.qcQueue().items
    const before = store.getSnapshot()
    store.writeQc({ schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA, entries: { [entry.fingerprint]: { status: 'ready', checkedBy: 't' } } })
    assert.equal(store.getSnapshot(), before, 'the old snapshot serves while the new one is built')
    const queue = await call(store, 'GET', '/api/grammar-single-blank/qc-queue', { session: AGENT })
    assert.ok(!queue.payload.items.some(item => item.fingerprint === entry.fingerprint), 'the queue after an upload reflects it')
    assert.deepEqual(scans, [])

    // A build that fails: the wait ends at once and the request goes on.
    const broken = { isWarm: () => false, build: () => Promise.reject(new Error('no')), task: 'grammar-single-blank' }
    await awaitRouteLibraryIndexes([[/^GET$/, /./, () => broken]], 'GET', '/x', {}, 5_000)
  } finally { off(); rmSync(root, { recursive: true, force: true }) }
})
