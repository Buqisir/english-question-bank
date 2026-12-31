// BUB-625: the review between "lectures merged" and "lectures installed". Independent read-only
// reviewers (one for a mock paper, two for a real exam: docs/agents/cloud-lecture-review.md) write
// findings; every finding needs an adopt/reject decision with a reason. Everything is bound to the
// draft bytes that were read, so a draft changed for any other reason goes back to a reviewer.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const LECTURE_REVIEW_SCHEMA = 'lecture-review-v1'
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

export const lectureReviewerCount = paperId => /^paper-mock-/u.test(paperId) ? 1 : 2

const stateFile = directory => path.join(directory, 'state.json')
export const decisionsFile = directory => path.join(directory, 'decisions.json')
export const reviewerFile = (directory, round, reviewer) => path.join(directory, `round-${round}-reviewer-${reviewer}.json`)

export function readLectureReview(directory) {
  return existsSync(stateFile(directory)) ? readJson(stateFile(directory))
    : { schemaVersion: LECTURE_REVIEW_SCHEMA, rounds: [], accepted: {} }
}

export function saveLectureReview(directory, state) {
  mkdirSync(directory, { recursive: true })
  writeFileSync(`${stateFile(directory)}.tmp`, `${JSON.stringify(state, null, 2)}\n`)
  renameSync(`${stateFile(directory)}.tmp`, stateFile(directory))
}

function readFindings(directory, round, reviewer, groups) {
  const file = reviewerFile(directory, round, reviewer)
  if (!existsSync(file)) return null
  let document
  try { document = readJson(file) } catch (error) { throw new Error(`复核文件不是合法 JSON：${file}（${error.message}）`, { cause: error }) }
  const missing = groups.filter(group => !document.groups?.includes(group))
  if (missing.length || !Array.isArray(document.findings)) {
    throw new Error(`复核文件不完整：${file}${missing.length ? `，没有覆盖 ${missing.join('、')}` : '，缺 findings 数组'}`)
  }
  return document.findings.map((finding, index) => {
    if (!groups.includes(finding.group) || !finding.problem?.trim()) throw new Error(`复核文件第 ${index + 1} 条缺题组或问题说明：${file}`)
    return { ...finding, id: `${round}-${reviewer}-${index + 1}` }
  })
}

// `drafts` is { group: sha256 of the current draft }, all already merged and validated.
// Returns the one thing to do next: review, decide, fix, or done.
export function advanceLectureReview({ directory, reviewers, drafts }) {
  const state = readLectureReview(directory)
  const groups = Object.keys(drafts)
  let open = state.rounds.at(-1)
  if (open && !open.closed) {
    // A draft that changed while it was being read makes that group's reading void.
    const findings = []
    const waiting = []
    for (let reviewer = 1; reviewer <= open.reviewers; reviewer += 1) {
      const found = readFindings(directory, open.round, reviewer, Object.keys(open.groups))
      if (found) findings.push(...found)
      else waiting.push(reviewer)
    }
    if (waiting.length) return { action: 'review', round: open.round, reviewers: waiting, groups: Object.keys(open.groups) }
    const file = decisionsFile(directory)
    const decided = new Map((existsSync(file) ? readJson(file).decisions ?? [] : []).map(entry => [entry.id, entry]))
    const undecided = findings.filter(({ id }) => {
      const entry = decided.get(id)
      return !['adopt', 'reject'].includes(entry?.decision) || !entry.reason?.trim()
    })
    if (undecided.length) return { action: 'decide', findings: undecided, file }
    const adopted = findings.filter(({ id }) => decided.get(id).decision === 'adopt')
    // Two findings on one group: a changed draft alone does not say that both were fixed.
    const unfixed = adopted.filter(({ id, group }) => drafts[group] === open.groups[group] || !decided.get(id).changed?.trim?.())
    if (unfixed.length) return { action: 'fix', findings: unfixed, file }
    const fixedGroups = new Set(adopted.map(({ group }) => group))
    for (const [group, digest] of Object.entries(open.groups)) {
      // An adopted fix needs no second review (cloud-lecture-review.md); any other change does.
      if (drafts[group] === digest || fixedGroups.has(group)) state.accepted[group] = drafts[group]
    }
    open.closed = true
    open.findings = findings.map(finding => ({ ...finding, decision: decided.get(finding.id).decision, reason: decided.get(finding.id).reason,
      ...(decided.get(finding.id).decision === 'adopt' ? { changed: decided.get(finding.id).changed } : {}) }))
    saveLectureReview(directory, state)
  }
  const pending = groups.filter(group => state.accepted[group] !== drafts[group])
  if (!pending.length) {
    const findings = state.rounds.flatMap(round => round.findings ?? [])
    return { action: 'done', findings: findings.length, adopted: findings.filter(({ decision }) => decision === 'adopt').length }
  }
  open = { round: state.rounds.length + 1, reviewers, groups: Object.fromEntries(pending.map(group => [group, drafts[group]])) }
  state.rounds.push(open)
  saveLectureReview(directory, state)
  return { action: 'review', round: open.round, reviewers: Array.from({ length: reviewers }, (_, index) => index + 1), groups: pending }
}

// Shared wording of a decide or fix stop.
export const FINDING_DECISION_FORMAT = '{ "decisions": [{ "id": "1-1-1", "decision": "adopt" | "reject", "reason": "…", "changed": "采纳的写：草稿里改了哪句、改成什么" }] }'
export const findingLines = findings => findings.map(({ id, group, question, problem }) => `- ${id} ${group} 第 ${question ?? '?'} 题：${problem}`).join('\n')

// `pdfText` is null for the listening explanation: its review does not wait for the PDF.
export function lectureReviewPrompt({ groups, output, pdfText = null }) {
  return [
    '先读 .agents/worker.md。你独立复核一套卷的讲评，只读不改，也不看别人的复核结果。',
    '1. 读 docs/agents/lecture-review-standard.md，按它核对题号、选项、答案、原文引用和证据。',
    '2. 逐组读下面的阅读稿：题面、权威答案和 lecture 里的讲评，每一句都在；pictureFiles 里的题图逐张打开看。写稿说明和引文坐标没放进来，坐标程序已核过，不用另找：',
    ...groups.map(({ key, sheet, missed }) => `   - ${key}：${sheet}${missed ? `；必须讲清为什么不选错答案的题：${missed}，没讲清就报` : ''}`),
    pdfText ? '3. 先查转述：篇章大意、主线、段落概括和题目讲解里用中文转述原文的每一句，都回到英文原句核时间、地点、人物、先后和因果；各处说法也要互相对得上。脚本只能比引文，这一遍要自己读。\n'
        + `   再用解析 PDF 的文字版 ${pdfText} 看学生实际读到的样子。`
      : '3. 先查译文：一段一段来，每句英文和它的中文并排看，逐个实词问「在这个场景里是不是这个意思」，再看语气（must、might 这类）、说话人是男是女、时间和数字。\n'
        + '   再查讲解：一题一题来，题干和选项的译文、正确项和每个错项的每句中文都回到英文原句核一遍，尤其是讲解转述原句的地方，转述的意思、语气和人称要和原句、译文一致。脚本只能比引文，这两遍要自己读。',
    '4. 只报会让老师讲错、学生学错的问题。文风、详略和范文字数不报。每一题都要看，没问题就留空数组。',
    `5. 只写 ${output}，合法 JSON：{"groups":[看过的全部组名],"findings":[{"group":"组名","question":"题号","problem":"哪句错、为什么错","evidence":"原文或答案依据","suggestion":"怎么改"}]}。临时脚本放你自己的 ${output}.tmp/，别的地方不写文件；不联网，不跑 git。`,
  ].join('\n')
}
