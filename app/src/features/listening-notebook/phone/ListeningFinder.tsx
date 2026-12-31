import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { paperName } from '../../../../../shared/paper-title/shortPaperTitle.mjs'
import { STEM_TYPES, STEM_TYPE_HINTS } from '../../../../../shared/listening-rec/taxonomy.mjs'
import { Button } from '../../../shared-ui/Button'
import { ChipToggle } from '../../../shared-ui/Chip'
import { EmptyState } from '../../../shared-ui/EmptyState'
import { Notice } from '../../../shared-ui/Notice'
import { ScrollRow } from '../../../shared-ui/ScrollRow'
import { RowListSkeleton } from '../../../shared-ui/RowListSkeleton'
import { SkeletonGate } from '../../../shared-ui/Skeleton'
import { Toast } from '../../../shared-ui/Toast'
import { AddNotebookDialog, type NotebookSelection } from '../AddNotebookDialog'
import { findListeningMaterials, foundKey, notebookErrorCopy, readSimilarMaterial, type FindQuery, type FoundMaterial, type FoundPage, type MaterialLength } from '../api'

const LENGTHS: { id: MaterialLength; label: string }[] = [
  { id: 'short', label: '短对话' }, { id: 'long', label: '长对话' }, { id: 'talk', label: '独白' },
]

/**
 * 找想练的题：先选问法（按自己最常错的排在前面），再按长短、话题收窄，点开就练。
 * 默认只给没做过的，翻到底再给「看做过的」。去练一段时页面藏着不拆，退出来条件、翻到的地方都还在。
 */
export function ListeningFinder({ stem, order, onStem, practised, onOpen, hidden }: {
  stem: string
  /** 问法从弱到强。 */
  order: readonly string[]
  onStem: (id: string) => void
  /** 这次进来刚练过的段。 */
  practised: ReadonlySet<string>
  onOpen: (material: FoundMaterial) => void
  hidden: boolean
}) {
  const [length, setLength] = useState<MaterialLength | null>(null)
  const [theme, setTheme] = useState<string | null>(null)
  const [seen, setSeen] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<{ key: string; page: FoundPage | null; problem?: string } | null>(null)
  const [more, setMore] = useState<'loading' | 'failed' | null>(null)
  const [adding, setAdding] = useState<{ selection: NotebookSelection; key: string; item: FoundMaterial } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [toast, setToast] = useState<{ text: string; failed?: boolean } | null>(null)
  /** 刚在这里整段加进去的：段 → 题本。 */
  const [held, setHeld] = useState<ReadonlyMap<string, FoundMaterial['notebooks']>>(new Map())
  const query: FindQuery = { stemType: stem, length, theme, seen }
  const key = JSON.stringify([query, attempt])
  const latest = useRef(key)
  useLayoutEffect(() => { latest.current = key })

  useEffect(() => {
    const controller = new AbortController()
    const [wanted] = JSON.parse(key) as [FindQuery, number]
    findListeningMaterials(wanted, null, controller.signal).then(page => { setMore(null); setLoaded({ key, page }) })
      .catch(error => { if (!controller.signal.aborted) setLoaded({ key, page: null, problem: notebookErrorCopy(error, '找题') }) })
    return () => controller.abort()
  }, [key])

  // 练完退回来，回到刚才翻到的地方。
  const scrolled = useRef(0)
  useLayoutEffect(() => {
    if (hidden) return
    window.scrollTo({ top: scrolled.current })
    const remember = () => { scrolled.current = window.scrollY }
    window.addEventListener('scroll', remember, { passive: true })
    return () => window.removeEventListener('scroll', remember)
  }, [hidden])

  const current = loaded?.key === key ? loaded : null
  const page = current?.page ?? null
  const failed = current !== null && !page
  // 换条件的一瞬间话题还是上一批的，不让这一排闪没；选着的话题一直留着，才点得掉。
  const themes = (loaded?.page?.facets.themes ?? []).map(item => item.id)
  if (theme && !themes.includes(theme)) themes.unshift(theme)

  async function loadMore() {
    if (!page?.next || more === 'loading') return
    setMore('loading')
    try {
      const next = await findListeningMaterials(query, page.next)
      if (latest.current !== key) return
      setLoaded({ key, page: { ...next, materials: [...page.materials, ...next.materials] } })
      setMore(null)
    } catch { if (latest.current === key) setMore('failed') }
  }

  const booksOf = (item: FoundMaterial) => {
    const recent = held.get(foundKey(item)) ?? []
    return [...recent, ...item.notebooks.filter(book => !recent.some(other => other.id === book.id))]
  }

  async function add(item: FoundMaterial, trigger: HTMLButtonElement) {
    setBusy(foundKey(item))
    try {
      const { entries } = await readSimilarMaterial(item)
      const [lead] = entries
      setAdding({ key: foundKey(item), item, selection: { paperId: item.paperId, groupId: lead.source.groupId, sourceAssetVersion: lead.publication.sourceAssetVersion,
        publicationDigest: lead.publication.publicationDigest, preselectAll: true, trigger,
        questions: entries.map(entry => ({ questionId: entry.source.questionId, questionNo: String(entry.question.questionNo), stem: entry.question.stem })) } })
    } catch { setToast({ text: '这段没取到，稍后再试', failed: true }) } finally { setBusy(null) }
  }

  const seeOther = page && page.otherTotal > 0 && <Button tone="strong" size="lg" onClick={() => { setSeen(!seen); window.scrollTo({ top: 0 }) }}>
    {seen ? '看没做过的' : '看做过的'} {page.otherTotal} 段</Button>
  const narrowed = length !== null || theme !== null

  return <div className="lphone lphone-find" hidden={hidden}>
    <header className="lphone-head"><h2>{seen ? '做过的题' : '找想练的题'}</h2></header>
    <div className="lphone-filters">
      <ScrollRow className="lphone-chips" role="group" aria-label="问法">
        {order.map(id => <ChipToggle key={id} pressed={id === stem} onClick={() => onStem(id)}>{STEM_TYPES[id as keyof typeof STEM_TYPES]}</ChipToggle>)}
      </ScrollRow>
      <ScrollRow className="lphone-chips" role="group" aria-label="长短和话题">
        {LENGTHS.map(item => <ChipToggle key={item.id} pressed={length === item.id}
          onClick={() => setLength(length === item.id ? null : item.id)}>{item.label}</ChipToggle>)}
        {(themes.length > 1 || theme) && <i className="lphone-chip-gap" aria-hidden="true" />}
        {(themes.length > 1 || theme) && themes.map(item => <ChipToggle key={item} pressed={theme === item}
          onClick={() => setTheme(theme === item ? null : item)}>{item}</ChipToggle>)}
      </ScrollRow>
    </div>
    <p className="lphone-hint">{stem === 'detail' ? '问录音里直接说到的事实，比如买了什么、谁来接。' : STEM_TYPE_HINTS[stem as keyof typeof STEM_TYPE_HINTS].split('例：')[0]}</p>
    <SkeletonGate pending={!current} label="正在找题" skeleton={<RowListSkeleton rows={4} detail />}>
      {failed ? <EmptyState scene="offline" role="alert" action={{ label: '重试', onClick: () => setAttempt(value => value + 1) }}>{current.problem ?? ''}</EmptyState>
        : page && !page.available ? <EmptyState scene="listening">题还没分好类，过一会儿再来。</EmptyState>
        : page && !page.materials.length ? <EmptyState scene="listening"
          action={page.otherTotal ? { label: `${seen ? '看没做过的' : '看做过的'} ${page.otherTotal} 段`, onClick: () => setSeen(!seen) }
            : narrowed ? { label: '不限长短和话题', onClick: () => { setLength(null); setTheme(null) } } : undefined}>
          {page.otherTotal ? (seen ? '这样选的还没做过。' : '这样选的都做过了。') : '这样选没有题。'}</EmptyState>
        : page && <>
          <ul className="lphone-finds">
            {page.materials.map(item => {
              const id = foundKey(item)
              const books = booksOf(item)
              return <li key={id} className="lphone-find-card">
                <button type="button" className="lphone-find-open" onClick={() => onOpen(item)}>
                  <span className="lphone-find-title">{item.topic.subtopic ?? item.topic.themeGroup ?? '听力材料'}</span>
                  <span className="notebook-muted">{[LENGTHS.find(entry => entry.id === item.length)?.label, `${item.questionNumbers.length} 题`,
                    paperName(item.paperId, item.paperTitle)].filter(Boolean).join(' · ')}</span>
                  {(practised.has(id) || books.length > 0) && <span className="notebook-muted">
                    {[practised.has(id) && '刚练过', books.length > 0 && `已在「${books[0].name}」${books.length > 1 ? `等 ${books.length} 本` : ''}`].filter(Boolean).join(' · ')}</span>}
                </button>
                <Button tone="strong" size="lg" busy={busy === id} onClick={event => void add(item, event.currentTarget)}>加入题本</Button>
              </li>
            })}
          </ul>
          <footer className="lphone-find-end">
            {more === 'failed' && <Notice kind="error" action={{ label: '重试', onClick: () => void loadMore() }}>后面的没取到。</Notice>}
            {page.next ? more !== 'failed' && <Button tone="strong" size="lg" busy={more === 'loading'} onClick={() => void loadMore()}>再看几段</Button>
              : <><p className="notebook-muted">{seen ? '做过的都在这里了' : '没做过的都在这里了'}</p>{seeOther}</>}
          </footer>
        </>}
    </SkeletonGate>
    {adding && <AddNotebookDialog selection={adding.selection} heldIn={booksOf(adding.item).map(book => book.id)} onClose={() => setAdding(null)} onAdded={text => setToast({ text })}
      onItemsAdded={(bookId, _, name, whole) => { if (whole) setHeld(value => new Map(value).set(adding.key, [{ id: bookId, name }, ...(value.get(adding.key) ?? [])])) }} />}
    <Toast kind={toast?.failed ? 'error' : 'success'} message={toast?.text ?? null} token={toast} duration={4000} onClose={() => setToast(null)} />
  </div>
}
