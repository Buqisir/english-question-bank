// 判义队列：从 otter.sqlite 取待判清单、按判义规则写回义项（獭獭词典第 4 期）。
// 只给 Owner 和导题账号用（routes 里校验）。写入一律走 index.writeSenseAnnotations。
// 预算沿用 dict-update：真题和短语全判；模拟卷每词每卷最多 2 处（优先不同句子），
// sense-priority.json 里的词不受这个上限。歧义组（同一处的几个候选词条）整组出、整组算一处。
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { startNamed } from '../observability.mjs'
import { senseEntryOf } from './otter.mjs'
import { formMatches } from '../../shared/paper-dictionary/formOnlySenseMatch.mjs'
import { namedPlaces, placeKey } from './nameMarks.mjs'
import { roleOf } from './otterIndex.mjs'
import { addPhraseParts, coveredByParts, phrasePartsOf } from './phraseCover.mjs'
import { runStepsSync } from './steps.mjs'

export const SENSE_QUEUE_SCHEMA = 'otter-sense-queue-v1'
export const SENSE_SOURCES = new Set(['agent', 'neighbor', 'single-sense'])
const MOCK_PER_ENTRY = 2
const MAX_WRITE_ROWS = 5000
const RULE_VERSION_PATTERN = /^[a-z0-9][a-z0-9.:_-]{0,63}$/

// 词条里判义用到的部分（词头、义项），按文件只读一次；词条文件只随部署变。服务器上用词典启动时异步读好的
// 那一份（otter.senseEntries，BUB-491）；这里是脚本和测试用的同步版本。
export function readSenseEntries(rootDir) {
  const dir = path.join(rootDir, 'server', 'paper-dictionary', 'otter-data', 'entries')
  const entries = new Map()
  let names = []
  try { names = readdirSync(dir).filter(name => name.endsWith('.json')) } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  for (const name of names) {
    const entry = senseEntryOf(JSON.parse(readFileSync(path.join(dir, name), 'utf8')))
    if (entry) entries.set(entry.entryId, entry)
  }
  return entries
}

export function readSensePriority(rootDir) {
  try {
    const { entries = [] } = JSON.parse(readFileSync(path.join(rootDir, 'server', 'paper-dictionary', 'otter-data',
      'sense-priority.json'), 'utf8'))
    return new Set(entries.filter(id => typeof id === 'string'))
  } catch (error) {
    if (error.code === 'ENOENT') return new Set()
    throw error
  }
}

// 真题单义项直判放行名单（规划 12-19 PT：BUB-518 这一批单义项词条重抽 50 处 50/50 后放开，只这一批）。
// 名单只有一份，在判义脚本旁边。缺失或读坏都当空名单：真题一律不直判，是安全的方向。调用方读一次后缓存。
export const GAOKAO_SINGLE_SENSE_FILE = path.join('scripts', 'paper-dictionary', 'sense-judge', 'single-sense-gaokao-allow.json')
export function readGaokaoSingleSenseAllow(rootDir) {
  try {
    const { entryIds } = JSON.parse(readFileSync(path.join(rootDir, GAOKAO_SINGLE_SENSE_FILE), 'utf8'))
    return Array.isArray(entryIds) ? new Set(entryIds.filter(id => typeof id === 'string' && id)) : new Set()
  } catch {
    return new Set()
  }
}

// 真题 single-sense 捷径默认不用（规划线程 2026-12-10：新义最可能在真题里发现，真题全给 Agent）；
// 只有放行名单里的词条例外（readGaokaoSingleSenseAllow）。
// 折叠义也算义项（BUB-509）：1 个常见义加几个折叠义的词条不是单义项，否则卷里用的折叠义会被直写成常见义。
// 带 form 的义项（只用于某个词形，规划 12-20）：这处的表面形式就是某个 form → 不直判，交 Agent；
// 表面形式是别的词形 → 不算那些 form 义项（develop 只剩一个非 form 义项时 develops 照常直判，developed 不直判）。
// 不知道表面形式时按全部义项算（保守）。
export function singleSenseOf(entry, tier, gaokaoAllow = null, surface = null) {
  if (!entry) return null
  if (tier === 'gaokao' && !gaokaoAllow?.has(entry.entryId)) return null
  const form = typeof surface === 'string' && surface ? surface : null
  if (form && entry.senses.some(sense => formMatches(sense, form))) return null
  const senses = form ? entry.senses.filter(sense => !sense.form) : entry.senses
  return senses.length === 1 ? senses[0].senseId : null
}

// BUB-604：当初按单义项直接写的判义，词条后来补了义项，就从没在几个义项里选过（colourful 的 history 一直挂在「色彩鲜艳的」）。
// 这种处回到清单重判，只收 agent（新义项在近邻样本库里没有样本，近邻只会再选回旧义项，还让这处不再列出）；
// 判完来源变成 agent 就不再出现。重判前旧义项照旧显示，不清、不重新匹配。
const isStaleSingle = (row, entries) => row.sense_source === 'single-sense' && entries.has(row.entry_id)
  && singleSenseOf(entries.get(row.entry_id), 'mock', null, row.surface) === null

// 每份卷里要重判的处数（总表的 stale，和 pending 分开）：只扫 occurrence_single_sense 这个部分索引，不读出现行。
// 索引还没建好（刚升级、写入线程还没轮到）返回 null。在 insights worker 里跑，分步。
// skip：虚词名单（Owner 12-16：虚词不判），它们补了义项也没人重判，不计入，否则这些卷的 stale 永远不归零。
export function* staleCountsSteps(index, entries, skip = new Set()) {
  const db = index.db
  if (!db?.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'occurrence_single_sense'").get()) return null
  const counts = {}
  let last = null
  let stale = false
  for (const row of db.prepare(`SELECT entry_id, surface, paper_id, COUNT(*) AS n FROM occurrence INDEXED BY occurrence_single_sense
    WHERE sense_source = 'single-sense' GROUP BY entry_id, surface, paper_id`).iterate()) {
    if (row.entry_id !== last?.entry_id || row.surface !== last.surface) {
      stale = !skip.has(row.entry_id) && isStaleSingle({ ...row, sense_source: 'single-sense' }, entries)
    }
    last = row
    if (stale) counts[row.paper_id] = (counts[row.paper_id] ?? 0) + row.n
    yield
  }
  return counts
}

export function listQueuePapers(index, stale = null) {
  const db = index.db
  if (!db) return []
  // Counts the writer keeps on paper_index. A paper it has not filled yet (just after the columns were added, or an
  // older file) answers null, meaning still counting: counting here would read the occurrence table on the main
  // thread. Callers skip such a paper or ask again later.
  const columns = new Set(db.prepare('PRAGMA table_info(paper_index)').all().map(column => column.name))
  const hasCounts = columns.has('pending_count')
  // pendingContent：去掉判义虚词名单之后的待判数（规划 12-16）；null = 还在数，或名单没读到。
  return db.prepare(`SELECT paper_id, version_name, tier, year, visibility, indexed_at,
      ${hasCounts ? 'pending_count AS pending, occurrence_count AS total' : 'NULL AS pending, NULL AS total'},
      ${columns.has('pending_content_count') ? 'pending_content_count' : 'NULL'} AS pending_content
    FROM paper_index WHERE status = 'indexed' ORDER BY pending IS NULL, pending DESC, paper_id`).all()
    .map(row => ({ paperId: row.paper_id, versionName: row.version_name, tier: row.tier, year: row.year ?? null,
      visibility: row.visibility, indexedAt: row.indexed_at, pending: row.pending, pendingContent: row.pending_content, total: row.total,
      stale: stale ? stale[row.paper_id] ?? 0 : null }))
}

// 一份卷的出现行只读一遍、一行让一次：待判的行、已判短语的固定词段、每块各句的起点（按句序）都从这一遍里取。
// 分几条带条件的查询读时，条件命中少的那条一步要跳过几千行才出一行，冷盘上中途让不出来。
function* paperRowsSteps(db, paperId, entries) {
  const pending = []
  const judgedParts = new Map()
  const bounds = new Map()
  const seen = new Set()
  const note = row => {
    const key = `${row.block_key}#${row.sentence}#${row.sentence_start}`
    if (seen.has(key)) return
    seen.add(key)
    if (!bounds.has(row.block_key)) bounds.set(row.block_key, [])
    bounds.get(row.block_key).push({ sentence: row.sentence, sentence_start: row.sentence_start })
  }
  for (const row of db.prepare(`SELECT o.*, CASE WHEN o.sense_id IS NOT NULL
      THEN (SELECT e.kind FROM entry e WHERE e.entry_id = o.entry_id) END AS judged_kind
    FROM occurrence o WHERE o.paper_id = ? ORDER BY o.ordinal, o.sentence, o.start_cp, o.entry_id`).iterate(paperId)) {
    note(row)
    // 要重判的短语行（isStaleSingle）旧义项还在显示：它的固定词仍算已判，不进清单。
    if (row.sense_id === null || isStaleSingle(row, entries)) pending.push(row)
    if (row.sense_id !== null && row.judged_kind === 'phrase') addPhraseParts(judgedParts, row)
    yield
  }
  for (const row of db.prepare('SELECT block_key, sentence, sentence_start FROM stray_word WHERE paper_id = ?').iterate(paperId)) {
    note(row)
    yield
  }
  for (const list of bounds.values()) list.sort((x, y) => x.sentence - y.sentence || x.sentence_start - y.sentence_start)
  return { pending, judgedParts, bounds }
}

// 一份卷里按块取原句：每块只查一次、只拆一次码点。块不在时 null（和原来 JOIN block 一样，那一处不出）。
function sentenceReader(db, paperId, bounds) {
  const statement = db.prepare('SELECT text, block_hash, block_kind, ordinal FROM block WHERE paper_id = ? AND block_key = ?')
  const blocks = new Map()
  const blockOf = blockKey => {
    if (!blocks.has(blockKey)) blocks.set(blockKey, statement.get(paperId, blockKey) ?? null)
    return blocks.get(blockKey)
  }
  const textOf = (blockKey, sentence) => {
    const block = blockOf(blockKey)
    const list = bounds.get(blockKey) ?? []
    const at = list.findIndex(item => item.sentence === sentence)
    if (at < 0) return null
    block.points ??= [...block.text]
    return block.points.slice(list[at].sentence_start, list[at + 1]?.sentence_start ?? block.points.length).join('').trim()
  }
  return { blockOf, textOf }
}

// 这份卷的游离词（stray_word：卷面上词典里没有的词），只要正文和选项（不要题干、答案）。
// 侧表每日增量用（规划 12-16）：每处给锚点，原句按句去重放 sentences。专名不筛，调用方自己过滤。
function* straysSteps(db, paperId, sentenceAt) {
  const rows = db.prepare(`SELECT s.block_key, s.sentence, s.start_cp, s.end_cp, s.surface, s.fold, s.lemma,
      b.block_kind, b.block_hash, b.ordinal FROM stray_word s
      JOIN block b ON b.paper_id = s.paper_id AND b.block_key = s.block_key
    WHERE s.paper_id = ? ORDER BY b.ordinal, s.block_key, s.sentence, s.start_cp, s.end_cp`).iterate(paperId)
  const strays = []
  const sentences = []
  const seen = new Set()
  for (const row of rows) {
    yield
    const role = roleOf(row.block_kind)
    if (role !== 'passage' && role !== 'option') continue
    strays.push({ fold: row.fold, surface: row.surface, lemma: row.lemma ?? null, blockKey: row.block_key, role,
      sentence: row.sentence, start: row.start_cp, end: row.end_cp })
    const key = `${row.block_key}#${row.sentence}`
    if (seen.has(key)) continue
    seen.add(key)
    sentences.push({ blockKey: row.block_key, sentence: row.sentence, blockHash: row.block_hash,
      sentenceText: sentenceAt.textOf(row.block_key, row.sentence) })
  }
  return { strays, sentences }
}

// 一份卷的待判清单。每一项是卷面上的一处（歧义组合成一处），带原句和各候选词条的义项。
// inBudget 表示这处在 Agent 判义预算内；近邻和单义项可以判全部，不受预算限制。
// 分步算（BUB-567）：insights worker 边算边让出；调用方要保证从头到尾看到同一份库（worker 用一条自己的只读连接、开着读事务）。
export const pendingForPaper = (index, entries, paperId, options) => runStepsSync(pendingSteps(index, entries, paperId, options))

export function* pendingSteps(index, entries, paperId, { priority = new Set(), strays = false, gaokaoSingle = null } = {}) {
  const db = index.db
  if (!db) return null
  const paper = db.prepare(`SELECT * FROM paper_index WHERE paper_id = ? AND status = 'indexed'`).get(paperId)
  if (!paper) return null
  // judgedParts：已判短语的固定词不再单独判义（规划 12-17）；空位里的词照常判。和 paper_index 的待判计数同一口径。
  const { pending, judgedParts, bounds } = yield* paperRowsSteps(db, paperId, entries)
  const sentenceAt = sentenceReader(db, paperId, bounds)
  const isPhraseId = id => entries.get(id)?.kind === 'phrase'
  // 标了专名的几处不再判词义（BUB-564）；挂着短语的照常判。
  const named = namedPlaces(db, paperId)
  const items = []
  const byPlace = new Map()
  // 每处在卷里的位置（第一行的排序键），分页游标用：判义写回会让前面的处离开队列，按位置续翻不会跳过或重复。
  const positions = new Map()
  for (const row of pending) {
    yield
    const block = sentenceAt.blockOf(row.block_key)
    if (!block) continue
    if (judgedParts.size && !isPhraseId(row.entry_id)
      && coveredByParts(judgedParts, row.block_key, row.sentence, row.start_cp, row.end_cp)) continue
    if (row.sense_id === null && !isPhraseId(row.entry_id)
      && named.has(placeKey(row.block_key, row.sentence, row.start_cp, row.end_cp))) continue
    const place = row.candidate_group !== null && row.candidate_group !== undefined
      ? `g:${row.candidate_group}` : `o:${row.id}`
    let item = byPlace.get(place)
    if (!item) {
      item = {
        paperId, blockKey: row.block_key, groupId: row.group_id, groupType: row.group_type, blockKind: block.block_kind,
        role: row.role, sentence: row.sentence, start: row.start_cp, end: row.end_cp, surface: row.surface,
        blockHash: block.block_hash, sentenceText: sentenceAt.textOf(row.block_key, row.sentence),
        ambiguous: Boolean(row.ambiguous), candidates: [], inBudget: false, singleSense: null,
        // 固定词的位置（有空位的短语才有，连写短语为 null）：挂起范围内单词时只挂固定词，空位里的词不挂。
        parts: row.parts_json ? phrasePartsOf(row.parts_json, row.start_cp, row.end_cp) : null,
      }
      byPlace.set(place, item)
      positions.set(item, [row.ordinal, row.sentence, row.start_cp, row.entry_id])
      items.push(item)
    }
    item.candidates.push(row.entry_id)
    if (row.sense_id !== null) Object.assign(item, { staleSense: row.sense_id, agentOnly: true })
  }
  const used = new Map()
  for (const item of items) {
    yield
    const phrase = item.candidates.some(id => entries.get(id)?.kind === 'phrase')
    const own = item.candidates.length === 1 ? entries.get(item.candidates[0]) : null
    item.singleSense = own ? singleSenseOf(own, paper.tier, item.ambiguous ? null : gaokaoSingle, item.surface) : null
    if (paper.tier === 'gaokao' || phrase || item.ambiguous || item.staleSense || item.candidates.some(id => priority.has(id))) {
      item.inBudget = true
      continue
    }
    const key = item.candidates[0]
    const seen = used.get(key) ?? { count: 0, sentences: new Set() }
    used.set(key, seen)
    const sentenceKey = `${item.blockKey}#${item.sentence}`
    if (seen.count < MOCK_PER_ENTRY && !seen.sentences.has(sentenceKey)) {
      item.inBudget = true
      seen.count++
      seen.sentences.add(sentenceKey)
    }
  }
  const used2 = new Map(used)
  // 第二轮：同一句里的第二处在不同句子凑不满 2 处时补上（与 dict-update 的「优先不同句子」一致）。
  for (const item of items) {
    if (item.inBudget) continue
    const seen = used2.get(item.candidates[0])
    if (seen && seen.count < MOCK_PER_ENTRY) {
      item.inBudget = true
      seen.count++
    }
  }
  yield
  const entryIds = new Set(items.flatMap(item => item.candidates))
  const senseEntries = Object.fromEntries([...entryIds].map(id => {
    const entry = entries.get(id)
    return [id, entry ? { headword: entry.headword, kind: entry.kind, senses: entry.senses } : null]
  }))
  const result = {
    schema: SENSE_QUEUE_SCHEMA,
    paper: { paperId, versionName: paper.version_name, tier: paper.tier, year: paper.year ?? null,
      visibility: paper.visibility, indexedAt: paper.indexed_at },
    entries: senseEntries,
    items,
    // 游离词只在请求带 include=strays 时给（规划 12-16：daily、短语扫读用不到，不多背）。
    ...(strays ? yield* straysSteps(db, paperId, sentenceAt) : {}),
  }
  // 不进 JSON：只给 queuePage 分页用。
  Object.defineProperty(result, 'positions', { value: positions })
  return result
}

const comparePosition = (a, b) => {
  for (let at = 0; at < a.length; at++) {
    if (a[at] === b[at]) continue
    return typeof a[at] === 'number' ? a[at] - b[at] : (a[at] < b[at] ? -1 : 1)
  }
  return 0
}
export const SENSE_QUEUE_KINDS = new Set(['phrase', 'word'])
export const SENSE_QUEUE_MAX_LIMIT = 5000

// 读查询参数：kind（phrase / word）、limit（1..5000）、cursor（上一页的 nextCursor）。都不带就是整份。
// 返回 { kind, limit, cursor } 或抛 400。
export function queuePageOptions(searchParams) {
  const kind = searchParams?.get('kind') ?? null
  if (kind !== null && !SENSE_QUEUE_KINDS.has(kind)) throw Object.assign(new Error('kind 只能是 phrase 或 word'), { status: 400 })
  const rawLimit = searchParams?.get('limit') ?? null
  const limit = rawLimit === null ? null : Number(rawLimit)
  if (limit !== null && !(Number.isInteger(limit) && limit >= 1 && limit <= SENSE_QUEUE_MAX_LIMIT)) {
    throw Object.assign(new Error(`limit 要是 1 到 ${SENSE_QUEUE_MAX_LIMIT} 的整数`), { status: 400 })
  }
  const rawCursor = searchParams?.get('cursor') ?? null
  let cursor = null
  if (rawCursor !== null) {
    try { cursor = JSON.parse(Buffer.from(rawCursor, 'base64url').toString('utf8')) } catch { cursor = null }
    const valid = Array.isArray(cursor) && cursor.length === 4 && Number.isInteger(cursor[0]) && Number.isInteger(cursor[1])
      && Number.isInteger(cursor[2]) && typeof cursor[3] === 'string'
    if (!valid) throw Object.assign(new Error('cursor 不对'), { status: 400 })
  }
  const include = searchParams?.get('include') ?? null
  if (include !== null && include !== 'strays') throw Object.assign(new Error('include 只能是 strays'), { status: 400 })
  return { kind, limit, cursor, strays: include === 'strays' }
}

// 整份清单按 kind 筛、按位置分页。inBudget 已按整份卷算好，筛选和分页不改它。
// 带了 kind、limit 或 cursor 时：entries 只留这一页用到的词条，返回加 nextCursor（没有下一页为 null）；
// kind=word 的每处另加 inPhrase：这处落在同一句里某个待判短语的固定词里（空位里的词不算）。什么都不带时和原来的整份一样。
export function queuePage(result, { kind = null, limit = null, cursor = null } = {}) {
  if (!result || (kind === null && limit === null && cursor === null)) return result
  const entries = result.entries
  const isPhrase = item => item.candidates.some(id => entries[id]?.kind === 'phrase')
  const phraseSpans = new Map()
  if (kind === 'word') {
    for (const item of result.items) {
      if (!isPhrase(item)) continue
      const key = `${item.blockKey}#${item.sentence}`
      if (!phraseSpans.has(key)) phraseSpans.set(key, [])
      phraseSpans.get(key).push(...item.parts ?? [[item.start, item.end]])
    }
  }
  let items = result.items
  if (kind === 'phrase') items = items.filter(isPhrase)
  else if (kind === 'word') items = items.filter(item => !isPhrase(item))
  if (cursor) items = items.filter(item => comparePosition(result.positions.get(item), cursor) > 0)
  const more = limit !== null && items.length > limit
  if (limit !== null) items = items.slice(0, limit)
  const last = more ? result.positions.get(items.at(-1)) : null
  if (kind === 'word') {
    items = items.map(item => ({ ...item, inPhrase: (phraseSpans.get(`${item.blockKey}#${item.sentence}`) ?? [])
      .some(([start, end]) => item.start >= start && item.end <= end) }))
  }
  const used = new Set(items.flatMap(item => item.candidates))
  return {
    schema: result.schema,
    paper: result.paper,
    entries: Object.fromEntries(Object.entries(entries).filter(([id]) => used.has(id))),
    items,
    // 游离词不分页，只放在第一页（不带 cursor 的那页）。
    ...(cursor || !result.strays ? {} : { strays: result.strays, sentences: result.sentences }),
    nextCursor: last ? Buffer.from(JSON.stringify(last)).toString('base64url') : null,
  }
}

// 清单编成 JSON 字节，分步：顶层的数组、对象一项一项编，内容和 JSON.stringify(result) 逐字节相同。
// 返回独占一块 ArrayBuffer 的 Uint8Array（worker 要 transfer）。
const JSON_CHUNK = 32768
export function* encodeSteps(result) {
  const chunks = []
  let bytes = 0
  let text = ''
  const push = piece => {
    text += piece
    if (text.length < JSON_CHUNK) return
    flush()
  }
  const flush = () => {
    const chunk = Buffer.from(text, 'utf8')
    chunks.push(chunk)
    bytes += chunk.length
    text = ''
  }
  push('{')
  let first = true
  for (const [key, value] of Object.entries(result)) {
    if (value === undefined) continue
    push(`${first ? '' : ','}${JSON.stringify(key)}:`)
    first = false
    if (value === null || typeof value !== 'object') { push(JSON.stringify(value)); continue }
    const list = Array.isArray(value)
    push(list ? '[' : '{')
    let open = true
    for (const [name, item] of list ? value.entries() : Object.entries(value)) {
      const encoded = JSON.stringify(item)
      if (!list && encoded === undefined) continue
      push(`${open ? '' : ','}${list ? '' : `${JSON.stringify(name)}:`}${encoded ?? 'null'}`)
      open = false
      yield
    }
    push(list ? ']' : '}')
  }
  push('}')
  flush()
  const out = new Uint8Array(bytes)
  let at = 0
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length }
  return out
}

// 校验并写回。每行 { paperId, blockKey, sentence, start, end, entryId, senseId, blockHash }。
// 义项必须属于该词条，词条必须是这一处的候选（歧义组任一候选都行）；对不上的行拒收、列在返回里。
// 这一处已经有判断、义项又不同：默认拒收（alreadyJudged，带现有 senseId），请求带 allowRejudge: true 才改判。
// 行里带 staleSense（重判单义项旧判，BUB-604）时标记只管那一条旧判：这一处现在仍是它、且仍要重判才改，否则这一行按没带标记处理，
// 同一目录重跑 apply 不会盖掉之后的改判。
// 义项相同的重发算接受（断线重发安全）。返回里 added / rejudged / same 分开报，三者相加等于 accepted。
// dryRun: true 只读不写，按同一套规则报这批会新写、改判、相同各多少行。
// 写库在词典写入线程里排队（对账写卷期间也不回 503），提交后返回，带提交后的 generation。
export async function writeSenseRows(index, entries, body) {
  const { source, ruleVersion, rows, allowRejudge = false, dryRun = false } = body ?? {}
  if (!SENSE_SOURCES.has(source)) throw Object.assign(new Error('source 只能是 agent、neighbor 或 single-sense'), { status: 400 })
  if (typeof ruleVersion !== 'string' || !RULE_VERSION_PATTERN.test(ruleVersion)) {
    throw Object.assign(new Error('ruleVersion 格式不对'), { status: 400 })
  }
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > MAX_WRITE_ROWS) {
    throw Object.assign(new Error(`rows 要有 1 到 ${MAX_WRITE_ROWS} 行`), { status: 400 })
  }
  if (typeof allowRejudge !== 'boolean' || typeof dryRun !== 'boolean') {
    throw Object.assign(new Error('allowRejudge、dryRun 只能是 true 或 false'), { status: 400 })
  }
  const db = index.db
  if (!db) throw Object.assign(new Error('otter index is not ready'), { code: 'OTTER_INDEX_NOT_READY', status: 503 })
  const candidateAt = db.prepare(`SELECT o.entry_id, o.candidate_group, o.sense_id, o.surface, o.sense_source FROM occurrence o WHERE o.paper_id = ? AND o.block_key = ?
    AND o.sentence = ? AND o.start_cp = ? AND o.end_cp = ?`)
  const hashOf = db.prepare('SELECT block_hash FROM block WHERE paper_id = ? AND block_key = ?')
  const planned = new Map()
  const settled = new Map()
  const counts = { added: 0, rejudged: 0, same: 0 }
  const accepted = []
  const rejected = []
  // BUB-712: this loop holds the main thread; how much of it reads word entries (files) and how much the side database.
  const parts = { rows: rows.length, entryMs: 0, occurrenceMs: 0 }
  const timed = (key, work) => { const at = performance.now(); try { return work() } finally { parts[key] += performance.now() - at } }
  const endNamed = startNamed('sense-write:check-rows', { db: 'otter' })
  try { for (const row of rows) {
    const valid = row && typeof row.paperId === 'string' && typeof row.blockKey === 'string'
      && Number.isInteger(row.sentence) && Number.isInteger(row.start) && Number.isInteger(row.end)
      && typeof row.entryId === 'string' && typeof row.senseId === 'string' && typeof row.blockHash === 'string' && row.blockHash.length >= 8
    if (!valid) { rejected.push({ row, reason: 'incomplete' }); continue }
    const entry = timed('entryMs', () => entries.get(row.entryId))
    if (!entry?.senses.some(sense => sense.senseId === row.senseId)) { rejected.push({ row, reason: 'unknownSense' }); continue }
    const here = timed('occurrenceMs', () => candidateAt.all(row.paperId, row.blockKey, row.sentence, row.start, row.end))
    const hit = here.find(item => item.entry_id === row.entryId)
    if (!hit) { rejected.push({ row, reason: 'notACandidate' }); continue }
    if (source !== 'agent' && isStaleSingle(hit, entries)) { rejected.push({ row, reason: 'staleNeedsAgent' }); continue }
    const key = JSON.stringify([row.paperId, row.blockKey, row.sentence, row.start, row.end, row.entryId])
    const staleOnly = row.staleSense !== undefined
    const mayReplace = allowRejudge && (!staleOnly || (isStaleSingle(hit, entries) && hit.sense_id === row.staleSense && !planned.has(key)))
    if (dryRun) {
      if (hashOf.get(row.paperId, row.blockKey)?.block_hash !== row.blockHash) { rejected.push({ row, reason: 'blockHashMismatch' }); continue }
      // 歧义组定下一个词条后，组里别的候选就没有了（和真写一致）。
      const group = hit.candidate_group === null ? null : JSON.stringify([row.paperId, hit.candidate_group])
      if (group && (settled.get(group) ?? row.entryId) !== row.entryId) { rejected.push({ row, reason: 'notACandidate' }); continue }
      const judged = planned.get(key) ?? hit.sense_id
      if (!mayReplace && judged !== null && judged !== row.senseId) { rejected.push({ row, reason: 'alreadyJudged', senseId: judged }); continue }
      counts[judged === null ? 'added' : judged === row.senseId ? 'same' : 'rejudged']++
      planned.set(key, row.senseId)
      if (group) settled.set(group, row.entryId)
    }
    accepted.push({ paperId: row.paperId, blockKey: row.blockKey, sentence: row.sentence, start: row.start, end: row.end,
      entryId: row.entryId, senseId: row.senseId, blockHash: row.blockHash, surface: typeof row.surface === 'string' ? row.surface : undefined,
      ...(staleOnly ? { staleSense: row.staleSense, keepJudged: !mayReplace } : {}) })
  } } finally { endNamed({ parts }) }
  if (dryRun) return { dryRun: true, accepted: accepted.length, ...counts, rejected, touched: 0 }
  if (!accepted.length) return { accepted: 0, ...counts, rejected, touched: 0 }
  const result = await index.writeSenseAnnotations(accepted, { source, ruleVersion, allowRejudge, candidatesOnly: true })
  return { accepted: result.accepted, added: result.added, rejudged: result.rejudged, same: result.same, rejected: [...rejected, ...result.rejected], touched: result.touched,
    ...(result.generation !== undefined ? { generation: result.generation } : {}) }
}
