// Walk findings → one machine-readable repair list (2026-12-10, Owner: 导完自动走查，问题自动接返修).
// Every finding of the online walk-through gets its root cause (合格标准文档「补充标准」的 1–8 类)
// and a route:
//   repair       卷内容问题：返修命令改这张卷，再软发布，复查这一条
//   source-check 返修线程对着原卷改：自动返修改不了，一直留在报告里；原卷也看不清或要取舍的才列给 Owner
//   answer       改答案：只有 Owner 准许的类别才自动改，其余问 Owner
//   code-ticket  全站代码问题：每条规则开一张单、单独修，不卡这张卷
//   owner        判断不了或页面打不开：交 Owner
// Pure functions, no I/O.

export const WALK_FINDINGS_VERSION = 'walk-findings-v1'

// The parts of one walk (BUB-627, 2026-12-23: a listening step that threw left only a candidate row
// and the paper still read as clean). Every part must say ran / failed / not_needed / absent. One that
// failed, or that nobody reported, means the walk proves nothing about it, so the paper is not clean.
// absent: the paper does not have that thing yet (new PDFs, lecture); not a failure, but the
// conclusion names it as not checked.
export const WALK_PARTS = [
  ['page-desktop', '网页', ['网页']],
  ['page-mobile', '手机', ['手机']],
  ['lecture-desktop', '解析栏（电脑）', ['讲评栏']],
  ['lecture-mobile', '解析栏（手机）', ['手机讲评栏']],
  ['pdf', '四款 PDF', ['largeComplete', 'largeNoListening', 'economy8', 'answerOnly', 'PDF']],
  ['block-pdf', '新三款 PDF', ['新三款 PDF']],
  ['answers', '答案', ['答案']],
  ['listening', '听力', ['听力']],
  ['look', 'Agent 看截图', ['截图']],
]
const PART_LABEL = new Map(WALK_PARTS.map(([part, label]) => [part, label]))
const PART_OF_SOURCE = new Map(WALK_PARTS.flatMap(([part,, sources]) => sources.map(source => [source, part])))
const PART_STATUS_ZH = { ran: '跑成', failed: '没跑成', not_needed: '本卷不需要', absent: '还没有，没查' }

function completeParts(parts) {
  const given = new Map((parts || []).map(entry => [entry.part, entry]))
  return WALK_PARTS.map(([part]) => {
    const entry = given.get(part)
    if (!entry || !Object.hasOwn(PART_STATUS_ZH, entry.status)) return { part, status: 'failed', reason: '没有这一部分的记录' }
    return { part, status: entry.status, ...(entry.reason ? { reason: String(entry.reason).slice(0, 200) } : {}), ...(entry.unchecked ? { unchecked: String(entry.unchecked).slice(0, 200) } : {}) }
  })
}

export function walkPartsNotRun(report) {
  return completeParts(report?.parts).filter(({ status }) => status === 'failed')
}

/** What is still missing once every script part ran: the Agent's look at the screenshots, nothing else. */
export function onlyLookMissing(report) {
  const notRun = walkPartsNotRun(report)
  return notRun.length === 1 && notRun[0].part === 'look'
}

export function walkPartsText(parts) {
  return parts.map(({ part, reason }) => `${PART_LABEL.get(part)}${reason ? `（${reason}）` : ''}`).join('、')
}

/**
 * The revision the opened page really showed, read from its own review receipt, never from the
 * command line (BUB-627, 2026-12-23: the report used to repeat --revision without checking it).
 * When it is not the expected one, no part says anything about the expected paper.
 */
export function openedRevision({ open, expected = null, parts }) {
  const revisionId = open?.productReview?.detail?.published?.revisionId || open?.reviewRevision || null
  if (!expected || revisionId === expected) return { revisionId, parts }
  const reason = revisionId ? `页面打开的是 ${revisionId}，不是要走查的 ${expected}` : `页面没有说明打开的是哪一版，要走查的是 ${expected}`
  return { revisionId, parts: WALK_PARTS.map(([part]) => ({ part, status: 'failed', reason })) }
}

/** A paper with listening questions or a recording; the others have no 大字完整版 either. */
export const paperHasListening = ({ audio, asset }) => Boolean(audio?.url) || Object.entries(asset?.content?.groups || {})
  .some(([id, group]) => /listening/iu.test(id) || /listening/iu.test(String(group?.groupType ?? '')))

/** What the listening part can do for this paper: null means check the segments. */
export function listeningWalkPart({ audio, asset, skipped = false }) {
  if (!paperHasListening({ audio, asset })) return { part: 'listening', status: 'not_needed', reason: '本卷没有听力' }
  if (skipped) return { part: 'listening', status: 'failed', reason: '运行时加了 --no-listening' }
  if (!audio?.url) return { part: 'listening', status: 'failed', reason: '本卷有听力题，没取到录音' }
  if (!audio.segments?.length) return { part: 'listening', status: 'failed', reason: '本卷有听力，没取到分段' }
  return null
}

// [rule id prefix, root cause, route]; the first matching prefix wins, so specific ids come first.
const ROUTES = [
  ['W0.page-not-loaded', 5, 'owner'],
  ['W0.http-error', 5, 'owner'],
  ['W0.console-error', 5, 'code-ticket'],
  ['W4.', 1, 'repair'], // option end punctuation differs inside one question
  ['W8.', 2, 'repair'], // paragraph not split
  ['W12.', 2, 'repair'], // passage title typeset as body text
  ['WS', 1, 'source-check'], // a word cut by a space, a full stop for a comma: only the source page tells
  ['W', 5, 'code-ticket'], // page geometry: option columns, mobile chrome, rhythm
  ['T5.', 6, 'code-ticket'], // answer-only section headings
  // The option letter is drawn by the renderer apart from the option text (data has no label in
  // the text), so 「A.Trendy」 is the renderer's spacing (2026-12-10 太原二模, 2020 浙江 1 月卷).
  ['T3.option-label-spacing', 5, 'code-ticket'],
  ['T', 1, 'repair'], // golden text: quotes, dashes, spacing, glosses
  ['G', 1, 'repair'],
  ['S1.', 2, 'repair'],
  ['S2.', 2, 'repair'], // same-page hard line wrap split into paragraphs (BUB-536)
  ['S', 1, 'repair'],
  ['A1.', 1, 'answer'],
  ['O1.', 1, 'repair'], // a line overwritten by its neighbour: put back from the page's own reading
  ['O2.', 1, 'source-check'], // two lines changed places
  // Text of another part run on to a script or a sample essay (BUB-673). X0 is not here: the check did not run.
  ['X1.foreign-text', 1, 'source-check'],
  ['X2.', 1, 'source-check'],
  ['X3.', 1, 'source-check'],
  ['X4.', 1, 'source-check'],
  ['X5.', 1, 'source-check'], // the recording tells who speaks
  ['X6.', 1, 'source-check'],
  ['X7.', 1, 'source-check'],
  ['X8.', 1, 'repair'], // a space inside p.m., an address or an ellipsis
  ['X9.', 1, 'source-check'],
  ['E', 1, 'source-check'], // sample essays against the source (BUB-689)
  ['M1.', 1, 'source-check'], // a line under words no question asks about: a web link left in the passage
  ['M2.', 1, 'source-check'], // words the page prints bold, not bold here (BUB-787)
  ['M3.', 1, 'source-check'], // words a question asks about, with no line under them
  ['M4.', 1, 'source-check'], // a bold the page does not print
  ['LA', 1, 'source-check'], // listening translation and explanation (BUB-682): rewritten through lecture-redo
  ['F1.', 6, 'code-ticket'], // a character the paper fonts cannot draw
  // Lecture rail (BUB-627). Not shown or not clickable belongs to this paper until someone says
  // otherwise. A missing mark is the page's quote matching: the known causes were fixed in BUB-633, so
  // one seen now is new and needs its own ticket. A quote the paper does not have at all is D7 and
  // this paper's own.
  ['D4.', 5, 'code-ticket'],
  ['D5.', 5, 'code-ticket'],
  ['D', 5, 'owner'],
  // What the Agent saw on the screenshots: V1 this paper, V2 the same on every paper.
  ['V2.look-site', 5, 'code-ticket'],
  ['V1.look-paper', 8, 'source-check'],
  ['V', 8, 'owner'],
  ['P20.', 5, 'owner'], // the new three PDFs of this paper: disable that pack or build it again
  ['P6.', 2, 'repair'], // date split across a table cell: source structure
  ['P', 5, 'code-ticket'], // PDF pagination and layout
  ['L1.', 3, 'repair'], // listening clip head: re-cut
  ['L2.', 3, 'repair'],
  ['L3.', 3, 'repair'], // tail clipped or last words missing: re-cut or transcript
]

export function routeOf(ruleId) {
  const id = String(ruleId || '')
  const hit = ROUTES.find(([prefix]) => id.startsWith(prefix))
  return hit ? { rootCause: hit[1], route: hit[2] } : { rootCause: 8, route: 'owner' }
}

// A space between a blank's number and the mark after it (「an 46 . It」, 「36 .」).
// - In PDF text it is an extraction artifact: pdftotext reads the blank's underline after the
//   number as a space, while the page shows the mark right after the line (太原二模 p8, 2026-12-10).
//   The web text reads the same Canonical data, so a real space is still caught there.
// - In web text it is the data: the Canonical inline after the blank starts with 「 .」
//   (2020 浙江 1 月卷 46/52). Standard §6 forbids a renderer adding or hiding text spaces, so it is
//   an ordinary T3 repair of the paper, not a code ticket.
const PDF_SOURCES = new Set(['largeComplete', 'largeNoListening', 'economy8', 'answerOnly'])
export function blankNumberSpacedExcerpt(excerpt) {
  // The rule's own idea of a closing mark, 「45 !”」 included. A mark the excerpt starts with (「 . 49 , 」) lost
  // the word before it to the cut; it has a finding of its own.
  const spaced = [...String(excerpt ?? '').trimStart().replace(/^[.,;!?]\s/u, '').matchAll(/(\S*) +[.,;!?](?=\s|$|[”’)])/gu)]
  return spaced.length > 0 && spaced.every((match) => /^\d{1,3}$/u.test(match[1]))
}
function pdfBlankNumberSpacing(row) {
  return row.ruleId === 'T3.space-before-punctuation' && PDF_SOURCES.has(row.source) && blankNumberSpacedExcerpt(row.excerpt)
}

// The page asks whether the single-blank bank is open (useGrammarBankOpen); while it is closed the server
// answers 404 by design, on every paper with a grammar-fill lecture. Any other status is still a failure.
const CLOSED_FEATURE_PROBE = /^404 \S+\/api\/grammar-single-blank\/facets$/u

// Known false positives, dropped before routing.
// - The 404 of a feature that is switched off (CLOSED_FEATURE_PROBE).
// - An em dash in the answer-only writing sample: the official model essay prints it that way.
function exempt(row) {
  if (row.ruleId === 'T2.em-dash-in-english' && row.source === 'answerOnly' && /写作|范文|示例/u.test(String(row.excerpt ?? ''))) return true
  return CLOSED_FEATURE_PROBE.test(row.ruleId === 'W0.http-error' ? String(row.excerpt ?? '') : '')
}

function keyOf(finding) {
  return `${finding.ruleId}|${finding.source}|${String(finding.excerpt ?? '').replace(/\s+/gu, '').slice(0, 80)}`
}

/**
 * @param {{ paperId: string, version?: string, revisionId?: string, rows: { ruleId: string, level: string, source: string, excerpt?: string, detail?: object }[],
 *           siteRules?: { ruleId: string, products?: string[] }[], parts?: { part: string, status: 'ran'|'failed'|'not_needed'|'absent', reason?: string }[], approvedAnswerRules?: string[] }} input
 *   approvedAnswerRules: answer rules the Owner allowed to fix without asking (e.g. 'A1.grammar-answer-capitalized-mid-sentence').
 *   siteRules: the registered site-wide layout rules (scripts/import-pipeline/paper-qa-code-issues.json);
 *   an entry taken out there counts against the paper again.
 */
export function buildWalkFindings({ paperId, version = null, revisionId = null, rows, parts, approvedAnswerRules = [], siteRules = [] }) {
  const approved = new Set(approvedAnswerRules)
  const registered = ({ ruleId, source }) => siteRules.some((entry) => entry.ruleId === ruleId && (!entry.products || entry.products.includes(source)))
  const byKey = new Map()
  for (const row of rows || []) {
    if (!row?.ruleId || !['fail', 'candidate'].includes(row.level) || exempt(row)) continue
    if (pdfBlankNumberSpacing(row)) continue
    const { rootCause, route } = routeOf(row.ruleId)
    const finding = {
      ruleId: row.ruleId, level: row.level, source: row.source, excerpt: row.excerpt ?? null,
      rootCause,
      // Content candidates (listening cut, paragraph split) go to repair too: the repair command
      // checks them against the audio or source and skips what it cannot confirm, and only those
      // skipped ones reach the Owner (Owner 2026-12-10: 内容问题派给返修). Answers stay gated.
      route: route === 'answer' ? (approved.has(row.ruleId) && row.level === 'fail' ? 'repair' : 'owner') : route,
      ...(row.detail ? { detail: row.detail } : {}),
    }
    // One column for what the whole site has to fix, one for this paper. A PDF layout rule nobody
    // registered as site-wide stays with the paper even though code draws it.
    finding.siteWide = finding.route === 'code-ticket' && (!row.ruleId.startsWith('P') || registered(row))
    const key = keyOf(finding)
    if (!byKey.has(key)) byKey.set(key, { key, ...finding })
  }
  const findings = [...byKey.values()].sort((a, b) =>
    (a.level === b.level ? 0 : a.level === 'fail' ? -1 : 1) || a.rootCause - b.rootCause || a.ruleId.localeCompare(b.ruleId))
  const count = (filter) => findings.filter(filter).length
  const allParts = completeParts(parts)
  const notRun = allParts.filter(({ status }) => status === 'failed').length
  return {
    schemaVersion: WALK_FINDINGS_VERSION, paperId, version, revisionId, parts: allParts,
    counts: {
      fail: count((f) => f.level === 'fail'),
      candidate: count((f) => f.level === 'candidate'),
      repair: count((f) => f.route === 'repair'),
      sourceCheck: count((f) => f.route === 'source-check'),
      owner: count((f) => f.route === 'owner'),
      codeTicket: count((f) => f.route === 'code-ticket'),
      notRun,
    },
    // The two numbers D8 agent hard publish checks (both must be 0).
    // blockers: fails this paper itself must fix (site-wide code tickets are tracked once, not per paper),
    // plus every part of the walk that did not run.
    // layoutFailures: PDF layout fails; Owner rule 2026-12-08: a paper with a layout failure is not promoted.
    blockers: count((f) => f.level === 'fail' && f.route !== 'code-ticket') + notRun,
    layoutFailures: count((f) => f.level === 'fail' && f.ruleId.startsWith('P')),
    // How many of those are registered site-wide rules. For display: they still block promotion.
    siteLayoutFailures: count((f) => f.level === 'fail' && f.ruleId.startsWith('P') && f.siteWide),
    // This paper's own verdict (BUB-627, 2026-12-23): site-wide problems are listed, not held against it.
    clean: notRun === 0 && !findings.some((f) => f.level === 'fail' && !f.siteWide),
    findings,
  }
}

/**
 * The compact report D8 agent hard publish takes as walkReport (server limit 16 KB):
 * bound to paper + revision, the two gate numbers, and one line per rule.
 */
export function hardPublishWalkReport(report) {
  const rules = new Map()
  for (const f of report.findings) {
    const k = `${f.ruleId}|${f.level}|${f.route}`
    const row = rules.get(k) || { ruleId: f.ruleId, level: f.level, route: f.route, n: 0 }
    row.n += 1
    rules.set(k, row)
  }
  return {
    schemaVersion: WALK_FINDINGS_VERSION, paperId: report.paperId, revisionId: report.revisionId, version: report.version,
    parts: completeParts(report.parts),
    blockers: report.blockers, layoutFailures: report.layoutFailures, siteLayoutFailures: report.siteLayoutFailures, counts: report.counts,
    rules: [...rules.values()].slice(0, 120),
  }
}

const ROUTE_ZH = { repair: '返修', 'source-check': '返修线程对原卷改', owner: '交 Owner', 'code-ticket': '全站代码单', answer: '改答案' }
const LEVEL_ZH = { fail: '不合格', candidate: '候选' }

/** The one-sentence verdict, the same in summary.md and in what fast-import prints. */
export function walkConclusion(report) {
  const { counts } = report
  const repairs = `返修 ${counts.repair} 条，${counts.sourceCheck ? `对原卷改 ${counts.sourceCheck} 条，` : ''}`
  const notRun = walkPartsNotRun(report)
  const absent = completeParts(report.parts).filter(({ status }) => status === 'absent')
  const partly = [...new Set(completeParts(report.parts).filter(({ unchecked }) => unchecked).map(({ unchecked }) => unchecked))]
  const unchecked = (absent.length ? `没有查：${walkPartsText(absent)}。` : '') + (partly.length ? `部分没有查：${partly.join('；')}。` : '')
  const site = report.siteLayoutFailures ? `另有全站排版问题 ${report.siteLayoutFailures} 条，Agent 不能转正，由 Owner 决定。` : ''
  if (notRun.length) return `没查完，不算通过。没跑成：${walkPartsText(notRun)}。已查到：${repairs}交 Owner ${counts.owner} 条，全站代码单 ${counts.codeTicket} 条。${unchecked}`
  if (report.clean) return `单卷合格：这张卷自身没有不合格项（全站代码问题 ${counts.codeTicket} 条另行修）。${site}${unchecked}`
  return `不合格（挡发布 ${report.blockers} 条，本卷排版失败 ${report.layoutFailures - (report.siteLayoutFailures ?? 0)} 条）。${repairs}交 Owner ${counts.owner} 条，全站代码单 ${counts.codeTicket} 条。${site}${unchecked}`
}

function findingTable(findings) {
  const groups = new Map()
  for (const f of findings) {
    const k = `${f.ruleId}|${f.level}|${f.route}`
    groups.set(k, [...(groups.get(k) || []), f])
  }
  if (!groups.size) return ['没有。']
  return ['| 规则 | 级别 | 去向 | 根因 | 处数 | 出处 | 例子 |', '|---|---|---|---|---|---|---|', ...[...groups.values()].map((list) => {
    const f = list[0]
    const examples = list.slice(0, 2).map((x) => String(x.excerpt ?? '').replace(/\|/gu, '/').replace(/\n/gu, ' ').slice(0, 60)).join('；')
    return `| ${f.ruleId} | ${LEVEL_ZH[f.level]} | ${ROUTE_ZH[f.route]} | ${f.rootCause} | ${list.length} | ${[...new Set(list.map((x) => x.source))].join('、')} | ${examples} |`
  })]
}

export function walkFindingsMarkdown(report) {
  return [`# ${report.paperId} 走查${report.version ? `（${report.version}）` : ''}`, '', `结论：${walkConclusion(report)}`, '',
    '| 部分 | 结果 | 说明 |', '|---|---|---|', ...completeParts(report.parts).map(({ part, status, reason }) =>
      `| ${PART_LABEL.get(part)} | ${PART_STATUS_ZH[status]} | ${String(reason ?? '').replace(/\|/gu, '/').replace(/\n/gu, ' ')} |`), '',
    '## 这张卷的问题', '', ...findingTable(report.findings.filter((f) => !f.siteWide)), '',
    '## 全站的问题（另行修，不影响单卷结论）', '', ...findingTable(report.findings.filter((f) => f.siteWide)), ''].join('\n')
}

/**
 * After a repair round: which of the earlier repair items are gone, which are still there, and which
 * paper-owned fails are new (a repair that broke something). Code tickets are site-wide and left out.
 * An item is fixed only if the part that found it ran again: a part that failed cannot show it is gone.
 */
export function compareWalkRounds(before, after) {
  const owned = (report) => report.findings.filter((f) => f.level === 'fail' && f.route !== 'code-ticket')
  const afterKeys = new Set(after.findings.map((f) => f.key))
  const beforeKeys = new Set(before.findings.map((f) => f.key))
  const targeted = before.findings.filter((f) => f.route === 'repair')
  const unread = new Set(walkPartsNotRun(after).map(({ part }) => part))
  const gone = (f) => !afterKeys.has(f.key) && !unread.has(PART_OF_SOURCE.get(f.source))
  return {
    fixed: targeted.filter(gone).map((f) => f.key),
    remaining: targeted.filter((f) => !gone(f)).map((f) => f.key),
    regressions: owned(after).filter((f) => !beforeKeys.has(f.key)).map((f) => f.key),
  }
}
