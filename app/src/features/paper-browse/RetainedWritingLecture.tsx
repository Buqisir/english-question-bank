import type { ReactNode } from 'react'
import type {
  ApplicationWritingAnalysis,
  ReviewCard,
  WritingAnalysis,
} from '../../domain/paperAsset.ts'
import {
  isCompleteApplicationReviewCard,
  projectApplicationReviewCardDisplay,
} from '../../../../shared/writing/applicationReviewCard.mjs'

export function isCompleteReviewCard(value: unknown): value is ReviewCard {
  return isCompleteApplicationReviewCard(value)
}

/** 范文的名字。原卷范文和答案 PDF、讲义 PDF 一样就叫「参考范文」。 */
export const writingReferenceLabels = {
  unofficial: '非官方参考范文',
  source: '参考范文',
  ai: 'AI 参考范文',
} as const

/**
 * 讲评打开时要印的整卷数据范文：讲评里存了原卷范文就印讲评那一份；
 * 只有 AI 范文时，整卷数据里的原卷范文照样要印（BUB-683）。
 */
export function referenceEssaysToShow<Essay extends { provenance?: 'unofficial' }>(
  essays: Essay[] | undefined,
  analysis: Pick<WritingAnalysis, 'officialModelAnswer'> | undefined,
): Essay[] | undefined {
  return essays?.filter(essay => essay.provenance === 'unofficial' || analysis?.officialModelAnswer === undefined)
}

export function hasCompleteApplicationLecturePayload(payload: {
  sourceTaskType: string | undefined
  analysis: WritingAnalysis | undefined
}): payload is {
  sourceTaskType: 'application'
  analysis: ApplicationWritingAnalysis
} {
  const { sourceTaskType, analysis } = payload
  return (
    sourceTaskType === 'application'
    && analysis?.taskType === 'application'
    && (analysis.modelAnswer === undefined
      || (typeof analysis.modelAnswer === 'string' && analysis.modelAnswer.trim().length > 0))
    && isCompleteReviewCard(analysis.reviewCard)
  )
}

export function getRetainedWritingLecture({
  lectureOpen,
  panelGroupId,
  groupId,
  sourceTaskType,
  analysis,
}: {
  lectureOpen: boolean
  panelGroupId: string | null
  groupId: string
  sourceTaskType: string | undefined
  analysis: WritingAnalysis | undefined
}): ApplicationWritingAnalysis | null {
  const payload = { sourceTaskType, analysis }
  if (
    !lectureOpen
    || panelGroupId !== groupId
    || !hasCompleteApplicationLecturePayload(payload)
  ) return null
  return payload.analysis
}

function ReviewCardRow({ label, values }: { label: string; values: string[] }): ReactNode {
  return (
    <div className="retained-writing-card-row">
      <dt>{label}</dt>
      <dd className="retained-writing-card-row-values">
        {values.map((value, index) => <span key={index}>{value}</span>)}
      </dd>
    </div>
  )
}

export function RetainedReviewCard({ reviewCard }: { reviewCard: ReviewCard }): ReactNode {
  const display = projectApplicationReviewCardDisplay(reviewCard)
  if (!display) return null
  return (
    <div className="retained-writing-card" data-review-card-version={display.sourceVersion}>
      <section
        className="retained-writing-card-section retained-writing-card-section--basics"
        data-review-section="basics"
      >
        <h5>基本审题</h5>
        <dl>
          <ReviewCardRow label="形式" values={[display.form]} />
          <ReviewCardRow label="主题与目的" values={display.topicPurpose} />
          <ReviewCardRow label="人称" values={[display.person]} />
          <ReviewCardRow label="时态" values={[display.tense]} />
        </dl>
      </section>
      <section
        className="retained-writing-card-section retained-writing-card-section--points"
        data-review-section="points"
      >
        <h5>内容要点</h5>
        <ol className="retained-writing-card-points">
          {display.points.map((point, index) => <li key={index}>{point}</li>)}
        </ol>
      </section>
      <section
        className="retained-writing-card-section retained-writing-card-section--reader"
        data-review-section="reader"
      >
        <h5>读者意识</h5>
        <dl>
          <ReviewCardRow label="读者与关系" values={display.readerRelationship} />
          <ReviewCardRow label="读者需要" values={display.readerNeeds} />
          <ReviewCardRow label="写作价值" values={[display.value]} />
        </dl>
      </section>
    </div>
  )
}
