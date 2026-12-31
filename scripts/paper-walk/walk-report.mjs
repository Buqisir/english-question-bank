// Writes the three report files of one walk (walk-findings.json, hard-publish-walk-report.json,
// summary.md) from what the walk saw (walk-input.json). Kept apart from run-paper-walk.mjs so that the
// Agent's look at the screenshots can be merged later without opening the site again (BUB-627).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { buildWalkFindings, hardPublishWalkReport, walkFindingsMarkdown } from '../../shared/paper-qa/walkFindings.mjs'
import { readCodeIssues } from '../import-pipeline/lib-paper-qa.mjs'
import { LOOK_REQUEST_FILE, LOOK_RESULT_FILE, applyLook } from './look.mjs'

const readJson = (file) => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null

export function writeWalkReport(out, input = readJson(path.join(out, 'walk-input.json'))) {
  if (!input) throw new Error(`${out} 里没有 walk-input.json，先跑 run-paper-walk.mjs`)
  const { rows, parts, ...rest } = input
  // A page of another version has every part marked failed already; its screenshots prove nothing.
  const look = parts.some(({ part }) => part === 'look') ? { rows: [], parts: [] }
    : applyLook({ request: readJson(path.join(out, LOOK_REQUEST_FILE)), result: () => readJson(path.join(out, LOOK_RESULT_FILE)) })
  const report = buildWalkFindings({ ...rest, rows: [...rows, ...look.rows], parts: [...parts, ...look.parts], siteRules: readCodeIssues() })
  const write = (name, text) => writeFileSync(path.join(out, name), text)
  write('walk-input.json', `${JSON.stringify(input, null, 2)}\n`)
  write('walk-findings.json', `${JSON.stringify(report, null, 2)}\n`)
  // What D8 agent hard publish takes as { walkReport, walkReportSha256 }.
  const walkReport = hardPublishWalkReport(report)
  write('hard-publish-walk-report.json', `${JSON.stringify({ walkReport, walkReportSha256: digestJson(walkReport) }, null, 2)}\n`)
  write('summary.md', walkFindingsMarkdown(report))
  const { paperId, version, revisionId, clean, blockers, layoutFailures, siteLayoutFailures, counts } = report
  return { paperId, version, revisionId, clean, blockers, layoutFailures, siteLayoutFailures, counts, parts: report.parts,
    findings: path.relative(process.cwd(), path.join(out, 'walk-findings.json')), summary: path.relative(process.cwd(), path.join(out, 'summary.md')) }
}

// node scripts/paper-walk/walk-report.mjs <outDir>: merge look-result.json into the report.
if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  if (!process.argv[2]) { console.error('用法：node scripts/paper-walk/walk-report.mjs <走查目录>'); process.exit(2) }
  process.stdout.write(`${JSON.stringify(writeWalkReport(path.resolve(process.argv[2])))}\n`)
}
