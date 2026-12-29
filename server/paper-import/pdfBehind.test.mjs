import assert from 'node:assert/strict'
import test from 'node:test'
import { accumulateChanges, behindEditions, beyondTypo, comparePrintedContent, pdfBehindRecord, pdfBindingProblem, pdfsCaughtUp } from './pdfBehind.mjs'

const digest = letter => `sha256:${letter.repeat(64)}`

test('正文里哪些算错字', () => {
  for (const [before, after] of [
    ['the goverment said', 'the government said'], ['era — students', 'era – students'], ['alot ofpeople', 'a lot of people'],
    ['it was 1. 5 metres', 'it was 1.5 metres'], ['in 2 000 cities', 'in 2000 cities'], ['He Said so', 'he said so'], ['Hello ,world', 'Hello, world'],
  ]) assert.equal(beyondTypo(before, after), null, `${before} → ${after}`)
  for (const [before, after] of [
    ['it was 1.5 metres', 'it was 15 metres'], ['at -5 degrees', 'at 5 degrees'], ['at 5 degrees', 'at −5 degrees'], ['about 30% of us', 'about 30 of us'],
    ['by 8:30 today', 'by 830 today'], ['1,000 people', '1.000 people'], ['in 1998', 'in 1988'], ['pages 3-5', 'pages 35'],
    ['he can go', 'he can not go'], ['he did go', "he didn't go"], ['now it is', 'not it is'], ['the big dog', 'the dog'], ['a dog', 'a small dog'],
    ['he bought it', 'he sold it'], ['before __41__ after', 'before __42__ after'], ['中文注释', '中文解释'],
  ]) assert.notEqual(beyondTypo(before, after), null, `${before} → ${after}`)
})

function side({ passage = 'A goverment plan.', title = 'Title', option = 'one', transcript = 'M: Hi.', figure = digest('f'), starter = 'Then he', material = 'She smild.',
  lecture = 'A goverment plan.', offset = 3, reason = '原因', role = 'body', config = { name: 'x' }, reviewedAt = '1', spelling = [], extra = [], unknown } = {}) {
  const texts = { 'config.json': config, 'spelling-review-v1.json': { reviewedAt, targets: spelling } }
  return {
    preview: {
      paperAsset: { paper: { assetVersion: 1 }, content: {
        groups: { 'group:a': { groupType: 'reading', passage: { title, paragraphs: [{ role, text: passage }] }, questions: [{ options: [option] }] },
          'group:w': { groupType: 'writing', passage: { paragraphs: [{ text: material }] } },
          'group:l': { groupType: 'listening', passage: { paragraphs: [{ text: transcript }] } } },
        writingTasks: { 'task:w': { taskType: 'continuation', groupId: 'group:w', materialText: material, starters: [starter] } } } },
      analysisSidecars: { 'reading-choice-analysis-v2.json': { quote: lecture, start: offset, reason } },
      consumption: { sourceAssetDigest: reviewedAt, mediaArtifacts: [{ sha256: figure }], ...(unknown === undefined ? {} : { unknown }) },
    },
    files: [...Object.entries(texts).map(([path, value]) => ({ path, role: path, mediaType: 'application/json', sha256: JSON.stringify(value) })), ...extra],
    read: name => JSON.stringify(texts[name]),
  }
}
const fixed = { passage: 'A government plan.', lecture: 'A government plan.', offset: 4, reviewedAt: '2',
  spelling: [{ jsonPointer: '/groups/0/blocks/0/content/0/text', decision: 'correct' }] }

test('只有正文的错字能让 PDF 后跟；没见过的差别一律当成不行', () => {
  assert.deepEqual(comparePrintedContent(side(), side()), { same: true, later: false, reasons: [], changes: [] })
  const good = comparePrintedContent(side(), side(fixed))
  assert.deepEqual([good.later, good.same, good.reasons, good.changes.map(({ before, after }) => [before, after])],
    [true, false, [], [['A goverment plan.', 'A government plan.']]])
  assert.equal(comparePrintedContent(side(), side({ material: 'She smiled.' })).later, true, '续写材料也是正文')
  for (const [name, change] of Object.entries({
    选项: { option: 'two' }, 标题: { title: 'Titel' }, 听力原文: { transcript: 'W: Hi.' }, 题图: { figure: digest('e') }, 段首句: { starter: 'Then she' }, 段落角色: { role: 'title' },
    讲评里没跟着正文的字: { lecture: 'A new plan.' }, 讲评的说明: { reason: '另一个原因' }, 没见过的字段: { unknown: 1 }, 卷名: { config: { name: 'y' } },
    别处的校对记录: { spelling: [{ jsonPointer: '/groups/0/questions/0/stem', decision: 'correct' }] },
    多一个进PDF的文件: { extra: [{ path: 'a.png', role: 'content_media', mediaType: 'image/png', sha256: '1' }] },
  })) {
    const result = comparePrintedContent(side(), side({ ...fixed, ...change }))
    assert.deepEqual([result.later, result.same, result.reasons.length > 0], [false, false, true], name)
  }
  assert.equal(comparePrintedContent(side(), side({ offset: 4 })).later, false, '正文没改，讲评的位置却变了')
})

const manifest = { paperId: 'p', inputDigest: digest('a'), analysisDigest: digest('b'), files: ['largeNoListening', 'economy8', 'answerOnly', 'analysis'].map(name => ({ path: `products/${name}.pdf` })) }
const change = { path: 'paperAsset.content.groups.group:a.passage.paragraphs[0].text', before: 'A goverment plan.', after: 'A government plan.' }
const record = pdfBehindRecord({ typesetFrom: { revisionId: 'rev-1', bundleDigest: digest('c') }, inputDigest: digest('d'), analysisDigest: digest('e'), changes: [change] })
const now = { inputDigest: digest('d'), analysisDigest: digest('e') }

test('记录存在，和「PDF 对不上现在的内容」，两样必须同时成立', () => {
  assert.equal(pdfBindingProblem(manifest, { inputDigest: digest('a'), analysisDigest: digest('b') }), null)
  assert.notEqual(pdfBindingProblem(manifest, now), null)
  const behind = { ...manifest, behind: record }
  assert.equal(pdfBindingProblem(behind, now), null)
  assert.equal(pdfBindingProblem(behind), null, '读的时候只核记录自己')
  for (const [name, value, current = now] of [
    ['内容又对上了', record, { inputDigest: digest('a'), analysisDigest: digest('b') }], ['现在的内容不是记录里的', record, { ...now, inputDigest: digest('f') }],
    ['讲评不是记录里的', record, { ...now, analysisDigest: digest('f') }], ['空记录', {}], ['null', null], ['没有改动', { ...record, changes: [] }],
    ['多一个字段', { ...record, note: 1 }], ['少了讲评校验值', (({ analysisDigest: _, ...rest }) => rest)(record)],
    ['改的不是正文', { ...record, changes: [{ ...change, path: 'paperAsset.content.groups.group:a.passage.title' }] }],
    ['改的不是错字', { ...record, changes: [{ ...change, after: 'A plan.' }] }], ['同一段写两条', { ...record, changes: [change, change] }],
  ]) assert.notEqual(pdfBindingProblem({ ...manifest, behind: value }, current), null, name)
  assert.deepEqual(behindEditions(behind), ['largeNoListening', 'economy8', 'analysis'])
  assert.equal(pdfsCaughtUp(behind, { paperId: 'p', ...now }), true)
  for (const later of [{ paperId: 'q', ...now }, { paperId: 'p', ...now, inputDigest: digest('f') }, { paperId: 'p', ...now, behind: record }]) assert.equal(pdfsCaughtUp(behind, later), false)
})

test('累计从 PDF 上印的字算起', () => {
  const again = { ...change, before: change.after, after: 'A government plan!' }
  assert.deepEqual(accumulateChanges([change], [again]), [{ ...change, after: again.after }])
  assert.deepEqual(accumulateChanges([change], [{ ...change, before: change.after, after: change.before }]), [], '改回原样就不再算')
  assert.throws(() => accumulateChanges([change], [change]), /对不上/)
})
