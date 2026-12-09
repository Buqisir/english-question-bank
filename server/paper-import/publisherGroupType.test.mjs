import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { bankGroupType } from './publisher.mjs'

// The bank schema's CHECK list is the authority for question_groups.group_type.
const schema = readFileSync(new URL('../../data/sql/schema.sql', import.meta.url), 'utf8')
const allowed = new Set([...schema.match(/group_type IN \(([^)]*)\)/)[1].matchAll(/'([a-z_]+)'/g)].map(match => match[1]))

test('every Canonical group type maps to a bank group_type the schema accepts', () => {
  for (const groupType of ['reading', 'cloze', 'sevenChoices', 'grammarFill', 'errorCorrection', 'listening', 'writing', 'continuation', 'unknownFutureType']) {
    assert.ok(allowed.has(bankGroupType(groupType)), `${groupType} -> ${bankGroupType(groupType)}`)
  }
})

test('error correction (短文改错) is stored as other, not a value the CHECK rejects (2026-12-06 全国乙卷)', () => {
  assert.equal(bankGroupType('errorCorrection'), 'other')
})
