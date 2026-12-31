// 听句填词听写单的保存（BUB-483）：用户库一张表，一份听写单一行。
// 生成结果在保存时定下来（纸已经印出去了，之后规则或卷子变了也不重算）；对外只认 6 位短码。
import { randomBytes, randomUUID } from 'node:crypto'

// 短码去掉容易看错的 0 O 1 I L：老师抄在黑板上、学生手输都不会认错。31^6 ≈ 8.9 亿。
export const DICTATION_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
export const DICTATION_CODE_PATTERN = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/

export function ensureListeningDictationShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS listening_dictation_sheets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      code TEXT NOT NULL,
      title TEXT NOT NULL,
      rule TEXT NOT NULL,
      mode TEXT NOT NULL,
      input_json TEXT NOT NULL,
      sheet_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_listening_dictation_sheets_code ON listening_dictation_sheets(code);
    CREATE INDEX IF NOT EXISTS idx_listening_dictation_sheets_user ON listening_dictation_sheets(user_id, created_at);
  `)
}

export function dictationError(status, code, message) {
  return Object.assign(new Error(message), { status, code })
}

export function dictationNotFound() {
  return dictationError(404, 'LISTENING_DICTATION_NOT_FOUND', '找不到这份听写单。')
}

export function newDictationCode(random = randomBytes) {
  const bytes = random(12)
  let code = ''
  for (const byte of bytes) {
    // 拒绝采样：248 = 31 × 8，超出的字节丢掉，保证每个字符等概率。
    if (byte >= 248) continue
    code += DICTATION_CODE_ALPHABET[byte % 31]
    if (code.length === 6) return code
  }
  return newDictationCode(random)
}

function summary(row) {
  const sheet = JSON.parse(row.sheet_json)
  return {
    id: row.id, code: row.code, title: row.title, rule: row.rule, mode: row.mode,
    count: sheet.items.length, createdAt: row.created_at, sources: sheet.sources,
  }
}

export function listeningDictationStore(db, userId) {
  return {
    list() {
      return db.prepare(`SELECT * FROM listening_dictation_sheets WHERE user_id = ? AND deleted_at IS NULL
        ORDER BY created_at DESC, id`).all(userId).map(summary)
    },
    get(id) {
      const row = db.prepare('SELECT * FROM listening_dictation_sheets WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(id, userId)
      if (!row) throw dictationNotFound()
      return { ...summary(row), input: JSON.parse(row.input_json), sheet: JSON.parse(row.sheet_json) }
    },
    create({ title, input, sheet }) {
      const id = randomUUID()
      const createdAt = new Date().toISOString()
      const insert = db.prepare(`INSERT INTO listening_dictation_sheets (id, user_id, code, title, rule, mode, input_json, sheet_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      for (let attempt = 0; ; attempt += 1) {
        const code = newDictationCode()
        try {
          insert.run(id, userId, code, title, sheet.rule, sheet.mode, JSON.stringify(input), JSON.stringify(sheet), createdAt)
          return this.get(id)
        } catch (error) {
          if (attempt < 4 && /UNIQUE constraint failed: listening_dictation_sheets\.code/.test(error.message)) continue
          throw error
        }
      }
    },
    delete(id) {
      const result = db.prepare(`UPDATE listening_dictation_sheets SET deleted_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL`)
        .run(new Date().toISOString(), id, userId)
      if (!result.changes) throw dictationNotFound()
    },
  }
}

/** 扫码打开：只按短码找，删掉的不算。 */
export function readDictationByCode(db, code) {
  if (!DICTATION_CODE_PATTERN.test(code)) return null
  const row = db.prepare('SELECT * FROM listening_dictation_sheets WHERE code = ? AND deleted_at IS NULL').get(code)
  return row ? { id: row.id, title: row.title, sheet: JSON.parse(row.sheet_json) } : null
}
