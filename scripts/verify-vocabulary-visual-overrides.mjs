#!/usr/bin/env node
// 过生词配图覆盖（server/vocabulary/visual-overrides-v1.json）：表和词书一致、图都在、不带字，
// 读词条时真的换了图：direct-sense 图单独出；sentence-scene 图连卡上例句一起换成它绑定的那句（单词纸上图和句子同时出现），
// 没覆盖的词条照旧，建生词集快照时存原样。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ensureSharedVocabularyShape, getVocabularyProgram } from '../server/vocabulary/vocabularyStore.mjs'
import { applyVocabularyVisualOverride, vocabularyVisualOverride } from '../server/vocabulary/visualOverrides.mjs'

const rootDir = path.resolve(import.meta.dirname, '..')
const run = (args) => spawnSync(process.execPath, args, { cwd: rootDir, encoding: 'utf8' })

const check = run(['scripts/word-books/build-vocabulary-visuals.mjs', '--check'])
assert.equal(check.status, 0, check.stderr || check.stdout)
console.log('PASS overrides table matches the word books (build-vocabulary-visuals --check)')

const table = JSON.parse(readFileSync(path.join(rootDir, 'server/vocabulary/visual-overrides-v1.json'), 'utf8'))
const overrides = Object.entries(table.entries)
const withText = []
assert.ok(overrides.length > 1000, 'expected the word-book images to replace most first-batch pictures')
for (const [id, override] of overrides) {
  assert.match(id, /^gaokao-frequency-\d{4}-/u)
  if (override.example) {
    assert.equal(override.binding.mode, 'sentence-scene', id)
    assert.equal(override.binding.sentenceId, `candidate-${override.example.candidateId}`, id)
    assert.ok(override.example.english && override.example.chinese, id)
    const escaped = override.example.highlight.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    assert.ok(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`, 'u').test(override.example.english), `${id}: highlight`)
  } else {
    assert.deepEqual(override.binding, { mode: 'direct-sense', displayContract: 'image_may_appear_with_headword_only' }, id)
  }
  const file = path.join(rootDir, 'app/public', override.path)
  assert.ok(existsSync(file), `${id}: ${override.path} missing`)
  if (/<(text|foreignObject)\b/u.test(readFileSync(file, 'utf8'))) withText.push(id)
  assert.ok(override.alt?.trim(), `${id}: alt`)
}
assert.equal(table.stats.words, 3000)
assert.equal(table.stats.withOwnExample + table.stats.withBoundExample + table.stats.missing, 3000)
assert.equal(table.stats.missing, table.missing.length)
// 带 <text> 的图（数字等）单词纸卡片照常显示，看图说义练习纸由前端按无字检查自己略掉；这里只防数量失控。
assert.ok(withText.length <= 20, `too many overrides with <text>: ${withText.join(', ')}`)
console.log(`PASS ${overrides.length} overrides point at public SVGs (${withText.length} carry <text>: ${withText.join(', ') || 'none'}); ${table.missing.length} words wait for the next redraw batch`)

// 纯函数：换图、保留 key、丢掉原绑定例句；sentence-scene 图把例句一起换掉（生词集快照的 exampleSelection 也跟着换）；没有覆盖的原样返回。
const oldVisual = { key: 'k', version: 'old', path: '/old.svg', alt: 'old', binding: { mode: 'sentence-scene', sentenceId: 'candidate-b', sentenceTextSha256: 'x', displayContract: 'image_and_exact_sentence_with_target_highlight' } }
const [directId, direct] = overrides.find(([, o]) => !o.example)
const directEntry = applyVocabularyVisualOverride({ id: directId, visual: { ...oldVisual, key: directId }, visualExample: { english: 'bound' }, example: { english: 'own sentence', chinese: '原句', highlight: 'own', reviewStatus: 'approved' } })
assert.equal(directEntry.visual.path, direct.path)
assert.equal(directEntry.visual.key, directId)
assert.equal(directEntry.visual.binding.mode, 'direct-sense')
assert.equal(directEntry.visualExample, undefined)
assert.equal(directEntry.example.english, 'own sentence', 'direct-sense keeps the card sentence')
const [sceneId, scene] = overrides.find(([, o]) => o.example)
const sceneEntry = applyVocabularyVisualOverride({ id: sceneId, visual: { ...oldVisual, key: sceneId }, example: { english: 'own sentence', chinese: '原句', highlight: 'own', reviewStatus: 'approved' }, exampleSelection: { candidateId: 'a', version: 'v1' } })
assert.equal(sceneEntry.visual.binding.mode, 'sentence-scene')
assert.equal(sceneEntry.visual.binding.sentenceId, `candidate-${sceneEntry.example.candidateId}`)
assert.equal(sceneEntry.example.english, scene.example.english)
assert.equal(sceneEntry.example.chinese, scene.example.chinese)
assert.equal(sceneEntry.exampleSelection.candidateId, scene.example.candidateId)
const publicEntry = applyVocabularyVisualOverride({ id: sceneId, visual: { ...oldVisual, key: sceneId } })
assert.equal(publicEntry.example, undefined, 'public dictation snapshots have no sentence to swap')
const untouched = { id: 'wanwei-0001', visual: { key: 'k', version: 'v', path: '/p.svg', alt: 'a' } }
assert.equal(applyVocabularyVisualOverride(untouched), untouched)
console.log('PASS direct-sense swaps only the picture; sentence-scene swaps picture and sentence together; other entries untouched')

// 真读库：导入 90 词金样本，经 rowToEntry 读出来的词条按表换图。
const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-vocabulary-visual-overrides-'))
try {
  const dbPath = path.join(tempRoot, 'bank.sqlite')
  const seed = new DatabaseSync(dbPath)
  ensureSharedVocabularyShape(seed)
  seed.close()
  const imported = run([
    'scripts/vocabulary/import-gaokao-frequency-program.mjs', '--golden-sample', '--publish', '--db', dbPath,
    '--learning', 'data/vocabulary/gaokao-frequency-golden-learning-reviewed-v1.json',
    '--visual', 'data/vocabulary/gaokao-frequency-golden-visual-manifest-v1.json',
    '--american-audio', 'data/vocabulary/gaokao-frequency-golden-american-audio-manifest-v1.json',
    '--british-audio', 'data/vocabulary/gaokao-frequency-golden-british-audio-manifest-v1.json',
  ])
  assert.equal(imported.status, 0, imported.stderr || imported.stdout)
  const db = new DatabaseSync(dbPath)
  try {
    const program = getVocabularyProgram(db, 'gaokao-curriculum-3000-frequency-v1')
    let swapped = 0
    for (const item of program.entries) {
      const override = vocabularyVisualOverride(item.id)
      if (!override) continue
      swapped += 1
      assert.equal(item.visual.path, override.path, item.id)
      assert.equal(item.visualExample, undefined, item.id)
      if (override.example) {
        assert.equal(item.visual.binding.mode, 'sentence-scene', item.id)
        assert.equal(item.example.english, override.example.english, item.id)
        assert.equal(item.visual.binding.sentenceId, `candidate-${item.example.candidateId}`, item.id)
      } else assert.equal(item.visual.binding.mode, 'direct-sense', item.id)
    }
    const raw = getVocabularyProgram(db, 'gaokao-curriculum-3000-frequency-v1', { includeExampleCandidates: true })
    const rawSwapped = raw.entries.filter((item) => vocabularyVisualOverride(item.id)?.path === item.visual.path && !program.entries.some((p) => p.id === item.id && p.visual.path === item.visual.path))
    assert.equal(rawSwapped.length, 0, 'set snapshots are built from the stored entry, not the override')
    // 录音同样只在读的时候换（BUB-785）：快照里存新地址的话，退回旧代码就放不出声。
    assert.ok(program.entries.some((item) => item.audioVariants.british.path.startsWith('/api/word-audio/')), 'entries read for a page play the new recordings')
    assert.equal(JSON.stringify(raw).includes('/api/word-audio/'), false, 'set snapshots keep the stored audio')
    assert.ok(swapped > 0, 'golden sample should include overridden entries')
    console.log(`PASS stored entries read through the store use the overrides (${swapped}/${program.entries.length} golden entries swapped)`)
  } finally {
    db.close()
  }
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}
