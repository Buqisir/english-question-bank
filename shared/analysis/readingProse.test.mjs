import assert from 'node:assert/strict'
import test from 'node:test'
import { passagePlace, passageSentences, readingProseParts, readingProseText } from './readingProse.mjs'

const group = { passage: { paragraphs: [
  { paragraphId: 'p1', text: 'Volunteers help restore trails. They also plant trees.' },
  { paragraphId: 'p2', text: 'Help restore and protect natural areas. Bring water. Wear boots.' },
] } }

test('paragraph marks print as the passage labels them, never raw', () => {
  assert.equal(readingProseText('先是[[p2|Help restore and protect]]说保护', group), '先是第 2 段首句说保护')
  assert.equal(readingProseText('见[[p1]]', group), '见第 1 段')
  assert.equal(readingProseText('见[[nope]]', group), '见原文')
  assert.equal(readingProseText('没有标记', group), '没有标记')
  assert.deepEqual(readingProseParts('a[[p1]]b', group).map((part) => part.text), ['a', '第 1 段', 'b'])
})

test('rows of a ranking kept as lines are a table, not section heads', () => {
  const lines = ['What makes a city great? We asked people worldwide.', 'Rank City Score Feature', '1 Bath, UK 94% Prior Park (18th century)',
    '2 Chicago, USA 89% Wild Mile', '3 Riga, Latvia 87% Forests', 'Bath is quiet. It adopted a plan.', 'Riga is green.']
  const places = texts => {
    const passage = { passage: { paragraphs: texts.map((text, index) => ({ paragraphId: `p${index}`, text })) } }
    return texts.map((_, index) => passagePlace(passage, `p${index}`))
  }
  assert.deepEqual(places(lines), ['第 1 段', '表格', '表格', '表格', '表格', '第 2 段', '第 3 段'])
  const tips = ['Read on.', '1 Go outside', 'Walk every day.', '2 Sleep well', 'Go to bed early.']
  assert.deepEqual(places(tips), ['开头', '小标题', '1 Go outside', '小标题', '2 Sleep well'])
  assert.deepEqual(places(['1 This one is a full sentence.', '2 So is this one.']), ['第 1 段', '第 2 段'])
})

test('no sentence number where counting inside quoted speech gives another one', () => {
  const quoted = { passage: { paragraphs: [{ paragraphId: 'q',
    text: 'They work at night. “I was afraid. Then I stopped.” The team checks the bridge. Nothing is missed. They go home.' }] } }
  assert.equal(readingProseText('见[[q|Nothing is missed]]', quoted), '见第 1 段')
  assert.equal(readingProseText('见[[q|They go home]]', quoted), '见第 1 段末句')
  assert.equal(readingProseText('见[[q|I was afraid]]', quoted), '见第 1 段第 2 句')
})

test('a paragraph that opens with a name like rPET is a new one; a lower-case rest of a page break is not', () => {
  const texts = ['Bottles are everywhere.', 'rPET is not perfect.', 'and the rest of that line.']
  const passage = { passage: { paragraphs: texts.map((text, index) => ({ paragraphId: `p${index}`, text })) } }
  assert.deepEqual(texts.map((_, index) => passagePlace(passage, `p${index}`)), ['第 1 段', '第 2 段', '第 2 段'])
})

test('the full stop inside "Ph. D." does not end a sentence (BUB-655)', () => {
  const count = text => passageSentences(text).length
  assert.equal(count('I became a mentor during my second year of Ph. D. but got little guidance. I learned only by doing.'), 2)
  assert.equal(count('He got a Ph.D. in art. He left.'), 2)
})

test('a month abbreviation before a number goes on; a full stop without its space ends a sentence (BUB-655)', () => {
  const sentences = text => passageSentences(text).map(sentence => sentence.text.trim())
  assert.deepEqual(sentences('They staged the opera from Jan. 25 to 28. It sold out.'), ['They staged the opera from Jan. 25 to 28.', 'It sold out.'])
  assert.equal(sentences('She left in Jan. The house stayed empty.').length, 2)
  assert.deepEqual(sentences('I danced in the powwows.It was an opportunity. I loved it.'),
    ['I danced in the powwows.', 'It was an opportunity.', 'I loved it.'])
  assert.equal(sentences('I danced in the powwows.It\u00a0was an opportunity.').length, 2)
  assert.equal(sentences('We met on March 26.Since then we talk.').length, 2)
  for (const one of ['“I hated it,” said Ms.Cho, an informant.', 'It was J.K.Rowling, the writer.', 'They use Booking.Com for hotels.',
    'It starts on Oct.4, up from last year.']) assert.equal(sentences(one).length, 1, one)
})

const placesOf = lines => {
  const passage = { passage: { paragraphs: lines.map((line, index) => ({ paragraphId: `p${index}`,
    ...(typeof line === 'string' ? { text: line } : line) })) } }
  return lines.map((_, index) => passagePlace(passage, `p${index}`))
}

test('lettered clauses are named by their letter, not by a short one before them (BUB-655)', () => {
  const long = 'All materials must be submitted by 4:00 pm on the due date. Extensions are only granted by the Head of History.'
  assert.deepEqual(placesOf(['JOAN GREEN HIGH SCHOOL', 'Handed out: Week 4', 'A. Over eight weeks, we have studied two movements. Write an essay.',
    'B. The essay must analyze both movements by addressing:', '• Key milestones;', 'C. The essay must be the student’s original work;',
    '• Full access to class resources.', `D. ${long}`]),
  ['标题', '小标题', 'A 条', 'B 条', 'B 条', 'C 条', 'C 条', 'D 条'])
  // Lettered heads stay heads.
  assert.deepEqual(placesOf(['Read on.', 'A. Go outside', 'Walk every day.', 'B. Sleep well', 'Go to bed early.', 'C. Eat well', 'Cook at home.']),
    ['开头', '小标题', 'A. Go outside', '小标题', 'B. Sleep well', '小标题', 'C. Eat well'])
})

test('the paragraph after the last numbered section closes the passage (BUB-655)', () => {
  const head = text => ({ text, role: 'subtitle' })
  const spots = ['Here are my top three.', head('3. The Eastman Quad'), 'It is already comfortable.', head('2. Fauver Stadium'), 'It is quiet.',
    head('1. The Boats from the Rowing Teams'), 'The boat moves slowly.']
  assert.deepEqual(placesOf([...spots, 'I suggest everyone find a spot to nap.']),
    ['开头', '小标题', '3. The Eastman Quad', '小标题', '2. Fauver Stadium', '小标题', '1. The Boats from the Rowing Teams', '结尾'])
  assert.equal(placesOf(spots).at(-1), '1. The Boats from the Rowing Teams')
  // Heads without numbers do not tell a closing paragraph from the last section's own second one.
  assert.equal(placesOf([head('Tickets'), 'Buy online.', head('Schedule'), 'Doors: 6 p.m.', head('About the Comedian'), 'Shane is funny.', 'He tours.']).at(-1),
    'About the Comedian 第 2 段')
})
