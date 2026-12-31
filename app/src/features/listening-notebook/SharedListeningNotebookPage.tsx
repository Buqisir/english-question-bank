import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { EmptyState } from '../../shared-ui/EmptyState'
import { PaperGroupSkeleton, SkeletonGate } from '../../shared-ui/Skeleton'
import { surfaceProps } from '../../shared-ui/surfaceProps.ts'
import { ensurePaperFonts } from '../../shared-ui/papersurface/paperFontLoader'
import { NotebookError, readSharedNotebook, reviewSharedNotebook, type SharedNotebookEntry, type SharedReview } from './api'
import { NotebookWorkspace } from './NotebookPractice'
import { practiceUnits, type AnswerState, type UnlockAnswers } from './practiceUnits'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import '../paper-browse/paperBrowsePage.css'
import './listeningNotebook.css'
import './phone/listeningPhone.css'

// 分享失效（BUB-332）：只给说明，不给「刷新」，刷新也拿不回来。
const unavailable = '这个分享已失效，可以请老师重新发一个链接。'
type Data = Awaited<ReturnType<typeof readSharedNotebook>>

/** 交了作答之后服务器给的答案、原文和讲评，并回这一题（体检 S13）。 */
function withReview(item: SharedNotebookEntry, review: SharedReview | undefined): SharedNotebookEntry {
  if (!review) return item
  const question = { ...item.question, ...review.question }
  if (item.availability !== 'ready') return { ...item, answersHidden: false, question }
  return { ...item, answersHidden: false, question,
    transcript: review.transcript ?? null, material: review.material ?? null, analysis: review.analysis ?? null }
}

export function SharedListeningNotebookPage({ shareId }: { shareId: string }) {
  const [data, setData] = useState<Data | null>(null)
  const [problem, setProblem] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const questionHeading = useRef<HTMLHeadingElement>(null)
  const focusQuestion = useRef(false)
  const audio = useRef<HTMLAudioElement | null>(null)
  const answers = useRef(new Map<string, AnswerState>())
  const [reviews, setReviews] = useState<Record<string, SharedReview>>({})
  const unlock = useCallback<UnlockAnswers>(async attempts => {
    const result = await reviewSharedNotebook(shareId, attempts.map(({ entry, optionId }) => ({ itemId: entry.id, optionId })))
    setReviews(previous => ({ ...previous, ...Object.fromEntries(result.items.map(item => [item.id, item])) }))
  }, [shareId])

  const registerAudio = useCallback((node: HTMLAudioElement | null) => {
    if (audio.current !== node) audio.current?.pause()
    audio.current = node
  }, [])

  const refresh = useCallback(() => {
    audio.current?.pause()
    heading.current?.focus()
    setProblem('')
    setData(null)
    setReviews({})
    setAttempt(value => value + 1)
  }, [])

  useLayoutEffect(() => () => { audio.current?.pause() }, [])

  useEffect(() => {
    if (!shareId) return
    const controller = new AbortController()
    const { signal } = controller
    readSharedNotebook(shareId, signal).then(result => {
      if (signal.aborted) return
      setData(result)
      void ensurePaperFonts(result.items).catch(() => {})
    }).catch(error => {
      if (signal.aborted) return
      setProblem(error instanceof NotebookError && error.status === 404
        ? unavailable : '分享题本没有打开，可以再试一次。')
    })
    return () => controller.abort()
  }, [shareId, attempt])

  const items = (data?.items ?? []).map(item => withReview(item, reviews[item.id]))
  const units = practiceUnits(items)
  const current = units.find(unit => unit.items.some(item => item.id === selected)) ?? units[0]

  function choose(id: string) {
    if (current?.id === id) return
    audio.current?.pause()
    focusQuestion.current = true
    setSelected(id)
  }

  useLayoutEffect(() => {
    if (!focusQuestion.current || !questionHeading.current) return
    focusQuestion.current = false
    questionHeading.current.focus()
  }, [current?.id])

  return <div className="notebook-page notebook-page--shared">
    <main {...pageColumnProps('wide', 'notebook-shell')} aria-labelledby="shared-notebook-title">
      <h1 id="shared-notebook-title" ref={heading} tabIndex={-1}>{data?.notebook.name ?? '分享题本'}</h1>
      <SkeletonGate pending={Boolean(shareId) && !data && !problem} label="正在打开分享题本" skeleton={
        <div {...surfaceProps({ variant: 'sheet', padding: 'md' })} aria-hidden="true"><PaperGroupSkeleton /></div>}>
      {!shareId || problem === unavailable ? <EmptyState scene="gone" role="alert">{unavailable}</EmptyState>
        : problem ? <EmptyState scene="offline" role="alert" action={{ label: '重试', onClick: refresh }}>{problem}</EmptyState>
        : !data ? null
        : !current ? <EmptyState scene="listening">这本题本还没有题。</EmptyState>
        : <NotebookWorkspace units={units} current={current} memory={answers.current}
          answerKeyFor={item => `eqb:listening-notebook-share:${JSON.stringify([shareId, item.id, item.publication.publicationDigest])}`}
          onChoose={choose} onAudio={registerAudio} refreshAudio={refresh} headingRef={questionHeading} unlock={unlock} />}
      </SkeletonGate>
    </main>
  </div>
}
