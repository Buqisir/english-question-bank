/**
 * Type declarations for `canonicalPaperGroupSurfaceAdapter.mjs`.
 * Keep this file in sync with `canonicalPaperGroupSurfaceAdapter.d.ts` and `canonicalPaperGroupSurfaceAdapter.d.mts`.
 */

import type {
  PaperEvidence,
  PaperQuestion,
  PaperTextMap,
} from '../papersurface/types'
import type {
  GrammarFillScreenRuling,
} from '../papersurface/blankRuling.mjs'
import type {
  PaperGroupNormalizationIssue,
} from './normalizePaperGroup.mjs'

export type CanonicalSurfaceTextNode = {
  readonly type: 'text'
  readonly text: string
  readonly marks?: ReadonlyArray<'bold' | 'underline'>
}

export type CanonicalSurfaceBlankNode = {
  readonly type: 'blank'
  readonly questionId: string
  readonly blankId: string
  readonly questionNo: string
  readonly hint: string | null
}

export type CanonicalSurfaceParagraph = {
  readonly id: string
  readonly section: string
  readonly groupType: 'cloze' | 'grammarFill' | 'sevenChoices'
  readonly role: 'title' | 'subtitle' | 'body'
  readonly sentences: ReadonlyArray<{
    readonly id: string
    readonly nodes: ReadonlyArray<CanonicalSurfaceTextNode | CanonicalSurfaceBlankNode>
  }>
}

export type CanonicalPaperGroupSurfaceData = {
  readonly roleLayout?: 'golden_reference_v1'
  readonly textMap: PaperTextMap
  readonly semanticParagraphs: ReadonlyArray<CanonicalSurfaceParagraph>
  readonly grammarFillScreenRuling?: GrammarFillScreenRuling
  readonly questions: ReadonlyArray<PaperQuestion>
  readonly evidence: ReadonlyArray<PaperEvidence>
}

export type CanonicalReadingSurfaceTextInline = {
  readonly kind: 'text'
  readonly nodeId: string
  readonly text: string
  readonly marks?: ReadonlyArray<'bold' | 'underline' | 'italic'>
}

export type CanonicalMediaPresentation = {
  readonly alignment: 'left' | 'center' | 'right'
  readonly widthRatio: number
  readonly spacingBefore: 'none' | 'compact' | 'normal'
  readonly spacingAfter: 'none' | 'compact' | 'normal'
}

export type CanonicalReadingSurfaceMediaInline = {
  readonly kind: 'media_ref'
  readonly nodeId: string
  readonly mediaId: string
  readonly alt: string
  readonly media: {
    readonly mimeType: string
    readonly sha256: string
    readonly sourceArtifactRef: { readonly artifactId: string }
    readonly presentation?: CanonicalMediaPresentation
  }
  readonly mediaArtifact: {
    readonly mimeType: string
    readonly sha256: string
    readonly encodedBytes: string
    readonly displayVariant?: CanonicalFigureDisplayVariant & { readonly encodedBytes: string }
  }
}

export type CanonicalReadingSurfaceParagraphBlock = {
  readonly kind: 'paragraph'
  readonly nodeId: string
  readonly role: 'title' | 'subtitle' | 'body'
  readonly text: string
  readonly inlines: ReadonlyArray<CanonicalReadingSurfaceTextInline>
}

export type CanonicalReadingSurfaceTableBlock = {
  readonly kind: 'table'
  readonly nodeId: string
  readonly columnCount: number
  readonly columnWidths?: ReadonlyArray<number>
  readonly rows: ReadonlyArray<{
    readonly rowId: string
    readonly cells: ReadonlyArray<{
      readonly cellId: string
      readonly columnStart: number
      readonly columnSpan: number
      readonly rowSpan: number
      readonly role: string
      readonly text: string
      readonly inlines: ReadonlyArray<CanonicalReadingSurfaceTextInline | CanonicalReadingSurfaceMediaInline>
    }>
  }>
}

export type CanonicalFigureTextRegion = {
  readonly id: string
  readonly text: string
  readonly box: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
}

export type CanonicalFigureBlockRect = { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
export type CanonicalFigureBlockParagraph = {
  readonly indent?: true
  readonly runs: ReadonlyArray<{ readonly text: string; readonly marks?: ReadonlyArray<'bold' | 'italic' | 'underline'> }>
}
export type CanonicalFigureBlockArea = {
  readonly id: string
  readonly label: string
  readonly outline: ReadonlyArray<readonly [number, number]>
}
type FigureBlockWords = {
  readonly rect: CanonicalFigureBlockRect
  readonly align?: 'center' | 'left' | 'right'
  readonly lineHeight?: number
  readonly color?: string
  readonly size?: number
  readonly rotate?: number
}
export type CanonicalFigureBlockPart =
  | { readonly id: string; readonly kind: 'line'; readonly points: ReadonlyArray<readonly [number, number]>
    readonly from?: string; readonly to?: string; readonly arrow?: 'start' | 'end' | 'both'; readonly label?: string
    readonly outline?: ReadonlyArray<readonly [number, number]>; readonly fill?: string }
  | FigureBlockWords & { readonly id: string; readonly kind: 'text'; readonly paragraphs: ReadonlyArray<CanonicalFigureBlockParagraph> }
  | FigureBlockWords & { readonly id: string; readonly kind: 'box'; readonly paragraphs?: ReadonlyArray<CanonicalFigureBlockParagraph>
    readonly label?: string; readonly shape?: 'rect' | 'rounded' | 'ellipse'; readonly fill?: string; readonly border?: 'none' | 'single' | 'double' | 'hatch' | 'stripes' | 'cross' }
  | { readonly id: string; readonly kind: 'path'; readonly rect: CanonicalFigureBlockRect
    readonly viewBox: { readonly width: number; readonly height: number }
    readonly layers: ReadonlyArray<{ readonly d: string; readonly fill: string }>
    readonly label: string; readonly areas?: ReadonlyArray<CanonicalFigureBlockArea> }
  | { readonly id: string; readonly kind: 'image'; readonly rect: CanonicalFigureBlockRect; readonly crop: CanonicalFigureBlockRect
    readonly label: string; readonly areas?: ReadonlyArray<CanonicalFigureBlockArea> }

type CanonicalFigureBlockStackEntry = string | { readonly row: ReadonlyArray<string>; readonly framed?: true } | { readonly fan: string; readonly part: string }

/** 图形块（docs/architecture/figure-block.md）：一张卷面图拆成的一批有编号的构件。 */
export type CanonicalFigureBlock = {
  readonly schemaVersion: 'figure-block-v1'
  readonly canvas: { readonly width: number; readonly height: number }
  readonly fontSize: number
  readonly parts: ReadonlyArray<CanonicalFigureBlockPart>
  readonly stack: 'whole' | ReadonlyArray<CanonicalFigureBlockStackEntry | { readonly card: ReadonlyArray<CanonicalFigureBlockStackEntry>; readonly shape?: 'rounded' }>
}

export type CanonicalFigureDisplayVariant = {
  readonly path: string
  readonly sha256: string
  readonly byteLength: number
  readonly generator: 'codex-cli' | 'page-crop'
  readonly textCheck: 'verified'
  readonly mimeType: string
  readonly pixelWidth: number
  readonly pixelHeight: number
  readonly sourceArtifactRef: { readonly artifactId: string }
}

export type CanonicalReadingSurfaceFigureBlock = {
  readonly kind: 'figure'
  readonly nodeId: string
  readonly mediaId: string
  readonly caption: string
  readonly captionInlines: ReadonlyArray<CanonicalReadingSurfaceTextInline>
  readonly media: {
    readonly mimeType: string
    readonly sha256: string
    readonly sourceArtifactRef: { readonly artifactId: string }
    readonly presentation?: CanonicalMediaPresentation
    readonly displayVariant?: CanonicalFigureDisplayVariant
    readonly textRegions?: ReadonlyArray<CanonicalFigureTextRegion>
    readonly figureBlock?: CanonicalFigureBlock
  }
  readonly mediaArtifact: {
    readonly mimeType: string
    readonly sha256: string
    readonly encodedBytes: string
    readonly displayVariant?: CanonicalFigureDisplayVariant & { readonly encodedBytes: string }
  }
}

export type CanonicalReadingSurfaceColumnChildBlock =
  | CanonicalReadingSurfaceParagraphBlock
  | CanonicalReadingSurfaceTableBlock

export type CanonicalReadingSurfaceFramedColumnsBlock = {
  readonly kind: 'framed_columns'
  readonly nodeId: string
  readonly columnCount: 2
  readonly columns: ReadonlyArray<{
    readonly columnId: string
    readonly columnHeading?: string
    readonly blocks: ReadonlyArray<CanonicalReadingSurfaceColumnChildBlock>
  }>
}

export type CanonicalReadingSurfaceBlock =
  | CanonicalReadingSurfaceParagraphBlock
  | CanonicalReadingSurfaceTableBlock
  | CanonicalReadingSurfaceFigureBlock
  | CanonicalReadingSurfaceFramedColumnsBlock

export type CanonicalPaperGroupSurfaceResult =
  | {
      readonly status: 'ready'
      readonly semanticDigest: string
      readonly surfaceData: CanonicalPaperGroupSurfaceData
    }
  | {
      readonly status: 'not_enabled'
      readonly diagnostic: {
        readonly code: 'CANONICAL_COMPATIBILITY_NOT_ENABLED'
        readonly paperId: string
        readonly groupId: string
      }
    }
  | {
      readonly status: 'needs_review'
      readonly issues: ReadonlyArray<PaperGroupNormalizationIssue>
      readonly diagnostic: {
        readonly code: 'CANONICAL_NORMALIZATION_NEEDS_REVIEW'
        readonly paperId: string
        readonly groupId: string
        readonly issues: ReadonlyArray<PaperGroupNormalizationIssue>
      }
    }

export type CanonicalClozeSurfaceData = CanonicalPaperGroupSurfaceData
export type CanonicalClozeSurfaceResult = CanonicalPaperGroupSurfaceResult

export function formatCanonicalBlankVisibleText(
  questionNo: string,
  hint: string | null,
): string

export function buildCanonicalPaperGroupSurfaceData(input: {
  asset: unknown
  groupId: string
}): CanonicalPaperGroupSurfaceResult

export function buildCanonicalClozeSurfaceData(input: {
  asset: unknown
  groupId: string
}): CanonicalClozeSurfaceResult

export function buildCanonicalConsumptionSurfaceData(input: {
  consumption: unknown
  familyContractId: 'cloze' | 'grammar-fill' | 'seven-choices' | 'listening'
  groupId: string
}): {
  readonly status: 'ready'
  readonly semanticDigest: string
  readonly occurrenceSignature?: string
  readonly questionBlankPairs?: ReadonlyArray<{
    readonly questionId: string
    readonly blankId: string
  }>
  readonly optionBank?: {
    readonly bankId: string
    readonly options: ReadonlyArray<{
      readonly optionId: string
      readonly label: string
      readonly text: string
    }>
  }
  readonly placementSignatures: ReadonlyArray<string | null>
  readonly surfaceData: CanonicalPaperGroupSurfaceData
}

export function buildCanonicalReadingConsumptionSurfaceData(input: {
  consumption: unknown
  groupId: string
}): {
  readonly status: 'ready'
  readonly semanticDigest: string
  readonly passageLetter: 'A' | 'B' | 'C' | 'D'
  readonly placementSignatures: ReadonlyArray<string>
  readonly richBlocks: ReadonlyArray<CanonicalReadingSurfaceBlock>
  readonly anchors: Record<string, ReadonlyArray<string>>
  readonly surfaceData: {
    readonly roleLayout?: 'golden_reference_v1'
    readonly textMap: PaperTextMap
    readonly questions: ReadonlyArray<PaperQuestion>
    readonly evidence: ReadonlyArray<PaperEvidence>
  }
}

export type CanonicalApplicationWritingGivenPart = {
  readonly givenPartId: string
  readonly role: 'title' | 'salutation' | 'opening' | 'closing' | 'signature'
  readonly placement: 'answer_region_top' | 'answer_region_bottom'
  /** Absent on a part that is not source text (ADR-0032). */
  readonly blockRef?: string
  readonly text: string
  readonly inlines: ReadonlyArray<{
    readonly kind: 'text'
    readonly nodeId: string
    readonly text: string
    readonly marks?: ReadonlyArray<'bold' | 'underline'>
  }>
}

export type CanonicalApplicationDrawingArea = {
  readonly drawingAreaId: string
  readonly placement: 'top_right'
  readonly labelBlockRef: string
  readonly text: string
  readonly inlines: CanonicalApplicationWritingGivenPart['inlines']
}

export type CanonicalWritingSourceBlock = {
  readonly nodeId: string
  readonly text: string
  readonly inlines: ReadonlyArray<{
    readonly kind: 'text'
    readonly nodeId: string
    readonly text: string
    readonly marks?: ReadonlyArray<'bold' | 'underline'>
  }>
}

// Registered prompt-figure consumers keep source figures in prompt order.
export type CanonicalApplicationWritingPromptBlock =
  | (CanonicalWritingSourceBlock & { readonly kind?: undefined })
  | CanonicalReadingSurfaceFigureBlock

export type CanonicalWritingChromePrelude =
  | { readonly kind: 'passage' }
  | { readonly kind: 'partHeading'; readonly instructionId: string; readonly text: string }
  | { readonly kind: 'sectionHeading'; readonly instructionId: string; readonly text: string }
  | { readonly kind: 'instruction'; readonly instructionId: string; readonly text: string }

export type CanonicalRichWritingPageModel<TGivenPart> = {
  readonly blocks: ReadonlyArray<
    | CanonicalWritingChromePrelude
    | {
        readonly kind: 'answerBox'
        readonly label: string
        readonly answerRegionRef: string
        readonly responseSlotId: string
        readonly semanticSignature: string
        readonly occurrenceSignature: string
        readonly givenTop: ReadonlyArray<TGivenPart>
        readonly givenBottom: ReadonlyArray<TGivenPart>
        readonly drawingArea?: CanonicalApplicationDrawingArea
      }
  >
}

export type CanonicalOpaqueWritingPageModel = {
  readonly blocks: ReadonlyArray<
    | CanonicalWritingChromePrelude
    | {
        readonly kind: 'answerBox'
        readonly label: string
        readonly answerRegionRef: string
        readonly responseSlotId: string
        readonly ownership: 'product'
        readonly semanticSignature: string
        readonly occurrenceSignature: string
        readonly givenTop: ReadonlyArray<never>
        readonly givenBottom: ReadonlyArray<never>
      }
  >
}

type CanonicalApplicationWritingSurfaceCommon = {
  readonly multipleApplicationNotices?: true
  readonly status: 'ready'
  readonly semanticDigest: string
  readonly occurrenceSignature: string
  readonly anchors: Record<string, ReadonlyArray<string> | string>
  readonly promptBlocks: ReadonlyArray<CanonicalApplicationWritingPromptBlock>
  readonly surfaceData: {
    readonly roleLayout?: 'golden_reference_v1'
    readonly textMap: PaperTextMap
    readonly questions: ReadonlyArray<PaperQuestion>
    readonly evidence: ReadonlyArray<PaperEvidence>
  }
}

export type CanonicalRichApplicationWritingConsumptionSurfaceData =
  CanonicalApplicationWritingSurfaceCommon
  & {
    readonly writingMode?: undefined
    readonly answerRegion: {
      readonly answerRegionRef: string
      readonly responseSlotId: string
      readonly givenTop: ReadonlyArray<CanonicalApplicationWritingGivenPart>
      readonly givenBottom: ReadonlyArray<CanonicalApplicationWritingGivenPart>
      readonly drawingArea?: CanonicalApplicationDrawingArea
    }
    readonly pageModel: CanonicalRichWritingPageModel<CanonicalApplicationWritingGivenPart>
  }

export type CanonicalLegacyOpaqueApplicationWritingConsumptionSurfaceData =
  CanonicalApplicationWritingSurfaceCommon
  & {
    readonly writingMode: 'legacy_opaque'
    readonly answerRegion: {
      readonly answerRegionRef: string
      readonly responseSlotId: string
      readonly ownership: 'product'
    }
    readonly pageModel: CanonicalOpaqueWritingPageModel
  }

export type CanonicalApplicationWritingConsumptionSurfaceData =
  | CanonicalRichApplicationWritingConsumptionSurfaceData
  | CanonicalLegacyOpaqueApplicationWritingConsumptionSurfaceData

export function buildCanonicalApplicationWritingConsumptionSurfaceData(input: {
  consumption: unknown
  groupId: string
  renderedGroupIds?: ReadonlyArray<string>
}): CanonicalApplicationWritingConsumptionSurfaceData

export type CanonicalContinuationWritingStarter = {
  readonly starterId: string
  readonly contentRef: string
  readonly authorityObservationRef: string
  readonly text: string
  readonly inlines: ReadonlyArray<{
    readonly kind: 'text'
    readonly nodeId: string
    readonly text: string
    readonly marks?: ReadonlyArray<'bold' | 'underline'>
  }>
}

type CanonicalContinuationWritingSurfaceCommon = {
  readonly status: 'ready'
  readonly semanticDigest: string
  readonly occurrenceSignature: string
  readonly anchors: Record<string, ReadonlyArray<string>>
  readonly materialBlocks: ReadonlyArray<CanonicalWritingSourceBlock>
  readonly surfaceData: {
    readonly roleLayout?: 'golden_reference_v1'
    readonly textMap: PaperTextMap
    readonly questions: ReadonlyArray<PaperQuestion>
    readonly evidence: ReadonlyArray<PaperEvidence>
  }
}

export type CanonicalRichContinuationWritingConsumptionSurfaceData =
  CanonicalContinuationWritingSurfaceCommon
  & {
    readonly writingMode?: undefined
    readonly answerRegion: {
      readonly answerRegionRef: string
      readonly responseSlotId: string
      readonly starterLines: ReadonlyArray<CanonicalContinuationWritingStarter>
    }
    readonly wordCountRuling: {
      readonly countScope: 'student_authored_only'
      readonly target: number
    }
    readonly pageModel: CanonicalRichWritingPageModel<CanonicalContinuationWritingStarter>
  }

export type CanonicalLegacyOpaqueContinuationWritingConsumptionSurfaceData =
  CanonicalContinuationWritingSurfaceCommon
  & {
    readonly writingMode: 'legacy_opaque'
    readonly answerRegion: {
      readonly answerRegionRef: string
      readonly responseSlotId: string
      readonly ownership: 'product'
    }
    readonly wordCountRuling?: undefined
    readonly wordCountTarget: number
    readonly wordCountTargetCertainty: 'explicit_legacy_field'
    readonly wordCountScope: 'unspecified'
    readonly pageModel: CanonicalOpaqueWritingPageModel
  }

export type CanonicalContinuationWritingConsumptionSurfaceData =
  | CanonicalRichContinuationWritingConsumptionSurfaceData
  | CanonicalLegacyOpaqueContinuationWritingConsumptionSurfaceData

export function buildCanonicalContinuationWritingConsumptionSurfaceData(input: {
  consumption: unknown
  groupId: string
  renderedGroupIds?: ReadonlyArray<string>
}): CanonicalContinuationWritingConsumptionSurfaceData
