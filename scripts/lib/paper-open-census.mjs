import { readFileSync } from 'node:fs'
import path from 'node:path'

const ticket32Accounting = 'docs/cuts/paper-canonical-unification/migration/ticket-32-final-migration-accounting-v1.json'

export function ticket32PaperCensus(repositoryRoot) {
  const read = file => JSON.parse(readFileSync(path.join(repositoryRoot, file), 'utf8'))
  const { admissionLanes } = read(ticket32Accounting)
  const { paperCount } = read('scripts/paper-font-corpus.json')
  const admitted = new Set()
  const census = []
  for (const lane of admissionLanes) {
    const expected = new Set(lane.paperIds)
    const { papers } = read(lane.path)
    if (expected.size !== lane.paperIds.length || expected.size !== papers.length) {
      throw new Error(`Ticket 32 lane ${lane.id} census membership differs from final accounting`)
    }
    for (const { paperId, sourceType } of papers) {
      if (!expected.delete(paperId) || admitted.has(paperId)) {
        throw new Error(`Unexpected or duplicate Ticket 32 census member ${paperId}`)
      }
      admitted.add(paperId)
      if (sourceType === 'legacy-json') census.push(paperId)
      else if (sourceType !== 'trusted-docx') {
        throw new Error(`Unknown Ticket 32 census source type for ${paperId}: ${sourceType}`)
      }
    }
  }
  if (census.length !== paperCount) {
    throw new Error(`Ticket 32 census expects ${paperCount} papers; approved legacy-json membership has ${census.length}`)
  }
  return census.sort()
}

export function planPaperCensus(seedReports, fixedIds) {
  const byId = new Map(seedReports.map(report => [report.paperId, report]))
  if (!fixedIds) {
    return { paperIds: seedReports.filter(report => !report.skipped).map(report => report.paperId), unavailable: new Map() }
  }
  const unavailable = new Map()
  for (const paperId of fixedIds) {
    const report = byId.get(paperId)
    if (!report) unavailable.set(paperId, { status: 'missing', error: 'approved census member absent from seed report' })
    else if (report.skipped) unavailable.set(paperId, { status: 'skipped', error: report.skipped })
  }
  return { paperIds: fixedIds, unavailable }
}
