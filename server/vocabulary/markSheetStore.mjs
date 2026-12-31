import { createHash } from 'node:crypto'
import { MARK_SHEET_PAGE_SIZE } from '../../shared/vocabulary/markSheet.mjs'
import { VocabularyStoreError, ensureUserVocabularyShape, getVocabularySet } from './vocabularyStore.mjs'

// 听写纸打勾、拍照记错词（BUB-793）。只加两张新表，不动旧的听写和词义记录。
const CROP_MAX_BYTES = 60_000

function ensureMarkSheetShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS vocabulary_mark_sheets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      program_id TEXT NOT NULL,
      set_id TEXT NOT NULL,
      title TEXT NOT NULL,
      entries_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vocabulary_mark_results (
      sheet_id TEXT NOT NULL REFERENCES vocabulary_mark_sheets(id) ON DELETE CASCADE,
      entry_id TEXT NOT NULL,
      spelling_wrong INTEGER NOT NULL CHECK (spelling_wrong IN (0, 1)),
      meaning_wrong INTEGER NOT NULL CHECK (meaning_wrong IN (0, 1)),
      wrong_spelling TEXT NOT NULL DEFAULT '',
      crop BLOB,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY(sheet_id, entry_id)
    );
    CREATE INDEX IF NOT EXISTS idx_vocabulary_mark_sheets_student
      ON vocabulary_mark_sheets(user_id, student_id, program_id);
  `)
}

const meaningOf = (entry) => (entry.teachingSenses?.length ? entry.teachingSenses : entry.sourceMeanings ?? []).join('；')

/** 同一组词、同一天、同样的顺序，没批改前重下几次都是同一张；批改过再下就是新的一次，不盖掉上次的记录。 */
export function saveMarkSheet(db, userId, vocabularySet, { title, entries }) {
  ensureMarkSheetShape(db)
  const recorded = db.prepare('SELECT 1 FROM vocabulary_mark_results WHERE sheet_id = ? LIMIT 1')
  let id
  for (let round = 0; round === 0 || recorded.get(id); round += 1) {
    id = createHash('sha256')
      .update(JSON.stringify([userId, vocabularySet.id, title, entries.map((entry) => entry.id), round]))
      .digest('hex').slice(0, 20)
  }
  db.prepare(`
    INSERT INTO vocabulary_mark_sheets (id, user_id, student_id, program_id, set_id, title, entries_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING
  `).run(id, userId, vocabularySet.studentId, vocabularySet.programId, vocabularySet.id, title,
    JSON.stringify(entries.map((entry) => ({ id: entry.id, headword: entry.headword, meaning: meaningOf(entry) }))),
    new Date().toISOString())
  return id
}

function readSheetRow(db, userId, sheetId) {
  ensureMarkSheetShape(db)
  const row = db.prepare('SELECT * FROM vocabulary_mark_sheets WHERE id = ? AND user_id = ?').get(sheetId, userId)
  if (!row) throw new VocabularyStoreError('没有这张听写纸，请用打印它的账号登录。', 404, 'vocabulary_mark_sheet_not_found')
  return row
}

const cropUrl = (crop) => (crop ? `data:image/jpeg;base64,${Buffer.from(crop).toString('base64')}` : null)

export function getMarkSheet(db, userId, sheetId) {
  const row = readSheetRow(db, userId, sheetId)
  const results = new Map(db.prepare('SELECT * FROM vocabulary_mark_results WHERE sheet_id = ?').all(row.id)
    .map((result) => [result.entry_id, result]))
  return {
    id: row.id,
    title: row.title,
    setTitle: getVocabularySet(db, userId, row.set_id).title,
    studentName: db.prepare('SELECT display_name FROM vocabulary_students WHERE id = ? AND user_id = ?')
      .get(row.student_id, userId)?.display_name ?? '',
    entries: JSON.parse(row.entries_json).map((entry) => {
      const result = results.get(entry.id)
      return {
        ...entry,
        result: result ? {
          spellingWrong: result.spelling_wrong === 1,
          meaningWrong: result.meaning_wrong === 1,
          wrongSpelling: result.wrong_spelling,
          crop: cropUrl(result.crop),
        } : null,
      }
    }),
  }
}

function readCrop(value) {
  if (value == null) return null
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/u.exec(String(value))
  const bytes = match ? Buffer.from(match[1], 'base64') : null
  if (!bytes || bytes.length > CROP_MAX_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new VocabularyStoreError('错词照片无效，请重拍。', 400, 'invalid_vocabulary_mark_crop')
  }
  return bytes
}

/** 存一页：这一页的词要给全。同一页再拍一次就盖掉上一次的。 */
export function saveMarkSheetPage(db, userId, sheetId, input = {}) {
  const row = readSheetRow(db, userId, sheetId)
  const page = Number(input.page)
  const entries = JSON.parse(row.entries_json).slice((page - 1) * MARK_SHEET_PAGE_SIZE, page * MARK_SHEET_PAGE_SIZE)
  const results = new Map((Array.isArray(input.results) ? input.results : []).map((result) => [result?.entryId, result]))
  if (!Number.isInteger(page) || page < 1 || !entries.length || results.size !== entries.length
    || entries.some((entry) => !results.has(entry.id))) {
    throw new VocabularyStoreError('这一页的词对不上，请重拍。', 400, 'invalid_vocabulary_mark_page')
  }
  const rows = entries.map((entry) => {
    const result = results.get(entry.id)
    const spellingWrong = result.spellingWrong === true
    return [entry.id, spellingWrong ? 1 : 0, result.meaningWrong === true ? 1 : 0,
      spellingWrong ? String(result.wrongSpelling ?? '').trim().slice(0, 80) : '',
      spellingWrong ? readCrop(result.crop) : null]
  })
  const recordedAt = new Date().toISOString()
  db.exec('BEGIN')
  try {
    const save = db.prepare(`
      INSERT INTO vocabulary_mark_results
        (sheet_id, entry_id, spelling_wrong, meaning_wrong, wrong_spelling, crop, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(sheet_id, entry_id) DO UPDATE SET
        spelling_wrong = excluded.spelling_wrong, meaning_wrong = excluded.meaning_wrong,
        wrong_spelling = excluded.wrong_spelling, crop = excluded.crop, recorded_at = excluded.recorded_at
    `)
    for (const values of rows) save.run(row.id, ...values, recordedAt)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return getMarkSheet(db, userId, sheetId)
}

/** 看词说意（认词复习）的记录并成一词一天一条，当天错过就算错：后来再对是刚看过答案。 */
function readRecallDays(db, userId, studentId, programId) {
  const rows = db.prepare(`
    SELECT records.id AS record_id, records.recall_date AS date,
      COALESCE(records.completed_at, records.updated_at) AS recorded_at, entries.entry_id, entries.result
    FROM vocabulary_meaning_recall_records AS records
    JOIN vocabulary_meaning_recall_record_entries AS entries ON entries.record_id = records.id
    WHERE records.user_id = ? AND records.student_id = ? AND records.program_id = ?
      AND records.status = 'completed' AND entries.result <> 'untested'
    ORDER BY records.recall_date, recorded_at, records.id
  `).all(userId, studentId, programId)
  const words = new Map()
  for (const row of rows) {
    const word = words.get(row.entry_id) ?? { wrongDays: new Set() }
    if (row.result === 'wrong') word.wrongDays.add(row.date)
    words.set(row.entry_id, Object.assign(word, {
      recordId: row.record_id, date: row.date, recordedAt: row.recorded_at, wrong: word.wrongDays.has(row.date),
    }))
  }
  return { words, lastDate: rows.at(-1)?.date ?? null }
}

/**
 * 上次检测的结果，听写和看词说意一样算：错的下次先练，对的不再当新词（Owner 2026-12-30）。
 * 一周的听写纸常常上课时一起拍，所以先后看哪张纸排在后面，不看哪张先拍；纸是上次课下载、在家做的，
 * 之后的看词说意算更晚。意思看两边最近的一次；看词说意不查拼写，所以听写拼错的要等听写写对才算过。
 * 看词说意只取最近那天的：更早的旧错词由推荐复习去管，不然会把每天的新词全占掉。
 */
export function getStudentMarkStates(db, userId, studentId, programId) {
  ensureUserVocabularyShape(db)
  ensureMarkSheetShape(db)
  const states = new Map()
  const sheets = new Map()
  const readSheet = (sheetId) => {
    if (!sheets.has(sheetId)) {
      const sheet = db.prepare('SELECT set_id, entries_json FROM vocabulary_mark_sheets WHERE id = ?').get(sheetId)
      sheets.set(sheetId, { setId: sheet.set_id, entries: new Map(JSON.parse(sheet.entries_json).map((entry) => [entry.id, entry])) })
    }
    return sheets.get(sheetId)
  }
  for (const row of db.prepare(`
    SELECT results.rowid AS result_id, results.sheet_id, results.entry_id, results.spelling_wrong,
      results.meaning_wrong, results.wrong_spelling, sheets.created_at
    FROM vocabulary_mark_results AS results
    JOIN vocabulary_mark_sheets AS sheets ON sheets.id = results.sheet_id
    WHERE sheets.user_id = ? AND sheets.student_id = ? AND sheets.program_id = ?
    ORDER BY sheets.rowid
  `).all(userId, studentId, programId)) {
    const sheet = readSheet(row.sheet_id)
    const state = states.get(row.entry_id)
    const { headword, meaning } = sheet.entries.get(row.entry_id)
    states.set(row.entry_id, {
      entryId: row.entry_id,
      headword,
      meaning,
      setIds: (state?.setIds ?? new Set()).add(sheet.setId),
      wrongTimes: (state?.wrongTimes ?? 0) + (row.spelling_wrong || row.meaning_wrong ? 1 : 0),
      spellingWrong: row.spelling_wrong === 1,
      meaningWrong: row.meaning_wrong === 1,
      wrongSpelling: row.wrong_spelling,
      resultId: row.result_id,
      printedAt: row.created_at,
    })
  }
  const recall = readRecallDays(db, userId, studentId, programId)
  const readSnapshot = db.prepare('SELECT snapshot_json FROM vocabulary_meaning_recall_record_entries WHERE record_id = ? AND entry_id = ?')
  const readSources = db.prepare('SELECT set_id FROM vocabulary_meaning_recall_record_entry_sources WHERE record_id = ? AND entry_id = ?')
  for (const [entryId, word] of recall.words) {
    const state = states.get(entryId)
    if (state) {
      state.wrongTimes += word.wrongDays.size
      if (word.recordedAt >= state.printedAt) state.meaningWrong = word.wrong
    } else if (word.date === recall.lastDate) {
      const entry = JSON.parse(readSnapshot.get(word.recordId, entryId).snapshot_json)
      states.set(entryId, {
        entryId,
        headword: entry.headword,
        meaning: meaningOf(entry),
        setIds: new Set(readSources.all(word.recordId, entryId).map((source) => source.set_id)),
        wrongTimes: word.wrongDays.size,
        spellingWrong: false,
        meaningWrong: word.wrong,
        wrongSpelling: '',
        resultId: null,
      })
    }
  }
  const all = [...states.values()]
  const isWrong = (state) => state.spellingWrong || state.meaningWrong
  // 小图只取现在还拼错着的，记录多了也不慢。
  const readCropById = db.prepare('SELECT crop FROM vocabulary_mark_results WHERE rowid = ?')
  return {
    wrong: all.filter(isWrong)
      .sort((left, right) => right.wrongTimes - left.wrongTimes)
      .map(({ resultId, printedAt: _printedAt, setIds, ...state }) => ({
        ...state,
        setIds: [...setIds],
        crop: state.spellingWrong ? cropUrl(readCropById.get(resultId).crop) : null,
      })),
    passedEntryIds: all.filter((state) => !isWrong(state)).map((state) => state.entryId),
  }
}

/** 每次听写批改的结果，给推荐复习用；日期按老师那边的时区算，同一天拍的几张只留排在最后那张。 */
export function listMarkHistory(db, userId, studentId, programId, utcOffsetMinutes = 0) {
  ensureMarkSheetShape(db)
  const marks = db.prepare(`
    SELECT results.entry_id, results.spelling_wrong, results.meaning_wrong, results.recorded_at
    FROM vocabulary_mark_results AS results
    JOIN vocabulary_mark_sheets AS sheets ON sheets.id = results.sheet_id
    WHERE sheets.user_id = ? AND sheets.student_id = ? AND sheets.program_id = ?
    ORDER BY sheets.rowid
  `).all(userId, studentId, programId).map((row) => ({
    entryId: row.entry_id,
    date: new Date(Date.parse(row.recorded_at) + utcOffsetMinutes * 60_000).toISOString().slice(0, 10),
    result: row.spelling_wrong || row.meaning_wrong ? 'wrong' : 'correct',
    mistake: row.spelling_wrong && row.meaning_wrong ? '听写拼写和意思都错' : row.spelling_wrong ? '听写拼错' : '听写意思错',
  }))
  return [...new Map(marks.map((mark) => [`${mark.entryId} ${mark.date}`, mark])).values()]
}

/** 按天分时排进来的错词可能是别的词组的：它可能连着几周都被带来带去，所以在印过它的词组里挨个找。 */
export function readCarriedEntries(db, userId, vocabularySet, entryIds) {
  const own = new Set(vocabularySet.entries.map((entry) => entry.id))
  const missing = new Set(entryIds.filter((id) => !own.has(id)))
  if (!missing.size) return []
  const { wrong } = getStudentMarkStates(db, userId, vocabularySet.studentId, vocabularySet.programId)
  const sets = new Map()
  const entriesOf = (setId) => {
    if (!sets.has(setId)) sets.set(setId, getVocabularySet(db, userId, setId).entries)
    return sets.get(setId)
  }
  return wrong.filter((state) => missing.has(state.entryId)).flatMap((state) => {
    for (const setId of state.setIds) {
      const entry = entriesOf(setId).find((item) => item.id === state.entryId)
      if (entry) return [entry]
    }
    return []
  })
}
