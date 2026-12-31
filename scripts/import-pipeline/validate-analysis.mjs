import { readFileSync } from 'node:fs'
import { validateNck1StagedAnalysis } from '../../server/import-review/nck1AnalysisProjection.mjs'
import { paragraphNumberFindings } from '../../shared/paper-qa/paragraphNumbers.mjs'
import {
  buildCanonicalConsumptionSurfaceData,
  buildCanonicalReadingConsumptionSurfaceData,
} from '../../shared/paper-normalization/canonicalPaperGroupSurfaceAdapter.mjs'
import { projectObjectiveTeachingSource } from '../../app/src/features/paper-intelligence/objectiveTeachingContentAdapter.ts'

const [requestPath, analysisPath, ...extra] = process.argv.slice(2)
const consumptionPath = extra[0] === '--consumption' && extra.length === 2 ? extra[1] : null
if (!requestPath || !analysisPath || (extra.length && !consumptionPath)) {
  console.error('Usage: node scripts/import-pipeline/validate-analysis.mjs <request.json> <analysis.json> [--consumption <file>]')
  process.exitCode = 2
} else {
  try {
    const request = JSON.parse(readFileSync(requestPath, 'utf8'))
    const analysis = JSON.parse(readFileSync(analysisPath, 'utf8'))
    const result = validateNck1StagedAnalysis(request, analysis)
    const familyContractId = request.group.startsWith('reading-') ? 'reading'
      : { seven: 'seven-choices', cloze: 'cloze', grammar: 'grammar-fill' }[request.group]
    if (familyContractId) {
      const { group } = request.sourceGroup.material
      const stem = { reading: 'reading-choice' }[familyContractId] ?? familyContractId
      const findings = paragraphNumberFindings({ analyses: { [stem]: analysis },
        groups: { [group.groupId]: { ...group, passage: { paragraphs: group.paragraphs.map(({ id, ...paragraph }) => ({ ...paragraph, paragraphId: id })) }, questionIds: group.questions.map(({ id }) => id) } },
        questions: Object.fromEntries(group.questions.map(question => [question.id, question])) })
      const text = ({ no, message, excerpt }) => `${no ? `第 ${no} 题：` : ''}${message}：${excerpt.slice(0, 80)}`
      for (const finding of findings.filter(({ level }) => level !== 'fail')) console.warn('WARNING', text(finding))
      const refused = findings.filter(({ level }) => level === 'fail')
      if (refused.length) throw new Error(refused.map(text).join('\n'))
    }
    if (consumptionPath && familyContractId) {
      const consumption = JSON.parse(readFileSync(consumptionPath, 'utf8'))
      const { paper, group } = request.sourceGroup.material
      if (consumption.paperId !== paper.paperId || consumption.sourceAssetVersion !== paper.sourceAssetVersion) {
        throw new Error('Canonical consumption paper identity/sourceAssetVersion does not match request')
      }
      const input = { consumption, groupId: group.groupId, familyContractId }
      const { surfaceData } = familyContractId === 'reading'
        ? buildCanonicalReadingConsumptionSurfaceData(input)
        : buildCanonicalConsumptionSurfaceData(input)
      projectObjectiveTeachingSource(analysis.groups[group.groupId], group.paragraphs,
        surfaceData.textMap, surfaceData.semanticParagraphs)
    }
    for (const warning of result.warnings) console.warn('WARNING', JSON.stringify(warning))
    console.log(`PASS ${request.group}: formal single-group validation; no files written${request.group === 'grammar' ? '; derived grammar fields checked on an in-memory copy' : ''}`)
  } catch (error) {
    console.error(`FAIL: ${error.message}`)
    process.exitCode = 1
  }
}
