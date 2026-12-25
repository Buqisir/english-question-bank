// 例句标词的位置（BUB-701）：规则用小例子，再拿仓库里全部词条例句和出现位置台账逐句核对。
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { locateTarget, markExample } from './exampleMark.mjs'
import { cleanExample, openOtterDictionary } from './otter.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const entry = { headword: 'ache', variants: [], forms: [{ form: 'aches' }] }
const mark = (text, start, end, extra = {}, owner = entry) => {
  const example = { text, target: { start, end }, ...extra }
  markExample(example, owner, cleanExample(text))
  return example
}
const marked = ({ text, highlightRanges }) => highlightRanges?.map(([start, end]) => [...text].slice(start, end).join(''))

test('三种偏移：没有偏的、少了题号空格的、去掉圆点的', () => {
  assert.deepEqual(marked(mark('An ache and more aches.', 17, 22)), ['aches'])
  const blank = mark('It cures muscle aches.', 23, 28)
  assert.deepEqual([marked(blank), blank.textOffset], [['aches'], 7])
  const bullet = mark('● An ache.', 5, 9)
  assert.deepEqual([bullet.text, marked(bullet), bullet.textOffset], ['An ache.', ['ache'], 2])
  assert.equal(mark('An ache.', 3, 7).textOffset, undefined)
})

test('换出来不是这个词条的词形就不写；已有的标法不动', () => {
  assert.equal(mark('The headache went away.', 8, 12).highlightRanges, undefined)
  assert.equal(mark('Nothing here at all.', 3, 7).highlightRanges, undefined)
  assert.deepEqual(mark('An ache.', 3, 7, { highlightRanges: [[0, 2]] }).highlightRanges, [[0, 2]])
  assert.deepEqual(locateTarget('Open at 9 a.m. daily.', { start: 10, end: 11 }, { headword: 'a.m.' }), [10, 14, 0])
})

test('全部词条例句：标出的字就是台账那一处的词，没有换不出来的', () => {
  const dir = path.join(root, 'server/paper-dictionary/otter-data')
  const ledger = new Map()
  const key = (paperId, groupId, id, sentence, entryId, start) => [paperId, groupId, id, sentence, entryId, start].join('|')
  for (const name of readdirSync(path.join(dir, 'occurrences'))) {
    if (!name.endsWith('.ndjson')) continue
    for (const line of readFileSync(path.join(dir, 'occurrences', name), 'utf8').split('\n')) {
      if (!line) continue
      const row = JSON.parse(line)
      ledger.set(key(row.paperId, row.groupId, row.paragraphId ?? row.questionId, row.sentence, row.entryId, row.start), row.surface)
    }
  }
  const otter = openOtterDictionary(root)
  const count = { examples: 0, shifted: 0, bullet: 0, inLedger: 0 }
  const unplaced = []
  const wrong = []
  for (const name of readdirSync(path.join(dir, 'entries'))) {
    const raw = JSON.parse(readFileSync(path.join(dir, 'entries', name), 'utf8'))
    const shown = otter.entryById(raw.entryId)
    if (shown.redirectedFrom) continue // 并进别的词条的旧词条，页面打不开
    const hadRanges = new Set(raw.senses.flatMap(sense => sense.examples.filter(example => example.highlightRanges).map(example => example.exampleId)))
    for (const sense of shown.senses) for (const example of sense.examples) {
      if (!example.target || hadRanges.has(example.exampleId)) continue
      count.examples += 1
      const words = marked(example)
      if (!words) { unplaced.push(`${raw.entryId} ${example.text}`); continue }
      const { locator, paperId, groupId } = example.source
      const surface = ledger.get(key(paperId, groupId, locator.paragraphId ?? locator.questionId, locator.sentence, raw.entryId, example.target.start))
      // 起点加上少掉的字数，要回到卷面那一句里的位置（跳回卷面用）。
      if (example.highlightRanges[0][0] + (example.textOffset ?? 0) !== example.target.start) wrong.push(`${raw.entryId} 起点 ${example.text}`)
      if (example.textOffset) count[example.textOffset >= 6 ? 'shifted' : 'bullet'] += 1
      if (surface === undefined) continue
      count.inLedger += 1
      if (surface !== words[0] && !(surface === 'a' && words[0] === 'a.m.')) wrong.push(`${raw.entryId} 台账 ${surface} 标了 ${words[0]}：${example.text}`)
    }
  }
  console.log(JSON.stringify(count))
  assert.deepEqual(unplaced, [])
  assert.deepEqual(wrong, [])
  assert.ok(count.examples > 20000)
})
