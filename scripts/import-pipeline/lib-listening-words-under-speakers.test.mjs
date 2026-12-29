import assert from 'node:assert/strict'
import test from 'node:test'
import { listeningWordsUnderSpeakers as carry, replacedListeningEdits } from './lib-listening-words-under-speakers.mjs'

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

test('words added where the speaker changes are refused until they come with a neighbour', () => {
  const old = speaker('Hi there my friend. Go home right now.', 'W: Hi there my friend.\nM: Go home right now.')
  assert.throws(() => carry([old], [word(19, '', ' Thanks.')]), /分不清是谁说的/u)
  assert.equal(last(carry([old], [word(12, 'friend.', 'friend. Thanks.')])).after, 'W: Hi there my friend. Thanks.\nM: Go home right now.')
  assert.equal(last(carry([old], [word(20, 'Go', 'Thanks. Go')])).after, 'W: Hi there my friend.\nM: Thanks. Go home right now.')
  assert.equal(last(carry([old], [word(27, '', ' again')])).after, 'W: Hi there my friend.\nM: Go home again right now.')
})

test('a passage whose inline label got its own line still takes a word', () => {
  const old = speaker('W: Hello.\nW: Yes, sure. M: Here I am.', 'W: Hello.\nW: Yes, sure.\nM: Here I am.')
  const list = carry([old], [word(27, 'Here', 'There')])
  assert.equal(last(list).before, 'W: Hello.\nW: Yes, sure. M: There I am.')
  assert.equal(last(list).after, 'W: Hello.\nW: Yes, sure.\nM: There I am.')
})

const bare = list => list.map(({ reason: _, ...edit }) => edit)

test('a word edit takes the place of the earlier ones it covers, as if they had never been (BUB-748)', () => {
  // Printed 「for all ages. (13)(14)You know.」, once shortened by 「 (13)(14)」 and so without a space.
  const old = { ...word(13, ' (13)(14)', ''), reason: '题号', evidence: { apple: 'ages. You' } }
  const other = word(26, 'know', 'knew'), again = word(13, ' (13)(14)You', ' You')
  const speakers = speaker('for all ages. (13)(14)You know.', 'M: for all\nW: ages. (13)(14)You know.')
  const [then, direct] = [carry(carry([speakers], [old, other]), [again]), carry([speakers], [other, again])]
  assert.equal(last(carry([speakers], [old, other])).after, 'M: for all\nW: ages.You knew.')
  assert.equal(last(direct).after, 'M: for all\nW: ages. You knew.')
  assert.deepEqual(bare(then), bare(direct))
  assert.match(then.at(-1).reason, /「 \(13\)\(14\)」→「」，理由：题号，依据：\{"apple":"ages\. You"\}/u)
  assert.deepEqual(bare(carry([old, other], [again])), [other, again])
  // Several at once, and one inside the new edit.
  const two = [word(4, 'all', 'most'), word(8, 'ages', 'people')]
  const whole = word(0, 'for all ages', 'for most of the people')
  const one = speaker(speakers.before, `M: ${speakers.before}`)
  assert.deepEqual(bare(carry(carry([one], two), [{ ...whole, replaceReason: '逐词核过' }])), bare(carry([one], [whole])))
  assert.deepEqual(replacedListeningEdits(two, [{ ...whole, replaceReason: '逐词核过' }])[0].olds, two)
})

test('an earlier edit covered in part, or worded differently, stops the new one', () => {
  const old = word(8, 'ages (13)', 'people')
  for (const near of [word(8, 'ages', 'people'), word(13, '(13)You', ' You'), word(10, 'es', 'ed')]) assert.throws(() => carry([old], [near]), /一部分/u)
  assert.throws(() => carry([old], [word(8, 'ages (14)You', 'people You')]), /对不上/u)
  const changed = word(8, 'ages (13)You', 'folk You')
  assert.throws(() => carry([old], [changed]), /replaceReason/u)
  const [stored] = carry([old], [{ ...changed, replaceReason: '重听两套都是 folk' }])
  assert.match(stored.reason, /重听两套都是 folk/u)
  assert.equal('replaceReason' in stored, false)
  const settled = { ...old, reason: 'Owner 听过' }
  assert.throws(() => carry([settled], [{ ...changed, replaceReason: '重听' }]), /只能改空格/u)
  assert.match(carry([settled], [word(8, 'ages (13)You', 'people You')])[0].reason, /Owner 听过/u)
  assert.throws(() => carry([], [{ ...changed, replaceReason: '重听' }]), /没有盖住旧更正/u)
  // Next to each other is not covered.
  assert.equal(carry([old], [word(17, 'You', ' You')]).length, 2)
})

test('words put in where the new edit ends go with it only when replaceReason says so', () => {
  // Printed 「and Barnum& Bailey」, given 「and 」 before 「Bailey」 while the 「&」 stayed.
  const old = word(12, '', 'and '), whole = word(10, '& ', ' and ')
  assert.equal(carry([old], [whole]).length, 2)
  const stored = carry([old], [{ ...whole, replaceReason: '上次漏删「&」' }])
  assert.deepEqual(bare(stored), [whole])
  assert.match(stored[0].reason, /上次漏删「&」\n换掉的旧更正：「」→「and 」/u)
  const speakers = speaker('and Barnum& Bailey. Hi.', 'M: and Barnum& Bailey.\nW: Hi.')
  assert.equal(last(carry(carry([speakers], [old]), [{ ...whole, replaceReason: '上次漏删「&」' }])).after, 'M: and Barnum and Bailey.\nW: Hi.')
  // Words kept there by an edit that replaces something stay beside it.
  assert.throws(() => carry([word(12, 'Bailey', 'Bayley')], [{ ...whole, replaceReason: '重听' }]), /没有盖住旧更正/u)
})

test('words an old edit removed where the speaker changes are not put back by guess', () => {
  const speakers = speaker('Hi. (13)Bye.', 'M: Hi.\nW: (13)Bye.')
  const old = word(4, '(13)', '')
  assert.equal(last(carry([speakers], [old])).after, 'M: Hi.\nW: Bye.')
  assert.throws(() => carry(carry([speakers], [old]), [word(4, '(13)Bye', 'Bye')]), /分不清是谁说的/u)
})
