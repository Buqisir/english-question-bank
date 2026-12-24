#!/usr/bin/env node
// 讲评里的原卷范文（BUB-667）：存进材料时按印刷折行断开，读出时按 source-references 的整段接回来；存着的文件不动。
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { wholeEssayParagraphs, writingAnalysisForReading } from '../shared/writing/essayParagraphs.mjs'
import { loadGroupOfficialModelAnswers } from '../server/draft-paper/analysisText.mjs'
import { sendPaperAssetStatic } from '../server/paper-import/paperAssetStatic.mjs'

const essay = 'Dear Sam,\nI’m writing to ask for a well-\nknown book, which I\nhave wanted.\nThank you.\nYours,\nLi Hua'
// 原稿里是直撇号：标点不同不影响找段，读出来仍用审过的弯撇号。
const paragraphs = ['Dear Sam,', "I'm writing to ask for a well-known book, which I have wanted.", 'Thank you.', 'Yours,', 'Li Hua']
const whole = 'Dear Sam,\nI’m writing to ask for a well-known book, which I have wanted.\nThank you.\nYours,\nLi Hua'

test('joins only the breaks inside a declared paragraph', () => {
  assert.equal(wholeEssayParagraphs(essay, paragraphs), whole)
  assert.equal(wholeEssayParagraphs(whole, paragraphs), whole)
  // 中文折行接上不留空格；整段自己有空格的地方才留。
  assert.equal(wholeEssayParagraphs('我们一起去公\n园玩。', ['我们一起去公园玩。']), '我们一起去公园玩。')
  // 印刷断词接上会像错字，照旧分两行；整段自己有连字符的照接（上面的 well-known）。
  assert.equal(wholeEssayParagraphs('more infor-\nmation', ['more information']), 'more infor-\nmation')
  // 两个 UTF-16 单位的字母不会把位置带偏。
  assert.equal(wholeEssayParagraphs('𝐀 b c\nd e', ['𝐀 b c d e']), '𝐀 b c d e')
})

test('a paragraph that is missing, reworded or printed twice keeps its lines', () => {
  assert.equal(wholeEssayParagraphs(essay, []), essay)
  assert.equal(wholeEssayParagraphs(essay, ['I am writing to ask for a well-known book, which I have wanted.']), essay)
  const twice = 'We went\nhome.\nWe went\nhome.'
  assert.equal(wholeEssayParagraphs(twice, ['We went home.']), twice)
})

const analysis = () => ({ schemaVersion: 'writing-analysis-v1', groups: {
  g1: { writing: { taskType: 'application', modelAnswer: 'a\nb', officialModelAnswer: essay } },
  g2: { writing: { taskType: 'continuation' } },
} })
const references = (extra = {}) => ({ groups: [{ groupId: 'g1', essays: { entries: [
  { blocks: paragraphs.map(text => ({ kind: 'paragraph', paragraph: { text } })), ...extra },
] } }] })

test('the lecture is copied, not edited; unofficial essays do not count', () => {
  const stored = analysis()
  const read = writingAnalysisForReading(stored, () => references())
  assert.equal(read.groups.g1.writing.officialModelAnswer, whole)
  assert.equal(read.groups.g1.writing.modelAnswer, 'a\nb')
  assert.deepEqual(stored, analysis())
  assert.equal(writingAnalysisForReading(stored, () => references({ provenance: 'unofficial' })), stored)
  assert.equal(writingAnalysisForReading(stored, () => null), stored)
  assert.equal(writingAnalysisForReading(null, () => references()), null)
  // 形状不对的 source-references 不能让讲评打不开；没有换行就不去读它。
  for (const bad of [{ groups: [null] }, { groups: [{ groupId: 'g1', essays: { entries: [null] } }] }, references({ blocks: [{ kind: 'paragraph' }] })]) {
    assert.equal(writingAnalysisForReading(stored, () => bad), stored)
  }
  const flat = { groups: { g1: { writing: { officialModelAnswer: 'One line.' } } } }
  assert.equal(writingAnalysisForReading(flat, () => assert.fail('not read')), flat)
})

test('the page route and the teacher print give the same whole paragraphs', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'essay-paragraphs-'))
  try {
    const dir = path.join(root, 'paper-x', 'versions', 'v1')
    const file = path.join(dir, 'analyses/writing-analysis-v1.json')
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(analysis()))
    const get = () => {
      let head, body
      sendPaperAssetStatic({ method: 'GET', headers: {} }, { writeHead(_status, headers) { head = headers }, end(bytes) { body = bytes } },
        '/paper-assets/paper-x/versions/v1/analyses/writing-analysis-v1.json', root, 'private, no-cache')
      assert.equal(Number(head['content-length']), body.length)
      return body
    }
    // 没有 source-references 的旧卷照原字节送。
    assert.deepEqual(get(), readFileSync(file))
    writeFileSync(path.join(dir, 'source-references-v1.json'), JSON.stringify(references()))
    assert.equal(JSON.parse(get()).groups.g1.writing.officialModelAnswer, whole)
    assert.equal(readFileSync(file, 'utf8'), JSON.stringify(analysis()), 'the stored file is untouched')

    const row = { version_name: 'v1', source_asset_version: 1, publication_digest: 'digest', is_current: 1, visibility: 'staff' }
    const reader = { resolveReadableBinding: () => row }
    const canonicalConsumption = { paperId: 'paper-x', sourceAssetVersion: 1, publicationDigest: 'digest', selections: [{ groupIds: ['g1'] }] }
    const items = [{ detail: { id: 'g1', groupType: 'writing', questions: [] } }]
    assert.equal(loadGroupOfficialModelAnswers(items, { paperAssetsDir: root, canonicalConsumption, reader }).get('g1'), whole)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
