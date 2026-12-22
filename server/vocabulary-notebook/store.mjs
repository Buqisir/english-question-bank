import { randomUUID } from 'node:crypto'
import {
  NOTEBOOK_CONTEXT_QUOTA,
  NOTEBOOK_MUTATION_WINDOW_MS,
  NOTEBOOK_POLICY_VERSION,
} from '../../shared/vocabulary-notebook/constants.mjs'

function fail(code, message, status) {
  const error = new Error(message)
  error.code = code
  error.status = status
  return error
}

// Storage v2 (2026-12-10, plan 「生词本与卷子联动」 O1/O2): one row per learner word across papers
// (word_key = otter entryId, or lemma:/surface: when the otter dictionary lacks it) and one row per
// saved occurrence, anchored like the otter occurrence index. The paper version is a plain column, so a
// repaired paper no longer splits a word. The v1 tables (vocabulary_notebook_entries/_contexts) are
// copied once into v2 and no longer written; dropping them is a later, separately authorised deploy.
// Occurrence ids keep the v1 context ids: review cards use them as their source key.
export function ensureVocabularyNotebookShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS vocabulary_notebook_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vocabulary_notebook_words (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      word_key TEXT NOT NULL,
      entry_id TEXT,
      kind TEXT NOT NULL DEFAULT 'word',
      headword TEXT NOT NULL,
      pronunciation_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_added_at TEXT NOT NULL,
      deleted_at TEXT,
      UNIQUE (user_id, word_key)
    );
    CREATE TABLE IF NOT EXISTS vocabulary_notebook_occurrences (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      word_id TEXT NOT NULL,
      source_kind TEXT NOT NULL DEFAULT 'paper',
      paper_id TEXT NOT NULL,
      version_name TEXT,
      source_revision TEXT,
      publication_digest TEXT,
      paper_title TEXT NOT NULL,
      group_id TEXT NOT NULL,
      group_label TEXT NOT NULL,
      group_order INTEGER NOT NULL DEFAULT 0,
      block_kind TEXT,
      block_id TEXT,
      paragraph_id TEXT,
      question_id TEXT,
      option_label TEXT,
      segment_id TEXT,
      transcript_sentence_id TEXT,
      sentence INTEGER,
      sentence_start INTEGER,
      start_cp INTEGER,
      end_cp INTEGER,
      parts_json TEXT,
      block_hash TEXT,
      sentence_text TEXT NOT NULL,
      sentence_digest TEXT NOT NULL,
      surface TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'passage-body',
      stream_order INTEGER NOT NULL DEFAULT 0,
      audio_start_ms INTEGER,
      audio_end_ms INTEGER,
      sense_id TEXT,
      sense_source TEXT,
      anchor_status TEXT NOT NULL DEFAULT 'anchored',
      legacy_stream_id TEXT,
      legacy_start INTEGER,
      legacy_end INTEGER,
      legacy_selection_start INTEGER,
      gloss_zh TEXT,
      translation_zh TEXT,
      target_ranges_json TEXT NOT NULL DEFAULT '[]',
      gloss_status TEXT NOT NULL DEFAULT 'empty',
      translation_status TEXT NOT NULL DEFAULT 'empty',
      alignment_status TEXT NOT NULL DEFAULT 'empty',
      alignment_method TEXT,
      policy_version TEXT NOT NULL,
      error_code TEXT,
      retryable INTEGER NOT NULL DEFAULT 0,
      record_version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      UNIQUE (user_id, source_kind, paper_id, block_id, sentence_digest, start_cp, end_cp)
    );
    CREATE TABLE IF NOT EXISTS vocabulary_notebook_mutations (
      user_id TEXT NOT NULL,
      client_mutation_id TEXT NOT NULL,
      context_id TEXT NOT NULL,
      body_digest TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, client_mutation_id)
    );
    CREATE INDEX IF NOT EXISTS idx_notebook_words_user_recent
      ON vocabulary_notebook_words(user_id, last_added_at, id);
    CREATE INDEX IF NOT EXISTS idx_notebook_occurrences_word
      ON vocabulary_notebook_occurrences(user_id, word_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_notebook_occurrences_paper
      ON vocabulary_notebook_occurrences(user_id, paper_id, group_order, stream_order);
  `)
  backfillFromV1(db)
}

const tableExists = (db, name) => Boolean(db.prepare(`
  SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?
`).get(name))

// One-time copy of the v1 tables. Several v1 entries of one word (other papers, passages or paper
// versions) become one v2 word; the earliest v1 entry id is kept as the word id. v1 occurrences have
// no block anchor yet (anchor_status 'legacy'): the runtime converts them the first time their paper
// is read. The marker stops a later start from re-adding occurrences the learner has deleted since.
function backfillFromV1(db) {
  if (db.prepare(`SELECT 1 FROM vocabulary_notebook_meta WHERE key = 'v1_backfill'`).get()) return
  runTransaction(db, () => {
    if (db.prepare(`SELECT 1 FROM vocabulary_notebook_meta WHERE key = 'v1_backfill'`).get()) return
    let words = 0
    let occurrences = 0
    if (tableExists(db, 'vocabulary_notebook_entries') && tableExists(db, 'vocabulary_notebook_contexts')) {
      words = db.prepare(`
        INSERT OR IGNORE INTO vocabulary_notebook_words (
          id, user_id, word_key, entry_id, kind, headword, pronunciation_json,
          created_at, updated_at, last_added_at
        )
        SELECT e.id, e.user_id, e.lexical_key, NULL, 'word', e.headword, e.pronunciation_json,
               (SELECT MIN(created_at) FROM vocabulary_notebook_entries x WHERE x.user_id = e.user_id AND x.lexical_key = e.lexical_key),
               (SELECT MAX(updated_at) FROM vocabulary_notebook_entries x WHERE x.user_id = e.user_id AND x.lexical_key = e.lexical_key),
               (SELECT MAX(last_added_at) FROM vocabulary_notebook_entries x WHERE x.user_id = e.user_id AND x.lexical_key = e.lexical_key)
        FROM vocabulary_notebook_entries e
        WHERE e.id = (
          SELECT x.id FROM vocabulary_notebook_entries x
          WHERE x.user_id = e.user_id AND x.lexical_key = e.lexical_key
          ORDER BY x.created_at ASC, x.id ASC LIMIT 1
        )
      `).run().changes
      occurrences = db.prepare(`
        INSERT OR IGNORE INTO vocabulary_notebook_occurrences (
          id, user_id, word_id, source_kind, paper_id, version_name, source_revision, publication_digest,
          paper_title, group_id, group_label, group_order, sentence_text, sentence_digest, surface, role,
          stream_order, anchor_status, legacy_stream_id, legacy_start, legacy_end, legacy_selection_start,
          gloss_zh, translation_zh, target_ranges_json, gloss_status, translation_status, alignment_status,
          alignment_method, policy_version, error_code, retryable, record_version, created_at, updated_at
        )
        SELECT c.id, c.user_id, w.id, 'paper', c.paper_id, NULL, c.source_revision, c.publication_digest,
               e.paper_title, c.group_id, e.group_label, c.group_order, c.sentence_text, c.sentence_digest,
               c.selected_text, c.role, c.stream_order, 'legacy', c.stream_id, c.start_offset, c.end_offset,
               c.selection_start, c.gloss_zh, c.translation_zh, c.target_ranges_json, c.gloss_status,
               c.translation_status, c.alignment_status, c.alignment_method, c.policy_version, c.error_code,
               c.retryable, c.record_version, c.created_at, c.updated_at
        FROM vocabulary_notebook_contexts c
        JOIN vocabulary_notebook_entries e ON e.id = c.entry_id AND e.user_id = c.user_id
        JOIN vocabulary_notebook_words w ON w.user_id = e.user_id AND w.word_key = e.lexical_key
      `).run().changes
    }
    db.prepare(`INSERT INTO vocabulary_notebook_meta (key, value) VALUES ('v1_backfill', ?)`)
      .run(JSON.stringify({ at: new Date().toISOString(), words, occurrences }))
  })
}

function parseJson(value, fallback) {
  try {
    return value == null ? fallback : JSON.parse(value)
  } catch {
    return fallback
  }
}

export function reviveProcessing(row, nowIso) {
  if (row.gloss_status !== 'processing' && row.translation_status !== 'processing') return row
  const age = Date.now() - Date.parse(row.updated_at)
  if (Number.isFinite(age) && age < 2 * 60 * 1000) return row
  return {
    ...row,
    gloss_status: row.gloss_status === 'processing' ? 'failed' : row.gloss_status,
    translation_status: row.translation_status === 'processing' ? 'failed' : row.translation_status,
    retryable: 1,
    error_code: row.error_code || 'NOTEBOOK_ENRICH_INTERRUPTED',
    updated_at: nowIso,
  }
}

// Stored anchor of an occurrence row, in the contract's shape.
export function storedAnchor(row) {
  if (row.anchor_status === 'legacy') return null
  return {
    source: row.source_kind,
    paperId: row.paper_id,
    groupId: row.group_id,
    blockKind: row.block_kind,
    blockId: row.block_id,
    ...(row.paragraph_id ? { paragraphId: row.paragraph_id } : {}),
    ...(row.question_id ? { questionId: row.question_id } : {}),
    ...(row.option_label ? { optionLabel: row.option_label } : {}),
    ...(row.segment_id ? { segmentId: row.segment_id } : {}),
    ...(row.transcript_sentence_id ? { sentenceId: row.transcript_sentence_id } : {}),
    sentence: row.sentence,
    sentenceStart: row.sentence_start,
    start: row.start_cp,
    end: row.end_cp,
    parts: parseJson(row.parts_json, null),
    blockHash: row.block_hash,
    ...(row.audio_start_ms != null ? { audio: { startMs: row.audio_start_ms, endMs: row.audio_end_ms } } : {}),
    sentenceText: row.sentence_text,
  }
}

export function parseRanges(row) {
  return parseJson(row.target_ranges_json, [])
}

export function parseParts(row) {
  return parseJson(row.parts_json, null)
}

const OCCURRENCE_COLUMNS = [
  'id', 'user_id', 'word_id', 'source_kind', 'paper_id', 'version_name', 'source_revision', 'publication_digest',
  'paper_title', 'group_id', 'group_label', 'group_order', 'block_kind', 'block_id', 'paragraph_id', 'question_id',
  'option_label', 'segment_id', 'transcript_sentence_id', 'sentence', 'sentence_start', 'start_cp', 'end_cp',
  'parts_json', 'block_hash', 'sentence_text', 'sentence_digest', 'surface', 'role', 'stream_order',
  'audio_start_ms', 'audio_end_ms', 'sense_id', 'sense_source', 'gloss_zh', 'gloss_status', 'policy_version',
  'created_at', 'updated_at',
]

function occurrenceValues(input) {
  const anchor = input.anchor
  return {
    source_kind: anchor.source,
    paper_id: input.paperId,
    version_name: input.versionName ?? null,
    source_revision: input.sourceRevision ?? null,
    publication_digest: input.publicationDigest ?? null,
    paper_title: input.paperTitle,
    group_id: anchor.groupId,
    group_label: input.groupLabel,
    group_order: input.groupOrder ?? 0,
    block_kind: anchor.blockKind,
    block_id: anchor.blockId,
    paragraph_id: anchor.paragraphId ?? null,
    question_id: anchor.questionId ?? null,
    option_label: anchor.optionLabel ?? null,
    segment_id: anchor.segmentId ?? null,
    transcript_sentence_id: anchor.sentenceId ?? null,
    sentence: anchor.sentence ?? null,
    sentence_start: anchor.sentenceStart ?? null,
    start_cp: anchor.start,
    end_cp: anchor.end,
    parts_json: anchor.parts ? JSON.stringify(anchor.parts) : null,
    block_hash: anchor.blockHash ?? null,
    sentence_text: input.sentenceText,
    sentence_digest: input.sentenceDigest,
    surface: input.surface,
    role: input.role || 'passage-body',
    stream_order: input.streamOrder ?? 0,
    audio_start_ms: anchor.audio?.startMs ?? null,
    audio_end_ms: anchor.audio?.endMs ?? null,
    sense_id: input.senseId ?? null,
    sense_source: input.senseSource ?? null,
  }
}

export function createVocabularyNotebookStore(db) {
  const nowIso = () => new Date().toISOString()
  const live = 'deleted_at IS NULL'

  function findWordByKey(userId, wordKey) {
    return db.prepare(`SELECT * FROM vocabulary_notebook_words WHERE user_id = ? AND word_key = ? AND ${live}`)
      .get(userId, wordKey) || null
  }

  function getWord(userId, wordId) {
    return db.prepare(`SELECT * FROM vocabulary_notebook_words WHERE user_id = ? AND id = ? AND ${live}`)
      .get(userId, wordId) || null
  }

  function listWords(userId) {
    return db.prepare(`
      SELECT w.*, COUNT(o.id) AS occurrence_count, COUNT(DISTINCT o.paper_id) AS paper_count,
             MAX(o.created_at) AS latest_at
      FROM vocabulary_notebook_words w
      JOIN vocabulary_notebook_occurrences o ON o.word_id = w.id AND o.user_id = w.user_id AND o.deleted_at IS NULL
      WHERE w.user_id = ? AND w.deleted_at IS NULL
      GROUP BY w.id
    `).all(userId)
  }

  function latestOccurrences(userId, wordIds) {
    const result = new Map()
    const statement = db.prepare(`
      SELECT * FROM vocabulary_notebook_occurrences
      WHERE user_id = ? AND word_id = ? AND ${live}
      ORDER BY created_at DESC, id DESC LIMIT 1
    `)
    for (const id of wordIds) {
      const row = statement.get(userId, id)
      if (row) result.set(id, reviveProcessing(row, nowIso()))
    }
    return result
  }

  function occurrencesOfWord(userId, wordId) {
    return db.prepare(`
      SELECT * FROM vocabulary_notebook_occurrences WHERE user_id = ? AND word_id = ? AND ${live}
      ORDER BY created_at DESC, id DESC
    `).all(userId, wordId).map(row => reviveProcessing(row, nowIso()))
  }

  function occurrencesOfUser(userId) {
    return db.prepare(`
      SELECT * FROM vocabulary_notebook_occurrences WHERE user_id = ? AND ${live}
      ORDER BY created_at DESC, id DESC
    `).all(userId).map(row => reviveProcessing(row, nowIso()))
  }

  function occurrencesOfPaper(userId, paperId) {
    return db.prepare(`
      SELECT * FROM vocabulary_notebook_occurrences WHERE user_id = ? AND paper_id = ? AND ${live}
      ORDER BY group_order ASC, stream_order ASC, sentence ASC, start_cp ASC, created_at ASC
    `).all(userId, paperId).map(row => reviveProcessing(row, nowIso()))
  }

  function wordsByIds(userId, ids) {
    const map = new Map()
    const statement = db.prepare(`SELECT * FROM vocabulary_notebook_words WHERE user_id = ? AND id = ?`)
    for (const id of new Set(ids)) {
      const row = statement.get(userId, id)
      if (row) map.set(id, row)
    }
    return map
  }

  function listPapers(userId) {
    return db.prepare(`
      SELECT o.paper_id AS paperId,
             (SELECT paper_title FROM vocabulary_notebook_occurrences t
              WHERE t.user_id = o.user_id AND t.paper_id = o.paper_id AND t.deleted_at IS NULL
              ORDER BY t.created_at DESC LIMIT 1) AS storedTitle,
             COUNT(DISTINCT o.word_id) AS entryCount,
             COUNT(*) AS occurrenceCount,
             MAX(o.created_at) AS lastAddedAt
      FROM vocabulary_notebook_occurrences o
      JOIN vocabulary_notebook_words w ON w.id = o.word_id AND w.user_id = o.user_id AND w.deleted_at IS NULL
      WHERE o.user_id = ? AND o.deleted_at IS NULL AND o.source_kind = 'paper'
      GROUP BY o.paper_id
      ORDER BY lastAddedAt DESC, o.paper_id ASC
    `).all(userId)
  }

  function findOccurrence(userId, key) {
    const row = db.prepare(`
      SELECT id, word_id FROM vocabulary_notebook_occurrences
      WHERE user_id = ? AND source_kind = ? AND paper_id = ? AND block_id = ? AND sentence_digest = ?
        AND start_cp = ? AND end_cp = ? AND ${live}
    `).get(userId, key.sourceKind, key.paperId, key.blockId, key.sentenceDigest, key.start, key.end)
    if (row) return { contextId: row.id, entryId: row.word_id }
    // players and players’ (the browser's double-click leaves the apostrophe out) are the same place: the range
    // differs by that one trailing apostrophe and nothing else.
    const bare = text => String(text ?? '').replace(/['’]$/u, '')
    const near = key.surface === undefined ? null : db.prepare(`
      SELECT id, word_id, surface FROM vocabulary_notebook_occurrences
      WHERE user_id = ? AND source_kind = ? AND paper_id = ? AND block_id = ? AND sentence_digest = ?
        AND start_cp = ? AND end_cp IN (?, ?) AND ${live}
    `).all(userId, key.sourceKind, key.paperId, key.blockId, key.sentenceDigest, key.start, key.end - 1, key.end + 1)
      .find(item => bare(item.surface) === bare(key.surface))
    return near ? { contextId: near.id, entryId: near.word_id } : null
  }

  function countLive(userId) {
    return db.prepare(`SELECT COUNT(*) AS n FROM vocabulary_notebook_occurrences WHERE user_id = ? AND ${live}`)
      .get(userId).n
  }

  // Replay rules of v1 (24 h window, a deleted save is not recreated) for one client mutation id.
  function replay(userId, clientMutationId, digest) {
    const prior = db.prepare(`
      SELECT * FROM vocabulary_notebook_mutations WHERE user_id = ? AND client_mutation_id = ?
    `).get(userId, clientMutationId)
    if (!prior) return null
    if (prior.body_digest !== digest) throw fail('NOTEBOOK_MUTATION_CONFLICT', '这次加入和上次不是同一个词', 409)
    const age = Date.now() - Date.parse(prior.created_at)
    if (age > NOTEBOOK_MUTATION_WINDOW_MS) throw fail('NOTEBOOK_MUTATION_EXPIRED', '这次加入已经过期，请重新加入', 409)
    const alive = db.prepare(`
      SELECT id, word_id FROM vocabulary_notebook_occurrences WHERE user_id = ? AND id = ? AND ${live}
    `).get(userId, prior.context_id)
    if (!alive) throw fail('NOTEBOOK_MUTATION_CONSUMED', '这条语境已经删除，不会重新加入', 409)
    return { created: false, contextId: alive.id, entryId: alive.word_id }
  }

  function recordMutation(userId, clientMutationId, contextId, digest, timestamp) {
    db.prepare(`
      INSERT INTO vocabulary_notebook_mutations (user_id, client_mutation_id, context_id, body_digest, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(userId, clientMutationId, contextId, digest, timestamp)
  }

  // Save one occurrence. input.word = { wordKey, entryId, kind, headword, pronunciations }.
  // Several items of one batch share a mutation id with an index suffix, so each item replays on its own.
  function addOccurrence(userId, input) {
    const replayed = replay(userId, input.clientMutationId, input.digest)
    if (replayed) return replayed
    return runTransaction(db, () => {
      const timestamp = nowIso()
      const existing = findOccurrence(userId, {
        sourceKind: input.anchor.source, paperId: input.paperId, blockId: input.anchor.blockId,
        sentenceDigest: input.sentenceDigest, start: input.anchor.start, end: input.anchor.end, surface: input.surface,
      })
      if (existing) {
        recordMutation(userId, input.clientMutationId, existing.contextId, input.digest, timestamp)
        return { created: false, contextId: existing.contextId, entryId: existing.entryId }
      }
      if (countLive(userId) >= NOTEBOOK_CONTEXT_QUOTA) throw fail('NOTEBOOK_QUOTA', '生词本已经满了，先删掉一些再加入', 429)
      let word = findWordByKey(userId, input.word.wordKey)
      if (!word) {
        const id = randomUUID()
        db.prepare(`
          INSERT INTO vocabulary_notebook_words (
            id, user_id, word_key, entry_id, kind, headword, pronunciation_json, created_at, updated_at, last_added_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, userId, input.word.wordKey, input.word.entryId ?? null, input.word.kind || 'word', input.word.headword,
          JSON.stringify(input.word.pronunciations || []), timestamp, timestamp, timestamp)
        word = { id }
      } else {
        db.prepare(`UPDATE vocabulary_notebook_words SET last_added_at = ?, updated_at = ? WHERE user_id = ? AND id = ?`)
          .run(timestamp, timestamp, userId, word.id)
      }
      const id = randomUUID()
      const values = {
        ...occurrenceValues(input),
        id, user_id: userId, word_id: word.id,
        gloss_zh: input.glossZh ?? null,
        gloss_status: input.glossZh ? 'ready' : 'empty',
        policy_version: NOTEBOOK_POLICY_VERSION,
        created_at: timestamp, updated_at: timestamp,
      }
      db.prepare(`
        INSERT INTO vocabulary_notebook_occurrences (${OCCURRENCE_COLUMNS.join(', ')})
        VALUES (${OCCURRENCE_COLUMNS.map(() => '?').join(', ')})
      `).run(...OCCURRENCE_COLUMNS.map(column => values[column]))
      recordMutation(userId, input.clientMutationId, id, input.digest, timestamp)
      return { created: true, contextId: id, entryId: word.id }
    })
  }

  // Write a converted or re-aligned anchor back. A legacy row whose anchor duplicates a live row is folded into it.
  function updateAnchor(userId, occurrenceId, input) {
    return runTransaction(db, () => {
      const row = db.prepare(`SELECT * FROM vocabulary_notebook_occurrences WHERE user_id = ? AND id = ?`).get(userId, occurrenceId)
      if (!row) return null
      const duplicate = db.prepare(`
        SELECT id FROM vocabulary_notebook_occurrences
        WHERE user_id = ? AND source_kind = ? AND paper_id = ? AND block_id = ? AND sentence_digest = ?
          AND start_cp = ? AND end_cp = ? AND id <> ?
      `).get(userId, input.anchor.source, row.paper_id, input.anchor.blockId, input.sentenceDigest,
        input.anchor.start, input.anchor.end, occurrenceId)
      if (duplicate) {
        db.prepare(`DELETE FROM vocabulary_notebook_occurrences WHERE user_id = ? AND id = ?`).run(userId, occurrenceId)
        dropEmptyWord(userId, row.word_id)
        return { folded: duplicate.id }
      }
      const values = occurrenceValues({
        ...input,
        paperId: row.paper_id,
        paperTitle: input.paperTitle ?? row.paper_title,
        groupLabel: input.groupLabel ?? row.group_label,
        groupOrder: input.groupOrder ?? row.group_order,
        role: input.role ?? row.role,
        streamOrder: input.streamOrder ?? row.stream_order,
        versionName: input.versionName ?? row.version_name,
        sourceRevision: input.sourceRevision ?? row.source_revision,
        publicationDigest: input.publicationDigest ?? row.publication_digest,
        senseId: input.senseId ?? row.sense_id,
        senseSource: input.senseSource ?? row.sense_source,
      })
      const columns = Object.keys(values).filter(column => !['paper_id'].includes(column))
      db.prepare(`
        UPDATE vocabulary_notebook_occurrences
        SET ${columns.map(column => `${column} = ?`).join(', ')}, anchor_status = 'anchored', updated_at = ?
        WHERE user_id = ? AND id = ?
      `).run(...columns.map(column => values[column]), nowIso(), userId, occurrenceId)
      return { updated: true }
    })
  }

  function updateSense(userId, occurrenceId, senseId, senseSource) {
    db.prepare(`
      UPDATE vocabulary_notebook_occurrences SET sense_id = ?, sense_source = ?, updated_at = ?
      WHERE user_id = ? AND id = ? AND sense_id IS NULL
    `).run(senseId, senseSource ?? null, nowIso(), userId, occurrenceId)
  }

  // Re-key a word to a better key (lemma:/surface: → otter entryId). Merges into an existing word of that key.
  function relinkWord(userId, wordId, word) {
    return runTransaction(db, () => {
      const current = getWord(userId, wordId)
      if (!current || current.word_key === word.wordKey) return current?.id ?? null
      const target = findWordByKey(userId, word.wordKey)
      const timestamp = nowIso()
      if (target) {
        db.prepare(`UPDATE vocabulary_notebook_occurrences SET word_id = ?, updated_at = ? WHERE user_id = ? AND word_id = ?`)
          .run(target.id, timestamp, userId, wordId)
        db.prepare(`
          UPDATE vocabulary_notebook_words SET last_added_at = MAX(last_added_at, ?), created_at = MIN(created_at, ?), updated_at = ?
          WHERE user_id = ? AND id = ?
        `).run(current.last_added_at, current.created_at, timestamp, userId, target.id)
        db.prepare(`DELETE FROM vocabulary_notebook_words WHERE user_id = ? AND id = ?`).run(userId, wordId)
        return target.id
      }
      db.prepare(`
        UPDATE vocabulary_notebook_words
        SET word_key = ?, entry_id = ?, kind = ?, headword = ?, pronunciation_json = ?, updated_at = ?
        WHERE user_id = ? AND id = ?
      `).run(word.wordKey, word.entryId ?? null, word.kind || 'word', word.headword,
        JSON.stringify(word.pronunciations || []), timestamp, userId, wordId)
      return wordId
    })
  }

  // Move one occurrence to another word (a v1 entry that held two different words after relinking).
  function moveOccurrence(userId, occurrenceId, word) {
    return runTransaction(db, () => {
      const row = db.prepare(`SELECT word_id FROM vocabulary_notebook_occurrences WHERE user_id = ? AND id = ?`).get(userId, occurrenceId)
      if (!row) return null
      let target = findWordByKey(userId, word.wordKey)
      const timestamp = nowIso()
      if (!target) {
        const id = randomUUID()
        db.prepare(`
          INSERT INTO vocabulary_notebook_words (
            id, user_id, word_key, entry_id, kind, headword, pronunciation_json, created_at, updated_at, last_added_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, userId, word.wordKey, word.entryId ?? null, word.kind || 'word', word.headword,
          JSON.stringify(word.pronunciations || []), timestamp, timestamp, timestamp)
        target = { id }
      }
      if (target.id === row.word_id) return target.id
      db.prepare(`UPDATE vocabulary_notebook_occurrences SET word_id = ?, updated_at = ? WHERE user_id = ? AND id = ?`)
        .run(target.id, timestamp, userId, occurrenceId)
      dropEmptyWord(userId, row.word_id)
      return target.id
    })
  }

  function dropEmptyWord(userId, wordId) {
    const left = db.prepare(`SELECT COUNT(*) AS n FROM vocabulary_notebook_occurrences WHERE user_id = ? AND word_id = ?`)
      .get(userId, wordId).n
    if (left === 0) db.prepare(`DELETE FROM vocabulary_notebook_words WHERE user_id = ? AND id = ?`).run(userId, wordId)
    return left
  }

  function getOccurrence(userId, occurrenceId) {
    const row = db.prepare(`SELECT * FROM vocabulary_notebook_occurrences WHERE user_id = ? AND id = ? AND ${live}`)
      .get(userId, occurrenceId)
    return row ? reviveProcessing(row, nowIso()) : null
  }

  function updateEnrichment(userId, occurrenceId, recordVersion, patch) {
    const changed = db.prepare(`
      UPDATE vocabulary_notebook_occurrences SET
        gloss_zh = ?, translation_zh = ?, target_ranges_json = ?,
        gloss_status = ?, translation_status = ?, alignment_status = ?,
        alignment_method = ?, error_code = ?, retryable = ?,
        record_version = record_version + 1, updated_at = ?
      WHERE user_id = ? AND id = ? AND record_version = ?
    `).run(
      patch.glossZh, patch.translationZh, JSON.stringify(patch.targetRanges || []),
      patch.glossStatus, patch.translationStatus, patch.alignmentStatus,
      patch.alignmentMethod, patch.errorCode, patch.retryable ? 1 : 0,
      nowIso(), userId, occurrenceId, recordVersion,
    )
    if (changed.changes !== 1) throw fail('NOTEBOOK_VERSION', `enrichment version missed ${recordVersion}`, 409)
    return true
  }

  function deleteOccurrence(userId, occurrenceId) {
    return runTransaction(db, () => {
      const row = db.prepare(`SELECT word_id FROM vocabulary_notebook_occurrences WHERE user_id = ? AND id = ?`).get(userId, occurrenceId)
      if (!row) return { deleted: false }
      db.prepare(`DELETE FROM vocabulary_notebook_occurrences WHERE user_id = ? AND id = ?`).run(userId, occurrenceId)
      const left = dropEmptyWord(userId, row.word_id)
      return { deleted: true, entryId: row.word_id, entryRemoved: left === 0, remainingContexts: left }
    })
  }

  // Delete a word, or only its occurrences in one paper when paperId is given.
  function deleteWord(userId, wordId, { paperId = null } = {}) {
    return runTransaction(db, () => {
      if (!getWord(userId, wordId)) return { deleted: false }
      const removed = paperId
        ? db.prepare(`DELETE FROM vocabulary_notebook_occurrences WHERE user_id = ? AND word_id = ? AND paper_id = ?`)
          .run(userId, wordId, paperId).changes
        : db.prepare(`DELETE FROM vocabulary_notebook_occurrences WHERE user_id = ? AND word_id = ?`).run(userId, wordId).changes
      if (paperId && removed === 0) return { deleted: false }
      const left = dropEmptyWord(userId, wordId)
      return { deleted: true, contexts: removed, remainingContexts: left, entryRemoved: left === 0 }
    })
  }

  return {
    findWordByKey,
    getWord,
    listWords,
    latestOccurrences,
    occurrencesOfWord,
    occurrencesOfUser,
    occurrencesOfPaper,
    wordsByIds,
    listPapers,
    findOccurrence,
    addOccurrence,
    updateAnchor,
    updateSense,
    relinkWord,
    moveOccurrence,
    getOccurrence,
    updateEnrichment,
    deleteOccurrence,
    deleteWord,
  }
}

function runTransaction(db, work) {
  if (db.isTransaction) return work()
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
