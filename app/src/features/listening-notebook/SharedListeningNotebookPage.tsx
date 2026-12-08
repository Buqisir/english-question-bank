import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Notice } from '../../shared-ui/Notice'
import { ensurePaperFonts } from '../../shared-ui/papersurface/paperFontLoader'
import { NotebookError, readSharedNotebook } from './api'
import { NotebookWorkspace } from './NotebookPractice'
import { practiceUnits, type AnswerState } from './practiceUnits'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import '../paper-browse/paperBrowsePage.css'
import './listeningNotebook.css'

// 分享失效（BUB-332）：只给说明，不给「刷新」，刷新也拿不回来。
const unavailable = '这个分享已失效，可以请老师重新发一个链接。'
type Data = Awaited<ReturnType<typeof readSharedNotebook>>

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

  const registerAudio = useCallback((node: HTMLAudioElement | null) => {
    if (audio.current !== node) audio.current?.pause()
    audio.current = node
  }, [])

  const refresh = useCallback(() => {
    audio.current?.pause()
    heading.current?.focus()
    setProblem('')
    setData(null)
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

  const items = data?.items ?? []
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
      {!shareId ? <Notice kind="error">{unavailable}</Notice>
        : problem ? <Notice kind="error" action={problem === unavailable ? undefined : { label: '重试', onClick: refresh }}>{problem}</Notice>
        : !data ? <Notice kind="waiting">正在打开分享题本</Notice>
        : !current ? <Notice kind="info">这本题本还没有题。</Notice>
        : <NotebookWorkspace units={units} current={current} memory={answers.current}
          answerKeyFor={item => `eqb:listening-notebook-share:${JSON.stringify([shareId, item.id, item.publication.publicationDigest])}`}
          onChoose={choose} onAudio={registerAudio} refreshAudio={refresh} headingRef={questionHeading} />}
    </main>
  </div>
}
