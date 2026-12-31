import assert from 'node:assert/strict'
import test from 'node:test'
import { missingQuotes, withMissingQuotes } from './halfQuotes.mjs'

const pair = text => { const { before, after } = missingQuotes(text); return [before, after] }

test('只有关引号，句首补开引号', () => {
  assert.deepEqual(pair('you wonder,” Thompson says.'), ['“', ''])
  assert.deepEqual(pair('Is anybody in?” It was Mrs. Wilson.'), ['“', ''])
  assert.deepEqual(pair('Now, write it again." I wrote it again.'), ['"', ''])
})

test('只有开引号，句尾补关引号', () => {
  assert.deepEqual(pair('He said, “I’m still on the road.'), ['', '”'])
  assert.deepEqual(pair('He put it: "There is never a stage at which the system knows'), ['', '"'])
})

test('两边各缺一半', () => {
  assert.deepEqual(pair('This is the place I love.” She went on, “After the storm, I thought, could I live anywhere else?'), ['“', '”'])
})

test('中间还有成对的引号，照样只补两头', () => {
  assert.deepEqual(pair('It’s creaky.” You can add: “I must conclude that it’s an old house.”'), ['“', ''])
  assert.deepEqual(pair('“Yes,” he said, “but not today.'), ['', '”'])
})

test('直引号和弯引号混着配成一对，不补', () => {
  assert.deepEqual(pair('We are at a “tipping point" in history.'), ['', ''])
  assert.deepEqual(pair('"We need something on the books,” said Ortiz.'), ['', ''])
  assert.deepEqual(pair('"I often send cards," he says, "but not today."'), ['', ''])
})

test('缩写、所有格和单引号不算引号', () => {
  assert.deepEqual(pair('I don’t know the students’ names.'), ['', ''])
  assert.deepEqual(pair("'Cause I can't."), ['', ''])
  assert.deepEqual(pair('He calls it ‘home’.'), ['', ''])
  assert.deepEqual(pair('It is saying, ‘Here I am.’” However, songs disappear.'), ['“', ''])
})

test('原卷印反的、缺在中间说不准的，都不补', () => {
  assert.deepEqual(pair('Model Paige Morgan says,” To give people a guilt-free option is a massive thing.” Anderson agrees.'), ['', ''])
  assert.deepEqual(pair('you focus on the “public” at the expense of the” speaking.'), ['', ''])
  assert.deepEqual(pair('‘Turn, turn!’ “Robert is the best I’ve had.”'), ['', ''])
  assert.deepEqual(pair('“You’ve thought, “I’m glad that talk is over.'), ['', ''])
})

test('英寸符号不是引号', () => {
  assert.deepEqual(pair('The project offers tours with state-of-the-art 16" telescopes.'), ['', ''])
  assert.deepEqual(pair('"It was built in 2024," he said, "with a 16" lens."'), ['', ''])
})

test('直的关引号后面紧跟标点或破折号', () => {
  assert.deepEqual(pair('We should go home", he said.'), ['"', ''])
  assert.deepEqual(pair('We should go home"—she said.'), ['"', ''])
})

test('没有引号、空值原样', () => {
  assert.deepEqual(pair('Take care.'), ['', ''])
  assert.deepEqual(pair(undefined), ['', ''])
  assert.equal(withMissingQuotes('Take care.'), 'Take care.')
  assert.equal(withMissingQuotes('Good evening,” she said.'), '“Good evening,” she said.')
})
