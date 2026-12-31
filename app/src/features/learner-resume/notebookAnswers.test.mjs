import assert from 'node:assert/strict'
import test from 'node:test'
import { applyNotebookAnswers } from './notebookAnswers.ts'

const noon = new Date(2026, 11, 24, 12).getTime()
const merge = (local, choice, touchedAt) => {
  const store = new Map([['k', JSON.stringify(local)]])
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) }
  applyNotebookAnswers('notebook-1', [{ key: 'item|digest', value: { choice }, touchedAt }], () => 'k', storage)
  return JSON.parse(store.get('k') ?? 'null')
}
const iso = time => new Date(time).toISOString()

test('服务器草稿晚一点：选项用服务器的，当天看过讲评的标记留着', () => {
  const merged = merge({ choice: 'a', checked: false, revealed: true, at: iso(noon) }, 'b', iso(noon + 1))
  assert.deepEqual([merged.choice, merged.revealed], ['b', true])
  const cleared = merge({ choice: 'a', checked: false, revealed: true, at: iso(noon) }, null, iso(noon + 1))
  assert.deepEqual([cleared.choice, cleared.revealed], [null, true])
})

test('前一天的标记不带到今天，没有标记的不会多出来', () => {
  assert.equal(merge({ choice: 'a', checked: false, revealed: true, at: iso(noon - 864e5) }, 'b', iso(noon)).revealed, undefined)
  assert.equal(merge({ choice: 'a', checked: false, at: iso(noon) }, 'b', iso(noon + 1)).revealed, undefined)
})
