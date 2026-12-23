// Spec docs/cuts/agent-soft-publish/spec.md S8 / D8: the server decides whether a repair
// of a public paper changed only what the walkthrough agent may hard-publish.
import { WALK_PARTS, buildWalkFindings, hardPublishWalkReport } from '../../shared/paper-qa/walkFindings.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { agentHardPublishInput, classifyAgentHardPublication, spellingEdit } from './agentHardPublish.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'

const asset = () => ({
  schemaVersion: 'paper-asset-v1',
  paper: { paperId: 'paper-x', assetVersion: 2, title: 'x', source: 'real' },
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
const payload = () => ({ paperAsset: asset(),
  analysisSidecars: { 'reading-choice-analysis-v1.json': { groups: { a: 'old lecture' } },
    'listening-analysis-v1.json': { materials: { m1: { transcript: 'W: Where is the bowl?' } } },
    'writing-analysis-v1.json': { tasks: { w: { modelAnswer: 'Dear Tom, I am writing to invite you.' } } } },
  consumption: { sourceAssetVersion: 2, sourceAssetDigest: 'sha256:a', visibleStructure: [{ kind: 'instruction', text: 'Read the passage.' }],
    listeningAudio: { sha256: 'sha256:audio', segments: [{ start: 0, end: 5 }], url: '/rev-1/playback' } },
})
const edit = change => { const value = payload(); change(value.paperAsset, value); return classifyAgentHardPublication(payload(), value) }

test('identical assets, lecture, layout and the new asset version are allowed', () => {
  assert.equal(classifyAgentHardPublication(payload(), payload()).allowed, true)
  const result = edit((value, whole) => {
    value.analysis = { groups: ['new lecture'] }; value.layoutTree = { pages: [1, 2] }; value.paper.assetVersion = 3
    whole.analysisSidecars['reading-choice-analysis-v1.json'] = { groups: { a: 'rewritten lecture' } }
    whole.consumption.sourceAssetVersion = 3; whole.consumption.sourceAssetDigest = 'sha256:b'; whole.consumption.listeningAudio.url = '/rev-2/playback'
  })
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
    ['paper source', value => { value.paper.source = 'other' }],
    ['negation', value => { value.content.questions['question:21'].stem = "What didn't the students get?" }],
    ['affix', value => { value.content.groups['group:a'].passage.paragraphs[0].text = 'In 2019 the students recieved a prize for their homework.' }],
    ['Chinese instruction', value => { value.content.writingTasks.w.instruction = '选出错误答案' }],
    ['listening audio', (_asset, whole) => { whole.consumption.listeningAudio.sha256 = 'sha256:other' }],
    ['listening segments', (_asset, whole) => { whole.consumption.listeningAudio.segments[0].end = 6 }],
    ['writing model essay', (_asset, whole) => { whole.analysisSidecars['writing-analysis-v1.json'].tasks.w.modelAnswer = 'Dear Tom, I would like to ask you.' }],
    ['listening transcript', (_asset, whole) => { whole.analysisSidecars['listening-analysis-v1.json'].materials.m1.transcript = 'W: Where is the ball?' }],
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
  assert.equal(spellingEdit('Which statement is true?', "Which statement isn't true?"), null)
  assert.equal(spellingEdit('It is likely.', 'It is unlikely.'), null)
  assert.equal(spellingEdit('选出正确答案', '选出错误答案'), null)
})

test('the walk report is bound to the paper and revision, clean, and digested by the server', () => {
  const report = { paperId: 'paper-x', revisionId: 'rev-1', blockers: 0, layoutFailures: 0, parts: WALK_PARTS.map(([part]) => ({ part, status: 'ran' })) }
  const input = { bundleDigest: 'b', rendererBuildId: 'r', walkReport: report, walkReportSha256: digestJson(report) }
  const parsed = agentHardPublishInput(input, 'paper-x', 'rev-1')
  assert.deepEqual(parsed.publish, { intent: 'publish', targetVisibility: 'public', bundleDigest: 'b', rendererBuildId: 'r' })
  assert.throws(() => agentHardPublishInput({ ...input, targetVisibility: 'staff' }, 'paper-x', 'rev-1'), /Unsupported/u)
  assert.throws(() => agentHardPublishInput({ ...input, walkReportSha256: 'sha256:0' }, 'paper-x', 'rev-1'), /does not match/u)
  assert.throws(() => agentHardPublishInput(input, 'paper-x', 'rev-2'), error => error.code === 'AGENT_HARD_PUBLISH_WALK_MISMATCH')
  const dirty = { ...report, blockers: 1 }
  assert.throws(() => agentHardPublishInput({ ...input, walkReport: dirty, walkReportSha256: digestJson(dirty) }, 'paper-x', 'rev-1'),
    error => error.code === 'AGENT_HARD_PUBLISH_WALK_NOT_CLEAN')
  // BUB-627: a part that did not run, and a report from before the parts existed, are both refused.
  const { parts, ...old } = report
  for (const incomplete of [old, { ...report, parts: parts.with(-1, { part: 'listening', status: 'failed' }) }, { ...report, parts: parts.slice(1) }]) {
    assert.throws(() => agentHardPublishInput({ ...input, walkReport: incomplete, walkReportSha256: digestJson(incomplete) }, 'paper-x', 'rev-1'),
      error => error.code === 'AGENT_HARD_PUBLISH_WALK_INCOMPLETE')
  }
})

test('a paper that is clean but for registered site-wide layout problems is still left to the Owner', () => {
  // Owner 2026-12-08: a paper with a layout failure is not promoted by the Agent, whoever has to fix it.
  const full = buildWalkFindings({ paperId: 'paper-x', revisionId: 'rev-1', parts: WALK_PARTS.map(([part]) => ({ part, status: 'ran' })),
    rows: [{ ruleId: 'P5.options-fell-to-one-column', level: 'fail', source: 'economy8', excerpt: 'p3' }], siteRules: [{ ruleId: 'P5.options-fell-to-one-column' }] })
  assert.equal(full.clean, true)
  const report = hardPublishWalkReport(full)
  assert.throws(() => agentHardPublishInput({ bundleDigest: 'b', rendererBuildId: 'r', walkReport: report, walkReportSha256: digestJson(report) }, 'paper-x', 'rev-1'),
    error => error.code === 'AGENT_HARD_PUBLISH_WALK_NOT_CLEAN')
})
