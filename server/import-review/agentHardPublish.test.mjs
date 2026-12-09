// Spec docs/cuts/agent-soft-publish/spec.md S8 / D8: the server decides whether a repair
// of a public paper changed only what the walkthrough agent may hard-publish.
import test from 'node:test'
import assert from 'node:assert/strict'
import { agentHardPublishInput, classifyAgentHardPublication, spellingEdit } from './agentHardPublish.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'

const asset = () => ({
  schemaVersion: 'paper-asset-v1',
  paper: { paperId: 'paper-x', assetVersion: 2, title: 'x' },
  sources: { primarySourceType: 'pdf', sourceType: '真题' },
  answerKey: { answers: { 'question:21': { answer: 'A', questionId: 'question:21', questionNo: 21 } } },
  analysis: {},
  layoutTree: { pages: [1] },
  content: {
    blocks: [{ groupId: 'group:a', type: 'group' }, { groupId: 'group:b', type: 'group' }],
    groups: { 'group:a': { groupId: 'group:a', groupType: 'reading', questionIds: ['question:21'],
      passage: { paragraphs: [{ paragraphId: 'p1', text: 'In 2019 the students recieved a prize for their work.' }] } } },
    questions: { 'question:21': { groupId: 'group:a', questionId: 'question:21', questionNo: 21, stem: 'What did the students get?',
      options: [{ label: 'A', text: 'A prize' }, { label: 'B', text: 'A book' }] } },
    blanks: {}, writingTasks: { w: { instruction: 'Write 80 words.', officialModelAnswer: 'Model answer.' } },
  },
})
const edit = change => { const value = asset(); change(value); return classifyAgentHardPublication(asset(), value) }

test('identical assets, lecture, layout and the new asset version are allowed', () => {
  assert.equal(classifyAgentHardPublication(asset(), asset()).allowed, true)
  const result = edit(value => { value.analysis = { groups: ['new lecture'] }; value.layoutTree = { pages: [1, 2] }; value.paper.assetVersion = 3 })
  assert.deepEqual([result.allowed, result.edits], [true, []])
})

test('a spelling fix in visible text is allowed and listed', () => {
  const result = edit(value => { value.content.groups['group:a'].passage.paragraphs[0].text = 'In 2019 the students received a prize for their work.' })
  assert.equal(result.allowed, true)
  assert.deepEqual(result.edits.map(({ from, to }) => [from, to]), [['recieved', 'received']])
})

test('answers, options, structure, digits, added words and model answers are locked', () => {
  for (const [name, change] of [
    ['answer', value => { value.answerKey.answers['question:21'].answer = 'B' }],
    ['option label', value => { value.content.questions['question:21'].options[1].label = 'C' }],
    ['option removed', value => { value.content.questions['question:21'].options.pop() }],
    ['group order', value => { value.content.blocks.reverse() }],
    ['digit', value => { value.content.groups['group:a'].passage.paragraphs[0].text = 'In 2018 the students recieved a prize for their work.' }],
    ['word added', value => { value.content.questions['question:21'].stem = 'What did the students not get?' }],
    ['word rewritten', value => { value.content.questions['question:21'].options[0].text = 'A medal' }],
    ['model answer', value => { value.content.writingTasks.w.officialModelAnswer = 'Model answers.' }],
    ['source', value => { value.sources.sourceType = '模拟题' }],
    ['new field', value => { value.content.questions['question:21'].media = [] }],
  ]) {
    const result = edit(change)
    assert.equal(result.allowed, false, name)
    assert.ok(result.locked.length > 0, name)
  }
})

test('more than two changed words in one string, or a long rewrite of one word, is not a spelling fix', () => {
  assert.equal(spellingEdit('the cat sat on mat', 'teh cta sta on mat'), null)
  assert.equal(spellingEdit('environment', 'surroundings'), null)
  assert.deepEqual(spellingEdit('the colour', 'the color'), [{ from: 'colour', to: 'color' }])
})

test('the walk report is bound to the paper and revision, clean, and digested by the server', () => {
  const report = { paperId: 'paper-x', revisionId: 'rev-1', blockers: 0, layoutFailures: 0 }
  const input = { bundleDigest: 'b', rendererBuildId: 'r', walkReport: report, walkReportSha256: digestJson(report) }
  const parsed = agentHardPublishInput(input, 'paper-x', 'rev-1')
  assert.deepEqual(parsed.publish, { intent: 'publish', targetVisibility: 'public', bundleDigest: 'b', rendererBuildId: 'r' })
  assert.throws(() => agentHardPublishInput({ ...input, targetVisibility: 'staff' }, 'paper-x', 'rev-1'), /Unsupported/u)
  assert.throws(() => agentHardPublishInput({ ...input, walkReportSha256: 'sha256:0' }, 'paper-x', 'rev-1'), /does not match/u)
  assert.throws(() => agentHardPublishInput(input, 'paper-x', 'rev-2'), error => error.code === 'AGENT_HARD_PUBLISH_WALK_MISMATCH')
  const dirty = { ...report, blockers: 1 }
  assert.throws(() => agentHardPublishInput({ ...input, walkReport: dirty, walkReportSha256: digestJson(dirty) }, 'paper-x', 'rev-1'),
    error => error.code === 'AGENT_HARD_PUBLISH_WALK_NOT_CLEAN')
})
