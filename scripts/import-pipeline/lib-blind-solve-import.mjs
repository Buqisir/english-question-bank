// Where independent answering (lib-blind-solve.mjs) meets one paper's import workspace: queue the
// solvers, hold the submission, word the report. fast-import.mjs only calls these (BUB-624).
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { projectEffectiveAnswers } from '../../server/paper-import/answerCorrections.mjs'
import { BLIND_SOLVE_FILE, UNREADABLE_FILE, VERDICTS, advanceBlindSolve, readBlindSolve, solvePrompt, summaryTextProof, writingGroups } from './lib-blind-solve.mjs'
import { WORKER_TIERS } from './lib-next-queue.mjs'
import { SPELLING_REVIEW_FILE } from '../../server/paper-import/spellingReview.mjs'
import { UNREADABLE_WHAT, unreadableProblems, unreadableSentence, unreadableStop, waitingLine } from './lib-unreadable.mjs'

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

// The writing passages reach no solver, so the summary writer who reads them reports their print errors
// (BUB-754). Only parts asked to do so count; papers begun earlier have none.
export const summaryUnreadableAsk = '读后续写和应用文里的英文短文，读的时候把像是印错或录错的地方写进同一个文件的 unreadable 数组，一处一条：'
  + '{"quote":从短文一字不差抄的一段（至少 8 个字符，能看出错在哪），"problem":哪里不通,"suggestion":应该是什么,"confidence":"high|medium|low"}。没有就写 []，只报不改，别的题组不用报。\n' + UNREADABLE_WHAT

const partFile = (ctx, part) => path.join(ctx.fast, 'summaries-parts', `part-${path.basename(part.file).match(/\d+/u)[0]}.json`)
const askedParts = ctx => (ctx.state?.data?.summaryParts ?? []).filter(part => part.asksUnreadable && existsSync(partFile(ctx, part)))
const readPart = (ctx, part) => JSON.parse(readFileSync(partFile(ctx, part), 'utf8')).unreadable

/** What a summary writer has to put right in its list, before anyone has judged it. */
function partProblems(ctx, materialization, part) {
  const listed = path.join(ctx.fast, 'blind-solve', UNREADABLE_FILE), reports = readPart(ctx, part)
  // A quote on the list may since have been corrected in the passage.
  const known = new Set(existsSync(listed) ? JSON.parse(readFileSync(listed, 'utf8')).entries.flatMap(entry => [entry, ...entry.also]).map(({ quote }) => quote) : [])
  return unreadableProblems(writingGroups(materialization).map(({ asked }) => asked), Array.isArray(reports) ? reports.filter(report => !known.has(report?.quote)) : reports)
    .map(problem => `${relative(partFile(ctx, part))}：${problem}`)
}
export const summaryUnreadableProblems = (ctx, materialization) => askedParts(ctx).flatMap(part => partProblems(ctx, materialization, part))

// A list its writer still has to put right does not reach the orchestrator.
const summaryReports = (ctx, materialization) => askedParts(ctx).filter(part => !partProblems(ctx, materialization, part).length)
  .map(part => ({ reader: path.basename(partFile(ctx, part), '.json').replace('part-', '摘要 '), reports: readPart(ctx, part) }))

export function runBlindSolve(ctx, { source = blindSolveSources(ctx.paperDir), resultFile = path.join(ctx.paperDir, BLIND_SOLVE_FILE) } = {}) {
  const result = advanceBlindSolve({ dir: path.join(ctx.fast, 'blind-solve'), resultFile,
    images: imagePaths(ctx.paperDir, source.materialization), writingReports: summaryReports(ctx, source.materialization), proofReports: heldFlags(ctx), review: textReview(ctx), ...source })
  writeReviewFlags(ctx, result.unreadable)
  return result
}

const textReview = ({ paperDir }) => {
  const file = path.join(paperDir, SPELLING_REVIEW_FILE)
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
}

/**
 * The same for the steps before the local preview. Once that has sealed the paper, its own record stays as it was sealed,
 * because `reopen` checks it; only a new preview or submit, which seal again, write it.
 */
export const runBlindSolveBesideSeal = (ctx, options) => runBlindSolve(ctx, { ...options,
  ...(ctx.state?.steps['local-preview'] ? { resultFile: path.join(ctx.fast, 'blind-solve/sealed.json') } : {}) })

/** Spelling and grammar the proofreaders flagged, set aside by the text review for the list. */
export const heldFlagsFile = ctx => path.join(ctx.fast, 'held-flags.json')
const heldFlags = ctx => existsSync(heldFlagsFile(ctx)) ? JSON.parse(readFileSync(heldFlagsFile(ctx), 'utf8')) : []

/** The misprints that may be changed, for the next text review. The drafts keep what the page says. */
export const reviewFlags = unreadable => unreadable.filter(({ verdict, state, anchor }) => verdict === 'source_misprint' && anchor && ['to_fix', 'fixed'].includes(state))
  .map(({ id, groupId, at, anchor, reason }) => ({ list: id, groupId, at, anchor, reason: `原卷印错：${reason}` }))
function writeReviewFlags(ctx, unreadable) {
  if (!ctx.work || !unreadable) return
  const file = path.join(ctx.work, 'source-flags', UNREADABLE_FILE)
  const flags = reviewFlags(unreadable)
  const text = `${JSON.stringify({ pages: [], flags }, null, 2)}\n`
  if (existsSync(file) ? readFileSync(file, 'utf8') === text : !flags.length) return
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}

/** Reads the verdicts against the text as it is now, then tells which finished summaries still stand on it. */
export function summaryProof(ctx) {
  const source = blindSolveSources(ctx.paperDir)
  return summaryTextProof(source.materialization, runBlindSolveBesideSeal(ctx, { source }).unreadable ?? [])
}

// The queue item for the solver still owed, or null. Its prompt never says which round it is.
export function blindSolveWorker(need) {
  if (need?.type !== 'solve') return null
  const first = need.round === 'first'
  return { kind: 'worker', round: 2, label: '做题', tier: WORKER_TIERS[first ? 'blind-solve' : 'blind-solve-again'],
    outputs: [relative(need.answers)], prompt: solvePrompt(relative(need.request), relative(need.answers)) }
}

const describe = row => `第 ${row.number} 题（${row.section}）官方 ${row.effectiveAnswer}，两次作答 ${row.first.answer}、${row.second.answer}${row.reason ? `：${row.reason}` : ''}`
const line = row => `- ${describe(row)}`

// The list of print errors is dealt with before anything is built on the text: `finish` asks first.
export function blindSolveUnreadableStop(ctx, { unreadable, need }, resume) {
  if (need?.type === 'repair') return blindSolveStop({ need }, { resume, localPreview: true })
  return unreadable && unreadableStop(unreadable, { file: relative(path.join(ctx.fast, 'blind-solve', UNREADABLE_FILE)), paperId: ctx.paperId, resume,
    sealed: ctx.state?.data?.status === 'local_ready' || Boolean(ctx.state?.steps?.['local-preview']) })
}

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
    + (document.unreadable ? `原文读不通：${unreadableSentence(document.unreadable.counts)}。`
      + (document.unreadable.counts.waiting ? `等 Owner 点头的：${document.unreadable.entries.filter(({ state: at }) => at === 'waiting').map(waitingLine).join('；')}。` : '') : '')
}
