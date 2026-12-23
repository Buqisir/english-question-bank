import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { missingQuotes, withMissingQuotes } from '../../../../shared/paper-dictionary/halfQuotes.mjs'
import { useCurrentUser } from '../../auth/AuthGate.tsx'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar.tsx'
import { Paper, Trash } from '../../icons'
import { Button } from '../../shared-ui/Button.tsx'
import { Dialog } from '../../shared-ui/Dialog.tsx'
import { planFocusAfterRemoval, programmaticFocusTarget } from '../../shared-ui/focusAfterRemoval.ts'
import { ApiError, apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import { describeError, errorCopy } from '../shared/errorCopy.ts'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { Row, RowChevron, RowList } from '../../shared-ui/Row.tsx'
import { RowListSkeleton } from '../../shared-ui/RowListSkeleton.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { useRowReveal } from '../../shared-ui/useRowReveal.ts'
import { PaperFontGate } from '../../shared-ui/papersurface/PaperFontGate.tsx'
import { ensurePaperFonts } from '../../shared-ui/papersurface/paperFontLoader.ts'
import { fetchQuestionGroups } from '../../services/questionGroups.ts'
import { WordReviewTodayRow } from '../word-review/WordReviewTodayRow.tsx'
import {
  deleteNotebookContext,
  deleteNotebookEntry,
  fetchNotebookPaper,
  fetchNotebookPapers,
  openNotebookChannel,
  notifyNotebookChanged,
  type NotebookContext,
  type NotebookEntry,
  type NotebookPaper,
  type NotebookPaperDetail,
} from '../../services/vocabularyNotebook.ts'
import './vocabularyNotebook.css'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { readBackOrigin } from '../../components/backOrigin'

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
  const quotes = missingQuotes(text)
  return (
    <>
      {quotes.before}{text.slice(0, start)}
      <strong>{text.slice(start, end)}</strong>
      {text.slice(end)}{quotes.after}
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
  let response = await apiFetchKeepingNetworkErrors(`/paper-assets/${encodeURIComponent(paperId)}/latest/paper-asset.json`)
  if (!response.ok) response = await apiFetchKeepingNetworkErrors(`/paper-assets/${encodeURIComponent(paperId)}/paper-asset.json`)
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
type RemovalReceipt = { entryId: string; entryRemoved: boolean }

function removalKey(userId: string, removal: NotebookRemoval) {
  return removal.context
    ? JSON.stringify([userId, 'delete-context', removal.context.id])
    : JSON.stringify([userId, 'delete-entry', removal.entry.id])
}

function NotebookSheet({
  detail,
  titles,
  userId,
  pendingRemovals,
  readDetail,
  onRemovalFailure,
  notifyChanged,
}: {
  detail: NotebookPaperDetail
  titles: PaperTitles | null
  userId: string
  pendingRemovals: { current: Map<string, RemovalReceipt | null> }
  readDetail: (quiet?: boolean) => Promise<NotebookPaperDetail | undefined>
  onRemovalFailure: (message: string) => void
  notifyChanged: (refreshActiveView?: boolean) => void
}) {
  const [removal, setRemoval] = useState<NotebookRemoval | null>(null)
  const [busy, setBusy] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [removalError, setRemovalError] = useState('')
  const submitting = useRef(false)
  const mounted = useRef(false)
  const sheet = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const returnFocus = useRef<(() => HTMLElement | null) | null>(null)
  const removalPlans = useRef<{ entry: () => HTMLElement | null; context?: () => HTMLElement | null } | null>(null)

  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  function requestRemoval(entry: NotebookEntry, trigger: HTMLElement, context?: NotebookContext) {
    if (submitting.current) return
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
    returnFocus.current = () => trigger.isConnected ? trigger
      : (word?.isConnected ? word.querySelector<HTMLElement>('.notebook-delete-word') : null)
        || removalPlans.current?.entry() || null
    const next = { entry, context }
    const pending = pendingRemovals.current.has(removalKey(userId, next))
    setRemovalError(pending ? '上一次删除结果待核实。' : '')
    setVerifying(pending)
    setRemoval(next)
  }

  async function confirmRemoval() {
    if (!removal || submitting.current) return
    submitting.current = true
    setBusy(true)
    setRemovalError('')
    const { context, entry } = removal
    const key = removalKey(userId, removal)
    const pending = pendingRemovals.current
    let notifyIfVerificationDetaches = false
    try {
      if (!pending.has(key)) {
        pending.set(key, null)
        try {
          let receipt: RemovalReceipt
          if (context) {
            receipt = await deleteNotebookContext(context.id)
          } else {
            await deleteNotebookEntry(entry.id, entry.paperId)
            receipt = { entryId: entry.id, entryRemoved: true }
          }
          pending.set(key, receipt)
          notifyChanged(!mounted.current)
        } catch (error) {
          if (error instanceof ApiError && error.status > 0 && error.status < 500 && error.status !== 404 && error.status !== 408) {
            pending.delete(key)
            if (mounted.current) {
              onRemovalFailure(describeError(context ? '删除例句' : '删除词条', error))
              setRemoval(null)
            }
            return
          }
          // The active view can reread after an uncertain write without settling this removal.
          if (!mounted.current) notifyChanged(true)
          else notifyIfVerificationDetaches = true
        }
      }
      if (!mounted.current) return

      const receipt = pending.get(key)
      try {
        const next = await readDetail(true)
        if (!mounted.current) return
        if (next) {
          const entries = next.revisions.flatMap((revision) => revision.groups).flatMap((group) => group.entries)
          const entryId = receipt?.entryId ?? entry.id
          const entryPresent = entries.some((item) => item.id === entryId)
          const removalStillPresent = context
            ? entries.some((item) => item.contexts.some((example) => example.id === context.id))
            : entryPresent
          if (!removalStillPresent) {
            pending.delete(key)
            const entryRemoved = receipt?.entryRemoved || !entryPresent
            returnFocus.current = (entryRemoved ? removalPlans.current?.entry : removalPlans.current?.context)
              ?? (() => programmaticFocusTarget(heading.current))
            if (!receipt) notifyChanged()
            setRemoval(null)
            return
          }
        }
      } catch {
        if (!mounted.current) return
      }
      setVerifying(true)
      setRemovalError(receipt ? '已删除，暂时无法刷新列表。' : '暂时无法确认删除结果，请核实结果。')
    } finally {
      submitting.current = false
      if (mounted.current) setBusy(false)
      else if (notifyIfVerificationDetaches) notifyChanged(true)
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
          ? '删掉后找不回。这是最后一条例句时，词条一起删。'
          : `词条及其 ${removal?.entry.contexts.length ?? 0} 条例句一起删，删掉后找不回。`}
        returnFocus={() => returnFocus.current?.()}
        cancel={{ label: '取消' }}
        confirm={{ label: verifying ? '核实结果' : removal?.context ? '删除例句' : '删除词条', busy,
          onClick: () => void confirmRemoval() }}
      >
        {removal?.context && <p className="notebook-removal-sentence">{withMissingQuotes(removal.context.source.sentenceText)}</p>}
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

/** 卷列表的灰块：和「已收藏」那一段同一套行，数据到了行不挪。 */
function NotebookListSkeleton() {
  return (
    <div className="home-section" aria-hidden="true">
      <p className="home-section-label"><Skeleton inline width={40} height={10} /></p>
      <RowListSkeleton icon padding="home" />
    </div>
  )
}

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
  onOpenWordReview,
}: {
  paperId: string | null
  shellNav: AppTopbarNav
  onBack: () => void
  onOpenPaper: (paperId: string) => void
  onOpenList: () => void
  onOpenWordReview?: () => void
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
  // 加载失败时配「重试」的那句报错（BUB-332）：重试只重读这一页，不刷新整页；报错换成别的话时重试键自然不显示。
  const [retryFor, setRetryFor] = useState('')
  const reportLoadFailure = useCallback((reason: unknown) => {
    const text = describeError('打开生词本', reason)
    setError(text)
    setRetryFor(errorCopy(reason).retryable ? text : '')
  }, [])
  const userId = useCurrentUser()?.id ?? 'local'
  const readToken = useRef(0)
  const detailVisit = useRef(0)
  const acceptedDetail = useRef<{ visit: number; token: number; value: NotebookPaperDetail } | null>(null)
  const reloadActiveView = useRef<(() => void) | null>(null)
  const channelRef = useRef<BroadcastChannel | null>(null)
  const pendingRemovals = useRef(new Map<string, RemovalReceipt | null>())

  useLayoutEffect(() => () => {
    readToken.current += 1
    detailVisit.current += 1
    acceptedDetail.current = null
  }, [paperId])

  const readDetail = useCallback((quiet = false): Promise<NotebookPaperDetail | undefined> => {
    if (!paperId) return Promise.resolve(undefined)
    const visit = detailVisit.current
    const token = ++readToken.current
    const newerDetail = () => {
      const accepted = acceptedDetail.current
      return accepted?.visit === visit && accepted.token >= token ? accepted.value : undefined
    }
    return fetchNotebookPaper(paperId).then((next) => {
      if (readToken.current !== token) return newerDetail()
      acceptedDetail.current = { visit, token, value: next }
      setDetail(next)
      setError('')
      return next
    }, (reason) => {
      if (readToken.current !== token) return newerDetail()
      if (quiet) throw reason
      reportLoadFailure(reason)
      return undefined
    })
  }, [paperId, reportLoadFailure])

  useEffect(() => {
    let cancelled = false
    const reload = () => {
      if (paperId) {
        void readDetail()
        return
      }
      const token = ++readToken.current
      fetchNotebookPapers().then((result) => {
        if (!cancelled && readToken.current === token) { setPapers(result.papers); setError('') }
      }).catch((reason) => {
        if (!cancelled && readToken.current === token) reportLoadFailure(reason)
      })
    }
    reloadActiveView.current = reload
    reload()
    if (paperId) {
      loadPaperTitles(paperId).catch(() => null).then((nextTitles) => {
        if (!cancelled) setResolvedTitles({ paperId, titles: nextTitles })
      })
      // 纸面字体和这张纸一起读，异常仍由 PaperFontGate 显示。
      void ensurePaperFonts('').catch(() => undefined)
    }
    const channel = openNotebookChannel()
    channelRef.current = channel
    channel?.addEventListener('message', reload)
    return () => {
      cancelled = true
      reloadActiveView.current = null
      channelRef.current = null
      channel?.close()
    }
  }, [paperId, readDetail])

  const paperIdsForTitles = JSON.stringify([...new Set(papers?.map((paper) => paper.paperId))].sort())
  useEffect(() => {
    const ids: string[] = JSON.parse(paperIdsForTitles)
    if (!ids.length) return
    let cancelled = false
    fetchQuestionGroups().then((cards) => {
      if (cancelled) return
      const names: Record<string, string> = {}
      for (const id of ids) {
        const named = cards.find((card) => card.canonicalPaperId === id && card.paperName.trim())
        if (named) names[id] = named.paperName.trim()
      }
      setPaperNames(names)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [paperIdsForTitles])

  return (
    <div className="notebook-page">
      <AppTopbar
        {...shellNav}
        pageTitle="生词本"
        onBack={paperId ? onOpenList : onBack}
        // 站内点进这张卷的词表：返回键自己回到列表（history.back）；直接打开这张卷时没有来处，回生词本列表，不跳到个人空间。
        backLabel={paperId && !readBackOrigin() ? '返回生词本' : undefined}
        pageWidth={paperId ? undefined : 'standard'}
      />
      {paperId ? (
        // 等待第五轮（2026-11-15）：灰块在 PaperFontGate 外面，一打开就走门槛，不等纸面字体；字体照旧由 PaperFontGate 管真纸。
        // 原来 PaperFontGate 包着整块（连「正在打开这张纸」那一行），字体和这张纸一起读；挪出来以后在下面的 effect 里先读通用字体，仍是一起读。
        <main className="notebook-desk">
          {error && detail?.paperId === paperId ? <Notice kind="error" className="notebook-status" action={retryFor && retryFor === error ? { label: '重试', onClick: () => { setError(''); reloadActiveView.current?.() } } : undefined}>{error}</Notice> : null}
          <SkeletonGate pending={detail?.paperId !== paperId && !error} label="正在打开这张纸" skeleton={<NotebookSheetSkeleton />}>
            {error && detail?.paperId !== paperId ? (
              <EmptyState scene="offline" role="alert" action={retryFor && retryFor === error ? { label: '重试', onClick: () => { setError(''); reloadActiveView.current?.() } } : undefined}>{error}</EmptyState>
            ) : null}
            {detail?.paperId === paperId ? (
              <PaperFontGate>
                <NotebookSheet key={paperId} detail={detail} titles={titles} userId={userId}
                  pendingRemovals={pendingRemovals} readDetail={readDetail}
                  notifyChanged={(refreshActiveView) => {
                    if (refreshActiveView) reloadActiveView.current?.()
                    notifyNotebookChanged(channelRef.current)
                  }} onRemovalFailure={setError} />
              </PaperFontGate>
            ) : null}
          </SkeletonGate>
        </main>
      ) : (
        <main {...pageColumnProps('standard', 'notebook-main')} ref={paperListRef}>
          <h1 className="visually-hidden">生词本</h1>
          {error && papers ? <Notice kind="error" className="notebook-error" action={retryFor && retryFor === error ? { label: '重试', onClick: () => { setError(''); reloadActiveView.current?.() } } : undefined}>{error}</Notice> : null}
          {onOpenWordReview ? <WordReviewTodayRow onOpen={onOpenWordReview} className="notebook-review-entry" /> : null}
          <SkeletonGate pending={!papers && !error} label="正在读取生词本" skeleton={<NotebookListSkeleton />}>
          {error && !papers ? (
            <EmptyState className="notebook-empty-state" scene="offline" role="alert" action={retryFor && retryFor === error ? { label: '重试', onClick: () => { setError(''); reloadActiveView.current?.() } } : undefined}>{error}</EmptyState>
          ) : null}
          {papers && papers.length === 0 ? (
            <EmptyState className="notebook-empty-state" scene="words" action={{ label: '去找题', onClick: onBack }}>
              看卷时选中单词，点「加入生词本」，就会收到这里。
            </EmptyState>
          ) : null}
          {papers && papers.length > 0 ? (
            <section className="home-section" aria-label="已收藏的卷">
              <h2 className="home-section-label">已收藏</h2>
              <RowList className="home-row-list">
                {papers.map((paper) => {
                  const title = paperNames[paper.paperId]
                    || (paper.paperTitle !== '未命名试卷' ? paper.paperTitle : paper.paperId)
                  return (
                    <Row key={paper.paperId} padding="home" className="home-row"
                      action={{ kind: 'button', label: title, onClick: () => onOpenPaper(paper.paperId) }}>
                      <span className="home-row-icon" aria-hidden="true"><Paper size={16} /></span>
                      <span className="home-row-text">
                        <span className="home-row-title">{title}</span>
                      </span>
                      <span className="home-row-aside">
                        <span className="home-row-time">{paper.entryCount} 个生词</span>
                        <RowChevron />
                      </span>
                    </Row>
                  )
                })}
              </RowList>
            </section>
          ) : null}
          </SkeletonGate>
        </main>
      )}
    </div>
  )
}
