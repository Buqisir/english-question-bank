// Verifies every golden row against the inventory and emits ../golden-queries-v2.json.
// Run: node verify.js (from any directory). Exit code 1 when there are errors.
const fs = require('fs'); const path = require('path')
const E = require('./engine')
const rows = require('./rows')
const FACETS = require('./facets.json')
const errors = []; const notes = []
const err = (id, m) => errors.push(id + ': ' + m)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// ── Independent order checks (do not reuse engine sorting) ──
// Section position inside a paper, from the first question number; writing groups have no questions and go last
// (application before continuation, as printed on every paper).
const firstNo = (g) => (g.questionNos.length ? Number(g.questionNos[0]) : null)
const writingPos = { 'writing.application': 1000, 'writing.continuation': 1001 }
const paperPos = (g) => (firstNo(g) != null ? firstNo(g) : writingPos[g.title])
// 1. engine SECTION_ORDER must agree with the printed question numbers on every paper
for (const pid of new Set(E.inv.map((g) => g.paperId))) {
  const gs = E.inv.filter((g) => g.paperId === pid)
  for (const g of gs) if (paperPos(g) == null) err('ORDER', 'no position for ' + g.id)
  const byNo = gs.slice().sort((a, b) => paperPos(a) - paperPos(b)).map((g) => g.id)
  const byRank = gs.slice().sort((a, b) => E.sectionRank(a) - E.sectionRank(b)).map((g) => g.id)
  if (!same(byNo, byRank)) err('ORDER', pid + ' section table disagrees with question numbers')
}
// 2. default comparator re-implemented here: year desc, paperId asc, paper position asc
const defaultBefore = (a, b) => a.year !== b.year ? a.year > b.year : a.paperId !== b.paperId ? a.paperId < b.paperId : paperPos(a) < paperPos(b)
const blanks = (g, key) => (FACETS[g.id] || []).filter((q) => q.includes(key)).length
// explicit key recomputed from raw data (lower first)
function rawKey(chips) {
  if (chips && chips.sort) {
    const { by, dir } = chips.sort
    const v = (g) => (by === 'facetCount' ? blanks(g, chips.facet) : g[by])
    return (g) => (dir === 'desc' ? -v(g) : v(g))
  }
  if (chips && chips.near != null) return (g) => Math.abs(g.wordCount - chips.near)
  return null
}
// every adjacent pair of `ids` must respect (explicit key, then default order)
function checkSorted(id, ids, chips, what) {
  const key = rawKey(chips)
  for (let i = 1; i < ids.length; i++) {
    const a = E.byId.get(E.full(ids[i - 1])); const b = E.byId.get(E.full(ids[i]))
    if (!a || !b) continue
    if (key && key(a) !== key(b)) { if (key(a) > key(b)) err(id, what + ' explicit sort broken at ' + E.short(a.id) + ' > ' + E.short(b.id)); continue }
    if (!defaultBefore(a, b)) err(id, what + ' default order broken at ' + E.short(a.id) + ' / ' + E.short(b.id))
  }
}

function checkUnit(id, u, mode) {
  const out = {}
  for (const x of u.expect || []) if (!E.byId.has(E.full(x))) err(id, 'unknown id ' + x)
  const cand = E.candidates(u.chips || {})
  out.matchCount = cand.length
  if (mode === 'filter') {
    const n = Math.min(5, cand.length)
    const top = cand.slice(0, n).map((g) => E.short(g.id))
    const exp = u.expect || []
    if (!same(top, exp)) err(id, 'filter top mismatch\n   expected ' + JSON.stringify(exp) + '\n   engine   ' + JSON.stringify(top))
    // order: expected list and the whole candidate list must be sorted by the independently computed rule
    checkSorted(id, exp, u.chips, 'expected')
    checkSorted(id, cand.map((g) => g.id), u.chips, 'full list')
    // filter: every candidate satisfies every chip, and nothing outside the pool does (pool is complete)
    const all = E.inv.filter((g) => Object.entries(u.chips || {}).every(([k, v]) => ['difficulty', 'sort', 'near'].includes(k) || E.PRED[k](g, v)))
    if (all.length !== cand.length) err(id, 'candidate count differs')
    if (u.chips && u.chips.sort && u.chips.sort.by === 'facetCount') {
      out.facetCounts = {}
      for (const g of cand) out.facetCounts[g.id] = blanks(g, u.chips.facet)
      for (const x of exp) {
        const c = out.facetCounts[E.full(x)]
        if (!(u.why || '').includes(x + ' ' + c + ' 空')) err(id, 'remark lacks count 「' + x + ' ' + c + ' 空」')
      }
    }
    out.relevantIds = cand.map((g) => g.id)
  } else if (mode === 'keyword') {
    const terms = u.terms || []
    const ev = {}
    const candSet = new Set(cand.map((g) => g.id))
    for (const x of u.expect || []) {
      const g = E.byId.get(E.full(x)); if (!g) continue
      if (!candSet.has(g.id)) err(id, x + ' not in chip candidates')
      const hit = {}
      for (const t of terms) { const f = E.termHits(g, t); if (f.length) hit[t] = f }
      if (!Object.keys(hit).length) err(id, x + ' contains none of ' + terms.join('/'))
      ev[x] = hit
    }
    // order: relevance tiers (given in the row, reason in the remark), default order inside each tier
    const tiers = u.tiers || [u.expect || []]
    if (!same(tiers.flat(), u.expect || [])) err(id, 'tiers do not flatten to expect')
    tiers.forEach((t, i) => checkSorted(id, t, null, 'tier ' + (i + 1)))
    // completeness: other candidates that also contain a term
    const others = cand.filter((g) => !(u.expect || []).includes(E.short(g.id)) && terms.some((t) => E.termHits(g, t).length))
    if (others.length) notes.push(id + ': also contains term (not in expected): ' + others.map((g) => E.short(g.id) + '[' + terms.flatMap((t) => E.termHits(g, t)).join(',') + ']').join(' '))
    out.evidence = ev
    if (u.tiers) out.relevanceTiers = u.tiers.map((t) => t.map(E.full))
    out.relevantIds = (u.expect || []).map(E.full)
    out.otherTermHits = others.map((g) => g.id)
  } else if (mode === 'none') {
    if (cand.length) err(id, 'expected empty but got ' + cand.length)
    for (const k of u.relax || []) {
      const c2 = { ...u.chips }; delete c2[k]
      const r = E.candidates(c2)
      out['relaxDrop_' + k] = { count: r.length, top: r.slice(0, 5).map((g) => g.id) }
      if (!r.length && (u.relax || []).length === 1) err(id, 'relaxing ' + k + ' still empty')
    }
    // each missing single chip alone must be empty (proves which chip has no data)
    for (const k of u.missing || []) {
      if (k.includes('+')) {
        const ks = k.split('+'); const only = {}; for (const kk of ks) only[kk] = u.chips[kk]
        if (E.candidates(only).length) err(id, 'combo ' + k + ' not empty')
        for (const kk of ks) if (!E.candidates({ [kk]: u.chips[kk] }).length) err(id, kk + ' alone is empty, so it is not a combo miss')
      } else if (E.candidates({ [k]: u.chips[k] }).length && k !== 'slot') err(id, 'chip ' + k + ' alone not empty')
    }
    if (u.missing && u.missing.includes('slot')) {
      const noSlot = { ...u.chips }; delete noSlot.slot
      if (!E.candidates(noSlot).length) err(id, 'paper itself missing')
      if (!E.candidates({ slot: u.chips.slot }).length) err(id, 'slot missing globally')
    }
  } else if (mode === 'none-text') {
    const hits = cand.filter((g) => (u.terms || []).some((t) => E.termHits(g, t).length))
    if (hits.length) err(id, 'expected no text hits, got ' + hits.map((g) => E.short(g.id)))
    out.chipOnlyCount = cand.length
  }
  return out
}

// Owner decisions that require a notice (2026-12-03): the row must carry exactly this text.
const REQUIRED_NOTICE = { c02: '2024 年库里没有', h09: '2024 年库里没有', g03: '旧全国Ⅰ卷库里没有' }

const json = []
const perClass = {}
for (const r of rows) {
  perClass[r.cls] = (perClass[r.cls] || 0) + 1
  if ('ordered' in r || (r.readings || []).some((u) => 'ordered' in u)) err(r.id, 'v2 has no unordered rows')
  const base = { id: r.id, class: r.cls, query: r.q, confidence: r.conf, guessedIntent: !!r.guess, note: r.why, fieldDependency: r.dep || null }
  if (r.mode === 'ambiguous') {
    const readings = r.readings.map((u) => {
      const m = u.terms ? 'keyword' : u.expect.length === 0 ? 'none-or-unknown-paper' : 'filter'
      let v = {}
      if (m === 'none-or-unknown-paper') { const c = E.candidates(u.chips); if (c.length) err(r.id, 'reading expected empty'); v.matchCount = 0 }
      else v = checkUnit(r.id + '/' + u.label, u, m)
      return { label: u.label, preferred: !!u.prefer, chips: u.chips, leftover: u.leftover || '', verifyTerms: u.terms || null, expectedNotice: u.notice || null, expectedTop: u.expect.map(E.full), ordered: true, ...v }
    })
    if (readings.filter((x) => x.preferred).length !== 1) err(r.id, 'need exactly one preferred reading')
    const pref = readings.find((x) => x.preferred)
    const notice = pref.expectedNotice
    if (REQUIRED_NOTICE[r.id] && !(notice || '').includes(REQUIRED_NOTICE[r.id])) err(r.id, 'missing notice ' + REQUIRED_NOTICE[r.id])
    json.push({ ...base, settledByOwner: readings.length === 1, expectedOutcome: 'results', expectedChips: pref.chips, expectedLeftover: pref.leftover || '', expectedNotice: notice, expectedTop: pref.expectedTop, ordered: true, readings })
    continue
  }
  const v = checkUnit(r.id, r, r.mode)
  if (REQUIRED_NOTICE[r.id] && !(r.notice || '').includes(REQUIRED_NOTICE[r.id])) err(r.id, 'missing notice ' + REQUIRED_NOTICE[r.id])
  const outcome = r.outcome || (r.mode === 'none' ? 'none-exists' : r.mode === 'none-text' ? 'no-text-match' : 'results')
  if (outcome === 'unsupported-facet' && !r.notice) err(r.id, 'unsupported facet needs a notice')
  json.push({ ...base, expectedOutcome: outcome, expectedChips: r.chips, missingChips: r.missing || null, expectedLeftover: r.leftover, expectedNotice: r.notice || null, verifyTerms: r.terms || null, expectedTop: r.expect.map(E.full), ordered: true, emptyReason: r.mode.startsWith('none') ? r.why : null, ...v })
}
// g10 notice must name both the January paper and 新课标Ⅰ
const g10 = json.find((x) => x.id === 'g10')
if (!g10 || !/1 月/.test(g10.expectedNotice || '') || !/新课标Ⅰ/.test(g10.expectedNotice || '')) err('g10', 'notice must mention the January paper and 新课标Ⅰ')
const nPapers = new Set(E.inv.map((g) => g.paperId)).size, nQ = E.inv.reduce((s, g) => s + g.questionCountDetail, 0)
if (nPapers !== 9 || E.inv.length !== 98 || nQ !== 585) err('ALL', `inventory totals ${nPapers}/${E.inv.length}/${nQ}`)
console.log('inventory', nPapers, E.inv.length, nQ)
const total = rows.length
if (total !== 80) err('ALL', 'row count ' + total)
for (const c of 'abcdefgh') if (perClass[c] !== 10) err('ALL', 'class ' + c + ' has ' + perClass[c])
const ids = rows.map((r) => r.id); if (new Set(ids).size !== ids.length) err('ALL', 'dup ids')

const doc = {
  schemaVersion: 'golden-queries-v2', status: '工单 BUB-324 的验收集；取代 golden-queries-v1（v1 作废）', ownerDecisionsDate: '2026-12-03',
  referenceDate: '2026-12-03', latestYearInBank: 2026,
  idPrefix: 'group:paper-gaokao-', bankSnapshot: { papers: 9, groups: 98, questions: 585, source: '生产环境，owner 角色测试账号只读获取，2026-12-03', commit: 'origin/main 55e8272fa', visibility: '这 9 套卷目前只对管理账号可见，是有意的（Owner 已定）' },
  ordering: '所有 expectedTop 都有确定顺序（ordered 恒为 true）。默认顺序：年份新的在前；同一年按 paperId 升序；同一套卷内按试卷顺序（听力短对话、听力长对话、阅读 A–D、七选五、完形、语法填空、应用文、读后续写）。明确的排序优先，并列时再按默认顺序：chips.sort（wordCount；facetCount = 该考点的空数）、chips.near（与 N 的词数差）。关键词行有 relevanceTiers 时先按档（理由见 note），档内按默认顺序。expectedTop 是前 5 组（不足 5 组全列），relevantIds 是完整的有序列表。',
  expectedNotice: '结果旁边必须让老师看到的话；评分时看意思，不要求逐字相同',
  perClass, rows: json,
}
fs.writeFileSync(path.join(__dirname, '..', 'golden-queries-v2.json'), JSON.stringify(doc, null, 1))
console.log('rows', total, perClass)
console.log('ERRORS', errors.length); for (const e of errors) console.log(' ', e)
console.log('NOTES'); for (const n of notes) console.log(' ', n)
if (errors.length) process.exitCode = 1
