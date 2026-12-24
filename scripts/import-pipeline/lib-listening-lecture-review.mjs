// BUB-680: the listening explanation gets the same independent review as the other lectures. It is
// written in round 2 and installed by `finish`, so its reviewers are queued there, beside the PDF
// inspection, and `preview-local` / `submit` wait for them. An adopted finding changes the draft;
// `finish` then installs it again and refreshes what it reached. fast-import.mjs only calls these.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { FINDING_DECISION_FORMAT, advanceLectureReview, findingLines, lectureReviewerCount, lectureReviewPrompt, readLectureReview, reviewerFile } from './lib-lecture-review.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const relative = file => path.relative(root, file)
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

export const LISTENING_LECTURE_GROUP = 'listening-unit'
const reviewDirectory = ctx => path.join(ctx.fast, 'listening-lecture-review')
const draftFile = ctx => path.join(ctx.fast, 'listening-analysis-authored.json')

// Only the explanation itself: recLabels sit in the same file and are corrected on their own.
export const listeningDraftDigest = file => digestJson(readJson(file).analysis)

// The next step of the review, or null when there is nothing to review: no draft of this import, or
// a version already sealed or online before this review existed (repairs keep their own flow).
export function advanceListeningLectureReview(ctx, { repair = false } = {}) {
  const draft = draftFile(ctx)
  if (!existsSync(draft)) return null
  const directory = reviewDirectory(ctx)
  if (!readLectureReview(directory).rounds.length && (repair || ctx.state.steps['local-preview']?.finishedAt)) return null
  return advanceLectureReview({ directory, reviewers: lectureReviewerCount(ctx.paperId),
    drafts: { [LISTENING_LECTURE_GROUP]: listeningDraftDigest(draft) } })
}

// Queue items for the reviewers still owed; empty when the review is past reading.
export function listeningLectureReviewers(ctx, review) {
  if (review?.action !== 'review') return []
  return review.reviewers.map(reviewer => {
    const output = relative(reviewerFile(reviewDirectory(ctx), review.round, reviewer))
    return { kind: 'lecture-review', label: `听力讲解复核 ${review.round}-${reviewer}`, tier: 'strong', outputs: [output],
      prompt: lectureReviewPrompt({ output, groups: [{ key: LISTENING_LECTURE_GROUP,
        request: relative(path.join(ctx.fast, 'listening-analysis-request.json')),
        draft: `${relative(draftFile(ctx))}（只看 analysis，recLabels 不用看）` }] }) }
  })
}

// What stops the preview or submission, as { message, details } for fast-import's Stop, or null.
export function listeningLectureStop(ctx, review, { resume }) {
  if (!review) return null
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
