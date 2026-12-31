import { assertPublishedGroupCoverage, indexedGroupOwnership, offlineGroupOwnership } from './groupOwnershipReader.mjs'
import { placeholders, sqliteBatches, sqliteBatchSize } from './sqliteBatches.mjs'

const groupSourceTables = `
  FROM question_groups qg
  JOIN passages p ON p.id = qg.passage_id
  JOIN sources s ON s.id = p.source_id
`

const groupSourceQuery = `
  SELECT qg.id, qg.instruction, qg.group_type, qg.note AS group_note,
    qg.title, qg.default_score, qg.difficulty,
    p.id AS passage_id, p.title AS passage_title, p.material_text, p.summary, p.theme, p.discourse_type, p.word_count, p.note AS passage_note,
    s.id AS source_id, s.source_type, s.year, s.month, s.region, s.paper_name, s.section, s.created_at,
    s.publisher, s.original_url, s.file_ref, s.note AS source_note
  ${groupSourceTables}
`

export function dbOnlyPrintQuery(ids) {
  return `
    SELECT q.group_id AS id, COUNT(*) AS question_count,
      SUM(CASE WHEN trim(q.stem) = '' THEN 1 ELSE 0 END) AS missing_stem_count,
      SUM(CASE WHEN NOT EXISTS (
        SELECT 1 FROM options o WHERE o.question_id = q.id AND trim(o.content) <> ''
      ) THEN 1 ELSE 0 END) AS missing_option_count
    FROM questions q
    WHERE q.group_id IN (${placeholders(ids)})
    GROUP BY q.group_id
  `
}

export function createGroupWorkingSet({ db, reader, root, batchLimit, useDbOnly }) {
  const batchSize = sqliteBatchSize(db, { limit: batchLimit })
  const metrics = { groups: 0, claimHits: 0, papers: 0, sourceBindings: 0, journalPapers: 0, representations: 0, files: 0, bytes: 0, shaBytes: 0, dbOnlyGroups: 0, dbOnlyQuestions: 0 }
  const rows = new Map()
  const sourceRefs = new Map()
  const cardValues = new Map()
  const matches = new Map()
  const representations = new Map()
  const loadedGroups = new Set()
  const printGroups = new Map()

  function sources(ids) {
    const pending = [...new Set(ids)].filter(id => !rows.has(id))
    for (const batch of sqliteBatches(pending, batchSize)) {
      for (const id of batch) rows.set(id, null)
      const found = db.prepare(`${groupSourceQuery} WHERE qg.id IN (${placeholders(batch)})`).all(...batch)
      reader?.preloadSourcePublications(found.map(row => row.file_ref), batchSize)
      for (const row of found) rows.set(row.id, row)
    }
    return rows
  }

  function preloadSourceRefs(ids) {
    if (!reader) return
    const pending = [...new Set(ids)].filter(id => !rows.has(id) && !sourceRefs.has(id))
    for (const batch of sqliteBatches(pending, batchSize)) {
      const found = db.prepare(`SELECT qg.id, s.file_ref ${groupSourceTables}
        WHERE qg.id IN (${placeholders(batch)})`).all(...batch)
      reader.preloadSourcePublications(found.map(row => row.file_ref), batchSize)
      for (const id of batch) sourceRefs.set(id, null)
      for (const row of found) sourceRefs.set(row.id, row.file_ref)
    }
  }

  function cardRows(ids) {
    sources(ids)
    const visible = [...new Set(ids)].filter(id => rows.get(id) && !hidden(id))
    const pending = visible.filter(id => !cardValues.has(id))
    for (const batch of sqliteBatches(pending, batchSize)) {
      for (const id of batch) cardValues.set(id, null)
      const marks = placeholders(batch)
      const questions = db.prepare(`
        SELECT group_id AS id, COUNT(*) AS question_count,
          COALESCE(MAX(CASE WHEN display_order = 1 THEN stem END), '') AS hit,
          COALESCE(MAX(CASE WHEN display_order = 1 THEN answer END), '') AS answer_preview
        FROM questions WHERE group_id IN (${marks}) GROUP BY group_id
      `).all(...batch)
      for (const row of questions) cardValues.set(row.id, row)
      const tags = db.prepare(`
        SELECT tl.target_id AS id, GROUP_CONCAT(DISTINCT t.name) AS tags FROM tag_links tl
        JOIN tags t ON t.id = tl.tag_id AND t.is_active = 1
        WHERE tl.target_type = 'question_group' AND tl.target_id IN (${marks}) GROUP BY tl.target_id
      `).all(...batch)
      for (const { id, tags: value } of tags) cardValues.set(id, { ...cardValues.get(id), tags: value })
    }
    return visible.map(id => ({
      ...rows.get(id), question_count: 0, hit: '', answer_preview: '', tags: '', ...cardValues.get(id),
    }))
  }

  function hidden(id) {
    if (!reader) return false
    const fileRef = sourceRefs.has(id) ? sourceRefs.get(id) : sources([id]).get(id)?.file_ref
    return reader.sourceHidden(fileRef)
  }

  function resolve(ids) {
    if (reader) sources(ids)
    const pending = [...new Set(ids)].filter(id => !loadedGroups.has(id) && !hidden(id))
    if (!pending.length) return matches
    const found = reader ? indexedGroupOwnership({
      db, reader, root, ids: pending, sourceRefs: pending.map(id => rows.get(id)?.file_ref),
      batchSize, metrics, representations,
    })
      : offlineGroupOwnership(db, root, pending)
    for (const id of pending) {
      loadedGroups.add(id)
      if (found.has(id)) matches.set(id, found.get(id))
    }
    metrics.groups += pending.length
    return matches
  }

  function printRows(ids) {
    resolve(ids)
    const pending = [...new Set(ids)].filter(id => !printGroups.has(id))
    const offlineRows = new Map()
    if (!reader) {
      const unknown = pending.filter(id => !rows.has(id))
      for (const batch of sqliteBatches(unknown, batchSize)) {
        const candidates = db.prepare(`
          SELECT qg.id, qg.instruction, qg.group_type, p.material_text, p.summary
          FROM question_groups qg JOIN passages p ON p.id = qg.passage_id
          WHERE qg.id IN (${placeholders(batch)})
        `).all(...batch)
        for (const row of candidates) offlineRows.set(row.id, row)
      }
    }
    const missing = []
    for (const id of pending) {
      const row = hidden(id) ? null : rows.get(id) ?? offlineRows.get(id) ?? null
      printGroups.set(id, row)
      if (row && !matches.has(id) && useDbOnly(row)) missing.push(id)
    }
    metrics.dbOnlyGroups += missing.length
    for (const batch of sqliteBatches(missing, batchSize)) {
      const counts = db.prepare(dbOnlyPrintQuery(batch)).all(...batch)
      for (const count of counts) {
        metrics.dbOnlyQuestions += count.question_count
        printGroups.set(count.id, { ...printGroups.get(count.id), ...count })
      }
    }
    return printGroups
  }
  function preloadPaperIds(ids) {
    reader?.preloadCurrent(ids, batchSize)
  }

  function assertPublicationCoverage(paperId, row) {
    if (reader) assertPublishedGroupCoverage({ db, root, paperId, row })
  }

  return { sources, preloadSourceRefs, cardRows, resolve, printRows, hidden, preloadPaperIds, assertPublicationCoverage, metrics, batchSize }
}
