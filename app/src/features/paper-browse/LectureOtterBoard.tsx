// 讲评栏空着时的獭獭和黑板（BUB-739，Owner 2026-12-28）：黑板写正在看的那一组，主键看整组，每道小题一个键；
// 鼠标停在卷面这一组的某题上，教鞭就转过去指那道题。
// 停题的状态放在这里，不放页面：换一次只重画黑板，不重画整卷。
import { useEffect, useState } from 'react'
import { OtterBoard } from '../../shared-ui/OtterBoard.tsx'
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

/** 挂上后等第一帧画出来再放獭獭：开讲评栏那一下要重排整卷，先让卷面动起来（不等的话要晚一两帧）。栏这时还没显出来，看不出晚。 */
function useAfterFirstFrame(): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setReady(true)) })
    return () => cancelAnimationFrame(frame)
  }, [])
  return ready
}

export type LectureBoardQuestion = { id: string; no: number | string; readiness: LectureReadiness; onOpen: () => void }

export function LectureOtterBoard({ title, readiness, opened, questions, caption, onOpen }: {
  /** 正在看的组；没有就只写「讲评」。 */
  title: string | null
  readiness: LectureReadiness
  /** 已经打开了这一组，讲评还没做好。 */
  opened: boolean
  /** 这一组的小题，点了什么也看不到的（没讲评也没答案）不要放进来；写作没有小题。 */
  questions: readonly LectureBoardQuestion[]
  /** 黑板上没有键时下面那一句；有键时用固定的一句。 */
  caption: string
  /** 不给 = 没有键：已经打开了，或这一组讲评没做、也没有答案可看（写作）。 */
  onOpen?: () => void
}) {
  const hovered = useHoveredQuestion(!opened)
  const ready = useAfterFirstFrame()
  if (!ready) return <div className="paper-browse-lecture-otter" />
  return (
    <OtterBoard className="paper-browse-lecture-otter" title={title ?? '讲评'}
      main={onOpen && { text: NOTE[readiness], label: `${title}：${NOTE[readiness]}`, onOpen }}
      say={opened ? '还没做好' : title ? '讲评还没做好' : ''}
      items={onOpen ? questions.map(({ id, no, readiness: state, onOpen: open }) => ({
        id, label: `第 ${no} 题`, short: String(no), note: NOTE[state], onOpen: open,
      })) : undefined}
      activeId={hovered}
      caption={onOpen ? '也可以直接点卷面上的题。' : caption} />
  )
}
