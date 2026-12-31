import { createHash } from 'node:crypto'
import { MARK_SHEET_PAGE_SIZE } from '../../shared/vocabulary/markSheet.mjs'
import { VocabularyStoreError, getVocabularySet } from './vocabularyStore.mjs'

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

/**
 * 这个学生听写到哪了：每个词看最近一次。还错着的按错的次数排，下周先练；写对的不再当新词。
 */
export function getStudentMarkStates(db, userId, studentId, programId) {
  ensureMarkSheetShape(db)
  const rows = db.prepare(`
    SELECT sheets.set_id, sheets.entries_json, results.* FROM vocabulary_mark_results AS results
    JOIN vocabulary_mark_sheets AS sheets ON sheets.id = results.sheet_id
    WHERE sheets.user_id = ? AND sheets.student_id = ? AND sheets.program_id = ?
    ORDER BY results.recorded_at, results.rowid
  `).all(userId, studentId, programId)
  const states = new Map()
  for (const row of rows) {
    const wrong = row.spelling_wrong === 1 || row.meaning_wrong === 1
    const state = states.get(row.entry_id) ?? { entryId: row.entry_id, wrongTimes: 0 }
    const { headword, meaning } = JSON.parse(row.entries_json).find((entry) => entry.id === row.entry_id)
    states.set(row.entry_id, {
      ...state,
      headword,
      meaning,
      setId: row.set_id,
      wrongTimes: state.wrongTimes + (wrong ? 1 : 0),
      spellingWrong: row.spelling_wrong === 1,
      meaningWrong: row.meaning_wrong === 1,
      wrongSpelling: row.wrong_spelling,
      crop: cropUrl(row.crop),
    })
  }
  const all = [...states.values()]
  return {
    wrong: all.filter((state) => state.spellingWrong || state.meaningWrong)
      .sort((left, right) => right.wrongTimes - left.wrongTimes),
    passedEntryIds: all.filter((state) => !state.spellingWrong && !state.meaningWrong).map((state) => state.entryId),
  }
}

/** 分到一周时排进来的错词可能是别的词组的：按它最近那张纸的词组把整条词取回来。 */
export function readCarriedEntries(db, userId, vocabularySet, entryIds) {
  const own = new Set(vocabularySet.entries.map((entry) => entry.id))
  const missing = new Set(entryIds.filter((id) => !own.has(id)))
  if (!missing.size) return []
  const { wrong } = getStudentMarkStates(db, userId, vocabularySet.studentId, vocabularySet.programId)
  const sets = new Map()
  return wrong.filter((state) => missing.has(state.entryId)).flatMap((state) => {
    if (!sets.has(state.setId)) sets.set(state.setId, getVocabularySet(db, userId, state.setId))
    return sets.get(state.setId).entries.filter((entry) => entry.id === state.entryId)
  })
}
