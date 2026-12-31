import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { latestVersionDir, readPublishedPaper, scanRange } from './lib-library-scan.mjs'
import { libraryList, queuePlaces, vocabLines } from './scan-library.mjs'

const write = (file, value) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value)) }

function library(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'library-scan-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const paper = (id, version) => path.join(root, id, 'versions', version)
  const before = 'The old man had a bad day. It was the the end.'
  const at = before.indexOf('the the')
  const materialization = {
    schemaVersion: 'nck1-source-materialization-v4', groups: [{ family: 'reading', blocks: [{ kind: 'paragraph', role: 'body', blockId: 'p1', content: [{ kind: 'text', text: before }] }],
      questions: [{ questionId: 'q1', canonicalNumber: 21, stem: 'Why?', options: [{ label: 'A', text: 'He left.' }, { label: 'B', text: 'He stayed' }] }] }],
    answers: [{ questionId: 'q1', value: 'A' }], listening: { transcript: [{ segmentId: 'segment-1', text: 'M: Old words.' }], questions: [] },
  }
  // The newest version by number, not by name.
  write(path.join(paper('paper-a', 'v9'), 'source-evidence/x.bin'), { schemaVersion: 'nck1-source-materialization-v4', groups: [], answers: [] })
  const a = paper('paper-a', 'v10')
  write(path.join(a, 'source-evidence/m.bin'), materialization)
  write(path.join(a, 'source-evidence/r.bin'), { schemaVersion: 'source-text-review-v3', targets: [{ jsonPointer: '/groups/0/blocks/0/content/0/text', before, corrections: [{ start: at, before: 'the the', after: 'the' }] }] })
  write(path.join(a, 'answer-key.json'), { answers: { q1: { questionId: 'q1', answer: 'B' } } })
  write(path.join(a, 'analyses/listening-analysis-v1.json'), { materials: { m1: { segmentId: 'segment-1', transcript: 'M: New words.', translationZh: '男：新词。\n注：沿用封存转写。' } } })
  mkdirSync(path.join(root, 'paper-b/versions/v1'), { recursive: true })
  mkdirSync(path.join(root, 'not-a-paper'))
  write(path.join(paper('paper-c', 'v1'), 'source-evidence/m.bin'), { schemaVersion: 'nck1-source-materialization-v4', groups: 'broken' })
  return root
}

test('a published paper is read as its readers see it: reviewed text, corrected answers, published scripts', t => {
  const root = library(t)
  const paper = readPublishedPaper(latestVersionDir(root, 'paper-a'))
  assert.equal(paper.materialization.groups[0].blocks[0].content[0].text, 'The old man had a bad day. It was the end.')
  assert.equal(paper.source.groups[0].blocks[0].content[0].text, 'The old man had a bad day. It was the the end.')
  assert.equal(paper.materialization.answers[0].value, 'B')
  assert.equal(paper.materialization.listening.transcript[0].text, 'M: New words.')
})

test('the scan lists findings and says what it could not check; a range picks up where the last one ended', t => {
  const root = library(t)
  const { reports, next, total } = scanRange(root)
  assert.deepEqual([reports.length, next, total], [3, null, 3])
  assert.deepEqual(reports[0].issues.map(({ ruleId }) => ruleId), ['W4.option-period-mismatch', 'LA3.internal-note'])
  assert.ok(reports[0].unchecked.some(text => text.startsWith('S2')))
  assert.deepEqual([reports[1].issues, reports[1].unchecked], [[], ['全部（没有封存的源稿）']])
  assert.equal(reports[2].failed, true)
  assert.equal(reports[0].heard, undefined)
  const [{ heard }] = scanRange(root, { scripts: true }).reports
  assert.equal(heard[0].text, 'M: New words.')
  assert.ok(heard[0].sealed, 'the sealed text, where the published one differs')
  const tight = scanRange(root, { scripts: true, maxPacked: 1 })
  assert.deepEqual([tight.reports.length, tight.next, tight.reports[0].heard, tight.reports[0].unchecked.at(-1)], [1, 1, undefined, '听力原文没取回（太大）'])
  const first = scanRange(root, { budgetMs: -1 })
  assert.deepEqual([first.reports.length, first.next], [1, 1])
  assert.equal(scanRange(root, { from: 1, maxPacked: 1 }).next, 2)
})

test('an older paper whose answer book prints an essay it never stored is listed, one that prints none is not; one stored without its source is (BUB-679)', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'library-scan-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const paper = (id, lines, writingTask = {}, references = true, entries = [], asked = []) => {
    const dir = path.join(root, id, 'versions/v1')
    const documents = [{ documentId: 'paper', role: 'question_paper' }, { documentId: 'answers', role: 'official_answers' }]
    write(path.join(dir, 'source-evidence/m.bin'), { schemaVersion: 'nck1-source-materialization-v4', documents, answers: [], groups: [{ groupId: 'w', family: 'application-writing', blocks: [], questions: [], writingTask: { taskType: 'application', prompt: '', ...writingTask } }] })
    write(path.join(dir, 'source-evidence/c.bin'), { schemaVersion: 'nck1-ocr-source-confirmation-v2', documents: [{ documentId: 'paper', pages: [{ page: 1, orderedItems: asked.map(text => ({ text })) }] }, { documentId: 'answers', pages: [{ page: 7, orderedItems: lines.map((text, index) => ({ itemId: `i${index}`, text })) }] }] })
    if (references) write(path.join(dir, 'source-references-v1.json'), { groups: [{ groupId: 'w', taskType: 'application', essays: { entries }, scoring: { entries: [] } }] })
  }
  const essay = Array.from({ length: 5 }, () => 'He ran home fast and told his mother about the match he had won.')
  paper('paper-a', ['第四部分 写作', '【答案】Dear Sam,', ...essay])
  paper('paper-b', ['第四部分 写作', '第一节 应用文（略）'])
  paper('paper-c', ['第四部分 写作', '【答案】Dear Sam,', ...essay], { officialModelAnswer: 'He ran home.' })
  paper('paper-d', ['第四部分 写作', '评分标准'])
  paper('paper-e', ['第四部分 写作', '【答案】Dear Sam,', ...essay], {}, false)
  paper('paper-f', ['第四部分 写作', '【答案】Dear Sam,', ...essay], {}, true, [{ provenance: 'unofficial', paragraphs: [{ text: 'I like it.' }] }])
  // The answer book prints the story of the question again, on other lines.
  paper('paper-g', ['第四部分 写作', ...essay], {}, true, [], [essay.join(' ')])
  paper('paper-h', ['第四部分 写作', '第一节 短文改错', '第二节 书面表达', ...essay])
  const { reports } = scanRange(root)
  const found = reports.map(({ issues, failed }) => [failed, issues.filter(({ ruleId }) => ruleId.startsWith('E')).map(({ ruleId, level, message }) => [ruleId, level, /第 7 页起/u.test(message)])])
  assert.deepEqual(reports.filter(({ unchecked }) => unchecked.some(entry => entry.startsWith('E5'))).map(({ paperId }) => paperId), ['paper-e'], 'what was not looked at is said')
  assert.deepEqual(found, [[undefined, [['E5.printed-essay-not-stored', 'fail', true]]], [undefined, []], [undefined, [['E6.essay-without-source', 'fail', false]]], [undefined, []], [undefined, []], [undefined, [['E5.printed-essay-not-stored', 'fail', true]]], [undefined, []], [undefined, [['E5.printed-essay-not-stored', 'fail', true]]]])
})

test('with two writing tasks the section numbers tell whose essay is missing; no page text still lets a missing source show (BUB-679)', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'library-scan-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const tasks = ['application', 'continuation']
  const paper = (id, officialModelAnswer, lines) => {
    const dir = path.join(root, id, 'versions/v1')
    write(path.join(dir, 'source-evidence/m.bin'), { schemaVersion: 'nck1-source-materialization-v4', documents: [{ documentId: 'answers', role: 'official_answers' }], answers: [],
      groups: tasks.map(taskType => ({ groupId: taskType, family: `${taskType}-writing`, blocks: [], questions: [], writingTask: { taskType, prompt: '', officialModelAnswer } })) })
    if (lines) write(path.join(dir, 'source-evidence/c.bin'), { schemaVersion: 'nck1-ocr-source-confirmation-v2', documents: [{ documentId: 'answers', pages: [{ page: 1, orderedItems: lines.map(text => ({ text })) }] }] })
    write(path.join(dir, 'source-references-v1.json'), { groups: tasks.map(taskType => ({ groupId: taskType, taskType, essays: { entries: [] }, scoring: { entries: [] } })) })
  }
  paper('paper-a', '', ['第四部分 写作', '第一节', '第二节', ...Array.from({ length: 5 }, () => 'He ran home fast and told his mother about the match he had won.')])
  paper('paper-b', 'He ran home.', null)
  const found = scanRange(root).reports.map(({ issues }) => issues.filter(({ ruleId }) => ruleId.startsWith('E')).map(({ ruleId, message }) => [ruleId, message.slice(0, 4)]))
  assert.deepEqual(found, [[['E5.printed-essay-not-stored', '读后续写']], [['E6.essay-without-source', '应用文存'], ['E6.essay-without-source', '读后续写']]])
})

test('one list, worst paper first, with the republish list each paper already stands on', () => {
  assert.match(libraryList({ reports: [{ paperId: 'paper-a', version: 'v1', unchecked: [], issues: [{ key: 'k', ruleId: 'T1.straight-apostrophe', level: 'fail', excerpt: 'It\'s', message: 'm', at: '/listening/transcript/4/text' }] }] }).tsv, /听力原文第 5 段\n$/u)
  const issue = (ruleId, level) => ({ key: ruleId, ruleId, level, excerpt: 'a\tb', message: 'm' })
  const reports = [
    { paperId: 'paper-a', version: 'v1', issues: [issue('W8.paragraph-not-split', 'candidate')], unchecked: [] },
    { paperId: 'paper-b', version: 'v2', issues: [issue('W8.paragraph-not-split', 'candidate'), issue('X1.foreign-text', 'fail')], unchecked: ['S2'] },
    { paperId: 'paper-c', version: 'v1', issues: [], unchecked: ['全部'] },
  ]
  const places = queuePlaces([{ name: '返修', text: '序号\t卷\n1\tpaper-b\t备注' },
    { name: '补解析', text: 'paper-b\npaper-b\n', log: '{"paperId":"paper-b","step":"tried"}\n{"paperId":"paper-b","step":"published"}\n' }])
  const { summary, tsv, markdown } = libraryList({ reports, places })
  assert.deepEqual(summary.map(({ ruleId, count, papers, route }) => [ruleId, count, papers, route]), [['W8.paragraph-not-split', 2, 2, 'repair'], ['X1.foreign-text', 1, 1, 'source-check']])
  const rows = tsv.trim().split('\n').slice(1).map(row => row.split('\t'))
  assert.deepEqual(rows.map(row => [row[0], row[2], row[5]]), [['paper-b', 'X1.foreign-text', '返修、补解析（已发）'], ['paper-b', 'W8.paragraph-not-split', '返修、补解析（已发）'], ['paper-a', 'W8.paragraph-not-split', '没排'], ['paper-c', '', '没排']])
  assert.deepEqual([rows[3][3], rows[3][9]], ['没查全', '全部'])
  assert.match(markdown, /没查全的卷[\s\S]*paper-c：全部/u)
  assert.equal(libraryList({ reports, rules: ['X'] }).summary.length, 1)
})

test('a paragraph the source itself joined across a page is not reported as split', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'library-scan-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const block = (blockId, text) => ({ kind: 'paragraph', role: 'body', blockId, content: [{ kind: 'text', text }] })
  const publish = (id, joins) => write(path.join(root, id, 'versions/v1/source-evidence/m.bin'), { schemaVersion: 'nck1-source-materialization-v8',
    groups: [{ groupId: 'g1', family: 'reading', blocks: [block('b1', 'The bus had been in the'), block('b2', 'shed for four years.')], questions: [] }], answers: [], ...joins })
  publish('paper-joined', { paragraphJoins: [{ joinId: 'j1', groupId: 'g1', fragments: [{ blockId: 'b1' }, { blockId: 'b2' }] }] })
  publish('paper-split', {})
  assert.deepEqual(scanRange(root).reports.map(({ issues }) => issues.map(({ ruleId }) => ruleId)), [[], ['S1.paragraph-split']])
})

test('a writing box settled by review is read with it, as the import does', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'library-scan-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const publish = (id, review) => {
    const evidence = path.join(root, id, 'versions/v1/source-evidence')
    write(path.join(evidence, 'm.bin'), { schemaVersion: 'nck1-source-materialization-v8', answers: [], groups: [{ groupId: 'g1', family: 'application-writing',
      blocks: [], questions: [], writingTask: { prompt: '写一封信。注意：（2）请按如下格式在答题纸的相应位置作答。', givenSkeleton: [] } }] })
    if (review) write(path.join(evidence, 'g.bin'), { schemaVersion: 'writing-givens-review-v1', groups: [{ groupId: 'g1', reason: '题干写明', givens: [{ role: 'salutation', text: 'Dear Tom,' }, { role: 'closing', text: 'Yours,' }, { role: 'signature', text: 'Li Hua' }] }] })
  }
  publish('paper-bare')
  publish('paper-settled', true)
  assert.deepEqual(scanRange(root).reports.map(({ issues }) => issues.filter(({ ruleId }) => ruleId.startsWith('G')).length), [1, 0])
})

test('essays kept only in source-references are read too, in their reviewed wording and as reminders', t => {
  const root = library(t)
  const dir = path.join(root, 'paper-d/versions/v1')
  const essay = 'It will help readers’understanding—a lot.\nIt was —well— fine.'
  const paragraph = (paragraphId, text) => ({ paragraphId, text })
  write(path.join(dir, 'source-evidence/m.bin'), { schemaVersion: 'nck1-source-materialization-v4', answers: [], groups: [
    { groupId: 'g1', family: 'writing', writingTask: { taskType: 'application', officialModelAnswer: essay } },
    { groupId: 'g2', family: 'writing', writingTask: { taskType: 'continuation' } }] })
  const start = essay.indexOf('’understanding')
  write(path.join(dir, 'source-evidence/r.bin'), { schemaVersion: 'source-text-review-v3', targets: [{ jsonPointer: '/groups/0/writingTask/officialModelAnswer', before: essay,
    corrections: [{ start, before: '’understanding—a', after: '’ understanding – a' }] }] })
  const none = { entries: [] }
  write(path.join(dir, 'source-references-v1.json'), { groups: [
    { groupId: 'g1', essays: { entries: [{ paragraphs: essay.split('\n').map((text, index) => paragraph(`a${index}`, text)) }] }, scoring: none },
    { groupId: 'g2', essays: { entries: [{ paragraphs: [paragraph('b0', 'our readers’understanding')] }] }, scoring: { entries: [{ paragraphs: [paragraph('c0', 'About 75%of it')] }] } }] })
  const { issues } = scanRange(root, { papers: ['paper-d'] }).reports[0]
  const refs = issues.filter(({ at }) => at && !at.startsWith('/'))
  assert.deepEqual(refs.map(({ ruleId, level, at }) => [ruleId, level, at]), [
    ['T3.no-space-after-closing-quote', 'candidate', '参考范文'], ['T3.no-space-after-percent', 'candidate', '评分说明']])
  assert.equal(new Set(issues.map(({ key }) => key)).size, issues.length)
})

// BUB-634.
test('passages the vocabulary report has not judged are a reminder beside the findings; a paper it could not read is said, not counted as judged', t => {
  const { reports } = scanRange(library(t))
  assert.deepEqual(reports.map(({ vocab }) => vocab?.unread), ['没有发布记录', '没有发布记录', undefined], 'a paper that failed as a whole says so already')
  const list = vocabLines([{ paperId: 'paper-x', version: 'v2', vocab: { gaps: [{ family: 'cloze', reason: 'changed' }] } }, { paperId: 'paper-y', version: 'v1', vocab: { gaps: [] } }, ...reports])
  assert.equal(list[2], '缺 1 份卷、1 篇；没查 2 份。判完随下次推送上线，之前页面显示待核。')
  assert.deepEqual(list.slice(3), ['- paper-x（v2）：完形 字变了', '- paper-a：没查，没有发布记录', '- paper-b：没查，没有发布记录'])
  // A scan stored before the check existed has nothing to say about it.
  assert.deepEqual(vocabLines([{ paperId: 'paper-x' }]), [])
})
