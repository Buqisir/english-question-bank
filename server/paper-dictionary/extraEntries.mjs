// 超纲词条（extra_entry，entryId 'x:<lemma>'）和游离词的原形（stray_word.lemma）。
// 词条数据离线由 ECDICT 生成（scripts/paper-dictionary/extra-entries/build-extra-entries.mjs），随部署进
// otter-data/extra-entries.json；这里只把它同步进 otter.sqlite，并给还没有原形的游离词补上原形。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { STRAY_CLASSIFIER_VERSION, createStrayClassifier, knownWordForms } from '../../shared/paper-dictionary/strayWord.mjs'
import { isStandardSearchForm } from './store.mjs'

export const EXTRA_ENTRY_SOURCE = 'ecdict'
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

// 词条和词表是随代码部署的数据，按本模块的位置找，不看 rootDir。
const here = import.meta.dirname

export function readExtraEntries() {
  return readJson(path.join(here, 'otter-data/extra-entries.json'))
}

export function createStrayLemmatizer(matchEntries) {
  const data = path.join(here, '../../shared/paper-dictionary/data')
  const classify = createStrayClassifier({
    known: knownWordForms(matchEntries, isStandardSearchForm),
    lemmas: readJson(path.join(data, 'ecdict-lemmas.json')).lemmas,
  })
  // 只有超纲词记原形（x: 词条的键）；课标词的屈折、派生、合成形记词形本身，不把 strokes 记到 strike 名下。
  // 课标只列了派生词的词根（arranged ← arrangement）记那个课标词的词头：本卷词表据此认出它已知，不当超纲词列。
  // 游离词本来就不进 occurrence，词频只算词条里认的词形，这里也不改它。
  return fold => {
    const result = classify(fold)
    if (result.kind === 'rootOfListed') return matchEntries.get(result.base)?.headword.toLowerCase() ?? fold
    return result.kind === 'offList' ? result.lemma || fold : fold
  }
}

const inTransaction = (db, action) => {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

// 文件版本变了才重写（一次约一万条，单个事务）；别的来源（以后 Agent 补的词条）不动。
export function syncExtraEntries(index, doc) {
  const db = index.db
  if (!db || index.readOnly) return { skipped: 'read-only' }
  if (index.meta('extra_entries_version') === String(doc.version)) return { skipped: 'current' }
  const now = new Date().toISOString()
  const written = inTransaction(db, () => {
    db.prepare('DELETE FROM extra_entry WHERE source = ?').run(EXTRA_ENTRY_SOURCE)
    const insert = db.prepare(`INSERT INTO extra_entry (entry_id, lemma, source, data_json, version, updated_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(entry_id) DO NOTHING`)
    let count = 0
    for (const [entryId, data] of Object.entries(doc.entries ?? {})) {
      count += Number(insert.run(entryId, data.headword, EXTRA_ENTRY_SOURCE, JSON.stringify(data), doc.version, now).changes)
    }
    index.setMeta('extra_entries_version', doc.version)
    return count
  })
  return { written }
}

// 只补 lemma 为空的游离词；同一个词形只算一次。
export function fillStrayLemmas(index, lemmatize, { limit = 5000 } = {}) {
  const db = index.db
  if (!db || index.readOnly) return { filled: 0 }
  // 分类规则或已知词表变了（升 STRAY_CLASSIFIER_VERSION）就清掉旧原形，按新规则重补。
  if (index.meta('stray_classifier_version') !== STRAY_CLASSIFIER_VERSION) {
    inTransaction(db, () => {
      db.prepare('UPDATE stray_word SET lemma = NULL').run()
      index.setMeta('stray_classifier_version', STRAY_CLASSIFIER_VERSION)
    })
  }
  const folds = db.prepare('SELECT DISTINCT fold FROM stray_word WHERE lemma IS NULL LIMIT ?').all(limit).map(row => row.fold)
  if (!folds.length) return { filled: 0 }
  return inTransaction(db, () => {
    const update = db.prepare('UPDATE stray_word SET lemma = ? WHERE fold = ? AND lemma IS NULL')
    let filled = 0
    for (const fold of folds) {
      const lemma = lemmatize(fold)
      if (lemma) filled += Number(update.run(lemma, fold).changes)
    }
    return { filled }
  })
}

export function getExtraEntry(index, entryId) {
  const row = index.db?.prepare('SELECT entry_id, lemma, source, data_json, version FROM extra_entry WHERE entry_id = ?').get(entryId)
  if (!row) return null
  return { entryId: row.entry_id, lemma: row.lemma, source: row.source, version: row.version, ...JSON.parse(row.data_json) }
}
