// 语法单空题库（线程 A）：切题规则 cut-1、侧库（现切 + 质检结果）、接口和答案隔离。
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

test('evidence pulls in its sentence; the fragment is always contiguous original text', () => {
  const paragraphs = ['We __56__ (hire) bikes at the gate. The bikes were old. It took us 3 hours to ride round.']
  const result = cut(paragraphs, [blank(56, 'hired', {
    facetKey: 'grammar-fill.given.verb.finite', hint: 'hire',
    evidence: [{ type: 'time-marker', signalText: 'It took us 3 hours', signalSide: 'passage' }],
  })])
  const [item] = result.items
  assert.equal(item.sentenceCount, 3)
  assert.equal(display(item.stem), 'We ____ (hire) bikes at the gate. The bikes were old. It took us 3 hours to ride round.')
  const at = item.stem.after.indexOf('It took us 3 hours')
  assert.deepEqual(item.evidence[0].at, { part: 'after', start: at, end: at + 'It took us 3 hours'.length })
})

test('forced routes: no located antecedent → previous sentence; located (even same sentence) → stays single', () => {
  const paragraphs = ['A boy found a dog in the park. He took __56__ dog home.']
  const missing = cut(paragraphs, [blank(56, 'the', {
    facetKey: 'grammar-fill.no-hint.article', similarityProfile: { route: 'the-anaphoric', features: [] },
    evidence: [{ type: 'determiner', signalText: 'dog home', signalSide: 'passage' }],
  })]).items[0]
  assert.equal(missing.contextKind, 'context')
  assert.equal(missing.forcedContext, true)
  assert.equal(display(missing.stem), 'A boy found a dog in the park. He took ____ dog home.')
  const sameSentence = cut(['He found a dog and took __56__ dog home.'], [blank(56, 'the', {
    facetKey: 'grammar-fill.no-hint.article', similarityProfile: { route: 'the-anaphoric', features: [] },
    evidence: [{ type: 'antecedent', signalText: 'a dog', signalSide: 'passage' }],
  })]).items[0]
  assert.equal(sameSentence.contextKind, 'single')
  // 给了提示词的代词题不按考点强制（只按 route）。
  const pronoun = cut(['Many people visit. They imagine __56__ (they) living long ago.'], [blank(56, 'themselves', {
    facetKey: 'grammar-fill.given.pronoun', hint: 'they', similarityProfile: { route: 'reflexive-pronoun', features: [] },
  })]).items[0]
  assert.equal(pronoun.contextKind, 'single')
})

test('past-narrative-chain needs another past predicate in the fragment', () => {
  const analysis = { facetKey: 'grammar-fill.given.verb.finite', hint: 'go', similarityProfile: { route: 'past-narrative-chain', features: [] },
    evidence: [{ type: 'time-marker', signalText: 'Then', signalSide: 'passage' }] }
  // 时间标志已在本句定位到，强制带上文不触发；只看「片段里有没有别的过去时谓语」。
  const bare = cut(['We visited the old town. Then we __56__ (go) to the river.'], [blank(56, 'went', analysis)]).items[0]
  assert.equal(bare.sentenceCount, 2)
  const enough = cut(['We visited the old town. Then we __56__ (go) to the river and walked home.'], [blank(56, 'went', analysis)]).items[0]
  assert.equal(enough.sentenceCount, 1)
})

test('exclusions: missing answer, answer mismatch, evidence not found are reported, not guessed', () => {
  const result = cut(['One __56__ two __57__ three __58__ four.'], [
    { questionId: 'q-56', blankNo: 56, answerKey: null, analysis: { answer: 'x', evidence: [] } },
    blank(57, 'and', { answer: 'but' }),
    blank(58, 'or', { evidence: [{ type: 'parallel', signalText: 'nowhere to be found', signalSide: 'passage' }] }),
  ])
  assert.deepEqual(result.excluded.map(entry => entry.reason), ['answer-missing', 'answer-mismatch', 'evidence-unlocated'])
  assert.equal(result.items.length, 0)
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

test('too wide → passage with narrow candidates; QC width decides the final fragment', () => {
  const filler = 'This sentence only adds a little more length to the passage here.'
  const paragraphs = [`Someone who is blind came. ${filler} ${filler} The paintings show art to __56__ blind people.`]
  const analysis = { facetKey: 'grammar-fill.no-hint.article', evidence: [{ type: 'antecedent', signalText: 'Someone who is blind', signalSide: 'passage' }] }
  const wide = cut(paragraphs, [blank(56, 'the', analysis)]).items[0]
  assert.equal(wide.contextKind, 'passage')
  assert.deepEqual(wide.narrow.map(entry => entry.scope), ['blank-sentence'])
  const narrowed = cut(paragraphs, [blank(56, 'the', analysis)], new Map([['q-56', 'blank-sentence']])).items[0]
  assert.equal(narrowed.contextKind, 'single')
  assert.equal(narrowed.fingerprint, wide.fingerprint, 'QC is keyed by the base fragment')
  const expanded = cut(['First one. Second one. He went __56__ the shop.'], [blank(56, 'to')], new Map([['q-56', 1]])).items[0]
  assert.equal(display(expanded.stem), 'Second one. He went ____ the shop.')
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
  const entry = validateQcEntry('0123456789abcdef', { status: 'ready', expand: 0, checkedBy: 'a + b', extraAnswers: [' giving ', 'giving'], tier: 'review-accept-alt', rounds: [{ stage: 0, model: 'a', answer: 'giving', correct: false }], judge: { model: 'c', answer: 'giving', valid: true, reason: 'ok' } })
  assert.deepEqual(entry.extraAnswers, ['giving'])
  assert.equal(entry.judge.valid, true)
  assert.throws(() => validateQcEntry('0123456789abcdef', { status: 'ready', checkedBy: 'a', extraAnswers: 'giving' }), /extraAnswers/)
})

test('QC three tiers: both correct, one correct → judge, both wrong → widen, unchanged → review, Agent decisions', async () => {
  const { gradeRound, applyJudge, applyDecision, initialState, qcEntryOf, summarize } = await import('../../scripts/grammar-single-blank/qc.mjs')
  const stem = { before: 'He began ', hint: 'give', after: ' money.' }
  const entry = { fingerprint: '0123456789abcdef', answers: ['to give'], stages: [{ expand: 0, stem }, { expand: 1, stem }, { expand: 2, stem }] }
  const pick = (a, b) => [{ model: 'haiku', answer: a }, { model: 'sonnet', answer: b }]

  const both = gradeRound(entry, initialState(entry), pick('to give', 'To  give'))
  assert.equal(both.tier, 'both-correct')
  assert.deepEqual(both.done, { status: 'ready', expand: 0 })

  const one = gradeRound(entry, initialState(entry), pick('to give', 'giving'))
  assert.equal(one.phase, 'judge')
  assert.equal(one.candidate, 'giving')
  const invalid = applyJudge(entry, one, { model: 'opus', valid: false, reason: 'x' })
  assert.equal(invalid.tier, 'judge-ready')
  const valid = applyJudge(entry, one, { model: 'opus', valid: true, reason: '都对' })
  assert.equal(valid.phase, 'review')
  assert.equal(valid.reason, 'alt-valid')
  assert.throws(() => applyDecision(entry, valid, { action: 'keep', note: 'x' }), /rule/)
  assert.throws(() => applyDecision(entry, valid, { action: 'keep', rule: 'hint-copied' }), /note/)
  assert.equal(applyDecision(entry, valid, { action: 'keep', rule: 'hint-copied', note: '照抄提示词' }).tier, 'review-keep')
  assert.throws(() => applyDecision(entry, valid, { action: 'accept-alt', answers: ['giving'] }), /note/)
  assert.throws(() => applyDecision(entry, valid, { action: 'accept-alt', answers: ['give'], note: 'x' }), /裁决判成立的那个答案/)
  const accepted = applyDecision(entry, valid, { action: 'accept-alt', answers: ['giving'], note: '结果状语也成立' })
  assert.deepEqual(accepted.extraAnswers, ['giving'])
  assert.deepEqual(accepted.done, { status: 'ready', expand: 0 })
  const record = qcEntryOf(entry, { ...accepted, decidedBy: 'agent' })
  assert.equal(record.checkedBy, 'haiku + sonnet + opus + agent')
  assert.equal(record.tier, 'review-accept-alt')
  assert.equal(validateQcEntry(entry.fingerprint, record).extraAnswers[0], 'giving')

  // 都错 → 扩一句；扩完两个答案都没变 → 停，转 review。
  const wrong1 = gradeRound(entry, initialState(entry), pick('give', 'gives'))
  assert.equal(wrong1.phase, 'blind')
  assert.equal(wrong1.stage, 1)
  const unchanged = gradeRound(entry, wrong1, pick('give', 'Gives'))
  assert.equal(unchanged.phase, 'review')
  assert.equal(unchanged.reason, 'widen-unchanged')
  assert.equal(qcEntryOf(entry, unchanged).status, 'review')
  assert.equal(qcEntryOf(entry, unchanged).tier, 'review-pending')
  assert.equal(qcEntryOf(entry, wrong1), null)
  // Agent 选更宽宽度 → 回盲做，新宽度上照样三档。
  const widened = applyDecision(entry, unchanged, { action: 'expand', expand: 2 })
  assert.equal(widened.phase, 'blind')
  assert.equal(widened.stage, 2)
  assert.equal(qcEntryOf(entry, widened), null)
  const passed = gradeRound(entry, widened, pick('to give', 'to give'))
  assert.equal(passed.tier, 'review-expand')
  assert.deepEqual(passed.done, { status: 'ready', expand: 2 })
  const split = gradeRound(entry, widened, pick('to give', 'giving'))
  assert.equal(split.phase, 'judge')
  assert.equal(split.judge, null)
  const rejudged = applyJudge(entry, split, { model: 'opus', valid: false, reason: '新片段里不成立' })
  assert.equal(rejudged.tier, 'review-expand')
  assert.deepEqual(rejudged.done, { status: 'ready', expand: 2 })
  assert.equal(rejudged.extraAnswers.length, 0)
  const stillValid = applyJudge(entry, split, { model: 'opus', valid: true, reason: '也成立' })
  assert.throws(() => applyDecision(entry, stillValid, { action: 'expand', expand: 1 }), /扩过一次/)
  assert.equal(applyDecision(entry, stillValid, { action: 'accept-alt', answers: ['giving'], note: '复核也成立' }).tier, 'review-accept-alt')
  // 新宽度上两个都错：expand-failed，不会变成 accept-alt。
  const failed = gradeRound(entry, widened, pick('give', 'gives'))
  assert.equal(failed.reason, 'expand-failed')
  assert.throws(() => applyDecision(entry, failed, { action: 'accept-alt', answers: ['give'], note: 'x' }), /裁决判成立/)
  assert.equal(applyDecision(entry, failed, { action: 'reject' }).done.status, 'rejected')
  assert.throws(() => applyDecision(entry, unchanged, { action: 'expand', expand: 3 }), /没有宽度/)
  assert.equal(applyDecision(entry, unchanged, { action: 'reject' }).done.status, 'rejected')
  assert.throws(() => applyDecision(entry, unchanged, { action: 'keep' }), /keep/)

  // 扩到头仍都错（答案在变）→ review widen-exhausted。
  let state = initialState(entry)
  for (const [a, b] of [['a', 'b'], ['c', 'd'], ['e', 'f']]) state = gradeRound(entry, state, pick(a, b))
  assert.equal(state.reason, 'widen-exhausted')

  const queue = { items: [entry, { ...entry, fingerprint: 'fedcba9876543210' }] }
  const stats = summarize(queue, { [entry.fingerprint]: both, fedcba9876543210: invalid })
  assert.equal(stats.ready, 2)
  assert.deepEqual(stats.firstRound, { bothCorrect: 1, oneCorrect: 1, bothWrong: 0 })
  assert.equal(stats.judge.altInvalid, 1)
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
      blanks: [{ no: 56, answer: 'was built', voice: 'passive', tense: 'past' }, { no: 57, answer: 'is opened', voice: 'passive', tense: 'present' },
        { no: 58, answer: 'cross', voice: 'active', tense: 'present' }] })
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
