// Verifies every held-out row against the inventory and emits ../heldout-queries-v1.json.
// Run: node verify.js (from any directory). Exit code 1 when there are errors.
// Reuses the v2 reference engine, facets and inventory from ../../golden (read only; nothing there is written).
// checkSorted/checkUnit are the v2 checks (golden/tools/verify.js) unchanged; that file cannot be required
// because it writes the v2 JSON on load.
const fs = require('fs'); const path = require('path')
const GOLDEN = path.join(__dirname, '..', '..', 'golden')
const E = require(path.join(GOLDEN, 'tools', 'engine'))
const FACETS = require(path.join(GOLDEN, 'tools', 'facets.json'))
const V2ROWS = require(path.join(GOLDEN, 'tools', 'rows'))
const rows = require('./rows')
const errors = []; const notes = []
const err = (id, m) => errors.push(id + ': ' + m)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// ── Independent order checks (same as v2: do not reuse engine sorting) ──
const firstNo = (g) => (g.questionNos.length ? Number(g.questionNos[0]) : null)
const writingPos = { 'writing.application': 1000, 'writing.continuation': 1001 }
const paperPos = (g) => (firstNo(g) != null ? firstNo(g) : writingPos[g.title])
for (const pid of new Set(E.inv.map((g) => g.paperId))) {
  const gs = E.inv.filter((g) => g.paperId === pid)
  for (const g of gs) if (paperPos(g) == null) err('ORDER', 'no position for ' + g.id)
  const byNo = gs.slice().sort((a, b) => paperPos(a) - paperPos(b)).map((g) => g.id)
  const byRank = gs.slice().sort((a, b) => E.sectionRank(a) - E.sectionRank(b)).map((g) => g.id)
  if (!same(byNo, byRank)) err('ORDER', pid + ' section table disagrees with question numbers')
}
const defaultBefore = (a, b) => a.year !== b.year ? a.year > b.year : a.paperId !== b.paperId ? a.paperId < b.paperId : paperPos(a) < paperPos(b)
const blanks = (g, key) => (FACETS[g.id] || []).filter((q) => q.includes(key)).length
function rawKey(chips) {
  if (chips && chips.sort) {
    const { by, dir } = chips.sort
    const v = (g) => (by === 'facetCount' ? blanks(g, chips.facet) : g[by])
    return (g) => (dir === 'desc' ? -v(g) : v(g))
  }
  if (chips && chips.near != null) return (g) => Math.abs(g.wordCount - chips.near)
  return null
}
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
    checkSorted(id, exp, u.chips, 'expected')
    checkSorted(id, cand.map((g) => g.id), u.chips, 'full list')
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
    const tiers = u.tiers || [u.expect || []]
    if (!same(tiers.flat(), u.expect || [])) err(id, 'tiers do not flatten to expect')
    tiers.forEach((t, i) => checkSorted(id, t, null, 'tier ' + (i + 1)))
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
    err(id, 'none-text is not used by v2; its expected behaviour is not pinned')
  }
  return out
}

// ── Owner notice rules, checked by rule (v2 checks them by row id) ──
const BANK_YEARS = new Set(E.inv.map((g) => g.year))
const CN = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
function noticeRules(r, chips, notice) {
  const n = notice || ''
  // 近N年: relative to the latest bank year; every missing year in the range must be named (c02, h09)
  const m = r.q.match(/近([一二两三四五六七八九十]|\d+)年/)
  if (m) {
    const N = CN[m[1]] || Number(m[1])
    const max = Math.max(...BANK_YEARS); const min = max - N + 1
    if (!chips.yearRange || chips.yearRange.min !== min || chips.yearRange.max !== max) err(r.id, '近' + N + '年 must be ' + min + '–' + max)
    for (let y = min; y <= max; y++) if (!BANK_YEARS.has(y) && !n.includes(String(y))) err(r.id, 'notice must name missing year ' + y)
  }
  // 2020 + 全国一卷 / 全国Ⅰ卷 wording (g03)
  if (/2020|二〇二〇|20年/.test(r.q) && /全国(一|Ⅰ|1|I)卷/.test(r.q) && !n.includes('旧全国Ⅰ卷库里没有')) err(r.id, 'missing notice 旧全国Ⅰ卷库里没有')
  // 2025 + 浙江 without an explicit month (g10; v2 a08 with 1月 has no notice)
  if (chips.year === 2025 && chips.paper === '浙江' && chips.month == null && !(/1 月/.test(n) && /新课标Ⅰ/.test(n))) err(r.id, 'notice must mention the January paper and 新课标Ⅰ')
}

// ── Held-out must not repeat v2: no identical normalised query, no identical signature (chips + leftover) ──
const normQ = (q) => q.replace(/\s+/g, '').toLowerCase()
const sig = (u) => JSON.stringify([Object.keys(u.chips || {}).sort().map((k) => [k, u.chips[k]]), u.leftover || ''])
const chipSets = (r) => (r.mode === 'ambiguous' ? r.readings : [r])
const v2Q = new Map(V2ROWS.map((r) => [normQ(r.q), r.id]))
const v2Sig = new Map(); for (const r of V2ROWS) for (const c of chipSets(r)) v2Sig.set(sig(c), r.id)
const ownSig = new Map()
for (const r of rows) {
  if (v2Q.has(normQ(r.q))) err(r.id, 'query duplicates v2 ' + v2Q.get(normQ(r.q)))
  for (const c of chipSets(r)) {
    const s = sig(c)
    if (v2Sig.has(s)) err(r.id, 'chips duplicate v2 ' + v2Sig.get(s) + ' ' + s)
    if (ownSig.has(s) && ownSig.get(s) !== r.id) err(r.id, 'chips duplicate held-out ' + ownSig.get(s) + ' ' + s)
    ownSig.set(s, r.id)
  }
  if (r.judgement && !r.judgementWhy) err(r.id, 'judgement row needs judgementWhy')
  if (!r.judgement && r.judgementWhy) err(r.id, 'judgementWhy without judgement')
}

const json = []
const perClass = {}
for (const r of rows) {
  perClass[r.cls] = (perClass[r.cls] || 0) + 1
  const base = { id: r.id, class: r.cls, query: r.q, confidence: r.conf, guessedIntent: !!r.guess, judgement: !!r.judgement, judgementReason: r.judgementWhy || null, note: r.why, fieldDependency: r.dep || null }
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
    noticeRules(r, pref.chips, pref.expectedNotice)
    json.push({ ...base, settledByOwner: readings.length === 1, expectedOutcome: 'results', expectedChips: pref.chips, expectedLeftover: pref.leftover || '', expectedNotice: pref.expectedNotice, expectedTop: pref.expectedTop, ordered: true, readings })
    continue
  }
  const v = checkUnit(r.id, r, r.mode)
  noticeRules(r, r.chips, r.notice)
  const outcome = r.outcome || (r.mode === 'none' ? 'none-exists' : r.mode === 'none-text' ? 'no-text-match' : 'results')
  if (outcome === 'unsupported-facet' && !r.notice) err(r.id, 'unsupported facet needs a notice')
  json.push({ ...base, expectedOutcome: outcome, expectedChips: r.chips, missingChips: r.missing || null, expectedLeftover: r.leftover, expectedNotice: r.notice || null, verifyTerms: r.terms || null, expectedTop: r.expect.map(E.full), ordered: true, emptyReason: r.mode.startsWith('none') ? r.why : null, ...v })
}
const nPapers = new Set(E.inv.map((g) => g.paperId)).size, nQ = E.inv.reduce((s, g) => s + g.questionCountDetail, 0)
if (nPapers !== 9 || E.inv.length !== 98 || nQ !== 585) err('ALL', `inventory totals ${nPapers}/${E.inv.length}/${nQ}`)
console.log('inventory', nPapers, E.inv.length, nQ)
const total = rows.length
if (total !== 40) err('ALL', 'row count ' + total)
for (const c of 'abcdefgh') if (perClass[c] !== 5) err('ALL', 'class ' + c + ' has ' + perClass[c])
for (const r of rows) if (!new RegExp('^h' + r.cls + '\\d\\d$').test(r.id)) err(r.id, 'id must be h<class><nn>')
const ids = rows.map((r) => r.id); if (new Set(ids).size !== ids.length) err('ALL', 'dup ids')

const doc = {
  schemaVersion: 'heldout-queries-v1',
  status: '留出集，只给评审用。实现方不得阅读，不得按它调规则；结果用来判断规则有没有泛化，没有「必须全过」的门槛。',
  rulesFrom: 'golden-queries-v2（Owner 2026-12-03 的决定；本集不新增 Owner 决定，需要新判断的行标 judgement）',
  referenceDate: '2026-12-03', latestYearInBank: 2026,
  idPrefix: 'group:paper-gaokao-', bankSnapshot: { papers: 9, groups: 98, questions: 585, sameAs: 'golden-queries-v2', inventory: '../golden/inventory-full.json' },
  ordering: '同 golden-queries-v2：所有 expectedTop 都有确定顺序（ordered 恒为 true）。默认顺序：年份新的在前；同一年按 paperId 升序；同一套卷内按试卷顺序。明确的排序优先，并列时再按默认顺序：chips.sort（wordCount、questionCountCard；facetCount = 该考点的空数）、chips.near（与 N 的词数差）。关键词行有 relevanceTiers 时先按档，档内按默认顺序。expectedTop 是前 5 组（不足 5 组全列），relevantIds 是完整的有序列表。',
  expectedNotice: '结果旁边必须让老师看到的话；评分时看意思，不要求逐字相同',
  judgementRows: rows.filter((r) => r.judgement).map((r) => r.id),
  perClass, rows: json,
}
fs.writeFileSync(path.join(__dirname, '..', 'heldout-queries-v1.json'), JSON.stringify(doc, null, 1))
console.log('rows', total, perClass)
console.log('ERRORS', errors.length); for (const e of errors) console.log(' ', e)
console.log('NOTES'); for (const n of notes) console.log(' ', n)
if (errors.length) process.exitCode = 1
