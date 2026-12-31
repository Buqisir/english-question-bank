import { applicationDrawingAreaStyles } from '../../../../shared/paper-canonical/applicationDrawingArea.mjs'
import {
  Fragment,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react'
import type { WritingGivenPart, WritingPageModel } from './writingPageModel'
import { PaperFontGate } from '../../shared-ui/papersurface/PaperFontGate'
import { writingReferenceLabels } from '../paper-browse/RetainedWritingLecture.tsx'
import { paperSurfaceTokens } from '../../../../shared/papersurface/tokens.mjs'
import { sourceMarksAttr } from '../../../../shared/papersurface/sourceMarks.mjs'
import { applicationClosingAlign } from '../../../../shared/papersurface/applicationGivenLayout.mjs'
import { applicationWritingRhythm } from '../../../../shared/paper-canonical/applicationWritingRhythm.mjs'
import { continuationStarterDisplayInlines, continuationStarterDisplayText } from '../../../../shared/paper-canonical/applicationWritingDisplay'
import { continuationWritingRhythm } from '../../../../shared/paper-canonical/continuationWritingRhythm.mjs'
import { filledApplicationGivenLine, splitApplicationEssay } from '../../../../shared/writing/applicationAnalysisV4.mjs'
import { continuationEssayDisplayText } from '../../../../shared/writing/continuationAnalysis.mjs'
import {
  paperTypographyRuntime,
  sectionHeadingRuntime,
  sectionHeadingTextRuns,
} from '../../../../shared/paper-canonical/sectionHeadingContract.mjs'
import './writingPaperPage.css'

// Renders the writing section's A4 page chrome (part/section headings, 注意,
// answer box) around the dumb PaperSurface, which renders the prompt/material
// passage at the `passage` slot. Layout normalizes toward the gold reference
// (docs/product/exam-paper-format-reference page-11/12) — I6-writing-render.
//
// The answer box renders its border + any given lines (continuation starters);
// the empty writing space inside is intentionally not sized in this cut.

/**
 * Extended CSSProperties to allow CSS custom properties on the root.
 */
type WritingPageStyle = CSSProperties & Record<`--${string}`, string | number>

export type UnofficialReferenceEssay = {
  referenceId: string
  provenance?: 'unofficial'
  authority?: 'source_reference'
  paragraphs: { paragraphId: string; role: string; text: string }[]
}

/**
 * Inject shared paper-surface tokens as CSS custom properties, same
 * mechanism as `PaperSurface.tsx`. This page wraps PaperSurface as a
 * child, so it cannot read PaperSurface's own `--ps-*` custom properties
 * (CSS custom properties inherit down the tree, not up) — it needs its
 * own injection to drive `writingPaperPage.css` (刀⑤ render-fidelity
 * Chunk A).
 */
const writingPageTokenStyle: WritingPageStyle = {
  '--ps-font-stack': paperSurfaceTokens.paperFontStack,
  '--ps-font-stack-zh': paperSurfaceTokens.paperFontStackZh,
  '--ps-font-stack-heading': paperSurfaceTokens.paperFontStackHeading,
  '--ps-font-stack-writing-part':
    paperSurfaceTokens.paperFontStackWritingPart,
  '--ps-font-size': paperSurfaceTokens.paperFontSizePx,
  '--ps-line-height': paperSurfaceTokens.paperLineHeight,
  '--ps-section-heading-font-stack':
    sectionHeadingRuntime.screen.fontStack,
  '--ps-section-heading-font-size':
    `${sectionHeadingRuntime.screen.fontSizePx}px`,
  '--ps-section-heading-line-height':
    `${sectionHeadingRuntime.screen.lineHeightPx}px`,
  '--ps-section-heading-visible-weight':
    paperTypographyRuntime.visibleWeight.sectionHeading,
  '--ps-instruction-visible-weight':
    paperTypographyRuntime.visibleWeight.instruction,
  '--ps-part-heading-indent':
    `${sectionHeadingRuntime.screen.partHeadingIndentEm}em`,
  '--ps-section-heading-indent':
    `${sectionHeadingRuntime.screen.sectionHeadingIndentEm}em`,
  '--ps-section-heading-numeric-shift':
    `${sectionHeadingRuntime.screen.numericRunBaselineShiftEm}em`,
  '--ps-part-to-first-section-gap':
    `${Math.max(
      0,
      paperTypographyRuntime.partToFirstSectionGeometry
        .visibleGlyphBottomStepRatio
        * paperTypographyRuntime.partToFirstSectionGeometry
          .visibleGlyphHeightToFontSizeRatio.screen
        * sectionHeadingRuntime.screen.fontSizePx
      - sectionHeadingRuntime.screen.lineHeightPx,
    )}px`,
  '--ps-part-to-first-section-glyph-overhang':
    `${(
      paperTypographyRuntime.partToFirstSectionGeometry
        .visibleGlyphHeightToFontSizeRatio.screen
      - 1
    ) * sectionHeadingRuntime.screen.fontSizePx}px`,
  '--ps-group-instruction-indent':
    `${sectionHeadingRuntime.screen.groupInstructionFirstLineIndentEm}em`,
  '--ps-page-margin-x': paperSurfaceTokens.pageMarginX,
  '--ps-page-margin-top': paperSurfaceTokens.pageMarginTop,
}

const applicationWritingPageStyle: WritingPageStyle = {
  '--application-writing-page-gap':
    `${applicationWritingRhythm.rendererMapping.screen.pageBlockGapPx}px`,
  '--application-writing-section-to-prompt-gap':
    `${applicationWritingRhythm.rendererMapping.screen.sectionToPromptGapPx}px`,
  '--application-writing-response-width':
    `${applicationWritingRhythm.responseGeometry.widthMm}mm`,
  '--application-writing-response-height':
    `${applicationWritingRhythm.responseGeometry.heightMm}mm`,
  '--application-writing-response-border':
    `${applicationWritingRhythm.responseGeometry.screenBorderPx}px`,
  '--application-writing-response-padding':
    `${applicationWritingRhythm.responseGeometry.paddingMm}mm`,
  '--application-writing-prompt-gap':
    `${applicationWritingRhythm.rendererMapping.screen.promptParagraphGapPx}px`,
  '--application-writing-notice-margin-top':
    `${applicationWritingRhythm.rendererMapping.screen.noticeMarginTopPx}px`,
  '--application-writing-response-margin-top':
    `${applicationWritingRhythm.rendererMapping.screen.responseMarginTopPx}px`,
}

const continuationWritingPageStyle: WritingPageStyle = {
  '--continuation-writing-page-gap':
    `${continuationWritingRhythm.rendererMapping.screen.pageBlockGapPx}px`,
  '--continuation-writing-section-to-instruction-gap':
    `${continuationWritingRhythm.rendererMapping.screen.sectionToInstructionGapPx}px`,
  '--continuation-writing-instruction-to-material-gap':
    `${continuationWritingRhythm.rendererMapping.screen.instructionToMaterialGapPx}px`,
  '--continuation-writing-response-width':
    `${continuationWritingRhythm.responseGeometry.widthMm}mm`,
  '--continuation-writing-response-height':
    `${continuationWritingRhythm.responseGeometry.heightMm}mm`,
  '--continuation-writing-response-border':
    `${continuationWritingRhythm.responseGeometry.screenBorderPx}px`,
  '--continuation-writing-response-margin-top':
    `${continuationWritingRhythm.rendererMapping.screen.responseMarginTopPx}px`,
  '--continuation-writing-response-padding-block':
    `${continuationWritingRhythm.rendererMapping.screen.responsePaddingTopBottomPx}px`,
  '--continuation-writing-response-padding-inline':
    `${continuationWritingRhythm.rendererMapping.screen.responsePaddingLeftRightPx}px`,
  '--continuation-writing-starter-indent':
    `${continuationWritingRhythm.starterGeometry.firstLineIndentEm}em`,
  '--continuation-writing-starter-row-inset':
    `${continuationWritingRhythm.starterGeometry.rowTopInsetEm}em`,
  '--continuation-writing-starter-second-row':
    `${continuationWritingRhythm.starterGeometry.secondRowStartRatio * 100}%`,
  '--continuation-writing-starter-trailing-inset':
    `${continuationWritingRhythm.starterGeometry.trailingInsetEm}em`,
}

function writingGivenText(
  part: WritingGivenPart,
  continuationStarterIndex: number | null = null,
): ReactNode {
  if (typeof part !== 'string' && part.inlines.some(node => node.marks?.length)) {
    const nodes = continuationStarterIndex === null
      ? part.inlines
      : continuationStarterDisplayInlines(part.inlines, continuationStarterIndex)
    return nodes.map(node => (
      <span key={node.nodeId} data-canonical-content-node-id={node.nodeId}
        data-source-marks={sourceMarksAttr(node.marks)}>{node.text}</span>
    ))
  }
  const text = typeof part === 'string' ? part : part.text
  return continuationStarterIndex === null
    ? text
    : continuationStarterDisplayText(text, continuationStarterIndex)
}

function renderSectionHeadingText(text: string): ReactNode {
  return sectionHeadingTextRuns(text).map((run, index) =>
    run.kind === 'numeric'
      ? (
          <span
            key={`${index}-${run.text}`}
            data-canonical-section-heading-numeric-run=""
          >
            {run.text}
          </span>
        )
      : run.text)
}

/** 讲评放进答题框的 AI 范文，和框上面那一行（名字，新版还有标准版 / 提高版切换）。 */
export type LectureEssay = {
  essay: string
  /** 另一版范文。只用来撑高：两版长短不同，切换时框下面的内容不能上下跳。 */
  otherEssay?: string
  bar: ReactNode
}

function givenPlainText(part: WritingGivenPart): string {
  return (typeof part === 'string' ? part : part.text).trim()
}

const collapseSpace = (text: string) => text.replace(/\s+/g, ' ').trim()
/** 比对用：弯引号和直引号算同一个字。长度不变，比中后可以按长度截原文。 */
const foldQuotes = (text: string) => text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
const startsWithGiven = (text: string, given: string) => foldQuotes(text).startsWith(foldQuotes(given))

/**
 * 应用文：框里已经印着标题、称呼、落款和题目给的开头句，范文里同样的部分不再重复，
 * 剩下的正文一行一段（旧范文只用单个换行分段）。
 */
function applicationEssayBody(essay: string, givenTop: readonly WritingGivenPart[], givenBottom: readonly WritingGivenPart[]): string[] {
  const given = [...givenTop, ...givenBottom].map(givenPlainText).filter(Boolean)
  const { paragraphs } = splitApplicationEssay(essay, given)
  const result = paragraphs.flatMap(paragraph => paragraph.split('\n')).map(line => line.trim()).filter(Boolean)
  for (const lead of givenTop.map(givenPlainText)) {
    if (!lead || /^[^.!?]*$/.test(lead) || result.length === 0) continue
    const first = collapseSpace(result[0])
    const want = collapseSpace(lead)
    if (startsWithGiven(first, want)) {
      const rest = first.slice(want.length).trim()
      if (rest) result[0] = rest
      else result.shift()
    }
  }
  return result
}

/** 续写：每段范文去掉框里已经印着的段首句，剩下的接在段首句后面。接不上的整段放到框下面。 */
function continuationEssayRests(essay: string, starters: readonly WritingGivenPart[]): { rests: (string | null)[]; extra: string[] } {
  const paragraphs = continuationEssayDisplayText(essay).split(/\n[ \t]*\n/).map(paragraph => paragraph.trim()).filter(Boolean)
  const rests: (string | null)[] = starters.map(() => null)
  const extra: string[] = []
  paragraphs.forEach((paragraph, index) => {
    const starter = index < starters.length
      // 卷面上的「Para 1.」这类段落标签照印，但范文里的已经去掉，比对时两边都不算它。
      ? collapseSpace(continuationEssayDisplayText(givenPlainText(starters[index])))
      : ''
    const flat = collapseSpace(paragraph)
    if (starter && startsWithGiven(flat, starter)) rests[index] = flat.slice(starter.length).trim()
    else extra.push(paragraph)
  })
  return { rests, extra }
}

function writingGivenIdentity(part: WritingGivenPart): Record<string, string> {
  if (typeof part === 'string') return {}
  if ('starterId' in part) {
    return { 'data-canonical-starter-id': part.starterId }
  }
  return {
    'data-canonical-given-part-id': part.givenPartId,
    'data-canonical-given-role': part.role,
    'data-canonical-given-placement': part.placement,
    ...(part.blockRef ? { 'data-canonical-block-id': part.blockRef } : {}),
  }
}

/** 整卷数据里的这篇和讲评里存的原卷范文是同一篇（只差空白）时，框下面只印一次。 */
function sameEssay(essay: UnofficialReferenceEssay, lectureSourceEssay: string | undefined): boolean {
  return Boolean(lectureSourceEssay?.trim())
    && collapseSpace(essay.paragraphs.map(paragraph => paragraph.text).join(' ')) === collapseSpace(lectureSourceEssay!)
}

/**
 * 一篇续写范文的两段在整卷数据里各存成一篇时（2024 全国 I），合成一篇印。
 * 第二篇要以第二段的段首句开头才算；两篇备选范文都从第一段写起，不合。
 */
function joinSplitContinuation(essays: UnofficialReferenceEssay[], starters: readonly WritingGivenPart[]): UnofficialReferenceEssay[] {
  const second = starters.length === 2 ? collapseSpace(continuationEssayDisplayText(givenPlainText(starters[1]))) : ''
  if (!second) return essays
  const result: UnofficialReferenceEssay[] = []
  for (const essay of essays) {
    const body = essay.paragraphs.filter(paragraph => continuationEssayDisplayText(paragraph.text).trim())
    const previous = result.at(-1)
    if (previous && previous.provenance === essay.provenance && body.length === 1
      && startsWithGiven(collapseSpace(continuationEssayDisplayText(body[0].text)), second)) {
      result[result.length - 1] = { ...previous, paragraphs: [...previous.paragraphs, ...body] }
    } else result.push(essay)
  }
  return result
}

type AnswerBoxBlock = Extract<WritingPageModel['blocks'][number], { kind: 'answerBox' }>

/**
 * 另一版范文的整框内容，和正在看的那版叠在同一格，只撑高：框按长的那版定高，
 * 切换时框下面不跳，短的那版多出来的空白都在落款下面。字由 CSS 画，不进页面文字。
 */
function OtherEssaySpacer({ block, essay, isContinuation }: {
  block: AnswerBoxBlock
  essay: string
  isContinuation: boolean
}): ReactNode {
  const continuation = isContinuation ? continuationEssayRests(essay, block.givenTop) : null
  const lines = continuation?.extra ?? applicationEssayBody(essay, block.givenTop, block.givenBottom)
  const givenTop = block.givenTop.map((part, index) => {
    const text = givenPlainText(part)
    const isTitle = typeof part !== 'string' && !('starterId' in part) && part.role === 'title'
    const line = (
      <p key={index}
        className={['pi-writing-answer-given', 'pi-writing-essay-spacer', isTitle ? 'pi-writing-answer-given--title' : ''].filter(Boolean).join(' ')}
        data-text={continuation
          ? `${continuationStarterDisplayText(text, index)} ${continuation.rests[index] ?? ''}`.trim()
          : filledApplicationGivenLine(essay, text) || text} />
    )
    return continuation ? <div key={index} className="pi-writing-continuation-row">{line}</div> : line
  })
  return (
    <div className="pi-writing-essay-face" aria-hidden="true">
      <div className="pi-writing-answer-top" style={block.drawingArea ? applicationDrawingAreaStyles.top : undefined}>
        {block.drawingArea ? (
          <>
            <div style={applicationDrawingAreaStyles.given}>{givenTop}</div>
            <div className="pi-writing-drawing-area pi-writing-essay-spacer" style={applicationDrawingAreaStyles.area}
              data-text={block.drawingArea.inlines.map(node => node.text).join('')} />
          </>
        ) : givenTop}
      </div>
      {lines.length > 0 && (
        <div className="pi-writing-answer-supplement">
          <div className="retained-writing-answer-copy">
            {lines.map((text, index) => <p key={index} className="retained-writing-answer-line pi-writing-essay-spacer" data-text={text} />)}
          </div>
        </div>
      )}
      {block.givenBottom.length > 0 && (
        <div className="pi-writing-answer-bottom" data-given-align={applicationClosingAlign(block.givenBottom) === 'left' ? 'left' : undefined}>
          {block.givenBottom.map((part, index) => (
            <p key={index} className="pi-writing-answer-given pi-writing-answer-given--tight pi-writing-essay-spacer" data-text={givenPlainText(part)} />
          ))}
        </div>
      )}
    </div>
  )
}

/** 作答框下面的一篇原卷范文：字照原样，一行一段（空行不印），不接框里给定的内容。 */
function SourceEssaySection({ label, source, paragraphs, isContinuation }: {
  label: string
  source: 'official' | 'unofficial'
  paragraphs: string[]
  isContinuation: boolean
}): ReactNode {
  const lines = paragraphs.map(text => isContinuation ? continuationEssayDisplayText(text) : text).filter(text => text.trim())
  if (lines.length === 0) return null
  return (
    <section className="retained-writing-answer-section" style={{ marginTop: 16 }} data-model-answer-source={source}>
      <h4 className="retained-writing-answer-label">{label}</h4>
      <div className="retained-writing-answer-copy">
        {lines.map((text, index) => <p key={index} className="retained-writing-answer-line">{text}</p>)}
      </div>
    </section>
  )
}

export function WritingPaperPage(props: Parameters<typeof WritingPaperPageContent>[0]) {
  return <PaperFontGate><WritingPaperPageContent {...props} /></PaperFontGate>
}

function WritingPaperPageContent({
  pageModel,
  children,
  lectureSourceEssay,
  unofficialReferenceEssays,
  onAnswerBoxActivate,
  lectureEssay,
  grammarFillPredecessorGroupId,
  applicationWritingPredecessorGroupId,
}: {
  pageModel: WritingPageModel
  children: ReactNode
  /** 讲评里存的原卷范文。原卷范文自带标题、称呼和落款，所以在框下面单独成篇，不进框（BUB-683）。 */
  lectureSourceEssay?: string
  unofficialReferenceEssays?: UnofficialReferenceEssay[]
  onAnswerBoxActivate?: () => void
  lectureEssay?: LectureEssay
  grammarFillPredecessorGroupId?: string
  applicationWritingPredecessorGroupId?: string
}) {
  const isApplicationWriting = pageModel.blocks.some(
    (block) =>
      block.kind === 'answerBox'
      && block.answerRegionRef === 'writing.application-box',
  )
  const isContinuationWriting = pageModel.blocks.some(
    (block) =>
      block.kind === 'answerBox'
      && block.answerRegionRef === 'writing.continuation-box',
  )
  // 段首句是卷面正文：在它上面点是查词、选字，框里别处才打开讲评。
  const handleAnswerBoxClick = onAnswerBoxActivate
    ? (event: MouseEvent<HTMLDivElement>) => {
        if ((event.target as Element).closest('.pi-writing-starter-text')) return
        onAnswerBoxActivate()
      }
    : undefined

  return (
    <div
      className={[
        'pi-writing-page',
        isApplicationWriting ? 'pi-writing-page--application' : '',
        isContinuationWriting ? 'pi-writing-page--continuation' : '',
      ].filter(Boolean).join(' ')}
      data-pi-writing-page=""
      style={
        isApplicationWriting
          ? { ...writingPageTokenStyle, ...applicationWritingPageStyle }
          : isContinuationWriting
            ? { ...writingPageTokenStyle, ...continuationWritingPageStyle }
            : writingPageTokenStyle
      }
    >
      {pageModel.blocks.map((block, index) => {
        switch (block.kind) {
          case 'partHeading':
            return (
              <h2
                key={index}
                className="pi-writing-part"
                data-canonical-instruction-id={block.instructionId}
                data-canonical-writing-chrome-role="part_heading"
                data-canonical-application-writing-rhythm-role={
                  isApplicationWriting ? 'part_heading' : undefined
                }
                data-canonical-continuation-writing-rhythm-role={
                  isContinuationWriting ? 'part_heading' : undefined
                }
                data-canonical-grammar-fill-rhythm-role={
                  grammarFillPredecessorGroupId
                    ? 'next_section'
                    : undefined
                }
                data-canonical-grammar-fill-following-for={
                  grammarFillPredecessorGroupId
                }
              >
                {renderSectionHeadingText(block.text)}
              </h2>
            )
          case 'sectionHeading':
            return (
              <h3
                key={index}
                className="pi-writing-section"
                data-canonical-instruction-id={block.instructionId}
                data-canonical-writing-chrome-role="section_heading"
                data-canonical-application-writing-rhythm-role={
                  isApplicationWriting
                    ? 'section_heading'
                    : isContinuationWriting
                      ? 'continuation_section'
                      : undefined
                }
                data-canonical-application-writing-following-for={
                  isContinuationWriting
                    ? applicationWritingPredecessorGroupId
                    : undefined
                }
                data-canonical-continuation-writing-rhythm-role={
                  isContinuationWriting ? 'section_heading' : undefined
                }
              >
                {renderSectionHeadingText(block.text)}
              </h3>
            )
          case 'instruction':
            return (
              <p
                key={index}
                className="pi-writing-instruction"
                data-canonical-instruction-id={block.instructionId}
                data-canonical-writing-chrome-role="instruction"
                data-canonical-application-writing-rhythm-role={
                  isContinuationWriting
                    ? 'continuation_prompt'
                    : undefined
                }
                data-canonical-continuation-writing-rhythm-role={
                  isContinuationWriting ? 'instruction' : undefined
                }
              >
                {block.text}
              </p>
            )
          case 'passage':
            return <div key={index} className="pi-writing-passage">{children}</div>
          case 'answerBox': {
            const essayInBox = lectureEssay !== undefined
            const continuationEssay = essayInBox && isContinuationWriting
              ? continuationEssayRests(lectureEssay.essay, block.givenTop)
              : null
            const applicationEssay = essayInBox && !isContinuationWriting
              ? applicationEssayBody(lectureEssay.essay, block.givenTop, block.givenBottom)
              : null
            const essayLines = applicationEssay ?? continuationEssay?.extra ?? []
            const givenTop = block.givenTop.map((part, lineIndex) => {
                      const partKey = typeof part === 'string'
                        ? `t${lineIndex}`
                        : 'starterId' in part
                          ? part.starterId
                          : part.givenPartId
                      const given = (
                        <p
                          className={[
                            'pi-writing-answer-given',
                            typeof part !== 'string'
                            && !('starterId' in part)
                            && part.role === 'title'
                              ? 'pi-writing-answer-given--title'
                              : '',
                          ].filter(Boolean).join(' ')}
                          {...writingGivenIdentity(part)}
                          data-canonical-continuation-writing-rhythm-role={
                            isContinuationWriting
                            && typeof part !== 'string'
                            && 'starterId' in part
                              ? `starter_${lineIndex + 1}`
                              : undefined
                          }
                          data-canonical-application-writing-rhythm-role={
                            typeof part !== 'string' && !('starterId' in part)
                              ? part.role === 'title'
                                ? 'given_title'
                                : part.role === 'salutation'
                                  ? 'given_addressee'
                                  : undefined
                              : undefined
                          }
                        >
                          {/* 题目留了空的标题（A Proposal on ____）：打开范文时印范文填好的那一行。 */}
                          {typeof part !== 'string' && 'starterId' in part
                            // 段首句自己一层：打开范文时后面接着印范文，查词和句末小笔只认这一句。
                            ? <span className="pi-writing-starter-text" data-canonical-block-id={part.contentRef}>{writingGivenText(part, lineIndex)}</span>
                            : (applicationEssay && filledApplicationGivenLine(lectureEssay!.essay, givenPlainText(part)))
                              || writingGivenText(part, isContinuationWriting ? lineIndex : null)}
                          {continuationEssay?.rests[lineIndex] && (
                            <span data-writing-essay-paragraph={lineIndex + 1}>
                              {' '}{continuationEssay.rests[lineIndex]}
                            </span>
                          )}
                        </p>
                      )
                      if (!isContinuationWriting) {
                        return <Fragment key={partKey}>{given}</Fragment>
                      }
                      return (
                        <div
                          key={partKey}
                          className="pi-writing-continuation-row"
                        >
                          {given}
                          {!continuationEssay && <span
                            className="pi-writing-continuation-writable-area"
                            data-canonical-continuation-writing-rhythm-role={
                              `writable_after_starter_${lineIndex + 1}`
                            }
                            aria-hidden="true"
                          />}
                        </div>
                      )
                    })
            const boxContent = (
              <>
                <div className="pi-writing-answer-top" style={block.drawingArea ? applicationDrawingAreaStyles.top : undefined}>
                  {block.drawingArea ? (
                    <>
                      <div style={applicationDrawingAreaStyles.given}>{givenTop}</div>
                      <div
                        className="pi-writing-drawing-area"
                        style={applicationDrawingAreaStyles.area}
                        data-canonical-drawing-area-id={block.drawingArea.drawingAreaId}
                        data-canonical-drawing-label-block-ref={block.drawingArea.labelBlockRef}
                      >
                        {block.drawingArea.inlines.map(node => (
                          <span key={node.nodeId} data-canonical-content-node-id={node.nodeId}
                            data-source-marks={sourceMarksAttr(node.marks)}>{node.text}</span>
                        ))}
                      </div>
                    </>
                  ) : givenTop}
                </div>
                {essayInBox && essayLines.length > 0 && (
                  <div
                    className="pi-writing-answer-supplement"
                    data-writing-answer-supplement=""
                  >
                    <div className="retained-writing-answer">
                      <section className="retained-writing-answer-section" data-model-answer-source="ai">
                        <div className="retained-writing-answer-copy">
                          {essayLines.map((paragraph, paragraphIndex) => (
                            <p key={paragraphIndex} className="retained-writing-answer-line">{paragraph}</p>
                          ))}
                        </div>
                      </section>
                    </div>
                  </div>
                )}
                {block.givenBottom.length > 0 && (
                  <div className="pi-writing-answer-bottom" data-given-align={applicationClosingAlign(block.givenBottom) === 'left' ? 'left' : undefined}>
                    {block.givenBottom.map((part, lineIndex) => (
                      <p
                        key={
                          typeof part === 'string'
                            ? `b${lineIndex}`
                            : 'starterId' in part
                              ? part.starterId
                              : part.givenPartId
                        }
                        className="pi-writing-answer-given pi-writing-answer-given--tight"
                        {...writingGivenIdentity(part)}
                        data-canonical-application-writing-rhythm-role={
                          typeof part !== 'string' && !('starterId' in part)
                            ? 'given_closing'
                            : undefined
                        }
                      >
                        {writingGivenText(part)}
                      </p>
                    ))}
                  </div>
                )}
              </>
            )
            return (
              <Fragment key={index}>
                {lectureEssay?.bar}
                <div
                  className={[
                    'pi-writing-answer-box',
                    block.drawingArea ? 'pi-writing-answer-box--drawing' : '',
                    block.answerRegionRef === 'writing.application-box'
                      ? 'pi-writing-answer-box--application'
                      : '',
                    block.answerRegionRef === 'writing.continuation-box'
                      ? 'pi-writing-answer-box--continuation'
                      : '',
                    block.givenBottom.length > 0 ? 'pi-writing-answer-box--letter' : '',
                    onAnswerBoxActivate ? 'pi-writing-answer-box--lecture-trigger' : '',
                    essayInBox ? 'pi-writing-answer-box--lecture-open' : '',
                    essayInBox ? 'pi-writing-answer-box--essay-open' : '',
                  ].filter(Boolean).join(' ')}
                  role="group"
                  aria-label={block.label}
                  data-canonical-application-semantic-signature={block.semanticSignature}
                  data-canonical-application-occurrence-signature={block.occurrenceSignature}
                  data-canonical-writing-semantic-signature={block.semanticSignature}
                  data-canonical-writing-occurrence-signature={block.occurrenceSignature}
                  data-canonical-answer-region-ref={block.answerRegionRef}
                  data-canonical-response-slot-id={block.responseSlotId}
                  data-canonical-response-ownership={block.ownership}
                  data-canonical-application-writing-rhythm-role={
                    block.answerRegionRef === 'writing.application-box'
                      ? 'response_box'
                      : undefined
                  }
                  data-canonical-continuation-writing-rhythm-role={
                    block.answerRegionRef === 'writing.continuation-box'
                      ? 'response_box'
                      : undefined
                  }
                  data-writing-lecture-trigger={onAnswerBoxActivate ? '' : undefined}
                  onClick={handleAnswerBoxClick}
                >
                  {/* 「打开讲评」是铺满框的一层透明键，不包着段首句：键里不能再放句末的小笔。鼠标点的是框，它给键盘和读屏用。 */}
                  {onAnswerBoxActivate && <button type="button" className="pi-writing-answer-open" aria-label={`${block.label}，点击打开讲评`} />}
                  {essayInBox ? (
                    <>
                      <div className="pi-writing-essay-face">{boxContent}</div>
                      {lectureEssay.otherEssay && (
                        <OtherEssaySpacer block={block} essay={lectureEssay.otherEssay} isContinuation={isContinuationWriting} />
                      )}
                    </>
                  ) : boxContent}
                </div>
                {lectureSourceEssay?.trim() && (
                  <SourceEssaySection
                    label={writingReferenceLabels.source}
                    source="official"
                    paragraphs={lectureSourceEssay.split('\n')}
                    isContinuation={isContinuationWriting}
                  />
                )}
                {(isContinuationWriting ? joinSplitContinuation(unofficialReferenceEssays ?? [], block.givenTop) : unofficialReferenceEssays)?.filter(essay => !sameEssay(essay, lectureSourceEssay)).map(essay => (
                  <SourceEssaySection
                    key={essay.referenceId}
                    label={essay.provenance === 'unofficial' ? writingReferenceLabels.unofficial : writingReferenceLabels.source}
                    source={essay.provenance === 'unofficial' ? 'unofficial' : 'official'}
                    paragraphs={essay.paragraphs.map(paragraph => paragraph.text)}
                    isContinuation={isContinuationWriting}
                  />
                ))}
              </Fragment>
            )
          }
          default:
            return null
        }
      })}
    </div>
  )
}
