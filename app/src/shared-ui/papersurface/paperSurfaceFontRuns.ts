import type {
  CanonicalReadingSurfaceBlock,
  CanonicalReadingSurfaceTextInline,
} from '../../../../shared/paper-normalization/canonicalPaperGroupSurfaceAdapter.mjs'
import { applicationWritingNoticeLines, continuationStarterDisplayInlines, continuationStarterDisplayText, writingNoticeDisplayInlines, writingNoticeGroups } from '../../../../shared/paper-canonical/applicationWritingDisplay'
import { clozeRhythm } from '../../../../shared/paper-canonical/clozeRhythm.mjs'
import { paperTypographyRuntime } from '../../../../shared/paper-canonical/sectionHeadingContract.mjs'
import { figureBlockRuns } from '../../../../shared/papersurface/figureBlockTree.mjs'
import { displaysBold } from '../../../../shared/papersurface/sourceMarks.mjs'
import type { PaperQuestion, PaperTextMap } from '../../../../shared/papersurface/types'
import type { PaperSurfaceData } from '../../features/paper-intelligence/paperIntelligenceTypes'
import type { WritingPageModel } from '../../features/paper-intelligence/writingPageModel.mjs'

export const legacyPaperTablePlaceholder = '〔表格：见原卷〕'

export type PaperFontRun = { text: string; bold?: boolean; italic?: boolean }

type TextInline = { text: string; marks?: readonly string[] }

type ListeningPresentation = {
  partHeading: string | null
  transferNotice: string | null
  sectionHeading: string
  instruction: string
  example: { stem: string; answer: string; options: ReadonlyArray<{ label: string; text: string }> } | null
  segmentCues: ReadonlyArray<{ text: string }>
}

export function paperSurfaceFontRuns() {
  const runs: PaperFontRun[] = []

  function add(text: string | undefined, bold = false, italic = false) {
    if (text) runs.push({ text, bold, italic })
  }

  function inline(nodes: readonly TextInline[], bold = false, italic = false) {
    for (const node of nodes) {
      add(node.text, bold || displaysBold(node.marks), italic || node.marks?.includes('italic'))
    }
  }

  function textMap(map: PaperTextMap) {
    for (const paragraph of map.paragraphs) {
      if (paragraph.figure) {
        if (paragraph.figure.kind !== 'figure') add(legacyPaperTablePlaceholder)
        continue
      }
      for (const sentence of paragraph.sentences) add(sentence.text)
    }
  }

  function question(item: PaperQuestion, family?: string) {
    const bold = family === 'listening' ? false : family === 'reading'
      ? paperTypographyRuntime.visibleWeight.optionText >= 600
      : family === 'cloze' ? clozeRhythm.horizontalChoiceGeometry.rendererMapping.visibleWeight >= 600 : true
    add(`${item.questionNo}.`, bold)
    if (item.canonicalStemContent) inline(item.canonicalStemContent)
    else add(item.stem)
    richBlocks(item.stemFigures ?? [])
    for (const option of item.options) {
      add(`${option.label}.`, bold)
      if (option.canonicalContent) inline(option.canonicalContent)
      else add(option.text)
    }
  }

  function surface(data: PaperSurfaceData & { listeningPresentation?: ListeningPresentation }, richPassage = false, family?: string) {
    const listening = data.listeningPresentation
    if (listening) {
      add(listening.partHeading ?? undefined, true)
      add(listening.transferNotice ?? undefined)
      add(listening.sectionHeading)
      add(listening.instruction)
      for (const cue of listening.segmentCues) add(cue.text)
      if (listening.example) {
        add(`例：${listening.example.stem}`)
        add(`答案是 ${listening.example.answer}。`)
        for (const option of listening.example.options) add(`${option.label}. ${option.text}`)
      }
    }
    if (!richPassage) {
      if (data.semanticParagraphs) {
        for (const paragraph of data.semanticParagraphs) {
          const heading = paragraph.role !== 'body'
          for (const sentence of paragraph.sentences) {
            for (const node of sentence.nodes) {
              if (node.type === 'text') inline([node], heading)
              else {
                add(node.questionNo, true)
                add(node.hint ?? undefined)
              }
            }
          }
        }
      } else {
        textMap(data.textMap)
      }
    }
    for (const item of data.questions) question(item, family)
  }

  function richBlocks(blocks: readonly CanonicalReadingSurfaceBlock[], columnHeadingId?: string) {
    for (const block of blocks) {
      switch (block.kind) {
        case 'paragraph':
          inline(block.inlines, block.role !== 'body' || block.nodeId === columnHeadingId)
          break
        case 'table':
          for (const row of block.rows) {
            for (const cell of row.cells) {
              inline(cell.inlines.filter((item): item is CanonicalReadingSurfaceTextInline => item.kind === 'text'))
            }
          }
          break
        case 'figure':
          inline(block.captionInlines)
          if (block.media.figureBlock) inline(figureBlockRuns(block.media.figureBlock))
          break
        case 'framed_columns':
          for (const column of block.columns) richBlocks(column.blocks, column.columnHeading)
          break
      }
    }
  }

  function writingPrompt(
    blocks: readonly (Extract<CanonicalReadingSurfaceBlock, { kind: 'figure' }> | { kind?: 'paragraph'; inlines: readonly TextInline[] })[],
    mode: 'application' | 'continuation',
    multiple = false,
  ) {
    const texts = blocks.map(block => block.kind === 'figure' ? '' : block.inlines.map(node => node.text).join(''))
    const groups = writingNoticeGroups(texts).slice(0, multiple ? undefined : 1)
    const starts = new Map(groups.map(group => [group.startIndex, group]))
    const covered = new Set(groups.flatMap(group =>
      Array.from({ length: group.blockCount - 1 }, (_, offset) => group.startIndex + offset + 1)))
    for (const [index, block] of blocks.entries()) {
      if (block.kind === 'figure') {
        richBlocks([block])
        continue
      }
      if (covered.has(index)) continue
      const lines = starts.get(index)?.lines ?? (mode === 'application' && block.inlines.length === 1
        ? applicationWritingNoticeLines(block.inlines[0].text)?.map((line, lineIndex) => ({ ...line, lineIndex, blockOffset: 0, preserveSourceNumbering: false }))
        : null)
      if (!lines) {
        inline(block.inlines)
        continue
      }
      for (const line of lines) {
        const source = blocks[index + line.blockOffset]
        if (source.kind === 'figure') continue
        if (source.inlines.some(node => node.marks?.length)) {
          inline(writingNoticeDisplayInlines(source.inlines, line.lineIndex, line.preserveSourceNumbering))
        } else {
          add(line.text)
        }
      }
    }
  }

  function writingPage(page: WritingPageModel) {
    const continuation = page.blocks.some(block => block.kind === 'answerBox'
      && block.answerRegionRef === 'writing.continuation-box')
    for (const block of page.blocks) {
      if (block.kind === 'partHeading') add(block.text, true)
      else if (block.kind === 'sectionHeading' || block.kind === 'instruction') {
        add(block.text, paperTypographyRuntime.visibleWeight[block.kind] >= 600)
      }
      else if (block.kind === 'answerBox') {
        block.givenTop.forEach((part, index) => {
          if (typeof part !== 'string' && part.inlines.some(node => node.marks?.length)) {
            inline(continuation ? continuationStarterDisplayInlines(part.inlines, index) : part.inlines)
          } else {
            const text = typeof part === 'string' ? part : part.text
            add(continuation ? continuationStarterDisplayText(text, index) : text)
          }
        })
        for (const part of block.givenBottom) {
          if (typeof part !== 'string' && part.inlines.some(node => node.marks?.length)) inline(part.inlines)
          else add(typeof part === 'string' ? part : part.text)
        }
        if (block.drawingArea) inline(block.drawingArea.inlines)
      }
    }
  }

  return { runs, add, inline, surface, richBlocks, writingPage, writingPrompt }
}
