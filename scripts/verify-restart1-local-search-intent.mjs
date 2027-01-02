#!/usr/bin/env node
/**
 * Restart cut ① verification: local-first concierge search understands
 * natural-language Chinese queries.
 *
 * Bug guarded here (docs/cuts/restart-2026-07-mainline/audit.md P0-1):
 *   `tokenize` only split on whitespace/punctuation, so a connected CJK
 *   phrase like "生态主题" became ONE coarse token that could only match an
 *   *exact* substring of the haystack — it could never land on "生态环境"
 *   inside a topic-label path. Combined with equal-weight counting across
 *   every field, an incidental "c"/"篇" hit could outrank a real topic
 *   match. This script pins:
 *     1. tokenize() emits CJK bigrams + stopword filtering.
 *     2. parseLocalIntent() extracts year / section letters / group type /
 *        region from a natural-language query.
 *     3. Weighted ranking favors topic-label hits over section/place hits
 *        over generic-field hits, with year DESC as the final tiebreak.
 *
 * Rework (2026-07, real-DB browser QA found 3 defects the sample-fixture
 * verify above did not catch):
 *   4. Real imported data stores the passage letter as bare English
 *      "Reading C" in `title`; `group.section` is a generic paper-outline
 *      string with no letter at all. `extractReadingSectionLabel` needed an
 *      English fallback pattern, and hard-filtering needed to apply by
 *      default in `rankKeywordCandidates` (not only inside the
 *      high-confidence gate) so the no-API-key fallback path — the one
 *      teachers hit most often in practice — also respects an explicit
 *      "C 篇" / "全国甲卷" / "七选五" dimension instead of silently falling
 *      through to the fully unfiltered candidate pool.
 *   5. Topic-label matching used plain substring, so a query token "生态"
 *      matched inside "人生态度" (人-生-态-度) purely by character
 *      coincidence, even though the label has nothing to do with ecology.
 *      Topic-tier matching is now prefix-or-equal per segment.
 *   6. Dimension-shaped tags (bare years "2025", 题型 tags "完形填空",
 *      provenance tags "浙江卷") were being picked up by the reason
 *      builder's tag fallback and rendered as fake topic content
 *      ("讲2025的 完形填空"). The reason builder now recognizes and skips
 *      dimension-shaped tags, falling back to a plain "地区 年份 · 题型/
 *      篇位" line when no real content signal exists.
 *
 * Hermetic: imports the TS source directly (Node's built-in TS stripping),
 * no `git show main:`, no dependency on a local `main` ref.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')

let passed = 0
let failed = 0

function assert(name, condition, detail = '') {
  if (condition) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failed++
    console.error(`  ✗ ${name}${detail ? `: ${detail}` : ''}`)
  }
}

function assertEqual(name, actual, expected) {
  assert(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

function read(relPath) {
  const fullPath = path.join(root, relPath)
  assert(`${relPath} exists`, existsSync(fullPath))
  return readFileSync(fullPath, 'utf8')
}

const {
  tokenize,
  parseLocalIntent,
  rankByKeywords,
  runConciergeSearch,
} = await import(path.join(root, 'app/src/concierge/conciergeSearch.ts'))
const { pickResultsNoticeLine } = await import(path.join(root, 'app/src/concierge/clarificationCopy.ts'))
const { questionGroups: sampleQuestionGroups } = await import(
  path.join(root, 'app/src/data/sampleQuestionGroups.ts')
)

console.log('=== Restart cut ① — local search understands Chinese intent ===\n')

// ------------------------------------------------------------------------
console.log('-- 1. tokenize() CJK bigram production --')

assertEqual(
  'connected CJK run yields whole run + bigrams',
  JSON.stringify(tokenize('生态主题').sort()),
  JSON.stringify(['主题', '态主', '生态', '生态主题'].sort()),
)
assertEqual(
  'spaced CJK segments stay independent',
  JSON.stringify(tokenize('生态 主题')),
  JSON.stringify(['生态', '主题']),
)
assert(
  'stopwords are dropped even inside a longer run (篇/的/找/一道 do not survive)',
  !tokenize('找一篇讲生态的题').includes('篇') &&
    !tokenize('找一篇讲生态的题').includes('的') &&
    !tokenize('找一篇讲生态的题').includes('找'),
)
assert('a bare two-char run is not duplicated as its own bigram', tokenize('完形').filter((t) => t === '完形').length === 1)
assertEqual('single Latin letters survive tokenize unchanged', JSON.stringify(tokenize('Reading C')), JSON.stringify(['Reading', 'C']))
assert('tokenize output has no duplicate tokens', (() => {
  const tokens = tokenize('2024 九省联考 阅读 C D 阅读')
  return new Set(tokens).size === tokens.length
})())

// ------------------------------------------------------------------------
console.log('\n-- 2. parseLocalIntent() structured dimensions --')

assertEqual('bare year extraction', parseLocalIntent('2025 浙江卷').year, 2025)
assertEqual('no year -> null', parseLocalIntent('七选五').year, null)

assertEqual(
  'single reading-section letter ("Reading C")',
  JSON.stringify(parseLocalIntent('Reading C').sectionLetters),
  JSON.stringify(['c']),
)
assertEqual(
  'Chinese reading-section letter ("阅读理解C")',
  JSON.stringify(parseLocalIntent('阅读理解C').sectionLetters),
  JSON.stringify(['c']),
)
assertEqual(
  'bare "C 篇" phrasing',
  JSON.stringify(parseLocalIntent('生态主题 C 篇').sectionLetters),
  JSON.stringify(['c']),
)
assertEqual(
  'multi-letter run ("阅读 C D") extracts both letters',
  JSON.stringify(parseLocalIntent('2024 九省联考 阅读 C D').sectionLetters.sort()),
  JSON.stringify(['c', 'd']),
)

assertEqual('groupType: 七选五 -> seven_choices', parseLocalIntent('七选五').groupType, 'seven_choices')
assertEqual('groupType: 完形 -> cloze', parseLocalIntent('全国甲卷 完形').groupType, 'cloze')
assertEqual('groupType: 语法填空 -> grammar_cloze', parseLocalIntent('语法填空真题').groupType, 'grammar_cloze')
assertEqual('groupType: 阅读 -> reading', parseLocalIntent('找一道讲写作教学反思的阅读').groupType, 'reading')
assertEqual('no group-type phrase -> null', parseLocalIntent('2025 浙江卷').groupType, null)

assertEqual('region: 浙江', parseLocalIntent('2025 浙江卷').region, '浙江')
assertEqual('region: 全国甲卷 (not just 全国)', parseLocalIntent('全国甲卷 完形').region, '全国甲卷')
assertEqual('no region phrase -> null', parseLocalIntent('七选五').region, null)

// ------------------------------------------------------------------------
console.log('\n-- 3. Weighted ranking: topic label > section/place > generic fields --')

function makeGroup(overrides) {
  return {
    ...sampleQuestionGroups[0],
    tags: [],
    topicLabels: [],
    ...overrides,
  }
}

{
  // A group whose ONLY signal is a topic-label hit should outrank a group
  // that only has an incidental generic-field hit, even though the generic
  // group also "contains" a matching word somewhere.
  const ecoGroup = makeGroup({
    id: 'restart1-eco',
    title: '2026 浙江卷 阅读 C 生态修复',
    section: '阅读理解 C',
    year: 2026,
    region: '浙江',
    groupType: 'reading',
    topicLabels: [
      { label: '人与自然-自然生态-生态环境', theme: '人与自然', themeGroup: '自然生态', subtopic: '生态环境' },
    ],
  })
  const distractor = makeGroup({
    id: 'restart1-distractor',
    title: '2024 讲 fake reviews 的阅读 C',
    section: '阅读理解 C',
    year: 2024,
    region: '其他',
    groupType: 'reading',
    summary: '讲网络虚假评论识别，主题与生态无关。',
  })
  const hits = rankByKeywords([distractor, ecoGroup], '生态主题 C 篇')
  assertEqual('topic-label group ranks first for "生态主题 C 篇"', hits[0]?.group.id, 'restart1-eco')
  assert(
    'reason is human-language, not a raw keyword dump',
    /生态环境/.test(hits[0]?.reason || '') && !/匹配关键词/.test(hits[0]?.reason || ''),
    `got: ${hits[0]?.reason}`,
  )
}

{
  // Same-score tiebreak: two groups with identical topic label, different
  // year -> the more recent year sorts first.
  const older = makeGroup({
    id: 'restart1-old',
    year: 2022,
    region: '浙江',
    groupType: 'reading',
    section: '阅读理解 C',
    topicLabels: [
      { label: '人与自然-自然生态-生态环境', theme: '人与自然', themeGroup: '自然生态', subtopic: '生态环境' },
    ],
  })
  const newer = makeGroup({
    id: 'restart1-new',
    year: 2026,
    region: '浙江',
    groupType: 'reading',
    section: '阅读理解 C',
    topicLabels: [
      { label: '人与自然-自然生态-生态环境', theme: '人与自然', themeGroup: '自然生态', subtopic: '生态环境' },
    ],
  })
  const hits = rankByKeywords([older, newer], '生态环境')
  assertEqual('equal-score topic hits tiebreak by year DESC', hits[0]?.group.id, 'restart1-new')
}

// ------------------------------------------------------------------------
console.log('\n-- 4. Hard-filter dimensions (section / group type / region) --')

{
  const zjCloze2025 = makeGroup({ id: 'restart1-zj-cloze-2025', groupType: 'cloze', region: '浙江', year: 2025, section: '完形填空' })
  const nkCloze2023 = makeGroup({ id: 'restart1-nk-cloze-2023', groupType: 'cloze', region: '全国甲卷', year: 2023, section: '完形填空' })
  const zjReading2025 = makeGroup({ id: 'restart1-zj-reading-2025', groupType: 'reading', region: '浙江', year: 2025, section: '阅读理解 B' })
  const pool = [zjCloze2025, nkCloze2023, zjReading2025]

  const yearRegion = await runConciergeSearch({ intent: '2025 浙江卷', questionGroups: pool })
  assertEqual('"2025 浙江卷" outcome kind', yearRegion.kind, 'results')
  assert(
    '"2025 浙江卷" only returns 2025 浙江 groups (region+year hard signal)',
    yearRegion.kind === 'results' && yearRegion.hits.every((h) => h.group.region === '浙江' && h.group.year === 2025),
    yearRegion.kind === 'results' ? JSON.stringify(yearRegion.hits.map((h) => h.group.id)) : '',
  )

  const clozeOnly = await runConciergeSearch({ intent: '全国甲卷 完形', questionGroups: pool })
  assertEqual('"全国甲卷 完形" outcome kind', clozeOnly.kind, 'results')
  assertEqual(
    '"全国甲卷 完形" resolves to the one matching group',
    clozeOnly.kind === 'results' ? clozeOnly.hits.map((h) => h.group.id).join(',') : '',
    'restart1-nk-cloze-2023',
  )
}

{
  const scGroup = makeGroup({ id: 'restart1-sc', groupType: 'seven_choices', region: '浙江', year: 2025, section: '七选五' })
  const readingGroup = makeGroup({ id: 'restart1-reading-noise', groupType: 'reading', region: '浙江', year: 2025, section: '阅读理解 A' })
  const out = await runConciergeSearch({ intent: '七选五', questionGroups: [scGroup, readingGroup] })
  assertEqual('"七选五" outcome kind', out.kind, 'results')
  assertEqual(
    '"七选五" hard-filters out non-seven_choices groups',
    out.kind === 'results' ? out.hits.every((h) => h.group.groupType === 'seven_choices') : false,
    true,
  )
}

// ------------------------------------------------------------------------
console.log('\n-- 5. Non-regression: plain English / empty query / no-label groups --')

{
  const readingCHits = rankByKeywords(sampleQuestionGroups, 'reading C')
  assert('plain lowercase "reading C" still returns results', readingCHits.length > 0)
}
{
  const empty = rankByKeywords(sampleQuestionGroups, '')
  assert('empty query returns a non-crashing top-N list', empty.length > 0)
}
{
  // A query that matches nothing recognizable in a no-topic-label dataset
  // must NOT hard-filter itself into a false "confident" local match.
  // (Health check S9, 2026-12-09: search is local-only now, no steward.)
  const out = await runConciergeSearch({
    intent: '生态主题 C 篇',
    questionGroups: sampleQuestionGroups,
  })
  assert(
    'weak query without any real topic/section signal is not a local-direct lock-in',
    !(out.kind === 'results' && out.fallbackReason === 'local-direct-match'),
  )
}

// ------------------------------------------------------------------------
console.log('\n-- 6. Regression: bare digit ordinals glued to CJK must not lock in a confident local match --')

{
  // Bug (commit 20d74af1, PR #395): tokenize()'s per-character latinRun
  // accumulator emits a bare 1-digit run like the "3" in "阅读第3篇". That
  // digit substring-matches a `20xx` year in the `place` tier (e.g. "2023"),
  // and summed with the "阅读" section-tier hit reaches
  // HIGH_CONFIDENCE_SCORE_FLOOR (5) — a falsely confident local-direct match
  // that bypasses the steward and marks the hit non-weak
  // ("已按本地题库精确信息匹配。"). It fired BEFORE the missing-API-key
  // check, so a keyless teacher got the same wrong confident card. The fix
  // drops 1–3 digit runs so only Latin letters and 4-digit years survive,
  // matching the pre-20d74af1 boundary for glued digit noise.

  // Tokenizer guarantee: bare short digit ordinals glued to CJK are dropped.
  assert(
    'tokenize() drops a bare glued ordinal digit (阅读第3篇 has no "3")',
    !tokenize('阅读第3篇').includes('3'),
  )
  assert(
    'tokenize() drops a bare glued digit in 第3题 阅读理解 too',
    !tokenize('第3题 阅读理解').includes('3'),
  )
  assert(
    'tokenize() drops a bare glued month digit (9月 has no "9")',
    !tokenize('9月').includes('9'),
  )

  // Intended preserved runs (the cases commit 20d74af1 explicitly names) survive.
  assert('4-digit glued year survives tokenize (2025年 keeps "2025")', tokenize('2025年').includes('2025'))
  assert('Latin letter glued to CJK survives (C篇 keeps "C")', tokenize('C篇').includes('C'))
  assert(
    'mixed letters across one segment survive (阅读C篇D篇 keeps both "C" and "D")',
    tokenize('阅读C篇D篇').includes('C') && tokenize('阅读C篇D篇').includes('D'),
  )

  // Real-DB-shape reading pool: section is "阅读理解 A/B/C/D" (no 第), years
  // 2023–2026 so every last digit 3/4/5/6 AND the leading "2" each appear in
  // some place-tier year string — the exact substring mechanism the bug rode.
  const pool = [
    makeGroup({ id: 'reg6-r-2023', groupType: 'reading', region: '新课标 I', year: 2023, section: '阅读理解 B', title: '2023 阅读 B 生态修复', summary: '讲生态修复' }),
    makeGroup({ id: 'reg6-r-2024', groupType: 'reading', region: '浙江', year: 2024, section: '阅读理解 B', title: '2024 阅读 B 图书馆', summary: '讲社区共享' }),
    makeGroup({ id: 'reg6-r-2025', groupType: 'reading', region: '全国 I', year: 2025, section: '阅读理解 B', title: '2025 阅读 B 写作', summary: '讲写作教育' }),
    makeGroup({ id: 'reg6-gr-2026', groupType: 'grammar_cloze', region: '浙江', year: 2026, section: '语法填空', title: '2026 语法 摩擦', summary: '讲物理摩擦' }),
  ]

  for (const intent of ['阅读第2篇', '阅读第3篇', '阅读第4篇', '阅读第5篇', '第3篇']) {
    const out = await runConciergeSearch({ intent, questionGroups: pool })
    assert(
      `"${intent}" falls through to the keyword ranking, not a false local-direct lock-in`,
      out.kind === 'results' && out.source === 'fallback' && out.fallbackReason === 'local-keyword',
      `kind=${out.kind} source=${out.kind === 'results' ? out.source : ''} reason=${out.kind === 'results' ? out.fallbackReason : ''}`,
    )
  }
}

// ------------------------------------------------------------------------
console.log('\n-- 7. Regression: real-DB section format ("Reading C" in title, no 阅读理解C pattern) --')

{
  // Real imported data stores the passage letter as bare English "Reading C"
  // in `title`; `section` is a generic paper-outline string with NO letter
  // at all ("第二部分 阅读 / 第一节 阅读理解"). Mirrors the shape found via
  // browser QA against the live DB (2026-07 restart cut ① rework).
  function realShapeReading(id, letter, overrides = {}) {
    return makeGroup({
      id,
      title: `Reading ${letter.toUpperCase()}`,
      section: '第二部分 阅读 / 第一节 阅读理解',
      source: `2024 全国新课标Ⅰ 2024年新课标Ⅰ卷`,
      groupType: 'reading',
      year: 2024,
      region: '全国新课标Ⅰ',
      ...overrides,
    })
  }
  const realC = realShapeReading('restart1-real-c', 'c')
  const realD = realShapeReading('restart1-real-d', 'd')
  const realWriting = makeGroup({
    id: 'restart1-real-writing',
    title: '读后续写',
    section: '第四部分 写作 / 第二节 读后续写',
    groupType: 'continuation',
    year: 2024,
    region: '全国新课标Ⅰ',
    tags: ['真题', '2024', '新课标Ⅰ卷'],
    topicLabels: [
      { label: '人与自我-做人与做事-正确的人生态度', theme: '人与自我', themeGroup: '做人与做事', subtopic: '正确的人生态度' },
    ],
  })
  const realCloze = makeGroup({
    id: 'restart1-real-cloze',
    title: '完形填空',
    section: '第三部分 语言运用 / 第一节 完形填空',
    groupType: 'cloze',
    year: 2024,
    region: '全国新课标Ⅰ',
    tags: ['真题', '2024', '新课标Ⅰ卷'],
    topicLabels: [
      { label: '人与自我-做人与做事-正确的人生态度', theme: '人与自我', themeGroup: '做人与做事', subtopic: '正确的人生态度' },
    ],
  })
  const pool = [realC, realD, realWriting, realCloze]

  const cOnly = await runConciergeSearch({ intent: '生态主题 C 篇', questionGroups: pool })
  assertEqual('"生态主题 C 篇" against real-shape data returns results', cOnly.kind, 'results')
  assert(
    '"生态主题 C 篇" hard-filters to reading-C only (real "Reading C" title format resolves the letter)',
    cOnly.kind === 'results' &&
      cOnly.hits.length > 0 &&
      cOnly.hits.every((h) => h.group.id === 'restart1-real-c'),
    cOnly.kind === 'results' ? JSON.stringify(cOnly.hits.map((h) => h.group.id)) : '',
  )
  assert(
    '"生态主题 C 篇" excludes writing/cloze groups even though they carry a 人生态度-adjacent topic label',
    cOnly.kind === 'results' &&
      !cOnly.hits.some((h) => h.group.id === 'restart1-real-writing' || h.group.id === 'restart1-real-cloze'),
  )
}

{
  // "一篇" / "这篇" must never be misread as a section-letter reference —
  // neither "一" nor "这" is an A-D letter, so parseLocalIntent must find
  // no section letters here. This exact query is also the audit's
  // known-good non-regression case: it must still resolve via groupType
  // hard-filter (阅读), not get zero'd out by an over-eager letter regex.
  const intent1 = parseLocalIntent('找一篇讲环境保护的阅读，中等难度，最好是近三年的')
  assertEqual('"一篇" does not produce a false section letter', JSON.stringify(intent1.sectionLetters), JSON.stringify([]))
  assertEqual('"找一篇讲环境保护的阅读" still resolves groupType: reading', intent1.groupType, 'reading')

  const intent2 = parseLocalIntent('这篇讲生态的阅读怎么样')
  assertEqual('"这篇" does not produce a false section letter', JSON.stringify(intent2.sectionLetters), JSON.stringify([]))
}

// ------------------------------------------------------------------------
console.log('\n-- 8. Regression: topic-label matching is prefix/equal, not substring --')

{
  // "生态" is a literal substring of "人生态度" (人-生-态-度) even though the
  // label is about life attitude, not ecology. Topic-tier matching must
  // require the token to be a PREFIX of the segment (or equal to it), not
  // just embedded anywhere inside it. Title/summary here mirror the real
  // polluting group found via browser QA (generic "读后续写", no "生态"
  // substring anywhere outside the topic label) so this test isolates the
  // topic-tier bug and does not accidentally ride on an unrelated
  // general-tier title coincidence.
  const lifeAttitudeGroup = makeGroup({
    id: 'restart1-life-attitude',
    groupType: 'writing',
    title: '读后续写',
    summary: '读后续写',
    tags: ['AI导题', '读后续写'],
    topicLabels: [
      { label: '人与自我-做人与做事-正确的人生态度', theme: '人与自我', themeGroup: '做人与做事', subtopic: '正确的人生态度' },
    ],
  })
  const ecoGroup = makeGroup({
    id: 'restart1-ecology',
    groupType: 'reading',
    title: 'Reading D',
    section: '第二部分 阅读 / 第一节 阅读理解',
    tags: [],
    topicLabels: [
      { label: '人与自然-自然生态-生态环境', theme: '人与自然', themeGroup: '自然生态', subtopic: '生态环境' },
    ],
  })

  const soloLifeAttitude = rankByKeywords([lifeAttitudeGroup], '生态')
  assertEqual(
    '"生态" alone does NOT match a group whose only label is 人生态度 (embedded, not a prefix)',
    soloLifeAttitude.length,
    0,
  )

  const both = rankByKeywords([lifeAttitudeGroup, ecoGroup], '生态')
  assertEqual('"生态" with both groups present only surfaces the real ecology label', both.length, 1)
  assertEqual('"生态" surfaces the ecology group, not 人生态度', both[0]?.group.id, 'restart1-ecology')
  assert(
    '"生态" match reason mentions 生态环境, not 人生态度',
    /生态环境/.test(both[0]?.reason || '') && !/人生态度/.test(both[0]?.reason || ''),
    `got: ${both[0]?.reason}`,
  )

  // A token equal to the whole segment must still match (prefix rule
  // includes exact equality).
  const exact = rankByKeywords([ecoGroup], '生态环境')
  assertEqual('exact segment text ("生态环境") still matches', exact.length, 1)
}

// ------------------------------------------------------------------------
console.log('\n-- 9. Regression: dimension words are not rendered as topic content --')

{
  // Real imports tag groups with provenance metadata ("2025", "浙江卷",
  // "完形填空", ...) that happens to substring-match the query's own
  // dimension words. Those must never populate the "讲X的" clause — the
  // reason should state the dimensions plainly instead.
  const clozeGroup = makeGroup({
    id: 'restart1-dim-cloze',
    groupType: 'cloze',
    title: '完形填空',
    section: '第三部分 语言运用 / 第一节 完形填空',
    year: 2025,
    region: '浙江',
    tags: ['真题', '2025', '浙江卷', '1月', '完形填空'],
    topicLabels: [],
  })
  const out1 = await runConciergeSearch({ intent: '2025 浙江卷', questionGroups: [clozeGroup] })
  assertEqual('"2025 浙江卷" outcome kind (dimension-only match)', out1.kind, 'results')
  assert(
    '"2025 浙江卷" reason does not use 讲X的 phrasing for a pure dimension match',
    out1.kind === 'results' && !/讲2025的|讲完形填空的|讲浙江卷的/.test(out1.hits[0]?.reason || ''),
    out1.kind === 'results' ? out1.hits[0]?.reason : '',
  )
  assert(
    '"2025 浙江卷" reason still states the dimensions plainly',
    out1.kind === 'results' && /2025/.test(out1.hits[0]?.reason || '') && /浙江/.test(out1.hits[0]?.reason || ''),
    out1.kind === 'results' ? out1.hits[0]?.reason : '',
  )

  const scGroup = makeGroup({
    id: 'restart1-dim-sc',
    groupType: 'seven_choices',
    title: '七选五',
    section: '第二部分 阅读 / 第三节 七选五',
    year: 2026,
    region: '浙江',
    tags: ['真题', '2026', '浙江卷', '七选五'],
    topicLabels: [],
  })
  const out2 = await runConciergeSearch({ intent: '七选五', questionGroups: [scGroup] })
  assertEqual('"七选五" outcome kind (dimension-only match)', out2.kind, 'results')
  assert(
    '"七选五" reason does not render "讲七选五的 七选五"',
    out2.kind === 'results' && !/讲七选五的/.test(out2.hits[0]?.reason || ''),
    out2.kind === 'results' ? out2.hits[0]?.reason : '',
  )

  // Real content should still get the "讲X的" phrasing — this proves the
  // fix did not silence topic phrasing globally, only for dimension tags.
  const contentGroup = makeGroup({
    id: 'restart1-dim-content',
    groupType: 'reading',
    title: 'Reading D',
    section: '第二部分 阅读 / 第一节 阅读理解',
    year: 2020,
    region: '全国新课标Ⅱ',
    tags: [],
    topicLabels: [
      { label: '人与自然-自然生态-生态环境', theme: '人与自然', themeGroup: '自然生态', subtopic: '生态环境' },
    ],
  })
  const out3 = await runConciergeSearch({ intent: '生态环境', questionGroups: [contentGroup] })
  assertEqual('"生态环境" outcome kind (real content match)', out3.kind, 'results')
  assert(
    '"生态环境" reason still uses 讲X的 phrasing for genuine topic-label content',
    out3.kind === 'results' && /讲生态环境的/.test(out3.hits[0]?.reason || ''),
    out3.kind === 'results' ? out3.hits[0]?.reason : '',
  )
}

// ------------------------------------------------------------------------
console.log('\n-- 10. Display layer shows topic-label leaf, not the full path --')

// 2026-09-15: the leaf-label helper moved to passageText.ts (shared by the
// group card and the home rows); the card still consumes buildTopicText.
const passageTextSource = read('app/src/concierge/passageText.ts')
const groupCardSource = read('app/src/concierge/ConciergeGroupCard.tsx')
assert('passageText derives a topic leaf label (not the raw full path)', passageTextSource.includes('topicLeafLabel'))
assert('ConciergeGroupCard consumes buildTopicText', groupCardSource.includes('buildTopicText(group)'))
const paperRowSource = read('app/src/concierge/ConciergePaperRow.tsx')
// 2026-12-23（BUB-623）：代表主题挪进 representativeTopics.ts，首页和浏览卷行共用。
assert('ConciergePaperRow builds topic chips from matched groups', paperRowSource.includes('representativeTopics(paper'))

// ------------------------------------------------------------------------
console.log('\n-- 11. Restart cut ⑤ — honest degrade: weak/noise floor, three-state notice --')

// A real bank is large enough that a garbled query's isolated 2-char CJK
// bigrams will coincidentally substring-match SOME field of SOME group —
// this pool mirrors that shape (real-DB browser QA found 3 false "hits" for
// "zzxqwqxyz 不存在的题目 12345" before this cut). Each noise group matches
// on exactly one incidental bigram, nothing else — the shape that must be
// dropped as noise, not surfaced as "可能相关".
function noiseGroup(id, summary, overrides = {}) {
  return {
    ...sampleQuestionGroups[0],
    id,
    tags: [],
    topicLabels: [],
    title: 'Reading A',
    summary,
    groupType: 'reading',
    ...overrides,
  }
}
const gibberishNoisePool = [
  noiseGroup('restart5-noise-1', '文章讨论了某项技术是否真实存在的问题。'),
  noiseGroup('restart5-noise-2', '介绍了一道有趣的数学题目和解法。'),
  noiseGroup('restart5-noise-3', '短文围绕作者童年一件小事展开，与其余关键词均无关。'),
]

{
  const gibberishHits = rankByKeywords(gibberishNoisePool, 'zzxqwqxyz 不存在的题目 12345')
  assertEqual(
    'gibberish query against realistic noise pool drops isolated-bigram coincidences (rankByKeywords)',
    gibberishHits.length,
    0,
  )

  const gibberishOutcome = await runConciergeSearch({
    intent: 'zzxqwqxyz 不存在的题目 12345',
    questionGroups: gibberishNoisePool,
  })
  assertEqual('gibberish query outcome kind (empty results, not error)', gibberishOutcome.kind, 'results')
  // This is the exact shape ConciergeDesk.tsx's isVacuumResultsState checks
  // (kind === 'results' && hits.length === 0) to decide whether to render
  // starter chips (CR-5 SW-1: verify-concierge-desk.mjs Test 12 pins that
  // predicate's source text directly) — asserting it here ties the search
  // layer's contract to what the UI actually keys off, so this assertion
  // cannot silently drift back to fake-green if the desk's gate changes.
  assertEqual(
    'gibberish query reaches the true vacuum state (kind=results, hits=[]) — the exact shape isVacuumResultsState renders chips for',
    gibberishOutcome.kind === 'results' ? gibberishOutcome.hits.length : -1,
    0,
  )
}

{
  // A vague-but-real Chinese query ("随便 教学反思") is NOT gibberish — one
  // of its runs ("教学", a real 2-character word) is common enough in this
  // pool (DF >= DF_NOISE_THRESHOLD, see the pool below) to read as a real
  // content word, so the hit must still surface — but honestly labelled
  // weak (no topic/section/place signal backs it, only a general-field
  // word match) rather than silently treated as a confident match. This is
  // the acceptance-bullet "「随便找找看」类泛词→弱语气标识" case: distinct
  // from the pure-gibberish case above because "教学" is corpus-common, not
  // an isolated single-occurrence bigram coincidence.
  function dfPoolGroup(id, summary) {
    return {
      ...sampleQuestionGroups[0],
      id,
      tags: [],
      topicLabels: [],
      title: 'Reading',
      summary,
      groupType: 'reading',
    }
  }
  const dfRealisticPool = [
    dfPoolGroup('restart5-df-target', '本文围绕一位教师调整教学方式后学生反馈变化展开，随笔记录了教学反思。'),
    dfPoolGroup('restart5-df-1', '一篇关于课堂教学评价改革的说明文。'),
    dfPoolGroup('restart5-df-2', '介绍某校教学楼改造项目的应用文通知。'),
    dfPoolGroup('restart5-df-3', '记叙一名支教老师的教学经历与感悟。'),
  ]
  const vagueHits = rankByKeywords(dfRealisticPool, '随便 教学反思')
  // "教学" is DF-common across this whole pool (every group mentions
  // teaching), so a real teacher's vague query surfaces every group that
  // shares the word — the specific target (which also matches 反思/学反)
  // ranks first, but a broad common word legitimately fanning out to
  // several weak cards is the intended honest-degrade behavior, not a bug.
  assert(
    'vague generic query still surfaces its phrase-match hit, ranked first',
    vagueHits.length >= 1 && vagueHits[0]?.group.id === 'restart5-df-target',
    JSON.stringify(vagueHits.map((h) => h.group.id)),
  )
  assert(
    'every surfaced hit for the vague generic query is flagged weak (no topic/section/place signal anywhere in this pool)',
    vagueHits.every((h) => h.weak === true),
    JSON.stringify(vagueHits.map((h) => [h.group.id, h.weak])),
  )
  assert(
    'weak hit reason uses "可能相关" phrasing, never "命中"/"匹配关键词"',
    /可能相关/.test(vagueHits[0]?.reason || '') && !/匹配关键词|命中/.test(vagueHits[0]?.reason || ''),
    vagueHits[0]?.reason,
  )

  const vagueOutcome = await runConciergeSearch({
    intent: '随便 教学反思',
    questionGroups: dfRealisticPool,
  })
  assertEqual('vague query outcome kind', vagueOutcome.kind, 'results')
  assert(
    'vague query outcome is marked allWeak',
    vagueOutcome.kind === 'results' && vagueOutcome.source === 'fallback' && vagueOutcome.allWeak === true,
    JSON.stringify(vagueOutcome),
  )
  assertEqual(
    'pickResultsNoticeLine renders the honest "主题相近" notice for an allWeak outcome',
    vagueOutcome.kind === 'results' && vagueOutcome.source === 'fallback'
      ? pickResultsNoticeLine(vagueOutcome.allWeak, vagueOutcome.assistantMessage)
      : '',
    '没有精确匹配，以下是主题相近的题组。',
  )
}

// ------------------------------------------------------------------------
console.log('\n-- 11b. Restart cut ⑤ CR-5 MF-1 fix: unspaced Chinese content-word queries are NOT noise --')

{
  // CR-5 measured real bug: "找篇科技文" / "讲科技的文章" / "科技文章"
  // (unspaced — the most natural real teacher input shape) all dropped to
  // ZERO hits under the V1 "whole-run token" noise floor, because "科技"
  // carved out of an unbroken run is structurally identical to a
  // coincidental bigram carved out of gibberish — neither is ever a
  // "whole-run" token. DF (measured against a pool where "科技" is
  // corpus-common) fixes this: unlike the earlier "随便 教学反思" test
  // (single matched word, DF-driven), this pool exercises the exact
  // CR-5-cited real-world query shapes end to end, including the
  // `runConciergeSearch` no-API-key path.
  function techPoolGroup(id, overrides = {}) {
    return {
      ...sampleQuestionGroups[0],
      id,
      tags: [],
      topicLabels: [],
      groupType: 'reading',
      ...overrides,
    }
  }
  const techPool = [
    techPoolGroup('restart5-tech-target', {
      title: '2024 · B 篇',
      summary: '本文是一篇科技说明文，介绍人工智能在教育领域的最新科技应用与文章讨论的伦理争议。',
    }),
    techPoolGroup('restart5-tech-2', { title: 'Reading', summary: '一家科技公司发布新的智能设备，科技媒体广泛报道。' }),
    techPoolGroup('restart5-tech-3', { title: 'Reading', summary: '科技发展如何改变了人们的日常科技生活方式。' }),
    techPoolGroup('restart5-tech-noise', { title: 'Reading', summary: '本文围绕一次家庭旅行展开，与科技话题完全无关，但意外存在一个巧合词。' }),
  ]
  for (const q of ['找篇科技文', '讲科技的文章', '科技文章']) {
    const out = await runConciergeSearch({ intent: q, questionGroups: techPool })
    assertEqual(`"${q}" outcome kind`, out.kind, 'results')
    assert(
      `"${q}" (unspaced Chinese content word) resolves to >= 1 hit, not a false vacuum state`,
      out.kind === 'results' && out.hits.length >= 1,
      out.kind === 'results' ? JSON.stringify(out.hits.map((h) => h.group.id)) : '',
    )
    assert(
      `"${q}" surfaces the real 科技 target group specifically`,
      out.kind === 'results' && out.hits.some((h) => h.group.id === 'restart5-tech-target'),
      out.kind === 'results' ? JSON.stringify(out.hits.map((h) => h.group.id)) : '',
    )
  }
}

{
  // Gate ②: the exact CR-5 gibberish redline query must STILL resolve to
  // the true vacuum state against a DF-realistic pool that also contains a
  // legitimate low-DF real word ("科技") elsewhere — proving the fix did not
  // just raise DF's absolute bar so high that gibberish sneaks through a
  // multiplicity loophole. "不存在的题目" only ever contributes ONE run's
  // worth of matched tokens to any single candidate (see run-id grouping in
  // `rankKeywordCandidates`), so it cannot manufacture multiplicity either.
  function techPoolGroup(id, overrides = {}) {
    return {
      ...sampleQuestionGroups[0],
      id,
      tags: [],
      topicLabels: [],
      groupType: 'reading',
      ...overrides,
    }
  }
  const techPool = [
    techPoolGroup('restart5-tech-target', { title: '2024 · B 篇', summary: '本文是一篇科技说明文，介绍人工智能在教育领域的科技应用。' }),
    techPoolGroup('restart5-gibberish-noise-1', { title: 'Reading', summary: '文章讨论了某项技术是否真实存在的问题。' }),
    techPoolGroup('restart5-gibberish-noise-2', { title: 'Reading', summary: '介绍了一道有趣的数学题目和解法。' }),
  ]
  const out = await runConciergeSearch({
    intent: 'zzxqwqxyz 不存在的题目 12345',
    questionGroups: techPool,
  })
  assertEqual('CR-5 gibberish redline outcome kind', out.kind, 'results')
  assertEqual(
    'CR-5 gibberish redline still resolves to the true vacuum state even alongside a DF-legitimate 科技 group',
    out.kind === 'results' ? out.hits.length : -1,
    0,
  )
}

{
  // pickResultsNoticeLine non-regression: a confident (non-weak) fallback
  // result must keep showing its ordinary assistantMessage, not the weak
  // notice.
  assertEqual(
    'pickResultsNoticeLine passes through the ordinary message when allWeak is false',
    pickResultsNoticeLine(false, '已按本地题库精确信息匹配。'),
    '已按本地题库精确信息匹配。',
  )
}

// ------------------------------------------------------------------------
console.log('\n-- 12. Restart cut ⑤ redline: cut ① acceptance queries must stay non-weak --')

{
  // Every query cut ① locked down as a confident local match must still
  // resolve non-weak after the noise-floor/weak-tagging change — these all
  // carry real topic-label / 篇位 / 地区+年份 signal, not incidental
  // general-tier noise.
  const ecoGroup = {
    ...sampleQuestionGroups[0],
    id: 'restart5-redline-eco',
    tags: [],
    title: '2026 浙江卷 阅读 C 生态修复',
    section: '阅读理解 C',
    year: 2026,
    region: '浙江',
    groupType: 'reading',
    topicLabels: [
      { label: '人与自然-自然生态-生态环境', theme: '人与自然', themeGroup: '自然生态', subtopic: '生态环境' },
    ],
  }
  const ecoHits = rankByKeywords([ecoGroup], '生态主题 C 篇')
  assert('redline "生态主题 C 篇" (topic-label hit) is not weak', ecoHits[0]?.weak !== true, JSON.stringify(ecoHits[0]))

  // Topic label leaf is "环境保护" (a real gaokao topic label, and a PREFIX
  // match for the query's "环境保护" token — unlike "生态环境", which is a
  // suffix match and correctly does not clear the topic-tier prefix rule;
  // see cut ①'s topicSegmentMatchesToken doc comment).
  const envGroup = {
    ...sampleQuestionGroups[0],
    id: 'restart5-redline-env',
    tags: [],
    title: 'Reading D',
    section: '第二部分 阅读 / 第一节 阅读理解',
    groupType: 'reading',
    topicLabels: [
      { label: '人与自然-环境问题-环境保护', theme: '人与自然', themeGroup: '环境问题', subtopic: '环境保护' },
    ],
  }
  const envOutcome = await runConciergeSearch({
    intent: '找一篇讲环境保护的阅读，中等难度，最好是近三年的',
    questionGroups: [envGroup],
  })
  assert(
    'redline natural-language 环保阅读 query resolves non-weak',
    envOutcome.kind === 'results' &&
      envOutcome.hits.length > 0 &&
      envOutcome.hits.every((h) => h.weak !== true),
    JSON.stringify(envOutcome),
  )

  const zjGroup = {
    ...sampleQuestionGroups[0],
    id: 'restart5-redline-zj',
    tags: [],
    groupType: 'cloze',
    region: '浙江',
    year: 2025,
    section: '完形填空',
  }
  const zjOutcome = await runConciergeSearch({ intent: '2025 浙江卷', questionGroups: [zjGroup] })
  assert(
    'redline "2025 浙江卷" (region+year dimension hit) resolves non-weak',
    zjOutcome.kind === 'results' && zjOutcome.hits.every((h) => h.weak !== true),
    JSON.stringify(zjOutcome),
  )

  const scGroup = {
    ...sampleQuestionGroups[0],
    id: 'restart5-redline-sc',
    tags: [],
    groupType: 'seven_choices',
    region: '浙江',
    year: 2025,
    section: '七选五',
  }
  const scOutcome = await runConciergeSearch({ intent: '七选五', questionGroups: [scGroup] })
  assert(
    'redline "七选五" (groupType dimension hit) resolves non-weak',
    scOutcome.kind === 'results' && scOutcome.hits.every((h) => h.weak !== true),
    JSON.stringify(scOutcome),
  )

  const readingCHits = rankByKeywords(sampleQuestionGroups, 'reading C')
  assert(
    'redline plain "reading C" (section-letter hit) resolves non-weak',
    readingCHits.length > 0 && readingCHits.every((h) => h.weak !== true),
    JSON.stringify(readingCHits.map((h) => h.weak)),
  )
}

// ------------------------------------------------------------------------
console.log('\n-- 13. CR-5 SW-2: weak reasons never expose meaningless carve fragments --')

{
  // "议论文" is made DF-common across this small pool (3 groups all mention
  // it — a real, generic essay-type word) so the target candidate clears
  // the noise floor via DF, not via multiplicity. Its summary ALSO contains
  // "存在的问题", which the query's second run ("不存在的问题") carves into
  // overlapping bigram fragments ("存在"/"在的"/"的问"/"问题") that
  // independently match — but the run-grouping in `pickDisplayTokens`
  // collapses those to their run's single longest token, so a fragment like
  // "在的"/"的问" must never leak into the visible reason (CR-5's repro:
  // "可能相关：的完、完形" / "可能相关：议论、论文、阅读"). The overall
  // score must stay below the confidence floor so this exercises the WEAK
  // path specifically, not the confident path.
  function essayPoolGroup(id, summary) {
    return { ...sampleQuestionGroups[0], id, tags: [], topicLabels: [], title: 'Reading', summary, groupType: 'reading' }
  }
  const essayPool = [
    essayPoolGroup('restart5-sw2-target', '这是一篇议论文，某处提到政策存在的疑虑，未展开更多细节。'),
    essayPoolGroup('restart5-sw2-df-1', '一篇关于教育改革的议论文写作范例。'),
    essayPoolGroup('restart5-sw2-df-2', '这篇议论文分析了城市化进程的利弊。'),
  ]
  const hits = rankByKeywords(essayPool, '议论文 不存在的问题')
  const target = hits.find((h) => h.group.id === 'restart5-sw2-target')
  assert('SW-2 fragment-pollution fixture surfaces the target hit', !!target, JSON.stringify(hits.map((h) => h.group.id)))
  assert('SW-2 target hit is weak (below confidence floor)', target?.weak === true, JSON.stringify(target))
  const reason = target?.reason || ''
  assert(
    'weak reason does not contain the meaningless overlapping-bigram fragment "在的"',
    !reason.includes('在的'),
    reason,
  )
  assert(
    'weak reason does not contain the meaningless overlapping-bigram fragment "的问"',
    !reason.includes('的问'),
    reason,
  )
  assert('weak reason still reads as honest "可能相关" phrasing', reason.startsWith('可能相关'), reason)
}

// ------------------------------------------------------------------------
console.log('\n-- 13b. audit挂账 #3\': weak reasons never echo query-chrome fragments / bare letters / meta words --')

{
  // Real-bank QA repro (2026-07-03, audit.md third round): the natural
  // teacher query "我想要一篇讲动物的题" is ONE connected CJK run, so
  // tokenize() carves chrome fragments ("我想"/"要一"/"的题") alongside the
  // real content word ("动物"). "要一" coincidentally substring-matches any
  // summary containing "需要一…", and in carve order it appears BEFORE
  // "动物" — under the old longest-per-run pick (both length 2, first
  // appearance wins ties) the fragment took the display slot and the
  // teacher saw "可能相关：要一". Every group here mentions 动物 so the
  // weak hits clear the noise floor via DF, not multiplicity — same as the
  // real bank.
  function zooPoolGroup(id, summary) {
    return { ...sampleQuestionGroups[0], id, tags: [], topicLabels: [], title: 'Reading', summary, groupType: 'reading' }
  }
  const zooPool = [
    zooPoolGroup('restart5-3p-target', '介绍动物保护公益项目，大家需要一起参与行动。'),
    zooPoolGroup('restart5-3p-df-1', '一篇关于动物园管理改革的说明文。'),
    zooPoolGroup('restart5-3p-df-2', '记叙作者救助流浪动物的经历。'),
  ]
  const zooHits = rankByKeywords(zooPool, '我想要一篇讲动物的题')
  const zooTarget = zooHits.find((h) => h.group.id === 'restart5-3p-target')
  assert('#3\' fixture surfaces the 动物+要一 double-match target', !!zooTarget, JSON.stringify(zooHits.map((h) => h.group.id)))
  assert('#3\' target hit is weak (general-tier only)', zooTarget?.weak === true, JSON.stringify(zooTarget))
  assert(
    'weak reason never echoes the chrome fragment "要一" (QA-observed leak shape)',
    !(zooTarget?.reason || '').includes('要一'),
    zooTarget?.reason,
  )
  assert(
    'content-word sibling from the same run wins the display slot ("可能相关：动物")',
    (zooTarget?.reason || '').includes('动物'),
    zooTarget?.reason,
  )

  // All-chrome match: a group whose ONLY match is a chrome fragment must
  // degrade to the bare honest line — no token echo at all. Both non-target
  // groups match only 动物; this one matches only 要一 (DF of 要一 = 2 <
  // threshold on its own, so pair it with the pool above where 需要一 also
  // appears... instead give it its own pool where 要一 is DF-common).
  const chromeOnlyPool = [
    zooPoolGroup('restart5-3p-chrome-target', '这项社区服务需要一些耐心和时间。'),
    zooPoolGroup('restart5-3p-chrome-df-1', '完成实验需要一个学期的准备。'),
    zooPoolGroup('restart5-3p-chrome-df-2', '申请签证需要一周左右时间。'),
  ]
  const chromeHits = rankByKeywords(chromeOnlyPool, '我想要一篇讲动物的题')
  const chromeTarget = chromeHits[0]
  assert(
    '#3\' chrome-only fixture still surfaces (DF-common 要一 clears the noise floor — visibility unchanged)',
    chromeHits.length > 0 && chromeTarget?.weak === true,
    JSON.stringify(chromeHits.map((h) => [h.group.id, h.weak])),
  )
  assertEqual(
    'all-chrome weak match degrades to the bare honest "可能相关" (no token echo)',
    chromeTarget?.reason,
    '可能相关',
  )

  // Meta-word + bare-letter shape (audit third round: "可能相关：主题、c").
  // "主题"/"相关" are real words but describe the query apparatus, not
  // passage content — they must not be echoed either.
  const metaPool = [
    zooPoolGroup('restart5-3p-meta-target', '本组题目主题相关性较弱，供参考。'),
    zooPoolGroup('restart5-3p-meta-df-1', '该主题相关材料较多，注意甄别。'),
    zooPoolGroup('restart5-3p-meta-df-2', '与考试主题相关的常见词汇整理。'),
  ]
  const metaHits = rankByKeywords(metaPool, '找主题相关的题')
  const metaTarget = metaHits[0]
  assert(
    '#3\' meta-word fixture surfaces weak hits (visibility unchanged)',
    metaHits.length > 0 && metaTarget?.weak === true,
    JSON.stringify(metaHits.map((h) => [h.group.id, h.weak])),
  )
  assertEqual(
    'meta-word-only weak match degrades to the bare honest "可能相关" (never "可能相关：主题/相关")',
    metaTarget?.reason,
    '可能相关',
  )
}

// ------------------------------------------------------------------------
console.log('\n-- BUB-502: server lexical search first, local ranking as the fallback --')
{
  const { serverHitReason } = await import(path.join(root, 'app/src/concierge/conciergeSearch.ts'))
  const { relaxedHintLine, unsupportedHintLine } = await import(path.join(root, 'app/src/concierge/serverHints.ts'))
  const pool = sampleQuestionGroups
  const [first, second] = pool
  const parsed = { family: 'reading', genre: null, year: 2019, sectionLetters: [], unsupported: null, text: '人工智能' }
  const response = {
    version: 'group-lexical-v1', parsed, relaxed: ['year'],
    hits: [
      { groupId: second.id, matchedFields: ['english'], matchedSegments: ['microplastic'] },
      { groupId: 'group:not-loaded:reading-a', matchedFields: ['profile'], matchedSegments: ['人工智能'] },
      { groupId: first.id, matchedFields: ['phrases', 'english'], matchedSegments: ['人工智能'] },
    ],
  }
  const asked = []
  const out = await runConciergeSearch({ intent: '2019年人工智能的阅读', questionGroups: pool, serverSearch: async (q) => { asked.push(q); return response } })
  assertEqual('server hits keep server order; ids the page has not loaded are skipped', JSON.stringify(out.hits.map((h) => h.group.id)), JSON.stringify([second.id, first.id]))
  assertEqual('server outcome source', out.source, 'server')
  assertEqual('english-only match reads 原文出现', out.hits[0].reason, '原文出现 microplastic')
  assertEqual('single-group query fully matched → no reason line (no repeating the query)', out.hits[1].reason, '')
  assert('reason never says 搜法', !out.hits.some((h) => /搜法/.test(h.reason)))
  assertEqual('condition-only hit has no reason line', serverHitReason({ groupId: 'x', matchedFields: [], matchedSegments: [] }, parsed), '')
  const twoParts = { ...parsed, text: '塑料 海洋' }
  assertEqual('several word groups, only some matched → 讲到 the matched ones', serverHitReason({ groupId: 'x', matchedFields: ['profile'], matchedSegments: ['塑料'] }, twoParts), '讲到：塑料')
  assertEqual('several word groups, all matched → no reason line', serverHitReason({ groupId: 'x', matchedFields: ['profile', 'english'], matchedSegments: ['塑料', '海洋'] }, twoParts), '')
  assertEqual('relaxed hint names the dropped condition', relaxedHintLine(out.hints), '没有 2019 年的，下面是其他年份的')
  assertEqual('no listening hint without 听力', unsupportedHintLine(out.hints), '')
  assertEqual('relaxed 题型', relaxedHintLine({ relaxed: ['family'], parsed: { ...parsed, family: 'seven-choices' }, truncated: false }), '没有七选五的，下面是其他题型的')
  assertEqual('relaxed 篇位', relaxedHintLine({ relaxed: ['section'], parsed: { ...parsed, sectionLetters: ['C'] }, truncated: false }), '没有 C 篇的，下面是其他篇位的')
  assertEqual('relaxed 体裁', relaxedHintLine({ relaxed: ['genre'], parsed: { ...parsed, genre: '说明' }, truncated: false }), '没有说明文的，下面是其他体裁的')
  assert('listening hint points to the 题型 filter', /题型：听力/.test(unsupportedHintLine({ relaxed: [], parsed: { ...parsed, unsupported: 'listening' } })))

  const warming = await runConciergeSearch({ intent: '生态环境', questionGroups: pool, serverSearch: async () => null })
  assertEqual('server unavailable (warming / offline) → local ranking', warming.source, 'fallback')
  const empty = await runConciergeSearch({ intent: '生态环境', questionGroups: pool, serverSearch: async () => ({ ...response, relaxed: [], hits: [] }) })
  assertEqual('server finds nothing → local ranking (titles, source names)', empty.source, 'fallback')
  // BUB-800：服务器一个字都没对上、只有意思相近的时，本地有准的以本地为准；本地没有准的就用服务器的。
  const near = { ...response, relaxed: [], parsed: { ...parsed, family: null, year: null, text: '生态环境' }, hits: [{ groupId: second.id, matchedFields: [], matchedSegments: [] }] }
  const titled = [{ ...first, passageTitle: '长城守护人' }, ...pool.slice(1)]
  const titledLocal = await runConciergeSearch({ intent: '长城守护人', questionGroups: titled })
  assertEqual('the fixture query has an exact local hit', titledLocal.fallbackReason, 'local-direct-match')
  const nearLocal = await runConciergeSearch({ intent: '长城守护人', questionGroups: titled, serverSearch: async () => ({ ...near, parsed: { ...near.parsed, text: '长城守护人' } }) })
  assertEqual('meaning-only server hits give way to an exact local hit', `${nearLocal.source}:${nearLocal.hits[0]?.group.id}`, `fallback:${first.id}`)
  const nearServer = await runConciergeSearch({ intent: '甲乙丙丁', questionGroups: pool, serverSearch: async () => near })
  assertEqual('meaning-only server hits show when nothing local matches', nearServer.source, 'server')
  const cloze = pool.find((group) => group.groupType === 'cloze')
  const typed = { ...near, parsed: { ...near.parsed, family: 'cloze', text: '甲乙丙丁' }, hits: [{ groupId: cloze.id, matchedFields: [], matchedSegments: [] }] }
  const typedQuery = await runConciergeSearch({ intent: '甲乙丙丁完形填空', questionGroups: pool, serverSearch: async () => typed })
  assertEqual('the 题型 word alone is not an exact local hit', typedQuery.source, 'server')
  const conditionOnly = await runConciergeSearch({ intent: '长城守护人', questionGroups: titled, serverSearch: async () => ({ ...near, parsed: { ...near.parsed, text: '' } }) })
  assertEqual('condition-only server lists (no query words) are not meaning-only', conditionOnly.source, 'server')
  // 点名某套卷 / 考试 / 地方的查询不问服务器（BUB-502 验收 A）。
  const { isPaperLookupQuery } = await import(path.join(root, 'app/src/concierge/conciergeSearch.ts'))
  const papers = [
    { ...first, paperName: '青岛市2026年高三年级第一次适应性检测英语试题', source: '青岛市', region: '山东', summary: '海洋塑料污染' },
    { ...second, paperName: '衡水中学2025届高三期中考试', source: '衡水中学', region: '河北', summary: '人工智能和教育' },
  ]
  for (const q of ['青岛一模', '杭州二模', '衡水中学', '济南三模 语法填空', '新高考I卷', '高三上学期期中', '山东', '2025 全国甲卷 阅读']) {
    assert(`paper lookup: ${q}`, isPaperLookupQuery(q, papers))
  }
  for (const q of ['塑料污染', '人工智能对教育的影响', '关于失败与坚持的文章', 'microplastic', '2019年人工智能的阅读', '提高听力的方法',
    '高考压力', '高考志愿填报', '问卷调查', '模拟联合国', '全国各地的美食', '诊断疾病的新技术', '市场调研', '设计调查问卷']) {
    assert(`content query goes to the server: ${q}`, !isPaperLookupQuery(q, papers))
  }

  // 非 200 的响应正文要收掉（冷启动 503 warming），不让请求挂着。
  const { fetchGroupSearch } = await import(path.join(root, 'app/src/services/groupSearch.ts'))
  const realFetch = globalThis.fetch
  let cancelled = 0
  globalThis.fetch = async () => ({ ok: false, status: 503, body: { cancel: async () => { cancelled += 1 } }, json: async () => ({}) })
  try {
    assertEqual('503 warming → null', await fetchGroupSearch('塑料'), null)
    assertEqual('503 body is cancelled', cancelled, 1)
  } finally {
    globalThis.fetch = realFetch
  }

  const regionAsked = []
  const region = await runConciergeSearch({ intent: '2024 九省联考 阅读', questionGroups: pool, serverSearch: async (q) => { regionAsked.push(q); return response } })
  assertEqual('a region query stays local (the server index has no regions)', `${region.source}:${regionAsked.length}`, 'fallback:0')
}

console.log(`\nRestart cut ① local-search-intent verify: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
