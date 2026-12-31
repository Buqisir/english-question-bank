// 獭獭短语（BUB-793）：名单、例句和图对得上，例句填空挖得出空、拼回去还是原句。
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { buildExampleCloze } from '../shared/vocabulary/exampleCloze.mjs'
import { getVocabularyDictationAnswer } from '../shared/vocabulary/wordForms.mjs'
import { buildOtterPhrasesProgram } from './vocabulary/import-otter-phrases-program.mjs'

const root = new URL('../', import.meta.url)
const { phrases } = JSON.parse(readFileSync(new URL('data/vocabulary/otter-phrases/otter-phrases-v1.json', root), 'utf8'))
const program = buildOtterPhrasesProgram(phrases)
assert.equal(program.entries.length, 801)
assert.equal(new Set(program.entries.map(({ id }) => id)).size, 801, '编号跟着短语走，不能撞')
assert.equal(program.structure.stages.reduce((total, stage) => total + stage.entryCount, 0), 801)
for (const item of phrases) {
  assert.ok(item.senses.length >= 1 && item.senses.length <= 3, item.phrase)
  assert.ok(item.audio.british && item.audio.american, `${item.phrase} 没有录音`)
  assert.equal(item.examples[0].sense, 0, `${item.phrase} 最常考的意思要有例句`)
  for (const example of item.examples) {
    if (example.picture) assert.ok(example.picture.alt && existsSync(new URL(`app/public${example.picture.path}`, root)), example.picture.path)
    const parts = buildExampleCloze(item.phrase, example)
    assert.ok(parts.some((part) => part.answer), `${item.phrase} 挖不出空：${example.english}`)
    assert.equal(parts.map((part) => part.answer ?? part.text).join(''), example.english)
  }
}

// 听写答案：括号里的 sb、sth 去掉，词和词之间还要隔开
for (const { phrase } of phrases) {
  const answer = getVocabularyDictationAnswer(phrase, 'forms', phrase)
  assert.equal(answer.replace(/\s+/gu, ''), phrase.replace(/\([^)]*\)/gu, '').replace(/\s+/gu, ''), `${phrase} → ${answer}`)
  assert.ok(phrase.replace(/\([^)]*\)/gu, ' ').trim().split(/\s+/u).length === answer.split(' ').length, `${phrase} → ${answer}`)
}
assert.equal(getVocabularyDictationAnswer('turn (sth) into', 'forms', 'turn (sth) into'), 'turn into')

const cloze = (headword, english, highlight) => buildExampleCloze(headword, { english, highlight })
  .map((part) => (part.answer ? `[${part.hint}|${part.answer}]` : part.text)).join('')
assert.equal(cloze('pick (sb/sth) up', 'I picked her up.', 'picked her up'), 'I picked her [|up].')
assert.equal(cloze('look forward to', 'We look forward to it.', 'look forward to'), 'We look [|forward] [|to] it.')
assert.equal(cloze('make sense', 'It made sense.', 'made sense'), 'It [m|made] sense.')
assert.equal(cloze('no longer', 'He no longer smokes.', 'no longer'), 'He no [l|longer] smokes.')
assert.equal(cloze('go', 'She went home.', 'went'), 'She [w|went] home.')
console.log('verify-otter-phrases-program: ok')
