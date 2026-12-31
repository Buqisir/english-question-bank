import { deepStrictEqual, equal, match } from 'node:assert/strict'
import { test } from 'node:test'
import { decideSpeakers, relabel, relabelLines } from './backfill-listening-speakers.mjs'

test('pitch decides one M and one W only when the two speakers sit clearly apart', () => {
  deepStrictEqual(decideSpeakers({ 'Speaker 1': [110, 110, 99], 'Speaker 2': [296, 182, 222] }).mapping, { 'Speaker 1': 'M', 'Speaker 2': 'W' })
  deepStrictEqual(decideSpeakers({ 'Speaker 1': [229, 250, 229], 'Speaker 2': [107, 167] }).mapping, { 'Speaker 2': 'M', 'Speaker 1': 'W' })
  match(decideSpeakers({ 'Speaker 1': [229, 186, 148, 113, 99, 127, 160, 186], 'Speaker 2': [100, 111, 154, 131, 186, 170, 167, 195, 229, 205] }).reason, /分不开/u)
  match(decideSpeakers({ 'Speaker 1': [120, 125], 'Speaker 2': [130, 128] }).reason, /分不开/u)
  match(decideSpeakers({ 'Speaker 1': [100, 220, 230], 'Speaker 2': [240, 250, 245] }).reason, /分不开|对方一侧/u)
  match(decideSpeakers({ 无标签: [120, 140] }).reason, /不是两位/u)
  match(decideSpeakers({ W: [220], M: [110] }).reason, /不是两位/u)
})

test('relabel changes only the numbered labels', () => {
  equal(relabel('Speaker 1: Hi, Kate.\nSpeaker 2: Hello.', { 'Speaker 1': 'M', 'Speaker 2': 'W' }), 'M: Hi, Kate.\nW: Hello.')
  equal(relabelLines('Speaker 1: Hi.\nSpeaker 1: Yes.', ['W', 'M']), 'W: Hi.\nM: Yes.')
  equal(relabelLines('Speaker 1: Hi.\nYes.', ['W', 'M']), null)
  equal(relabelLines('Speaker 1: Hi.', ['W', 'M']), null)
  equal(relabelLines('Hi.\nYes.', ['W', 'M']), 'W: Hi.\nM: Yes.')
})
