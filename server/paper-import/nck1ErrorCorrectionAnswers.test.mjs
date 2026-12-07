import assert from 'node:assert/strict'
import { test } from 'node:test'
import { errorCorrectionGroup } from './nck1DocxMaterializationProducer.mjs'

const answersOf = lines => {
  const issues = []
  const answerBody = lines.map((text, sourceIndex) => ({ text, sourceIndex }))
  const { answers } = errorCorrectionGroup({ paperId: 'paper-x', items: [], answerBody, documentId: 'q', answerDocumentId: 'a', issues })
  return { answers: answers.map(({ canonicalNumber, value }) => [canonicalNumber, value]), issues: issues.map(issue => issue.code) }
}

test('unlabelled error-correction key under a section heading splits consecutive numbered corrections per line', () => {
  const { answers, issues } = answersOf([
    '第一节短文改错（共10小题；每小题1分，满分10分）',
    '1. but改成and 2. me改成mine 3. 去掉the',
    '4. 将 2. 改为 second',
    '5. 1.5改成 2.5 hours',
    '6. go改为went 7. 在a前加 such',
    '8. happy→happily 9. 删除to 10. their改成there',
  ])
  assert.deepEqual(issues, [])
  assert.deepEqual(answers, [
    [1, 'but改成and'], [2, 'me改成mine'], [3, '去掉the'],
    [4, '将 2. 改为 second'], [5, '1.5改成 2.5 hours'],
    [6, 'go改为went'], [7, '在a前加 such'],
    [8, 'happy→happily'], [9, '删除to'], [10, 'their改成there'],
  ])
})

test('a heading that is not the error-correction section does not start collecting', () => {
  const { answers, issues } = answersOf(['短文改错部分说明', '1. but改成and 2. me改成mine'])
  assert.deepEqual(answers, [])
  assert.deepEqual(issues, ['NCK1_OCR_ERROR_CORRECTION_ANSWERS_INCOMPLETE'])
})
