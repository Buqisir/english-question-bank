// 单词复习（学生复习，獭獭词典第三档）的用户库表。
// 一张卡 = 一个复习对象（learner：self 或名册学生 student:<id>）的一个来源（生词本里的一个词义；source_id 是它其中一处原句的编号，词义编号在 anchor_json.sense，以后加过生词课程词条）。
// FSRS 状态按 ts-fsrs Card 的字段原样存；作答日志单独一张表，客户端编号防重，以后用来按本站学生调参。
// 方案：https://claude.ai/artifact/Bp4y198LBa9uHSnKDBUvsz （线程「做学生复习和多语言释义」，2026-12-10）。

// 表结构在 server/user-data/wordReviewSchema.mjs：用户库的建表语句放在部署要做快照的持久化路径下。
export { ensureWordReviewShape } from '../user-data/wordReviewSchema.mjs'


const CARD_STATE_COLUMNS = ['due', 'stability', 'difficulty', 'elapsed_days', 'scheduled_days', 'learning_steps', 'reps', 'lapses', 'state', 'last_review']

export function cardStateFromRow(row) {
  return {
    due: new Date(row.due),
    stability: row.stability,
    difficulty: row.difficulty,
    elapsed_days: row.elapsed_days,
    scheduled_days: row.scheduled_days,
    learning_steps: row.learning_steps,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state,
    last_review: row.last_review ? new Date(row.last_review) : undefined,
  }
}

/** 生词本的卡现在用的是哪一处原句。2026-12-24 以前一处原句一张卡，就是 source_id 那一处。 */
export function placeOfCard(row) {
  return JSON.parse(row.anchor_json).placeId ?? row.source_id
}

function withPlaces(row) {
  const anchor = JSON.parse(row.anchor_json)
  const placeId = anchor.placeId ?? row.source_id
  return { ...row, anchor, senseOf: anchor.sense ?? null, placeIds: [...new Set([placeId, ...(anchor.placeIds ?? [])])], mergedIds: anchor.mergedIds ?? [] }
}

/** 复习卡来源的筛选：单词复习页只取 notebook/course，今日听力只取 listening。 */
export const WORD_SOURCE_KINDS = Object.freeze(['notebook', 'course'])
export const LISTENING_SOURCE_KINDS = Object.freeze(['listening'])
const ALL_SOURCE_KINDS = new Set(['notebook', 'course', 'listening'])

function kindsClause(kinds) {
  const list = (kinds || WORD_SOURCE_KINDS).filter((kind) => ALL_SOURCE_KINDS.has(kind))
  if (list.length === 0) throw new Error('word review: no source kinds')
  return { sql: `AND source_kind IN (${list.map(() => '?').join(', ')})`, values: list }
}

export function createWordReviewStore(db) {
  const insertCard = db.prepare(`
    INSERT INTO word_review_cards
      (id, user_id, learner, source_kind, source_id, lexical_key, entry_id, sense_id, headword, card_kind, sentence_text, target_start, target_end,
       anchor_json, source_label, gloss_zh, ipa, due, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, learner, source_kind, source_id) DO NOTHING
  `)
  const refreshCard = db.prepare(`
    UPDATE word_review_cards
        SET lexical_key = ?, entry_id = ?, sense_id = ?, headword = ?, sentence_text = ?, target_start = ?, target_end = ?, anchor_json = ?,
            source_label = ?, gloss_zh = ?, ipa = ?, updated_at = ?
        WHERE user_id = ? AND learner = ? AND source_kind = ? AND source_id = ?
          AND (lexical_key IS NOT ? OR entry_id IS NOT ? OR sense_id IS NOT ? OR headword IS NOT ? OR sentence_text IS NOT ? OR target_start IS NOT ? OR target_end IS NOT ?
            OR anchor_json IS NOT ? OR source_label IS NOT ? OR gloss_zh IS NOT ? OR ipa IS NOT ?)
      `)
  const suspend = db.prepare(`UPDATE word_review_cards SET suspended = ?, updated_at = ?
    WHERE user_id = ? AND learner = ? AND source_kind = ? AND source_id = ? AND suspended <> ?`)
  return {
    insertCard(card, nowIso) {
      return insertCard.run(
        card.id, card.userId, card.learner, card.sourceKind, card.sourceId, card.lexicalKey, card.entryId ?? null, card.senseId ?? null,
        card.headword, card.cardKind || 'recognize', card.sentenceText,
        card.targetStart, card.targetEnd, JSON.stringify(card.anchor), card.sourceLabel, card.glossZh ?? null, card.ipa ?? null,
        nowIso, nowIso, nowIso,
      ).changes
    },
    /** 只改内容字段（词头、键、原句、出处、释义、音标），排程字段不动；内容没变就不写。 */
    refreshCardContent(card, nowIso) {
      return refreshCard.run(
        card.lexicalKey, card.entryId ?? null, card.senseId ?? null, card.headword, card.sentenceText, card.targetStart, card.targetEnd,
        JSON.stringify(card.anchor), card.sourceLabel, card.glossZh ?? null, card.ipa ?? null, nowIso,
        card.userId, card.learner, card.sourceKind, card.sourceId,
        card.lexicalKey, card.entryId ?? null, card.senseId ?? null, card.headword, card.sentenceText, card.targetStart, card.targetEnd,
        JSON.stringify(card.anchor), card.sourceLabel, card.glossZh ?? null, card.ipa ?? null,
      ).changes
    },
    /** 收起或放回一张卡（不进队列、不计数），排程字段不动。 */
    setSuspended(userId, learner, sourceKind, sourceId, suspended, nowIso) {
      return suspend.run(Number(suspended), nowIso, userId, learner, sourceKind, sourceId, Number(suspended)).changes
    },
    /** 生词本来的全部卡（收起的也在内），带上各自的原句编号。 */
    notebookCards(userId, learner) {
      return db.prepare(`SELECT * FROM word_review_cards WHERE user_id = ? AND learner = ? AND source_kind = 'notebook' ORDER BY created_at, id`)
        .all(userId, learner).map(withPlaces)
    },
    /** 单词复习里没收起的全部卡。 */
    openWordCards(userId, learner) {
      const k = kindsClause(WORD_SOURCE_KINDS)
      return db.prepare(`SELECT * FROM word_review_cards WHERE user_id = ? AND learner = ? AND suspended = 0 ${k.sql}`)
        .all(userId, learner, ...k.values).map(withPlaces)
    },
    /** changes: [卡 id, 新的 source_id]。先都让开，两张卡互换时不撞唯一键。 */
    rekeyCards(userId, changes) {
      const update = db.prepare('UPDATE word_review_cards SET source_id = ? WHERE user_id = ? AND id = ?')
      for (const [cardId] of changes) update.run(`moving:${cardId}`, userId, cardId)
      for (const [cardId, sourceId] of changes) update.run(sourceId, userId, cardId)
    },
    /** 只改卡上记的编号；没变就不写。 */
    setAnchor(userId, cardId, anchor, nowIso) {
      const json = JSON.stringify(anchor)
      db.prepare('UPDATE word_review_cards SET anchor_json = ?, updated_at = ? WHERE user_id = ? AND id = ? AND anchor_json IS NOT ?').run(json, nowIso, userId, cardId, json)
    },
    /** 把一张卡并进另一张：作答记录归过去，排程用留下那张的。 */
    mergeCard(userId, fromId, intoId) {
      db.prepare('UPDATE word_review_log SET card_id = ? WHERE user_id = ? AND card_id = ?').run(intoId, userId, fromId)
      db.prepare('DELETE FROM word_review_cards WHERE user_id = ? AND id = ?').run(userId, fromId)
    },
    /** 作答记录跟着删（外键级联）。 */
    deleteCard(userId, cardId) {
      return db.prepare('DELETE FROM word_review_cards WHERE user_id = ? AND id = ?').run(userId, cardId).changes
    },
    /** 离线时答的卡后来并进了别的卡：找到留下的那张。 */
    cardMergedFrom(userId, cardId) {
      return db.prepare(`SELECT c.* FROM word_review_cards c, json_each(c.anchor_json, '$.mergedIds') merged
        WHERE c.user_id = ? AND merged.value = ?`).get(userId, cardId) || null
    },
    getCard(userId, cardId) {
      return db.prepare('SELECT * FROM word_review_cards WHERE user_id = ? AND id = ?').get(userId, cardId) || null
    },
    dueCards(userId, learner, untilIso, limit, kinds) {
      const k = kindsClause(kinds)
      return db.prepare(`
        SELECT * FROM word_review_cards
        WHERE user_id = ? AND learner = ? AND suspended = 0 AND state != 0 AND due <= ? ${k.sql}
        ORDER BY due, id LIMIT ?
      `).all(userId, learner, untilIso, ...k.values, limit)
    },
    newCards(userId, learner, limit, kinds) {
      const k = kindsClause(kinds)
      return db.prepare(`
        SELECT * FROM word_review_cards
        WHERE user_id = ? AND learner = ? AND suspended = 0 AND state = 0 ${k.sql}
        ORDER BY created_at, id LIMIT ?
      `).all(userId, learner, ...k.values, limit)
    },
    /** 现在该出的生词本卡：到期的和没学过的。 */
    openNotebookCards(userId, learner, untilIso, kinds) {
      const k = kindsClause(kinds)
      return db.prepare(`
        SELECT * FROM word_review_cards
        WHERE user_id = ? AND learner = ? AND suspended = 0 AND source_kind = 'notebook' AND (state = 0 OR due <= ?) ${k.sql}
      `).all(userId, learner, untilIso, ...k.values)
    },
    /** 今天（复习对象所在时区的自然日起点之后）第一次作答的新卡数，用来扣每日新卡额度。 */
    newCardsStartedSince(userId, learner, sinceIso) {
      return db.prepare(`
        SELECT COUNT(DISTINCT l.card_id) AS n FROM word_review_log l JOIN word_review_cards c ON c.id = l.card_id
        WHERE l.user_id = ? AND c.learner = ? AND l.state_before = 0 AND l.reviewed_at >= ?
      `).get(userId, learner, sinceIso).n
    },
    /** 今天复习过的旧卡数，用来扣每日复习上限。「忘了」当场再答的、今天刚学的新卡再答的，都不另外占名额。 */
    reviewsSince(userId, learner, sinceIso) {
      return db.prepare(`
        SELECT COUNT(*) AS n FROM (
          SELECT 1 FROM word_review_log l JOIN word_review_cards c ON c.id = l.card_id
          WHERE l.user_id = ? AND c.learner = ? AND l.reviewed_at >= ?
          GROUP BY l.card_id HAVING MIN(l.state_before) > 0)
      `).get(userId, learner, sinceIso).n
    },
    /** 今天这个来源作答过的卡数（同一张卡答几次只算一张）。 */
    answeredCardsSince(userId, learner, sinceIso, kinds) {
      const k = kindsClause(kinds)
      return db.prepare(`
        SELECT COUNT(DISTINCT l.card_id) AS n FROM word_review_log l JOIN word_review_cards c ON c.id = l.card_id
        WHERE l.user_id = ? AND c.learner = ? AND l.reviewed_at >= ? ${k.sql.replace('source_kind', 'c.source_kind')}
      `).get(userId, learner, sinceIso, ...k.values).n
    },
    counts(userId, learner, untilIso, kinds) {
      const k = kindsClause(kinds)
      return db.prepare(`
        SELECT
          SUM(CASE WHEN state != 0 AND due <= ? THEN 1 ELSE 0 END) AS due,
          SUM(CASE WHEN state = 0 THEN 1 ELSE 0 END) AS fresh,
          SUM(CASE WHEN state IN (1, 3) OR (state = 2 AND stability < 21) THEN 1 ELSE 0 END) AS learning,
          SUM(CASE WHEN state = 2 AND stability >= 21 THEN 1 ELSE 0 END) AS known,
          COUNT(*) AS total
        FROM word_review_cards WHERE user_id = ? AND learner = ? AND suspended = 0 ${k.sql}
      `).get(untilIso, userId, learner, ...k.values)
    },
    hasLog(userId, clientMutationId) {
      return Boolean(db.prepare('SELECT 1 FROM word_review_log WHERE user_id = ? AND client_mutation_id = ?').get(userId, clientMutationId))
    },
    saveAnswer({ userId, cardId, clientMutationId, rating, stateBefore, reviewedAt, next, cardKind, durationMs, logId, nowIso }) {
      const sets = CARD_STATE_COLUMNS.map((column) => `${column} = ?`).join(', ')
      db.prepare(`UPDATE word_review_cards SET ${sets}, card_kind = ?, updated_at = ? WHERE user_id = ? AND id = ?`).run(
        next.due.toISOString(), next.stability, next.difficulty, next.elapsed_days, next.scheduled_days, next.learning_steps ?? 0,
        next.reps, next.lapses, next.state, next.last_review ? next.last_review.toISOString() : null,
        cardKind, nowIso, userId, cardId,
      )
      db.prepare(`
        INSERT INTO word_review_log (id, card_id, user_id, client_mutation_id, rating, state_before, reviewed_at, elapsed_days, scheduled_days, duration_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(logId, cardId, userId, clientMutationId, rating, stateBefore, reviewedAt, next.elapsed_days, next.scheduled_days, durationMs ?? null)
    },
    prefs(userId, learner) {
      return db.prepare('SELECT * FROM word_review_prefs WHERE user_id = ? AND learner = ?').get(userId, learner) || null
    },
    savePrefs(userId, learner, prefs, nowIso) {
      db.prepare(`
        INSERT INTO word_review_prefs (user_id, learner, gloss_langs, daily_new, daily_review_max, auto_from_notebook, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (user_id, learner) DO UPDATE SET
          gloss_langs = excluded.gloss_langs, daily_new = excluded.daily_new, daily_review_max = excluded.daily_review_max,
          auto_from_notebook = excluded.auto_from_notebook, updated_at = excluded.updated_at
      `).run(userId, learner, JSON.stringify(prefs.glossLangs), prefs.dailyNew, prefs.dailyReviewMax, prefs.autoFromNotebook ? 1 : 0, nowIso)
    },
  }
}
