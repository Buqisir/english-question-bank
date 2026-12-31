import type { ReactNode } from 'react'
import type { ObjectiveTeachingView } from './objectiveTeachingContentAdapter.ts'
import { DisclosureIcon } from '../../icons/MotionIcons'
import { QuestionMark } from './QuestionMark'
import { FoldSection } from '../../shared-ui/FoldSection.tsx'

/**
 * 整篇材料（篇章结构 / 全文译文 / 长难句解析）。BUB-522（Owner 2026-12-17）：原来是三行灰色小字折叠，
 * 改成和选项同一族的卡片——卡头「名字 + 几段 / 几句」，右边「展开 / 收起」；篇章结构每段一行：
 * 段号小方块、作用（深字）、大意（浅字）。开合仍走共用 FoldSection（有过渡、收起的字页内查找搜得到）。
 * `discourseOpen`：整卷页讲评栏「整篇」视图里篇章结构默认打开，其余地方默认收着。
 */
export function ObjectiveTeachingContent({ content, discourseOpen = false }: {
  content: ObjectiveTeachingView | null
  discourseOpen?: boolean
}): ReactNode {
  if (!content) return null
  if (content.unavailable) return <p className="pi-ps-analysis-empty">这组讲评暂不可用</p>
  const cardSummary = (title: string, count: string) => (open: boolean) => (
    <>
      <span className="pi-objective-card-title">{title}</span>
      {count && <span className="pi-objective-card-count">{count}</span>}
      <span className="pi-objective-card-toggle">
        {open ? '收起' : '展开'}
        <DisclosureIcon size={14} expanded={open} />
      </span>
    </>
  )
  const paragraphCount = content.discourseItems.length
  return (
    <div className="pi-objective-teaching">
      {(content.discourseSummary || paragraphCount > 0) && (
        <FoldSection className="pi-objective-teaching-section pi-objective-card" summaryClassName="pi-objective-teaching-summary"
          defaultOpen={discourseOpen}
          summary={cardSummary('篇章结构', paragraphCount > 0 ? `${paragraphCount} 段` : '')}>
          <div className="pi-objective-discourse">
            {content.discourseSummary && <p className="pi-objective-discourse-summary">{content.discourseSummary}</p>}
            {paragraphCount > 0 && (
              <ol className="pi-objective-discourse-list">
                {content.discourseItems.map((item) => (
                  <li key={item.id}>
                    <span className="pi-objective-discourse-no" aria-hidden="true">{item.marker ?? item.label}</span>
                    <div>
                      <b>{item.functionText || item.label}</b>
                      {item.summary && <p>{item.summary}</p>}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </FoldSection>
      )}
      {content.translationParagraphs.length > 0 && (
        <FoldSection className="pi-objective-teaching-section pi-objective-card" summaryClassName="pi-objective-teaching-summary"
          summary={cardSummary('全文译文', `${content.translationParagraphs.length} 段`)}>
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
        <FoldSection className="pi-objective-teaching-section pi-objective-card" summaryClassName="pi-objective-teaching-summary"
          summary={cardSummary('长难句解析', `${content.longSentences.length} 句`)}>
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
