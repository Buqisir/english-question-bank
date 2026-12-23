// Where independent answering (lib-blind-solve.mjs) meets one paper's import workspace: queue the
// solvers, hold the submission, word the report. fast-import.mjs only calls these (BUB-624).
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { projectEffectiveAnswers } from '../../server/paper-import/answerCorrections.mjs'
import { BLIND_SOLVE_FILE, VERDICTS, advanceBlindSolve, readBlindSolve, solvePrompt } from './lib-blind-solve.mjs'
import { WORKER_TIERS } from './lib-next-queue.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const relative = file => path.relative(root, file)

export function blindSolveSources(paperDir) {
  const { materialization, answerCorrections } = loadNck1ReviewSource(paperDir)
  return { materialization, effective: projectEffectiveAnswers(materialization, answerCorrections) }
}

// Media files are named by the producer, so find each picture by its digest.
function imagePaths(paperDir, materialization) {
  const directory = path.join(paperDir, 'materialization/media')
  if (!materialization.media?.length || !existsSync(directory)) return () => null
  const files = new Map(readdirSync(directory).map(name => path.join(directory, name))
    .map(file => [`sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`, relative(file)]))
  const digests = new Map(materialization.media.map(item => [item.mediaId, item.displayVariant?.sha256 ?? item.sha256]))
  return mediaId => files.get(digests.get(mediaId)) ?? null
}

export function runBlindSolve(ctx, { source = blindSolveSources(ctx.paperDir), resultFile = path.join(ctx.paperDir, BLIND_SOLVE_FILE) } = {}) {
  return advanceBlindSolve({ dir: path.join(ctx.fast, 'blind-solve'), resultFile,
    images: imagePaths(ctx.paperDir, source.materialization), ...source })
}

// The queue item for the solver still owed, or null. Its prompt never says which round it is.
export function blindSolveWorker(need) {
  if (need?.type !== 'solve') return null
  return { kind: 'worker', round: 2, label: '做题', tier: WORKER_TIERS[need.round === 'first' ? 'blind-solve' : 'blind-solve-again'],
    outputs: [relative(need.answers)], prompt: solvePrompt(relative(need.request), relative(need.answers)) }
}

const describe = row => `第 ${row.number} 题（${row.section}）官方 ${row.effectiveAnswer}，两次作答 ${row.first.answer}、${row.second.answer}${row.reason ? `：${row.reason}` : ''}`
const line = row => `- ${describe(row)}`

// What stops the submission, as { message, details } for fast-import's Stop, or null.
export function blindSolveStop({ need }, { resume, localPreview }) {
  if (!need) return null
  if (need.type === 'solve') {
    return { message: `独立做题还差一遍。把 worker 里的 prompt 原样派出去，写好后运行 ${resume}`, details: { resume, worker: blindSolveWorker(need) } }
  }
  if (need.type === 'repair') {
    return { message: `独立做题的结果格式不对，交回写它的 worker 改 ${relative(need.answers)}，再运行 ${resume}\n${need.problems.join('\n')}`,
      details: { resume } }
  }
  if (need.type === 'classify') {
    const verdicts = Object.entries(VERDICTS).map(([key, text]) => `${key}（${text}）`).join('、')
    return { message: `独立做题有 ${need.rows.length} 题两次都和官方答案不一样。逐题对照原卷图和答案页，在 ${relative(need.file)} 写 verdict 和 reason：${verdicts}。`
      + `不改答案；官方答案说得通、做题人漏看或选了次优项的写 solver_wrong。\n${need.rows.map(line).join('\n')}`,
    details: { resume, writeTo: relative(need.file) } }
  }
  if (need.type === 'transcription') {
    return { message: `独立做题发现我们录错了题面或答案，回到校对步骤改正后重跑（改过的题组会重新做）：\n${need.rows.map(line).join('\n')}`, details: {} }
  }
  if (localPreview) return null
  return { message: `有 ${need.rows.length} 题的答案要 Owner 定，定完才能送审：\n${need.rows.map(line).join('\n')}\n`
    + `Owner 定改：走答案更正（answer-corrections.json）。Owner 定不改：把他的原话写进 fast/blind-solve/decisions.json 该题的 owner。然后运行 ${resume}`,
  details: { resume } }
}

// What the handoff report says: the counts, then every question put down to the solver, so a person
// can disagree with that call.
export const blindSolveSummary = ctx => blindSolveSentence(readBlindSolve(ctx.paperDir, blindSolveSources(ctx.paperDir)))

export function blindSolveSentence({ state, document }) {
  if (state === 'missing') return '本卷没有独立做题。'
  if (state === 'stale') return '独立做题的结果已过期（题面或答案后来改过），需重做。'
  const { questions, agreedFirst, agreedSecond, solverWrong, waitingOwner } = document.counts
  const kept = document.questions.filter(row => row.owner).length
  return `独立做题 ${questions} 题（写作和改错不做）：第一遍与答案一致 ${agreedFirst} 题，第二遍一致 ${agreedSecond} 题，`
    + `归为做题人错 ${solverWrong} 题，Owner 定不改 ${kept} 题，等 Owner 定 ${waitingOwner} 题。`
    + (solverWrong ? `归为做题人错的题（供参考，不拦）：${document.questions.filter(row => row.verdict === 'solver_wrong')
      .map(describe).join('；')}。` : '')
}
