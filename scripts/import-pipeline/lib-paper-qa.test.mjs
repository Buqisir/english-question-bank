import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { openPaperQaFailures, readPaperQaDecisions, runPaperQa, summarizePaperQa } from './lib-paper-qa.mjs'

const report = {
  issues: [
    { key: 'a1', ruleId: 'T1.straight-double-quote', level: 'fail', message: '直双引号', excerpt: 'said, "Go', products: [{ product: 'largeComplete', page: 3 }] },
    { key: 'b2', ruleId: 'P1.orphan-chars', level: 'fail', message: '标题末行只剩「题」', excerpt: '题', products: [{ product: 'answerOnly', page: 1 }] },
    { key: 'c3', ruleId: 'S1.paragraph-split', level: 'candidate', message: '疑似误拆段', excerpt: 'were able ⏎ to', products: [{ product: 'economy8' }] },
  ],
}

test('a fail blocks until decided with a reason; candidates never block', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'paper-qa-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'paper-qa-decisions.json')
  assert.deepEqual(openPaperQaFailures(report, readPaperQaDecisions(file)).map((issue) => issue.key), ['a1', 'b2'])
  writeFileSync(file, JSON.stringify({ decisions: [{ key: 'b2', decision: 'code-issue', reason: '纯答案版标题换行是渲染代码问题' }] }))
  const decisions = readPaperQaDecisions(file)
  assert.deepEqual(openPaperQaFailures(report, decisions).map((issue) => issue.key), ['a1'])
  const summary = summarizePaperQa(report, decisions)
  assert.match(summary.text, /须处理 1 处，已表态 1 处，候选 1 处/u)
  assert.match(summary.text, /T1\.straight-double-quote ×1/u)
  writeFileSync(file, JSON.stringify({ decisions: [{ key: 'a1', decision: 'fixed', reason: 'x' }] }))
  assert.throws(() => readPaperQaDecisions(file), /source-as-is 或 code-issue/u)
  writeFileSync(file, JSON.stringify({ decisions: [{ key: 'a1', decision: 'source-as-is', reason: ' ' }] }))
  assert.throws(() => readPaperQaDecisions(file), /reason/u)
})

test('missing or non-PDF products are listed as skipped, and the lecture is never checked', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'paper-qa-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, 'products'))
  writeFileSync(path.join(dir, 'products/economy8.pdf'), '{"fixture":true}')
  const result = runPaperQa({ paperDir: dir, products: ['largeComplete', 'economy8', 'analysis'] })
  assert.deepEqual(result.products, [])
  assert.deepEqual(result.skipped, ['largeComplete', 'economy8'])
  assert.deepEqual(result.issues, [])
  assert.match(summarizePaperQa(result, new Map()).text, /跳过（缺文件或不是 PDF）：largeComplete、economy8/u)
})

test('a rule-wide decision covers every spot of that rule', () => {
  const decisions = new Map([['rule:P1.orphan-chars', { decision: 'code-issue', reason: '渲染代码问题，另有工单' }]])
  assert.deepEqual(openPaperQaFailures(report, decisions).map((issue) => issue.key), ['a1'])
})

test('A1 on the effective materialization: a grammar answer capitalized mid-sentence', async () => {
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const materialization = {
    groups: [{ family: 'grammar-fill', blocks: [{ kind: 'paragraph', content: [
      { kind: 'text', text: 'The trip, ' }, { kind: 'blank_ref', blankId: 'b60' }, { kind: 'text', text: ' (compare) with last year, was cheap. ' },
      { kind: 'blank_ref', blankId: 'b61' }, { kind: 'text', text: ' (we) went home.' },
    ] }], questions: [
      { questionId: 'q60', canonicalNumber: 60, blankId: 'b60' }, { questionId: 'q61', canonicalNumber: 61, blankId: 'b61' },
    ] }],
    answers: [{ questionId: 'q60', value: 'Compared' }, { questionId: 'q61', value: 'We' }],
  }
  const issues = dataQaIssues(materialization)
  assert.deepEqual(issues.map((issue) => [issue.ruleId, issue.level, issue.products[0].product]),
    [['A1.grammar-answer-capitalized-mid-sentence', 'fail', 'data']])
  assert.match(issues[0].message, /compared/u)
})

test('A1: a proper adjective from a capitalized prompt is only a candidate; sentence-initial answers pass', async () => {
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const issues = dataQaIssues({
    groups: [{ family: 'grammar-fill', blocks: [{ kind: 'paragraph', content: [
      { kind: 'text', text: 'He loves ' }, { kind: 'blank_ref', blankId: 'b56' }, { kind: 'text', text: ' (China) food. ' },
      { kind: 'blank_ref', blankId: 'b57' }, { kind: 'text', text: ' (what) a day!' },
    ] }], questions: [
      { questionId: 'q56', canonicalNumber: 56, blankId: 'b56', prompt: 'China' },
      { questionId: 'q57', canonicalNumber: 57, blankId: 'b57', prompt: 'what' },
    ] }],
    answers: [{ questionId: 'q56', value: 'Chinese' }, { questionId: 'q57', value: 'What' }],
  })
  assert.deepEqual(issues.map((issue) => [issue.ruleId, issue.level]), [['A1.grammar-answer-capitalized-mid-sentence', 'candidate']])
  assert.doesNotMatch(issues[0].message, /chinese/u)
})
