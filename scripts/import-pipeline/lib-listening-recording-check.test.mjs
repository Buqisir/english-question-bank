import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { LISTENING_RECORDING_CHECK_FILE, RECORDING_CHECK_SCHEMA } from '../../server/paper-import/listeningRecordingCheckFile.mjs'
import { compareGaps, describeDifference, isOpen, judgeSegment, listeningBase, LISTENING_BASE_FILE, playbackCuts, questionWords, recordingCheckIssues, requiredGroups, sha256, timedSegments, transcriptSha256, untimedSentences } from './lib-listening-recording-check.mjs'
import { holds, splitRepeats } from './listening-recording-check.mjs'

// One engine's reading: a word every 0.4 s.
const reading = (engine, pass, text) => ({ engine, pass, startSeconds: 0, endSeconds: 60,
  words: text.split(/\s+/u).map((word, i) => [word, 10 + i * 0.4, 10 + i * 0.4 + 0.3]) })
const heard = (parakeet, whisper = parakeet, second = []) => [reading('parakeet-v2', 1, parakeet), reading('whisper-turbo', 1, whisper),
  ...second.map((text, i) => reading(i ? 'whisper-turbo' : 'parakeet-v2', 2, text))]
const judge = (text, readings, { questions = [], voices = null, reasons } = {}) =>
  judgeSegment({ segmentId: 't', text }, { readings, voices }, questionWords(questions), reasons)
const open = (...args) => judge(...args).filter(isOpen).map(({ kind }) => kind)

// The errors the lecture review found in published papers (BUB-680/682), in the engines' own words.
for (const [name, wrong, right, readings, kind] of [
  ['balls for bowls', 'M: Keep them in small balls, then put them in the kitchen.', 'M: Keep them in small bowls, then put them in the kitchen.',
    heard('Keep them in small bowls, then put them in the kitchen.'), 'unheard'],
  ['get to for get out of', 'M: But it takes at least half an hour to get to the city center by bus.', 'M: But it takes at least half an hour to get out of the city center by bus.',
    heard('But it takes at least half an hour to get out of the city center by bus.'), 'unheard'],
  ['accepted for except at', 'I was turned down everywhere, accepted one publisher, where a young woman told me so.', 'I was turned down everywhere, except at one publisher, where a young woman told me so.',
    heard('I was turned down everywhere except at one publisher, where a young woman told me so.'), 'unheard'],
]) test(`the recording catches ${name} and is content with the corrected text`, () => {
  assert.deepEqual(open(wrong, readings), [kind])
  assert.deepEqual(open(right, readings), [])
})

test('a material labelled the other way round stops, one short turn is a reminder', () => {
  const lines = [['Where did you put the keys to the car', 210], ['I left them on the table near the door', 110], ['They are not there any more you know', 205], ['Then ask your brother about them right now', 115]]
  const readings = heard(lines.map(([line]) => line).join(' '))
  let at = 10
  const voices = lines.map(([line, hz]) => { const start = at; at += line.split(' ').length * 0.4; return [start, at - 0.1, hz] })
  const labelled = labels => lines.map(([line], i) => `${labels[i]}: ${line}`).join('\n')
  const kinds = labels => judge(labelled(labels), readings, { voices }).map(({ kind }) => kind)
  assert.deepEqual(kinds('WMWM'), [])
  assert.deepEqual(kinds('MWMW'), ['speaker'])
  assert.deepEqual(kinds('WMWW'), ['turn'])
  assert.deepEqual(open(labelled('WMWW'), readings, { voices }), [])
})

test('one engine behind a word is enough, unless the word decides an answer', () => {
  assert.deepEqual(open('W: The room was rather cold this morning.', heard('The room was rather cold this morning.', 'The room was rather old this morning.')), [])
  for (const [text, whisper, questions] of [
    ['W: I did not see him at the station.', 'I did see him at the station.'],
    ['W: The ticket is fifteen dollars for students.', 'The ticket is fifty dollars for students.'],
    ['W: We meet at the bakery after class today.', 'We meet at the factory after class today.', [{ stem: 'Where will they meet?', options: ['The bakery.', 'The park.'] }]],
  ]) {
    const plain = text.slice(3)
    assert.deepEqual(open(text, heard(plain, whisper), { questions }), ['disputed'], text)
    assert.deepEqual(open(text, heard(plain, whisper, [plain, plain]), { questions }), [], `${text} (second reading)`)
  }
})

test('a weak word or a plural by ear is a difference only when both readings have it alike', () => {
  for (const [text, spoken, kind] of [
    ['W: They have already left for their Grandma’s, you know.', 'They have already left for the grandmas, you know.', 'unheard'],
    ['W: They often flew between two cities last year.', 'They often flew between the two cities last year.', 'extra'],
    ['W: The city’s people came out to see it.', 'The cities people came out to see it.', 'unheard'],
  ]) {
    const plain = text.slice(3).replace('’', "'")
    assert.deepEqual(judge(text, heard(spoken)).map(item => [item.kind, item.unproven]), [['weak', true]], text)
    assert.deepEqual(open(text, heard(spoken, spoken, [spoken, spoken])), [kind], text)
    assert.deepEqual(open(text, heard(spoken, spoken, [spoken, plain])), [], text)
  }
  const two = 'They often flew between the two cities last year.'
  assert.deepEqual(open('W: They often flew between two cities last year.', heard(two, two, [two, two.replace('two', 'too')])), ['extra'], 'one of four misheard the word beside it')
  assert.deepEqual(open('W: They often flew between two cities last year.', heard(two, two, [two, 'Thank you.'])), [], 'three of four')
  // Any other word beside it is judged as always.
  assert.deepEqual(open('W: They flew between two cities last year.', heard('They drove between the two cities last year.')), ['unheard'])
})

test('speech between the two readings is found, whichever of them it was heard with', () => {
  const text = 'W: The library closes at nine tonight.', plain = text.slice(3)
  assert.deepEqual(open(text, heard(`${plain} Please turn over.`)), ['extra'])
  assert.deepEqual(open(text, heard(`${plain} Please turn over.`, undefined, [plain, plain])), ['extra'])
  assert.deepEqual(open(text, heard(plain, plain, [`Text nine. ${plain}`, `Text nine. ${plain}`])), ['extra'])
  assert.deepEqual(open(text, heard(`${plain} Thank you.`, plain, [plain, plain])), [], 'one engine alone makes words up in silence')
  // Not hidden by a word misheard at the end of the other reading, by its length, or by a name beside it.
  assert.deepEqual(open(text, heard(`${plain} Please turn over.`, undefined, [plain, 'The library closes at.'])), ['extra'])
  assert.deepEqual(open(text, heard(`${plain} Stop.`, undefined, [plain, 'The library closes at nine today.'])), ['extra'])
  assert.deepEqual(open(text, heard(`${plain} Now look at the next question, you will have ten seconds to read it.`, undefined, [plain, plain])), ['mismatch'])
  const named = 'We are going there tomorrow with my friend Sadiq.'
  assert.deepEqual(open('W: We are going there tomorrow with my friend Sadik.', heard(`${named} Please turn over now.`, undefined, [named, named])).length, 1)
  assert.deepEqual(open('W: We are going there tomorrow with my friend Sadik.', heard(named, undefined, [named, named])), [])
})

test('speech between two readings that were heard apart is a gap', () => {
  const text = 'W: The library closes at nine tonight.', plain = text.slice(3)
  const between = (parakeet, whisper = parakeet) => [...heard(plain), ...[['parakeet-v2', parakeet], ['whisper-turbo', whisper]].map(([engine, said]) =>
    ({ engine, between: 1, startSeconds: 5, endSeconds: 20, words: reading(engine, 1, said).words }))]
  const kinds = (...clips) => judge(text, between(...clips)).map(({ kind }) => kind)
  assert.deepEqual(kinds('closes at nine tonight. The library closes at'), [])
  assert.deepEqual(kinds('closes at nine tonight. What can I do for you? The library closes at', 'closes at nine tonight. Can I do for you? The library closes at'), ['gap'])
  assert.deepEqual(kinds('closes at nine tonight. The library closes at', 'closes at nine tonight. Thank you. The library closes at'), ['gapUnclear'])
  assert.deepEqual(kinds('closes at nine tonight. The library closes at', 'something else altogether'), ['gapUnclear'])
  assert.deepEqual(kinds('closes at nine tonight. See you tonight. The library closes at'), ['gap'], 'the same last word')
  assert.equal(splitRepeats({ engine: 'parakeet-v2', pass: 1, words: [] }, { text }).length, 1)
  const bank = 'Mega Bank opened a new office in the old town last week. Many people came to see it.', megabank = bank.replace('Mega Bank', 'Megabank')
  const split = (first, second, pause = 3, text = bank) => {
    const one = reading('parakeet-v2', 1, first).words, from = one.at(-1)[2] + pause - 10
    const two = reading('parakeet-v2', 1, second).words.map(([word, start, end]) => [word, start + from, end + from])
    return splitRepeats({ engine: 'parakeet-v2', pass: 1, words: [...one, ...two] }, { text: `W: ${text}` }).map(part => part.words.map(([word]) => word).join(' '))
  }
  for (const pair of [[bank, bank], [megabank, megabank], [bank, megabank], [megabank, bank]]) assert.deepEqual(split(...pair), pair, 'an opening written as other words')
  assert.equal(split(megabank, megabank, 0).length, 1, 'no pause, no second reading')
  const news = 'Thank you for tuning in to CCN News. I am on the shore of the South Sea today.', into = news.replace('in to', 'into')
  assert.deepEqual(split(into, into, 3, news), [into, into], 'the other wording may be the fifth and sixth words')
  const ends = (written, said) => compareGaps({ segmentId: 't', text: `W: We went there to buy ${written}.` }, ['a', 'b'].map(engine =>
    ({ engine, between: 1, startSeconds: 5, words: reading(engine, 1, `there to buy ${said}. We went there to`).words }))).map(({ kind }) => kind)
  assert.deepEqual(['cell phone', 'cellphone', 'cell phone. Turn over the page'].map(said => ends('a cellphone', `a ${said}`)), [[], [], ['gap']])
  assert.deepEqual(ends('Tsuboi', 'Tsu Boy'), [])
  const long = 'I am looking for shoes for my brother. He is ten years old and he loves running in the park every day.'
  assert.deepEqual(compareGaps({ segmentId: 't', text: long }, ['a', 'b'].map(engine => ({ engine, between: 1, startSeconds: 5,
    words: reading(engine, 1, `and he loves running in the park every day. I love the park every day. I am looking for shoes`).words }))).map(({ kind }) => kind), ['gap'])
  assert.deepEqual(kinds('closes at nine tonite. The library closes at'), [], 'a misheard last word is not speech between')
  assert.deepEqual(open('W: Flight AF 35 gets in at noon.', heard('Flight AF 35 gets in at noon.', 'Flight a f three five gets in at noon.')), [])
})

test('days, amounts and names that only look alike are not the same', () => {
  for (const [text, spoken] of [
    ['W: The shop opens on Tuesday this week.', 'The shop opens on Thursday this week.'],
    ['M: The two books are $3.50 in the shop.', 'The two books are three hundred and fifty dollars in the shop.'],
    ['M: The two books are $12.50 in the shop.', 'The two books are $1250 in the shop.'],
    ['W: There are 230 seats in the old hall.', 'There are 2.30 seats in the old hall.'],
  ]) {
    assert.deepEqual(open(text, heard(spoken)), ['unheard'], text)
    assert.deepEqual(open(`W: ${spoken}`, heard(text.slice(3))), ['unheard'], spoken)
  }
  assert.deepEqual(open('W: That is three fifty for the tea, please.', heard('That is $3.50 for the tea, please.')), [])
  for (const [written, spoken] of [['Tina', 'Tony'], ['Mary', 'Mario'], ['June', 'Jane'], ['Austria', 'Australia']]) {
    const text = `W: I think that ${written} will come later.`, said = heard(`I think that ${spoken} will come later.`)
    assert.equal(judge(text, said).length, 1, `${written} at least a reminder`)
    assert.deepEqual(open(text, said, { questions: [{ stem: 'Who will come later?', options: [`${written}.`, 'Bob.'] }] }), ['unheard'], written)
  }
  const tina = [{ stem: 'What will Tina do?', options: [] }], text = 'W: I think that Tina will come later.'
  assert.deepEqual(open(text, heard('I think that Tony will come later.', 'I think that Toni will come later.'), { questions: tina }), ['unheard'])
  assert.deepEqual(open(text, heard('I think that Tina will come later.', 'I think that Teena will come later.'), { questions: tina }), [])
  const sadik = [{ stem: 'What did Sadik do?', options: [] }]
  assert.deepEqual(open('W: Have you seen Sadik at the office today?', heard('Have you seen Sadiq at the office today?'), { questions: sadik }), [])
  assert.deepEqual(open('W: Have you seen Mr. Sadik at the office today?', heard('Have you seen Mr. Saduk at the office today?', 'Have you seen Mr. saddick at the office today?'), { questions: sadik }), [])
  assert.deepEqual(open('W: Have you seen Sadik at the office today?', heard('Have you seen at the office today?')), ['unheard'])
})

test('a name spelled another way does not cover the words beside it', () => {
  const text = 'W: I hope my friend Sadik will come here tomorrow.'
  for (const said of ['probably', 'and Bob', 'fifteen', "won't"]) {
    assert.deepEqual(open(text, heard(`I hope my friend Sadiq ${said} will come here tomorrow.`)), ['unheard'], said)
  }
  assert.deepEqual(open(text, heard('I hope my friend Sadiq will come here tomorrow.', 'I hope my friend Sadiq probably will come here tomorrow.')), [])
})

test('a name a question asks about stays guarded when one engine adds a word; one engine spelling it as written settles nothing', () => {
  const text = 'W: I think Jane went home early.', june = 'I think June went home early.', questions = [{ stem: 'What did Jane do?' }]
  assert.deepEqual(open(text, heard(june, june, [june, 'I think June just went home early.']), { questions }), ['unheard'])
  assert.equal(open(text, heard(june, june, ['I think June just went home early.', text.slice(3)]), { questions }).length, 1)
  const sadiq = 'I think Sadiq went home early.'
  assert.deepEqual(judge('W: I think Sadik went home early.', heard(sadiq, sadiq, [sadiq, 'I think Sadik went home early.'])).map(({ kind }) => kind), ['name'])
})

test('a name the questions print the way it was heard stops, printed as written it stays a reminder; each says what is printed', () => {
  const seen = (text, said, questions, second) => judge(text, heard(said, said, second), { questions }).map(item => [item.kind, item.printed])
  const island = 'W: They were visiting their aunt on Mohegan Island three years ago.', monhegan = island.slice(3).replace('Mohegan', 'Monhegan')
  const asks = (...options) => [{ stem: 'Where did it happen?', options }]
  assert.deepEqual(seen(island, monhegan, asks('On Monhegan Island.', 'In Cumberland.')), [['unheard', '题目印的是 Monhegan，和录音一样']])
  assert.deepEqual(seen('W: Have you seen Sadik at the office?', 'Have you seen Sadiq at the office?', [{ stem: 'What did Sadik do?' }]), [['name', '题目印的是 Sadik，和原文一样']])
  assert.deepEqual(seen(island, monhegan, asks('On Monhegan Island.', 'On Mohegan Island.')), [['unheard', '题目两种写法都印了：Mohegan、Monhegan']])
  assert.deepEqual(seen(island, monhegan, asks('On an island.')), [['name', '题目没印']])
  // One engine with the printed name is enough.
  assert.deepEqual(judge(island, heard(monhegan, island.slice(3)), { questions: asks('On Monhegan Island.') }).map(({ kind }) => kind), ['disputed'])
  assert.deepEqual(judge(island, heard(monhegan, island.slice(3)), { questions: asks('On an island.') }), [])
  const player = 'M: What is hard about being an Indianan basketball player?'
  assert.deepEqual(seen(player, player.slice(3).replace('Indianan', 'Indiana'), [{ stem: 'What do we know about Indiana?' }]), [['unheard', '题目印的是 Indiana，和录音一样']])
  // Common words that start an option are no names, and one printed name says nothing of the one beside it.
  assert.deepEqual(seen('W: Hello, this is City Bank. Can I help you today?', 'Hello, this is Citibank. Can I help you today?', asks('Bank clerk.', 'City guide.')), [['unheard', '题目没印']])
  assert.deepEqual(seen("W: Hello, this is Car's Commercial Cleaning. May I help you?", "Hello, this is Carl's Commercial Cleaning. May I help you?", asks('Car cleaning.', 'Car repair.')), [['unheard', '题目没印（开头有 Car，是不是人名请看题）']])
  assert.deepEqual(seen('W: Professor Brooks, I am Vicky Comore in your class.', 'Professor Brooks, I am Vicki Hillmore in your class.', [{ stem: 'What is Vicky doing?' }]), [['unheard', 'Vicky：题目印的是 Vicky，和原文一样；Comore：题目没印']])
  const [item] = judge(island, heard(monhegan), { questions: asks('On Monhegan Island.') })
  assert.match(describeDifference(item), /（题目印的是 Monhegan，和录音一样：先扣着，列给 Owner 定；他点过头的范围（真题和重庆 2026-01）照题目写）/u)
  for (const options of [['On Mohegan Island.'], ['On an island.']]) assert.doesNotMatch(describeDifference(judge(island, heard(monhegan), { questions: asks(...options) })[0]), /先扣着/u)
  assert.equal(item.key, judge(island, heard(monhegan))[0].key, 'a reason stays with its spot')
  assert.equal('printed' in judge('W: The room was cold.', heard('The room was old.'))[0], false)
})

test('a place found only by its print does not take the reason of the same words further on', () => {
  const line = name => `Well then last week I saw ${name} at the party with friends.`, twice = (one, two) => `${line(one)} Yes really. ${line(two)}`
  const repeated = heard(twice('Sadiq', 'Peter'), twice('Sadik', 'Tom')), sadik = `W: ${twice('Sadik', 'Sadik')}`
  const [{ key }] = judge(sadik, repeated)
  const both = judge(sadik, repeated, { questions: [{ stem: 'What did Sadiq do?' }], reasons: new Map([[key, '听过']]) })
  assert.deepEqual(both.map(item => [item.key, item.kind, isOpen(item)]), [[`${key}-p`, 'disputed', true], [key, 'unheard', false]])
  const other = judge(sadik, repeated, { questions: [{ stem: 'What did Sadiq do?' }], reasons: new Map([[`${key}-p`, '听过']]) })
  assert.deepEqual(other.map(isOpen), [false, true])
  // Twice the same words, twice another key.
  const twiceShown = judge(sadik, heard(twice('Sadiq', 'Sadiq'), twice('Sadik', 'Sadik')), { questions: [{ stem: 'What did Sadiq do?' }] })
  assert.deepEqual(twiceShown.map(item => item.key), [`${key}-p`, `${key}-p-2`])
})

test('only the spelling of a name that sounds the same is held for the Owner', () => {
  const told = (text, said, options, readings = heard(said)) => judge(text, readings, { questions: [{ stem: 'What is it?', options }] }).map(describeDifference).join('')
  const held = /：先扣着，列给 Owner 定；他点过头的范围（真题和重庆 2026-01）照题目写）/u
  assert.match(told('W: Have you seen Sadik at the office?', 'Have you seen Sadiq at the office?', ['About Sadiq.']), held)
  assert.match(told('W: I met with doctor salinger at the office.', 'I met with doctor Zollinger at the office.', ['About Zollinger.']), held)
  assert.match(told('W: I met Sadik Hall at the office.', 'I met Sadiq Hall at the office.', ['About Sadiq.', 'About Sadik.']), /题目两种写法都印了：Sadik、Sadiq：先扣着，列给 Owner 定）/u)
  assert.match(told('W: I saw Marc at the party last night.', 'I saw Mark at the party last night.', ['Mark.', 'Jane.']), /：先看是不是人名，不是就照录音改；是人名就先扣着，列给 Owner 定）/u)
  // Words misheard, and another name altogether: the recording decides.
  for (const [text, said, options] of [
    ['W: Cooking helps me a lot at night.', 'Running helps me a lot at night.', ['Running.', 'Cooking.']],
    ['W: Have you seen Sadik at the office?', 'Have you seen Peter at the office?', ['About Peter.']],
    ['W: Hello, Rose. Is your brother at home?', 'Hello Ruth. Is your brother at home?', ['About Ruth.']],
  ]) { const line = told(text, said, options); assert.ok(line); assert.doesNotMatch(line, /先扣着/u) }
  const reading = 'Reading helps me a lot at night.'
  assert.equal(told(`W: ${reading}`, '', ['Riding.'], heard(reading, 'Riding helps me a lot at night.')), '')
})

test('names that are common words, start a sentence or stand together are each found in the questions', () => {
  const ask = (stem, ...options) => [{ stem, options }]
  const [marc, mark] = ['W: I saw Marc at the party last night.', 'W: I saw Mark at the party last night.']
  const people = ask('Who was there?', 'Mark.', 'Bill.', 'Jane.')
  const plain = text => text.slice(3)
  const four = (text, said, times) => Array.from({ length: 4 }, (_, i) => i < times ? said : plain(text))
  const all = (text, said, questions, times = 4) => { const [a, b, c, d] = four(text, said, times); return judge(text, heard(a, c, [b, d]), { questions }).map(item => [isOpen(item), item.printed]) }
  const likeRecording = name => `题目印的是 ${name}，和录音一样`, maybe = '（是不是人名请看题）'
  for (const [text, said, questions, expected] of [
    [marc, plain(mark), people, [[true, likeRecording('Mark') + maybe]]],
    [mark, plain(marc), people, [[false, `题目印的是 Mark，和原文一样${maybe}`]]],
    ['W: This is Sara Browne speaking from the office.', 'This is Sarah Brown speaking from the office.', ask('What is Miss Brown doing?'), [[true, `Sara：题目没印；Browne：${likeRecording('Brown')}`]]],
    ['W: I think that Mae will come later.', 'I think that May will come later.', ask('What did May do?'), [[true, likeRecording('May')]]],
    ['W: I met Sadik Khan at the office today.', 'I met Sadiq Kahn at the office today.', ask('What did Sadik do?', 'Mr. Kahn.'), [[true, `Sadik：题目印的是 Sadik，和原文一样；Khan：${likeRecording('Kahn')}`]]],
    ['W: I met Sara Smyth at the office today.', 'I met Sarah Smith at the office today.', ask('Where did Smith go?'), [[true, `Sara：题目没印；Smyth：${likeRecording('Smith')}`]]],
    ['W: I met Tsuboi at the office today.', 'I met Tsu Boy at the office today.', ask('Where did Tsu Boy go?'), [[true, likeRecording('Tsu Boy')]]],
    ['W: Have you seen Sadik at the office?', 'Have you seen Sadiq at the office?', ask('SADIQ is probably what?'), [[true, likeRecording('SADIQ')]]],
  ]) assert.deepEqual(all(text, said, questions), expected, text)
  // A common word at the start of a stem or option may be the name.
  const book = 'W: That is Marc’s book on the table.'
  for (const [text, said, questions] of [
    [book, 'That is Mark’s book on the table.', ask('Whose book is it?', 'Mark’s.', 'Bill’s.')],
    ['W: We met at Roze house last night after dinner.', 'We met at Rose’s house last night after dinner.', ask('Where did they meet?', 'Rose’s house.')],
    ['W: I met Roze White at the party last night.', 'I met Rose White at the party last night.', ask('Who was there?', 'Rose White.')],
    [marc, plain(mark), ask('Mark is probably a ____.')],
    [marc, plain(mark), ask('Who was there?', 'Mark and Bill.')],
  ]) assert.deepEqual(all(text, said, questions).map(([stops, note]) => [stops, /^题目印的是 (?:Mark|Rose)，和录音一样（是不是人名请看题）$/u.test(note)]), [[true, true]], JSON.stringify(questions))
  assert.deepEqual(all(mark, plain(marc), ask('Mark is probably a ____.')), [[false, '题目没印（开头有 Mark，是不是人名请看题）']])
  // Half of the readings with the printed name are enough, wherever it stands; one of four is a reminder.
  const half = '题目印的是 Sadiq，和 4 次识别里的 2 次一样'
  const help = 'W: Sadik, can you help me tonight?', stayed = 'W: They stayed on Mohegan Island three years ago.'
  assert.deepEqual(all(help, 'Sadiq, can you help me tonight?', ask('What will Sadiq do?'), 2), [[true, half]])
  assert.deepEqual(all(help, 'Sadiq, can you help me tonight?', ask('What will Sadiq do?'), 1), [[false, '题目印的是 Sadiq，和 4 次识别里的 1 次一样']])
  assert.deepEqual(all(help, 'Sadiq, can you help me tonight?', ask('What will Sadiq do?', 'Call Sadik.'), 1), [[false, '题目两种写法都印了：Sadik、Sadiq']])
  assert.equal(all(stayed, 'They stayed at Monhegan Island three years ago.', ask('Where?', 'On Monhegan Island.'), 2)[0][0], true)
  assert.deepEqual(all('W: My American friend came to see me.', 'My America friend came to see me.', ask('What is America like?'), 1).map(([stops]) => stops), [false])
})

test('a negation the transcript leaves out stops when one engine hears it', () => {
  const text = 'W: I can come to the party tonight.'
  const plain = text.slice(3)
  assert.deepEqual(open(text, heard(plain, "I can't come to the party tonight.")), ['disputed'])
  assert.deepEqual(open(text, heard(plain, "I can't come to the party tonight.", [plain, plain])), [])
  assert.deepEqual(open('W: The train leaves at a quarter to six.', heard('The train leaves at 5:45.')), [])
})

test('an engine that lost one reading altogether is asked about the other', () => {
  const text = 'W: The ticket is fifteen dollars for students.'
  const plain = text.slice(3)
  assert.deepEqual(open(text, heard(plain, 'Question four')), ['mismatch'])
  assert.deepEqual(open(text, heard(plain, 'Question four', [plain, plain])), [])
})

test('words both engines hear must be written, words one engine adds need nothing', () => {
  const text = 'W: We can leave after lunch tomorrow.'
  assert.deepEqual(open(text, heard('We can probably leave after lunch tomorrow.')), ['extra'])
  assert.deepEqual(open(text, heard('We can probably leave after lunch tomorrow.', 'We can leave after lunch tomorrow.')), [])
})

test('spelling, number form, contractions, joined words and labels are not differences', () => {
  for (const [text, spoken] of [
    ['M: I am going to visit my favourite neighbour on July 2.', "I'm gonna visit my favorite neighbor on July second."],
    ['W: It’s $3.50, and the cell phone costs 20% less.', 'It is three dollars and fifty cents and the cellphone costs twenty percent less.'],
    ['M: It is three pounds and fifty pence, for a hundred and twenty pages.', "It's £3.50 for 120 pages."],
    ['W: Well, um, you want to organise it at 7:30.', 'Well, you wanna organize it at seven thirty.'],
    ['M: It was built in 1985 and has a hundred and twenty rooms.', 'It was built in nineteen eighty-five and has 120 rooms.'],
    ['M: It costs €650, and I leave at 6.20 p.m. for the station.', 'It costs six hundred and fifty euros, and I leave at six twenty p m for the station.'],
    ['W: It usually costs twenty to fifty dollars but I paid twenty-five.', 'It usually costs $20 to $50 but I paid $25.'],
    ['M: She earns $30,000 and gets up at 7:40 every day.', 'She earns $30 ,000 and gets up at 7 .40 every day.'],
    ['M: It was his fiftieth birthday, and Suzy had made a cake.', 'It was his 50th birthday, and susie had made a cake.'],
    ['W: Come to Room 305 at a quarter to eight, not ten o’clock.', 'Come to room three oh five at 7:45, not 10.'],
  ]) assert.deepEqual(open(text, heard(spoken)), [], text)
  for (const [text, spoken] of [
    ['M: It was built in 1985 for the old king.', 'It was built in nineteen ninety-five for the old king.'],
    ['M: The two of them paid twenty dollars for it.', 'The two of them paid twenty pounds for it.'],
    ['W: Come and see me at a quarter past eight.', 'Come and see me at 7:45.'],
  ]) assert.deepEqual(open(text, heard(spoken)), ['unheard'], text)
})

test('a name written another way is a reminder; a recording of something else cannot be reasoned away', () => {
  const found = judge('W: Have you seen Sadik at the office today?', heard('Have you seen Sadiq at the office today?'))
  assert.deepEqual(found.map(({ kind }) => kind), ['name'])
  assert.deepEqual(open('M: Hello, Sara. Is Ashley Louis with Tom Hodgkinson?', heard('Hello Sarah. Is Ashley Lewis with Tom Hokinson?')), [])
  assert.deepEqual(open('M: Hello, Rose. Is your brother at home?', heard('Hello Ruth. Is your brother at home?')), ['unheard'])
  assert.deepEqual(open('M: You need to put these away. Where are they now?', heard("You'll need to put these away. When are they now?")), ['unheard', 'unheard'])
  const text = 'W: Have you seen my brother at the office today?'
  const readings = heard('Next we turn to volcanoes which cover much of this large island.')
  const [mismatch] = judge(text, readings)
  assert.equal(mismatch.kind, 'mismatch')
  assert.deepEqual(open(text, readings, { reasons: new Map([[mismatch.key, '听过']]) }), ['mismatch'])
  assert.deepEqual(open(text, readings.slice(0, 1)), ['mismatch'], 'one engine is not a check')
})

test('a reason settles one spot and stays with it when a second reading is heard', () => {
  const text = 'W: The soup is hot and the soup is good for you.'
  const spoken = 'The soap is hot and the soup is good for you.'
  const [item, ...others] = judge(text, heard(spoken))
  assert.deepEqual([item.kind, others.length], ['unheard', 0])
  const reasons = new Map([[item.key, '听过三遍，是 soup']])
  assert.deepEqual(open(text, heard(spoken, spoken, [spoken, spoken]), { reasons }), [])
  assert.deepEqual(open('W: The soup is hot and the soup is bad for you.', heard(spoken), { reasons }), ['unheard'])
})

// ---- the gate

const REVISION = 'revision-1'
function paper(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'recording-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const name of ['materialization/listening-audio', 'signals']) mkdirSync(path.join(dir, name), { recursive: true })
  const put = (name, value) => writeFileSync(path.join(dir, name), typeof value === 'string' ? value : JSON.stringify(value))
  const lines = { a: 'We can leave after lunch tomorrow.', b: 'The train was late again this morning.' }
  const materialization = { paperId: 'paper-x', listening: { questions: [], transcript: Object.entries(lines).map(([segmentId, line], i) =>
    ({ segmentId, questionNumbers: [i + 1], text: `W: ${line}`, instruction: '读一遍', source: { documentId: 'recording-transcript' } })) } }
  const runs = Object.values(lines).flatMap((line, i) => line.split(' ').map((text, k) => ({ text, start: i * 60 + 5 + k * 0.4, end: i * 60 + 5.3 + k * 0.4 })))
  put('window.json', { startSeconds: 0, endSeconds: 120, result: { segments: [{ text: '', start: 0, end: 120, runs }] } })
  const review = { evidence: [{ path: 'window.json', kind: 'asr_window', settings: { engine: 'Parakeet TDT' } }], groups: Object.keys(lines).map((segmentId, i) => ({ segmentId, questionNumbers: [i + 1], decision: 'usable', playback: { startSeconds: i * 60, endSeconds: i * 60 + 50 } })) }
  put('materialization/listening-audio/playback.mp3', 'audio')
  put('listening-review-v1.json', review)
  const record = () => ({ schemaVersion: RECORDING_CHECK_SCHEMA, paperId: 'paper-x', audioSha256: sha256('audio'), segments: materialization.listening.transcript.map((group, i) => {
    const readings = heard(Object.values(lines)[i])
    return { segmentId: group.segmentId, transcriptSha256: transcriptSha256(group), cut: playbackCuts(review).get(group.segmentId), readings, voices: [], differences: judgeSegment(group, { readings, voices: [] }, new Set()) }
  }) })
  const writeRecord = (change = value => value) => put(LISTENING_RECORDING_CHECK_FILE, change(record()))
  const codes = base => recordingCheckIssues(dir, materialization, { base }).map(({ code, segmentId }) => `${code} ${segmentId}`)
  return { dir, put, materialization, review, record, writeRecord, codes }
}

test('a new paper needs a record of this recording, this transcript and these cuts', t => {
  const { put, materialization, review, writeRecord, codes } = paper(t)
  assert.deepEqual(codes(), ['MISSING null'])
  writeRecord()
  assert.deepEqual(codes(), [])
  const [a] = materialization.listening.transcript
  const text = a.text
  a.text = 'W: We can leave before lunch tomorrow.'
  assert.deepEqual(codes(), ['TEXT_CHANGED a'])
  // Compared again, the deliberate change is what stops it.
  writeRecord()
  assert.deepEqual(codes(), ['NO_REASON a'])
  // Emptying the list of differences does not get past the stored readings.
  writeRecord(record => ({ ...record, segments: record.segments.map(segment => ({ ...segment, differences: [] })) }))
  assert.deepEqual(codes(), ['NO_REASON a'])
  writeRecord(record => { record.segments[0].differences[0].reason = '听过，是 before'; return record })
  assert.deepEqual(codes(), [])
  a.text = text
  writeRecord()
  review.groups[1].playback.startSeconds = 61
  put('listening-review-v1.json', review)
  assert.deepEqual(codes(), ['CUT_CHANGED b'])
  put('materialization/listening-audio/playback.mp3', 'other audio')
  assert.deepEqual(codes(), ['AUDIO_CHANGED null'])
  writeRecord(record => ({ ...record, segments: record.segments.slice(0, 1) }))
  put('materialization/listening-audio/playback.mp3', 'audio')
  assert.deepEqual(codes(), ['MISSING b'])
})

test('a sentence nobody found in the recording stops the paper until its reason is written (BUB-700)', t => {
  const { dir, put, materialization, record } = paper(t)
  const [a] = materialization.listening.transcript
  a.text = 'W: We can leave after lunch tomorrow. Right.'
  const said = 'We can leave after lunch tomorrow.'.split(' ').map((text, i) => ({ text, start: 5 + i * 0.4, end: 5.3 + i * 0.4 }))
  const hear = runs => put('window.json', { startSeconds: 0, endSeconds: 110, result: { segments: [{ text: '', start: 0, end: 110, runs }] } })
  const stored = record()
  const readings = heard('We can leave after lunch tomorrow. Right.')
  Object.assign(stored.segments[0], { readings, differences: [] })
  const issues = () => { put(LISTENING_RECORDING_CHECK_FILE, stored); return recordingCheckIssues(dir, materialization).filter(({ segmentId }) => segmentId === 'a') }
  hear([...said, { text: 'Right.', start: 9, end: 9.4 }])
  assert.deepEqual(issues(), [])
  hear(said)
  const [{ code, message }, ...others] = issues()
  assert.deepEqual([code, others.length], ['NO_REASON', 0])
  assert.match(message, /逐句时间找不到：「Right\.」第1遍/u)
  const [item] = untimedSentences(dir, materialization, ['a']).get('a')
  stored.segments[0].differences = [{ ...item, reason: '听过，说得很轻' }]
  assert.deepEqual(issues(), [])
  // A time taken from the other reading that falls on silence was measured with the recording at hand, and stays open.
  hear([...said, { text: 'Right.', start: 9, end: 9.4 }])
  stored.segments[0].differences = [item]
  assert.deepEqual(issues().map(entry => entry.code), ['NO_REASON'])
})

test('a material without any sentence times is one difference with its cause (BUB-700)', t => {
  const { put, materialization, writeRecord, codes, dir } = paper(t)
  materialization.listening.transcript[0].instruction = '读两遍'
  writeRecord()
  assert.deepEqual(codes(), ['NO_REASON a'])
  const [item, ...others] = untimedSentences(dir, materialization, ['a']).get('a')
  assert.equal(others.length, 0)
  assert.match(describeDifference(item), /整段没有逐句时间（pass boundaries unavailable）/u)
  writeRecord(record => { record.segments[0].differences.push({ ...item, reason: '只读了一遍' }); return record })
  assert.deepEqual(codes(), [])
  put('window.json', { startSeconds: 0, endSeconds: 120, result: { segments: [] } })
  assert.equal(untimedSentences(dir, materialization, ['b']).get('b').length, 1)
})

test('a repair answers for the sentence times of what it changed, and of what already carries a verdict (BUB-700)', t => {
  const { dir, put, materialization, review, record, codes } = paper(t)
  const [a, b] = materialization.listening.transcript
  b.text = 'W: The train was late again this morning. Right.'
  const base = { revision: { id: REVISION, manifest: { files: [] } } }
  put(LISTENING_BASE_FILE, listeningBase(materialization, review, REVISION))
  a.text = 'W: We can leave after lunch tomorrow!'
  const stored = record()
  stored.segments[1].readings = heard('The train was late again this morning. Right.')
  stored.segments[1].differences = []
  put(LISTENING_RECORDING_CHECK_FILE, stored)
  assert.deepEqual(codes(base), [], 'nobody touched b, and its old record says nothing of times')
  // The refresh that writes the record asks the same question, however often it runs.
  assert.deepEqual(timedSegments(requiredGroups(dir, materialization, base), stored), ['a'])
  const judged = structuredClone(stored)
  judged.segments[1].differences = untimedSentences(dir, materialization, ['b']).get('b')
  assert.deepEqual(timedSegments(requiredGroups(dir, materialization, base), judged), ['a', 'b'])
  assert.deepEqual(codes(), ['NO_REASON b'], 'a new paper answers for all')
  b.text = 'W: The train was late again this morning! Right.'
  stored.segments[1].transcriptSha256 = transcriptSha256(b)
  put(LISTENING_RECORDING_CHECK_FILE, stored)
  assert.deepEqual(codes(base), ['NO_REASON b'])
})

test('silence is what stays under -45 dB (BUB-700)', async () => {
  const { silenceIn } = await import('./listening-recording-check.mjs')
  const { LISTENING_SPEAKERS: { sampleRate } } = await import('./lib-listening-speakers.mjs')
  const quiet = silenceIn(() => Float32Array.from({ length: sampleRate * 3 }, (_, i) => Math.sin(i) * (i > sampleRate && i < sampleRate * 1.3 ? 0.1 : 0.001)))
  assert.deepEqual([quiet({ startSeconds: 0, endSeconds: 0.9 }), quiet({ startSeconds: 0.5, endSeconds: 2 })], [true, false])
})

test('a new paper never goes out with a printed transcript, checked or not', t => {
  const { materialization, writeRecord, codes } = paper(t)
  writeRecord()
  materialization.listening.transcript[1].source.documentId = 'unofficial-listening'
  assert.deepEqual(codes(), ['NOT_FROM_RECORDING null'])
})

test('a repair owes a check for the listening it changed, and nothing for the rest', t => {
  const { dir, put, materialization, review, writeRecord, codes } = paper(t)
  const [a] = materialization.listening.transcript
  a.source.documentId = 'unofficial-listening'
  const base = { revision: { id: REVISION, manifest: { files: [] } } }
  put(LISTENING_BASE_FILE, listeningBase(materialization, review, REVISION))
  assert.deepEqual(codes(base), [])
  const text = a.text
  a.text = 'W: We can leave before lunch tomorrow.'
  assert.deepEqual(codes(base), ['MISSING null'])
  a.text = text
  review.groups[1].playback.endSeconds = 111
  put('listening-review-v1.json', review)
  assert.deepEqual(recordingCheckIssues(dir, materialization, { base }).map(({ message }) => message), ['听力原文没有对过录音：b'])
  // A record it brings along has to hold in full.
  writeRecord()
  assert.deepEqual(codes(base), [])
  a.text = 'W: We can leave before lunch tomorrow.'
  assert.deepEqual(codes(base), ['TEXT_CHANGED a'])
  // Another recording under the same transcript puts every material in question.
  a.text = text
  writeRecord()
  const sealed = { revision: { id: REVISION, manifest: { files: [{ path: 'materialization/listening-audio/playback.mp3', sha256: sha256('audio') }, { path: LISTENING_RECORDING_CHECK_FILE, sha256: sha256(readFileSync(path.join(dir, LISTENING_RECORDING_CHECK_FILE))) }] } } }
  put(LISTENING_BASE_FILE, listeningBase(materialization, review, REVISION))
  assert.deepEqual(codes(sealed), [])
  put('materialization/listening-audio/playback.mp3', 'other audio')
  assert.deepEqual(codes(sealed), ['AUDIO_CHANGED null'])
  put('materialization/listening-audio/playback.mp3', 'audio')
  // The note of another revision proves nothing.
  a.text = text
  put(LISTENING_BASE_FILE, listeningBase(materialization, review, 'revision-0'))
  rmSync(path.join(dir, LISTENING_RECORDING_CHECK_FILE))
  assert.deepEqual(codes(base), ['MISSING null'])
})

test('a kept clip that stops short of the wanted cut is not reused', () => {
  const range = { startSeconds: 10, endSeconds: 40 }
  assert.equal(holds({ startSeconds: 9, endSeconds: 41 }, range), true)
  assert.equal(holds({ startSeconds: 10, endSeconds: 39 }, range), false)
  assert.equal(holds({ startSeconds: 11, endSeconds: 40 }, range), false)
})

test('a paper without listening owes nothing', t => {
  assert.deepEqual(recordingCheckIssues(paper(t).dir, { paperId: 'paper-x' }), [])
})
