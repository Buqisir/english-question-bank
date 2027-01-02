// The lecture writer behind `--lecture-writer go` (BUB-798). The service is answered on this machine; the way through
// fast-import is in fast-import-whole.test.mjs. Every passage here is made up for the test.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { openDeepSeek, readAsk } from '../../test-fixtures/paper-import/import-whole-v1/deepseek.mjs'
import { carryGoState, goEnvironment } from './lecture-go.mjs'
import { alignQuotes, applyEdits, askedLectureWriter, changeLines, doublePriceNow, draftChanges, draftProblem, parseReply, writeMessages } from './lib-lecture-go.mjs'
import { expandLecture } from './lib-lecture-short.mjs'

const guide = readFileSync(new URL('../../docs/agents/lecture-short-form.md', import.meta.url), 'utf8')
const example = name => JSON.parse(/```json\n([\s\S]*?)```/u.exec(guide.split(`\n## ${name}\n`)[1])[1])
const request = () => ({ group: 'reading-a', outputContract: '写法说明', instructions: '按权威答案写。', baseRevisionId: 'rev-secret-id', draftPath: '/home/someone/drafts/a.json',
  authoritativeAnswers: Object.fromEntries([24, 25].map(no => [`question:paper-fixture:${no}`, { questionId: `question:paper-fixture:${no}`, answer: 'B' }])),
  sourceGroup: { groupKey: 'reading-a', material: { paper: { paperId: 'paper-fixture', sourceAssetVersion: 1 }, group: { groupId: 'group:paper-fixture:reading-a', title: 'reading-a', order: 1, optionBank: [], blankIds: [],
    paragraphs: ['A Market on Wheels', 'Every Friday, a blue bus parks outside Hill Village. It sells fresh vegetables because the nearest shop closed two years ago.',
      'Driver Rosa Lane started the service with one van. She now visits six villages a week, and most of her customers are over seventy.',
      'The bus does not make much money, but Lane says the talks at its door matter more than the sales.'].map((text, index) => ({ id: `block:paper-fixture:reading-a:${index + 1}`, text })),
    questions: [{ id: 'question:paper-fixture:24', stem: 'Why does the blue bus come to Hill Village?', answerKey: 'B', options: { A: 'To collect old goods.', B: 'To bring vegetables to people without a shop.', C: 'To advertise a new supermarket.', D: 'To drive the elderly to town.' } },
      { id: 'question:paper-fixture:25', stem: 'What can we learn about Rosa Lane?', answerKey: 'B', options: { A: 'She owns six buses.', B: 'She values contact with people.', C: 'She earns a large income.', D: 'She is over seventy.' } }] } } } })
const good = () => expandLecture(request(), example('阅读'))
const group = draft => Object.values(draft.groups)[0]
const overview = draft => `/groups/${Object.keys(draft.groups)[0].replaceAll('/', '~1')}`

test('the flag takes three values', () => {
  assert.equal(askedLectureWriter(['--audio', 'x']), null)
  for (const value of ['claude', 'go', 'go-check']) assert.equal(askedLectureWriter(['--lecture-writer', value]), value)
  for (const value of ['on', undefined]) assert.throws(() => askedLectureWriter(['--lecture-writer', value]), /只收 claude/u)
})

test('only the paper goes out, and the program sees none of the secrets', () => {
  const sent = JSON.stringify(writeMessages({ ...request(), pictureFiles: [{ mediaId: 'm', path: '/home/someone/m.png' }] }, { images: ['data:image/png;base64,AA=='], missed: '第 24 题（他们选了 A）', earlier: '第 25 题译文漏了「之一」' }))
  assert.match(sent, /A Market on Wheels/u)
  assert.match(sent, /第 24 题（他们选了 A）/u)
  assert.match(sent, /不要再犯[^]*第 25 题译文漏了「之一」/u)
  assert.match(sent, /image_url/u)
  assert.doesNotMatch(sent, /\/home\/someone|rev-secret-id/u)
  assert.deepEqual(goEnvironment({ PATH: '/bin', HOME: '/h', QUESTION_BANK_IMPORT_OPS_AGENT_PASSWORD: 'x', NODE_OPTIONS: '--import x' }), { PATH: '/bin', HOME: '/h', NODE_USE_ENV_PROXY: '1' })
})

test('changes go to the field they name, and one that does not fit refuses them all', () => {
  const draft = { groups: { 'a/b': { list: ['零', '一', '二', '三'], text: '旧' } } }
  const { draft: next, changes } = applyEdits(draft, [{ path: '/groups/a~1b/list/1', remove: true }, { path: '/groups/a~1b/list/3', remove: true }, { path: '/groups/a~1b/list/2', value: '贰' },
    { path: '/groups/a~1b/text', value: '新', finding: '1-1-1' }, { path: '/groups/a~1b/added', value: 1 }, { path: '/groups/a~1b/list/0', value: '零' }])
  assert.deepEqual(next, { groups: { 'a/b': { list: ['零', '贰'], text: '新', added: 1 } } })
  assert.equal(draft.groups['a/b'].text, '旧')
  assert.equal(changes.length, 5, '没变的不列')
  assert.equal(changes.find(({ finding }) => finding === '1-1-1').after, '新')
  for (const edit of [{ path: '/groups/x/text', value: 1 }, { path: 'groups', value: 1 }, { path: '/groups/a~1b/list/9', value: 1 }, { path: '/groups/a~1b/list/length', value: 0 }, { path: '/groups/a~1b/none', remove: true },
    { path: '/groups/a~1b/text' }, { path: '/__proto__/polluted', value: 1 }, { path: '/groups/__proto__', value: {} }, null]) assert.throws(() => applyEdits(draft, [edit]), /套不上/u)
  assert.throws(() => applyEdits(draft, undefined), /缺 edits/u)
  assert.throws(() => applyEdits(draft, [{ path: '/groups/a~1b/list/1', remove: true }, { path: '/groups/a~1b/list/1', remove: true }]), /写了两遍/u)
})

test('the list for the reader shows every difference, far into a long text too', () => {
  const long = '译'.repeat(600)
  const before = { a: [{ text: `${long}他去了。${long}`, start: 1, end: 5 }], gone: '旧', same: 1 }
  const changes = draftChanges(before, { a: [{ text: `${long}她去了。${long}`, start: 2, end: 6 }], fresh: '新', same: 1 })
  assert.deepEqual(changes.map(({ path }) => path), ['/a/0/text', '/gone', '/fresh'])
  const text = changeLines(changes)
  assert.match(text, /改前：…译{40}他去了。译{0,40}…\n {4}改后：…译{40}她去了。/u)
  assert.match(text, /改前：旧\n {4}改后：（删掉）/u)
  assert.match(text, /改前：（没有）\n {4}改后：新/u)
  assert.ok(text.length < 600)
  assert.equal(changeLines(draftChanges({ r: [{ quote: 'an', start: 1, end: 3 }] }, { r: [{ quote: 'an', start: 9, end: 11 }] })), '  引文没变、标的位置挪了 1 处：「an」')
})

test('changes nobody has seen come along when the lectures are prepared again', t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'lecture-go-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const [previous, work] = ['old', 'new'].map(name => path.join(base, name))
  const put = (name, value) => { mkdirSync(path.dirname(path.join(previous, 'go', name)), { recursive: true }); writeFileSync(path.join(previous, 'go', name), JSON.stringify(value)) }
  const get = name => JSON.parse(readFileSync(path.join(work, 'go', name), 'utf8'))
  carryGoState({ previous, work, carried: ['cloze'] })
  assert.ok(!existsSync(work), '没用过 DeepSeek 的卷什么也不多')
  for (const key of ['cloze', 'seven']) put(`before/1/${key}.json`, { key })
  put('unseen.json', [{ round: 1, key: 'cloze' }, { round: 1, key: 'seven' }])
  put('handed.json', ['grammar', 'seven'])
  put('fixes.json', { '1-1-1': { reason: '错了' } })
  carryGoState({ previous, work, carried: ['cloze', 'grammar'] })
  assert.deepEqual(get('unseen.json'), [{ round: 1, key: 'cloze' }])
  assert.deepEqual(get('before/1/cloze.json'), { key: 'cloze' })
  assert.ok(!existsSync(path.join(work, 'go/before/1/seven.json')))
  assert.deepEqual(get('handed.json'), ['grammar'])
  assert.ok(!existsSync(path.join(work, 'go/fixes.json')), '重写过的组没有改前稿，意见要重新发')
})

test('offsets are counted again from the quotes, and nothing else changes', () => {
  const draft = good()
  assert.equal(draftProblem(request(), draft), null)
  const moved = structuredClone(draft)
  let count = 0
  const shift = value => {
    if (!value || typeof value !== 'object') return
    if (typeof value.quote === 'string' && Number.isInteger(value.start)) { value.start += 1; value.end += 2; count += 1 }
    Object.values(value).forEach(shift)
  }
  shift(moved)
  assert.ok(count > 3)
  assert.ok(draftProblem(request(), moved))
  assert.deepEqual(alignQuotes(request(), moved), draft)
  // A draft with parts missing is for the checks to refuse, not a crash.
  for (const broken of [{}, { groups: { g: null } }, { groups: { g: { selectedLongSentences: [null], teachingContent: { annotations: [{ sourceRanges: [{}] }], translation: {} } } } }]) assert.ok(draftProblem(request(), alignQuotes(request(), broken)))
})

test('a typed paragraph number that is wrong is sent back', () => {
  const draft = good()
  const question = Object.values(group(draft).questions ?? draft.questions)[0]
  question.analysisZh = `${question.analysisZh ?? ''}第四段写到 the nearest shop closed two years ago。`
  assert.match(draftProblem(request(), draft) ?? '', /段/u)
})

test('an internal id in the words is sent back; only in reading is [[paragraphId]] a reference', () => {
  const draft = good()
  const question = Object.values(group(draft).questions ?? draft.questions)[0]
  const before = question.note ?? ''
  for (const id of ['block:paper-mock-x:2', 'blank:paper-mock-x:41', 'cell:paper-mock-x:t1:1:2', 'media:paper-mock-x:ocr-1', 'block：paper-mock-x:2', 'row:paper-mock-x:t1:1', 'Block:paper-mock-x:2', 'paper-mock-x-2024:reading-a:3', 'block:reading-a:3']) {
    question.note = `${before}你的看法；〔来源：${id}〕`
    assert.match(draftProblem(request(), draft) ?? '', /内部编号/u, id)
  }
  question.note = `${before}见 [[block:paper-mock-x:2]] 和 [[cell:paper-mock-x:3|a word]]，paper-thin: very thin，a cup: paper-thin`
  assert.doesNotMatch(draftProblem(request(), draft) ?? '', /内部编号/u)
  question.note = before
  group(draft).selectedLongSentences[0].analysisZh += '见 [[block:paper-mock-x:2]]'
  assert.match(draftProblem(request(), draft) ?? '', /内部编号/u, '长难句的 PDF 不换成第几段')
  const long = `${'说明看法。'.repeat(60)}见 [[block:paper-mock-x:writing-application:2]]`
  const letter = point => ({ taskType: 'application', modelAnswer: 'Dear Sir,', applicationAnalysis: { points: [{ point, sourceId: 'block:paper-mock-x:writing-application:2' }] } })
  assert.ok(draftProblem({ group: 'application' }, letter(long)).includes(long), '整段都给')
  assert.match(draftProblem({ group: 'application' }, letter('Give advice (block:paper-mock-x:2)')), /内部编号/u)
  assert.doesNotMatch(draftProblem({ group: 'application' }, letter('说明看法')) ?? '', /内部编号/u)
})

test('a mark whose translation is most of the paragraph is sent back', () => {
  const draft = good()
  const { translation, annotations } = group(draft).teachingContent
  const mark = annotations.find(({ kind }) => kind === 'answer-evidence').translationRanges[0]
  const whole = translation.paragraphs.find(({ paragraphId }) => paragraphId === mark.paragraphId).quote
  Object.assign(mark, { start: 0, end: whole.length, quote: whole })
  assert.match(draftProblem(request(), draft) ?? '', /第 24 题的证据标注（.+，译文）划得太宽/u)
})

test('words the paper does not print are sent back', () => {
  const draft = JSON.parse(JSON.stringify(good()))
  const [first] = Object.values(draft.questions)
  first.optionAnalysis.find(({ status }) => status === 'correct').evidence[0].quote = 'words it never had'
  assert.match(draftProblem(request(), draft), /words it never had|quote/u)
})

test('double price is counted in Beijing working hours', () => {
  const at = text => doublePriceNow(new Date(text))
  assert.ok(at('2026-12-31T23:30:00-08:00'))
  assert.ok(at('2027-01-03T17:30:00-08:00'), '加州周日傍晚是北京周一上午')
  assert.ok(!at('2026-12-31T20:30:00-08:00'))
  assert.ok(!at('2027-01-01T17:30:00-08:00'), '加州周五傍晚是北京周六')
})

test('a reply may come in a code fence', () => {
  assert.deepEqual(parseReply('```json\n{"a":1}\n```\n'), { a: 1 })
  assert.throws(() => parseReply('[1]'), /JSON 对象/u)
})

const paths = {}
const program = fileURLToPath(new URL('lecture-go.mjs', import.meta.url))
async function runGo(t, answer, { mode = 'write', task = {}, draft = null, pictures } = {}) {
  const work = mkdtempSync(path.join(os.tmpdir(), 'lecture-go-'))
  const service = await openDeepSeek((body, count) => answer(readAsk(body), count))
  t.after(async () => { await service.close(); rmSync(work, { recursive: true, force: true }) })
  const draftPath = path.join(work, 'drafts/a.json')
  paths.draft = draftPath
  for (const folder of ['requests', 'drafts']) mkdirSync(path.join(work, folder))
  if (draft) writeFileSync(draftPath, JSON.stringify(draft))
  if (pictures) writeFileSync(path.join(work, 'p.png'), 'png')
  writeFileSync(path.join(work, 'requests/reading-a.request.json'), JSON.stringify({ ...request(), draftPath, pictureFiles: pictures ? [{ mediaId: 'm', path: path.join(work, 'p.png') }] : [] }))
  writeFileSync(path.join(work, 'tasks.json'), JSON.stringify([{ key: 'reading-a', ...task }]))
  const child = spawn(process.execPath, [program, mode, work, path.join(work, 'tasks.json')], { env: goEnvironment({ PATH: process.env.PATH, HOME: work, EQB_LECTURE_GO_URL: service.url }), stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', err = ''
  child.stdout.on('data', text => { out += text })
  child.stderr.on('data', text => { err += text })
  const code = await new Promise(resolve => { child.on('close', resolve) })
  assert.equal(code, 0, err)
  return { result: JSON.parse(out.slice(out.indexOf('{'))).groups[0], asked: service.asked, draft: existsSync(draftPath) ? JSON.parse(readFileSync(draftPath, 'utf8')) : null, work }
}

test('a draft that fails the checks is changed, not written again, and lands when it passes', async t => {
  const wrong = good()
  const before = group(wrong).overview
  delete group(wrong).overview
  const { result, asked, draft, work } = await runGo(t, ({ change }) => JSON.stringify(change ? { edits: [{ path: `${overview(wrong)}/overview`, value: before }] } : wrong), { pictures: true })
  assert.equal(result.status, 'done')
  assert.deepEqual(draft, good())
  assert.equal(asked.length, 2)
  assert.match(readAsk(asked[1].body).change, /程序检查没过/u)
  assert.equal(asked[0].body.messages[0].content[1].image_url.url, `data:image/png;base64,${Buffer.from('png').toString('base64')}`)
  assert.ok(asked[0].headers['x-opencode-session'])
  assert.equal(asked[0].body.reasoning_effort, 'high')
  assert.equal(readFileSync(path.join(work, 'go/usage.jsonl'), 'utf8').trim().split('\n').length, 2)
})

test('a broken connection is tried again; one that stays broken is offline and writes nothing', async t => {
  const back = await runGo(t, (_, count) => [{ status: 502 }, { cut: '{"gro' }][count - 1] ?? JSON.stringify(good()))
  assert.deepEqual([back.result.status, back.asked.length], ['done', 3])
  const gone = await runGo(t, () => ({ status: 503 }))
  assert.deepEqual([gone.result.status, gone.asked.length, gone.draft], ['offline', 3, null])
  const full = await runGo(t, () => ({ status: 429 }))
  assert.deepEqual([full.result.status, full.asked.length], ['offline', 1], '额度用完不连着重试')
})

test('a draft that never passes is kept aside', async t => {
  const { result, asked, draft, work } = await runGo(t, ({ change }) => (change ? '{"edits":[]}' : '{}'))
  assert.deepEqual([result.status, asked.length, draft], ['rejected', 6, null])
  assert.ok(result.problem)
  assert.ok(existsSync(path.join(work, 'go/reading-a.last.json')))
})

test('a draft handed in meanwhile is not written over', async t => {
  const other = { by: 'someone else' }
  const handIn = reply => () => { writeFileSync(paths.draft, JSON.stringify(other)); return JSON.stringify(reply) }
  assert.deepEqual((await runGo(t, handIn(good()))).draft, other)
  const changed = await runGo(t, handIn({ edits: [] }), { mode: 'change', draft: good(), task: { feedback: '简介说错了' } })
  assert.deepEqual([changed.result.status, changed.draft], ['offline', other])
})

test('the writer stops with the program that started it', async t => {
  const work = mkdtempSync(path.join(os.tmpdir(), 'lecture-go-'))
  const asked = Promise.withResolvers()
  const answer = Promise.withResolvers()
  const service = await openDeepSeek(async () => { asked.resolve(); await answer.promise; return JSON.stringify(good()) })
  t.after(async () => { await service.close(); rmSync(work, { recursive: true, force: true }) })
  mkdirSync(path.join(work, 'requests'))
  const draftPath = path.join(work, 'a.json')
  writeFileSync(path.join(work, 'requests/reading-a.request.json'), JSON.stringify({ ...request(), draftPath }))
  writeFileSync(path.join(work, 'tasks.json'), '[{"key":"reading-a"}]')
  const parent = spawn(process.execPath, ['-e', `require('node:child_process').spawn(process.execPath, ${JSON.stringify([program, 'write', work, path.join(work, 'tasks.json')])}, { stdio: 'ignore' })`],
    { env: goEnvironment({ PATH: process.env.PATH, HOME: work, EQB_LECTURE_GO_URL: service.url }), stdio: 'ignore' })
  await asked.promise
  const closed = new Promise(resolve => { parent.on('close', resolve) })
  parent.kill('SIGKILL')
  await closed
  await new Promise(resolve => { setTimeout(resolve, 1500) })
  answer.resolve()
  await new Promise(resolve => { setTimeout(resolve, 1000) })
  assert.ok(!existsSync(draftPath))
})

test('a fix changes what was asked; one that breaks the draft leaves the old one', async t => {
  const path0 = `${overview(good())}/overview`
  const fixed = await runGo(t, (_, count) => (count <= 2 ? '不是 JSON' : JSON.stringify({ edits: [{ path: path0, value: '改过的简介，说的是蓝色巴士每周五进村卖菜。', finding: '1-1-1' }], rejected: [] })), { mode: 'change', draft: good(), task: { feedback: '简介说错了' } })
  assert.equal(fixed.result.status, 'done')
  assert.match(readAsk(fixed.asked[2].body).change, /简介说错了[^]*用不了/u, '回答作废时把要改什么再说一遍')
  assert.deepEqual(fixed.result.changes.map(({ finding, before }) => [finding, before]), [['1-1-1', group(good()).overview]])
  assert.equal(group(fixed.draft).overview, '改过的简介，说的是蓝色巴士每周五进村卖菜。')
  const broken = await runGo(t, () => JSON.stringify({ edits: [{ path: path0, value: '' }] }), { mode: 'change', draft: good(), task: { feedback: '简介说错了' } })
  assert.equal(broken.result.status, 'rejected')
  assert.deepEqual(broken.draft, good())
})
