import assert from 'node:assert/strict'
import test from 'node:test'
import { displayGroupSummary, isGroupSummaryPlaceholder } from './groupSummaryPlaceholder.mjs'
import { groupSummary } from '../server/paper-import/publisher.mjs'

test('slot codes and family names are placeholders', () => {
  for (const value of ['reading.d', 'listening.long-form', 'writing.application', 'cloze', 'grammar', 'seven-choice', '', '  ', null, undefined]) {
    assert.equal(isGroupSummaryPlaceholder(value), true, String(value))
    assert.equal(displayGroupSummary(value), '')
  }
})

test('real summaries survive', () => {
  for (const value of ['作者讲述在海边做志愿者的经历。', 'Fast-food culture', 'A trip to Kyoto', '2024 浙江 reading.d 篇', 'AI-powered']) {
    assert.equal(isGroupSummaryPlaceholder(value), false, value)
    assert.equal(displayGroupSummary(` ${value} `), value)
  }
})

test('publisher writes empty, not the slot code, when there is no overview or gist', () => {
  const paper = { title: '2026 某地模拟卷' }
  assert.equal(groupSummary({ groupMeta: {}, overview: '', gist: '', group: { title: 'reading.d' }, paper }), '')
  assert.equal(groupSummary({ groupMeta: { summary: 'reading.d' }, overview: '', gist: '', group: { title: 'reading.d' }, paper }), '')
  assert.equal(groupSummary({ groupMeta: {}, overview: '', gist: '介绍一种新药。', group: { title: 'reading.d' }, paper }), '介绍一种新药。')
  assert.equal(groupSummary({ groupMeta: {}, overview: '讲评概述', gist: 'g', group: { title: 'reading.d' }, paper }), '讲评概述')
  assert.equal(groupSummary({ groupMeta: { summary: '真大意' }, overview: '', gist: '', group: { title: 'reading.d' }, paper }), '真大意')
  assert.equal(groupSummary({ groupMeta: {}, overview: '', gist: '', group: { title: 'Saving the Bees' }, paper }), 'Saving the Bees')
})
