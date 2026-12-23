import { exactKeys, isRecordValue, sha256 } from './stable.mjs'
import { base64Bytes } from './base64.mjs'
import { figureBlockParts, quoteNamesOnePlace, validFigureBlock, validFigureParts } from './figureBlock.mjs'

// Optional source-backed table presentation; absence preserves historical output.
export function validTableColumnWidths(block) {
  if (!Object.hasOwn(block, 'columnWidths')) return true
  return Array.isArray(block.columnWidths) && block.columnWidths.length === block.columnCount
    && block.columnWidths.every(width => Number.isFinite(width) && width > 0)
    && Number.isFinite(block.columnWidths.reduce((sum, width) => sum + width, 0))
}

export function validTableMarks(marks) {
  return Array.isArray(marks) && marks.length > 0
    && new Set(marks).size === marks.length
    && marks.every(mark => ['bold', 'italic', 'underline'].includes(mark))
}

export const FRAMED_COLUMNS_KIND = 'framed_columns'
export const FRAMED_COLUMNS_COLUMN_COUNT = 2
export const FRAMED_COLUMNS_CHILD_KINDS = Object.freeze(['paragraph', 'table'])
export const TOP_LEVEL_RICH_BLOCK_KINDS = Object.freeze([
  'paragraph',
  'table',
  'figure',
  FRAMED_COLUMNS_KIND,
])

export function isFramedColumnsBlock(block) {
  return block?.kind === FRAMED_COLUMNS_KIND
}

export function framedColumnsColumnExpectedKeys(column) {
  return isRecordValue(column) && Object.hasOwn(column, 'columnHeading')
    ? ['columnId', 'columnHeading', 'blocks']
    : ['columnId', 'blocks']
}

export function richBlockInlineSets(block) {
  if (!isRecordValue(block)) return []
  if (block.kind === 'table') {
    return (block.rows || []).flatMap((row) => (row.cells || []).map((cell) => cell.inlines))
  }
  if (block.kind === 'figure') return [block.caption]
  if (block.kind === FRAMED_COLUMNS_KIND) return []
  return [block.inlines]
}

export function visitRichBlocks(blocks, visit, context = {
  path: '$.content.blocks',
  parentKind: null,
}) {
  for (const [index, block] of (Array.isArray(blocks) ? blocks : []).entries()) {
    const path = `${context.path}[${index}]`
    visit(block, { ...context, path, index })
    if (!isFramedColumnsBlock(block)) continue
    for (const [columnIndex, column] of (block.columns || []).entries()) {
      visitRichBlocks(column?.blocks, visit, {
        path: `${path}.columns[${columnIndex}].blocks`,
        parentKind: FRAMED_COLUMNS_KIND,
        framedColumns: block,
        column,
        columnIndex,
      })
    }
  }
}

export function forEachRichInline(content, visit) {
  visitRichBlocks(content?.blocks, (block) => {
    for (const inlines of richBlockInlineSets(block)) {
      for (const inline of inlines || []) visit(inline, block)
    }
  })
}

export function collectRichContentTargets(content) {
  const targets = []
  const addInlines = (inlines) => {
    for (const inline of inlines || []) {
      targets.push({
        kind: inline.kind === 'blank_ref' ? 'blank' : 'content_node',
        id: inline.kind === 'blank_ref' ? inline.blankId : inline.nodeId,
      })
    }
  }
  const walk = (blocks) => {
    for (const block of blocks || []) {
      targets.push({ kind: 'content_node', id: block.nodeId })
      if (block.kind === 'table') {
        for (const row of block.rows || []) {
          targets.push({ kind: 'content_node', id: row.rowId })
          for (const cell of row.cells || []) {
            targets.push({ kind: 'content_node', id: cell.cellId })
            addInlines(cell.inlines)
          }
        }
        continue
      }
      if (block.kind === 'figure') {
        addInlines(block.caption)
        continue
      }
      if (block.kind === FRAMED_COLUMNS_KIND) {
        for (const column of block.columns || []) {
          if (typeof column?.columnId === 'string') {
            targets.push({ kind: 'content_node', id: column.columnId })
          }
          walk(column.blocks)
        }
        continue
      }
      addInlines(block.inlines)
    }
  }
  walk(content?.blocks)
  return targets
}

export function collectRichContentTargetValues(content) {
  const targets = new Map()
  let duplicate = false
  const add = (id, value) => {
    if (typeof id !== 'string') return
    const targetKey = `content_node:${id}`
    if (targets.has(targetKey)) duplicate = true
    targets.set(targetKey, value)
  }
  const addInlines = (inlines) => {
    for (const inline of inlines || []) add(inline?.nodeId, inline)
  }
  const walk = (blocks) => {
    for (const block of blocks || []) {
      add(block?.nodeId, block)
      if (block?.kind === 'table') {
        for (const row of block.rows || []) {
          add(row?.rowId, row)
          for (const cell of row.cells || []) {
            add(cell?.cellId, cell)
            addInlines(cell?.inlines)
          }
        }
        continue
      }
      if (block?.kind === FRAMED_COLUMNS_KIND) {
        for (const column of block.columns || []) {
          add(column?.columnId, column)
          walk(column.blocks)
        }
        continue
      }
      addInlines(block?.kind === 'figure' ? block.caption : block?.inlines)
    }
  }
  walk(content?.blocks)
  return { targets, duplicate }
}

export function contentHasFramedColumns(content) {
  return (content?.blocks || []).some((block) => isFramedColumnsBlock(block))
}

export function someRichBlocks(blocks, predicate) {
  return (blocks || []).some((block) => {
    if (predicate(block)) return true
    if (!isFramedColumnsBlock(block)) return false
    return (block.columns || []).some((column) => someRichBlocks(column?.blocks, predicate))
  })
}

export function readingCaptureHasUnregisteredBlock(blocks, {
  allowFramedColumns = true,
  allowFigure = true,
} = {}) {
  return (blocks || []).some((block) => {
    if (!block?.kind) return true
    if (block.kind === FRAMED_COLUMNS_KIND) {
      return !allowFramedColumns
        || (block.columns || []).some((column) => readingCaptureHasUnregisteredBlock(
          column?.blocks,
          { allowFramedColumns: false, allowFigure: false },
        ))
    }
    if (block.kind === 'figure') return !allowFigure
    return !['paragraph', 'table'].includes(block.kind)
  })
}

export function isQuestionLikeRichBlock(block) {
  return isRecordValue(block)
    && (block.kind === 'question' || typeof block.questionId === 'string')
}

export function framedColumnsHeadingBlock(column) {
  if (!isRecordValue(column) || typeof column.columnHeading !== 'string') return null
  return (column.blocks || []).find((block) => block?.nodeId === column.columnHeading) || null
}

export function exactFramedColumnsColumn(column) {
  return isRecordValue(column)
    && exactKeys(column, framedColumnsColumnExpectedKeys(column))
    && typeof column.columnId === 'string'
    && Array.isArray(column.blocks)
    && column.blocks.length > 0
    && (
      !Object.hasOwn(column, 'columnHeading')
      || typeof column.columnHeading === 'string'
    )
}

export function exactFramedColumnsBlock(block) {
  return isRecordValue(block)
    && exactKeys(block, ['kind', 'nodeId', 'columnCount', 'columns'])
    && block.kind === FRAMED_COLUMNS_KIND
    && typeof block.nodeId === 'string'
    && block.columnCount === FRAMED_COLUMNS_COLUMN_COUNT
    && Array.isArray(block.columns)
    && block.columns.length === FRAMED_COLUMNS_COLUMN_COUNT
    && block.columns.every((column) => exactFramedColumnsColumn(column))
}

// `codex-cli`: redrawn by a tool. `page-crop`: cut again from the same source page (BUB-616).
const DISPLAY_GENERATORS = new Set(['codex-cli', 'page-crop'])

/** A display rendition supplements, and never replaces, the captured source. */
export function validDisplayVariant(value) {
  return isRecordValue(value)
    && exactKeys(value, ['path', 'sha256', 'byteLength', 'generator', 'textCheck'])
    && typeof value.path === 'string'
    && /^materialization\/media\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.(?:png|jpe?g|webp)$/.test(value.path)
    && !value.path.includes('..')
    && /^sha256:[a-f0-9]{64}$/.test(value.sha256)
    && Number.isSafeInteger(value.byteLength) && value.byteLength > 0
    && DISPLAY_GENERATORS.has(value.generator) && value.textCheck === 'verified'
}

export function displayVariantArtifact(media, documents) {
  if (!media.displayVariant) return undefined
  const variant = media.displayVariant
  const { mimeType, pixelWidth, pixelHeight, sourceArtifactRef, ...declaration } = variant
  if (!validDisplayVariant(declaration) || !/^image\/(?:png|jpeg|webp)$/.test(mimeType)
    || !Number.isInteger(pixelWidth) || pixelWidth < 1 || !Number.isInteger(pixelHeight) || pixelHeight < 1
    || (media.figureBlock && !validFigureBlock(media.figureBlock, { pixelWidth, pixelHeight }))
    || !exactKeys(sourceArtifactRef, ['artifactId'])) throw new Error('Invalid display variant declaration')
  const document = documents.get(variant.sourceArtifactRef?.artifactId)
  const bytes = base64Bytes(document?.encodedBytes)
  if (!document || !bytes || document.sha256 !== variant.sha256
    || (document.mediaType ?? document.mimeType) !== variant.mimeType || bytes.byteLength !== variant.byteLength
    || sha256(bytes) !== variant.sha256) throw new Error('Display variant does not close immutable bytes')
  return { ...structuredClone(variant), encodedBytes: document.encodedBytes }
}

/** The optional figure tables of one media item: old text boxes or a figure block, never both. */
export function validFigureTables(media) {
  const regions = Object.hasOwn(media, 'textRegions'), block = Object.hasOwn(media, 'figureBlock')
  return !(regions && block) && (!regions || validFigureTextRegions(media.textRegions))
    && (!block || validFigureBlock(media.figureBlock, media))
}

export function validFigureTextRegions(regions) {
  if (!Array.isArray(regions)) return false
  const ids = new Set()
  return regions.every(region => {
    if (!isRecordValue(region) || !exactKeys(region, ['id', 'text', 'box'])
      || typeof region.id !== 'string' || !region.id.trim() || region.id.includes('\u0000')
      || ids.has(region.id) || typeof region.text !== 'string' || !region.text.trim()
      || !isRecordValue(region.box) || !exactKeys(region.box, ['x', 'y', 'w', 'h'])) return false
    ids.add(region.id)
    const { x, y, w, h } = region.box
    return [x, y, w, h].every(Number.isFinite) && x >= 0 && y >= 0
      && w > 0 && h > 0 && x + w <= 1 && y + h <= 1
  })
}

/** Resolves only an exact figure/media + region identity, never a quote search. */
export function resolveFigureTextRegion(reference, figures) {
  const key = Object.hasOwn(reference, 'figureId') ? 'figureId' : 'mediaId'
  if (!exactKeys(reference, [key, 'regionId', ...(Object.hasOwn(reference, 'quote') ? ['quote'] : [])])
    || typeof reference[key] !== 'string' || !reference[key].trim()
    || typeof reference.regionId !== 'string' || !reference.regionId.trim()) throw new Error('Invalid figure-region reference')
  const matches = figures.filter(figure => reference[key] === (key === 'mediaId'
    ? figure.mediaId : figure.nodeId ?? figure.blockId ?? figure.figureId))
  const figure = matches.length === 1 ? matches[0] : undefined
  const block = figure?.figureBlock ?? figure?.media?.figureBlock
  const parts = block ? (validFigureBlock(block) ? figureBlockParts(block) : undefined) : figure?.figureParts
  if (block || parts) {
    if (!validFigureParts(parts)) throw new Error('Unknown figure part table')
    const part = parts.find(item => item.id === reference.regionId)
    if (!part || (Object.hasOwn(reference, 'quote') && !quoteNamesOnePlace(part, reference.quote))) {
      throw new Error('Unknown figure region or quote outside its exact text')
    }
    return part
  }
  const regions = figure?.textRegions ?? figure?.media?.textRegions
  if (!validFigureTextRegions(regions)) throw new Error('Unknown figure text table')
  const region = regions.find(item => item.id === reference.regionId)
  if (!region || (Object.hasOwn(reference, 'quote')
    && (typeof reference.quote !== 'string' || !reference.quote.trim() || !region.text.includes(reference.quote)))) {
    throw new Error('Unknown figure region or quote outside its exact text')
  }
  return region
}
