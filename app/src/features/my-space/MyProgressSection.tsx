/**
 * 个人空间「我的进展」（方案二期 N4）。先上听力：按设问类型画技能条；词汇掌握条等学生复习线程的 summary 到位后加在下面。
 *
 * 数据来自 GET /api/my-space/overview 的 progress.listening（= server/listening-rec/progress.mjs listeningProgress 原样），
 * 首页不在这里取数，只管画。规矩（方案「六条版面规矩」「手机端、低带宽地区与残障学生」）：
 * - 没有作答数据整块不出现（只组卷的老师看不到这一层）。
 * - 条只和自己比，按分类表固定顺序排，不按正确率排名。
 * - 全块只有一个下一步：最弱的那一类（做够 5 道、做对不到八成）旁边放「看错题」。每条都放键会变成一排按钮。
 * - 算法放进 ⓘ，不常驻说明小字。
 * - 默认展开；可以收起（电脑和手机都有这个键），收起状态只记在本机 localStorage，不进服务器（Fable 规划线程 2026-12-11 定）。
 */

import { useId, useState } from 'react'
import { Button, ButtonLink } from '../../shared-ui/Button.tsx'
import { InfoButton } from '../../shared-ui/InfoButton.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { SkillBar, SkillBarList } from '../../shared-ui/SkillBar.tsx'
import { Surface } from '../../shared-ui/Surface.tsx'
import { ArrowRight, ChevronDown } from '../../icons'
import { mistakesHref } from '../listening-notebook/mistakesRoute'
import { mySpaceCopy as copy } from './mySpaceCopy.ts'
import { SKILL_BAR_MIN_ATTEMPTS, weakestStemType, type ListeningProgress } from './progressModel'
import './myProgressSection.css'

const COLLAPSED_KEY = 'eqb.my-space.progress-collapsed.v1'

function readCollapsed() {
  try { return window.localStorage.getItem(COLLAPSED_KEY) === '1' } catch { return false }
}

function writeCollapsed(collapsed: boolean) {
  try {
    if (collapsed) window.localStorage.setItem(COLLAPSED_KEY, '1')
    else window.localStorage.removeItem(COLLAPSED_KEY)
  } catch { /* 存不了就只在这次打开里记着 */ }
}

export type MyProgressSectionProps = {
  listening: ListeningProgress | null
  loading?: boolean
  /** 站内打开「我的错题」（不整页刷新）；不给就照普通链接走。 */
  onOpenMistakes?: () => void
}

export function MyProgressSection({ listening, loading = false, onOpenMistakes }: MyProgressSectionProps) {
  const headingId = useId()
  const bodyId = useId()
  const [open, setOpen] = useState(() => !readCollapsed())
  const hasListening = Boolean(listening && listening.attempted > 0)
  if (!loading && !hasListening) return null

  const weakest = listening ? weakestStemType(listening.stemTypes) : null
  const mistakesLink = mistakesHref()

  return (
    // 层的外框和层名照首页另外两层（MySpaceHome.css .my-space-layer / .my-space-layer-label）。
    <section className="my-space-layer my-progress" aria-labelledby={headingId}>
      <div className="my-progress-head">
        <h2 id={headingId} className="my-space-layer-label">{copy.progress}</h2>
        <Button
          tone="subtle"
          size="sm"
          className="my-progress-toggle"
          data-open={open ? 'true' : 'false'}
          aria-expanded={open}
          aria-controls={bodyId}
          icon={<ChevronDown size={16} />}
          onClick={() => { writeCollapsed(open); setOpen(!open) }}
        >
          {open ? copy.progressCollapse : copy.progressExpand}
        </Button>
      </div>
      <div id={bodyId} hidden={!open}>
        <SkeletonGate
          pending={loading}
          label={copy.progressLoading}
          skeleton={<ProgressSkeleton />}
        >
          {listening && hasListening ? (
            <Surface variant="board" padding="md" className="my-progress-board" as="div">
              <div className="my-progress-board-head">
                <h3 className="my-progress-board-title">{copy.progressListening}</h3>
                <InfoButton question={copy.progressInfoQuestion} topic={copy.progressInfoTopic}>
                  {copy.progressInfo(SKILL_BAR_MIN_ATTEMPTS)}
                </InfoButton>
              </div>
              <SkillBarList aria-label={copy.progressListLabel}>
                {listening.stemTypes.map(item => (
                  <SkillBar
                    key={item.id}
                    label={item.label}
                    correct={item.correct}
                    attempted={item.attempted}
                    minAttempts={SKILL_BAR_MIN_ATTEMPTS}
                    action={weakest?.id === item.id ? (
                      <ButtonLink
                        tone="strong"
                        size="md"
                        icon={<ArrowRight size={16} />}
                        href={mistakesLink}
                        aria-label={copy.progressMistakesLabel(item.label)}
                        onClick={event => {
                          if (!onOpenMistakes || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                          event.preventDefault()
                          onOpenMistakes()
                        }}
                      >
                        {copy.progressMistakes}
                      </ButtonLink>
                    ) : undefined}
                  />
                ))}
              </SkillBarList>
            </Surface>
          ) : null}
        </SkeletonGate>
      </div>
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
