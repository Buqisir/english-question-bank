// 查词落空后的两条回退（BUB-518，规划线程 12-16）：写法变体（e-mail → email）、只作为短语开头的词（according → according to）。
// 用仓库里的真词条跑。
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { openOtterDictionary } from './otter.mjs'

const otter = openOtterDictionary(path.resolve(import.meta.dirname, '../..'))

test('连字符、空格写法不同的同一个词回退到已有单词词条', () => {
  assert.equal(otter.search('e-mail', null)?.entryId, 'w:email')
  // 只认词头和变体本身：built-in 不落到短语 build in，start-up 不落到 start (sth) up
  assert.equal(otter.search('built-in', null), null)
  assert.equal(otter.search('startup', null), null)
})

test('只作为短语开头出现的词进那条短语', () => {
  assert.equal(otter.search('according', null)?.entryId, 'w:according-to')
  assert.equal(otter.search('xyzzyq', null), null)
})

test('连字符词落到动词短语上不给短语释义，同一串词的固定短语照常给（BUB-401，规划线程 12-17）', () => {
  for (const word of ['hands-on', 'follow-up', 'real-time', 'worn-out', 'made-up', 'broken-down', 'write-up', 'plug-in', 'cut-down', 'call-in']) {
    assert.equal(otter.search(word, null), null, word)
  }
  assert.equal(otter.search('long-term', null)?.entryId, 'w:long-term')
  assert.equal(otter.search('face-to-face', null)?.entryId, 'w:face-to-face')
  assert.equal(otter.search('step-by-step', null)?.entryId, 'w:step-by-step')
  // 不带连字符的照旧：follow up 还是动词短语
  assert.equal(otter.search('follow up', null)?.entryId, 'w:follow-up')
})
