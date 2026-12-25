// A picture that can be drawn natively (a table, a calendar, a chart) is shown as a figure block
// (docs/architecture/figure-block.md): lines stay straight, text stays sharp, and lectures point at its parts.
// Owner 2026-12-24: what can be made native is made native; cutting the scan again is not enough.
// The sealed picture stays; taking the block away shows it again.
import { execFileSync } from 'node:child_process'
import { assertFigureBlock, figureBlockParts } from '../../shared/paper-canonical/figureBlock.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'

export const FIGURE_BLOCK_RULE = 'V3.figure-block'

const isText = value => typeof value === 'string' && value.trim().length > 0
const filled = value => Array.isArray(value) && value.length > 0

/**
 * detail: { mediaId, reason, block, textChecked: true, evidence?: [{ questionId, answer: [partId], wrong?: { A: [partId] } }] }.
 * `block` is the figure block, or the path of its JSON file (`readBlock`). `textChecked`: every word, number and shade
 * of the drawing was compared with the original page. `padRecut: true` adds white paper to an earlier, wider cut so it
 * has the shape of the block too (BUB-635: 巴蜀 2026-03 could not be sealed, 2026-12-24). Returns { reason } or the changed copies.
 */
export function planFigureBlock({ materialization, documents, readBlock, readFile }, { detail = {} }) {
  const { mediaId, reason, evidence = [] } = detail
  if (!isText(reason) || !/\p{Script=Han}/u.test(reason)) return { reason: '改动要写中文理由' }
  if (detail.textChecked !== true) return { reason: '图里的字、数字和深浅要先对着原页逐个核过，再写 textChecked: true' }
  const next = structuredClone(materialization)
  const media = next.media.find(entry => entry.mediaId === mediaId)
  if (media?.usage !== 'content' || media.kind !== 'figure') return { reason: '只有正文里的图能换成图形块，选项图和表格里的图不行' }
  if (media.textRegions) return { reason: '讲评按位置指着这张图里的字，换图形块要一起改，交人工' }
  let block
  try { block = isText(detail.block) ? readBlock(detail.block) : structuredClone(detail.block) } catch { return { reason: `图形块读不到：${detail.block}` } }
  try { assertFigureBlock(block, media) } catch (error) { return { reason: `图形块不合格：${error.message}` } }
  let padded = null
  if (detail.padRecut !== undefined) {
    if (detail.padRecut !== true) return { reason: 'padRecut 只能写 true' }
    if (media.displayVariant?.generator !== 'page-crop') return { reason: '只有重截过的图才需要补白' }
    try { padded = padToBlock(readFile(media.displayVariant.path), block.canvas) } catch { return { reason: `重截图读不到或不是 PNG：${media.displayVariant.path}` } }
    if (!padded) return { reason: '重截图和图形块的形状差太多，补白要超过 10%，交人工' }
    media.displayVariant = { ...media.displayVariant, sha256: padded.sha256, byteLength: padded.bytes.byteLength }
  }
  const redraw = media.figureBlock !== undefined
  media.figureBlock = block
  const parts = new Set(figureBlockParts(block).map(({ id }) => id))
  const lectures = structuredClone(documents)
  const changed = new Set()
  for (const entry of evidence) {
    const refused = pointAtParts(lectures, { mediaId, parts, ...entry }, changed)
    if (refused) return { reason: refused }
  }
  // A lecture that points at a part the new drawing no longer has would not open.
  const lost = redraw && [...regionIds(lectures, mediaId)].filter(id => !parts.has(id))
  if (lost?.length) return { reason: `讲评还指着图里没有的部分：${lost.join('、')}` }
  return { materialization: next, documents: lectures, lectures: [...changed], ...(padded && { picture: { path: media.displayVariant.path, bytes: padded.bytes } }) }
}

// A wider cut has another shape than the sealed picture, and a block has to fit both. White paper is added at the
// bottom or on the right, never taken away; every pixel of the cut keeps its place.
function padToBlock(bytes, canvas) {
  const [width, height] = execFileSync('magick', ['png:-', '-format', '%w %h', 'info:'], { input: bytes, encoding: 'utf8', stdio: 'pipe' }).split(' ').map(Number)
  const shape = canvas.width / canvas.height
  const size = width / height > shape ? [width, Math.round(width / shape)] : [Math.round(height * shape), height]
  if (size[0] > width * 1.1 || size[1] > height * 1.1) return null
  const out = execFileSync('magick', ['png:-', '-background', 'white', '-gravity', 'northwest', '-extent', size.join('x'),
    '-define', 'png:exclude-chunks=tEXt,zTXt,iTXt,tIME', 'png24:-'], { input: bytes, maxBuffer: 50 * 1024 * 1024 })
  return { bytes: out, sha256: sha256(out) }
}

function* regionIds(value, mediaId) {
  if (value === null || typeof value !== 'object') return
  if (value.mediaId === mediaId && value.regionId) yield value.regionId
  for (const child of Object.values(value)) yield* regionIds(child, mediaId)
}

// The question is answered from the picture, so its evidence is the parts of the picture; a sentence that
// only says 「see the calendar below」 stops standing in for them. The words of the notes stay as written.
function pointAtParts(documents, { mediaId, parts, questionId, answer, wrong = {} }, changed) {
  const named = [answer, ...Object.values(wrong)]
  if (!isText(questionId) || !named.every(filled)) return '讲评的依据要写 questionId、answer 和错项各自的部分'
  const unknown = named.flat().filter(id => !parts.has(id))
  if (unknown.length) return `图形块里没有这些部分：${unknown.join('、')}`
  const hits = Object.entries(documents).flatMap(([name, document]) => Object.values(document.groups ?? {})
    .filter(group => group.teachingContent?.annotations?.some(entry => entry.kind === 'answer-evidence' && entry.questionIds.includes(questionId)))
    .map(group => ({ name, document, annotations: group.teachingContent.annotations })))
  if (hits.length !== 1) return `讲评里找不到唯一一处 ${questionId} 的答案依据`
  const [{ name, document, annotations }] = hits
  const own = annotations.filter(entry => entry.kind === 'answer-evidence' && entry.questionIds.includes(questionId))
  if (own.length !== 1 || own[0].questionIds.length !== 1) return `${questionId} 的答案依据和别的题写在一起，交人工`
  const options = document.questions?.[questionId]?.optionAnalysis ?? []
  const correct = options.find(option => option.status === 'correct')
  if (!correct) return `${questionId} 没有选项讲评，只有选择题能指到图上`
  const wrongLabels = options.filter(option => option.status === 'wrong').map(option => option.label)
  const strange = Object.keys(wrong).filter(label => !wrongLabels.includes(label))
  if (strange.length) return `${questionId} 没有这些错项：${strange.join('、')}`
  const at = ids => ids.map(regionId => ({ mediaId, regionId }))
  own[0].sourceRanges = at(answer)
  // The translation has no picture: its range keeps the sentence that sends the reader there.
  correct.evidence = []
  // A wrong option that is not written this time keeps the mark it has.
  const kept = annotations.filter(entry => !(entry.kind === 'distractor-evidence' && entry.questionIds[0] === questionId && wrong[entry.optionLabel]))
  annotations.splice(0, annotations.length, ...kept, ...Object.entries(wrong).map(([label, ids]) => ({
    annotationId: `distractor-${questionId}:${label}`, kind: 'distractor-evidence', questionIds: [questionId], optionLabel: label,
    sourceRanges: at(ids), translationRanges: [],
  })))
  for (const option of options) if (wrong[option.label]) delete option.trapEvidence
  changed.add(name)
  return null
}
