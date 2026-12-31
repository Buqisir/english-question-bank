import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AppTopbar } from '../../../components/AppTopbar'
import { EmptyState } from '../../../shared-ui/EmptyState'
import { PaperGroupSkeleton, SkeletonGate } from '../../../shared-ui/Skeleton'
import { ensurePaperFonts } from '../../../shared-ui/papersurface/paperFontLoader'
import { readMaterialEntries, type SimilarCard } from '../api'
import { NotebookWorkspace } from '../NotebookPractice'
import { practiceUnits, type AnswerState, type PracticeUnit } from '../practiceUnits'

const idle = () => {}

/** 手机做题时的外框：顶栏只剩「退出、任务名、进度」，下面整屏给题。 */
export function PracticeScreen({ title, detail, progress, track, onExit, children }: {
  title: string
  detail?: string
  progress?: ReactNode
  track?: ReactNode
  onExit: () => void
  children: ReactNode
}) {
  return <div className="notebook-task">
    <AppTopbar user={null} onLogout={idle} pageWidth="wide" task={{ exitLabel: '退出', onExit, title, detail, progress }} />
    {track}
    {children}
  </div>
}

/** 找题里点开的一段：不在题本里也能直接练。 */
export function MaterialScreen({ card, entries, userId, title, finish, onChecked, onExit }: {
  card: SimilarCard
  /** 已经取好的题，不再取一次。 */
  entries?: Awaited<ReturnType<typeof readMaterialEntries>>
  userId: string | undefined
  title: string
  /** 核对后的主键；不给就是「再找一段」，按了退出。 */
  finish?: { label: string; onClick: () => void }
  onChecked: () => void
  onExit: () => void
}) {
  const [units, setUnits] = useState<PracticeUnit[] | null>(() => entries ? practiceUnits(entries) : null)
  const [failed, setFailed] = useState(false)
  const [memory] = useState(() => new Map<string, AnswerState>())
  const audio = useRef<HTMLAudioElement | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const loading = entries ? Promise.resolve(entries) : readMaterialEntries(card.paperId, card.segmentId, controller.signal)
    loading.then(loaded => {
      if (!entries) setUnits(practiceUnits(loaded))
      void ensurePaperFonts(loaded).catch(idle)
    }).catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => { controller.abort(); audio.current?.pause() }
  }, [card, entries])
  return <PracticeScreen title={title} onExit={onExit}>
    {failed ? <EmptyState scene="offline" role="alert" action={{ label: '回到找题', onClick: onExit }}>这段暂时打不开。</EmptyState>
      : <SkeletonGate pending={!units} label="正在打开这段" skeleton={<PaperGroupSkeleton />}>
        {units?.[0] && <NotebookWorkspace single units={units} current={units[0]} memory={memory}
          answerKeyFor={entry => `eqb:listening-find:${JSON.stringify([userId, entry.source.paperId, entry.source.questionId, entry.publication.publicationDigest])}`}
          onChoose={idle} onAudio={node => { audio.current = node }} similar={{ userId, entry: 'find' }} onUnitChecked={onChecked} finish={finish ?? { label: '再找一段', onClick: onExit }} />}
      </SkeletonGate>}
  </PracticeScreen>
}
