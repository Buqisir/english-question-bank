// K1 (BUB-663): a grammar-fill blank carries the wrong 考点 label. A reviewed finding names the question,
// the label it stands under now and the label it should have; the search metadata and the lecture change
// together. A label that no longer reads as the finding says is left alone and reported.
// K2: a paper sealed without public-search-metadata-v1.json gets one a person or model authored.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { stampGrammarFillDerivedFields } from '../../server/paper-import-ai/analyzeGrammarFill.mjs'
import { grammarFillReasonRoleConflicts } from '../../server/paper-import-ai/grammarFillReasonRole.mjs'
import { finalizePublicSearchMetadata, validateAuthoredPublicSearchMetadata } from '../../server/paper-import-ai/publicSearchMetadata.mjs'
import { projectEffectiveAnswers } from '../../server/paper-import/answerCorrections.mjs'
import { stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { replaySearchMetadata, SEARCH_METADATA_FILE } from './lib-search-metadata-replay.mjs'
import { importLocalReviewCandidate } from './review.mjs'

export const GRAMMAR_LABEL_RULE = 'K1.grammar-label'
export const MISSING_METADATA_RULE = 'K2.search-metadata-missing'
export const GRAMMAR_ANALYSIS_FILE = 'analysis-grammar.json'
const ROUTES = new Map(JSON.parse(readFileSync(new URL('../../server/paper-import-ai/grammar-fill-similarity-v1.json', import.meta.url), 'utf8')).map(spec => [spec.facet_key, spec]))
const DERIVED = ['tense', 'voice', 'agreementSensitive', 'form', 'similarityForm']

const labelOf = item => (item ? { facetKey: item.facetKey, role: item.role ?? null, route: item.similarityProfile?.route ?? null, features: item.similarityProfile?.features ?? [] } : null)
const isLabel = value => typeof value?.facetKey === 'string' && typeof value.route === 'string' && Array.isArray(value.features) && Object.hasOwn(value, 'role')
const same = (left, right) => stableStringify(left) === stableStringify(right)
const plain = label => (label ? { facetKey: label.facetKey, role: label.role, route: label.route, features: label.features } : null)
const text = label => (label ? [label.facetKey.replace(/^grammar-fill\./u, ''), label.route, ...label.features].join(' / ') : '没有')
const relabel = (item, to) => Object.assign(item, { facetKey: to.facetKey, role: to.role, similarityProfile: { ...item.similarityProfile, route: to.route, features: [...to.features] } })
const knownLabel = ({ facetKey, role, route, features }) => {
  const spec = ROUTES.get(facetKey)
  return Boolean(spec?.routes.includes(route)) && features.every(feature => spec.features.includes(feature)) && new Set(features).size === features.length
    && (facetKey === 'grammar-fill.given.verb.non-finite' ? typeof role === 'string' && route.startsWith(`${role}-`) && !route.startsWith(`${role}-complement-`) : role === null)
}
const approvalProblem = detail => (typeof detail.reason !== 'string' || !/\p{Script=Han}/u.test(detail.reason) ? '改动要写中文理由'
  : typeof detail.ownerRef !== 'string' || !detail.ownerRef.trim() ? '改考点标签要写明 Owner 批准（detail.ownerRef）' : null)

/**
 * Changes `sidecar` and `lecture` in place. detail: { q, from: { metadata, lecture }, to, lectureReason?, reason, ownerRef };
 * a label is { facetKey, role, route, features }, and from.lecture is null when the blank has no lecture.
 * @returns {{ reason: string } | { questionId: string, metadata: boolean, lecture: boolean }}
 */
export function applyGrammarLabel({ sidecar, lecture, paperId, detail }) {
  const { q, from, to, lectureReason } = detail ?? {}
  if (!Number.isInteger(q) || !isLabel(to) || !isLabel(from?.metadata) || !(from.lecture === null || isLabel(from.lecture))) return { reason: '没写清题号、现有标签和改后标签' }
  if (!knownLabel(to)) return { reason: `第 ${q} 题改后的标签 ${text(to)} 不在考点表里，或 role 和路线不配` }
  const problem = approvalProblem(detail)
  if (problem) return { reason: problem }
  const questionId = `question:${paperId}:${q}`
  const items = (sidecar?.groups ?? []).filter(group => group.family === 'grammar-fill')
    .flatMap(group => group.metadata.questions).filter(question => question.questionId === questionId)
  if (items.length !== 1) return { reason: `检索元数据里没找到第 ${q} 题` }
  const blank = lecture?.blanks?.[questionId] ?? null
  for (const [where, item, expected] of [['检索元数据', items[0], from.metadata], ['讲评', blank, from.lecture]]) {
    if (!same(labelOf(item), plain(expected))) return { reason: `第 ${q} 题${where}现在的标签是 ${text(labelOf(item))}，不是清单写的 ${text(expected)}` }
  }
  if (lectureReason && (!blank || !lectureReason.before || typeof lectureReason.after !== 'string'
    || typeof blank.reason !== 'string' || blank.reason.split(lectureReason.before).length !== 2 || !blank.reason.replace(lectureReason.before, () => lectureReason.after).trim())) {
    return { reason: `第 ${q} 题讲评里要改的那句话对不上` }
  }
  const changed = { metadata: !same(labelOf(items[0]), plain(to)), lecture: Boolean(blank) && (!same(labelOf(blank), plain(to)) || Boolean(lectureReason)) }
  if (!changed.metadata && !changed.lecture) return { reason: `第 ${q} 题已经是改后的标签` }
  // The words students read must name the same role as the label (the lecture gate has the same rule).
  const reason = lectureReason ? blank.reason.replace(lectureReason.before, () => lectureReason.after) : blank?.reason
  const [conflict] = changed.lecture ? grammarFillReasonRoleConflicts({ facetKey: to.facetKey, role: to.role, reason }) : []
  // The lecture contract is narrower than the metadata one here (analyzeGrammarFill.mjs).
  if (changed.lecture && to.facetKey === 'grammar-fill.given.verb.non-finite' && to.route !== 'attributive-participle' && to.features.length) {
    return { reason: `第 ${q} 题有讲评，非谓语里只有分词作定语能写 features` }
  }
  if (conflict) return { reason: `第 ${q} 题讲评写着「${conflict.quote}」，和改后的标签 ${text(to)} 矛盾，先改讲解` }
  relabel(items[0], to)
  if (changed.lecture) {
    const stamped = Object.values(lecture.blanks).some(item => DERIVED.some(key => Object.hasOwn(item, key)))
    relabel(blank, to)
    for (const key of DERIVED) delete blank[key]
    if (stamped) stampGrammarFillDerivedFields({ blanks: { [questionId]: blank } })
    if (lectureReason) blank.reason = reason
  }
  return { questionId, ...changed }
}

/** Runs the K1 and K2 findings on a bundle. The caller replays the metadata and writes the lecture files. */
export function applyGrammarLabels({ bundle, paperId, findings, documents, fixed, skipped }) {
  const file = path.join(bundle, SEARCH_METADATA_FILE)
  const done = []
  for (const finding of findings.filter(item => item.ruleId === MISSING_METADATA_RULE)) {
    const problem = existsSync(file) ? '这份卷已经有检索元数据' : approvalProblem(finding.detail ?? {})
    if (problem) { skipped.push({ key: finding.key, reason: problem }); continue }
    const loaded = loadNck1ReviewSource(bundle)
    const { candidate } = importLocalReviewCandidate(bundle, loaded)
    const input = { authored: finding.detail.authored, materialization: projectEffectiveAnswers(loaded.materialization, loaded.answerCorrections),
      sourceDigest: candidate.source.sha256, candidateDigest: candidate.candidateDigest }
    const [issue] = validateAuthoredPublicSearchMetadata(input)
    if (issue) { skipped.push({ key: finding.key, reason: `补写的检索元数据没过校验：${issue.path} ${issue.message}` }); continue }
    writeFileSync(file, `${stableStringify(finalizePublicSearchMetadata(input))}\n`)
    fixed.push(finding.key)
    done.push({ key: finding.key, metadata: true, lecture: false })
  }
  const labels = findings.filter(item => item.ruleId === GRAMMAR_LABEL_RULE)
  if (!labels.length) return done
  const sidecar = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
  let metadataChanged = false
  for (const finding of labels) {
    const result = applyGrammarLabel({ sidecar, lecture: documents[GRAMMAR_ANALYSIS_FILE], paperId, detail: finding.detail })
    if (result.reason) { skipped.push({ key: finding.key, reason: result.reason }); continue }
    metadataChanged ||= result.metadata
    fixed.push(finding.key)
    done.push({ key: finding.key, from: finding.detail.from, to: finding.detail.to, ...result })
  }
  if (metadataChanged) writeFileSync(file, `${stableStringify(sidecar)}\n`)
  return done
}

/**
 * lecture-redo merge --labels: the paper gets its first grammar lecture in the same revision, so the list says
 * from.lecture null while the new lecture already stands in the bundle. The approved label wins on both sides.
 * Anything that does not match stops the merge. Returns the questions whose lecture author chose another label.
 */
export function labelNewLecture({ bundle, sealed, paperId, report }) {
  const findings = report?.findings ?? []
  if (report?.paperId !== paperId || !findings.length || findings.some(item => item.ruleId !== GRAMMAR_LABEL_RULE)) throw new Error('考点标签清单的卷号或规则不符')
  if (existsSync(path.join(sealed, GRAMMAR_ANALYSIS_FILE))) throw new Error('封存版已有语法填空讲评，考点标签请走 repair-from-walk')
  const [metadataFile, lectureFile] = [SEARCH_METADATA_FILE, GRAMMAR_ANALYSIS_FILE].map(name => path.join(bundle, name))
  if (!existsSync(metadataFile) || !existsSync(lectureFile)) throw new Error('这一版没有检索元数据或语法填空讲评，考点标签没处改')
  const [sidecar, lecture] = [metadataFile, lectureFile].map(file => JSON.parse(readFileSync(file, 'utf8')))
  const relabelled = []
  for (const { detail } of findings) {
    if (detail?.from?.lecture !== null) throw new Error(`第 ${detail?.q} 题的清单写着已有讲评，和封存版不符`)
    const current = labelOf(lecture.blanks?.[`question:${paperId}:${detail.q}`])
    if (!current) throw new Error(`新讲评里没有第 ${detail.q} 题`)
    const { reason } = applyGrammarLabel({ sidecar, lecture, paperId, detail: { ...detail, from: { ...detail.from, lecture: current } } })
    if (reason) throw new Error(reason)
    if (!same(current, plain(detail.to))) relabelled.push({ q: detail.q, written: text(current), approved: text(detail.to) })
  }
  writeFileSync(metadataFile, `${stableStringify(sidecar)}\n`)
  if (relabelled.length) writeFileSync(lectureFile, `${JSON.stringify(lecture, null, 2)}\n`)
  replaySearchMetadata(bundle)
  return relabelled
}
