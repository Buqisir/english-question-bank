import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { locateReadingCards } from '../../shared/reading-cards/cards.mjs'
import { advanceCards, cardGroups, cardProblems, onlineCards } from './import-cards.mjs'

const PAPER = 'paper-x'
const gid = name => `group:${PAPER}:${name}`
const TEXT = { 'reading-a': 'The control group drank soft water. Nobody minded.', cloze: 'She 41 the marathon in the end. It was her calling.' }

function paper(text = TEXT, answers = { 21: 'B', 41: 'A' }) {
  const stream = (group, leaves) => {
    let whole = ''
    const placed = leaves.map(([kind, id, value]) => { const start = whole.length; whole += `${value}\n`; return { kind, id, start, end: start + value.length } })
    return { streamId: group, groupId: gid(group), text: whole, leaves: placed }
  }
  const options = (question, values) => values.map((value, index) => ['option', `${question}:${'ABCD'[index]}`, value])
  const source = { streams: [
    stream('reading-a', [['paragraph', 'b1', text['reading-a']], ['question-stem', 'q21', 'What did the control group drink?'], ...options('q21', ['Hard water', 'Tap water'])]),
    stream('cloze', [['paragraph', 'b2', text.cloze], ...options('q41', ['finished', 'watched'])])] }
  const group = (name, familyContractId, number) => ({ familyContractId, projectedOccurrences: [{ groupId: gid(name), familyContractId, numbering: [{ questionId: `q${number}`, number }] }] })
  const consumption = { selections: [group('reading-a', 'reading', 21), group('cloze', 'cloze', 41), group('application', 'application-writing', 66)] }
  const answerKey = { answers: Object.fromEntries(Object.entries(answers).map(([number, answer]) => [`q${number}`, { questionId: `q${number}`, answer }])) }
  return { source, consumption, answerKey, groups: cardGroups({ source, consumption, answerKey }) }
}
const card = extra => ({ anchor: 'control group', category: '跨学科 · 心理学', title: 'control group 对照组', concept: '实验里不做处理、用来对比的一组。', here: '这组人喝的是软水。',
  question: 21, questionLine: '所以选 B。', flag: '', sources: [], ...extra })

function workspace(run) {
  const dir = mkdtempSync(path.join(tmpdir(), 'import-cards-'))
  const write = (name, value) => writeFileSync(path.join(dir, name), JSON.stringify(value))
  const read = name => JSON.parse(readFileSync(path.join(dir, name), 'utf8'))
  try { run({ dir, write, read, step: (from = paper(), concepts = {}) => advanceCards({ dir, paperId: PAPER, groups: from.groups, source: from.source, concepts }) }) } finally { rmSync(dir, { recursive: true, force: true }) }
}
const opened = [{ url: 'https://example.org/a', checkedOn: '2026-12-24' }]
const checkAll = (request, verdicts = {}) => ({ draft: request.draft, cards: request.cards.map(({ id }) => ({ id, verdict: 'ok', sources: opened, ...verdicts[id] })) })

test('the request holds only where a mark can go; the writing task is left out', () => {
  const { groups } = paper()
  assert.deepEqual(groups.map(({ group }) => group), ['reading-a', 'cloze'])
  assert.deepEqual(groups[0].places.map(({ kind }) => kind), ['paragraph', 'option', 'option'])
  assert.deepEqual(groups[1].places.map(({ kind }) => kind), ['paragraph'], 'a cloze option is one big button')
  assert.deepEqual(groups[1].questions, [{ number: 41, stem: null, options: ['A. finished', 'B. watched'], answer: 'A' }])
})

test('the self-check catches what needs no web', () => {
  const [reading, cloze] = paper().groups
  const bad = (extra, request = reading, bank) => cardProblems(card(extra), request, bank).join()
  assert.equal(bad({}), '')
  assert.match(bad({ anchor: 'What did' }), /能放标记/)
  assert.match(bad({ questionLine: '所以选 A。' }), /选 B/)
  assert.match(bad({ here: '这里要选 B。' }), /不能写选哪个/)
  assert.match(bad({ category: '跨学科' }), /类别/)
  assert.match(bad({ concept: '目前最快的纪录。' }), /年份/)
  assert.equal(bad({ concept: '到 2024 年为止，目前最快的纪录。' }), '')
  assert.match(bad({ title: 'football 美式橄榄球😀' }), /「😀」卷面字体没有/)
  assert.equal(bad({ title: 'football 美式橄榄球' }), '')
  assert.match(bad({ question: 30 }), /没有第 30 题/)
  const inCloze = extra => bad({ anchor: 'marathon', question: null, questionLine: '', ...extra }, cloze)
  assert.equal(inCloze({}), '')
  assert.match(inCloze({ here: '她 finished 了全程。' }), /第 41 空的答案/)
  const bank = { calling: { category: '俗语', title: 'calling 天职', concept: '生来该做的事。', sources: [] } }
  assert.match(bad({ conceptId: 'calling' }, reading, bank), /不要再写/)
  assert.match(cardProblems({ anchor: 'calling', conceptId: 'other', here: '指跑步。' }, cloze, bank).join(), /没有共用条目/)
  assert.deepEqual(cardProblems({ anchor: 'calling', conceptId: 'calling', here: '指跑步。' }, cloze, bank), [])
})

test('write, check, decide, done; a rerun at any point asks for the same thing and dispatches nothing new', () => workspace(({ dir, write, read, step }) => {
  const twice = (...args) => { const first = step(...args); assert.deepEqual(step(...args), first); return first }
  assert.deepEqual([twice().action, step().groups], ['write', ['reading-a', 'cloze']])
  assert.equal(existsSync(path.join(dir, 'round-2')), false)
  write('round-1/draft.json', { groups: [{ group: 'reading-a', cards: [card(), card({ anchor: 'soft water', question: null, questionLine: '' })] }] })
  assert.match(twice().problems.join(), /cloze：没有写/)
  const draft = { groups: [{ group: 'reading-a', cards: [card(), card({ anchor: 'soft water', question: null, questionLine: '' })] }, { group: 'cloze', cards: [], none: '都是熟词' }] }
  write('round-1/draft.json', draft)
  assert.deepEqual([twice().action, step().cards], ['check', 2])
  const request = read('round-1/check-request.json')
  assert.deepEqual([request.cards[0].testsThis, 'flag' in request.cards[0], request.groups.length], [false, false, 1])
  write('round-1/check.json', { draft: request.draft, cards: [{ id: request.cards[0].id, verdict: 'ok' }] })
  assert.match(twice().problems.join('\n'), /sources 至少一条[\s\S]*没有核/)
  const [first, second] = request.cards.map(({ id }) => id)
  write('round-1/check.json', checkAll(request, { [first]: { verdict: 'fix', problem: '原文没说', suggestion: '改成……' }, [second]: { verdict: 'drop', problem: '学生都知道' } }))
  assert.deepEqual(twice().open.map(({ id }) => id), [first, second])
  const seen = new Map(step().open.map(({ id, of }) => [id, of]))
  const decide = (id, extra) => ({ id, of: seen.get(id), decision: 'adopt', reason: '对', ...extra })
  write('decisions.json', { decisions: [decide(first), decide(second)] })
  assert.match(step().open[0].need, /改成什么/)
  write('decisions.json', { decisions: [decide(first, { card: { here: '这里要选 B。' } }), decide(second)] })
  assert.match(step().open[0].need, /改过以后.*选哪个/)
  write('decisions.json', { decisions: [decide(first, { card: { here: '喝软水的那组。' } }), decide(second)] })
  const { document } = twice()
  assert.deepEqual([document.counts, document.none, document.waitingOwner], [{ written: 2, ok: 0, fixed: 1, dropped: 1, kept: 0 }, [{ group: 'cloze', reason: '都是熟词' }], []])
  assert.deepEqual(document.body.cards.map(({ id, here }) => [id, here]), [[first, '喝软水的那组。']])
  assert.deepEqual(document.body.concepts[first].sources, ['https://example.org/a'], 'only pages the checker opened')
  assert.equal(locateReadingCards(paper().source, document.body.cards).placed.length, 1)
}))

test('only the passages whose words or answers changed are written again; a draft edited after the check is checked again', () => workspace(({ write, read, step }) => {
  step()
  const group = (name, extra) => ({ group: name, cards: [card(extra)] })
  const cloze = group('cloze', { anchor: 'marathon', question: null, questionLine: '' })
  write('round-1/draft.json', { groups: [group('reading-a'), cloze] })
  step()
  write('round-1/check.json', checkAll(read('round-1/check-request.json')))
  assert.equal(step().action, 'done')
  assert.equal(step(paper({ ...TEXT, 'reading-a': TEXT['reading-a'].replace('soft water. ', '“soft” water — ') })).action, 'done', 'punctuation only')
  const changed = paper({ ...TEXT, 'reading-a': TEXT['reading-a'].replace('soft', 'warm') })
  assert.deepEqual([step(changed).action, step(changed).round, step(changed).groups], ['write', 2, ['reading-a']])
  write('round-2/draft.json', { groups: [group('reading-a', { here: '这组喝温水。' })] })
  assert.deepEqual([step(changed).action, step(changed).cards], ['check', 1])
  write('round-2/check.json', checkAll(read('round-2/check-request.json')))
  assert.deepEqual(step(changed).document.body.cards.map(({ here }) => here), ['这组人喝的是软水。', '这组喝温水。'])
  assert.deepEqual(step(paper(TEXT, { 21: 'A', 41: 'A' })).groups, ['reading-a'], 'the answer changed')
  write('round-2/draft.json', { groups: [group('reading-a', { here: '这组喝温开水。' })] })
  assert.equal(step(changed).action, 'check')
}))

test('sensitive cards wait for the Owner’s own message; a shared entry is referenced, never sent again', () => workspace(({ write, read, step }) => {
  const bank = { calling: { category: '俗语', title: 'calling 天职', concept: '生来该做的事。', sources: ['https://example.org/kept'] } }
  step(paper(), bank)
  write('round-1/draft.json', { groups: [{ group: 'reading-a', cards: [card({ flag: '人工看', ruleNo: 3, ruleWhy: '像在说一群人' })] }, { group: 'cloze', cards: [{ anchor: 'calling', conceptId: 'calling', here: '指跑步。' }] }] })
  step(paper(), bank)
  const request = read('round-1/check-request.json')
  assert.equal(request.cards[1].concept, '生来该做的事。', 'the checker reads the shared text too')
  assert.equal('ruleNo' in request.cards[0], false, 'the checker judges on its own')
  write('round-1/check.json', checkAll(request))
  const { document } = step(paper(), bank)
  assert.deepEqual([document.waitingOwner.map(({ anchor }) => anchor), document.body.cards.map(({ conceptId }) => conceptId), document.body.concepts], [['control group'], ['calling'], {}])
  assert.deepEqual([document.waitingOwner[0].ruleNo, document.waitingOwner[0].ruleWhy], [3, '像在说一群人'])
  const [{ id }] = request.cards
  const ownerOf = document.waitingOwner[0].of
  for (const [lacking, why] of [[{ ownerOf }, 'no message named'], [{ ownerRef: 'cmsg_1' }, 'not said which words he saw'], [{ ownerRef: 'cmsg_1', ownerOf: 'other' }, 'the words changed since']]) {
    write('decisions.json', { decisions: [{ id, owner: 'yes', ...lacking }] })
    assert.equal(step(paper(), bank).document.waitingOwner.length, 1, why)
  }
  write('decisions.json', { decisions: [{ id, owner: 'yes', ownerRef: 'cmsg_1', ownerOf }] })
  const { body } = step(paper(), bank).document
  assert.equal(body.cards.length, 2)
  assert.doesNotMatch(JSON.stringify(body), /ruleNo|像在说一群人/u, 'the rule stays on this machine')
}))

test('the main agent may drop a card the checker only wanted changed, with a reason', () => workspace(({ write, read, step }) => {
  step()
  write('round-1/draft.json', { groups: [{ group: 'reading-a', cards: [card()] }, { group: 'cloze', cards: [], none: '没有' }] })
  step()
  const check = checkAll(read('round-1/check-request.json'))
  Object.assign(check.cards[0], { verdict: 'fix', problem: '说大了', suggestion: '改小' })
  write('round-1/check.json', check)
  const [{ id }] = check.cards
  const [{ of }] = step().open
  write('decisions.json', { decisions: [{ id, of, decision: 'drop' }] })
  assert.equal(step().action, 'decide', 'no reason')
  write('decisions.json', { decisions: [{ id, of, decision: 'drop', reason: '改完没剩什么可说的' }] })
  assert.deepEqual([step().document.body.cards.length, step().document.counts.dropped], [0, 1])
  // Another finding on the same card: the old decision was not about it.
  check.cards[0].problem = '事实不对'
  write('round-1/check.json', check)
  assert.match(step().open[0].need, /重新定/)
  // Over the line as well: the Owner sees it, with the reason it should go.
  Object.assign(check.cards[0], { ruleNo: 3, ruleWhy: '像在说一群人' })
  write('round-1/check.json', check)
  write('decisions.json', { decisions: [{ id, of: step().open[0].of, decision: 'drop', reason: '没出处' }] })
  assert.deepEqual(step().document.waitingOwner.map(({ suggestDrop }) => suggestDrop), ['没出处'])
}))

test('what was decided about one card never lands on another when the draft loses a card', () => workspace(({ write, read, step }) => {
  step()
  const soft = card({ anchor: 'soft water', question: null, questionLine: '' })
  const draft = cards => ({ groups: [{ group: 'reading-a', cards }, { group: 'cloze', cards: [], none: '没有' }] })
  write('round-1/draft.json', draft([card(), soft]))
  step()
  const ids = read('round-1/check-request.json').cards.map(({ id }) => id)
  write('round-1/draft.json', draft([soft]))
  step()
  assert.deepEqual(read('round-1/check-request.json').cards.map(({ id }) => id), [ids[1]])
}))

test('a rewritten passage is not offered this paper’s own earlier entries', () => workspace(({ read, step }) => {
  const entry = { category: '俗语', title: 'calling 天职', concept: '生来该做的事。', sources: [] }
  step(paper(), { 'x-r1-0123abcd': entry, 'other-r1-0123abcd': entry })
  assert.deepEqual(Object.keys(read('round-1/request.json').concepts), ['other-r1-0123abcd'])
}))

test('two cards on the same spot stop for a decision instead of failing', () => workspace(({ write, read, step }) => {
  step()
  write('round-1/draft.json', { groups: [{ group: 'reading-a', cards: [card(), card({ anchor: 'soft water', question: null, questionLine: '' })] }, { group: 'cloze', cards: [], none: '没有' }] })
  step()
  const check = checkAll(read('round-1/check-request.json'))
  Object.assign(check.cards[1], { verdict: 'fix', problem: '词组不对', suggestion: '换词组' })
  write('round-1/check.json', check)
  write('decisions.json', { decisions: [{ id: check.cards[1].id, of: step().open[0].of, decision: 'adopt', reason: '对', card: { anchor: 'control group' } }] })
  assert.match(step().open[0].need, /同一处/)
}))

test('a card the checker finds over the line is held too, never dropped; both must name the rule', () => workspace(({ write, read, step }) => {
  step()
  const draft = extra => ({ groups: [{ group: 'reading-a', cards: [card(extra)] }, { group: 'cloze', cards: [], none: '没有' }] })
  write('round-1/draft.json', draft({ flag: '人工看' }))
  assert.match(step().problems.join(), /ruleNo/u)
  write('round-1/draft.json', draft({ flag: '人工看', ruleNo: 8, ruleWhy: '带答案' }))
  assert.match(step().problems.join(), /1 到 6/u)
  write('round-1/draft.json', draft())
  step()
  const check = checkAll(read('round-1/check-request.json'))
  check.cards[0].ruleNo = 2
  write('round-1/check.json', check)
  assert.equal(step().action, 'fix-check')
  check.cards[0].ruleWhy = '评价了信仰'
  write('round-1/check.json', check)
  const { document } = step()
  assert.deepEqual([document.body.cards.length, document.waitingOwner.map(({ ruleNo }) => ruleNo)], [0, [2]])
  write('round-1/draft.json', draft({ flag: '人工看', ruleNo: 3, ruleWhy: '像在说一群人' }))
  assert.equal(step().action, 'done', 'naming a rule does not call for another check')
}))

test('what is online: gone cards and an answer that no longer matches are told apart from none', () => {
  const now = paper()
  const [{ groupId }] = now.groups
  const stored = { paperId: 'paper-x', cards: [{ id: 'c-1', groupId, leafKind: 'paragraph', textHash: '0'.repeat(16), anchor: 'control group', nth: 0, questionNo: 21, questionLine: '所以选 A。' }] }
  const back = onlineCards({ stored, ...now })
  assert.deepEqual([back.byAnchor, back.missing], [1, []], 'its phrase has one place left')
  // 「这是什么」存在共用条目里，也要看。
  const seen = onlineCards({ stored: { ...stored, cards: [{ ...stored.cards[0], conceptId: 'k' }], concepts: { k: { concept: '原文印成 1993 年。' } } }, ...now })
  assert.deepEqual([seen.ids, seen.byAnchor, seen.missing.length, seen.wrongAnswer], [['c-1'], 0, 1, ['「control group」第 21 题']])
  assert.equal(seen.elsewhere, true)
  const ours = onlineCards({ stored: { paperId: 'paper-x', cards: [{ ...stored.cards[0], id: 'x-r2-0123abcd' }] }, ...now })
  assert.equal(ours.elsewhere, false)
  const none = onlineCards({ stored: null, ...now })
  assert.deepEqual([none.ids, none.missing, Object.keys(none.digests).length], [[], [], 2])
})
