// 升词条共性检查（entry-lint.mjs）：规则本身 + 已提交的全部 indexTier 词条都要过（防回归）。
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { lintPromotedEntry, senseLedgerProblems, spellingVariantPairs } from './entry-lint.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const dataDir = path.join(root, 'server/paper-dictionary/otter-data')
const entriesDir = path.join(dataDir, 'entries')
const rules = (entry, options) => lintPromotedEntry(entry, options).map(problem => problem.rule)
const senseOrder = JSON.parse(readFileSync(path.join(root, 'scripts/paper-dictionary/word-breakdown/promotion-sense-order.json'), 'utf8')).words
const entry = (headword, uk, us, forms = []) => ({ entryId: `w:${headword}`, headword, kind: 'word', indexTier: 'derived',
  pronunciations: [{ pronunciationId: `w:${headword}#p-main`, ipa: { uk, us } }], forms })

test('each rule catches the error it was written for', () => {
  assert.deepEqual(rules(entry('cross-country', '/krɒsˈkʌntrɪ; (?@) ˌkrɔːs-/', '/ˌkrɔːsˈkʌntri/')), ['ipaJunk'])
  assert.deepEqual(rules(entry('notably', '/ˈnəjtbəli/', '/ˈnoʊtəbli/')), ['ipaJunk'])
  assert.deepEqual(rules(entry('mispronunciation', '/ˈmɪsprə/', '/ˌmɪsprəˌnʌnsiˈeɪʃn/')), ['ipaTruncated'])
  assert.deepEqual(rules(entry('overcharge', '/ˌəʊvəˈtʃɑːdʒ/', '/ˌoʊvəˈtʃɑːdʒ/')), ['usRhotic'])
  assert.deepEqual(rules(entry('beloved', '/bɪˈlʌvd/', '/bɪˈlʌvd/', [{ form: 'beloveder', tags: ['comparative'] }])), ['oddDegree'])
  assert.deepEqual(rules(entry('overcharge', '/ˌəʊvəˈtʃɑːdʒ/', '/ˌoʊvərˈtʃɑːrdʒ/')), [])
  assert.deepEqual(rules(entry('rainfall', '/ˈreɪnfɔːl/', '/ˈreɪnfɔːl/')), [])
  const empower = { ...entry('empower', '/ɪmˈpaʊə/', '/ɪmˈpaʊər/'), senses: [{ senseId: 'w:empower#s2', pos: 'v.' }, { senseId: 'w:empower#s1', pos: 'v.' }] }
  assert.deepEqual(rules(empower), ['senseOrder'])
  assert.deepEqual(rules(empower, { senseOrder: { empower: { order: ['w:empower#s2'] } } }), [])
  assert.deepEqual(rules({ ...empower, senses: [{ senseId: 'w:x#s3', pos: 'n.' }, { senseId: 'w:x#s1', pos: 'v.' }] }), [])
  const colourful = { entryId: 'w:colourful', headword: 'colourful', kind: 'word', indexTier: 'derived' }
  const colorful = { entryId: 'w:colorful', headword: 'colorful', kind: 'word', indexTier: 'opaque' }
  assert.deepEqual(spellingVariantPairs([colourful, colorful]), [['w:colourful', 'w:colorful']])
  assert.deepEqual(spellingVariantPairs([{ ...colourful, variants: ['colorful'] }, colorful]), [])
  assert.deepEqual(spellingVariantPairs([colourful, colorful], new Set(['w:colorful'])), [])
})

test('every committed promoted entry passes, and no British/American twin stands unmerged', () => {
  const entries = readdirSync(entriesDir).filter(file => file.startsWith('w-')).map(file => JSON.parse(readFileSync(path.join(entriesDir, file), 'utf8')))
  const redirected = new Set(Object.keys(JSON.parse(readFileSync(path.join(dataDir, 'entry-redirects.json'), 'utf8')).redirects))
  const promoted = entries.filter(item => item.indexTier && !redirected.has(item.entryId))
  assert.ok(promoted.length > 2000, `promoted entries: ${promoted.length}`)
  const bad = promoted.flatMap(item => lintPromotedEntry(item, { senseOrder }).map(problem => `${item.headword} ${problem.rule} ${problem.detail}`))
  assert.deepEqual(bad, [])
  assert.deepEqual(spellingVariantPairs(entries, redirected), [])
  // 已提交义项的 id 只增不改，新义项也要进账本（apply-entry-fixes.mjs 维护）。
  const ledger = JSON.parse(readFileSync(path.join(root, 'scripts/paper-dictionary/word-breakdown/promoted-sense-ids.json'), 'utf8')).entries
  const moves = JSON.parse(readFileSync(path.join(dataDir, 'sense-moves.json'), 'utf8')).moves
  assert.deepEqual(senseLedgerProblems(entries, ledger, redirected, moves), [])
  const missing = promoted.flatMap(item => item.senses.filter(sense => !ledger[item.entryId]?.[sense.senseId]).map(sense => sense.senseId))
  assert.deepEqual(missing, [], '新义项没进 promoted-sense-ids.json：跑 apply-entry-fixes.mjs')
})

test('a renumbered sense id is caught', () => {
  const live = { entryId: 'w:empower', senses: [{ senseId: 'w:empower#s1', pos: 'v.' }, { senseId: 'w:empower#s2', pos: 'v.' }] }
  const ledger = { 'w:empower': { 'w:empower#s1': 'v.', 'w:empower#s2': 'v.', 'w:empower#s3': 'n.' } }
  assert.deepEqual(senseLedgerProblems([live], ledger), ['w:empower#s3 不见了'])
  assert.deepEqual(senseLedgerProblems([live], ledger, new Set(), { 'w:empower#s3': 'w:empower#s2' }), [])
  assert.deepEqual(senseLedgerProblems([live], ledger, new Set(), { 'w:empower#s2': 'w:empower#s1', 'w:empower#s3': null }), ['w:empower#s2 已在 sense-moves 撤下，又被用了'])
  assert.deepEqual(senseLedgerProblems([{ ...live, senses: [{ senseId: 'w:empower#s1', pos: 'n.' }] }], { 'w:empower': { 'w:empower#s1': 'v.' } }), ['w:empower#s1 词性 v. → n.'])
})
