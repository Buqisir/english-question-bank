/**
 * 个人空间「我的进展」（方案二期 N4；样子 2026-12-22 换成摊开的记录本，BUB-571）。先上听力：按设问类型一行一类。
 *
 * 数据来自 GET /api/my-space/overview 的 progress.listening（= server/listening-rec/progress.mjs listeningProgress 原样），
 * 首页不在这里取数，只管画。规矩（方案「六条版面规矩」「手机端、低带宽地区与残障学生」）：
 * - 没有作答数据整块不出现（只组卷的老师看不到这一层）。
 * - 只和自己比，按分类表固定顺序排，不按正确率排名。
 * - 全块只有一个下一步：最弱的那一类（做够 5 道、做对不到八成）旁边放「看错题」。每行都放键会变成一排按钮。
 * - 算法放进 ⓘ，不常驻说明小字。
 * - 不再有「收起」键：换成本子以后只占几行，和桌上别的东西一样一直摆着。
 */

import { useId } from 'react'
import { ButtonLink } from '../../shared-ui/Button.tsx'
import { InfoButton } from '../../shared-ui/InfoButton.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { RecordBook } from '../../shared-ui/deskObjects/RecordBook.tsx'
import { ArrowRight } from '../../icons'
import { mistakesHref } from '../listening-notebook/mistakesRoute'
import { mySpaceCopy as copy } from './mySpaceCopy.ts'
import { SKILL_BAR_MIN_ATTEMPTS, weakestStemType, type ListeningProgress } from './progressModel'
import './myProgressSection.css'

export type MyProgressSectionProps = {
  listening: ListeningProgress | null
  loading?: boolean
  /** 站内打开「我的错题」（不整页刷新）；不给就照普通链接走。 */
  onOpenMistakes?: () => void
}

export function MyProgressSection({ listening, loading = false, onOpenMistakes }: MyProgressSectionProps) {
  const headingId = useId()
  const hasListening = Boolean(listening && listening.attempted > 0)
  if (!loading && !hasListening) return null
  const weakest = listening ? weakestStemType(listening.stemTypes) : null

  return (
    // 层的外框和层名照首页另外两层（MySpaceHome.css .my-space-layer / .my-space-layer-label）。
    <section className="my-space-layer my-progress" aria-labelledby={headingId}>
      <h2 id={headingId} className="my-space-layer-label">{copy.progress}</h2>
      <SkeletonGate pending={loading} label={copy.progressLoading} skeleton={<ProgressSkeleton />}>
        {listening && hasListening ? (
          <RecordBook
            aria-label={copy.progressListLabel}
            minAttempts={SKILL_BAR_MIN_ATTEMPTS}
            title={(
              <>
                <h3 className="my-progress-title">{copy.progressListening}</h3>
                <InfoButton question={copy.progressInfoQuestion} topic={copy.progressInfoTopic}>
                  {copy.progressInfo(SKILL_BAR_MIN_ATTEMPTS)}
                </InfoButton>
              </>
            )}
            rows={listening.stemTypes.map(item => ({
              ...item,
              action: weakest?.id === item.id ? (
                <ButtonLink
                  tone="strong"
                  size="md"
                  icon={<ArrowRight size={16} />}
                  href={mistakesHref()}
                  aria-label={copy.progressMistakesLabel(item.label)}
                  onClick={event => {
                    if (!onOpenMistakes || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                    event.preventDefault()
                    onOpenMistakes()
                  }}
                >
                  {copy.progressMistakes}
                </ButtonLink>
              ) : undefined,
            }))}
          />
        ) : null}
      </SkeletonGate>
    </section>
  )
}

function ProgressSkeleton() {
  return (
    <div className="my-progress-skeleton">
      {[0, 1, 2].map(index => <Skeleton key={index} height={12} width={index === 2 ? '62%' : '100%'} />)}
    </div>
  )
}
