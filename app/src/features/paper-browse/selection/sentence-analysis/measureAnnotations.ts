import { SENTENCE_LINE, packAnnotations } from './annotationLayout'
import type { AnnotationRow, LayoutMinimum } from './annotationLayout'

/** 没撑开的一行，从行顶到基线有多高。直接排一行来量：getComputedStyle().font 在站内页面上是空的，
    拿它去问画布会退成 10px 的系统字，撑开的那一行就矮几像素，胶囊压到上一行的划线（各系统差得还不一样）。 */
function measureBaseline(root: HTMLElement, scale: number) {
  const line = document.createElement('div')
  line.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;text-indent:0'
  line.textContent = 'x'
  const mark = line.appendChild(document.createElement('span'))
  mark.style.cssText = 'display:inline-block;width:0;height:0'
  root.appendChild(line)
  const height = (mark.getBoundingClientRect().bottom - line.getBoundingClientRect().top) / scale
  line.remove()
  return height
}

/** 词的底边到最低的一种划线（主语的第二道）底边，再留一点空。 */
const UNDERLINE = 8

const tokenKey = (token: HTMLElement) => token.dataset.saToken ?? `+${token.textContent}`

export function placeDecorations(root: HTMLElement, wrap: HTMLElement, reserve: HTMLElement | null, minimum: LayoutMinimum) {
  root.style.setProperty('--sa-label-max-width', `${root.offsetWidth}px`)
  const nodes = [...root.querySelectorAll<HTMLElement>('.sa-label-group, .sa-flag, .sa-restore-controls')]
  const markers = [...root.querySelectorAll<HTMLElement>('.sa-ink-connector')]
  for (const node of [...nodes, ...root.querySelectorAll<HTMLElement>('.sa-under')]) {
    node.style.transform = ''
  }
  const fontSize = Number.parseFloat(getComputedStyle(root).fontSize)
  // Measure from a stable baseline, never from the previous collision result.
  root.style.lineHeight = `${Math.max(minimum.line, fontSize * SENTENCE_LINE)}px`
  const tokens = [...root.querySelectorAll<HTMLElement>('[data-sa-token], [data-sa-inserted]')]
  const lifted = new Map(minimum.lifts)
  const scale = root.getBoundingClientRect().width / root.offsetWidth || 1
  const baseline = measureBaseline(root, scale)
  // 基线以上放一根不占宽的支柱，这一行就比平常多出 lift（sentenceAnalysis.css 的 --sa-lift）。
  const applyLifts = () => {
    for (const token of tokens) {
      const lift = lifted.get(tokenKey(token))
      if (lift) token.style.setProperty('--sa-lift', `${baseline + lift}px`)
      else token.style.removeProperty('--sa-lift')
    }
  }
  applyLifts()
  for (const region of root.querySelectorAll<HTMLElement>('.sa-local-restore')) {
    delete region.dataset.wrap
    // white-space is inherited: nowrap here keeps the region whole; only a
    // region longer than a full line may break inside.
    if (region.getBoundingClientRect().width > root.getBoundingClientRect().width) region.dataset.wrap = ''
  }
  const origin = root.getBoundingClientRect()
  const width = root.offsetWidth
  const bindings = new Map<number, { node: HTMLElement; anchor: HTMLElement }>()
  const rows: AnnotationRow[] = []
  const firstWords = new Map<AnnotationRow, HTMLElement>()
  for (const token of tokens) {
    for (const [piece, rect] of [...token.getClientRects()].entries()) {
      const top = (rect.top - origin.top) / scale
      let row = rows.find(item => Math.abs(item.top - top) < 3)
      if (!row) { row = { top, textBottom: 0, boxes: [], markers: [], entries: [] }; rows.push(row) }
      // 补出来的词会自己换行；支柱要挂在从这一行起头的词上，不然撑开的是上一行。
      if (!piece && !firstWords.has(row)) firstWords.set(row, token)
      // Selecting a structure draws a range line under words that had none;
      // keep room for it always so the selection never reopens the leading.
      const bottom = (rect.bottom - origin.top) / scale - row.top + UNDERLINE
      row.textBottom = Math.max(row.textBottom, bottom)
      row.boxes.push({ left: (rect.left - origin.left) / scale, right: (rect.right - origin.left) / scale,
        top: top - row.top, bottom })
    }
  }
  rows.sort((a, b) => a.top - b.top)
  // Connector markers stay pinned to their words. Reserve their full hit area
  // before packing movable difficulty labels, including labels on nearby words.
  for (const marker of markers) {
    const anchor = marker.closest<HTMLElement>('[data-sa-token]')
    if (!anchor) continue
    const anchorTop = (anchor.getBoundingClientRect().top - origin.top) / scale
    const row = rows.find(item => Math.abs(item.top - anchorTop) < 3)
    if (!row) continue
    const rect = marker.getBoundingClientRect()
    const box = { left: (rect.left - origin.left) / scale, right: (rect.right - origin.left) / scale,
      top: (rect.top - origin.top) / scale - row.top, bottom: (rect.bottom - origin.top) / scale - row.top }
    row.markers.push(box)
    row.boxes.push(box)
  }
  for (const node of nodes) {
    const anchor = node.closest<HTMLElement>('[data-sa-token]')
      || node.closest('.sa-local-restore')?.querySelector<HTMLElement>('[data-sa-token], [data-sa-inserted]')
    if (!anchor) continue
    const rect = node.getBoundingClientRect()
    const token = anchor.getBoundingClientRect()
    const row = rows.find(item => Math.abs(item.top - (token.top - origin.top) / scale) < 3)
    if (!row) continue
    const groupWidth = rect.width / scale
    const natural = Math.max(0, Math.min((rect.left - origin.left) / scale, width - groupWidth))
    const id = bindings.size
    bindings.set(id, { node, anchor })
    row.entries.push({ id, x: natural, natural, y: 0, width: groupWidth, height: rect.height / scale,
      above: !node.classList.contains('sa-flag') })
  }
  const plan = packAnnotations(rows, width, fontSize, minimum)
  root.style.lineHeight = `${plan.lineHeight}px`
  if (!minimum.locked) {
    plan.lifts.forEach((lift, index) => {
      const word = firstWords.get(rows[index])
      if (lift > 0 && word) lifted.set(tokenKey(word), Math.max(lift, lifted.get(tokenKey(word)) ?? 0))
    })
    applyLifts()
  }
  wrap.style.paddingTop = `${plan.paddingTop}px`
  const fresh = root.getBoundingClientRect()
  // Read all final coordinates before writing transforms. Transforms do not
  // participate in inline layout, so this preserves the existing placements.
  const placements = plan.entries.map(entry => {
    const { node, anchor } = bindings.get(entry.id)!
    const anchorRect = anchor.getBoundingClientRect()
    const rect = node.getBoundingClientRect()
    return { node, transform: `translate(${(fresh.left - rect.left) / scale + entry.x}px, ${(anchorRect.top - rect.top) / scale + entry.y}px)` }
  })
  for (const { node, transform } of placements) node.style.transform = transform
  if (reserve) {
    const lastBottom = Math.max(fresh.bottom, ...[...nodes, ...markers].map(node => node.getBoundingClientRect().bottom))
    // The last line's lower half-leading already holds its underlines; only
    // flags that hang past the line box need extra room before the detail row.
    const overflow = (lastBottom - fresh.bottom) / scale
    reserve.style.marginTop = `${overflow > 0 ? overflow + 6 : 0}px`
  }
  return lifted
}
