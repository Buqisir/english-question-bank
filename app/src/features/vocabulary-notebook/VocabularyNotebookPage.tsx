import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar.tsx'
import { ChevronRight, Paper, Trash } from '../../icons'
import { Button } from '../../shared-ui/Button.tsx'
import { Dialog } from '../../shared-ui/Dialog.tsx'
import { planFocusAfterRemoval, programmaticFocusTarget } from '../../shared-ui/focusAfterRemoval.ts'
import { ApiError } from '../../services/httpClient.ts'
import { describeError } from '../shared/errorCopy.ts'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { useRowReveal } from '../../shared-ui/useRowReveal.ts'
import { PaperFontGate } from '../../shared-ui/papersurface/PaperFontGate.tsx'
import { ensurePaperFonts } from '../../shared-ui/papersurface/paperFontLoader.ts'
import { fetchQuestionGroups } from '../../services/questionGroups.ts'
import {
  deleteNotebookContext,
  deleteNotebookEntry,
  fetchNotebookPaper,
  fetchNotebookPapers,
  NOTEBOOK_CHANGE_CHANNEL,
  notifyNotebookChanged,
  type NotebookContext,
  type NotebookEntry,
  type NotebookPaper,
  type NotebookPaperDetail,
} from '../../services/vocabularyNotebook.ts'
import './vocabularyNotebook.css'

type PaperTitles = {
  title: string
  groups: Record<string, string>
}

function pronounce(entry: NotebookEntry) {
  const seen = new Set<string>()
  const items: string[] = []
  for (const group of entry.pronunciations) {
    for (const item of group.items) {
      const key = `${item.ipa}|${item.dialect}`
      if (seen.has(key)) continue
      seen.add(key)
      items.push(`${item.ipa} ${item.dialect}`)
    }
  }
  return items.length ? items.join('  ') : '音标暂缺'
}

function MarkedSentence({ text, start, end }: { text: string; start: number; end: number }) {
  return (
    <>
      {text.slice(0, start)}
      <strong>{text.slice(start, end)}</strong>
      {text.slice(end)}
    </>
  )
}

function MarkedTranslation({ text, ranges }: { text: string; ranges: NotebookContext['targetRanges'] }) {
  const range = ranges.find((item) => text.slice(item.start, item.end) === item.quote)
  if (!range) return text
  return (
    <>
      {text.slice(0, range.start)}
      <strong>{text.slice(range.start, range.end)}</strong>
      {text.slice(range.end)}
    </>
  )
}

async function loadPaperTitles(paperId: string): Promise<PaperTitles | null> {
  let response = await fetch(`/paper-assets/${encodeURIComponent(paperId)}/latest/paper-asset.json`)
  if (!response.ok) response = await fetch(`/paper-assets/${encodeURIComponent(paperId)}/paper-asset.json`)
  if (!response.ok) return null
  const asset = await response.json()
  const groups: Record<string, string> = {}
  for (const part of asset.layoutTree?.parts || []) {
    for (const section of part.sections || []) {
      for (const group of section.groups || []) {
        if (group.groupId && group.title) groups[group.groupId] = group.title
      }
    }
  }
  const cards = await fetchQuestionGroups().catch(() => [])
  const named = cards.find((card) => card.canonicalPaperId === paperId && card.paperName.trim())
  return { title: named?.paperName.trim() || asset.paper?.title || '', groups }
}

type NotebookRemoval = { entry: NotebookEntry; context?: NotebookContext }

function NotebookSheet({
  detail,
  titles,
  onUpdate,
  onRemovalFailure,
  notifyChanged,
}: {
  detail: NotebookPaperDetail
  titles: PaperTitles | null
  onUpdate: (next: NotebookPaperDetail) => void
  onRemovalFailure: (message: string) => void
  notifyChanged: () => void
}) {
  const [removal, setRemoval] = useState<NotebookRemoval | null>(null)
  const [busy, setBusy] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [removalError, setRemovalError] = useState('')
  const submitting = useRef(false)
  const acknowledged = useRef<{ entryId: string; entryRemoved: boolean } | null>(null)
  const sheet = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const returnFocus = useRef<(() => HTMLElement | null) | null>(null)
  const removalPlans = useRef<{ entry: () => HTMLElement | null; context?: () => HTMLElement | null } | null>(null)

  function requestRemoval(entry: NotebookEntry, trigger: HTMLElement, context?: NotebookContext) {
    const word = trigger.closest<HTMLElement>('.notebook-word')
    removalPlans.current = {
      entry: planFocusAfterRemoval(trigger, {
        item: '.notebook-word', key: 'data-entry-id', control: '.notebook-delete-word',
        fallback: () => programmaticFocusTarget(heading.current), scope: sheet.current ?? undefined,
      }),
      context: context && word ? planFocusAfterRemoval(trigger, {
        item: '.notebook-example', key: 'data-context-id', control: '.notebook-delete-context',
        fallback: () => word.querySelector<HTMLElement>('.notebook-delete-word'),
        scope: word,
      }) : undefined,
    }
    acknowledged.current = null
    returnFocus.current = () => trigger.isConnected ? trigger
      : word?.querySelector<HTMLElement>('.notebook-delete-word') || removalPlans.current?.entry() || null
    setRemovalError('')
    setVerifying(false)
    setRemoval({ entry, context })
  }

  async function confirmRemoval() {
    if (!removal || submitting.current) return
    submitting.current = true
    setBusy(true)
    setRemovalError('')
    const { context, entry } = removal
    try {
      if (!verifying) {
        try {
          if (context) {
            acknowledged.current = await deleteNotebookContext(context.id)
          } else {
            await deleteNotebookEntry(entry.id)
            acknowledged.current = { entryId: entry.id, entryRemoved: true }
          }
          notifyChanged()
        } catch (error) {
          if (error instanceof ApiError && error.status > 0 && error.status < 500 && error.status !== 404 && error.status !== 408) {
            onRemovalFailure(describeError(context ? '删除例句' : '删除词条', error))
            setRemoval(null)
            return
          }
        }
      }

      try {
        const next = await fetchNotebookPaper(detail.paperId)
        const entryId = acknowledged.current?.entryId ?? entry.id
        const remaining = next.revisions.flatMap((revision) => revision.groups)
          .flatMap((group) => group.entries).find((item) => item.id === entryId)
        if (!remaining || (context && !remaining.contexts.some((item) => item.id === context.id))) {
          const entryRemoved = acknowledged.current?.entryRemoved || !remaining
          returnFocus.current = (entryRemoved ? removalPlans.current?.entry : removalPlans.current?.context)
            ?? (() => programmaticFocusTarget(heading.current))
          onUpdate(next)
          if (!acknowledged.current) notifyChanged()
          setRemoval(null)
          return
        }
      } catch {
        // Keep the dialog in read-only verification after a lost response.
      }
      setVerifying(true)
      setRemovalError(acknowledged.current ? '已删除，暂时无法刷新列表。' : '暂时无法确认删除结果，请核实结果。')
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  const title = titles?.title || (detail.paperTitle === '未命名试卷' ? detail.paperId : detail.paperTitle)
  return (
    <article ref={sheet} className="notebook-sheet" aria-label={title}>
      <h1 ref={heading} className="canonical-paper-cover-title">{title}</h1>
      {detail.revisions.map((revision) => (
        <section key={revision.sourceRevision}>
          {revision.groups.map((group) => (
            <div key={group.groupId}>
              <h2 className="notebook-passage">{titles?.groups[group.groupId] || group.groupLabel}</h2>
              {group.entries.map((entry) => (
                <section key={entry.id} className="notebook-word" data-entry-id={entry.id}>
                  <div className="notebook-edit-row">
                    <p className="notebook-head">
                      <strong>{entry.headword}</strong>
                      <span>{pronounce(entry)}</span>
                    </p>
                    <Button tone="subtle" className="notebook-delete-word notebook-delete-control"
                      icon={<Trash size={16} />} label={`删除词条 ${entry.headword}`}
                      onClick={(event) => requestRemoval(entry, event.currentTarget)} />
                  </div>
                  <p>{entry.meanings.length ? entry.meanings.join('；') : '待补全'}</p>
                  {entry.contexts.map((context, index) => (
                    <div key={context.id} className="notebook-example notebook-edit-row" data-context-id={context.id}>
                      <div>
                        <p>
                          <MarkedSentence
                            text={context.source.sentenceText}
                            start={context.source.selectionInSentence.start}
                            end={context.source.selectionInSentence.end}
                          />
                        </p>
                        {context.translationZh ? (
                          <p><MarkedTranslation text={context.translationZh} ranges={context.targetRanges} /></p>
                        ) : null}
                      </div>
                      {entry.contexts.length > 1 && (
                        <Button tone="subtle" className="notebook-delete-context notebook-delete-control"
                          icon={<Trash size={16} />} label={`删除 ${entry.headword} 的第 ${index + 1} 条例句`}
                          onClick={(event) => requestRemoval(entry, event.currentTarget, context)} />
                      )}
                    </div>
                  ))}
                </section>
              ))}
            </div>
          ))}
        </section>
      ))}
      {detail.entryCount === 0 ? <p>这一卷还没有生词。</p> : null}
      <Dialog tone="alert" open={removal !== null} busy={busy}
        onClose={() => setRemoval(null)}
        title={removal?.context ? `删除「${removal.entry.headword}」的例句？` : `删除词条「${removal?.entry.headword || ''}」？`}
        description={removal?.context
          ? '此操作不可恢复。如果这是最后一条例句，词条也会一并删除。'
          : `词条及其 ${removal?.entry.contexts.length ?? 0} 条例句将一并删除。此操作不可恢复。`}
        returnFocus={() => returnFocus.current?.()}
        cancel={{ label: '取消' }}
        confirm={{ label: verifying ? '核实结果' : removal?.context ? '删除例句' : '删除词条', busy,
          onClick: () => void confirmRemoval() }}
      >
        {removal?.context && <p className="notebook-removal-sentence">{removal.context.source.sentenceText}</p>}
        {removalError && <Notice kind="error">{removalError}</Notice>}
      </Dialog>
    </article>
  )
}

// 一张纸的灰块（等待第五轮，2026-11-15；原来是纸上方居中一行「正在打开这张纸」）。
// 纸用真纸同一个 class（.notebook-sheet：宽、页边、白底、纸面阴影都是那一条规则给的），里面照真纸排：
// 卷名一行、篇名一行、三个生词（词头 + 音标一行、释义一行、例句和译文两行）。字的位置放灰块，行高由真规则给。
const NOTEBOOK_SKELETON_WORDS = [
  { head: 72, phonetic: 140, meaning: '46%', example: '100%', translation: '62%' },
  { head: 96, phonetic: 120, meaning: '38%', example: '92%', translation: '54%' },
  { head: 64, phonetic: 150, meaning: '52%', example: '100%', translation: '70%' },
]

function NotebookSheetSkeleton() {
  return (
    <div className="notebook-sheet notebook-skeleton" aria-hidden="true">
      <h1 className="canonical-paper-cover-title"><Skeleton width={240} height={20} /></h1>
      <div>
        <h2 className="notebook-passage"><Skeleton width={120} height={12} /></h2>
        {NOTEBOOK_SKELETON_WORDS.map((word, index) => (
          <section key={index} className="notebook-word">
            <p className="notebook-head">
              <Skeleton width={word.head} height={14} />
              <Skeleton width={word.phonetic} height={10} />
            </p>
            <p><Skeleton width={word.meaning} height={10} /></p>
            <div className="notebook-example">
              <p><Skeleton width={word.example} height={10} /></p>
              <p><Skeleton width={word.translation} height={10} /></p>
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

export function VocabularyNotebookPage({
  paperId,
  shellNav,
  onBack,
  onOpenPaper,
  onOpenList,
}: {
  paperId: string | null
  shellNav: AppTopbarNav
  onBack: () => void
  onOpenPaper: (paperId: string) => void
  onOpenList: () => void
}) {
  const [papers, setPapers] = useState<NotebookPaper[] | null>(null)
  // 等待第四轮（2026-11-15）：收藏的卷第一次读回来时，一行行依次淡入；从一张纸返回列表不再演（once）。
  const paperListRef = useRef<HTMLElement>(null)
  useRowReveal(paperListRef, '.home-row-list > li', (papers?.length ?? 0) > 0, { once: true })
  const [paperNames, setPaperNames] = useState<Record<string, string>>({})
  const [detail, setDetail] = useState<NotebookPaperDetail | null>(null)
  const [resolvedTitles, setResolvedTitles] = useState<{ paperId: string; titles: PaperTitles | null } | null>(null)
  const titles = resolvedTitles?.paperId === paperId ? resolvedTitles.titles : null
  const [error, setError] = useState('')
  const readToken = useRef(0)
  const channelRef = useRef<BroadcastChannel | null>(null)
  const activePaper = useRef(paperId)
  useLayoutEffect(() => { activePaper.current = paperId }, [paperId])


  useEffect(() => {
    let cancelled = false
    const reload = () => {
      const token = ++readToken.current
      const current = () => !cancelled && readToken.current === token
      const request = paperId
        ? fetchNotebookPaper(paperId).then((nextDetail) => {
          if (current()) { setDetail(nextDetail); setError('') }
        })
        : fetchNotebookPapers().then((result) => {
          if (current()) { setPapers(result.papers); setError('') }
        })
      request.catch((reason) => {
        if (current()) setError(reason instanceof Error ? reason.message : '生词本没有打开')
      })
    }
    reload()
    if (paperId) {
      loadPaperTitles(paperId).catch(() => null).then((nextTitles) => {
        if (!cancelled) setResolvedTitles({ paperId, titles: nextTitles })
      })
    }
    // 纸面字体和这张纸一起读（灰块挪出 PaperFontGate 以后，免得等纸到了才开始读字体）。读不到由 PaperFontGate 照旧报。
    if (paperId) void ensurePaperFonts('').catch(() => undefined)
    const channel = new BroadcastChannel(NOTEBOOK_CHANGE_CHANNEL)
    channelRef.current = channel
    channel.addEventListener('message', reload)
    return () => {
      cancelled = true
      channelRef.current = null
      channel.removeEventListener('message', reload)
      channel.close()
    }
  }, [paperId])

  useEffect(() => {
    if (!papers?.length) return
    let cancelled = false
    fetchQuestionGroups().then((cards) => {
      if (cancelled) return
      const names: Record<string, string> = {}
      for (const paper of papers) {
        const named = cards.find((card) => card.canonicalPaperId === paper.paperId && card.paperName.trim())
        if (named) names[paper.paperId] = named.paperName.trim()
      }
      setPaperNames(names)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [papers])

  return (
    <div className="notebook-page">
      <AppTopbar
        {...shellNav}
        pageTitle="生词本"
        onBack={paperId ? onOpenList : onBack}
      />
      {paperId ? (
        // 等待第五轮（2026-11-15）：灰块在 PaperFontGate 外面，一打开就走门槛，不等纸面字体；字体照旧由 PaperFontGate 管真纸。
        // 原来 PaperFontGate 包着整块（连「正在打开这张纸」那一行），字体和这张纸一起读；挪出来以后在下面的 effect 里先读通用字体，仍是一起读。
        <main className="notebook-desk">
          {error ? <Notice kind="error" className="notebook-status">{error}</Notice> : null}
          <SkeletonGate pending={detail?.paperId !== paperId && !error} label="正在打开这张纸" skeleton={<NotebookSheetSkeleton />}>
            {detail?.paperId === paperId ? (
              <PaperFontGate>
                <NotebookSheet key={paperId} detail={detail} titles={titles}
                  notifyChanged={() => notifyNotebookChanged(channelRef.current)} onRemovalFailure={(message) => {
                  if (activePaper.current === paperId) setError(message)
                }} onUpdate={(next) => {
                  if (activePaper.current !== paperId) return
                  readToken.current += 1
                  setDetail(next)
                  setError('')
                }} />
              </PaperFontGate>
            ) : null}
          </SkeletonGate>
        </main>
      ) : (
        <main className="notebook-main" ref={paperListRef}>
          <h1 className="visually-hidden">生词本</h1>
          {error ? <Notice kind="error" className="notebook-error">{error}</Notice> : null}
          {papers && papers.length === 0 ? (
            <EmptyState className="notebook-empty-state" primitive="paper" action={{ label: '去找题', onClick: onBack }}>
              看卷时选中单词，点「加入生词本」，就会收到这里。
            </EmptyState>
          ) : null}
          {papers && papers.length > 0 ? (
            <section className="home-section" aria-label="已收藏的卷">
              <h2 className="home-section-label">已收藏</h2>
              <ul className="home-row-list">
                {papers.map((paper) => {
                  const title = paperNames[paper.paperId]
                    || (paper.paperTitle !== '未命名试卷' ? paper.paperTitle : paper.paperId)
                  return (
                    <li key={paper.paperId}>
                      <button type="button" className="home-row" onClick={() => onOpenPaper(paper.paperId)} aria-label={title}>
                        <span className="home-row-icon" aria-hidden="true"><Paper size={16} /></span>
                        <span className="home-row-text">
                          <span className="home-row-title">{title}</span>
                        </span>
                        <span className="home-row-aside">
                          <span className="home-row-time">{paper.entryCount} 个生词</span>
                          <ChevronRight size={14} />
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          ) : null}
        </main>
      )}
    </div>
  )
}
