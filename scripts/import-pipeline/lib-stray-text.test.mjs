import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { STRAY_TEXT_RULE, planStrayText } from './lib-stray-text.mjs'
import { cutStrayText } from './repair-from-walk.mjs'

const HINT = '【此处可播放相关音频，请去附件查看】'
const STEM = '/listening/questions/0/stem'
const LEAD = '/groups/0/blocks/0/content/0/text'
const documents = (stem, lead, corrections = []) => ({
  materialization: { listening: { questions: [{ stem }] }, groups: [{ family: 'cloze', blocks: [{ blockId: 'lead', kind: 'paragraph', role: 'body', content: [{ kind: 'text', text: lead }] }] }] },
  review: { targets: [{ jsonPointer: STEM, before: stem, corrections: [] }, { jsonPointer: LEAD, before: lead, corrections }] },
  report: { entries: [{ after: HINT, materializationTarget: { jsonPointer: STEM } }, { after: '最佳选项。', materializationTarget: { jsonPointer: LEAD } },
    { after: 'I was ten.', materializationTarget: { jsonPointer: LEAD } }] },
})
const finding = detail => ({ ruleId: STRAY_TEXT_RULE, detail: { reason: '播放提示混进题干', ...detail } })
const plan = (source, detail) => planStrayText(source, finding(detail))

test('a player hint leaves the stem, and only its own correction record goes with it', () => {
  const source = documents(`What will Ann do?\n${HINT}`, 'I was ten.')
  const planned = plan(source, { jsonPointer: STEM, edge: 'end', remove: HINT })
  assert.equal(planned.materialization.listening.questions[0].stem, 'What will Ann do?')
  assert.equal(planned.review.targets[0].before, 'What will Ann do?')
  assert.deepEqual(planned.report.entries.map(entry => entry.after), ['最佳选项。', 'I was ten.'])
  assert.equal(planned.stem, 0)
  assert.equal(source.materialization.listening.questions[0].stem, `What will Ann do?\n${HINT}`)
})

test('the end of the instructions leaves the start of a passage and later corrections move with the text', () => {
  const correction = { start: 7, before: 'wos', after: 'was' }
  const planned = plan(documents('What?', '最佳选项。I wos ten.', [correction]), { jsonPointer: LEAD, edge: 'start', remove: '最佳选项。' })
  const target = planned.review.targets[1]
  assert.equal(planned.materialization.groups[0].blocks[0].content[0].text, 'I wos ten.')
  assert.equal(target.before.slice(target.corrections[0].start).startsWith('wos'), true)
})

test('a hint that is a paragraph of its own goes, and everything below moves up one', () => {
  const source = documents('What?', '最佳选项。')
  const below = '/groups/0/blocks/1/content/0/text'
  source.materialization.groups[0].blocks.push({ blockId: 'first', kind: 'paragraph', content: [{ kind: 'text', text: 'I was ten.' }] })
  source.review.targets.pop()
  source.review.targets.push({ jsonPointer: below, before: 'I was ten.', corrections: [] }, { jsonPointer: '/groups/1/blocks/1/content/0/text', before: 'B', corrections: [] })
  source.report.entries.push({ after: 'ten', materializationTarget: { jsonPointer: below } })
  source.summaries = { groups: [{ paragraphs: [{ paragraphId: 'lead' }, { paragraphId: 'first' }] }] }
  const planned = plan(source, { jsonPointer: LEAD, edge: 'start', remove: '最佳选项。' })
  assert.deepEqual(planned.materialization.groups[0].blocks.map(block => block.blockId), ['first'])
  assert.deepEqual(planned.review.targets.map(target => [target.jsonPointer, target.before]),
    [[STEM, 'What?'], [LEAD, 'I was ten.'], ['/groups/1/blocks/1/content/0/text', 'B']])
  assert.deepEqual(planned.report.entries.map(entry => [entry.after, entry.materializationTarget.jsonPointer]), [[HINT, STEM], ['ten', LEAD]])
  assert.deepEqual(planned.summaries.groups[0].paragraphs, [{ paragraphId: 'first' }])
})

test('the Chinese that opens a writing task or stands as a heading is the paper itself', () => {
  for (const change of [{ family: 'application-writing' }, { family: 'continuation-writing' }, { role: 'title' }]) {
    const source = documents('What?', '假定你是李华，')
    const [group] = source.materialization.groups
    if (change.family) group.family = change.family
    else group.blocks[0].role = change.role
    group.blocks.push({ blockId: 'first', kind: 'paragraph', role: 'body', content: [{ kind: 'text', text: 'I was ten.' }] })
    assert.match(plan(source, { jsonPointer: LEAD, edge: 'start', remove: '假定你是李华，' }).reason ?? '', /交人工/u)
  }
})

test('the command cuts several hints in one run and writes nothing where another file holds the passage', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'stray-text-'))
  const at = file => path.join(directory, file)
  const write = (file, value) => writeFileSync(at(file), JSON.stringify(value))
  const read = file => JSON.parse(readFileSync(at(file), 'utf8'))
  const [SOURCE, REVIEW, GIVENS] = ['materialization/nck1-source-materialization-v1.json', 'spelling-review-v1.json', 'writing-givens-review-v1.json']
  const run = (documentsNow = {}, lines = []) => {
    const fixed = [], skipped = []
    const strays = [{ ...finding({ jsonPointer: STEM, edge: 'end', remove: HINT }), key: 'stem' }, { ...finding({ jsonPointer: LEAD, edge: 'start', remove: '最佳选项。' }), key: 'lead' }]
    return { cut: cutStrayText({ bundle: directory, plan: { strays, lines }, documents: documentsNow, fixed, skipped }), fixed, skipped }
  }
  try {
    mkdirSync(at('materialization'))
    write('materialization/nck1-ocr-source-confirmation-v1.json', {})
    const reset = () => {
      const { materialization, review, report } = documents(`What?\n${HINT}`, '最佳选项。')
      materialization.groups[0].blocks.push({ blockId: 'first', kind: 'paragraph', role: 'body', content: [{ kind: 'text', text: 'I was ten.' }] })
      write(SOURCE, materialization)
      write(REVIEW, { ...review, targets: review.targets.slice(0, 1) })
      write('agent-ocr-correction-report-v2.json', report)
    }
    reset()
    const { cut, fixed, skipped } = run()
    assert.deepEqual([fixed, skipped, cut.map(entry => entry.targets)], [['stem', 'lead'], [], [[STEM], []]])
    assert.equal(read(SOURCE).listening.questions[0].stem, 'What?')
    assert.deepEqual(read(SOURCE).groups[0].blocks.map(block => block.blockId), ['first'])
    for (const [held, lines] of [[{ 'analysis-reading.json': { paragraphId: 'lead' } }, []], [{ 'analysis-cloze.json': { note: '见 [[lead|前文]]' } }, []], [{}, [{}]]]) {
      reset()
      const kept = run(held, lines)
      assert.deepEqual([kept.fixed, kept.skipped.map(entry => entry.key)], [['stem'], ['lead']])
      assert.equal(read(SOURCE).groups[0].blocks.length, 2)
    }
    reset()
    write(GIVENS, {})
    const bound = run()
    assert.deepEqual([bound.fixed, bound.skipped.map(entry => entry.key)], [['stem'], ['lead']])
    rmSync(at(GIVENS))
    reset()
    write('config.json', { place: '/groups/0/blocks/1' })
    assert.deepEqual(run().skipped.map(entry => entry.key), ['lead'])
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('anything that may be the paper itself is refused', () => {
  const lead = '最佳选项。I was ten.'
  const refused = [
    [documents('What?', lead), { jsonPointer: LEAD, edge: 'end', remove: 'I was ten.' }],
    [documents('What?', lead), { jsonPointer: LEAD, edge: 'start', remove: '最佳选项。I' }],
    [documents('What?', lead), { jsonPointer: LEAD, edge: 'start', remove: '最佳' , reason: 'no' }],
    [documents('What?', 'I was ten.'), { jsonPointer: LEAD, edge: 'start', remove: '最佳选项。' }],
    [documents('What?', '最佳选项。'), { jsonPointer: LEAD, edge: 'start', remove: '最佳选项。' }],
    [documents('What?', lead, [{ start: 0, before: '最佳', after: '最好' }]), { jsonPointer: LEAD, edge: 'start', remove: '最佳选项。' }],
    [documents('What?', lead), { jsonPointer: '/listening/transcript/0/text', edge: 'start', remove: '最佳选项。' }],
  ]
  for (const [source, detail] of refused) assert.match(plan(source, detail).reason ?? '', /\p{Script=Han}/u, JSON.stringify(detail))
})
