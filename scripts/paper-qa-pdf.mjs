#!/usr/bin/env node
// Run the shared PDF layout rules (shared/paper-qa/pdfLayout.mjs) over a paper's PDF products.
// Also checks the products against each other: every product file differs (P4).
// Prints one JSON report. Exit 1 when any `fail` finding exists.
//
//   node scripts/paper-qa-pdf.mjs <product.pdf> [...]
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { PDF_LAYOUT_RULES_VERSION, checkPdfLayout, parseBboxLayout } from '../shared/paper-qa/pdfLayout.mjs'

const files = process.argv.slice(2)
if (!files.length) {
  console.error('Usage: node scripts/paper-qa-pdf.mjs <product.pdf> [...]')
  process.exit(2)
}

const products = files.map((file) => {
  const bytes = readFileSync(file)
  const xhtml = execFileSync('pdftotext', ['-bbox-layout', file, '-'], { maxBuffer: 256 * 1024 * 1024 }).toString('utf8')
  const pages = parseBboxLayout(xhtml)
  return { file: path.basename(file), md5: createHash('md5').update(bytes).digest('hex'), pages: pages.length,
    findings: checkPdfLayout(pages, { product: path.basename(file, '.pdf') }) }
})

const shared = []
const byMd5 = new Map()
for (const product of products) byMd5.set(product.md5, [...(byMd5.get(product.md5) || []), product.file])
for (const same of byMd5.values()) {
  if (same.length > 1) shared.push({ ruleId: 'P4.identical-products', level: 'fail', files: same, message: `两份产品是同一个文件：${same.join('、')}` })
}

const failed = shared.length > 0 || products.some((product) => product.findings.some((finding) => finding.level === 'fail'))
console.log(JSON.stringify({ version: PDF_LAYOUT_RULES_VERSION, shared, products }, null, 2))
process.exit(failed ? 1 : 0)
