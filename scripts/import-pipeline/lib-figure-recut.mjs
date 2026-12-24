// BUB-635: the import cuts evidence pictures at 144 ppi while most scans hold 267 to 344. Every figure
// gets a display version cut again at the resolution of its own page, in the same frame; the evidence
// crop stays. `figureDecisions` is what the done sheet reads (signals/figure-decisions.json).
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { DRAWN_DENSITY, MAX_DENSITY, cleanPicturePath, pageHoldsMark, pagePictures, planCleanPicture, scanDensity } from './lib-clean-picture.mjs'
import { contextPicture, cutSides, edgeShares, grayPage } from './lib-figure-edges.mjs'

export const FIGURE_DECISIONS_FILE = 'signals/figure-decisions.json'
export const FIGURE_OWNER_REFS_FILE = 'signals/figure-owner-refs.json'
// batch-run recognises the stop by this opening.
export const FIGURES_LOOK = '题图要看一遍'
const FIGURES_PER_SHEET = 3
// A picture smaller than this share of the frame is an icon in it, not the figure.
const PICTURE_SHARE = 0.25

export const contentFigures = materialization => (materialization.media ?? []).filter(media => media.usage === 'content' && media.kind === 'figure')
export const shownSha256 = media => media.displayVariant?.sha256 ?? media.sha256

/** Names exactly what a person looked at: any other frame or picture gives another digest. */
export const figureBatchDigest = materialization => digestJson(contentFigures(materialization)
  .map(media => ({ mediaId: media.mediaId, region: media.extraction?.region ?? null, shownSha256: shownSha256(media),
    ...(media.figureBlock ? { figureBlockDigest: digestJson(media.figureBlock) } : {}) })))

// null on a page of vectors, which can be drawn at any resolution. Poppler does not say where a picture
// stands, so any picture large enough to be the figure counts, and the lowest one decides.
function sourcePpi(pdfBytes, { page, region }) {
  const placed = pagePictures(pdfBytes, page)
  const scan = scanDensity(placed)
  if (scan) return scan
  const width = region.width * placed.width, area = width * region.height * placed.height
  // A page may also be scanned in thin strips, each wider than the figure.
  const large = placed.pictures.filter(picture => picture.width * picture.height >= area * PICTURE_SHARE || picture.width >= width)
  return large.length ? Math.round(Math.min(...large.map(({ x, y }) => Math.max(x, y)))) : null
}

const pictureWidth = bytes => Number(execFileSync('magick', ['-', '-format', '%w', 'info:'], { input: bytes, encoding: 'utf8' }))

// An approved cut keeps no record of its range. Painting over the mark in the frame of the figure again gives its name if that is what it is.
function erasedInFrame({ materialization, evidence, pdfBytes, media: { mediaId, displayVariant } }) {
  const plain = structuredClone(materialization)
  delete plain.media.find(entry => entry.mediaId === mediaId).displayVariant
  return planCleanPicture({ materialization: plain, evidence, sourceBytes: () => pdfBytes },
    { detail: { mediaId, reason: '核对盖过标记的图', eraseMark: true, ownerRef: '-' } }).path === displayVariant.path
}

function figureUse(materialization, mediaId) {
  const holds = (node, test) => Boolean(node) && typeof node === 'object' && (test(node) || Object.values(node).some(child => holds(child, test)))
  if (holds(materialization.groups, node => node.figure?.mediaId === mediaId)) return 'option'
  return holds(materialization.groups, node => node.kind === 'media_ref' && node.mediaId === mediaId) ? 'table-cell' : 'content'
}

/**
 * Cuts every figure again. `sourceBytes(document)` gives the sealed PDF, `readFile(path)` a kept picture,
 * `edgeReason(media)` the written reason for a frame that seems to cut the drawing, `ownCuts` the digests of
 * cuts this step made before, also in a frame that has changed since.
 * Returns { materialization, files, figures, narrow, refused }; `narrow` are frames that cut the drawing
 * without a written reason, `refused` Chinese lines about figures that cannot be cut.
 */
export function planFigureRecut({ materialization, evidence, sourceBytes, readFile, edgeReason = () => null, ownCuts = [] }) {
  let next = materialization
  const files = [], figures = [], narrow = [], refused = []
  const pages = new Map()
  for (const media of contentFigures(materialization)) {
    const { mediaId, extraction } = media
    const figure = { mediaId, page: extraction?.page ?? null, use: figureUse(materialization, mediaId), method: 'keep',
      sourcePpi: null, shownPpi: null, originalSha256: media.sha256, shownSha256: shownSha256(media),
      textCheck: media.displayVariant?.textCheck ?? null, markErased: false, edgesChecked: false, edgeReason: null }
    figures.push(figure)
    if (extraction?.kind !== 'pdf_crop') continue
    const { documentId, page, region } = extraction
    const pdfBytes = new Uint8Array(sourceBytes(materialization.documents.find(entry => entry.documentId === documentId)))
    const key = `${documentId}#${page}`
    if (!pages.has(key)) pages.set(key, grayPage(pdfBytes, page))
    const variant = media.displayVariant
    // A redrawn picture, or a cut whose range or mark somebody approved, is not replaced.
    const approved = variant && variant.path !== cleanPicturePath(mediaId, region) && !ownCuts.includes(variant.sha256)
    const cut = cutSides(edgeShares(pages.get(key), region))
    figure.edgesChecked = !approved
    if (cut && !approved) {
      figure.edgeReason = edgeReason(media)
      if (!figure.edgeReason) narrow.push({ page, mediaId, extraction, cut })
    }
    figure.sourcePpi = sourcePpi(pdfBytes, extraction)
    if (approved) {
      figure.method = variant.generator === 'page-crop' ? 'recut' : 'redraw'
      // The approved range may be wider than the frame, so this can only read high for a cut.
      const ppi = Math.round(pictureWidth(readFile(variant.path)) / (region.width * pagePictures(pdfBytes, page).width))
      const erased = figure.method === 'recut' && erasedInFrame({ materialization, evidence, pdfBytes, media })
      figure.edgesChecked = erased && !cut
      figure.edgeReason = !erased ? '批准的图没有记下它在原页上的范围，量不出边线' : cut ? `批准的图${cut}还接着画` : null
      // In another range nobody wrote down whether a mark was painted over, so any mark on the page asks for the source.
      figure.markErased = figure.method === 'recut' && (erased || pageHoldsMark(evidence, extraction))
      figure.shownPpi = figure.method === 'recut' ? Math.min(ppi, figure.sourcePpi ?? ppi) : ppi
      continue
    }
    // planCleanPicture cuts a figure once. An earlier cut from here is dropped first; it never changed the printed width.
    if (variant) {
      next = structuredClone(next)
      delete next.media.find(entry => entry.mediaId === mediaId).displayVariant
    }
    const plan = planCleanPicture({ materialization: next, evidence, sourceBytes: () => pdfBytes },
      { detail: { mediaId, reason: '按原卷分辨率重截', region } })
    if (plan.reason) { refused.push(`第 ${page} 页 ${mediaId}：${plan.reason}`); continue }
    next = plan.materialization
    files.push({ path: plan.path, bytes: plan.bytes })
    Object.assign(figure, { method: 'recut', shownPpi: Math.min(MAX_DENSITY, figure.sourcePpi ?? DRAWN_DENSITY),
      shownSha256: shownSha256(next.media.find(entry => entry.mediaId === mediaId)) })
  }
  return { materialization: next, files, figures, narrow, refused }
}

/**
 * Writes the pictures to look at into `directory`, a few figures each, and returns their names: the page around
 * the frame on the left, what readers will see on the right.
 */
export function writeFigureSheets({ materialization, sourceBytes, readFile, directory }) {
  const figures = contentFigures(materialization).filter(media => media.extraction?.kind === 'pdf_crop')
  const names = []
  for (let start = 0; start < figures.length; start += FIGURES_PER_SHEET) {
    const rows = figures.slice(start, start + FIGURES_PER_SHEET).map(({ extraction, displayVariant }, index) => {
      const pdfBytes = new Uint8Array(sourceBytes(materialization.documents.find(entry => entry.documentId === extraction.documentId)))
      const sides = [contextPicture(pdfBytes, extraction.page, extraction.region), readFile(displayVariant.path)].map((bytes, side) => {
        const file = path.join(directory, `part-${index}-${side}.png`)
        writeFileSync(file, bytes)
        return file
      })
      return ['(', ...sides.flatMap(file => ['(', file, '-background', 'white', '-alpha', 'remove', '-resize', '1000x800>', '-bordercolor', '#888', '-border', '6', ')']), '-background', '#888', '+append', ')']
    })
    const name = `sheet-${names.length + 1}.png`
    execFileSync('magick', [...rows.flat(), '-background', '#888', '-append', path.join(directory, name)])
    for (const file of readdirSync(directory)) if (file.startsWith('part-')) rmSync(path.join(directory, file))
    names.push(name)
  }
  return names
}

// A message of the Owner: its id, or a link to it, and nothing else.
export const OWNER_MESSAGE = /^(?:https:\/\/claude\.ai\/\S*)?cmsg_[A-Za-z0-9]{20,}$/u

/**
 * signals/figure-owner-refs.json, written by hand: { schemaVersion: 'figure-owner-refs-v1', figures: [{ mediaId, shownSha256, ownerRef?, keepCut?, edges? }] }.
 * `ownerRef` is the Owner's message about this picture, `keepCut` why it stays a cut of the page although nothing else could be made of it
 * (a photo, say), `edges` what somebody saw on the source page where no edge could be measured.
 * Both stand for the exact picture, so another sha256 needs them again. Returns what is wrong with the file, or null.
 */
export function figureOwnerRefsProblem(file) {
  if (file?.schemaVersion !== 'figure-owner-refs-v1' || !Array.isArray(file.figures)) return '要写 schemaVersion: "figure-owner-refs-v1" 和 figures'
  for (const [index, entry] of file.figures.entries()) {
    const at = `第 ${index + 1} 条`
    if (typeof entry?.mediaId !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(entry.shownSha256)) return `${at}要写 mediaId 和 shownSha256（sha256: 开头）`
    if (entry.ownerRef === undefined && entry.edges === undefined) return `${at}没写 ownerRef，也没写 edges`
    if (entry.ownerRef !== undefined && !OWNER_MESSAGE.test(entry.ownerRef)) return `${at}的 ownerRef 只写 Owner 本人那条消息的编号（cmsg_…）或链接`
    if (entry.keepCut !== undefined && !(entry.ownerRef && /\p{Script=Han}/u.test(entry.keepCut))) return `${at}写 keepCut（保留重截图）要有 Owner 点头的 ownerRef，并用中文写理由`
    if (entry.edges !== undefined && !/\p{Script=Han}/u.test(entry.edges)) return `${at}的 edges 要用中文写对着原页看到什么`
  }
  return null
}

function decide({ method, ownerRef, keepCut, markErased }) {
  if (method === 'figure-block') return ['final', '学生看到的是按原卷画的图形块，原图留底']
  if (method === 'vector') return ['final', '学生看到的是照原卷画的矢量图，原图留底']
  if (method === 'keep') return ['pending', '这张图不是从原卷 PDF 截的，这一步量不出清晰度']
  if (method === 'redraw') return ownerRef ? ['final', '用的是模型重出的图'] : ['waiting-owner', '用了重画版，还没写 Owner 同意的出处']
  if (markErased && !ownerRef) return ['waiting-owner', '这一页有公众号标记，批准过的图可能盖过它，还没写 Owner 同意的出处']
  // Owner 2026-12-24: a cut from the page, however sharp, is not a finished figure.
  if (!keepCut) return ['pending', '只重截，还没做成原生或高清']
  return ['final', `Owner 同意保留重截图：${keepCut}`]
}

/** Why the Owner lets this figure stay a cut of the page, or null. */
export const keptCut = (ownerRefs, { mediaId, shownSha256: shown }) => ownerRefs?.figures.find(entry => entry.mediaId === mediaId && entry.shownSha256 === shown)?.keepCut ?? null

/** Decisions with what signals/figure-owner-refs.json says about the same pictures; the others stay as they are. */
export function applyOwnerRefs(decisions, ownerRefs) {
  return { ...decisions, figures: decisions.figures.map(figure => {
    const entry = ownerRefs.figures.find(({ mediaId, shownSha256: shown }) => mediaId === figure.mediaId && shown === figure.shownSha256)
    if (!entry) return figure
    const ownerRef = entry.ownerRef ?? figure.ownerRef
    const keepCut = figure.method === 'recut' ? entry.keepCut : undefined
    const [status, reason] = decide({ ...figure, ownerRef, keepCut })
    const edges = entry.edges && !figure.edgesChecked ? `对着原页看过：${entry.edges}` : /；边线：(.*)$/su.exec(figure.reason)?.[1]
    return { ...figure, status, edgesChecked: figure.edgesChecked || Boolean(entry.edges), reason: edges ? `${reason}；边线：${edges}` : reason, ownerRef, ...(keepCut ? { keepCut } : {}) }
  }) }
}

/** Figures of the paper without a final decision about the very picture readers will see. */
export function unfinishedFigures(materialization, decisions) {
  return contentFigures(materialization).flatMap(media => {
    const figure = decisions?.figures.find(entry => entry.mediaId === media.mediaId)
    const at = reason => [`${figure?.page ? `第 ${figure.page} 页 ` : ''}${media.mediaId}：${reason}`]
    if (!figure) return at('没有处理结论（signals/figure-decisions.json）')
    if (figure.shownSha256 !== shownSha256(media) || (figure.figureBlockDigest ?? null) !== (media.figureBlock ? digestJson(media.figureBlock) : null)) return at('图在写结论之后换过')
    if (figure.method === 'recut' && !(figure.keepCut && figure.ownerRef)) return at('只重截，还没做成原生或高清')
    return figure.status === 'final' ? [] : at(figure.reason)
  })
}

/** What keeps the paper in `paperDir` from being submitted, or null. */
export function figureSubmitProblem(paperDir, paperId) {
  const read = file => JSON.parse(readFileSync(path.join(paperDir, file), 'utf8'))
  const open = unfinishedFigures(read('materialization/nck1-source-materialization-v1.json'), existsSync(path.join(paperDir, FIGURE_DECISIONS_FILE)) ? read(FIGURE_DECISIONS_FILE) : null)
  return open.length ? `题图没处理完，不能送审：\n${open.join('\n')}\n只缺 Owner 出处的，写好 ${FIGURE_OWNER_REFS_FILE} 再运行 fast-import.mjs after-proofread ${paperId}；图还要做的，加 --redo-from figure-recut，做法见 docs/import/figure-drawing.md。本机预览过的先 reopen` : null
}

/** signals/figure-decisions.json. The fields are agreed with the done sheet (BUB-626).
 *  Figure blocks are added after the cut, so they are read from `media` when this is written; `drawn` are the
 *  drawings installed in place of the cuts (lib-figure-drawing.mjs). */
export function figureDecisions({ paperId, sourceDigest, candidateDigest, checkedAt, figures, media = [], drawn = [] }) {
  const shownNow = figures.map(figure => {
    const drawing = drawn.find(entry => entry.mediaId === figure.mediaId)
    return drawing ? { ...figure, method: drawing.method, shownPpi: drawing.shownPpi, shownSha256: drawing.shownSha256, textCheck: 'verified', ownerRef: drawing.ownerRef } : figure
  })
  return { schemaVersion: 'figure-decisions-v1', paperId, sourceDigest, candidateDigest, checkedAt,
    figures: shownNow.map(({ mediaId, page, use, method: cut, sourcePpi: source, shownPpi, originalSha256, shownSha256: shown, textCheck = null, markErased = false, edgesChecked, edgeReason, ownerRef = null }) => {
      const block = media.find(entry => entry.mediaId === mediaId)?.figureBlock
      const method = block ? 'figure-block' : cut
      const [status, reason] = decide({ method, ownerRef, markErased: markErased && cut === 'recut' })
      return { mediaId, page, use, method, status, sourcePpi: source, shownPpi, originalSha256, shownSha256: shown, figureBlockDigest: block ? digestJson(block) : null,
        edgesChecked, textChecked: method === 'recut' || (['redraw', 'vector'].includes(method) && textCheck === 'verified'),
        ...(markErased && method === 'recut' ? { markErased } : {}), reason: edgeReason ? `${reason}；边线：${edgeReason}` : reason, ownerRef }
    }),
    replaced: [] }
}
