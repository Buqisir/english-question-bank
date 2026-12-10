/**
 * 个人空间「我的进展」（方案二期 N4）。先上听力：按设问类型画技能条；词汇掌握条等学生复习线程的 summary 到位后加在下面。
 *
 * 数据来自 GET /api/my-space/overview 的 progress.listening（= server/listening-rec/progress.mjs listeningProgress 原样），
 * 首页不在这里取数，只管画。规矩（方案「六条版面规矩」「手机端、低带宽地区与残障学生」）：
 * - 没有作答数据整块不出现（只组卷的老师看不到这一层）。
 * - 条只和自己比，按分类表固定顺序排，不按正确率排名。
 * - 全块只有一个下一步：最弱的那一类（做够 5 道、做对不到八成）旁边放「看错题」。每条都放键会变成一排按钮。
 * - 算法放进 ⓘ，不常驻说明小字。
 * - 手机（窄于 640px）默认收起，首屏留给「今天」和「我的东西」。
 */

import { useId, useState } from 'react'
import { Button, ButtonLink } from '../../shared-ui/Button.tsx'
import { InfoButton } from '../../shared-ui/InfoButton.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { SkillBar, SkillBarList } from '../../shared-ui/SkillBar.tsx'
import { Surface } from '../../shared-ui/Surface.tsx'
import { ArrowRight, ChevronDown } from '../../icons'
import { MISTAKES_NOTEBOOK_ID } from '../listening-notebook/mistakesRoute'
import { SKILL_BAR_MIN_ATTEMPTS, weakestStemType, type ListeningProgress } from './progressModel'
import './myProgressSection.css'

const NARROW_QUERY = '(max-width: 640px)'

function startsCollapsed() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NARROW_QUERY).matches
}

export type MyProgressSectionProps = {
  listening: ListeningProgress | null
  loading?: boolean
  /** 站内跳转（不整页刷新）；不给就照普通链接走。 */
  onNavigate?: (href: string) => void
}

export function MyProgressSection({ listening, loading = false, onNavigate }: MyProgressSectionProps) {
  const headingId = useId()
  const bodyId = useId()
  const [collapsible] = useState(startsCollapsed)
  const [open, setOpen] = useState(() => !collapsible)
  const hasListening = Boolean(listening && listening.attempted > 0)
  if (!loading && !hasListening) return null

  const weakest = listening ? weakestStemType(listening.stemTypes) : null
  const mistakesHref = `?${new URLSearchParams({ view: 'listening-notebook', notebookId: MISTAKES_NOTEBOOK_ID })}`

  return (
    <section className="my-progress" aria-labelledby={headingId}>
      <div className="my-progress-head">
        <h2 id={headingId} className="my-progress-title">我的进展</h2>
        {collapsible ? (
          <Button
            tone="subtle"
            size="sm"
            className="my-progress-toggle"
            data-open={open ? 'true' : 'false'}
            aria-expanded={open}
            aria-controls={bodyId}
            icon={<ChevronDown size={16} />}
            onClick={() => setOpen(value => !value)}
          >
            {open ? '收起' : '展开'}
          </Button>
        ) : null}
      </div>
      <div id={bodyId} hidden={!open}>
        <SkeletonGate
          pending={loading}
          label="我的进展加载中"
          skeleton={<ProgressSkeleton />}
        >
          {listening && hasListening ? (
            <Surface variant="board" padding="md" className="my-progress-board" as="div">
              <div className="my-progress-board-head">
                <h3 className="my-progress-board-title">听力 · 按设问类型</h3>
                <InfoButton question="怎么算的？" topic="听力进展算法">
                  {`每道题只看你最近一次在网站上核对的作答，重做对了就算对。考完自己记的错题不算进来。做过不满 ${SKILL_BAR_MIN_ATTEMPTS} 道的类型先不画条。`}
                </InfoButton>
              </div>
              <SkillBarList aria-label="听力各设问类型的做对和做过题数">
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
                        href={mistakesHref}
                        aria-label={`看错题：${item.label}`}
                        onClick={event => {
                          if (!onNavigate || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                          event.preventDefault()
                          onNavigate(mistakesHref)
                        }}
                      >
                        看错题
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
