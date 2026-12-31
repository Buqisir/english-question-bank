#!/usr/bin/env node
import assert from 'node:assert/strict'
import { compileFixture } from '../shared/sentence-analysis/compileFixture.mjs'
import { coreFixtures } from '../shared/sentence-analysis/fixtures/core-samples.mjs'
import { paperFixtures } from '../shared/sentence-analysis/fixtures/paper-2026-i.mjs'
import { coverage, difficulties, teachingPoints, unitBubble, copyText, unitText, unitDisplayLabel } from '../shared/sentence-analysis/derive.mjs'
import { validateSentenceAnalysis } from '../shared/sentence-analysis/validate.mjs'
import { compileModelReply } from '../server/paper-sentence-analysis/runtime.mjs'
import { PROMPT_EXAMPLES } from '../server/paper-sentence-analysis/prompt.mjs'
import { initialInteraction, reduceInteraction, interactionView, canEscape } from '../app/src/features/paper-browse/selection/sentence-analysis/sentenceInteraction.ts'
import { packAnnotations } from '../app/src/features/paper-browse/selection/sentence-analysis/annotationLayout.ts'
import { quietTokens, tokenStates } from '../app/src/features/paper-browse/selection/sentence-analysis/sentencePaint.ts'
import { capsuleGroups } from '../app/src/features/paper-browse/selection/sentence-analysis/capsuleGroups.ts'
import { legendItems, persistentLabelUnits, visibleFlags, visibleRoleUnits, capsuleLabel, legendLabel, legendRolesIn, sentenceLegendRoles, visibleConnectors } from '../app/src/features/paper-browse/selection/sentence-analysis/sentencePresentation.ts'
import { translationMarks } from '../app/src/features/paper-browse/selection/sentence-analysis/translationHighlight.ts'
import { underlinePaths } from '../app/src/features/paper-browse/selection/sentence-analysis/underlines.ts'

let passed = 0
function check(name, run) { run(); passed++; console.log(`PASS ${name}`) }
const sample = id => compileFixture(coreFixtures.find(item => item.id === id))
const analysis = sample('core-main')
const unit = analysis.units.find(item => item.form === 'clause' && item.role)
const reduce = (state, action) => reduceInteraction(state, action, analysis)
const selected = reduce(initialInteraction(), { type: 'select-unit', unitId: unit.id })

check('selecting a component again clears its highlight and explanation together', () => {
  assert.equal(interactionView(selected).open.unitId, unit.id)
  assert.deepEqual(reduce(selected, { type: 'select-unit', unitId: unit.id }), initialInteraction())
})
check('a new component clears restoration, logical-subject and legend state', () => {
  let state = reduce(selected, { type: 'logical-subject' })
  state = reduce(state, { type: 'restore', to: 'restore' })
  state = reduce(state, { type: 'role', role: 'attributive' })
  const view = interactionView(state)
  assert.equal(view.selectedRole, 'attributive')
  assert.equal(view.logicalSubjectActive, false)
  assert.equal(view.open, null)
  assert.equal(view.restored, null)
})
check('entering then selecting an internal word preserves the entered path', () => {
  let state = reduce(selected, { type: 'enter', unitId: unit.id })
  state = reduce(state, { type: 'select-unit', unitId: 'internal' })
  assert.equal(state.scopePath.at(-1), unit.id)
  assert.equal(interactionView(state).focus.unitId, 'internal')
})
check('Escape first clears selection, then returns a layer, then releases the card', () => {
  let state = reduce(selected, { type: 'enter', unitId: unit.id })
  state = reduce(state, { type: 'select-unit', unitId: 'internal' })
  state = reduce(state, { type: 'escape' })
  assert.equal(state.scopePath.at(-1), unit.id)
  assert.equal(state.selection.kind, 'none')
  state = reduce(state, { type: 'escape' })
  assert.deepEqual(state.scopePath, [])
  assert.equal(canEscape(state), false)
})
check('locating the main clause clears the path and increments its cue once', () => {
  let state = reduce(selected, { type: 'enter', unitId: unit.id })
  state = reduce(state, { type: 'main' })
  assert.deepEqual(state.scopePath, [])
  assert.equal(interactionView(state).mainActive, true)
  assert.equal(state.locate, 1)
  assert.equal(reduce(state, { type: 'main' }).locate, 2)
})
check('a difficulty label toggles', () => {
  const action = { type: 'select-flag', unitId: unit.id, flagId: 'flag' }
  const state = reduce(selected, action)
  assert.equal(reduce(state, action).selection.kind, 'none')
})
check('restoration is one step: the words that go and the words that come share one move', () => {
  const state = reduce(selected, { type: 'restore', to: 'restore' })
  assert.equal(state.restored, 'restore')
  assert.equal(reduce(state, { type: 'back' }).restored, null)
})
check('收短 steps, survives reading a part, and gives way to 还原 and 难点', () => {
  let state = reduce(selected, { type: 'shorten', to: 1 })
  assert.equal(state.shortened, 1)
  assert.equal(state.selection.kind, 'none')
  state = reduce(state, { type: 'select-unit', unitId: unit.id })
  assert.equal(state.shortened, 1)
  assert.equal(reduce(state, { type: 'main' }).shortened, 1)
  assert.equal(reduce(state, { type: 'restore', to: 'restore' }).shortened, 0)
  const crux = reduce(state, { type: 'crux' })
  assert.equal(crux.shortened, 0)
  assert.equal(interactionView(crux).cruxActive, true)
  assert.equal(reduce(crux, { type: 'crux' }).selection.kind, 'none')
  assert.equal(interactionView(reduce(crux, { type: 'main' })).cruxActive, false)
  assert.equal(reduce(crux, { type: 'escape' }).selection.kind, 'none')
  state = reduce(state, { type: 'escape' })
  assert.equal(state.shortened, 1)
  assert.equal(canEscape(state), true)
  state = reduce(state, { type: 'escape' })
  assert.equal(state.shortened, 0)
  assert.equal(canEscape(state), false)
})
check('收短 sets the Chinese of what was put away back a step', () => {
  const text = analysis.translation.textZh
  const gone = analysis.units.filter(item => item.role === 'attributive' && item.translationRanges.length)
  assert.ok(gone.length)
  const view = { focus: { kind: 'main' }, scopeId: null, mainActive: false, selectedRole: null }
  const { kept, hits } = translationMarks(analysis, view, gone.map(item => item.id))
  assert.deepEqual(hits, [])
  for (const item of gone.flatMap(entry => entry.translationRanges)) assert.ok(kept.every(range => range.end <= item.start || range.start >= item.end))
  assert.ok(kept.some(range => range.end === text.length))
})
check('logical subject wins over the selected nonfinite structure and toggles off', () => {
  const data = sample('object-complement')
  const relation = data.relations.find(item => item.kind === 'logical-subject')
  const states = tokenStates(data, { kind: 'unit', unitId: relation.from }, null, null, false, null, true)
  for (const target of relation.to) for (const index of coverage(data, target)) assert.equal(states.get(index).state, 'subject')
  const off = tokenStates(data, { kind: 'unit', unitId: relation.from }, null, null, false, null, false)
  assert.equal([...off.values()].some(item => item.state === 'subject'), false)
})

const entry = (id, x, width, extra = {}) => ({ id, x, natural: x, y: 0, width, height: 25, above: true, ...extra })
const row = entries => ({ top: 0, textBottom: 26, boxes: [{ left: 0, right: 400, top: 0, bottom: 26 }], markers: [], entries })
const minimum = { top: 38, line: 64, locked: true }
check('a locked frame keeps the leading and top margin it was given', () => {
  const plan = packAnnotations([row([entry(1, 100, 100)]), { ...row([entry(2, 100, 100)]), top: 64 }], 400, 18, minimum)
  assert.equal(plan.lineHeight, 64)
  assert.equal(plan.paddingTop, 38)
  assert.deepEqual(plan.lifts, [0, 0])
})
const pinned = (entries, markers) => {
  const input = row(entries)
  for (const left of markers) input.markers.push({ left, right: left + 22, top: 24, bottom: 46 })
  input.boxes.push(...input.markers)
  return packAnnotations([input], 400, 18, minimum).entries
}
check('a difficulty label steps beside a connector triangle and stays right under its word', () => {
  const [label] = pinned([entry(1, 100, 70, { above: false })], [90])
  assert.equal(label.y, 30)
  assert.equal(label.x, 118)
})
check('a difficulty label with no room beside the triangles goes under them, alone', () => {
  const [free, blocked] = pinned([entry(1, 0, 60, { above: false }), entry(2, 100, 70, { above: false })], [90, 150])
  assert.equal(free.y, 30, 'its neighbour does not follow it down')
  assert.ok(blocked.y >= 54)
  assert.equal(blocked.x, 100)
})
check('layout is deterministic and never mutates its measurements', () => {
  const input = [row([entry(1, 100, 100), entry(2, 120, 100)])]
  const before = structuredClone(input)
  const first = packAnnotations(input, 400, 18, minimum)
  assert.deepEqual(packAnnotations(input, 400, 18, minimum), first)
  assert.deepEqual(input, before)
})
// Measured from the Shenzhen paper's infinitive + parallel-clause row.
const adjacentCapsules = () => [entry(1, 47.2109375, 111.7734375),
  entry(2, 94.65625, 180.5078125, { height: 31 }),
  entry(3, 253.140625, 27.8359375, { height: 26.5 }),
  entry(4, 364.140625, 27.8359375, { height: 26.5 })]
check('nearby persistent capsules share a lane through bounded joint adjustment', () => {
  const result = packAnnotations([row(adjacentCapsules())], 718, 14, { top: 38, line: 44.1, locked: false })
  assert.equal(new Set(result.entries.map(item => item.y + item.height)).size, 1)
  result.entries.forEach((item, index, all) => {
    assert.ok(Math.abs(item.x - item.natural) <= 48)
    assert.ok(item.x >= 0 && item.x + item.width <= 718)
    if (index) assert.ok(item.x >= all[index - 1].x + all[index - 1].width + 4)
  })
})
check('capsules keep separate lanes when a shared row would drift too far or overflow', () => {
  for (const [width, items] of [[250, [entry(1, 0, 150), entry(2, 70, 180)]],
    [718, [entry(1, 200, 150), entry(2, 201, 180)]]]) {
    const result = packAnnotations([row(items)], width, 14, { top: 38, line: 44.1, locked: false })
    assert.equal(new Set(result.entries.map(item => item.y + item.height)).size, 2)
    assert.ok(result.entries.every(item => item.x >= 0 && item.x + item.width <= width))
  }
})

const groupedSample = compileFixture({
  id: 'grouped-capsules', sentenceText: 'She says reading books and writing stories matters.', roots: ['root'],
  units: [
    { id: 'root', quote: 'She says reading books and writing stories matters.', form: 'clause' },
    { id: 'she', quote: 'She', form: 'word', role: 'subject', parent: 'root', layer: 'root' },
    { id: 'says', quote: 'says', form: 'verb-group', role: 'predicate', parent: 'root', layer: 'root' },
    { id: 'quote', quote: 'reading books and writing stories matters', form: 'clause', role: 'object', parent: 'root', layer: 'root' },
    { id: 'pair', quote: 'reading books and writing stories', form: 'coordination', role: 'subject', parent: 'quote', layer: 'quote' },
    { id: 'read', quote: 'reading books', form: 'gerund', role: 'subject', parent: 'pair', layer: 'quote' },
    { id: 'write', quote: 'writing stories', form: 'gerund', role: 'subject', parent: 'pair', layer: 'quote' },
    { id: 'matters', quote: 'matters', form: 'verb-group', role: 'predicate', parent: 'quote', layer: 'quote' },
  ], relations: [],
})
const groupedUnits = persistentLabelUnits(groupedSample)
check('coordinated structures share terminology but keep each original-word entry', () => {
  const result = capsuleGroups(groupedSample, groupedUnits, null)
  const groups = [...result.at.values()].flat()
  const parallel = groups.find(group => group.kind === 'parallel')
  assert.deepEqual(parallel.units.map(unit => unit.id), ['read', 'write'])
  assert.deepEqual(parallel.numbers, ['①', '②'])
  // Capsules name the role; the form (动名词) waits in the explanation line.
  assert.equal(parallel.sharedLabel, '主语')
  assert.equal(result.at.get(5).find(group => group.kind === 'member').units[0].id, 'write')
  assert.equal(result.anchors.get('write'), 2)
})
check('nearby nested structures form a chain; unrelated co-located units do not', () => {
  const data = structuredClone(groupedSample)
  data.units.find(unit => unit.id === 'read').parentId = 'quote'
  const units = data.units.filter(unit => ['quote', 'read'].includes(unit.id))
  assert.equal(capsuleGroups(data, units, null).at.get(2)[0].kind, 'nested')
  // Measured far enough apart, or on two lines, each stands over its own words.
  assert.deepEqual(capsuleGroups(data, units, null, new Set(['read'])).at.get(2).map(group => group.kind), ['plain', 'plain'])
  data.units.find(unit => unit.id === 'read').parentId = 'root'
  assert.equal(capsuleGroups(data, units, null).at.get(2).length, 2)
})
check('incomplete coordination and the current layer retain full local capsules', () => {
  const partial = capsuleGroups(groupedSample, groupedUnits.filter(unit => unit.id !== 'write'), null)
  assert.equal([...partial.at.values()].flat().some(group => group.kind === 'parallel'), false)
  const inside = capsuleGroups(groupedSample, groupedUnits, 'read')
  assert.equal([...inside.at.values()].flat().some(group => group.kind === 'parallel'), false)
})

const appositiveSample = compileFixture({
  id: 'appositive-coordination', sentenceText: 'This summer I came face-to-face with three deep-rooted fears: heights, bears, and ageing.', roots: ['root'],
  units: [
    { id: 'root', quote: 'This summer I came face-to-face with three deep-rooted fears: heights, bears, and ageing.', form: 'clause' },
    { id: 'adv', quote: 'This summer', form: 'prepositional', role: 'adverbial', parent: 'root', layer: 'root' },
    { id: 'i', quote: 'I', form: 'word', role: 'subject', parent: 'root', layer: 'root' },
    { id: 'came', quote: 'came face-to-face with', form: 'verb-group', role: 'predicate', parent: 'root', layer: 'root' },
    { id: 'fears', quote: 'three deep-rooted fears', form: 'phrase', role: 'object', parent: 'root', layer: 'root' },
    { id: 'head', quote: 'fears', form: 'word', role: 'head', parent: 'fears', layer: 'root' },
    { id: 'appo', quote: 'heights, bears, and ageing', form: 'coordination', role: 'appositive', parent: 'root', layer: 'root' },
    { id: 'a1', quote: 'heights', form: 'word', role: 'appositive', parent: 'appo', layer: 'root' },
    { id: 'a2', quote: 'bears', form: 'word', role: 'appositive', parent: 'appo', layer: 'root' },
    { id: 'and', quote: 'and', form: 'word', parent: 'appo', layer: 'root', connector: 'coordinator' },
    { id: 'a3', quote: 'ageing', form: 'word', role: 'appositive', parent: 'appo', layer: 'root' },
  ],
  relations: [{ id: 'r1', kind: 'modifies', from: 'appo', to: ['head'], certainty: 'certain' }],
})
check('a coordinated appositive keeps a persistent capsule naming its segment', () => {
  const units = persistentLabelUnits(appositiveSample)
  const appo = units.find(unit => unit.id === 'appo')
  assert.ok(appo, 'coordination appositive shows a capsule')
  assert.equal(capsuleLabel(appositiveSample, appo, false), '同位语')
  // The strip names what the appositive explains even seated beside its noun.
  const bubble = unitBubble(appositiveSample, 'appo')
  assert.equal(bubble?.relation, '说明 fears')
  assert.equal(bubble?.relationTargetId, 'head')
})
check('a multi-word appositive keeps a capsule and a partnerless one still explains', () => {
  const sentence = compileFixture({
    id: 'appositive-phrase', sentenceText: 'Each contestant must choose a language, a choice that binds everyone.', roots: ['root'],
    units: [
      { id: 'root', quote: 'Each contestant must choose a language, a choice that binds everyone.', form: 'clause' },
      { id: 'subj', quote: 'Each contestant', form: 'phrase', role: 'subject', parent: 'root', layer: 'root' },
      { id: 'verb', quote: 'must choose', form: 'verb-group', role: 'predicate', parent: 'root', layer: 'root' },
      { id: 'obj', quote: 'a language', form: 'phrase', role: 'object', parent: 'root', layer: 'root' },
      { id: 'appo', quote: 'a choice that binds everyone', form: 'phrase', role: 'appositive', parent: 'root', layer: 'root' },
      { id: 'inner', quote: 'that binds everyone', form: 'clause', role: 'attributive', parent: 'appo', layer: 'root' },
      { id: 'that', quote: 'that', form: 'word', role: 'subject', parent: 'inner', layer: 'inner', connector: 'relative-pronoun' },
    ],
    relations: [],
  })
  // No modifies target: a sentence appositive still says one line.
  const bubble = unitBubble(sentence, 'appo')
  assert.equal(bubble?.relation, '说明前面的整句')
  const units = persistentLabelUnits(sentence)
  assert.ok(units.some(unit => unit.id === 'appo'), 'multi-word phrase appositive shows a capsule')
  assert.equal(capsuleLabel(sentence, units.find(unit => unit.id === 'appo'), false), '同位语')
  // Outer and inner capsules chain at their shared anchor region.
  const groups = capsuleGroups(sentence, units, null)
  const chain = [...groups.at.values()].flat().find(group => group.kind === 'nested')
  assert.deepEqual(chain.units.map(unit => unit.id), ['appo', 'inner'])
  // A single-word appositive stays quiet under its parent capsule.
  const word = compileFixture({
    id: 'appositive-word', sentenceText: 'My friend Tom joined us.', roots: ['root'],
    units: [
      { id: 'root', quote: 'My friend Tom joined us.', form: 'clause' },
      { id: 'subj', quote: 'My friend Tom', form: 'phrase', role: 'subject', parent: 'root', layer: 'root' },
      { id: 'tom', quote: 'Tom', form: 'word', role: 'appositive', parent: 'subj', layer: 'root' },
    ],
    relations: [],
  })
  assert.equal(persistentLabelUnits(word).some(unit => unit.id === 'tom'), false)
  // A plain coordination (并列主语) still gets no capsule.
  assert.equal(groupedUnits.some(unit => unit.id === 'pair'), false)
})
check('a short subject stroke stays two straight parallel lines', () => {
  const paths = underlinePaths('subject', 100, 104, 20)
  assert.equal(paths.length, 2)
  assert.ok(paths.every(path => /^M [\d.]+ [\d.]+ L [\d.]+ [\d.]+$/.test(path.d)), 'no bowed curves under 12px')
  const long = underlinePaths('subject', 100, 200, 20)
  assert.ok(long.every(path => path.d.includes('C')), 'wide strokes keep the hand-drawn bow')
})
check('grouping preserves all persistent entry points across every fixture and reading scope', () => {
  for (const fixture of [...coreFixtures, ...paperFixtures]) {
    const data = compileFixture(fixture)
    for (const scope of [null, ...data.units.map(unit => unit.id)]) {
      const units = persistentLabelUnits(data, scope)
      const before = structuredClone(data)
      const grouped = capsuleGroups(data, units, scope)
      assert.deepEqual(new Set([...grouped.at.values()].flat().flatMap(group => group.units.map(unit => unit.id))), new Set(units.map(unit => unit.id)))
      assert.deepEqual(data, before)
      for (const group of [...grouped.at.values()].flat().filter(group => group.kind === 'nested')) {
        const starts = group.units.map(unit => unit.spans[0].start)
        assert.ok(Math.max(...starts) - Math.min(...starts) <= 3)
      }
    }
  }
})
const collocationSentence = 'The plan can make life center around numbers.'
const collocationReply = { spans: [
  { text: 'The plan', role: 'subject' },
  { text: 'can make', role: 'predicate', obstacle: 'collocation', collocationText: 'make life center around numbers', note: 'make＋宾语＋动词原形：使……做……（省 to）' },
  { text: 'life', role: 'object' },
  { text: 'center around numbers', role: 'object-complement', form: 'infinitive', head: 'life' },
  { text: 'center', role: 'nonfinite-verb', obstacle: 'collocation', collocationText: 'center around', note: 'center around：围绕……' },
  { text: 'around numbers', role: 'adverbial', form: 'prepositional', head: 'center' },
] }
const compileCollocation = reply => compileModelReply(JSON.stringify(reply), collocationSentence, 'test')
const collocationAnalysis = compileCollocation(collocationReply)
const collocationFlags = difficulties(collocationAnalysis)
const highlighted = (data, flag) => [...tokenStates(data, { kind: 'unit', unitId: flag.unitId }, null, null, false, null, false, flag)]
  .filter(([, state]) => state.state === 'focused').map(([index]) => data.tokens[index].text).join(' ')

check('collocation focus crosses grammatical units without changing their roles or ranges', () => {
  const flag = collocationFlags.find(item => item.rule.startsWith('make'))
  assert.equal(highlighted(collocationAnalysis, flag), 'make life center around numbers')
  assert.equal(unitText(collocationAnalysis, flag.unitId), 'can make')
  assert.ok(collocationAnalysis.units.some(unit => unit.role === 'object' && unitText(collocationAnalysis, unit) === 'life'))
  const plain = tokenStates(collocationAnalysis, { kind: 'unit', unitId: flag.unitId }, null, null, false, null, false)
  assert.deepEqual([...plain].filter(([, state]) => state.state === 'focused').map(([index]) => index), [...coverage(collocationAnalysis, flag.unitId)])
})
check('outer sentence pattern and inner collocation remain independently selectable', () => {
  assert.equal(collocationFlags.length, 2)
  const inner = collocationFlags.find(item => item.rule.startsWith('center'))
  assert.equal(highlighted(collocationAnalysis, inner), 'center around')
  const selected = tokenStates(collocationAnalysis, { kind: 'unit', unitId: inner.unitId }, null, null, false, null, false, inner)
  assert.ok([...selected.values()].every(state => state.state === 'focused'))
})
check('old analyses without collocation ranges still highlight their original unit', () => {
  const reply = structuredClone(collocationReply)
  reply.spans.forEach(span => { delete span.collocationText })
  const data = compileCollocation(reply)
  assert.equal(highlighted(data, difficulties(data)[0]), 'can make')
})
check('fabricated, detached, or empty collocation text is discarded without losing grammar', () => {
  for (const text of ['not in the sentence', 'numbers', []]) {
    const reply = structuredClone(collocationReply)
    reply.spans[1].collocationText = text
    const data = compileCollocation(reply)
    assert.ok(data.units.some(unit => unit.role === 'predicate' && unitText(data, unit) === 'can make'))
    assert.equal(difficulties(data).some(flag => flag.rule.startsWith('make')), false)
  }
})
check('repeated discontinuous phrasal verbs bind to their own occurrence', () => {
  const sentence = 'She turned it down and turned it down again.'
  const data = compileModelReply(JSON.stringify({ spans: [
    { text: 'She', role: 'subject' },
    { text: ['turned', 'down'], role: 'predicate', obstacle: 'collocation', collocationText: ['turned', 'down'], note: 'turn down：拒绝' },
    { text: 'it', role: 'object' },
    { text: 'and', role: 'connector', connector: 'coordinator' },
    { text: ['turned', 'down'], occurrence: 2, role: 'predicate', obstacle: 'collocation', collocationText: ['turned', 'down'], note: 'turn down：拒绝' },
    { text: 'it', occurrence: 2, role: 'object' },
    { text: 'again', role: 'adverbial' },
  ] }), sentence, 'test')
  const flags = difficulties(data).filter(flag => flag.obstacle === 'collocation')
  assert.equal(flags.length, 2)
  assert.equal(highlighted(data, flags[0]), 'turned down')
  assert.equal(highlighted(data, flags[1]), 'turned down')
  assert.ok(flags[0].highlightSpans.at(-1).end < flags[1].highlightSpans[0].start)
})
check('merging redundant grammar cores preserves their precise collocation', () => {
  const sentence = 'She feels responsible for keeping it safe.'
  const data = compileModelReply(JSON.stringify({ spans: [
    { text: 'She', role: 'subject' }, { text: 'feels', role: 'predicate' },
    { text: 'responsible for keeping it safe', role: 'predicative', form: 'adjective-phrase' },
    { text: 'responsible for', role: 'predicative', obstacle: 'collocation', collocationText: 'responsible for', note: 'responsible for：对……负责' },
    { text: 'keeping it safe', role: 'object', form: 'gerund' },
    { text: 'keeping', role: 'nonfinite-verb' }, { text: 'it', role: 'object' }, { text: 'safe', role: 'object-complement' },
  ] }), sentence, 'test')
  const flags = difficulties(data)
  assert.equal(data.units.filter(unit => unit.role === 'predicative').length, 1)
  assert.equal(flags.length, 1)
  assert.equal(highlighted(data, flags[0]), 'responsible for')
})
check('an object says which preposition or participle it belongs to, not the nearest predicate', () => {
  const sentence = 'They are formed by touching the lower lip to the upper teeth, a sign of how it works and how it grows.'
  const data = compileModelReply(JSON.stringify({ spans: [
    { text: 'They', role: 'subject' }, { text: 'are formed', role: 'predicate' },
    { text: 'by touching the lower lip to the upper teeth', role: 'adverbial', form: 'prepositional' },
    { text: 'touching', role: 'nonfinite-verb' }, { text: 'the lower lip', role: 'object' },
    { text: 'to the upper teeth', role: 'adverbial', form: 'prepositional', head: 'touching' },
    { text: 'a sign of how it works and how it grows', role: 'appositive' },
    { text: 'how it works', role: 'object', form: 'clause' }, { text: 'it', role: 'subject' }, { text: 'works', role: 'predicate' },
    { text: 'and', role: 'connector', connector: 'coordinator' },
    { text: 'how it grows', role: 'object', form: 'clause' }, { text: 'it', role: 'subject', occurrence: 2 }, { text: 'grows', role: 'predicate' },
  ] }), sentence, 'test')
  const said = (words) => JSON.stringify(unitBubble(data, data.units.find((unit) => unitText(data, unit) === words).id))
  assert.ok(!said('the lower lip').includes('are formed'))
  assert.ok(said('how it works').includes('of 的宾语'))
  assert.ok(said('how it grows').includes('of 的宾语'))
  assert.ok(data.units.some((unit) => unitText(data, unit) === 'to the upper teeth'))
})
check('after be, if still means 如果; the object inside a split verb is that verb’s own', () => {
  const sentence = 'The only reason is if he put his phone down and started the car.'
  const data = compileModelReply(JSON.stringify({ spans: [
    { text: 'The only reason', role: 'subject' }, { text: 'is', role: 'predicate' },
    { text: 'if he put his phone down and started the car', role: 'predicative', form: 'clause' },
    { text: 'if', role: 'connector', connector: 'subordinator' }, { text: 'he', role: 'subject' },
    { text: ['put', 'down'], role: 'predicate' }, { text: 'his phone', role: 'object' },
    { text: 'and', role: 'connector', connector: 'coordinator' },
    { text: 'started', role: 'predicate' }, { text: 'the car', role: 'object' },
  ] }), sentence, 'test')
  const bubble = (words) => unitBubble(data, data.units.find((unit) => unitText(data, unit) === words).id)
  assert.ok(JSON.stringify(bubble('if')).includes('如果'))
  assert.ok(!JSON.stringify(bubble('his phone')).includes('started'))
})
check('if means 要是 after mind and behind an it nobody asks about, 是否 when somebody asks', () => {
  const ifBubble = (sentence, spans) => {
    const data = compileModelReply(JSON.stringify({ spans }), sentence, 'test')
    return JSON.stringify(unitBubble(data, data.units.find((unit) => unitText(data, unit) === 'if').id))
  }
  const clause = [{ text: 'if', role: 'connector', connector: 'subordinator' }, { text: 'we', role: 'subject' }, { text: 'left', role: 'predicate' }, { text: 'early', role: 'adverbial' }]
  const mind = ifBubble('She would not mind if we left early.', [
    { text: 'She', role: 'subject' }, { text: 'would not mind', role: 'predicate' }, { text: 'if we left early', role: 'object', form: 'clause' }, ...clause,
  ])
  const nice = ifBubble('It would be nice if we left early.', [
    { text: 'It', role: 'subject' }, { text: 'would be', role: 'predicate' }, { text: 'nice', role: 'predicative' }, { text: 'if we left early', role: 'subject', form: 'clause' }, ...clause,
  ])
  const clear = ifBubble('It was not clear if we left early.', [
    { text: 'It', role: 'subject' }, { text: 'was not', role: 'predicate' }, { text: 'clear', role: 'predicative' }, { text: 'if we left early', role: 'subject', form: 'clause' }, ...clause,
  ])
  assert.ok(mind.includes('要是') && !mind.includes('是否'), mind)
  assert.ok(nice.includes('要是') && !nice.includes('是否'), nice)
  assert.ok(clear.includes('是否'), clear)
})
check('a loose which-clause after a that-clause is not numbered as its pair', () => {
  const sentence = 'We need the bees that visit our garden, which are dying.'
  const data = compileModelReply(JSON.stringify({ spans: [
    { text: 'We', role: 'subject' }, { text: 'need', role: 'predicate' }, { text: 'the bees that visit our garden, which are dying', role: 'object' },
    { text: 'that visit our garden', role: 'attributive', form: 'clause', head: 'bees' }, { text: 'that', role: 'connector', connector: 'relative-pronoun', serves: 'subject' }, { text: 'visit', role: 'predicate' }, { text: 'our garden', role: 'object' },
    { text: 'which are dying', role: 'attributive', form: 'clause', head: 'bees', marks: ['non-restrictive'] }, { text: 'which', role: 'connector', connector: 'relative-pronoun', serves: 'subject' }, { text: 'are dying', role: 'predicate' },
  ] }), sentence, 'test')
  const labels = data.units.filter((unit) => unit.role === 'attributive').map((unit) => unitDisplayLabel(data, unit))
  assert.equal(labels.length, 2)
  assert.ok(labels.every((label) => !label.includes('并列')), labels.join())
})
check('a while-clause explained as 而 contrasts, so it is not said to modify the verb', () => {
  const bubble = (note) => {
    const data = compileModelReply(JSON.stringify({ spans: [
      { text: 'Tom', role: 'subject' }, { text: 'sings', role: 'predicate' }, { text: 'while Ann paints', role: 'adverbial', form: 'clause', head: 'sings', note },
      { text: 'while', role: 'connector', connector: 'subordinator' }, { text: 'Ann', role: 'subject' }, { text: 'paints', role: 'predicate' },
    ] }), 'Tom sings while Ann paints.', 'test')
    return JSON.stringify(unitBubble(data, data.units.find((unit) => unit.role === 'adverbial').id))
  }
  assert.ok(!bubble('while 这里是“而”，拿两个人作对比').includes('修饰'), bubble('while 这里是“而”，拿两个人作对比'))
  assert.ok(bubble('两件事同时发生').includes('修饰'), bubble('两件事同时发生'))
})
check('one appositive whose noun takes two that-clauses is not itself a pair', () => {
  const sentence = 'He kept the note, a sign that she cared, that she would write.'
  const data = compileModelReply(JSON.stringify({ spans: [
    { text: 'He', role: 'subject' }, { text: 'kept', role: 'predicate' }, { text: 'the note', role: 'object' },
    { text: 'a sign that she cared, that she would write', role: 'appositive', head: 'note' },
    { text: 'that she cared', role: 'appositive', form: 'clause', head: 'sign' }, { text: 'that', role: 'connector', connector: 'subordinator' }, { text: 'she', role: 'subject' }, { text: 'cared', role: 'predicate' },
    { text: 'that she would write', role: 'appositive', form: 'clause', head: 'sign' }, { text: 'that', occurrence: 2, role: 'connector', connector: 'subordinator' }, { text: 'she', occurrence: 2, role: 'subject' }, { text: 'would write', role: 'predicate' },
  ] }), sentence, 'test')
  const outer = data.units.find((unit) => unit.role === 'appositive')
  assert.equal(unitDisplayLabel(data, outer), '同位语')
})
check('Was it … who …? is a cleft with its link word in place', () => {
  const data = compileModelReply(JSON.stringify({ spans: [
    { text: 'the baker', role: 'subject', marks: ['emphasized'], obstacle: 'cleft', note: '强调的是 the baker', restore: 'the baker called you' }, { text: 'who', role: 'connector', connector: 'cleft-link' }, { text: 'called', role: 'predicate' }, { text: 'you', role: 'object' },
  ] }), 'Was it the baker who called you?', 'test')
  const said = JSON.stringify(difficulties(data))
  assert.ok(said.includes('was it … who 只起强调作用'), said)
  assert.ok(!said.includes('省了 that'), said)
})
check('the conjunction between two main clauses is marked and says what it joins', () => {
  const sentence = 'The calf is born, but it is early.'
  const data = compileModelReply(JSON.stringify({ spans: [
    { text: 'The calf is born', role: 'main', form: 'clause' }, { text: 'The calf', role: 'subject' }, { text: 'is born', role: 'predicate' },
    { text: 'but', role: 'connector', connector: 'coordinator' },
    { text: 'it is early', role: 'main', form: 'clause' }, { text: 'it', role: 'subject' }, { text: 'is', role: 'predicate' }, { text: 'early', role: 'predicative' },
  ] }), sentence, 'test')
  const but = data.units.find((unit) => unitText(data, unit) === 'but')
  assert.equal(but.layerId, null)
  assert.ok(visibleConnectors(data).some((unit) => unit.id === but.id))
  assert.equal(unitBubble(data, but.id).body, '连接前后两句')
})
check('idioms, metaphors and rare senses are their own difficulties with exact highlights', () => {
  const sentence = 'Those words warmed my heart and eased my fear of being “over the hill.”'
  const data = compileModelReply(JSON.stringify({ spans: [
    { text: 'Those words', role: 'subject' },
    { text: 'warmed', role: 'predicate', obstacle: 'metaphor', collocationText: 'warmed my heart', note: 'warm one’s heart：字面“暖了心”，指让人欣慰' },
    { text: 'my heart', role: 'object' },
    { text: 'and', role: 'connector', connector: 'coordinator' },
    { text: 'eased', role: 'predicate' },
    { text: 'my fear of being “over the hill.”', role: 'object' },
    { text: 'of being “over the hill.”', role: 'attributive', form: 'prepositional', head: 'fear' },
    { text: 'being “over the hill.”', role: 'object', form: 'gerund' },
    { text: 'being', role: 'nonfinite-verb' },
    { text: '“over the hill.”', role: 'predicative', obstacle: 'idiom', collocationText: 'over the hill', note: 'over the hill：字面“翻过山头”，指上了年纪、不再年轻，这一说法常带自嘲' },
  ] }), sentence, 'test')
  assert.equal(validateSentenceAnalysis(data).ok, true)
  const flags = difficulties(data)
  assert.deepEqual(flags.map(flag => flag.label).sort(), ['习语', '比喻'].sort())
  assert.equal(highlighted(data, flags.find(flag => flag.obstacle === 'metaphor')), 'warmed my heart')
  const idiom = flags.find(flag => flag.obstacle === 'idiom')
  assert.equal(highlighted(data, idiom), 'over the hill')
  // The highlight already shows the English, so an over-long gloss loses that echo instead of the whole note.
  assert.equal(idiom.rule, '字面“翻过山头”，指上了年纪、不再年轻，这一说法常带自嘲')
  // Hung on a unit inside an unopened gerund, the idiom still shows at the top level, on a visible unit.
  const visible = new Set(visibleRoleUnits(data, null).map(unit => unit.id))
  assert.equal(visible.has(idiom.unitId), false)
  const lifted = visibleFlags(data, flags, null).find(flag => flag.id === idiom.id)
  assert.ok(lifted && visible.has(lifted.unitId))
  assert.equal(highlighted(data, lifted), 'over the hill')
  const rare = compileModelReply(JSON.stringify({ spans: [
    { text: 'They', role: 'subject' },
    { text: 'addressed', role: 'predicate', obstacle: 'rare-sense', note: 'address：常见义“地址”，这里是“处理”' },
    { text: 'the problem', role: 'object' },
  ] }), 'They addressed the problem.', 'test')
  const [flag] = difficulties(rare)
  assert.equal(flag.label, '熟词生义')
  assert.equal(highlighted(rare, flag), 'addressed')
})
check('collocation contract rejects out-of-bounds, overlapping and detached ranges', () => {
  for (const spans of [[{ start: -1, end: 2 }], [{ start: 3, end: 99 }], [{ start: 3, end: 5 }, { start: 4, end: 6 }], [{ start: 0, end: 1 }], [null]]) {
    const data = structuredClone(collocationAnalysis)
    data.units.find(unit => unit.obstacles.includes('collocation')).collocationSpans = spans
    assert.equal(validateSentenceAnalysis(data).ok, false)
  }
})
const taught = sentence => {
  const example = PROMPT_EXAMPLES.find(item => item.sentence === sentence)
  return compileModelReply(JSON.stringify(example.reply), example.sentence, 'test')
}
check('simple comparisons stay recognized and clickable without a standing badge', () => {
  const data = taught('Maya is as tall as Noah.')
  const point = teachingPoints(data).find(item => item.obstacle === 'as-comparison')
  assert.equal(point.attention, 'on-demand')
  assert.equal(difficulties(data).length, 0)
  assert.match(unitBubble(data, point.unitId).body, /两人一样高/)
  assert.match(copyText(data), /两人一样高/)
  assert.ok(data.units.find(unit => unit.id === point.unitId).obstacles.includes('as-comparison'))
})
check('a contextual comparison obstacle is promoted only with its actual explanation', () => {
  const sentence = 'The budget is no more flexible than it was last year.'
  const reply = { spans: [
    { text: 'The budget', role: 'subject' }, { text: 'is', role: 'predicate' },
    { text: 'no more flexible than it was last year', role: 'predicative', obstacle: 'comparative', focusObstacles: ['comparative'], note: '今年预算并不比去年更灵活，注意 no 的否定范围' },
    { text: 'than it was last year', role: 'adverbial', form: 'clause', sense: 'comparison' },
    { text: 'than', role: 'connector' }, { text: 'it', role: 'subject' },
    { text: 'was', role: 'predicate', obstacle: 'ellipsis' }, { text: 'last year', role: 'adverbial', sense: 'time' },
  ] }
  const data = compileModelReply(JSON.stringify(reply), sentence, 'test')
  assert.equal(difficulties(data).length, 1)
  assert.equal(difficulties(data)[0].attention, 'priority')
  assert.match(difficulties(data)[0].rule, /不比去年/)
  delete reply.spans[2].note
  assert.equal(difficulties(compileModelReply(JSON.stringify(reply), sentence, 'test')).length, 0)
})
check('short ellipsis keeps its restoration on demand and can be promoted for a concrete reading obstacle', () => {
  const data = sample('core-main')
  const point = teachingPoints(data).find(item => item.obstacle === 'ellipsis')
  assert.equal(point.attention, 'on-demand')
  assert.equal(unitBubble(data, point.unitId).restore.id, point.restoreId)
  const unit = data.units.find(item => item.id === point.unitId)
  unit.focusObstacles = ['ellipsis']
  unit.noteZh = '省略的是提案被实施，不能把提案理解为动作执行者'
  assert.equal(difficulties(data).find(item => item.obstacle === 'ellipsis').attention, 'priority')
})
check('subjunctive explanations distinguish the past assumption from its present result', () => {
  const data = taught('If Maya had left earlier, she would feel calmer now.')
  const points = difficulties(data)
  assert.deepEqual(points.map(item => item.attention), ['priority', 'priority'])
  assert.match(points.find(item => item.obstacle === 'subjunctive-past').rule, /过去更早离开/)
  assert.match(points.find(item => item.obstacle === 'subjunctive-present').rule, /现在的结果/)
  const unit = data.units.find(item => item.obstacles.includes('subjunctive-present'))
  unit.obstacles.unshift('passive')
  assert.match(unitBubble(data, unit.id).body, /现在的结果/)
  unit.obstacles = ['subjunctive-future']
  delete unit.noteZh
  assert.match(difficulties(data).find(item => item.obstacle === 'subjunctive-future').rule, /尚不能断定/)
})
check('ordinary passive is named in the predicate capsule without a stock explanation', () => {
  const data = compileModelReply(JSON.stringify({ spans: [
    { text: 'Wires', role: 'subject' },
    { text: 'were placed', role: 'predicate', obstacle: 'passive' },
  ] }), 'Wires were placed.', 'test')
  const predicate = data.units.find(item => item.role === 'predicate')
  assert.equal(unitDisplayLabel(data, predicate), '谓语（被动）')
  // The subject sits right before it and lights up, so the bubble adds nothing.
  assert.equal(unitBubble(data, predicate.id), null)
  assert.equal(difficulties(data).length, 0)
  predicate.noteZh = '主语是动作的承受者'
  assert.equal(unitBubble(data, predicate.id), null)
  predicate.noteZh = '这里强调电线被放置，而没有说明是谁放置的'
  predicate.focusObstacles = ['passive']
  assert.equal(unitBubble(data, predicate.id).body, predicate.noteZh)
  assert.equal(difficulties(data)[0].rule, predicate.noteZh)
})
check('difficulty navigation prioritizes a reading obstacle before an earlier collocation', () => {
  const sentence = 'Maya gave up, but she would have stayed without the storm.'
  const data = compileModelReply(JSON.stringify({ spans: [
    { text: 'Maya gave up', role: 'main', form: 'clause' },
    { text: 'Maya', role: 'subject' },
    { text: 'gave up', role: 'predicate', obstacle: 'collocation', collocationText: 'gave up', note: 'give up：放弃' },
    { text: 'but', role: 'connector', connector: 'coordinator' },
    { text: 'she would have stayed without the storm', role: 'main', form: 'clause' },
    { text: 'she', role: 'subject' },
    { text: 'would have stayed', role: 'predicate', obstacle: 'subjunctive-past', note: '假设过去没有暴风雨，她本会留下' },
    { text: 'without the storm', role: 'adverbial', sense: 'condition' },
  ] }), sentence, 'test')
  assert.deepEqual(difficulties(data).map(item => item.obstacle), ['subjunctive-past', 'collocation'])
  assert.deepEqual(teachingPoints(data).map(item => item.obstacle), ['collocation', 'subjunctive-past'])
})
check('focus metadata must refer to a recognized obstacle and tolerates old payloads', () => {
  const data = taught('Maya is as tall as Noah.')
  const unit = data.units.find(item => item.obstacles.includes('as-comparison'))
  for (const bad of [null, 'as-comparison', ['unknown'], ['ellipsis'], ['as-comparison', 'as-comparison']]) {
    unit.focusObstacles = bad
    assert.equal(validateSentenceAnalysis(data).ok, false)
  }
  delete unit.focusObstacles
  assert.equal(validateSentenceAnalysis(data).ok, true)
  assert.equal(difficulties(data).length, 0)
})
check('a nonfinite voice names its doer and action in place of the relation line', () => {
  const reply = { translationZh: '昨天颁发的奖牌是金牌。', spans: [
    { text: 'The medals awarded yesterday', role: 'subject' },
    { text: 'awarded yesterday', role: 'attributive', form: 'past-participle', head: 'medals', voice: 'passive', action: '颁发' },
    { text: 'awarded', role: 'nonfinite-verb' },
    { text: 'were', role: 'predicate' },
    { text: 'gold', role: 'predicative', voice: 'passive', action: '变成' },
  ] }
  const data = compileModelReply(JSON.stringify(reply), 'The medals awarded yesterday were gold.', 'test')
  assert.equal(validateSentenceAnalysis(data).ok, true)
  const attributive = data.units.find(item => item.role === 'attributive')
  assert.equal(attributive.voice, 'passive')
  assert.equal(attributive.actionZh, '颁发')
  assert.equal(unitBubble(data, attributive.id).relation, '逻辑主语是 medals，与「颁发」是被动关系')
  // A voice on anything but a nonfinite structure is dropped, not fatal.
  assert.equal(data.units.find(item => item.role === 'predicative').voice, undefined)
  attributive.voice = 'completed'
  attributive.actionZh = '落下'
  assert.equal(unitBubble(data, attributive.id).relation, '逻辑主语是 medals，表示已经「落下」')
  delete attributive.actionZh
  attributive.voice = 'active'
  assert.equal(unitBubble(data, attributive.id).relation, '逻辑主语是 medals，表示主动')
  const bad = structuredClone(data)
  bad.units.find(item => item.role === 'predicate').voice = 'passive'
  assert.equal(validateSentenceAnalysis(bad).ok, false)
})
check('a linking being gets no voice line even when the model gives one', () => {
  const reply = { translationZh: '我们发现他很开心。', spans: [
    { text: 'We', role: 'subject' },
    { text: 'found', role: 'predicate' },
    { text: 'him', role: 'object' },
    { text: 'being happy', role: 'object-complement', form: 'present-participle', head: 'him', voice: 'active', action: '是' },
    { text: 'being', role: 'nonfinite-verb' },
    { text: 'happy', role: 'predicative' },
  ] }
  const data = compileModelReply(JSON.stringify(reply), 'We found him being happy.', 'test')
  const complement = data.units.find(item => item.role === 'object-complement')
  assert.equal(complement.voice, undefined)
  assert.equal(unitBubble(data, complement.id).relation, '补充说明 him')
})
const wordsOf = (value, indexes) => [...indexes].sort((a, b) => a - b).map(index => value.tokens[index].text).join(' ')
const zhOf = ranges => ranges?.map(range => range.quote).join('|')
const marksOf = (value, view = {}) => translationMarks(value, { focus: { kind: 'main' }, scopeId: null, mainActive: false, selectedRole: null, ...view })
const jacobsReply = zh => ({ translationZh: '在雅各布斯看来，城市社区是有机的生命体，应该任由它们自己生长、变化，而不该受制于官员的宏大规划。', spans: [
  { text: 'For Jacobs', role: 'adverbial', form: 'prepositional', zh: '在雅各布斯看来' }, { text: 'urban communities', role: 'subject', zh: '城市社区' }, { text: 'are', role: 'predicate', zh: '是' },
  { text: 'organic beings that should be left to grow and change and not be subject to the grand plans of officials', role: 'predicative', ...(zh ? { zh } : {}) },
  { text: 'that should be left to grow and change and not be subject to the grand plans of officials', role: 'attributive', form: 'clause', head: 'beings' },
  { text: 'that', role: 'connector', connector: 'relative-pronoun', serves: 'subject' }, { text: 'should be left', role: 'predicate', obstacle: 'passive', zh: '应该任由' },
  { text: 'to grow and change', role: 'subject-complement', form: 'infinitive', logicalSubject: 'urban communities', voice: 'active', action: '生长、变化', zh: '自己生长、变化' },
  { text: 'not be', role: 'predicate' }, { text: 'subject to the grand plans of officials', role: 'predicative', zh: '受制于官员的宏大规划' },
] })
const compileJacobs = zh => compileModelReply(JSON.stringify(jacobsReply(zh)), 'For Jacobs, urban communities are organic beings that should be left to grow and change and not be subject to the grand plans of officials.', 'test')
const jacobs = compileJacobs('有机的生命体，应该任由它们自己生长、变化，而不该受制于官员的宏大规划')
const relative = jacobs.units.find(item => item.form === 'clause' && item.role === 'attributive')

check('only an entered layer or 定位主句 sets the other words back', () => {
  assert.equal(quietTokens(jacobs, null, false).size, 0)
  assert.equal(wordsOf(jacobs, quietTokens(jacobs, relative.id, false)), 'For Jacobs , urban communities are organic beings .')
  assert.match(wordsOf(jacobs, quietTokens(jacobs, null, true)), /^For Jacobs , that should be left .* officials \.$/)
  assert.equal(marksOf(jacobs, { focus: { kind: 'unit', unitId: relative.id } }).kept, null)
  assert.equal(zhOf(marksOf(jacobs, { scopeId: relative.id }).kept), '应该任由它们自己生长、变化，而不该受制于官员的宏大规划')
  assert.deepEqual(marksOf(jacobs, { scopeId: relative.id }).hits, [])
})
check('a clause without its own Chinese is highlighted as one phrase, unclaimed words included', () => {
  assert.equal(zhOf(marksOf(jacobs, { focus: { kind: 'unit', unitId: relative.id } }).hits), '应该任由它们自己生长、变化，而不该受制于官员的宏大规划')
})
check('words claimed by another unit stay out of a joined highlight', () => {
  const text = structuredClone(jacobs)
  const at = text.translation.textZh.indexOf('而不该')
  text.units.find(item => item.role === 'adverbial').translationRanges.push({ start: at, end: at + 3, quote: '而不该' })
  assert.equal(zhOf(marksOf(text, { focus: { kind: 'unit', unitId: relative.id } }).hits), '应该任由它们自己生长、变化|受制于官员的宏大规划')
})
check('定位主句 highlights the Chinese of every trunk unit without what hangs inside it', () => {
  assert.equal(zhOf(marksOf(jacobs, { mainActive: true }).hits), '城市社区是有机的生命体')
  assert.equal(zhOf(marksOf(compileJacobs(null), { mainActive: true }).hits), '城市社区是')
  assert.equal(zhOf(marksOf(analysis, { mainActive: true }).hits), '委员会推迟了|决定')
})
check('a legend role highlights its Chinese too', () => {
  assert.equal(zhOf(marksOf(jacobs, { selectedRole: 'subject' }).hits), '城市社区')
  assert.equal(zhOf(marksOf(jacobs, { selectedRole: 'predicate' }).hits), '是')
})
check('the legend names every mark in the sentence and nothing it lacks', () => {
  assert.deepEqual([...sentenceLegendRoles(jacobs)].sort(), ['adverbial', 'attributive', 'complement', 'connector', 'object', 'predicate', 'subject'])
  assert.equal(legendLabel(jacobs, 'object'), '表语')
  assert.equal(legendLabel(analysis, 'object'), '宾语')
  assert.equal(wordsOf(jacobs, visibleConnectors(jacobs).flatMap(item => [...coverage(jacobs, item.id)])), 'that')
  assert.equal(legendRolesIn(jacobs, relative.id).has('attributive'), false)
  const shown = scope => legendItems(jacobs, scope).filter(item => item.shown).map(item => item.role)
  const first = shown(null)
  assert.deepEqual([...first].sort(), [...legendRolesIn(jacobs, null)].sort(), 'opens with what the whole sentence shows')
  for (const unit of jacobs.units) {
    const inside = shown(unit.id)
    assert.deepEqual(inside.slice(0, first.length), first, 'entering a layer never moves an item')
    assert.ok([...legendRolesIn(jacobs, unit.id)].every(role => inside.includes(role)))
  }
  const states = tokenStates(jacobs, { kind: 'main' }, null, 'connector', false, null, false)
  assert.equal(wordsOf(jacobs, states.keys()), 'that')
})
check('a real subject is named once, on its capsule, and its rule opens from there', () => {
  const real = compileModelReply(JSON.stringify({ translationZh: '指出主题不是我的本意。', spans: [
    { text: 'It', role: 'subject', obstacle: 'dummy-it' }, { text: 'is not', role: 'predicate' }, { text: 'my intention', role: 'predicative' },
    { text: 'to point out the theme', role: 'subject', form: 'infinitive', obstacle: 'postponed-subject', zh: '指出主题' }] }), 'It is not my intention to point out the theme.', 'test')
  const subject = real.units.find(item => item.form === 'infinitive')
  assert.equal(capsuleLabel(real, subject, false), '真正主语')
  // it 和它指的那一段是同一处难点，只算一处。
  assert.deepEqual(difficulties(real).map(item => item.label), ['形式主语'])
  assert.equal(unitBubble(real, subject.id).body, '真正的主语，用 it 代替后放到后面')
})
check('a difficulty chip keeps clear of the next line, not only of its own word', () => {
  const rows = [
    { top: 0, textBottom: 26, boxes: [{ left: 0, right: 200, top: 0, bottom: 26 }], markers: [], entries: [{ id: 0, x: 0, natural: 0, y: 0, width: 40, height: 18, above: false }] },
    { top: 39, textBottom: 26, boxes: [{ left: 0, right: 200, top: 0, bottom: 26 }], markers: [], entries: [] },
  ]
  const plan = packAnnotations(rows, 300, 17, { top: 8, line: 0, locked: false })
  assert.ok(Math.abs(plan.lineHeight + plan.lifts[1] - (26 + 4 + 18 + 11)) < 0.01, JSON.stringify(plan.lifts))
  // Even where the next line has run out of words, the label stays above it.
  rows[1].boxes[0] = { left: 0, right: 200, top: 0, bottom: 26 }
  rows[0].entries[0].x = rows[0].entries[0].natural = 240
  assert.equal(packAnnotations(rows, 300, 17, { top: 8, line: 0, locked: false }).lifts[1], plan.lifts[1])
})

console.log(`OK ${passed} sentence interaction/layout checks`)
