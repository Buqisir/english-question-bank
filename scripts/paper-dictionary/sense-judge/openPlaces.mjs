// 每日判义按「线上还空着的实词」触发（指导验收 12-26）：哪份卷要读、判完剩下的怎么记账。只有纯函数，读写在 sense-judge.mjs。
//
// 两本账，都在样本库目录里，只追加：
//   open-settled.ndjson  { at, paperId, versionName, settled, senses }  上次读完这份卷后，留空但已有结论的行数
//                        （没有合适义、拿不准、按规则不判），和这些行的词条当时有哪些义项；
//   open-waiting.ndjson  判好、还没写库的处，一处一行：整行写回数据，外加 rows（占几行待判）、covers（短语写进去后
//                        跟着离开待判的单词行数）、phrase。写回以后 picks-ledger 里有这一处，就不再算「等写」。
// 总表的「实词待判」按行数（同一处挂两个词条算两行），这里也按行数。
//
// 一份卷要读：没读过；发布版本变了（重发可能补一处、空一处，数量不变内容却变了）；待判行数比账上多；
// 或留空的词条后来换了义项。待判比账上少不读：别的写入填掉了，下次读到再对平。

export const OPEN_SETTLED_FILE = 'open-settled.ndjson'
export const OPEN_WAITING_FILE = 'open-waiting.ndjson'

export const placeKey = row => [row.paperId, row.blockKey, row.sentence, row.start, row.end, row.blockHash].join('|')
const spanKey = row => `${row.paperId}|${row.blockKey}|${row.sentence}`
const inside = (word, phrase) => (Array.isArray(phrase.parts) && phrase.parts.length ? phrase.parts : [[phrase.start, phrase.end]])
  .some(([start, end]) => start <= word.start && word.end <= end)

// 还没写进库的。ledger：picks-ledger 的行，判好以后写回过的才算写了（以前写过、后来清掉重判的不算）；
// dropped 行是写之前重读队列时已经不在待判里的。
export function stillWaiting(lines, ledger = []) {
  const written = new Map()
  for (const row of ledger) { const key = placeKey(row.anchor); if (!(written.get(key) > row.at)) written.set(key, row.at) }
  const byKey = new Map()
  for (const line of lines) byKey.set(placeKey(line), line)
  return [...byKey].filter(([key, line]) => !line.dropped && !(written.get(key) >= line.at)).map(([, line]) => line)
}

// 先真题，再按 order（queueOrder）排好的顺序传进来。sensesOf(entryId) → 现在的义项编号串。
export function openPlan(papers, { settled = [], waiting = [], sensesOf = () => null } = {}) {
  const last = new Map()
  for (const line of settled) last.set(line.paperId, line)
  const waits = new Map()
  for (const line of waiting) waits.set(line.paperId, (waits.get(line.paperId) ?? 0) + (line.rows ?? 1) + (line.covers ?? 0))
  return papers.map(paper => {
    const line = last.get(paper.paperId)
    const known = (line?.settled ?? 0) + (waits.get(paper.paperId) ?? 0)
    const base = { paperId: paper.paperId, tier: paper.tier, versionName: paper.versionName ?? null, pending: paper.pendingContent, known }
    // 服务还在数（刚升级、名单没读到）：今天不读，也不当成没变。
    if (paper.pendingContent == null) return { ...base, read: false, why: 'counting', fresh: 0 }
    const fresh = Math.max(0, paper.pendingContent - known)
    if (paper.pendingContent === 0) return { ...base, read: false, why: 'empty', fresh: 0 }
    if (!line) return { ...base, read: true, why: 'first', fresh }
    if ((line.versionName ?? null) !== base.versionName) return { ...base, read: true, why: 'version', fresh }
    if (fresh > 0) return { ...base, read: true, why: 'more', fresh }
    if (Object.entries(line.senses ?? {}).some(([id, senses]) => sensesOf(id) !== senses)) return { ...base, read: true, why: 'senses', fresh: 0 }
    return { ...base, read: false, why: 'same', fresh: 0 }
  })
}

// 判好没写的处今天不再出题；判好没写的短语，它的固定词也不出（写短语以后它们不用判）。
export function dropWaiting(queue, waiting) {
  const keys = new Set(waiting.map(placeKey))
  const phrases = new Map()
  for (const line of waiting) if (line.phrase) phrases.set(spanKey(line), [...phrases.get(spanKey(line)) ?? [], line])
  const isPhrase = item => (item.candidates ?? []).some(id => queue.entries?.[id]?.kind === 'phrase')
  return { ...queue, items: queue.items.filter(item => !keys.has(placeKey(item))
    && (isPhrase(item) || !(phrases.get(spanKey(item)) ?? []).some(phrase => inside(item, phrase)))) }
}

// 读完一份卷的底账：每个还空着的处现在算什么。raw 是接口给的整份队列，asked 是出题的处的键。
//   asked 出了题；inside 在出了题的短语里，等短语的答案；settled 已有结论或按规则不判。等写的处不在里面（另一本账）。
export function openBooks(raw, asked, { functionWords = new Set(), waiting = [] } = {}) {
  const isPhrase = item => (item.candidates ?? []).some(id => raw.entries?.[id]?.kind === 'phrase')
  const rowsOf = item => (item.candidates ?? []).filter(id => !functionWords.has(id)).length
  const kept = new Set(dropWaiting(raw, waiting).items.map(placeKey))
  const phrases = raw.items.filter(item => isPhrase(item) && asked.has(placeKey(item)))
  return raw.items.filter(item => kept.has(placeKey(item)) && rowsOf(item)).map(item => {
    const base = { key: placeKey(item), rows: rowsOf(item), entryIds: item.candidates }
    if (asked.has(base.key)) return { ...base, state: 'asked', ...(isPhrase(item) ? { phrase: true } : {}) }
    const phrase = isPhrase(item) ? null : phrases.find(other => spanKey(other) === spanKey(item) && inside(item, other))
    return phrase ? { ...base, state: 'inside', phraseKey: placeKey(phrase) } : { ...base, state: 'settled' }
  })
}

// 答完以后结账。picks：键 → 义项编号、NONE、UNSURE；没答的不在里面，算没结论，下次还读。
//   短语判了义项 → 里面的词记进 covers；短语不是这个意思（NONE）→ 里面的词还没判；拿不准 → 里面的词跟着留空。
export function settleBooks(books, picks, sensesOf = () => null) {
  let settled = 0
  let open = 0
  const waiting = new Map()
  const senses = {}
  const leave = place => {
    settled += place.rows
    for (const id of place.entryIds) senses[id] = sensesOf(id)
  }
  const verdict = key => picks.get(key) ?? null
  for (const place of books) {
    if (place.state === 'settled') { leave(place); continue }
    const pick = verdict(place.state === 'inside' ? place.phraseKey : place.key)
    if (place.state === 'inside') {
      if (pick === 'UNSURE') leave(place)
      else if (pick === null || pick === 'NONE') open += place.rows
      else waiting.set(place.phraseKey, { ...waiting.get(place.phraseKey), covers: (waiting.get(place.phraseKey)?.covers ?? 0) + place.rows })
      continue
    }
    if (pick === null) open += place.rows
    else if (pick === 'NONE' || pick === 'UNSURE') leave(place)
    else waiting.set(place.key, { covers: 0, ...waiting.get(place.key), rows: place.rows })
  }
  return { settled, open, waiting, senses }
}

// 写以前重读过队列：只写还在待判里、块指纹没变、词条还在候选里的处。
export function stillPending(rows, queues) {
  const live = new Map(queues.flatMap(queue => queue.items.map(item => [placeKey({ ...item, paperId: queue.paperId }), new Set(item.candidates)])))
  const ok = row => live.get(placeKey(row))?.has(row.pick.split('#')[0]) ?? false
  return { keep: rows.filter(ok), gone: rows.filter(row => !ok(row)) }
}
