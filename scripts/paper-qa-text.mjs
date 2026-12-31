#!/usr/bin/env node
// Run the shared golden-text rules (shared/paper-qa/goldenText.mjs) over plain text files:
// online page innerText, `pdftotext` output of a PDF product, or any exported paper text.
// Prints one JSON report per file. Exit 1 when any `fail` finding exists.
//
//   node scripts/paper-qa-text.mjs [--raw] <file.txt> [...]
//     --raw  the text is raw Canonical data, not rendered output (skips rendered-only rules)
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { GOLDEN_TEXT_RULES_VERSION, checkGoldenText, checkStrayQuestionNumbers, unbalancedQuotes } from '../shared/paper-qa/goldenText.mjs'

const args = process.argv.slice(2)
const rendered = !args.includes('--raw')
const files = args.filter((arg) => arg !== '--raw')
if (!files.length) {
  console.error('Usage: node scripts/paper-qa-text.mjs [--raw] <file.txt> [...]')
  process.exit(2)
}

let failed = false
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  // Extracted text does not keep real paragraphs (PDF lines, page breaks), so quote pairing is
  // judged once over the whole file.
  // A whole page: a question number is only stray when Chinese follows it (e.g. "47. 阅读下面短文").
  const findings = [...unbalancedQuotes(text), ...checkStrayQuestionNumbers(text)]
  let offset = 0
  for (const paragraph of text.split(/(\n\s*\n)/u)) {
    if (/\S/u.test(paragraph)) {
      for (const finding of checkGoldenText(paragraph, { rendered, pairQuotes: false })) findings.push({ ...finding, index: finding.index + offset })
    }
    offset += paragraph.length
  }
  const counts = {}
  for (const finding of findings) counts[finding.ruleId] = (counts[finding.ruleId] || 0) + 1
  if (findings.some((finding) => finding.level === 'fail')) failed = true
  console.log(JSON.stringify({ version: GOLDEN_TEXT_RULES_VERSION, file: path.basename(file), counts, findings }, null, 2))
}
process.exit(failed ? 1 : 0)
