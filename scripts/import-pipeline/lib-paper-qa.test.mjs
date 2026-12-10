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
  assert.deepEqual(openPaperQaFailures(report, readPaperQaDecisions(file), []).map((issue) => issue.key), ['a1', 'b2'])
  writeFileSync(file, JSON.stringify({ decisions: [{ key: 'b2', decision: 'code-issue', reason: '纯答案版标题换行是渲染代码问题' }] }))
  const decisions = readPaperQaDecisions(file)
  assert.deepEqual(openPaperQaFailures(report, decisions, []).map((issue) => issue.key), ['a1'])
  const summary = summarizePaperQa(report, decisions, [])
  assert.match(summary.text, /须处理 1 处，已表态 1 处，全站代码问题 0 处（已登记，不拦），候选 1 处/u)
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
  assert.deepEqual(openPaperQaFailures(report, decisions, []).map((issue) => issue.key), ['a1'])
})

test('registered site-wide code issues are reported but never asked of a paper', () => {
  // P1 is registered for every product; T5 heading spacing only for the answer-only edition.
  assert.deepEqual(openPaperQaFailures(report, new Map()).map((issue) => issue.key), ['a1'])
  const summary = summarizePaperQa(report, new Map())
  assert.match(summary.text, /须处理 1 处，已表态 0 处，全站代码问题 1 处（已登记，不拦）/u)
  const heading = (product) => ({ key: product, ruleId: 'T5.section-heading-spacing', level: 'fail', message: '', excerpt: '', products: [{ product }] })
  assert.deepEqual(openPaperQaFailures({ issues: [heading('answerOnly'), heading('largeComplete')] }, new Map()).map((issue) => issue.key), ['largeComplete'])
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

test('A1: a proper adjective from a capitalized prompt and a sentence-initial answer pass', async () => {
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
  // answerKey.mjs exempts a capitalized hint itself since f14c6bd4; the prompt fallback in
  // dataQaIssues only ever lowers a finding, so neither reports here.
  assert.deepEqual(issues, [])
})

test('W1/W2 on the effective materialization text (太原 2025 二模 「struc k」)', async () => {
  const { dataQaIssues } = await import('./lib-paper-qa.mjs')
  const text = 'The old tree was struc k by lightning. Many problems. leaving the town.'
  const issues = dataQaIssues({ groups: [{ family: 'reading', blocks: [], questions: [], writingTask: { material: [text, text] } }], answers: [] })
  assert.deepEqual(issues.map((issue) => issue.ruleId), ['W1.split-word', 'W2.period-before-lowercase'])
})

test('T8 runs only with the base dictionary; a decided candidate is not listed again', async (t) => {
  const { withDataQa, openBaseDictionary } = await import('./lib-paper-qa.mjs')
  const { DatabaseSync } = await import('node:sqlite')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'paper-qa-w3-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'eqb-dictionary.sqlite')
  const db = new DatabaseSync(file)
  db.exec("CREATE TABLE meta (key TEXT, value TEXT); INSERT INTO meta VALUES ('schema_version', 'eqb-dictionary-v1');"
    + 'CREATE TABLE forms (form_fold TEXT, tags_json TEXT);'
    + `INSERT INTO forms VALUES ('ranger', '[]'), ('deice', '[]'), ('evervone', '["misspelling"]');`)
  db.close()
  // "ranger" and "deice" are real words the site dictionary lacks; "evervone" is marked a misspelling.
  const text = 'The ranger told everyone to deice the road, and evervone agreed.'
  const materialization = { groups: [{ family: 'reading', blocks: [], questions: [], writingTask: { material: [text] } }], answers: [] }
  const base = openBaseDictionary(file)
  t.after(() => base.close())
  const report = withDataQa({ rules: [], issues: [], products: [] }, materialization, { base })
  const w3 = report.issues.filter((issue) => issue.ruleId === 'T8.unknown-word')
  assert.deepEqual(w3.map((issue) => [issue.level, /「evervone」.*「everyone」/u.test(issue.message)]), [['candidate', true]])
  assert.deepEqual(openPaperQaFailures(report, new Map(), []), [])
  const decided = new Map([[w3[0].key, { decision: 'source-as-is' }]])
  assert.match(summarizePaperQa(report, decided, []).text, /候选 0 处/u)

  const skipped = withDataQa({ rules: [], issues: [], products: [] }, materialization, { base: openBaseDictionary(path.join(dir, 'none.sqlite')) })
  assert.equal(skipped.issues.filter((issue) => issue.ruleId === 'T8.unknown-word').length, 0)
  assert.match(summarizePaperQa(skipped, new Map(), []).text, /未跑：T8 疑似识别错字（底层词典不在本机/u)
})
