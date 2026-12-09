// Import-side paper QA (thread 「完善导题检查拦住排版问题」, 2026-12-08). Runs the rules shared with
// the online walk-through (shared/paper-qa) on the frozen PDF products, so the import catches
// what the walk-through found on soft-published papers: golden-text punctuation, stray question
// numbers, title orphans, split gloss brackets, stem/options page splits, identical products.
//
// Not a cached step: finish and submit both run it on the current products. A `fail` finding
// blocks submit until it is fixed (the next finish no longer reports it) or recorded in
// <fast>/paper-qa-decisions.json as { key, decision: 'source-as-is' | 'code-issue', reason }.
// Candidates are listed for the Agent and never block. Data rules (A1, shared/paper-qa/answerKey.mjs)
// run on the effective materialization and report under product "data".
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { GOLDEN_TEXT_RULES_VERSION, checkGoldenText, checkStrayQuestionNumbers, unbalancedQuotes } from '../../shared/paper-qa/goldenText.mjs'
import { PDF_LAYOUT_RULES_VERSION, checkPdfLayout, parseBboxLayout } from '../../shared/paper-qa/pdfLayout.mjs'
import { ANSWER_KEY_RULES_VERSION, checkGrammarAnswerCase } from '../../shared/paper-qa/answerKey.mjs'

export const PAPER_QA_VERSION = 'import-paper-qa-v1'
export const PAPER_QA_REPORT = 'paper-qa.json'
export const PAPER_QA_DECISIONS = 'paper-qa-decisions.json'
const DECISIONS = new Set(['source-as-is', 'code-issue'])
// Owner 2026-12-08: the lecture (analysis PDF) is not walked; only the paper products are checked.
const SKIPPED_PRODUCTS = new Set(['analysis'])

// One key per issue, shared by every product that shows it: the same text problem in the Screen
// and three question PDFs is one repair (合格标准文档「网页和 PDF 同源」).
function issueKey(finding, text) {
  // The spot itself with a little context, whitespace removed: PDF line breaks and columns
  // differ per product, a wider window would split one issue into several.
  const spot = text && Number.isInteger(finding.index)
    ? text.slice(Math.max(0, finding.index - 6), finding.index + (finding.length || 1) + 6)
    : String(finding.excerpt ?? finding.text ?? '')
  return createHash('sha256').update(`${finding.ruleId}\n${spot.replace(/\s+/gu, '')}`).digest('hex').slice(0, 16)
}

function textFindings(text) {
  const findings = [...unbalancedQuotes(text), ...checkStrayQuestionNumbers(text)]
  let offset = 0
  for (const paragraph of text.split(/(\n\s*\n)/u)) {
    if (/\S/u.test(paragraph)) {
      for (const finding of checkGoldenText(paragraph, { pairQuotes: false })) findings.push({ ...finding, index: finding.index + offset })
    }
    offset += paragraph.length
  }
  return findings
}

export function runPaperQa({ paperDir, products }) {
  const checked = products.filter((product) => !SKIPPED_PRODUCTS.has(product))
  const issues = new Map()
  const md5 = new Map()
  const skipped = []
  for (const product of checked) {
    const pdf = path.join(paperDir, 'products', `${product}.pdf`)
    // Missing or non-PDF products are the freeze/manifest gates' business (and test fixtures use
    // JSON stand-ins); they are listed as skipped, never silently passed.
    const bytes = existsSync(pdf) ? readFileSync(pdf) : null
    if (!bytes || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
      skipped.push(product)
      continue
    }
    const digest = createHash('md5').update(bytes).digest('hex')
    md5.set(digest, [...(md5.get(digest) || []), product])
    const text = execFileSync('pdftotext', [pdf, '-'], { maxBuffer: 256 * 1024 * 1024 }).toString('utf8')
    const pages = parseBboxLayout(execFileSync('pdftotext', ['-bbox-layout', pdf, '-'], { maxBuffer: 256 * 1024 * 1024 }).toString('utf8'))
    for (const finding of [...textFindings(text), ...checkPdfLayout(pages, { product })]) {
      const key = issueKey(finding, text)
      const issue = issues.get(key) || { key, ruleId: finding.ruleId, level: finding.level, message: finding.message,
        excerpt: finding.excerpt ?? finding.text, products: [] }
      if (!issue.products.some((entry) => entry.product === product && entry.page === finding.page)) {
        issue.products.push({ product, ...(finding.page ? { page: finding.page } : {}) })
      }
      issues.set(key, issue)
    }
  }
  for (const same of md5.values()) {
    if (same.length < 2) continue
    const finding = { ruleId: 'P4.identical-products', level: 'fail', message: `两份产品是同一个文件：${same.join('、')}`, excerpt: same.join(',') }
    const key = issueKey(finding)
    issues.set(key, { key, ...finding, products: same.map((product) => ({ product })) })
  }
  return { schemaVersion: PAPER_QA_VERSION, rules: [GOLDEN_TEXT_RULES_VERSION, PDF_LAYOUT_RULES_VERSION],
    products: checked.filter((product) => !skipped.includes(product)), skipped, issues: [...issues.values()].sort((a, b) => (a.level === b.level ? a.ruleId.localeCompare(b.ruleId) : a.level === 'fail' ? -1 : 1)) }
}

// Data rules on the Candidate's effective materialization (spelling overlay and answer corrections
// applied), reported in the same issue list as product "data". A1: a grammar-fill answer
// capitalized mid-sentence; repair with a lowercase answer correction, or record a decision.
export function dataQaIssues(materialization) {
  const answers = new Map((materialization?.answers || []).map((answer) => [answer.questionId, answer.value]))
  const issues = []
  for (const group of materialization?.groups || []) {
    if (group.family !== 'grammar-fill') continue
    const numberOf = new Map((group.questions || []).filter((question) => question.blankId)
      .map((question) => [question.blankId, question.canonicalNumber]))
    const paragraphs = (group.blocks || []).filter((block) => Array.isArray(block.content))
      .map((block) => block.content.map((item) => item.kind === 'blank_ref' ? ` __${numberOf.get(item.blankId)}__ ` : item.text).join(''))
    const byNumber = new Map((group.questions || []).map((question) => [question.canonicalNumber, answers.get(question.questionId)])
      .filter(([, value]) => typeof value === 'string'))
    // A capitalized prompt word (China, Europe) makes a proper adjective (Chinese, European):
    // the capital is right there, so it is only a candidate with no suggested change.
    const properPrompt = new Set((group.questions || []).filter((question) => /^[\s(（]*\p{Lu}/u.test(question.prompt ?? ''))
      .map((question) => question.canonicalNumber))
    for (const finding of checkGrammarAnswerCase({ paragraphs, answers: byNumber })) {
      const proper = properPrompt.has(finding.questionNo)
      const excerpt = `${finding.context} → ${finding.answer}`
      issues.push({ key: issueKey({ ruleId: finding.ruleId, excerpt: `${finding.questionNo}:${finding.answer}` }),
        ruleId: finding.ruleId, level: proper ? 'candidate' : finding.level,
        message: proper ? `${finding.message}；提示词首字母大写，可能是专有形容词，确认后不改`
          : `${finding.message}${finding.suggested ? `，应为「${finding.suggested}」（用答案更正改写，须 Owner 批准）` : ''}`,
        excerpt, products: [{ product: 'data' }] })
    }
  }
  return issues
}

export function withDataQa(report, materialization) {
  const issues = dataQaIssues(materialization)
  return { ...report, rules: [...report.rules, ANSWER_KEY_RULES_VERSION], issues: [...issues, ...report.issues] }
}

export function readPaperQaDecisions(file) {
  if (!existsSync(file)) return new Map()
  const value = JSON.parse(readFileSync(file, 'utf8'))
  const entries = Array.isArray(value?.decisions) ? value.decisions : null
  if (!entries) throw new Error(`${path.basename(file)} 须为 { "decisions": [...] }`)
  const decisions = new Map()
  for (const entry of entries) {
    if (typeof entry?.key !== 'string' || !DECISIONS.has(entry.decision) || !String(entry.reason ?? '').trim()) {
      throw new Error(`${path.basename(file)} 每条须有 key、decision（source-as-is 或 code-issue）和中文 reason`)
    }
    decisions.set(entry.key, entry)
  }
  return decisions
}

// The failures still open: neither gone from the current products nor decided with a reason.
// A decision names one issue by its key, or a whole rule as "rule:<ruleId>" (e.g. every section
// heading of a product rendered by code that is not yet fixed).
const decided = (issue, decisions) => decisions.has(issue.key) || decisions.has(`rule:${issue.ruleId}`)

export function openPaperQaFailures(report, decisions) {
  return report.issues.filter((issue) => issue.level === 'fail' && !decided(issue, decisions))
}

export function writePaperQaReport(file, report) {
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`)
}

export function summarizePaperQa(report, decisions) {
  const open = openPaperQaFailures(report, decisions)
  const candidates = report.issues.filter((issue) => issue.level === 'candidate')
  const where = (issue) => issue.products.map((entry) => entry.product === 'data' ? '题目数据' : entry.page ? `${entry.product} 第${entry.page}页` : entry.product).join('、')
  // Grouped by rule: the same kind of problem is one batch of repairs (合格标准「同类问题一次批量返修」).
  const grouped = (issues) => {
    const byRule = new Map()
    for (const issue of issues) byRule.set(issue.ruleId, [...(byRule.get(issue.ruleId) || []), issue])
    return [...byRule.entries()].flatMap(([ruleId, list]) => [
      `- ${ruleId} ×${list.length}：${list[0].message}`,
      ...list.slice(0, 3).map((issue) => `    [${issue.key}]「${String(issue.excerpt ?? '').slice(0, 50)}」（${where(issue)}）`),
      ...(list.length > 3 ? [`    …另 ${list.length - 3} 处，见 paper-qa.json`] : []),
    ])
  }
  const decidedCount = report.issues.filter((issue) => issue.level === 'fail').length - open.length
  return { open, candidates, text: [
    `排版自检：须处理 ${open.length} 处，已表态 ${decidedCount} 处，候选 ${candidates.length} 处`
      + (report.skipped?.length ? `；跳过（缺文件或不是 PDF）：${report.skipped.join('、')}` : ''),
    ...grouped(open), ...(candidates.length ? ['候选（不拦送审，请逐条看）：', ...grouped(candidates)] : []),
  ].join('\n') }
}
