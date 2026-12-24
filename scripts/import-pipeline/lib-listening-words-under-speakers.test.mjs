import assert from 'node:assert/strict'
import test from 'node:test'
import { listeningWordsUnderSpeakers as carry } from './lib-listening-words-under-speakers.mjs'

const word = (start, before, after) => ({ segmentId: 's', start, before, after })
const speaker = (before, after) => ({ segmentId: 's', scope: 'speaker', start: 0, before, after })
const last = list => list.find(({ scope }) => scope === 'speaker')

test('a word goes into both sides of the speaker edit', () => {
  const old = speaker('Hi there.\nThe train leaves at 9:45. Go.', 'W: Hi there.\nM: The train leaves at 9:45. Go.')
  const list = carry([old], [word(30, '9:45', 'a quarter to ten')])
  assert.equal(last(list).before, 'Hi there.\nThe train leaves at a quarter to ten. Go.')
  assert.equal(last(list).after, 'W: Hi there.\nM: The train leaves at a quarter to ten. Go.')
  assert.equal(list.at(-1).before, '9:45')
  assert.equal(old.before.includes('9:45'), true)
})

test('positions count from the text before earlier word edits', () => {
  // Stored text: 「Dave forgets it.\nNo one came.」
  const list = carry([word(4, ' forgets', ', forget'), word(20, 'one', 'body at all'), speaker('Dave, forget it.\nNo body at all came.', 'M: Dave, forget it.\nW: No body at all came.')],
    [word(24, 'came', 'left'), word(0, 'Dave', 'David')])
  assert.equal(last(list).after, 'M: David, forget it.\nW: No body at all left.')
  assert.equal(last(list).before, 'David, forget it.\nNo body at all left.')
})

test('an inserted word lands after the label of its line', () => {
  const list = carry([speaker('Speaker 1: So.\nSpeaker 2: After years, I try.', 'W: So.\nM: After years, I try.')], [word(26, 'After', 'And after')])
  assert.equal(last(list).after, 'W: So.\nM: And after years, I try.')
})

test('a place that does not hold the words, or crosses a new turn, is refused', () => {
  const old = speaker('One two three.', 'M: One two\nW: three.')
  assert.throws(() => carry([old], [word(5, 'two', 'too')]), /核对位置/u)
  assert.throws(() => carry([old], [word(4, 'two three', 'four')]), /核对位置/u)
})

test('other passages and passages without a speaker edit stay as they are', () => {
  const old = { ...speaker('a b', 'M: a b'), segmentId: 'other' }
  assert.deepEqual(carry([old], [word(0, 'x', 'y')]), [old, word(0, 'x', 'y')])
})

test('a turn given again takes the place of its earlier replacement', () => {
  const turn = after => ({ segmentId: 's', scope: 'turn', turnIndex: 0, start: 3, before: 'Hello missus car.', after })
  const other = { ...turn('Fine.'), turnIndex: 1, start: 30 }
  assert.deepEqual(carry([turn("This is Car's."), word(50, 'a', 'b')], [turn("This is Carl's."), other]),
    [turn("This is Carl's."), word(50, 'a', 'b'), other])
})
