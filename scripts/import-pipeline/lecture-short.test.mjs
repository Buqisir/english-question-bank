import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { validateNck1StagedAnalysis } from '../../server/import-review/nck1AnalysisProjection.mjs'
import { lecturePrompt } from './fast-import.mjs'
import { completeStagedDraft, lectureOutputContract } from './lecture-redo.mjs'
import { askedShortLectures, expandDraft, lectureSource, putShortDraftsAside, refreshDraft, writeShortBrief } from './lecture-short.mjs'
import { compactLecture, expandLecture, lectureContent, lectureHasShortForm, placeQuote, quotedEnglish, ShortLectureError } from './lib-lecture-short.mjs'
import { shortBrief, shortContract } from './lib-lecture-short-brief.mjs'

// Every passage here is made up for the test.
const id = (key, tail) => `block:paper-fixture:${key}:${tail}`
const guide = readFileSync(new URL('../../docs/agents/lecture-short-form.md', import.meta.url), 'utf8')
const example = name => JSON.parse(/```json\n([\s\S]*?)```/u.exec(guide.split(`\n## ${name}\n`)[1])[1])
const blanks = (key, rows) => rows.map(([number, answerKey, options = {}, prompt = null]) => ({ id: `question:paper-fixture:${key}:${number}`, stem: String(number), options, answerKey, blankId: `blank:paper-fixture:${number}`, prompt }))
const request = (key, paragraphs, questions, more = {}, top = {}) => ({ group: key, outputContract: '', authoritativeAnswers: Object.fromEntries(questions.map(({ id: questionId, answerKey }) => [questionId, { questionId, answer: answerKey }])), sourceGroup: { groupKey: key, material: { paper: { paperId: 'paper-fixture', sourceAssetVersion: 1 },
  group: { groupId: `group:paper-fixture:${key}`, title: key, order: 1, paragraphs: paragraphs.map((text, index) => ({ id: id(key, index + 1), text })), questions, optionBank: [], blankIds: questions.map(({ blankId }) => blankId).filter(Boolean), ...more } } }, ...top })

const reading = () => request('reading-a', ['A Market on Wheels',
  'Every Friday, a blue bus parks outside Hill Village. It sells fresh vegetables because the nearest shop closed two years ago.',
  'Driver Rosa Lane started the service with one van. She now visits six villages a week, and most of her customers are over seventy.',
  'The bus does not make much money, but Lane says the talks at its door matter more than the sales.'], [
  { id: 'question:paper-fixture:24', stem: 'Why does the blue bus come to Hill Village?', answerKey: 'B', options: { A: 'To collect old goods.', B: 'To bring vegetables to people without a shop.', C: 'To advertise a new supermarket.', D: 'To drive the elderly to town.' } },
  { id: 'question:paper-fixture:25', stem: 'What can we learn about Rosa Lane?', answerKey: 'B', options: { A: 'She owns six buses.', B: 'She values contact with people.', C: 'She earns a large income.', D: 'She is over seventy.' } }])

const clozeRequest = () => request('cloze', ['Last spring our school started a garden on the empty roof. Most students thought it was a waste of time.',
  'Mia joined anyway. For weeks nothing grew, and even Mia began to feel __42__. She would show them, not tell them.'],
blanks('cloze', [[42, 'B', { A: 'hopeful', B: 'discouraged', C: 'proud', D: 'curious' }]]))
const clozeShort = () => ({ overview: '学校在屋顶开了菜园，多数学生觉得浪费时间。米娅还是参加了，几周没有收成，她也开始灰心，但她想让大家亲眼看到成果。',
  translation: { '@a': '去年春天，学校在空屋顶上开了一片菜园。多数学生觉得那是浪费时间。', '@b': '米娅还是参加了。几周过去，什么也没长出来，连米娅也开始灰心。她要做给他们看，而不是说给他们听。' },
  sentences: [{ at: '@b|For weeks nothing grew, and even Mia began to feel __42__.', for: [42], zh: '几周过去，什么也没长出来，连米娅也开始灰心。', analysis: '全句由 and 连接两个并列分句，后一分句的主干是 Mia began to feel discouraged。', underline: ['and', 'discouraged'] }],
  ...example('完形') })

const grammarRequest = () => request('grammar', ['We visited a garden __56__ (build) on the roof. It was large. It was quiet.'], blanks('grammar', [[56, 'built', {}, 'build']]))
const grammarShort = () => ({ overview: '我们参观了一座建在屋顶上的菜园，那里又大又安静，让人放松。', translation: { '@a': '我们参观了一座建在屋顶上的菜园。它很大。它很安静。' },
  sentences: [{ at: '@a|We visited >> on the roof.', for: [56], zh: '我们参观了一座建在屋顶上的菜园。', analysis: '主干是 We visited a garden，过去分词短语 built on the roof 作后置定语，修饰 garden。', underline: ['built on the roof'] }],
  ...example('语法填空') })

const sevenRequest = () => request('seven', ['You live in a city. Can you still grow food?', 'Many people think you need a big garden. __38__ A few pots on a balcony are enough.', 'Water them every day.'],
  blanks('seven', [[38, 'E']]), { optionBank: [['A', 'They need care every day.'], ['C', 'In fact, a large garden is often better.'], ['E', 'In fact, a small space is often easier to manage.']].map(([label, text]) => ({ label, text })) })
const sevenShort = () => {
  const { discourse, extraOptions, questions: { 38: { wrong: _, ...question } } } = example('七选五')
  delete discourse.units[1].heading
  return { overview: '住在城里也能种菜。很多人以为要有大园子，其实小地方更好打理，阳台上摆几盆，每天浇水就行。',
    translation: { '@a': '你住在城里。还能自己种菜吗？', '@b': '很多人以为要有大园子。事实上，小地方往往更好打理。阳台上摆几盆就够了。', '@c': '每天给它们浇水。' },
    sentences: [{ at: '@b|Many people think you need a big garden.', zh: '很多人以为要有大园子。', analysis: '主干是 Many people think，后面是省略 that 的宾语从句。', underline: ['think'] }],
    discourse, extraOptions, questions: { 38: { ...question, evidenceZh: ['阳台上摆几盆'] } } }
}

const problems = (req, short) => { try { expandLecture(req, short) } catch (error) { assert(error instanceof ShortLectureError, error.stack); return error.problems.join('\n') } return '' }
const CASES = [[reading, () => example('阅读')], [clozeRequest, clozeShort], [grammarRequest, grammarShort], [sevenRequest, sevenShort]]

test('the examples writers read expand to a draft the staged checks accept', () => {
  for (const [req, short] of CASES) {
    const full = expandLecture(req(), short())
    assert.doesNotThrow(() => validateNck1StagedAnalysis(req(), completeStagedDraft(req().group, full, req()) ?? full), req().group)
  }
})

test('a full draft written short and expanded again is the same draft', () => {
  for (const [req, short] of CASES) {
    const key = req().group
    const full = expandLecture(req(), short())
    assert.deepEqual(lectureContent(key, expandLecture(req(), compactLecture(req(), full))), lectureContent(key, full), key)
  }
})

test('the program fills in ids, copied English, offsets and the answer', () => {
  const full = expandLecture(reading(), example('阅读'))
  const [group] = Object.values(full.groups)
  assert.equal(group.selectedLongSentences[0].sourceText, reading().sourceGroup.material.group.paragraphs[3].text)
  const [first, second] = Object.values(full.questions)
  assert.deepEqual(first.similarityProfile, { family: 'detail', subtype: 'behavior-reason', detailScope: 'single', technique: null })
  assert.equal(first.optionAnalysis[1].evidence[0].quote, 'It sells fresh vegetables because the nearest shop closed two years ago.')
  assert.equal(first.locationParaphrases[0].answerText, 'sells fresh vegetables because the nearest shop closed')
  assert.equal(second.optionAnalysis[2].trap.sourceQuote, 'The bus does not make much money')
  const evidence = group.teachingContent.annotations.find(({ kind }) => kind === 'answer-evidence')
  const translated = group.teachingContent.translation.paragraphs.find(({ paragraphId }) => paragraphId === evidence.translationRanges[0].paragraphId)
  assert.equal(Array.from(translated.quote).slice(evidence.translationRanges[0].start, evidence.translationRanges[0].end).join(''), '它卖新鲜蔬菜，因为最近的商店两年前关了门。')
  const [cloze] = Object.values(expandLecture(clozeRequest(), clozeShort()).blanks)
  assert.deepEqual(cloze.distractorGlosses.map(({ optionText, quote }) => [optionText, quote]), [['hopeful', 'For weeks nothing grew'], ['proud', 'For weeks nothing grew'], ['curious', 'even Mia']])
  const grammar = expandLecture(grammarRequest(), grammarShort())
  assert.equal(Object.values(grammar.groups)[0].teachingContent.annotations.find(({ kind }) => kind === 'answer-insertion').sourceRanges[0].quote, 'built')
})

test('a quote is found once or refused, never guessed', () => {
  const text = 'It was large. It was quiet, and it was ours.'
  assert.equal(placeQuote(text, 'It was large').start, 0)
  assert.match(placeQuote(text, 'It was'), /有 2 处/u)
  assert.deepEqual(placeQuote(text, 'large. [It was] quiet'), { start: 14, end: 20, quote: 'It was' })
  assert.equal(placeQuote(text, 'It was quiet >> ours.').quote, 'It was quiet, and it was ours.')
  assert.match(placeQuote(text, 'It was >> ours.'), /开头「It was」有 2 处/u)
  assert.match(placeQuote(text, 'large >> tiny'), /后面没有「tiny」/u)
  assert.match(placeQuote(text, 'it was larg e'), /没有/u)
  assert.match(placeQuote(text, ''), /空的/u)
  assert.deepEqual(quotedEnglish('先看（It was large），再看（ours）', [text]), ['It was large', 'ours'])
})

test('every mistake in a short draft is named at once', () => {
  const short = example('阅读')
  short.questions[24].options.B.evidence[0][0] = '@b|It sells frozen vegetables'
  short.questions[25].options.A.at[0] = '@z|six villages'
  short.questions[25].why = '多写的'
  delete short.questions[25].options.D
  delete short.translation['@c']
  const said = problems(reading(), short)
  for (const expected of [/没有「It sells frozen vegetables」/u, /没有段落 @z/u, /第 25 题：不认识的字段 why/u, /第 25 题 options：缺 D/u, /缺译文：@c/u]) assert.match(said, expected)
})

test('what the text cannot settle is refused in every family', () => {
  const change = (make, edit) => { const short = make(); edit(short); return short }
  assert.match(problems(grammarRequest(), change(grammarShort, short => { short.questions[56].evidenceEn = ['It was'] })), /有 2 处/u)
  assert.match(problems(grammarRequest(), change(grammarShort, short => { short.questions[56].insertZh = '盖在' })), /译文里没有「盖在」/u)
  assert.match(problems(clozeRequest(), change(clozeShort, short => { short.questions[42].wrong.A = '充满希望；意思不合。' })), /wrong\.A：没有引原文/u)
  assert.match(problems(clozeRequest(), change(clozeShort, short => { short.questions[43] = short.questions[42] })), /多了 43/u)
  assert.match(problems(sevenRequest(), change(sevenShort, short => { short.questions[38].mechanism = 'echo' })), /mechanism 要是/u)
  assert.match(problems(sevenRequest(), change(sevenShort, short => { short.extraOptions.E = short.extraOptions.A })), /多了 E/u)
  assert.match(problems(reading(), change(() => example('阅读'), short => { short.questions[24].find = '看 [[@q]] 这一段' })), /没有这个段落：\[\[@q/u)
  assert.match(problems(reading(), change(() => example('阅读'), short => { short.questions[24].options.A.trap = 'scopeShift' })), /trap 写法不对/u)
  assert.match(problems(reading(), []), /不是一个 JSON 对象/u)
  assert.match(problems(sevenRequest(), change(sevenShort, short => { short.questions[38].wrong = { E: { text: '讲解', quote: ['few'] } } })), /wrong\.E：不认识的字段 quote/u)
  assert.match(problems(reading(), change(() => example('阅读'), short => { Object.assign(short.questions[24].options.D, { at: '@c|over seventy' }) })), /D 项\.at：要写成/u)
})

test('a paragraph name never reaches the students', () => {
  for (const [make, short, spot] of [[sevenRequest, sevenShort, 'explain'], [clozeRequest, clozeShort, 'context'], [grammarRequest, grammarShort, 'reason']]) {
    const marked = short()
    Object.values(marked.questions)[0][spot] = '见 [[@a]]。'
    assert.match(problems(make(), marked), /这里不能写 \[\[ \]\]，用「上一段」/u)
    Object.values(marked.questions)[0][spot] = '见 @a。'
    assert.match(problems(make(), marked), /留了段落代号 @a/u)
  }
  const inReading = example('阅读')
  inReading.questions[24].options.A.why = '见 @b。'
  assert.match(problems(reading(), inReading), /留了段落代号 @b/u)
  inReading.questions[24].options.A.why = '原文写巴士来卖菜。\n@b 没提收东西。'
  assert.match(problems(reading(), inReading), /留了段落代号 @b/u)
  inReading.questions[24].options.A.why = '见 [[@b]]，没提收东西。'
  assert.equal(problems(reading(), inReading), '')
  inReading.overview = '见 [[@b]]。'
  assert.match(problems(reading(), inReading), /只有 find、why、note、bridgeZh 能写/u)
  const printed = clozeRequest()
  printed.sourceGroup.material.group.questions[0].options.A = '@me'
  const quoting = clozeShort()
  quoting.questions[42].wrong.A = '网名（@me）；几周没长东西（For weeks nothing grew）。'
  assert.equal(problems(printed, quoting), '', 'words the paper prints are not an alias')
})

test('the parts of a long sentence are looked for in that sentence, not in an equal one before it', () => {
  const req = request('grammar', ['It was calm. We saw a garden __56__ (build) here. It was calm.'], blanks('grammar', [[56, 'built', {}, 'build']]))
  const short = grammarShort()
  short.translation = { '@a': '那里很静。我们看到建在这里的菜园。那里很静。' }
  short.sentences = [{ at: '@a|here. [It was calm.]', zh: '那里很静。', analysis: '主系表。', underline: ['calm'], main: ['[It was] calm. We'], mainZh: ['菜园。[那里很静。]'] }]
  assert.match(problems(req, short), /「It was」不在这一句里/u)
  short.sentences[0].main = ['here. [It was] calm']
  assert.equal(problems(req, short), '')
})

test('picture evidence goes by 图1 and a picture that is not there is refused', () => {
  const req = { ...reading(), pictures: [{ mediaId: 'media:paper-fixture:one' }], pictureFiles: [{ mediaId: 'media:paper-fixture:one', path: '/tmp/one.png' }] }
  const short = example('阅读')
  Object.assign(short.questions[25], { evidenceEn: undefined, evidenceZh: undefined, answer: [{ note: '图上写着她和顾客聊天。' }] })
  delete short.questions[25].evidenceEn
  delete short.questions[25].evidenceZh
  short.questions[25].options.B.evidence = [{ figure: '图1', seenZh: '她在和顾客聊天', lookZh: '看车门旁边' }]
  const full = expandLecture(req, short)
  assert.equal(full.questions['question:paper-fixture:25'].optionAnalysis[1].evidence[0].mediaId, 'media:paper-fixture:one')
  assert.match(shortBrief({ ...req, outputContract: contract('reading-a') }), /- 图1：\/tmp\/one\.png/u)
  short.questions[25].options.B.evidence[0].figure = '图2'
  assert.match(problems(req, short), /没有这张图：图2/u)
})

test('a writing draft holds the essay once and never the wrapper', () => {
  const req = request('application', ['Write a letter.'], [])
  const short = { taskCard: {}, standard: { essay: 'Dear Sir,\n\nThank you.' }, advanced: {} }
  assert.deepEqual(expandLecture(req, short), { taskType: 'application', modelAnswer: 'Dear Sir,\n\nThank you.', applicationAnalysis: { schemaVersion: 'application-analysis-v4', ...short } })
  assert.match(problems(req, { ...short, blocked: null, modelAnswer: 'x' }), /由程序补，不写：blocked、modelAnswer/u)
  assert.match(problems(req, { taskCard: {} }), /缺 standard\.essay/u)
  assert.equal(lectureHasShortForm('listening-unit'), false)
})

// The contracts as production builds them today, from the made-up groups.
const FAMILY = { 'reading-a': ['reading', reading], seven: ['seven-choices', sevenRequest], cloze: ['cloze', clozeRequest], grammar: ['grammar-fill', grammarRequest] }
function contract(key) {
  const [family, req] = FAMILY[key] ?? [null]
  return lectureOutputContract(key, family, req?.().sourceGroup.material)
}

test('the writer gets the production contract without the parts the short form replaces', () => {
  for (const key of ['reading-a', 'seven', 'cloze', 'grammar', 'application', 'continuation']) {
    const full = contract(key)
    const kept = shortContract(key, full)
    assert(kept.length < full.length, key)
    assert.doesNotMatch(kept, /code-point|teachingContent|sourceTextId|\[\[paragraphId|modelAnswer/u, key)
    // The worked examples are in the full form; a short-draft writer must not copy their shape.
    assert.doesNotMatch(kept, /旧卷写好的例子|distractorGlosses":/u, key)
    assert.throws(() => shortContract(key, full.replace(/^#+ .*$/gmu, '')), /没有这些标题/u)
  }
  assert.match(shortContract('reading-a', contract('reading-a')), /### 定位 \(locateBy/u)
  assert.match(shortContract('cloze', contract('cloze')), /### 每个空/u)
})

test('the brief shows the passage under the names the short draft uses', () => {
  const req = { ...reading(), outputContract: contract('reading-a'), underlined: [{ paragraphId: id('reading-a', 3), text: 'one van' }] }
  const brief = shortBrief(req)
  for (const expected of ['@a A Market on Wheels', '- @c：one van', '24. Why does the blue bus come to Hill Village? 答案：B', 'C. To advertise a new supermarket.', '| `profile` |']) assert(brief.includes(expected), expected)
  assert.doesNotMatch(brief, /block:paper-fixture|question:paper-fixture/u)
  assert.doesNotMatch(brief, /### 七选五|"insertZh"/u)
  assert.match(shortBrief({ ...grammarRequest(), outputContract: contract('grammar') }), /56\.（提示词 build） 答案：built/u)
  assert.match(shortBrief({ ...sevenRequest(), outputContract: contract('seven') }), /E\. In fact, a small space/u)
})

test('expanding writes the full draft, and a later change to the short one is carried over', t => {
  const work = mkdtempSync(path.join(os.tmpdir(), 'lecture-short-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const draftPath = path.join(work, 'drafts/fixture__reading-a.json')
  mkdirSync(path.join(work, 'requests'))
  writeFileSync(path.join(work, 'requests/reading-a.request.json'), JSON.stringify({ ...reading(), outputContract: contract('reading-a'), draftPath }))
  const { brief, short } = writeShortBrief(work, 'reading-a')
  assert(existsSync(brief))
  assert.equal(refreshDraft(work, 'reading-a'), null, 'nothing written yet')
  assert.equal(lectureSource(work, 'reading-a', draftPath), draftPath)
  const write = edit => { const value = example('阅读'); edit?.(value); writeFileSync(short, JSON.stringify(value)) }
  const overview = () => Object.values(JSON.parse(readFileSync(draftPath)).groups)[0].overview

  writeFileSync(short, '{')
  assert.throws(() => expandDraft(work, 'reading-a'), /不是合法 JSON/u)
  write(value => { value.questions[24].stemZh = '' })
  assert.throws(() => expandDraft(work, 'reading-a'), /补齐后没过讲评检查/u)
  assert.equal(existsSync(draftPath), false, 'a refused draft is never written')
  write()
  const { status, stdout, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL('./lecture-short.mjs', import.meta.url)), 'check', work, 'reading-a'], { encoding: 'utf8' })
  assert.equal(status, 0, stderr)
  assert.match(stdout, /^✓ reading-a/u)
  assert.doesNotMatch(stderr, /push/u, 'no other command with a `check` runs along')
  assert.equal(lectureSource(work, 'reading-a', draftPath), short)
  assert.equal(refreshDraft(work, 'reading-a'), null)

  write(value => { value.overview += '改过。' })
  assert.equal(refreshDraft(work, 'reading-a'), null)
  assert.match(overview(), /改过。$/u)
  write(value => { value.sentences[0].at = '@d|not there' })
  assert.match(refreshDraft(work, 'reading-a'), /没有「not there」/u)
  assert.match(overview(), /改过。$/u, 'the last good draft stays')

  write(value => { value.overview += '改过。' })
  expandDraft(work, 'reading-a')
  writeFileSync(draftPath, readFileSync(draftPath, 'utf8').replace('改过。', '手改。'))
  assert.equal(refreshDraft(work, 'reading-a'), null, 'a full draft edited by hand is kept')
  assert.match(overview(), /手改。$/u)
  write()
  assert.match(refreshDraft(work, 'reading-a'), /有人直接改过/u)
  assert.throws(() => expandDraft(work, 'reading-a'), /有人直接改过/u, "the writer's own check does not write over it either")
  assert.match(overview(), /手改。$/u)

  rmSync(draftPath)
  writeFileSync(short, JSON.stringify(example('阅读')).replace('"overview"', '"overview":"丢掉的","overview"'))
  assert.throws(() => expandDraft(work, 'reading-a'), /写了两遍，只会留下后一个：overview/u)
  assert.match(putShortDraftsAside(work), /short-off-\d+$/u)
  assert.equal(refreshDraft(work, 'reading-a'), null, 'switched off, an unfinished short draft holds nothing up')
  assert.equal(lectureSource(work, 'reading-a', draftPath), draftPath)
  assert.equal(putShortDraftsAside(work), null)
})

test('off unless asked for, and the full-draft prompt stays word for word', () => {
  assert.equal(askedShortLectures(['--audio', 'a.mp3']), null)
  assert.equal(askedShortLectures(['--short-lectures', 'on']), 'on')
  assert.throws(() => askedShortLectures(['--short-lectures']), /只收 on/u)
  assert.match(lecturePrompt('r.json', 'd.json'), /读请求 r\.json[\s\S]*只把讲评 JSON 写到 d\.json/u)
  const short = lecturePrompt('r.json', 'd.json', [], { brief: 'b.md', file: 's.json', check: 'CHECK' })
  assert.match(short, /读 b\.md[\s\S]*短稿 JSON 写到 s\.json[\s\S]*再跑 CHECK/u)
  assert.doesNotMatch(short, /r\.json|d\.json/u)
})
