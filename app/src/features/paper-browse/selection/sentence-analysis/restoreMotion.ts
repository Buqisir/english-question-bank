import { Component } from 'react'

/**
 * 「还原」的动法：先让，再走，后到，三拍共用一个钟。
 *  - 让：要拿掉的词、要换地方的词，连同底色、划线、标签在原处淡出。
 *  - 走：留在同一行、先后没变的词平移过去，起步和停下都慢。
 *  - 到：换了行或换了先后的词、补出来的词，在落点淡进来。
 * 只有不会撞上别的词才平移，所以整段里没有两个词叠在一起，也没有词斜着飞过别的行。
 */
const RESTORE_MS = 820
/** 走得远的多给一点时间：超过 200px 起每像素加 0.6ms，最多到 1080ms，快慢感觉才一样。 */
const FAR = 200
const FAR_MS = 0.6
const FAR_MAX_MS = 1080
/** 走得远时后到的词再等一等，等前面的词差不多停稳。 */
const FAR_IN_START = 0.74
const EASE_IN_OUT = 'cubic-bezier(0.45, 0, 0.25, 1)'
/** 让：占前 38%。 */
const OUT_END = 0.38
/** 走：等要走的词淡下去一半再动身。 */
const HOLD = 0.16
/** 到：后 44%，这时要走的词已经让开。 */
const IN_START = 0.56
/** 两个词上下差不到大半个字高，算同一行。 */
const SAME_LINE = 0.7

export type SentenceSnapshot = {
  node: HTMLElement
  box: DOMRect
  /** 在屏幕上的先后。 */
  order: number[]
  tokens: Map<number, DOMRect>
}

type SnapshotProps = { layoutKey: string; take: () => void }

/** 换句序之前那一刻照原样留个底：只有这个时候，旧的词、标签和划线还都在。 */
export class BeforeReorder extends Component<SnapshotProps> {
  getSnapshotBeforeUpdate(previous: SnapshotProps) {
    if (previous.layoutKey !== this.props.layoutKey) this.props.take()
    return null
  }

  componentDidUpdate() {}

  render() {
    return null
  }
}

const tokenNodes = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[data-sa-token]')]

export function takeSnapshot(root: HTMLElement): SentenceSnapshot {
  const nodes = tokenNodes(root)
  const tokens = new Map<number, DOMRect>()
  for (const node of nodes) {
    const rect = node.getClientRects()[0]
    if (rect) tokens.set(Number(node.dataset.saToken), rect)
  }
  return { node: root.cloneNode(true) as HTMLElement, box: root.getBoundingClientRect(), order: [...tokens.keys()], tokens }
}

/** Which printed line each word sits on. A line can move up or down as a whole when its labels change; its words stay on it. */
function lineOf(rects: Map<number, DOMRect>) {
  const lines: Array<{ top: number; height: number }> = []
  for (const { top, height } of [...rects.values()].sort((a, b) => a.top - b.top)) {
    const last = lines.at(-1)
    if (!last || top - last.top > height * SAME_LINE) lines.push({ top, height })
  }
  return new Map([...rects].map(([index, rect]) => [index, lines.findLastIndex(line => rect.top >= line.top - 0.5)]))
}

/** The widest set of words that keep their order: these glide, the ones that pass others do not. */
function inOrder(words: Array<{ index: number; from: number; width: number }>) {
  const best = words.map(word => word.width)
  const back = words.map(() => -1)
  let last = -1
  words.forEach((word, at) => {
    for (let prior = 0; prior < at; prior += 1) {
      if (words[prior].from < word.from && best[prior] + word.width > best[at]) {
        best[at] = best[prior] + word.width
        back[at] = prior
      }
    }
    if (last < 0 || best[at] > best[last]) last = at
  })
  const kept = new Set<number>()
  for (let at = last; at >= 0; at = back[at]) kept.add(words[at].index)
  return kept
}

function ghostOf(snapshot: SentenceSnapshot, root: HTMLElement, host: HTMLElement, leaving: (index: number) => boolean) {
  const ghost = snapshot.node
  const hostBox = host.getBoundingClientRect()
  const scale = host.offsetWidth ? hostBox.width / host.offsetWidth : 1
  ghost.classList.add('sa-sentence-ghost')
  for (const name of ['tabindex', 'role', 'aria-label', 'data-sa-moving']) ghost.removeAttribute(name)
  ghost.setAttribute('aria-hidden', 'true')
  ghost.dataset.saDecoration = ''
  ghost.setAttribute('inert', '')
  Object.assign(ghost.style, {
    left: `${(snapshot.box.left - hostBox.left) / scale}px`,
    top: `${(snapshot.box.top - hostBox.top) / scale}px`,
    width: `${snapshot.box.width / scale}px`,
  })
  const standing = new Set([...root.querySelectorAll<HTMLElement>('[data-sa-label], [data-sa-flag]')].map(labelKey))
  const shown = new Set([...ghost.querySelectorAll<HTMLElement>('[data-sa-label], [data-sa-flag]')].map(labelKey))
  for (const label of root.querySelectorAll<HTMLElement>('[data-sa-label], [data-sa-flag]')) {
    // Regrouping mounts the same capsule anew; it was there all along, so it does not fade in again.
    if (shown.has(labelKey(label))) label.style.animation = 'none'
  }
  for (const token of tokenNodes(ghost)) {
    const goes = leaving(Number(token.dataset.saToken))
    if (!goes) token.style.visibility = 'hidden'
    // A capsule whose words stay but which itself is gone fades with the rest.
    for (const label of token.querySelectorAll<HTMLElement>('[data-sa-label], [data-sa-flag]')) {
      if (!goes && !standing.has(labelKey(label))) label.style.visibility = 'visible'
    }
  }
  ghost.querySelectorAll('.sa-guides').forEach(node => node.remove())
  ghost.querySelectorAll<HTMLElement>('.sa-gap').forEach(node => { node.style.visibility = 'hidden' })
  // Washes and strokes run under many words; only the stretch under a leaving
  // word is left here, the rest rides with its words in the live sentence.
  const cuts = [...snapshot.tokens].filter(([index]) => leaving(index)).map(([index, rect]) => {
    const next = snapshot.tokens.get(snapshot.order[snapshot.order.indexOf(index) + 1])
    const right = next && Math.abs(next.top - rect.top) < rect.height * SAME_LINE ? next.left : rect.right + 4
    const [left, top, end, bottom] = [rect.left - 4 - snapshot.box.left, rect.top - 6 - snapshot.box.top,
      Math.max(right, rect.right) - snapshot.box.left, rect.bottom + 10 - snapshot.box.top].map(value => value / scale)
    return `M${left} ${top}H${end}V${bottom}H${left}Z`
  })
  for (const layer of ghost.querySelectorAll<SVGElement>('.sa-underlay, .sa-relations')) {
    layer.style.clipPath = cuts.length ? `path('${cuts.join('')}')` : 'inset(100%)'
  }
  return ghost
}

const labelKey = (node: HTMLElement) => node.dataset.saLabel || node.dataset.saFlag || ''

/** Plays the change from the snapshot to what the sentence shows now. Returns a stop, or null when nothing moved. */
export function playReorder(root: HTMLElement, host: HTMLElement, snapshot: SentenceSnapshot, onDone: () => void) {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || typeof root.animate !== 'function') return null
  const pieces = [...root.querySelectorAll<HTMLElement>('[data-sa-token], .sa-inserted')]
  const place = new Map(snapshot.order.map((index, at) => [index, at]))
  const words = pieces.flatMap((node) => {
    const index = node.dataset.saToken === undefined ? -1 : Number(node.dataset.saToken)
    const after = node.getClientRects()[0]
    return index >= 0 && after ? [{ node, index, after, before: snapshot.tokens.get(index) }] : []
  })
  const oldLine = lineOf(snapshot.tokens)
  const newLine = lineOf(new Map(words.map(({ index, after }) => [index, after])))
  const gliding = inOrder(words.filter(({ index }) => oldLine.get(index) === newLine.get(index)).map(({ index, after }) => ({ index, from: place.get(index) as number, width: after.width })))
  // 前面换了词的标点不自己走：一个句号单独横穿整行，看着像飞虫。它在落点淡进来。
  words.forEach(({ index, node }, at) => {
    const before = snapshot.order[(place.get(index) ?? 0) - 1]
    if (/^[\p{P}]+$/u.test(node.firstChild?.textContent || '') && before !== words[at - 1]?.index) gliding.delete(index)
  })
  const farthest = Math.max(0, ...words.map(({ index, after, before }) => (gliding.has(index) && before ? Math.abs(before.left - after.left) : 0)))
  const duration = Math.round(Math.min(FAR_MAX_MS, RESTORE_MS + Math.max(0, farthest - FAR) * FAR_MS))
  const inStart = IN_START + (FAR_IN_START - IN_START) * (duration - RESTORE_MS) / (FAR_MAX_MS - RESTORE_MS)
  const timing: KeyframeAnimationOptions = { duration, easing: 'linear', fill: 'both' }
  const animations: Animation[] = []
  const arrive = (node: HTMLElement) => {
    node.dataset.saArrive = ''
    animations.push(node.animate([
      { opacity: 0 }, { opacity: 0, offset: inStart, easing: 'ease-out' }, { opacity: 1 },
    ], timing))
  }
  for (const { node, index, after, before } of words) {
    if (!gliding.has(index) || !before) {
      arrive(node)
      continue
    }
    // 对右边：句首的词换成大写会宽几像素，多出来的那点朝外，不挤后面的词。
    const dx = before.right - after.right
    const dy = (before.top + before.bottom - after.top - after.bottom) / 2
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue
    node.dataset.saMove = ''
    // A relative offset moves the inline word as it stands. Transform would
    // need inline-block, whose taller box shifted every capsule and marker
    // measured from it for the length of the move.
    animations.push(node.animate([
      { left: `${dx}px`, top: `${dy}px` },
      { left: `${dx}px`, top: `${dy}px`, offset: HOLD, easing: EASE_IN_OUT },
      { left: '0px', top: '0px', offset: 0.86 },
      { left: '0px', top: '0px' },
    ], timing))
  }
  for (const node of pieces) if (node.dataset.saToken === undefined) arrive(node)

  const ghost = ghostOf(snapshot, root, host, index => !gliding.has(index))
  // Under the live words, so a frame or wash that is leaving never covers one that stays.
  root.before(ghost)
  animations.push(ghost.animate([{ opacity: 1, easing: 'ease-in-out' }, { opacity: 0, offset: OUT_END }, { opacity: 0 }], timing))

  const clear = () => {
    for (const animation of animations) animation.cancel()
    for (const { node } of words) {
      delete node.dataset.saMove
      delete node.dataset.saArrive
    }
    ghost.remove()
    delete root.dataset.saMoving
  }
  // Washes and underlines read this to ride along (RelationLayer).
  root.dataset.saMoving = ''
  const finish = window.setTimeout(() => { clear(); onDone() }, duration + 20)
  return () => { window.clearTimeout(finish); clear() }
}
