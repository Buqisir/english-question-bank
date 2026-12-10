import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { Button } from '../../shared-ui/Button'
import { Chip, ChipToggle } from '../../shared-ui/Chip'
import { EmptyState } from '../../shared-ui/EmptyState'
import { InfoButton } from '../../shared-ui/InfoButton'
import { Notice } from '../../shared-ui/Notice'
import { Row, RowList } from '../../shared-ui/Row'
import { ensurePaperFonts } from '../../shared-ui/papersurface/paperFontLoader'
import { notebookErrorCopy, readMistakeMaterial, readMistakes, type MistakeGroup, type MistakeItem, type ReadyEntry, type SharedNotebookEntry } from './api'
import { NotebookWorkspace } from './NotebookPractice'
import { practiceUnits, type AnswerState } from './practiceUnits'
import { DICTATION_CAUSE_HINTS, DICTATION_CAUSES, type DictationCause } from '../../../../shared/listening-rec/dictation.mjs'
import './listeningNotebook.css'

/**
 * 我的错题（Spec「听力题本 · 听后训练与相似推荐 Spec v2」第二刀，Owner 2026-12-08「开干」）：
 * 每道题只看最近一次作答，还错着的按掉进的坑分组，常掉的坑排前面。点开一道直接回到当时的解析对照，
 * 下面给「同坑新题」；不强制重做，学生自己点「重做这段」做对了，这道就不在这里了。
 * 错因（第三刀）：错了以后听写过证据句的题带错因，列表上面按错因筛，第二层还是按坑分。
 */

type Data = { total: number; groups: MistakeGroup[] }
type Opened = { item: MistakeItem; group: MistakeGroup } & ({ status: 'loading' | 'error' } | { status: 'ready'; entries: ReadyEntry[] })

const itemKey = (item: MistakeItem) => `${item.paperId}|${item.questionId}`

function mistakeTitle(item: MistakeItem) {
  return [`第 ${item.questionNo} 题`, item.stemType?.label].filter(Boolean).join(' · ')
}

export function ListeningMistakesPage({ userId, shellNav, onBack, onReturnContentReady, openFirst }: {
  userId: string | undefined
  /** 从整卷页「记错题」的「去听一遍」过来：读完列表直接打开这道。 */
  openFirst?: { paperId: string; questionId: string }
  shellNav: AppTopbarNav
  onBack: () => void
  onReturnContentReady?: (state: 'pending' | 'ready' | 'unavailable') => void
}) {
  const [data, setData] = useState<Data | null>(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [opened, setOpened] = useState<Opened | null>(null)
  const [cause, setCause] = useState<DictationCause | null>(null)
  const alive = useRef(false)
  const audio = useRef<HTMLAudioElement | null>(null)
  const [answers] = useState(() => new Map<string, AnswerState>())
  const heading = useRef<HTMLHeadingElement>(null)
  const listFocus = useRef<string | null>(null)
  const registerAudio = useCallback((node: HTMLAudioElement | null) => {
    if (audio.current !== node) audio.current?.pause()
    audio.current = node
  }, [])

  useLayoutEffect(() => {
    alive.current = true
    return () => { alive.current = false; audio.current?.pause() }
  }, [])

  useEffect(() => {
    if (!userId) return
    const controller = new AbortController()
    readMistakes(controller.signal).then(result => setData(result))
      .catch(error => { if (!controller.signal.aborted) setLoadError(notebookErrorCopy(error, '读取错题')) })
    return () => controller.abort()
  }, [userId, attempt])

  useEffect(() => {
    onReturnContentReady?.(data ? 'ready' : loadError || !userId ? 'unavailable' : 'pending')
  }, [data, loadError, onReturnContentReady, userId])

  // 回到列表时，焦点回到刚才点开的那一行。
  useEffect(() => {
    if (opened || !listFocus.current) return
    document.querySelector<HTMLElement>(`[data-mistake="${CSS.escape(listFocus.current)}"] button`)?.focus()
    listFocus.current = null
  }, [opened])

  const answerKey = (entry: SharedNotebookEntry) => `eqb:listening-mistakes:${JSON.stringify([userId, entry.source.paperId, entry.source.questionId, entry.publication.publicationDigest])}`

  async function open(item: MistakeItem, group: MistakeGroup) {
    audio.current?.pause()
    listFocus.current = itemKey(item)
    setOpened({ item, group, status: 'loading' })
    window.scrollTo({ top: 0 })
    try {
      const entries = await readMistakeMaterial(item)
      if (!alive.current) return
      // 在网站上做错的：回到当时的选择，直接进解析对照。考完自己记的、或卷子重发过（选项字母可能变了）：先盲听作答。
      for (const entry of entries) {
        if (item.marked || entry.publication.sourceAssetVersion !== item.sourceAssetVersion) continue
        const label = item.segmentChoices[entry.source.questionId]
        if (label === undefined) continue
        const optionId = entry.question.options.find(option => option.label === label)?.optionId ?? null
        answers.set(answerKey(entry), { choice: optionId, checked: true })
      }
      void ensurePaperFonts(entries).catch(() => {})
      setOpened(current => current?.item === item ? { item, group, status: 'ready', entries } : current)
      heading.current?.focus()
    } catch {
      if (alive.current) setOpened(current => current?.item === item ? { item, group, status: 'error' } : current)
    }
  }

  // 「去听一遍」：列表读到后打开那一道，只打开一次。
  const pendingOpen = useRef(openFirst)
  useEffect(() => {
    const target = pendingOpen.current
    if (!data || !target) return
    pendingOpen.current = undefined
    for (const group of data.groups) {
      const item = group.items.find(entry => entry.paperId === target.paperId && entry.questionId === target.questionId)
      if (item) { queueMicrotask(() => void open(item, group)); return }
    }
  })

  function close() {
    audio.current?.pause()
    setOpened(null)
    // 重做做对了的题，回到列表时就不在了。
    setAttempt(value => value + 1)
  }

  const units = opened?.status === 'ready' ? practiceUnits(opened.entries) : []
  const allItems = data?.groups.flatMap(group => group.items) ?? []
  const causes = Object.entries(DICTATION_CAUSES)
    .map(([id, label]) => ({ id: id as DictationCause, label, count: allItems.filter(item => item.cause?.id === id).length }))
    .filter(item => item.count > 0)
  const shownGroups = (data?.groups ?? [])
    .map(group => ({ ...group, items: cause ? group.items.filter(item => item.cause?.id === cause) : group.items }))
    .filter(group => group.items.length > 0)

  return <div className="notebook-page">
    <AppTopbar {...shellNav} pageTitle="我的错题" onBack={opened ? close : onBack} backLabel={opened ? '返回错题列表' : undefined} onOpenMySpace={onBack} pageWidth="wide" />
    <main {...pageColumnProps('wide', 'notebook-shell')}>
      <div className="notebook-heading">
        <h1 ref={heading} tabIndex={-1}>我的错题</h1>
        {opened && <Button tone="strong" onClick={close}>回到错题列表</Button>}
      </div>
      {!userId ? <Notice kind="info">登录后可以看我的错题</Notice>
        : loadError ? <Notice kind="error" action={{ label: '重试', onClick: () => { setLoadError(''); setAttempt(value => value + 1) } }}>{loadError}</Notice>
        : !data && <Notice kind="waiting">正在读取错题</Notice>}
      {opened ? <>
        <p className="mistake-opened-meta">
          {opened.item.cause && <Chip>{opened.item.cause.label}</Chip>}
          {opened.group.trap && <Chip>{opened.group.trap.label}</Chip>}
          <span>{[`错的是第 ${opened.item.questionNo} 题`, opened.item.marked && opened.item.choice && `考试时选了 ${opened.item.choice}`].filter(Boolean).join(' · ')}</span>
        </p>
        {opened.status === 'loading' ? <Notice kind="waiting">正在打开这道题</Notice>
          : opened.status === 'error' ? <Notice kind="error" action={{ label: '重试', onClick: () => void open(opened.item, opened.group) }}>这道题暂时打不开。</Notice>
          : units[0] && <NotebookWorkspace single units={units} current={units[0]} memory={answers}
            answerKeyFor={answerKey} onChoose={() => {}} onAudio={registerAudio}
            similar={{ userId, focus: opened.group.trap && opened.group.trap.id !== 'other' ? 'trap' : 'similar' }} />}
      </> : data && (data.total === 0
        ? <EmptyState illustration="board-list" action={{ label: '去听力题本', onClick: onBack }}>还没有错题。</EmptyState>
        : <>
        {causes.length > 0 && <div className="mistake-causes" role="group" aria-label="按错因看">
          <ChipToggle pressed={cause === null} onClick={() => setCause(null)}>全部 {data.total}</ChipToggle>
          {causes.map(item => <ChipToggle key={item.id} pressed={cause === item.id}
            onClick={() => setCause(value => value === item.id ? null : item.id)}>{item.label} {item.count}</ChipToggle>)}
          <InfoButton question="错因从哪来？" topic="错因">
            <p>题错了以后，在解析里点「听写这句」把证据原句写下来，对照后就知道是哪种错。</p>
            {causes.map(item => <p key={item.id}><b>{item.label}</b>：{DICTATION_CAUSE_HINTS[item.id]}</p>)}
          </InfoButton>
        </div>}
        {shownGroups.map(group => <section key={group.trap?.id ?? 'unlabelled'} className="mistake-group"
          aria-labelledby={`mistake-group-${group.trap?.id ?? 'unlabelled'}`}>
          <header className="mistake-group-head">
            <h2 id={`mistake-group-${group.trap?.id ?? 'unlabelled'}`}>{group.trap?.label ?? '未分类'} · {group.items.length} 道</h2>
            {group.trap && <InfoButton question="这类坑是什么？" topic={group.trap.label}><p>{group.trap.hint}</p></InfoButton>}
          </header>
          <RowList aria-labelledby={`mistake-group-${group.trap?.id ?? 'unlabelled'}`}>
            {group.items.map(item => <Row key={itemKey(item)} data-mistake={itemKey(item)} action={{
              kind: 'button', label: `${mistakeTitle(item)} ${item.paperTitle ?? ''}`, onClick: () => void open(item, group),
            }}>
              <div className="notebook-row-title">
                <span>{mistakeTitle(item)}</span>
                <span className="notebook-muted">{item.paperTitle ?? item.paperId}</span>
              </div>
              {item.cause && <Chip>{item.cause.label}</Chip>}
              <span className="notebook-muted">{item.marked ? (item.choice ? `考试时选了 ${item.choice}` : '考试错题') : `选了 ${item.choice ?? '—'}`}</span>
            </Row>)}
          </RowList>
        </section>)}
        </>)}
    </main>
  </div>
}
