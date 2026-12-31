import assert from 'node:assert/strict'
import test from 'node:test'
import { goldenSectionHeadingText } from './sectionHeadingText.mjs'
import { checkGoldenText } from '../paper-qa/goldenText.mjs'

test('answer-booklet section headings take the golden spacing', () => {
  assert.equal(goldenSectionHeadingText('第一节（共15小题；每小题2.5分，满分37.5分）'), '第一节 （共 15 小题；每小题 2.5 分，满分 37.5 分）')
  assert.equal(goldenSectionHeadingText('第二节（满分25分）'), '第二节 （满分 25 分）')
  assert.equal(goldenSectionHeadingText('第二节（共5小题；每小题1分，满分5分）'), '第二节 （共 5 小题；每小题 1 分，满分 5 分）')
  assert.equal(goldenSectionHeadingText('第一节短文改错（共10小题；每小题1分，满分10分）'), '第一节短文改错（共10小题；每小题1分，满分10分）')
})

test('golden headings and other lines are unchanged', () => {
  for (const line of ['第一节 （共 15 小题；每小题 2.5 分，满分 37.5 分）', '第二部分　阅读理解（共两节，满分50分）', '21-23 CBA', '']) {
    assert.equal(goldenSectionHeadingText(line), line)
  }
  assert.equal(goldenSectionHeadingText(null), null)
})

test('the golden-text heading rules find nothing on the result', () => {
  const text = ['第一节（共15小题；每小题2.5分，满分37.5分）', '第二节（满分25分）'].map(goldenSectionHeadingText).join('\n')
  assert.deepEqual(checkGoldenText(text).filter((finding) => finding.ruleId.startsWith('T5')), [])
})
