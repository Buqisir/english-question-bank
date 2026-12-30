// 改动单动了什么（BUB-768）：只比改前改后的内容，不看单子自己怎么说。
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { loadNck1ReviewSource, withRetainedReviewEvidence } from '../../server/import-review/revisionProjection.mjs'
import { fileIdentity } from '../../server/paper-canonical/contentReuse.mjs'
import { ANSWER_CORRECTIONS_FILE, projectEffectiveAnswers } from '../../server/paper-import/answerCorrections.mjs'
import { LISTENING_REVIEW_FILE, RETAINED_LISTENING_NAVIGATION } from '../../server/paper-import/listeningReview.mjs'
import { sourceReferenceBlocks } from '../../server/paper-import/sourceReferences.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { RECAPTURE_ESSAYS_RULE } from '../import-pipeline/lib-recapture-essays.mjs'
import { CONFIRMATION, REFERENCES, pageName } from '../loose-leaf/pages.mjs'
import { splitPaper } from '../loose-leaf/split.mjs'

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const given = value => typeof value === 'string' && value.trim() !== ''

// --- 一份卷分成几处 ------------------------------------------------------------------------------

const confirmedPage = ({ documentId, page }) => `原卷 ${documentId} 第 ${page} 页`

/**
 * 每一处的内容各算一个校验值：题组、听力、卷面按活页分，原卷确认稿再按原卷的页分。
 * 确认稿整份的校验值拆页时已经换成「现算」，所以给一个题组标小标题，别的合过段的题组不会跟着算动过。
 * 排版页不算：正文一动 PDF 就会重出。
 * 清单次序（卷面页的 listOrder）也不比：返修只把新的加在后面，这几张清单又都按编号取用；比了会把别的题组的单子误退成底稿变了。
 * @param sealed 封存过的底稿 { directory, revision }：扫描和确认稿跟它逐字节相同时，不用把原卷每一页重新画一遍
 * @returns { places, kept, confirmedBy, confirmedText, listening }：校验值；每个原样存的文件；每处引到原卷哪几页；确认稿每页不算画线的校验值；听力的复核方法和原文
 */
export function takeApart(dir, manifest, sealed) {
  const objects = { put: bytes => ({ sha256: sha256(bytes), byteLength: bytes.length }), putFile: fileIdentity }
  const { pages } = withRetainedReviewEvidence(dir, sealed, () => splitPaper({ dir, manifest, objects, verify: false }))
  const plain = ({ fields, files, groupOrder }) => JSON.parse(JSON.stringify({ fields, groupOrder, files: files.filter(file => file.path !== CONFIRMATION) }))
  const places = new Map(), confirmedBy = new Map(), confirmedText = new Map(), kept = new Map()
  for (const [id, page] of pages) {
    if (id === 'layout') continue
    places.set(pageName(id), digestJson(plain(page)))
    confirmedBy.set(pageName(id), sourcePagesIn(page.fields))
    if (id === 'source' || id === 'listening') for (const { path: file, sha256: digest, computed = {}, kept: older = [] } of page.files) kept.set(file, { digest, computed: Object.keys(computed), older })
  }
  for (const { documentId, pages: confirmed } of readJson(path.join(dir, CONFIRMATION)).documents) {
    for (const page of confirmed) {
      const place = confirmedPage({ documentId, page: page.page })
      places.set(place, digestJson(page))
      confirmedText.set(place, digestJson({ ...page, orderedItems: page.orderedItems.map(({ sourceEmphasis: _marks, ...item }) => item) }))
    }
  }
  const review = path.join(dir, LISTENING_REVIEW_FILE)
  return { places, kept, confirmedBy, confirmedText, listening: { method: existsSync(review) ? readJson(review).method : null, transcript: digestJson(loadNck1ReviewSource(dir).materialization.listening?.transcript ?? null) } }
}

function sourcePagesIn(fields) {
  const found = new Set()
  const visit = value => {
    if (!value || typeof value !== 'object') return
    if (value.documentId && value.page) found.add(confirmedPage(value))
    Object.values(value).forEach(visit)
  }
  visit(fields)
  return found
}

const differing = (before, after, same = (a, b) => a === b) => [...new Set([...before.keys(), ...after.keys()])].filter(key => !same(before.get(key), after.get(key)))
export const movedPlaces = (before, after) => differing(before.places, after.places)

/**
 * 单子按旧版写，底稿却换过版：为什么不能接着套，能就是 null。
 * @param then 单子按的那一版 @param now 现在的底稿 @param after 在现在的底稿上改完
 */
export function conflictOf(then, now, after) {
  const touched = movedPlaces(now, after), moved = movedPlaces(then, now)
  if (touched.includes(pageName('listening'))) return '动听力的单子要按现在这一版重写'
  const both = touched.filter(place => moved.includes(place))
  return both.length ? `同一处已经被别人改过：${both.join('、')}` : null
}

/**
 * 改完以后不该变的：原卷扫描、录音、识别证据；同名的听力证据（只许加新的、撤旧的）；没动到的题组在原卷上的确认稿。
 * 只差画线的不算：没有题目用到的画线只记在确认稿里，撤掉它哪个题组也不动。
 * 证据里跟着卷走的校验值，只有听力原文真改了、改完的听力记成沿用旧复核，才许从现算变成原样存。
 * 头一次复核的卷改了原文，返修收尾会把它记成沿用（retainListeningReview），所以看改完的，不看改前的；底稿没有听力复核的不算。
 * @param sameBytes 这个文件改前改后是不是逐字节相同
 * @returns 每一处不对的，一句话
 */
export function wronglyChanged(before, after, sameBytes) {
  const wrong = []
  const retained = before.listening.method !== null && after.listening.method === RETAINED_LISTENING_NAVIGATION && before.listening.transcript !== after.listening.transcript
  for (const [file, old] of before.kept) {
    const now = after.kept.get(file)
    if (!now) { if (!file.startsWith('listening-review-evidence/')) wrong.push(`${file} 没了`); continue }
    if (file === CONFIRMATION) continue
    const follows = ({ computed }) => computed.join()
    if (follows(old) === follows(now)) { if (old.digest !== now.digest) wrong.push(`${file} 的内容变了`) }
    else if (!(retained && old.computed.length > now.computed.length && sameBytes(file))) wrong.push(`${file} 里跟着卷走的校验值换了存法`)
  }
  const moved = movedPlaces(before, after)
  const reached = new Set(moved.flatMap(place => [...before.confirmedBy.get(place) ?? [], ...after.confirmedBy.get(place) ?? []]))
  wrong.push(...moved.filter(place => place.startsWith('原卷 ') && !reached.has(place) && before.confirmedText.get(place) !== after.confirmedText.get(place)).map(place => `${place}的确认稿变了，这一页上却没有改到的题组`))
  return wrong
}

// --- 答案 ----------------------------------------------------------------------------------------

const textIn = value => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.entries(value).filter(([key]) => /^(?:paragraph|text|rows|cells|\d+)$/u.test(key)).flatMap(([, item]) => textIn(item)) : [])

/** 学生会看到的答案：题号到答案，题组到原卷范文和范文参考。拼写复核和答案更正都算进去。 */
export function answersOf(dir) {
  const { materialization } = loadNck1ReviewSource(dir)
  const file = name => path.join(dir, name)
  const { answers, listening, groups } = projectEffectiveAnswers(materialization, existsSync(file(ANSWER_CORRECTIONS_FILE)) ? readJson(file(ANSWER_CORRECTIONS_FILE)) : null)
  const references = existsSync(file(REFERENCES)) ? readJson(file(REFERENCES)).groups : []
  const printed = groupId => references.filter(group => group.groupId === groupId).flatMap(group => [group.essays, group.scoring])
    .flatMap(part => part?.entries ?? []).flatMap(sourceReferenceBlocks).flatMap(textIn)
  return {
    questions: new Map([...answers.map(({ questionId, value }) => [questionId, value]),
      ...(listening?.answers ?? []).map(({ canonicalNumber, value }) => [`question:listening:${canonicalNumber}`, value])]),
    essays: new Map(groups.flatMap(({ groupId, writingTask }, index) => (writingTask ? [[groupId, { index, text: [writingTask.officialModelAnswer ?? '', ...printed(groupId)].join('\n') }]] : []))),
  }
}

export const changedAnswers = (before, after) => [...differing(before.questions, after.questions), ...differing(before.essays, after.essays, (a, b) => a?.text === b?.text)]

// 范文里只动标点和空格不算改答案。
const letters = text => (text ?? '').replace(/[^\p{L}\p{N}]/gu, '')

/**
 * 变了却没有批准记录的答案。
 * @param answerItems 返修命令写下的答案更正，各带批准记录
 * @param findings 套上的条目；范文要有一条指着它、写明谁批准的
 */
export function unapprovedAnswers({ before, after, answerItems, findings }) {
  const approved = questionId => answerItems.some(item => item.questionId === questionId && item.correctedAnswer === after.questions.get(questionId)
    && item.approval?.by === 'owner' && given(item.approval.ref) && !Number.isNaN(Date.parse(item.approval.at)))
  const essayApproved = groupId => findings.some(({ ruleId, detail }) => (given(detail?.ownerRef) || given(detail?.coordinatorRef))
    && (ruleId === RECAPTURE_ESSAYS_RULE || detail.jsonPointer?.startsWith(`/groups/${after.essays.get(groupId)?.index}/`)))
  return [...differing(before.questions, after.questions).filter(questionId => !approved(questionId)),
    ...differing(before.essays, after.essays, (a, b) => letters(a?.text) === letters(b?.text)).filter(groupId => !essayApproved(groupId))]
}
