// BUB-488: the order of the full question-group list (paper by paper, groups by their true
// position in the paper), read from small covering indexes instead of the table rows.
//
// The plain join looked each passage up by id and read its row (the passage text lives
// there) only for source_id, read each paper's row the same way, and scanned the group
// rows: cold, that one statement could read the whole of those tables in one slice
// (production 12-11: passages 8.9 MB, sources 2.2 MB, groups 1.1 MB). Materializing the
// passage and paper columns lets SQLite scan the covering idx_passages_id_source and idx_sources_list_order (a lookup by id would pick the unique
// index and read the row), and idx_question_groups_list_order covers the group columns, so
// a cold sort reads about 1 MB. Without the indexes it reads the tables as before.
//
// Within one paper, groups sort by question_groups.display_order: sorting the section TEXT
// put 第三部分 before 第二部分 (Chinese numerals by codepoint).

// The indexes are created by ensureDatabaseShape in server/api.mjs (kept there so the deploy
// classifier sees bank DDL) and declared in data/sql/schema.sql.
//
// whereClause filters the inner columns (year, region, paper_name, display_order, title).
// A filtered call (one group, one paper set) keeps the plain join: it reads a few rows by id,
// where scanning the indexes would cost ~1 ms per call.
const plainJoinOrderSql = whereClause => `
    SELECT id FROM (
      SELECT qg.id AS id, s.year AS year, s.region AS region, s.paper_name AS paper_name,
        qg.display_order AS display_order, qg.title AS title
      FROM question_groups qg
      JOIN passages p ON p.id = qg.passage_id
      JOIN sources s ON s.id = p.source_id
    )
    ${whereClause}
    ORDER BY year DESC, region, paper_name, display_order, title, id
  `

export function questionGroupOrderSql(whereClause = '') {
  if (whereClause) return plainJoinOrderSql(whereClause)
  return `
    WITH passage_sources AS MATERIALIZED (SELECT id, source_id FROM passages),
      papers AS MATERIALIZED (SELECT id, year, region, paper_name FROM sources)
    SELECT id FROM (
      SELECT qg.id AS id, s.year AS year, s.region AS region, s.paper_name AS paper_name,
        qg.display_order AS display_order, qg.title AS title
      FROM question_groups qg
      JOIN passage_sources p ON p.id = qg.passage_id
      JOIN papers s ON s.id = p.source_id
    )
    ORDER BY year DESC, region, paper_name, display_order, title, id
  `
}
