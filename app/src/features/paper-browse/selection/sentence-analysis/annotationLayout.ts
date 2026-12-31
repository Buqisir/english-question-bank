// Measured geometry in, positions out. No DOM, React state, or grammar decisions.
// Clearance between the card head and whatever sits highest above the first row.
export const LABEL_TOP_SPACE = 8
/** 行距的起点（字号的倍数）；标签挤的那一行再单独撑开。原来 3.15，而且一处挤整句都撑。 */
export const SENTENCE_LINE = 2.3
export type Box = { left: number; right: number; top: number; bottom: number }
export type AnnotationEntry = {
  id: number; x: number; natural: number; y: number; width: number; height: number; above: boolean
}
export type AnnotationRow = { top: number; textBottom: number; boxes: Box[]; markers: Box[]; entries: AnnotationEntry[] }
/** lifts：某一行要多撑开的高度，记在那一行的第一个词上（measureAnnotations.ts）。 */
export type LayoutMinimum = { top: number; line: number; locked: boolean; lifts?: Map<string, number> }

/** Keep reading order while sharing a little movement between neighbours. */
function fitLane(entries: AnnotationEntry[], width: number) {
  const shift = 48
  const ordered = [...entries].sort((a, b) => a.natural - b.natural)
  const earliest: number[] = []
  let edge = 0
  for (const entry of ordered) {
    const left = Math.max(edge, entry.natural - shift)
    if (left > Math.min(width - entry.width, entry.natural + shift)) return null
    earliest.push(left)
    edge = left + entry.width + 4
  }
  // Work back toward the words, reserving the feasible space to the left.
  // Compute everything before applying it: a failed fit leaves the lane alone.
  const positions = new Map<AnnotationEntry, number>()
  edge = width
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const entry = ordered[index]
    const left = Math.max(earliest[index], Math.min(entry.natural, edge - entry.width))
    positions.set(entry, left)
    edge = left - 4
  }
  return positions
}

const ROW_CLEARANCE = 3
/** 标签离自己的词，总要比离别的行近：难点标签和自己的词隔 10px，和下一行就要隔得更多。 */
const CHIP_CLEARANCE = 11
/** 三角连接符点得到的范围比画出来的大，难点标签让开的是整个范围。 */
const MARKER_GAP = 6
const closeAcross = (upper: Box, lower: Box) => upper.left < lower.right + 4 && upper.right > lower.left - 4

/**
 * One crowded spot used to open the leading of every line. Before that, a
 * capsule and the difficulty label on the line above it step sideways within
 * the usual coordination allowance.
 */
function easeAcrossRows(rows: AnnotationRow[], placed: Map<AnnotationEntry, Box>, width: number, base: number) {
  const LIMIT = 48
  const entryOf = new Map([...placed].map(([entry, box]) => [box, entry]))
  const movable = new Set(entryOf.keys())
  const need = (upper: Box, lower: Box) => closeAcross(upper, lower) ? upper.bottom - lower.top + ROW_CLEARANCE : 0
  for (let index = 1; index < rows.length; index += 1) {
    const upperRow = rows[index - 1]
    const lowerRow = rows[index]
    // Words fill the whole line, so the leading they require against anything
    // is unavoidable; sideways steps only resolve label-against-label clashes.
    const words = (row: AnnotationRow) => new Set(row.boxes.filter(box => !movable.has(box) && !row.markers.includes(box)))
    const upperWords = words(upperRow)
    const lowerWords = words(lowerRow)
    let line = base
    for (const upper of upperRow.boxes) for (const lower of lowerRow.boxes) {
      if (upperWords.has(upper) || lowerWords.has(lower)) line = Math.max(line, need(upper, lower))
    }
    const conflicts = (entry: AnnotationEntry, box: Box) => (entry.above ? upperRow : lowerRow).boxes
      .filter(other => other !== box && (entry.above ? need(other, box) : need(box, other)) > line)
    const free = (entry: AnnotationEntry, box: Box) => (entry.above ? lowerRow : upperRow).boxes.every(other => other === placed.get(entry)
      || !(box.left < other.right + 4 && other.left < box.right + 4 && box.top < other.bottom + 2 && other.top < box.bottom + 2))
    const fits = (entry: AnnotationEntry, x: number) => x >= 0 && x + entry.width <= width && Math.abs(x - entry.natural) <= LIMIT
    const move = (entry: AnnotationEntry, x: number) => {
      const own = placed.get(entry)!
      entry.x = x
      own.left = x
      own.right = x + entry.width
    }
    const candidates = [...entryOf].filter(([box, entry]) => movable.has(box)
      && (entry.above ? lowerRow.entries.includes(entry) : upperRow.entries.includes(entry)))
    for (const [own, entry] of candidates) {
      const current = conflicts(entry, own)
      if (!current.length) continue
      const x = current.flatMap(other => [other.right + 4, other.left - 4 - entry.width])
        .sort((a, b) => Math.abs(a - entry.natural) - Math.abs(b - entry.natural))
        .find(value => fits(entry, value) && free(entry, { ...own, left: value, right: value + entry.width })
          && !conflicts(entry, { ...own, left: value, right: value + entry.width }).length)
      if (x !== undefined) { move(entry, x); continue }
      // A capsule and a difficulty label that clash may each give half.
      const partner = current.length === 1 ? entryOf.get(current[0]) : undefined
      if (!partner) continue
      const other = current[0]
      const start = { mine: entry.x, theirs: partner.x }
      const totals = [other.right + 4 - own.left, other.left - 4 - own.right].sort((a, b) => Math.abs(a) - Math.abs(b))
      totals.some(total => {
        const mine = start.mine + total / 2
        const theirs = start.theirs - total / 2
        if (!fits(entry, mine) || !fits(partner, theirs)) return false
        move(entry, mine)
        move(partner, theirs)
        if (free(entry, own) && free(partner, other) && !conflicts(entry, own).length && !conflicts(partner, other).length) return true
        move(entry, start.mine)
        move(partner, start.theirs)
        return false
      })
    }
  }
}

export function packAnnotations(input: AnnotationRow[], width: number, fontSize: number, minimum: LayoutMinimum) {
  const rows = input.map(row => ({ ...row, boxes: row.boxes.map(box => ({ ...box })),
    markers: row.markers.map(box => ({ ...box })), entries: row.entries.map(entry => ({ ...entry })) }))
  const entries = rows.flatMap(row => row.entries)
  const SHIFT = 32
  const placed = new Map<AnnotationEntry, Box>()
  const clear = (x: number, w: number, others: AnnotationEntry[]) => others.every(other => x + w + 4 <= other.x || x >= other.x + other.width + 4)
  for (const row of rows) {
    for (const above of [true, false]) {
      // The lane under the words is shared with the connector triangles; a
      // label steps beside one before it gives up that lane, and only the
      // label that cannot goes lower.
      const pinned = above ? [] : row.markers
      const offPins = (x: number, w: number) => pinned.every(marker => x + w + MARKER_GAP <= marker.left || x >= marker.right + MARKER_GAP)
      const lanes: AnnotationEntry[][] = pinned.length ? [[]] : []
      const free = (x: number, w: number, lane: AnnotationEntry[]) => clear(x, w, lane) && (lane !== lanes[0] || offPins(x, w))
      for (const entry of row.entries.filter(item => item.above === above)) {
        const natural = entry.natural
        let assigned = false
        for (const lane of lanes) {
          const pins = lane === lanes[0] ? pinned : []
          const candidates = [natural, ...lane.flatMap(other => [other.x + other.width + 4, other.x - entry.width - 4]),
            ...pins.flatMap(marker => [marker.right + MARKER_GAP, marker.left - MARKER_GAP - entry.width])]
            .sort((a, b) => Math.abs(a - natural) - Math.abs(b - natural))
          const x = candidates.find(value => value >= 0 && value + entry.width <= width && Math.abs(value - natural) <= SHIFT
            && free(value, entry.width, lane))
          if (x !== undefined) { entry.x = x; lane.push(entry); assigned = true; break }
          // Neighbours may share a bounded adjustment before using another lane.
          if (above) {
            const positions = fitLane([...lane, entry], width)
            if (positions) {
              for (const [item, left] of positions) item.x = left
              lane.push(entry); assigned = true; break
            }
          }
          // Before opening a new lane (which pushes the text), let one placed
          // neighbour step aside within its own allowance.
          const blockers = lane.filter(other => !clear(natural, entry.width, [other]))
          const other = blockers.length === 1 ? blockers[0] : null
          if (!other || natural < 0 || natural + entry.width > width) continue
          const rest = lane.filter(item => item !== other)
          if (!clear(natural, entry.width, rest) || (pins.length && !offPins(natural, entry.width))) continue
          const moved = [natural - other.width - 4, natural + entry.width + 4].find(value => value >= 0
            && value + other.width <= width && Math.abs(value - other.natural) <= SHIFT && clear(value, other.width, rest)
            && (!pins.length || offPins(value, other.width)))
          if (moved === undefined) continue
          other.x = moved; entry.x = natural; lane.push(entry); assigned = true; break
        }
        if (!assigned) { entry.x = natural; lanes.push([entry]) }
      }
      let offset = above ? 4 : row.textBottom + 4
      for (const lane of lanes) {
        if (!lane.length) continue
        if (lane !== lanes[0]) for (const entry of lane) for (const marker of pinned) {
          // Lower labels start under the triangle's hit area, which already runs 6px below its ink.
          if (entry.x < marker.right + MARKER_GAP && entry.x + entry.width > marker.left - MARKER_GAP) offset = Math.max(offset, marker.bottom + 2)
        }
        for (const entry of lane) {
          entry.y = above ? -offset - entry.height : offset
          const box = { left: entry.x, right: entry.x + entry.width, top: entry.y, bottom: entry.y + entry.height }
          placed.set(entry, box)
          row.boxes.push(box)
        }
        offset += Math.max(...lane.map(entry => entry.height)) + 4
      }
    }
  }
  easeAcrossRows(rows, placed, width, fontSize * SENTENCE_LINE)
  // 标签挤的那一行自己撑开，别的行不跟着变：长句里常常只有一处挤。
  const lineHeight = Math.max(minimum.line, fontSize * SENTENCE_LINE)
  const lifts = rows.map(() => 0)
  const chips = new Set(placed.values())
  // 低一档的标签离自己的词远了，离下一行就要更远。
  const clearance = (chip: Box, row: AnnotationRow) => Math.max(CHIP_CLEARANCE, chip.top - row.textBottom + 2)
  if (!minimum.locked) {
    for (let index = 1; index < rows.length; index += 1) {
      for (const before of rows[index - 1].boxes) for (const after of rows[index].boxes) {
        // 难点标签不论底下有没有字，都不和下一行齐平：齐平了就像在说下一行。
        if (closeAcross(before, after) || (chips.has(before) && !chips.has(after))) lifts[index] = Math.max(lifts[index], before.bottom - after.top - lineHeight
          + (chips.has(before) && !chips.has(after) ? clearance(before, rows[index - 1]) : ROW_CLEARANCE))
      }
    }
  }
  // Rows are measured from the line box, whose upper half-leading already holds
  // the first capsule lane; only what rises beyond it needs top padding.
  const topExtent = rows[0] ? Math.min(0, ...rows[0].entries.map(entry => rows[0].top + entry.y)) : 0
  const paddingTop = minimum.locked ? minimum.top : Math.max(minimum.top, LABEL_TOP_SPACE, -topExtent + LABEL_TOP_SPACE)
  return { entries, lineHeight, lifts, paddingTop }
}
