import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { replayWritingGivens } from './fast-import.mjs'
import { grownGiven } from './writing-prompt-givens.mjs'

// The accepting side needs a whole paper: it was run on the Nankai pilot (BUB-667), where the replayed
// overlay came out byte-identical after three joins and a spelling pass.
test('a writing-box review that cannot be replayed stays out of the paper, kept for the redo', t => {
  const work = mkdtempSync(path.join(tmpdir(), 'givens-replay-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const ctx = { paperId: 'paper-mock-replay', work, fast: path.join(work, 'fast'), paperDir: path.join(work, 'paper') }
  for (const directory of [ctx.fast, ctx.paperDir]) mkdirSync(directory)
  replayWritingGivens(ctx)
  assert.deepEqual(readdirSync(ctx.paperDir), [], 'nothing was set aside')
  writeFileSync(path.join(ctx.fast, 'writing-givens-aside.json'), JSON.stringify({ groups: [{ groupId: 'g', placed: [] }] }))
  replayWritingGivens(ctx)
  assert.deepEqual(readdirSync(ctx.paperDir), [])
  assert.equal(existsSync(path.join(ctx.fast, 'writing-givens-aside.json')), false)
  assert.equal(readdirSync(path.join(work, 'superseded')).filter(file => file.endsWith('writing-givens-aside.json')).length, 1)
})

test('a quoted name that grew into a longer word is not the same name any more', () => {
  const prompt = text => [{ nodeId: 'b', kind: 'paragraph', inlines: [{ kind: 'text', text }] }]
  const part = { role: 'salutation', blockId: 'b', start: 8, end: 18, text: 'Dear Paul Black,' }
  const owner = { role: 'title', text: 'A Letter', ownerRef: 'x' }
  assert.equal(grownGiven(prompt('给辅导员写信 (Paul Black) 求助'), [owner, part]), undefined)
  assert.equal(grownGiven(prompt('给辅导员写信 (Paul Blackwell) 求助'), [owner, part]), 'Paul Black')
})
