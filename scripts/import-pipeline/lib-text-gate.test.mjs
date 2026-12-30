import { deepStrictEqual, equal, match } from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { paragraphJoinSourceLocator } from '../../shared/paper-canonical/crossPageParagraphJoin.mjs'
import { recordRound2Groups } from './fast-import.mjs'
import { combineResume, combineStops, textGateIssues, textGateMessage } from './lib-text-gate.mjs'

const ORDER = ['compile', 'materialize', 'figure-recut', 'spelling', 'verify']
const RUN = 'node scripts/import-pipeline/fast-import.mjs after-proofread p'
const WORDS = new Set('the forest grew behind old school and all along every road in town that children walked to class each day'.split(' '))

// Two printed lines of one paragraph; `lowerPage` 2 puts the break between two pages.
function paper(t, { lowerPage = 1, lowerText = 'every road in town that the children walked to class each day.' } = {}) {
  const line = (page, id, y, text) => {
    const observations = text.split(' ').map((word, index) => ({ observationId: `${id}-${index}`, text: word,
      region: { x: 0.09 + index * 0.08, y, width: 0.07, height: 0.012 } }))
    return { page, observations, item: { itemId: id, kind: 'line', text, observationIds: observations.map(entry => entry.observationId) } }
  }
  const lines = [line(1, 'upper', lowerPage === 1 ? 0.5 : 0.9, 'The forest grew behind the old school and all along'),
    line(lowerPage, 'lower', lowerPage === 1 ? 0.52 : 0.1, lowerText)]
  const pages = pick => [...new Set(lines.map(entry => entry.page))].map(page => ({ page, ...pick(lines.filter(entry => entry.page === page)) }))
  const materialization = { groups: [{ groupId: 'reading-a', family: 'reading', blocks: lines.map(({ page, item, observations }) => ({
    kind: 'paragraph', role: 'body', blockId: `block:${item.itemId}`, content: [{ kind: 'text', text: item.text }],
    source: paragraphJoinSourceLocator('q', page, item, observations) })) }] }
  const directory = mkdtempSync(path.join(tmpdir(), 'text-gate-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  mkdirSync(path.join(directory, 'materialization'))
  const write = (name, value) => writeFileSync(path.join(directory, 'materialization', name), JSON.stringify(value))
  write('nck1-source-materialization-v1.json', materialization)
  write('nck1-ocr-source-evidence-v1.json', { documents: [{ documentId: 'q', pages: pages(own => ({ observations: own.flatMap(entry => entry.observations) })) }] })
  write('nck1-ocr-source-confirmation-v1.json', { documents: [{ documentId: 'q', pages: pages(own => ({ orderedItems: own.map(entry => entry.item) })) }] })
  return { paperDir: directory, materialization, words: WORDS }
}
const places = { paperId: 'p', decisionsFile: 'fast/decisions.json', drafts: 'drafts' }

test('a paragraph cut by a page turn holds the second round back and comes with its join command', t => {
  const [issue, ...more] = textGateIssues({ ...paper(t, { lowerPage: 2 }) })
  equal(more.length, 0)
  match(issue.ruleId, /^S[12]\./u)
  deepStrictEqual([issue.groupId, issue.crossPage, issue.items], ['reading-a', true, ['upper', 'lower']])
  match(textGateMessage([issue], places), /paragraph-join\.mjs plan p --group reading-a --items upper,lower/u)
  equal(textGateMessage([issue], places).includes('repair-from-walk'), false)
})

test('the same break inside a page is mended in the draft', t => {
  const [issue] = textGateIssues({ ...paper(t) })
  equal(issue.crossPage, false)
  const message = textGateMessage([issue], places)
  match(message, /在 drafts 把两行并成一条，用 --redo-from compile 重跑/u)
  equal(message.includes('paragraph-join.mjs'), false)
})

test('a decided break is not asked again, and a joined one is gone', t => {
  const input = { ...paper(t, { lowerPage: 2 }) }
  const [issue] = textGateIssues(input)
  deepStrictEqual(textGateIssues({ ...input, decisions: new Map([[issue.key, { decision: 'source-as-is' }]]) }), [])
  writeFileSync(path.join(input.paperDir, 'paragraph-join-review-v1.json'),
    JSON.stringify({ joins: [{ fragments: [{ blockId: 'block:upper' }, { blockId: 'block:lower' }] }] }))
  const paragraphJoins = [{ fragments: [{ blockId: 'block:upper' }, { blockId: 'block:lower' }] }]
  const joined = { groups: [{ ...input.materialization.groups[0], blocks: [{ ...input.materialization.groups[0].blocks[0],
    content: [{ kind: 'text', text: 'The forest grew behind the old school and all along every road in town.' }] }] }] }
  deepStrictEqual(textGateIssues({ ...input, materialization: joined, paragraphJoins }), [])
})

test('broken words and punctuation are open findings too', t => {
  const rules = lowerText => textGateIssues(paper(t, { lowerText })).map(issue => issue.ruleId)
  equal(rules('every road in town that the chil dren walked to class.').some(rule => rule.startsWith('W')), true)
  equal(rules('every road in town , that the children walked to class.').includes('T3.space-before-punctuation'), true)
})

test('words a question asks about without a line hold a new paper back, not the repair of one that is online', t => {
  const { paperDir, materialization } = paper(t, { lowerText: 'Children walk to school each day.' })
  materialization.groups[0].questions = [{ questionId: 'q28', canonicalNumber: 28, stem: 'What does the underlined word “forest” mean?' }]
  const rules = online => textGateIssues({ paperDir, materialization, online }).map(issue => issue.ruleId).filter(rule => rule.startsWith('M3.'))
  deepStrictEqual([rules(false), rules(true)], [['M3.missing-underline'], []])
})

test('one stop keeps its own words; several share one command', () => {
  const look = { message: '看图', details: { resume: `${RUN} --figures-checked`, evidence: ['sheet.png'] } }
  const issue = { message: '空号', details: { resume: `${RUN} --issues-resolved`, writeTo: 'edits.json' } }
  deepStrictEqual(combineStops([look], { order: ORDER }), look)
  match(combineStops([look], { order: ORDER, unchecked: ['段落'] }).message, /^看图\n还没查到（要等上面的处理完）：段落$/u)
  const { message, details } = combineStops([issue, look], { order: ORDER })
  match(message, /共 2 项[\s\S]*【1】空号[\s\S]*【2】看图[\s\S]*改底稿是 --redo-from compile/u)
  equal(details.resume, `${RUN} --issues-resolved --figures-checked`)
  deepStrictEqual(details.stops.map(stop => [stop.message, stop.resume, stop.writeTo]), [['空号', undefined, 'edits.json'], ['看图', undefined, undefined]])
})

test('the shared command redoes from the earliest step, and is left out when one item has none', () => {
  equal(combineResume([`${RUN} --redo-from verify`, `${RUN} --issues-resolved --redo-from spelling`], ORDER), `${RUN} --redo-from spelling --issues-resolved`)
  equal(combineResume([RUN, `${RUN} --audio-transcript fast/cuts.json`], ORDER), `${RUN} --audio-transcript fast/cuts.json`)
  equal(combineResume([RUN, undefined], ORDER), null)
})

test('handing the round out again records the groups that changed', t => {
  const fast = mkdtempSync(path.join(tmpdir(), 'round2-'))
  t.after(() => rmSync(fast, { recursive: true, force: true }))
  const ctx = { fast, state: { data: {} } }
  const log = path.join(fast, 'round2-redone.jsonl')
  const paperWith = text => ({ groups: [{ groupId: 'a', text }, { groupId: 'b', text: 'same' }] })
  recordRound2Groups(ctx, paperWith('one'))
  equal(existsSync(log), false)
  recordRound2Groups(ctx, paperWith('two'))
  const [entry, ...more] = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  deepStrictEqual([entry.changedGroups, entry.groups, more.length], [['a'], 2, 0])
})
