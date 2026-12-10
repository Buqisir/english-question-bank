// Import-side paper QA (thread 「完善导题检查拦住排版问题」, 2026-12-08). Runs the rules shared with
// the online walk-through (shared/paper-qa) on the frozen PDF products, so the import catches
// what the walk-through found on soft-published papers: golden-text punctuation, stray question
// numbers, title orphans, split gloss brackets, stem/options page splits, identical products.
//
// Not a cached step: finish and submit both run it on the current products. A `fail` finding
// blocks submit until it is fixed (the next finish no longer reports it) or recorded in
// <fast>/paper-qa-decisions.json as { key, decision: 'source-as-is' | 'code-issue', reason }.
// Candidates are listed for the Agent and never block. Listening edge rules (L1–L3) report under
// product "listening" from the finish-time cache (lib-listening-edge-gate.mjs). Data rules (A1, shared/paper-qa/answerKey.mjs)
// run on the effective materialization and report under product "data".
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { GOLDEN_TEXT_RULES_VERSION, checkGoldenText, checkStrayQuestionNumbers, unbalancedQuotes } from '../../shared/paper-qa/goldenText.mjs'
import { PDF_LAYOUT_RULES_VERSION, checkPdfLayout, parseBboxLayout } from '../../shared/paper-qa/pdfLayout.mjs'
import { ANSWER_KEY_RULES_VERSION, checkGrammarAnswerCase } from '../../shared/paper-qa/answerKey.mjs'
import { WORD_SPLIT_RULES_VERSION, checkWordSplits } from '../../shared/paper-qa/wordSplit.mjs'
import { UNKNOWN_WORD_RULES_VERSION, checkUnknownWords, formIndex } from '../../shared/paper-qa/unknownWords.mjs'
import { openPaperDictionary } from '../../server/paper-dictionary/store.mjs'
import { LISTENING_EDGE_RULES_VERSION } from '../../shared/paper-qa/listeningEdges.mjs'
import { enumerateSpellingTargets } from '../../server/paper-import/spellingReview.mjs'

const DICTIONARY_DIR = path.resolve(import.meta.dirname, '../../server/paper-dictionary/otter-data/entries')
let dictionary
// The site dictionary's headwords and inflected forms (about 10k), the word test for W1 and the common forms for T8.
export function dictionaryWords() {
  if (dictionary) return dictionary
  dictionary = new Set()
  // Without the dictionary W1 would rest on in-paper counts alone and misfire: fail loudly.
  if (!existsSync(DICTIONARY_DIR)) throw new Error(`site dictionary missing: ${DICTIONARY_DIR}`)
  for (const file of readdirSync(DICTIONARY_DIR)) {
    if (!file.endsWith('.json')) continue
    const entry = JSON.parse(readFileSync(path.join(DICTIONARY_DIR, file), 'utf8'))
    if (entry.kind !== 'word') continue
    dictionary.add(String(entry.headword).toLowerCase())
    for (const form of entry.forms || []) dictionary.add(String(form.form).toLowerCase())
  }
  return dictionary
}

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
// W1/W2 over every reviewable text target (error-correction passages excluded). A word is in the
// site dictionary or occurs at least twice in this paper (names, rare words); a fragment such as
// "struc" occurs once and is in neither.
// How many distinct texts of the paper use each word: a word seen in two texts is the paper's own
// word (a name, a term), not a misreading. Duplicate representations of one passage count once.
function paperWordCounts(targets) {
  const counts = new Map()
  for (const text of new Set(targets.map(({ before }) => before))) {
    for (const word of text.toLowerCase().match(/[a-z]+/gu) || []) counts.set(word, (counts.get(word) || 0) + 1)
  }
  return counts
}

// The base dictionary (eqb-dictionary.sqlite, ~1M forms) for T8. Absent → T8 is skipped, never
// run on the 10k site words alone (that flags real words such as "ranger", "users").
const BASE_DICTIONARY = process.env.QUESTION_BANK_PAPER_DICTIONARY_PATH
  || path.resolve(import.meta.dirname, '../../data/paper-dictionary/eqb-dictionary.sqlite')
const REJECTED_FORM_TAGS = ['misspelling', 'error']
// Known limit: a misspelling entry whose tag sits on its sense (Wiktionary "recieve") is stored as
// a lemma row tagged ["lemma"], so it still counts as a word; T8 is a reminder only.
const baseDictionaries = new Map()
export function openBaseDictionary(file = BASE_DICTIONARY) {
  // One read-only handle per file for the whole process (finish and submit each run paper QA).
  if (baseDictionaries.has(file)) return baseDictionaries.get(file)
  const opened = openPaperDictionary(file)
  let base
  if (!opened.available) base = { reason: opened.reason, file }
  else {
    const query = opened.db.prepare('SELECT tags_json FROM forms WHERE form_fold = ?')
    // Any form of the word that is not itself marked a misspelling makes it a word.
    const has = (word) => query.all(word).some(({ tags_json: tags }) => !REJECTED_FORM_TAGS.some((tag) => String(tags).includes(`"${tag}"`)))
    base = { has, file, close: () => { opened.db.close(); baseDictionaries.delete(file) } }
  }
  baseDictionaries.set(file, base)
  return base
}

function unknownWordIssues(materialization, words, base) {
  const targets = enumerateSpellingTargets(materialization)
  const counts = paperWordCounts(targets)
  const isKnown = (word) => words.has(word) || (counts.get(word) || 0) >= 2 || base.has(word)
  const commonForms = formIndex(words)
  const issues = new Map()
  for (const { jsonPointer, before } of targets) {
    for (const finding of checkUnknownWords(before, { isKnown, commonForms })) {
      const key = issueKey({ ruleId: finding.ruleId, excerpt: finding.excerpt })
      if (!issues.has(key)) issues.set(key, { key, ruleId: finding.ruleId, level: finding.level,
        message: `${finding.message}（${jsonPointer}；对照原卷：是识别错字就用 source-flags 的 source_mark 更正，原卷如此就表态 source-as-is）`,
        excerpt: finding.excerpt, products: [{ product: 'data' }] })
    }
  }
  return [...issues.values()]
}

function wordSplitIssues(materialization, words) {
  const targets = enumerateSpellingTargets(materialization)
  const counts = paperWordCounts(targets)
  const isWord = (word) => words.has(word.toLowerCase()) || (counts.get(word.toLowerCase()) || 0) >= 2
  const issues = new Map()
  for (const { jsonPointer, before } of targets) {
    for (const finding of checkWordSplits(before, isWord)) {
      const key = issueKey({ ruleId: finding.ruleId, excerpt: finding.excerpt })
      // Duplicate representations (option text in two places) are one repair.
      if (!issues.has(key)) issues.set(key, { key, ruleId: finding.ruleId, level: finding.level,
        message: `${finding.message}（${jsonPointer}；用 source-flags 的 source_mark 更正）`, excerpt: finding.excerpt, products: [{ product: 'data' }] })
    }
  }
  return [...issues.values()]
}

export function dataQaIssues(materialization, { words = dictionaryWords() } = {}) {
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
  return [...issues, ...wordSplitIssues(materialization, words)]
}

export function withDataQa(report, materialization, { base = openBaseDictionary() } = {}) {
  const issues = dataQaIssues(materialization)
  const rules = [...report.rules, ANSWER_KEY_RULES_VERSION, WORD_SPLIT_RULES_VERSION]
  if (!base.has) {
    return { ...report, rules, issues: [...issues, ...report.issues],
      skippedRules: [...(report.skippedRules || []), `T8 疑似识别错字（底层词典${base.reason === 'missing' ? '不在本机' : '打不开或版本不对'}：${base.file}）`] }
  }
  const unknown = unknownWordIssues(materialization, dictionaryWords(), base)
  return { ...report, rules: [...rules, UNKNOWN_WORD_RULES_VERSION], issues: [...issues, ...unknown, ...report.issues] }
}

// What to do about one listening edge finding, written into the Stop message.
function listeningEdgeRemedy(ruleId) {
  const move = ruleId.startsWith('L1.') ? '把起点往后挪到首词前的安静段（v9 切点规则会自动落在 -50 dB 静音里）'
    : ruleId.startsWith('L2.') ? '把起点往前挪到首词之前的安静段'
      : '把终点往后挪到末词之后的安静段'
  return `处理：${move}。新卷重跑 after-proofread 的听力分段再 finish；已发布旧卷返修用 listening-redo 重切`
    + '（旧卷带提示音残留被拦是预期，听力重切上线后会自动过）。录音里确实没有可切的安静段才表态 source-as-is 并写明原因'
}

// Listening edge rules (L1–L3) on the import's final cuts, read from the finish-time cache
// (lib-listening-edge-gate.mjs). No subject = no reviewed listening = nothing to check.
// A missing, stale or failed result blocks: the gate never passes because the check did not run.
export function withListeningQa(report, subject, result) {
  if (!subject) return report
  const issue = (ruleId, level, message, excerpt, detail = null) => ({
    key: issueKey({ ruleId, excerpt }), ruleId, level, message, excerpt, detail, products: [{ product: 'listening' }] })
  let issues
  if (!result || result.key !== subject.key) {
    issues = [issue('L0.listening-edges-stale', 'fail', '听力切点、录音或原文稿在上次核对后变了（或从未核对）：重跑 finish（仅听力返修则重跑 listening-redo）重新核对开头结尾', 'listening')]
  } else if (result.error) {
    issues = [issue('L0.listening-edges-failed', 'fail', `听力开头结尾核对没跑成（${result.error}）：修好识别环境后重跑 finish`, 'listening')]
  } else {
    issues = result.findings.map((finding) => {
      const numbers = finding.questionNumbers.join('、')
      const where = `第 ${numbers} 题录音（${finding.segmentId}，${finding.startSeconds}–${finding.endSeconds} 秒）`
      return issue(finding.ruleId, finding.level, `${finding.message}。${listeningEdgeRemedy(finding.ruleId)}`,
        `${where}`, finding.detail)
    })
  }
  return { ...report, rules: [...report.rules, LISTENING_EDGE_RULES_VERSION], issues: [...report.issues, ...issues] }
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
// "The check did not run" (L0.*) is never decidable: only a re-run finish clears it.
const decided = (issue, decisions) => !issue.ruleId.startsWith('L0.')
  && (decisions.has(issue.key) || decisions.has(`rule:${issue.ruleId}`))

// Registered site-wide code issues (paper-qa-code-issues.json): reported, never asked of a paper.
const CODE_ISSUES_FILE = path.resolve(import.meta.dirname, 'paper-qa-code-issues.json')
export function readCodeIssues(file = CODE_ISSUES_FILE) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).codeIssues : []
}
export function codeIssueOf(issue, codeIssues = readCodeIssues()) {
  return codeIssues.find((entry) => entry.ruleId === issue.ruleId
    && (!entry.products || issue.products.every(({ product }) => entry.products.includes(product)))) ?? null
}

export function openPaperQaFailures(report, decisions, codeIssues = readCodeIssues()) {
  return report.issues.filter((issue) => issue.level === 'fail' && !decided(issue, decisions) && !codeIssueOf(issue, codeIssues))
}

export function writePaperQaReport(file, report) {
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`)
}

export function summarizePaperQa(report, decisions, codeIssues = readCodeIssues()) {
  const open = openPaperQaFailures(report, decisions, codeIssues)
  const site = report.issues.filter((issue) => issue.level === 'fail' && codeIssueOf(issue, codeIssues))
  // A candidate decided "原卷如此" (e.g. a real misprint kept as printed) is not listed again;
  // a rule-wide decision ("rule:<id>") hides every candidate of that rule, as it does for fails.
  const candidates = report.issues.filter((issue) => issue.level === 'candidate' && !decided(issue, decisions))
  const where = (issue) => issue.products.map((entry) => entry.product === 'data' ? '题目数据' : entry.product === 'listening' ? '听力' : entry.page ? `${entry.product} 第${entry.page}页` : entry.product).join('、')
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
  const decidedCount = report.issues.filter((issue) => issue.level === 'fail').length - open.length - site.length
  return { open, candidates, siteWide: site, text: [
    `排版自检：须处理 ${open.length} 处，已表态 ${decidedCount} 处，全站代码问题 ${site.length} 处（已登记，不拦），候选 ${candidates.length} 处`
      + (report.skipped?.length ? `；跳过（缺文件或不是 PDF）：${report.skipped.join('、')}` : '')
      + (report.skippedRules?.length ? `；未跑：${report.skippedRules.join('、')}` : ''),
    ...grouped(open), ...(candidates.length ? ['候选（不拦送审，请逐条看）：', ...grouped(candidates)] : []),
  ].join('\n') }
}
