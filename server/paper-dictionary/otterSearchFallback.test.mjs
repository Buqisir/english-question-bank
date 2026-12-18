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
