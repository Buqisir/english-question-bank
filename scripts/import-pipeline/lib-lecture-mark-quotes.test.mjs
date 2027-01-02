import assert from 'node:assert/strict'
import test from 'node:test'
import { strayGroups, strayMarks } from './lib-lecture-mark-quotes.mjs'

const TEXT = 'Dad was always __41__ being late. “You’re so slow!” she said, and sighed not only loudly but also (叹气) often. We left.'
const request = group => ({ group, sourceGroup: { material: { group: { groupId: 'g', paragraphs: [{ id: 'p1', text: TEXT }], questions: [{ id: 'q41', questionNo: 41, stem: '', options: {} }] } } } })
const mark = (quote, more = {}) => ({ annotationId: `a:${quote}`, kind: 'answer-evidence', questionIds: ['q41'], sourceRanges: [{ textId: 'source', paragraphId: 'p1', quote }], ...more })
const draft = (quotes, ...annotations) => ({ blanks: { q41: { evidence: [], find: { quotes } } }, groups: { g: { teachingContent: { sourceTextId: 'source', annotations } } } })
const stray = (quotes, ...annotations) => strayMarks(request('cloze'), draft(quotes, ...annotations)).map(({ quote }) => quote)

test('a mark the lecture never quotes is reported, with both sides', () => {
  const [found, ...more] = strayMarks(request('cloze'), draft(['sighed'], mark('You’re so slow!')))
  assert.deepEqual([found.no, more.length], [41, 0])
  assert.match(found.text, /「You’re so slow!」.+「sighed」/u)
  assert.deepEqual(stray(['so slow'], mark('You’re so slow!')), [])
})

test('only the first range on the passage is lit', () => {
  assert.deepEqual(stray(['sighed'], mark('We left'), mark('sighed')), ['We left'])
  assert.deepEqual(stray(['sighed'], mark('sighed'), mark('We left')), [])
  assert.deepEqual(stray(['sighed'], mark('We left', { kind: 'sentence-structure' }), mark('sighed')), ['We left'])
  assert.deepEqual(stray(['sighed'], mark('We left', { questionIds: ['q42'] }), mark('sighed')), [])
  const ranges = (...sourceRanges) => mark('x', { sourceRanges })
  assert.deepEqual(stray(['sighed'], ranges({ textId: 'completed:p1', quote: 'late' }), mark('sighed')), [])
  assert.deepEqual(stray(['sighed'], ranges({ mediaId: 'm', regionId: 'r', quote: 'Sales in 2024' })), [])
})

test('a mark across a blank counts piece by piece, as the page draws it', () => {
  assert.deepEqual(stray(['being late'], mark('always __41__ being')), [])
  assert.deepEqual(stray(['sighed'], mark('always __41__ being')), ['always __41__ being'])
  assert.deepEqual(stray(['being late'], mark('always __41__ (wear) being')), [])
})

test('a quote that skips words, or overlaps the mark, is the same place', () => {
  assert.deepEqual(stray(['not only … but also'], mark('not only loudly but also')), [])
  assert.deepEqual(stray(['she said, and sighed'], mark('sighed not only')), ['sighed not only'])
  assert.deepEqual(stray(['and sighed not'], mark('sighed not only')), [])
})

test('single quotation marks are not part of the words', () => {
  assert.deepEqual(stray(['so slow'], mark('‘so slow’')), [])
  assert.deepEqual(stray(['hero'], mark('‘hero’')), [])
  assert.deepEqual(stray(['It is ‘so slow’'], mark('so slow')), [])
  assert.deepEqual(stray(['don’t'], mark('don')), ['don'])
})

test('other families and broken drafts are left alone', () => {
  for (const group of ['reading-a', 'application', 'continuation']) assert.deepEqual(strayMarks(request(group), draft(['sighed'], mark('We left'))), [])
  for (const broken of [null, {}, { groups: null }, { groups: { g: null } }, { ...draft([], null, 1, {}), blanks: null }]) assert.deepEqual(strayMarks(request('cloze'), broken), [])
  assert.deepEqual(strayGroups([{ request: '/nowhere.json', draft: '/nowhere.json' }]), [])
})
