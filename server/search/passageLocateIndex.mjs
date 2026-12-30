import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  PASSAGE_LOCATE_MAX_CHARS, PASSAGE_LOCATE_MIN_WORDS, PASSAGE_LOCATE_NORMALIZER_VERSION, SHINGLE_WORDS,
  shingleHashes, tokenize, winnow, words,
} from '../../shared/passage-locate/fingerprint.mjs'

// 贴一段英文找原卷的侧库（F1）。全部内容都从当前发布的卷子推出来，删掉能整库重建，
// 不进主库、不进备份。表结构或归一化改了就整库清空重建（schema_version / normalizer）。
export const PASSAGE_LOCATE_SCHEMA = 'passage-locate-v1'

export function passageLocateIndexPath(rootDir, env = process.env) {
  return env.QUESTION_BANK_PASSAGE_LOCATE_PATH || path.join(rootDir, 'data', 'search', 'passage-locate.sqlite')
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS paper (
  paper_id TEXT PRIMARY KEY, version_name TEXT NOT NULL, publication_digest TEXT NOT NULL,
  visibility TEXT NOT NULL, tier TEXT NOT NULL, year INTEGER, title TEXT NOT NULL,
  indexed_at TEXT NOT NULL, status TEXT NOT NULL, error TEXT);
CREATE TABLE IF NOT EXISTS unit (
  unit_id INTEGER PRIMARY KEY, paper_id TEXT NOT NULL, group_id TEXT NOT NULL, group_type TEXT NOT NULL,
  kind TEXT NOT NULL, variant TEXT NOT NULL, words TEXT NOT NULL, display TEXT);
CREATE INDEX IF NOT EXISTS unit_paper ON unit (paper_id);
CREATE TABLE IF NOT EXISTS fp (hash INTEGER NOT NULL, unit_id INTEGER NOT NULL, PRIMARY KEY (hash, unit_id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS fp_unit ON fp (unit_id);
`

// 精排后至少要这么高的包含度（查询片段里有多大比例在这一篇里出现）才算找到。
export const MIN_CONTAINMENT = 0.5
const MAX_QUERY_WORDS = 400
const CANDIDATE_UNITS = 200
const MAX_CLUSTERS = 5
const MAX_SOURCES = 30
const SNIPPET_CHARS = 240
const SAME_PASSAGE_JACCARD = 0.6

export function openPassageLocateIndex({ filePath, readOnly = false, now = () => Date.now() } = {}) {
  if (readOnly && !existsSync(filePath)) return null
  if (!readOnly) mkdirSync(path.dirname(filePath), { recursive: true })
  const db = new DatabaseSync(filePath, readOnly ? { readOnly: true, timeout: 2000 } : { timeout: 5000 })
  db.exec('PRAGMA busy_timeout = 5000')
  if (readOnly) {
    db.exec('PRAGMA query_only = ON')
  } else {
    db.exec('PRAGMA journal_mode = WAL')
    // 可删可重建的侧库：断电最多丢最后几次写入，下次对账补上；不必每次提交都等落盘。
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec(SCHEMA)
    const read = key => db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value
    if (read('schema_version') !== PASSAGE_LOCATE_SCHEMA || read('normalizer') !== PASSAGE_LOCATE_NORMALIZER_VERSION) {
      db.exec('BEGIN IMMEDIATE')
      try {
        db.exec('DELETE FROM fp; DELETE FROM unit; DELETE FROM paper;')
        const put = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        put.run('schema_version', PASSAGE_LOCATE_SCHEMA)
        put.run('normalizer', PASSAGE_LOCATE_NORMALIZER_VERSION)
        put.run('complete', '0')
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
    // 录音稿挂错过题组的卷（BUB-779：挂到短文改错下）：删掉它的行，下次对账就重建这几份。建好以后一份也查不到。
    const misplaced = db.prepare("SELECT DISTINCT paper_id FROM unit WHERE kind = 'transcript' AND group_type <> 'listening'").all()
    for (const { paper_id: paperId } of misplaced) db.prepare('DELETE FROM paper WHERE paper_id = ?').run(paperId)
  }
  const statements = new Map()
  const sql = text => {
    if (!statements.has(text)) statements.set(text, db.prepare(text))
    return statements.get(text)
  }
  const meta = key => sql('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null
  const valid = () => meta('schema_version') === PASSAGE_LOCATE_SCHEMA && meta('normalizer') === PASSAGE_LOCATE_NORMALIZER_VERSION

  function deletePaperRows(paperId) {
    sql('DELETE FROM fp WHERE unit_id IN (SELECT unit_id FROM unit WHERE paper_id = ?)').run(paperId)
    sql('DELETE FROM unit WHERE paper_id = ?').run(paperId)
  }

  function transaction(action) {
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

  return {
    get valid() { return valid() },
    meta,
    setMeta(key, value) {
      sql('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value))
    },
    indexedPapers() {
      return new Map(sql('SELECT paper_id, version_name, publication_digest, visibility, status FROM paper').all()
        .map(row => [row.paper_id, { versionName: row.version_name, publicationDigest: row.publication_digest,
          visibility: row.visibility, status: row.status }]))
    },
    // paper: { paperId, versionName, publicationDigest, visibility, tier, year, title }
    // units: [{ groupId, groupType, kind, variant: 'source'|'completed', text, display }]
    replacePaper(paper, units) {
      const prepared = units.map(unit => {
        const list = words(unit.text)
        return { ...unit, words: list.join(' '), fingerprints: winnow(shingleHashes(list)) }
      }).filter(unit => unit.fingerprints.length)
      transaction(() => {
        deletePaperRows(paper.paperId)
        for (const unit of prepared) {
          const { lastInsertRowid } = sql(`INSERT INTO unit (paper_id, group_id, group_type, kind, variant, words, display)
            VALUES (?, ?, ?, ?, ?, ?, ?)`).run(paper.paperId, unit.groupId, unit.groupType, unit.kind, unit.variant,
            unit.words, unit.variant === 'source' ? unit.display ?? null : null)
          const insert = sql('INSERT OR IGNORE INTO fp (hash, unit_id) VALUES (?, ?)')
          for (const hash of unit.fingerprints) insert.run(hash, lastInsertRowid)
        }
        sql(`INSERT INTO paper (paper_id, version_name, publication_digest, visibility, tier, year, title, indexed_at, status, error)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ready', NULL)
          ON CONFLICT(paper_id) DO UPDATE SET version_name = excluded.version_name,
            publication_digest = excluded.publication_digest, visibility = excluded.visibility, tier = excluded.tier,
            year = excluded.year, title = excluded.title, indexed_at = excluded.indexed_at, status = 'ready', error = NULL`)
          .run(paper.paperId, paper.versionName, paper.publicationDigest, paper.visibility === 'public' ? 'public' : 'staff',
            paper.tier === 'gaokao' ? 'gaokao' : 'mock', Number.isInteger(paper.year) ? paper.year : null,
            String(paper.title ?? paper.paperId), new Date(now()).toISOString())
      })
      return { units: prepared.length, fingerprints: prepared.reduce((sum, unit) => sum + unit.fingerprints.length, 0) }
    },
    markFailed(ref, message) {
      transaction(() => {
        deletePaperRows(ref.paper_id)
        sql(`INSERT INTO paper (paper_id, version_name, publication_digest, visibility, tier, year, title, indexed_at, status, error)
          VALUES (?, ?, ?, ?, 'mock', NULL, ?, ?, 'failed', ?)
          ON CONFLICT(paper_id) DO UPDATE SET version_name = excluded.version_name,
            publication_digest = excluded.publication_digest, visibility = excluded.visibility,
            indexed_at = excluded.indexed_at, status = 'failed', error = excluded.error`)
          .run(ref.paper_id, ref.version_name, ref.publication_digest, ref.visibility === 'public' ? 'public' : 'staff',
            ref.paper_id, new Date(now()).toISOString(), String(message).slice(0, 500))
      })
    },
    removePaper(paperId) {
      transaction(() => {
        deletePaperRows(paperId)
        sql('DELETE FROM paper WHERE paper_id = ?').run(paperId)
      })
    },
    // 一次完整对账跑完才算建好（meta.complete = 1）；首建或整库重建期间前端照旧走原找题。
    get complete() { return meta('complete') === '1' },
    counts() {
      return {
        papers: sql("SELECT COUNT(*) AS n FROM paper WHERE status = 'ready'").get().n,
        failed: sql("SELECT COUNT(*) AS n FROM paper WHERE status = 'failed'").get().n,
        units: sql('SELECT COUNT(*) AS n FROM unit').get().n,
        fingerprints: sql('SELECT COUNT(*) AS n FROM fp').get().n,
      }
    },
    // 第一步：片段对上的单元，和它们所在的卷（版本、指纹），给调用方按读者过滤。
    candidates: text => candidates(sql, clip(text)),
    // 第二步：只在读得到的卷里精排。readable: [{ paperId, versionName, publicationDigest, visibility }]
    results: (text, unitIds, readable) => ({ results: unitIds.length && readable.length ? rank(sql, clip(text), unitIds, readable) : [] }),
    // canRead 返回读者此刻读到的那一行（至少带 visibility）或 false。
    locate(text, { canRead }) {
      const { tooShort, unitIds, papers } = candidates(sql, clip(text))
      if (tooShort) return { tooShort, results: [] }
      return this.results(text, unitIds, readablePapers(papers, canRead))
    },
    close() { db.close() },
  }
}

function unique(list) {
  return [...new Set(list)]
}

const clip = text => String(text ?? '').slice(0, PASSAGE_LOCATE_MAX_CHARS)
const queryWordsOf = text => words(text).slice(0, MAX_QUERY_WORDS)
const publicationKey = ref => `${ref.paperId}\u0000${ref.versionName}\u0000${ref.publicationDigest}`

/** 读者此刻读得到的卷；「未公开」标签照读者此刻的行（canRead 的 visibility），不照侧库。 */
export function readablePapers(papers, canRead) {
  return papers.flatMap(ref => {
    const live = canRead(ref)
    if (!live) return []
    return [{ ...ref, visibility: live === true ? ref.visibility : live.visibility === 'public' ? 'public' : 'staff' }]
  })
}

function candidates(sql, text) {
  const queryWords = queryWordsOf(text)
  if (queryWords.length < PASSAGE_LOCATE_MIN_WORDS) return { tooShort: true, unitIds: [], papers: [] }
  const hashes = unique(shingleHashes(queryWords))
  // 查询的全部片段对库里的 winnowing 指纹：只要有 8 个词连续相同就一定召回。
  const unitIds = sql(`SELECT unit_id, COUNT(*) AS n FROM fp WHERE hash IN (${hashes.map(() => '?').join(',')})
    GROUP BY unit_id ORDER BY n DESC LIMIT ${CANDIDATE_UNITS}`).all(...hashes).map(row => row.unit_id)
  const papers = unitIds.length ? sql(`SELECT DISTINCT p.paper_id AS paperId, p.version_name AS versionName,
      p.publication_digest AS publicationDigest, p.visibility
    FROM unit u JOIN paper p ON p.paper_id = u.paper_id AND p.status = 'ready'
    WHERE u.unit_id IN (${unitIds.map(() => '?').join(',')})`).all(...unitIds) : []
  return { unitIds, papers: papers.map(row => ({ ...row })) }
}

function rank(sql, text, unitIds, readable) {
  const queryShingles = shingleHashes(queryWordsOf(text))
  const querySet = new Set(queryShingles)
  const unitRows = sql(`SELECT u.unit_id, u.paper_id, u.group_id, u.group_type, u.kind, u.variant, u.words,
      p.version_name, p.publication_digest, p.visibility, p.tier, p.year, p.title
    FROM unit u JOIN paper p ON p.paper_id = u.paper_id AND p.status = 'ready'
    WHERE u.unit_id IN (${unitIds.map(() => '?').join(',')})`).all(...unitIds)

  // 精排：查询里有多少个片段在这一篇里出现（包含度）。只在候选上逐词核对，哈希碰撞不会混进来。
  const visibilityOf = new Map(readable.map(ref => [publicationKey(ref), ref.visibility]))
  const byGroup = new Map()
  for (const row of unitRows) {
    const ref = { paperId: row.paper_id, versionName: row.version_name, publicationDigest: row.publication_digest }
    const visibility = visibilityOf.get(publicationKey(ref))
    if (!visibility) continue // 读不到，或两步之间侧库换了版本
    row.visibility = visibility
    const docShingles = new Set(shingleHashes(row.words.split(' ')))
    const matched = new Set()
    queryShingles.forEach((hash, index) => { if (docShingles.has(hash)) matched.add(index) })
    const containment = matched.size / queryShingles.length
    if (containment < MIN_CONTAINMENT) continue
    const key = `${row.paper_id}\u0000${row.group_id}\u0000${row.kind}`
    const best = byGroup.get(key)
    if (!best || containment > best.containment) byGroup.set(key, { row, containment, matched })
  }
  if (!byGroup.size) return []

  // 同一篇被几套卷复用时合成一条：命中的查询片段集合基本一样（Jaccard ≥ 0.6）就算同一段原文。
  const hits = [...byGroup.values()].sort((a, b) => b.containment - a.containment)
  const clusters = []
  for (const hit of hits) {
    const cluster = clusters.find(item => item.kind === hit.row.kind && jaccard(item.matched, hit.matched) >= SAME_PASSAGE_JACCARD)
    if (cluster) cluster.hits.push(hit)
    else clusters.push({ kind: hit.row.kind, matched: hit.matched, hits: [hit] })
  }
  return clusters.slice(0, MAX_CLUSTERS).map(cluster => {
    const sources = cluster.hits
      .sort((a, b) => (a.row.tier === 'gaokao' ? 0 : 1) - (b.row.tier === 'gaokao' ? 0 : 1)
        || (b.row.year ?? 0) - (a.row.year ?? 0) || b.containment - a.containment
        || a.row.paper_id.localeCompare(b.row.paper_id))
      .slice(0, MAX_SOURCES)
    return {
      kind: cluster.kind,
      groupType: sources[0].row.group_type,
      excerpt: cluster.kind === 'transcript' ? null : excerptFor(sql, sources, querySet),
      sources: sources.map(({ row }) => ({
        paperId: row.paper_id, paperTitle: row.title, year: row.year ?? null, tier: row.tier,
        visibility: row.visibility, groupId: row.group_id, groupType: row.group_type,
      })),
    }
  })
}

function jaccard(a, b) {
  let both = 0
  for (const value of a) if (b.has(value)) both++
  return both / (a.size + b.size - both || 1)
}

// 命中片段只从「带空的原文」（variant = source）里截，永远不返回填好答案的全文；
// 听力原文（transcript）不给摘录，作答前不露原文。
function excerptFor(sql, sources, querySet) {
  for (const { row } of sources) {
    const source = sql(`SELECT display FROM unit WHERE paper_id = ? AND group_id = ? AND kind = ? AND variant = 'source'`)
      .get(row.paper_id, row.group_id, row.kind)
    const excerpt = source?.display ? snippet(source.display, querySet) : null
    if (excerpt) return excerpt
  }
  return null
}

export function snippet(display, querySet) {
  const tokens = tokenize(display)
  const list = tokens.map(token => token.word)
  const hashes = shingleHashes(list)
  const marked = new Array(tokens.length).fill(false)
  if (list.length < SHINGLE_WORDS) {
    if (hashes.length && querySet.has(hashes[0])) marked.fill(true)
  } else {
    hashes.forEach((hash, index) => {
      if (querySet.has(hash)) for (let at = index; at < index + SHINGLE_WORDS; at++) marked[at] = true
    })
  }
  const runs = []
  for (let index = 0; index < tokens.length; index++) {
    if (!marked[index]) continue
    let end = index
    while (end + 1 < tokens.length && marked[end + 1]) end++
    runs.push({ first: index, last: end })
    index = end
  }
  if (!runs.length) return null
  const longest = runs.reduce((best, run) => (run.last - run.first > best.last - best.first ? run : best))
  // 从命中段所在句子的句首截起，最多 SNIPPET_CHARS 个字符。
  const runStart = tokens[longest.first].start
  const before = display.slice(0, runStart)
  const sentenceBreak = Math.max(before.lastIndexOf('\n'), ...['. ', '! ', '? ', '." ', '!" ', '?" ', '.” ', '!” ', '?” ']
    .concat(['。', '！', '？'])
    .map(mark => { const at = before.lastIndexOf(mark); return at < 0 ? -1 : at + mark.length - 1 }))
  let start = sentenceBreak >= 0 ? sentenceBreak + 1 : 0
  if (runStart - start > SNIPPET_CHARS / 2) start = runStart
  while (start < runStart && /\s/u.test(display[start])) start++
  let end = Math.min(display.length, start + SNIPPET_CHARS)
  const tail = display.slice(tokens[longest.last].end, end).search(/[.!?。！？](?=\s|$|["”’])/u)
  if (tail >= 0 && tokens[longest.last].end + tail + 1 <= end) end = tokens[longest.last].end + tail + 1
  if (end < display.length && end - start >= SNIPPET_CHARS) {
    const space = display.lastIndexOf(' ', end)
    if (space > runStart) end = space
  }
  const text = display.slice(start, end).replace(/\s+/gu, ' ').trim()
  const highlights = unique(runs
    .filter(run => tokens[run.first].start >= start && tokens[run.first].start < end)
    .map(run => display.slice(tokens[run.first].start, Math.min(end, tokens[run.last].end)).replace(/\s+/gu, ' ').trim())
    .filter(part => part.length >= 2))
  return {
    // 截在句末就不再补「…」，免得出现「digit.…」。
    text: `${start > 0 && !/[.!?"”。！？]\s*$/u.test(display.slice(0, start)) ? '…' : ''}${text}${end < display.length && !/[.!?"”。！？]$/u.test(text) ? '…' : ''}`,
    highlights,
  }
}
