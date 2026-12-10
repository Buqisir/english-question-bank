// 超纲词分类：课标 3100 词 + 构词法（课标附录 2 说明 6）+ ECDICT 词形还原。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createStrayClassifier, curriculumWords, knownWordForms } from '../shared/paper-dictionary/strayWord.mjs'
import { readMatchEntries } from '../server/paper-dictionary/otterIndexer.mjs'
import { isStandardSearchForm } from '../server/paper-dictionary/store.mjs'

const rootDir = new URL('..', import.meta.url).pathname
const readJson = path => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))
const curriculumDoc = readJson('shared/paper-dictionary/data/curriculum-3100.json')
const lemmaDoc = readJson('shared/paper-dictionary/data/ecdict-lemmas.json')

assert.ok(curriculumDoc.items.length >= 3000, 'curriculum list parsed')
assert.match(lemmaDoc.source, /ECDICT/u)
const curriculum = curriculumWords(curriculumDoc)
for (const word of ['abandon', 'mum', 'mom', 'colour', 'color']) assert.ok(curriculum.has(word), word)

const classify = createStrayClassifier({
  known: knownWordForms(readMatchEntries(rootDir), isStandardSearchForm),
  curriculum,
  lemmas: lemmaDoc.lemmas,
})
const expect = {
  "can't": 'contraction', "author's": 'contraction',
  shots: 'inflection',
  carefully: 'derivation', unexpected: 'derivation', importance: 'derivation', happily: 'derivation', probable: 'derivation',
  wildlife: 'compound', textbook: 'compound', 'one-hour': 'compound', 'counter-reaction': 'compound',
  exact: 'derivation', revenue: 'offList', bottleneck: 'offList', moderate: 'offList', shed: 'offList', stove: 'offList',
  envisioning: 'offList', commissioned: 'offList', rep: 'offList', restorations: 'derivation',
}
const wrong = Object.entries(expect).filter(([word, kind]) => classify(word).kind !== kind).map(([word]) => `${word} → ${JSON.stringify(classify(word))}`)
assert.deepEqual(wrong, [])
assert.equal(classify('counter-reaction').base, 'w:reaction')
assert.equal(classify('importance').base, 'w:important')
assert.deepEqual(classify('Bottlenecks'), { kind: 'offList', lemma: 'bottleneck', base: null, entryId: 'x:bottleneck' })
console.log(`ok stray-word classifier (${Object.keys(expect).length} cases)`)
