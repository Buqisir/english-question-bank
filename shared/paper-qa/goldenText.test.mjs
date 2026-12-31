import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  checkBrackets, checkGoldenText, checkNearNames, checkParagraphSplits, checkQuoteDirection, checkSevenChoiceFill, checkStrayQuestionNumbers,
} from './goldenText.mjs'

const ids = (findings) => findings.map((finding) => finding.ruleId)

// Positive cases are excerpts the 2026-12-08 online walk-through found on soft-published papers.
test('straight quotes and apostrophes fail; curly ones pass', () => {
  assert.deepEqual(ids(checkGoldenText('He said, "Go home."')), ['T1.straight-double-quote', 'T1.straight-double-quote'])
  assert.deepEqual(ids(checkGoldenText("the students' folks' car isn't")),
    ['T1.straight-apostrophe', 'T1.straight-apostrophe', 'T1.straight-apostrophe'])
  assert.deepEqual(checkGoldenText('He said, “Go home.” The students’ car isn’t here.'), [])
})

test('hyphen, double hyphen and em dash used as a dash fail; compounds and ranges pass', () => {
  assert.deepEqual(ids(checkGoldenText('It was late - too late.')), ['T2.hyphen-as-dash'])
  assert.deepEqual(ids(checkGoldenText('It was late--too late.')), ['T2.hyphen-as-dash'])
  assert.deepEqual(ids(checkGoldenText('book lovers— just like you')), ['T2.em-dash-in-english'])
  assert.deepEqual(ids(checkGoldenText('book lovers–just like you')), ['T2.en-dash-spacing'])
  assert.deepEqual(checkGoldenText('A well-known writer, 1990-2000, pages 3 - 5, book lovers – just like you.'), [])
  assert.deepEqual(checkGoldenText('中文注释——破折号不查'), [])
})

test('BUB-597: a dash printed as a joined or half-spaced hyphen is reported; real compounds pass', () => {
  for (const text of ['This is real rain-your umbrella may protect you', 'fur-unless you understand', 'The town-the capital',
    'I won’t read it this weekend-I’ll bring it', 'normal-and in some areas', 'moved to London-a city he loved', 'He moved to New York-a city he loved', 'nano-and microplastic', '10-to 12-year-olds',
    'for one-to three-year-olds', 'a stall (摊位)-- and hit a tree']) {
    assert.deepEqual(ids(checkGoldenText(text)), ['T2.hyphen-joined-dash'], text)
  }
  for (const text of ['The little boy -his name', 'the “bear capital”-the town', 'Figure It Out!-Playing with Math', 'you help?- Emma',
    'their wild ancestors-wolves', 'critical functions-like turn signals', 'links the-sea and health', 'Change an-Attitude', 'purposeful-or at least',
    'I will call this weekend -I’ll bring it', 'one thing -a friend', 'it was late-I was tired', 'in 2020 -the year', 'home, -he said', 'he left -“Go home” she said', 'Walk 1- The Natural World']) {
    const found = checkGoldenText(text)
    assert.deepEqual(found.map(({ ruleId, level }) => [ruleId, level]), [['T2.hyphen-joined-dash-suspect', 'candidate']], text)
  }
  for (const text of ['a self- fulfilling prophecy', 'tug-of- war', 'a win- win deal', 'a T- shirt', 'use words- not fists', 'a 5- year-old boy', 'a 30- minute walk']) {
    assert.deepEqual(ids(checkGoldenText(text)), ['T3.space-after-hyphen'], text)
  }
  for (const text of ['high- and low-skill users', '16- to 21-year-olds', 'one- or two-word answers', 'wind- and storm-resistant',
    'state-of-the-art hands-on work', 'decades-long, values-driven, points-based', 'passers-by and runners-up', 'an either-or choice', 'a what-if story',
    'a human-like, sought-after must-have', 'a straight-A student', 'words ending -o are nouns', 'D.C.-area writers', 'a jack-o’-lantern',
    'a rent-a-car desk', 'a “win-win”-style deal', 'Barcelona-Real Madrid', 'the Myers-Briggs test', 'a glow-in-the-dark toy',
    'visit www.a.org/the-sea', 'thank-you notes', 'a know-it-all', 'the self-\nfulfilling prophecy',
    'We-we should go', 'I- I don’t know', 'first- then second-year pupils', 'long- rather than short-term', 'two- by four-inch boards',
    'a B- average', 'nouns, an -a ending', 'all words ending -ing', 'why-not', 'a forget-\nme-not']) {
    assert.deepEqual(ids(checkGoldenText(text)).filter((id) => /hyphen/u.test(id)), [], text)
  }
})

test('missing space after English punctuation fails; abbreviations and decimals pass', () => {
  assert.deepEqual(ids(checkGoldenText('visualize,sketch and plan')), ['T3.no-space-after-punctuation'])
  assert.deepEqual(ids(checkGoldenText('thesaurus (同义词词典).I use it')), ['T3.no-space-after-punctuation'])
  assert.deepEqual(ids(checkGoldenText('it ended.Then we left')), ['T3.no-space-after-punctuation'])
  assert.deepEqual(checkGoldenText('e.g. Paris, i.e. France, at 9 a.m. The U.S. team scored 3.5 points. Mr. Smith left.'), [])
})

test('web and email addresses keep their punctuation; what stands next to them is still checked', () => {
  for (const text of ['Author’s website: www.StephenJonThompson.com', 'see https://www.youtube.com/watch?v=abc;t=9 now', 'write to Tom.Smith@mail.example.org today',
    'at www.a.org/my%20page/The.Book here', 'go to abc.Example.co.uk']) assert.deepEqual(ids(checkGoldenText(text)), [], text)
  for (const text of ['see www.abc.com.Then we left', 'visit www.a.com,which is free', 'at www.a.com/list,which is free', 'Is it www.a.com?Yes', 'We used the.Combine it']) {
    assert.deepEqual(ids(checkGoldenText(text)), ['T3.no-space-after-punctuation'], text)
  }
})

test('spaces inside numbers', () => {
  assert.deepEqual(ids(checkGoldenText('It costs £9. 15 now.')), ['T3.space-inside-currency'])
  assert.deepEqual(ids(checkGoldenText('about 800, 000 people')), ['T3.space-inside-thousands'])
  assert.deepEqual(checkGoldenText('In 2019, 30 people and 800,000 more came.'), [])
})

test('spaced thousands are certain; what may be two numbers is a reminder', () => {
  const level = (text) => checkGoldenText(text).filter((f) => f.ruleId === 'T3.space-inside-thousands').map((f) => f.level)
  for (const text of ['over 3, 250 tonnes', 'more than 4, 700 kilometers', 'the last 1, 400 years', 'It costs $2, 500.', 'some time after 10, 000 BC', 'about 3, 000 to 4, 000 steps', 'It cost 1, 000, 000 yuan.']) {
    assert.ok(level(text).length && level(text).every((one) => one === 'fail'), text)
  }
  for (const text of ['On May 12, 300 people came.', 'see pages 101, 102 and 103', 'at 7, 200 people', 'at about 7, 200 people', 'on page 12, 345 people', 'aged 12, 150 cm tall', 'Room 12, 300 Main Street',
    'Class 3, 456 students', 'a 2, 500-acre reserve']) assert.ok(level(text).every((one) => one === 'candidate'), text)
})

test('BUB-679: spaces and stops misplaced around quotes, brackets and addresses', () => {
  for (const [text, id] of [
    ['a smile on his face.“We made it,” he said.', 'T3.no-space-before-opening-quote'], ['she said,“that is new.”', 'T3.no-space-before-opening-quote'],
    ['He cried “Sold. ”', 'T3.space-inside-quotes'], ['“ Actually, no.”', 'T3.space-inside-quotes'],
    ['The Song Dynasty(960—1279) saw it', 'T3.no-space-before-bracket'], ['a large language model(LLM), is', 'T3.no-space-before-bracket'],
    ['Volunteer. gov is a site', 'T3.space-inside-address'], ['write to sasha@nps. gov', 'T3.space-inside-address'], ['join at zoom. us/j/123', 'T3.space-inside-address'],
    ['at 5 a.m.. Highway 101 is', 'T3.doubled-stop'], ['finish secondary school, so..', 'T3.doubled-stop'],
    ['“I’m stunned,” She said.', 'T7.capital-after-quoted-comma'], ['the lamps were falling down, It was real', 'T7.capital-after-comma'],
  ]) assert.deepEqual(ids(checkGoldenText(text)), [id], text)
  for (const text of ['He said, “Yes.” “No,” she said.', 'in no time.(16)', 'the actor(s) were model(l)ing for child(ren)', 'were(are)', 'the grass is green (always)', 'visit www.a.gov now',
    'at 5 p.m. he left', 'in Elkhead, Colo. to teach', 'objects, etc. to help', 'Really... then he left', 'But . . . it was', 'the U. S., where', 'for 1,000 people',
    'Mr. and Mrs. Smith', 'I like it. eBay is big.', '“Coach?” He studied me.', 'Finally, He Jing won.', 'at 9 a.m., we met', '“Oh,” He Jing said.']) {
    assert.deepEqual(ids(checkGoldenText(text)), [], text)
  }
})

test('BUB-679: uneven ampersands, and a full stop before says or said', () => {
  for (const [text, id] of [
    ['Stop, Breathe& Think Kids', 'T3.uneven-ampersand'], ['Bike Rental &Guided Tours', 'T3.uneven-ampersand'],
    ['“It’s them or us.” says Michael Massimi.', 'T7.stop-before-said'], ['“That kid would not have lived.” said the chief.', 'T7.stop-before-said'],
    ['“It is almost like art.” Yuan said.', 'T7.stop-before-name-said'], ['“It will hatch soon.” She said gently.', 'T7.stop-before-name-said'],
    ['“We cannot be causing drought.” Dr. Krauss says.', 'T7.stop-before-name-said'],
  ]) assert.deepEqual(ids(checkGoldenText(text)), [id], text)
  for (const text of ['Blues & Soul', 'R&B and Q&A', '“Yes,” says Michael.', '“It’s about hope.” Gloria said that even now it helps.', '“It can occur.” Dalton added, “When we meet, we talk.”',
    'He said it was a “joke.” Then he left.', '“Is it?” said Tom.']) assert.deepEqual(ids(checkGoldenText(text)), [], text)
})

test('BUB-679: split possessives, joined years and a quote without its stop', () => {
  for (const [text, id] of [
    ["a woman in her 50' s struggling", 'T3.apostrophe-gap'], ['the West Indies in 1901,19-year-old Bob', 'T3.year-comma-join'],
    ['“I will challenge the Hero’s Route” It was a demanding walk', 'T7.missing-stop-after-quote'],
  ]) assert.deepEqual(ids(checkGoldenText(text)), [id], text)
  for (const text of ['the 1950’s style', 'the boys’ shoes', 'in 1901, 19-year-old Bob',
    'He read “The Raven” when he was ten.']) assert.deepEqual(ids(checkGoldenText(text)), [], text)
})

test('a quote mark facing the wrong way is a reminder', () => {
  for (const text of ['the expense of the” speaking. “It is', 'spoken longer. “On the other hand', 'said. Climate change can be solved.”', 'He said, “Turn! “Robert is best.”']) {
    assert.equal(checkQuoteDirection(text).length, text.startsWith('spoken') ? 0 : 1, text)
  }
  for (const text of ['“Yes,” he said. “No.”', 'His piece, 4’33”, is silent', '“A first paragraph of a long quote', 'He said, "no”']) assert.deepEqual(checkQuoteDirection(text), [], text)
})

test('Chinese gloss brackets follow the golden form only on rendered text', () => {
  assert.deepEqual(ids(checkGoldenText('an insignia(徽章) on it')), ['T4.gloss-bracket-spacing'])
  assert.deepEqual(ids(checkGoldenText('an insignia (徽章)on it')), ['T4.gloss-bracket-spacing'])
  assert.deepEqual(ids(checkGoldenText('invasive（侵入的）plants')), ['T4.full-width-gloss-bracket'])
  assert.deepEqual(checkGoldenText('invasive（侵入的） plants', { rendered: false }), [])
  assert.deepEqual(checkGoldenText('an insignia (徽章) on it'), [])
})

test('character hygiene', () => {
  assert.deepEqual(ids(checkGoldenText('Yes，he did')), ['T6.chinese-punctuation-in-english'])
  assert.deepEqual(ids(checkGoldenText('a\u200bword')), ['T6.invisible-character'])
  assert.deepEqual(ids(checkGoldenText('ﬁnal')), ['T6.ligature'])
  assert.deepEqual(ids(checkGoldenText('p\u0430per')), ['T6.mixed-script-word'])
  assert.deepEqual(ids(checkGoldenText('I saw the the dog')), ['T7.doubled-word'])
  assert.deepEqual(checkGoldenText('He said that that was fine. They had had enough.'), [])
  assert.deepEqual(ids(checkGoldenText('“Come in, he said.')), ['T7.unbalanced-quotes'])
  assert.deepEqual(checkGoldenText('（换乘，转车）'), [])
})

test('paragraph split candidates', () => {
  const found = checkParagraphSplits(['Some students were able', 'to pick their own books.', 'New paragraph here.'])
  assert.deepEqual(found.map((f) => f.paragraphIndex), [0])
  assert.deepEqual(checkParagraphSplits(['We are book lovers—', 'just like you.']).map((f) => f.paragraphIndex), [0])
  assert.deepEqual(checkParagraphSplits(['It ended well.', 'then a lowercase start after a stop is fine', '“Quote,” she said.']), [])
  for (const whole of [['Cathays Place, Cardiff CF10 3LN', 'www.newtheatrecardiff.co.uk'], ['HOTEL GOODBYES', 'by Stephen Jon Thompson'],
    ['Four bottles for one jacket. ____', 'rPET is not a perfect solution.'], ['—DAY 1—', '8AM-12PM – Introduction'], ['Recommended Visit 2-3 hours —', 'Highlights']]) {
    assert.deepEqual(checkParagraphSplits(whole), [], whole.join(' / '))
  }
  assert.equal(checkParagraphSplits(['It was a short story written', 'by Stephen Ball last year.']).length, 1)
})

test('a paragraph cut inside a bracket or a Chinese sentence is a split', () => {
  const cut = (...pair) => checkParagraphSplits(pair).length
  assert.equal(cut('before returning to the regional capital to refuel and restock（补', '给）. Then it starts all over again.'), 1)
  assert.equal(cut('an allergen (the substance causing the', 'Reaction). What has happened is'), 1)
  assert.equal(cut('假定你是李华，你校英语报最近开设了“A Letter to the Principal (校长)”栏目，助力缓解', '高中学生心理压力。请你向该栏目投稿，内容包括：'), 1)
  assert.equal(cut('你想邀请外教Mr. Smith参加你们班的集体活动跳长绳(long rope jumping)，请你在今天放学以前', '请你写一封邮件给他，内容包括：'), 1)
  for (const whole of [['请你给英国朋友Chris写一封邮件，和他分享你们班在公园上美术课的这次经历，', '内容包括：'], ['3. 活动反响', '注意：'],
    ['参考词汇：科技馆(Science and Technology Museum)以及学校附近的其他公共场馆和展览', '注意：'],
    ['文中共有10处语言错误，每句中最多有两处。每处错误仅涉及一个单词的增加、删除或修改', '增加：在缺词处加一个漏字符号'],
    ['假定你是李华，你校将举办英语戏剧节，请你给外教写一封邮件邀请他参加，并说明具体安排', '活动的时间和地点：周五下午'],
    ['Things to bring (for the whole class', '1) a pen'], ['Things to bring (for the whole class', 'A) a pen'],
    ['See the list (below.', 'Next (in June) we meet.']]) assert.equal(cut(...whole), 0, whole.join(' / '))
})

test('stray question numbers in running text', () => {
  const text = 'Paragraph 1:\n47. Read the passage below and continue it.'
  assert.equal(checkStrayQuestionNumbers(text, { questionNumbers: [46, 47], prose: true })[0].level, 'fail')
  assert.deepEqual(checkStrayQuestionNumbers('In 1990, 47 students came.', { questionNumbers: [47] }), [])
})

test('seven-choice fill keeps exactly one sentence stop', () => {
  assert.equal(checkSevenChoiceFill({ before: 'We met. ', after: '. Then we left.', answer: 'It was fun.' })[0].ruleId,
    'S4.seven-double-terminal')
  assert.equal(checkSevenChoiceFill({ before: 'We met. ', after: ' Then we left.', answer: 'It was fun' })[0].ruleId,
    'S4.seven-missing-terminal')
  assert.deepEqual(checkSevenChoiceFill({ before: 'We met. ', after: ' Then we left.', answer: 'It was fun.' }), [])
  assert.deepEqual(checkSevenChoiceFill({ before: 'We met because ', after: '. Then we left.', answer: 'it was fun' }), [])
})

test('calibration false positives from the four walked papers stay quiet', () => {
  // Curly quotes next to English words, UI chrome in Chinese, table tabs.
  assert.deepEqual(checkGoldenText('the word “charts” in paragraph 2?'), [])
  assert.deepEqual(checkGoldenText('Screen （在新标签页打开） 下载 PDF'), [])
  assert.deepEqual(checkGoldenText('Date\tTime\tMeeting Location'), [])
})

test('misses reported by the walk-through on 2026-12-08 are caught', () => {
  const cases = {
    'art lovers—\njust like you': 'T2.em-dash-in-english',
    'At 8 : 30 we met.': 'T3.time-colon-spacing',
    'About 75%of us came.': 'T3.no-space-after-percent',
    '●Stay positive.': 'T3.bullet-spacing',
    'into the 47 .': 'T3.space-before-punctuation',
    'the popcorn (爆米花）, then': 'T4.mixed-gloss-brackets',
    '第一部分听力（共两节）': 'T5.section-heading-spacing',
  }
  for (const [text, ruleId] of Object.entries(cases)) assert.ok(ids(checkGoldenText(text)).includes(ruleId), text)
  assert.deepEqual(ids(checkGoldenText('第一节 （共 5 小题；每小题 1.5 分，满分 7.5 分）')), [])
  assert.deepEqual(ids(checkGoldenText('第一节（共5小题）')).sort(),
    ['T5.section-heading-number-spacing', 'T5.section-heading-spacing'])
  assert.deepEqual(checkGoldenText('● Stay positive. At 8:30, 75% of us came. A. 9 : 1'), [])
  assert.deepEqual(checkGoldenText('I understand. But . . . it lacks something. “Well . . .” he said.'), [], 'a spaced ellipsis')
})

test('stray numbers in a whole page only count before Chinese unless the field is prose', () => {
  assert.deepEqual(checkStrayQuestionNumbers('1. What is Kate doing?', { questionNumbers: [1] }), [])
  assert.equal(checkStrayQuestionNumbers('47. 阅读下面短文', { questionNumbers: [47] })[0].level, 'fail')
  assert.equal(checkStrayQuestionNumbers('47. Read the passage', { questionNumbers: [47], prose: true })[0].level, 'fail')
})

test('a numbered Chinese list is not a stray question number', () => {
  const page = '内容包括：\n1. 展览时间、地点；\n2. 观展感受；\n3. 推荐观展。\n第二节读后续写（满分25分）\n47. 阅读下面短文'
  const found = checkStrayQuestionNumbers(page)
  assert.deepEqual(found.map((finding) => [finding.excerpt.includes('47.'), finding.level]), [[true, 'fail']])
})

test('option label spacing', () => {
  assert.deepEqual(ids(checkGoldenText('A.Students’ choices')), ['T3.option-label-spacing'])
  assert.deepEqual(checkGoldenText('A. Students’ choices    B. Teachers’ views'), [])
})

test('2023 four provinces: a doubled place name and a quote split with its paragraph are not reported', async () => {
  const { checkGoldenText: check, unbalancedQuotesByParagraph } = await import('./goldenText.mjs')
  assert.deepEqual(check('They moved to Walla Walla in 1990.').filter((f) => f.ruleId === 'T7.doubled-word'), [])
  assert.equal(check('I saw the the dog.').filter((f) => f.ruleId === 'T7.doubled-word').length, 1)
  const paragraphs = ['He said, “Within 10 years, the towns where', 'they are will change.” Others agreed.', 'A “lonely quote.']
  assert.deepEqual(unbalancedQuotesByParagraph(paragraphs).map((f) => f.paragraphIndex), [2])
})

test('a hyphen before a may be a name after one short capitalized syllable, and a dash after any other word', () => {
  const rules = (text) => checkGoldenText(text).map((f) => f.ruleId)
  assert.deepEqual(rules('and Ji-a Kim said so'), ['T2.hyphen-joined-dash-suspect'])
  for (const text of ['In London-a city he loved', 'He met Tom Smith-a teacher', 'He lived in New York-a city he loved']) {
    assert.deepEqual(rules(text), ['T2.hyphen-joined-dash'], text)
  }
})

test('a word glued to a closing quote or a plural possessive is a reminder; contractions are not', () => {
  const hits = text => checkGoldenText(text).filter(({ ruleId }) => ruleId === 'T3.no-space-after-closing-quote').map(({ level }) => level)
  for (const text of ['enrich our readers’understanding of it', '“Yes”she said', '“Go on.”The man left']) assert.deepStrictEqual(hits(text), ['candidate'], text)
  for (const text of ['readers’ understanding', 'they’ve said we’re late, o’clock, y’all, Hawai’ian, Tian’anmen Square, Qur’anic, Tai’erzhuang, mo’opuna', '“Yes” she said', 'the ‘90s and rock ’n’ roll', 'Li’s book, O’Neill’s']) assert.deepStrictEqual(hits(text), [], text)
})

test('spaces beside a sign: hours of opening, money, percent and slash', () => {
  const cases = {
    'Open 8: 10-16: 00.': ['T3.time-colon-spacing', 'T3.time-colon-spacing'],
    'Open 9 : 30 – 11:00.': ['T3.time-colon-spacing'],
    'Open 9:30-16: 00.': ['T3.time-colon-spacing'],
    'It costs $ 300 a month.': ['T3.space-after-currency'],
    'It was 20 % off.': ['T3.space-before-percent'],
    'I aided his/ her work.': ['T3.uneven-slash'],
    'I aided his /her work.': ['T3.uneven-slash'],
  }
  for (const [text, expected] of Object.entries(cases)) assert.deepEqual(ids(checkGoldenText(text)), expected, text)
  for (const text of ['Open 8:10-16:00.', 'They won 2: 10.', 'Chapter 3: 10 Ways', 'It costs $300, 20% off.',
    'his/her work', '/ˈhæpi/ adj.', '/ˈaɪs kriːm/ noun', 'roses are red / violets are blue', 'S$32 (Weekdays) /S$38']) assert.deepEqual(checkGoldenText(text), [], text)
})

test('BUB-679: reminders on slips that stand in plain sight', () => {
  const cases = {
    'It was where she had been, Nevertheless, she went on.': 'T7.capital-after-comma',
    'You should bathe her, Her hair is not clean.': 'T7.capital-after-comma',
    'There was a lump on her liver, so She had to spend much.': 'T7.capital-mid-sentence',
    'We ran home They were waiting there.': 'T7.capital-mid-sentence',
    'How do you keep students engaged.': 'T7.question-with-period',
    'How long did Suzie spend climbing to the Mt. Everest Base Camp.': 'T7.question-with-period',
    'It stands 625, metres above the sea.': 'T3.comma-before-unit',
    'It took 1.500 years to build.': 'T3.point-for-thousands',
    'He can lift 20 Ibs with one hand.': 'T6.pounds-with-capital-i',
  }
  for (const [text, id] of Object.entries(cases)) assert.deepEqual(ids(checkGoldenText(text)), [id], text)
  for (const text of ['They live in Florence, Italy, and Weimar, Germany.', 'At this point, Heidi looked up. However, Webb did not.', 'He read How to Win Friends in the park.', 'How to do it: Rates begin at $5.',
    'Have it repaired.', 'What you do is up to you.', 'When you do this regularly, you learn.', 'What did Mr. Rochester do so well?', 'How long did Suzie spend climbing to the Mt. Qomolangma Base Camp in total?', 'Should you be interested, I would like to come.',
    'It is 1.609 kilometers.', 'Agustín Ibáñez said so.', '“Will you come?” I asked.']) assert.deepEqual(checkGoldenText(text), [], text)
})

test('BUB-679: half a bracket, and a name printed two ways', () => {
  assert.deepEqual(ids(checkBrackets('She sat in the same corner ） – the one by the window.')), ['T7.unbalanced-brackets'])
  for (const text of ['the charge (电\n荷). The', '1) go; 2) stop', 'a) one b) two', 'Fun :)', '（a (b) c）']) assert.deepEqual(checkBrackets(text), [], text)
  assert.deepEqual(checkNearNames('Smartling said so. Smartling tested it. A study from Smarting agrees.').map(({ excerpt }) => excerpt), ['Smarting / Smartling'])
  for (const text of ['Australia won. Australia sang. An Australian left.', 'These are old. These are new. There he goes.', 'Smith came. Smith left. Smiths are many.', 'Jones, Kate and Kate.']) assert.deepEqual(checkNearNames(text), [], text)
})
