// Walk findings → one machine-readable repair list (2026-12-10, Owner: 导完自动走查，问题自动接返修).
// Every finding of the online walk-through gets its root cause (合格标准文档「补充标准」的 1–8 类)
// and a route:
//   repair       卷内容问题：返修命令改这张卷，再软发布，复查这一条
//   answer       改答案：只有 Owner 准许的类别才自动改，其余问 Owner
//   code-ticket  全站代码问题：每条规则开一张单、单独修，不卡这张卷
//   owner        判断不了或页面打不开：交 Owner
// Pure functions, no I/O.

export const WALK_FINDINGS_VERSION = 'walk-findings-v1'

// [rule id prefix, root cause, route]; the first matching prefix wins, so specific ids come first.
const ROUTES = [
  ['W0.page-not-loaded', 5, 'owner'],
  ['W0.http-error', 5, 'owner'],
  ['W0.console-error', 5, 'code-ticket'],
  ['W4.', 1, 'repair'], // option end punctuation differs inside one question
  ['W8.', 2, 'repair'], // paragraph not split
  ['W12.', 2, 'repair'], // passage title typeset as body text
  ['W', 5, 'code-ticket'], // page geometry: option columns, mobile chrome, rhythm
  ['T5.', 6, 'code-ticket'], // answer-only section headings
  // The option letter is drawn by the renderer apart from the option text (data has no label in
  // the text), so 「A.Trendy」 is the renderer's spacing (2026-12-10 太原二模, 2020 浙江 1 月卷).
  ['T3.option-label-spacing', 5, 'code-ticket'],
  ['T', 1, 'repair'], // golden text: quotes, dashes, spacing, glosses
  ['G', 1, 'repair'],
  ['S1.', 2, 'repair'],
  ['S', 1, 'repair'],
  ['A1.', 1, 'answer'],
  ['P6.', 2, 'repair'], // date split across a table cell: source structure
  ['P', 5, 'code-ticket'], // PDF pagination and layout
  // Member reports (lib-member-reports.mjs memberReportRows), merged in before each repair round.
  ['M1.member-answer', 1, 'answer'],
  ['M1.member-layout', 8, 'owner'], // renderer or paper: a person decides
  ['M1.member-audio', 3, 'repair'],
  ['M1.member-', 1, 'repair'], // text, analysis
  ['D1.', 7, 'repair'], // group card gist left as its slot key: rerun the keyword/gist step
  ['L1.', 3, 'repair'], // listening clip head: re-cut
  ['L2.', 3, 'repair'],
  ['L3.', 3, 'repair'], // tail clipped or last words missing: re-cut or transcript
]

export function routeOf(ruleId) {
  const id = String(ruleId || '')
  const hit = ROUTES.find(([prefix]) => id.startsWith(prefix))
  return hit ? { rootCause: hit[1], route: hit[2] } : { rootCause: 8, route: 'owner' }
}

// 「an 46 . It」: the space sits between a blank's number and the mark. The source has no such
// space (repair thread 2026-12-10, 2020 浙江 1 月卷), so the blank renderer adds it: a code ticket.
// Only when every spaced mark in the excerpt follows a number, so a real one beside it still counts.
function blankNumberSpacing(row) {
  if (row.ruleId !== 'T3.space-before-punctuation') return false
  const spaced = [...String(row.excerpt ?? '').matchAll(/(\S*) +[.,;!?](?=\s|$|[”’)])/gu)]
  return spaced.length > 0 && spaced.every((match) => /^\d{1,3}$/u.test(match[1]))
}

// Known false positives, dropped before routing.
// - An em dash in the answer-only writing sample: the official model essay prints it that way.
function exempt(row) {
  if (row.ruleId === 'T2.em-dash-in-english' && row.source === 'answerOnly' && /写作|范文|示例/u.test(String(row.excerpt ?? ''))) return true
  return false
}

function keyOf(finding) {
  return `${finding.ruleId}|${finding.source}|${String(finding.excerpt ?? '').replace(/\s+/gu, '').slice(0, 80)}`
}

/**
 * @param {{ paperId: string, version?: string, revisionId?: string, rows: { ruleId: string, level: string, source: string, excerpt?: string, detail?: object }[],
 *           approvedAnswerRules?: string[] }} input
 *   approvedAnswerRules: answer rules the Owner allowed to fix without asking (e.g. 'A1.grammar-answer-capitalized-mid-sentence').
 */
export function buildWalkFindings({ paperId, version = null, revisionId = null, rows, approvedAnswerRules = [], notes = [] }) {
  const approved = new Set(approvedAnswerRules)
  const byKey = new Map()
  for (const row of rows || []) {
    if (!row?.ruleId || !['fail', 'candidate'].includes(row.level) || exempt(row)) continue
    const { rootCause, route } = blankNumberSpacing(row) ? { rootCause: 5, route: 'code-ticket' } : routeOf(row.ruleId)
    const finding = {
      ruleId: row.ruleId, level: row.level, source: row.source, excerpt: row.excerpt ?? null,
      rootCause,
      // Content candidates (listening cut, paragraph split) go to repair too: the repair command
      // checks them against the audio or source and skips what it cannot confirm, and only those
      // skipped ones reach the Owner (Owner 2026-12-10: 内容问题派给返修). Answers stay gated.
      route: route === 'answer' ? (approved.has(row.ruleId) && row.level === 'fail' ? 'repair' : 'owner') : route,
      ...(row.detail ? { detail: row.detail } : {}),
    }
    const key = keyOf(finding)
    if (!byKey.has(key)) byKey.set(key, { key, ...finding })
  }
  const findings = [...byKey.values()].sort((a, b) =>
    (a.level === b.level ? 0 : a.level === 'fail' ? -1 : 1) || a.rootCause - b.rootCause || a.ruleId.localeCompare(b.ruleId))
  const count = (filter) => findings.filter(filter).length
  return {
    schemaVersion: WALK_FINDINGS_VERSION, paperId, version, revisionId,
    counts: {
      fail: count((f) => f.level === 'fail'),
      candidate: count((f) => f.level === 'candidate'),
      repair: count((f) => f.route === 'repair'),
      owner: count((f) => f.route === 'owner'),
      codeTicket: count((f) => f.route === 'code-ticket'),
    },
    // The two numbers D8 agent hard publish checks (both must be 0).
    // blockers: fails this paper itself must fix (site-wide code tickets are tracked once, not per paper).
    // layoutFailures: PDF layout fails; Owner rule 2026-12-08: a paper with a layout failure is not promoted.
    blockers: count((f) => f.level === 'fail' && f.route !== 'code-ticket'),
    layoutFailures: count((f) => f.level === 'fail' && f.ruleId.startsWith('P')),
    clean: !findings.some((f) => f.level === 'fail' && (f.route !== 'code-ticket' || f.ruleId.startsWith('P'))),
    // Checks that could not run (e.g. no base dictionary): said in the summary, never silent.
    notes,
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
    blockers: report.blockers, layoutFailures: report.layoutFailures, counts: report.counts,
    rules: [...rules.values()].slice(0, 120),
  }
}

const ROUTE_ZH = { repair: '返修', owner: '交 Owner', 'code-ticket': '全站代码单', answer: '改答案' }
const LEVEL_ZH = { fail: '不合格', candidate: '候选' }

export function walkFindingsMarkdown(report) {
  const { counts } = report
  const head = report.clean
    ? `结论：这张卷自身没有不合格项（全站代码问题 ${counts.codeTicket} 条另行修）。`
    : `结论：不合格（挡发布 ${report.blockers} 条，排版失败 ${report.layoutFailures} 条）。返修 ${counts.repair} 条，交 Owner ${counts.owner} 条，全站代码单 ${counts.codeTicket} 条。`
  const groups = new Map()
  for (const f of report.findings) {
    const k = `${f.ruleId}|${f.level}|${f.route}`
    groups.set(k, [...(groups.get(k) || []), f])
  }
  const rows = [...groups.values()].map((list) => {
    const f = list[0]
    const examples = list.slice(0, 2).map((x) => String(x.excerpt ?? '').replace(/\|/gu, '/').replace(/\n/gu, ' ').slice(0, 60)).join('；')
    return `| ${f.ruleId} | ${LEVEL_ZH[f.level]} | ${ROUTE_ZH[f.route]} | ${f.rootCause} | ${list.length} | ${[...new Set(list.map((x) => x.source))].join('、')} | ${examples} |`
  })
  return [`# ${report.paperId} 走查${report.version ? `（${report.version}）` : ''}`, '', head, '',
    ...(report.notes?.length ? [...report.notes.map((note) => `- ${note}`), ''] : []),
    '| 规则 | 级别 | 去向 | 根因 | 处数 | 出处 | 例子 |', '|---|---|---|---|---|---|---|', ...rows, ''].join('\n')
}

/**
 * After a repair round: which of the earlier repair items are gone, which are still there, and which
 * paper-owned fails are new (a repair that broke something). Code tickets are site-wide and left out.
 */
export function compareWalkRounds(before, after) {
  const owned = (report) => report.findings.filter((f) => f.level === 'fail' && f.route !== 'code-ticket')
  const afterKeys = new Set(after.findings.map((f) => f.key))
  const beforeKeys = new Set(before.findings.map((f) => f.key))
  const targeted = before.findings.filter((f) => f.route === 'repair')
  return {
    fixed: targeted.filter((f) => !afterKeys.has(f.key)).map((f) => f.key),
    remaining: targeted.filter((f) => afterKeys.has(f.key)).map((f) => f.key),
    regressions: owned(after).filter((f) => !beforeKeys.has(f.key)).map((f) => f.key),
  }
}
