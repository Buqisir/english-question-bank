// 导题产出听力推荐标签（底座 B）：讲解 worker 按字母写的 recLabels → 按内容指纹的 v2 文件；
// 写出来的指纹要和服务器从发布版 canonical 题目算出来的一致，否则标签上线后一题都对不上。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { buildFastRecLabels, recLabelsPath } from './fast-import.mjs'
import { loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { projectEffectiveAnswers } from '../../server/paper-import/answerCorrections.mjs'
import { buildListeningAnalysisInput } from '../../server/paper-import-ai/analyzeListening.mjs'
import { questionFingerprint } from '../../shared/content-fingerprint/fingerprint.mjs'
import { validateRecLabelsV2 } from '../../shared/listening-rec/recLabels.mjs'
import { confirmCanonicalCandidate, importCanonicalCandidate } from '../../shared/paper-canonical/compiler.mjs'
import { listeningQuestionIndex } from '../../server/listening-rec/labelStore.mjs'

const json = (file, value) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}

async function reviewRootFixture(dir, paperId) {
  const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  const { makeReviewRoot } = await import('../verify-universal-nck1-publish.mjs').finally(() => {
    if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
    else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous
  })
  return makeReviewRoot(path.join(dir, 'actual'), paperId, undefined, { listening: true })
}

test('finish turns the lecture worker\'s recLabels into fingerprint-bound v2 labels', async t => {
  const scratch = path.resolve(import.meta.dirname, '../../.scratch')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(path.join(scratch, 'rec-labels-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const paperId = 'paper-synthetic-references'
  const { reviewRoot } = await reviewRootFixture(dir, paperId)
  const ctx = { paperId, paperDir: reviewRoot, fast: path.join(dir, 'work/fast'), statePath: path.join(dir, 'work/fast/state.json'),
    state: { steps: {}, data: {} } }
  const { materialization, answerCorrections } = loadNck1ReviewSource(reviewRoot)
  const input = buildListeningAnalysisInput(projectEffectiveAnswers(materialization, answerCorrections))
  const [material] = input.materials
  const [question] = material.questions
  const wrong = Object.keys(question.options).filter(label => label !== question.officialAnswer)
  const authored = path.join(ctx.fast, 'listening-analysis-authored.json')

  json(path.join(ctx.fast, 'listening-analysis-request.json'), { requestDigest: 'digest-now' })
  json(recLabelsPath(ctx), { stale: true })
  json(authored, { requestDigest: 'digest-old', analysis: {}, recLabels: {} })
  assert.match(buildFastRecLabels(ctx).skipped, /对不上/u, 'a draft for an older request is not used')
  assert.throws(() => readFileSync(recLabelsPath(ctx)), /ENOENT/u, 'a file left from an earlier run is not uploaded')
  json(authored, { requestDigest: 'digest-now', analysis: {} })
  assert.match(buildFastRecLabels(ctx).skipped, /没有 recLabels/u, 'an older draft without recLabels only warns')

  json(authored, { requestDigest: 'digest-now', analysis: {}, recLabels: {
    [question.questionId]: { traps: Object.fromEntries(wrong.map(label => [label, 'ting_ci_lian_xiang'])), evidence: [] },
    'question:listening:99': { traps: {} },
  } })
  const result = buildFastRecLabels(ctx)
  assert.equal(result.questions, 1, 'questions the worker left out are not written (they would clear stored labels)')
  assert.equal(result.traps, wrong.length)
  assert.match(result.problems[0], /本卷没有的题 question:listening:99/u)
  const document = validateRecLabelsV2(JSON.parse(readFileSync(recLabelsPath(ctx), 'utf8')), paperId)
  const fingerprint = questionFingerprint({ family: 'listening', stem: question.stem, options: Object.values(question.options) })
  assert.equal(Object.keys(document.questions[fingerprint].traps).length, wrong.length)

  // 服务器读的是发布出来的 canonical 题目：同一卷算出的指纹必须逐题相同。
  const loaded = loadNck1ReviewSource(reviewRoot)
  const { candidate } = importCanonicalCandidate(loaded.sourceInput)
  const { canonicalPaper } = confirmCanonicalCandidate(candidate, { schemaVersion: 'teacher-confirmation-v1', confirmed: true,
    candidateDigest: candidate.candidateDigest, sourceDigest: candidate.source.sha256 })
  const index = listeningQuestionIndex({ schemaVersion: 'canonical-question-groups-v1', groups: canonicalPaper.questionGroups }, paperId)
  assert.equal(index.size, input.materials.flatMap(entry => entry.questions).length)
  // 每道题导题侧算的指纹都和发布侧一样。
  for (const entry of input.materials.flatMap(item => item.questions)) {
    assert.equal(questionFingerprint({ family: 'listening', stem: entry.stem, options: Object.values(entry.options) }),
      index.get(entry.questionId).fingerprint, entry.questionId)
  }
  const published = [...index.values()].find(entry => entry.fingerprint === fingerprint)
  for (const label of wrong) {
    const option = published.options.find(entry => entry.label === label)
    assert.equal(document.questions[fingerprint].traps[option.fingerprint], 'ting_ci_lian_xiang')
  }
})
