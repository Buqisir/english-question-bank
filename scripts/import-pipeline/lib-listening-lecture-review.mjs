// BUB-680: the listening explanation gets the same independent review as the other lectures. It is
// written in round 2 and installed by `finish`, so its reviewers are queued there, beside the PDF
// inspection, and `preview-local` / `submit` wait for them. An adopted finding changes the draft;
// `finish` then installs it again and refreshes what it reached. fast-import.mjs only calls these.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { writeLectureReviewSheet } from './lib-lecture-review-sheet.mjs'
import { FINDING_DECISION_FORMAT, advanceLectureReview, findingLines, lectureReviewPrompt, readLectureReview, reviewerFile } from './lib-lecture-review.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const relative = file => path.relative(root, file)
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

export const LISTENING_LECTURE_GROUP = 'listening-unit'
// Two readers for every paper, mock ones too: on one draft with 3 known errors, a single reader found
// only 1 of them in 3 readings out of 5 (2026-12-24). Other lectures keep lectureReviewerCount.
const LISTENING_REVIEWERS = 2
const reviewDirectory = ctx => path.join(ctx.fast, 'listening-lecture-review')
const draftFile = ctx => path.join(ctx.fast, 'listening-analysis-authored.json')

// Only the explanation itself: recLabels sit in the same file and are corrected on their own.
export const listeningDraftDigest = file => digestJson(readJson(file).analysis)

/** Work on a version that is already online: repairs and re-cuts keep their own flow. */
export const repairsOnlineVersion = ({ state, paperDir }) => Boolean(state.data?.feedbackFix || state.data?.listeningRedo
  || existsSync(path.join(paperDir, 'signals/review-restore.json')))

// The next step of the review, or null when there is nothing to review: no draft of this import, a
// version already sealed or online before this review existed, or a re-cut that keeps the explanation
// (listening-redo proves that itself). `finish`, `submit` and the batch all judge by this one rule.
export function advanceListeningLectureReview(ctx) {
  const { steps, data } = ctx.state
  if (data?.listeningRedo) return null
  const draft = draftFile(ctx)
  const directory = reviewDirectory(ctx)
  const begun = readLectureReview(directory).rounds.length > 0
  if (!begun && (repairsOnlineVersion(ctx) || steps.push?.finishedAt || steps['local-preview']?.finishedAt)) return null
  if (!existsSync(draft)) return begun ? { action: 'missing' } : null
  return advanceLectureReview({ directory, reviewers: LISTENING_REVIEWERS,
    drafts: { [LISTENING_LECTURE_GROUP]: listeningDraftDigest(draft) } })
}

// Queue items for the reviewers still owed; empty when the review is past reading.
export function listeningLectureReviewers(ctx, review) {
  if (review?.action !== 'review') return []
  // recLabels sit in the same file and are not the reviewer's.
  const sheet = relative(writeLectureReviewSheet({ directory: reviewDirectory(ctx), round: review.round, key: LISTENING_LECTURE_GROUP, paperId: ctx.paperId,
    request: path.join(ctx.fast, 'listening-analysis-request.json'), draft: draftFile(ctx), pick: document => document.analysis }))
  return review.reviewers.map(reviewer => {
    const output = relative(reviewerFile(reviewDirectory(ctx), review.round, reviewer))
    return { kind: 'lecture-review', label: `听力讲解复核 ${review.round}-${reviewer}`, tier: 'strong', outputs: [output],
      prompt: lectureReviewPrompt({ output, groups: [{ key: LISTENING_LECTURE_GROUP, sheet }] }) }
  })
}

// What stops the preview or submission, as { message, details } for fast-import's Stop, or null.
export function listeningLectureStop(ctx, review, { resume }) {
  if (!review) return null
  if (review.action === 'missing') {
    return { message: `听力讲解复核过，但讲解稿 ${relative(draftFile(ctx))} 不见了，对不上复核记录。找回原稿，或重跑 after-proofread 重写一份`, details: {} }
  }
  const finish = `node scripts/import-pipeline/fast-import.mjs finish ${ctx.paperId}`
  if (review.action === 'review') {
    const message = `听力讲解还没复核完。把 worker 里的 prompt 原样派出去，写好后运行 ${resume}`
    return { message, details: { resume, stops: listeningLectureReviewers(ctx, review).map(worker => ({ message, resume, worker })) } }
  }
  const draft = relative(draftFile(ctx))
  if (review.action === 'decide') {
    return { message: `听力讲解的复核意见要逐条定采纳或不采纳，都写理由。先在草稿里找到它说的那句，找不到就不采纳（实测有过引错的意见）。有采纳的，把 ${draft} 的 analysis 改好、在该条写 changed，先运行 ${finish} 装上新稿；一条都不采纳就运行 ${resume}\n${findingLines(review.findings)}`,
      details: { resume, writeTo: relative(review.file), drafts: [draft], format: FINDING_DECISION_FORMAT } }
  }
  if (review.action === 'fix') {
    return { message: `采纳的意见还没改进 ${draft} 的 analysis，或没在 ${relative(review.file)} 该条的 changed 写明改了哪句、改成什么。改好后运行 ${finish} 装上新稿：\n${findingLines(review.findings)}`,
      details: { resume: finish, writeTo: relative(review.file), drafts: [draft] } }
  }
  // Reviewed, but the products still carry the text from before the fix.
  if (ctx.state.steps['listening-sentences']?.result?.draftSha256 !== listeningDraftDigest(draftFile(ctx))) {
    return { message: `听力讲解改过，还没装进本卷。运行 ${finish}，再目检解析 PDF`, details: { resume: finish } }
  }
  return null
}
