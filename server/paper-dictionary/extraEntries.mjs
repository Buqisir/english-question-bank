// 超纲词条（extra_entry，entryId 'x:<lemma>'）和游离词的原形（stray_word.lemma）。
// 词条数据离线由 ECDICT 生成（scripts/paper-dictionary/extra-entries/build-extra-entries.mjs），随部署进
// otter-data/extra-entries.json；这里只把它同步进 otter.sqlite，并给还没有原形的游离词补上原形。
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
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
  const known = knownWordForms(matchEntries, isStandardSearchForm)
  const classify = createStrayClassifier({ known, lemmas: readJson(path.join(data, 'ecdict-lemmas.json')).lemmas })
  const lemmatize = lemmatizerOf(classify, matchEntries)
  lemmatize.lexicon = lexiconDigest(known, matchEntries)
  return lemmatize
}

// The same for the server: reads the lemma file asynchronously and gives the event loop back between the
// three steps that build it (each some 10–20 ms).
export async function createStrayLemmatizerAsync(matchEntries, { pause = () => new Promise(resolve => setImmediate(resolve)),
  waited = () => {} } = {}) {
  const text = await readFile(path.join(here, '../../shared/paper-dictionary/data/ecdict-lemmas.json'), 'utf8')
  waited()
  const lemmas = JSON.parse(text).lemmas
  await pause()
  const known = knownWordForms(matchEntries, isStandardSearchForm)
  await pause()
  const lemmatize = lemmatizerOf(createStrayClassifier({ known, lemmas }), matchEntries)
  await pause()
  lemmatize.lexicon = lexiconDigest(known, matchEntries)
  return lemmatize
}

// What a stray's lemma depends on besides the classifier rules: the known forms (which entries are listed, their
// forms, the phrase spellings) and the headwords a rootOfListed lemma takes. An entry change that only rebuilds
// some papers can still change the lemma of strays in others, so a new digest relemmas every stray.
function lexiconDigest(known, matchEntries) {
  const plain = value => value instanceof Map ? [...value].map(([key, item]) => [key, plain(item)]).sort()
    : value instanceof Set ? [...value].sort()
      : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, plain(value[key])])) : value
  const hash = createHash('sha256')
  hash.update(JSON.stringify([...known].sort()))
  hash.update(JSON.stringify(plain({ nounOnlyEntries: known.nounOnlyEntries, phraseForms: known.phraseForms })))
  hash.update(JSON.stringify([...new Set(known.values())].sort().map(id => [id, matchEntries.get(id)?.headword ?? null])))
  return hash.digest('hex').slice(0, 12)
}

// 只有超纲词记原形（x: 词条的键）；课标词的屈折、派生、合成形记词形本身，不把 strokes 记到 strike 名下。
// 课标只列了派生词的词根（arranged ← arrangement）记那个课标词的词头：本卷词表据此认出它已知，不当超纲词列。
// 游离词本来就不进 occurrence，词频只算词条里认的词形，这里也不改它。
function lemmatizerOf(classify, matchEntries) {
  return fold => {
    const result = classify(fold)
    // 看覆盖归类：短语写法（phraseForm）的原形照旧，和没有短语词条时一样。
    if (result.coverage === 'rootOfListed') return matchEntries.get(result.coverageBase)?.headword.toLowerCase() ?? fold
    return result.coverage === 'offList' ? result.lemma || fold : fold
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

const drain = steps => {
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

// 每个事务写这么多行（或这么多个词形），之间 yield：服务端在两步之间把事件循环让出去。
const STEP_ROWS = 500
const STEP_FOLDS = 200
// Longest a step of the lemma fill keeps its transaction (and the writer thread) before yielding.
const STEP_MS = 5

// 文件版本变了才重写（一次约一万条）；别的来源（以后 Agent 补的词条）不动。
export function syncExtraEntries(index, doc) {
  return drain(syncExtraEntriesSteps(index, doc))
}

// 分事务写：先按新文件逐批覆盖本来源的行，最后一步删掉新文件里没有的旧行并记下版本。中途读到的是新旧混合，
// 每一条本身完整；中断后版本没记，下一轮从头再来。
export function* syncExtraEntriesSteps(index, doc) {
  const db = index.db
  if (!db || index.readOnly) return { skipped: 'read-only' }
  if (index.meta('extra_entries_version') === String(doc.version)) return { skipped: 'current' }
  const now = new Date().toISOString()
  const upsert = db.prepare(`INSERT INTO extra_entry (entry_id, lemma, source, data_json, version, updated_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(entry_id) DO UPDATE SET lemma = excluded.lemma, data_json = excluded.data_json,
      version = excluded.version, updated_at = excluded.updated_at WHERE extra_entry.source = excluded.source`)
  const entries = Object.entries(doc.entries ?? {})
  let written = 0
  for (let at = 0; at < entries.length; at += STEP_ROWS) {
    written += inTransaction(db, () => {
      let count = 0
      for (const [entryId, data] of entries.slice(at, at + STEP_ROWS)) {
        count += Number(upsert.run(entryId, data.headword.toLowerCase(), EXTRA_ENTRY_SOURCE, JSON.stringify(data), doc.version, now).changes)
      }
      return count
    })
    yield
  }
  inTransaction(db, () => {
    db.prepare('DELETE FROM extra_entry WHERE source = ? AND version IS NOT ?').run(EXTRA_ENTRY_SOURCE, doc.version)
    index.setMeta('extra_entries_version', doc.version)
  })
  return { written }
}

// 只补 lemma 为空的游离词；同一个词形只算一次。
export function fillStrayLemmas(index, lemmatize, options) {
  return drain(fillStrayLemmasSteps(index, lemmatize, options))
}

// 分事务补，每步 STEP_FOLDS 个词形。分类规则或已知词表变了（升 STRAY_CLASSIFIER_VERSION）就按新规则把所有
// 词形的原形重写一遍：按词形顺序走，进度记在 meta 里，中断了下一轮接着走，走完才记下新版本。
export function* fillStrayLemmasSteps(index, lemmatize, { limit = 5000 } = {}) {
  const db = index.db
  if (!db || index.readOnly) return { filled: 0 }
  let filled = 0
  // The rules' version and the known-word lexicon together (a lemmatizer without a digest: the rules alone).
  const version = lemmatize.lexicon ? `${STRAY_CLASSIFIER_VERSION}:${lemmatize.lexicon}` : STRAY_CLASSIFIER_VERSION
  if (index.meta('stray_classifier_version') !== version) {
    const next = db.prepare('SELECT DISTINCT fold FROM stray_word WHERE fold > ? ORDER BY fold LIMIT ?')
    // 原形没变的行不重写：版本升级多半只动少数词形，这样一遍走下来只剩每步一次断点 meta 的小写入，不往 WAL 写全库。
    const rewrite = db.prepare('UPDATE stray_word SET lemma = ? WHERE fold = ? AND lemma IS NOT ?')
    // 断点记成「版本 + 词形」：中途又升了一次版本就从头走，不接着上一版的断点。
    const saved = index.meta('stray_relemma_cursor')
    const prefix = `${version}\u001f`
    let cursor = saved?.startsWith(prefix) ? saved.slice(prefix.length) : ''
    for (;;) {
      const folds = next.all(cursor, STEP_FOLDS).map(row => row.fold)
      if (!folds.length) break
      // A step also ends at STEP_MS (a cold disk made one 200-form step hold the writer thread for 604 ms).
      filled += inTransaction(db, () => {
        let changes = 0
        const started = performance.now()
        for (const fold of folds) {
          const lemma = lemmatize(fold) || null
          changes += Number(rewrite.run(lemma, fold, lemma).changes)
          cursor = fold
          if (performance.now() - started >= STEP_MS) break
        }
        index.setMeta('stray_relemma_cursor', prefix + cursor)
        return changes
      })
      yield
    }
    inTransaction(db, () => {
      index.setMeta('stray_classifier_version', version)
      db.prepare("DELETE FROM meta WHERE key = 'stray_relemma_cursor'").run()
    })
  }
  // Strays get their lemma when a paper is indexed; papers written without one set stray_lemmas_missing. A file
  // that never had the mark is walked once, a batch of rows per step (a single scan for missing lemmas held
  // production's event loop for over a second).
  const missing = index.meta('stray_lemmas_missing')
  if (missing === '0') return { filled }
  const folds = []
  // Walked in pages of the fold index whatever the mark says: the one query for missing lemmas scans the whole
  // table at once (no index on lemma).
  {
    const batch = db.prepare('SELECT fold, lemma FROM stray_word WHERE fold > ? ORDER BY fold, lemma IS NULL DESC LIMIT 2000')
    let after = ''
    for (;;) {
      const rows = batch.all(after)
      if (!rows.length) break
      for (const row of rows) if (row.lemma === null && folds.at(-1) !== row.fold) folds.push(row.fold)
      // Rows of one fold may straddle two batches: continue after the last whole fold. A fold's rows without a
      // lemma come first, so a fold longer than a batch is still seen.
      const last = rows.at(-1).fold
      after = rows.length < 2000 || rows[0].fold === last ? last : rows.findLast(row => row.fold !== last).fold
      if (rows.length < 2000) break
      if (folds.length >= limit) break
      yield
    }
  }
  const update = db.prepare('UPDATE stray_word SET lemma = ? WHERE fold = ? AND lemma IS NULL')
  const chosen = [...new Set(folds)].slice(0, limit)
  for (let at = 0; at < chosen.length;) {
    filled += inTransaction(db, () => {
      let changes = 0
      const started = performance.now()
      for (const fold of chosen.slice(at, at + STEP_FOLDS)) {
        const lemma = lemmatize(fold)
        if (lemma) changes += Number(update.run(lemma, fold).changes)
        at++
        if (performance.now() - started >= STEP_MS) break
      }
      return changes
    })
    yield
  }
  // Every fold seen got its lemma (or has none to get): nothing to look for until a paper sets the mark again.
  // Only if no paper set the mark again between the steps above.
  if (chosen.length < limit && index.meta('stray_lemmas_missing') === missing) index.setMeta('stray_lemmas_missing', '0')
  return { filled }
}

export function getExtraEntry(index, entryId) {
  const row = index.db?.prepare('SELECT entry_id, lemma, source, data_json, version FROM extra_entry WHERE entry_id = ?').get(entryId)
  if (!row) return null
  return { entryId: row.entry_id, lemma: row.lemma, source: row.source, version: row.version, ...JSON.parse(row.data_json) }
}
