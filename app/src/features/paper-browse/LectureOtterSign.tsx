// 讲评栏空着时的獭獭（BUB-739，Owner 2026-12-28）：牌子写正在看的那一组，鼠标停在卷面某题上就先换成那一题。
// 停题的状态放在这里，不放页面：换一次字只重画牌子，不重画整卷。
import { useEffect, useState } from 'react'
import { OtterSign } from '../../shared-ui/OtterSign.tsx'
import type { LectureReadiness } from './lectureReadiness.ts'

/** 停够这么久才换，鼠标扫过去不闪。 */
const HOVER_DELAY_MS = 120
const QUESTION = '[data-canonical-question-id], [data-paper-question-id]'

function useHoveredQuestion(enabled: boolean): string | null {
  const [hovered, setHovered] = useState<string | null>(null)
  useEffect(() => {
    if (!enabled || !window.matchMedia('(hover: hover)').matches) return
    let timer = 0
    let next: string | null = null
    const point = (id: string | null) => {
      if (id === next) return
      next = id
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setHovered(id), HOVER_DELAY_MS)
    }
    const over = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      const element = event.target instanceof Element ? event.target.closest(QUESTION) : null
      point(element?.getAttribute('data-canonical-question-id') ?? element?.getAttribute('data-paper-question-id') ?? null)
    }
    const leave = () => point(null)
    document.addEventListener('pointerover', over)
    document.documentElement.addEventListener('pointerleave', leave)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('pointerover', over)
      document.documentElement.removeEventListener('pointerleave', leave)
      setHovered(null)
    }
  }, [enabled])
  return hovered
}

const NOTE: Record<LectureReadiness, string> = { ready: '看讲评', none: '看答案', unknown: '点开看' }

export function LectureOtterSign({ title, readiness, opened, question, caption, onOpen }: {
  /** 正在看的组；没有就只剩一块写着「讲评」的牌子。 */
  title: string | null
  readiness: LectureReadiness
  /** 已经打开了这一组，讲评还没做好。 */
  opened: boolean
  /** 卷面上的题：题号和讲评做好了没有。认不出的、点了什么也看不到的给 null。 */
  question: (questionId: string) => { no: number | string; readiness: LectureReadiness } | null
  /** 牌子不能点时下面那一句；能点时用固定的一句。 */
  caption: string
  /** 不给 = 牌子不能点：已经打开了，或这一组讲评没做、也没有答案可看（写作）。 */
  onOpen?: (sign: HTMLElement) => void
}) {
  const hoveredId = useHoveredQuestion(!opened)
  const hovered = !opened && hoveredId ? question(hoveredId) : null
  const note = opened || !title ? undefined : onOpen ? NOTE[readiness] : '讲评还没做好'
  return (
    <OtterSign className="paper-browse-lecture-otter"
      title={hovered ? `第 ${hovered.no} 题` : opened ? '还没做好' : title ?? '讲评'}
      note={hovered ? (hovered.readiness === 'ready' ? '点一下就讲' : NOTE[hovered.readiness]) : note}
      label={onOpen ? `${title}：${note}` : undefined}
      caption={onOpen ? '点牌子，或者点卷面上的一道题。' : caption}
      onOpen={onOpen} />
  )
}
