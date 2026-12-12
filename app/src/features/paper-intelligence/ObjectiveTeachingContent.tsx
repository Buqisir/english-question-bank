import type { ReactNode } from 'react'
import type { ObjectiveTeachingView } from './objectiveTeachingContentAdapter.ts'
import { DisclosureIcon } from '../../icons/MotionIcons'
import { QuestionMark } from './QuestionMark'
import { FoldSection } from '../../shared-ui/FoldSection.tsx'

export function ObjectiveTeachingContent({ content }: { content: ObjectiveTeachingView | null }): ReactNode {
  if (!content) return null
  if (content.unavailable) return <p className="pi-ps-analysis-empty">这组讲评暂不可用</p>
  return (
    <div className="pi-objective-teaching">
      {(content.discourseSummary || content.discourseItems.length > 0) && (
        <FoldSection className="pi-objective-teaching-section" summaryClassName="pi-objective-teaching-summary"
          summary={(open) => <><DisclosureIcon kind="branch" size={12} expanded={open} />篇章结构</>}>
          <div className="pi-objective-discourse">
            {content.discourseSummary && <p>{content.discourseSummary}</p>}
            {content.discourseItems.map((item) => (
              <p key={item.id}><b>{item.label}</b>{item.summary}{item.functionText && `；作用：${item.functionText}`}</p>
            ))}
          </div>
        </FoldSection>
      )}
      {content.translationParagraphs.length > 0 && (
        <FoldSection className="pi-objective-teaching-section" summaryClassName="pi-objective-teaching-summary"
          summary={(open) => <><DisclosureIcon kind="branch" size={12} expanded={open} />全文译文</>}>
          <div className="pi-objective-translation">
            {content.translationParagraphs.map((paragraph) => (
              <p key={paragraph.paragraphId} data-translation-paragraph-id={paragraph.paragraphId}>
                {paragraph.segments.map((segment, index) => (
                  <QuestionMark key={`${paragraph.paragraphId}-${index}`} segment={segment} />
                ))}
              </p>
            ))}
          </div>
        </FoldSection>
      )}
      {content.longSentences.length > 0 && (
        <FoldSection className="pi-objective-teaching-section" summaryClassName="pi-objective-teaching-summary"
          summary={(open) => <><DisclosureIcon kind="branch" size={12} expanded={open} />长难句解析</>}>
          <div className="pi-objective-long-sentences">
            {content.longSentences.map((sentence) => (
              <article key={sentence.sentenceId} data-selected-sentence-id={sentence.sentenceId}>
                {sentence.questionNos.length > 0 && <small>关联题目 {sentence.questionNos.join('、')}</small>}
                <p lang="en">{sentence.segments.map((segment, index) => segment.underlined
                  ? <u key={index}>{segment.text}</u>
                  : segment.text)}</p>
                <p><b>句子解析</b>{sentence.analysisZh}</p>
                <p><b>参考译文</b>{sentence.translationZh}</p>
              </article>
            ))}
          </div>
        </FoldSection>
      )}
    </div>
  )
}
