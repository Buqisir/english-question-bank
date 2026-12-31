// 獭獭 3000 词（BUB-793）：名单本身、编号，和「新模拟卷按卷名归类、按超纲词收不收」。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readingKeywords } from './vocabulary/import-otter-reading-keywords-program.mjs'
import { admitMockPaper, classifyMockPaper } from '../shared/paper-series/mockPaperClass.mjs'

const { words } = JSON.parse(readFileSync(new URL('../data/vocabulary/otter-3000/otter-3000-v1.json', import.meta.url), 'utf8'))
assert.equal(words.length, 3002)
const idOf = (word) => word.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '')
assert.equal(new Set(words.map(({ word }) => idOf(word))).size, words.length, '编号跟着单词走，不能撞')
for (const word of words) {
  if (word.base) continue
  assert.ok(word.senses.length && word.phonetics.british && word.phonetics.american && word.audio.british && word.audio.american, word.word)
  assert.ok(word.example.english.includes(word.example.highlight), word.word)
}

const kind = (paperName, paperId = 'paper-new') => classifyMockPaper({ paperId, paperName })?.key ?? null
assert.equal(kind('青岛市2027届高三第一次模拟考试英语试题'), 'city')
assert.equal(kind('浙江省镇海中学2027届高三5月模拟考试英语'), 'school')
assert.equal(kind('2027届T8联考高三英语'), 'alliance')
assert.equal(kind('山东省滨州市2027届高三第一次模拟考试'), 'otherCity')
assert.equal(kind('2027年重庆高三第一次联合诊断检测英语', 'paper-mock-kangde-2027-01'), 'otherCity')
assert.equal(kind('湖北十一校2027届高三三月月考英语试题'), 'otherAlliance')
assert.equal(kind('绍兴市柯桥区2027年1月高三英语适应性试题'), 'otherAlliance')
assert.equal(kind('2027届高三年级九月英语试卷'), null)

const admit = (paperName, offSyllabusCount) => admitMockPaper({ paperId: 'paper-new', paperName, offSyllabusCount })
assert.deepEqual(admit('浙江省镇海中学2027届高三5月模拟考试英语', 90), { key: 'school', admit: true, reason: 'featured' })
assert.equal(admit('山东省滨州市2027届高三第一次模拟考试', 40).admit, true)
assert.equal(admit('山东省滨州市2027届高三第一次模拟考试', 41).reason, 'over-limit')
assert.equal(admit('2027届高三年级九月英语试卷', 3).reason, 'unknown-name')
assert.throws(() => admit('山东省滨州市2027届高三第一次模拟考试'))
// 獭獭阅读关键词：1,100 个，20 个一组，都在 3000 词里，不和小学词重复。
const keywords = readingKeywords().map(({ word }) => word)
assert.equal(keywords.length, 1100)
assert.equal(new Set(keywords.map(idOf)).size, 1100)
const primary = new Set(JSON.parse(readFileSync(new URL('../data/vocabulary/primary/primary-words-v1.json', import.meta.url), 'utf8')).words.map(({ word }) => word.toLowerCase()))
assert.deepEqual(keywords.filter((word) => primary.has(word)), [])
console.log('verify-otter-3000-program: ok')
