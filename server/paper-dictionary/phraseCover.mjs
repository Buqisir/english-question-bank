// 短语已判义项后，它的固定词不再单独判义（规划 12-17）；空位里的词照常判。
// 固定词位置：短语行的 parts_json（有空位时每段固定词的起止，连着的并成一段），没有就是整个范围（连写短语）。
// 判义队列（senseQueue）和卷的待判计数（otterIndex refreshPaperCounts）共用这一个口径。

// 这份卷已判短语行的固定词段，按 `${blockKey}#${sentence}` 分组。没有就返回空 Map。
export function judgedPhraseParts(db, paperId, { role = null } = {}) {
  const parts = new Map()
  for (const row of db.prepare(`SELECT o.block_key, o.sentence, o.start_cp, o.end_cp, o.parts_json FROM occurrence o
      JOIN entry e ON e.entry_id = o.entry_id
    WHERE o.paper_id = ? AND o.sense_id IS NOT NULL AND e.kind = 'phrase' AND (? IS NULL OR o.role = ?)`).all(paperId, role, role)) {
    addPhraseParts(parts, row)
  }
  return parts
}

// 一行已判短语的固定词段加进去（判义队列一遍读完一份卷的行时也用它）。
export function addPhraseParts(parts, row) {
  const key = `${row.block_key}#${row.sentence}`
  if (!parts.has(key)) parts.set(key, [])
  parts.get(key).push(...phrasePartsOf(row.parts_json, row.start_cp, row.end_cp))
}

export function phrasePartsOf(partsJson, start, end) {
  if (partsJson) {
    try {
      const parsed = JSON.parse(partsJson)
      if (Array.isArray(parsed) && parsed.length) return parsed
    } catch { /* 坏的 parts 按整个范围算 */ }
  }
  return [[start, end]]
}

// 一处单词（同块同句的 [start, end)）整个落在某段固定词里。
export const coveredByParts = (parts, blockKey, sentence, start, end) =>
  (parts.get(`${blockKey}#${sentence}`) ?? []).some(([from, to]) => start >= from && end <= to)
