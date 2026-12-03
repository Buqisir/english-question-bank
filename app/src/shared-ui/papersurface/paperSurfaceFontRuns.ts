import type {
  CanonicalReadingSurfaceBlock,
  CanonicalReadingSurfaceTextInline,
} from '../../../../shared/paper-normalization/canonicalPaperGroupSurfaceAdapter.mjs'
import { paperTypographyRuntime } from '../../../../shared/paper-canonical/sectionHeadingContract.mjs'
import type { PaperQuestion, PaperTextMap } from '../../../../shared/papersurface/types'
import type { PaperSurfaceData } from '../../features/paper-intelligence/paperIntelligenceTypes'
import type { WritingPageModel } from '../../features/paper-intelligence/writingPageModel.mjs'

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
      add(node.text, bold || node.marks?.includes('bold'), italic || node.marks?.includes('italic'))
    }
  }

  function textMap(map: PaperTextMap) {
    for (const paragraph of map.paragraphs) {
      if (paragraph.figure) continue
      for (const sentence of paragraph.sentences) add(sentence.text)
    }
  }

  function question(item: PaperQuestion) {
    add(item.questionNo, true)
    if (item.canonicalStemContent) inline(item.canonicalStemContent)
    else add(item.stem)
    richBlocks(item.stemFigures ?? [])
    for (const option of item.options) {
      add(option.label, true)
      if (option.canonicalContent) inline(option.canonicalContent)
      else add(option.text)
    }
  }

  function surface(data: PaperSurfaceData & { listeningPresentation?: ListeningPresentation }, richPassage = false) {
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
    for (const item of data.questions) question(item)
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
          break
        case 'framed_columns':
          for (const column of block.columns) richBlocks(column.blocks, column.columnHeading)
          break
      }
    }
  }

  function writingPage(page: WritingPageModel) {
    for (const block of page.blocks) {
      if (block.kind === 'partHeading') add(block.text, true)
      else if (block.kind === 'sectionHeading' || block.kind === 'instruction') {
        add(block.text, paperTypographyRuntime.visibleWeight[block.kind] >= 600)
      }
      else if (block.kind === 'answerBox') {
        add(block.label, true)
        for (const part of [...block.givenTop, ...block.givenBottom]) {
          if (typeof part === 'string') add(part)
          else inline(part.inlines)
        }
        if (block.drawingArea) inline(block.drawingArea.inlines)
      }
    }
  }

  return { runs, add, inline, surface, richBlocks, writingPage }
}
